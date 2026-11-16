# Trae 任务卡：C1-D-D-C-A-REV-01 强制新 run 为首尝试

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-C-A-continuity-review-lifecycle-schema.md`
4. 读取 `packages/db/prisma/migrations/20261116100000_c1d_d_a_continuity_review_persistence/migration.sql`
5. 读取 `packages/workflow/test/novel-continuity-review-persistence.test.ts`
6. 检查 `docs/04-acceptance-tests.md` 中 C1-D-D-C-A 行已顺延为 AT-WF-623..632

代码基线：`69d8c44`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`69d8c44`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Continuity review run 新建时的 `attempt_no=1` 强制，以及对应回归。
不改 failed→running 递增规则、lease guard、状态机、服务 / Worker / API / UI，
无新 migration。

## 复审失败事实

当前 `attempt_no` 只有：

```text
INTEGER NOT NULL DEFAULT 1
CHECK (attempt_no >= 1)
```

默认值不是 INSERT 强制。复审直接 SQL 新建 running run 并显式传：

```text
attempt_no = 2
locked_by = 'worker-probe'
lease_until = clock_timestamp() + 5 minutes
heartbeat_at = clock_timestamp()
```

实际成功，最终数据库为：

```json
{"attemptNo":2,"status":"running"}
```

同一缺口也允许 initial succeeded / failed 直接伪造非 1 的 attempt_no。
卡面要求所有 INSERT 新 run 只能从 attempt 1 开始；后续递增只能经
`failed → running`。

## 必须修复

在 `novel_continuity_review_runs_insert_guard` 最前面增加：

```text
IF NEW.attempt_no <> 1 THEN
  RAISE EXCEPTION '新 continuity review run 的 attempt_no 必须为 1'
    USING ERRCODE = 'restrict_violation';
END IF;
```

要求：

1. 所有 INSERT（running / succeeded / failed）都只允许 `attempt_no=1`；
2. 显式 1 与省略使用 DEFAULT 1 都成功；
3. 0 / 2 / 负数一律拒绝；
4. `failed → running` 仍允许且必须 `attempt_no = old + 1`；
5. running→succeeded / failed 仍保持 attempt_no 不变；
6. 不改 CHECK `attempt_no >= 1`；
7. 不改 attempt_token 默认、轮换、租约或终态清锁逻辑；
8. 不新增 migration。

## 新增回归

保留现有 41 条测试，至少新增 4 条真实 PostgreSQL：

1. running 省略 attempt_no → 默认 1；
2. running 显式 attempt_no=1 → 成功；
3. running attempt_no=2 → INSERT guard 拒绝且 0 行；
4. initial succeeded / failed attempt_no=2 → 拒绝；
5. failed(attempt 1) → running attempt 2 → 仍成功。

直接 SQL 必须断言：

- 错误信息不回显正文或敏感字段；
- 被拒绝的 run 行数为 0；
- 原 failed 行保持不变；
- 没有触发第二份状态机或绕过既有 exact-count / append-only。

## 灵敏度

至少一项真实灵敏度：

1. 删除 INSERT `attempt_no=1` 判断 → 原 `attempt_no=2` 绕过用例失败；
2. 恢复后全部测试通过。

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

- workflow 从 **1149** 起，全量从 **2375** 起；
- 九段 E2E **261** 回归；
- 修改后的 migration 在全新空库成功，重新记录实际
  migrations / tables / triggers / CHECK；
- 不新增 API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow /
  claim 服务 / 新错误码。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
`docs/04` 的 C1-D-D-C-A 既有验收行已由 Codex 复审提交顺延为
AT-WF-623..632；本卡实现完成后新增 review-pass 行从 AT-WF-634 开始，
不要再次占用 622。

## 不做

- claim / renew / fail / retry / takeover 服务；
- Provider 失败落库或 Worker 接线；
- API / UI / Coordinator / Runtime / ToolWorkflow；
- 修改 attempt 重试规则、lease guard 或终态清锁；
- 新 migration、RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、失败根因、INSERT attempt 强制、
初始三状态测试、failed→running 回归、测试数、空库计数、全量 / 九段 E2E、
静态检查、build、灵敏度与未做项。
