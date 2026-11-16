# Trae 任务卡：C1-D-D-C-B Continuity review 生命周期纯服务

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-C-A-continuity-review-lifecycle-schema.md`
4. 读取 `docs/tasks/C1-D-D-C-A-REV-01-initial-attempt-and-acceptance-ids.md`
5. 读取 `packages/db/prisma/migrations/20261116100000_c1d_d_a_continuity_review_persistence/migration.sql`
6. 读取 `packages/workflow/test/novel-continuity-review-persistence.test.ts`
7. 读取 `packages/workflow/src/novel/continuity-review-store.ts`

代码基线：`f1ec2de`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`f1ec2de`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只在 `packages/workflow` 增加 Continuity review run 的生命周期服务与
真实 PostgreSQL 测试。服务只管理已存在 run 的 claim / renew / fail /
retry / takeover，不调用 Provider，不改 C1-D-D-B 成功持久化，不接
Worker / API / UI / Coordinator / Runtime / ToolWorkflow。

## 新服务

新增 `packages/workflow/src/novel/continuity-review-lifecycle.ts`，并从
`packages/workflow/src/index.ts` 导出。建议导出以下函数：

```text
claimNovelContinuityReviewRetry
takeoverExpiredNovelContinuityReviewAttempt
renewNovelContinuityReviewLease
failNovelContinuityReviewAttempt
readNovelContinuityReviewLifecycle
```

函数名可以按现有命名习惯微调，但五个能力必须齐全。所有写操作：

1. 先只读取得 `workId`；
2. 用 `runWorkWrite` 获取 Work 级 advisory lock；
3. 事务内重读并锁定目标 run；
4. 重验归属、状态、`workerId`、`attemptNo`、`attemptToken`；
5. 条件不满足时零副作用，并抛出稳定安全错误。

租约区间、过期与 heartbeat 一律由 PostgreSQL `clock_timestamp()` 计算，
禁止把 JS `Date` 传给 `timestamptz`。建议固定默认租约
`CONTINUITY_REVIEW_LEASE_MS = 10 * 60 * 1000`；如允许调用方传值，只接受
安全正整数区间并在 Provider 之前拒绝非法值。

## claim / retry

`claimNovelContinuityReviewRetry` 只 claim 处于 `failed` 的指定 run：

```text
runId
workerId
expectedAttemptNo
expectedAttemptToken
leaseMs?
```

要求：

1. `failed` 行必须与期望 attempt number / token 一致；
2. 同一事务将状态改为 `running`，`attempt_no = old + 1`，
   `attempt_token = gen_random_uuid()`，刷新 `started_at`，写入合法
   `locked_by / lease_until / heartbeat_at`，清空失败结论字段；
3. 返回新 `attemptNo / attemptToken / leaseUntil / heartbeatAt`；
4. 旧 attempt 再次 claim 必须得到 `NOVEL_RUN_LEASE_LOST` 固定文案；
5. 两个并发 claim 同一条 failed run 只能有一个成功，失败方零写入；
6. `running` / `succeeded` 或不存在 / 跨作者 run 不允许被 claim；
   不存在与越权统一安全拒绝，不返回行内容。

## renew

`renewNovelContinuityReviewLease` 必须同时匹配：

```text
runId + workerId + attemptNo + attemptToken
```

且 run 仍为 `running`、旧 lease 尚未过期。续租只能延长
`lease_until / heartbeat_at`，不得缩短，不得改 `locked_by`、attempt 身份、
digest、source refs 或 Agent 身份。token / worker / attempt 不匹配或 lease
已过期统一 `NOVEL_RUN_LEASE_LOST`，原行逐字段不变。

## fail

`failNovelContinuityReviewAttempt` 必须匹配同一四项 fence，只允许
`running → failed`：

1. 写入安全、固定格式的 `error_code`；
2. 设置 `finished_at = clock_timestamp()`；
3. 保持 `attempt_no / attempt_token` 不变；
4. 清空 `locked_by / lease_until / heartbeat_at`；
5. 不接受原始异常 message、正文、prompt、Provider 响应或任意长文本；
6. 同一失败调用不可覆盖已被重试的新 attempt。

## 过期 takeover

`takeoverExpiredNovelContinuityReviewAttempt` 允许新 worker 接管已经
`lease_until <= clock_timestamp()` 的 running attempt：

1. 先用旧 `workerId + attemptNo + attemptToken` 锁定并确认确实过期；
2. 同一事务先把旧 attempt 终结为 `failed`，`error_code` 使用固定
   `LEASE_EXPIRED`，清空旧锁；
3. 再走 failed→running，`attempt_no = old + 1`、轮换 token、设置新 worker
   与数据库时钟租约；
4. 未过期时不得接管，返回 `NOVEL_RUN_LEASE_LOST` 且零写入；
5. 并发 takeover 同一过期 attempt 只能一个成功；其他调用零写入；
6. 旧 worker 后续 renew / fail / takeover 都因 attempt token 过期被拒绝；
7. 不允许 takeover succeeded run，也不允许跳过 attempt 编号。

## read

`readNovelContinuityReviewLifecycle` 返回内部白名单 DTO，至少包含：

```text
runId, workId, chapterId, candidateId, status, attemptNo,
attemptToken, lockedBy, leaseUntil, heartbeatAt,
errorCode, createdAt, startedAt, finishedAt
```

不得返回候选正文、Story Memory 内容、source revisions JSON、digest 原文、
prompt、原始 Provider 响应或 API Key。随机 id / 跨作者 / 不存在统一安全
拒绝，不泄漏行是否存在。

## 错误与并发

- 非法 UUID、空白 workerId、非法 attempt / lease：`TASK_INPUT_INVALID`；
- 旧 worker、旧 token、旧 attempt、未过期接管：`NOVEL_RUN_LEASE_LOST`；
- 不可恢复的数据库行状态：`WORKFLOW_INTERNAL_ERROR`；
- 错误文案固定，不回显 runId 以外的业务内容，不拼接原始异常。

不得新增 migration，不得放宽现有 CHECK / guard，不得绕过 `runWorkWrite`、
`state_version` 或数据库约束。

## 测试

新增 `packages/workflow/test/novel-continuity-review-lifecycle.test.ts`，
至少覆盖 18 条真实 PostgreSQL：

1. failed run claim 成功：attempt +1、token 轮换、锁字段合法；
2. 旧 attempt 再 claim → `NOVEL_RUN_LEASE_LOST` 且新状态不变；
3. 并发 claim 同一 failed run：一个成功、一个 LEASE_LOST、只 +1 一次；
4. running / succeeded / 不存在 run 不可 claim；
5. 跨作者 run 不可读取或修改；
6. renew 成功延长 lease / heartbeat；
7. renew token / worker / attempt 任一不符均拒绝且零写入；
8. renew 过期 lease 拒绝；
9. renew 不得缩小 lease 或 heartbeat；
10. fail 成功清锁、保持 attempt 身份、写固定 errorCode；
11. fail 旧 token 被拒且不覆盖新 attempt；
12. 非法 errorCode 或原始错误文本被拒；
13. 未过期 running 不可 takeover；
14. 过期 takeover 成功：旧行先 failed、再 attempt +1 / 新 token / 新 worker；
15. 并发 takeover 只一个成功，attempt 精确 +1；
16. takeover 后旧 worker renew / fail 均 LEASE_LOST；
17. succeeded run 不可 takeover；
18. reader 白名单不含正文 / digest / source JSON / prompt，稳定排序与时间字段正确；
19. claim / renew / fail / takeover 不改 candidate、chapter、Story Bible、
    audit、task_contexts、llm_call_logs；
20. 现有 persistence 45 条、review store 18 条与 issue exact-count /
    append-only 全部回归。

至少再做以下灵敏度，恢复后全绿：

1. 删除 claim 的 `expectedAttemptToken` 比对 → 旧 token claim 用例失败；
2. 删除 takeover 的 lease 过期判断 → 未过期接管用例失败；
3. 删除 renew 的尝试身份 fence → 旧 attempt 续租用例失败。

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

必须：

- workflow 从 **1153**、全量从 **2379** 起；
- 九段 E2E **261** 回归；
- 空库迁移仍为 **25 migrations / 35 tables / 40 triggers / 121 CHECK**；
- 新增服务测试真实连接 PostgreSQL，不使用数据库 mock；
- 不做新 migration，不接 Provider / Worker / API / UI。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。新增验收编号从
`AT-WF-636` 开始，`AT-WF-635` 已被本次复审通过记录占用。

## 不做

- 调用 Continuity Provider，或改造 C1-D-D-B 成功持久化；
- Worker / HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
- 自动采纳、问题处置、正文改写；
- 新 migration、新表、新列、放宽数据库约束；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、五个服务能力、显式 fence、
数据库时钟、并发 claim / takeover、错误码、测试数、空库计数、
全量 / 九段 E2E、静态检查、build、三项灵敏度与未做项。
