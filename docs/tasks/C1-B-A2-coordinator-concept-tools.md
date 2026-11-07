# Trae 任务卡：C1-B-A2 Coordinator 1.1 与 Concept Tools/API

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/plans/C1-coordinator-agent-runtime.md`
5. `docs/tasks/C1-B-A1-story-artifact-concept.md`
6. `docs/tasks/C1-B-A1-REV-01-artifact-decision-consistency.md`
7. 本卡

基线：`dfdba4c C1-B-A1-REV-01`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

本卡只做后端纵向闭环：

```text
Coordinator 选择 concept.generate
→ Concept Agent 生成候选
→ 下一轮 Coordinator 选择 request_approval
→ run 进入 waiting_approval
→ API 读取 / 作者决策
→ approved / rejected 后 run queued
```

本卡包含：

- Coordinator 1.1 严格动作；
- `concept.generate` / `artifact.request_approval` ToolWorkflow；
- Runtime 事务化工具提交；
- Concept artifact 只读 API；
- 作者 decision API；
- Mock 分派与后端测试。

不包含：

- 页面 / UI / 浏览器 E2E（C1-B-A3）；
- World / Character / Plot / Outline；
- Work 绑定；
- 正式故事资料投影。

## Coordinator 1.1

新增 `novel.coordinator@1.1.0`，保留 1.0.0 供历史测试。

action：

```text
ask_user
call_tool
request_approval
finish
```

本卡 tool：

```text
ask_user
concept.generate
artifact.request_approval
finish
```

建议保持现有 JSON Schema 子集可表达，不引入 oneOf：

```json
{
  "action": "call_tool",
  "objective": "生成故事创意候选",
  "tool": "concept.generate",
  "input": {
    "question": null,
    "options": [],
    "finishReason": null,
    "focus": null,
    "artifactId": null,
    "revisionNo": null
  },
  "decisionSummary": "基础创作信息已足够，先生成创意候选。"
}
```

规则：

- 顶层与 input 均拒绝未知字段；
- `action/tool` 配对严格；
- input 继续做安全文本扫描；
- Coordinator 不输出 SQL / Prisma / 路径 / shell / HTML；
- 不直接写 artifact / Work / entity；
- 每次只允许一个 action。

## 动态 allowed tools

Runtime 从数据库计算，不信任模型：

| DB 状态 | 可用工具 |
| --- | --- |
| 无 concept artifact | `ask_user` / `concept.generate` / `finish` |
| concept draft | `ask_user` / `artifact.request_approval` / `finish` |
| concept rejected | `ask_user` / `concept.generate` / `finish` |
| concept approved | `ask_user` / `finish` |
| waiting_approval | Worker 不运行 |

`concept.generate` 与 `artifact.request_approval` 都不允许在 `waiting_approval` 调用。

## ToolWorkflow 与 Runtime 事务

A1 服务已有模型调用和 artifact 写库。A2 必须把它们接入 Runtime 的单步事务。

### 关键要求

模型调用不得发生在长数据库事务中。正确顺序：

```text
Coordinator 事务外调用
→ 选择 tool
→ tool 在事务外完成必要模型调用
→ 立即写 tool call telemetry
→ 打开单步事务
→ 锁 run + artifact
→ 重新校验 run version / lease / artifact revision
→ 写 artifact revision / status + step + run state
→ commit
```

必须拆分或复用 A1 服务，使：

- `createConceptCandidate` 的模型调用与业务 commit 可分离；
- `requestConceptApproval` 不再在 Runtime 外单独推进 run；
- Runtime 和 API 决策不能各自产生两套状态迁移。

### `concept.generate`

输入只允许：

```json
{
  "focus": "可选，最多 2000 字"
}
```

流程：

- allowed from `running`；
- 调用 Concept Agent；
- 同内容 draft 幂等；
- 首次创建 artifact + revision；
- rejected 后创建新 revision；
- approved 后拒绝；
- artifact + revision + step + run queued/version+1 在同一事务提交；
- 实际模型调用立即写 `call_kind='tool'` telemetry；
- 失败只影响当前 run step，不写半成品。

### `artifact.request_approval`

输入：

```json
{
  "artifactId": "uuid",
  "revisionNo": 1
}
```

流程：

- allowed from `running`；
- artifact 必须 current / draft；
- artifact pending_approval + step + run waiting_approval/version+1 同一事务提交；
- 不调用模型；
- 旧版 artifact / run 冲突返回稳定错误；
- 不能把 approved / rejected 再次送入确认。

### Fence

所有 ToolWorkflow commit 必须：

- run row lock；
- artifact row lock（若存在）；
- `state_version`；
- `current_revision`；
- `locked_by + lease_until > clock_timestamp()`；
- 取消优先；
- step fence；
- 旧 Worker 晚返回只可写 call telemetry，不写 artifact / step / run state。

## Mock 分派

Worker 仍只构造一次 novel provider。

Mock 模式需要一个组合 Provider：

- Coordinator 调用返回 `novel.coordinator@1.1.0` action；
- Concept 调用返回 `novel.concept@1.0.0` output；
- 不读时钟 / Key / 网络；
- 两套输出都通过各自严格校验。

不能靠测试替换 Runtime 或写死“第一调用 coordinator、第二调用 concept”的全局计数；
分派必须依据 Agent 请求内容或显式 model / prompt 标识。

## API

### 读取 concept

```text
GET /api/novel-runs/:runId/artifacts/concept
```

只返回：

```text
artifactId
runId
status
currentRevision
revisionNo
schemaVersion
content
sourceAgent
sourceAgentVersion
decision { value, decidedAt } | null
```

不返回 stateSummary、prompt、provider/model 日志、租约、step decision。

### 作者决策

```text
POST /api/novel-runs/:runId/artifacts/:artifactId/decision
```

请求只允许：

```json
{
  "expectedVersion": 7,
  "revisionNo": 1,
  "decision": "approved"
}
```

- 只有 run waiting_approval、artifact pending/current 可决策；
- approved / rejected 与 decision / run queued 同事务；
- 同决定幂等，不同决定 409；
- version / revision stale 409；
- 作者隔离 404、管理员 403、未登录 401、写接口 Origin；
- `Cache-Control: no-store`。

新增/稳定错误码按 A1 卡定义，并补 HTTP 映射。

## 测试

真实 PostgreSQL，不联网、不 skip。

1. Coordinator 1.1 action/tool/input 契约；
2. 无 artifact → concept.generate；
3. concept generate → step/artifact/run 同事务；
4. draft → request approval → waiting_approval；
5. approved 后 allowedTools 不再含 concept.generate；
6. rejected 后允许新 revision；
7. 旧 Worker 晚返回不覆盖 artifact / step / run；
8. 模型失败不写半成品；
9. tool call telemetry / usage；
10. GET API DTO / 权限 / 脱敏；
11. decision API 201/200/409/404/401/403/Origin；
12. decision 与 run queued 同事务；
13. 并发决策、旧 version、旧 revision；
14. 同步重试不重复 artifact revision / step；
15. 现有 C1-A / C1-B-A1 回归。

## 文档

更新：

- `docs/03`：无 schema 变化则明确“不改表”；
- `docs/08`：Coordinator 1.1、ToolWorkflow、事务边界、API；
- `docs/09`：能力、测试数、下一步 A3、风险与决策；
- `docs/07`：C1-B-A2 状态与 A3 下一步。

## 验证

```bash
pnpm --filter @novel/workflow test
pnpm --filter @novel/web test
pnpm --filter @novel/worker test
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
git diff --check
git show --check
```

必须：

- 全量单测；
- 空库 migration 检查；
- 浏览器 E2E 回归；
- 至少两次灵敏度验证。

建议灵敏度：

1. 删除 allowedTools 状态门禁 → approved 后再次 generate 用例失败；
2. 把 artifact / step / run 拆成两个事务 → 事务失败残留用例失败；
3. 删除 decision run version fence → 旧决策用例失败。

本卡无新增 UI，浏览器 E2E 只做回归；C1-B-A3 必须新增概念候选 UI E2E。

## 不做

- Concept UI / 批准拒绝按钮；
- World / Character / Plot / Outline；
- Work 创建 / 绑定；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- Coordinator 1.1 / ToolWorkflow / Runtime 事务；
- Mock 分派；
- GET / decision API；
- 幂等、fence、事务回滚、跨作者证据；
- 全量单测、E2E 回归、静态检查、build；
- 最低两次灵敏度；
- 未做项；
- 等待复审。
