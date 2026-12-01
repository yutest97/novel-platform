# 08 工作流与 Agent（A1-1 / A1-2 / A1-3 / A1-4 / A2）

- 版本：v2.7
- 日期：2026-11-06
- 对应代码：`packages/workflow`、`apps/web/app/api/works/**`、`apps/worker`
- 对应迁移：`20261104010000_a1_workflow_kernel`、`20261104020000_a1_chapter_draft`、
  `20261104030000_a1_chapter_versions`、`20261105090000_a2_continuity_facts`、
  `20261106090000_a2c_review_runs`（A1-3B / A1-3C / A1-4A / A1-4B-A / A2-B 均无新增迁移）

---

## 1. 三层职责（不可越级）

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| **工作流（控制层）** | 步骤顺序、状态迁移、租约、重试、取消、幂等、持久化 | 生成正文、理解语义 |
| **Agent（语义节点）** | 把结构化输入变成结构化输出（严格 Schema） | 访问数据库、决定下一步、写任务状态 |
| **作者（最终签发者）** | 确认事实/设定/正文，决定采纳或重写 | 手工维护队列与锁 |

一句话：**工作流是控制层、Agent 是语义节点、作者是最终签发者。**
模型输出永远只是候选，不能绕过作者直接改变作品状态。

---

## 2. A1-1 / A1-2 / A1-3A / A1-3B / A1-3C 范围

**A1-1 交付**：确定性工作流内核、Provider 抽象、Agent 运行基础设施、
PostgreSQL 任务队列（领取/租约/心跳/重试/取消/幂等）、四张基础表。

**A1-2 交付**：`chapter.draft` 单章候选流水线（Planner → Writer）、
确定性 ContextBuilder、`chapter_contracts` / `chapter_candidates` 两张表；
通过 `WorkerRunner` 集成测试运行真实工作流，**不提供 HTTP API / UI**。

**A1-3A 交付**：候选采纳服务 `adoptChapterCandidate` 与正式版本 `chapter_versions`。
只有数据库与服务层：采纳事务、版本号分配、候选 `candidate → adopted` 受控迁移、
章节状态推进、审计与幂等/并发保证。**不提供 HTTP API、章节 UI、差异对比与版本恢复**。

**A1-3B 交付**：章节 / 生成任务 / 候选 / 采纳的 HTTP API 与前端客户端函数。
作者可以创建章节、提交生成任务、轮询任务状态、取消任务、读取候选并采纳。
**没有章节 UI / 编辑器 / `human` 版本 / 版本恢复 / diff**，也不启动 Worker 常驻循环。

**A1-3C 交付**：`apps/worker` 常驻进程真正消费任务。
Worker 启动时只构造一次 Provider、注册 `chapter.draft`、并发启动健康检查与轮询；
领取任务后先做 provider/model 预检（不一致 → 不可重试的
`TASK_MODEL_CONFIG_MISMATCH`），再进入 Kernel；SIGTERM / SIGINT 优雅关闭。
后端端到端测试覆盖「API 创建任务 → Worker 生成候选 → API 读取候选 → API 采纳版本」。
仍然**没有章节 UI**。

**A1-3C-REV-01 交付**：循环本身有显式状态与健康语义。
`starting / ready / retrying / stopping / failed` 五态；只有瞬态基础设施错误
（Prisma 初始化/连接、P2021 缺表、57P01/57P03 等）退避重试；P2022、未知错误、
编程错误与业务错误一律 `failed` + 退出 1。`/healthz` 在循环未 ready 时返回 503。

**不交付**：章节编辑器 UI、`human` 版本、版本恢复 / diff、
Reviewer/Continuity/Fact、RAG/图数据库、资源流水、多人功能。
A1-4 才做章节工作台。

---

## 3. 组件与调用关系

```
apps/worker（A1-3C 常驻进程）
  ├─ /healthz                读取 supervisor 快照；未 ready → 503
  └─ WorkerLoopSupervisor（A1-3C-REV-01）
        ├─ runOnce()             直接调用，不走 start()
        ├─ 状态机               starting / ready / retrying / stopping / failed
        ├─ 错误分类             isRetryableWorkerLoopError（瞬态）/ 永久
        └─ WorkerRunner.runOnce
              ├─ sweepExpiredTasks      回收过期租约
              ├─ claimNextTask          FOR UPDATE SKIP LOCKED
              ├─ provider/model 预检     与当前 Provider 身份比对
              ├─ heartbeatTask          定时续租（失败 → abort）
              └─ WorkflowKernel
                    └─ WorkflowDefinition（固定步骤）
                          └─ AgentRunner（可选）
                                └─ ModelProvider（Mock / OpenAI 兼容）

Provider 只在进程启动时构造一次：同一个实例
  ├─ 交给 createChapterDraftWorkflow（实际生成）
  └─ 交给 WorkerRunner（预检 name / defaultModel）
```

- Kernel 不碰数据库：进度、取消、租约由 Worker 以回调注入；
- AgentRunner 不碰数据库：LLM 计量由调用方写入 `llm_call_logs`；
- Provider 只做 HTTP/确定性输出，不读环境之外的任何状态。

---

## 4. 数据表（A1-1 / A1-2 / A1-3A）

| 表 | 作用 | 关键约束 |
| --- | --- | --- |
| `chapters` | 最小章节骨架 | `UNIQUE(work_id, chapter_no)`、`chapter_no >= 1`、状态六态、FK works RESTRICT |
| `generation_tasks` | 任务队列 + 租约 | `UNIQUE(work_id, request_id)`、`input_hash`（64 位 SHA-256）、状态白名单、processing 必须有锁/租约、状态迁移触发器、终态不可变 |
| `task_contexts` | 任务引用的上下文摘要 | `(task_id, context_type, ref_id)` 唯一、snippet ≤ 500、rank ≥ 0 |
| `llm_call_logs` | 模型调用计量 | 只有 token/延迟/成功/error_code；**没有 prompt/正文列** |
| `chapter_contracts` | 冻结的章节合同 | 每任务最多一份、`UNIQUE(chapter_id, version_no)`、`target_words` 2500–4000、复合外键绑定 work/chapter/task |
| `chapter_candidates` | 正文候选（非正式版本） | 每任务最多一份、`word_count >= 1200`、复合外键绑定同任务合同、状态仅 `candidate / adopted` |
| `chapter_versions` | **正式章节版本**（A1-3A） | `UNIQUE(chapter_id, version_no)`、`source_candidate_id` 部分唯一、`word_count 1200..char_length`、`content 1200..200000`、append-only 触发器 |

设计细节：

- `input_snapshot` 只放结构化输入（≤ 64 KiB），**不放 prompt、正文、API Key**；
- `input_hash` 是请求内容的 SHA-256（64 位小写 hex），覆盖
  `chapterId / taskType / inputSnapshot / provider / model / maxAttempts`；
  只存摘要，表里没有正文或完整 prompt 列；
- `error_message_sanitized` 只存服务端映射后的固定文案；
- `generation_tasks.chapter_id` 在 A1-1 **有意允许为空**（非章节型任务）；
  A1-2 由服务层按 `task_type` 强制章节任务必填（不在本轮实现）；
- 与早期数据模型的差异见 `03-data-model.md` §3.8。

---

## 5. 任务状态机

```
queued ──claim──▶ processing ──complete──▶ succeeded
  │                   │
  │                   ├──retryable fail（attempt < max）──▶ queued
  │                   ├──non-retryable / attempts 用尽────▶ failed
  │                   └──cancel_requested_at────────────────▶ cancelled
  └──cancel（尚未领取）────────────────────────────────────▶ cancelled

succeeded / failed / cancelled 为终态，不可修改。
```

**取消优先于成功与失败**：`processing` 中只要 `cancel_requested_at` 非空，
终态就只能是 `cancelled` —— 即使步骤正常返回、或抛出的是可重试错误、或
`attempt_count` 还没用尽，都不会写成 `succeeded`，也不会回到 `queued`。

- 判断与写入在**同一条 UPDATE** 里完成：
  - `completeTask` 用 `CASE WHEN cancel_requested_at IS NOT NULL THEN 'cancelled' ELSE 'succeeded' END`，
    返回 `succeeded | cancelled | lost`；
  - `failTask` 同一个 `CASE` 先判取消，再判重试，返回 `queued | failed | cancelled | lost`；
  - 两者都清空 `locked_by / lease_until`；取消时 `error_code / error_message_sanitized`
    置 `NULL`（取消不是失败，不留错误码）；
- Worker 只按 finalize 的返回值写 outcome，不再"先查取消、再写状态"；
- 迁移合法性由数据库触发器 `generation_tasks_status_transition` 兜底，
  直接用 SQL 也绕不过去；
- 每次 Worker 写入都带 `locked_by = 当前 Worker`（fencing）：
  租约被抢走后旧 Worker 的 `UPDATE` 影响 0 行，不会覆盖新 Worker。

---

## 6. 租约、心跳与崩溃恢复

1. `claimNextTask`：`queued` 中按 `created_at` 取一条，
   `FOR UPDATE SKIP LOCKED`，写 `locked_by / lease_until / heartbeat_at`，
   `attempt_count + 1`；
2. Worker 每 `leaseMs / 3` 心跳一次；续租失败（0 行）立即 `abort`，
   停止后续步骤；
3. 崩溃后：租约到期，下一轮 `sweepExpiredTasks` 按顺序处理：
   - 有 `cancel_requested_at` → `cancelled`（作者意图优先）；
   - `attempt_count >= max_attempts` → `failed` + `LEASE_EXHAUSTED`；
   - 其余 → `queued` + `LEASE_EXPIRED`，等待重新领取；
4. 因此不存在"永久 processing"的行。

**为什么 attempt 在领取时 +1**：领取即代表一次执行尝试；
崩溃也算一次，避免"无限崩溃—无限重领"。

---

## 7. 幂等（request_id + input_hash）

- `(work_id, request_id)` 唯一，且**只有 `input_hash` 相同才算同一个请求**：
  - 同键同指纹 → 返回既有任务，`created=false`，不覆盖、不新增；
  - 同键异指纹 → `TASK_REQUEST_CONFLICT`（409），不覆盖、不新建。
- `input_hash` 覆盖所有影响任务语义的字段：
  `chapterId / taskType / inputSnapshot / provider / model / maxAttempts`；
  其中 `chapterId` 使用规范化后的小写 UUID。
- `inputSnapshot` 先转 **canonical JSON** 再算 SHA-256：
  - 对象 key 递归排序；数组保持原顺序；
  - 拒绝 `undefined`、函数、Symbol、BigInt、非有限数字、非纯对象（如 `Date`）、
    循环引用与过深嵌套 —— 这些值无法稳定序列化，必须报 `VALIDATION_FAILED`，
    而不是像 `JSON.stringify` 那样静默丢弃。
- 落库的只有 64 位小写十六进制摘要（数据库 `CHECK` 兜底），
  **不含正文、完整 prompt 或 API Key**。
- 并发：两条不同内容的请求同时用同一个 `request_id`，唯一索引保证只有一条能插入，
  另一个在读回既有行后比较指纹并稳定报冲突 —— 结果必然是"一行任务 + 一个冲突"。
- 执行：同一条任务重试只增加 `attempt_count`，不新建任务。

---

## 8. Provider

```ts
interface ModelProvider {
  generateJson(input: ModelJsonInput): Promise<ModelJsonResult>;
  generateText(input: ModelTextInput): Promise<ModelTextResult>;
}
```

| 实现 | 用途 | 行为 |
| --- | --- | --- |
| `MockProvider` | 单测 / CI / 无网络 | 输出确定、可注入固定值或纯函数、token 由字符数估算、latency 固定 |
| `OpenAICompatibleProvider` | 真实模型 | `POST {baseUrl}/chat/completions`；JSON 模式带 `response_format`；只依赖 `fetch` |

切换只由环境变量决定：

```bash
MODEL_PROVIDER=mock                # 默认
MODEL_PROVIDER=openai-compatible
MODEL_BASE_URL=https://api.example.com/v1
MODEL_NAME=your-model
MODEL_API_KEY=...                  # 只进请求头，不落库、不进日志
MODEL_TIMEOUT_MS=60000
```

错误分类（全部可安全落库）：`MODEL_NOT_CONFIGURED / MODEL_NETWORK_ERROR /
MODEL_TIMEOUT / MODEL_ABORTED / MODEL_HTTP_ERROR / MODEL_INVALID_RESPONSE`。
HTTP 429/5xx 可重试；4xx 与解析失败不可重试。

---

## 9. Agent 基础

```ts
interface AgentDefinition {
  name: string;           // 小写标识符
  promptVersion: string;  // 例如 1.0.0
  model: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  maxOutputTokens: number;
  rolePrompt: string;
}
```

- `AgentRegistry` 以 `name@promptVersion` 唯一注册，支持同 name 多版本；
- `AgentRunner`：输入校验 → 调 Provider → 输出严格校验；
  未声明字段默认拒绝，`additionalProperties` 默认 `false`；
- 校验失败只返回路径与原因，不回显字段值；
- AgentRunner 不访问数据库、不决定下一步；
- `DETERMINISTIC_TEST_AGENT` 只用于证明链路可运行，不进入生产注册表。

---

## 10. 安全与日志

- **权限边界**：作者侧 `create/get/cancel` 必须传 `authorId`（只来自会话），
  统一走 `requireOwnedWork`；非所有者与管理员一律 404。
  Worker 的 `claim/heartbeat/complete/fail` 是内部接口，不接受作者身份。
- **不新增公开 API**：A1-1 没有 HTTP 路由；未来 API 只能从会话取 `authorId`，
  不能接受请求体里的作者字段。
- **日志**：只允许 taskId / taskType / status / errorCode 等定位字段；
  禁止 input_snapshot、prompt、正文、模型原始错误、API Key。
- **模型一致性**：任务行记录的 provider/model 必须与 Worker 当前配置一致；
  不一致直接 `TASK_MODEL_CONFIG_MISMATCH`（不可重试），禁止静默换模型执行。
- **不落库**：API Key、完整 prompt、正文、响应正文。

---

## 11. 测试策略

| 层 | 方式 |
| --- | --- |
| Schema / Agent / Kernel / Provider | 纯单测，不联网、不连库 |
| 队列 / 租约 / 状态机 / 章节隔离 | 真实 PostgreSQL，每用例独立作品并清理 |
| Worker | 真实 PostgreSQL + 测试工作流（含 Agent 集成、心跳、取消、重试、崩溃恢复） |
| 迁移 | 全新空库执行全部 migration；既有表不动 |

A1-1 系列（含 A1-1-REV-01）新增 118 个测试；A1-2 系列（含 REV-01）新增 35 个；
既有 390 个测试不减少。workflow 包当前共 **153** 个测试。

---

## 12. A1-2 单章候选流水线

### 12.1 流水线（taskType = `chapter.draft`）

```
WorkerRunner
  └─ WorkflowKernel（固定 6 步，顺序不可由模型改变）
       1 assemble_context              工作流：确定性装配上下文 + task_contexts
       2 plan_chapter                  Planner Agent（planner.chapter@1.0.0）
       3 validate_and_freeze_contract  工作流：代码校验 + 事务冻结合同 → 章节 outlined
       4 write_draft                   Writer Agent（writer.chapter@1.0.0；开始前 → drafting）
       5 validate_draft                工作流：trim + 服务端字数（≥ 1200）
       6 persist_candidate             工作流：事务写候选 → 章节 in_review
```

- 每一步之前由 Kernel 统一检查 `status / cancel_requested_at / locked_by`；
- 3 / 4 / 6 是写入步骤：事务内 `SELECT ... FOR UPDATE` 锁任务行并再次确认
  `locked_by = 当前 Worker`，租约被抢走就立即停止，不写任何业务数据；
- 步骤成功写 `current_step`；任务终态仍是 `succeeded / failed / cancelled`，
  **不新增任务状态**（"候选就绪"由 `chapter_candidates` 的存在表达）。

### 12.2 Planner（planner.chapter@1.0.0，简称 planner-v1）

输入（确定性代码组装，不含 prompt）：

- 作品方向（规则包当前 schemaRef 的字段，标签 → 展示值）；
- 人物 / 境界 / 势力摘要（秘密类字段被剔除）；
- 章节号、标题、目标字数；写作风格参数。

输出严格 JSON：

```json
{
  "goal": "string",
  "mustInclude": ["string"],
  "mustNotInclude": ["string"],
  "characters": ["string"],
  "scenes": [
    { "purpose": "string", "location": "string", "conflict": "string", "outcome": "string" }
  ],
  "targetWords": 2500
}
```

代码校验（Schema 之后再做一遍）：

- `goal` trim 后非空；`scenes` 至少 1 个，四个字段 trim 后都非空；
- `targetWords` 必须是 2500–4000 的整数，且**必须等于本次上下文请求的目标字数**
  （Planner 不能自行改动）；
- `characters` 只能引用本次上下文中真实存在的人物（精确匹配 `name`），
  不允许新增未提供人物；空数组允许，但非空时必须全部合法；
- 数组项 trim 后不能为空，按原顺序去重；
- 未知字段由 Schema 直接拒绝；任何一项不满足 → **不可重试失败**，不写合同。

### 12.3 Writer（writer.chapter@1.0.0，简称 writer-v1）

输入：已冻结的合同、合同点名的人物摘要、境界摘要、风格参数、目标字数。
输出：`{ "text": "正文" }`（正文作为 JSON 字段返回，便于复用严格 Schema）。

代码校验：

- `text` 去首尾空白后按"非空白字符数"统计，少于 1200 → 不可重试失败，不写候选；
- `word_count` 永远由服务端计算，**不读取模型自报的字数**（Schema 也不允许该字段）；
- 超过 200,000 字符直接拒绝。

### 12.4 上下文装配（确定性 ContextBuilder）

固定优先级与 `rank`：

| 顺序 | context_type | 来源 | rank |
| --- | --- | --- | --- |
| 1 | `chapter` | 章节号 / 标题 / 目标字数 / 视角与节奏 | 1 |
| 2 | `character` | 当前作品未删除人物（不含 secret） | 100 + i |
| 3 | `realm_level` | 境界体系 | 200 + i |
| 4 | `faction` | 势力 | 300 + i |
| 5 | `work_direction` | 作品方向（ref_id = workId） | 400 |

- 只按 `work_id` 读取；章节额外校验 `chapter.work_id`，**不跨作品**；
- 只读当前 `schemaRef` 的属性；`secret` / `secretKnownBy` 永不进入摘要与模型输入；
- 人物引用的境界 / 势力会解析为名称后再给模型；
- **每类实体最多 50 条**（人物 / 境界 / 势力各自计算），顺序固定为
  `order_index asc → createdAt asc → id asc`；超过 50 条时只取前 50 条，
  并在 `task_contexts` 末尾追加一条 `context_type='context.truncated'`、
  `ref_id=null`、`rank=500` 的安全提示（只说明哪类被截断，不包含实体内容）；
- 不调用模型决定上下文、不做 RAG；
- 每条来源写入 `task_contexts`（snippet ≤ 500）；写入采用**同事务先删后插**，
  重试不会重复、也不会留下上一轮已失效的来源（`context.truncated` 的 `ref_id`
  为 NULL，不能依赖唯一键去重）。

### 12.5 合同与候选的数据边界

- `chapter_contracts`：`goal / must_include / must_not_include / scene_beats / target_words`；
  `scene_beats = { version, characters, scenes }`（人物名单与场景节拍同属计划）；
  `status` 只有 `frozen`；同一任务最多一份，同一章节按 `version_no` 递增；
- `chapter_candidates`：`content / word_count / structured_plan`；
  `structured_plan = { version, contractId, contractVersion, goal, ..., scenes, targetWords }`；
  `status` 只有 `candidate / adopted`（A1-3A 起；迁移由采纳事务完成）；
- `chapter_contracts` / `chapter_candidates` 用**复合外键**绑定
  `(work_id, chapter_id, generation_task_id)`：章节必须属于作品、合同必须属于同章同任务、
  候选必须引用同任务合同；
- 合同 / 候选写入、章节状态更新、审计在**同一事务**提交；审计只记 ids、版本、
  字数与状态，**不记 goal / 场景 / 正文 / prompt**；
- 两张表都有数据库级**不可变保护**：
  - `chapter_contracts`：`BEFORE UPDATE / BEFORE DELETE` 一律 `restrict_violation`；
  - `chapter_candidates`：`BEFORE DELETE` 一律拒绝；`BEFORE UPDATE` 只放行
    `candidate → adopted` 这一条迁移，其余（含 `adopted → candidate`、改正文 / 字数 /
    计划 / 归属 / 创建时间）全部拒绝；
  - 因此直接 SQL 也改不了合同、删不掉候选；正常重试只做 SELECT，不受影响；
- A1-2 **不建 `chapter_versions`**：候选不是正式正文。正式版本与采纳见 §13。

### 12.6 模型选择（AgentDefinition.model 允许为空）

- `AgentDefinition.model` 表示"任务角色希望使用的模型"，**允许为空**；
- `ModelProvider.defaultModel` 是 Provider 的默认模型（非空）：
  - `MockProvider` → `mock-model`（可通过构造参数覆盖）；
  - `OpenAICompatibleProvider` → 环境变量 `MODEL_NAME`；
- `AgentRunner.resolveModel(agent)`：
  - `agent.model` 非空 → 使用它（显式覆盖）；
  - 为空 → 使用 `provider.defaultModel`；
- 章节 Planner / Writer 的 `model` 都是空字符串：真实环境自动使用 `MODEL_NAME`，
  单测 / CI 使用 Mock 的默认模型，不会把 `mock-model` 带进生产；
- `llm_call_logs` 成功记录 Provider 返回的实际 `model`；失败记录
  `resolveModel()` 的结果，**不允许空字符串**。

### 12.7 重试幂等

同一个 `generation_task` 重试时：

1. 合同已存在 → `plan_chapter` **不调用 Planner**，直接复用冻结合同；
2. 候选已存在 → `write_draft` **不调用 Writer**，复用候选正文；
3. `persist_candidate` 看到候选已存在 → 不再插入、不再写候选审计；
4. 章节状态按需补齐（合同 → outlined，候选 → in_review），状态已到位则不重复审计；
5. `llm_call_logs` 只对应**实际发生**的模型调用：重试跳过 Planner 时不会多出 planner 日志。

### 12.8 章节状态

```
planned ──合同冻结──▶ outlined ──Writer 开始──▶ drafting ──候选写入──▶ in_review
   └────────────────────── 采纳候选（A1-3A）──────────────────────────┘
```

- 只允许向前推进，不降级；`finalized / abandoned` 不会被本流程覆盖；
- 失败 / 取消时停在最后一个已提交的里程碑：
  Planner 失败 → 仍为 `planned`；Writer 失败或取消 → `drafting`；
- 任何失败都不会产生候选，因此不存在"正式正文"被写一半的情况；
- 采纳候选时若章节仍是 `planned / outlined / drafting`，直接推进到 `in_review`；
  `finalized / abandoned` 拒绝采纳（`CHAPTER_STATE_INVALID_FOR_ADOPTION`）。

---

## 13. A1-3A：候选采纳与正式版本

### 13.1 采纳事务（`adoptChapterCandidate`）

```
adoptChapterCandidate({ workId, chapterId, candidateId, authorId, meta? })
  └─ runWorkWrite（作品级 advisory lock，与设定 / 物品事件 / 生成任务共用）
       1  事务内重读作品归属 —— authorId 只来自会话；他人作品 / 管理员 404
       2  SELECT 章节 FOR UPDATE（锁内读到 status）
       3  SELECT 候选 FOR UPDATE（WHERE id + work_id + chapter_id）
       4  幂等：候选已 adopted 且版本存在 → 直接返回既有版本（deduplicated=true）
       5  状态校验：候选必须 candidate；章节必须 planned/outlined/drafting/in_review
       6  version_no = max(version_no) + 1；parent_version_id = 上一正式版本
       7  INSERT chapter_versions（source='ai'，content / word_count 原样复制）
       8  UPDATE 候选 status = 'adopted'（带 status='candidate' 条件）
       9  章节 → in_review（已是 in_review 则保持），变化时写 chapter.status_changed
      10  写 chapter.candidate_adopted 审计
```

- 全部在**同一个事务**：任何一步失败（包含审计写入失败）整体回滚，
  不会出现"候选 adopted 但无版本"或"有版本但章节没推进"的半成品；
- 候选正文与字数**原样复制**，服务层不改写、不 trim；正式版本正文与候选逐字节一致；
- 审计 detail 只含 `workId / chapterId / candidateId / versionId / versionNo / wordCount`，
  不含正文、goal 或 prompt；
- `meta` 是为 A1-3B 的 HTTP 层预留的请求追踪字段：**不落库、不进审计、不参与幂等**，
  采纳结果只由 `(workId, chapterId, candidateId)` 决定。

### 13.2 幂等与并发

| 场景 | 结果 |
| --- | --- |
| 同一候选重复采纳 | 返回既有版本，`deduplicated=true`；不新增版本、不重复审计（章节后来被定稿也不影响） |
| 同一候选并发采纳 | 作品级锁串行化：后到请求看到 `adopted` 后返回既有版本；`source_candidate_id` 部分唯一兜底，最多 1 个版本 |
| 同章节不同候选并发采纳 | 版本号在锁内按 `max+1` 分配，得到 1、2；`UNIQUE(chapter_id, version_no)` 兜底 |
| 候选已 adopted 但版本缺失 | `CHAPTER_VERSION_CONFLICT`（409）：只能是被绕过服务层的写入破坏 |

### 13.3 错误码

| 错误码 | HTTP | 触发 |
| --- | --- | --- |
| `CHAPTER_CANDIDATE_NOT_FOUND` | 404 | 候选不存在，或不在该作品该章节（含跨作品 / 跨章节） |
| `CHAPTER_CANDIDATE_NOT_ADOPTABLE` | 409 | 候选状态已不是 `candidate` |
| `CHAPTER_VERSION_CONFLICT` | 409 | 版本号 / 来源候选唯一冲突，或 adopted 候选缺版本 |
| `CHAPTER_STATE_INVALID_FOR_ADOPTION` | 409 | 章节处于 `finalized` / `abandoned` |
| `NOT_FOUND` | 404 | 作品或章节不属于当前作者（管理员同样 404） |
| `CONCURRENT_MODIFICATION` | 409 | 死锁 / 序列化失败（可重试） |

A1-3A **没有新增 HTTP 路由**；错误码已同时加入 `packages/auth` 与 `apps/web` 的文案表，
A1-3B 直接使用，不再遗漏。

### 13.4 数据边界

- `chapter_versions` 是**正式正文**，append-only（`BEFORE UPDATE / DELETE` 拒绝），
  修订只能追加新版本；
- `source_candidate_id` 部分唯一：一个候选最多生成一个正式版本；
- 复合外键保证"章节属于作品、来源候选与父版本同章节同作品"；
- `source` 目前只写 `ai`；`human`（人工撰写）留给 A1-B；
- 候选状态只允许 `candidate → adopted`，`adopted → 其它` 与删除始终拒绝；
- **没有**版本恢复、差异对比、采纳 UI、`apps/worker` 常驻循环。

---

## 14. A1-3B：章节 / 生成任务 / 候选 / 采纳 HTTP API

> 本轮**只有后端接口与前端客户端函数**：没有章节 UI、没有编辑器、没有 `human` 版本、
> 没有版本恢复 / diff、没有 Reviewer / RAG，也没有启动 `apps/worker` 常驻循环。

### 14.1 路由清单

全部在 `/api/works/:workId/...` 下；写接口一律校验 Origin，身份只来自会话 Cookie。

| 方法 | 路径 | 说明 | 成功 |
| --- | --- | --- | --- |
| POST | `/chapters` | 创建章节（`chapterNo` + `title`） | 201 `{ chapter }` |
| GET | `/chapters/:chapterId` | 章节 + 最新任务摘要 + 候选摘要列表 | 200 `{ chapter, latestTask, candidates }` |
| POST | `/chapters/:chapterId/generate` | 提交 `chapter.draft` 任务 | 201（新建）/ 200（幂等命中）`{ task }` |
| GET | `/generation-tasks/:taskId` | 任务状态 | 200 `{ task }` |
| POST | `/generation-tasks/:taskId/cancel` | 请求取消 | 200 `{ task }` |
| GET | `/chapters/:chapterId/candidates/:candidateId` | 候选正文 + 计划 | 200 `{ candidate }` |
| POST | `/chapters/:chapterId/candidates/:candidateId/adopt` | 采纳候选 | 201（首次）/ 200（重复）`{ version }` |

### 14.2 请求 / 响应 DTO

**创建章节**（严格白名单 `chapterNo / title`）：

```jsonc
// 请求
{ "chapterNo": 1, "title": "初入青云" }
// 响应（201）
{ "chapter": { "id", "workId", "chapterNo", "title", "status": "planned", "createdAt", "updatedAt" } }
```

- `status` / `createdAt` / `authorId` 都不接受客户端提交；
- 章号在作品内唯一，重复 → `409 CHAPTER_NO_TAKEN`；
- 审计 `chapter.created` 的 detail 只有 `workId / chapterId / chapterNo`。

**提交生成任务**（严格白名单 `requestId / targetWords / style`）：

```jsonc
// 请求
{ "requestId": "<uuid>", "targetWords": 3000,
  "style": { "tone": "克制", "pointOfView": "第三人称限知", "pacing": "中速" } }
// 落库 input_snapshot（只有这两个字段）
{ "targetWords": 3000, "style": { "tone": "克制", "pointOfView": "第三人称限知", "pacing": "中速" } }
```

- `provider` / `model` **只来自服务端配置**：`MODEL_PROVIDER` 决定 Provider，
  实际模型名取 `provider.defaultModel`（OpenAI 兼容 = `MODEL_NAME`，Mock = `mock-model`）；
- 客户端提交 `provider` / `model` / `authorId` / `status` / `workId` / `inputSnapshot`
  一律 400；
- 同 `requestId` 同内容 → 200 + 同一任务（`created=false`）；
  异内容 → `409 TASK_REQUEST_CONFLICT`。

**任务摘要**（GET / cancel）：`id / chapterId / status / currentStep / attemptCount /
maxAttempts / cancelRequestedAt / errorCode / errorMessage / createdAt / updatedAt`。

刻意**不返回** `inputSnapshot` / `inputHash` / `requestId` / `lockedBy` / `leaseUntil` /
`heartbeatAt` / `provider` / `model`：这些是调度与幂等内部字段。

**候选详情**：`id / chapterId / contractId / status / wordCount / content /
structuredPlan / createdAt`；已 `adopted` 的候选仍可读取（确认正式版本来源）。

**采纳**（严格白名单，只允许可选的 `requestId`）：

```jsonc
// 请求
{ "requestId": "trace-only" }
// 响应
{ "version": { "versionId", "versionNo", "wordCount", "chapterStatus", "deduplicated" } }
```

- **不返回正文**，正文由后续章节 / 版本读取接口提供；
- `requestId` 只用于追踪，不参与幂等（幂等由 `(workId, chapterId, candidateId)` 决定）；
- 首次采纳 201，重复采纳 200 + `deduplicated=true`；
- 章节 `finalized / abandoned` → `409 CHAPTER_STATE_INVALID_FOR_ADOPTION`。

### 14.3 归属与权限

| 场景 | 结果 |
| --- | --- |
| 未登录 / 会话失效 | 401 `UNAUTHENTICATED` |
| 管理员调用任意章节接口 | 403 `FORBIDDEN`（`requireAuthorSession` 只放行 author） |
| 他人作品（含任务、候选、采纳） | 404 `NOT_FOUND`（不区分"不存在"与"不属于你"） |
| 跨章节候选 | 404 `CHAPTER_CANDIDATE_NOT_FOUND` |
| 写接口缺 Origin | 403 `INVALID_ORIGIN` |
| 未知字段 / 非法参数 | 400 `VALIDATION_FAILED` |
| 其它异常 | 500 `INTERNAL_ERROR`，不回显原始异常 |

### 14.4 与工作流的分工

HTTP 层只做四件事：**会话与 Origin 校验 → 请求体白名单 → 调用服务层 → 映射错误码**。
它不生成正文、不决定上下文、不推进章节状态：

- 任务创建后停在 `queued`，由 Worker（`WorkerRunner`）领取执行；
- 候选由 `chapter.draft` 工作流写入，HTTP 层只读；
- 采纳调用 `adoptChapterCandidate`（作品锁 + 行锁 + 同事务审计），HTTP 层不重复实现幂等。

### 14.5 前端客户端

`apps/web/src/lib/api.ts` 新增：`ChapterSummary` / `ChapterDetail` /
`GenerationTaskSummary` / `ChapterCandidateDetail` / `ChapterVersionSummary` 类型与
`createChapter` / `fetchChapter` / `startChapterGeneration` / `fetchGenerationTask` /
`cancelGenerationTask` / `fetchChapterCandidate` / `adoptChapterCandidate` 函数。
本轮**没有页面**：客户端函数只被测试与后续 A1-4 的工作台使用。

### 14.6 章节状态边界（生成与采纳统一）

| 章节状态 | 提交生成任务 | Worker 执行 | 采纳候选 |
| --- | --- | --- | --- |
| `planned / outlined / drafting / in_review` | ✅ 201 | ✅ 正常推进 | ✅（推进到 `in_review`） |
| `finalized / abandoned` | ❌ 409 `CHAPTER_STATE_INVALID_FOR_GENERATION` | ❌ 不可重试 `TASK_INPUT_INVALID` | ❌ 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION` |

**`startChapterDraft` 的判定顺序（幂等优先）**

```
规范化 workId / chapterId / requestId
  → 校验作品归属（他人作品 404）
  → 查 (workId, requestId) 是否已有任务
       ├─ 有：跳过章节状态检查，交给 createGenerationTask 比较 input_hash
       │       ├─ 同内容 → 200 + 既有任务（不新增、不重复审计）
       │       └─ 异内容 → 409 TASK_REQUEST_CONFLICT
       └─ 无：检查章节存在且处于开放状态
               ├─ finalized / abandoned → 409 CHAPTER_STATE_INVALID_FOR_GENERATION
               └─ 通过 → 创建任务
```

- **requestId 幂等优先于章节状态检查**：已存在同 `(workId, requestId)` 的任务时，
  即使章节随后被定稿 / 废弃，同内容重试仍返回原任务、异内容仍报
  `TASK_REQUEST_CONFLICT` —— 不会因为章节关闭把"重试"变成另一种错误；
- **只有新请求受章节关闭限制**：关闭态不建 `generation_task`、不写审计；
- **不绕过 `input_hash`**：幂等路径不自己比较内容，统一走 `createGenerationTask`，
  避免两条路径的指纹口径漂移；
- **Worker 第二道闸门**（覆盖"新请求创建过程中章节被并发关闭"的竞态）：
  - `buildChapterDraftContext` 读到关闭态 → 抛 `TASK_INPUT_INVALID`（不可重试），
    任务 `failed`，不冻结合同；
  - `ensureChapterStatus` 不再"静默保持原状"：读到关闭态直接抛错，
    防止合同冻结 / 候选写入越过定稿；
- **统一白名单**：生成与采纳共用 `types.ts` 的 `isChapterOpenForGeneration`
  （`planned / outlined / drafting / in_review`）；采纳的错误码保持独立
  （`CHAPTER_STATE_INVALID_FOR_ADOPTION`），已在 `adopted` 的候选在关闭章节重复采纳
  仍返回既有版本（幂等分支先于状态检查，行为未变）；
- **不自动重开**：已定稿章节不会因为生成请求被改回开放态；重新打开属于后续功能；
- 允许状态在生成过程中不受影响：`drafting / in_review` 直接进入流程，
  终态仍是 `in_review`。

---

## 15. A1-3C：Worker 常驻运行与后端闭环

### 15.1 启动装配

`apps/worker/src/index.ts` 的顺序固定：

```
读取 Worker 运行配置（非法 → 安全错误 + 退出码 1）
  → 构造 Provider（唯一一次）+ WorkflowRegistry
  → 注册 chapter.draft（createChapterDraftWorkflow({ db, provider })）
  → 构造 supervisor（初始 starting）
  → 启动 /healthz HTTP 服务（读取 supervisor 快照，fail-closed）
  → supervisor.run()：直接调用 runOnce()
```

- `apps/worker/src/config.ts`：只读环境变量，纯函数、可单测；
- `apps/worker/src/runtime.ts`：`createWorkerRuntime(db, env)` 负责装配，不监听端口、
  不连数据库；测试可注入 Provider 工厂验证"只构造一次"；
- `apps/worker/src/supervisor.ts`：状态机、退避、可中断 sleep；
- `apps/worker/src/loop-errors.ts`：瞬态/永久错误分类与安全 code；
- `apps/worker/src/index.ts`：进程生命周期（启动 / 信号 / 异常）。

### 15.2 运行配置

| 变量                  | 默认   | 校验                                             |
| --------------------- | ------ | ------------------------------------------------ |
| `WORKER_ID`           | 自动   | 可选；1..128 字符；空白视为未设置                |
| `WORKER_LEASE_MS`     | 30000  | 100..3600000 的整数                              |
| `WORKER_HEARTBEAT_MS` | 租约/3 | 1..600000；显式设置时必须**严格小于**租约        |
| `WORKER_POLL_MS`      | 1000   | 1..600000 的整数                                 |
| `WORKER_SWEEP_MS`     | 5000   | 1..600000 的整数                                 |
| `WORKER_PORT`         | 3001   | 1..65535 的整数                                  |
| `MODEL_PROVIDER`      | mock   | `mock` / `openai-compatible`（web 必须同值）     |

只接受十进制整数：`1.5`、`1e3`、空串以外的非数字写法一律拒绝。
错误只含字段名与范围，不回显同环境的其它变量（包括 `MODEL_API_KEY`、`DATABASE_URL`）。

### 15.3 provider/model 预检

`claimNextTask` 之后、启动 heartbeat / Kernel 之前：

```
task.provider === provider.name
且 task.model === provider.defaultModel ?
  ├─ 是 → 正常执行（心跳 → Kernel 固定 6 步）
  └─ 否 → failTask(retryable=false, TASK_MODEL_CONFIG_MISMATCH)
          不启动心跳、不调用 Agent、不写合同/候选/上下文
          返回 failed（若已有取消请求，仍按取消优先返回 cancelled）
```

- 错误码：`TASK_MODEL_CONFIG_MISMATCH`（不可重试）；
  它只出现在任务行 / 任务摘要（`errorCode` + 安全 `errorMessage`），
  不是 HTTP 路由错误码，不会作为 API 的 4xx 响应返回；
- 安全文案：**任务模型配置已变化，请重新提交生成任务**；
- 不允许"静默用当前模型重跑"：换模型会改变产物，必须由作者重新提交；
- 预检只比较 `name / defaultModel`，不读取也不记录 Key 或 prompt；
- 任务信封 `WorkflowTaskEnvelope` 新增 `provider` / `model` 两个字段，
  由 Worker 从任务行填充，Kernel 只透传。

### 15.4 循环状态、错误分类与关闭

**状态机**

```
starting ──runOnce 正常返回──▶ ready
   │                              │
   │ 瞬态错误                      │ 瞬态错误
   ▼                              ▼
retrying ──runOnce 正常返回──▶ ready
   │
   │ 永久错误
   ▼
failed ──▶ 进程退出 1
任意状态 ──stop()──▶ stopping ──▶ 健康端口关闭 ──▶ 退出 0
```

| 状态       | 进入条件                                 | `/healthz`           |
| ---------- | ---------------------------------------- | -------------------- |
| `starting` | 进程已启动，尚未完成第一次 `runOnce`     | **503**（error）     |
| `ready`    | 至少一次 `runOnce` **正常返回**          | 200（ok）            |
| `retrying` | 瞬态基础设施错误，退避等待中             | **503**（error）     |
| `stopping` | 收到 SIGTERM / SIGINT，正在关闭          | 200（degraded/warn） |
| `failed`   | 永久错误，进程即将以退出码 1 退出        | **503**（error）     |

`runOnce` 正常返回的 `idle / succeeded / retried / failed / cancelled / lease-lost`
全部算**循环健康**：`consecutiveFailures` 归零、`errorCode` 清空、`nextRetryMs` 清空、
`lastSuccessAt` 更新。任务级失败不是循环失败。

快照字段（`WorkerLoopSnapshot`）只有：`state / consecutiveFailures / errorCode /
nextRetryMs / lastSuccessAt`；不含 message、prompt、正文、Key、连接串。

**瞬态 vs 永久**（`isRetryableWorkerLoopError`）

| 分类 | 条件 | 行为 |
| --- | --- | --- |
| 瞬态 | `PrismaClientInitializationError`；P1001 / P1002 / P1008 / P1017 / P2021 / P2024；原始查询缺表 `42P01`（统一映射 `P2021`）；SQLSTATE 57P01 / 57P03；`ECONNREFUSED` / `ECONNRESET` / `ETIMEDOUT` / `EPIPE` / `ENOTFOUND` / `EHOSTUNREACH` / `ENETUNREACH` / `EAI_AGAIN`；显式 `RetryableWorkerLoopError` | `retrying`，1s → 2s → 4s → 5s（上限） |
| 永久 | P2022 缺列；其它 Prisma 已知请求错误；`PrismaClientUnknownRequestError`；所有 `WorkflowError`（业务错误，循环级不重试）；`TypeError` / `ReferenceError` / 断言错误 / 未知异常 | `failed`，记录稳定 code，进程退出 1 |

**空库启动**：`generation_tasks` 不存在时：
进程不退出 → `retrying` → `/healthz` **503** → 日志只记 `P2021`（映射后）；
迁移完成后下一轮 `runOnce` 正常返回 → `ready` → 200。
若运行期发现 P2022 缺列或未知代码错误 → `failed` + 退出 1，不无限重试。

**SIGTERM / SIGINT**：

```
supervisor.stop()（先置 stopping，唤醒退避 sleep，不再启动新一轮 runOnce）
  → server.close()（健康检查端口释放）
  → 等待 in-flight runOnce 退出
  → disconnectPrisma()
  → process.exit(0)
```

总时限 15 秒；超时强制退出（未完成任务的租约由其它 Worker 回收，语义与进程崩溃一致）。

**未捕获异常 / 未处理的 Promise 拒绝**：只打印稳定错误码
（`safeWorkerLoopErrorCode`）并退出码 1；启动配置错误只打印字段与固定文案。
任何路径都不打印原始异常消息（可能含连接串）、prompt、正文或任务快照。

### 15.5 后端端到端测试

`apps/web/test/chapter-backend-e2e.test.ts`，真实 PostgreSQL + MockProvider：

```
POST /chapters                                  创建章节
POST /chapters/:id/generate                    创建 chapter.draft 任务（provider=mock/model=mock-model）
WorkerRunner.runOnce()                         领取 → 预检 → Planner → 合同 → Writer → 候选
GET  /generation-tasks/:taskId                 轮询到 succeeded
GET  /chapters/:chapterId                      latestTask=succeeded + 候选摘要
GET  .../candidates/:candidateId               正文 = DRAFT（≥1200 字）
（持有作品锁）POST 采纳 + POST 创建章节          两个写操作都阻塞 → 证明共用同一把 work lock
POST .../adopt                                 201，versionNo=1，chapter in_review
再次 POST .../adopt                            200，deduplicated=true，版本数仍为 1
```

- 候选正文与正式版本逐字节一致，`source='ai'`、`source_candidate_id` 指向候选；
- `llm_call_logs` 恰好两条（planner / writer），无正文；
- 结束时该作品无 `queued / processing` 残留。

### 15.6 安全边界

- Worker 不监听业务 HTTP 请求、不接收请求正文，只提供 `/healthz`；
- Worker 的 Prisma 客户端关闭自身日志（`log: []`）：数据库原始错误（含表名、
  连接串片段）不进入 stdout/stderr，只由 supervisor 记录稳定 code；
- 任务快照 / prompt / 正文 / Key 不写日志；
- Agent 调用日志仍只写 token / 延迟 / 成功标志 / 稳定错误码；
- 管理员不是作者，仍无任务执行入口；没有新增公开执行接口；
- `llm_call_logs` 与 `task_contexts` 只由 Worker 内部写，HTTP 层不暴露。

### 15.7 健康检查

- `/healthz` 结构不变：`service / version / stage / status / components / uptimeSeconds`；
- 组件固定为 `worker`（恒 `ok`）、`queueLoop`（循环快照）、`database`（探测结果）；
- `queueLoop` 映射：`ready → ok`；`starting / retrying / failed → error`；
  `stopping → degraded`；
- **未 ready（starting / retrying / failed）一律 HTTP 503**，包括"数据库 ping 正常但
  循环 retrying"的情况，避免假健康；
- 迁移完成 / 连接恢复 → 循环 ready → `/healthz` 自动回到 200；
- `queueLoop.detail` 只含 `state / failures / code / nextRetryMs`，不含原始错误；
- 未接入 supervisor 时 fail-closed（`WORKER_LOOP_STATE_UNAVAILABLE` → 503）；
- 数据库不可用 → 整体 `error` + HTTP 503，`detail` 只保留 Prisma 错误首行，不含连接串；
- 停止信号后端口释放，旧连接不会挂住进程；
- compose 的 worker healthcheck 与 Caddy `/worker/healthz` 行为不变。

### 15.8 测试

- A1-3C：worker 27 / workflow 4 / web 后端 e2e 1；
- A1-3C-REV-01：worker 新增 34（错误分类 14 / supervisor 14 / 健康检查 5 /
  空库恢复 1），workflow 与 web 不变；
- 全量单测 **651**（web 160 / workflow 176 / worker 63 / shared 15 / db 10 /
  auth 95 / works 132）；浏览器 E2E 仍为 **67**，本阶段未改 UI。

---

## 16. A1-4A：章节工作台（已完成）

- 章节列表与创建、章节工作台（生成 / 轮询 / 取消 / 候选预览 / 采纳 / 正式阅读）；
- 只读 API：章节列表、版本摘要、版本正文；
- 与 A1-4B 的边界：**没有**编辑器、`human` 版本、diff / 恢复。

## 17. A1-4B-A：人工章节版本保存

> 本轮**只有服务层与 HTTP API**（+ 前端客户端函数）：没有 Markdown 编辑器、
> 没有版本恢复 / diff、没有局部重写，也不写候选表。

### 17.1 路由与 DTO

| 方法 | 路径 | 说明 | 成功 |
| --- | --- | --- | --- |
| POST | `/api/works/:workId/chapters/:chapterId/versions` | 保存人工版本 | 201 `{ version }` |

**严格白名单**：`content`（string）、`baseVersionId`（string \| null）。

```jsonc
// 请求（首版）
{ "content": "……", "baseVersionId": null }
// 请求（基于当前最新版本）
{ "content": "……", "baseVersionId": "<当前最大版本的 id>" }
// 响应（201，**不含正文**）
{ "version": { "versionId", "versionNo", "wordCount", "source": "human",
               "parentVersionId", "chapterStatus" } }
```

- `source` / `versionNo` / `createdBy` / `chapterId` / `workId` / 任何时间戳提交即 400；
- `baseVersionId` **必须显式出现**：漏传 → 400（不能默认成 null），
  `null` 表示"预期章节还没有正式版本"；
- 写接口校验 Origin；只允许作品作者（他人作品 404、管理员 403、未登录 401）；
- 请求体上限放宽到 150 万字符（正文可到 20 万字符，JSON 转义会放大长度），
  长度校验仍由服务层统一报 `CHAPTER_CONTENT_INVALID`。

### 17.2 事务与并发（`saveHumanChapterVersion`）

```
runWorkWrite（作品级 advisory lock）
  → requireOwnedWork
  → SELECT … FROM chapters WHERE id=? AND work_id=? FOR UPDATE
  → 读当前最大版本 latest
  → baseVersionId 与 latest 比对：不一致 → 409（绝不 last-write-wins）
  → 插入 chapter_versions(version_no = latest.version_no + 1,
        source='human', source_candidate_id=NULL,
        parent_version_id=baseVersionId, created_by=作者)
  → 章节 status → in_review
  → 审计 chapter.version_created
```

- **同 base 并发**：作品锁 + 章节行锁把写入串行化，第一个提交后第二个读到的
  latest 已变 → 恰好一个 201、一个 409，只新增一个版本；
- **不同 base 并发**：`baseVersionId=null` 且已有版本 → 直接 409；
  版本号只由 `max+1` 决定，不会跳号，也不会覆盖旧版本；
- 唯一约束（`chapter_id + version_no`）与死锁分别翻译成
  `CHAPTER_VERSION_CONFLICT` 与 `CONCURRENT_MODIFICATION`（都可重试）。

### 17.3 章节状态

| 保存前 | 保存后 | 说明 |
| --- | --- | --- |
| `planned` / `outlined` / `drafting` / `in_review` | `in_review` | 推进或保持 |
| `finalized` | `in_review` | 定稿后修订：允许保存，章节回到待定稿 |
| `abandoned` | 不变 | 拒绝：`409 CHAPTER_STATE_INVALID_FOR_SAVE` |

白名单见 `SAVE_CHAPTER_STATUSES` / `isChapterOpenForSave`（新增状态默认拒绝）。

### 17.4 正文校验

- 服务端 `trim` 后判断：空 → 拒绝；
- 大于 200000 字符 → 拒绝（与数据库 CHECK 一致）；
- 少于 1200 个非空白字符（`countWords`，与 AI 候选同一口径）→ 拒绝；
- 三类统一 `400 CHAPTER_CONTENT_INVALID`，文案「章节正文不合法，请检查字数和内容」；
  不回显正文、不提示差多少字；
- `wordCount` 由服务端按 `trim` 后的正文重新计算，**不接受客户端提交**。

### 17.5 审计

`chapter.version_created`，detail **只有**
`workId / chapterId / versionId / versionNo / source / wordCount / parentVersionId`；
不含正文、不含 prompt。审计失败 → 整个事务回滚（版本与章节状态一起回退）。

### 17.6 错误码

| 错误码 | HTTP | 触发 |
| --- | --- | --- |
| `CHAPTER_CONTENT_INVALID` | 400 | 正文空白 / 过短 / 超长 |
| `CHAPTER_VERSION_CONFLICT` | 409 | `baseVersionId` 不是当前最大版本，或版本号唯一冲突 |
| `CHAPTER_STATE_INVALID_FOR_SAVE` | 409 | 章节已废弃 |
| `CONCURRENT_MODIFICATION` | 409 | 数据库死锁 / 序列化失败（可重试） |
| `NOT_FOUND` | 404 | 作品 / 章节不属于当前作者 |

### 17.7 编辑器与后续阶段

A1-4B-B 已在本契约之上提供 **Markdown 人工编辑器**（章节工作台「正式版本」区）：
textarea 纯文本编辑、实时非空白字符数、`Ctrl/Cmd+S` 保存、dirty 取消确认、
冲突后「载入最新版本」、无版本时手写首版。编辑器只调用本节的
`POST /chapters/:chapterId/versions`，**不新增服务端契约**；字数仍由服务端重算。

**仍不提供**：版本 diff、历史版本恢复、局部重写、定稿流程按钮（A1-4B-C）。
人工版本 append-only（数据库触发器兜底），旧版本永久保留。

## 18. A1-4B-C-A：章节正式版本 diff

> 只读服务 + 只读 HTTP API。**没有** diff UI、历史版本恢复、定稿流程、局部重写，
> 也**没有**新迁移（沿用 `20261104030000_a1_chapter_versions`）。

### 18.1 路由与 DTO

| 方法 | 路径 | 说明 | 成功 |
| --- | --- | --- | --- |
| GET | `/api/works/:workId/chapters/:chapterId/versions/diff?fromVersionId=&toVersionId=` | 两个正式版本的行级差异 | 200 `{ diff }` |

- **query 白名单**：只允许 `fromVersionId` / `toVersionId`，出现其它参数 → 400；
- 两个参数都必须**恰好出现一次**：漏传、空值、重复传参一律 400
  `VALIDATION_FAILED`（不做"取第一个 / 取最后一个"的隐式兜底）；
- UUID 形态由服务层 `normalizeUuid` 校验（非法 → 400）；
- GET 只读，**不校验 `Origin`**（写接口才需要）；
- 两个 id 可以相同（对比自己），不是错误。

```jsonc
// 响应（200，**不含完整正文**）
{
  "diff": {
    "fromVersion": { "id", "versionNo", "source", "wordCount" },
    "toVersion":   { "id", "versionNo", "source", "wordCount" },
    "lines": [
      { "kind": "equal",   "oldLineNo": 1,    "newLineNo": 1,    "text": "第一行" },
      { "kind": "removed", "oldLineNo": 2,    "newLineNo": null, "text": "旧句子" },
      { "kind": "added",   "oldLineNo": null, "newLineNo": 2,    "text": "新句子" }
    ],
    "stats": { "added": 1, "removed": 1, "unchanged": 1 }
  }
}
```

**行模型**（方向 `from → to`）：

| `kind` | `oldLineNo` | `newLineNo` | 含义 |
| --- | --- | --- | --- |
| `equal` | 有 | 有 | 两侧同一行（行号可能因前文增删而不同） |
| `removed` | 有 | `null` | 只在旧版本 |
| `added` | `null` | 有 | 只在新版本 |

- 行号从 1 起，按各自版本独立计数；
- `text` 不含换行符；
- `stats` 由 `lines` 统计得出：`unchanged` 是 `equal` 条数，不是"相同字符数"。

### 18.2 算法与确定性

```
splitDiffLines：CRLF / CR → LF，按 \n 切分，去掉末尾换行产生的空元素
  → 去公共前缀 / 后缀
  → 中间段 Myers O(ND) 最短编辑脚本
  → 回溯还原 equal / added / removed
  → summarizeDiff 统计
```

- **换行归一化**：`"a\r\nb"`、`"a\rb"`、`"a\nb"` 视为同一组行；
  `"a\n"` 与 `"a"` 无 diff 行（章节正文里末尾换行不是内容差异）；
- **中间空行保留**：`"a\n\nb"` 是 3 行，中间那行是空字符串；
- 中文与 emoji **按整行字符串比较**，不按 UTF-16 码元拆分（不会切坏代理对）；
- **确定性**：公共前后缀 + Myers 固定 tie-break，同样输入必得同样输出，
  与"请求次数 / 已有多少版本"无关；
- **方向性**：交换 `from` / `to` 后 `added` 与 `removed` 互换，行号各自从 1 重新计。

### 18.3 规模边界

| 常量 | 值 | 超限行为 |
| --- | --- | --- |
| `MAX_DIFF_CONTENT_CHARS` | 200000 | 400 `CHAPTER_DIFF_TOO_LARGE` |
| `MAX_DIFF_LINES_PER_SIDE` | 20000 | 400 `CHAPTER_DIFF_TOO_LARGE` |
| `MAX_DIFF_EDIT_DISTANCE` | 500 | **不报错**，中间段退化为"整段删除 + 整段新增" |

- 20 万字符与数据库 `chapter_versions_content_length_check` 一致，
  即正常保存过的正文不会因为字符数被 diff 拒绝；
- 行数上限防的是"20 万字符塞进极多短行"导致的行数组膨胀；
- 退化策略保证**有界**：编辑距离超限时不再追求最小脚本，但结果仍然确定、
  仍然可解释（该段标为全删 + 全增），不会挂起或耗尽内存；
- 以上均为内存计算，不落库、不写日志、不截断正文。

### 18.4 归属、权限与信息隐藏

```
requireOwnedWork(workId, authorId)          -- 他人作品 → 404
requireChapterInWork(workId, chapterId)     -- 章节不属于该作品 → 404
findMany({ where: { workId, chapterId, id: { in: [from, to] } } })
```

- 版本查询**同时**带 `workId + chapterId`：跨作品、跨章节、不存在的 id
  统一 404「版本不存在」，不泄露"这个 id 是否存在于别处"；
- 先校验作品归属再查版本，因此他人作品不会走到版本层；
- 未登录 401；管理员（非作者）403；
- 响应与错误体都不含正文片段、作者 id、数据库错误信息。

### 18.5 只读语义

- 单次 `findMany`，只 `select` `id / versionNo / source / wordCount / content`；
- 不写审计、不新增 / 修改 `chapter_versions`、不改章节状态、不动 `updated_at`；
- 正文只在内存中参与比较，不进入日志、不进入响应。

### 18.6 错误码

| 错误码 | HTTP | 触发 |
| --- | --- | --- |
| `VALIDATION_FAILED` | 400 | query 缺参 / 重复 / 空值 / 未知参数 / 非法 UUID |
| `CHAPTER_DIFF_TOO_LARGE` | 400 | 字符数 > 200000 或单侧行数 > 20000 |
| `NOT_FOUND` | 404 | 作品 / 章节不属于当前作者，或版本不属于该章节 / 作品 / 不存在 |
| `UNAUTHORIZED` | 401 | 未登录 |
| `FORBIDDEN` | 403 | 非作者（含管理员）访问他人作品 |

### 18.7 后续阶段

A1-4B-C-B 承接：diff 视图 UI（并列 / 行级高亮）、历史版本恢复为新版本、
恢复前确认、定稿流程。本节的服务契约即为 UI 的唯一数据来源，
**恢复不得原地改写旧版本**（`chapter_versions` append-only）。

## 19. A1-4B-C-B：版本对比 UI 与历史版本恢复

> 本轮完成 diff 的**前端消费**与**历史版本恢复**（服务 + API + UI）。
> 不实现定稿流程、不删除 / 覆盖历史版本、不做 diff 内局部编辑、
> 不修改 `chapter_versions` 表结构、不新增 migration。

### 19.1 版本对比 UI（只读）

正式版本区的「版本对比」按钮**按需展开**：折叠态不渲染面板、不预取 diff，
点击后才用默认组合请求一次。

| 行为 | 规则 |
| --- | --- |
| 默认选择 | 目标 = 列表第一个（最新版本）；起始 = 第二个（上一版）；**只有一个版本时自己比自己** |
| 切换选择器 | 立即清空旧结果并重新请求；响应按"最近一次选择"校验，被后发请求顶掉的结果直接丢弃 |
| 结果 | 两侧版本元信息（版本号 · 来源 · 字数）、`stats` 中文统计、行列表 |
| 行展示 | 双列行号（`·` 占位）+ 中文标签（`新增` / `删除`）+ 文本；`equal` 无标签 |
| 空 diff | `stats.added === 0 && stats.removed === 0` → 「两个版本内容一致。」 |
| 错误 | `CHAPTER_DIFF_TOO_LARGE` 显示稳定文案；404 / 会话错误走既有统一处理 |
| 只读 | 不改当前选中版本、不打开编辑器、不写 URL / localStorage / sessionStorage |
| 渲染安全 | 行文本用 React 文本节点（`{line.text}`），**不使用** `dangerouslySetInnerHTML` |
| 移动端 | 390×844 选择器竖排、行内文本 `pre-wrap + overflow-wrap: anywhere`、diff 区纵向滚动；不横向撑破 |

**严格解析**（`apps/web/src/lib/chapter-diff-view.ts`）：
逐字段校验版本元信息 / 行 / 统计；`kind` 与两侧行号必须自洽
（`equal` 两侧都有、`removed` 只有旧侧、`added` 只有新侧）；
`stats` 必须与 `lines` 实际条数一致。任何不一致都按 `INTERNAL_ERROR` 拒绝，
**不渲染半截结果**。

### 19.2 恢复契约（服务）

`restoreChapterVersion({ db, authorId, workId, chapterId, sourceVersionId, baseVersionId })`

```
runWorkWrite（作品级 advisory lock）
  → requireOwnedWork
  → SELECT … FROM chapters WHERE id=? AND work_id=? FOR UPDATE
  → 读 sourceVersion（必须同 workId + chapterId，否则 404）
  → 读 latest（versionNo desc）
  → baseVersionId !== latest.id → 409 CHAPTER_VERSION_CONFLICT
  → sourceVersionId === latest.id → 409 CHAPTER_VERSION_ALREADY_LATEST
  → 插入新版本（content / wordCount 原样复制，source='human'，
        parent_version_id=baseVersionId，version_no=latest+1）
  → 章节 status → in_review（复用人工保存的推进逻辑）
  → 审计 chapter.version_restored
```

- **旧版本只读**：恢复只新增一行，`chapter_versions` 的不可变触发器照常生效；
- **不重算字数**：`word_count` 与 `content` 一起从来源版本复制（来源已通过保存校验）；
- **baseVersionId 必须非空**：恢复永远基于"当前最大版本"，`null` 在 HTTP 层直接 400；
- 同一章节的保存 / 恢复 / 采纳共用同一把作品锁与章节行锁，因此并发恢复
  **恰好一个 201 + 一个 409**，版本号连续、不跳号。

### 19.3 恢复 HTTP API

| 方法 | 路径 | 成功 |
| --- | --- | --- |
| POST | `/api/works/:workId/chapters/:chapterId/versions/:versionId/restore` | 201 `{ version }` |

请求体**严格白名单**：只有 `baseVersionId`（string，**不允许 null**）。

```jsonc
// 请求
{ "baseVersionId": "<当前最大版本 id>" }
// 响应 201（**不含正文**）
{
  "version": {
    "versionId": "…",
    "versionNo": 3,
    "wordCount": 2181,
    "source": "human",
    "parentVersionId": "…",
    "restoredFromVersionId": "…",
    "chapterStatus": "in_review"
  }
}
```

- 写接口校验 Origin；未登录 401、非作者（含管理员）403；
- 他人作品 404；跨章节 / 跨作品 / 随机版本 id 统一 404「版本不存在」；
- 未知字段 / 缺 `baseVersionId` / null / 空串 / 非法 UUID → 400；
- 响应不含正文、作者 id、数据库错误。

### 19.4 审计

`chapter.version_restored`，detail **只有 7 个字段**：

`workId / chapterId / versionId / versionNo / sourceVersionId / parentVersionId / wordCount`

不含正文；审计写入失败 → 版本、章节状态整体回滚（同一事务）。

### 19.5 错误码

| 错误码 | HTTP | 触发 |
| --- | --- | --- |
| `VALIDATION_FAILED` | 400 | 缺 / null / 非法 `baseVersionId`，未知字段，非法 UUID |
| `CHAPTER_VERSION_ALREADY_LATEST` | 409 | `sourceVersionId` 已是当前最新版本 |
| `CHAPTER_VERSION_CONFLICT` | 409 | `baseVersionId` 不是当前最大版本（含章节尚无版本 / 唯一约束冲突） |
| `CHAPTER_STATE_INVALID_FOR_SAVE` | 409 | 章节已废弃 |
| `CONCURRENT_MODIFICATION` | 409 | 数据库死锁 / 序列化失败（可重试） |
| `NOT_FOUND` | 404 | 作品 / 章节不属于当前作者，或历史版本不属于该章节 + 作品 |
| `UNAUTHORIZED` / `FORBIDDEN` | 401 / 403 | 未登录 / 非作者 |

### 19.6 恢复 UI

选中**历史版本**（非最新）时，只读提示区出现「恢复此版本为新版本」：

1. 点击 → 二次确认：「确认从版本 N 恢复为新版本？这会基于当前最新版本创建一个新版本，
   版本 N 不会被删除或修改。」
2. 确认 → 用**当前最大版本 id** 作为 `baseVersionId` 提交；恢复中按钮禁用；
3. 成功 → 关闭对比面板、提示「已从版本 N 恢复为版本 M」、
   刷新版本列表并自动选中最新版本；
4. 失败保留原状态：
   - `CHAPTER_VERSION_CONFLICT` → 稳定提示 + 「载入最新版本」（刷新列表并选中最新）；
   - `CHAPTER_VERSION_ALREADY_LATEST` → 直接刷新列表（恢复入口对最新版本本来就不显示）；
   - 会话错误 → 统一跳转。

**不提供**覆盖 / 删除历史版本的操作；恢复永远产生新版本。

### 19.7 未做

定稿流程（章节定稿按钮、定稿后只读）、diff 内局部编辑、版本删除 / 覆盖、
AI 候选采纳逻辑改动、`chapter_versions` 表结构变更、第三方 diff 依赖。

## 20. A1-4B-C-C：章节定稿

> 定稿 = 把章节锁定在**当前最新正式版本**上。不新增 `final_version_id`、
> 不新增 migration、不改 `chapter_versions` 触发器；旧版本继续 append-only。

### 20.1 状态机

```
planned / outlined / drafting ──✗──> finalized   （409 STATE_INVALID_FOR_FINALIZE）
abandoned ─────────────────────✗──> finalized   （409 STATE_INVALID_FOR_FINALIZE）
in_review ─────────────────────✓──> finalized   （唯一入口）
finalized + 同一最新版本 ──────✓──> finalized   （幂等，200 deduplicated=true）
finalized + 不同版本 ──────────✗──> finalized   （409 STATE_INVALID_FOR_FINALIZE）
finalized ──人工保存 revision──> in_review      （可重新定稿）
```

白名单：`isChapterFinalizable(status)` 只接受 `in_review`；未知状态默认拒绝。

### 20.2 事务顺序（`finalizeChapter`）

```
runWorkWrite（作品级 advisory lock）
  → requireOwnedWork
  → SELECT chapter FOR UPDATE
  → 读当前最大版本 latest
  → 已 finalized：latest 存在且 versionId === latest.id → 幂等返回（不写审计）
                  否则 → 409 STATE_INVALID_FOR_FINALIZE
  → 非 in_review 或 latest === null → 409 STATE_INVALID_FOR_FINALIZE
  → versionId !== latest.id → 409 CHAPTER_VERSION_CONFLICT
  → UPDATE chapters SET status='finalized'（带 status 条件，防并发覆盖）
  → 审计 chapter.finalized
  → 任一步失败整体回滚
```

并发：与保存 / 恢复 / 采纳共用同一把作品锁与章节行锁，因此两个并发定稿串行化：
一个首次写入（`deduplicated=false`），一个幂等（`deduplicated=true`），审计最多一条。

### 20.3 定稿后的写操作边界

| 写操作 | 定稿后 | 错误码 |
| --- | --- | --- |
| 生成候选 `startChapterDraft` | 拒绝 | 409 `CHAPTER_STATE_INVALID_FOR_GENERATION` |
| 采纳候选 `adoptChapterCandidate` | 拒绝（未采纳候选） | 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION` |
| 恢复历史版本 `restoreChapterVersion` | 拒绝 | 409 `CHAPTER_STATE_INVALID_FOR_SAVE` |
| 人工保存 revision `saveHumanChapterVersion` | **允许** | —（保存后回到 `in_review`） |

- 生成 / 采纳沿用既有 `GENERATION_CHAPTER_STATUSES` 白名单（不含 `finalized`）；
- 恢复改用新的 `RESTORE_CHAPTER_STATUSES`（同样不含 `finalized`），
  与"保存仍允许"区分开：定稿后可以人工改稿，但不能用旧版本覆盖当前正文；
- 已采纳候选的重复采纳仍走幂等分支（不产生新版本），不视为绕过。

### 20.4 API

| 方法 | 路径 | 成功 |
| --- | --- | --- |
| POST | `/api/works/:workId/chapters/:chapterId/finalize` | 200 `{ chapter }` |

请求体严格白名单：只有 `versionId`（string，非空；不允许 null）。

```jsonc
// 请求
{ "versionId": "<当前最新正式版本 id>" }
// 响应 200（**不含正文**）
{
  "chapter": {
    "chapterId": "…",
    "status": "finalized",
    "versionId": "…",
    "versionNo": 5,
    "deduplicated": false
  }
}
```

- 写接口校验 Origin；未登录 401、非作者（含管理员）403、他人作品 404；
- 跨章节 / 跨作品 / 随机版本 id → 409 `CHAPTER_VERSION_CONFLICT`（不泄露存在性）；
- 未知字段 / 缺 `versionId` / null / 空串 / 非字符串 / 非法 UUID → 400；
- 响应不含正文、作者 id、数据库错误。

### 20.5 审计

`chapter.finalized`，detail **只有 5 个字段**：
`workId / chapterId / versionId / versionNo / wordCount`。
不含正文；幂等重试不写审计；审计失败 → 章节状态整体回滚。

### 20.6 错误码

| 错误码 | HTTP | 触发 |
| --- | --- | --- |
| `CHAPTER_STATE_INVALID_FOR_FINALIZE` | 409 | 无正式版本；状态不是 `in_review`；已定稿但版本不是当前最新 |
| `CHAPTER_VERSION_CONFLICT` | 409 | `versionId` 不是当前最新版本（in_review 分支）/ 唯一约束冲突 |
| `VALIDATION_FAILED` | 400 | 缺 / null / 非法 `versionId`、未知字段、非法 UUID |
| `NOT_FOUND` | 404 | 作品 / 章节不属于当前作者 |
| `CONCURRENT_MODIFICATION` | 409 | 死锁 / 序列化失败 / 状态被并发修改 |
| `UNAUTHORIZED` / `FORBIDDEN` | 401 / 403 | 未登录 / 非作者 |

### 20.7 UI

- `in_review` 且选中**最新**版本 → 「定稿最新版本（版本 N）」；
- `in_review` 且选中历史版本 → 「定稿仅支持最新版本，请先选择最新版本」；
- 其他状态不显示任何定稿入口；
- 二次确认：「定稿版本 N 会锁定当前正文；之后人工修订会重新进入待定稿。」；
- 成功：提示「章节已定稿，版本 N」、刷新并保持选中最新、状态徽标「已完成」，
  生成 / 采纳 / 恢复入口按状态关闭；
- 冲突：保留页面状态 + 「载入最新版本」；状态不允许：稳定文案 + 刷新章节状态。

### 20.8 未做

撤销定稿按钮、版本删除 / 覆盖、`final_version_id`、migration、
定稿后禁止 diff（diff 仍只读可用）。

### 20.9 定稿入口的前置条件（A1-4B-C-C-REV-01）

定稿锁定的是**数据库中的当前最新正式版本**，不包含编辑器里的未保存草稿。
因此「定稿最新版本」必须同时满足：

```
detail.chapter.status === 'in_review'
&& selectedVersion !== null
&& selectedVersion.id === versions[0].id      // 当前最新
&& editor === null                            // 编辑器未打开（含未修改）
&& !versionLoading                            // 未在读取其它版本
&& !restoring && !savingVersion && !finalizing
&& 详情与版本列表已加载
```

- `editor !== null`：不渲染按钮，显示「请先保存当前正文或关闭编辑器，再定稿。」
  （`data-testid="finalize-editor-hint"`），无论草稿是否有未保存修改；
- `versionLoading === true`：不渲染按钮也不显示历史版本提示 —— 此时
  `selectedVersion` 还是上一个版本，不能据此发起定稿；
- `requestFinalize` 内部重复以上全部判断（函数层防御，UI 之外无法绕过）；
- 保存编辑器成功后编辑器关闭、章节回到 `in_review`，入口按新版本重新出现；
- 放弃编辑器（无修改直接关闭 / 有修改确认放弃）后入口重新出现。

## 21. A2-A：章节连续性事实候选

> 定位：把「**已定稿**章节正文 + 当前设定摘要」变成**结构化候选**。
> 不自动写回人物 / 物品 / 势力 / 关系 / 境界，不创建实体；
> 不提供 HTTP API / UI / Worker 注册 / RAG / embedding。

### 21.1 事实类型（稳定白名单）

| factType | 必要字段 | 语义 |
| --- | --- | --- |
| `character_state` | `subjectId`（人物 id）、`summary`、`reason` | 人物状态变化 |
| `relationship_change` | `subjectId` + `objectId`（两个不同人物 id） | 关系变化 |
| `item_change` | `subjectId`（物品 id） | 持有人 / 状态变化 |
| `realm_progress` | `subjectId`（人物 id） | 境界变化 |
| `plot_thread` | `threadStatus`（`new` / `advanced` / `resolved`） | 线索 / 伏笔 / 未解决问题 |
| `location_change` | `subjectId`（人物 id）+ `name`（地点名） | 地点变化 |

约束：
- 所有引用必须来自上下文；**未知 id 直接拒绝**（不静默丢弃）；
- 地点允许未登记名称（规范化后 ≤120 字），但不得把地点名塞进 `subjectId`；
- `summary` / `reason` 必须非空（去空白后）且 ≤500 字；单次最多 50 条；
- 越界字段（例如 `character_state.name`）视为模型越界，直接拒绝；
- `{"facts": []}` 合法，表示本章没有可提取变化。

### 21.2 Agent

`continuity.extractor@1.0.0`（`packages/workflow/src/chapter/facts.ts`）：

- 输入：`work{id,title}` / `chapter{id,chapterNo,title}` / `sourceVersion{versionId,versionNo}`
  / `characters[]` / `items[]` / `realms[]` / `factions[]`（各含 `id,name,summary`）/ `chapterText`；
- 输出：严格 JSON `{ facts: [...] }`，先过 JSON Schema，再走代码语义校验；
- **正文只进入模型请求**：不写 run / 候选 / 审计 / 日志；
- `secret*` 属性永不进入摘要（`loadFactContext` 显式过滤）；
- 不调用 RAG、不生成 embedding；模型由 Provider 决定（`agent.model` 为空）。

### 21.3 数据表

```
chapter_fact_runs
  id, work_id, chapter_id, source_version_id,
  agent_name, agent_version, provider, model,
  status(running|succeeded|failed), error_code,
  created_at, started_at, attempt_token, finished_at
  UNIQUE(source_version_id)
  UNIQUE(id, source_version_id, chapter_id, work_id)

chapter_fact_candidates
  id, run_id, work_id, chapter_id, source_version_id,
  fact_type(白名单), payload(jsonb), status='candidate', created_at
  FK (run_id, source_version_id, chapter_id, work_id)
     → chapter_fact_runs(id, source_version_id, chapter_id, work_id)
```

- `attempt_token UUID NOT NULL DEFAULT gen_random_uuid()`：本次尝试的身份（fencing token）。
  新建时由数据库生成，`failed → running` **必须**轮换；
  只允许在该迁移中变化，`running → succeeded` 与 `succeeded` 之后都不可改；
- 归属：候选的 run 外键是**复合外键**，候选的 work / chapter / version 必须与它引用的
  run 完全一致。只用 `run_id` 单列外键时，候选可以挂在 run A 上却把三者指向另一个
  合法组合，数据库无法拒绝；现在这种组合直接被 `chapter_fact_candidates_run_fkey` 拒绝。
  另有独立的 `(chapter_id, work_id)` 与 `(source_version_id, chapter_id, work_id)`
  外键，保证三者本身也是有效组合；
- `started_at` 是**本次尝试**的开始时间，同时充当 running 租约的起点；
- `runs` 只允许受控更新（`running → succeeded/failed`、`failed → running`），
  归属 / Agent 身份 / `created_at` 不可变；`provider` / `model` 只允许在 `running`
  期间（记录本次实际模型）或重试开始时更新；`started_at` 只允许在重试开始时刷新；
  成功后不可再改、不可删除；
- `candidates` append-only（UPDATE / DELETE 一律拒绝）；
- 测试清理沿用 `DISABLE TRIGGER USER` 受控策略。

### 21.4 幂等、并发、running 租约与 attempt fencing

```
runWorkWrite（作品锁）
  → 归属 / 定稿 / 最新版本校验
  → 已有 succeeded run？→ 返回既有 run + 候选（created=false，不写审计）
  → 已有 running run？
      · started_at 未超出租约（10 分钟）→ 409 CONTINUITY_EXTRACTION_IN_PROGRESS
      · 已超出租约（进程崩溃）→ CAS 接管：标 failed 再复用同一行 running
  → 已有 failed run？→ 复用同一行置回 running（轮换 attempt_token，刷新 started_at
                       与本次 provider/model）
  → 否则插入 running（attempt_token 由数据库 gen_random_uuid() 生成）
（锁外调用模型）
runWorkWrite（作品锁）
  → 提交阶段二次校验（见 21.5）
  → 校验 attempt_token 仍是 run 的当前 attempt
  → 写候选 + run succeeded（带 token 的 CAS）+ 审计（同一事务）
```

**双层 fencing**：

| 层 | 作用 | 失效表现 |
| --- | --- | --- |
| 租约 `started_at` | 决定**什么时候允许接管** | 未到期 → 409 `IN_PROGRESS`；到期 → 后来的请求可接管 |
| `attempt_token` | 决定**谁的写入有效** | token 不匹配 → 409 `CONTINUITY_EXTRACTION_LEASE_LOST` |

- **租约过期只触发接管，不保证旧进程立即停止**：旧 attempt 的模型调用可能仍在运行、
  稍后才返回。此时它的成功结果会被 token 校验拒绝（不写候选、不写审计、
  不覆盖 provider / model、不标记 succeeded），失败也不会把新 attempt 标成 failed；
- 成功写入是 CAS：`WHERE id = ? AND status = 'running' AND attempt_token = ?`，
  更新数必须为 1，否则整个事务回滚并返回 `LEASE_LOST`；
- 失败标记同样是 CAS：旧 attempt 的 `markRunFailed` 影响 0 行时**不覆盖任何新 attempt**，
  调用方返回 `LEASE_LOST`（写库异常时保留原始错误，run 由租约兜底）；
- token 轮换由数据库生成（`gen_random_uuid()`），调用方无法把旧值写回去；
  触发器要求 `failed → running` **必须**轮换，`running → succeeded` 与 `succeeded`
  之后都不可变；
- `UNIQUE(source_version_id)` 兜底"同一版本只有一个 run"；`succeeded` 永远不被接管；
- 失败不写候选；失败 run 可重试（复用同一行，不产生第二条）；
- 正文不落库，候选 `payload` 只含结构化字段。

### 21.5 提交阶段二次校验

模型调用可能耗时数十秒，期间作者完全可以保存新 revision（章节回到 `in_review`
并产生更新的版本）。因此**提交事务内必须重新读取并校验**：

```
chapter 属于当前 work
run.workId / chapterId / sourceVersionId 与本次调用一致
当前最大 chapterVersion.id === run.sourceVersionId   → 否则 CONTINUITY_SOURCE_VERSION_STALE
chapter.status === 'finalized'                      → 否则 CONTINUITY_CHAPTER_NOT_FINALIZED
```

- 先判版本、再判定稿：新 revision 会同时造成两者，此时"版本过期"是更具体、
  更可操作的错误；
- 任一校验失败 → **事务内不插入任何候选、不写成功审计**，整体回滚；
- 回滚后把 run 标记为 `failed`（带对应 `error_code`），保留可重试语义；
- 新版本重新定稿后再次提取会创建**新的 run**（`source_version_id` 不同），
  旧 run 保持 failed，不会被覆盖。

### 21.6 审计

`continuity.facts_extracted`，detail 只允许 10 个字段：
`workId / chapterId / sourceVersionId / runId / agentName / agentVersion /
provider / model / factCount / factTypeCounts`。
不含正文、prompt、模型原始响应、secret 或 Key。

- `provider` / `model` 记录的是**本次实际成功**的值（`AgentRunResult.provider/model`），
  不是第一次失败 attempt 的配置，也不一定是 `defaultModel`（Provider 可能路由 / 降级）；
- `finished_at` / `started_at` 全部使用数据库 `clock_timestamp()`，
  避免应用与数据库的时钟 / 时区偏移。

### 21.7 上下文截断规则

`loadFactContext` **按类型分别查询**，而不是"一次全局 take 再按类型切"：

| 类型 | 上限 | 顺序 |
| --- | --- | --- |
| `character` | 100 | `orderIndex asc → createdAt asc → id asc` |
| `item` | 100 | 同上 |
| `realm_level` | 100 | 同上 |
| `faction` | 100 | 同上 |

全局 take 会让大量人物把物品 / 势力整类挤掉；按类型查询后每类都有独立预算，
整体上限仍是 400 条（不会无界），且同一份数据每次得到完全相同的上下文。

### 21.8 错误码

| 错误码 | HTTP | 含义 |
| --- | --- | --- |
| `CONTINUITY_CHAPTER_NOT_FINALIZED` | 409 | 章节未定稿（或无正式版本，含提交时已不再是定稿） |
| `CONTINUITY_SOURCE_VERSION_STALE` | 409 | 指定版本不是当前最新（含模型调用期间产生的 new revision） |
| `CONTINUITY_EXTRACTION_IN_PROGRESS` | 409 | 同版本已有进行中的提取（租约未到期） |
| `CONTINUITY_EXTRACTION_LEASE_LOST` | 409 | 本次尝试已被新尝试接管，结果被丢弃（不写候选 / 审计） |
| `CONTINUITY_FACTS_INVALID` | 422 | 模型输出不合法（**不可重试**，不写候选） |
| `CONTINUITY_EXTRACTION_FAILED` | 502 | Provider / 内部失败（可重试） |

### 21.9 未做

HTTP API、候选审阅 / 采纳 UI、Worker 常驻注册、事实写回人物/物品/势力/关系/境界、
冲突检测、RAG / embedding / 图谱、自动修改任何实体。

## 22. A2-B：连续性事实 API

> 在 `extractChapterFacts` 与候选存储之上只加**作者 API 与只读模型**：
> 不新增 migration、不做 UI、不自动采纳、不写回实体、不注册 Worker。

### 22.1 路由

| 方法 | 路径 | 语义 |
| --- | --- | --- |
| POST | `/api/works/:workId/chapters/:chapterId/facts/extract` | 手动触发当前定稿版本的事实提取 |
| GET | `/api/works/:workId/chapters/:chapterId/facts?factType=` | 候选列表（只读） |
| GET | `/api/works/:workId/chapters/:chapterId/facts/:candidateId` | 候选详情 + run 安全元信息 |
| GET | `/api/works/:workId/chapters/:chapterId/fact-runs/:runId` | 一次提取运行的状态 |

- POST 校验 Origin；三个 GET 不校验 Origin；
- 未登录 401、管理员 403、他人作品 / 跨章节 / 随机 id 404；
- 路由注册在章节下，与版本 / 定稿接口共用 `requireAuthorSession` 与 `requireOwnedWork`。

### 22.2 提取请求与响应

请求体严格白名单：只有 `sourceVersionId`（必须显式出现，不允许 null）。

```jsonc
// 201 created=true（首次）/ 200 created=false（同版本幂等命中）
{
  "extraction": {
    "runId": "…",
    "created": true,
    "sourceVersionId": "…",
    "sourceVersionNo": 5,
    "agentName": "continuity.extractor",
    "agentVersion": "1.0.0",
    "provider": "…",
    "model": "…",
    "factCount": 3,
    "factTypeCounts": { "character_state": 1, "plot_thread": 2 }
  }
}
```

**不返回**：正文、prompt、模型原始响应、`attemptToken`、数据库错误、其它作品实体。

状态码：

| 情况 | 状态 / 错误码 |
| --- | --- |
| 首次提取 | 201 `created=true` |
| 同版本已有成功 run | 200 `created=false`（不新增候选与审计，不再调用模型） |
| 章节未定稿 / 无版本 | 409 `CONTINUITY_CHAPTER_NOT_FINALIZED` |
| `sourceVersionId` 不是当前最新 | 409 `CONTINUITY_SOURCE_VERSION_STALE` |
| 同版本正在提取（租约未到期） | 409 `CONTINUITY_EXTRACTION_IN_PROGRESS` |
| 本次 attempt 已被接管 | 409 `CONTINUITY_EXTRACTION_LEASE_LOST` |
| Provider / 内部失败 | 502 `CONTINUITY_EXTRACTION_FAILED` |
| 模型输出不合法 | 422 `CONTINUITY_FACTS_INVALID` |
| 未知字段 / null / 非法 UUID / 异常 query | 400 `VALIDATION_FAILED` |
| 缺 Origin | 403 |
| 未登录 / 管理员 / 他人作品 | 401 / 403 / 404 |

### 22.3 候选列表

- 只返回**成功 run** 的候选；默认 `createdAt desc → id desc`；
- `factType` 可选，取值必须是六类之一；其它 query / 重复传参 / 空值 → 400；
- 硬上限 `MAX_CHAPTER_FACT_LIST = 200`；被截断时 `truncated=true` 且 `total` 是过滤后的完整数量
  （**不静默截断**）；
- 每条只含 `id / runId / sourceVersionId / sourceVersionNo / factType / summary / reason /
  subjectId / objectId / name / threadStatus / createdAt`。

### 22.4 候选详情与 run 状态

- 候选必须同时属于该作品与该章节，否则 404；
- 详情返回 `{ fact, run }`：`run` 只含 `runId / sourceVersionId / sourceVersionNo / status /
  agentName / agentVersion / provider / model / errorCode / factCount / createdAt / startedAt / finishedAt`；
- `errorCode` 只回显**稳定码**（`CONTINUITY_*`），其它值一律 `null`；
- run 状态接口不返回 `deduplicated`（那是提取响应的语义）、`attemptToken`、原始错误消息。

### 22.5 服务层

| 函数 | 说明 |
| --- | --- |
| `listChapterFacts` | 归属校验 + 过滤 + 计数 + 版本号关联，返回 `{ facts, total, truncated }` |
| `getChapterFactCandidate` | 归属 + 作品 / 章节双重过滤，返回 `{ fact, run }` |
| `getChapterFactRun` | 归属 + 作品 / 章节双重过滤，返回运行状态 |

- 全部复用 `requireOwnedWork` 与 `requireChapterInWork`，不复制归属逻辑；
- 显式构造 DTO（不把 Prisma row 直接交给 HTTP）；
- **只读**：不写审计、不改 run / candidate；
- `sourceVersionNo` 通过 `chapter_versions` 关联读取（候选与 run 只存版本 id）。

### 22.6 Provider 解析

`apps/web/src/fact-provider.ts`：

- 生产：`createModelProviderFromEnv()`（与 Worker 完全一致的 `MODEL_PROVIDER` 等变量）；
- 测试：`setChapterFactProvider()` 注入确定性替身，`null` 复原。

### 22.7 未做

候选列表 / 采纳 UI、事实采纳与拒绝、写回人物 / 物品 / 势力 / 关系 / 境界、
冲突检测、批量提取、Worker 常驻任务、RAG / embedding / 图谱。

### 22.8 默认 Mock 与配置错误（A2-B-REV-01）

**Mock 模式必须能跑通提取**：通用 `MockProvider` 的默认输出是 `{ok:true}`，
过不了 `factOutputSchema`（`MODEL_PROVIDER=mock` 是默认值，本地与 CI 都不联网）。
因此 `createChapterFactProviderFromEnv()` 在 mock 分支使用
`createContinuityFactsMockProvider()`：

- 固定输出 `{"facts": []}`（对任意章节 / 实体上下文都合法，表示"本章无变化"）；
- 身份仍是 `name=mock / defaultModel=mock-model`；
- 不联网、不读 Key、不读系统时钟。

`setChapterFactProvider()` 仍可注入替身，优先级高于环境变量。

**配置错误的稳定映射**：`readProviderConfig` / `OpenAICompatibleProvider` 构造会抛
`ModelProviderError`（`MODEL_NOT_CONFIGURED`）。Provider 在**任何数据库事务之前**创建，
因此 `chapterFactProvider()` 在构造边界把它映射为
502 `CONTINUITY_EXTRACTION_FAILED`：

- 不建 run、不写候选、不写成功审计；
- 不回显 Key、Base URL、环境变量名或底层异常文案；
- 生产路径不把 Provider 构造塞进事务（否则配置错误会变成事务内异常）。

### 22.9 列表统计与集合的快照一致性

`listChapterFacts` 用**一条 SQL** 同时取行与总数，而不是 `count()` + `findMany()`：

```sql
SELECT c.id, c.run_id, c.source_version_id, c.fact_type, c.payload, c.created_at,
       COUNT(*) OVER() AS total
FROM chapter_fact_candidates c
JOIN chapter_fact_runs r ON r.id = c.run_id
WHERE c.work_id = $1::uuid AND c.chapter_id = $2::uuid
  [AND c.fact_type = $3]
  AND r.status = 'succeeded'
ORDER BY c.created_at DESC, c.id DESC
LIMIT 200
```

- `COUNT(*) OVER()` 在 LIMIT **之前**计算，`total` 是过滤后的完整数量；
- 窗口计数与返回集合来自同一语句、同一快照：不会出现 `total < facts.length`；
- 空结果没有窗口行 → `total = 0`；
- `truncated = total > facts.length`；
- 全部参数化（work / chapter / fact_type / limit），不拼接用户输入；
- 仍只读，不写审计、不改任何表。

## 23. A2-C-A：Reviewer Agent 契约（已验收，CI #24）

> 本轮只建立 Agent 契约、语义校验、Mock 和纯单测。
> **没有接入 `chapter.draft`**，不写数据库，不新增 API / UI / Worker，
> 不自动重写正文，也不自动阻止作者采纳。

### 23.1 Agent

`reviewer.chapter@1.0.0`（`packages/workflow/src/chapter/reviewer.ts`）：

- 输入：`chapter{id,chapterNo,title}`、冻结合同
  `{goal,mustInclude,mustNotInclude,scenes[]}`、`draft`、
  `characters[] / items[] / realms[] / factions[]`、`priorSummaries[]`；
- 实体只含 `{id,name,summary}`，id 必须是 UUID；不传 `secret` / `secretKnownBy`；
- `draft ≤ 200000` 字符；四类实体各 ≤100 条；前章摘要 ≤20 条、每条 ≤1000 字符；
- 顶层和嵌套对象都拒绝未声明字段（prompt、原始响应、Key 等不会进入契约）；
- `agent.model` 为空，由 Provider 决定实际模型。

### 23.2 输出与语义校验

```json
{
  "passed": false,
  "issues": [
    {
      "severity": "high",
      "type": "setting_contradiction",
      "evidence": "正文中的原句",
      "suggestion": "修改建议"
    }
  ]
}
```

- `issues ≤ 20`；severity 只允许 `high / medium / low`；
- type 只允许：
  `contract_violation / setting_contradiction / timeline_conflict /
  item_state_conflict / plot_thread_conflict / character_consistency / prose_quality`；
- evidence / suggestion trim 后非空；evidence ≤300、suggestion ≤500；
- evidence trim 后必须是本次 `draft` 的连续子串，防止模型编造引文；
- `passed` 必须严格等于 `issues.length === 0`；
- 重复 `type + evidence` 直接拒绝；不在本阶段静默去重或修复；
- 所有失败统一为 `AGENT_OUTPUT_INVALID`，错误只带路径 / 固定原因，
  不含正文、引文、建议、prompt 或原始响应。

`runChapterReviewer()` 是纯内存包装：先经 `AgentRunner` 做输入 / Schema 校验，
再强制调用专用语义校验；不记录日志、不写数据库、不决定下一步。

### 23.3 专用 Mock

`createChapterReviewerMockProvider()`：

- `name=mock`、`defaultModel=mock-model`；
- 默认输出 `{"passed":true,"issues":[]}`；
- 可通过 `issues` 构造参数注入固定问题；
- 不联网、不读 Key、不读系统时钟；通用 `MockProvider` 未被修改。

### 23.4 未做

Writer 后自动运行、Reviewer run / issue 持久化、HTTP API、UI、采纳门禁、
作者手动重检、失败回滚策略、RAG / embedding。

## 24. A2-C-B：Reviewer 候选审阅执行与持久化

> 把 `reviewer.chapter@1.0.0` 接入受工作流控制的候选审阅：
> 独立 `chapter.review` 任务、候选保存后同事务入队、run / issue 落库。
> **不提供**检查结果 API / UI / 自动重写 / 采纳门禁 / 人工重检。

### 24.1 任务与自动入队

```
persist_candidate（chapter.draft 的最后一步）
  └─ runWorkWrite（作品锁）内同一事务
       ├─ 写入 chapter_candidates
       ├─ chapter.status → in_review + 审计 chapter.candidate_created
       └─ ensureReviewTask：request_id = review:<candidateId>，input = { candidateId }
```

- `chapter.draft` 与 `chapter.review` 是**两个任务**：Writer 候选保存成功后正文任务
  正常 `succeeded`；Reviewer 失败只影响 review task / run；
- `input_snapshot` 只有 `{ candidateId }`，requestId 确定性（总长 43 ≤ 128），
  `input_hash` 复用现有 canonical JSON / request hash；
- `provider / model` 取 Worker 当前配置与 `runner.resolveModel(REVIEWER_CHAPTER_AGENT)`
  （`agent.model` 为空 → `defaultModel`）；
- `maxAttempts` 用现有默认值（3），不另造重试机制；
- 幂等：候选已存在但 review task 缺失（崩溃恢复）→ 同一事务补齐；
  任务已存在且 `input_hash` 相同 → 不重复创建；
- 不允许"先提交候选、再另开事务入队"。

作者读接口（章节详情 / 列表）**只**展示 `chapter.draft` 任务：
`chapter.review` 是内部任务，不能成为"最新正文任务"而改变既有页面。

### 24.2 固定三步

```
load_review_input → run_reviewer → persist_review_result
```

| 步骤 | 职责 |
| --- | --- |
| `load_review_input` | 锁 review task 并确认 Worker 所有权；解析输入；读取候选 / 合同 / 安全上下文；创建或复用 run 并置 `running`；写 `task_contexts` |
| `run_reviewer` | 调 `reviewer.chapter@1.0.0`；运行 `validateReviewerOutput`；每次实际调用写一条 `llm_call_logs` |
| `persist_review_result` | `runWorkWrite` + 任务行锁 / fence；同一事务写 issues 与 run 终态（`passed / issue_count / finished_at`） |

复用 semantics：

- 已有 `succeeded` run → 记录"无需再调用模型"，后续两步跳过（不重复插 issue）；
- 已有 `failed` run → 复用同一行置回 `running`（刷新 `started_at` 与本次 provider / model）；
- 已有 `running` run 但任务被重新领取（上一 attempt 失去租约）→ 先标 `failed`
  （`TASK_LEASE_LOST`）再复用同一行，不产生第二条。

### 24.3 数据表

`chapter_review_runs` / `chapter_review_issues`：字段、复合外键、CHECK 与触发器
见 `docs/03-data-model.md` §3.12。要点：

- `UNIQUE(candidate_id)` + `UNIQUE(generation_task_id)`；
- issue 的 `(run_id, candidate_id, chapter_id, work_id)` 是**复合外键**；
- issues append-only；只有 `running` run 可 INSERT，进入 `succeeded / failed`
  终态后不能再追加；run 成功后不可改、不可删；
- 表里没有正文副本 / prompt / 模型原始响应 / 密钥列。

### 24.4 失败隔离与重试

- Provider / Agent / 语义失败：**仍持有任务 fence 时**把 run 标 `failed` 并保存稳定
  `error_code`（`MODEL_*` / `AGENT_OUTPUT_INVALID` / `TASK_INPUT_INVALID`），
  再按现有错误分类抛出（Provider 网络错误可重试）；
- 失败**不修改**候选、合同、章节、采纳状态与 draft 任务；
- `TASK_LEASE_LOST`、取消检查等控制层错误继续抛出，不被失败标记吞掉；
- 任务重试复用同一个 run（`failed → running`），不新建第二行、不重复 issue；
- 取消 / 重试用尽：任务进入 `cancelled / failed` 时，数据库触发器
  `generation_tasks_close_review_run` 把仍在 `running` 的 run 标 `failed`，
  不留下永久 running；
- 旧 Worker、丢租约、取消后晚返回：写入前 `SELECT ... FOR UPDATE` 锁任务行并校验
  `locked_by / status / cancel_requested_at`，任一不符抛 `TASK_LEASE_LOST`，
  问题与 run 都不会被写入或覆盖；
- review 成功 / 失败均**不写** `audit_logs`：run、issues 与 `llm_call_logs` 就是审阅记录。

### 24.5 上下文与数据边界

- `chapter`：候选所属章节（**定稿后仍可审阅**；review 不修改章节状态）；
- `contract`：候选的不可变冻结合同（`goal / mustInclude / mustNotInclude / scenes`）；
- `draft`：`chapter_candidates.content`，只进入本次模型请求；
- `characters / items / realms / factions`：同作品未删除实体，每类最多 100 条，
  顺序固定 `orderIndex asc → createdAt asc → id asc`，`secret*` 永不进入；
- `priorSummaries`：由 A2-D-C 接线，只取「同作品 + 前序章节 + 当前 finalized +
  摘要对应当前最新正式版本」的摘要；见 §27；
- 候选即使已被采纳仍可读取与审阅；candidate / contract / chapter / work 必须全部匹配，
  跨作品直接拒绝；
- `task_contexts` 只记章节 / 合同 / 候选的 id 与安全摘要（字数、场景数），
  **不记** draft、evidence、prompt 或模型响应。

### 24.6 Worker 与 Mock

- `apps/worker/src/runtime.ts` 注册 `chapter.review`，仍只构造一次 Provider；
- `createChapterMockProvider()` 增加 `reviewer.chapter` 分派：默认
  `{ "passed": true, "issues": [] }`；通用 `MockProvider` 未改动；
- 测试夹具按 system prompt 分派 planner / writer / reviewer，并记录 Reviewer 实际输入。

### 24.7 未做

检查结果读取 API、前端展示、high severity 采纳门禁、自动重写 / 自动重试 Writer、
人工重新检查、Summarizer（`priorSummaries` 仍为空）、RAG / embedding / 图谱。

## 25. A2-D-A：Summarizer Agent 契约

> 只建立 `summarizer.chapter@1.0.0` 的输入 / 输出契约、代码语义校验、专用 Mock 与纯单测。
> **不接数据库、不接工作流、不接 API / UI / Worker**；定稿校验、幂等、租约与落库属于 A2-D-B。

### 25.1 输入契约

```json
{
  "chapter": { "id": "uuid", "chapterNo": 1, "title": "章节标题" },
  "sourceVersion": { "id": "uuid", "versionNo": 1 },
  "chapterText": "正式定稿正文"
}
```

- `chapter.id` / `sourceVersion.id` 必须是 UUID；
- `chapterNo` / `versionNo` 是 1..100000 的整数；
- `chapter.title` 1..200 字符，且 **trim 后非空**（Schema 的 `minLength` 挡不住纯空白，
  由 `assertSummarizerInput` 在代码侧拒绝，错误路径 `$.chapter.title`）；
- `chapterText` 1..200000 字符；
- 顶层与嵌套对象都拒绝未声明字段：`prompt`、`secret`、`secretKnownBy`、
  模型原始响应、API Key 无法进入契约；
- `sourceVersion` 只是**追溯标识**：Agent 不判断"是否定稿、是否最新版本"。

### 25.2 输出契约

```json
{ "summary": "本章摘要" }
```

- 只允许 `summary`，未知字段拒绝；
- Schema 上限 1000 字符；代码在 `trim()` 后再次确认非空、≤1000；
- 拒绝 Markdown 标题（行首 `#`）与代码块围栏（连续三个反引号）：它们是格式残留，
  不是摘要内容；
- 保留中文、emoji 与换行；首尾空白被去掉后再落库；
- 摘要应覆盖本章关键事件、人物状态变化、重要物品 / 关系 / 境界变化、未解决线索，
  没有的类别不编造；
- 错误只返回路径与固定原因，不回显正文或摘要内容；
- 所有失败统一为稳定 `AGENT_OUTPUT_INVALID`（输入问题为 `AGENT_INPUT_INVALID`）。

### 25.3 Agent、Mock 与运行入口

- `summarizer.chapter@1.0.0`：`model` 为空由 Provider 决定，`maxOutputTokens = 2048`，
  role prompt 明确"只摘要、不续写、不改写正文、不输出多个方案"；
- `createChapterSummarizerMockProvider({ summary? })`：`name=mock`、`defaultModel=mock-model`，
  默认输出确定、合法、非空，不联网 / 不读 Key / 不读系统时钟；通用 `MockProvider` 未改动；
- `runChapterSummarizer()` 是纯内存包装：先 `assertSummarizerInput`（Schema + 标题 trim），
  再 `AgentRunner`（Schema + Provider 调用），最后强制 `validateSummarizerOutput`；
  不写日志、不写数据库、不决定下一步。

### 25.4 未做

`chapter_summaries` 表 / migration、定稿版本查询与幂等、租约 / attempt fencing、
`chapter.summarize` 任务与 Worker 注册、Reviewer `priorSummaries` 接线、API / UI、
RAG / embedding / 图谱、摘要回写章节或正式版本。

## 26. A2-D-B：定稿章节摘要任务与持久化

> 把 `summarizer.chapter@1.0.0` 接入受工作流约束的后端：定稿同事务入队
> `chapter.summarize`、按 `sourceVersionId` 幂等落库。**不接** Reviewer
> `priorSummaries`，不做 API / UI。

### 26.1 任务与自动入队

```
finalizeChapter（作品锁 + 章节行锁，同一事务）
  ├─ chapters.status → finalized
  ├─ audit chapter.finalized
  └─ ensureSummaryTask：request_id = summary:<sourceVersionId>
       input_snapshot = { sourceVersionId }
```

- `chapter.summarize` 任务输入只允许 `sourceVersionId`（UUID）；
  未知字段 / 非 UUID / 缺字段一律 `TASK_INPUT_INVALID`；
- `provider / model` 由 **finalize API 在服务端**按 `readProviderConfig()` 与
  Provider 构造结果解析后传入 `finalizeChapter`；请求体仍不得提交，
  事务内不读环境；HTTP 响应字段不变；
- `maxAttempts` 用默认值；`input_hash` 复用现有 canonical JSON / request hash；
- 幂等：首次定稿创建；已定稿同版本重复定稿不重复创建；任务缺失时（崩溃恢复）
  由幂等定稿补齐；不使用"先 INSERT 再处理唯一冲突"的写法；
- 作者侧章节详情 / 列表仍只展示 `chapter.draft`，`chapter.summarize` 不会成为
  "最新正文任务"。

### 26.2 固定三步

```
load_summary_input → summarize_chapter → persist_summary
```

| 步骤 | 职责 |
| --- | --- |
| `load_summary_input` | 锁任务行 + fence；解析 `sourceVersionId`；校验章节 `finalized` 且该版本是最新正式版本；已有同版本摘要 → 标记 skip；写 `task_contexts`（章节 / 版本 id、版本号、字数） |
| `summarize_chapter` | 调 `summarizer.chapter@1.0.0`；运行 `assertSummarizerInput` + `validateSummarizerOutput`；每次实际调用写一条 `llm_call_logs` |
| `persist_summary` | `runWorkWrite` + 任务行锁 / fence；同一事务内**再次**校验定稿与最新版本；写 `chapter_summaries` |

- skip 分支：已有同版本摘要时不调用模型、不写日志、不重复插入；
- 失败 / 取消：不修改章节、正式版本、候选、合同或采纳权；不写 `audit_logs`；
- 控制层错误（`TASK_LEASE_LOST`、取消检查）原样向上抛。

### 26.3 幂等与 stale 规则

| 场景 | 结果 |
| --- | --- |
| 同一 `sourceVersionId` 重复定稿 | 复用同一 task，不重复摘要 |
| 已定稿但任务缺失 | 幂等定稿补齐任务 |
| 章节已不是 `finalized`（人工 revision / 放弃） | `SUMMARY_CHAPTER_NOT_FINALIZED`（不可重试） |
| `sourceVersionId` 已不是最新版本 | `SUMMARY_SOURCE_VERSION_STALE`（不可重试） |
| 模型调用期间发生 revision | 提交阶段重新校验 → stale，**不写摘要** |
| 旧 Worker 晚返回 / 丢租约 | 任务行 fence 拒绝，摘要不被写入或覆盖 |
| 已有同版本摘要的新任务 | skip，模型调用数为 0 |

- 先判版本、再判定稿：新 revision 会同时造成两者，此时"版本过期"是更具体、
  更可操作的错误；
- 任务重试复用同一个 task（`attempt_count` 递增），成功只写一条摘要。

### 26.4 数据边界

- 正文只来自 `chapter_versions.content`，只进入模型请求；
  不进入任务快照、`task_contexts`、`llm_call_logs` 或摘要行；
- 摘要行只有 `summary` 文本与 agent / provider / model 元数据；
- 表定义与约束见 `docs/03-data-model.md` §3.13。

### 26.5 模型配置不可用时不阻断定稿（A2-D-B-REV-01）

摘要只是派生数据，**不得让模型配置问题阻断作者定稿**。

- finalize 路由对 summary spec 做 **best-effort 解析**：`readProviderConfig()` +
  Provider 构造成功 → `{ provider, model }`；抛 `MODEL_NOT_CONFIGURED`
  （缺 Base URL / Key / 模型名、地址非法）→ 返回 `null`；
  其它异常照常向上抛；
- `summary === null` 时：首次定稿照常写章节状态与审计，只是**跳过**摘要任务；
  已定稿幂等返回不创建任务；`summaryTaskId` 为 `null`；
- **不伪造 provider / model 占位值**（那会生成永远无法执行的脏任务），
  不构造模型请求、不联网、不读取 Key，错误不进响应、日志或审计；
- HTTP 请求 / 响应字段完全不变，不暴露配置错误；
- 配置恢复后，作者对同一版本再次调用**幂等 finalize** 才会补任务
  （本轮不提供手动重建接口）。

**配置漂移下的幂等**：确定性内部任务按「requestId + taskType + chapterId +
inputSnapshot」判断是否同一逻辑任务，**不再比较 `input_hash`**
（`input_hash` 覆盖 provider / model，配置一变就不同）。因此：

- 已有 task 时，即使当前 provider / model 与旧 task 不同，也复用既有 task；
- 不覆盖旧 provider / model、不新建第二行、不让 finalize 失败；
- 旧 task 是否可执行仍由 **Worker 的 provider / model 预检**决定
  （`TASK_MODEL_CONFIG_MISMATCH`），finalize 不会静默改写 task；
- 只有逻辑输入（sourceVersionId / chapter / taskType）不一致才按内部错误拒绝；
- 该规则只用于确定性内部任务，作者显式生成的 `chapter.draft` 仍走
  `TASK_REQUEST_CONFLICT` 语义。

### 26.6 未做

Reviewer `priorSummaries` 接线、摘要读取 API / UI、摘要回写章节或正文、
high severity 采纳门禁、自动重写、RAG / embedding / 图谱。

## 27. A2-D-C：Reviewer 前章摘要接线

> 审阅当前章节候选时，为 Reviewer 提供**同作品、前序、当前仍定稿且摘要对应当前
> 最新正式版本**的章节摘要。缺失时为空数组：不猜测、不用正文临时生成、不跨作品补全。

### 27.1 选择规则（固定）

| 条件 | 说明 |
| --- | --- |
| `chapter_no < 当前章 chapterNo` | 不含当前章自己的摘要，也不含未来章节 |
| `chapters.status = 'finalized'` | 前章人工 revision 后（回到 `in_review`）旧摘要立即失效 |
| `summary.source_version_id = 该章当前最新正式版本` | 重新定稿后只有新版本摘要可见 |
| 同作品（显式 `work_id`） | 不跨作品 |
| 每章最多一条 | `UNIQUE(source_version_id)` + 最新版本条件共同保证 |
| 最近 20 章 | 按 `chapter_no DESC` 取 20 条，再反转为**升序**放入 `priorSummaries` |

实现：`buildChapterReviewContext` 内的 `loadPriorSummaries()`，一条 SQL 完成
「chapters JOIN chapter_summaries + 最新版本子查询」，不使用 N+1 查询。

### 27.2 数据边界

- `priorSummaries` 每条 `{ chapterNo, summary }`；summary 已由 A2-D-A / 数据库 CHECK
  保证 1..1000 字，Reviewer 输入 Schema 上限 20 条；
- `task_contexts` 新增 `chapter_summary` 来源：只记 `summary id` 与 `第N章摘要`，
  **不复制摘要正文**；rank 10..29，不影响实体来源（100+）；
- 不读取 `secret*`、不读取正文来填充缺失摘要；
- 没有摘要时数组为 `[]`，Reviewer 照常运行。

### 27.3 未做

摘要读取 API / UI、事实 UI、RAG / embedding / 图谱、摘要回写正文、
high severity 采纳门禁。

## 28. A2-C-D：Reviewer 结果只读 API

> 让作者能读到候选对应的 `chapter.review` 任务状态、review run 与 issues。
> **只读**：不触发审阅、不重试、不采纳、不写审计，也不修改 task / run / issue。
> 本轮**不做** UI、手动重检、采纳门禁、摘要读取接口。

### 28.1 接口

```text
GET /api/works/:workId/chapters/:chapterId/candidates/:candidateId/review
```

```json
{
  "review": {
    "candidateId": "uuid",
    "task": {
      "id": "uuid",
      "status": "queued | processing | succeeded | failed | cancelled",
      "currentStep": "load_review_input | run_reviewer | persist_review_result | null",
      "attemptCount": 1,
      "errorCode": "STABLE_CODE | null"
    },
    "run": {
      "id": "uuid",
      "status": "running | succeeded | failed",
      "passed": true,
      "issueCount": 1,
      "errorCode": null,
      "agentName": "reviewer.chapter",
      "agentVersion": "1.0.0",
      "startedAt": "ISO-8601",
      "finishedAt": "ISO-8601",
      "issues": [
        {
          "id": "uuid",
          "ordinal": 0,
          "severity": "high",
          "type": "setting_contradiction",
          "evidence": "正文原句",
          "suggestion": "修改建议"
        }
      ]
    }
  }
}
```

- `run = null`：任务已入队但审阅尚未开始，前端可安全轮询；
- `run.status = running`：`passed = null`、`issues = []`、`finishedAt = null`；
- `run.status = failed`：`passed = null`、`issues = []`，`errorCode` 为稳定码
  （含 `MODEL_*` / `AGENT_*` / `TASK_*` / `TASK_CANCELLED`）；
- `issues` 按 `ordinal` 升序，最多 20 条（与 `reviewer.chapter` 输出上限一致）；
- 响应头 `Cache-Control: no-store`（沿用 `authJson`）。

### 28.2 查询、一致性与 404 语义

实现：`packages/workflow/src/chapter/review-read.ts` 的 `getChapterReviewForAuthor`。

1. `requireOwnedWork`（会话里的作者 id）→ 他人作品 404 `NOT_FOUND`；
2. `requireChapterInWork` → 章节不属于作品 404 `NOT_FOUND`；
3. **同一 RepeatableRead 事务**内读候选、任务、run、issues，避免
   "task 已 succeeded、run 还是上一 attempt 的 running" 这类跨快照组合；
4. 候选与任务定位：
   - 候选必须 `(id, work_id, chapter_id)` 全匹配；
   - 任务必须 `work_id + chapter_id + task_type='chapter.review' + requestId='review:<candidateId>'`；
   - 任务快照里的 `candidateId` 必须与路径一致（作者可提交任意 `requestId`，
     只按 requestId 认领会把 `chapter.draft` 任务当成审阅任务）；
   - run 必须 `candidate_id + generation_task_id + work_id + chapter_id` 全匹配。
5. 任一不满足 → 统一 404 `REVIEW_NOT_FOUND`，不区分"不存在"与"不是你的"。

### 28.3 字段边界

- 只回显：任务 id / 状态 / 步骤 / 次数 / 稳定错误码；run 状态 / 结论 / 计数 /
  Agent 身份 / 起止时间 / 问题列表；
- **不返回**：正文全文、prompt、模型原始响应、`provider` / `model`、
  `inputSnapshot` / `inputHash` / `requestId`、`lockedBy` / `leaseUntil`、
  `attemptToken`；
- `currentStep` 只回显本章工作流的三步之一，未知值收敛为 `null`；
- `errorCode` 走白名单（`STABLE_REVIEW_ERROR_CODES`），历史 / 内部值收敛为 `null`；
- `evidence` 是问题证据本身，按已落库内容原样返回；不是正文副本。

### 28.4 前端

`apps/web/src/lib/chapter-review-view.ts` + `fetchChapterReview()`：

- 严格解析：字段缺失、状态未知、`passed` 与 `status` 不自洽、
  `issueCount ≠ issues.length`、ordinal 非升序、时间戳不可解析 → 整份拒绝；
- 解析失败收敛为 `ApiError('INTERNAL_ERROR')`，不展示半截审阅结果；
- 404 保留 `REVIEW_NOT_FOUND`，文案"该候选还没有审阅结果"；
- **只读接口不做 Origin 校验**（与章节 / 候选 / 事实的只读 GET 一致）：
  同源 `fetch` 不会带 Origin，要求 Origin 反而会让轮询失败。写接口仍强制 Origin。

### 28.5 未做

Reviewer UI（问题列表 / 严重度筛选 / 采纳前确认）、手动重检 / 重试 / 取消、
high severity 采纳门禁、摘要读取 API / UI、事实 UI、migration、RAG / 图谱。

## 29. A2-C-E：Reviewer 结果展示 UI

> 在章节工作台的候选面板里展示审阅状态与结构化问题。
> **只读展示**：不改后端、不改 review 数据、不加手动重检、不加采纳门禁。

### 29.1 数据流

```
点击候选「预览」
  ├─ GET /candidates/:candidateId            （正文，既有）
  └─ GET /candidates/:candidateId/review     （审阅，A2-C-D）
       ├─ queued / processing / run.running → 轮询（1s → 2s → 5s）
       └─ 终态 → 停止轮询
```

- 审阅状态只存在组件内存（`useState`），不写 `localStorage` / `sessionStorage`，也不进 URL；
- 页面**不**因为审阅读取失败而影响候选正文、采纳按钮或其它区块；
- 生成 / 采纳 / 版本流程完全复用既有实现，审阅面板只是新增一块只读区域。

### 29.2 旧请求隔离

- 请求身份是**单调序号**（`reviewSeqRef`），不是候选 id：同一候选「重新读取」、
  切换后再切回都会得到相同 id，只有序号能区分新旧请求；
- 每次加载 / 切换 / 手动重试都自增；旧请求（无论先发后到）完全静默：
  不写 review、不写 error、不改变 loading；
- 轮询循环同样带序号：切换候选后旧循环的下一次响应直接被丢弃并停止调度；
- 卸载 / 切换时清理定时器与 `visibilitychange` / `focus` 监听。

### 29.3 状态文案

| 条件 | 文案 | 色调 |
| --- | --- | --- |
| 选择候选后立即 | 正在读取审阅结果… | info |
| task `queued` | 等待审阅… | info |
| task `processing` | 按步骤：准备审阅上下文… / 模型审阅中… / 保存审阅结果… | info |
| run `succeeded` + `passed` | 未发现结构性问题 | ok |
| run `succeeded` + `!passed` | 发现 N 个问题 + `高 x · 中 y · 低 z` | warn |
| run / task `failed` | 审阅未完成，不影响当前候选采纳 | warn |
| task `cancelled` | 审阅已取消 | muted |
| task `succeeded` 但 `run=null` | 审阅结果异常（可「重新读取」，**不轮询**） | danger |
| `REVIEW_NOT_FOUND` | 暂无审阅结果 + 该候选还没有审阅记录，不影响预览与采纳。 | muted |
| 网络 / 500 | 审阅结果读取失败 + 局部「重新读取」 | danger |

- 未知 severity / type / step 一律回退到安全文案（`未标注严重度` / `其它问题` / `审阅中…`），
  不暴露内部枚举值，也不抛错；
- 通过时不显示分档统计（全 0 是噪音）。

### 29.4 问题展示与安全

- 按 `ordinal` 升序；severity 徽章 `高 / 中 / 低`（high = danger、medium = warn、low = 中性），
  type 用中文标签（合同偏离 / 设定矛盾 / 时间线冲突 / 物品状态冲突 / 情节线冲突 /
  人物一致性 / 文风问题）；
- `evidence` 与 `suggestion` 用 **React 文本节点**渲染，全链路无
  `dangerouslySetInnerHTML`：`<script>` / `<img onerror>` 只会作为文字显示；
  保留换行（`white-space: pre-wrap`）；
- 长文本 `overflow-wrap: anywhere` + `min-width: 0`，移动端不横向撑破。

### 29.5 采纳边界

- 采纳按钮的可用性**只**由既有章节 / 候选状态决定（`generatable` + 候选状态）；
- high / medium / low 一律不禁用、不二次确认、不追加门禁；
- 通过时提示"检查结果仅供作者参考，不会自动修改正文"，有问题时同样不免除作者的最终决定权；
- 面板不提供「重新审阅」按钮（本轮无手动重检），只有失败时的「重新读取」（同一次读取的重试）。

### 29.6 未做

手动重检 / 重试 / 取消审阅、high severity 采纳门禁、自动重写正文、
摘要读取 API / UI、事实 UI、后端 / migration 修改。

## 30. A2-D-D：章节版本摘要只读 API

> 让作者读到某个**正式版本**已成功生成的摘要。
> **只读**：不触发摘要任务、不重试、不重建，也不写审计；不做 UI。

### 30.1 接口

```text
GET /api/works/:workId/chapters/:chapterId/versions/:versionId/summary
```

```json
{
  "summary": {
    "id": "uuid",
    "chapterId": "uuid",
    "sourceVersionId": "uuid",
    "versionNo": 3,
    "summary": "章节摘要",
    "agentName": "summarizer.chapter",
    "agentVersion": "1.0.0",
    "createdAt": "ISO-8601"
  }
}
```

- 摘要按 **`sourceVersionId`** 定位：历史版本读到的是**那个版本**的摘要，
  不会被"当前最新版本"的摘要替换；
- `versionNo` 由 `chapter_versions` 关联读取（JOIN），不信任客户端或记忆中的版本号；
- 只返回已成功落库的摘要行；不返回 generation task、provider / model、prompt、
  租约或正文全文；
- `summary` 已由数据库 CHECK 保证 1..1000 且非空；
- 响应头 `Cache-Control: no-store`（沿用 `authJson`）。

### 30.2 查询与 404 语义

实现：`packages/workflow/src/chapter/summary-read.ts` 的
`getChapterVersionSummaryForAuthor`。

1. `requireOwnedWork`（会话里的作者 id）→ 他人作品 404 `NOT_FOUND`；
2. `requireChapterInWork` → 章节不属于作品 404 `NOT_FOUND`；
3. 单条查询同时取摘要与版本号，`where` 必须同时满足
   `source_version_id + chapter_id + work_id`：只按来源版本会让跨章节 / 跨作品
   读到别人的摘要；`chapter_summaries` 的复合外键
   `(source_version_id, chapter_id, work_id)` 保证三者一致；
4. 任一不满足（含"版本存在但还没有摘要""任务仍在排队 / 失败 / 被取消"）→
   统一 404 `SUMMARY_NOT_FOUND`，不区分"尚未生成"与"不是你的"。

### 30.3 前端

`apps/web/src/lib/chapter-summary-view.ts` + `fetchChapterVersionSummary()`：

- 严格解析：字段缺失 / 空串、`versionNo` 非正整数、`createdAt` 不可解析、
  摘要超长（>1000）→ 整份拒绝，收敛为 `ApiError('INTERNAL_ERROR')`；
- 404 保留 `SUMMARY_NOT_FOUND`，文案"该版本还没有摘要"；
- 只读接口不做 Origin 校验（与其它只读 GET 一致）；**本轮不加任何 UI 状态**。

### 30.4 未做

摘要 UI（版本阅读器里的摘要展示）、手动重试 / 重建、摘要回写正文、
Reviewer UI 修改、事实 UI、migration、RAG / 图谱。

## 31. A2-D-E：章节版本摘要展示 UI

> 在章节工作台的正式版本区展示**所选版本**已落库的摘要。
> 只读展示：不改后端、不触发摘要任务、不重试 / 重建、不写回正文。

### 31.1 数据流

```
选中正式版本（版本列表 / 采纳后自动选中 / 恢复后刷新）
  ├─ GET /versions/:versionId               （正文，既有）
  └─ GET /versions/:versionId/summary       （摘要，A2-D-D）
       ├─ 200 → 版本摘要卡片（版本号 + 生成时间 + 纯文本摘要）
       ├─ 404 SUMMARY_NOT_FOUND → 信息态
       └─ 5xx / 解析失败 → 读取失败 + 局部「重新读取」
```

- 摘要**按版本**读取：v1 / v2 / v3 各自展示自己的摘要，不会被最新版覆盖；
- 摘要状态只存在组件内存（`useState`），不写 `localStorage` / `sessionStorage`、不进 URL；
- 不轮询：接口只有 404 一种"没有"语义，无法据此判断"正在生成"。

### 31.2 旧请求隔离

- 请求身份是**单调序号**（`summarySeqRef`），不是 `versionId`：
  「同一版本重新读取」与「v2 → v1 → v2 切回」都会得到相同 id，只有序号能区分；
- 每次加载 / 切换 / 手动重试都自增，并 `abort` 上一次在途请求；
- 旧请求（序号过期）完全静默：不写 summary / error，也不改变 loading；
- 组件卸载时中止在途请求。

### 31.3 状态文案

| 条件 | 文案 | 色调 |
| --- | --- | --- |
| 加载中 | 正在读取版本摘要… | info |
| 成功 | 版本摘要 + `版本 vN · 生成于 …` + 摘要正文 | ok |
| 404 `SUMMARY_NOT_FOUND` | 该版本暂无摘要 / 摘要可能仍在生成、生成失败，或定稿时模型未配置。 | muted |
| 5xx / 解析失败 | 版本摘要读取失败 + 局部「重新读取」 | danger |
| 尚未读取 / 未知状态 | 尚未读取版本摘要 / 版本摘要状态未知 | muted |

- 404 是**信息态**，不是红色错误：它同时可能是"仍在生成"、「生成失败」、「定稿时模型未配置」；
- 未知状态回退到安全文案，不暴露内部枚举。

### 31.4 展示与边界

- 摘要正文用 React 文本节点渲染，`white-space: pre-wrap` 保留换行；
  全链路无 `dangerouslySetInnerHTML`，`<script>` / `<img onerror>` 只作为文字显示；
- 只显示版本号与生成时间，不显示 provider / model / task / prompt / requestId；
- 长文本 `overflow-wrap: anywhere` + `min-width: 0`，移动端不横向撑破；
- 摘要读取失败**不**关闭编辑器、不清空未保存草稿、不改变所选版本 / 正文 / diff /
  恢复 / 定稿的可用性；摘要也不回写正文。

### 31.5 未做

摘要重试 / 重建、摘要写回正文、摘要任务状态查询（因此无轮询）、
Reviewer UI 修改、事实 UI、RAG / 图谱、migration。

## 32. A2-E：连续性事实候选只读审阅 UI

> 在章节工作台增加事实审阅区：对**当前定稿的最新正式版本**显式触发提取、
> 按六类过滤查看候选。**只读**：没有接受 / 拒绝 / 批量决策 / 写回实体，
> 不改章节状态、版本、实体或物品事件，也不改后端。

### 32.1 提取入口

| 条件 | 行为 |
| --- | --- |
| 章节 `finalized` + 选中当前最新正式版本 + 空闲 | 显示「提取事实」 |
| 章节未定稿 | 不显示；提示「章节定稿后才能提取连续性事实候选。」 |
| 选中历史版本 | 不显示；提示「提取仅针对最新正式版本，请先选择最新版本。」 |
| 正在读取另一个版本（`versionLoading`） | 不显示（`selectedVersion` 还是旧值，不能用它发请求） |
| 提交中 | 按钮保留但禁用、文案「提取中…」（不能靠消失表达进度） |

- 点击调用 `extractChapterFactsFromApi(workId, chapterId, selectedVersion.id)`；
- `created=true` → 「已提取 N 条候选，仅作审阅，不会自动修改设定。」；
  `created=false` → 「已读取既有结果（N 条候选），本次没有新增。」；
- 成功后按**当前筛选**重读列表；不自动采纳、不跳转、不改任何其它区块；
- `IN_PROGRESS` / `LEASE_LOST` / `NOT_FINALIZED` / `SOURCE_VERSION_STALE` /
  `FACTS_INVALID` / `EXTRACTION_FAILED` 各自映射到固定中文文案，
  未知错误码与非 API 错误回退到「提取失败，请稍后重试。」，不回显原始异常；
- 提取中刷新页面：`extracting` 只存在组件内存，刷新即消失；页面按
  `GET /facts` 的真实结果重新渲染，不会留下永久 loading。

### 32.2 过滤与列表

- 过滤项固定为「全部 + 六类」（人物状态 / 关系变化 / 物品变化 / 境界进展 /
  情节线索 / 人物位置），值直接使用 `factType` 白名单；
- 过滤只在**服务端**做（`GET /facts?factType=...`），客户端不裁剪结果；
  「全部」不带 `factType` 参数；
- 请求身份是**单调序号**（`factSeqRef`），不是过滤值：「人物状态 → 全部 →
  人物状态」首尾参数完全相同，只有序号能识别当前请求；旧响应完全静默，
  不写列表 / 错误 / loading；
- 不轮询：列表只在进入页面、切换筛选、手动重读、提取成功后请求；
- 展示 `total`：「全部」为「共 N 条候选」，筛选态为「当前筛选共 N 条候选」；
- `truncated=true` 必须显示「结果较多：共 N 条候选，仅显示最近 200 条。」，
  不允许静默截断；
- 空态分两种：
  - 完全没有候选（`全部` 的 total 为 0）→「还没有事实候选」+ 提示提取；
  - 只是当前筛选为空（`全部` 的 total > 0）→「当前筛选下没有候选」+ 提示切换；
  - `全部` 从未读取成功过（total 未知）→ 不声称"没有任何候选"。

### 32.3 候选卡片

- 中文 `factType` 徽章、`版本 vN`、创建时间；
- `summary` 与 `reason` 用 React 文本节点 + `pre-wrap`，换行保留；
- `subjectId` / `objectId` 只展示前 8 位（`主体 11111111…` / `客体 …`），
  地点名展示为 `地点 xxx`，线索状态展示为 `线索新线索 / 有推进 / 已解决`；
- **不展示**：正文、prompt、模型原始响应、`attemptToken`、provider / model、
  run / task 的内部字段；
- 未知 `factType` / 线索状态一律回退到安全文案，不回显原始枚举。

### 32.4 错误与边界

- 列表读取失败只影响事实区：正文、版本元信息、摘要卡片、Reviewer 面板、
  编辑器草稿都不受影响；失败给「重新读取」（同一筛选重试）；
- 提取失败同样只影响事实区，错误显示在面板内；
- 面板内只有：提取、7 个筛选、失败时的「重新读取」；**没有**接受 / 拒绝 /
  采纳 / 批量 / 写回入口；
- 事实状态只存在组件内存：不写 `localStorage` / `sessionStorage`、不进 URL、
  不写日志；候选 payload 只在内存中渲染。

### 32.5 未做

事实接受 / 拒绝、批量决策、实体与物品事件写回、事实编辑、按候选查看 run 详情、
自动重写 / 摘要重建、RAG / embedding / 图谱、migration、后端改动。

## 33. A2-F-A：事实候选决策记录与 API

> 让作者对成功事实候选记录终态决定（接受 / 拒绝）。
> **只记录决定**：不写回人物 / 物品 / 势力 / 关系 / 境界，不创建或修改物品事件，
> 不做批量、不做撤销 / 改判，也没有 UI。

### 33.1 决策语义

| decision | 语义 | 副作用 |
| --- | --- | --- |
| `accepted` | 可作为**后续写回**的输入 | 仅写 `chapter_fact_decisions` 一行 + 一条审计 |
| `rejected` | 明确不采纳该候选 | 同上 |

- 决定是**终态**：`UNIQUE(candidate_id)` + append-only，数据库拒绝 UPDATE / DELETE；
- 同决定重复提交 → 200 `deduplicated=true`（不新增行、不新增审计、`decidedAt` 不变）；
- 不同决定 → 409 `CONTINUITY_FACT_ALREADY_DECIDED`，**不翻转**；
- 首次决定 → 201。

### 33.2 接口

```text
POST /api/works/:workId/chapters/:chapterId/facts/:candidateId/decision
{ "decision": "accepted" | "rejected" }
```

```json
{
  "decision": {
    "candidateId": "uuid",
    "decision": "accepted",
    "decidedAt": "ISO-8601",
    "deduplicated": false
  }
}
```

- 请求体严格白名单：只有 `decision`；缺字段 / `null` / 非字符串 /
  `accepted` 之外的取值（含大小写变体）一律 400，不做"默认接受"；
- 写接口**校验 Origin**（`INVALID_ORIGIN` 403）；未登录 401、管理员 403；
- 作者必须拥有作品：他人作品 404；跨作品 / 跨章节 / 随机候选 404（不区分）；
- 只允许**成功 run** 的候选（失败 run 从不产生候选，这里是防御性拒绝）；
- 只允许**当前定稿**且候选所属版本仍是**当前最新正式版本**的候选，
  否则 409 `CONTINUITY_FACT_DECISION_STALE`；
- 响应只含 `candidateId / decision / decidedAt / deduplicated`：
  不含 payload、summary / reason、正文、prompt、模型原始响应或 provider / model。

### 33.3 事务、并发与审计

`runWorkWrite` 作品级 advisory lock 内一次完成：

1. `requireOwnedWork`；
2. 候选归属（`id + work_id + chapter_id`）与 run 状态；
3. 章节状态与最新版本；
4. 已有决定（幂等 / 冲突）；
5. 插入决定 + 写审计 `continuity.fact_decided`（同一事务，审计失败整体回滚）。

- 审计 `detail` 固定 5 个键：`workId / chapterId / sourceVersionId / candidateId /
  decision`；**不含** payload、summary / reason、正文或模型响应；
- 并发同决定：一个 201、一个 200 幂等，数据库一行、审计一条；
- 并发不同决定：一个 201、一个 409，仍只有一行；
- 死锁 / 序列化失败 → 409 `CONCURRENT_MODIFICATION`。

### 33.4 数据边界

- 决策表没有正文、payload 副本、prompt 或密钥列；
- 接受**不会**修改实体、属性、关系、境界或物品事件：E2E / 集成测试对
  实体快照、属性快照、物品事件数量、章节状态、版本数量逐一比对；
- 决策不改变章节状态与版本：人工 revision 后旧候选的决定保留为历史记录，
  但**不能再做新决定**（STALE）。

### 33.5 未做

实体 / 物品事件写回、批量决定、撤销 / 改判、决策 UI、决策历史视图、
自动采纳、事实候选质量评估、RAG / embedding / 图谱。

## 34. A2-F-B：事实决策状态读取模型

> 让事实列表与候选详情回显作者已有的决定，供后续决策 UI 消费。
> **只读**：不新增写接口、不改任何表、不做 UI、不做统计汇总。

### 34.1 契约

```json
{
  "decision": {
    "value": "accepted | rejected",
    "decidedAt": "ISO-8601"
  }
}
```

- `GET /api/works/:workId/chapters/:chapterId/facts` 的**每条** fact 增加
  `decision: { value, decidedAt } | null`；
- `GET /api/works/:workId/chapters/:chapterId/facts/:candidateId` 的 `fact` 同样增加；
- 未决定（LEFT JOIN 未命中）→ `decision = null`；
- 已有字段语义不变：排序仍是 `created_at desc → id desc`，`total` / `truncated` 不变，
  仍只包含**成功 run** 的候选；
- **不返回** `decidedBy`、payload 副本、正文、prompt、provider / model；
- 只读：不写审计、不改 task / run / candidate / decision。

### 34.2 查询

```sql
FROM "chapter_fact_candidates" c
JOIN "chapter_fact_runs" r ON r."id" = c."run_id"
LEFT JOIN "chapter_fact_decisions" d
  ON d."candidate_id" = c."id"
 AND d."work_id" = c."work_id"
 AND d."chapter_id" = c."chapter_id"
WHERE ... AND r."status" = 'succeeded'
```

- **单条 SQL**：列表仍只有一次 `$queryRaw`，`count(*) over()` 与集合同快照；
  `UNIQUE(candidate_id)` 保证 LEFT JOIN 不会放大行数，因此 `total` 不受影响；
- 不做 N+1：列表路径**不访问** `chapterFactDecision` 代理（测试用计数代理守卫）；
- 详情路径按 `candidateId + chapterId + workId` 三条件读取决定；
- 三条件中的 `candidate_id` 是决定性的（决定与候选一一对应）；
  `work_id` / `chapter_id` 是纵深防御——数据库的复合外键已经保证三者一致，
  单独移除这两个条件在现有约束下不可观测，但保留可以防止将来放宽唯一性后跨章节串读。

### 34.3 异常值处理

- `value` 只接受 `accepted` / `rejected`；历史 / 损坏值一律按"未决定"处理（`null`），
  不把数据库里的异常枚举带到界面上；
- 决定行缺少 `decidedAt` 同样按"未决定"处理（不显示半个决定）。

### 34.4 未做

决策 UI（接受 / 拒绝按钮、已决标记）、决策统计、批量决定、撤销 / 改判、
实体写回、migration、新的写接口。

## 35. A2-F-C：事实候选决策 UI

> 让作者在事实审阅区对候选记录终态决定（接受 / 拒绝）。
> **只记录**：不写回人物 / 物品 / 势力 / 关系 / 境界，也没有撤销 / 改判。

### 35.1 可决定条件

| 条件 | 不满足时的表现 |
| --- | --- |
| 章节 `finalized` | 面板级说明「章节定稿后才能对事实候选做出决定。」，不出现任何决定按钮 |
| `candidate.sourceVersionId === 当前最新正式版本 id` | 候选级说明「仅当前最新定稿版本可做决定。」，不出现该候选的决定按钮 |
| `candidate.decision === null` | 已决候选显示徽章与决定时间，**隐藏**接受 / 拒绝按钮 |
| 该候选当前没有在提交 | 提交中两个按钮都禁用，文案变为「记录中…」 |

判定顺序固定：已决 → 章节未定稿 → 候选版本过期 → 提交中 → 可决定。
**已决排在最前**，保证已决定候选永远不会被当成可决定。

### 35.2 操作

- 调用 `decideChapterFactFromApi(workId, chapterId, candidateId, decision)`；
- 成功后**只更新该候选的 decision**，不重载整个列表；
- 同决定幂等（200 `deduplicated=true`）同样展示已决状态，不报错；
- 失败只影响当前候选：不清空列表、不覆盖提取提示。

### 35.3 已决展示

| 决定值 | 徽章 | 色调 |
| --- | --- | --- |
| `accepted` | 已接受 | `badge--ok`（成功色） |
| `rejected` | 已拒绝 | 默认徽章（中性色） |

- 同时显示决定时间（「决定于 …」）；
- 隐藏接受 / 拒绝按钮（决定是终态，不提供撤销 / 改判）；
- 给出统一声明：「决定已记录；当前不会自动修改人物、物品、势力、关系或境界。」

### 35.4 错误文案

| 错误码 | 文案 |
| --- | --- |
| `CONTINUITY_FACT_ALREADY_DECIDED` | 该候选已做出不同决定，不能改判。 |
| `CONTINUITY_FACT_DECISION_STALE` | 章节或版本已变化，不能继续决定。 |
| 其它错误码 / 网络异常 | 决定提交失败，请稍后重试。 |

未知错误码与非 API 错误（网络失败）都回退到通用文案，**不回显原始异常**。

### 35.5 并发

- **每条候选独立 in-flight**：一条在提交不影响其它候选；
- in-flight 用 **ref** 判定（不是 state）：state 更新是异步的，同一个 tick 内的
  重复点击会在 state 生效前再发一次请求；
- 双击 / 同时点接受与拒绝**只发一个请求**，且第一个请求胜出；
- 事实列表有**版本身份**：每次发起列表读取自增。决定请求发出时记下当时的版本，
  响应回来时若版本已变（期间切换了筛选或重新读取过列表），这次响应**完全静默**
  ——不写决定、不写徽章、不写错误，避免旧响应覆盖新列表；
  当前列表来自服务端，本身就是权威。

### 35.6 数据边界

- 不展示 `decidedBy`、payload 副本、正文、prompt、provider / model；
- 决定状态只存在组件内存：不写 Web Storage / URL / 日志；
- 没有批量决定、撤销、改判或写回入口。

### 35.7 未做

实体 / 物品事件写回、撤销 / 改判、批量决定、决策历史视图、决策统计、
migration、新的写接口。

---

## 36. C1-A：Coordinator Agent 契约与 Runtime

C1-A 把“小说创作”从固定步骤向导切换为**单 Coordinator Agent 动态问答**。
Runtime 仍是代码控制的持久化与执行层；Coordinator 只输出结构化的下一步 action。

### 36.1 Agent 契约

- `novel.coordinator@1.0.0`，`maxOutputTokens = 1024`；
- 输入：作者 id、原始 `requestText`、当前目标、步骤摘要、回答历史与预算信息；
- 输出（严格 JSON Schema）：

```json
{
  "action": "ask_user | finish",
  "objective": "当前步骤目标",
  "input": {
    "question": "string | null",
    "options": ["string"],
    "finishReason": "string | null"
  },
  "decisionSummary": "给作者看的一句话"
}
```

- JSON Schema 允许 `question` / `finishReason` 为 `string | null`，交叉语义由
  `validateNovelCoordinatorAction` 负责：
  - `ask_user`：`question` 非空、`options` 0–6 个（空数组表示开放式回答；非空时每项
    trim 后必须非空且不重复）、`finishReason === null`；
  - `finish`：`question === null`、`options` 为空、`finishReason` 非空；
  - `objective` / `decisionSummary` 非空且长度受限；
  - 任何 SQL、Prisma 调用、文件路径、shell 或 HTML 片段一律拒绝。

### 36.2 工具工作流

`NOVEL_TOOL_WORKFLOWS` 是唯一工具注册表，当前只注册：

| 工具 | 允许来源状态 | 成功迁移 | sideEffect | 重试 | 超时 |
| --- | --- | --- | --- | --- | --- |
| `ask_user` | `running` | `waiting_user` | `read_only` | 1 | 60s |
| `finish` | `running` | `completed` | `read_only` | 1 | 60s |

Runtime 的校验顺序固定为：注册表 → `NOVEL_ALLOWED_TOOLS` → 来源状态 →
工具 `inputSchema`。任一失败都写 failed step（或直接失败），不产生业务副作用。
C1-A **不产生 `waiting_approval`**，也不创建 Work、章节或正文。

### 36.3 Runtime 边界

`NovelCoordinatorWorker.runOnce()` 负责：

- 过期租约回收：有 `cancel_requested_at` 的 running run 直接 `cancelled`，否则重排 `queued`；
- `FOR UPDATE SKIP LOCKED` 领取单条 run，写 `locked_by / lease_until / heartbeat_at`；
- 可选 `claimAuthorId` 把领取范围限定到单一作者；生产默认不设置，仍领取全部
  queued run。runtime 测试使用各自唯一测试作者，避免共享 PostgreSQL 时并行
  Vitest 文件互相领取其它用例的 run；
- 心跳与 fence：所有提交条件都带 `status = 'running' AND locked_by = 本 Worker
  AND state_version = 读取时版本 AND cancel_requested_at IS NULL AND
  lease_until > clock_timestamp()`；租约是否有效由 PostgreSQL 计算，禁止应用进程用
  `Date.now()` 比较 `lease_until`。fence 通过后、最终条件 UPDATE 前租约若过期，
  UPDATE 必须返回 0 行并放弃 step / state 提交；
- 两个独立信号：`leaseAbort` 只由心跳失败、取消或真实 fence 失败触发；每次 attempt
  使用独立的 `attemptAbort`，只负责单次模型调用超时。`attemptAbort` 不参与
  `checkFence`，超时不得被误判为租约丢失；
- 模型硬超时：`Promise.race` 截断 Provider，即使 Provider 不监听 signal；
  `modelCallTimeoutMs` 可注入（生产默认 60 秒，测试用更短值）。单次超时记一条
  `MODEL_TIMEOUT` 调用、作为该 attempt 的可重试失败，下一次 attempt 使用新的
  `attemptAbort`；attempt 用尽后在同一 run 提交 failed step + `failed`；
- 调用遥测与状态提交解耦：每次实际模型调用完成后立即 append 一条脱敏
  `novel_agent_calls`（`step_id = NULL`），使用调用级稳定 UUID 作为主键，同一逻辑
  调用只写一次。旧 Worker 晚返回时可以补写它实际发生的调用日志，但不得写 step、
  state、问题或任何创作资料；
- 失败调用的 usage 保留：Provider 已返回 usage 后，即使输出 Schema 校验失败
  或内容 JSON 解析失败，也必须把 `provider / model / promptTokens /
  completionTokens / latencyMs` 附在安全错误上，由 Runtime 写入调用遥测；
  只有 Provider 确实没有返回 usage 时才记 0。错误与调用日志不得携带 prompt、
  原始输出、正文或底层异常；
- 预算：`remainingSteps <= 0` 直接失败且不写 step；token 预算读取所有实际调用日志
  （含失败重试、超时、取消），超限写 failed step 并记录
  `NOVEL_RUN_BUDGET_EXCEEDED`；
- 循环熔断：`hash(action + question/options/finishReason)` 连续 3 次相同 →
  `COORDINATOR_LOOP_DETECTED`；
- 成功提交：条件 UPDATE run + 插入一条 `novel_run_steps`，在同一事务；旧 Worker
  条件 UPDATE 无行时抛 `CommitAborted('lease-lost')`，整事务回滚，`runOnce` 返回
  `'lease-lost'`；
- 读取：`readNovelRun()` 使用 `RepeatableRead` 事务在同一快照读取 run 与最新成功
  step，避免返回“旧 version + 新 question”；DTO 不变。

### 36.4 持久化

`novel_runs` / `novel_run_steps` / `novel_agent_calls` 的列、CHECK 与触发器见
[`03-data-model.md`](03-data-model.md) 的 3.15。要点：

- `request_text`、`max_steps`、归属与创建时间不可变；
- 状态迁移白名单由触发器把关，终态不可离开；
- step / call append-only，run 不可删除；
- step 的 `input_hash` 与 call 日志都不包含 prompt、原始响应或密钥。

### 36.5 Worker 与健康检查

- `apps/worker` 同时运行 generation 循环与 novel 循环；
- 两个循环共享 `/healthz`，`mergeWorkerLoopSnapshots` 取最严重状态
  （`ready < starting < retrying < stopping < failed`），合并连续失败、错误码、
  退避与最早成功时间；
- 任一循环永久失败或抛错 → 进程以退出码 1 优雅关闭；
- Mock 模式使用 `createNovelCoordinatorMockProvider()`，真实模式复用
  `createModelProvider(providerConfig)`。

### 36.6 API 与动态问答页

| 方法与路径 | 行为 |
| --- | --- |
| `POST /api/novel-runs` | 创建 run；只接受 `requestText`，1–2000 字；201 只返回 `runId/status/version` |
| `GET /api/novel-runs/:runId` | 读取当前视图；跨作者或畸形 id 统一 404 |
| `POST /api/novel-runs/:runId/answer` | 只接受 `expectedVersion` 与 `answer`；幂等 / 冲突 / 非法状态用稳定错误码 |
| `POST /api/novel-runs/:runId/cancel` | 非终态幂等取消；终态原样返回 |

所有写接口都校验登录、作者角色与 Origin；管理员无普通 run 入口。

页面 `/novel-runs/[runId]`：

- 1s → 2s → 5s 轮询；`isPageHidden()` 在初始 tick 前、每次成功/失败安排下一次 timer
  前都会检查：隐藏时清 timer 且不排新 timer，恢复可见立即补一次并重置退避；
- 请求带单调 `seq` 与 `AbortController`，旧响应不能覆盖新状态；
- 回答提交带当前 `version`；409 时提示并立即重取，不覆盖作者输入；
- 终态停止轮询并展示结论；取消按钮只在非终态出现；
- 问题、选项、摘要、错误全部按纯文本渲染，不使用 `dangerouslySetInnerHTML`；
- 顶部「写作台 → 写新小说」只有一个目标输入框，不做题材预设或向导。

### 36.7 C1-B 前置：Work 绑定

C1-A 的 migration 把 `novel_runs.work_id` 设为不可变（创建后不能 UPDATE），
这是为了防止问答中途篡改归属。C1-B 若要在同一 run 上“创建或绑定 Work”，
开工前必须先设计受控的一次性绑定方案，二选一：

- 新增专用绑定表（run_id ↔ work_id，唯一约束 + 作者校验），不改 run 的可变字段；
- 或在新的一份**未发布** migration 中允许 `NULL → work_id` 的单次迁移，并由触发器
  保证只能发生一次。

无论哪种方案都必须满足：

- 绑定的作品属于同一作者（`works.id + works.author_id` 复合校验）；
- 只能从未绑定变为已绑定一次，不允许改绑或解绑；
- 不把 Work 创建 / 绑定能力塞进本次 C1-A 修复卡。

本次修复不实现任何 Work 功能。

### 36.8 未做

故事规划 Agent（创意 / 世界观 / 人物 / 剧情 / 三级大纲）、World / Character /
Plot Agent、三级大纲、正式故事圣经投影、创建 Work、正文生成、事实写回、
RAG、图数据库与任何自动采纳。

C1-B-A1 只完成「故事候选」数据域 + Concept Agent + 内部服务；
C1-B-A2 已把 Coordinator 1.1、`concept.generate` / `artifact.request_approval`
工具、GET / decision API 接入 Runtime（见 36.10）；UI 与浏览器 E2E 留给 C1-B-A3。
`waiting_approval` 状态与作者确认闭环已在 C1-B-A1 的服务 / 数据层打通，
C1-B-A2 起由 Coordinator 实际产生。

### 36.9 C1-B-A1：Concept Agent 与故事候选域

- Agent：`novel.concept@1.0.0`，工具名 `concept.generate`（C1-B-A2 已注册到
  Runtime 白名单）；
- 输入只允许 `requestText`、`knownFacts[]`、`authorFocus`（nullable）；不包含
  prompt、密钥、数据库行或任意工具；
- 输出严格 JSON：`titleSuggestions`（1–3）、`logline`、`coreConflict`、
  `targetAudience`、`tone`、`sellingPoints`（3–6）、`themes`（1–5）、
  `storyPromise`、`openQuestions`（0–5）；
- 语义校验：所有字符串 trim 后非空；数组元素 trim、去重；拒绝 HTML / Markdown
  标题 / 代码围栏 / SQL / Prisma / 文件路径 / shell，以及任何“下一步工具 / 数据库命令 /
  正式写入”意图；失败统一 `AGENT_OUTPUT_INVALID`，错误只含路径与固定原因，不回显原文；
- `createNovelConceptMockProvider()`：确定、非空、不读时钟 / Key / 网络，
  不复制作者原文，输出通过同一 Schema + 语义校验；
- 内部服务（不暴露 HTTP）：
  - `createConceptCandidate`：首次创建 artifact + revision 1；draft / rejected
    每次生成 revision N+1 并回到 draft；同内容（规范 JSON 哈希）不新增 revision；
    每次实际调用写一条 `call_kind = 'tool'` 脱敏遥测；
  - `requestConceptApproval`：draft → pending_approval，run → waiting_approval；
  - `decideConceptArtifact`：pending / 当前 revision 才能决定；approved / rejected
    后 run 回到 queued；同决定幂等，不同决定 409；
  - `readConceptArtifact`：只返回 artifact / 当前 revision 内容 / decision；
    不返回 `stateSummary`、prompt、provider / model 调用日志、租约或其它候选；
    read-by-id 只匹配 `artifact_type = 'concept'`，并校验 revision 的
    `schema_version` / `source_agent`；其它类型 id 与随机 / 跨 run / 跨作者 id
    统一 `NOVEL_ARTIFACT_NOT_FOUND`；
- Fence：模型调用前后都校验 run `state_version` 与 artifact `current_revision`；
  旧 Worker 晚返回不能覆盖新 artifact state；真实发生的调用遥测仍保留；
- 稳定错误码：`NOVEL_ARTIFACT_NOT_FOUND`（404，跨作者统一）、
  `NOVEL_ARTIFACT_VERSION_CONFLICT`、`NOVEL_ARTIFACT_DECISION_STALE`、
  `NOVEL_ARTIFACT_ALREADY_DECIDED`、`NOVEL_ARTIFACT_ALREADY_APPROVED`；
- 数据域：`novel_artifacts` / `novel_artifact_revisions` / `novel_artifact_decisions`
  三张表；revision / decision append-only；artifact 与 decision 状态自洽
  （`approved` / `rejected` 与当前 revision decision 值必须完全相同，由即时 guard
  与延迟约束触发器 `novel_artifact_decision_consistency` 双重保证；只插 decision
  不更新 artifact 的事务在提交时失败）；`current_revision` 与 revision 最大编号一致；
- `novel_agent_calls` 自本卡起允许 `call_kind = 'tool'`，`step_id` 允许为空（
  A2 接 Runtime 后关联 step）；
- `novel_runs` 状态机扩展：`queued / waiting_user → waiting_approval`，
  使未接 Runtime 的内部服务也能完成作者确认闭环；`waiting_approval → queued`
  已存在。C1-B-A2 的实际路径仍是 `running → waiting_approval`。
- 本卡没有 HTTP API / UI / 浏览器 E2E，也没有 Work 创建 / 绑定。

### 36.10 C1-B-A2：Coordinator 1.1 与 Concept Tools/API

**Coordinator 1.1 契约**

- `novel.coordinator@1.1.0`（保留 1.0.0 供历史测试）；action 为
  `ask_user | call_tool | request_approval | finish`，tool 与 action 严格配对：
  `ask_user→ask_user`、`call_tool→concept.generate`、
  `request_approval→artifact.request_approval`、`finish→finish`；
- 顶层与 `input` 都拒绝未知字段；`input` 固定六字段
  `question / options / finishReason / focus / artifactId / revisionNo`，
  非本 action 字段必须为 `null` / 空数组；
- `focus` 为 1..2000 字文本或 null；`artifactId` 必须是 UUID；`revisionNo` 正整数；
  文本继续拒绝 SQL / Prisma / 路径 / shell / HTML 与工具或写库意图；
- Coordinator 不直接访问数据库、不写 artifact / Work / entity，每次只输出一个 action。

**动态 allowedTools（数据库计算，不信任模型）**

| concept artifact 状态 | 可用工具 |
| --- | --- |
| 无 / `draft` / `rejected`（无 artifact 或可重生成） | `ask_user` / `concept.generate` / `finish` |
| `draft`（已有候选） | `ask_user` / `artifact.request_approval` / `finish` |
| `approved` / `pending_approval` | `ask_user` / `finish` |
| `waiting_approval` | Worker 不运行 |

`concept.generate` / `artifact.request_approval` 在 `waiting_approval` 一律拒绝；
Runtime 对模型返回的 tool 再做白名单、状态迁移与预算校验。

**ToolWorkflow 与 Runtime 事务边界**

- 四个工具：`ask_user`、`concept.generate`、`artifact.request_approval`、`finish`；
- 模型调用必须发生在长事务外：先只读快照 → 调用 Concept Agent →
  立即写脱敏 `novel_agent_calls`（`call_kind='tool'`，`step_id` 可空）→
  再进入单步事务；
- 单步事务顺序：`novel_runs` 行锁 → fence（`state_version`、`locked_by`、
  `lease_until > clock_timestamp()`、取消优先）→ 工具 `commit` →
  run 条件 UPDATE + step INSERT 同事务提交；
- `concept.generate` 的 artifact / revision / step / run 必须同一事务：
  任一失败整体回滚，不残留半个候选、step 或状态迁移；
- `artifact.request_approval` 只把 artifact 置 `pending_approval`、run 置
  `waiting_approval`，不调用模型；`finish` 置 `completed`；
- 旧 Worker 晚返回：run / artifact 双 fence 失败后只保留真实发生的调用遥测，
  不写 artifact、step 或 run state。

**HTTP API**

- `GET /api/novel-runs/:runId/artifacts/concept`：作者会话必需；
  返回 artifact / 当前 revision 内容 / decision；跨作者 / 不存在 / 畸形 id
  统一 404 `NOVEL_ARTIFACT_NOT_FOUND`；`Cache-Control: no-store`；
- `POST /api/novel-runs/:runId/artifacts/:artifactId/decision`：
  请求白名单 `{ expectedVersion, revisionNo, decision }`；
  首次决策 201，同决定重试 200（`deduplicated=true`），不同决定 409；
  旧 `expectedVersion` / 非当前 revision 409；未登录 401、管理员 403、
  缺 Origin 403、未知字段 400；
- approved / rejected 与 run → `queued` 同事务提交；作者是唯一签发者；
- 决策后再由 Coordinator 决定下一步（本卡不自动生成下一候选）。

**Mock 与测试**

- `createNovelMockProvider()` 按 system prompt 身份分派
  `novel.concept` / Coordinator；未知 Agent 直接
  `MODEL_INVALID_RESPONSE`，不静默回落；
- 真实 PostgreSQL 覆盖：契约、动态白名单、同事务、幂等、并发决策、
  旧 version / revision、旧 Worker 隔离、模型失败回滚、跨作者 404；
- 本卡无 UI；浏览器 E2E 仅回归，C1-B-A3 必须新增 Concept 候选 UI E2E。

### 36.11 C1-B-A3：Concept 候选 UI 与浏览器 E2E

**Worker Mock 配置**

- `NOVEL_COORDINATOR_MODE=mock-questions|mock-concept`；缺省
  `mock-questions`，保持 C1-A 问答 E2E；
- 只影响 Mock Provider 构造参数，不改 Agent 契约、不按调用次数 / 随机值
  切换；production 的 OpenAI-compatible Provider 不受影响；
- 非法值在构造 Provider 之前抛 `WorkerConfigError`，错误信息不回显原值。

**前端 API 与严格解析**

- `NovelRunStatus` 增加 `waiting_approval`（来自 A1 数据库状态机）；
- `ChapterConceptArtifact` / `ChapterConceptDecision` / `ChapterConceptContent`
  与 A2 GET DTO 字段一一对应；不包含 prompt、provider / model、
  `stateSummary`、租约或未被 A2 暴露的字段；
- `fetchConceptArtifact(runId, { signal? })`：
  顶层 / content 拒绝未知字段；status 白名单；`currentRevision === revisionNo`
  且为正整数；decision 只允许 `approved | rejected` + `decidedAt`；
  `approved ⇔ approved decision`、`rejected ⇔ rejected decision`、
  `draft / pending_approval ⇒ 无 decision`；标题 / 卖点 / 主题 / 开放问题的
  数量与字符长度与 A1 Concept Schema 一致；空值、空白、超长、类型错误全部拒绝；
  畸形成功响应统一映射 `INTERNAL_ERROR`，HTTP 404 保留
  `NOVEL_ARTIFACT_NOT_FOUND`；
- `decideConceptArtifact(runId, artifactId, { expectedVersion, revisionNo, decision })`：
  只发送这三个字段；成功响应严格解析；409 冲突码原样保留。

**页面闭环**

- `/novel-runs/[runId]` 增加只读 / 确认区，固定问答区不变；
- 状态：读取中 / 404 无候选 / `draft` / `pending_approval` / `approved` /
  `rejected` / 读取失败 + 局部「重新读取」；
- 候选卡片展示标题建议、hook、核心冲突、目标读者、叙事基调、卖点、主题、
  阅读承诺、开放问题与 `版本 vN · revision N`（全部来自服务端响应）；
- 只在 run `waiting_approval` + 候选 `pending_approval` 时显示「批准这个方向」
  与「退回重做」；提交中两按钮同时禁用；
- 批准 / 退回只更新状态与 decision，不覆盖候选字段；成功后重读 run + artifact；
  run 恢复 `queued` 后重新启动 run 轮询；退回提示"等待重新生成"；
- 409 / stale：保留提示并立即重读 run + artifact；读取失败不清空已有候选；
- 不使用 localStorage / sessionStorage 恢复候选。

**请求隔离与安全**

- run 轮询 1s → 2s → 5s；artifact 使用独立单调序号 + AbortController；
  artifact 结果同时校验自身序号与当时 run 序号，旧响应整体丢弃；
- 页面隐藏时暂停调度、在途 run 返回后也不再发起 artifact；恢复可见立即
  刷新 run + artifact 并重置退避；
- 同一候选批准 / 退回共用 in-flight ref，双击与同时点两个按钮只发一个请求；
- 所有候选字段、问题、选项走 React 文本节点，`white-space: pre-wrap` +
  `overflow-wrap: anywhere`；不使用 `dangerouslySetInnerHTML`；
  E2E 注入 `<script>` / `<img onerror>` 只显示原文。

**E2E 编排**

- 同一份 Playwright 套件分两次运行：Worker 默认 `mock-questions` 跑
  `--grep-invert @concept` 的既有 160 条；随后重启 Worker 为
  `mock-concept`，只跑 `--grep @concept` 的 Concept UI 用例；
- Concept 用例前半段走真实 web + Worker 的生成 / 批准 / 退回；
  后半段用请求拦截验证 404、局部重试、XSS、可见性、迟到响应与移动端布局，
  不替换整个页面组件；
- 无新增 migration；空库 16 migrations / 29 表 / 27 触发器 / 86 CHECK；
- 新增 10 条浏览器 E2E，全量 E2E **170**；全量单测 **1273**；
  两次灵敏度验证分别覆盖按钮门禁与 revision 一致性。

### 36.12 C1-B-B1-A：Worldbuilding artifact 与 Agent

**数据域（复用 generic artifact，不新建表）**

- `artifact_type` 扩展为 `concept | world`；revision `schema_version` 扩展为
  `concept@1.0.0 | world@1.0.0`；
- `novel_artifact_revisions` 新增 `depends_on_artifact_id` /
  `depends_on_revision_no`，自引用复合外键指向 `(artifact_id, revision_no)`；
- `novel_artifact_revisions_guard` 扩展：
  - `schema_version` 必须与 artifact type 一一对应：
    `concept → concept@1.0.0`、`world → world@1.0.0`；错误配对在 revision
    INSERT 时即被拒绝，事务回滚后 revision 与 `current_revision` 保持不变；
  - world revision 必须记录依赖；
  - 依赖必须是同一 run / author、已 `approved`、`current_revision` 匹配的 concept；
  - concept revision 不允许携带依赖；
- 既有约束全部保持：`UNIQUE(run_id, artifact_type)`、append-only、
  approved / rejected 与 decision 值一致、`current_revision = MAX(revision_no)`、
  run / author 复合外键。

**Agent 契约**

- `novel.world@1.0.0`（工具名 `world.generate`，C1-B-B1-B 才注册到 Runtime）；
- 输入只允许 `requestText` / `knownFacts[]` / `authorFocus`（nullable）/
  `approvedConcept`；
- `approvedConcept` 由服务层从「同一 run / author、已 approved、当前 revision」
  的 concept 内容装配，只含安全结构化字段；draft / rejected / 其它作者版本
  不进入输入；
- 输出严格 JSON：`overview`、`coreRules`（3–8）、`locations`（3–10）、
  `factions`（2–8）、`history`、`constraints`（3–8）、`openQuestions`（0–5）；
- 语义校验：trim 后非空、数组元素去重、长度与数量受限；拒绝 HTML / Markdown
  标题 / 代码围栏 / SQL / Prisma / 文件路径 / shell / 工具名 / 写库意图，以及
  正文 / 人物档案 / 章节大纲类输出；失败统一 `AGENT_OUTPUT_INVALID`，
  错误只含路径与固定原因，不回显作者原文或模型原始输出；
- `createNovelWorldMockProvider()`：确定性、非空、不联网、不读时钟 / Key，
  不复制作者原文 / knownFacts / focus / approvedConcept，输出通过同一严格校验。

**服务层**

- `prepareWorldCandidate`：只读快照 → 依赖门禁（必须有 approved concept）→
  调用 World Agent → 立即写 `call_kind='tool'` 脱敏遥测；
- `commitWorldCandidate`：run + world artifact 双行锁；再次校验 concept 仍是
  同一 approved 当前 revision；`state_version` + `current_revision` 双 fence；
  内容哈希幂等；world revision / decision 与 concept 使用同一 author / run lock；
- `requestWorldApproval`：draft → pending_approval，run → waiting_approval；
- `decideWorldArtifact`：approved / rejected 后 run → queued；同决定幂等，
  不同决定 409；
- `readWorldArtifact` / `readWorldArtifactByRun`：只返回当前 revision 的
  world 内容、concept 依赖 id / revision 与 decision；不含 prompt、
  provider / model 调用日志、`stateSummary` 或租约；read-by-id 只匹配
  `artifact_type = 'world'`，并校验 revision 的 `schema_version` / `source_agent`；
  Concept / Characters id 与随机 / 跨 run / 跨作者 id 统一 404；
- 依赖门禁失败：`NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`（409）；
- world `approved` 为终态，不能继续生成；`rejected` 后允许 revision N+1；
- 旧 Worker 晚返回只保留真实调用遥测，不写 world / step / run state；
- 本卡**不接** Coordinator / HTTP API / UI / E2E，不创建 Work，
  不生成 Character / Plot / Outline，也不写回正式 WorldSetting / Entity。

### 36.13 C1-B-B1-B1：Coordinator 1.2、world.generate 与通用 artifact 审批

**Coordinator 1.2（`novel.coordinator@1.2.0`）**

保留四个 action，但扩展为严格的 action → 允许工具集合：

```text
ask_user         → ask_user
call_tool        → concept.generate | world.generate
request_approval → artifact.request_approval
finish           → finish
```

- `call_tool` 仍只使用 `focus`，不增加任意 tool 名或任意 JSON；
- 未知 action / tool / 字段、`input` 内额外工具名、非法字段互斥、危险文本继续拒绝；
- `request_approval` 只接受 `artifactId` + `revisionNo`，候选类型由数据库识别，
  不接受模型自报的 `artifactType`；
- 1.1 契约保留给历史测试 / 回放：其输出 Schema 的 tool 枚举冻结为
  `NOVEL_COORDINATOR_V1_1_TOOL_NAMES`（不含 `world.generate`），
  `AgentRunner` 在 Schema 层即可拒绝越界工具；1.2 才包含 `world.generate`；
  生产 Runtime 固定调用 1.2；
- Prompt 明确：Concept 未 approved 不得生成 World；approved 且 World 不存在 /
  rejected 才可 `world.generate`；World draft 先送审；World approved 为终态；
  World 输出只是候选，不是正式设定。

**动态 allowedTools（每次从数据库读取真实状态）**

| DB 状态 | allowedTools |
| --- | --- |
| 无 Concept / Concept rejected | `ask_user`、`concept.generate`、`finish` |
| Concept draft | `ask_user`、`artifact.request_approval`、`finish` |
| Concept pending_approval（不该运行） | `ask_user`、`finish` |
| Concept approved + World 不存在 | `ask_user`、`world.generate`、`finish` |
| Concept approved + World rejected | `ask_user`、`world.generate`、`finish` |
| Concept approved + World draft | `ask_user`、`artifact.request_approval`、`finish` |
| Concept approved + World pending / approved | `ask_user`、`finish` |

- Runtime 不再只读 `state_summary` 快照；concept / world 都从数据库实时读取；
- 模型越权选择未在白名单中的工具时，Runtime 在调用任何工具前以
  `NOVEL_RUN_TOOL_NOT_ALLOWED` 拒绝；
- 现有状态机、步数 / token 预算、重复动作熔断、数据库时钟 lease fence 不变。

**`world.generate` ToolWorkflow**

- 事务外调用 `prepareWorldCandidate`，完成后立即写一条
  `call_kind='tool'` 脱敏遥测；
- 单步事务内调用 `commitWorldCandidate`，artifact / revision / step / run
  同事务提交；任一失败整体回滚；
- 无 approved Concept → `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
- 同内容幂等、rejected 后可生成 revision N+1、approved 后拒绝；
- 旧 Worker 晚返回只留真实调用遥测。

**通用 `artifact.request_approval` 与 decision 路由**

- 通过 `artifactId + runId + authorId` 锁定真实 artifact，按数据库
  `artifact_type` 分派 concept / world；
- 先锁 run 再按 id 锁 artifact，与单类型服务加锁顺序一致；
- 必须校验 revision 是当前 draft；成功后 run → waiting_approval；
- 请求体保持 `{expectedVersion, revisionNo, decision}`，不新增 `artifactType`；
- 首次 201 / 同决定幂等 200 / 不同决定 409；旧 revision 或 run version 409；
- 跨作者、随机 artifactId、错 run 统一 404 `NOVEL_ARTIFACT_NOT_FOUND`；
- Concept 既有行为、状态码与响应字段保持不变。

**API**

- 新增 `GET /api/novel-runs/:runId/artifacts/world`，只返回服务端白名单 12 字段
  （artifactId / runId / status / currentRevision / revisionNo / schemaVersion /
  content / sourceAgent / sourceAgentVersion / conceptArtifactId /
  conceptRevisionNo / decision），`Cache-Control: no-store`；
  不返回正文、prompt、原始响应、provider / model、stateSummary、step decision 或租约。

**Worker Mock**

- `NOVEL_COORDINATOR_MODE=mock-world`，确定性顺序：
  无 Concept → `concept.generate`；Concept draft → 送审；
  Concept approved 无 World → `world.generate`；World draft → 送审；
  World approved → `finish`；Concept / World rejected → 只重做对应类型；
- 组合 Mock Provider 按 Agent system prompt 身份分派 Coordinator / Concept / World；
  未知 Agent 直接 `MODEL_INVALID_RESPONSE`，不回落默认输出；
- `mock-questions` / `mock-concept` 行为不变；非法值仍在构造 Provider 前失败。

**本卡边界**

- 不新增 migration；不创建 Work，不生成 Character / Plot / Outline；
- 不写回正式 WorldSetting / Entity；不含 World UI 与新浏览器 E2E（留给 B1-B2）。

### 36.14 C1-B-B1-B2：Worldbuilding 候选 UI 与浏览器 E2E

**前端 DTO（`apps/web/src/lib/api.ts`）**

- `ChapterWorldContent` / `ChapterWorldArtifact` / `ChapterWorldDecisionResult`
  与 GET 白名单 12 字段一一对应；
- 内容边界与 `NOVEL_WORLD_OUTPUT_SCHEMA` 相同：overview 1..600、
  coreRules 3..8×1..200、locations 3..10×1..120、factions 2..8×1..120、
  history 1..600、constraints 3..8×1..200、openQuestions 0..5×1..200；
- DTO 额外校验状态枚举、`currentRevision === revisionNo`、
  `world@1.0.0`、`novel.world`、decision 与 approved / rejected 自洽、
  三个 UUID、conceptRevisionNo 正整数、decidedAt 可解析；
- 未知顶层 / content 字段直接拒绝；解析失败收敛为 `INTERNAL_ERROR`，
  404 保留 `NOVEL_ARTIFACT_NOT_FOUND`；
- decision 仍走通用路由，请求体只含 `{expectedVersion, revisionNo, decision}`，
  响应复用通用严格解析；Concept 既有函数、字段与错误处理不回归。

**纯展示策略（`apps/web/src/lib/novel-world-view.ts`）**

- 状态文案、版本文案、批准 / 退回提示、404 信息态、冲突码判定、
  旧请求序号判定全部是不依赖 DOM 的纯函数；
- 按钮门禁：仅 run `waiting_approval` + World `pending_approval`；
- 未批准 Concept 时只显示固定等待态，不读取、不展示可决定的 World。

**页面请求隔离（`/novel-runs/[runId]`）**

- run / Concept / World 各用独立单调序号 + AbortController；
- World 读取由 Concept approved 触发，并同时校验 run 序号与触发时的
  Concept 序号；World 的 `conceptArtifactId` / `conceptRevisionNo`
  必须匹配当前展示的已批准 Concept，否则整体丢弃；
- 重新可见 / 冲突后重读都靠序号区分，不比较 id；
- 页面隐藏时不发起 run / Concept / World 请求，恢复可见立即刷新并重置退避；
- 读取失败不清空已有 Concept / World，只显示局部错误与「重新读取」；
- 409 / stale / already decided 后重新读取 run + Concept + World 再允许决定；
- 批准 / 退回共用 in-flight ref，双击与两按钮并发只发一个 decision；
- 所有字段按 React 文本节点 + `white-space: pre-wrap` 渲染，
  不使用 `dangerouslySetInnerHTML`，不展示 prompt / provider / model /
  stateSummary / step decision / 租约。

**Worker Mock 与 E2E 编排**

- 四段使用干净数据库和同一套凭据准备流程：
  `mock-questions` 跑非 `@concept` / `@world` / `@characters`；
  `mock-concept` 跑 Concept；`mock-world` 跑 World；
  `mock-characters` 跑 Characters；
- 不使用随机行为或调用次数切换 mock；
- `novel-world-flow.spec.ts` 标记 `@world`，覆盖真实批准 / 退回闭环、
  双击去重、409 重读、404 信息态、局部重试、XSS 纯文本、隐藏 / 可见、
  迟到响应、375 宽、未批准 Concept 与按钮双门禁；
- `novel-characters-flow.spec.ts` 标记 `@characters`，覆盖真实
  Concept → World → Characters 闭环与下文 36.16 的 14 条 UI 用例。

**边界**

- 不新增 migration，不改 World Agent / Coordinator action 契约；
- 不做 Work 绑定、Character / Plot / Outline、正式 WorldSetting / Entity 写回、
  增量编辑、撤销 / 改判或 RAG / 图谱。

### 36.15 C1-B-B2-A：Characters artifact 与 Agent

**数据域（复用 generic artifact，不新建表）**

- `artifact_type` 扩展为 `concept | world | characters`；revision
  `schema_version` 扩展为 `concept@1.0.0 | world@1.0.0 | characters@1.0.0`；
- 继续复用 `depends_on_artifact_id` / `depends_on_revision_no` 与自引用复合外键；
- `novel_artifact_revisions_guard` 增加 characters 分支：
  - `schema_version` 必须与 artifact type 一一对应：
    `characters → characters@1.0.0`；错误配对在 revision INSERT 时即被拒绝；
  - characters revision 必须记录依赖；
  - 依赖必须是同一 run / author、已 `approved`、`current_revision` 匹配的 world；
  - characters 不允许直接依赖 concept；Character 对 Concept 的间接依赖由
    approved world revision 钉住；
  - draft / rejected / pending_approval world 一律拒绝；
- 既有约束全部保持：`UNIQUE(run_id, artifact_type)`、append-only、
  approved / rejected 与 decision 值一致、`current_revision = MAX(revision_no)`、
  run / author 复合外键。

**Agent 契约**

- `novel.characters@1.0.0`（工具名 `characters.generate`，C1-B-B2-B 已注册到 Runtime）；
- 输入只允许 `requestText`（1..2000）/ `knownFacts[]`（≤6×2000）/
  `authorFocus`（nullable，≤2000）/ `approvedConcept` / `approvedWorld`；
- `approvedConcept` / `approvedWorld` 由服务层从「同一 run / author、已 approved、
  当前 revision」的 concept / world 内容装配，只含安全结构化字段；
  draft / rejected / pending_approval 版本不进入输入；
- 输出严格 JSON：`characters` 2..12，每项字段
  `characterKey` / `name` / `role` / `identity` / `appearance` / `personality` /
  `coreGoal` / `motivation` / `innerConflict` / `secret` / `growthArc` / `relationships`；
- 语义校验：`characterKey` 唯一、ASCII slug 2..32；`name` 唯一、trim 非空；
  `role` 只能 `protagonist | antagonist | supporting`，protagonist 1..3；
  personality 2..6 且去重；relationships 0..12，`targetKey` 必须指向同一候选中的
  另一人物、不能自指 / 重复；所有字符串 trim 后非空且长度受限；
- 拒绝 HTML / Markdown 标题 / 代码围栏 / SQL / Prisma / 路径 / shell /
  工具名 / 写库意图 / 正文或章节大纲类输出；失败统一 `AGENT_OUTPUT_INVALID`，
  错误只含路径与固定原因，不回显作者原文或模型原始输出；
- `createNovelCharactersMockProvider()`：确定性、非空、不联网、不读时钟 / Key，
  不复制作者原文 / knownFacts / focus / approvedConcept / approvedWorld；
  至少包含 protagonist / antagonist / supporting 与相互引用关系，
  输出通过同一严格 Schema + 语义校验。

**服务层**

- `prepareCharactersCandidate`：只读快照 → run 状态门禁 → characters artifact
  快照（approved / pending 拒绝）→ 依赖门禁（必须有 approved world）
  → 调用 Characters Agent → 立即写 `call_kind='tool'` 脱敏遥测；
- `loadApprovedWorld`：只读 approved world 当前 revision，并校验该 revision
  依赖的 concept 仍是 approved 当前 revision；返回 world + concept 安全内容；
- `commitCharactersCandidate`：run + characters artifact 双行锁；再次确认
  world artifact id / currentRevision 未变；`state_version` +
  `current_revision` 双 fence；规范 JSON 内容哈希幂等；characters revision
  记录 world 依赖；
- `requestCharactersApproval`：draft → pending_approval，run → waiting_approval；
- `decideCharactersArtifact`：approved / rejected 后 run → queued；同决定幂等、
  不同决定 `NOVEL_ARTIFACT_ALREADY_DECIDED`；stale / 版本冲突稳定错误；
- `readCharactersArtifact` / `readCharactersArtifactByRun`：只返回当前 revision 的
  characters 内容、world 依赖 id / revision 与 decision；不含 prompt、
  provider / model 调用日志、`stateSummary` 或租约；跨作者 / 跨 run / 随机 id 统一 404；
  read-by-id 只匹配 `artifact_type = 'characters'`，并校验 revision 的
  `schema_version` / `source_agent`；Concept / World id 不会返回 characters view；
- 依赖门禁失败：`NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
- characters `approved` 为终态，不能继续生成；`rejected` 后允许 revision N+1；
- 旧 Worker 晚返回只保留真实调用遥测，不写 characters / step / run state；
- B2-A 本卡**不接** Coordinator / HTTP API / UI / E2E，不创建 Work、Entity 或人物资料，
  不生成 Plot / Outline，也不写回正式设定；B2-B 已接入 Coordinator 与 API，UI 留给 B2-C。

---

### 36.14 C1-B-B2-B：Coordinator 1.3、characters.generate 与读取 / 决策 API

**Coordinator 1.3（`novel.coordinator@1.3.0`）**

```text
ask_user         → ask_user
call_tool        → concept.generate | world.generate | characters.generate
request_approval → artifact.request_approval
finish           → finish
```

- 四个 action、输入形状、`input` 字段与危险文本规则与 1.2 完全一致，只扩工具集合；
- **1.0 / 1.1 / 1.2 冻结**：
  - `NOVEL_COORDINATOR_V1_2_TOOL_NAMES`（5 个工具）供 1.0 / 1.1 / 1.2 输入 /
    输出 Schema 与语义校验使用；
  - `NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_2` 供 1.2 语义校验使用；
  - 历史版本不再引用可变的 `NOVEL_ALLOWED_TOOLS`，新增工具不会放宽 1.2；
- 1.3 使用 `NOVEL_COORDINATOR_INPUT_SCHEMA_V1_3` /
  `NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_3` / `NOVEL_COORDINATOR_AGENT_V1_3` /
  `validateNovelCoordinatorActionV1_3`；生产 Runtime 固定 1.3；
- Prompt 明确：Concept 未 approved 不得生成 World；World 未 approved 不得生成
  Characters；Characters draft 先送审；approved 为终态；三种输出都只是候选。

**动态 allowedTools（三链，每次从数据库读取）**

| DB 状态 | allowedTools |
| --- | --- |
| 无 Concept / Concept rejected | `ask_user`、`concept.generate`、`finish` |
| Concept draft | `ask_user`、`artifact.request_approval`、`finish` |
| Concept pending_approval | `ask_user`、`finish` |
| Concept approved + World 不存在 / rejected | `ask_user`、`world.generate`、`finish` |
| Concept approved + World draft | `ask_user`、`artifact.request_approval`、`finish` |
| World approved + Characters 不存在 / rejected | `ask_user`、`characters.generate`、`finish` |
| World approved + Characters draft | `ask_user`、`artifact.request_approval`、`finish` |
| Characters pending_approval / approved | `ask_user`、`finish` |

- World 未 approved 时 `characters.generate` 永不出现；伪造调用在调用任何工具前以
  `NOVEL_RUN_TOOL_NOT_ALLOWED` 拒绝；
- `run.state_version` + `artifact.current_revision` 双 fence、lease、预算、重复熔断不变。

**`characters.generate` ToolWorkflow**

- 事务外 `prepareCharactersCandidate`，完成后立即写 `call_kind='tool'` 脱敏遥测；
- 单步事务内 `commitCharactersCandidate`，artifact / revision / step / run 同事务；
- 无 approved World、world revision 已变 → `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
- 同内容幂等、rejected 后 revision N+1、approved 后拒绝；
- 旧 Worker 晚返回只留真实调用遥测，不写 characters / step / run state。

**通用审批与 decision 路由**

- `artifact.request_approval` 与 decision 均按数据库 `artifact_type` 分派
  concept / world / characters；请求体仍不接受 `artifactType`；
- 批准 / 退回 characters 只推进 characters artifact 与 run，不影响 concept / world；
- 首次 201 / 同决定幂等 200 / 不同决定 409；旧 revision / run version 409；
  跨作者、随机 id、错 run 404 `NOVEL_ARTIFACT_NOT_FOUND`。

**API（本卡只读，不含 UI）**

- 新增 `GET /api/novel-runs/:runId/artifacts/characters`，返回 12 个白名单字段
  （artifactId / runId / status / currentRevision / revisionNo / schemaVersion /
  content / sourceAgent / sourceAgentVersion / worldArtifactId / worldRevisionNo /
  decision），`Cache-Control: no-store`；
- web `api.ts` 提供 `ChapterCharactersArtifact` DTO、
  `parseChapterCharactersArtifact` / `parseChapterCharactersContent` 与
  `fetchCharactersArtifact`，严格校验字段、数量、长度、状态、decision 自洽、
  revision 一致与固定 schema / source agent；畸形响应映射 `INTERNAL_ERROR`。

**Worker Mock**

- 组合 Mock 按 system prompt 身份分派 Coordinator / Concept / World / Characters；
- `NOVEL_COORDINATOR_MODE=mock-characters` 确定性顺序：
  Concept 无 → 生成；draft → 送审；approved → World；
  World draft → 送审；approved → Characters；Characters draft → 送审；
  approved → finish；任一类型 rejected → 只重做对应类型；
- `mock-questions` / `mock-concept` / `mock-world` 行为不变。

### 36.16 C1-B-B2-C：Characters 候选 UI 与浏览器 E2E

**位置**

- decision client：`apps/web/src/lib/api.ts` 的
  `ChapterCharactersDecisionResult` / `parseChapterCharactersDecisionResult` /
  `decideCharactersArtifact`；
- 展示策略：`apps/web/src/lib/novel-characters-view.ts`；
- 页面：`apps/web/app/novel-runs/[runId]/page.tsx`；
- E2E：`apps/web/e2e/novel-characters-flow.spec.ts`（`@characters`）。

**decision client**

- POST `/api/novel-runs/:runId/artifacts/:artifactId/decision`，请求体只有
  `{ expectedVersion, revisionNo, decision }`，不发送 `artifactType`；
- 成功响应要求 `status === decision`、`artifactId` / `runId` 为 UUID、
  revision / runVersion 为正整数、可解析 `decidedAt`、boolean `deduplicated`；
  未知字段与畸形响应收敛 `INTERNAL_ERROR`，409 稳定错误码原样抛给页面。

**页面契约**

- World 未 approved 时只显示 `CHARACTERS_WAITING_NOTICE`，不发起 Characters 请求；
- World approved 后才请求；Characters 卡覆盖 loading / 404 / 5xx / parser 失败 /
  draft / pending_approval / approved / rejected；
- 角色卡展示 role 徽章（主角 / 反派 / 配角）、name / characterKey、identity、
  appearance、personality、coreGoal、motivation、innerConflict、secret 或
  「未填写故事内秘密」、growthArc、relationships；2..12 张按服务端顺序；
  `targetKey` 只在同候选内解析为 name，未知显示「未知角色」；
- 版本行显示 `版本 vN · revision N` 与 `基于世界观版本 vN`；
- 批准 / 退回只在 run `waiting_approval` + artifact `pending_approval` 时出现；
  共用 in-flight ref，双击 / 同时点两个按钮只发一个 POST；
- 409 / stale 提示后重新读取 run + Concept + World + Characters，不清空已加载候选；
- 全部字段使用 React 文本节点 + `pre-wrap`，禁止 `dangerouslySetInnerHTML`；
- 不显示 prompt / provider / model / stateSummary / step decision / 租约 / Key。

**请求隔离**

- run / Concept / World / Characters 各自独立单调序号 + AbortController；
- Characters 响应须同时通过 Characters、run、Concept、World 四路序号，
  以及当前 approved World 的 `artifactId + revisionNo` 比较；
- 同一候选重新读取不能只靠 `artifactId` 判新旧；
- hidden 暂停轮询，visible 立即刷新 run + Concept + World + Characters；
- 卸载时 abort 四个 controller 并清 timer / `visibilitychange` listener。

**E2E（14 条 `@characters`）**

- 真实闭环（Concept 批准 → World 批准 → Characters 展示 → 批准 → 结束）；
- 退回后 revision 2 再批准；双击只发一个 decision；
- 409 后重新读取四路再批准；404 信息态；局部失败保留内容并重试；
- XSS 纯文本；hidden / visible；迟到旧 run / World / Characters；
- 375 宽无溢出；World 未批准不请求；按钮双门禁；
- relationship `targetKey` 回退；第 13 个角色 / 非法 DTO 被 parser 拒绝。

**边界**

- 不新增 migration、不改后端契约、不改 Coordinator / Agent；
- 不做 Work 绑定、Plot / Outline、正式 Entity / 人物资料写回、增量编辑 /
  撤销 / 改判、RAG / 图谱。

### 36.17 C1-B-B3-A：Plot artifact、Plot Agent 与服务层

**位置**

- 迁移：`packages/db/prisma/migrations/20261108091000_c1b_b3a_plot_artifact/`；
- Agent：`packages/workflow/src/novel/plot-agent.ts`；
- Mock：`packages/workflow/src/novel/plot-mock.ts`；
- 服务层：`packages/workflow/src/novel/plot-service.ts`；
- 测试：`packages/workflow/test/novel-plot-agent.test.ts` /
  `novel-plot-service.test.ts`。

**Plot Agent 契约**

- `novel.plot` / `plot@1.0.0` / `plot.generate`；本卡**不注册**到 Coordinator，
  `NOVEL_ALLOWED_TOOLS` 不变；
- 输入只允许 `requestText`、`knownFacts[]`、`authorFocus`（nullable）、
  `approvedConcept`、`approvedWorld`、`approvedCharacters`；全部前置只来自
  当前 approved revision，不允许 prompt / 原始响应 / provider / model / Key；
- `approvedCharacters` 只投影 `characterKey / name / role / coreGoal / innerConflict`，
  `secret`、`relationships` 等不进入 Plot 输入；characterKey / name 是输出引用白名单；
- 输出：`premise`、`centralConflict`、`stakes`、`turningPoints`（3..10、
  ordinal 从 1 连续）、`climax`、`resolution`、`subplots`（0..6）、
  `foreshadowing`（0..10）、`openQuestions`（0..6）；
- `characterKeys` 1..6、去重、必须命中 approved Characters；所有字符串 trim 非空；
- 拒绝 HTML / Markdown 标题 / 代码围栏 / SQL / Prisma / 路径 / shell / 工具名 /
  写库意图 / 正文 / 章节或分卷大纲 / Story Bible；统一 `AGENT_OUTPUT_INVALID`，
  只带路径与固定原因，不回显作者原文或模型原始输出；
- 语义失败仍附 Provider 已返回的 provider / model / usage / latency，调用方可保留成本。

**MockProvider**

- `createNovelPlotMockProvider()` 确定性、不联网、不读时钟 / Key；
- 只从模型输入读取 approvedCharacters 的 `characterKey`，输出至少 3 个连续转折、
  1 个支线、1 个伏笔，全部引用真实 approved key；
- 不复制作者原文、knownFacts、focus 或任一 approved 前置内容；
- 通过同一 Schema + 语义校验。

**服务层**

- `preparePlotCandidate`：只读快照 + approved characters 依赖链校验 + 实际模型调用 +
  立即写脱敏遥测；长事务外执行；
- `commitPlotCandidate`：run + plot artifact 双行锁，`state_version` 与
  `current_revision` 双 fence，提交前再次校验 characters id / currentRevision 未变；
- `createPlotCandidate`：prepare + commit 的便捷封装；
- `requestPlotApproval` / `decidePlotArtifact`：pending_approval / approved / rejected
  迁移与 run 状态、同决定幂等、不同决定冲突；
- `readPlotArtifact` / `readPlotArtifactByRun`：只接受 `artifact_type='plot'`，
  校验 `plot@1.0.0` 与 `novel.plot`；异类型 / 随机 / 跨 run / 跨作者统一 404；
- 依赖门禁：没有 approved characters 或 characters 的 world → concept 链失效时
  统一 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`，不调用模型、不写 artifact；
- 只读 approved current revision；draft / rejected / pending_approval 内容不进入模型输入；
- 幂等：与当前 draft revision 规范 JSON 内容哈希一致时不新增 revision；
- 旧 Worker 晚返回只保留 `call_kind='tool'` 脱敏遥测，不写 plot / step / run。

**边界**

- 不接 Coordinator / ToolWorkflow / HTTP / UI / 新 E2E；
- 不创建 Work，不写回正式 Entity / Story Bible，不生成全书 / 分卷 / 章节大纲；
- 不引入 RAG / 图谱。

---

### 36.18 C1-B-B3-B：Coordinator 1.4、plot.generate 与 Plot 确认 API

**Coordinator 1.4（`novel.coordinator@1.4.0`）**

```text
ask_user         → ask_user
call_tool        → concept.generate | world.generate | characters.generate | plot.generate
request_approval → artifact.request_approval
finish           → finish
```

- 1.0 / 1.1 / 1.2 / 1.3 全部保留，生产 Runtime 固定 1.4；
- **1.3 冻结**：`NOVEL_COORDINATOR_V1_3_TOOL_NAMES`（6 项）与
  `NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_3` 供 1.3 输入 / 输出 Schema 和
  `validateNovelCoordinatorActionV1_3` 使用；新增 `plot.generate` 不会放宽 1.3；
- 1.4 使用 `NOVEL_COORDINATOR_INPUT_SCHEMA_V1_4` /
  `NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_4` / `NOVEL_COORDINATOR_AGENT_V1_4` /
  `validateNovelCoordinatorActionV1_4`；`call_tool` 仍只允许 `focus`；
  `request_approval` 只接受 `artifactId` / `revisionNo`，类型由数据库识别；
- Prompt 明确：Characters approved 后才 Plot；Plot draft 先送审；Plot approved 是
  终态；Plot 输出只是主线 / 支线 / 伏笔候选，不是章节大纲或 Story Bible。

**动态 allowedTools（四链，每次从数据库读取）**

| DB 状态 | allowedTools |
| --- | --- |
| Concept 缺失 / rejected | `ask_user`、`concept.generate`、`finish` |
| Concept draft | `ask_user`、`artifact.request_approval`、`finish` |
| World 缺失 / rejected | `ask_user`、`world.generate`、`finish` |
| World draft | `ask_user`、`artifact.request_approval`、`finish` |
| Characters 缺失 / rejected | `ask_user`、`characters.generate`、`finish` |
| Characters draft | `ask_user`、`artifact.request_approval`、`finish` |
| Characters approved + Plot 缺失 / rejected | `ask_user`、`plot.generate`、`finish` |
| Plot draft | `ask_user`、`artifact.request_approval`、`finish` |
| Plot approved | `ask_user`、`finish` |

- 任一 `pending_approval` 阶段不运行 Worker；被抢跑时只允许 `ask_user` / `finish`；
- Runtime 从数据库重读 concept / world / characters / plot 真实状态，
  `state_summary.plotArtifact` 只是最小引用；
- Characters 未 approved 时 `plot.generate` 不在白名单，伪造调用在调用任何工具前以
  `NOVEL_RUN_TOOL_NOT_ALLOWED` 拒绝；Plot draft 时再次生成同样被拒绝；
- 状态机、预算、重复动作熔断与 lease fence 不变。

**`plot.generate` ToolWorkflow**

- 事务外 `preparePlotCandidate`，完成后立即写 `call_kind='tool'` 脱敏遥测；
- 单步事务内 `commitPlotCandidate`，plot artifact / revision / step / run 同事务；
- 无 approved Characters 或 characters → world → concept 依赖链失效 →
  `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
- 同内容幂等、rejected 后 revision N+1、approved 后拒绝（`NOVEL_ARTIFACT_ALREADY_APPROVED`）；
- 成功后 state summary 写 `plotArtifact` 与 `artifactVersions.plot = '<artifactId>:<revisionNo>'`；
- 旧 Worker 晚返回只留真实调用遥测，不写 plot / step / run。

**通用审批与 decision 路由**

- `artifact.request_approval`、`artifact-approval.ts` 的 approval 与 decision 均按
  数据库 `artifact_type` 分派 concept / world / characters / plot；请求体与模型输出
  不带 `artifactType`；
- 锁顺序 run → artifact；同决定幂等 200 / 不同决定 409 / 旧 revision 或 run version 409；
- 跨作者、随机 id、错 run、成员类型不符统一 404 `NOVEL_ARTIFACT_NOT_FOUND`；
- 批准 / 退回 Plot 只推进 Plot artifact 与 run，不影响前三种候选；
- Concept / World / Characters 的既有语义、字段与状态码不变。

**Mock**

- `NOVEL_COORDINATOR_MODE` 增加 `mock-plot`（仅五个显式值，非法值构造前失败）；
- 组合 Mock Provider 按 `你是 novel.plot` 身份分派；未知 Agent 直接失败；
- `mock-plot` 顺序：Concept → approve → World → approve → Characters → approve →
  `plot.generate` → 送审 → approved 后 finish；任一 rejected 只重做对应阶段；
- 不联网、不读时钟 / Key，不回显作者原文。

**API**

- 新增 `GET /api/novel-runs/:runId/artifacts/plot`，只返回
  `artifactId / runId / status / currentRevision / revisionNo / schemaVersion /
  content / sourceAgent / sourceAgentVersion / charactersArtifactId /
  charactersRevisionNo / decision`，`Cache-Control: no-store`；不返回正文、prompt、
  原始响应、provider / model、stateSummary、step decision 或租约；
- 跨作者 / 错 run / 无候选统一 404 `NOVEL_ARTIFACT_NOT_FOUND`；
- 作者决策继续使用 `POST /api/novel-runs/:runId/artifacts/:artifactId/decision`，
  请求体只允许 `{ expectedVersion, revisionNo, decision }`，服务端识别四类候选。

### 36.19 C1-B-B3-C：Plot 候选 UI 与浏览器 E2E

**前端 API 与严格解析**

- `apps/web/src/lib/api.ts` 新增 Plot 段：`ChapterPlotArtifact` /
  `ChapterPlotContent` / `ChapterPlotDecisionResult` 等类型、`parseChapterPlotContent`、
  `parseChapterPlotArtifact`、`parseChapterPlotDecisionResult`、`fetchPlotArtifact`、
  `decidePlotArtifact`；
- DTO 只接受 12 个白名单字段；`currentRevision === revisionNo`、
  `schemaVersion = plot@1.0.0`、`sourceAgent = novel.plot`、UUID / 时间戳合法；
  `approved / rejected` 必须与 decision 值自洽，`draft / pending_approval` 必须无 decision；
- content 只接受 `premise / centralConflict / stakes / turningPoints / climax /
  resolution / subplots / foreshadowing / openQuestions`；
- turningPoints 3..10，ordinal 为整数且从 1 连续递增；subplots 0..6、
  foreshadowing 0..10、openQuestions 0..6；所有文本 trim 非空并受长度上限
  （前提 / 冲突 / 赌注 / 高潮 / 收束 300，转折 title 80 / description 400 /
  intendedChange 300，支线 title 80 / description 300 / payoff 300，
  伏笔 label 60 / setupHint 300 / plannedPayoff 300）；
- characterKeys 1..6、合法 slug、去重，并必须命中页面传入的当前 approved
  Characters 真实 key；悬空 key 直接拒绝；
- 畸形 DTO / content 统一收敛 `ApiError('INTERNAL_ERROR', 500)`，不回显原始内容；
  404 保留 `NOVEL_ARTIFACT_NOT_FOUND`；决定请求体只有
  `{ expectedVersion, revisionNo, decision }`，不发送 `artifactType`。

**`novel-plot-view.ts` 展示策略**

- 四状态标签 / 说明、`PLOT_WAITING_NOTICE`、`版本 vN · revision N`、
  `基于人物候选版本 vN`、批准 / 退回提示；
- `shouldLoadPlotArtifact` 只认 Characters `approved`；
- `canDecidePlotArtifact` 必须同时满足 run `waiting_approval` 与 Plot
  `pending_approval`；
- 404 / 冲突码判定、旧序号判定、转折按 ordinal 升序稳定排序；
- `resolvePlotCharacterName` 用当前 Characters 解析人物名，未知 key 返回
  「未知角色」；`matchesApprovedCharacters` 同时比较 artifactId 与 revisionNo。

**`/novel-runs/[runId]` Plot 卡**

- run / Concept / World / Characters / Plot 五路独立单调序号 + AbortController；
  任何一路序号被替换都整体丢弃旧响应；
- Concept / World / Characters 任一未 approved、缺失或读取 404 时，作废在途
  Plot 请求并清空 Plot 状态；
- Characters approved 才请求 Plot；Plot 与当前 Characters 的
  artifactId + revisionNo 不匹配时不展示；
- 展示：状态、说明、人物来源、前提、核心冲突、赌注、转折（序号 / 标题 / 描述 /
  预期改变 / 涉及人物名）、高潮、收束、支线（标题 / 描述 / 回收 / 涉及人物）、
  伏笔（标签 / 铺垫 / 计划回收）、待解答问题、版本、决定时间；
- 批准 / 退回按钮只在 run `waiting_approval` + Plot `pending_approval` 出现；
  run 未到确认点时显示等待说明；
- 同候选双击 / 同时点两个按钮由 in-flight ref 保证只发一个请求；
  409 / stale 提示后触发五路重读；404 为信息态；读取失败保留已有候选；
- 页面隐藏暂停全部请求，恢复可见立即补一次；所有 Plot 文本按纯文本渲染。

**测试与编排**

- 单测：`apps/web/test/novel-plot-client.test.ts`（17）、
  `novel-plot-view.test.ts`（14）；
- E2E：`apps/web/e2e/novel-plot-flow.spec.ts` 14 条 `@plot`（真实批准 /
  退回 v2 / 双击去重 / 409 重读五路 / 404 / 局部失败保留 / XSS / 隐藏暂停 /
  迟到旧 Plot + run / 375 窄屏 / Characters 未批准不请求 / 按钮门禁 /
  名称解析 / parser 拒绝）；
- 编排扩为五段 `.tmp/run-e2e-b3c.ps1`：
  `mock-questions`（排除 `@concept|@world|@characters|@plot`）、
  `mock-concept`、`mock-world`、`mock-characters`、`mock-plot`；
- 不改 Server / Coordinator / Runtime / ToolWorkflow / API / 表结构 / Worker；
- **未做**：Work 绑定、全书 / 分卷 / 章节大纲、Story Bible / Entity 写回、
  RAG / 图谱、推送远端。

**位置**

- Coordinator：`packages/workflow/src/novel/coordinator-agent.ts`；
- Runtime：`packages/workflow/src/novel/runtime.ts`；
- ToolWorkflow：`packages/workflow/src/novel/tool-workflows.ts`；
- 审批路由：`packages/workflow/src/novel/artifact-approval.ts`；
- Mock：`packages/workflow/src/novel/coordinator-mock-provider.ts` /
  `novel-mock-provider.ts`；
- API：`apps/web/app/api/novel-runs/[runId]/artifacts/plot/route.ts`；
- 测试：`packages/workflow/test/novel-plot-coordinator.test.ts` /
  `novel-plot-runtime.test.ts` / `apps/web/test/novel-plot-api.test.ts`。

**边界**

- 本卡不含 Plot UI / 新浏览器 E2E（留给 C1-B-B3-C）；
- 不创建 Work，不生成全书 / 分卷 / 章节大纲，不写回 Story Bible / Entity；
- 不引入 RAG / 图谱，不新增 migration。

### 36.20 C1-B-C-A：Master Outline artifact、Agent 与服务层

> 实现位置：`packages/workflow/src/novel/master-outline-agent.ts` /
> `master-outline-mock.ts` / `master-outline-service.ts`；
> 迁移 `20261109091000_c1b_c_a_master_outline_artifact`；
> 测试 `packages/workflow/test/novel-master-outline-agent.test.ts`（21）与
> `novel-master-outline-service.test.ts`（23）。
> 只做候选域 / Agent / Mock / 内部服务；**不接 Coordinator / Runtime / HTTP /
> UI / 新 E2E，不创建 Work，不生成分卷 / 章节大纲 / 逐章计划 / Story Bible。**

**Agent 契约**

- `novel.outline.master`、`promptVersion 1.0.0`、schema `master_outline@1.0.0`、
  Runtime 工具名 `outline.master.generate`（本卡**不注册**）；
- 输入只含 `requestText`（≤2000）、`authorFocus`（≤2000，可空）与
  `sourceRevisions`：concept / world / characters / plot 四类 approved 当前
  revision 的安全内容；直接复用既有 `NovelConceptOutput` / `NovelWorldOutput` /
  `NovelCharactersOutput` / `NovelPlotOutput` 强类型，不重定义近似类型；
- 输出严格：`title` / `logline` / `themes`（1..6）/ `centralQuestion` /
  `characterArcs`（1..8，`characterKey / startingState / desire / turningPoint /
  endingState`）/ `acts`（3..7，`ordinal / title / purpose / conflict /
  turningPoint / outcome`）/ `ending` / `openQuestions`（0..6）；
- 代码侧语义校验：ordinal 从 1 连续、characterKey 必须命中 **approved
  Characters** 的真实 key 且不重复、act title / theme / question 去重、全部文本
  trim 非空；
- 危险文本拒绝：HTML、Markdown、代码围栏、SQL、Prisma、路径、shell、tool 名、
  prompt / provider / model、数据库写入意图、正文片段、章节场景表、逐章计划、
  Volume / Chapter Outline、Story Bible；错误只报告问题数量与安全元数据，
  不回显原始输出。

**Mock**

- `createNovelMasterOutlineMockProvider` 输出固定 3 幕、按 approved key 生成
  1..3 条人物弧、2 条 openQuestions；
- 只引用 `characterKey`，不复制上游正文、作者请求或 focus；缺省 key 使用固定
  三个 mock key；组合 `createNovelMockProvider` 按 `你是 novel.outline.master`
  分派，未知 Agent 仍失败。

**服务层**

- prepare：校验 provider / focus / run 归属 / active 状态 / artifact 非
  approved / pending_approval / `sourceStepId`，再读取 **approved plot 当前
  revision**，并沿 approved revision 重新校验 characters → world → concept；
  任一断点统一 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；模型调用后立即写
  `call_kind='tool'` 脱敏遥测；
- commit：同一事务锁定 run + artifact，复核状态 / `state_version` /
  `current_revision` / artifact snapshot / plot artifactId + revisionNo；同内容
  幂等返回 `deduplicated=true`；新内容首次 revision 1、退回后 revision N+1，
  且 master_outline revision 只钉 approved plot artifact id / revisionNo；
- approved 为终态，不允许继续生成；rejected 后允许下一 revision；
- `requestMasterOutlineApproval` / `decideMasterOutlineArtifact`：复用通用 artifact
  的状态与事务语义，但本卡**不接入** `artifact-approval.ts` / 既有 HTTP decision
  分派；同决定幂等、不同决定
  `NOVEL_ARTIFACT_ALREADY_DECIDED`、旧 revision / 非 waiting stale、
  `expectedVersion` 冲突；批准 / 退回与 run `queued` 同事务；
- `readMasterOutlineArtifact` / `readMasterOutlineArtifactByRun`：typed reader
  只接受 `artifact_type='master_outline'` 且校验 `master_outline@1.0.0` /
  `novel.outline.master`；异类型 id、随机 id、跨 run、跨作者统一 404；
- 旧 Worker 晚返回：`state_version` + `current_revision` 双 fence，只保留
  脱敏遥测，不写 artifact / step / run；
- 仅 `novel-mock-provider.ts` 增加 Master Outline Agent 身份分派；
  `artifact-approval.ts` 与既有 HTTP decision route 继续只支持
  concept / world / characters / plot，master_outline / volume_outline 的
  generic approval 与 HTTP 接入留给后续 Runtime 卡；
- 不创建 Work（`workId` 恒 NULL），不写正式 Entity，不生成分卷 / 章节 /
  逐章大纲 / Story Bible，不接 Coordinator / ToolWorkflow / API / UI。

### 36.21 C1-B-C-B：Volume Outline artifact、Agent 与服务层

> 实现位置：`packages/workflow/src/novel/volume-outline-agent.ts` /
> `volume-outline-mock.ts` / `volume-outline-service.ts`；
> 迁移 `20261109093000_c1b_c_b_volume_outline_artifact`；
> 测试 `packages/workflow/test/novel-volume-outline-agent.test.ts` 与
> `novel-volume-outline-service.test.ts`。
> 只做候选域 / Agent / Mock / 内部服务；**不接 Coordinator / allowedTools /
> ToolWorkflow / Runtime / HTTP / UI / 新 E2E，不创建 Work，不生成 Chapter
> Outline / 逐章场景表 / Story Bible。**

**Agent 契约**

- `novel.outline.volume`、`promptVersion 1.0.0`、schema
  `volume_outline@1.0.0`、Runtime 工具名 `outline.volume.generate`
  （本卡**不注册**到 allowedTools / Coordinator / ToolWorkflow）；
- 输入只含 `requestText`（≤2000）、`authorFocus`（≤2000，可空）与
  `sourceRevisions`：concept / world / characters / plot / master_outline
  五类 approved 当前 revision 的安全内容；直接复用既有强类型，不重定义近似类型；
- 输出严格：`overview`（1..600）/ `volumes`（1..12，`ordinal / title(≤80) /
  purpose(≤300) / coreConflict / escalation / climax / outcome(≤400) /
  characterKeys`）/ `openQuestions`（0..6，≤300）；
- 代码侧语义校验：ordinal 从 1 连续、`volumes.title` 去重、卷内
  `characterKeys` 去重且必须命中 **approved Characters** 的真实 key、
  openQuestions 去重、全部文本 trim 非空；
- 危险文本拒绝：HTML、Markdown、代码围栏、SQL、Prisma、路径、shell、tool 名、
  prompt / provider / model、数据库写入意图、正文片段、章节场景表、逐章计划、
  Chapter Outline、Story Bible；错误只报告路径与固定原因，不回显输入或原始输出；
  失败调用仍保留 Provider 已返回的安全 usage 元数据。

**Mock**

- `createNovelVolumeOutlineMockProvider` 输出固定 3 个连续卷，每卷至少引用
  一个 approved Characters 的真实 key；
- 只引用 `characterKey`，不复制上游正文、作者请求或 focus；缺省 key 使用固定
  三个 mock key；组合 `createNovelMockProvider` 按 `你是 novel.outline.volume`
  分派，未知 Agent 仍返回 `MODEL_INVALID_RESPONSE`。

**服务层**

- prepare：校验 provider / focus / run 归属 / active 状态 / artifact 非
  approved / pending_approval / `sourceStepId`，再读取 **approved master_outline
  当前 revision**，并沿 approved revision 重新校验 plot → characters → world →
  concept；任一断点统一 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；模型调用后立即写
  `call_kind='tool'` 脱敏遥测；
- commit：同一事务锁定 run + artifact，复核状态 / `state_version` /
  `current_revision` / artifact snapshot / master_outline artifactId +
  revisionNo；同内容幂等返回 `deduplicated=true`；新内容首次 revision 1、
  退回后 revision N+1，且 volume_outline revision 只钉 approved master_outline
  artifact id / revisionNo；
- approved 为终态，不允许继续生成；rejected 后允许下一 revision；
- `requestVolumeOutlineApproval` / `decideVolumeOutlineArtifact`：复用通用
  artifact 的状态与事务语义，但本卡**不接入** `artifact-approval.ts` / 既有 HTTP
  decision 分派；同决定幂等、不同决定
  `NOVEL_ARTIFACT_ALREADY_DECIDED`、旧 revision / 非 waiting stale、
  `expectedVersion` 冲突；批准 / 退回与 run `queued` 同事务；
- `readVolumeOutlineArtifact` / `readVolumeOutlineArtifactByRun`：typed reader
  只接受 `artifact_type='volume_outline'` 且校验 `volume_outline@1.0.0` /
  `novel.outline.volume`；异类型 id、随机 id、跨 run、跨作者统一 404；
- 旧 Worker 晚返回：`state_version` + `current_revision` 双 fence，并复核
  master_outline 依赖 id / revision；失败只保留脱敏遥测，不写 artifact /
  step / run；
- 仅 `novel-mock-provider.ts` 增加 Volume Outline Agent 身份分派；
  `artifact-approval.ts` 与既有 HTTP decision route 继续只支持
  concept / world / characters / plot；
- 不创建 Work（`workId` 恒 NULL），不写正式 Entity，不生成 Chapter Outline /
  逐章大纲 / 逐章场景表 / Story Bible，不接 Coordinator / ToolWorkflow /
  Runtime / API / UI。

### 36.22 C1-B-C-C：Chapter Outline artifact、Agent 与服务层

> 实现位置：`packages/workflow/src/novel/chapter-outline-agent.ts` /
> `chapter-outline-mock.ts` / `chapter-outline-service.ts`；
> 迁移 `20261109100000_c1b_c_c_chapter_outline_artifact`；
> 测试 `packages/workflow/test/novel-chapter-outline-agent.test.ts` 与
> `novel-chapter-outline-service.test.ts`。
> 只做候选域 / Agent / Mock / 内部服务；**不接 Coordinator / allowedTools /
> ToolWorkflow / Runtime / HTTP / UI / 新 E2E，不创建 Work / 正式 Chapter，
> 不生成正文 / Story Bible。**

**Agent 契约**

- `novel.outline.chapter`、`promptVersion 1.0.0`、schema
  `chapter_outline@1.0.0`、Runtime 工具名 `outline.chapter.generate`
  （本卡**不注册**到 allowedTools / Coordinator / ToolWorkflow）；
- 输入只含 `requestText`（≤2000）、`authorFocus`（≤2000，可空）与
  `sourceRevisions`：concept / world / characters / plot / master_outline /
  volume_outline 六类 approved 当前 revision 的安全内容；直接复用既有强类型；
- 输出严格：`overview`（1..600）/ `volumes`（1..12）/
  `openQuestions`（0..6，≤300）；每个 volume 只含 `volumeOrdinal` 与
  `chapters`（1..20）；每个 chapter 只含
  `chapterNo / title(≤80) / goal(≤300) / coreConflict(≤300) /
  scenes(1..5) / outcome(≤400) / foreshadowing(0..4) / characterKeys(1..6)`；
  每个 scene 只含 `ordinal / goal(≤300) / conflict(≤300) / outcome(≤300)`；
- 代码侧语义校验：
  - `volumes` 的数量、`volumeOrdinal` 与顺序必须与 approved Volume Outline
    完全一致；
  - `chapterNo` 为全书范围正整数，从 1 连续递增，**不按卷重新计数**；
  - `chapter title` 全书唯一；
  - `scenes.ordinal` 每章从 1 连续；
  - `characterKeys` 去重且必须命中 **approved Characters** 的真实 key；
  - `foreshadowing` / `openQuestions` 去重，全部文本 trim 非空；
- 危险文本拒绝：HTML、Markdown、代码围栏、SQL、Prisma、路径、shell、tool 名、
  prompt / provider / model、数据库写入意图、正文片段、完整对白稿、Story Bible、
  分卷大纲替代稿；错误只报告路径与固定原因，不回显输入或原始输出；失败调用仍
  保留 Provider 已返回的安全 usage 元数据。

**Mock**

- `createNovelChapterOutlineMockProvider` 严格跟随输入 approved Volume Outline
  的卷数 / ordinal，每卷固定 3 章；
- `chapterNo` 全书连续，scene ordinal 连续，chapter title 因拼接全书 chapterNo
  而全书唯一；只引用 approved Characters 的真实 key；
- 不复制上游正文、作者请求或 focus；缺省 key 使用固定三个 mock key；
  组合 `createNovelMockProvider` 按 `你是 novel.outline.chapter` 分派，
  未知 Agent 仍返回 `MODEL_INVALID_RESPONSE`。

**服务层**

- prepare：校验 provider / focus / run 归属 / active 状态 / artifact 非
  approved / pending_approval / `sourceStepId`，再读取 **approved volume_outline
  当前 revision**，复核它仍依赖 approved master_outline 当前 revision，并沿
  approved revision 重新校验 plot → characters → world → concept；任一断点统一
  `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；模型调用后立即写
  `call_kind='tool'` 脱敏遥测；
- commit：同一事务锁定 run + artifact，复核状态 / `state_version` /
  `current_revision` / artifact snapshot / volume_outline artifactId +
  revisionNo；同内容幂等返回 `deduplicated=true`；新内容首次 revision 1、
  退回后 revision N+1，且 chapter_outline revision 只钉 approved volume_outline
  artifact id / revisionNo；
- approved 为终态，不允许继续生成；rejected 后允许下一 revision；
- `requestChapterOutlineApproval` / `decideChapterOutlineArtifact`：复用通用
  artifact 的状态与事务语义，但本卡**不接入** `artifact-approval.ts` / 既有 HTTP
  decision 分派；同决定幂等、不同决定
  `NOVEL_ARTIFACT_ALREADY_DECIDED`、旧 revision / 非 waiting stale、
  `expectedVersion` 冲突；批准 / 退回与 run `queued` 同事务；
- `readChapterOutlineArtifact` / `readChapterOutlineArtifactByRun`：typed reader
  只接受 `artifact_type='chapter_outline'` 且校验 `chapter_outline@1.0.0` /
  `novel.outline.chapter`；异类型 id、随机 id、跨 run、跨作者统一 404；
- 旧 Worker 晚返回：`state_version` + `current_revision` 双 fence，并复核
  volume_outline 依赖 id / revision；失败只保留脱敏遥测，不写 artifact /
  step / run；
- 仅 `novel-mock-provider.ts` 增加 Chapter Outline Agent 身份分派；
  `artifact-approval.ts` 与既有 HTTP decision route 继续只支持
  concept / world / characters / plot；
- 不创建 Work（`workId` 恒 NULL），不写正式 Entity / Story Bible / 正式 Chapter /
  正文，不生成逐章场景表渲染或章节正文任务，不接 Coordinator / ToolWorkflow /
  Runtime / API / UI。

### 36.23 C1-B-C-D：三级大纲 Runtime 与 API

> 实现位置：`packages/workflow/src/novel/coordinator-agent.ts` /
> `runtime.ts` / `tool-workflows.ts` / `artifact-approval.ts` /
> `coordinator-mock-provider.ts`，`apps/worker/src/config.ts`，以及
> `apps/web/app/api/novel-runs/[runId]/artifacts/{master,volume,chapter}-outline`。
> 测试 `packages/workflow/test/novel-outline-coordinator.test.ts` 与
> `apps/web/test/novel-outline-artifacts-api.test.ts`。
> 只做 Runtime / 通用审批 / 只读 API；**不做大纲 UI、决策按钮或浏览器 E2E，
> 不绑定 Work，不创建 Story Bible / Entity / 正文，不新增 migration。**

**Coordinator 1.5**

- 新增 `novel.coordinator@1.5.0`，输入 / 输出 Schema 与 1.1–1.4 同形；
- 冻结 `NOVEL_COORDINATOR_V1_4_TOOL_NAMES` 与
  `NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_4`（7 工具），1.4 validator 只引用
  冻结集合；
- 1.5 工具集合新增 `outline.master.generate` /
  `outline.volume.generate` / `outline.chapter.generate`；`call_tool` 仍只允许
  `focus`（可空），最终工具必须同时存在于 Runtime 从数据库计算的
  `allowedTools` 中；
- Runtime 每次读取 concept / world / characters / plot / master_outline /
  volume_outline / chapter_outline 七类真实 artifact 状态，覆盖
  `stateSummary` 里的三个 outline 引用后计算白名单，不信任旧快照；
- allowedTools 规则：
  - Plot 未 approved：不暴露任何 outline 工具；
  - Plot approved + Master 缺失 / rejected → `outline.master.generate`；
    Master draft → `artifact.request_approval`；pending / approved 停跑；
  - Master approved + Volume 缺失 / rejected → `outline.volume.generate`；
    Volume draft → 送审；pending / approved 停跑；
  - Volume approved + Chapter 缺失 / rejected → `outline.chapter.generate`；
    Chapter draft → 送审；Chapter approved → 仅 `ask_user` / `finish`。

**三个 ToolWorkflow**

- `outline.master.generate` / `outline.volume.generate` /
  `outline.chapter.generate`：事务外 prepare，调用对应服务生成候选，完成立即写
  `call_kind='tool'` 脱敏遥测；
- 单步事务内 commit：artifact / revision / step / run 同事务；复核 run 锁、
  `state_version`、artifact `current_revision`、DB 时钟租约、取消优先、
  上游 approved dependency id / revision；
- 旧 Worker 晚返回只写脱敏遥测，不写 artifact / revision / step / run；
- 失败整体回滚；同内容幂等、rejected 后 revision N+1、approved 拒绝继续生成；
- 成功写对应 `stateSummary.masterOutlineArtifact` /
  `volumeOutlineArtifact` / `chapterOutlineArtifact` 与
  `artifactVersions.master_outline` / `volume_outline` / `chapter_outline`。

**通用审批 / decision**

- `artifact-approval.ts` 支持七类：approval / decision 按数据库
  `artifact_type` 分派；请求体仍只 `{ expectedVersion, revisionNo, decision }`，
  不接受 `artifactType`；
- 锁顺序 run → artifact；同决定幂等、不同决定
  `NOVEL_ARTIFACT_ALREADY_DECIDED`、旧 version / revision / 非 waiting 409；
- 跨作者 / 错 run / 随机 id / 未知类型 404；
- approval 成功只更新对应 outline 的 state summary，不串改其它层。

**只读 API**

- `GET /api/novel-runs/:runId/artifacts/master-outline` /
  `volume-outline` / `chapter-outline`：作者会话、跨作者 / 错 run / 不存在 /
  畸形 id 404；
- `Cache-Control: no-store`；
- 只返回 direct reader view 白名单（含该层已批准上游依赖 id / revision），
  不含 prompt / provider / model / stateSummary / step / 租约 / 原始响应 / 正文；
- decision 继续走既有通用 `POST /api/novel-runs/:runId/artifacts/:artifactId/decision`；
- 不新增 UI client，不新增浏览器 E2E。

**Mock 与配置**

- `NOVEL_COORDINATOR_MODE` 新增 `mock-outlines`：确定性顺序
  Concept → World → Characters → Plot → Master → Volume → Chapter，各自 approve
  后 `finish`；
- rejected 只重做对应层；不联网、不读时钟、不回显原文。

### 36.24 C1-B-C-E：三级大纲候选 UI 与浏览器 E2E

> 实现位置：`apps/web/src/lib/api.ts`（三类 DTO / parser / fetch / decision）、
> `apps/web/src/lib/novel-outline-view.ts`、
> `apps/web/app/novel-runs/[runId]/page.tsx`，测试
> `apps/web/test/novel-outline-client.test.ts` /
> `novel-outline-view.test.ts` 与 `apps/web/e2e/novel-outline-flow.spec.ts`。
> 只做展示 / 决策 / 请求生命周期与 E2E；**不绑定 Work，不创建 Story Bible /
> Entity / 正文 / 逐章场景表，不新增 migration / API。**

**API client**

- 三类 GET DTO 严格 12 字段白名单：artifact / run / status / currentRevision /
  revisionNo / schemaVersion / content / sourceAgent / sourceAgentVersion /
  上一层的 artifactId + revisionNo / decision；
- 固定断言 `schemaVersion`、`sourceAgent`、`revisionNo === currentRevision`、
  `approved` / `rejected` 与 decision 自洽、`pending_approval` / `draft` 无 decision；
- 未知字段、错误类型、畸形 UUID / 时间戳与畸形成功响应统一收敛
  `INTERNAL_ERROR` 500；404 原样保留 `NOVEL_ARTIFACT_NOT_FOUND`；
- decision 只发送 `{ expectedVersion, revisionNo, decision }`，通用
  `POST /artifacts/:artifactId/decision`，409 稳定错误码原样抛出。

**内容 parser**

- Master：themes 1..6 去重、characterArcs 1..8 且 characterKey 去重并命中
  approved Characters、acts 3..7 且 ordinal 从 1 连续、ending ≤600；
- Volume：volumes 1..12 且 ordinal 连续、characterKeys 1..6 命中 approved
  Characters、openQuestions 0..6；
- Chapter：volumes 的卷数 / volumeOrdinal / 顺序必须与当前 approved Volume
  完全一致；chapterNo 全书连续 ≤240、title 全书唯一、scenes 1..5 且 ordinal
  连续、foreshadowing 0..4、characterKeys 命中 approved Characters。

**展示策略（`novel-outline-view.ts`）**

- 三类候选四状态中文标签 / 说明；`outlineVersionText` 直接使用服务端
  `revisionNo` / `currentRevision`；
- `shouldLoadMasterOutline` / `shouldLoadVolumeOutline` /
  `shouldLoadChapterOutline` 只认可直接上游 `approved`；
- 按钮双门禁：run `waiting_approval` + 候选 `pending_approval`；
- 来源文案 `基于剧情版本 vN` / `基于全书结构版本 vN` / `基于分卷结构版本 vN`；
- `matchesApprovedPlot` / `matchesApprovedMaster` / `matchesApprovedVolume`
  同时比较 artifactId 与 revisionNo；
- acts / volumes / chapters / scenes 稳定排序；characterKey 解析当前 Characters
  名称，未知 key 使用固定安全文案。

**页面**

- Master 卡在 Plot approved 后出现，Volume 卡在 Master approved 后出现，
  Chapter 卡在 Volume approved 后出现；上游未批准时不请求、不展示；
- 八路隔离：run / Concept / World / Characters / Plot / Master / Volume /
  Chapter 各自独立单调序号 + AbortController，自身或任一上游序号被替换即整体
  丢弃；页面隐藏暂停八路，恢复可见立即刷新并重置退避；
- 404 显示“还没有候选”信息态；读取失败保留上一次成功候选并显示局部错误与
  重试；decision 冲突提示并重读；
- 全部字段纯文本渲染，不使用 `dangerouslySetInnerHTML`。

**浏览器 E2E**

- 真实 Worker 走 `mock-outlines`：四类候选逐层批准 → run 结束；退回 Master /
  Volume / Chapter 分别产生 revision 2，下一层来源指向 v2；
- 拦截用例覆盖：双击只发一个 decision、409 后重读八路、404 信息态、局部读取
  失败与重试、XSS 原文展示、隐藏暂停 / 可见刷新、迟到旧响应丢弃、上游未
  approved 不请求、按钮门禁、依赖 id + revision 不匹配、非法 scene ordinal /
  未知字段拒绝、移动端无横向溢出、无敏感字段泄漏。

---

### 36.25 C1-B-D-A：一次性 Work 绑定核心

> 实现位置：`packages/db/prisma/migrations/20261110100000_c1b_d_a_work_binding_core/`、
> `packages/workflow/src/novel/work-binding-service.ts`，测试
> `packages/workflow/test/novel-work-binding-service.test.ts`。
> 只做「completed run + approved Chapter Outline 当前 revision + 同作者既有
> Work → append-only binding」；**不创建 Work、不投影 Story Bible / Entity、
> 不写正文，不接 Coordinator / ToolWorkflow / HTTP API / UI。**

**数据边界**

- 新表 `novel_run_work_bindings`（append-only）：
  `run_id` / `author_id` / `work_id` / `chapter_outline_artifact_id` /
  `chapter_outline_revision_no` / `bound_at`；
- `UNIQUE(run_id)`：一个 run 最多绑定一次；`UNIQUE(work_id)`：一个 Work 最多由
  一个规划 run 初始化；`UNIQUE(run_id, author_id)` 供复合外键引用；
- 复合外键钉住「同一 run / author 的 chapter_outline artifact」与「同一
  artifact 的具体 revision」，并复用 `works(id, author_id)` 唯一键；
- INSERT guard 校验 artifact 存在、同一 run / author、`chapter_outline`、
  `approved`、`revision_no = current_revision`、
  `schema_version='chapter_outline@1.0.0'`、`source_agent='novel.outline.chapter'`；
- UPDATE / DELETE 一律由触发器拒绝；不修改 `novel_runs.work_id`，不写
  `novel_artifacts.work_id`。

**服务边界**

- `bindNovelRunToWorkCore(db, { authorId, runId, workId })`：
  - Work 级 advisory lock + 单事务，固定锁序 run → work → binding；
  - 事务内重读 run / Work / artifact / revision / 既有 binding，不信任入参快照；
  - 只接受三个 id；approved Chapter Outline 当前 revision 完全由数据库推导，
    不接受客户端 `artifactId` / `revisionNo`；
  - 同 run + 同 Work → 返回既有行且 `deduplicated=true`；
    同 run + 不同 Work → `NOVEL_RUN_ALREADY_BOUND`；
    不同 run + 已绑定 Work → `WORK_ALREADY_BOUND`；
  - `P2002` 按 `run_id` / `work_id` 映射为稳定 409，其它约束冲突 →
    `NOVEL_RUN_WORK_BINDING_CONFLICT`；失败不改 run / Work / artifact /
    revision / decision；
- 只读 `readNovelRunWorkBinding` / `readWorkBindingByRun` 只返回
  `bindingId / runId / authorId / workId / chapterOutlineArtifactId /
  chapterOutlineRevisionNo / boundAt`；跨作者 / 不存在 / 畸形 UUID 统一
  `NOVEL_RUN_WORK_BINDING_NOT_FOUND` 404；
- 稳定错误码：`NOVEL_RUN_NOT_FOUND` 404、`WORK_NOT_FOUND` 404、
  `NOVEL_RUN_NOT_COMPLETED` 409、`NOVEL_ARTIFACT_DEPENDENCY_REQUIRED` 409、
  `NOVEL_RUN_ALREADY_BOUND` 409、`WORK_ALREADY_BOUND` 409、
  `NOVEL_RUN_WORK_BINDING_CONFLICT` 409、`NOVEL_RUN_WORK_BINDING_NOT_FOUND` 404；
- 事实：`works` 表没有软删列，"软删 Work" 无法按字面实现；不存在 / 他人 /
  无权限统一 `WORK_NOT_FOUND`；
- 本卡不接 Coordinator：绑定不在 `ToolWorkflow`、不进入 `allowedTools`、
  不暴露 HTTP 路由；后续卡才做投影、编辑与页面。

---

### 36.26 C1-B-D-B：Story Bible 初始投影核心

> 实现位置：`packages/db/prisma/migrations/20261110110000_c1b_d_b_story_bible_projection_core/`、
> `packages/workflow/src/novel/story-bible-service.ts`，测试
> `packages/workflow/test/novel-story-bible-service.test.ts`。
> 只做「一次性绑定的七类 approved 当前 revision → 规范化 Story Bible v1
> manifest + nodes」；**不编辑旧版本、不生成 v2、不写 Entity / 正文，不接
> Coordinator / ToolWorkflow / HTTP API / UI。**

**数据边界**

- 新表 `story_bibles`：每 Work / binding 一行，`UNIQUE(work_id)`、
  `UNIQUE(binding_id)`；`(binding_id, work_id, author_id)` 复合外键钉住
  `novel_run_work_bindings`，归属 / 绑定不可修改；
- 新表 `story_bible_versions`（append-only）：只存七类 artifact / revision
  引用与 `source_digest`，不复制上游 content；七组
  `(artifact_id, revision_no)` 复合外键钉住 revision；INSERT guard 校验
  artifact 属于绑定 run / author、类型 / approved / 当前 revision /
  schema / source agent 一致；
- 新表 `story_bible_nodes`（append-only）：`UNIQUE(story_bible_id,
  version_no, node_key)`；`(story_bible_id, version_no)` 复合外键指向 version；
  `(story_bible_id, version_no, parent_key)` 自引用复合外键拒绝悬空 parent；
  `node_type` 白名单、`ordinal >= 0`、key / title / body 非空；
- `current_version = MAX(version_no)` 由两个 `DEFERRABLE INITIALLY DEFERRED`
  约束触发器在提交时校验；本卡只产生 v1；
- 不写 `work_settings` / `entities` / `entity_attributes`，不创建 Chapter /
  ChapterVersion / 正文，不修改 binding / `novel_artifacts.work_id`。

**服务边界**

- `projectStoryBibleV1(db, { authorId, bindingId })`：
  - 只在事务外读取不可变 binding 获得 workId，事务内先取 Work 级 advisory
    lock，再重新读取 binding / 七类 artifacts / revisions / 既有 Story Bible；
  - 沿 Chapter Outline 依赖链读 concept → world → characters → plot →
    master_outline → volume_outline → chapter_outline，逐层校验
    `depends_on_artifact_id` / `depends_on_revision_no` 指向上一层的同一
    revision；binding 的 chapter artifact / revision 必须等于链上的当前值；
  - 七类 content 复用各自严格 Schema 校验（含 characterKey 白名单、分卷 /
    chapterNo / scene / scene ordinal 语义）；任何缺失 / 非 approved / 断链 /
    Schema 不一致统一 `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`；
  - 节点由结构化候选机械生成：Concept / World / Characters+Relationships /
    Plot（主线 / 转折 / 支线 / 伏笔 / 高潮 / 结局）/ Master acts /
    Volume / Chapter / Scene / Chapter foreshadowing / 七类 openQuestions；
    relationship parent 指向角色，chapter parent 指向卷，scene / 章节伏笔
    parent 指向章节；开放问题 `metadata.source` 保留来源类型；
  - `source_digest` 使用规范 JSON（对象键排序 + 节点按 nodeType / ordinal /
    nodeKey 排序）计算；同 binding / 同 digest 重试返回现有 v1 且
    `deduplicated=true`；已存在但 digest 不同 → `NOVEL_STORY_BIBLE_CONFLICT`；
  - 事务失败零残留；`P2002` → `NOVEL_STORY_BIBLE_CONFLICT`，其它约束冲突 →
    `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`；
- 只读：
  - `readStoryBible` 返回头 + 当前版本 manifest（七个来源别名 + digest）；
  - `readStoryBibleVersion` 返回指定版本 manifest；
  - `readStoryBibleNodes` 按 `nodeType / ordinal / nodeKey` 稳定排序返回节点；
  - 三个 reader 使用 RepeatableRead 快照；跨作者 / 不存在 / 畸形 storyBibleId /
    versionNo 统一 `NOVEL_STORY_BIBLE_NOT_FOUND` 404；
- 稳定错误码：`NOVEL_STORY_BIBLE_NOT_FOUND` 404、
  `NOVEL_STORY_BIBLE_CONFLICT` 409、
  `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID` 409；
- 本卡不接 Coordinator：投影不在 `ToolWorkflow`、不进入 `allowedTools`、
  不暴露 HTTP 路由；编辑、v2、Entity 写回与页面后置。

---

### 36.27 C1-B-D-C-A：Story Bible revision 服务

> 实现位置：`packages/workflow/src/novel/story-bible-service.ts`，测试
> `packages/workflow/test/novel-story-bible-service.test.ts`。
> 只做「作者提交完整节点集 → append-only 新版本 + 版本历史读取」；
> **无新 migration**，不接 HTTP API / DTO / client、不做 UI / diff / 撤销 /
> 恢复、不接 Coordinator / Runtime / ToolWorkflow、不写 Entity / 正文。**

**服务边界**

- `createStoryBibleRevision(db, { authorId, storyBibleId,
  expectedCurrentVersion, nodes[] })`：
  - 输入只有四个字段；node 只有 `nodeType / nodeKey / parentKey / ordinal /
    title / body / metadata` 七个字段；未知字段、`versionNo` / `source` /
    `prompt` / `provider` / `model` / 原始响应等一律 `VALIDATION_FAILED`；
  - 完整节点集 1..1000；`nodeType` 命中 16 类白名单；`nodeKey` trim 后
    1..120 且提交内唯一；parent 必须指向同提交节点（禁止悬空 / 自指 / 环）；
    `ordinal` 0..1,000,000 整数；`title` trim 1..200；`body` 规范化换行后
    trim 1..20,000；拒绝 HTML / script / `javascript:`；
  - `metadata` 必须是 JSON object、规范 JSON UTF-8 ≤4096 bytes，递归拒绝
    `__proto__` / `constructor` / `prototype` 与 prompt / provider / model /
    raw response / key / API key / Cookie / token / password / secret；
    错误只含路径与固定原因，不回显正文或 metadata；
  - 事务外只读 header 取 workId（不存在 / 畸形 / 跨作者统一 404）→ 事务内
    `lockWork` → 重读 header / current version / current nodes →
    `expectedCurrentVersion !== currentVersion` → `NOVEL_STORY_BIBLE_CONFLICT`
    且零写入 → 七类 source 仍须 approved / 当前 revision / 属于同一 run →
    失败映射 `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`；
  - 新版本原样继承当前七类 source；digest 覆盖 sources + 完整节点集（稳定
    排序，不含目标 versionNo）；与当前 sources + nodes 重算结果相同 →
    返回当前版本且 `deduplicated=true`；不同 → 同事务插入
    `versionNo + 1` 的完整节点副本并更新 header `currentVersion`；
  - v1 旧 digest 不回写；旧 version / node 永不改写；并发同 expected 只有
    一个成功，后到者 stale conflict；
- `listStoryBibleVersions(db, { authorId, storyBibleId })`：
  - 按 `versionNo` 倒序返回 `StoryBibleVersionView[]`；
  - 只含 `storyBibleId / versionNo / sourceDigest / sources / createdAt`，
    不含 node title / body / prompt；
- 复用 `readStoryBibleVersion` / `readStoryBibleNodes` 读取历史版本；
- 稳定错误码：`VALIDATION_FAILED`、`NOVEL_STORY_BIBLE_NOT_FOUND`、
  `NOVEL_STORY_BIBLE_CONFLICT`、`NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`，
  不新增错误码；
- 本卡不接 Coordinator：revision 不在 `ToolWorkflow`、不进入 `allowedTools`、
  不暴露 HTTP 路由；HTTP API / DTO / client、UI 版本历史 / diff / 撤销 / 恢复、
  Entity / 正文写回均后置。

#### 36.27.1 REV-01：revision 安全与规范 digest

> 首次复审发现三个可复现问题：敏感 metadata 键变体绕过、`<svg/onload=...>`
> 绕过主动内容扫描、v1 CRLF 正文重提生成伪 v2；另有一条 XSS 测试因悬空
> parent 假阳性。REV-01 只修这三类问题，不新增 migration / API / UI。

**1. 敏感 metadata 键改为语义族匹配**

- 保留 `normalizeMetadataKey`：大小写折叠 + 去掉非字母数字分隔符；
- 递归覆盖 object / array，按语义族拒绝：
  - 子串族：`prompt` / `provider` / `model` / `rawresponse` / `cookie` /
    `authorization` / `token` / `password` / `secret`；
  - 精确族：`key`、`__proto__` / `constructor` / `prototype`；
  - key 后缀族：`apikey` / `accesskey` / `privatekey` / `signingkey`；
- `source` / `ordinal` / `targetKey` / `role` / `characterKeys` 等普通创作
  元数据保持允许；错误仍统一 `VALIDATION_FAILED`，不回显值。

**2. 主动内容扫描统一 helper**

- title / body / metadata 字符串统一走 `assertSafeActiveContent`；
- 拒绝标准 HTML 标签、slash 分隔属性（`<svg/onload=...>`、`<a/href=...>`）、
  HTML 注释与允许空白的 `javascript:`；
- 普通 Markdown 标点（如 `<https://...>`、`a < b`）不误判；
- XSS 用例改为 `parentKey=null` 的唯一有效根节点，避免父校验掩盖内容校验。

**3. canonical text 同时用于输入与 current nodes**

- 新增 `canonicalText`：`CRLF` / 单独 `CR` → `LF`，再 trim；
- 新输入 title / body 与数据库 current nodes 在计算 digest 前都走该 helper；
- `nodeKey` / `parentKey` 仍只 trim；节点排序与 metadata 规范 JSON 不变；
- 已存在 v1 body 含 CRLF 时原样重提 → `deduplicated=true`、零写入；真正修改
  文本仍正常创建 v2，并把换行统一为 LF。

**Codex 本地复审通过（2026-11-10）**

- 33 条 Story Bible 真实 PostgreSQL 用例与 workflow typecheck 独立复跑通过；
- 敏感键正反例、metadata 递归、有效根节点 XSS、slash 分隔主动内容与
  CRLF / CR 幂等均成立；
- 主事务、expected fence、source 继承、并发、append-only、历史读取和
  零业务副作用未回归；
- 下一阶段只接只读 HTTP API；revision POST、UI / E2E 继续分开。

#### 36.27.2 C1-B-D-C-B：Story Bible 只读 HTTP API

> 实现位置：`apps/web/app/api/works/[id]/story-bible/**`，测试
> `apps/web/test/story-bible-read-api.test.ts`。无 migration，不接 UI / client。

**服务与路由边界**

- 新增 `readStoryBibleByWork(db, { authorId, workId })`：`workId` 畸形 / 跨作者 /
  Work 不存在 / Work 无 Story Bible 统一 `NOVEL_STORY_BIBLE_NOT_FOUND`；
  内部按 `workId + authorId` 读取 header 与 current version，返回与
  `readStoryBible` 相同的 manifest 白名单；
- 4 个只读 GET 路由：
  - `GET /api/works/:workId/story-bible` 当前 manifest；
  - `GET /api/works/:workId/story-bible/versions` 版本 manifest 列表；
  - `GET /api/works/:workId/story-bible/versions/[versionNo]` 指定版本 manifest；
  - `GET /api/works/:workId/story-bible/nodes` 当前 / 指定版本 nodes；
- 路由只做参数校验与 DTO 透传：
  - `versionNo` 必须 `^[1-9][0-9]*$`，畸形值 `VALIDATION_FAILED` 400；
    合法但不存在 → 404；
  - `nodes` query 只接受 `versionNo`，未知 key → 400；
  - 401 / 403 / 统一 404 与既有作品接口一致，全部 `no-store`；
- 响应只含 manifest / version / nodes 白名单字段，不含 prompt / provider /
  model / 原始响应 / 租约 / run 内部字段；
- 只有 GET：不提供 revision POST、decision、diff、撤销 / 恢复、UI 或 client；
- 读取零写入：不改 header / version / node / artifact / run。

**Codex 本地复审通过（2026-11-10）**

- 9 条 route handler 真实 PostgreSQL 用例与 web typecheck 独立复跑通过；
- `workId + authorId` 归属解析、四个 GET、历史 nodes 隔离、DTO 白名单、
  401 / 403 / 统一 404 与 `no-store` 均成立；
- 读取不修改 header / version / node / artifact / run；
- 非阻塞残余：`nodes?versionNo=1&versionNo=2` 目前取首个值。C1-B-D-C-C
  统一重复 query 参数拒绝语义，避免代理与应用解释不一致。

#### 36.27.3 C1-B-D-C-C：Story Bible revision 写入 HTTP API

> 实现位置：`apps/web/app/api/works/[id]/story-bible/revisions/route.ts`，测试
> `apps/web/test/story-bible-revision-post-api.test.ts`。无 migration，不接
> client parser / UI / E2E。

**路由与处理顺序**

`POST /api/works/:workId/story-bible/revisions` 严格按以下顺序处理：

1. `assertTrustedOrigin(request, authConfig())`：不可信或缺失 Origin 一律 403
   `INVALID_ORIGIN`，先于会话校验；
2. `requireAuthorSession(request)`：未登录 401，管理员 403；
3. `Content-Length` 存在时先做 wire-byte 预检：严格按非负十进制整数解析，
   畸形值（`abc` / `-1` / `1.5`）→ 400，超过
   `MAX_REVISION_WIRE_BYTES = 96 * 1024 * 1024` → 400；
   `readJsonObject(request, { maxLength: MAX_REVISION_TEXT_CHARS })` 负责
   Content-Type、UTF-16 文本长度（`32 * 1024 * 1024`）、JSON 解析与 object
   形状。两个常量是不同指标，不能互相替代；
4. 顶层只允许 `expectedCurrentVersion` / `nodes`；出现 `authorId` /
   `storyBibleId` / `versionNo` / `sources` / owner / source artifact / revision
   等未知字段 → 400 `VALIDATION_FAILED`；
5. `readStoryBibleByWork(db, { authorId, workId })` 按 Work + 会话解析
   `storyBibleId`；畸形 `workId` / 跨作者 / Work 不存在 / 无 Story Bible 统一
   `NOVEL_STORY_BIBLE_NOT_FOUND` 404；
6. `createStoryBibleRevision(db, { authorId, storyBibleId, expectedCurrentVersion, nodes })`；
7. 新版本 201，只读幂等 200。

**请求契约**

```text
{
  expectedCurrentVersion: positive integer,
  nodes: [
    { nodeType, nodeKey, parentKey, ordinal, title, body, metadata }
  ]
}
```

- node 严格 7 字段；完整节点集 1..1000；
- 节点类型 / `nodeKey` 唯一 / parent 存在且无环 / metadata 敏感键 / 主动内容 /
  canonical text / digest 规则完全复用 `createStoryBibleRevision`，route 不复制
  另一套宽松语义；
- 空 `nodes`、非法 `expectedCurrentVersion`、未知 node 字段 → 400；
- 请求体超限 → 400，不进入事务；
- 归属、`storyBibleId`、sources 与目标版本号全部由会话与数据库推导，请求不能提交。

**响应与错误**

```text
201 / 200
{ storyBibleId, versionNo, sourceDigest, nodeCount, deduplicated }
```

- 201：新增 version + 1，`deduplicated=false`；
- 200：输入内容与当前版本一致，`deduplicated=true`，`versionNo` 为 current，
  不新增 version / node；
- stale `expectedCurrentVersion` / 并发冲突 / dependency invalid → 稳定 409；
- 其它异常统一 `INTERNAL_ERROR` 500，不回显 SQL / prompt / node body；
- 全部响应 `Cache-Control: no-store`。

**重复 query 参数**

`nodes` 路由改用 `searchParams.getAll('versionNo')`：出现两个及以上
`versionNo`（无论值是否相同）→ 400 `VALIDATION_FAILED`，不再静默取首个值；
单一合法值仍按原语义读取当前 / 历史 nodes。

**测试与回归**

- `apps/web/test/story-bible-revision-post-api.test.ts` 14 条真实 PostgreSQL /
  route handler 用例：201 / 200 / 409 / 400 / 401 / 403 / 404、零写入、并发、
  sources 继承、重复 query，以及 REV-01 的 CJK 620 × 18k 正例、96MiB+1 与
  畸形 Content-Length 负例；
- web **661**、全量 **1847**、workflow 仍 **868**；六段浏览器 E2E **227**；
- 空库仍 **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 仍不提供 client parser / UI / 版本历史 / diff / 撤销 / 恢复、自动 revision /
  自动采纳 / 后台重写、decision / Coordinator / Runtime / ToolWorkflow、
  Entity / WorkSetting / Chapter / 正文、RAG / 图谱或新 migration。

**首次 Codex 本地复审不通过（2026-11-11）**

- 11 条 route handler 真实 PostgreSQL 用例独立复跑通过；201 / 200 / 409、
  归属、请求体白名单、并发、零写入与重复 query 收紧成立；
- 但 `Content-Length` 的单位是 wire bytes，`readJsonObject` 的单位是 UTF-16
  text length；当前代码把两者都与同一个 `32 * 1024 * 1024` 比较；
- 实测约 620 个合法节点、每节点 18k 中文字符时，raw JSON 为
  **<32M 字符但约 34MB UTF-8 bytes**，路由在进入服务前返回 400；
- 发 `C1-B-D-C-C-REV-01`：分离 `MAX_REVISION_TEXT_CHARS` 与
  `MAX_REVISION_WIRE_BYTES`，CJK 用例如实通过，并纠正提交中提前写成
  “本地复审通过”的状态。

**REV-01 本地复审通过（2026-11-11）**

- 路由使用两个独立常量：字符上限仍为 32MiB（交给 `readJsonObject`），
  wire-byte 上限为 96MiB（只用于 `Content-Length`）；
- `Content-Length` 严格匹配 `^[0-9]+$`，再用 `BigInt` 与 96MiB 比较，畸形值
  不再退化为“未提供”；
- 新增用例：620 × 18k 中文先断言字符 / 字节区间，再带精确 `Content-Length`
  整链 201 并读回 620 个 v3 节点；96MiB+1 与 `abc` / `-1` / `1.5` 均 400
  且零事务；
- 灵敏度：wire-byte 上限改回 32MiB → CJK 正例失败；删除 Content-Length
  预检 → 96MiB+1 与畸形值用例失败；恢复后 14/14 通过；
- 14 条 route handler 用例与 web typecheck 独立复跑通过；CJK 正例、
  96MiB+1 与畸形 Content-Length 均按预期工作；
- C1-B-D-C-C 整体可进入 client 卡；UI / E2E 仍不提前接入。

### 36.27.4 C1-B-D-C-D：Story Bible web client（严格 parser + fetch）

> 实现位置：`apps/web/src/lib/api.ts`，测试
> `apps/web/test/novel-story-bible-client.test.ts`。
> 只做类型、严格 DTO parser、fetch 与 revision request builder；
> **无页面 / UI 状态机 / 浏览器 E2E、无新 migration、不接其他实体。**

**类型（10 个）**

`StoryBibleSourceRef / StoryBibleSources / StoryBibleVersion / StoryBibleManifest /
StoryBibleNodeType / StoryBibleNode / StoryBibleNodes /
StoryBibleRevisionNodeInput / StoryBibleRevisionRequest /
StoryBibleRevisionResult`。

`StoryBibleNodeType` 冻结为服务端 16 类：
`concept / world_overview / world_rule / location / faction / world_history /
constraint / character / relationship / plot / master_act / volume / chapter /
scene / foreshadowing / question`。

**parser（7 个）**

- 每层对象都拒绝未知 / 缺失字段，不使用 passthrough；
- UUID：storyBibleId / bindingId / workId / authorId / artifactId / nodeId；
- revisionNo / currentVersion / versionNo 安全正整数；ordinal 0..1,000,000；
  revision result 的 nodeCount 与 nodes 集合均为 1..1000（与 service 完整节点集一致）；
- sourceDigest 64 位小写 hex；createdAt / updatedAt 可解析时间戳，原样保留
  ISO 字符串；
- `sources` 恰为七类：concept / world / characters / plot / master_outline /
  volume_outline / chapter_outline，不得缺失或增加；
- manifest：`version.storyBibleId === manifest.storyBibleId` 且
  `version.versionNo === currentVersion`；
- versions：versionNo 严格降序、无重复、非空；
- nodes：envelope 的 storyBibleId / versionNo / sourceDigest 合法；node 严格
  9 字段；`nodeKey` 唯一；parent 必须命中同一集合；禁止自指与环；
  title / body trim 非空且 1..200 / 1..20,000；metadata 必须 JSON object；
- revision result 严格 5 字段；
- 任何矛盾或畸形成功响应都转成 `ApiError('INTERNAL_ERROR', status)`，
  不回显响应正文。

**fetch / request（5 个）**

| 函数 | 方法与路径 |
| --- | --- |
| `fetchStoryBible(workId, options?)` | GET `/api/works/:workId/story-bible` |
| `fetchStoryBibleVersions(workId, options?)` | GET `.../versions` |
| `fetchStoryBibleVersion(workId, versionNo, options?)` | GET `.../versions/:versionNo` |
| `fetchStoryBibleNodes(workId, versionNo?, options?)` | GET `.../nodes[?versionNo=]` |
| `saveStoryBibleRevision(workId, request, options?)` | POST `.../revisions` |

- workId UUID、versionNo 安全正整数；非法本地参数直接
  `ApiError('VALIDATION_FAILED', 400)`，不调用 fetch；
- GET 与 POST 均 `credentials: 'same-origin'`，支持 `AbortSignal`；
- POST 请求体只含 `{ expectedCurrentVersion, nodes }`，每个 node 只序列化
  `nodeType / nodeKey / parentKey / ordinal / title / body / metadata`；
  不发送 authorId / storyBibleId / sources / versionNo / prompt / provider；
- request 在去重、parent 命中、自指 / 环检测与序列化之前先按 service 规范化：
  `nodeKey` / `parentKey` `trim()`，`title` / `body` 走
  `canonicalStoryBibleText`（CRLF / CR → LF 后 trim）；本地可判定的重复 key、
  悬空 / 自指 / 环一律 `VALIDATION_FAILED` 且不发 fetch；
- POST 只接受 200 / 201；404 `NOVEL_STORY_BIBLE_NOT_FOUND`、409
  `NOVEL_STORY_BIBLE_CONFLICT`、400 `VALIDATION_FAILED` 原样保留；
- 不写 localStorage / sessionStorage，不记录正文，body 不进 URL。

**测试与回归**

- `apps/web/test/novel-story-bible-client.test.ts` 27 条纯单测 / mock fetch；
- web **688**、全量 **1874**、workflow 仍 **868**；六段 E2E **227**；
- 空库仍 **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 灵敏度（REV-01 两项）：数量上限放宽回 0..1,000,000 → 2 条边界用例失败；
  request 跳过 `nodeKey` / `parentKey` trim → canonical key 与重复 key 用例失败；
  恢复后 27/27；
- 未做：Story Bible 页面 / 编辑器 / 版本历史 UI；浏览器 E2E；自动 revision /
  自动采纳 / 后台重写；decision / Coordinator / Runtime / ToolWorkflow；
  Entity / WorkSetting / Chapter / 正文；RAG / 图谱；新 migration。

**首次 Codex 本地复审不通过（2026-11-11）**

- 21 条现有 mock-fetch 用例通过，主 DTO / fetch / 请求最小化成立；
- revision result 的 `nodeCount` 当前按 0..1,000,000 解析，服务端完整节点集
  实际恒为 1..1000；额外复现 `0` 被接受；
- `parseStoryBibleNodes` 当前接受空 nodes 集合，也会接受超过 1000 个节点；
- request builder 的 `nodeKey` / `parentKey` 未按 service 先 trim：
  合法 `" premise "` + child parent `"premise"` 被本地误拒绝；
- 发 `C1-B-D-C-D-REV-01`，统一 1..1000 边界与 canonical key/text；UI 暂缓。

**REV-01 本地复审通过（2026-11-11）**

- revision result `nodeCount` 与 nodes response 的 `nodes` 集合严格 1..1000：
  响应侧空 / 1001 → `ApiError('INTERNAL_ERROR', status)`；本地 request 侧
  空 / 1001 → `VALIDATION_FAILED` 且不发 fetch；
- 新增 `canonicalStoryBibleText(value)`（CRLF / CR → LF 后 trim），与 service
  `canonicalText` 一致；request 在去重、parent 命中、自指、环检测与序列化之前
  先 `trim()` `nodeKey` / `parentKey`、canonical `title` / `body`；成功请求只发
  canonical 后的 7 字段；metadata 规则仍交 API 服务；
- 新增 6 条用例：nodes / nodeCount 边界、`" premise "` + parent `"premise"`、
  trim 后重复 key、trim 后悬空 / 自指 / 环、title/body CRLF canonical；
- 回归：web 688、全量 1874、workflow 868、六段 E2E 227、
  空库 24 / 33 / 35 / 101、静态检查与 build 通过；
- Codex 独立复跑 27 条 client 测试与 web typecheck，通过；C1-B-D-C-D 可进入
  只读 UI 卡，编辑 / E2E 仍后置。

### 36.27.5 C1-B-D-C-E：Story Bible 只读 UI

页面：`apps/web/app/works/[id]/story-bible/page.tsx`；Work 页提供
`/works/[id]/story-bible` 入口。

- **数据入口**：只调用 `fetchStoryBible` / `fetchStoryBibleVersions` /
  `fetchStoryBibleVersion` / `fetchStoryBibleNodes`，全部复用 C1-B-D-C-D 的
  严格 DTO；页面不直接 `fetch`，不消费 `unknown` JSON；
- **请求隔离**：manifest / versions / selected manifest / nodes 各有独立单调
  序号与 `AbortController`；刷新 manifest 会作废全部下游在途请求，快速切换
  版本时旧响应不得覆盖新选择；卸载时统一 abort 并递增序号；
- **404**：`NOVEL_STORY_BIBLE_NOT_FOUND` 显示“尚未生成故事设定集”信息态，
  不当作 500，也不渲染版本 / 节点区域；
- **局部失败**：版本列表失败时保留当前版本与 manifest，历史选择禁用并提示
  “版本历史暂不可用”；节点读取失败只在节点区提示与重试，不丢版本摘要；
  版本 manifest 读取失败只影响摘要区，节点区可独立重试；
- **展示**：版本下拉切换后读取对应 version manifest 与 nodes；节点严格按
  服务端返回顺序展示，不按 ordinal / 分组重排；正文用 `pre-wrap` 纯文本，
  metadata 用 JSON 文本 `<pre>`，不使用 `dangerouslySetInnerHTML`；parent 缺失
  显示“无父节点”；digest 默认显示前 12 位并可展开完整值；七类 source 只显示
  artifactId 前 8 位与 revisionNo；
- **只读边界**：无编辑、保存、撤销、恢复、diff、自动 revision；不写 URL /
  localStorage / 日志；正文与 metadata 不进入请求 URL；
- **纯展示 helper**：`apps/web/src/lib/novel-story-bible-view.ts` 集中 16 类
  标签、版本文案、来源短标识、404、stale、服务端顺序、父节点、metadata、
  版本列表局部状态与只读策略；
- **测试**：`novel-story-bible-view.test.ts` 14 条纯单测；
  web **702**、全量 **1888**、workflow 仍 **868**；六段 E2E **227**；
  空库仍 24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK；
- **灵敏度**：① `isStaleStoryBibleResponse` 恒返回 false → stale 用例失败；
  ② 移除 404 判定 → 未生成信息态用例失败；恢复后 14/14；
- **未做**：编辑器 / 保存 / 版本 diff / 撤销 / 恢复 / 自动 revision；浏览器 E2E；
  API / service / DB 改动；新 migration；Coordinator / 正文生成；推送远端。

**首次 Codex 本地复审不通过（2026-11-11）**

- 14 条展示策略用例与 web typecheck 通过，主只读边界成立；
- `loadManifest()` 刷新时会 abort 下游三个请求并递增序号，但没有同步把
  `versionsLoading / selectedManifestLoading / nodesLoading` 置 false；
  若新 manifest 请求失败，旧请求的 finally 会因 stale 被跳过，页面可能永久
  停在“正在读取版本/节点”；
- 版本列表加载期间 `versionsState(0, false) = empty`，页面同时显示
  “正在读取版本列表”和“暂无历史版本”，状态互相矛盾；
- 发 `C1-B-D-C-E-REV-01`：下游失效时统一结束 loading，并把
  `loading / ready / empty / unavailable` 做成单一版本列表状态；编辑 UI /
  E2E 暂缓。

**REV-01 复审不通过（2026-11-11）**

- 19 条 helper 用例与 web typecheck 通过，`loading / empty / unavailable`
  状态函数本身成立；
- 但页面仍用“activeVersion === null”直接渲染“正在读取版本信息/来源”；
  历史版本请求被刷新取消且 manifest 刷新失败时，loading 已为 false，
  文案却仍像在读取；
- 节点区仍用“`!nodesLoading && nodes.length === 0`”渲染“该版本没有节点”；
  刷新取消历史 nodes 后会误报为合法空数据；
- 发 `C1-B-D-C-E-REV-02`：为版本详情与 nodes 建显式 `loading / ready /
  unavailable` 展示状态，禁止由数据为空推断 loading / empty；UI / E2E 暂缓。

**C1-B-D-C-E-REV-01 刷新 loading 与版本列表状态（2026-11-11，本地实现待复审）**

- 新增 `invalidateStoryBibleDownstreamRequests(state)`：`loadManifest()` 在
  abort 三个下游请求并递增序号后立即应用，把 `versionsLoading /
  selectedManifestLoading / nodesLoading` 置 false，并清空 `versionsFailed /
  selectedManifestError / nodesError`；abort 不显示为失败，不清除已展示的旧
  版本 / 节点，404 分支才显式清空数据；
- 六个下游 loading / error 字段合并为 `StoryBibleDownstreamState`，页面统一用
  函数式 `setDownstream` 更新；四路序号 / AbortController 语义未变；
- `StoryBibleVersionsState` 增加 `loading`：`storyBibleVersionsState(count,
  failed, loading)` 按 `loading → unavailable → empty → ready` 判定；页面只
  消费单一状态，加载中只显示“正在读取版本列表…”，不再与“暂无历史版本”并存；
- 测试 14 → **19**，新增下游失效归零 / 清失败、manifest 刷新失败后无 loading
  或失败态、纯函数、loading 优先 empty、unavailable 优先 empty、ready 边界；
- 灵敏度：① 失效保留原 loading → 2 条失效用例失败；② 状态忽略 loading 参数
  → 3 条 loading / ready 用例失败；恢复后 19/19；
- web **707**、全量 **1893**、workflow **868**；六段 E2E **227**；空库仍
  24 / 33 / 35 / 101；`format:check` / `lint` / `typecheck` / `build` /
  whitespace check 通过；
- 未做：编辑 / 保存 / revision POST、版本 diff / 撤销 / 恢复、浏览器 E2E、
  API / service / DB、Coordinator / Runtime / ToolWorkflow、Entity /
  WorkSetting / Chapter / 正文、RAG / 图谱、新 migration、推送远端。

**REV-02 Codex 本地复审通过（2026-11-11）**

- 25 条纯展示 helper 测试与 web typecheck 独立复跑通过；
- 版本详情与 nodes 均显式区分 `loading / ready / unavailable`；
- 取消 / stale / 父刷新失败不再渲染“正在读取”或“没有节点”；
- 0 节点固定为 unavailable，重试入口可用；
- C1-B-D-C-E 可关闭；编辑 / 保存 UI 与浏览器 E2E 分属后续卡。

**C1-B-D-C-E-REV-02 下游不可用态（2026-11-11，本地实现待复审）**

- 新增 `StoryBibleContentState = 'loading' | 'ready' | 'unavailable'`；
  `storyBibleVersionDetailState(hasVersion, loading, hasError)` 按 `loading →
  ready → unavailable` 判定，`storyBibleNodesDisplayState(loading, hasError,
  count)` 按 `loading → (hasError || count === 0) ? unavailable : ready` 判定；
- 来源摘要 / 来源列表不再用 `activeVersion === null` 推断 loading：loading
  显示“正在读取版本信息…”，ready 显示 digest / sources，unavailable 显示
  固定“版本信息暂不可用”；`selectedVersion` 非空时可“重试读取版本”；
- 节点区 loading 优先；失败或 0 节点显示“节点暂不可用”，保留局部错误与重试；
  删除“该版本没有节点”，0 节点不再被当作合法 ready；已有 nodes 数据与局部
  错误同时存在时不伪装成新版本成功内容；
- 测试 19 → **25**（version detail 三态、取消后 unavailable 不是 loading、
  nodes loading 优先、error / count0 → unavailable、count>0 才 ready、
  0 节点永不 ready）；
- 灵敏度：① version detail 在 loading=false 且无版本时返回 loading →
  2 条用例失败；② nodes 把 count0 判 ready → 2 条用例失败；恢复后 25/25；
- web **713**、全量 **1899**、workflow **868**；六段 E2E **227**；空库仍
  24 / 33 / 35 / 101；`format:check` / `lint` / `typecheck` / `build` /
  whitespace check 通过；
- 未做：编辑 / 保存 / revision POST、版本 diff / 撤销 / 恢复、浏览器 E2E、
  API / service / DB、Coordinator / Runtime / ToolWorkflow、Entity /
  WorkSetting / Chapter / 正文、RAG / 图谱、新 migration、推送远端。

**C1-B-D-C-F 当前版本文本编辑（2026-11-11，本地实现待复审）**

- 新增 `apps/web/src/lib/novel-story-bible-editor.ts`：草稿构建 / 不可变更新、
  dirty 与取消确认、trim 长度校验、revision 请求体、保存失败分类均为纯函数；
- 进入编辑时从当前 nodes 构建完整 7 字段草稿（nodeType / nodeKey / parentKey /
  ordinal / title / body / metadata），保持服务端顺序；草稿以 nodeKey 对齐，
  不携带 nodeId / storyBibleId / sources / versionNo / createdAt；
- 标题 trim 后 1..200、正文 trim 后 1..20,000；空白 / 超长在提交前阻止并显示
  逐字段提示；dirty 只比较 title / body 且与节点顺序无关；
- 仅当前版本且 nodes ready 显示“编辑文本”；历史版本与不可用态只读；取消
  dirty 草稿需 `window.confirm`；有未保存修改时 `beforeunload` 阻止离开；
- 保存只发送 `expectedCurrentVersion` 与完整节点集；成功 201/200 后退出编辑、
  清草稿并重载 manifest / nodes；`savingRef` + 保存序号 + 编辑会话序号保证
  同一时间最多一个请求，旧保存响应不应用到新会话；
- 400 保留草稿并显示“保存失败：请检查节点标题与正文。”与字段提示；409 显示
  “内容已被其他操作更新”并提供显式“载入最新版本”（确认后丢弃草稿）；404
  固定“故事设定集暂不可用，请稍后重试。”；其它固定“保存失败，请稍后重试。”；
- 切换历史版本 / 刷新 / 资源 404 自动退出编辑并清草稿；页面不使用
  `dangerouslySetInnerHTML`，title / body 始终按纯文本渲染；
- 测试新增 **14** 条纯单测；web **727**、全量 **1913**、workflow **868**；
  六段 E2E **227**；空库仍 24 / 33 / 35 / 101；无 migration；
  `format:check` / `lint` / `typecheck` / `build` / whitespace check 通过；
- 两项灵敏度：① 编辑门禁忽略版本恒 true → 2 条用例失败；② dirty 恒 false →
  2 条用例失败；恢复后 14/14；
- 未做：结构编辑（新增 / 删除 / 重排 / 改父 / 改 nodeType / metadata）、历史
  版本编辑、版本 diff、撤销 / 恢复、自动 revision、浏览器 E2E、API / service /
  DB、Coordinator / Runtime / ToolWorkflow、Entity / WorkSetting / Chapter /
  正文、RAG / 图谱、新 migration、推送远端。

**首次 Codex 本地复审不通过（2026-11-11）**

- 14 条纯策略用例与 web typecheck 通过，编辑门禁、7 字段草稿、dirty、
  request body、409 分类和旧响应 seq / session 隔离成立；
- 但保存请求在途时 title / body 输入仍可编辑，版本选择与刷新仍可操作；
- 若保存请求成功，页面会执行 `resetEditing()` 并重载 manifest / nodes，
  保存期间新输入的内容会被无提示丢弃；
- 发 `C1-B-D-C-F-REV-01`：保存中冻结所有 draft 与查看上下文变更入口，
  并在页面处理函数中做同步守卫；结构编辑 / E2E 暂缓。

**C1-B-D-C-F-REV-01 保存中编辑锁（2026-11-11，本地复审通过）**

- `isStoryBibleEditorLocked(saving)` 是唯一锁真值源；
  `canMutateStoryBibleDraft` 与 `canChangeStoryBibleViewContext` 只从该真值源
  派生，不按控件复制条件；
- 保存请求在途时冻结 title / body、版本选择、刷新、返回作品、退出登录与
  编辑 / 保存 / 取消入口；返回链接使用 click + `preventDefault`，不是只靠
  `aria-disabled`；
- `handleDraftChange` / `handleStartEdit` / `handleSave` /
  `handleCancelEdit` / `handleSelectVersion` / `handleRefresh` 以及返回 / 退出
  处理均用 `savingRef.current` 同步守卫；即使控件属性被绕过也不能改变草稿或
  查看上下文；
- 保存前保留 `submittedDraft` 快照；成功响应必须同时通过 save seq 与 edit
  session 校验后才应用。当前卡采用全局锁，不存在保存期间产生新草稿的合法路径；
- 18 条纯单测覆盖锁真值、动作白名单、旧 save session 与草稿引用比较；
  Codex 独立复跑 18/18 与 web typecheck 通过。全量 / E2E 报告为 web **731**、
  全量 **1917**、六段 E2E **227**；无 migration，空库 24 / 33 / 35 / 101 不变。

**C1-B-D-C-G 结构编辑草稿模型（2026-11-11，本地复审通过）**

- 新增 `apps/web/src/lib/novel-story-bible-structure.ts`，全部为纯函数：
  不 fetch、不读写 DOM、不生成 nodeId / versionNo / digest / expected version；
- 草稿继续只含 revision POST 允许的 7 字段（nodeType / nodeKey / parentKey /
  ordinal / title / body / metadata），数组顺序保持稳定，不依赖 Map 插入序；
  `nodeKey` 创建后不可改名，所有操作不改写输入数组或节点对象；
- **操作**：`add`（key trim 后 1..120 且唯一，parent 必须命中）、`delete`
  （有子节点拒绝，删除后无悬空 parent）、`move`（只在同一 parent 的兄弟间
  前移 / 后移，首尾为无操作，只把该父组 ordinal 连续规范化为 0..n-1）、
  `reparent`（禁止自身 / 后代 / 环，新父组追加到末尾，原组与新组都规范化）、
  `changeNodeType`（16 类白名单）、`updateMetadata`（JSON object、
  stable JSON ≤4096 bytes、递归敏感键族）；
- **统一校验**：节点数 1..1000、严格 7 字段、16 类 nodeType、key 唯一、
  parent 命中且无自指 / 环、ordinal 0..1,000,000 整数、title / body 按
  canonical text trim 后 1..200 / 1..20,000、metadata 与主动内容；
  错误结构固定 `{ code, nodeKey?, field? }`，不回显 title / body / metadata；
- **dirty**：结构 / 类型 / parent / ordinal / metadata / 文本任一变化都为真；
  按 nodeKey 对齐，仅数组乱序或 CRLF / 首尾空白差异不产生伪 dirty；
- **请求接线**：不新增 fetch 或请求体构造器；校验通过后仍由
  `buildStoryBibleRevisionRequest(expectedCurrentVersion, draft)` 发送完整节点集；
- 服务端 `story-bible-service.ts` 仍是最终门禁；web 侧逐字镜像长度、
  ordinal、敏感键族、stable JSON 与主动内容正则，不发明近似规则；
- 测试 `apps/web/test/novel-story-bible-structure.test.ts` **28** 条纯单测；
- **未做**：页面按钮 / 弹窗 / 拖拽 / 表单、结构编辑浏览器 E2E、历史版本结构
  编辑、版本 diff / 撤销 / 恢复、自动 revision、API / service / DB 改动、
  新 migration、Coordinator / Runtime、Entity / WorkSetting / Chapter / 正文。
- 后续结构 UI 卡只消费本 helper 的 `ok / errors` 结果：表单与拖拽必须先调用
  对应操作再校验；保存仍复用 F 的完整节点集、expected version、全局保存锁与
  409 策略，不在页面层另写一套树规则。
- Codex 独立复核 28 条定点测试、Story Bible helper 四文件 98 条回归、
  web typecheck / lint / format / production build，全部通过；页面代码未改动，
  无 migration。实现方全量 / E2E 报告为 web **759**、全量 **1945**、
  六段 E2E **227**。

**C1-B-D-C-H-A nodeType 与 metadata 编辑 UI（2026-11-11，本地实现待复审）**

- 新增 `apps/web/src/lib/novel-story-bible-structure-editor.ts`，全部为纯函数：
  16 类 nodeType 的固定展示顺序（label 复用只读 UI 同一套中文标签）、
  metadata object ↔ 缩进 JSON 文本、页面草稿更新、保存前复检与固定错误映射；
- **metadata 解析**：只接受单个 JSON object；空文本 / 纯空白显式失败，不静默
  当作 `{}`；数组、null、数字、字符串与 JSON 语法错误各自返回稳定错误码；
  解析成功后仍交给 G 的 `updateStoryBibleStructureNodeMetadata` 复核敏感键、
  4096 bytes 与主动内容；
- 页面不复制 G 的树、metadata 敏感键、4096 bytes 或主动内容规则；nodeType
  走 G 的 `changeStoryBibleStructureNodeType`，metadata 走 G 的 update；
- 页面只在**当前版本 + nodes ready** 的编辑态显示类型选择器与 metadata 编辑器；
  非法 metadata 文本保留作者输入、显示逐节点固定错误并禁用保存，保存前再跑
  一次 `validateStoryBibleMetadataTexts`；
- dirty 改用 `isStoryBibleStructureDraftDirty`：仅 JSON 空白差异不产生伪 dirty；
  取消确认与 `beforeunload` 复用同一 dirty；
- nodeType / metadata 两个 handler 复用 `savingRef.current` +
  `canRunStoryBibleEditorAction('draft-change')`，没有新增锁；保存仍提交
  `expectedCurrentVersion` + 完整 7 字段，成功重载 manifest / nodes，
  400 / 409 / 404 与编辑态退出策略不变；
- 测试 `apps/web/test/novel-story-bible-structure-editor.test.ts` **18** 条纯单测；
- 两项灵敏度：① 空 metadata 文本静默当 `{}` → 3 条用例失败；② 移除两个新
  handler 的保存锁守卫 → 页面静态断言失败；两处均已还原，18/18 恢复全绿；
- **未做**：新增 / 删除 / 同级移动 / 改父 / 拖拽、结构编辑浏览器 E2E、
  撤销 / 恢复 / diff、自动 revision、API / service / DB 改动、新 migration、
  Coordinator / Runtime、Entity / WorkSetting / Chapter / 正文。
- H-B 边界：新增 / 删除 / 同级移动 / 改父与拖拽留给 `C1-B-D-C-H-B`，浏览器结构
  编辑 E2E 留给独立卡。

**C1-B-D-C-H-A 首次 Codex 复审不通过（2026-11-11）**

- 18 条 helper 测试与 web typecheck / lint / format 通过；nodeType 选项、
  metadata JSON object 解析、固定错误映射和 F 保存锁主路径成立；
- 页面 dirty 仍只取 `isStoryBibleStructureDraftDirty(draft, nodes)`。把原本合法
  metadata 改成空文本 / 语法错误 / G 拒绝内容时，`metadataTexts` 与
  `metadataErrors` 更新，但 `draft` 仍是上一次成功解析的旧对象，因此 dirty
  可能为 false；取消不确认、`beforeunload` 不启用，作者输入可被无提示丢弃；
- metadata 文本集合使用普通 `Record<string, string>`。nodeKey 允许
  `__proto__` / `constructor` / `toString` / `hasOwnProperty` 等合法值，普通
  对象会读取原型、写入失败或让 `Object.hasOwn` 复检静默跳过；
- `validateStoryBibleMetadataTexts` 对 text map 缺项直接 `continue`，没有稳定
  错误，放大上述状态不同步问题；
- 发 `C1-B-D-C-H-A-REV-01`：新增 merged dirty
  `structureDirty || metadataErrors.length > 0`，使非法输入参与取消 / 离页
  确认；metadata 文本集合改为 `ReadonlyMap<string, string>`，缺失节点返回
  `METADATA_TEXT_MISSING`。不进入 H-B。

**C1-B-D-C-H-A-REV-01 本地实现（2026-11-11，待复审）**

- 新增纯 helper `isStoryBibleStructureEditorDirty(structureDirty, metadataErrors)`：
  结构 semantic dirty 或任一 metadata 文本错误即 dirty；页面取消确认、
  `beforeunload`、保存按钮统一使用该 merged dirty，非法 metadata 输入不再被
  无提示丢弃；
- metadata 文本集合由普通 `Record` 改为 `ReadonlyMap<string, string>`：
  `buildStoryBibleMetadataTexts` 返回 `Map`，页面更新用 `new Map(previous)` +
  `set`，读取用 `get`，`validateStoryBibleMetadataTexts` 接收 `ReadonlyMap`；
  `__proto__` / `constructor` / `toString` / `hasOwnProperty` 等 nodeKey 均可
  安全 build、更新与复检；
- map 缺少 draft 节点时返回稳定 `METADATA_TEXT_MISSING`（固定文案），不再
  `continue` 静默跳过；
- 仅 JSON 空白变化且对象相同、无错误时 merged dirty 仍为 false；
- 测试新增 5 条（合计 **23** 条纯单测）：Map 初始态、四个原型同名 key、
  空文本 / 语法错误 / G 拒绝的 merged dirty、空白变化不 dirty、map 缺项报错；
- 回归：web **782**（777 + 5）、全量 **1968**、六段 E2E **227**、空库
  24 / 33 / 35 / 101；`typecheck` / `lint` / `format:check` / `build` /
  whitespace check 通过；无 migration；
- 灵敏度：① merged dirty 忽略 `metadataErrors` → 2 条 merged dirty 用例失败；
  ② 删除 `METADATA_TEXT_MISSING` → map 缺项用例失败；两处均已还原，23/23 全绿；
- **未做**：浏览器结构编辑 E2E、版本 diff、撤销 / 恢复、H-B 增删 / 移动 /
  改父、API / service / DB 改动、新 migration。

**C1-B-D-C-H-A-REV-01 首次 Codex 复审不通过（2026-11-11）**

- `ReadonlyMap`、原型同名 nodeKey、`METADATA_TEXT_MISSING` 与 merged dirty
  均正确；23 条 helper 测试、web typecheck / lint / format 通过；
- 但保存按钮当前只判断 `!draftDirty || editLocked`。非法 metadata 文本会让
  merged dirty 为 true，按钮由此重新可点击；`handleSave` 虽会复检并阻止请求，
  仍违反 H-A “非法文本禁用保存”的验收；
- dirty 与 submit 是两个概念：dirty 决定取消 / 离页 / 草稿变更提示，submit
  gate 还必须要求 `metadataErrors.length === 0`；
- 发 `C1-B-D-C-H-A-REV-02`：新增
  `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)`，
  页面保存按钮只消费该 helper，并补 clean / dirty / metadata error / saving
  四种准入测试；不进入 H-B。

**C1-B-D-C-H-A-REV-02 本地复审通过（2026-11-11）**

- 新增纯 helper `canSubmitStoryBibleStructureEditor(draftDirty, editLocked,
  metadataErrors)`，语义固定为 `dirty && !locked && metadataErrors.length === 0`；
- 页面保存按钮只消费该 helper：
  `disabled={!canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)}`；
  `handleSave` 仍保留保存前 metadata 复检，作为第二道防线；
- 取消确认与 `beforeunload` 继续使用 merged dirty；非法 metadata 文本仍保留
  作者输入并参与离页提示，但保存按钮禁用；
- Map、`METADATA_TEXT_MISSING`、fixed messages、保存请求与服务端 G 规则均未改；
- 测试新增 4 条（合计 **27** 条）：clean 不可提交、dirty 且无错误未锁可提交、
  dirty + 空文本 / 语法错误 / G 拒绝不可提交、`editLocked` 不可提交；
- 回归：web **786**（782 + 4）、全量 **1972**、六段 E2E **227**、空库
  24 / 33 / 35 / 101；`typecheck` / `lint` / `format:check` / `build` /
  whitespace check 通过；无 migration；
- 灵敏度：① helper 删除 `metadataErrors.length === 0` → metadata 错误门禁用例
  失败；② 保存按钮恢复 `!draftDirty || editLocked` → 页面静态断言失败；两处
  均已还原，27/27 全绿；
- Codex 独立复核 27 条结构编辑器测试、三文件 73 条回归、web typecheck /
  lint / format / production build 与 whitespace check，全部通过；页面保存按钮
  只消费 submit gate，非法 metadata 保持禁用。实现方全量 / E2E 报告为
  web **786**、全量 **1972**、六段 E2E **227**；
- **未做**：浏览器结构编辑 E2E、版本 diff、撤销 / 恢复、H-B 增删 / 移动 /
  改父、API / service / DB 改动、新 migration。

**C1-B-D-C-H-B-A 新增与删除节点 UI（首次 Codex 复审不通过）**

- 边界：F 负责 title / body 与保存锁，G 负责 7 字段草稿、树 / key / ordinal /
  metadata 语义校验，H-A 负责 nodeType / metadata 文本与 submit gate；H-B-A
  只在 H-A 之上加「当前版本编辑态」的新增表单与叶节点删除，**不复制 G 规则**；
- 新增纯 helper（`apps/web/src/lib/novel-story-bible-structure-editor.ts`）：
  - `nextStoryBibleSiblingOrdinal(draft, parentKey)`：只扫描同一 parent 组，
    取最大 ordinal + 1（空组 0），不依赖数组顺序；超过 G 的
    `STORY_BIBLE_STRUCTURE_LIMITS.ordinal` 返回固定 `ORDINAL_EXHAUSTED`；
  - `createStoryBibleNodeInput(form, ordinal)`：生成完整 7 字段，metadata 固定
    `{}`，其余字段原样，最终仍交给 G 的 `addStoryBibleStructureNode`；
  - `addStoryBibleStructureNodeWithMeta` / `deleteStoryBibleStructureNodeWithMeta`：
    单次返回新草稿与新 metadata Map；失败返回原引用。删除时至少保留一个节点
    （固定 `DRAFT_LAST_NODE`），有子节点由 G 返回 `NODE_HAS_CHILDREN`，
    `NODE_HAS_CHILDREN` 文案改为固定「请先处理子节点后再删除。」；
- 页面接线（`app/works/[id]/story-bible/page.tsx`）：
  - 编辑态新增表单：nodeType / nodeKey / parentKey（根或草稿内节点）/ title /
    body；成功后清空表单、草稿追加、metadata Map `set(新 key, '{}')`，立即 dirty；
    失败保留表单，只显示固定错误；
  - 每个节点在编辑态显示删除按钮；删除成功后同步过滤该 nodeKey 的 metadata /
    文本错误，若新增表单当前父节点被删则回落到根；
  - 编辑态列表改为按草稿渲染（新增立即出现、删除立即消失），只读态仍用服务端
    `nodes` 顺序；`nodeId` 缺失的草稿行用 `draft:<nodeKey>` 作为 React key；
  - 新增 / 删除 handler 复用 `savingRef.current` 与
    `canRunStoryBibleEditorAction('draft-change')`；表单、删除按钮、类型 /
    metadata / 文本输入全部受 `canMutateStoryBibleDraft(saving)` 同一把锁；
  - 保存按钮继续只消费 `canSubmitStoryBibleStructureEditor`，保存请求仍是
    `expectedCurrentVersion + 完整 7 字段 nodes`；不写 URL / localStorage / 日志；
- 测试：结构编辑器新增 14 条（合计 **41** 条）：ordinal 四例、新增五例、
  删除三例、原型同名 key 增删同步、错误文案不回显；
- 回归：web **800**（786 + 14）、全量 **1986**、六段 E2E **227**、空库
  24 / 33 / 35 / 101；`typecheck` / `lint` / `format:check` / `build` /
  whitespace check 通过；无 migration；
- 灵敏度：① 移除「至少保留一个节点」门禁 → 2 条删除用例失败；
  ② 新增节点不写入 metadata Map → 2 条用例失败；两处均已还原，41/41 全绿；
- **未做**：同级前移 / 后移 / 拖拽、改父、历史版本结构编辑、浏览器结构编辑
  E2E、API / service / DB 改动、新 migration、版本 diff、撤销 / 恢复。

**C1-B-D-C-H-B-A 首次 Codex 复审不通过（2026-11-12）**

- 41 条结构编辑器测试、web typecheck / lint / format / production build
  通过；新增 ordinal / 表单、叶节点删除、`DRAFT_LAST_NODE`、Map 同步与原型
  同名 key 均成立；
- 但 `newNodeForm` 只填写、尚未点击“新增节点”时，草稿 semantic dirty 仍为
  false，页面取消确认与 `beforeunload` 只消费 `draftDirty`，会无提示丢失
  未提交表单内容；
- 发 `C1-B-D-C-H-B-A-REV-01`：新增
  `isStoryBibleNewNodeFormDirty`，页面使用
  `leaveDirty = draftDirty || newNodeFormDirty` 仅保护取消 / 离页；保存按钮
  继续只消费 submit gate，单独的表单输入不能启用保存。不进入 H-B-B。

**C1-B-D-C-H-B-A-REV-01 新增表单离页保护（2026-11-12，本地复审通过）**

- 复审失败原因：`newNodeForm` 是独立作者输入，未点「新增节点」前草稿不变，
  `draftDirty` 为 false；取消确认与 `beforeunload` 只消费 `draftDirty`，
  导致填了一半的新增表单可被无提示清空；
- 新增纯 helper（`novel-story-bible-structure-editor.ts`）：
  - `STORY_BIBLE_EMPTY_NEW_NODE_FORM`：`concept / '' / null / '' / ''` 基线，
    页面与测试共用同一常量，避免两份基线漂移；
  - `isStoryBibleNewNodeFormDirty(form)`：逐字段精确比较，任一变化即 true，
    纯空白 key / title / body 仍算作者输入；不 fetch、不碰 DOM、不回显文本；
- 页面接线（`page.tsx`）：
  - `newNodeFormDirty = editing && isStoryBibleNewNodeFormDirty(newNodeForm)`；
  - `leaveDirty = draftDirty || newNodeFormDirty`；
  - 取消确认 `if (leaveDirty && !window.confirm(...))`、`beforeunload` 的
    早退与依赖数组都改用 `leaveDirty`；
  - 保存按钮继续只消费
    `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)`；
    只有表单内容时不开启保存，避免提交尚未加入草稿的输入；
  - 新增成功后表单复位为基线，草稿 dirty 继续提供保护；`resetEditing` 仍清空
    表单，但必须先过 `leaveDirty` 确认门禁；
- 测试：结构编辑器新增 7 条（合计 **48** 条）：baseline 不 dirty、五字段逐项
  dirty、改值还原回 baseline、纯空白 dirty、表单 dirty 时 leaveDirty=true 且
  submit gate=false、草稿 dirty 时 leaveDirty=true、两者 clean 时 false；
- 回归：web **807**（800 + 7）→ 全量 **1993**、六段 E2E **227**、空库
  24 / 33 / 35 / 101；`typecheck` / `lint` / `format:check` / `build` /
  whitespace check 通过；无 migration、未使用 `dangerouslySetInnerHTML`；
- 灵敏度：① `isStoryBibleNewNodeFormDirty` 恒 false → 4 条 dirty 用例失败；
  ② 取消 / `beforeunload` 退回只看 `draftDirty` → 页面静态断言 FAIL；
  两处均已还原，48/48 全绿；
- **未做**：同级移动 / 改父 / 拖拽、浏览器结构编辑 E2E、历史版本结构编辑、
  API / service / DB / migration、保存请求或服务端契约、Coordinator /
  Runtime / ToolWorkflow、Entity / WorkSetting / Chapter、RAG / 图谱。
- Codex 独立复核 48 条结构编辑器测试、web typecheck / lint / format /
  production build 与 whitespace check 通过；表单 dirty 只参与
  `leaveDirty`，保存按钮继续使用 submit gate。

**C1-B-D-C-H-B-B-A 同级前移 / 后移（2026-11-12，本地复审通过）**

- 边界：F 负责保存锁，G 的 `moveStoryBibleStructureNode` 独占兄弟排序与边界
  语义——首尾无操作返回原草稿引用，移动只规范化目标父组 ordinal；H-B-B-A 只在
  `novel-story-bible-structure-editor.ts` 加薄适配器，**不复制 sibling 规则**；
- 新增纯 helper：
  - `canMoveStoryBibleNodeInDirection(draft, nodeKey, direction)`：直接调用 G，
    仅当 `ok && 新草稿引用 !== 原草稿` 时为 true；不存在与边界都 false；
  - `moveStoryBibleNodeWithDirection(draft, nodeKey, direction)`：成功返回 G 的
    草稿（边界时原引用），失败返回原草稿与固定 `NODE_NOT_FOUND`；
- 页面接线（`page.tsx`）：
  - 编辑态每个节点显示「上移」「下移」，`disabled` 同时受
    `canMutateStoryBibleDraft(saving)` 与边界判断约束；
  - handler 复用 `savingRef.current` 与
    `canRunStoryBibleEditorAction('draft-change')`，成功后只 `setDraft`，
    metadata Map 保持原引用并立即 dirty；失败只显示固定文案；
  - 移动不改 title / body / type / parent / metadata；数组顺序不变，列表位置
    不动，仅「排序」列变化；保存仍是
    `expectedCurrentVersion + 完整 7 字段 nodes`，保存按钮继续只消费
    `canSubmitStoryBibleStructureEditor`；无 drag / drop；
- 测试：结构编辑器新增 9 条（合计 **57** 条）：中间上移 / 下移、首尾无操作、
  跨父组边界、dirty、`NODE_NOT_FOUND`、字段 / metadata 不变、原型同名 key；
- 回归：web **816**（807 + 9）→ 全量 **2002**、六段 E2E **227**、空库
  24 / 33 / 35 / 101；`typecheck` / `lint` / `format:check` / `build` /
  whitespace check 通过；无 migration、未使用 `dangerouslySetInnerHTML`；
- 灵敏度：① 边界判断改成数组相邻（跨兄弟组）→ 2 条跨组 / 原型用例失败；
  ② 移动 handler 去掉保存锁 → 页面静态断言 FAIL；两处均已还原，57/57 全绿；
- **未做**：改父、拖拽、历史版本结构编辑、浏览器结构编辑 E2E、API / service /
  DB / migration、版本 diff、撤销 / 恢复、自动 revision、Coordinator / Runtime /
  ToolWorkflow、Entity / WorkSetting / Chapter、RAG / 图谱。
- Codex 独立复核 57 条结构编辑器测试、web typecheck / lint / format /
  production build 与 whitespace check 通过；移动只改兄弟组 ordinal。

**C1-B-D-C-H-B-B-B 改父（2026-11-12，本地复审通过）**

- 边界：G 的 `reparentStoryBibleStructureNode` 独占自身 / 后代 / 既有环 / 父
  存在 / ordinal 规范化语义；H-B-B-B 只在
  `novel-story-bible-structure-editor.ts` 加薄适配器 `reparentStoryBibleNode`，
  **不复制环与后代规则**；
- helper 契约：
  - 成功返回 G 的新草稿；同父（G 返回原引用）直接透传；
  - 失败返回原草稿与固定 `PARENT_KEY` / `PARENT_IS_SELF` /
    `PARENT_WOULD_CYCLE` 文案；
  - 不接收、不修改 metadata Map；
- 页面接线（`page.tsx`）：
  - 编辑态「父节点」由纯文本改为选择器：「（根节点）」+ 草稿内其它节点
    （仅过滤自身）；后代 / 环节点仍可选，由 G 拒绝并显示固定错误，
    展示过滤不吞错误、不依赖 disabled；
  - handler 复用 `savingRef.current` 与
    `canRunStoryBibleEditorAction('draft-change')`，选择器受
    `canMutateStoryBibleDraft(saving)` 禁用；
  - 成功后只 `setDraft`（立即 dirty，metadata Map 原引用）；数组顺序、
    title / body / type / metadata 不变；失败保留原草稿；
  - 保存仍提交 `expectedCurrentVersion + 完整 7 字段 nodes`，保存按钮继续
    只消费 `canSubmitStoryBibleStructureEditor`；无拖拽依赖；
- 测试：结构编辑器新增 11 条（合计 **68** 条）：新父 / 根、同父原引用、
  自身、后代、既有环、不存在父、双组 ordinal、字段 / metadata 不变、dirty、
  原型同名 key；
- 回归：web **827**（816 + 11）→ 全量 **2013**、六段 E2E **227**、空库
  24 / 33 / 35 / 101；`typecheck` / `lint` / `format:check` / `build` /
  whitespace check 通过；无 migration、未使用 `dangerouslySetInnerHTML`；
- 灵敏度：① helper 绕过 G 的自身 / 后代 / 环 / 父存在判断 → 6 条用例失败；
  ② 改父 handler 去掉保存锁 → 页面静态断言 FAIL；两处均已还原，68/68 全绿；
- **未做**：拖拽 / 拖放、历史版本结构编辑、浏览器结构编辑 E2E、API /
  service / DB / migration、版本 diff、撤销 / 恢复、自动 revision、
  Coordinator / Runtime / ToolWorkflow、Entity / WorkSetting / Chapter、
  RAG / 图谱。
- Codex 独立复核 68 条结构编辑器测试、web typecheck / lint / format /
  production build 与 whitespace check 通过；改父完全复用 G reparent。

**C1-B-D-C-H-B-B-C-A 同级拖拽重排（2026-11-12，本地复审通过）**

- 边界：只允许同一 `parentKey` 兄弟组内 native drag 重排；G 的
  `moveStoryBibleStructureNode` 独占 ordinal 交换与边界语义，H-B-B-C-A 不重写
  任何 sibling 排序规则；
- helper 契约（`novel-story-bible-structure-editor.ts`）：
  - `canDropStoryBibleNode(draft, sourceKey, targetKey)`：源 / 目标都存在、
    属同一父组且不是同一节点时才为 true，只用于拖拽手势与可放置提示；
  - `moveStoryBibleNodeToSiblingIndex(draft, sourceKey, targetKey)`：按 G 维护的
    `ordinal` 排序计算源 / 目标兄弟索引差，再逐步调用
    `moveStoryBibleStructureNode` 前移 / 后移；不按数组下标直接重排，
    不依赖数组相邻；
  - 同节点拖放返回 `ok=true` 与原草稿引用；跨父组返回原草稿与固定
    `MOVE_CROSS_GROUP`（“只能在同级节点间拖拽。”）；源 / 目标不存在返回
    `NODE_NOT_FOUND`；
- 页面接线（`page.tsx`）：
  - 编辑态每个节点显示拖拽把手，`draggable` 受
    `canMutateStoryBibleDraft(saving)` 控制；
  - `onDragOver` / `onDragLeave` / `onDrop` 只做手势、悬停 outline 与提示；
    `handleDragStartNode` / `handleDropNode` 复用 `savingRef.current` 与
    `canRunStoryBibleEditorAction('draft-change')`，拖拽中与保存中不产生并发移动；
  - 跨父组释放只 `setDragNodeErrors` 固定文案，草稿与 metadata Map 不变；
    成功后 `setDraft` 立即 dirty，`parentKey` / title / body / type / metadata 不变；
  - 保存仍提交 `expectedCurrentVersion + 完整 7 字段 nodes`，保存按钮继续只消费
    `canSubmitStoryBibleStructureEditor`；
- 测试：结构编辑器新增 11 条（合计 **79** 条）：中间拖前 / 拖后、拖到首 / 尾、
  同节点无操作、跨父组拒绝、源 / 目标不存在、其它组 ordinal 不变、字段 /
  metadata Map 不变、dirty、原型同名 key、错误不含原文；
- 回归：web **838**（827 + 11）→ 全量 **2024**、六段 E2E **227**、空库
  24 / 33 / 35 / 101；`typecheck` / `lint` / `format:check` / `build` /
  whitespace check 通过；无 migration、未使用 `dangerouslySetInnerHTML`；
- 灵敏度：① 去掉 parent 组一致检查 → 2 条跨组 / 原文用例失败；
  ② helper 用数组 splice 直接重排、绕过 G 的 `ordinal` → 6 条用例失败；
  两处均已还原，79/79 全绿；
- **未做**：跨父拖拽、触摸手势、历史版本结构编辑、浏览器结构编辑 E2E、
  API / service / DB / migration、版本 diff、撤销 / 恢复、自动 revision、
  Coordinator / Runtime / ToolWorkflow、Entity / WorkSetting / Chapter、
  RAG / 图谱。
- Codex 独立复核 79 条结构编辑器测试、web typecheck / lint / format /
  production build 与 whitespace check 通过；拖拽只通过 G move 调整 ordinal。

**C1-B-D-C-H-C-A Story Bible 结构编辑 E2E（REV-01 本地复审通过）**

- 新增独立浏览器闭环 `apps/web/e2e/novel-story-bible-structure.spec.ts`，标签
  `@story-bible-structure`，作为第七段（A–F 之后、Worker 停止）运行：
  1. 当前版本编辑 title / body / nodeType / metadata 并保存；
  2. 新增根节点与子节点出现在草稿；
  3. 删除叶节点成功，有子节点 / 最后一个节点被拒绝；
  4. 同级上移 / 下移与边界按钮禁用；
  5. 改父成功，环 / 后代拒绝显示固定文案；
  6. 同 parent 拖拽改 ordinal 且 metadata 不变；
  7. 跨 parent 拖拽只显示固定错误且草稿不变；
  8. metadata 非法 JSON 禁用保存，取消确认可拒绝 / 接受；
  9. 只填新增表单时取消确认，且 `beforeunload` 被取消；
  10. 保存后版本递增（v2 → v3）并重新读取与草稿一致；
  11. 历史版本只读，不出现编辑 / 新增 / 拖拽 / 移动 / 父选择器；
  12. XSS fixture 只按纯文本显示，`window.__xss` 未赋值；
  13. 390×844 下拖拽 / 上下移动 / 父选择器不横向撑破。
- 夹具 `apps/web/e2e/story-bible-fixture.ts`：
  - 复用 `admin-flow` 已创建并改密的共享作者，不新增账号，避免管理员名额上限；
  - 作品走正式 `POST /api/works`；七类 approved 链 → `bindNovelRunToWorkCore`
    → `projectStoryBibleV1` 全部调用 `@novel/workflow` 正式服务，并在夹具内
    抢锁持有种子 run；
  - 投影后在同一事务内为 v1 追加 XSS 节点、写入固定 5 节点 v2 并推进
    `current_version`，满足 `current_version = MAX(version_no)` 延迟约束；
  - 只 INSERT，不 UPDATE / DELETE 投影节点；不写正文 / Entity / WorkSetting。
- 请求隔离与安全边界：spec 只经页面与 `page.request` 访问同源 API，带
  `origin` 头；口令只走 Playwright 登录表单，不写 URL / storage / 日志；
  `.e2e-*` 清理在 Playwright 真实退出后执行；截图基线如需变化在结束后还原。
- 回归：既有六段 **227** 保持通过，新增段 **13** → 合计 **240**；web 单测
  **838** / 全量 **2024** 不变；空库 24 / 33 / 35 / 101；无 migration。
- 灵敏度：① 去掉 `moveStoryBibleNodeToSiblingIndex` 的 parent 组一致检查 →
  跨组拖拽用例失败 1 条；② `canSubmitStoryBibleStructureEditor` 忽略 metadata
  错误 → metadata 非法 JSON 用例失败 1 条；均还原后 13/13。
- **未做**：跨父拖拽、触摸手势、历史版本结构编辑、版本 diff、撤销 / 恢复、
  自动 revision、API / service / DB / migration、正式设定写回、
  Coordinator / Runtime / ToolWorkflow、RAG / 图谱、推送远端。

**C1-B-D-C-H-C-A-REV-01 结构持久化 E2E（2026-11-12，本地复审通过）**

- 新增第 **10** 条用例「结构变更保存后持久化到 v4」：从 v3 进入编辑，新增
  `persist_root` / `persist_child`、`char_a` 下移（ordinal 0→1）、删除叶
  `char_b`、`plot_child` 改父到 `persist_root`，保存后用页面重新读取 v4 并逐项
  断言：
  - 新增根 / 子存在，子节点父为 `persist_root`，标题 / 正文一致；
  - 被删的 `char_b` 不存在；
  - `char_a` 排序为 1；
  - `plot_child` 父节点为 `persist_root`；
  - `char_a` 的 title / body / nodeType / metadata 保持；
  - 历史 **v3** 仍含 `char_b`、无 `persist_root`、`plot_child` 父仍为 `plot_root`。
- 只读断言用 Key 单元格精确匹配（父节点值会出现同名字符串，不能用 `hasText`）。
- dialog 硬断言：`expectNextDialog` 先 `waitForEvent('dialog')` 再触发动作，且
  不 `await action()`（confirm 阻塞时 click 不 resolve，先等 action 会死锁）；
  dialog 未出现即超时失败，文案必须等于「有未保存的修改，确定放弃？」；
  dismiss 后断言仍在编辑态且输入保持，第二次 accept 才退出；metadata 非法 JSON
  与仅填新增表单两条路径都改用该 helper，不再保留只注册 listener 的旧断言。
- 版本引用：持久化用例把当前版本推进到 **v4**，后续重新读取 / 历史只读 /
  XSS / 390×844 用例全部改用 v4（v4 节点数为 6），历史用例仍选 v1 / v3。
- 回归：既有六段 **227** 保持通过，`@story-bible-structure` **14** 条
  → 合计 **241**；web 单测 838 / 全量 2024 不变；空库 24 / 33 / 35 / 101；
  无 migration。
- 灵敏度：① 保存时丢弃 `persist_*` 新增节点 → 持久化用例失败 1 条；
  ② 取消跳过 `window.confirm` → 取消确认用例失败 1 条（`waitForEvent` 超时）；
  均还原后 14/14。
- **未做**：跨父拖拽、触摸手势、页面 / helper / API / service / DB 变更、
  正式 Entity / WorkSetting / Chapter / 正文、推送远端。
- Codex 独立复核 14 条 `@story-bible-structure` spec 列表、typecheck / lint /
  format 与现有七段真实 E2E 日志：A 160 + B 10 + C 12 + D 14 + E 14 + F 17 +
  G 14 = **241**，各段及总脚本 exit 0；结构 v3→v4 持久化和严格 dialog 均成立。

**C1-B-D-D-A Work 绑定与 Story Bible 投影编排（本地复审通过）**

- 新增 `initializeStoryBibleForRun(db, { authorId, runId, workId })`：只串联现有
  `bindNovelRunToWorkCore` → `projectStoryBibleV1`，不复制底层锁序、数据库约束、
  approved 校验或 digest 规则；
- 返回 6 字段白名单：`bindingId` / `bindingDeduplicated` / `storyBibleId` /
  `versionNo` / `versionDeduplicated` / `nodeCount`；不返回 prompt / provider /
  model / raw response / lease / stateSummary / 正文；
- 首次调用两个 deduplicated 均为 false；同 run + 同一 Work 重试时
  `bindingDeduplicated=true`，同内容投影 `versionDeduplicated=true`；
- 失败边界：两个底层服务各自管理事务，binding 先提交、投影后提交。投影失败时
  binding 保留（append-only），Story Bible 三表整体回滚，错误原样传播，不返回
  半成功 DTO，也不通过删除 binding 伪装回滚；修复依赖后可用同一 binding retry；
- 错误码沿用底层：run / Work 不存在或跨作者 404，run 未完成 / 缺 approved
  Chapter Outline / 改绑 / Work 复用 409，投影依赖非法 409；不新增重叠错误码；
- 不新增 migration / HTTP / UI；不创建 Work、不写 `novel_artifacts.work_id`、
  正式 Entity / WorkSetting / Chapter / 正文；
- 测试：`packages/workflow/test/novel-binding-projection-service.test.ts`（14 条
  真实 PostgreSQL，含首次 / DTO 白名单 / 双 dedup / binding 复用 / 404 / 409 /
  依赖损坏保留 binding / 修复后 retry / 零副作用）。
- Codex 独立复核编排只调用正式底层服务、DTO 白名单、失败传播与 retry 语义；
  workflow 882 / 全量 2038、七段 E2E 241、空库 24 / 33 / 35 / 101、
  typecheck / lint / format / build 均 exit 0。

**C1-B-D-D-B Work 绑定与 Story Bible 初始化 API（本地复审通过）**

- 新增 `POST /api/novel-runs/:runId/bind-work`，请求体严格只接受 `{workId}`，
  作者身份只取 Author Session；`authorId` / `artifactType` / provider / model
  等字段一律 400；
- 顺序：可信 Origin → 作者会话 → runId UUID 形态 → JSON 请求体 → 顶层白名单 →
  workId UUID 形态 → `initializeStoryBibleForRun`；路径与请求体 UUID 形态错误在
  路由层统一 **400**，不下降到服务层 404；
- 响应只回 6 字段 DTO：首次 binding + 首次 version **201**；binding 已存在或
  投影同 digest **200**；dedup 信息在 body 显式返回，不藏在 header；
  `Cache-Control: no-store`；
- 错误映射：未登录 401；管理员 / 非作者 403；不可信 / 缺 Origin 403；畸形
  runId / workId / body **400**；run / Work 不存在或跨作者统一 **404**；
  run 未完成 / 缺 approved chapter_outline / 改绑 / Work 复用 / projection
  dependency invalid 稳定 **409**；任何失败不返回部分 DTO，也不回显 Prisma、
  prompt 或正文；
- 不新增 migration / UI / client / E2E，不创建 Work、不写正式 Entity /
  WorkSetting / Chapter / 正文；
- 测试：`apps/web/test/novel-bind-work-api.test.ts`（14 条 route handler，含
  201 / 200 / binding 复用 / 401 / 403 / Origin / 400 形态 / 统一 404 / 409 /
  依赖损坏保留 binding / 失败零半成品 / 敏感字段白名单）。
- Codex 独立重跑 14 条 route handler、全量 **2052**、七段 E2E **241**、空库
  **24 / 33 / 35 / 101**，format / lint / typecheck / build / whitespace check
  全部 exit 0；未发现实现缺陷。把“任一 dedup → 200”临时改为“双 dedup → 200”
  后，binding 复用与依赖修复重试 2 条用例真实失败，恢复后 14/14。

**C1-B-D-D-C 绑定初始化严格客户端（本地复审通过）**

- `apps/web/src/lib/api.ts` 新增并导出 `NovelRunWorkInitializationResult`、
  `parseNovelRunWorkInitializationResult`、`initializeNovelRunWork`；
- `initializeNovelRunWork` 只 POST `/api/novel-runs/:runId/bind-work`，同源
  Cookie，body 恰好 `{ workId }`，不发送 `authorId` / `runId` / `artifactType` /
  provider / model / prompt；可选 `AbortSignal` 原样透传；
- 请求前本地校验：runId / workId 必须是 UUID，缺失、非字符串、畸形一律
  `ApiError('VALIDATION_FAILED', 400)`，不调用 `fetch`；
- 响应严格 parser：恰好 6 字段（`bindingId` / `bindingDeduplicated` /
  `storyBibleId` / `versionNo` / `versionDeduplicated` / `nodeCount`），未知 /
  缺失 / 数组 / null / 非 object 全拒绝；两个 ID 必须 UUID，两个 dedup 必须
  boolean，`versionNo` 必须整数 1，`nodeCount` 必须正整数；只返回白名单字段；
- 成功只接受 HTTP **200 / 201**，其余 2xx 不按成功解析；任何畸形成功响应收敛
  为 `ApiError('INTERNAL_ERROR', status)`，不回显正文、prompt、provider 或
  Prisma 信息；
- 错误映射：`VALIDATION_FAILED` / `UNAUTHENTICATED` / `FORBIDDEN` /
  `NOVEL_RUN_NOT_FOUND` / `WORK_NOT_FOUND` / `NOVEL_RUN_NOT_COMPLETED` /
  `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED` / `NOVEL_RUN_ALREADY_BOUND` /
  `WORK_ALREADY_BOUND` / `NOVEL_RUN_WORK_BINDING_CONFLICT` /
  `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID` 等稳定码原样保留，未知错误码收敛
  `INTERNAL_ERROR`；
- 不新增 UI / 页面 / 浏览器 E2E，不改 HTTP API / workflow 服务 / DB /
  migration，不写正式 Entity / WorkSetting / Chapter / 正文；
- 测试：`apps/web/test/novel-bind-work-client.test.ts`（16 条，覆盖 201 / 200、
  请求构造、signal、本地 400 零请求、401 / 403 / 404 / 409 稳定码、畸形响应、
  非 200/201 的 2xx 与正文不回显）。
- Codex 独立重跑 16 条定点、全量 **2068**、七段 E2E **241**、空库
  **24 / 33 / 35 / 101**，format / lint / typecheck / build / whitespace check
  全部 exit 0；未发现实现缺陷。灵敏度：忽略未知字段 → 2 条失败；只接受 201 →
  幂等 200 1 条失败；恢复后 16/16。

**C1-B-D-D-D-A 绑定状态只读 API（本地复审通过）**

- 新增 `GET /api/novel-runs/:runId/binding`（`apps/web/app/api/novel-runs/[runId]/binding/route.ts`），
  只读 `readWorkBindingByRun`，身份只取作者会话；
- 成功 200 只返回 6 字段：`bindingId` / `runId` / `workId` /
  `chapterOutlineArtifactId` / `chapterOutlineRevisionNo` / `boundAt`；
  `boundAt` 统一 `toISOString()`，不返回 `authorId` / `deduplicated` / prompt /
  provider / model / 租约 / stateSummary / 候选内容 / 正文或数据库细节；
- 权限与 404：未登录 401、管理员 403；run 不存在、无 binding、跨作者、
  畸形 runId 一律 404 `NOVEL_RUN_WORK_BINDING_NOT_FOUND`（畸形在路由层归一，
  不下降到 400 / 500），错误体只有 `error`；
- 只读零写入：不写 audit / 日志 / Story Bible / Entity / WorkSetting / Chapter；
  `authJson` 统一带 `Cache-Control: no-store`；不要求 Origin 拦截、不接受
  query / body 参数；
- 不改 workflow 服务、DB / migration，不新增 client / UI / 浏览器 E2E；
- 测试：`apps/web/test/novel-binding-read-api.test.ts`（10 条，覆盖 6 字段与库
  一致、敏感字段不出现、401 / 403、随机 / 畸形 / 跨作者 / 无 binding 统一 404、
  读取前后计数与状态不变、成功与 404 的 no-store）。
- Codex 独立重跑 10 条定点、全量 **2078**、七段 E2E **241**、空库
  **24 / 33 / 35 / 101**，format / lint / typecheck / build / whitespace check
  全部 exit 0；未发现实现缺陷。灵敏度：移除 author 过滤 → 跨作者 1 条失败；
  响应注入 `authorId` → DTO 白名单 2 条失败；恢复后 10/10。

**C1-B-D-D-D-B 绑定状态严格客户端（本地复审通过）**

- `apps/web/src/lib/api.ts` 新增并导出 `NovelRunWorkBinding`、
  `parseNovelRunWorkBinding`、`fetchNovelRunWorkBinding`；
- `fetchNovelRunWorkBinding` 只 GET `/api/novel-runs/:runId/binding`，同源
  Cookie、`Accept: application/json`、`cache: no-store`，不带 body / query /
  content-type，可选 `AbortSignal` 原样透传；
- 请求前本地校验：runId 必须是 UUID，缺失、非字符串、畸形一律
  `ApiError('VALIDATION_FAILED', 400)`，不调用 `fetch`；
- 响应严格 parser：恰好 6 字段（`bindingId` / `runId` / `workId` /
  `chapterOutlineArtifactId` / `chapterOutlineRevisionNo` / `boundAt`）；
  四个 id 必须 UUID，revision 必须正整数，`boundAt` 必须可解析时间戳字符串；
  未知 / 缺失 / 数组 / null / 非 object 全部拒绝；只返回白名单字段；
- 成功只接受 HTTP **200**；201 / 202 / 204 / 206 等其它 2xx 不按成功解析；
  畸形成功响应收敛 `ApiError('INTERNAL_ERROR', status)`，不回显正文；
- 错误映射：`NOVEL_RUN_WORK_BINDING_NOT_FOUND` 404、`UNAUTHENTICATED` 401、
  `FORBIDDEN` 403 原样保留；未知错误码与畸形错误体收敛 `INTERNAL_ERROR`；
- 不新增 UI / 页面 / 浏览器 E2E，不改 HTTP API / workflow 服务 / DB /
  migration，不写正式 Entity / WorkSetting / Chapter / 正文；
- 测试：`apps/web/test/novel-binding-read-client.test.ts`（14 条，覆盖 200 严格
  6 字段、GET 形态与无 body / query、signal、本地 400 零请求、401 / 403 / 404、
  未知错误码、未知 / 缺失 / UUID / revision / 时间戳畸形、非 200 的 2xx 与正文
  不回显）。
- Codex 独立重跑 14 条定点、全量 **2092**、七段 E2E **241**、空库
  **24 / 33 / 35 / 101**，format / lint / typecheck / build / whitespace check
  全部 exit 0；未发现实现缺陷。灵敏度：忽略未知字段 → 2 条失败；接受任意
  2xx → 非 200 的 2xx 1 条失败；恢复后 14/14。

**C1-B-D-D-D-C Work 绑定初始化 UI（REV-01 本地复审通过）**

- run 页新增「绑定作品与故事圣经」区（`NovelBindingSection`，含在
  `apps/web/app/novel-runs/[runId]/page.tsx`）；
- run 未完成：只显示固定等待文案，不请求 binding / Work 列表，不显示选择器
  与初始化按钮；
- run 已完成：并行 `fetchNovelRunWorkBinding(runId)` + `fetchWorks()`；
  binding 200 显示 Work 标题、章节结构候选版本、绑定时间与「打开故事圣经」
  入口（只使用 `binding.workId`）；`NOVEL_RUN_WORK_BINDING_NOT_FOUND` 视为
  未绑定；其它读取失败只影响本区并给「重新读取」；Work 列表失败 / 为空分别
  显示局部错误与创建提示，不伪造空列表；
- 初始化：只能选 `fetchWorks()` 返回的 Work，调用 `initializeNovelRunWork`；
  门禁同时要求 run completed、未绑定、列表已加载、选中合法 Work、非 loading、
  非 in-flight；请求中禁用选择器与按钮，双击只发一个请求；201 / 200 后重读
  binding；409 等稳定错误固定文案并保留选择、列表与已有摘要；
- 请求隔离：binding 使用独立 AbortController + 单调序号，cleanup / runId 变化
  / 手动重试后的迟到响应不覆盖新状态；初始化使用单独 in-flight ref，卸载后
  不再写状态；身份只来自 same-origin 会话；
- 安全：全部文本按 React 文本节点 / `pre-wrap`，不使用
  `dangerouslySetInnerHTML`，不把正文 / prompt / token 写入 URL、localStorage
  或日志；Concept / World / Characters / Plot / Outline 行为不变；
- 新增纯 helper `apps/web/src/lib/novel-binding-view.ts`（区域状态、门禁、
  404 判定、标题回退、版本 / 时间文案、错误兜底）；
- 不改 HTTP API / workflow 服务 / DB / migration，不新增浏览器 E2E，不创建
  Work、不改绑 / 删除 binding、不写正式 Entity / WorkSetting / Chapter / 正文；
- 测试：`apps/web/test/novel-binding-view.test.ts`（13 条纯单测 / 页面静态
  断言）。
- **首次 Codex 本地复审不通过**：未完成等待、404 未绑定、Work 选择、一次
  初始化、请求隔离与 Story Bible 链接成立；但 binding 200 摘要只显示 revision，
  没有展示 `chapterOutlineArtifactId`，未满足任务卡的 chapter outline
  artifact / revision 摘要要求。现有测试把验收口径弱化成“章节结构版本”，
  因而没有捕获该缺口。发 REV-01，只补 artifact 身份展示与测试。

**C1-B-D-D-D-C-REV-01 绑定摘要 artifact 身份（本地复审通过）**

- `novel-binding-view.ts` 新增 `novelBindingArtifactText(binding)`：只读
  `chapterOutlineArtifactId`，输出「章节结构候选：abcd1234…」安全短 id，
  不复用 Work / run id，不含 prompt / provider / model / 正文；
- run 页绑定摘要新增 `data-testid="novel-binding-artifact"` 行，与 revision、
  绑定时间并列展示；
- 测试新增 2 条（helper 已知 UUID → 短 id；页面静态断言 artifact test id /
  helper 接线且不误用 workId / runId），原 13 条全部保留，共 15 条；
- 不改 API / client / 初始化流程 / workflow / DB / migration，不新增浏览器 E2E。
- Codex 独立重跑 15 条定点、全量 **2107**、七段 E2E **241**、空库
  **24 / 33 / 35 / 101**，lint / typecheck / build / whitespace check 通过；
  format 首次命中 PG WAL 瞬时 ENOENT，原样重跑通过。两项灵敏度分别准确失败
  1 条，恢复后 15/15。

**C1-B-D-D-D-D Work 绑定初始化 E2E（本地复审通过）**

- 新增 `apps/web/e2e/novel-binding-fixture.ts`：Work 由作者经正式
  `POST /api/works` 创建；七类 approved 当前 revision 全部走 `@novel/workflow`
  正式服务（mock provider，不放宽约束）；run 全程持锁（running + lease）避免
  Worker 抢占；可选一次性绑定 + Story Bible v1 投影；不写正文 / Entity /
  WorkSetting，不触碰其它 Work，不新增生产测试后门；
- 新增 `apps/web/e2e/novel-binding-flow.spec.ts` **10 条** `@binding`：
  未绑定选择器且无红色 404、真实初始化摘要（Work / artifact 短 id / revision /
  时间 / 入口可打开 v1）、同一 tick 双击只发 1 次真实 POST、预绑定直接显示摘要、
  未完成只显示等待且 binding / Work 请求 0 次、Work 列表空与读取失败重试、
  binding 读取 500 局部错误与重试恢复、初始化 409 固定文案且保留选择、
  390×844 不撑破、页面 / URL / storage 无 prompt / 正文 / artifact 全 id；
- 成功主链全部走真实 API / DB；仅错误态用 Playwright route mock；
- 八段 E2E 241 → **251**（160 / 10 / 12 / 14 / 14 / 17 / 14 / 10），
  `@binding` 与 `@story-bible-structure` 都在 Worker 停止后执行；
- 不改生产页面 / client / API / workflow / DB / migration；
- 灵敏度：临时不渲染 artifact 摘要行 → 仅第 2 条失败；临时移除初始化
  in-flight 守卫 → 仅第 3 条失败（真实 POST 计数 2）；均还原后 10/10；
  未发现真实实现缺陷。
- Codex 在 fresh DB 下独立复跑 admin-flow 19 + `@binding` 10/10，并完成八段
  生产 E2E **251**、全量 **2107**、空库 **24 / 33 / 35 / 101** 与
  lint / typecheck / build / whitespace check；format 首次命中 PG WAL 瞬时
  ENOENT，原样重跑通过。fresh DB 两项灵敏度分别准确命中第 2 / 3 条，
  恢复后 `@binding` 10/10。

**C1-C-A Chapter Composer Agent 契约与确定性 Mock（REV-01 本地复审通过）**

- 实现位置：`packages/workflow/src/novel/chapter-composer-agent.ts`、
  `packages/workflow/src/novel/chapter-composer-mock.ts`、测试
  `packages/workflow/test/chapter-composer-agent.test.ts`；仅
  `novel-mock-provider.ts` 增加身份分派、`src/index.ts` 增加导出；
  **无 DB / Runtime / ToolWorkflow / API / UI / 正文生成 / migration。**
- Agent：`novel.composer`、`promptVersion 1.0.0`、schema
  `chapter_composer@1.0.0`；`model` 为空，由 Provider 决定；输出类型直接复用
  `chapter/types.ts` 的 `PlannerOutput`，不复制另一套章节合同。
- 输入严格白名单（`additionalProperties: false`，逐层）：
  - `requestText` 1..4000；
  - `authorFocus` 1..1000 或 `null`；
  - `chapterNo` 1..240；
  - `chapterOutline`：`artifactId` UUID + `revisionNo` ≥ 1 +
    approved `chapter_outline@1.0.0` 内容（复用现有输出 Schema）；
  - `storyBible`：`versionNo` ≥ 1 + 1..10000 个节点，节点恰好
    `nodeType / nodeKey / ordinal / title / body` 五字段，`nodeType` 复用
    Story Bible 的 16 类白名单；
  - `priorChapterSummaries` 0..20 条，每条 1..1000（与已定稿摘要上限一致）；
  - `style`：`tone / pointOfView / pacing`，各 1..100；
  - `targetWords` 使用现有 `MIN/MAX_CONTRACT_TARGET_WORDS`（2500..4000）；
  - prompt / provider / model / API Key / Cookie / 正文候选 / 租约没有字段，
    出现即作为未知字段拒绝；artifact + revision 引用原样透传，校验代码不改写。
- 语义边界（代码在 Schema 之后再做，失败统一 `AGENT_INPUT_INVALID` /
  `AGENT_OUTPUT_INVALID`，只含路径与固定原因）：
  - `chapterNo` 必须在 approved Chapter Outline 中唯一命中；0 命中或跨卷重复
    都在调用 Provider 前失败；
  - 目标章节的 `characterKeys` 必须能通过 `character:<key>` 解析到 Story Bible
    `character` 节点标题；悬空 key、非法 key、同名不同 key 都拒绝；
  - Story Bible 至少一个 `location` 节点；场景 `location` 必须精确等于
    location 节点标题；
  - 输出 `characters` 只能使用目标章节已解析出的角色名，characterKey 字符串
    不能冒充角色名；
  - `scenes` 1..12，四个字段 trim 后非空；
  - `mustInclude` 必须逐条覆盖目标章节的 `foreshadowing`；
  - 输出 `targetWords` 必须等于请求值，模型不得改写；
  - 所有输出字符串拒绝 HTML / Markdown 标题 / 代码围栏 / SQL / Prisma / 路径 /
    shell / tool 名 / 下一步或写库意图 / prompt / provider / model / 密钥 /
    正文 / 对白稿 / Story Bible / 大纲替代稿；
  - 错误与问题列表不携带作者原文或模型原始输出。
- Mock：按 system prompt 身份 `你是 novel.composer` 分派；只读取输入中的
  chapterNo、approved Chapter Outline、Story Bible 节点、targetWords；
  固定 2 个场景、覆盖全部 foreshadowing 的 mustInclude、真实 character /
  location 节点标题；不复制 requestText / authorFocus / 上游正文；不访问
  网络 / 时钟 / 随机数 / 环境 Key；同一输入 JSON 序列化 byte-equivalent。
- 测试：25 条纯内存用例（契约、未知 / 嵌套字段、非 object、空 / 超长、
  chapterNo 缺失 / 重复、style / targetWords、自造角色 / 悬空 key、地点白名单、
  0 / 13 场景、空字段、foreshadowing 覆盖、targetWords 不一致、危险文本、
  原文不回显、缺少 location、Mock 确定性 / 引用真实性 / 不复制原文 /
  不读网络时钟随机数、组合分派、引用原样保留、失败元数据）。
- 回归：workflow 882 → **907**，全量 2107 → **2132**，八段 E2E **251** 不变；
  空库保持 24 / 33 / 35 / 101；无 migration，不新增 API / UI / Runtime / DB。
- 两项灵敏度：① 允许悬空 characterKey 直接当角色名 → 「自造角色名与
  dangling characterKey」失败；② Mock 把 requestText 拼进 goal →
  「不复制 requestText / authorFocus」失败；均还原后 25/25。
- 已知边界：Story Bible 投影的 `location` 节点标题目前是「地点 N」，正文在
  body；本卡按任务卡只接受标题。Runtime 接线前需要先解决该可读性映射，
  再让 Composer 消费真实投影节点。
- **首次 Codex 本地复审不通过**：现有 25 条测试通过，但实际调用
  `validateNovelChapterComposerOutput` 时，`goal="<svg/onload=alert(1)>"`
  被接受并原样返回，违反“HTML / script 一律拒绝”。Composer 自建主动内容
  正则弱于 Story Bible 已验收规则，缺少 slash 分隔属性、HTML 注释与允许空白
  的 `javascript:` 伪协议。发 REV-01，只修安全 helper 与回归测试。
- 未做：DB 读取 / Runtime 接线 / ToolWorkflow / Coordinator；HTTP API / UI /
  浏览器 E2E；正文生成 / 采纳 / 定稿 / Reviser；Entity / WorkSetting 写回；
  RAG / 图谱；推送远端。

**C1-C-A-REV-01 Composer 主动内容绕过（本地复审通过）**

- 实现位置：新增 `packages/workflow/src/novel/active-content.ts`；
  `story-bible-service.ts` 删除本地 `UNSAFE_ACTIVE_CONTENT`，改为复用
  `containsUnsafeActiveContent`；`chapter-composer-agent.ts` 删除自建弱正则，
  所有输出字符串统一走 `containsUnsafePlainText`；`src/index.ts` 导出 helper。
- 规则分层：
  - `UNSAFE_ACTIVE_CONTENT_PATTERNS`（与 Story Bible 既有 4 条逐条等价）：
    HTML 注释 `<!--`、标准标签 `<script>` / `<img src=x onerror=...>` / `<br/>`、
    slash 分隔属性 `<svg/onload=...>` / `<a/href=...>`、允许字符间空白的
    `javascript:` 伪协议；
  - `UNSAFE_PLAIN_TEXT_PATTERNS`（Composer 原有）：Markdown 标题 / 代码围栏、
    SQL、Prisma / `$queryRaw` / `$executeRaw`、文件路径、shell 片段、
    tool 名 / 下一步 / 写库意图、apiKey / cookie / bearer、正文 / 对白稿 /
    Story Bible / 章节大纲替代稿、prompt / provider / model。
- 覆盖面：`goal`、`mustInclude`、`mustNotInclude`、`characters`、`scenes`
  的 `purpose` / `location` / `conflict` / `outcome` 全部经过同一 `normalizeString`
  → `containsUnsafePlainText`；错误仍是 `文本包含不允许的指令或标记`（只含路径，
  不回显原文）。
- 不回退：Story Bible 的主动内容规则集合未增加 Composer 的 Markdown / SQL /
  tool / prompt 规则，只把 4 条 HTML / 伪协议规则抽成共享函数，业务判定等价。
- 测试：25 → **30** 条；新增 slash 属性 / HTML 注释、允许空白的
  `javascript:` 变体、五类输出字段全覆盖、标准 `<script>` 与正常中文文本、
  主动内容错误不回显危险原文。
- 回归：workflow 907 → **912**，全量 2132 → **2137**，八段 E2E **251** 不变；
  空库 **24 / 33 / 35 / 101**；无 migration，不新增 API / UI / Runtime / DB。
- 两项灵敏度：① 回退旧版弱 HTML 正则 → slash / 伪协议 / 覆盖 / 不回显 4 条
  失败；② 移除 `javascript:` 规则 → 伪协议用例 1 条失败；均还原后 30/30。
- 未做：Composer 功能扩展、Story Bible 业务行为变化、DB / Runtime / API / UI、
  正文生成 / Reviser、推送远端。
- Codex 最小复现确认 `<svg/onload=alert(1)>` 已返回 `AGENT_OUTPUT_INVALID`；
  独立重跑 30 条定点、全量 **2137**、八段 E2E **251**、空库
  **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check；
  format 首次命中 PG WAL 瞬时 ENOENT，原样重跑通过。独立灵敏度中移除 slash
  规则失败 3 条，移除 `javascript:` 规则失败 1 条，恢复后 30/30。

**C1-C-B Story Bible 可读地点标题（本地复审通过）**

- 实现位置：`packages/workflow/src/novel/story-bible-service.ts`
  `buildWorldNodes` 的 location 投影；测试
  `packages/workflow/test/novel-story-bible-service.test.ts`；
  **无 migration、无 API / UI / Runtime 变更。**
- 规则：新投影的 location 节点 `title` 与 `body` 都使用 approved World
  `locations[]` 的实际文本（World 输出已 trim、1..120，满足 Story Bible
  `title` / `body` 非空限制）；`nodeType` / `nodeKey`（`world:location:<n>`）/
  `parentKey` / `ordinal` / `metadata` 完全不变；`source_digest` 由节点规范
  JSON 计算，随可读标题稳定重算，同来源重复调用仍返回同一 v1。
- dedup / append-only：同一 binding 重投影命中 `source_digest` 与已有 v1，
  `deduplicated = true`，不新增 Story Bible / version / node，既有节点逐字段
  不变；本卡不迁移、不 UPDATE / DELETE 任何既有节点。
- reader：`readStoryBibleNodes` 返回的 location `title` 即可读地点名，
  Composer context 的 `allowedLocations` 等于 World 实际地点，不再出现
  「地点 N」。
- source 校验：空 / 超长地点在 World 输出校验阶段被拒绝，投影返回
  `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`，Story Bible / version / node 零写入。
- 测试：Story Bible 33 → **37** 条（标题 / body / 身份字段、重投影 dedup 与
  节点不变、reader 与 Composer context、非法地点零写入）。
- 回归：workflow 912 → **916**，全量 2137 → **2141**，八段 E2E **251** 不变；
  空库 **24 / 33 / 35 / 101**；静态全 0。
- 两项灵敏度：① 恢复「地点 N」标题 → 标题 / Composer context 用例失败；
  ② body 退化为序号 → body 断言失败；均还原后 37/37。
- 未做：既有节点迁移 / 改写、Story Bible revision / API / UI 变化、
  Composer DB 输入装配、Writer / Runtime、推送远端。
- Codex 独立重跑 Story Bible 真实 PostgreSQL 37/37、全量 **2141**、八段
  E2E **251**、空库 **24 / 33 / 35 / 101** 与 lint / typecheck / build /
  whitespace check；format 首次命中 PG WAL 瞬时 ENOENT，原样重跑通过。
  恢复「地点 N」标题时 2 条失败，body 改序号时 1 条失败，恢复后 37/37。

**C1-C-C Composer DB 输入装配与纯调用（本地复审通过）**

- 实现位置：`packages/workflow/src/novel/chapter-composer-service.ts`，
  测试 `packages/workflow/test/novel-composer-service.test.ts`；
  **无 migration、无 API / UI / Runtime / 持久化合同变更。**
- 入口：`composeNovelChapterContract(db, { authorId, runId, chapterNo,
  authorFocus, style, targetWords, provider })`；返回白名单
  `contract / runId / chapterNo / chapterOutlineArtifactId /
  chapterOutlineRevisionNo / storyBibleId / storyBibleVersionNo / provider /
  model / usage`，不含 prompt / raw response / Key / Cookie / lease / 正文。
- DB 门禁（全部在 Provider 调用前，RepeatableRead 只读快照）：
  run 属于作者且 completed → 正式一次性 Work binding → binding 的
  Chapter Outline artifact / revision 仍是 approved 当前 revision，schema /
  source agent 正确且内容通过输出 Schema → Work 的 Story Bible header
  work / binding / author 与 run 一致 → `current_version` 是该 Story Bible
  最新版本 → 七类 source refs 仍指向同一 run / author 的 approved 当前
  revision → nodes 按 `node_type / ordinal / node_key` 映射为 Composer 五字段。
- 前章摘要：与 `chapter/review.ts` 完全同规则——同一 Work、chapter_no 更小、
  `finalized`、摘要 `source_version_id` 等于该章最新 `chapter_versions`；
  按 chapter_no 倒序取最多 20 条后反转为升序。未来章 / 未定稿 / 旧 formal
  revision / 跨 Work 摘要不会进入。
- 调用：只调用现有 `runNovelChapterComposer` / 正式 Provider，`temperature: 0`；
  Provider 失败或超时原样传播。事务只读，成功与失败都不写
  ChapterContract / Chapter / ChapterVersion / Entity / WorkSetting，也不改 run。
- 错误语义：畸形 / 他人 run 统一 `NOVEL_RUN_NOT_FOUND`；非 completed
  `NOVEL_RUN_INVALID_STATE`；无绑定 `NOVEL_RUN_WORK_BINDING_NOT_FOUND`；
  outline 不存在 `NOVEL_ARTIFACT_NOT_FOUND`；outline 非 approved / 旧 revision /
  schema / source agent 不符 `NOVEL_ARTIFACT_DECISION_STALE`；Story Bible
  缺失 / header 不符 / current version 非最新 / source 变化 / nodes 为空
  `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`。chapterNo 缺失 / 重复仍由 Composer
  `AGENT_INPUT_INVALID` 拦截，Provider 0 次。
- 测试：新增 17 条真实 PostgreSQL（成功合同与引用、可读 location、chapterNo
  缺失 / 重复、未完成 / 未绑定、Story Bible 缺失 / source 变化 / current
  version 非最新、outline 非 approved / 旧 revision、摘要过滤、Provider 失败、
  零业务写入、DTO 白名单、跨作者 404、畸形输入）。
- 回归：workflow 916 → **933**，全量 2141 → **2158**，八段 E2E **251** 不变；
  空库 **24 / 33 / 35 / 101**；静态全 0。
- 两项灵敏度：① 去掉 Story Bible current version / source refs 校验 →
  source mismatch 与 current version 2 条失败；② 放宽前章摘要为同 Work
  全部章节 → 摘要过滤 1 条失败；均还原后 17/17。
- Codex 独立复审：17 条真实 PostgreSQL、全量 **2158**、八段 E2E **251**、
  空库 **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check
  均通过；format 首次命中运行中 PostgreSQL 数据目录瞬时 ENOENT，原样重跑通过。
- 独立灵敏度：① 移除七类 source refs 的 run / author / type / status /
  current revision 校验，只保留 artifact 存在 → source mismatch 用例失败；
  ② 前章摘要查询只按 `work_id` → 混入未来章、未定稿与旧 formal revision，
  摘要过滤用例失败；源码恢复为零差异后 17/17 全绿。
- 结论：DB 装配与门禁发生在 Provider 之前，Provider 成功或失败均不写业务状态；
  返回 DTO 只含合同与安全来源引用。下一步 C1-C-D 才接现有
  `freezeChapterContract`，并在 Provider 返回后重新执行业务 fence。
- 未做：ChapterContract 持久化、Runtime / ToolWorkflow / API / UI、Writer /
  Reviser / 正文生成、Entity / WorkSetting / Chapter 写回、migration、推送远端。

**C1-C-D Composer 合同持久化（首次复审不通过，REV-01 待执行）**

- 实现位置：`packages/workflow/src/novel/chapter-contract-persistence-service.ts`，
  测试 `packages/workflow/test/novel-composer-persistence.test.ts`；
  `packages/workflow/src/chapter/persistence.ts` 只抽取
  `freezeChapterContractInTransaction`，原 `freezeChapterContract` 行为不变；
  **无 migration、无 API / UI / Runtime / 正文。**
- 入口：`persistComposedChapterContract(db, { authorId, fence, runId, chapterNo,
  authorFocus, style, targetWords, provider })`；`fence` 必须来自现有
  `chapter.draft` generation task，含 `taskId / workId / chapterId / workerId /
  authorId`。返回白名单 `contractId / chapterId / taskId / contractVersionNo /
  goal / targetWords / sceneCount / chapterOutlineArtifactId /
  chapterOutlineRevisionNo / storyBibleId / storyBibleVersionNo`。
- 事务与 fence：
  1. Provider 前先复用 C1-C-C `composeNovelChapterContract`；
  2. 预检 task 类型 = `chapter.draft`、task work / chapter 与 fence 一致、
     Work 属于 author；
  3. 模型返回后在 `runWorkWrite` 的 Work advisory lock 事务内
     `assertTaskFence`（锁定 generation_tasks，验 processing / locked_by /
     work / chapter / 取消标记），再次验 task 类型、Work author、Chapter
     `chapter_no` 与 Composer 返回一致；
  4. 在同一事务内重新执行 C1-C-C 的 `loadComposerSources`：completed bound run、
     正式 binding、approved 当前 Chapter Outline、Story Bible header /
     `current_version` 最新、七类 approved 当前 revision、nodes；
     与 Composer 返回的 outline / Story Bible 引用逐项比较，任一变化即拒绝；
  5. 复核通过后只调用 `freezeChapterContractInTransaction` 写合同、章节
     `planned → outlined` 与 `chapter.contract_frozen` 审计。
- 合同版本：首次 `version_no = max(version_no) + 1`；同 task 已有合同直接复用
  （不插入、不重复审计）；不同 task 同 chapter 继续 +1。
- 零副作用：Provider 失败、fence 丢失、引用变化、章节被并发定稿或写合同失败
  都整体回滚——不写合同、不改章节状态、不写候选 / 正式版本 / Entity /
  WorkSetting / 正文。
- 测试：新增 14 条真实 PostgreSQL（成功合同 / 章节 / 审计、DTO 与 DB 逐字段、
  同 task 复用、不同 task 版本 +1、work / chapter / author / chapterNo 错 fence、
  非 `chapter.draft`、Story Bible current version 变化、source refs 变化、
  Provider 失败、写入失败回滚、零业务写入、DTO 白名单、chapterNo 不存在）。
- 回归：workflow 933 → **947**，全量 2158 → **2172**，八段 E2E **251** 不变；
  空库 **24 / 33 / 35 / 101**；静态全 0。
- 两项灵敏度：① 移除持久化前 source refs 复核 → current version 与 source
  refs 2 条失败；② 去掉 Work / task fence 校验 → 错 fence 与非 `chapter.draft`
  2 条失败；均还原后 14/14。
- **首次 Codex 本地复审不通过**：现有 14 条真实 PostgreSQL 全绿，Provider 后
  Work 写锁事务、task fence、completed bound run、合同版本 / 章节状态 / 审计 /
  回滚与 DTO 白名单成立；但最终比较只包含 Chapter Outline `id + revision`、
  Story Bible `id + version` 和“七类 source 当前均为 approved”，没有保存并
  比较 Composer 初次装配时的七组 `(artifactId, revisionNo)`。
- 复审实验：Provider 返回前把 Concept revision 1 改为 approved 当前 revision 2，
  并在同一 Story Bible version 中把 `conceptRevisionNo` 改为 2；
  `currentVersion` 保持 1。实际结果不是拒绝，而是成功写入合同。
- 现有“source refs 变化”用例只将 Concept 状态改为 `rejected`，证明的是
  approved 状态门禁，不是 source ref 身份不变。发 REV-01：内部保留七类 refs
  快照，Provider 后逐组精确比较；公开返回仍保持 10 字段白名单。
- 未做：Writer / 正文生成 / Reviser、Coordinator / ToolWorkflow / Runtime /
  API / UI、Chapter / Work 自动创建、Entity / WorkSetting / Story Bible 写回、
  migration、推送远端。

**C1-C-D-REV-01 精确复核七类 source refs（本地复审通过）**

- 失败根因：C1-C-D 的写锁事务只比较 `workId`、Chapter Outline
  `artifactId + revisionNo` 与 Story Bible `id + versionNo`；七类 source refs
  虽重新读取并验证“当前仍 approved”，但没有与 Provider 调用前的初次装配
  快照逐组比较。Concept revision 1→2 且 Story Bible 同步指向 2 时，
  `currentVersion` 不变、两边仍 approved 当前 revision，合同仍会写入。
- 内部快照：`ComposerSources` 增加 `sourceRefs`，精确保存七类
  `{ artifactId, revisionNo }`：`concept / world / characters / plot /
  master_outline / volume_outline / chapter_outline`。
- 内部接口：新增 `composeNovelChapterContractWithSnapshot(db, input)`，返回
  `{ result, sourceRefs }`；公开 `composeNovelChapterContract` 只返回既有
  10 字段 DTO，快照不进入公开返回。
- 复核：`persistComposedChapterContract` 改用内部接口取得快照；Provider 返回后
  在 Work 写锁事务内重新 `loadComposerSources`，并按 `COMPOSER_SOURCE_KEYS`
  逐组比较 `artifactId + revisionNo`。不匹配抛
  `TASK_INPUT_INVALID`，消息为「Composer source refs 精确不匹配，拒绝写入
  章节合同」，而不是「artifact 非 approved」。
- 保持不变：work / task fence、completed bound run、Chapter Outline、
  Story Bible current version、provider / model / usage、合同版本分配、章节
  `planned → outlined`、审计与整体回滚语义。
- 测试：原有 14 条保留，新增 5 条真实 PostgreSQL：
  Concept revision 1→2 精确拒绝；World / Characters / Plot 参数化 revision
  变化拒绝（证明不是硬编码 Concept）；七个 refs 均不变时成功持久化且七组引用
  等于当前 revision。revision 变化用例均断言 Provider 1 次、合同 / 章节状态 /
  审计零变化、失败原因是 source refs 精确不匹配。
- 回归：workflow 947 → **952**，全量 2172 → **2177**，八段 E2E **251** 不变；
  空库 **24 / 33 / 35 / 101**；公开 Composer DTO 仍 10 字段；静态全 0。
- 两项灵敏度：① 移除七组逐项比较 → 4 条 revision 变化用例失败；
  ② 只比较 `artifactId`、忽略 `revisionNo` → 同样 4 条失败；均还原后 19/19。
- Codex 独立复审：19 条真实 PostgreSQL、全量 **2177**、八段 E2E **251**、
  空库 **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check
  均通过；format 首次命中运行中 PostgreSQL 数据目录瞬时 ENOENT，原样重跑通过。
- 上一轮绕过已关闭：Concept revision 1→2、同一 Story Bible version 指向 2，
  且两边仍为 approved 当前 revision 时，持久化在 Work 写锁事务内返回
  `TASK_INPUT_INVALID`，合同 / 章节状态 / 审计零写入。
- 独立灵敏度：只保留 `artifactId` 比较、忽略 `revisionNo` →
  Concept / World / Characters / Plot 四条 revision 变化用例全部失败；
  源码恢复为零差异后 19/19 全绿。
- 结论：七类 refs 快照在 Provider 调用前确定，Provider 后在写锁事务内逐组
  精确比较；公开 Composer DTO 仍为 10 字段。C1-C-D 可以关闭，下一步
  C1-C-E 才读取 frozen contract 并执行 Writer 纯调用。
- 未做：改 Composer Agent Schema / Mock / 合同字段、Writer / 正文生成 /
  Reviser、Coordinator / ToolWorkflow / Runtime / API / UI、Chapter / Work
  自动创建、Entity / WorkSetting / Story Bible 写回、migration、推送远端。

**C1-C-E Writer DB 输入装配与纯调用（首次复审不通过，REV-01 待执行）**

- 服务入口：`composeNovelChapterDraft(db, { authorId, fence, style, provider })`，
  其中 `fence` 必须来自已冻结 Composer 合同的现有 `chapter.draft` task。
  返回 13 字段安全白名单：`runId` / `chapterNo` / `contractId` /
  `contractVersionNo` / `chapterOutlineArtifactId` /
  `chapterOutlineRevisionNo` / `storyBibleId` / `storyBibleVersionNo` / `text` /
  `wordCount` / `provider` / `model` / `usage`；不含 prompt / raw response /
  Key / Cookie / lease / requestText / authorFocus。
- DB 门禁（RepeatableRead 只读事务）：`generation_tasks` 存在且为
  `chapter.draft`；task / Work / Chapter 与 fence 一致且 Work 属于当前
  author；`chapter_contracts.generationTaskId` 恰有一行、`status = frozen`、
  work / chapter / task 归属一致；章节状态至少 `outlined`，`finalized /
  abandoned` 拒绝；Work 有一次性 binding 且绑定 run 属于同一 author；
  Story Bible header / `currentVersion` / 七类 approved 当前 revision / 前章
  摘要全部复用 C1-C-C 的 `loadComposerSources`（同 Work、更早、finalized、
  摘要对应当前最新正式版本、≤ 20 条升序）。失败统一
  `TASK_INPUT_INVALID`，binding 缺失沿用 `NOVEL_RUN_WORK_BINDING_NOT_FOUND`。
- Writer 输入映射：合同 `goal / mustInclude / mustNotInclude / characters /
  scenes / targetWords` 原样取自 frozen 行，调用方与模型都不能改写；
  `characters` 由 Story Bible `character` 节点确定性映射（`nodeKey ≤ 64`、
  `title 1..60`、`summary` 截断 500），合同点名人物优先、未点名回落到全部；
  `realms` 先放前章摘要（`prior-summary:N`）再放非 character 节点，合计 ≤ 30；
  `targetWords` 始终等于合同值。
- 纯调用：复用现有 `WRITER_CHAPTER_AGENT` + `AgentRunner`（`temperature: 0`），
  Provider 在只读事务之外调用；正文用现有 `prepareDraftText` 做 trim、
  ≤ 200000 字符、非空白字符数 ≥ 1200 校验；Provider 失败 / 超时 / Schema 或
  长度失败原样传播，过短或超长统一 `AGENT_OUTPUT_INVALID`。
- 零副作用：成功与失败均不写 ChapterCandidate / ChapterVersion / Chapter /
  Entity / WorkSetting，不创建 `chapter.review` task，不改 run / task /
  chapter 状态；无 migration。
- 测试：新增 16 条真实 PostgreSQL，覆盖合法路径与 DTO 白名单、无合同、
  合同属于其他 chapter / work、非 `chapter.draft`、随机 / 跨作者 task、
  run 未 completed、无 binding、Story Bible 缺失 / draft source / 非当前
  revision、前章摘要过滤、合同主约束原样进入 Writer、Provider 失败、
  过短 / 超长输出与成功 / 失败零副作用。
- 回归：workflow 952 → **968**，全量 2177 → **2193**（15 / 10 / 95 / 132 /
  968 / 907 / 66），八段 E2E **251** 不变，空库 **24 / 33 / 35 / 101**；
  静态检查与 build 全 0。
- 两项灵敏度：① 去掉 frozen 合同 work / chapter / task 归属校验 → 错合同
  用例失败；② 放宽前章摘要为同 Work 全部章节 → 摘要过滤用例失败；
  均还原后 16/16。
- **首次 Codex 本地复审不通过**：现有 16 条真实 PostgreSQL、合同 / Story
  Bible / 摘要装配、DTO 白名单、正文校验与零副作用主链成立；但两个 Provider
  前门禁可绕过：
  - `fence.workerId` 只校验非空，DB 未校验 task `processing`、`locked_by` 与
    `cancel_requested_at`。复审实验把 worker 改为伪造值后 Writer 仍被调用。
  - `contract.characters` 非空时，若 Story Bible 当前人物名全部不匹配，
    `matched.length === 0` 分支会回落到全部新人物，违反“未点名才回落”的确定性
    映射，并让 frozen contract 的人物约束失真。
- 发 REV-01：只读校验 task 状态 / worker / 取消标记；合同人物非空时必须全部
  命中 Story Bible 当前人物，只有空合同才回落全部人物。Provider 前置失败必须
  0 次调用且零业务写入。
- 未做：候选持久化、章节 `outlined → drafting / in_review`、Reviewer 入队、
  Reviser / 多稿 Writer、Runtime / ToolWorkflow / Coordinator / HTTP API / UI /
  E2E 新用例、Entity / WorkSetting / Story Bible 写回、migration、推送远端。

**C1-C-E-REV-01 Writer fence 与人物白名单收紧（本地复审通过）**

- 只读 task fence：`loadWriterSources` 在 RepeatableRead 只读事务内读取
  `generation_tasks.status / locked_by / cancel_requested_at`（不取 `FOR UPDATE`），
  三项必须同时满足 `status = 'processing'`、`locked_by = fence.workerId`、
  `cancel_requested_at IS NULL`；任一不满足在 Provider 前抛
  `TASK_INPUT_INVALID`。
- 合同人物精确白名单：`contract.characters` 非空时，每个名称必须命中 approved
  Story Bible 当前版本的 `character` 节点标题；缺失任一即
  `TASK_INPUT_INVALID`、Provider 0 次。命中节点按 Story Bible 稳定顺序
  （`nodeType / ordinal / nodeKey`）进入 Writer；只有合同人物为空才回落全部人物。
- 测试：原有 16 条全部保留；新增 6 条真实 PostgreSQL（worker mismatch、task
  `succeeded`、取消时间戳、合同人物全不匹配、部分匹配、空合同回落），并加强
  首条成功路径，断言 Writer 实际收到的人物恰为合同点名集合。
- 回归：workflow 968 → **974**，全量 2193 → **2199**（15 / 10 / 95 / 132 /
  974 / 907 / 66），八段 E2E **251** 不变，空库 **24 / 33 / 35 / 101**；
  静态检查与 build 全 0。
- 两项灵敏度：① 删除 `locked_by = fence.workerId` 校验 → worker mismatch 用例
  失败；② 恢复“匹配为空就回落全部人物” → 全不匹配 / 部分匹配两条用例失败；
  均还原后 22/22。
- Codex 独立复审：22/22、全量 **2199**、八段 E2E **251**、空库
  **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check 通过。
  三条 task 状态门禁分别独立；合同人物全缺失、部分缺失均 Provider 0 次拒绝，
  空合同回落正例保持通过。
- 独立灵敏度与实现方报告一致：删除 worker 比对仅 worker mismatch 失败；
  恢复旧回落同时全不匹配 / 部分匹配两条失败，源码还原后 22/22。
- 边界确认：本卡 fence 是 Provider 前只读快照，模型调用期间若 task 被取消或
  更换 worker 不在这里兜底；C1-C-F 必须在候选写锁事务内用 `assertTaskFence`
  和最新 contract / Story Bible 来源重验，之后才能写 candidate。
- 未做：候选持久化、章节状态迁移、Reviewer 入队、Reviser / 多稿 Writer、
  Runtime / ToolWorkflow / Coordinator / HTTP API / UI、Entity / WorkSetting /
  Story Bible 写回、migration、推送远端。

**C1-C-F Writer 候选持久化与 Reviewer 入队（本地复审通过）**

- 服务入口：`persistNovelChapterCandidate(db, { authorId, fence, style, provider,
  reviewTaskSpec })`；`reviewTaskSpec` 只接受服务端 `{ provider, model }`，
  额外字段（例如客户端 prompt）直接 `TASK_INPUT_INVALID`；返回 11 字段白名单
  （candidate / chapter / task / contract / wordCount / reviewTaskId /
  outline / storyBible 引用），不含 prompt / raw / Key / Cookie / lease /
  requestText / authorFocus。
- Provider 前：复用 `markChapterDrafting`（`planned / outlined → drafting`）；
  模型调用走现有 `composeNovelChapterDraft`，**不在长事务内**。同 task 已有候选
  时不再调用 Provider。
- Provider 后：重新进入 Work 写锁事务，**不复用 Provider 前的只读快照**。
  事务内重新执行 `assertTaskFence`（`FOR UPDATE`）、task 类型、Work 作者、
  章节开放状态（`finalized / abandoned` 拒绝）、frozen 合同归属、completed
  bound run、Story Bible 当前版本与七类 approved 当前 revision、合同人物全部
  命中；并把 Provider 调用时的合同 / outline / Story Bible / 七类 source refs
  与事务内重读逐项比对。任一变化抛 `TASK_INPUT_INVALID`，候选 / 章节 / 审计 /
  Reviewer task 零写入。
- 写入：从 `persistChapterCandidate` 抽出
  `persistChapterCandidateInTransaction(tx, ...)`（原签名保留并委托），
  候选、章节 `in_review`、`chapter.candidate_created` 审计、`chapter.review`
  任务在同一事务；不复制版本分配 / fence / 章节状态 / Reviewer task 规则。
- 幂等与失败：同 task 已有候选复用且不重复审计；既有候选缺 Reviewer task
  同事务补齐；不同 task 同 chapter 各自独立。Provider 失败不写候选、不推进
  `in_review`、不建 Reviewer task，章节保留 `drafting`；写入失败整体回滚；
  不写 ChapterVersion / Entity / WorkSetting / Story Bible。
- 测试：新增 16 条真实 PostgreSQL（正常路径、DTO 一致、幂等复用、补齐、
  不同 task、Provider 前 fence、Provider 后 worker / cancel / Story Bible
  版本 / 七类 refs / 合同人物 / 章节状态、Provider 失败、写入失败回滚、
  零副作用、reviewTaskSpec 边界）。
- 回归：workflow 974 → **990**，全量 2199 → **2215**（15 / 10 / 95 / 132 /
  990 / 907 / 66），八段 E2E **251**，空库 **24 / 33 / 35 / 101**；
  无 migration / API / UI / Runtime / ToolWorkflow。
- 灵敏度：① 删除写锁内 `assertTaskFence` → stale worker / cancel 两条失败；
  ② 删除 Provider 返回 refs / Story Bible version 复核 → 版本变化 / refs
  漂移两条失败；③ 删除"既有候选缺 Reviewer task 补齐" → 幂等复用 / 补齐
  两条失败；均还原后 16/16。
- Codex 独立复审：16/16、全量 **2215**、八段 E2E **251**、空库
  **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check 通过。
  Provider 后写锁重新 `assertTaskFence`、frozen contract、Story Bible
  current/revision、合同人物与 Provider 快照逐项比较成立；candidate、
  `in_review`、审计和 `chapter.review` task 同事务。
- 独立灵敏度：删除写锁内 `assertTaskFence` 同时命中 stale worker / cancel
  两条；删除七类 refs 快照循环命中 refs 漂移一条，Story Bible version 变化
  仍由独立 version 比较兜底。源码还原后 16/16。
- 边界：本卡只提供已存在 `chapter.draft` task 的服务链，尚未决定 Worker 如何
  为已绑定 Work 路由到 C1、如何保留未绑定 Work 的 A1 legacy。下一卡 C1-C-G
  负责接现有 `chapter.draft` workflow，且禁止 C1 失败后静默回退。

**C1-C-G 接入 chapter.draft 的 C1 合同与候选链（首次复审不通过；REV-01 已实现待复审）**

- 路由：`assemble_context` 按 `fence.workId` 读取 `novel_run_work_bindings`，
  并校验 binding 的 `authorId` 与 Work 作者一致；只有存在正式 binding 才把
  `STATE_C1_RUN` 设为 binding 的 `runId`。缺 binding 的作品保持原 A1 上下文、
  Planner、Writer 与 `persistChapterCandidate`。
- C1 路径只复用现有服务：
  - `validate_and_freeze_contract`：`loadExistingContract` 为空时才调用
    `persistComposedChapterContract`（`runId` 取 binding、`chapterNo` 取已校验
    Chapter、style / targetWords 取任务输入经服务端默认值收敛、Provider 为当前
    Worker 配置）；
  - `persist_candidate`：调用 `persistNovelChapterCandidate`（同一 fence /
    style / Provider，`reviewTaskSpec` 为服务端 `{ provider, model }`）。
  - `plan_chapter` / `write_draft` / `validate_draft` 在 C1 下直接 no-op，
    不重复调用 Planner / Writer，也不新增 Coordinator / Runtime / tool 循环。
- 失败边界：已绑定 Work 的 C1 错误（合同 / 引用 / Story Bible / 人物 /
  Provider / 写锁）稳定抛错，**不 catch 后回退 legacy**；只有缺 binding 才走
  A1。Writer 失败保留已冻结合同、章节停在 `drafting`，不写 candidate /
  Reviewer task。
- 幂等与终态：已有合同 → 跳过 Composer Provider；已有 candidate → 候选步骤
  Provider 0 次、不新增行 / 审计；缺 Reviewer task → 同事务补齐；迟到旧
  Worker 在写锁处返回 `lease-lost`。成功由既有 Worker 标 `succeeded` /
  `current_step=persist_candidate` / `attemptCount=1` / `lockedBy=null`。
- 测试：新增 16 条真实 PostgreSQL / workflow（C1 成功、legacy 成功、按 Work
  隔离路由、合同失败、Writer 失败、Story Bible 链损坏、人物漂移、迟到
  Worker、legacy 失败不变、幂等复用、补齐、reviewTask 服务端字段、零副作用、
  成功 / 失败终态、Writer 超时重试、多人 legacy 回归）。
- 回归：workflow 990 → **1006**，全量 2215 → **2231**（15 / 10 / 95 / 132 /
  1006 / 907 / 66），八段 E2E **251**，空库 **24 / 33 / 35 / 101**；
  无 migration / HTTP / UI / Coordinator / ToolWorkflow。
- 灵敏度：① 强制已绑定 Work 走 legacy → C1 路由用例失败；② C1 失败自动回退
  legacy → "不得回退"用例失败；③ 删除已有 candidate 的 Provider 0 次复用 →
  幂等用例失败；均还原后 16/16。
- **首次 Codex 本地复审不通过**：现有 16/16、全量 2231、八段 E2E 251、
  路由互斥、幂等、迟到 Worker 与失败终态成立；但 Worker 集成丢失两项 A1 契约：
  - C1 合同 / Writer 服务内部直接调用 AgentRunner，绕过 workflow `callAgent`，
    自身也不写 `llm_call_logs`。复审实验成功任务发生两次实际模型调用，
    `llm_call_logs where taskId=...` 实际为 **0 条**。
  - `assemble_context` 在 binding 路由前无条件写 legacy Work / Entity
    `task_contexts`；C1 Composer / Writer 实际读取 StoryBible / outline /
    source refs / 前章摘要，导致“模型实际看到了什么”追溯错误。
- 发 REV-01：每次实际 Composer / Writer 调用（成功、失败、重试）写安全
  llm_call_logs；C1 task_contexts 记录实际 C1 来源，legacy 未绑定路径保持原样。

**C1-C-G-REV-01 C1 Worker 计量与上下文追溯（复审不通过，REV-02 待执行）**

- 调用计量：新增内部 `withLlmCallTelemetry(provider, { db, taskId })`
  （`packages/workflow/src/chapter/c1-telemetry.ts`），只在 Worker 把 Provider
  交给 `persistComposedChapterContract` / `persistNovelChapterCandidate` 时套用，
  不修改两个服务的业务与校验：
  - 每次实际 `generateJson` 写一条 `llm_call_logs`，成功 stage 为
    `agent:novel.composer@1.0.0` / `agent:writer.chapter@1.0.0`（依据 Agent 系统
    提示稳定映射），失败同一 stage；
  - 失败保留 `ModelProviderError.callMetadata` 的 provider / model / usage /
    latency，Provider 未返回 usage 时记 0；`errorCode` 只写稳定错误码，非模型
    错误统一 `MODEL_PROVIDER_ERROR`；不写 prompt / 正文 / Key / 原始异常；
  - 已有合同跳过 Composer、已有候选跳过 Writer 时不触达 Provider，因此不新增
    日志；Worker 重试按每次实际调用逐条计量（Composer 1 + Writer 2）。
- 上下文追溯：`assemble_context` 先读 binding 并校验作者，再在同一事务内
  `taskContext.deleteMany` 后按路由写来源：
  - legacy 未绑定 Work：保持 `buildChapterDraftContext` 的
    chapter / character / realm_level / faction / work_direction 行不变；
  - C1 路由：新增内部 `buildC1TaskContextSources`
    （`packages/workflow/src/chapter/c1-task-context.ts`），复用
    `loadComposerSources` 读取实际输入并写 `chapter`（rank 1）、`story_bible`
    （id + version + nodes / 摘要计数）、`chapter_outline`（artifact +
    revision）、七类 `source_ref:<key>`（artifact + revision）与
    `prior_chapter_summary`（仅序号，不写摘要正文）；snippet ≤ 500，不写
    prompt / 正文 / Key / Cookie；内部 sources 不扩进公开
    `composeNovelChapterDraft` DTO；
  - 重试仍先删后插、rank 稳定，不残留上一轮已失效来源。
- 测试：原 16 条保留，新增 8 条真实 PostgreSQL / workflow（成功 2 条日志且
  usage 非零、Composer 失败保留 provider usage、Writer 失败合同保留且无候选、
  Writer 超时重试 1 + 2、Provider 0 次不新增、C1 上下文含实际来源、C1 不含
  legacy Entity、legacy task_contexts 不变）。
- 回归：workflow 1006 → **1014**，全量 2231 → **2239**（15 / 10 / 95 / 132 /
  1014 / 907 / 66），八段 E2E **251**，空库 **24 / 33 / 35 / 101**；
  无 migration / API / UI / Coordinator / ToolWorkflow。
- 灵敏度：① 删除 telemetry 日志写入 → 计量 4 条失败；② C1 保留 legacy
  task_contexts → C1 上下文 2 条失败；③ legacy 路径删除 work_direction →
  legacy 上下文用例失败；均还原后 24/24。
- **Codex 本地复审不通过**：C1 task_contexts 来源、正常 Provider success /
  failure / retry 与 Provider 0 次计量成立；但 telemetry 包装位于裸
  `Provider.generateJson`，Provider 返回后立即写 `success=true`，早于
  AgentRunner JSON / Schema / 语义校验和服务层 `prepareDraftText`。
- 复审实验：Composer 返回 `{ invalid: true }`，任务实际以
  `AGENT_OUTPUT_INVALID` 失败；该调用日志实际为 `success=true /
  errorCode=null`。Writer 文本过短 / 超长同样会落入此路径。
- 发 REV-02：计量边界改为完整 AgentRunner + 业务 accepted 校验；成功才写
  success，Agent / 业务校验失败写 failure 并保留 callMetadata；仍保证每次实际
  Provider 调用恰好一条日志，不改变已通过的 task_contexts。

**C1-C-G-REV-02 Agent 校验边界计量（本地复审通过）**

- `withLlmCallTelemetry` 改为 `createAgentCallTelemetry({ provider, db, taskId })`
  （`packages/workflow/src/chapter/c1-telemetry.ts`）。包装后的 Provider 只把每次
  实际 `generateJson` 的 stage / provider / model / usage / latency / 是否 accepted
  收集到内存，**不写日志**；日志由服务的 accepted 边界提交：
  - Composer：`composeNovelChapterContractWithSnapshot` 在
    `runNovelChapterComposer`（AgentRunner JSON / Schema 校验 + Composer 语义
    校验）成功后 `commitSuccess()`，抛错时 `commitFailure(error)`；
  - Writer：`composeNovelChapterDraftWithSnapshot` 在 AgentRunner 与
    `prepareDraftText` 都成功后 `commitSuccess()`，任一失败 `commitFailure(error)`；
  - `AgentOutputInvalidError`、业务 `AGENT_OUTPUT_INVALID`、Provider error 统一
    `success=false` + 稳定 errorCode；失败沿用收集到的 Provider metadata
    （usage / latency），Provider 未返回时 usage 0、latency 本地测量；
  - 每次实际 Provider 调用恰好一条日志：Provider 层不写，服务边界只提交一次；
    输入校验在 Provider 前失败时收集为空，不写日志；已有合同 / 候选 Provider
    0 次时同样不新增；
  - telemetry 以可选第三参数传入 Composer / Writer 与两个持久化服务，公开输出
    DTO、路由、合同、candidate、Reviewer 入队与 task_contexts 均未改。
- 测试：原 24 条保留，新增 6 条真实 PostgreSQL / workflow：Composer 返回
  `{invalid:true}` → 1 条 failure `AGENT_OUTPUT_INVALID` 且 metadata 非 0；
  Schema 通过但语义无效 → 1 条 failure；Writer 正文过短 / 超长 → Composer
  success + Writer failure，无 candidate / review；Story Bible 链在 Provider 前
  损坏 → Provider 0 次、0 条日志；Writer Provider 超时 → 1 条 failure 且
  `callMetadata` 的 usage / latency 原样保留。
- 回归：workflow 1014 → **1020**，全量 2239 → **2245**（15 / 10 / 95 / 132 /
  1020 / 907 / 66），八段 E2E **251**，空库 **24 / 33 / 35 / 101**；
  无 migration / API / UI / Coordinator / ToolWorkflow。
- 灵敏度：① 恢复 Provider 层提前 success → 新增边界用例 5 条失败；② 删除
  `AGENT_OUTPUT_INVALID` 的 failure 日志 → 4 条失败；③ Provider 与服务边界同时
  写 → 日志数量唯一性用例 3 条失败；均还原后 30/30。
- Codex 独立复审：30/30、全量 **2245**、八段 E2E **251**、空库
  **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check 通过。
  Provider 层只收集 call metadata，Composer 在 JSON / Schema / 语义校验后、
  Writer 在 AgentRunner 与 `prepareDraftText` 后提交 success；校验失败写 failure
  并保留 metadata，输入前置失败不写日志，调用数量不重复。
- 上一轮 invalid Composer 实验现得到 1 条 `AGENT_OUTPUT_INVALID` failure，
  不再提前记 success。C1 task_contexts 与 legacy 路径回归保持通过。
- 下一步 C1-C-H：通过现有章节工作台做绑定 Work 的真实浏览器用户路径 E2E。

**C1-C-H 绑定作品章节写作浏览器 E2E（本地复审通过）**

- 范围：只补浏览器 E2E 与测试夹具 / mock 模式；不新增生产 API / 页面 /
  Coordinator / ToolWorkflow，不生成正式 ChapterVersion，无 migration。
- 浏览器用户路径（`apps/web/e2e/chapter-workbench-c1.spec.ts`）：

  1. 夹具用正式服务造 completed planning run、七类 approved 链、正式 binding
     与 Story Bible v1（复用 `seedBoundPlanningRun`）；
  2. 作者在 Work 里按现有章节表单创建与 approved Chapter Outline 同号的
     Chapter（`POST /api/works` 建 Work，章节仍是浏览器表单）；
  3. 打开现有章节工作台，按现有表单提交生成（目标字数 / 语气等字段不变）；
  4. Worker 把 `chapter.draft` 路由到 C1（binding 作者校验，legacy Planner /
     Writer / validate 步骤 no-op）；
  5. 页面轮询 `task-progress` 到「已完成」，`workbench-notice` 显示「生成完成，
     候选已保存」；
  6. 打开候选：C1 Writer 正文、字数（与 DB `chapter_candidates.word_count`
     一致）、结构化计划（goal / mustInclude / 场景地点来自 approved outline
     与 Story Bible 节点）；
  7. `chapter.review` 任务与候选同事务入队，Worker 消费后审阅区显示
     「未发现结构性问题」；
  8. 既有采纳 / 编辑 / 定稿入口保持原样，本卡不新增这些业务。

- Worker Mock 模式（`apps/worker/src/config.ts` + `packages/workflow/src/chapter/mock.ts`）：
  - 新增 `CHAPTER_MOCK_MODE`：默认 `a1-legacy`，既有 A1 行为不变；
    `mock-c1-chapters` 额外按 Agent 系统提示身份分派——`novel.composer`
    复用正式 `buildNovelChapterComposerMockOutput`，`writer.chapter` 返回正常
    正文，planner / reviewer / summarizer 分支不变；
  - 分派只看 Agent 身份与本次输入，不按调用次数、时间或随机值切换；
  - Writer 失败开关：仅当 Writer 合同目标含 C1 固定标记（`按已批准大纲推进`）
    且请求 `style.tone` 精确等于 `e2e-writer-failure` 时返回过短正文，
    触发正式 `prepareDraftText` 校验失败；legacy 合同不受影响，生产 Provider
    不读该字段。
- 夹具（`apps/web/e2e/novel-c1-chapter-fixture.ts`）：
  - 七类 approved 链、completed run、binding、Story Bible v1 全部走正式服务，
    不开生产测试后门；
  - 只读 approved Chapter Outline 取章节号 / 标题供浏览器创建；
  - 两个失败场景使用测试侧显式状态操作，并只在测试库生效：
    Story Bible 当前版本漂移（显式关闭 `story_bibles` USER 触发器后把
    `current_version` 指向不存在版本）、同一 task 重新入队（显式关闭
    `generation_tasks` 终态触发器，模拟 Worker 在候选提交后租约丢失被重新
    领取的既有幂等重试路径）。
- 失败语义（不回退、不静默成功）：
  - Composer 在 Provider 前失败（章节号不在 approved outline）→
    `AGENT_INPUT_INVALID`，无合同 / 候选、0 条 `llm_call_logs`；
  - Writer 失败（正文过短）→ `AGENT_OUTPUT_INVALID：步骤 persist_candidate
    执行失败`，合同保留在 DB、无候选、章节仍 `drafting`，清空失败开关后可用
    新任务重试成功；
  - Story Bible 当前版本漂移 → `WORKFLOW_INTERNAL_ERROR：步骤 assemble_context
    执行失败`，无候选、0 条日志；
  - 三种失败页面都不出现成功绿条，也不自动回退 legacy。
- 回归：workflow 1020 → **1023**（3 条 Mock 模式单测：Composer 输出过正式语义
  校验、Writer 正文与失败开关、legacy 模式不响应 `novel.composer`）；
  worker 66 → **67**（`CHAPTER_MOCK_MODE` 缺省 / 显式 / 非法值）；
  全量 2245 → **2249**（15 / 10 / 95 / 132 / 1023 / 907 / 67）；
  E2E 八段 **251** → 九段 **261**（第九段 `@c1-writing` 10 条）；空库
  **24 / 33 / 35 / 101**；lint / typecheck / format / build 全 0。
- 灵敏度：① 强制已绑定 Work 走 legacy → 第 1 条失败（2–10 因 serial 跳过）；
  ② C1 失败自动回退 legacy → 第 5 条失败，第 6 条保持通过（回退仍复用已冻结
  C1 合同，确定性 Writer 失败在 legacy Writer 上同样触发，无可观察假成功）；
  ③ 删除 Reviewer task 自动入队 → 第 3 条失败；均还原后 10/10。
- Codex 独立复审：全量 **2249**、九段 E2E **261**（`@c1-writing` 10/10）、
  空库 **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check
  全部通过。独立 Worker 使用 `mock-c1-chapters`，默认 A1 mode 未改变。
- 绑定 Work 的真实用户路径、Reviewer UI、幂等复用、C1 失败无 legacy 假成功、
  未绑定 legacy、安全与移动端均成立。E2E 新增截图和临时凭据已清理。

**C1-D-A Work 级 Story Memory 只读快照（首次复审不通过；REV-01 Trae 实现完成，待本地复审）**

- 入口：`packages/workflow/src/novel/story-memory-snapshot.ts` 的
  `buildStoryMemorySnapshot(db, { authorId, workId, maxChapters })`。
  只读服务：不开 Agent、不写 Story Bible / Entity / WorkSetting、不接
  Coordinator / HTTP / UI，无 migration。
- 同一快照：所有读取放在**同一个** `RepeatableRead` 事务内，依次校验 /
  读取 Work（`id + authorId`）、Story Bible header（同 Work / author）、
  `currentVersion` 对应版本、`novel_run_work_bindings`、七类 approved source
  refs、当前版本 nodes、当前版本摘要、accepted current-version facts；
  不先读 header 再另开事务读 summaries / facts。
- 返回 8 字段白名单：
  `workId / storyBibleId / storyBibleVersionNo / storyBibleNodes /
  sourceRevisions / finalizedChapters / acceptedFacts / truncated`。
  不含 prompt、模型原始响应、Key / Cookie、正文全文或租约。
- 节点：按 `nodeType / ordinal / nodeKey` 升序；`metadata` 只透传对象，
  非对象归一为空对象；未知 nodeType 视为链损坏。
- source refs：七类 `(artifactId, revisionNo)` 必须仍指向同一 run / author 的
  approved 当前 revision，顺序固定为 concept / world / characters / plot /
  master_outline / volume_outline / chapter_outline。
- finalizedChapters：同一 Work 且 `status='finalized'`，`chapterNo` 升序
  （`chapterNo` 相同再按章节 id）；INNER JOIN 该章最大 `version_no` 的正式
  版本摘要，所以旧摘要、只有旧版本摘要的章节、未定稿章节与候选正文都不进入；
  DTO 只含 `chapterId / chapterNo / title / versionId / versionNo / summaryId /
  summary / summaryCreatedAt`。
- acceptedFacts：`decision='accepted'`（rejected / undecided / 无决定不进）、
  决定与候选 source version 一致、候选 run succeeded 且同 Work / 章节、
  fact 来源版本等于该章当前最新正式版本（stale 不进）、章节必须落在同一
  `included` CTE（已定稿 + 当前版本有摘要 + 未被截断）。排序
  `chapterNo / createdAt / candidateId` 升序。
- 截断：`maxChapters` 必须安全正整数（否则 `VALIDATION_FAILED`），超过
  `MAX_STORY_MEMORY_CHAPTERS = 100` 时 clamp；facts 上限
  `MAX_STORY_MEMORY_FACTS = 500`；`COUNT(*) OVER()` 在 LIMIT 前统计，
  任一被截断即 `truncated=true`，章节与 facts 使用同一稳定顺序，重复调用一致。
- 错误语义：非法 UUID / 跨作者 / Work 不存在 / 无 Story Bible →
  `NOVEL_STORY_BIBLE_NOT_FOUND`；`currentVersion` 不是最大版本、版本行缺失、
  binding 归属不符、七类 refs 漂移 / 非 approved / 非当前 revision、
  当前版本无节点、nodeType 非法 → `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`。
- 零写入：成功与失败路径都不写 `task_contexts` / audit / 任何数据库行。
- 测试：`packages/workflow/test/story-memory-snapshot.test.ts` 13 条真实
  PostgreSQL，覆盖白名单、accepted / rejected / undecided、stale fact、
  未定稿、旧摘要、跨 Work、稳定排序、显式截断、截断稳定 / clamp、
  版本与 refs 损坏、跨作者 404、零写入与 DTO 泄漏、`maxChapters` 校验。
- 回归：workflow 1023 → **1036**、全量 2249 → **2262**
  （15 / 10 / 95 / 132 / 1036 / 907 / 67）、九段 E2E **261** 回归、
  空库 **24 / 33 / 35 / 101**；lint / typecheck / format / build 全 0。
- 灵敏度：① 删除 `decision='accepted'` 过滤 → 第 2 条失败；
  ② 去掉"当前最新正式版本" → 第 3 / 5 条失败；
  ③ 颠倒章节 / facts 稳定排序 → 第 7 / 8 条失败；均还原后 13/13。
- 未做：Continuity / Librarian / Reviewer Agent、Story Bible 写回、
  Entity / WorkSetting 投影、Coordinator / ToolWorkflow / HTTP API / UI。
- **首次 Codex 本地复审不通过**：13/13、同 RepeatableRead 快照、Story Bible /
  source refs / nodes、summary 投影和大部分 fact 过滤成立；但 facts 查询复用了
  `JOIN chapter_summaries` 的 `included` CTE。复审实验构造“finalized chapter
  v1 + accepted current-version fact + 暂无 summary”，实际 `finalizedChapters`
  与 `acceptedFacts` 都为空，后者不符合卡面。
- 发 REV-01：把 eligible finalized chapters、current summary projection、
  accepted facts 三者解耦；facts 只用 selected eligible chapters，不要求 summary；
  `truncated` 同时反映章节选择与事实上限。仍不接 Coordinator / ToolWorkflow。

**C1-D-A-REV-01 facts / summaries 解耦（本地复审通过）**

- 失败根因：`loadAcceptedFacts` 的 `included` CTE 复用了 `finalizedChapters`
  的 `JOIN chapter_summaries`，于是“已定稿 + 当前正式版本有 accepted fact +
  暂无摘要”的章节其 fact 被静默丢弃；卡面 facts 过滤从未要求摘要存在。
- eligible finalized 章节集合（`countEligibleChapters` + 两个查询内同名 CTE）：
  只按 `work_id` + `status='finalized'` 选取，`ORDER BY chapter_no, id`，
  `LIMIT maxChapters`；**不 JOIN 摘要、不 JOIN 版本**，是章节选择与截断的
  唯一顺序来源。
- 两个独立子集：
  1. `finalizedChapters` = eligible 前若干章 INNER JOIN 当前最新正式版本的
     `chapter_summaries`；当前版本没有摘要的章节不出现，旧版本摘要不顶替，
     也不使用 LEFT JOIN 伪造空摘要；
  2. `acceptedFacts` = eligible 前若干章 JOIN 候选 / run / accepted decision /
     来源版本，`source version = 当前最新正式版本`；**不要求摘要存在**。
- 截断与 `truncated`：
  `truncated = eligible finalized 总数 > min(总数, maxChapters) 或
  accepted facts 总数 > MAX_STORY_MEMORY_FACTS(500)`；
  章节与 facts 共用同一 eligible 顺序，被截断章节的 fact 不出现；
  `maxChapters` 仍必须是安全正整数并 clamp 到 100。
- 不变项：同一 RepeatableRead 事务、8 字段白名单 DTO、nodes / source refs /
  错误语义 / 零写入全部保持；`payload` 仍只映射安全结构化字段。
- 测试：原 13 条全部保留，新增 6 条真实 PostgreSQL——
  无摘要 fact 进入、补摘要后仍不重复、部分无摘要、截断章节无摘要 fact 不泄漏、
  截断章节无摘要时 `truncated` 仍正确、rejected / undecided / stale 仍排除。
- 回归：workflow 1036 → **1042**、全量 2262 → **2268**
  （15 / 10 / 95 / 132 / 1042 / 907 / 67）、九段 E2E **261** 回归、
  空库 **24 / 33 / 35 / 101**；lint / typecheck / format / build 全 0。
- 灵敏度：① facts CTE 恢复 summary JOIN → 第 14 / 16 / 18 条失败；
  ② facts 忽略 selected set（去掉 LIMIT）→ 第 8 / 17 / 18 条失败；
  ③ `finalizedChapters` 改 LEFT JOIN 伪造空摘要 →
  第 5 / 14 / 15 / 16 / 18 条失败；均还原后 19/19。
- 未做：Continuity / Librarian / Reviewer Agent、Story Bible / Entity /
  WorkSetting 写回、Coordinator / ToolWorkflow / HTTP API / UI、migration。
- **Codex 本地复审通过（2026-11-15）**：独立复跑 Story Memory **19/19**、
  全量 **2268**（15 / 10 / 95 / 132 / 1042 / 907 / 67）、九段 E2E **261**、
  空库 **24 / 33 / 35 / 101** 与 `format:check` / lint / typecheck / build /
  whitespace check。无摘要 accepted fact、补摘要、部分无摘要、截断与
  rejected / undecided / stale 排除均符合契约；未发现新缺陷。下一步
  C1-D-B 只实现 `novel.continuity@1.0.0` 严格 Agent 契约与确定性 Mock，
  不接 DB 服务 / Runtime / ToolWorkflow / HTTP / UI。

**C1-D-B Continuity Agent 契约与确定性 Mock（首次复审不通过；REV-01 待执行）**

- 身份：`novel.continuity@1.0.0`；`continuity.review` 仅作常量
  `NOVEL_CONTINUITY_FUTURE_TOOL_NAME` 预留，不注册、不在
  `NOVEL_ALLOWED_TOOLS`、不进入 Agent 定义（Agent 无 `allowedTools` 字段）。
- 输入（`NovelContinuityInput`）顶层恰好三字段：
  `chapter{id, chapterNo, title}`、`draft(1..200000)`、
  `storyMemory{storyBibleVersionNo, storyBibleNodes(1..10000),
  finalizedChapters(0..100), acceptedFacts(0..500), truncated}`。
  `storyMemory` 直接复用 Story Memory 快照的安全投影 DTO（节点 / 摘要 /
  fact 字段一一对应）；顶层或嵌套未知字段、prompt / provider / model /
  Key / Cookie / DB 行 / 租约 / source artifact UUID 一律按 Schema 拒绝。
  `draft` 只存在于本次模型请求与返回校验上下文，不写 URL / localStorage /
  日志 / 数据库。
- 输出（`NovelContinuityOutput`）恰好三字段：
  `passed`、`memoryTruncated`、`issues(0..20)`；每条问题含
  `severity(high|medium|low)`、
  `category(realm|power|resource|item|knowledge|timeline|foreshadow)`、
  `evidence(1..300)`、`explanation(1..500)`、`suggestion(1..500)`、
  `relatedFactIds(0..20)`、`relatedNodeKeys(0..20)`、
  `relatedChapterNos(0..20)`。只报问题：不改写正文、不自动采纳、不新增事实、
  不输出下一步动作。
- 七类语义：realm 境界跳跃 / 降级无依据；power 战力与境界或力量规则不符；
  resource 资源消耗 / 余额 / 来源不符；item 物品归属 / 获得前置 / 使用状态
  矛盾；knowledge 人物知道其尚未获知的事实；timeline 因果 / 故事时间 /
  叙事顺序矛盾；foreshadow 伏笔状态与计划回收进度矛盾。
- 代码侧语义门禁（Schema 之外独立执行）：
  1. `evidence.trim()` 非空且是本次 `draft` 的真实连续子串；
  2. `explanation` / `suggestion` trim 非空，且走
     `containsUnsafePlainText` 拒绝 HTML / Markdown / SQL / Prisma / 路径 /
     shell / 工具名 / prompt / provider / model / 正式写入意图；
  3. `passed === (issues.length === 0)`；
  4. `memoryTruncated === storyMemory.truncated`；
  5. 相同 `category + evidence.trim()` 不重复；
  6–8. 三类引用分别逐个命中本次投影（`candidateId` / `nodeKey` /
     `chapterNo`）；
  9. 引用数组内部去重，重复引用视为越界直接拒绝，不静默去重；
  10. 任一失败统一 `AGENT_OUTPUT_INVALID`，错误只含路径与固定原因，
      不回显正文 / 引文 / 建议 / 事实内容；运行入口在语义失败时保留
      provider / model / usage / latency 安全元数据。
- 确定性 Mock（`createNovelContinuityMockProvider`）：
  不联网、不读 Key / 时钟 / 随机数，同一输入 byte-equivalent；
  evidence 取 draft 第一段非空白连续文本（≤120 字）；
  按 `chapterNo % 7` 七类全覆盖输出一条问题；
  引用只取本次投影首项，无则空数组；`memoryTruncated` 原样跟随；
  输出必须通过同一 Schema 与语义校验；只是测试替身，不进入生产 Provider
  分派，也不新增 Worker 环境变量。
- 测试：`packages/workflow/test/novel-continuity-agent.test.ts` 23 条纯内存，
  覆盖 Manifest / 输入未知字段 / 七类 / 伪造与空白 evidence / 危险文本 /
  passed / truncated / 重复问题 / dangling 与重复引用 / Mock 确定性与七类
  覆盖 / 安全元数据 / Provider 0 次调用。
- 回归：workflow 1042 → **1065**、全量 2268 → **2291**
  （15 / 10 / 95 / 132 / 1065 / 907 / 67）、九段 E2E **261** 回归、
  空库 **24 / 33 / 35 / 101**；lint / typecheck / format / build 全 0。
- 灵敏度：① 去掉 evidence 子串校验 → 第 10（及依赖伪造引文的 21）条失败；
  ② 去掉三类引用白名单 → 第 14 / 15 / 16 条失败；
  ③ 去掉 `memoryTruncated` 一致性校验 → 第 12 条失败；均还原后 23/23。
- 未做：Continuity DB 输入装配 / 结果持久化 / Runtime 工具 / allowedTools、
  Librarian 与 Story Bible / Entity / WorkSetting 写回、自动改写与处置、
  API / UI / 新浏览器 E2E、RAG / 图谱、migration。
- **首次 Codex 本地复审不通过**：合法输入、七类输出、语义门禁与确定性 Mock
  成立，原 23 条测试通过；但 `runNovelContinuity` 在 `AgentRunner.run`
  完成输入 Schema 校验前调用 `resolveNovelContinuityContext(input)`，直接
  解引用 `input.storyMemory.acceptedFacts` 等字段。复审实验传入 `{}` 实际得到
  `TypeError: Cannot read properties of undefined (reading 'acceptedFacts')`；
  `storyMemory=null`、数组为 `null` 或缺少字段同样不会返回卡面要求的
  `AGENT_INPUT_INVALID`。发 REV-01：先让 AgentRunner 校验输入，再构造语义
  上下文；补缺失 / `null` / 畸形嵌套结构且 Provider 0 次的回归，其他输出门禁、
  Mock、Runtime 边界不变。

**C1-D-B-REV-01 输入校验顺序（本地复审通过）**

- 修复：`runNovelContinuity` 现在严格按顺序执行——
  1. `runner.run(NOVEL_CONTINUITY_AGENT, input, options)`：输入 Schema 失败由
     AgentRunner 原生抛 `AGENT_INPUT_INVALID`，Provider `generateJson` **0 次**；
  2. 输入通过且 Provider 输出符合输出 Schema 后，才在 `try` 内调用
     `resolveNovelContinuityContext(input)` 并执行 evidence / 引用 /
     truncated 语义门禁；
  3. 语义失败仍为 `AGENT_OUTPUT_INVALID`，错误只含路径与固定原因，并保留
     provider / model / usage / latency。
- 不变：`continuityInputSchema`、七类输出、Mock、`continuity.review` 常量与
  `NOVEL_ALLOWED_TOOLS` 均未改动；公开签名不变，上下文构造仍可独立调用；
  没有新增 catch 吞错、默认输入回退或 TypeError → 成功映射。
- 回归：原 23 条全部保留；新增表驱动 9 类畸形输入——
  `{}`、缺 `storyMemory`、`storyMemory=null`、`acceptedFacts=null`、
  `storyBibleNodes=null`、缺 `storyBibleNodes`、`finalizedChapters=null`、
  `acceptedFacts` 元素 `null`、`storyBibleNodes` 元素 `null`；
  每例断言错误码恰为 `AGENT_INPUT_INVALID`、`error.name !== 'TypeError'`、
  Provider 0 次、错误信息不含注入哨兵值；另加合法输入 + 伪造 evidence
  仍 `AGENT_OUTPUT_INVALID` 且 `$.issues[0].evidence` + callMetadata 保留。
- 回归数字：workflow 1065 → **1067**、全量 2291 → **2293**
  （15 / 10 / 95 / 132 / 1067 / 907 / 67）、九段 E2E **261** 回归、
  空库 **24 / 33 / 35 / 101**；lint / typecheck / format / build 全 0。
- 灵敏度：把 `resolveNovelContinuityContext` 挪回 `runner.run` 之前 →
  第 24 条退回 `TypeError` 失败；恢复后 25/25。
- **Codex 本地复审通过（2026-11-15）**：独立复跑 25/25、全量 **2293**、
  九段 E2E **261**、空库 **24 / 33 / 35 / 101** 与 lint / typecheck /
  format / build / whitespace check。入口顺序为 `runner.run` →
  `resolveNovelContinuityContext` → 语义校验；原 TypeError 实验现稳定返回
  `AGENT_INPUT_INVALID` 且 Provider 0 次。未发现新缺陷。下一步 C1-D-C
  只做 Continuity 候选只读输入装配与纯调用服务，不持久化问题结果、不接
  Runtime / ToolWorkflow / API / UI。
- 未做：Continuity DB 输入装配 / 结果持久化 / Runtime 工具 / allowedTools、
  Librarian 与写回、自动改写与处置、API / UI / 新浏览器 E2E、RAG / 图谱、
  migration。

**C1-D-C Continuity 候选输入装配与纯调用（首次复审不通过；REV-01 待执行）**

- 入口：`packages/workflow/src/novel/continuity-service.ts` →
  `reviewNovelChapterCandidateContinuity(db, input)`；`input` 为
  `authorId / workId / chapterId / candidateId / maxChapters? / provider`，
  `authorId` 只能来自会话。默认 `DEFAULT_CONTINUITY_MAX_CHAPTERS = 50`，
  非安全正整数由快照服务抛 `VALIDATION_FAILED`，超过上限由快照服务 clamp。
- 同事务装配：`db.$transaction(..., { isolationLevel: 'RepeatableRead' })`
  内按顺序完成
  1. `work.findFirst({ id: workId, authorId })`；
  2. `chapter.findFirst({ id: chapterId, workId })`；
  3. `chapterCandidate.findFirst({ id: candidateId, workId, chapterId,
     status: 'candidate' })`，候选正文只作为本次 `draft`；
  4. 复用同事务的 `buildStoryMemorySnapshotInTransaction(tx, { authorId,
     workId, maxChapters })`：当前 Story Bible 版本 + 七类 approved current
     refs + 章节摘要 + accepted facts，禁止先读候选再另开事务读记忆；
  5. 组装现有严格 `NovelContinuityInput`（顶层恰好
     `chapter / draft / storyMemory`）。
- 快照重构：`story-memory-snapshot.ts` 公开入口改为
  `buildStoryMemorySnapshot(db, input)` 包一层 `RepeatableRead` 事务后委托
  `buildStoryMemorySnapshotInTransaction(tx, input)`；公开行为、8 字段 DTO、
  错误码与 19 条既有测试全部不变，新函数只从模块导出、不进
  `src/index.ts`。
- 调用边界：只读事务提交后才执行
  `runNovelContinuity(new AgentRunner(provider), input, { temperature: 0 })`；
  Schema / evidence / 引用 / truncated 语义仍由 Agent 层校验。Provider error、
  `AGENT_INPUT_INVALID`、`AGENT_OUTPUT_INVALID` 原样传播；不自动采纳 / 改写 /
  重试 / 取消，不写数据库、审计、`task_contexts`、`llm_call_logs`。
- 返回 12 字段白名单 DTO：`workId / chapterId / candidateId / chapterNo /
  storyBibleId / storyBibleVersionNo / passed / memoryTruncated / issues /
  provider / model / usage`；不含候选正文全文、prompt、原始响应、Key /
  Cookie、租约、任务行。
- 错误语义（全部门禁在 Provider 之前）：
  - 畸形 / 跨作者 Work、无 Story Bible → `NOVEL_STORY_BIBLE_NOT_FOUND`；
  - Chapter 不属于 Work、Candidate 不属于 Work + Chapter、随机 id、
    已 adopted 候选 → `CHAPTER_CANDIDATE_NOT_FOUND`（404）；
  - Story Bible / source refs / nodes 损坏 → `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`；
  - `maxChapters` 非法 → `VALIDATION_FAILED`。
- 测试：`test/novel-continuity-service.test.ts` 20 条真实 PostgreSQL——
  白名单与快照投影、draft 只来自候选、引用取快照首项、`maxChapters`
  缺省 / 过小 / 0、跨作者、畸形 work / author / chapter / candidate id、
  Work 不存在、无 Story Bible、Chapter 不属于 Work、Candidate 属于另一章、
  随机 candidate、adopted 候选、currentVersion 漂移、source refs 类型漂移、
  Provider error 原样传播且 1 次、伪造 evidence → `AGENT_OUTPUT_INVALID`
  且 1 次、200000 字上界成功、成功与失败零写入。零写入比较
  Story Bible 三表、chapter_candidates（含正文）、`task_contexts`、
  `audit_logs`、`llm_call_logs` 前后计数与行快照。
- 回归数字：workflow 1067 → **1087**、全量 2293 → **2313**
  （15 / 10 / 95 / 132 / 1087 / 907 / 67）；静态与 build 全 0。
- 灵敏度：① Candidate 查询去掉 `chapterId` → 第 12 条失败；② 状态过滤接受
  adopted → 第 14 条失败；③ DTO 临时加入候选正文 → 第 1 / 2 / 19 条失败；
  三项还原后三文件 64/64。
- 未做：问题结果持久化 / Runtime 工具 / allowedTools、自动采纳 / 改写 /
  处置、API / UI / 新浏览器 E2E、Coordinator / Worker 接线、RAG / 图谱、
  migration。
- **首次 Codex 本地复审不通过**：64 条定向测试（Continuity Agent 25 +
  Story Memory 19 + Continuity Service 20）全部通过，合法候选、同事务装配、
  12 字段 DTO、跨章节 / 跨作者门禁、Provider error / 语义失败与零写入主链
  成立；但 `reviewNovelChapterCandidateContinuity` 用
  `input.maxChapters ?? DEFAULT_CONTINUITY_MAX_CHAPTERS` 处理缺省值，
  显式 `null` 被错误当成“未提供”，复审实验实际成功调用 Agent 并返回结果。
  卡面要求所有非安全正整数统一 `VALIDATION_FAILED` 且 Provider 0 次。
  发 REV-01：只有 `undefined` 使用默认 50；`null`、字符串、`NaN`、
  `Infinity`、0、负数、小数全部进入 Story Memory 的校验并稳定失败。
  不改同事务装配、身份门禁、DTO、Agent 或调用边界。

**C1-D-C-REV-01 `maxChapters` 缺省与非法值分流（本地复审通过）**

- 失败根因：`input.maxChapters ?? DEFAULT_CONTINUITY_MAX_CHAPTERS` 把显式
  `null` 当成“未提供”，静默使用默认 50；复审实验 `maxChapters: null`
  返回成功结果并真实调用了 Provider。
- 修复：只有 `undefined`（省略或显式 undefined）使用默认 50；其余值
  （`null`、字符串、布尔、对象、`NaN`、`±Infinity`、0、负数、小数）
  原样交给 Story Memory 既有 `normalizeMaxChapters`，统一
  `VALIDATION_FAILED` 且 Provider 0 次。服务层不复制长度校验、不 catch
  成默认值、不回退默认 50。
- 不变：同事务候选 + Story Memory 装配、12 字段 DTO、身份门禁、Agent /
  Mock、`temperature: 0` 调用边界、零写入、错误码集合均未改动。
- 新增回归（保留原 20 条，共 23 条真实 PostgreSQL）：
  1. 省略 / 显式 `undefined` → 默认 50、Provider 1 次、
     `memoryTruncated=false`，并断言 `DEFAULT_CONTINUITY_MAX_CHAPTERS === 50`；
  2. 表驱动非法值 `null` / `'50'` / `true` / `{}` / `NaN` / `Infinity` /
     `-Infinity` / 0 / -1 / 1.5 → 逐例 `VALIDATION_FAILED`、Provider 0 次、
     Story Bible 三表 / 候选行 / `task_contexts` / `audit_logs` /
     `llm_call_logs` 快照不变；
  3. 表驱动合法值 1 / 50 / 101 / `Number.MAX_SAFE_INTEGER` → 均可调用、
     Provider 1 次；3 个已定稿章节下 1 → `memoryTruncated=true`，
     50 / 101 / MAX 安全整数 → false（>100 由快照服务 clamp，不报错）。
- 回归数字：workflow 1087 → **1090**、全量 2313 → **2316**
  （15 / 10 / 95 / 132 / 1090 / 907 / 67）；静态与 build 全 0。
- 灵敏度：恢复 `input.maxChapters ?? DEFAULT_CONTINUITY_MAX_CHAPTERS` →
  第 22 条 `null` 用例失败（`expected VALIDATION_FAILED, but the call
  resolved`）；还原后 23/23。
- 未做：修改 Story Memory 的 `maxChapters` 规则、结果持久化 / API / UI /
  Runtime / Coordinator / Worker 接线、自动改写 / 采纳 / 重试、migration。
- **Codex 本地复审通过（2026-11-16）**：独立复验
  `maxChapters: null` 现返回 `AuthError / VALIDATION_FAILED`，Provider 0 次；
  `undefined` 仍默认 50，合法值 1 / 50 / 101 / MAX_SAFE_INTEGER 的
  clamp / truncated 行为保持一致。独立复跑三组定向 **67/67**、全量
  **2316**、九段 E2E **261**、空库 **24 / 33 / 35 / 101** 与 lint /
  typecheck / build / format / whitespace check，未发现新缺陷。下一步
  C1-D-D-A 只建立 Continuity 审阅持久化表结构与数据库约束，不接服务 /
  Worker / API / UI。

**C1-D-D-A Continuity 审阅持久化表结构与约束（首次复审不通过；REV-01 待执行）**

- 迁移：`packages/db/prisma/migrations/20261116100000_c1d_d_a_continuity_review_persistence`；
  不改历史 migration，无服务 / Provider / API / UI / Worker / Coordinator /
  Runtime / ToolWorkflow，无新错误码。
- `novel_continuity_review_runs`：一次候选 Continuity 审阅。
  - 归属三件套 + `story_bible_id / story_bible_version_no`；
  - `source_revisions` JSONB 只允许七类 `{artifactType, artifactId, revisionNo}`，
    0..7 项且类型不重复（INSERT guard 校验）；两个 digest 必须是 64 位小写 hex；
  - Agent 身份固定 `novel.continuity@1.0.0`；
  - 结论自洽 CHECK：`succeeded` ⇔ `passed` / `finished_at` 非空且 `error_code`
    为空；`passed=true` ⇔ `issue_count=0`，`passed=false` ⇔ 1..20；
    `running / failed` ⇒ `passed IS NULL` 且 `issue_count=0`；`failed` 必须有
    `error_code`；
  - `UNIQUE(candidate_id, input_digest)`：同输入幂等，失败重试复用同一行；
  - 复合外键：`(chapter_id, work_id) → chapters`、
    `(candidate_id, chapter_id, work_id) → chapter_candidates`、
    `(story_bible_id, work_id) → story_bibles`（迁移补 `story_bibles(id, work_id)`
    唯一索引）、`(story_bible_id, story_bible_version_no) →
    story_bible_versions(story_bible_id, version_no)`；
  - 受控 UPDATE：仅 `running → succeeded / failed`、`failed → running`；
    归属 / Story Bible 引用 / `source_revisions` 与摘要 / `input_digest` /
    Agent 身份 / `created_at` 不可变；`succeeded` 是终态，不可再改；DELETE 拒绝。
- `novel_continuity_review_issues`：结构化问题，append-only。
  - `(run_id, candidate_id, chapter_id, work_id)` 复合外键绑定到 run；
  - `UNIQUE(run_id, ordinal)`，ordinal 0..19 且必须等于现有问题数（从 0 连续）；
  - 只有 `succeeded` 且 `passed=false` 的 run 允许 INSERT；
  - severity / category 白名单，evidence 1..300、explanation / suggestion 1..500
    且 `btrim` 后非空；
  - 三类引用数组各 0..20，组内重复由 INSERT guard 拒绝；
  - UPDATE / DELETE 一律拒绝；表中没有正文、prompt、原始响应、租约列。
- 测试：`test/novel-continuity-review-persistence.test.ts` 23 条真实 PostgreSQL
  （结论自洽 / 幂等 / 复合外键 / Story Bible 同源 / source_revisions 形状 /
  受控更新 / append-only / ordinal 连续 / 数组边界）。
- 空库计数：migrations **25**、tables **35**、triggers **39**、CHECK **116**
  （原 24 / 33 / 35 / 101）。
- 回归数字：workflow 1090 → **1113**、全量 2316 → **2339**
  （15 / 10 / 95 / 132 / 1113 / 907 / 67）；静态与 build 全 0。
- 灵敏度：删 candidate 复合外键 → 第 11 条失败；删 issue INSERT guard →
  第 18 条失败；删 issue immutable 触发器 → 第 22 条失败；恢复后 23/23。
- 未做：持久化服务 / Provider 接线 / 自动重试 / 采纳改写、API / UI / Worker /
  Coordinator / Runtime / ToolWorkflow、Prisma model 与 client、新错误码。
- **首次 Codex 本地复审不通过**：23/23 真实 PostgreSQL 测试、状态自洽、
  复合外键、Story Bible 同源、ordinal 连续、query guard 与 append-only 主链
  成立；但 issue INSERT guard 只校验 `ordinal = count(*)`，没有要求
  `count(*) < issue_count`，也没有事务提交时的实际行数核对。复审实验以
  `issue_count=1` 的 `succeeded + passed=false` run 连续插入 ordinal 0、1、2，
  三条全部成功，最终数据库中 `issue_count=1 / actualCount=3`。发 REV-01：
  即时 guard 增加 upper-bound，另加 `DEFERRABLE INITIALLY DEFERRED`
  constraint trigger，在事务提交时要求 succeeded+passed=false run 的实际
  issue 行数严格等于 `issue_count`；合法多问题测试需在同一事务内写入 run +
  全部 issue。

**C1-D-D-A-REV-01 issue_count 与明细一致性（本地复审通过）**

- 范围：只改尚未推送的 migration
  `20261116100000_c1d_d_a_continuity_review_persistence`，不新增 migration；
  不改持久化服务 / Provider / Worker / API / UI。
- 即时 upper-bound：`novel_continuity_review_issues_insert_guard` 读出 run 的
  `issue_count`（同时确认 `succeeded + passed=false`），要求
  `NEW.ordinal < issue_count`；`issue_count=1` 时最多只能写 ordinal 0，
  第二条立即拒绝，实际行数保持 1。
- 提交时 exact-count：新增
  `novel_continuity_review_runs_issue_count_guard` 与
  `CREATE CONSTRAINT TRIGGER novel_continuity_review_runs_issue_count_trigger
  AFTER INSERT OR UPDATE ... DEFERRABLE INITIALLY DEFERRED`；提交时对
  `succeeded + passed=false` 的 run 校验 `COUNT(issues) = issue_count`。
  同事务先写 run、再逐条写 issue 是允许的；少插整事务回滚（run / issue 均 0），
  多插由即时 guard 先拒；`passed=true / running / failed` 不参与该分支。
- 不变：issue 仍 append-only（UPDATE / DELETE 拒绝），`succeeded` run 仍是
  不可更新终态，不能靠事后改 `issue_count` 修复。
- 测试：`test/novel-continuity-review-persistence.test.ts` 23 → 28 条真实
  PostgreSQL；原 23 条保留，`passed=false` 的合法 run + issue 全部改为同事务
  写入，不关闭 / 不绕过 deferred trigger。新增第 24–28 条覆盖
  `issue_count=1/2` 的 1 条、2 条、少插回滚与
  `passed=true / running / failed` 不受影响。
- 空库计数：migrations **25**、tables **35**、triggers **40**、CHECK **116**。
- 回归数字：workflow 1113 → **1118**、全量 2339 → **2344**
  （15 / 10 / 95 / 132 / 1118 / 907 / 67）；静态与 build 全 0。
- 灵敏度：删 deferred exact-count 触发器 → 第 26 条失败；去掉即时
  upper-bound → 第 25 条失败；恢复并重建测试库后 28/28。
- 未做：持久化服务 / Provider 接线 / 自动重试 / 采纳改写、API / UI /
  Worker / Coordinator / Runtime / ToolWorkflow、Prisma model 与 client、
  新错误码、新 migration。
- **Codex 本地复审通过（2026-11-16）**：独立复跑数据库 **28/28**、
  全量 **2344**、九段 E2E **261**、空库 **25 / 35 / 40 / 116** 与
  lint / typecheck / build / format / whitespace check。上一轮 SQL 实验
  `issue_count=1` 第二条现被即时 guard 拒绝，数据库保持 1/1；
  `issue_count=2` 少插在提交时由 deferred trigger 整体回滚，精确 2 条成功。
  未发现新缺陷。下一步 C1-D-D-B 只做 Continuity 成功结果原子持久化服务，
  不引入 running / failed 生命周期、Worker / API / UI。

**C1-D-D-B Continuity 成功结果原子持久化服务（本地复审通过）**

- 新增 `packages/workflow/src/novel/continuity-review-store.ts`：
  `persistNovelChapterCandidateContinuityReview(db, { authorId, workId,
  chapterId, candidateId, maxChapters?, provider })`。
- 复用 C1-D-C：先把 `continuity-service.ts` 的装配抽成
  `prepareNovelChapterCandidateContinuityInput`，公开入口
  `reviewNovelChapterCandidateContinuity` 与新服务都调用它，不复制 Work /
  Chapter / Candidate / Story Bible / Story Memory 校验。
- 摘要：`source_revisions_digest = SHA-256(stableStringify(sourceRevisions))`；
  `input_digest = SHA-256(stableStringify({ agent name/version, work/chapter/
  candidate、正文、chapterNo/title、Story Bible id/version、seven refs、
  finalizedChapters / acceptedFacts / truncated、effective maxChapters }))`。
  两者均 64 位小写 hex；正文只用于摘要与 Provider 请求。
- 幂等：Provider 前按 `(candidate_id, input_digest)` 查 run；`succeeded` 命中
  直接读回 issues（按 ordinal），`deduplicated=true`、`usage=null`、Provider
  0 次；非 `succeeded` 同 digest 行按状态损坏处理，稳定
  `WORKFLOW_INTERNAL_ERROR`，不覆盖。未命中才
  `runNovelContinuity(..., { temperature: 0 })`。
- 原子提交：Provider 成功后进入 `runWorkWrite(db, workId, ...)`，事务内再查
  同 digest 处理并发唯一键竞争；没有才写 1 条 `succeeded` run（`passed /
  memory_truncated / issue_count` 来自校验输出，`provider / model` 来自真实
  调用，`source_revisions` 与两个 digest 用准备阶段值），再按 ordinal 0..N-1
  写全部 issue。run + issues 同事务；**不关闭 / 不绕过 / 不改写**
  `DEFERRABLE INITIALLY DEFERRED` exact-count 触发器；任一行失败整体回滚。
- 并发边界：允许两个并发调用都实际调用 Provider；Work 写锁 + 唯一键保证只
  持久化一套 run + issues，两个调用最终返回同一 `runId`；running claim /
  lease 留给后续生命周期卡。
- 失败零写入：Provider error / `AGENT_INPUT_INVALID` / `AGENT_OUTPUT_INVALID`
  原样传播，run / issue 均 0；`AGENT_OUTPUT_INVALID` 保留安全 callMetadata。
  本卡不创建 `running` / `failed` run。
- 安全 DTO 白名单：`runId / deduplicated / workId / chapterId / candidateId /
  chapterNo / storyBibleId / storyBibleVersionNo / passed / memoryTruncated /
  issueCount / issues / provider / model / usage`；不含正文、prompt、原始响应、
  Key / Cookie、source refs 原始 JSON、`input_digest`、租约或内部行。
- 无副作用：不改候选 / 章节 / 任务 / Story Bible / Entity / WorkSetting，
  不写 `audit_logs` / `task_contexts` / `llm_call_logs`；无 migration、无新错误码。
- 测试：`test/novel-continuity-review-store.test.ts` 18 条真实 PostgreSQL；
  workflow 1118 → **1136**、全量 2344 → **2362**
  （15 / 10 / 95 / 132 / 1136 / 907 / 67）；九段 E2E **261** 回归；
  空库 **25 / 35 / 40 / 116** 不变。
- 灵敏度：① 移除 Provider 前幂等读取 → 第 2 条 Provider 次数失败；
  ② 把正文塞进 DTO → 第 3 条泄漏失败；③ 少插最后一条 issue → deferred
  exact-count 在提交时报 `RestrictViolation`，第 1 条整体失败；恢复后 18/18。
- 未做：running / failed 生命周期、失败 run、租约 / attempt token / 重试；
  Worker / Coordinator / Runtime / ToolWorkflow；API / UI / 浏览器 E2E；
  问题处置 / 自动采纳 / 改写；Librarian、Story Bible / Entity / WorkSetting
  写回；RAG / 图谱、migration、推送远端。
- **Codex 本地复审通过（2026-11-16）**：独立复跑定向 **60/60**、
  全量 **2362**、九段 E2E **261**、空库 **25 / 35 / 40 / 116** 与
  lint / typecheck / build / format / whitespace check。同输入第二次 Provider
  0 次；并发同输入只落一套 run/issues 且返回同一 runId；Provider / Agent
  失败零写入；安全 DTO 与数据库均无正文 / prompt / raw / digest / source
  JSON / 租约。下一步 C1-D-D-C-A 只扩展 Continuity run 的 attempt / worker /
  lease / heartbeat 结构与数据库 guard，不接 claim 服务 / Worker / API。

**C1-D-D-C-A Continuity 审阅生命周期表结构（首次复审不通过；REV-01 待执行）**

- 修改**尚未推送**的 `20261116100000_c1d_d_a_continuity_review_persistence`，
  不新增 migration：同一批 Continuity 表在本地只保留一份权威定义，避免
  `running` 状态在两张定义里出现第二套规则。
- `novel_continuity_review_runs` 新增 5 列：`attempt_no int NOT NULL DEFAULT 1`、
  `attempt_token uuid NOT NULL DEFAULT gen_random_uuid()`、`locked_by text`、
  `lease_until timestamptz(3)`、`heartbeat_at timestamptz(3)`。
- 新增 5 个 CHECK：`attempt_no >= 1`；`locked_by` 为 NULL 或 btrim 后非空；
  `lock_presence`（running 三件套必须齐全）；`lock_absent`（succeeded / failed
  三件套必须全空）；`lease_order`（running 时 `lease_until > heartbeat_at`，
  且二者都不早于 `started_at`）。
- run guard 扩展（不新增第二份状态机）：
  - `attempt_no / attempt_token` 除 `failed → running` 外不可变；
  - `failed → running` 必须 `attempt_no` 精确 +1、`attempt_token` 换成不同 UUID、
    `started_at` 刷新；
  - `running` 期间 `locked_by` 不可变；`lease_until / heartbeat_at` 只能续租，
    必须 `clock_timestamp() < OLD.lease_until` 且不得缩短；
  - `running → succeeded / failed` 必须清空三个租约字段；
  - 原有 `succeeded` 终态、DELETE 拒绝、结论字段受控更新、归属 / digest /
    Agent 身份不可变全部保留。
- 未改动的既有规则：`outcome_check`、状态迁移白名单、issues 只允许写入
  `succeeded + passed=false`、即时 `ordinal < issue_count`、deferred
  exact-count 约束触发器、issue append-only。
- 时钟口径：Prisma 以 JS `Date` 写 `timestamptz` 会按本地时间产生小时级偏移
  （本轮实测 +8h），因此租约的写入与过期判断统一使用数据库
  `clock_timestamp()`；测试 fixture 也用 SQL 时间表达式。
- 测试：`test/novel-continuity-review-persistence.test.ts` 由 28 条扩到 **41 条**
  真实 PostgreSQL（既有 28 条 fixture 改为合法租约，新增 13 条）；
  `novel-continuity-review-store.test.ts` 18 条随结构更新断言后保持全绿。
  workflow **1149**、全量 **2375**、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**（同 migration 新增 5 个 CHECK）。
- 灵敏度：① 删除 token 轮换检查 → 第 39 条失败；② 删除 `lock_presence_check`
  → 第 30 条失败；③ 删除 `lock_absent_check` → 第 35 条失败；恢复后 41/41。
- 未做：claim / renew / fail / retry / takeover 服务；Provider 失败落库、
  Worker 接线、API / UI / Coordinator / Runtime / ToolWorkflow；问题处置 /
  自动采纳 / 改写；新 migration、RAG / 图谱、推送远端。
- **首次 Codex 本地复审不通过**：41 条既有数据库测试、租约完整性与次序、
  failed→running token 轮换、续租边界、终态清锁及 exact-count / append-only
  主链成立；但 `attempt_no` 仅设 DEFAULT 1，INSERT guard 没有强制新 run
  为首尝试。复审直接 SQL 新建 running 并显式写 `attempt_no=2` 实际成功；
  succeeded / failed 同样可伪造非 1。另本卡新增验收行错误复用了已有
  `AT-WF-622`。发 REV-01：所有 INSERT 强制 `attempt_no=1`，后续递增只能
  经 failed→running；同时把本卡验收行顺延为 623..632。

**C1-D-D-C-A-REV-01 新 run 首尝试强制（本地复审通过）**

- 修复点：`novel_continuity_review_runs_insert_guard` 的 `BEGIN` 最前面增加
  `IF NEW."attempt_no" <> 1 THEN RAISE EXCEPTION '新 continuity review run 的
  attempt_no 必须为 1'`。`DEFAULT 1` 保留为便利值，但不再是唯一防线。
- 覆盖三类 INSERT：`running` / `succeeded` / `failed` 新建 run 都只能从
  attempt 1 开始；省略列走默认 1，显式 1 同样通过；0 / 2 / 负数一律拒绝。
- 未改动：`attempt_no >= 1` CHECK、`attempt_token` 默认与轮换、`failed →
  running` 精确 +1、lease 续租 / 过期、终态清锁、状态迁移白名单、`succeeded`
  终态、DELETE 拒绝、issue 即时 upper-bound / deferred exact-count /
  append-only。无新 migration、无服务 / Worker / API / UI。
- 测试：persistence 41 → **45** 条真实 PostgreSQL；第 42 条用裸 INSERT 省略
  `attempt_no` 验证数据库默认 1；第 43 条显式 1；第 44 条 2 / 0 / -1 被拒且
  run 行数为 0、错误信息只含固定文案（不回显 Work / candidate / digest）；
  第 45 条 succeeded / failed 伪造 2 被拒，既有 failed 行逐字段不变（含
  同 digest 竞争场景由 INSERT guard 先拒）。既有第 34 条改为“guard 优先，
  CHECK 兜底”的断言，CHECK 本身保留。
- 回归：workflow **1153**、全量 **2379**、九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 不变；静态与 build 全 0。
- 灵敏度：把 INSERT 判断临时改成 `IF false` → 第 44 条 `attempt_no=2` 绕过
  用例失败；恢复后 45/45。
- 未做：claim / renew / fail / retry / takeover 服务；Provider 失败落库、
  Worker 接线、API / UI / Coordinator / Runtime / ToolWorkflow；修改重试 /
  lease / 清锁规则；新 migration、RAG / 图谱、推送远端。
- **Codex 独立复审通过**：persistence **45/45**；直接 SQL 新建 running +
  `attempt_no=2` 现在返回 PostgreSQL `23001`，错误只含固定文案，run 行数
  仍为 0；显式 / 默认 1 与 `failed(1) → running(2)` 的 token 轮换保持通过。
  全量 **2379**（15 / 10 / 95 / 132 / 1153 / 907 / 67）、九段 E2E **261**、
  空库 **25 / 35 / 40 / 121** 与 lint / typecheck / build / 格式 /
  whitespace 全绿。首轮全量曾出现既有 `novel-continuity-review-store`
  并发 Provider 调用计数的调度型波动；该用例单独连续复跑 5 次、第二轮完整
  全量均通过，契约只要求唯一 run / issues，不要求并发双方都调用 Provider，
  不构成本卡缺陷。
- 下一步只做 `C1-D-D-C-B` 的 claim / renew / fail / retry / takeover 纯服务
  生命周期：显式 `workerId + attemptNo + attemptToken` fence、数据库时钟租约、
  过期接管确定性；暂不接 Provider 成功持久化、Worker / API / UI。

**C1-D-D-C-B Continuity review 生命周期纯服务（实现完成，待本地复审）**

- 新增 `packages/workflow/src/novel/continuity-review-lifecycle.ts`，从
  `src/index.ts` 导出：
  `claimNovelContinuityReviewRetry` / `renewNovelContinuityReviewLease` /
  `failNovelContinuityReviewAttempt` /
  `takeoverExpiredNovelContinuityReviewAttempt` /
  `readNovelContinuityReviewLifecycle` 与
  `CONTINUITY_REVIEW_LEASE_MS = 600000`。
- 写操作固定顺序：只读 `SELECT` 解析 `work_id` 并校验 author → `runWorkWrite`
  取 Work 级 advisory lock → 事务内 `SELECT ... FOR UPDATE` → 重验作者 / 状态 /
  `locked_by` / `attempt_no` / `attempt_token` → 条件满足才写；任何一步不满足
  都零副作用。
- claim：只接受 `failed`；四项 fence（旧 worker / attemptNo / attemptToken）
  一致才在同一事务 `attempt_no + 1`、`attempt_token = gen_random_uuid()`、
  刷新 `started_at`、`locked_by = workerId`、写数据库时钟租约、清空失败结论。
  并发 claim 由 Work 锁串行化，只有一个成功，另一个 `NOVEL_RUN_LEASE_LOST`。
- renew：四项 fence 全匹配 + `clock_timestamp() < lease_until`；
  `lease_until = GREATEST(lease_until, clock_timestamp() + leaseMs)`，
  heartbeat 取数据库当前时间，因此只延不缩；任何不符或过期都
  `NOVEL_RUN_LEASE_LOST` 且逐字段不变。
- fail：同一四项 fence，只允许 `running → failed`；`error_code` 必须来自固定
  安全白名单（Provider / Agent / 模型类稳定码），写 `finished_at = clock_timestamp()`、
  attempt 身份不变、清空三个租约字段；旧 token 无法覆盖重试后的新 attempt。
- expired takeover：输入新 `workerId` + `expectedWorkerId`（旧 owner）+ 旧
  attempt 编号 / token；确认 `lease_until <= clock_timestamp()` 后，同一事务
  先 `running → failed`（固定 `LEASE_EXPIRED`、清锁），再 `failed → running`
  （attempt 精确 +1、换 token、刷新 startedAt、新 worker、新租约）。未过期 /
  succeeded / 编号不符 / 跨作者都 `NOVEL_RUN_LEASE_LOST`；接管后旧 worker 的
  renew / fail / takeover 全部失效。
- read：14 字段白名单 DTO；时间字段由 SQL
  `to_char(... AT TIME ZONE 'UTC', ...)` 生成 UTC ISO 字符串，不含正文、
  Story Memory、source revisions JSON、digest、prompt、原始响应或 Key。
- 租约与过期只用 `clock_timestamp()`，不传 JS `Date`；`leaseMs` 只接受
  `1000..86400000` 的整数，非法值 `TASK_INPUT_INVALID`。
- 错误语义固定：`TASK_INPUT_INVALID`（非法 UUID / workerId / attempt / lease /
  errorCode）、`NOVEL_RUN_LEASE_LOST`（旧 fence / 过期 / 未过期接管 / 不存在 /
  越权）、`WORKFLOW_INTERNAL_ERROR`（事务内行缺失等）。不拼接原始异常。
- 测试：`test/novel-continuity-review-lifecycle.test.ts` 20 条真实 PostgreSQL；
  workflow **1173**、全量 **2399**、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**（无 migration）；静态与 build 全 0。
- 灵敏度：① 删除 claim 的 token 比对 → 第 2 条失败；② 删除 takeover 过期
  判断 → 第 13 条失败；③ 删除 renew 的 attempt 身份 fence → 第 7 条失败；
  恢复后 20/20。
- 未做：调用 Continuity Provider、改造 C1-D-D-B 成功持久化；Worker / API / UI /
  Coordinator / Runtime / ToolWorkflow；自动采纳 / 问题处置 / 正文改写；
  新 migration / 表 / 列 / 放宽约束；RAG / 图谱、推送远端。

**C1-D-D-C-B 首次本地复审不通过**

- 直达 lifecycle 测试 **20/20** 通过，claim / renew / fail / expired takeover /
  read 主链与既有 fence 均成立。
- 复审发现一个未覆盖的时间窗口：`renewNovelContinuityReviewLease` 先在同一
  事务内读取 `clock_timestamp() >= lease_until` 为 false，随后执行 UPDATE 时
  数据库 guard 会再次取 `clock_timestamp()`。若 lease 恰好在这两个时刻之间
  过期，UPDATE 抛 PostgreSQL `23001`，Prisma 暴露为 `P2010`，调用方无法收到
  约定的 `NOVEL_RUN_LEASE_LOST`。
- 确定性复现方式：在测试库临时创建按字母序先执行的 BEFORE UPDATE trigger，
  `pg_sleep(1.5)`，把 running run 的 lease 设为 1 秒后；服务完成首读后，
  数据库 guard 在 UPDATE 时必然看到过期。实际错误为
  `PrismaClientKnownRequestError(P2010)`，底层 `23001` 文案为
  `continuity review run 的 lease 已过期，不能续租`。临时 trigger / function
  已在探针结束后清理。
- 发 `C1-D-D-C-B-REV-01`：只在续租 UPDATE 精确命中该 lease 过期数据库错误时
  收敛为 `NOVEL_RUN_LEASE_LOST`；不得 catch 所有数据库异常。新增同样的
  trigger 延迟真实 PostgreSQL 回归，并保持误报错误不被吞掉。

**C1-D-D-C-B-REV-01 renew 过期竞态错误归一化（本地复审通过）**

- 触发条件：renew 事务内首读 `leaseExpired=false`，随后 UPDATE 的数据库 guard
  再次取 `clock_timestamp()` 时 lease 已过期，PostgreSQL 抛 `23001`。
- 精确映射：`isContinuityReviewLeaseExpiredDatabaseError` 同时校验
  Prisma `P2010`、PostgreSQL `23001`、固定文案
  `continuity review run 的 lease 已过期，不能续租`；Prisma 7 driver adapter
  的实际结构为 `meta.driverAdapterError.cause.originalCode / originalMessage`，
  同时兼容旧 `meta.code + message`。命中才抛
  `WorkflowError('NOVEL_RUN_LEASE_LOST', 'Continuity 审阅租约已失效')`；
  其它 `23001`、其它 Prisma / 网络 / 未知异常原样传播。
- 事务回滚：映射抛错发生在 `runWorkWrite` 内，整个事务回滚，run 的
  status / attempt / token / lease / heartbeat 逐字段不变。
- 测试：`novel-continuity-review-lifecycle.test.ts` 20 → **22** 条真实
  PostgreSQL：
  - 第 21 条创建 `aaa_*` BEFORE UPDATE trigger + `pg_sleep(1.5)`，`WHEN`
    只匹配本测试 run；首读未过期、UPDATE 时过期；断言
    `NOVEL_RUN_LEASE_LOST` 固定文案、行逐字段不变，`finally` 删除 trigger /
    function 后 `pg_trigger` / `pg_proc` 均为 0。
  - 第 22 条创建 `aab_*` trigger 抛不同文案的 `23001`；断言错误原样传播、
    不是 `NOVEL_RUN_LEASE_LOST`，同样在 `finally` 清理并断言为 0。
- 回归：workflow **1175**、全量 **2401**、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**（无 migration）；静态与 build 全 0。
- 既有 `novel-continuity-review-store` 第 12 条并发用例按先前复审说明收敛为
  “Provider 调用 1 或 2 次”，唯一 run / issues 契约不变。
- 灵敏度：临时去掉 `23001` 与固定文案判定 → 第 21 条收到原始 P2010 而失败；
  恢复后 22/22。
- 未做：claim / fail / takeover / read 行为、状态机、attempt / token / lease
  规则；Worker / Provider / API / UI / Coordinator / Runtime / ToolWorkflow；
  新 migration / 表 / 列 / 放宽约束；RAG / 图谱、推送远端。
- **Codex 独立复审通过**：lifecycle **22/22**；确定性竞态回归收到固定
  `NOVEL_RUN_LEASE_LOST`，不同文案的 `23001` 不被误吞；事务回滚后 run
  逐字段不变，测试创建的 trigger / function 均为 0。persistence + store
  **63/63**、全量 **2401**、九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 与 lint / typecheck / build / 格式 / whitespace
  全部通过。临时破坏 P2010 判定后第 21 条失败，恢复后 22/22。
- 下一步只做 `C1-D-D-C-C`：用 C1-D-C 装配和规范 digest 创建 attempt 1
  running；按 worker / attempt / token fence 把 running 终结为 succeeded，
  并在同一事务写完整 issues。暂不调用 Provider，不接 Worker / API / UI。

**C1-D-D-C-C Continuity review running start / success completion（本地复审通过）**

- 共享逻辑：`packages/workflow/src/novel/continuity-review-store.ts` 内部
  导出 `buildSourceRevisionsDigest` / `buildInputDigest` /
  `readNovelContinuityReviewIssues`，D-B
  `persistNovelChapterCandidateContinuityReview` 改用同一实现；三者不进入
  `src/index.ts`，不扩大公开 API。`continuity-service.ts` 抽出不含 Provider 的
  `PrepareNovelContinuityCandidateInput`，prepare 只依赖身份字段。
- 新增 `packages/workflow/src/novel/continuity-review-attempts.ts`（内部，
  不进入 index）：
  - `startNovelContinuityReviewAttempt`：入参 `authorId / workId / chapterId /
    candidateId / maxChapters? / provider / model / writerWorkerId / leaseMs?`；
    复用 `prepareNovelChapterCandidateContinuityInput` 与同一 digest；进入
    `runWorkWrite` 后按 `(candidate_id, input_digest)` `FOR UPDATE` 锁读。
    无行 → 插入 `running`（`attempt_no` / `attempt_token` 交给数据库默认值，
    `locked_by` 与 `clock_timestamp()` 租约显式写入）；succeeded → `terminal`
    （零写入、复用安全 issues reader）；running → `busy`（不覆盖 owner /
    token / lease）；failed → `retry_required`（不自动 claim）。同一 Work 的
    并发 start 由 advisory lock 串行化，只产生一条 run。
  - `completeNovelContinuityReviewAttemptSuccess`：入参 `authorId / runId /
    writerWorkerId / expectedAttemptNo / expectedAttemptToken / passed /
    memoryTruncated / issues / provider / model`；先只读取得 `work_id`，再进
    `runWorkWrite`；事务内 `FOR UPDATE` 同时匹配 running / worker / attemptNo /
    attemptToken，更新 `succeeded`、写 `passed / issue_count /
    memory_truncated / finished_at` 与 provider / model、清空三个租约字段，
    并按 ordinal 同事务写全部 issues。`passed=true` 必须 0 条；
    `passed=false` 必须 1..20 条且提交时与 `issue_count` 严格一致。
    fence 不符 / run 不存在 / 跨作者统一 `NOVEL_RUN_LEASE_LOST` 且零写入；
    issue 写入异常或少写由 deferred exact-count 整体回滚，run 保持 running。
  - 安全 DTO：start handle 含 runId / attemptNo / token / owner / lease，但不含
    正文、Story Memory、source refs JSON、digest、prompt、raw；completion DTO
    额外不含租约字段。
- 新增 `packages/workflow/test/novel-continuity-review-start-completion.test.ts`
  **16** 条真实 PostgreSQL：首次 start（attempt 1 / token UUID / 锁三件套 /
  UTC ISO）、failed → retry_required 且 claim 后 busy、succeeded → terminal
  零写入、running → busy 不覆盖、并发 start 单 run、跨作者 / 跨候选 /
  非 candidate / 非法 maxChapters / 非法 provider / model 稳定错误且零写入、
  正文 / Story Memory / refs 变化与键序 digest、不同候选各自 start、
  passed=true / passed=false、四项 fence 与非法结论、stale attempt 不覆盖
  takeover、issue 写入异常整事务回滚、零业务副作用、安全 DTO 与行不泄漏、
  exact-count / append-only / succeeded 终态。
- 回归：workflow 1175 → **1191**、全量 2401 → **2417**
  （15 / 10 / 95 / 132 / 1191 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**（无 migration）；静态与 build 全 0。
- 灵敏度（执行后还原）：去掉 start 的 `locked_by / lease / heartbeat` 写入 →
  第 1 条触发 `lock_presence_check` 失败；同时去掉 completion 的 JS 与 SQL
  attempt token fence → 第 11 条错误 token 被接受；少写最后一条 issue →
  第 10 条由 deferred exact-count 回滚。恢复后 16/16。
- 未做：调用 Continuity Provider；start → invoke → success / fail 编排；
  改造 D-B 公开函数；Worker / HTTP API / UI / Coordinator / Runtime /
  ToolWorkflow；claim / renew / fail / takeover / read 行为；新 migration /
  表 / 列、放宽数据库约束；自动采纳 / 问题处置 / 正文改写；RAG / 图谱；
  推送远端。
- **Codex 独立复审通过**：定向 **16/16**、workflow **1191/1191**、全量
  **2417**；start 四态、共享 digest、数据库默认 attempt / token、
  completion 四项 fence、deferred exact-count 回滚与 takeover 旧结果隔离
  均成立；workflow typecheck、涉及文件 ESLint / Prettier 与 whitespace
  check 通过，未发现阻断项。
- 下一步只做 `C1-D-D-D-A`：以同一 prepared snapshot 串联 start →
  `runNovelContinuity` → success / fail；terminal / busy / retry_required
  与输入门禁 Provider 0 次，失败固定码终结并原样重抛业务错误。暂不接
  Worker / HTTP API / UI，不做自动 claim / Provider 重试 / heartbeat /
  takeover，无 migration。

**C1-D-D-D-A Continuity review Provider 执行编排（本地复审通过）**

- 重构：`continuity-review-attempts.ts` 新增内部
  `startNovelContinuityReviewAttemptFromPrepared(db, prepared, { provider,
  model, writerWorkerId, leaseMs? })`；原
  `startNovelContinuityReviewAttempt` 仍先校验 / prepare / 算 digest，再委托
  该 helper，四态与 16 条既有测试不变。helper 与 digest 均不进入
  `src/index.ts`。
- 新增 `packages/workflow/src/novel/continuity-review-execution.ts`（内部，
  不进入 index）：
  - `executeNovelContinuityReviewAttempt(db, { authorId, workId, chapterId,
    candidateId, maxChapters?, provider: ModelProvider, writerWorkerId,
    leaseMs?, signal? })`；
  - 只 prepare 一次，用同一 `prepared.continuityInput` 调用
    `runNovelContinuity(new AgentRunner(provider), ..., { temperature: 0,
    signal? })`，并用同一 `prepared` 调 start helper，避免二次装配产生不同
    正文 / Story Memory / digest；
  - 初始 running 的 `provider = provider.name`、`model =
    new AgentRunner(provider).resolveModel(NOVEL_CONTINUITY_AGENT)`；成功后
    completion 使用实际 `result.provider / result.model`；
  - 四态：`terminal` / `busy` / `retry_required` 直接返回 start 结果，
    Provider 0 次、零写入；`running` 才调用 Provider 一次并返回 completion
    的 `succeeded` DTO；
  - 失败：先按固定映射选择安全码（MODEL_TIMEOUT / MODEL_NETWORK_ERROR /
    MODEL_HTTP_ERROR / MODEL_INVALID_RESPONSE 保留；其它
    `ModelProviderError` → PROVIDER_ERROR；Agent 输入 / 输出错误 →
    AGENT_INPUT_INVALID / AGENT_OUTPUT_INVALID；未知 → WORKFLOW_STEP_FAILED），
    用本轮 handle 的 worker / attemptNo / attemptToken 调 fail，成功后原样
    重抛业务错误；fail 自身失败时传播 fail 的错误（fence 丢失 →
    `NOVEL_RUN_LEASE_LOST`）；
  - completion fence 不符直接传播 `NOVEL_RUN_LEASE_LOST`，不尝试 fail，也
    不覆盖 takeover 后的新 attempt。
- 新增 `packages/workflow/test/novel-continuity-review-execution.test.ts`
  **15** 条真实 PostgreSQL：新 run passed=true / passed=false、terminal /
  busy / retry_required 三态 Provider 0 次、并发同 digest 单 run / Provider
  最多 1 次、不同候选互不覆盖、输入门禁零 run、四类 Provider 安全码与未知
  异常、Agent 输出校验失败、completion / fail 前 takeover 的 LEASE_LOST
  隔离、失败后 retry_required、安全 DTO / 数据库行 / 业务表零副作用。
- 回归：workflow 1191 → **1206**、全量 2417 → **2432**
  （15 / 10 / 95 / 132 / 1206 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**（无 migration）；静态与 build 全 0。
- 灵敏度（执行后还原）：让 terminal 仍调用 Provider → 第 3 条 Provider 计数
  失败；Provider 失败后跳过 fail 写入 → 第 9 条 run 仍为 running；completion
  忽略 `NOVEL_RUN_LEASE_LOST` 并返回成功 → 第 12 条 takeover 隔离失败。
  恢复后 15/15。
- 未做：Worker / 任务入队 / `llm_call_logs` / task_contexts；HTTP API / UI /
  E2E 用户路径；Coordinator / Runtime / ToolWorkflow；自动 claim / 重试 /
  heartbeat / takeover；自动采纳 / 问题处置 / 正文改写；新 migration / 表 /
  列；RAG / 图谱；推送远端。
- **Codex 独立复审通过**：execution **15/15**、workflow **1206/1206**、
  全量 **2432**；单一 prepared、Provider 0/1 次、四态复用、固定错误码、
  completion / fail 前 takeover 隔离与安全 DTO 均成立；typecheck、ESLint、
  Prettier、whitespace 与 build 通过，未发现阻断项。
- 下一步只做 `C1-D-D-D-B`：默认 failed 仍返回 retry_required；新增显式
  retry 策略，读同一 failed attempt 后走现有 claim，拿到 N+1 handle 后复用
  同一 prepared snapshot 执行 Provider / success / fail。暂不接 Worker /
  API / UI，不做无条件自动 claim / heartbeat，无 migration。

**C1-D-D-D-B Continuity review 显式 retry 执行（本地复审通过）**

- API：`ExecuteNovelContinuityReviewAttemptInput` 新增可选 `retryFailed`
  （默认 `false`）。默认时保持 D-A 行为：failed → `retry_required`、
  Provider 0 次、零写入、不 claim。显式 `true` 时才允许从 `retry_required`
  继续。
- 显式 retry 流程：
  1. start 仍按 `(candidate_id, input_digest)` 返回同一 failed run；
  2. 只读 `readNovelContinuityReviewLifecycle` 取得当前 failed
     `attemptNo / attemptToken`；
  3. 校验 run / work / chapter / candidate 与本次 prepared 一致（不按
     candidateId 盲目 claim 其它 digest）；
  4. 调 `claimNovelContinuityReviewRetry`（owner = `writerWorkerId`，
     expected attempt / token = 刚读到的 failed 行）升级到 attempt N+1；
  5. 用**同一 prepared** 调 Provider，并沿用 completion / fail。
- claim 身份：`ClaimNovelContinuityReviewRetryInput` 新增可选
  `provider / model`；claim 与 takeover 共用的 `updateToRunning` 在
  failed → running 时用 `COALESCE` 写入（未提供保持原值）。执行服务传入
  当前 `provider.name` 与 `resolveModel(NOVEL_CONTINUITY_AGENT)`，因此
  retry attempt N+1 的初始身份来自当前服务端配置。
- 执行阶段抽取：新增
  `executeRunningNovelContinuityReviewAttempt(db, { prepared, handle,
  authorId, provider, signal? })`，新 run 与显式 retry 共用同一 Provider
  调用、固定错误映射与 success / fail 逻辑。
- fence：read 后 claim 前 token 变化 / takeover → claim 抛
  `NOVEL_RUN_LEASE_LOST`，Provider 0 次；retry 成功后 completion 前
  takeover → 旧结果不覆盖新 attempt；retry Provider 失败后 fail 前
  takeover → 传播 `NOVEL_RUN_LEASE_LOST`，新 attempt 保持。
- 并发：同 failed run 的并发 `retryFailed=true` 只有一个 claim 成功并调用
  Provider，另一路 busy 或 `NOVEL_RUN_LEASE_LOST`，Provider 总数最多 1 次。
- 测试：`novel-continuity-review-execution.test.ts` 15 → **25** 条真实
  PostgreSQL（新增 10 条），既有 execution 前 15 条、start/completion 16 条、
  lifecycle 22 条全部回归。
- 回归：workflow 1206 → **1216**、全量 2432 → **2442**
  （15 / 10 / 95 / 132 / 1216 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**（无 migration）；静态与 build 全 0。
- 灵敏度（执行后还原）：默认仍自动 claim → 第 16 条失败；claim 去掉
  token fence → 第 22 条失败；retry 路径另起一套逻辑漏掉 fail → 第 18 条
  run 仍为 running。恢复后 25/25。
- 未做：Worker / 任务入队 / `llm_call_logs` / task_contexts；HTTP API / UI /
  E2E 用户路径；Coordinator / Runtime / ToolWorkflow；无条件自动 claim /
  heartbeat / 自动 takeover；自动采纳 / 问题处置 / 正文改写；新 migration /
  表 / 列；RAG / 图谱；推送远端。

**C1-D-D-D-C Continuity review 执行遥测（首次本地复审不通过）**

- 新增执行层成功类型
  `NovelContinuityReviewExecutionSuccessRecord = NovelContinuityReviewSuccessRecord
  + { usage: ModelUsage; latencyMs: number }`。
- `executeRunningNovelContinuityReviewAttempt` 在 completion 成功后返回
  `{ ...record, usage: result.usage, latencyMs: result.latencyMs }`；新 run 与
  显式 retry 成功都走同一路径，返回值来自本轮实际 Provider 调用。
- terminal / busy / retry_required 直接返回 start 结果，不含 `usage` /
  `latencyMs`，Provider 0 次，也不读取历史行伪造本次计量。
- 失败路径不变：先写 failed 再原样重抛业务错误；`ModelProviderError` /
  `AgentOutputInvalidError` 已有的 `callMetadata` 原样保留；fail fence 丢失
  仍优先传播 `NOVEL_RUN_LEASE_LOST`。
- completion DTO、数据库列、input digest / 幂等键均未变化；不写
  `llm_call_logs`，无 migration。
- 测试：`novel-continuity-review-execution.test.ts` 25 → **31** 条真实
  PostgreSQL（新增 6 条），既有 execution 前 25 条、start/completion 16 条、
  lifecycle 22 条全部回归。
- 回归：workflow 1216 → **1222**、全量 2442 → **2448**
  （15 / 10 / 95 / 132 / 1222 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**（无 migration）；静态与 build 全 0。
- 灵敏度（执行后还原）：硬编码 0 计量 → 第 26 条失败；retry 覆盖为旧计量 →
  第 28 条失败；terminal 伪造计量 → 第 29 条失败。恢复后 31/31。
- 未做：Worker / 任务入队 / `llm_call_logs` / task_contexts；HTTP API / UI /
  E2E 用户路径；Coordinator / Runtime / ToolWorkflow；自动 claim / retry /
  heartbeat / takeover；自动采纳 / 问题处置 / 正文改写；新 migration / 表 /
  列；RAG / 图谱；推送远端。

**C1-D-D-D-C-REV-01 执行遥测运行时校验（本地复审通过）**

- 新增内部纯函数 `sanitizeNovelContinuityExecutionTelemetry(result)`：
  - `usage` 必须是非 null 对象；
  - `promptTokens / completionTokens / latencyMs` 必须是非负安全整数
    （0 合法；拒绝负 / 小数 / NaN / Infinity / 缺失 / 错误类型）；
  - 校验后**重建** `{ usage: { promptTokens, completionTokens }, latencyMs }`，
    不展开 Provider 原对象，任意额外字段（`prompt` / `messages` 等）被丢弃。
- 调用位置：`runNovelContinuity` 成功后、completion 前，位于现有 Provider
  try / catch 内。非法遥测抛固定
  `ModelProviderError('MODEL_INVALID_RESPONSE', '模型调用遥测不合法')`，
  不携带原始 usage / 额外字段 / callMetadata；随后走既有失败路径：
  当前 running → failed、`error_code=MODEL_INVALID_RESPONSE`、无 issue、
  清空租约，再原样重抛该安全错误；fail fence 丢失仍优先
  `NOVEL_RUN_LEASE_LOST`。new run 与显式 retry 共用。
- 成功 DTO：`usage` 恰好两个 token 字段，`latencyMs` 非负安全整数；
  terminal / busy / retry_required 仍不含 `usage` / `latencyMs`。
- 测试：`novel-continuity-review-execution.test.ts` 31 → **40** 条真实
  PostgreSQL（新增 9 条），既有 execution 前 31 条、start/completion 16 条、
  lifecycle 22 条全部回归。
- 回归：workflow 1222 → **1231**、全量 2448 → **2457**
  （15 / 10 / 95 / 132 / 1231 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**（无 migration）；静态与 build 全 0。
- 灵敏度（执行后还原）：删除 token 校验 → 第 32 条失败；删除 latency 校验
  → 第 35 条失败；返回原 usage 对象 → 第 37 条额外字段泄漏失败。恢复后 40/40。
- 未做：改 Provider / Agent 输出结构、terminal / busy / retry_required、
  retry 策略、completion / fail / lifecycle / 数据库；Worker / 任务入队 /
  `llm_call_logs` / task_contexts；HTTP API / UI / Coordinator / Runtime /
  ToolWorkflow；新 migration / 表 / 列；RAG / 图谱；推送远端。
- **Codex 独立复审通过**：execution **40/40**、workflow **1231/1231**、
  全仓 **2457**；负 / 小数 / NaN / Infinity token 与 latency、null / 错型 /
  缺字段全部 fixed `MODEL_INVALID_RESPONSE`，无原生 TypeError；额外 usage
  字段被剥离，0 值合法，new / retry 一致。workflow typecheck/build、相关
  ESLint / Prettier、空库 **25 / 35 / 40 / 121** 与 whitespace 通过。
- 下一步只做 `C1-D-D-D-D` Continuity review 任务幂等入队：作者边界校验同一
  Work / Chapter 的 `candidate`，以 `continuity.review` + 仅
  `{ candidateId, maxChapters? }` 安全 snapshot 调既有
  `createGenerationTask`。暂不注册 Worker、不调 Provider、不建 review run、
  不写日志 / task_contexts，无 migration。
- **Codex 独立复审通过**：execution **25/25**、workflow **1216/1216**、
  全量 **2442**；默认 / 显式 retry 分流、单一 prepared、claim token fence、
  Provider 0/1 次、并发 claim 与 completion / fail takeover 隔离均成立；
  typecheck、ESLint、Prettier、whitespace 与 build 通过，未发现阻断项。
- 下一步只做 `C1-D-D-D-C`：成功执行结果携带本轮真实 usage / latency，
  失败保留安全 callMetadata；terminal / busy / retry_required 不伪造遥测。
  暂不写 `llm_call_logs` / task_contexts，不接 Worker / API / UI，无 migration。
- **首次 Codex 本地复审不通过**：现有 execution **31/31** 通过，但成功路径
  直接展开 Provider 原始 `usage` / `latencyMs`，没有执行运行时校验。探针
  返回 `promptTokens=-1`、`completionTokens=1.5`、`latencyMs=NaN` 以及
  `usage.prompt="must-not-leak"`；当前实现仍返回 succeeded，畸形值进入
  DTO，额外字段也随对象展开泄漏。
- 发 `C1-D-D-D-C-REV-01`：在 `runNovelContinuity` 成功后、completion 前校验
  token / latency 均为非负整数，并重建只含 `promptTokens / completionTokens`
  的对象；非法遥测固定以 `MODEL_INVALID_RESPONSE` 走 failed 路径。new run
  与显式 retry 共用该边界，不新增错误码、migration 或 Worker / API / UI。
- **C1-D-D-D-D 实现（待本地复审）**：新增内部
  `packages/workflow/src/novel/continuity-review-enqueue.ts`，函数
  `enqueueNovelChapterCandidateContinuityReview` 规范 UUID / `maxChapters` →
  `requireOwnedWork`（不存在 / 跨作者安全 `NOT_FOUND`）→ 只读校验 Candidate
  同时属于同一 Work + Chapter 且 `status='candidate'`（失败统一
  `CHAPTER_CANDIDATE_NOT_FOUND`，adopted 按不存在处理）→ 复用
  `createGenerationTask`。任务类型固定 `continuity.review`，snapshot 只含
  `{ candidateId, maxChapters? }`，不调 `prepareNovelChapterCandidateContinuityInput`
  / 不读 Story Memory / 不调 Provider / 不建 run / 不写日志；同
  `(workId, requestId)` + 同 snapshot 幂等，不同 snapshot 冲突。新增 12 条
  真实 PostgreSQL，workflow 1243 / 全量 2469；不注册 Worker、无 migration。
- **C1-D-D-D-D 首次 Codex 本地复审不通过**：既有 12/12 通过，但实现先校验
  Candidate 当前必须为 `candidate`，之后才进入 `createGenerationTask`。
  复审先成功入队，再把同一 Candidate 改 adopted，以完全相同 requestId /
  snapshot 重试，实际抛 `CHAPTER_CANDIDATE_NOT_FOUND`，不能返回既有 task，
  违反幂等契约。
- 同时 Candidate 校验与 task 创建不在同一 Work 写锁事务，Candidate 在两步
  之间变化存在竞争窗口。发 `C1-D-D-D-D-REV-01`：同 Work 写锁内先按
  requestId 查既有 task；已有 fingerprint 时由既有幂等 / 冲突语义决定结果，
  不再依赖 Candidate 当前状态；只有首次创建才校验 `status='candidate'`。
- **C1-D-D-D-D-REV-01（本地复审通过）**：`continuity-review-enqueue.ts`
  的整个入队决策移入 `runWorkWrite(db, workId, async (tx) => ...)`：
  `requireOwnedWork` → 按 `(workId, requestId)` 查既有 task → 命中时**不读
  Candidate**，直接调用 `createGenerationTask(tx, input)` 复核完整
  fingerprint（同 → 既有 task `created=false`；异 → `TASK_REQUEST_CONFLICT`）
  → 未命中才在同一事务内校验 Candidate 属于同一 Work + Chapter 且
  `status='candidate'`（失败 `CHAPTER_CANDIDATE_NOT_FOUND`）→ 创建 task。
  实现中发现 PostgreSQL 唯一冲突会中止整个事务（25P02），queue 内部的
  冲突复核查询随即失效；因此 `createGenerationTask` 增加插入前只读
  `(workId, requestId)` 命中：命中即比较 `input_hash` 返回既有任务或冲突，
  原有唯一冲突兜底保留给跨连接并发的首次创建。既有 task 路径 Provider 0 次、
  review run / issue / task_contexts / llm_call_logs / audit 0 条，不读
  Story Memory / 正文。新增 6 条真实 PostgreSQL（workflow 1249 / 全量
  2475）；不注册 Worker、无 migration。
- **Codex 独立复审通过**：enqueue **18/18**、queue+enqueue **45/45**、
  workflow **1249/1249**、全仓 **2475**；adopted / deleted 后同 requestId
  仍幂等，异 fingerprint 冲突，新 requestId + adopted 404，first create 与
  adoption 在 Work 锁内串行，既有 task 路径零副作用。lint / workflow
  typecheck / build / 相关 Prettier、空库 **25 / 35 / 40 / 121** 与
  whitespace 通过。
- 下一步只做 `C1-D-D-D-E`：严格解析 continuity task snapshot
  `{ candidateId, maxChapters? }`，以服务端 author / work / chapter /
  worker / Provider 配置调用 `executeNovelContinuityReviewAttempt`，返回
  succeeded / terminal / busy / retry_required 四态。暂不注册 Worker、
  不写 `llm_call_logs` / task_contexts / audit，无 migration。
- **C1-D-D-D-E（本地复审通过）**：新增内部
  `packages/workflow/src/novel/continuity-review-task-adapter.ts`。
  `parseNovelContinuityReviewTaskInput` 只接受 null 原型或普通对象且只允许
  `candidateId / maxChapters`；candidateId 必须是 UUID（统一小写）；
  maxChapters 只有 `undefined` 表示省略，显式 null / 0 / 负数 / 小数 /
  NaN / Infinity / 字符串 / boolean / 非安全整数一律固定
  `TASK_INPUT_INVALID`，文案不回显输入、正文、candidateId 或 snapshot。
  `executeNovelContinuityReviewTask` 先 parse，再把 parser 字段与服务端
  author / work / chapter / worker 组合调用执行服务，provider / signal /
  leaseMs 透传，四态原样返回；不传 `retryFailed`，failed 只返回
  `retry_required`。terminal / busy / retry_required 与 parser 失败均
  Provider 0 次、零写入；不注册 Worker / workflow、不写 task_contexts /
  llm_call_logs / audit、不改 task / candidate / chapter 状态，不进入
  `src/index.ts`。新增 14 条测试（8 纯 parser + 6 真实 PostgreSQL），
  workflow 1263 / 全量 2489；无 migration。
- **Codex 独立复审通过**：adapter **14/14**、adapter+enqueue+execution
  **72/72**、workflow **1263/1263**、全仓 **2489**；parser 未知 / Symbol
  键、UUID、maxChapters 全边界稳定失败，四态透传，terminal / busy /
  retry_required 与 parser 失败 Provider 0 次，failed 不自动 claim，安全
  DTO 无正文 / snapshot / prompt / raw / digest / 租约。lint / workflow
  typecheck / build / Prettier、空库 **25 / 35 / 40 / 121** 与 whitespace
  通过。
- 下一步只做 `C1-D-D-D-F`：新增内部 telemetry-collecting Provider 包装，
  原样委托 Provider 并捕获每次实际调用的安全 metadata；结合执行适配器
  为成功 / 失败写至多一条 `llm_call_logs`，Provider 0 次时 0 条。暂不写
  task_contexts、不注册 Worker / API / UI，无 migration。
- **C1-D-D-D-F（本地复审通过）**：新增内部
  `packages/workflow/src/novel/continuity-review-call-collector.ts`。
  `createContinuityReviewTelemetryProvider` 代理 name / defaultModel；
  成功调用采集安全 provider / model / usage / latency，`callMetadata` 存在
  时采集并原样重抛原错误；无 metadata 不采集；usage 重建为两 token；
  非法 metadata 固定 `MODEL_INVALID_RESPONSE` 且不采集；同一 attempt
  第二次 `generateJson` 稳定失败。`executeAndRecordNovelContinuityReviewTask`
  用采集器包装 Provider 调用 D-E 适配器：0 次调用 0 条日志；1 次调用写
  恰好 1 条（成功 true；执行期错误 false + 稳定码，含 completion / fail
  前 takeover 的 `NOVEL_RUN_LEASE_LOST`）；stage 固定
  `agent:novel.continuity@<promptVersion>`；写日志失败原样传播。不写
  task_contexts / audit、不改 task / candidate / chapter 状态、不注册
  Worker、不进入 `src/index.ts`。新增 16 条测试（5 纯 collector + 11 真实
  PostgreSQL），workflow 1279 / 全量 2505；无 migration。
- **Codex 独立复审通过**：collector **16/16**、collector+adapter+execution
  **70/70**、workflow **1279/1279**、全仓 **2505**；Provider 边界捕获真实
  metadata，completion takeover 仍写 1 条 false `NOVEL_RUN_LEASE_LOST`，
  metadata 前失败与 Provider 0 次状态写 0 条，非法 / 额外 usage 字段隔离。
  lint / workflow typecheck / build / Prettier、空库
  **25 / 35 / 40 / 121** 与 whitespace 通过。
- 下一步只做 `C1-D-D-D-G`：新增 `continuity.review` WorkflowDefinition，
  入口校验 generation task processing / worker / cancel fence，调用 D-E
  adapter + D-F collector；定义 succeeded / terminal / busy /
  retry_required 的任务级映射。暂不把 workflow 注册进 Worker 进程、不写
  task_contexts / API / UI，无 migration。
- **C1-D-D-D-G（本地复审通过）**：新增内部
  `packages/workflow/src/novel/continuity-review-workflow.ts`。
  `createNovelContinuityReviewWorkflow({ db, provider })` 返回
  `taskType='continuity.review'`、单步骤 `execute_continuity_review`。
  入口 fence：chapterId / workerId 必填，task 行必须是同一 Work + Chapter、
  `continuity.review`、`processing`、`locked_by=当前 Worker`、无 cancel；
  authorId 只从 task → work 关系读取。执行复用 D-E adapter + D-F collector：
  succeeded / terminal → 步骤成功；busy → 可重试 `WORKFLOW_STEP_FAILED`；
  retry_required → 不可重试 `WORKFLOW_STEP_FAILED`；Provider / Agent / lease
  错误原样传播。返回前再次调 `context.isCancelled()` 并重读 task ownership，
  丢失抛 `TaskLeaseLostError`。`WorkflowStepContext` 增加 `isCancelled`
  （Kernel 透传现有选项），`src/index.ts` 只导出工厂与 options 类型。
  新增 16 条 Kernel 测试，workflow 1295 / 全量 2521；不注册 Worker / runtime、
  不写 task_contexts / audit、无 migration。
- **Codex 独立复审通过**：Definition + Kernel **27/27**、workflow
  **1295/1295**、全仓 **2521**；入口 / 执行后 task fence、cancel / owner /
  non-processing 拒绝、四态映射、Provider 0/1 次与审计零副作用成立。
  lint / workflow typecheck / build / Prettier、空库
  **25 / 35 / 40 / 121** 与 whitespace 通过。
- 下一步只做 `C1-D-D-D-H`：在 `apps/worker/src/runtime.ts` 注册该
  WorkflowDefinition，使 generation-task Provider 预检与执行使用同一
  Provider；为 mock 模式增加确定性 `novel.continuity` 分派并回归现有
  chapter.draft / review / summary。暂不改 API / UI，不写 task_contexts。
- **C1-D-D-D-H 首次 Codex 本地复审不通过**：新增定向 16/16 与 workflow
  1303/1303 通过，runtime 注册、同一 Provider 预检 / 执行和 continuity
  mock 分派主链成立。但独立首跑 worker 全量时，`continuity-runtime-db`
  的 model mismatch 用例领取到另一个测试遗留的 `chapter.draft` queued
  task，目标任务仍 queued、无 `TASK_MODEL_CONFIG_MISMATCH`；第二次
  worker 全量 75/75，证明测试依赖全局队列状态与执行顺序。
- 发 `C1-D-D-D-H-REV-01`：只修新增 runtime DB 测试的隔离，使测试套件
  拥有确定性的可领取任务集合；不改 Worker、workflow、Provider 或业务
  行为。要求连续多轮 worker 与全仓全量均稳定通过。
- **C1-D-D-D-H-REV-01 实现（本地复审通过）**：`continuity-runtime-db`
  改为在没有其它测试数据的**专用临时数据库**上运行（空库部署全部
  migration，afterAll `DROP ... WITH (FORCE)`）。suite setup 先注入一个
  无关 `chapter.draft` queued task，再删除本库所有 `queued / processing`
  任务；队列级清理前用 `current_database()` 校验目标库名，setup 断言队列
  为空。afterEach 按本套件 workId 清理任务与 continuity run / issue，并
  断言无可领取残留；成功用例同场再建新任务验证后续仍可 succeeded。
  只改测试，不扩生产 API、不改 `WorkerRunner` 全局 claim 语义，无 migration。
- **C1-D-D-D-H-REV-01 本地复审通过**：独立连续三轮 worker 75/75、
  连续两轮全仓 2537、九段 E2E 261、空库 25 / 35 / 40 / 121；
  关闭队列隔离或 afterEach 清理均能稳定触发失败，恢复后定向 3/3。
  一次与本提交无关的既有 `novel-plot-runtime` 偶发失败记录为基线风险。
- **C1-D-D-D-I 实现（首次复审不通过，已由 REV-01 修复）**：新增内部只读
  `getNovelChapterCandidateContinuityReviewForAuthor` 与
  `GET /api/works/:workId/chapters/:chapterId/candidates/:candidateId/continuity-review`。
  候选必须同时属于当前 Work + Chapter 且 Work 属于当前 author；任务按
  `taskType='continuity.review'` + `input_snapshot.candidateId` 定位，task / run
  均按 `created_at DESC, id DESC` 取最近一条。候选不存在 / 跨作品 / 跨章节 /
  跨作者 / 从未入队 / 畸形 UUID 统一 404 `CONTINUITY_REVIEW_NOT_FOUND`；
  已入队但无 run → 200 + `run=null`。DTO 只含 task
  `status / currentStep / errorCode` 与 run 的 id、status、passed、issueCount、
  memoryTruncated、errorCode、attemptNo、createdAt / startedAt / finishedAt
  和 ordinal 升序 issues；不返回正文、prompt、digest、snapshot、requestId、
  租约、attemptToken、provider / model。只读零副作用，不触发任务 / Provider，
  无 migration。
- **C1-D-D-D-I 首次本地复审不通过（REV-01）**：只读白名单遗漏执行层稳定码
  `PROVIDER_ERROR` 与队列稳定码 `LEASE_EXHAUSTED`，导致合法 failed task / run
  对外显示 `errorCode=null`。API 形状、author / chapter / candidate 隔离、
  latest 选择、issue 映射与零写入主链不变；REV-01 只补这两个安全码和真实
  PostgreSQL 正反例，未知内部值继续收敛为 `null`。
- **C1-D-D-D-I-REV-01 实现（本地复审通过）**：只读 DTO 白名单补齐
  `PROVIDER_ERROR`（执行层通用 Provider 失败）与 `LEASE_EXHAUSTED`
  （队列租约重试用尽），保留 `LEASE_EXPIRED`；task / run 继续共用同一
  白名单，未知 / 内部值仍收敛为 `null`。新增两条真实 PostgreSQL + route
  handler 正反例锁住两个缺口；不改 API 路径、DTO 字段、404 语义、latest、
  作者隔离、issue 映射或零写入行为，无 migration。
- **C1-D-D-D-I-REV-01 本地复审通过**：生产来源与执行层 / 队列 /
  生命周期码一致；构建产物无数据库探针确认三个稳定码原样返回、未知值
  收敛 `null`，两项移除白名单的灵敏度均命中并还原。workflow 1303 / web 925
  收集数与全仓 2555 相符；format / lint / typecheck / build / whitespace
  通过。本机 PostgreSQL / Docker 不可用，真实 DB、九段 E2E 与空库未独立
  复跑，作为环境缺口保留。下一步只做 C1-D-D-D-J 严格客户端 parser / fetch，
  不接页面或浏览器 E2E。

- **C1-D-D-D-H 实现（REV-01 后本地复审通过）**：`createWorkerRuntime` 在
  generation-task registry 注册 `createNovelContinuityReviewWorkflow({ db,
  provider })`，预检与 workflow 仍是同一 Provider 实例；`novelRunner /
  novelProvider` 保持独立。Mock 模式构造 generation 专用组合 Provider：
  system prompt 含 `novel.continuity` 时分派到既有
  `createNovelContinuityMockProvider`，其余身份仍走
  `createChapterMockProvider`，身份保持 `mock / mock-model`、不联网、确定性。
  `WorkerRuntime` 新增 `registry`。runOnce 成功时 task → succeeded /
  current_step 由 Kernel 负责，review run succeeded、`llm_call_logs` 恰 1 条；
  provider/model 不一致仍由预检 `TASK_MODEL_CONFIG_MISMATCH`；
  timeout 按 retryability 回到 queued；执行期 cancel / owner 变化为
  lease-lost，不写成功。新增 16 条测试（workflow 8 + worker 8），
  worker 75 / workflow 1303 / 全量 2537；无 migration。
- **C1-D-D-D-J 实现（本地复审通过）**：新增
  `apps/web/src/lib/continuity-review-view.ts`，只解析
  `GET /api/works/:workId/chapters/:chapterId/candidates/:candidateId/continuity-review`
  的 `{ review: { task, run } }`，不查库、不依赖 React。
  - 严格性：最外层、`review`、`task`、`run`、每条 issue 都用 exact-key
    （`getOwnPropertyNames` 长度 + 白名单，且拒绝 Symbol 键），缺字段、额外
    字段、错型一律 `ContinuityReviewPayloadError`；只返回重建后的白名单对象。
  - 白名单：task `status ∈ queued / processing / succeeded / failed / cancelled`，
    `currentStep` 只允许 `execute_continuity_review` 或 `null`；run
    `status ∈ running / succeeded / failed`；issue `severity ∈ low / medium / high`，
    `category ∈ realm / power / resource / item / knowledge / timeline / foreshadow`。
  - 边界：run.id 必须 UUID；`attemptNo` 正安全整数；`issueCount` 非负安全整数；
    `createdAt / startedAt / finishedAt` 可解析（`finishedAt` 可 null）；
    issue 文本非空；`relatedFactIds / relatedNodeKeys` 为非空字符串数组，
    `relatedChapterNos` 为正安全整数数组，顺序原样。
  - 不变量：`succeeded` 要求 `passed` boolean、`finishedAt` 非空、
    `issueCount === issues.length`；`running` 要求 `passed=null`、
    `finishedAt=null`、`issueCount=0`、`issues=[]`；`failed` 要求
    `passed=null`、`issues=[]`、`issueCount=0`、`finishedAt` 非空。
    `run=null` 表示已入队但尚未创建 run；task 始终存在（从未入队由 API 404）。
  - `apps/web/src/lib/api.ts` 新增 `fetchContinuityReview(workId, chapterId,
    candidateId, { signal? })`：三个路径 id 先本地 UUID 校验，非法值固定
    `ApiError('VALIDATION_FAILED', 400)` 且不发请求；只发同源 GET、
    `cache: no-store`、无 query / body；成功只接受 HTTP 200，其它 2xx 与
    形状错误收敛 `INTERNAL_ERROR`；404 保留 `CONTINUITY_REVIEW_NOT_FOUND`，
    401 / 403 沿用既有稳定码，未知 404 码收敛 `INTERNAL_ERROR`。
  - `ApiErrorCode` / `MESSAGES` 只新增 `CONTINUITY_REVIEW_NOT_FOUND`；
    不新增其它业务码，不接页面 / hook，无 browser E2E、无 migration。
  - 测试：`apps/web/test/continuity-review-view.test.ts` **22** 条纯 parser +
    fetch（不依赖数据库 / 浏览器）；web 925 → **947**。灵敏度：去掉
    `issueCount === issues.length`、放开 exact-key 均能命中失败，恢复后
    22/22。
- **C1-D-D-D-J 本地复审通过**：`30c60ae` 与后端 DTO、状态、step、
  severity、category 白名单逐项一致；fetch 仅接受 200，404 / 401 / 403 /
  未知码映射和 signal 透传成立。Codex 独立恢复 PostgreSQL 后实跑目标
  22/22、全仓 **2577**、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**；两项灵敏度均命中并还原。下一步只做
  C1-D-D-D-K 只读 UI：展示 task / run / issues 与四态，不做轮询、动作、
  写回或 browser E2E。
- **C1-D-D-D-K 实现（本地复审通过）**：章节工作台候选详情新增
  `continuity-review-panel.ts` 纯展示 helper 与只读「连续性审阅」卡，
  只消费 C1-D-D-D-J 的 `fetchContinuityReview` / `ContinuityReviewView`，
  不改后端、parser、fetch 契约或既有 Reviewer / 候选 / 事实 / 版本行为。
  - 读取时机：只有候选详情成功加载并拿到当前 `selectedCandidate.id` 后才请求；
    页面列表、无选中候选、候选加载中均不发请求。打开候选、手动重读、切换候选
    都会新建 `AbortController` 与单调序号，切换 / 卸载时 abort 旧请求。
  - 请求隔离：`isStaleContinuityReviewRequest` 同时比较当前 / 响应序号与
    当前 / 响应候选；旧序号、候选不符或任一侧候选为 null 的响应完全静默，
    不写数据、错误或 loading。序号而非候选 id 才是请求身份，覆盖
    「A → B → A」同候选回切。卸载时序号自增并 abort，防止迟到响应写回。
  - 四态：`idle / loading / not_found / error`。404
    `CONTINUITY_REVIEW_NOT_FOUND` 是固定信息文案（不影响预览与采纳），
    不是红色系统错误；`INTERNAL_ERROR` 与网络错误只显示稳定中文局部失败和
    「重新读取」，不回显响应正文，也不清空候选正文 / Reviewer / 事实 / 版本。
  - 只读展示：task 状态、step、稳定 errorCode；`run=null` 显示
    「尚未创建审阅运行」；run 状态、passed、issueCount、memoryTruncated、
    attemptNo 与创建 / 开始 / 结束时间；issues 按服务端顺序，severity /
    category 用稳定中文标签；evidence / explanation / suggestion 全部纯文本；
    引用显示 fact UUID、nodeKey 与「第 N 章」，空引用不渲染空壳标签。
    不展示 provider / model / prompt / digest / snapshot / 租约，也没有
    处置、重试、采纳、写回或修改人物资料入口。
  - 本卡不含自动轮询、visibilitychange / focus 刷新与 browser E2E；这些
    留给下一张轮询 / E2E 卡。无 migration。
  - 测试：`apps/web/test/continuity-review-panel.test.ts` **18** 条纯单测
    （标签、四态、queued/run=null、running、succeeded 通过 / 未通过 +
    顺序、failed 稳定码、memoryTruncated、空 / 多引用、候选 / 序号 stale
    判定）；web 947 → **965**，全仓 2577 → **2595**；workflow 1303 /
    worker 75 不变。灵敏度：`isStaleContinuityReviewRequest` 恒 false
    命中 2 条 stale 用例；移除 `not_found` 分支命中 1 条四态用例，均已还原。
- **C1-D-D-D-K 本地复审通过**：`7932c85` 的只读页、helper、18 条测试和
  文档范围符合卡面；AbortController + 单调序号 + candidate id 三重隔离成立，
  四态、404 信息态、纯文本 issues / refs 与无动作入口均成立。Codex 独立
  实跑目标 18/18、全仓 **2595**、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**；两项灵敏度命中并还原。按用户要求 K 后暂停，
  C1-D-D-D-L 的轮询、可见性刷新与 browser E2E 未建卡、未开始。
- **C1-D-D-D-L 实现（待本地复审）**：章节候选详情的 Continuity review 卡
  增加只读自动轮询；仍不触发任务 / Provider，不处置、不重试、不采纳、
  不写回，不改后端 / DTO / migration，也不新增 browser E2E。
  - 轮询判定：`shouldPollContinuityReview` 只在 task `queued / processing`
    或 run `running` 时为 true；task 终态（含 `run=null`）、run 终态与
    `data=null` 均为 false。`idle / loading / not_found / error` 不是触发条件。
  - 退避：`nextContinuityReviewPollDelay` 固定 1s → 2s → 5s，5s 封顶；
    0 / 负数 / 非有限值回到 1s。手动重读、切换候选与恢复可见后重置为 1s。
  - 统一动作：`continuityReviewPollingAction({ state, data, visibility,
    focused, disposed })` 只返回 `idle / schedule / refresh-now / stop`：
    disposed 或 hidden → stop；非 ready → idle；ready 但数据缺失 / 终态 →
    stop；可轮询时带恢复信号 → refresh-now，否则 → schedule。页面只执行动作。
  - 页面接线：只在 `ready` 且可轮询时调度。切换候选第一时间更新 candidate
    身份，旧循环下次 tick 自行退出；手动重读 / 终态 / 卸载清理 timer。
    每次请求仍使用当前 candidate id、AbortController 与调用前的单调序号，
    旧序号或候选不符的响应完全静默；已有在途请求时不并发。
  - 可见性：`document.visibilityState='hidden'` 清除 timer 且不发起新请求；
    恢复 `visible` 或窗口 `focus` 时立即后台刷新一次，退避重置为 1s 后继续。
  - 数据语义：后台轮询不切 `loading`、不清空已有数据；成功原子替换。
    失败时保留最近成功数据并停止调度；`continuityReviewPanelView` 对
    `error / not_found` 且 `data !== null` 的场景继续暴露原 task / run /
    runMissing / issues，只覆盖为局部失败文案、`tone='warn'` 与
    `canReload=true`。`data=null` 的初次读取失败仍走完整错误 / 信息态。
    轮询不改变 URI、storage、candidate、chapter、review task 或任何业务状态。
  - 测试：`apps/web/test/continuity-review-panel.test.ts` 18 → **34** 条纯
    单测（新增 12 条轮询判定 / 退避 / 动作与 4 条后台失败保留结果）；
    web 965 → **981**、全仓 2595 → **2611**，workflow **1303** / worker
    **75** 不变；无 migration。两轮四项灵敏度（shouldPoll 恒 false、hidden
    仍 refresh、关闭 data 保留分支、允许 error 继续调度）分别命中
    5 / 1 / 3 / 2 条失败并还原。九段 E2E 基线 **261** 未在本轮重新执行，
    browser E2E 按卡面留给 C1-D-D-D-M。
- **C1-D-D-D-L 本地复审通过**：`991e89e` 的轮询 helper、章节页接线和
  REV-01 数据保留修复符合卡面；Codex 独立实跑目标 **34/34**、全仓
  **2611**、format / lint / typecheck / build / whitespace 通过。关闭
  `error / not_found + data` 保留分支命中 2 条，允许 `error` 继续调度命中
  2 条，均恢复。按卡面未执行 browser E2E；下一步 C1-D-D-D-M 只做
  `@continuity-review` 浏览器生命周期验收，不改业务能力。
- **C1-D-D-D-M 实现（本地复审通过）**：新增
  `apps/web/e2e/continuity-review-flow.spec.ts`，`@continuity-review`
  共 **10** 条浏览器 E2E，在真实生产构建的章节页执行。真实作者 / 作品 /
  章节经 UI 创建；两个候选与 `generation_task` / `chapter_contract` 直接
  种入真实表，Continuity API 由 `page.route` 精确控制时序与在途 / 迟到
  响应，因此不依赖真实模型，也不启动任何可领取任务的遗留 Worker。
  - 自动更新：queued → processing / running → succeeded 无需手动重读；
    后台刷新在途时保留已有内容，不切回整块 loading。
  - 真实时序：浏览器真实时间下请求间隔为 1s → 2s → 5s，5s 后保持 5s。
  - 页面生命周期：`hidden` 清 timer 且不请求；恢复 `visible` 立即刷新
    一次并把退避重置为 1s；`focus` 在在途请求期间不并发，结束后立即且
    只刷新一次。
  - 隔离：切换候选停止旧循环，A 的迟到响应完全静默，B 从 1s 退避重新
    开始；手动重读作废旧在途读取且不复活旧轮询。
  - 终态与失败：task `succeeded / failed / cancelled` 与 run 终态停止
    调度；后台 500 保留上次 task / run、停止调度、显示「重新读取」，
    点击后恢复并再次停止。
  - 安全边界：面板无处置 / 重试任务 / 采纳 / 写回 / 入队控件；轮询不改
    URL、localStorage、sessionStorage 或候选正文；证据按纯文本渲染；
    390×844 不横向溢出；continuity GET 无 query、无 body、无 prompt /
    token / provider / model。
  - 测试：九段 E2E 261 → **271**；web **981**、workflow **1303**、worker
    **75**、全仓 **2611** 不变；无 migration。两项灵敏度（hidden 仍继续
    请求、移除 error 数据保留分支）分别命中第 3 / 4 条与第 9 条失败并
    还原，恢复后目标 **10/10**。
- **C1-D-D-D-M 本地复审通过**：`f0cb4ef` 只新增
  `@continuity-review` 浏览器 E2E、测试夹具和文档，不修改生产源码。
  Codex 独立复跑目标 **10/10**、全仓 **2611**、完整九段 E2E **271**
  （整脚本 exit 0）与 format / lint / typecheck / build / whitespace；
  hidden 与后台失败保留数据两项灵敏度均命中并恢复。下一步
  C1-D-D-D-N 增加作者显式 POST 入队 API 与严格 client：provider / model
  只取服务端配置，不自动入队、不提前做 UI。
- **C1-D-D-D-N 显式入队 API / client（本地复审通过）**：
  `POST /api/works/:workId/chapters/:chapterId/candidates/:candidateId/continuity-review`
  复用 `enqueueNovelChapterCandidateContinuityReview`，只创建 `continuity.review`
  generation task。
  - 校验顺序：可信 Origin → 作者会话 → 三个路径 id 的 UUID（统一小写）→
    小请求体（默认 8KB）→ Provider 配置 → 入队服务；
  - 请求体严格白名单只有 `requestId`（必填 UUID）；`provider` / `model` /
    `authorId` / `maxChapters` / task 状态不可由请求体控制，出现即 400；
  - provider / model 只来自服务端 `readProviderConfig()` + `createModelProvider()`；
    只读配置、构造 Provider，不发起网络请求、不调用模型；
  - 首次创建 → 201 `{ taskId, created: true }`；同 requestId 同 fingerprint →
    200 `{ taskId, created: false }`；异 fingerprint → 409
    `TASK_REQUEST_CONFLICT`；归属 / 状态失败统一 404（复用服务层
    `NOT_FOUND` / `CHAPTER_CANDIDATE_NOT_FOUND`）；
  - Provider 配置不可用 → 502 `MODEL_NOT_CONFIGURED`，不创建任务，不回显
    Key / Base URL / 环境变量；响应 `Cache-Control: no-store`，只含
    `taskId` / `created`，不含正文、prompt、snapshot、租约或 Worker；
  - 冻结决策：**候选生成后不自动入队**。作者必须显式提交 `requestId`；
    入队入口不接 UI、不做浏览器 E2E，也不改变 Worker / Provider / 数据库。
  - 严格 client `requestContinuityReview(workId, chapterId, candidateId,
    requestId, { signal? })`：四个参数本地 UUID 校验（不合法不发 fetch）；
    同源 POST，body 恰好 `{ requestId }`，`credentials='same-origin'`；
    只接受 200 / 201，并强制 `created` 与状态一致，否则 `INTERNAL_ERROR`；
    401 / 403 / 404 / 409 稳定码原样保留；未知 2xx / 畸形响应收敛
    `INTERNAL_ERROR`，不回显正文。
  - 测试：route **11** 条真实 PostgreSQL / route handler 用例，client
    **8** 条纯单测；web 981 → **1000**、全仓 2611 → **2630**；
    workflow **1303** / worker **75** 不变；九段 E2E 回归 **271**；
    空库 **25 / 35 / 40 / 121**（无 migration）。
  - 灵敏度：移除 client 的 `created` 与 HTTP 状态一致性检查 → 1 failed / 8；
    移除 enqueue 的 Candidate 状态与 Work / Chapter 归属条件 →
    2 failed / 11 并产生任务；两项均恢复。
- **C1-D-D-D-N 本地复审通过**：Codex 独立复跑 route **11/11**、client
  **8/8**、web **1000**、全仓 **2630**、完整 E2E **271** 与
  format / lint / typecheck / build / whitespace；两项灵敏度命中并恢复。
  显式入队 API / client 边界成立。按用户要求 N 后暂停，显式入队 UI、
  新增 browser E2E、问题处置 / 采纳 / 写回和自动入队均未开始。
- **C1-D-D-D-O 404 信息态显式入队 UI / 浏览器 E2E（本地复审通过）**：
  只改章节候选详情的「连续性审阅」卡、pure helper、单测与
  `@continuity-review` E2E；不改 N 的 client / route / service / Worker /
  Provider / DB / migration。
  - 入口门禁收敛到 `canRequestContinuityReview` / `continuityReviewEnqueueControl`：
    当前候选已加载且 `status='candidate'`、continuity GET 已完成且停在
    `not_found`、没有任何已解析数据、没有同候选请求在途，四个条件同时满足
    才显示唯一按钮「请求连续性审阅」。已有任何任务（queued / processing /
    running / succeeded / failed / cancelled）、后台失败保留的旧结果、
    loading / error、adopted 候选都不显示入口。
  - 点击只由作者触发：`crypto.randomUUID()` 生成 `requestId`，POST body 恰好
    `{ requestId }`，不写 URL / storage / 日志 / 审计；in-flight 用 ref 在
    state 生效前拦截同 tick 多次点击，按钮同时禁用并显示「正在请求…」，
    全流程只发 **1** 次 POST。
  - 成功（201 / 200）后立即用既有 `loadContinuityReview` 重读 GET，不伪造
    任务状态；之后继续由 M 的轮询（1s→2s→5s、hidden 暂停、visible 立刷）
    推进，不新增任何自动入队或自动重试。
  - 失败处置：401 会话类交给 `handleSessionError`；403 固定权限文案；
    404 恢复「暂无连续性审阅记录」信息态；409 `TASK_REQUEST_CONFLICT`
    固定冲突文案并重读 continuity；500 / 502 / 网络 / 畸形响应显示局部
    可重试文案。所有分支都不回显服务端正文。
  - 切换候选、手动重读、卸载都会自增入队序号并 abort 在途 POST；迟到响应
    因序号或候选不符完全静默，不写状态、不写错误、不触发 GET，也不影响
    新候选的独立门禁。
  - 测试：新增 **12** 条纯 helper 单测（门禁 / 视图模型 / 失败映射 /
    文案不含敏感标记）与 **12** 条 `@continuity-review` 浏览器 E2E
    （404 唯一入口、恰好一次 POST 与自动 GET 收敛、同 tick 双击防抖、
    200 幂等重读、409 固定提示并重读、404 恢复信息态、502 / 500 局部
    失败重试、已有任务无入口、候选切换迟到隔离、URL / storage / 正文不变、
    390×844 不溢出、adopted 无入口），M 原 10 条原断言保留；
    web **1000** → **1012**、全仓 **2630** → **2642**，workflow **1303** /
    worker **75** 不变；九段 E2E **271** → **283**；空库
    **25 / 35 / 40 / 121**（无 migration）。
  - 灵敏度：移除门禁中的 `continuityState === 'not_found'` 条件 → 目标
    单测中 loading / ready / error / idle 用例失败；移除按钮 `disabled` 与
    handler 的 in-flight 判定 → 第 13 条双击用例 `Expected 1 / Received 2`；
    两项均恢复后目标测试重新通过。
  - 明确不做：不自动入队；不做问题处置 / 任务重试 / 采纳 / 写回；不改
    continuity 任务、run、issue 的服务层语义；不新增 migration。
- **C1-D-D-D-O 本地复审通过**：Codex 独立复跑 web **1012**、全仓
  **2642**、完整九段 E2E **283**（九段 exit 0）与 format / lint /
  typecheck / build / whitespace；M 原 10 条保留，新增显式入队 12 条；
  两项灵敏度命中并恢复。按用户要求 O 后暂停，问题处置 / 采纳 / 写回 /
  自动入队与后续高级能力均未开始。
- **C1-D-D-D-P 真实 Worker 全链浏览器 E2E（本地复审通过）**：
  新增 `apps/web/e2e/continuity-review-real-flow.spec.ts`，并最小修改
  failed task / failed run 的只读面板重读入口；不修改生产 route / client /
  enqueue 契约、DB / migration 或 continuity Agent / Schema / Workflow
  业务语义。
  - 接线真实度：作者会话创建 Work（`POST /api/works`）→ 绑定夹具写入正式
    completed planning run、binding 与 Story Bible v1 → UI 创建 Chapter →
    真实 `chapter.draft` Worker（`CHAPTER_MOCK_MODE=mock-c1-chapters`）生成
    候选；Continuity 全程不使用 `page.route`，GET / POST 都由真实路由处理。
  - 成功链：点击「请求连续性审阅」恰好一次真实 POST（201、`created=true`），
    任务类型 `continuity.review`、snapshot 恰为 `{ candidateId }`；Worker 从
    `generation_tasks` 领取并以 `novel.continuity@1.0.0` 身份执行，写入
    run + 1 条 issue；页面靠真实 GET 轮询自动推进到 task / run 已完成、
    问题证据与 DB 完全一致，`llm_call_logs` 只有 1 条 continuity 调用。
  - 幂等：已有终态审阅时入口与「重新读取」都消失；刷新页面只读取同一
    task / run，静默窗口内不新增 task、run、issue 或 Provider 调用。
  - 失败隔离（REV-01）：夹具在 Story Bible v1 插入一条标题 201 字的
    concept 节点 → 输入通过 `prepare` 后在 Agent 输入 Schema 边界稳定抛
    `AgentInputInvalidError`（`WorkflowError`、不可重试）：页面显示局部
    「连续性审阅失败」+ `AGENT_INPUT_INVALID`，保留 1 条 failed run
    （0 issue）；`attemptCount=1`、Provider 0 次、任务数不变，无自动重试；
    候选正文 / 字数 / 状态、Reviewer、章节状态、Story Bible 版本与采纳入口
    都不变。
  - 终态失败重读（REV-01）：failed task / failed run 时 `canReload=true`，
    页面复用既有「重新读取」按钮；点击只发真实 GET 重读同一 task / run，
    不新建 POST / task / run / Provider；成功终态仍不出现该按钮。
  - 实现说明：`AgentInputInvalidError` 发生在 run 创建之后
    （`startNovelContinuityReviewAttemptFromPrepared` 先建 running run，再
    校验 Agent 输入），因此断言 1 条 failed run（0 issue）而非 run 0；
    这是既有生命周期语义，本卡未修改。
  - 测试：新增 **3** 条 `@c1-writing` E2E + **1** 条失败终态「重新读取」
    单测；web **1012** → **1013**、全仓 **2642** → **2643**，workflow
    **1303** / worker **75** 不变；九段 E2E **283** → **286**；空库
    **25 / 35 / 40 / 121**（无 migration）。
  - 灵敏度：failed 分支 `canReload` 改回 false → 第 3 条可见性断言失败；
    `AgentInputInvalidError` 临时可重试 → 第 3 条错误码断言失败且 DB
    `attempt_count=2`；两项恢复后 3/3 全绿。
  - 明确不做：不自动入队；不做问题处置 / 任务重试 / 采纳 / 写回；不新增
    测试开关。
  - 本地复审：Codex 独立确认真实 POST / Worker / run / issue 与失败隔离，
    源码无 Continuity `page.route` 伪造；实跑目标 E2E **3/3**、全仓
    **2643**、完整九段 E2E **286**（九段 exit 0）与静态 / build 全绿。
    问题处置的处置方式仍未确定，交用户做产品决策。

### C1-D-D-D-Q-A Continuity 问题处置核心（本地复审通过）

- 新增 `packages/workflow/src/novel/continuity-issue-disposition-service.ts`：
  `decideNovelContinuityIssueDisposition` / `...InTx`。产品语义固定为作者对**当前
  最新 succeeded + passed=false run** 的**单条 issue** 做一次 `handled / ignored`
  处置；不生成修订候选，不改正文 / 候选 / 正式版本 / Story Bible / Entity /
  WorkSetting，也不自动重试 / 采纳 / 写回。
- 事务顺序：开事务 → `lockWork`（作品级 advisory lock）→ 事务内重读 Work
  归属、候选归属、run 同源与最新性、issue 归属 → 幂等 / 冲突判断 → 首次插入。
  同一作品的处置串行化，并发同 decision 只落一行。
- 错误契约：同 decision 幂等（`deduplicated=true`，不刷新 `decidedAt`）；不同
  decision 稳定 `CONTINUITY_ISSUE_DISPOSITION_CONFLICT` 409；issue 不存在、跨作者、
  错误 work / chapter / candidate / run、非最新 run、issue 不属于
  succeeded + passed=false run 统一 `CONTINUITY_ISSUE_NOT_FOUND` 404；非法
  decision / 畸形 UUID 为 `VALIDATION_FAILED`。所有失败零写入。
- 数据库兜底：`issue_id` 主键（一 issue 一处置）；五列复合外键钉死 issue / run /
  candidate / chapter / work 同源；`(work_id, author_id) → works(id, author_id)`
  钉死作者；INSERT guard 拒绝非 succeeded / passed=true / 非最新 run；CHECK 只允许
  两个 decision；UPDATE / DELETE 全部拒绝（append-only）。
- 测试：新增 14 条真实 PostgreSQL 测试，覆盖首次写入、幂等、409、404 矩阵、
  并发、失败零副作用、数据库绕过与 append-only。workflow 1303 → **1317**、全仓
  2643 → **2657**、web **1013** / worker **75** 不变；九段 E2E **286**；空库
  **26 / 36 / 42 / 122**。
- 灵敏度（均还原）：去掉不同 decision 分支 → 第 4 条失败；去掉服务 latest-run
  条件 → 第 7 条失败；去掉迁移 guard 的 `passed` 条件 → 第 8 条失败。恢复后
  14/14。
- 独立复审：Codex 实跑目标 **14/14**、全仓 **2657**、九段 E2E **286**、
  空库 **26 / 36 / 42 / 122** 与 format / lint / typecheck / build /
  whitespace；首轮既有 `novel-world-runtime` 跨文件 flake 单跑 9/9 后全仓
  重跑全绿。下一步只做 HTTP API / client，仍不做 UI 或正文改写。
- 明确不做：不新增 API / route / client / UI；不生成修订候选；不修改 run /
  issue / task / candidate / chapter / 正式版本 / Story Bible / Entity /
  WorkSetting；不自动重试或采纳；不修改已验收 migration。

### C1-D-D-D-Q-B Continuity 问题处置 API 与严格 client（本地复审通过）

- GET `apps/web/app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/continuity-review/route.ts`
  调用 `getNovelChapterCandidateContinuityReviewForAuthor`；`run.issues` 每项只
  新增 `id` 与 `disposition`（`null` 或 `{ decision, decidedAt }`）。disposition
  由 `continuity-review-read.ts` 在既有 `RepeatableRead` 事务内 `LEFT JOIN`
  `novel_continuity_issue_dispositions` 投影，仍只返回最新 run、`ordinal` 升序，
  原字段、脱敏与只读语义不变。
- 新增 `apps/web/app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/continuity-review/issues/[issueId]/disposition/route.ts`：
  `POST` 校验顺序为可信 Origin → 作者会话 → 五个路径 UUID → 小请求体 → 顶层
  exact keys → `runId` / `decision` → Q-A 服务。body 只允许 `{ runId, decision }`；
  author 只来自会话；首次 201、同 decision 200 `deduplicated=true`、不同 decision
  409；归属 / 旧 run 统一 404；未知字段 / 非 object / 非法 decision / 畸形 UUID
  400 `VALIDATION_FAILED`；响应只有 Q-A 的 5 字段，全部 `no-store`。不调
  Provider、不建 task、不改 run / issue / 正文 / 设定，失败零写入。
- web `continuity-review-view.ts` 严格 parser：issue 必须有 UUID `id` 且同一 run
  内唯一；`disposition` 必须为 `null` 或 exact `{ decision, decidedAt }`；
  decision 白名单、时间戳可解析、未知 / Symbol 键整份拒绝；`issueCount` 一致性
  校验不变。
- 新增 `apps/web/src/lib/api.ts` `saveContinuityIssueDisposition`：本地非法
  UUID / decision 零请求；POST body 恰好 `{ runId, decision }`、same-origin、
  `no-store`、可选 signal；只接受 200 / 201，且 201 必须 `deduplicated=false`、
  200 必须 `true`；400 / 401 / 403 / 404 / 409 稳定码保留；畸形响应收敛
  `INTERNAL_ERROR`；不写 URL / storage / 日志。
- 测试：新增 disposition route **10** 条真实 PostgreSQL、严格 client **11** 条；
  既有 read / view / panel / E2E fixture 同步 `id` 与 `disposition`，原断言不
  放松。页面保持只读：不加按钮、不调用新 client、不做乐观更新。
- 明确不做：页面按钮 / 编辑器 / 历史处置列表；撤销 / 改判；修订候选生成；
  正文 / Story Bible / Entity / WorkSetting 写回；Coordinator / Runtime /
  Worker 改动；自动重试 / 采纳 / 处置；新 migration；推送远端。
- 独立复审：disposition route **10/10**、client **11/11**、全仓 **2683**、
  空库 **26 / 36 / 42 / 122** 与静态 / build 全通过。九段整跑首轮仅在
  Chromium `newPage` 崩溃；随后同一构建在全新库重跑 `admin-flow +
  chapter-workbench` **70/70**，其余八段 exit 0，286 条覆盖闭合。

### C1-D-D-D-Q-C Continuity 问题处置 UI 与浏览器 E2E（本地复审通过）

- `continuity-review-panel.ts` 新增纯视图模型：每条 issue 带
  `disposition { decided, decision, badgeLabel, decidedAt, canDispose }`；
  `canDispose` 只在面板 `ready`、`run.status='succeeded'` 且 `passed=false`
  且 issue 未处置时为 true；后台失败 / not_found 保留旧数据时由
  `localFailureView` 统一压回 false。
- 新增纯 helper：
  `continuityIssueDispositionActions`（按钮可见 / disabled / `aria-busy` /
  固定标签与「首次决定不可撤销」提示）、
  `continuityIssueDispositionFailure`（session / forbidden / conflict /
  not_found / local）、`continuityIssueDispositionTarget`（候选镜像 id、
  已加载候选 id、面板四态、run 状态与 issue 归属的本地门禁；不匹配返回
  `null`，页面零请求）。所有失败文案固定，不回显响应正文。
- 章节工作台状态机：
  - 未处置 → 两个按钮；点击只调 Q-B `saveContinuityIssueDisposition`，
    body 只含当前 run / issue id 与所点按钮固定的 decision；
  - 同 issue 的 in-flight 用 ref 判定，同 tick 双击只发 1 次 POST；
    在途时该 issue 两个按钮同时 disabled 且 `aria-busy`;
  - 成功**不写乐观状态**：立即调用既有 `loadContinuityReview` 发真实 GET，
    由面板 / 轮询接管；按钮在服务端 disposition 回显后消失；
  - 409 固定「该问题已做出不同处置，已重新读取」、404 固定
    「审阅记录已变化，已重新读取」，两者都触发 GET；404 导致 issue 消失时
    提示留在面板层；403 固定权限文案；401 走 `handleSessionError`；
  - 5xx / 网络 / 畸形响应只写本 issue 局部错误，保留证据与两个按钮可重试；
  - 切换候选、手动重新读取、卸载都会自增处置序号并 abort 在途 POST；
    迟到成功 / 失败因序号或候选不符完全静默，不写状态、不复活按钮。
- 边界：不渲染撤销 / 改判 / 批量处置 / 修订候选 / 采纳 / 写回入口；
  不写 URL / localStorage / sessionStorage / 日志；问题与证据继续按纯文本渲染。
  只改 panel helper、章节页、panel 单测与 continuity E2E；不改 Q-A / Q-B
  后端、route、client、DB / migration / Worker / Coordinator，无 migration。
- 测试：panel / helper 单测新增 7 条（54 条总计）；真实 Worker E2E 在既有
  3 条 `@c1-writing` 中扩展 handled 落库与回显；新增
  `continuity-review-disposition-ui.spec.ts` **10** 条 `@continuity-review`
  浏览器用例（ignored、双击、200 幂等、409、404、500 / 网络、已有处置、
  候选切换迟到、390×844、URL / storage）。九段 E2E 286 → **296**。
- 灵敏度（均恢复）：`canDispose` 忽略 `disposition !== null` → 已处置无按钮
  用例失败；移除单 issue in-flight 早退 → 双击用例出现 2 次 POST。

### C1-D-D-D-R-A Continuity 修订 Agent 与内存草稿（本地复审通过）

只生成**内存中的完整章节修订草稿 preview**，不写 `chapter_candidates` 或正式
版本，不接 HTTP / client / UI / Worker / Coordinator / Runtime / ToolWorkflow。

- Agent：`novel.continuity.revision` / `1.0.0` /
  `continuity_revision_draft@1.0.0` / step `continuity.revision.generate`
  （只作常量，不注册工具）。输入顶层恰好
  `chapter { chapterNo, title }`、`draft`、`issue`（severity / category /
  evidence / explanation / suggestion / relatedFactIds / relatedNodeKeys /
  relatedChapterNos）、`contract { goal, mustInclude, mustNotInclude,
  characters, scenes, targetWords }`、`storyMemory`（沿用 Continuity 的五字段
  安全投影与上限）。不接受任何作者 / Work / 章节 / 候选 / run / issue UUID、
  prompt、provider、model、Cookie、Key、租约或数据库行。
- 输入校验顺序：先 Schema（顶层与所有嵌套 exact-key；未知字段、数组代替
  object、`null` 必填项、类型 / 长度 / 数量越界 → `AGENT_INPUT_INVALID`，
  Provider 0 次），再语义：`issue.evidence.trim()` 必须仍是 `draft` 的连续
  子串；三类引用必须逐个命中本次 Story Memory，失败同样 Provider 0 次。
- 输出顶层恰好 `revisedContent` / `addressedIssueEvidence` /
  `changeSummary`。服务端校验：`revisedContent` trim 后 1200..200000 字符、
  `countWords >= 1200`、与来源 draft trim 后不同；`addressedIssueEvidence`
  逐字等于输入 `issue.evidence`；`changeSummary` trim 后 1..1000 字符。全部
  失败统一 `AGENT_OUTPUT_INVALID`，错误只含路径与固定原因，不回显正文 /
  evidence / 摘要；语义失败仍保留本次 provider / model / usage / latency。
- Mock：按 system prompt 身份 `novel.continuity.revision` 在
  `novel-mock-provider.ts` 分派；返回合成的完整替换正文（约 1388 个非空白
  字符），`addressedIssueEvidence` 精确复制输入，`changeSummary` 固定；不
  复制候选正文全文 / Story Memory / 请求 JSON / 上游 suggestion，同输入重复
  输出 byte-equivalent。
- 只读 prepare（同一 `RepeatableRead` 事务）：Work 属于 author → Chapter
  属于 Work 且仍允许生成 → source candidate 属于 Work / Chapter 且
  `status='candidate'` → 原冻结合同属于同一 task / chapter / work → 该候选
  最新 continuity run 必须 `succeeded + passed=false` 且 `runId` 命中 →
  `issueId` 属于该 run → 无 disposition → 同事务构建 Story Memory 快照 →
  issue 引用仍命中快照。畸形 UUID / `maxChapters` 为 `VALIDATION_FAILED`；
  归属 / 链 / latest-run / 引用脱节统一 404 `CONTINUITY_ISSUE_NOT_FOUND`；
  已 `handled` / `ignored` 为 409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN`
  （本卡唯一新增错误码）。
- 模型调用在事务**之后**，Provider 恰好 1 次（输入语义失败为 0 次）；
  返回 `workId / chapterId / sourceCandidateId / sourceRunId / sourceIssueId
  / chapterNo / sourceWordCount / revisedContent / revisedWordCount
  / addressedIssueEvidence / changeSummary / storyBibleId
  / storyBibleVersionNo / sourceRevisions / memoryTruncated / provider
  / model / usage`；`revisedWordCount` 由服务端 `countWords` 重算；
  `sourceRevisions` 只复制七类安全引用。
- 零副作用：不建 task、不写 `task_contexts` / `llm_call_logs` / audit，不改
  run / issue / disposition / candidate / chapter / 正式版本 / Story Bible /
  Entity / WorkSetting；失败同样零写入。preview 不进入 URL / storage / 日志。
- 测试：Agent / Mock **13** 条纯单测、真实 PostgreSQL **13** 条；workflow
  1317 → **1343**、全仓 **2716**、九段 E2E **296**、空库
  **26 / 36 / 42 / 122**。灵敏度（均恢复）：移除 disposition 门禁 → 409
  用例失败；移除 evidence 逐字校验 → 精确匹配用例失败。
- 下一步：单独持久化 / commit 卡（新候选或正式版本），仍必须作者确认。

### C1-D-D-D-R-B Continuity 修订候选持久化（本地复审通过）

把 R-A 的**内存 preview** 持久化为独立 append-only 修订候选
`novel_continuity_revision_candidates`；不写 `chapter_candidates` /
`chapter_versions`、正式正文、Story Bible / Entity / WorkSetting，不建 task，
不写 `task_contexts` / `audit_logs` / `llm_call_logs`，不接 API / client / UI /
Worker / Coordinator / Runtime / ToolWorkflow。

- 服务：`createNovelContinuityRevisionCandidate(db, input)`，新增唯一错误码
  `CONTINUITY_REVISION_SOURCE_CHANGED`（409）。
- 固定顺序：
  1. R-A 只读 `prepare`（同一套门禁 + Story Memory 投影）；
  2. 计算 `source_snapshot_digest`（放行字段：source candidate id + 正文、
     source run / issue 全部字段、冻结合同全部字段、Story Bible id / version、
     七类 `sourceRevisions`、与 Agent 完全相同的安全 Story Memory 投影）；
  3. 查 `(source_issue_id, source_snapshot_digest)` 既有候选：命中直接返回
     `deduplicated=true`，Provider **0 次**；
  4. 事务外调用修订 Agent，Provider **恰 1 次**；
  5. 重新进入 `runWorkWrite` 的 Work 锁事务：**重跑 R-A 全部门禁**、重算
     digest 并与 preview 比较、再校验输出（正文 / 字数 / evidence / summary），
     最后 INSERT。
- 写锁重验失败（candidate / run / issue / disposition / Story Memory /
  Story Bible version / 七类 ref 与 preview 不一致）统一 409
  `CONTINUITY_REVISION_SOURCE_CHANGED`，不覆盖、不重试、零写入。
- 幂等与并发：`UNIQUE(source_issue_id, source_snapshot_digest)` +
  `ON CONFLICT DO NOTHING` + 读回既有行；同快照串行重试 Provider 0 次，
  并发最终只落 1 行。
- 数据库兜底（直接 INSERT 绕过服务也拒绝）：状态只允许 `candidate`；章节仍
  可生成；source candidate 仍是 `candidate`；source run 是候选最近一次且
  `succeeded + passed=false`；issue 属于该 run 且无 disposition；Story Bible
  是 Work 当前版本；正文 / 字数 / evidence / summary / 两个 digest / 七类
  refs 形状自洽。UPDATE / DELETE 一律被 append-only 触发器拒绝。
- DTO 只含 `candidateId / workId / chapterId / sourceCandidateId / sourceRunId
  / sourceIssueId / sourceSnapshotDigest / contentDigest / content / wordCount
  / addressedIssueEvidence / changeSummary / storyBibleId
  / storyBibleVersionNo / sourceRevisions / status / provider / model
  / createdAt / deduplicated`；不含 prompt / raw response / Key / Cookie /
  租约 / 原始 snapshot。
- 测试：真实 PostgreSQL **14** 条；workflow 1343 → **1357**、全仓 **2730**、
  九段 E2E **296**、空库 **27 / 37 / 44 / 131**。灵敏度（均恢复）：移除写锁
  digest 重验 → 来源变化用例失败；移除幂等早退 → 重试 Provider 由 0 变 1。
- 下一步：作者可见的修订候选选择 / 采纳或正式版本 commit 卡，仍必须作者确认。

### C1-D-D-D-R-B-REV-01 Schema 与 guard 引用完整性（本地复审通过）

只修两个阻断项，不扩大范围；服务语义、幂等、source digest、append-only 与
Q-A / Q-B / Q-C / R-A 行为不变。

- Prisma：新增 `NovelContinuityRevisionCandidate`（全部列、`@map`、
  `@db.Uuid`、`@db.Char(64)`、`Json`、`@db.Timestamptz(3)`、
  `@@unique([sourceIssueId, sourceSnapshotDigest])`、
  `@@unique([id, workId, chapterId])`、`@@index([chapterId, createdAt])`、
  `@@map`），并补齐 `NovelContinuityReviewRun` / `NovelContinuityReviewIssue`
  以支撑复合外键 relation；User / Work / Chapter / ChapterCandidate /
  ReviewRun / ReviewIssue / StoryBible / StoryBibleVersion 八处反向 relation
  全部使用显式 relation name。唯一键 / 索引名与数据库实际名称用 `map` 对齐，
  复合外键也带 `map`。`prisma validate` / `prisma generate` 通过；对
  `novel_continuity_revision_candidates` / `review_runs` / `review_issues`
  三张表的 `migrate diff` 为空。migration 补一条直接 `author_id → users(id)`
  外键以与 User relation 对齐（复合 work_author 仍保留）。
- Database guard：`source_revisions` 除形状 / 七类 / 不重复外，还必须与所选
  `story_bible_versions(story_bible_id, version_no)` 行的七类
  `*_artifact_id` / `*_revision_no` **逐项一致**（按 artifactType 排序后比较，
  天然忽略顺序；缺失 / 额外 / 交换 / 错 revision 一律拒绝）。直接 SQL 无法再
  写入“类型合法但引用伪造”的行。
- 新增真实 PostgreSQL 测试：交换两个 artifactId、篡改一个 revisionNo、把
  concept 槽位换成另一个真实 artifactId 均被拒绝且零行；精确七项允许写入。
- 测试：workflow **1358**、全仓 **2731**、九段 E2E **296**、空库
  **27 / 37 / 44 / 131**；三项灵敏度（移除 digest 重验、移除幂等早退、移除
  guard 引用比对）先失败后恢复 15/15。未改 API / client / UI / Worker /
  Coordinator / Runtime / ToolWorkflow，未推送远端。

### C1-D-D-D-R-C 修订候选 API 与严格 client（本地复审通过）

只把 R-B 的核心能力暴露给作者会话，不重写 Provider / source digest / 幂等，
不接 UI / Worker / Coordinator / Runtime / ToolWorkflow。

- 新增目录：
  `apps/web/app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/
  continuity-review/issues/[issueId]/revision-candidate/route.ts`。
- `POST`：`assertTrustedOrigin` → `requireAuthorSession` → 四个路径 id
  `normalizeUuid` → `readJsonObject` → `rejectUnknownFields(['runId'])` →
  `runId` UUID → 服务端 Provider → `createNovelContinuityRevisionCandidate`。
  - body 恰 `{ runId }`；author / provider / model / prompt / requestId / 正文
    不可提交；
  - Provider：`readProviderConfig()` 为 `mock` 时使用
    `createNovelMockProvider()`（按修订 Agent 身份返回确定性输出），否则
    `createModelProvider(config)`；配置失败稳定 502 `MODEL_NOT_CONFIGURED`，
    不回显 Key / Base URL / 环境变量名；
  - 201 首次 / 200 同快照幂等；409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN` /
    409 `CONTINUITY_REVISION_SOURCE_CHANGED`；404 `CONTINUITY_ISSUE_NOT_FOUND`
    （归属 / 旧 run / 跨作者统一）；400 `VALIDATION_FAILED`；
  - 响应恰为 R-B DTO 20 字段 + `Cache-Control: no-store`。
- `GET`：只读；`requireAuthorSession` → 新增
  `readLatestNovelContinuityRevisionCandidate(db, input)`，在
  `RepeatableRead` 内依次校验 Work / Chapter / source candidate / issue 同链，
  再取 `ORDER BY created_at DESC, id DESC LIMIT 1`。
  - 无候选 / 跨作者 / 错链统一 404
    `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`（新增唯一错误码）；
  - 不检查 disposition，issue 后来被处置仍可读取既有候选；
  - 不读 Provider 配置、不写任何表；返回同一 20 字段 DTO，
    `deduplicated` 固定 `false`。
- web `api.ts`：新增 `ContinuityRevisionCandidate`（20 字段）、
  `ContinuityRevisionSourceRevision` / `CONTINUITY_REVISION_SOURCE_KEYS`、
  `parseContinuityRevisionCandidate`、
  `fetchContinuityRevisionCandidate` / `createContinuityRevisionCandidate`。
  - 本地 UUID 校验失败 → 400 `VALIDATION_FAILED` 且零请求；
  - GET 只接受 200 且 `deduplicated=false`；POST 只接受 200/201，201 必须
    `false`、200 必须 `true`；
  - `sourceRevisions` 恰 7 项、七类各一次、`artifactId` UUID、`revisionNo`
    正整数；content 1..200000、summary 1..1000、evidence 1..300；
  - 400 / 401 / 403 / 404 / 409 稳定错误码原样保留；畸形响应收敛
    `INTERNAL_ERROR` 且不回显正文；
  - 支持 `AbortSignal`；不写 URL / localStorage / sessionStorage / 日志。
- 测试：route **12** 条真实 PostgreSQL（含本地 OpenAI 兼容服务在 Provider
  调用期间真实改库验证 409）；client **16** 条；两项灵敏度（GET 去掉
  issue / candidate 归属过滤、client 去掉 200/201 dedup 一致性）先失败后恢复。
- Codex 独立复审：route **12/12**、client **16/16**、全仓 **2759**、九段
  E2E **296**、空库 **27 / 37 / 44 / 131**、format / lint / typecheck /
  build / whitespace 全部通过；两项灵敏度独立复验命中。POST 不重写 R-B
  Provider / digest / 幂等，GET 不构造 Provider 且不写表；边界符合任务卡。
- 明确不做：UI / React / 浏览器 E2E；Worker / Coordinator / Runtime /
  ToolWorkflow；改 R-B migration / guard / service；改 Q-A / Q-B / Q-C；
  写 chapter candidates / versions / 正式正文；Story Bible / Entity /
  WorkSetting 写回；推送远端。

### C1-D-D-D-R-D Continuity 修订候选 UI（章节工作台，本地复审通过）

页面只消费 R-C 的 GET / POST，不新增 API、不改 DTO parser、不写任何表：

- `apps/web/src/lib/continuity-revision-candidate-view.ts` 是纯 helper：
  - 候选读取态为 `idle / loading / missing / present / error`；只有明确的
    `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` 记为 `missing`，401 / 403 /
    5xx / 网络 / 畸形响应一律 `error`，绝不误判成「尚无候选」；
  - `canGenerateContinuityRevision` 要求同时满足：面板 `ready`、当前 run
    `succeeded + passed=false`、issue `disposition=null`、候选读取态
    `missing`；
  - 按钮在途固定「正在生成…」并 `disabled + aria-busy`，只锁当前 issue；
  - 稳定错误码 → 固定文案：409 问题已处置（重读 continuity）、409 来源已
    变化（保留当前 issue，可单独重读）、404 记录变化（重读）、502
    `MODEL_NOT_CONFIGURED`（含 client 把 code 收敛为 `INTERNAL_ERROR` 时按
    HTTP 502 识别）、5xx / 网络局部可重试；401 / 403 走既有会话 / 权限处理；
  - DTO → 展示模型只含 `changeSummary` / `addressedIssueEvidence` /
    `content` / `wordCount` / `createdAt` 与「七类来源已锁定」摘要。
- 章节工作台在 continuity 数据 ready 后为每条 issue 读取一次候选（只读、
  不轮询、页面 hidden 不发起）；run 变化清空全部本地状态并重读。
- 生成只调 `createContinuityRevisionCandidate`，body 由 client 收敛为
  `{ runId }`；同 issue 在途用 ref 集合挡住同 tick 双击；201 / 200 dedup
  都用服务端真实 DTO 替换当前 issue，不做乐观伪造。
- 切换候选 / 重新读取 / 卸载会 abort 全部在途 GET / POST 并自增 epoch；
  迟到成功或失败同时校验 epoch 与候选镜像 id，完全静默。
- 不自动生成、不自动重试、不处置、不采纳、不替换正文、不写
  `chapter_candidates` / `chapter_versions`；URL / storage / 日志不出现正文、
  prompt、Cookie 或 Key；候选正文按纯文本渲染。
- REV-01：终态 `succeeded` 的 continuity 不会再轮询，候选加载 effect 必须
  在 run 成功时注册 `visibilitychange` + `window focus`。页面隐藏时只登记
  监听、不发任何候选 GET；恢复可见时仅补读仍为 `idle` 或上次 `error`
  且无在途请求的 issue，`loading / missing / present` 一律跳过。由于两个
  事件可能同 tick 触发，读取状态用 ref 同步镜像（先写 `loading` 再 setState），
  配合既有 abort 集合保证每次恢复最多 1 次 GET；hidden 期间不轮询。
- Codex 独立复审：原 hidden→visible 缺口由临时浏览器复现确认；REV-01 后
  目标 E2E **11/11**、全仓 **2776**、完整九段 E2E **307**、空库
  **27 / 37 / 44 / 131**、lint / typecheck / build / whitespace 通过。
  受控改动文件 Prettier 通过；仓库级 format 仅命中未跟踪 `.tmp` 临时脚本。

### C1-D-D-D-R-E-A 修订候选提交为正式版本（本地复审通过）

本轮只交付 schema / migration + workflow 服务层，不接 API / UI / Worker /
Coordinator / Runtime / ToolWorkflow：

- `chapter_versions.source` 扩展为 `ai | human | revision`；
  新增 `source_revision_candidate_id`，`revision` 必须同时绑定
  `source_candidate_id`（原章节候选）与该修订候选；
- 一条 `CHECK chapter_versions_source_check` 精确约束三种来源的列组合；
  `source_revision_candidate_id` 部分唯一（非空时唯一）；
  复合外键 `(revision, work_id, chapter_id) → novel_continuity_revision_candidates`
  在数据库层拒绝跨 Work / Chapter 错链；
- `commitNovelContinuityRevisionAsChapterVersion` 在单个 `runWorkWrite`
  事务内：锁 Work / chapter / revision / source candidate → 重读最新正式版本 →
  逐字复制 `content` / `wordCount` 追加新版本 → 来源候选一次
  `candidate → adopted` → 章节 `in_review` → 脱敏审计
  `chapter.revision_candidate_committed`；
- 同一修订候选重放幂等（章节后来 finalized 也一样）；来源候选已 adopted →
  409 `CONTINUITY_REVISION_SOURCE_CHANGED`；不存在 / 跨作者 / 错链统一 404
  `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`；章节 finalized / abandoned →
  409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`；
- **不重新检查 issue disposition**：候选已按 R-B 未处置快照生成，作者之后把
  issue 标为 handled / ignored 不影响已保存候选提交；
- 不写 `chapter_candidates` 新行、不写 Story Bible / Entity / WorkSetting、
  不创建 task、不自动采纳；既有 adopt / human / finalize 不变；
- 新增 **16** 条真实 PostgreSQL 测试；两项灵敏度先失败后恢复。
- Codex 独立复审：目标 PostgreSQL **16/16**、全仓 **2792**、完整九段
  E2E **307**、空库 **28 / 37 / 44 / 131**、Prisma validate / lint /
  typecheck / build / 受控文件 Prettier / whitespace 通过；三来源约束、
  双来源唯一、复合外键、锁序、幂等、并发与审计回滚均成立。

### C1-D-D-D-R-E-B 修订候选提交 API 与严格 client（本地复审通过）

只把 R-E-A 的提交服务暴露给作者会话，不重写版本逻辑，不接 UI / Worker /
Coordinator / Runtime / ToolWorkflow：

- 新增 `POST` route：
  `apps/web/app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/
  continuity-review/issues/[issueId]/revision-candidate/commit/route.ts`。
  - 校验顺序：`assertTrustedOrigin` → `requireAuthorSession` → 四个路径 id
    `normalizeUuid` → `readJsonObject` → `rejectUnknownFields(['runId',
    'revisionCandidateId'])` → 两个 body UUID → R-E-A 服务；
  - body 恰 `{ runId, revisionCandidateId }`；author 只来自会话，
    provider / model / prompt / content / authorId / requestId 不可提交；
  - route 不写任何版本逻辑：锁、版本号、来源迁移、章节状态与审计全部在服务
    的同一 `runWorkWrite` 事务内；
- 原子归属：R-E-A 服务新增可选 `expectedSourceCandidateId` / `expectedRunId` /
  `expectedIssueId`。route 用路径 candidateId、路径 issueId 与 body runId 传入；
  三项在 `lockRevisionCandidate` 的**同一条** `SELECT ... FOR UPDATE` 条件中
  精确匹配，任一错链统一 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`，
  不做事务外预读；畸形 UUID `VALIDATION_FAILED`；
- 首次提交 201 `deduplicated=false`；同修订候选重放 200 `deduplicated=true`
  （不新增版本、不重复改状态、不重复写审计）；来源候选已 adopted →
  409 `CONTINUITY_REVISION_SOURCE_CHANGED`；章节 finalized / abandoned →
  409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`；版本 / 来源唯一冲突 →
  409 `CHAPTER_VERSION_CONFLICT`；死锁 / 序列化失败 →
  409 `CONCURRENT_MODIFICATION`；
- 不重新检查 issue disposition：已保存候选在 issue handled / ignored 后仍可
  提交；
- 响应恰为
  `{ version: { versionId, versionNo, wordCount, chapterStatus,
  sourceCandidateId, revisionCandidateId, deduplicated } }`，
  `Cache-Control: no-store`；不返回正文、prompt、provider、model、
  Story Memory、digest 或租约；
- web `api.ts`：新增 `ContinuityRevisionCommittedVersion` /
  `ContinuityRevisionCommitResult`、`parseContinuityRevisionCommitResult`、
  `commitContinuityRevisionCandidate`。
  - 六个 UUID 先本地校验，非法 → 400 `VALIDATION_FAILED` 且零请求；
  - 同源 POST、`credentials: 'same-origin'`、`cache: 'no-store'`，
    body 恰 `{ runId, revisionCandidateId }`，支持 `AbortSignal`；
  - 只接受 200 / 201：201 必须 `deduplicated=false`、200 必须 `true`；
  - 响应逐层 exact-key（顶层只有 `version`，版本恰 7 字段），未知 / 缺失 /
    Symbol / 类型错误收敛 `INTERNAL_ERROR` 且不回显正文；
  - 400 / 401 / 403 / 404 / 409 稳定错误码原样保留；
    不写 URL / localStorage / sessionStorage / 日志；
- `versionSourceLabel`：`human → 人工`、`revision → 修订`、其他 → `AI`；
- 测试：route **12** 条真实 PostgreSQL、client **11** 条、service 新增
  **2** 条期望归属用例；两项灵敏度（移除 `source_issue_id` 原子匹配、
  移除 client 200/201 dedup 一致性）先失败后恢复；
- 明确不做：UI / React / 浏览器 E2E；Worker / Coordinator / Runtime /
  ToolWorkflow；改 R-A / R-B / R-C / R-D、R-E-A schema / migration / 幂等语义、
  Q-A / Q-B / Q-C、adopt / human / finalize；Story Bible / Entity /
  WorkSetting 写回；自动提交 / 采纳 / 处置；新 migration；推送远端。
- Codex 独立复审：目标 route+client **23/23**、全仓 **2817**、完整九段
  E2E **307**、空库 **28 / 37 / 44 / 131**、lint / typecheck / build /
  受控文件 Prettier / whitespace 通过；锁内原子归属、200/201 dedup、
  issue disposition 放行和 7 字段安全响应均符合卡。

### C1-D-D-D-R-E-C：修订候选「提交为正式版本」UI 与浏览器 E2E（2026-11-28）

- 入口唯一：仅当该 issue 的 revision candidate GET 为 `present`、当前 source
  chapter candidate `status='candidate'`、chapter 非 `finalized / abandoned`、
  候选 `sourceRunId` 等于当前 run、`sourceCandidateId` 等于当前候选，且本页
  尚未成功提交过时，才显示「提交为正式版本」。issue disposition **不参与**
  门禁：已 handled / ignored 仍可提交已保存候选。
- 点击只打开确认弹窗，不发请求。确认弹窗固定说明：提交会新增一个仅追加的
  正式章节版本、原章节候选进入已采纳、不自动处理 Continuity 问题、不修改
  Story Bible / Entity / WorkSetting。取消 / 关闭零 POST。
- 确认后只调用 R-E-B `commitContinuityRevisionCandidate`，六项身份来自当前
  work / chapter / candidate / issue / run / revision candidate；body 仍恰为
  `{ runId, revisionCandidateId }`。201 首次与 200 dedup 都按服务端成功处理，
  固定提示区分「已提交为正式版本 N」与「正式版本 N 已存在」。
- 成功后不乐观伪造版本：先关闭弹窗、作废其它在途提交，再真实 GET 刷新当前
  source candidate、章节正式版本列表并选中最新版本、章节状态；修订候选卡
  保留只读，提交入口隐藏；不处置 issue、不写回 Story Bible / Entity /
  WorkSetting、不切换候选。
- 失败固定映射：404 记录变化 / 409 来源变化 → 局部提示并重读修订候选、
  章节、版本与来源候选；409 章节定稿 / 废弃 → 局部提示并重读章节；409
  版本 / 并发冲突 → 局部提示并重读正式版本；403 固定权限；502 / 5xx /
  网络局部可重试并保留确认前内容；401 走会话；所有文案不回显响应正文。
- 时序：同 issue 同 tick 双击只发 1 次 POST（同步 in-flight ref）；在途只锁
  当前 issue，入口按钮 `disabled + aria-busy`、弹窗确认显示「处理中…」；
  提交 POST 使用独立 epoch / AbortController，切换候选、重新读取 continuity、
  提交成功刷新、卸载都会 abort 并递增，迟到成功 / 失败完全静默，不与 R-D
  候选 GET 序号互相干扰。
- 安全：正文 / 证据 / 提示全部纯文本；不写 URL / localStorage /
  sessionStorage / 日志；390×844 面板无横向溢出；请求无 query、无正文、
  provider、model、digest。
- 测试：helper / 页面 **20** 条单测 + 浏览器 **11** 条 E2E；九段 E2E
  307 → **318**；web **1134**、全仓 **2837**、空库 **28 / 37 / 44 / 131**；
  无 migration。
- 明确不做：Worker / Coordinator / Runtime / ToolWorkflow；改 R-E-A commit
  service、R-E-B API / client / schema / migration、Q-A / Q-B / Q-C、
  adopt / human / finalize；Story Bible / Entity / WorkSetting 写回；自动
  提交 / 采纳 / 处置；推送远端。
- Codex 独立复审：目标 helper / 页面单测 **20/20**、web typecheck、受控文件
  Prettier 与 whitespace 通过；并在包含同一 R-E-C 代码的独立升级 worktree
  复跑全仓 **2837**、完整九段 E2E **318**、空库 **28 / 37 / 44 / 131** 与
  production build。身份门禁、确认零请求、201/200 真实刷新、失败重读、
  双击与迟到隔离均符合卡，未发现阻断项。
