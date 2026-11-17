# Trae 任务卡：C1-D-D-C-B-REV-01 renew 过期竞态错误归一化

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-C-B-continuity-review-lifecycle-service.md`
4. 读取 `packages/workflow/src/novel/continuity-review-lifecycle.ts`
5. 读取 `packages/workflow/test/novel-continuity-review-lifecycle.test.ts`
6. 读取本卡「复审失败事实」

代码基线：`b68c691`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`b68c691`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 `renewNovelContinuityReviewLease` 的一个数据库竞态错误收敛。
不改 claim / fail / takeover / read、状态机、租约规则、既有错误码或数据库
migration。

## 复审失败事实

现有流程：

1. 事务内 `SELECT ... FOR UPDATE`；
2. 服务用 `clock_timestamp() >= lease_until` 判断未过期；
3. 执行 `UPDATE ... SET lease_until = GREATEST(...)`；
4. 数据库 update guard 再次用 `clock_timestamp()` 判断旧 lease 是否过期。

如果 lease 在步骤 2 与步骤 4 之间过期：

```text
PrismaClientKnownRequestError
code = P2010
meta.code = 23001
message = continuity review run 的 lease 已过期，不能续租
```

该错误直接泄漏给调用方，违反服务契约要求的稳定
`NOVEL_RUN_LEASE_LOST`。

Codex 已用真实 PostgreSQL 稳定复现：在测试库创建按字母序先执行的
`BEFORE UPDATE` trigger，`pg_sleep(1.5)`；running run 的 lease 设为 1 秒后。
服务首读时未过期，UPDATE guard 执行时已过期。探针结束后临时 trigger /
function 已清理。

## 必须修复

在续租 UPDATE 外层做精确映射：

1. 只有 Prisma `P2010`、底层 PostgreSQL `23001`，且数据库文案精确为
   `continuity review run 的 lease 已过期，不能续租` 时，转换为现有
   `WorkflowError('NOVEL_RUN_LEASE_LOST', 'Continuity 审阅租约已失效')`；
2. 其它 `23001` guard 错误、其它 Prisma 错误、网络错误与未知异常必须原样
   传播，禁止 catch-all 后统一伪装为 LEASE_LOST；
3. 事务必须完整回滚，run 的 status / attempt / token / lease / heartbeat
   逐字段不变；
4. 返回给调用方的 `NOVEL_RUN_LEASE_LOST` 文案固定，不包含 Prisma meta、
   SQL、runId 或原始数据库文案；
5. 不改数据库 trigger，不放宽约束，不新增 migration。

允许抽取一个只读判定 helper，例如
`isContinuityReviewLeaseExpiredDatabaseError(error)`，但必须同时校验
`P2010`、`23001` 与固定文案三项。

## 新增回归

在 `packages/workflow/test/novel-continuity-review-lifecycle.test.ts`
新增至少 2 条真实 PostgreSQL：

1. 确定性竞态回归：
   - 创建临时函数与按字母序先于既有 guard 执行的 `BEFORE UPDATE` trigger；
   - trigger 内 `pg_sleep(1.5)`；
   - 插入 running run，lease 为 1 秒后；
   - 调用 renew，必须收到 `NOVEL_RUN_LEASE_LOST`，不能是 Prisma P2010；
   - run 状态、attempt、token、lease、heartbeat 全部不变；
   - 使用 `try/finally` 无条件删除临时 trigger / function，包括断言失败时。
2. 错误映射不误吞：
   - 构造另一个 PostgreSQL `23001`（或通过临时 trigger）且文案不同；
   - 断言不会被映射成 `NOVEL_RUN_LEASE_LOST`；
   - 临时数据库对象必须在 finally 中清理。

临时对象名必须带本卡 ID 或唯一后缀，避免并发测试碰撞。

## 测试与灵敏度

至少覆盖：

- 新增 2 条测试通过；
- 原 lifecycle 20 条保持全绿；
- persistence 45 条与 review store 18 条回归；
- 临时 trigger / function 在测试结束后均为 0；
- 灵敏度：临时删除 P2010/23001/文案任一判定，确定性竞态用例必须失败；
  恢复后全部通过。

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

基线数字：workflow **1173**、全量 **2399**、九段 E2E **261**、
空库 **25 migrations / 35 tables / 40 triggers / 121 CHECK**。

预期本卡增加 2 条 lifecycle 测试后：

- workflow **1175**；
- 全量 **2401**；
- 九段 E2E 仍 **261**；
- migration / table / trigger / CHECK 数不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-642` 开始；`AT-WF-641` 已被首次复审失败记录占用。

## 不做

- claim / fail / takeover / read 行为改动；
- 状态机、attempt / token / lease 规则改动；
- Worker / Provider / API / UI / Coordinator / Runtime / ToolWorkflow；
- 新 migration、新表 / 列、放宽数据库约束；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、竞态根因、精确错误映射、
两条新增真实 PostgreSQL 回归、临时 trigger 清理证据、测试数、九段 E2E、
空库计数、静态检查、build、灵敏度与未做项。
