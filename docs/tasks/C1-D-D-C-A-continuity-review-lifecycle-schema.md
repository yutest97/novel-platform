# Trae 任务卡：C1-D-D-C-A Continuity run 生命周期结构

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-A-REV-01-issue-count-consistency.md`
4. 读取 `docs/tasks/C1-D-D-B-continuity-success-persistence-service.md`
5. 读取 `packages/db/prisma/migrations/20261116100000_c1d_d_a_continuity_review_persistence/migration.sql`
6. 读取 `packages/workflow/test/novel-continuity-review-persistence.test.ts`
7. 读取 `packages/db/prisma/migrations/20261104010000_a1_workflow_kernel/migration.sql` 的租约 / attempt guard 模式

代码基线：`da27d0f`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`da27d0f`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只扩展 Continuity review run 的数据库生命周期结构和 guard，为后续
claim / retry / fencing 服务提供基础。不实现 claim 服务、Provider 失败落库、
Worker / Coordinator / Runtime / ToolWorkflow / API / UI。

## Migration

修改当前**尚未推送**的 migration：

```text
20261116100000_c1d_d_a_continuity_review_persistence
```

不新增 migration，不修改已推送历史 migration。

## 新字段

`novel_continuity_review_runs` 增加：

```text
attempt_no      integer NOT NULL DEFAULT 1
attempt_token   uuid NOT NULL DEFAULT gen_random_uuid()
locked_by       text nullable
lease_until     timestamptz nullable
heartbeat_at    timestamptz nullable
```

要求：

1. `attempt_no >= 1`；
2. `attempt_token` 是本次 attempt 身份，失败重试必须轮换；
3. running 必须同时有非空 `locked_by`、`lease_until`、`heartbeat_at`；
4. running 的 `lease_until > heartbeat_at`，且二者不早于 `started_at`；
5. succeeded / failed 必须清空 `locked_by / lease_until / heartbeat_at`；
6. succeeded / failed 的 outcome CHECK 保持不变；
7. `locked_by` btrim 后不得为空；
8. lease 字段只能按生命周期规则变化。

## 状态迁移

现有 `status` 仍只允许：

```text
running | succeeded | failed
```

更新 guard 必须满足：

1. INSERT running：带 lock / lease / heartbeat；attempt_no=1；
2. INSERT succeeded：允许用于 C1-D-D-B 成功直接持久化，lock 字段 NULL；
3. INSERT failed：必须带 error_code / finished_at，lock 字段 NULL；
4. `running → failed`：
   - 设置 error_code / finished_at；
   - 清空 lock / lease / heartbeat；
   - attempt_no / token 不变；
5. `running → succeeded`：
   - 设置 passed / issue_count / finished_at；
   - 清空 lock / lease / heartbeat；
   - attempt_no / token 不变；
6. `failed → running`：
   - attempt_no 精确 +1；
   - attempt_token 必须轮换成不同 UUID；
   - 设置 lock / lease / heartbeat / started_at；
   - 清空 passed / issue_count / error_code / finished_at；
7. running 期间允许：
   - 在 `old.lease_until` 内续租 lease / heartbeat；
   - 更新 provider / model；
   - 不允许改归属、digest、source refs、Agent 身份、attempt_no/token；
8. succeeded 仍是完全不可更新终态；
9. DELETE 一律拒绝；
10. exact issue count deferred trigger 继续生效。

## 测试

保留现有 28 条测试并调整 running fixture 提供合法 lease 字段。新增至少 12 条：

1. running 带合法 lock / lease / heartbeat 可写入；
2. running 缺任一锁字段被拒；
3. `locked_by` 空白被拒；
4. `lease_until <= heartbeat_at` 被拒；
5. lease / heartbeat 早于 started_at 被拒；
6. attempt_no=0 被拒；
7. succeeded / failed 带锁字段被拒；
8. running → failed 清理锁字段；
9. running → succeeded 清理锁字段；
10. failed → running 轮换 token 且 attempt_no+1；
11. failed → running 复用 token 被拒；
12. running 可续租 / 更新 provider，但不能改 attempt 身份或 digest；
13. 迁移后 issue exact-count / append-only / succeeded 终态回归仍成立。

## 灵敏度

至少三项：

1. 删除 failed→running 的 token 轮换检查 → 复用 token 用例失败；
2. 删除 running 锁字段完整性 CHECK → 缺锁用例失败；
3. 删除终态清锁检查 → succeeded/failed 带锁用例失败。

恢复后测试全绿。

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

- workflow 从 **1136** 起，全量从 **2362** 起；
- 九段 E2E **261** 回归；
- 修改后的 migration 在全新空库成功，重新记录 migrations / tables /
  triggers / CHECK；
- 不新增 API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow /
  claim 服务 / 新错误码。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。

## 不做

- claim / renew / fail / retry / takeover 服务；
- Provider 失败结果落库或 Worker 接线；
- API / UI / Coordinator / Runtime / ToolWorkflow；
- 问题处置 / 自动采纳 / 改写；
- 新 migration、RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、新增字段、状态迁移、
attempt token 轮换、lease guard、测试数、空库计数、全量 / 九段 E2E、
静态检查、build、三项灵敏度与未做项。
