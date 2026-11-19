# Trae 任务卡：C1-D-D-D-C Continuity review 执行遥测

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-B-continuity-review-explicit-retry.md`
4. 读取 `packages/workflow/src/novel/continuity-review-execution.ts`
5. 读取 `packages/workflow/src/model-types.ts`
6. 读取 `packages/workflow/test/novel-continuity-review-execution.test.ts`
7. 读取 `packages/workflow/src/queue.ts` 的 `recordLlmCall`

代码基线：`d9615e7`。执行方：Trae。工作区除 `.tmp` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`d9615e7`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只为 Continuity review 执行成功路径补安全调用遥测结果，让未来 Worker
可以记录真实 usage / latency。不接 Worker / 任务入队 / HTTP API / UI /
Coordinator / Runtime / ToolWorkflow，不写日志或 task_contexts，无 migration。

## 现有缺口

`runNovelContinuity` 已返回安全的 `provider / model / usage / latencyMs`，
但 `executeNovelContinuityReviewAttempt` 在调用 completion 后只返回持久化
DTO，丢弃了本轮真实 usage 与 latency。未来 Worker 若直接接执行服务，无法按
“每次实际模型调用一条 `llm_call_logs`”写入成功调用计量。

失败路径的 `ModelProviderError` / `AgentOutputInvalidError` 已可能携带安全
`callMetadata`；本卡不得破坏该属性，也不得重复调用 Provider。

## 成功 DTO

只扩展内部执行服务的成功结果，例如：

```text
NovelContinuityReviewExecutionSuccessRecord
  = NovelContinuityReviewSuccessRecord
  + usage: ModelUsage
  + latencyMs: number
```

要求：

1. 新 run 成功与显式 retry 成功都返回实际 `result.usage / result.latencyMs`；
2. `provider / model` 继续以 `result.provider / result.model` 为准；
3. usage 两个 token 字段与 latency 必须是非负有限整数；
4. 只返回安全元数据，不返回 prompt、messages、原始响应、正文、Key 或 DB 行；
5. terminal / busy / retry_required 仍不伪造 usage / latency；
6. 不改变 completion DTO 或数据库列；遥测附加字段只存在于执行层结果。

## 失败路径

1. Provider / Agent 失败仍先写 failed，再抛回原始业务错误；
2. 原始错误已有的 `callMetadata` 必须保留，不能重新包装为丢失 metadata 的错误；
3. fail 自身 fence 丢失仍优先传播 `NOVEL_RUN_LEASE_LOST`；
4. 不新增错误码、不写 `llm_call_logs`。

## 安全边界

- 不进入公开 `src/index.ts`；
- 不改 `continuity_review_runs` / issues 表，不新增 migration；
- 不改 candidate / chapter / Story Bible / generation_tasks / audit /
  task_contexts / llm_call_logs / Entity / WorkSetting；
- usage / latency 不参与 input digest、幂等键或历史结果比较；
- 同输入 terminal / dedup 时 Provider 0 次，也不得读取历史行后伪造本次 usage。

## 测试

扩展现有 execution 测试，至少新增 6 条真实 PostgreSQL / 纯执行断言：

1. 新 run passed=true：成功结果 usage / latency 与 Provider 返回完全一致；
2. 新 run passed=false：issue 落库同时返回同一 usage / latency；
3. retry attempt N+1 成功：返回本次 retry Provider 的 usage / latency；
4. terminal / busy / retry_required：Provider 0 次，结果不包含伪造遥测；
5. Agent 输出校验失败：错误 `callMetadata` 保留，failed 行安全且无原文；
6. 成功 DTO JSON 只含安全 usage / latency，不含 prompt / body / raw / digest；
7. 现有 execution 25 条、start/completion 16 条、lifecycle 22 条全部回归。

## 灵敏度

至少三项，执行后还原：

1. 成功路径返回硬编码 0 usage → 第 1 条失败；
2. retry 路径复用第一次调用 metadata → 第 3 条失败；
3. terminal 复用历史 usage → 第 4 条失败。

恢复后新增测试全绿。

## 验证

```text
pnpm --filter @novel/workflow test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm --filter @novel/web test:e2e
git diff --check
git show --check
```

基线：workflow **1216**、全量 **2442**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

预计至少新增 6 条后：workflow **1222**、全量 **2448**；实际测试数不同时以
真实退出码为准。migration / table / trigger / CHECK 必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-660` 开始。

## 不做

- Worker / 任务入队 / `llm_call_logs` / task_contexts；
- HTTP API / UI / E2E 用户路径；
- Coordinator / Runtime / ToolWorkflow / allowedTools；
- 自动 claim / 自动 retry / heartbeat / takeover；
- 自动采纳、问题处置、正文改写、Librarian / 资料写回；
- 新 migration / 表 / 列、放宽数据库约束；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、成功 DTO、usage / latency
来源、new / retry 一致性、failure metadata、安全边界、测试数、九段 E2E、
空库计数、静态检查、build、三项灵敏度与未做项。
