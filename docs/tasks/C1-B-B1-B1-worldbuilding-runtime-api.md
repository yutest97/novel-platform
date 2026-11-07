# Trae 任务卡：C1-B-B1-B1 Worldbuilding Coordinator 与确认 API

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B1-A-worldbuilding-artifact-agent.md`
5. `docs/tasks/C1-B-B1-A-REV-01-artifact-schema-mapping.md`
6. 本卡

基线：`a72473e C1-B-B1-A-REV-01: 补记分侧灵敏度验证`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

本卡只做后端纵向切片：

```text
approved Concept
→ Coordinator 调 world.generate
→ world draft
→ artifact.request_approval
→ waiting_approval
→ 作者批准 / 拒绝
→ queued，交由 Coordinator 继续
```

C1-B-B1-B2 才做 Worldbuilding 候选 UI 与新增浏览器 E2E。

本卡不创建 Work、不生成 Character / Plot / Outline、不写回正式
WorldSetting / Entity，也不新增 migration。

## Coordinator 1.2

保留单 Coordinator Agent 和四个 action：

```text
ask_user
call_tool
request_approval
finish
```

扩展为严格的 action → 允许工具集合：

```text
ask_user         → ask_user
call_tool        → concept.generate | world.generate
request_approval → artifact.request_approval
finish           → finish
```

要求：

- `call_tool` 仍只使用现有 `focus` 输入，不增加任意 tool 名或任意 JSON；
- 最终工具必须同时存在于 Runtime 本轮数据库计算出的 `allowedTools`；
- 模型不能在未批准 Concept 时调用 `world.generate`；
- `request_approval` 的 artifact / revision 必须来自当前 run 的真实候选，
  Runtime 不信任模型自报的 artifact type；
- 未列出的 action、tool、未知字段、非法字段互斥和危险文本继续拒绝；
- 旧 1.1 契约可保留给历史测试，但生产 Runtime 固定使用新版本。

Coordinator prompt 至少明确：

- Concept 未 approved 时，不得生成 World；
- Concept approved 且 World 不存在 / rejected 时，可调用 `world.generate`；
- World draft 时先请求作者确认；
- World approved 是终态，不得继续生成；
- 世界规则输出是候选，不是正式设定。

## Runtime 与动态 allowedTools

`NovelRunStateSummary` 增加安全的最小引用：

```text
worldArtifact: { artifactId, status, revisionNo } | null
```

Runtime 每次从数据库读取 concept / world artifact 的真实状态；不允许只依赖
`state_summary` 里的旧快照。动态规则至少覆盖：

| DB 状态 | allowedTools |
| --- | --- |
| 无 Concept / Concept rejected | `ask_user`、`concept.generate`、`finish` |
| Concept draft | `ask_user`、`artifact.request_approval`、`finish` |
| Concept pending / approved + World 不存在 | pending 不运行；approved 时允许 `world.generate` |
| Concept approved + World rejected | `ask_user`、`world.generate`、`finish` |
| Concept approved + World draft | `ask_user`、`artifact.request_approval`、`finish` |
| World approved | `ask_user`、`finish` |

补充要求：

- 工具输入 `artifactId` 与数据库当前 draft 不一致时返回稳定冲突错误；
- 模型越权选择 `world.generate` 时由 Runtime 在调用任何模型前拒绝；
- 现有 run 状态机、步数 / token 预算、重复动作熔断、数据库时钟 lease fence 不变；
- 旧 Worker 晚返回仍只保留真实调用遥测，不覆盖 step / run / artifact。

## ToolWorkflow

新增 `world.generate`：

- 事务外调用 `prepareWorldCandidate`；
- Run 单步事务内调用 `commitWorldCandidate`，与 step / run 更新一起提交；
- 无 approved Concept 返回 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
- 同内容幂等、rejected 后可生成新 revision、approved 后拒绝；
- 每次实际 World Agent 调用只写一条 `call_kind='tool'` 脱敏遥测。

把 `artifact.request_approval` 改为**类型无关的安全路由**：

- 通过 artifactId + runId + authorId 查询真实 artifact；
- 根据数据库里的 `artifact_type` 调用 concept / world 对应审批服务；
- 请求体和模型输出都不接受客户端可指定的 artifact type；
- 必须锁 run + artifact，并校验 revision 是当前 draft；
- 成功后 run → `waiting_approval`，不得先走概念审批再猜测类型；
- Concept 既有行为、状态码和响应字段保持不变。

## Worker Mock

`NOVEL_COORDINATOR_MODE` 增加显式值 `mock-world`；旧默认 `mock-questions` 与
`mock-concept` 行为保持不变，非法值仍在 Provider 构造前安全失败。

`mock-world` 的确定性顺序：

1. 无 Concept → `concept.generate`；
2. Concept draft → 请求 Concept 确认；
3. Concept approved、无 World → `world.generate`；
4. World draft → 请求 World 确认；
5. World approved → `finish`；
6. Concept / World rejected → 只重做对应类型。

Mock 不联网、不读时钟 / Key、不回显作者原文，并继续通过严格 Schema。
组合 MockProvider 按 Agent system prompt 身份分派 Coordinator / Concept / World；
未知 Agent 不得回落到任何默认输出。

## API

新增：

```text
GET /api/novel-runs/:runId/artifacts/world
```

只返回服务端白名单字段，至少包括：

```text
artifactId / runId / status / currentRevision / revisionNo / schemaVersion
content / sourceAgent / sourceAgentVersion
conceptArtifactId / conceptRevisionNo / decision
```

不返回正文、prompt、原始响应、provider / model、stateSummary、step decision 或租约。
跨作者、无候选、错 run 统一 404 `NOVEL_ARTIFACT_NOT_FOUND`；响应
`Cache-Control: no-store`。

作者决策继续使用：

```text
POST /api/novel-runs/:runId/artifacts/:artifactId/decision
```

请求体保持 `{ expectedVersion, revisionNo, decision }`，由服务端从数据库识别
Concept / World，禁止新增 `artifactType`。必须保留：

- 首次 201 / 同决定幂等 200 / 不同决定 409；
- stale revision 或 run version → 409；
- 跨作者 / 随机 artifactId → 404；
- 未登录 401、管理员 403、写接口 Origin 403；
- decision、artifact 状态与 run 回到 queued 同事务。

## 测试

至少覆盖：

1. Coordinator 1.2 四 action 与工具集合严格校验；
2. 未 approved Concept 时 `world.generate` 不在 allowedTools，模型伪造时被拒；
3. approved Concept + 无 World → Runtime 调用 World Agent 并同事务写
   artifact / revision / step / run；
4. World draft → 下一轮只允许 request approval；
5. 作者批准 World → run queued；再次运行可 finish；
6. World rejected → 只重新生成 World revision N+1；
7. Concept 确认仍可走通用 approval，不回归；
8. 通用 approval 不能跨 run / 跨候选 / 伪造型；
9. 旧 Worker 晚返回、同内容幂等、遥测脱敏；
10. `mock-world` 的确定性、Agent 分派与非法配置；
11. World GET / decision API 的 200 / 201 / 400 / 401 / 403 / 404 / 409 与脱敏；
12. API 不返回 prompt、stateSummary、provider/model 或租约。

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

- 浏览器 E2E 回归现有 **170**（本卡不新增 UI 用例）；
- 空库迁移数量保持 **17 migrations / 29 表 / 27 distinct 触发器 / 87 CHECK**；
- 至少两项灵敏度验证：
  1. 从 allowedTools 删除“Concept approved”门禁 → 越权 World 生成用例失败；
  2. 让通用 approval 改为由模型 / 请求体指定类型，或移除当前 artifact/revision
     fence → 对应隔离 / stale 用例失败；
- 恢复后相关测试与全量检查重新全绿。

## 文档

更新：

- `docs/03`：状态摘要新增 worldArtifact 引用；不新增表；
- `docs/04`：Coordinator / 审批 API 验收项；
- `docs/08`：Coordinator 1.2、动态 allowedTools、world.generate、通用 approval；
- `docs/09`：能力、当前下一步、测试数、灵敏度、风险与决策；
- `docs/07`：B1-B1 状态与 B1-B2 后续边界。

## 不做

- World UI / 新浏览器 E2E（留给 C1-B-B1-B2）；
- Work 绑定；
- Character / Plot / Outline；
- 正式 WorldSetting / Entity 写回；
- RAG / 图谱；
- 新 migration；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- Coordinator / Runtime / ToolWorkflow / API / Mock 变更；
- 动态白名单与通用审批证据；
- 全量测试、E2E 回归、migration 计数、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
