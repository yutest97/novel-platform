# Trae 任务卡：C1-B-B2-B Characters Coordinator 与确认 API

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B2-A-characters-artifact-agent.md`
5. `docs/tasks/C1-B-B2-A-REV-01-artifact-read-type-isolation.md`
6. 本卡

基线：`1defc5a C1-B-B2-A-REV-01: 修复 typed reader 的 artifact 类型隔离`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

本卡完成 Characters 的后端调度与 HTTP 确认链路：

```text
approved Concept + approved World
→ Coordinator 调 characters.generate
→ characters draft
→ artifact.request_approval
→ waiting_approval
→ 作者批准 / 拒绝
→ queued，交给 Coordinator 继续
```

C1-B-B2-C 才做 Characters 候选 UI 与浏览器 E2E。

本卡不创建 Work、不写回正式 Entity、不生成 Plot / Outline，也不新增 migration。

## Coordinator 1.3

新增 `novel.coordinator@1.3.0`，保留 1.0 / 1.1 / 1.2 历史契约。

必须先新增并冻结：

```text
NOVEL_COORDINATOR_V1_2_TOOL_NAMES
```

其内容为本卡扩展前的 1.2 工具集合：

```text
ask_user
concept.generate
world.generate
artifact.request_approval
finish
```

1.2 输出 Schema 固定使用该冻结枚举；不能继续引用可变的全局工具数组。

1.3 action → 允许工具集合：

```text
ask_user         → ask_user
call_tool        → concept.generate | world.generate | characters.generate
request_approval → artifact.request_approval
finish           → finish
```

要求：

- `call_tool` 仍只使用 `focus`，不增加任意 JSON；
- 最终工具必须同时存在于 Runtime 本轮数据库计算出的 `allowedTools`；
- 模型不能在 World 未 approved 时调用 `characters.generate`；
- `request_approval` 仍只接受 artifactId / revisionNo，类型由数据库识别；
- 未知 action / tool / 字段、非法字段互斥、危险文本继续拒绝；
- 生产 Runtime 固定使用 1.3；1.2 继续可独立通过 `AgentRunner` 回放。

Prompt 至少明确：

- Concept approved 后才 World；World approved 后才 Characters；
- World 不存在 / rejected 时不得跳到 Character；
- Character draft 时先请求作者确认；
- Characters approved 是终态；
- Character 输出是候选，不是正式人物资料。

## Runtime 状态

`NovelRunStateSummary` 增加：

```text
charactersArtifact: { artifactId, status, revisionNo } | null
```

Runtime 每次从数据库读取 concept / world / characters 三个 artifact 的真实状态，
不信任 `state_summary` 内的旧引用。

动态 allowedTools：

| DB 状态 | allowedTools |
| --- | --- |
| Concept 缺失 / rejected | `ask_user`、`concept.generate`、`finish` |
| Concept draft | `ask_user`、`artifact.request_approval`、`finish` |
| Concept approved + World 缺失 | `ask_user`、`world.generate`、`finish` |
| World rejected | `ask_user`、`world.generate`、`finish` |
| World draft | `ask_user`、`artifact.request_approval`、`finish` |
| World approved + Characters 缺失 / rejected | `ask_user`、`characters.generate`、`finish` |
| Characters draft | `ask_user`、`artifact.request_approval`、`finish` |
| Characters approved | `ask_user`、`finish` |

`pending_approval` 状态不应执行 Worker；若被抢跑只允许 `ask_user` / `finish`。

现有状态机、步数 / token 预算、重复动作熔断、数据库时钟 lease fence 不变。

## ToolWorkflow

新增 `characters.generate`：

- 事务外调用 `prepareCharactersCandidate`；
- 单步事务内调用 `commitCharactersCandidate`；
- character artifact / revision / step / run 同事务提交；
- 无 approved World / Concept 链失效 →
  `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
- 同内容幂等；rejected 后可生成 revision N+1；approved 后拒绝；
- 每次实际调用只写一条 `call_kind='tool'` 脱敏遥测；
- 模型失败无半成品；旧 Worker 晚返回不写 character / step / run。

提交成功后 stateSummary 更新：

```text
charactersArtifact
artifactVersions.characters = '<artifactId>:<revisionNo>'
```

## 通用审批 / decision

扩展 `artifact-approval.ts`：

- `commitArtifactApprovalInTx` 按数据库 artifact type 分派
  concept / world / characters；
- `decideArtifact` 同样支持 characters；
- 先锁 run，再按 artifactId 锁真实 artifact；
- 请求体和模型输出都不接受 `artifactType`；
- 同决定幂等、不同决定冲突、stale revision / run version 409；
- 跨作者、跨 run、随机 id、错误类型统一 404
  `NOVEL_ARTIFACT_NOT_FOUND`；
- 现有 Concept / World 行为、状态码和响应字段不变。

`artifact.request_approval` 成功后正确更新
`stateSummary.charactersArtifact`，不得误改 Concept / World 引用。

## Mock

`NOVEL_COORDINATOR_MODE` 增加显式值 `mock-characters`。

组合 Mock Provider 按 system prompt 身份分派：

```text
Coordinator / Concept / World / Characters
```

未知 Agent 继续返回 `MODEL_INVALID_RESPONSE`，不得回落默认输出。

`mock-characters` 的确定性顺序：

1. 无 Concept → `concept.generate`；
2. Concept draft → 请作者确认；
3. Concept approved、无 World → `world.generate`；
4. World draft → 请作者确认；
5. World approved、无 Characters → `characters.generate`；
6. Characters draft → 请作者确认；
7. Characters approved → `finish`；
8. 任一 rejected → 只重做对应类型。

Mock 不联网、不读时钟 / Key、不回显作者原文。

## API

新增：

```text
GET /api/novel-runs/:runId/artifacts/characters
```

只返回服务端白名单字段：

```text
artifactId / runId / status / currentRevision / revisionNo / schemaVersion
content / sourceAgent / sourceAgentVersion
worldArtifactId / worldRevisionNo / decision
```

不返回正文、prompt、原始响应、provider / model、stateSummary、step decision 或租约。
跨作者、跨 run、无候选统一 404 `NOVEL_ARTIFACT_NOT_FOUND`；
`Cache-Control: no-store`。

作者决策继续使用：

```text
POST /api/novel-runs/:runId/artifacts/:artifactId/decision
```

请求体保持 `{ expectedVersion, revisionNo, decision }`，由服务端识别
Concept / World / Characters。必须保留 201 / 200 / 400 / 401 / 403 / 404 / 409
既有语义和 Origin 校验。

## 测试

至少覆盖：

1. Coordinator 1.2 工具枚举冻结，1.3 才出现 `characters.generate`；
2. 未 approved World 时 `characters.generate` 不在 allowedTools，伪造调用被拒；
3. World approved + 无 Characters → Runtime 同事务写
   artifact / revision / step / run；
4. Characters draft → 下一轮只允许 request approval；
5. 通用 approval 正确路由 Characters，不改 Concept / World 状态；
6. 作者批准 Characters → queued，下一次运行 finish；
7. Characters rejected → 只重做 Characters revision N+1；
8. `mock-characters` 确定性、Agent 分派、非法配置；
9. 旧 Worker 晚返回、同内容幂等、遥测脱敏；
10. Characters GET / decision API 的 200 / 201 / 400 / 401 / 403 / 404 / 409；
11. API 不返回 prompt、stateSummary、provider/model 或租约；
12. Concept / World 后端链路不回归。

## 验证

```bash
pnpm --filter @novel/workflow test
pnpm --filter @novel/web test
pnpm --filter @novel/worker test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- 浏览器 E2E 回归现有 **182**（本卡不新增 UI 用例）；
- 空库保持 **18 migrations / 29 表 / 27 distinct 触发器 / 87 CHECK**；
- 至少两项灵敏度：
  1. 从 allowedTools 删除“World approved”门禁 →
     越权 Character 生成用例失败；
  2. 让通用 approval 忽略数据库 artifact type，或移除 current revision fence →
     对应类型 / stale 用例失败；
- 恢复后全量检查重新全绿。

## 文档

更新：

- `docs/03`：state summary characters 引用；不新增表；
- `docs/04`：Coordinator / API 验收项；
- `docs/08`：Coordinator 1.3、动态 allowedTools、characters ToolWorkflow、
  通用审批和 Characters API；
- `docs/09`：能力、测试数、灵敏度、风险、决策、下一步；
- `docs/07`：B2-B 状态与 B2-C 边界。

## 不做

- Characters UI / 新浏览器 E2E（留给 B2-C）；
- Work 绑定；
- Plot / Outline；
- 正式 Entity / 人物资料写回；
- RAG / 图谱；
- 新 migration；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- Coordinator / Runtime / ToolWorkflow / approval / API / Mock 变更；
- 动态门禁与类型路由证据；
- 全量测试、E2E 回归、空库计数、静态检查与 build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
