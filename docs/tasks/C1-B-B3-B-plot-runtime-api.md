# Trae 任务卡：C1-B-B3-B Plot Coordinator 与确认 API

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B3-A-plot-artifact-agent.md`
5. 本卡

基线：`7b8f877 C1-B-B3-A: Plot 候选域、novel.plot Agent 与服务层`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

本卡完成 Plot 后端调度与确认链路：

```text
approved Characters
→ Coordinator 调 plot.generate
→ plot draft
→ artifact.request_approval
→ waiting_approval
→ 作者批准 / 拒绝
→ queued
```

C1-B-B3-C 才做 Plot 候选 UI 与浏览器 E2E。

本卡不创建 Work、不生成大纲、不写回 Story Bible，也不新增 migration。

## Coordinator 1.4

新增 `novel.coordinator@1.4.0`，保留 1.0 / 1.1 / 1.2 / 1.3。

先新增并冻结：

```text
NOVEL_COORDINATOR_V1_3_TOOL_NAMES
NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_3
```

1.3 工具集合固定为现有 6 项：

```text
ask_user
concept.generate
world.generate
characters.generate
artifact.request_approval
finish
```

1.3 输入 / 输出 Schema 与语义校验都必须引用冻结集合，不能引用本卡新增后的全局工具数组。

1.4 action → 工具集合：

```text
ask_user         → ask_user
call_tool        → concept.generate | world.generate | characters.generate | plot.generate
request_approval → artifact.request_approval
finish           → finish
```

要求：

- `call_tool` 仍只使用 `focus`；
- 最终工具必须同时存在于 Runtime 数据库计算的 `allowedTools`；
- Characters 未 approved 时不能调用 `plot.generate`；
- `request_approval` 只接受 artifactId / revisionNo，类型由数据库识别；
- 未知 action / tool / 字段、字段互斥、危险文本继续拒绝；
- 生产 Runtime 固定使用 1.4；1.3 继续可独立回放。

Prompt 明确：

- Characters approved 后才 Plot；
- Plot draft 先送审；
- Plot approved 是终态；
- Plot 输出是主线 / 支线 / 伏笔候选，不是章节大纲或 Story Bible。

## Runtime

`NovelRunStateSummary` 增加：

```text
plotArtifact: { artifactId, status, revisionNo } | null
```

Runtime 每次从数据库读取 concept / world / characters / plot 四类真实状态，
不信任 stateSummary。

动态 allowedTools：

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

任何 pending_approval 阶段不运行 Worker；若被抢跑只允许 `ask_user` / `finish`。
现有状态机、预算、重复熔断与 lease fence 不变。

## ToolWorkflow

新增 `plot.generate`：

- 事务外 `preparePlotCandidate`；
- 单步事务内 `commitPlotCandidate`；
- plot artifact / revision / step / run 同事务提交；
- Characters / World / Concept 依赖链失效 →
  `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
- 同内容幂等、rejected 后 N+1、approved 后拒绝；
- 每次实际调用写一条 `call_kind='tool'` 脱敏遥测；
- 失败无半成品；旧 Worker 晚返回不写 plot / step / run。

提交成功后 state summary：

```text
plotArtifact
artifactVersions.plot = '<artifactId>:<revisionNo>'
```

## 通用审批 / decision

扩展 `artifact-approval.ts`：

- approval 与 decision 按数据库 artifact type 支持 concept / world / characters / plot；
- Plot 请求体和模型输出均不携带 `artifactType`；
- 锁顺序 run → artifact；
- 同决定幂等、不同决定冲突、stale / version 409；
- 跨作者 / run / 随机 id / 错误类型统一 404；
- `artifact.request_approval` 成功后只更新 stateSummary.plotArtifact。

Concept / World / Characters 既有语义与字段不变。

## Mock

`NOVEL_COORDINATOR_MODE` 增加显式 `mock-plot`。

组合 Mock Provider 增加 `novel.plot` 身份分派。

`mock-plot` 确定性顺序：

1. Concept → approve；
2. World → approve；
3. Characters → approve；
4. 无 Plot → `plot.generate`；
5. Plot draft → 请作者确认；
6. Plot approved → `finish`；
7. 任一 rejected → 只重做对应阶段。

Mock 不联网、不读时钟 / Key、不回显作者原文。

## API

新增：

```text
GET /api/novel-runs/:runId/artifacts/plot
```

只返回服务端白名单字段：

```text
artifactId / runId / status / currentRevision / revisionNo / schemaVersion
content / sourceAgent / sourceAgentVersion
charactersArtifactId / charactersRevisionNo / decision
```

不返回正文、prompt、原始响应、provider / model、stateSummary、step decision 或租约。
跨作者 / run / 无候选统一 404 `NOVEL_ARTIFACT_NOT_FOUND`，响应 `no-store`。

作者决策继续使用：

```text
POST /api/novel-runs/:runId/artifacts/:artifactId/decision
```

请求体仍只允许 `{ expectedVersion, revisionNo, decision }`；
服务端识别 Concept / World / Characters / Plot。

## 测试

至少覆盖：

1. 1.3 输入 / 输出 / 语义工具集合冻结，1.4 才出现 `plot.generate`；
2. Characters 未 approved 时伪造 `plot.generate` → `NOVEL_RUN_TOOL_NOT_ALLOWED`；
3. Characters approved + 无 Plot → Runtime 同事务写 artifact / revision / step / run；
4. Plot draft → 下一轮只允许 request approval；
5. 通用 approval / decision 正确路由 Plot；
6. Plot approved → queued，下一次运行 finish；
7. Plot rejected → 只重做 Plot revision N+1；
8. `mock-plot` 全链确定性、Agent 分派、非法配置；
9. 旧 Worker 晚返回、同内容幂等、遥测脱敏；
10. Plot GET / decision API 200 / 201 / 400 / 401 / 403 / 404 / 409；
11. API 不返回 prompt、stateSummary、provider/model、租约或正文；
12. Concept / World / Characters 链路不回归。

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

- 浏览器 E2E 回归现有 **196**（本卡无 UI）；
- 空库保持 **19 migrations / 29 表 / 27 distinct 触发器 / 87 CHECK**；
- 至少两项灵敏度：
  1. 从 allowedTools 删除“Characters approved”门禁 →
     越权 Plot 生成用例失败；
  2. 让通用 approval 忽略 Plot 类型，或移除 current revision fence →
     对应类型 / stale 用例失败；
- 恢复后全量检查重新全绿。

## 文档

更新：

- `docs/03`：state summary plotArtifact；不新增表；
- `docs/04`：Coordinator / API 验收项；
- `docs/08`：Coordinator 1.4、动态 allowedTools、plot ToolWorkflow、
  通用审批和 Plot API；
- `docs/09`：能力、测试、灵敏度、风险、决策、下一步；
- `docs/07`：B3-B 状态与 B3-C 边界。

## 不做

- Plot UI / 新浏览器 E2E（留给 B3-C）；
- Work 绑定；
- 全书 / 分卷 / 章节大纲；
- 正式 Story Bible / Entity 写回；
- RAG / 图谱；
- 新 migration；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- Coordinator / Runtime / ToolWorkflow / approval / API / Mock；
- 动态门禁与类型路由证据；
- 全量测试、E2E 回归、空库计数、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
