# Trae 任务卡：C1-D-D-D-A Continuity review Provider 执行编排

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-C-C-running-start-success-completion.md`
4. 读取 `packages/workflow/src/novel/continuity-review-attempts.ts`
5. 读取 `packages/workflow/src/novel/continuity-review-lifecycle.ts`
6. 读取 `packages/workflow/src/novel/continuity-service.ts`
7. 读取 `packages/workflow/src/novel/continuity-agent.ts`
8. 读取 `packages/workflow/test/novel-continuity-review-start-completion.test.ts`

代码基线：`47f0c6e`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`47f0c6e`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只把已验收的 Continuity 输入装配、running start、Provider 调用和
success / fail 终结串成一个内部执行服务。不接 Worker / HTTP API / UI /
Coordinator / Runtime / ToolWorkflow，不自动重试，不新增 migration。

## 新服务

新增一个 workflow 内部函数，名称建议：

```text
executeNovelContinuityReviewAttempt
```

输入至少：

```text
authorId
workId
chapterId
candidateId
maxChapters?
provider: ModelProvider
writerWorkerId
leaseMs?
signal?: AbortSignal
```

只接受身份字段、Provider 能力和服务端 worker / lease 配置；不接受客户端正文、
Story Bible、source refs、digest、prompt 或模型原始响应。

输出四态：

```text
terminal        已有 succeeded，返回现有安全结果，Provider 0 次
busy            已有 running，返回 runId / attemptNo，Provider 0 次
retry_required  已有 failed，显式要求 claim，Provider 0 次且不自动 +1
succeeded       本轮 Provider 成功并完成原子落库
```

Provider / Agent 失败不应伪造 succeeded：先把该 running attempt 稳定终结为
failed，再原样抛出安全业务错误。若 fail 自身因 fence 丢失失败，抛
`NOVEL_RUN_LEASE_LOST`，不得用旧 Provider 错误掩盖。

## 单一 prepared snapshot

必须避免 `prepareNovelChapterCandidateContinuityInput` 被调用两次后产生不同
正文 / Story Memory / digest：

1. 从 `continuity-review-attempts.ts` 抽取一个只接收已准备对象的内部 start
   helper，例如 `startNovelContinuityReviewAttemptFromPrepared`；
2. 现有 `startNovelContinuityReviewAttempt` 行为、四态和测试不变，仍先
   prepare，再调用该 helper；
3. 新执行服务只 prepare **一次**，用同一 `prepared.continuityInput` 调用
   Provider，并用同一 prepared 对象创建 run / 计算 digest；
4. start helper 与 digest helper 只在 workflow 内部使用，不得进入公开
   `src/index.ts`；
5. 不允许执行服务复制 Work / Chapter / Candidate / Story Bible 门禁或另算
   一套 digest。

## Provider 身份

1. 初始 running run 的 `provider` 使用 `provider.name`；
2. 初始 `model` 使用 `new AgentRunner(provider).resolveModel(
   NOVEL_CONTINUITY_AGENT)`；
3. 成功后 completion 必须用实际 `result.provider / result.model`；
4. 不使用客户端传入的任意 provider / model 字符串，不把 API Key、prompt、
   messages 或原始响应写入 DTO、日志或数据库。

## 成功路径

1. prepare 一次；
2. start / 复用 run；
3. 仅 `running` 时在事务外调用
   `runNovelContinuity(new AgentRunner(provider), prepared.continuityInput,
   { temperature: 0, signal? })`；
4. 使用 start 返回的 `runId / writerWorkerId / attemptNo / attemptToken`
   调用 `completeNovelContinuityReviewAttemptSuccess`；
5. 返回 completion 的安全成功 DTO；
6. completion fence 不符时直接传播 `NOVEL_RUN_LEASE_LOST`，不尝试 fail
   或覆盖 takeover 后的新 attempt；
7. 每次新 running attempt 只主动调用 Provider 一次，不自动 Provider 重试。

## 失败路径

Provider / Agent 失败发生在 running 已建立之后：

1. 将错误映射为 `failNovelContinuityReviewAttempt` 白名单内的固定错误码；
2. 使用本轮 handle 的四项 fence 调用 fail；
3. fail 成功后 run 必须是 `failed`、无 issue、清空租约、保留 attempt 身份；
4. 随后原样重新抛出本次 Provider / Agent 错误，供未来 Worker 分类与计量；
5. fail 因 stale token / worker / attempt / takeover 返回
   `NOVEL_RUN_LEASE_LOST` 时，传播该错误；
6. 不把原始异常 message、正文、prompt、HTTP 响应或数据库错误文本落库。

固定映射至少满足：

- `MODEL_TIMEOUT` / `MODEL_NETWORK_ERROR` / `MODEL_HTTP_ERROR` /
  `MODEL_INVALID_RESPONSE` 保留对应安全码；
- 其它 `ModelProviderError` → `PROVIDER_ERROR`；
- `AgentInputInvalidError` → `AGENT_INPUT_INVALID`；
- `AgentOutputInvalidError` → `AGENT_OUTPUT_INVALID`；
- 未知异常 → `WORKFLOW_STEP_FAILED`。

## 状态复用与并发

- `terminal` / `busy` / `retry_required` 均 Provider 0 次、零写入；
- 已有 failed 不自动 claim；调用方仍需显式走
  `claimNovelContinuityReviewRetry`；
- 同 candidate + input digest 并发执行：只创建一条 run，最多一次 Provider
  调用；另一路返回 busy；
- 不同 prepared digest 各自使用自己的 running run；
- 本卡不做 renew / heartbeat / takeover 自动恢复；长调用丢 lease 时由
  completion / fail fence 拒绝，后续 Worker 卡再接心跳。

## 安全与副作用

- 成功 / terminal DTO 复用现有 issue reader，不含正文、Story Memory、
  source refs JSON、digest、prompt、raw response、API Key；
- failure 只留下固定 `error_code`，不返回或落库原始异常；
- 不改 candidate / chapter / Story Bible / generation_tasks / audit /
  task_contexts / llm_call_logs / Entity / WorkSetting；
- 本卡尚未接 Worker 计量，不新增 `llm_call_logs` 写入；
- 不自动采纳、不处置问题、不改写正文。

## 测试

新增真实 PostgreSQL 测试，建议：
`packages/workflow/test/novel-continuity-review-execution.test.ts`。
至少 15 条：

1. 新 run + passed=true：Provider 1 次、run succeeded、0 issue、清锁；
2. 新 run + passed=false：N 条 issue 精确落库、ordinal 与 count 一致；
3. 已有 succeeded：terminal、Provider 0 次、逐字段零写入；
4. 已有 running：busy、Provider 0 次、owner / token / lease 不变；
5. 已有 failed：retry_required、Provider 0 次、attempt 不自动 +1；
6. 同 candidate + digest 并发执行：只一条 run、Provider 最多 1 次；
7. 不同 candidates / 不同 digest：各自 start / execute，互不覆盖；
8. 输入门禁失败：稳定错误、Provider 0 次、零 run；
9. Provider 网络 / 超时类错误：run failed 为固定安全码，原业务错误重抛；
10. Agent 输出校验失败：run failed `AGENT_OUTPUT_INVALID`，无 issue / raw；
11. 未知异常：run failed `WORKFLOW_STEP_FAILED`，原异常重抛且 DB 无原文；
12. Provider 成功后 completion 前被 takeover：`NOVEL_RUN_LEASE_LOST`，
    新 attempt 不被旧结果覆盖；
13. Provider 失败后 fail 前被 takeover：LEASE_LOST，新 attempt 保持；
14. 一次失败后再次 execute：返回 retry_required，Provider 仍 0 次；
15. 成功 / terminal DTO 不含正文、digest、source refs JSON、prompt、raw
    或租约；运行行只保留既定 digest / source refs 元数据，不保存候选正文、
    prompt 或模型原始响应；业务表和日志零副作用；
16. 现有 start/completion 16 条、lifecycle 22 条、persistence 45 条、
    store 18 条全部回归。

## 灵敏度

至少三项，执行后还原：

1. 让 terminal / busy / retry_required 仍调用 Provider → Provider 0 次用例失败；
2. Provider 失败后跳过 fail 写入 → run 保持 running 或错误码错误；
3. completion / fail 忽略 `NOVEL_RUN_LEASE_LOST` 并返回成功 → takeover
   旧结果隔离用例失败。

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

基线：workflow **1191**、全量 **2417**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

预计至少新增 15 条后：workflow **1206**、全量 **2432**；若实际测试数不同，
以真实退出码为准。migration / table / trigger / CHECK 必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-650` 开始。

## 不做

- Worker / 任务入队 / `llm_call_logs` / task_contexts；
- HTTP API / UI / E2E 用户路径；
- Coordinator / Runtime / ToolWorkflow / allowedTools；
- 自动 claim / 自动重试 / renew heartbeat / 自动 takeover；
- 自动采纳、问题处置、正文改写、Librarian / 资料写回；
- 新 migration / 表 / 列、放宽数据库约束；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、执行服务四态、单一 prepared
snapshot、Provider 0/1 次、success / fail 终结、错误码映射、lease 丢失、
并发、测试数、九段 E2E、空库计数、静态检查、build、三项灵敏度与未做项。
