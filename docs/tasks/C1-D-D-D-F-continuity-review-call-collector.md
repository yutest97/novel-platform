# Trae 任务卡：C1-D-D-D-F Provider 调用采集器与 llm_call_logs

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-E-continuity-review-task-adapter.md`
4. 读取 `packages/workflow/src/novel/continuity-review-task-adapter.ts`
5. 读取 `packages/workflow/src/novel/continuity-review-execution.ts`
6. 读取 `packages/workflow/src/model-types.ts`
7. 读取 `packages/workflow/src/queue.ts` 的 `recordLlmCall`
8. 读取 `packages/workflow/src/chapter/c1-telemetry.ts` 的成功 / 失败计量模式

代码基线：`89fbcb5`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`89fbcb5`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只实现 Continuity review 的 Provider 调用采集器与
`llm_call_logs` 写入。不注册 Worker / workflow、不领取任务、不写
task_contexts / audit、不接 API / UI，无 migration。

## 要解决的问题

执行适配器已经能区分四态，但：

- Provider 成功后 completion 前被 takeover 时，实际调用已发生，
  成功结果 / usage 却随 completion 失败丢失；
- 仅从抛出的错误提取 `callMetadata` 不足以覆盖所有 Provider 已调用场景；
- Provider 0 次状态又不得伪造 `llm_call_logs`。

因此需要在 Provider 边界使用**采集包装器**，记录实际发生的模型调用。

## Telemetry Provider 包装器

新增内部工厂，例如：

```text
createContinuityReviewTelemetryProvider
```

输入：

```text
provider: ModelProvider
```

输出：

```text
{
  provider: ModelProvider;
  calls: readonly ModelCallMetadata[];
}
```

要求：

1. `name / defaultModel` 原样代理；
2. `generateJson / generateText` 原样委托原 Provider；
3. 每次调用成功时采集安全：
   `provider / model / usage / latencyMs`；
4. Provider 抛 `ModelProviderError` 且带 `callMetadata` 时采集该安全 metadata；
5. 无 callMetadata 的错误不伪造 0 值调用；
6. 原错误对象与 callMetadata 原样重抛，不包装、不丢失；
7. 每次调用 metadata 到达即做运行时白名单校验：
   - provider / model 非空且 ≤ 既有上限；
   - token / latency 非负安全整数；
   - usage 重建为只含两个 token 字段；
8. 非法 metadata 本身以固定 `MODEL_INVALID_RESPONSE` 处理，不保存原 usage /
   额外字段；
9. 一个 Continuity review attempt 最多一次 `generateJson`；重复调用直接
   稳定失败，不能静默只记最近一次；
10. 包装器不写数据库、不写日志。

## 执行 + 记录适配器

新增内部函数，例如：

```text
executeAndRecordNovelContinuityReviewTask
```

输入在 D-E adapter 基础上增加：

```text
taskId
```

流程：

1. 构造 telemetry provider；
2. 调 D-E `executeNovelContinuityReviewTask`；
3. 执行结束后根据采集器：
   - 0 次调用：不写 `llm_call_logs`；
   - 1 次成功：写恰好 1 条 `success=true`；
   - 1 次失败且已采集 metadata：写恰好 1 条 `success=false`；
4. `llm_call_logs.stage` 固定为
   `agent:${NOVEL_CONTINUITY_AGENT.name}@${NOVEL_CONTINUITY_AGENT.promptVersion}`；
5. taskId 使用输入的真实 generation task id；
6. `recordLlmCall` 只在安全 metadata 完整时调用；
7. 成功 / failure 日志写完后原样返回 D-E 四态或重抛原错误；
8. completion 前 takeover：即使执行服务抛 `NOVEL_RUN_LEASE_LOST`，只要
   telemetry provider 已采集本次成功调用，仍写 1 条 `success=false`
   `NOVEL_RUN_LEASE_LOST`；
9. fail / completion 自身 fence 丢失同理；
10. 写日志失败时原样传播日志错误，不伪造成功；未写数据库状态的
    review lifecycle 已由执行服务处理。

## Provider 0 次

以下必须 0 条：

- parser 失败；
- terminal；
- busy；
- retry_required；
- Provider 在产生 metadata 前直接失败；
- Worker 模型预检（本卡不接 Worker）。

不把历史 D-B run 的 usage 当成当前调用日志。

## 安全

- 不记录 prompt / messages / 正文 / Story Memory / raw response / API Key；
- usage 额外字段不得进入 `llm_call_logs`；
- stage / provider / model / errorCode 全为白名单固定字段；
- 不写 task_contexts / audit / generation task 状态；
- 不进入 `src/index.ts`。

## 测试

新增真实 PostgreSQL / 纯测试，建议：
`packages/workflow/test/novel-continuity-review-call-collector.test.ts`。
至少覆盖 12 条：

1. 新 run succeeded：Provider 1 次、恰好 1 条 success=true 日志，字段与结果一致；
2. retry attempt N+1 succeeded：日志为本次调用 metadata；
3. Provider 超时 / 网络 / HTTP 错误且带 callMetadata：恰好 1 条 false，
   errorCode 固定，原错误与 callMetadata 保留；
4. unknown / output-invalid after real call：1 条 false，稳定码；
5. completion 前 takeover：1 条 false `NOVEL_RUN_LEASE_LOST`，新 attempt 不被覆盖；
6. Provider 在 metadata 前失败：0 条；
7. parser / terminal / busy / retry_required：0 条；
8. Provider 被调用两次：稳定失败，不产生第二条日志；
9. 非法 provider / model / usage / latency metadata：固定
   `MODEL_INVALID_RESPONSE`，不落额外字段；
10. usage 额外 prompt / messages 字段：日志只写 token 两列，不含额外值；
11. taskId 非法 / recordLlmCall 失败：稳定错误，不伪造日志；
12. 执行路径不写 task_contexts / audit / task 状态，现有 adapter 14、
    enqueue 18、execution 40、workflow 全量回归。

灵敏度至少三项，恢复后全绿：

1. completion 失败时跳过采集器日志 → 第 5 条少 1 行；
2. Provider 0 次时固定写 0 值日志 → 第 7 条多行；
3. 原 usage 直接落日志 / 直接返回 → 第 10 条额外字段泄漏。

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

基线：workflow **1263**、全仓 **2489**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

本卡只增加服务与测试，迁移 / 表 / 触发器 / CHECK 必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-691` 开始。

## 不做

- Worker / workflow 注册、任务领取、task lease / cancel / retry 状态机；
- task_contexts / audit；
- 自动 claim / Provider 重试 / heartbeat / takeover；
- HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
- 新 migration / 表 / 列、放宽数据库约束；
- 自动采纳 / 问题处置 / 正文改写；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、采集器、0/1 次日志、
completion takeover 计量、成功 / 失败字段、非法 metadata、测试数、
九段 E2E、空库计数、静态检查、build、三项灵敏度与未做项。
