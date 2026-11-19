# Trae 任务卡：C1-D-D-D-B Continuity review 显式 retry 执行

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-A-continuity-review-execution-service.md`
4. 读取 `packages/workflow/src/novel/continuity-review-execution.ts`
5. 读取 `packages/workflow/src/novel/continuity-review-attempts.ts`
6. 读取 `packages/workflow/src/novel/continuity-review-lifecycle.ts`
7. 读取 `packages/workflow/test/novel-continuity-review-execution.test.ts`
8. 读取 `packages/workflow/test/novel-continuity-review-lifecycle.test.ts`

代码基线：`ec984df`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`ec984df`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只补 Continuity review 的**显式 failed retry 执行**：调用方明确允许
retry 时，把已有 failed run 通过现有 claim 服务升级为下一 attempt，再用同一
prepared snapshot 调用 Provider，并沿用 success / fail 终结。

不接 Worker / 任务入队 / HTTP API / UI / Coordinator / Runtime /
ToolWorkflow，不新增 migration。

## 现有缺口

C1-D-D-D-A 的 `executeNovelContinuityReviewAttempt` 在已有 failed run 时返回
`retry_required`，但该函数只执行新建的 running handle。若调用方随后显式
claim 出 attempt N+1，它没有内部入口使用同一 prepared input 执行该 claimed
handle，因此 failed run 目前只能 claim、不能继续执行。

本卡只修这个服务闭环，不把 claim 隐藏成无条件自动重试。

## API

扩展现有内部执行输入，新增可选策略：

```text
retryFailed?: boolean
```

默认必须为 `false`，保持 C1-D-D-D-A 行为：已有 failed → `retry_required`，
Provider 0 次、零写入、不 claim。

只有显式 `retryFailed=true` 时，才允许：

1. 从 `retry_required` 结果取得 runId / attemptNo；
2. 只读 `readNovelContinuityReviewLifecycle` 取得当前 failed attempt token；
3. 调 `claimNovelContinuityReviewRetry`，owner 使用本次
   `writerWorkerId`，expected attempt / token 使用刚读到的 failed 行；
4. claim 成功后取得 attempt N+1 running handle；
5. 用同一 `prepared.continuityInput` 调 Provider；
6. 成功 / 失败仍只走现有 completion / fail 服务。

函数名可调整为能明确表达显式 retry 的命名，但不得改变默认 false 语义。

## 单一 prepared snapshot

1. `retryFailed=true` 的整次调用只 prepare **一次**；
2. start、retry claim 和 Provider 必须共用同一 prepared 对象；
3. claim 前必须确认 start 返回的是同一 `(candidate_id, input_digest)` 的
   failed run，不能按 candidateId 盲 claim 其它 digest；
4. 不复制 Work / Chapter / Candidate / Story Bible 门禁，不另算 digest；
5. 不进行第二次 prepare 后再 claim。

## 执行阶段抽取

从现有执行服务抽取内部 helper，例如：

```text
executeRunningNovelContinuityReviewAttempt
```

输入至少：

```text
db
prepared
handle
authorId
provider
signal?
```

职责只包括：

1. 用本轮 handle 调 `runNovelContinuity` 一次；
2. 成功走 `completeNovelContinuityReviewAttemptSuccess`；
3. Provider / Agent 失败按现有固定安全码调 fail，再原样重抛业务错误；
4. completion / fail 的 `NOVEL_RUN_LEASE_LOST` 原样传播。

新 run 路径和显式 retry 路径都必须复用该 helper，不能出现两套错误映射或
两套 success / fail 逻辑。

## Retry fence 与并发

1. 默认 `retryFailed=false` 时，failed 仍 Provider 0 次、attempt 不变；
2. `retryFailed=true` 且多个调用并发：只允许一个 claim 成功并调用 Provider，
   其他调用 LEASE_LOST 或 busy，Provider 总数最多 1 次；
3. read 后、claim 前被 takeover / 旧 token 变化：claim 必须
   `NOVEL_RUN_LEASE_LOST`，Provider 0 次；
4. claim 出的 attempt N+1 的 provider / model 初始身份仍取当前服务端
   Provider identity；
5. Provider 成功后 completion 前被 takeover：旧 attempt 结果不得覆盖新
   attempt；
6. retry attempt N+1 Provider 失败：该 attempt 终结为 failed，不自动再 claim
   attempt N+2。

## 非 retry 状态

保持现有四态语义：

- `terminal`：Provider 0 次、零写入；
- `busy`：Provider 0 次、不抢 owner；
- `retry_required`：仅在 `retryFailed=false` 返回；
- 无现有 run：创建 attempt 1 running 并正常执行一次。

显式 retry 不改变 completed / busy / 新输入的行为。

## 安全与副作用

- 不新增错误码；复用 `TASK_INPUT_INVALID` / `NOVEL_RUN_LEASE_LOST` /
  `WORKFLOW_INTERNAL_ERROR` 与 Provider / Agent 固定映射；
- 不写正文、prompt、raw response、digest 或租约到公开 DTO；
- 不改 candidate / chapter / Story Bible / generation_tasks / audit /
  task_contexts / llm_call_logs / Entity / WorkSetting；
- 不自动采纳、不处置问题、不改写正文；
- 不接 Worker / API / UI，无 migration。

## 测试

扩展现有 execution 测试，至少新增 10 条真实 PostgreSQL：

1. 默认 `retryFailed=false`：failed → retry_required、Provider 0 次、attempt 不变；
2. `retryFailed=true`：failed attempt1 → claim attempt2、Provider 1 次、succeeded；
3. retry attempt2 的 Provider 失败 → attempt2 failed、固定错误码、无 issue；
4. retry 后 completion 前 takeover → LEASE_LOST，attempt3 不被旧结果覆盖；
5. retry 的 Provider 失败后 fail 前 takeover → LEASE_LOST，新 attempt 保持；
6. 并发 `retryFailed=true`：只一个 claim 成功、Provider 最多 1 次；
7. read 后 claim 前 token 变化 → LEASE_LOST、Provider 0 次；
8. terminal / busy 即使 `retryFailed=true`：Provider 0 次、零覆盖；
9. 无现有 run 时 `retryFailed=true`：正常创建并执行 attempt1；
10. retry 成功 / 失败 DTO、数据库行与业务表零副作用 / 安全白名单不变；
11. 现有 execution 15 条、start/completion 16 条、lifecycle 22 条全部回归。

## 灵敏度

至少三项，执行后还原：

1. 默认 `retryFailed=false` 仍自动 claim → 第 1 条失败；
2. claim 不校验 expected attempt token → 第 7 条失败；
3. retry 路径新建第二套 Provider / completion 逻辑并漏掉 fail → 第 3 条失败。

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

基线：workflow **1206**、全量 **2432**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

预计至少新增 10 条后：workflow **1216**、全量 **2442**；实际测试数不同时
以真实退出码为准。migration / table / trigger / CHECK 必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-655` 开始。

## 不做

- Worker / 任务入队 / `llm_call_logs` / task_contexts；
- HTTP API / UI / E2E 用户路径；
- Coordinator / Runtime / ToolWorkflow / allowedTools；
- 自动 claim（只有显式 `retryFailed=true` 才 claim）；
- renew heartbeat / 自动 takeover；
- 自动采纳、问题处置、正文改写、Librarian / 资料写回；
- 新 migration / 表 / 列、放宽数据库约束；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、默认 / 显式 retry 分流、
单一 prepared、claim fence、Provider 0/1 次、并发、takeover 隔离、错误码、
测试数、九段 E2E、空库计数、静态检查、build、三项灵敏度与未做项。
