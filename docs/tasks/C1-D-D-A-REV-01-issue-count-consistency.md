# Trae 任务卡：C1-D-D-A-REV-01 修正 Continuity issue 数量一致性

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-A-continuity-review-persistence-schema.md`
4. 读取 `packages/db/prisma/migrations/20261116100000_c1d_d_a_continuity_review_persistence/migration.sql`
5. 读取 `packages/workflow/test/novel-continuity-review-persistence.test.ts`

代码基线：`bda46d2`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`bda46d2`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Continuity review run 的 `issue_count` 与 issue 明细一致性问题，
修改当前**尚未推送**的 `20261116100000_c1d_d_a_continuity_review_persistence`
migration 并补真实 PostgreSQL 测试。不新增 migration、不改持久化服务 /
Provider / Worker / API / UI。

## 复审失败事实

当前 issue INSERT guard 只检查：

```text
ordinal = 当前 run 的 issue 行数
```

没有检查新 ordinal 是否小于 run 的 `issue_count`，也没有在事务提交时核对
最终实际 issue 行数。

复审直接 SQL 实验：

1. 插入 `succeeded + passed=false + issue_count=1` 的 run；
2. 依次插入 ordinal 0、1、2；
3. 三条全部成功；
4. 最终数据库实际为：

```text
issue_count = 1
actualCount = 3
```

这违反“`passed=false` 的问题结论、issue_count 与问题明细一致”的数据边界。

## 必须修复

### 1. 即时 upper-bound

在 `novel_continuity_review_issues_insert_guard` 中读出 run 的
`issue_count`，并要求：

```text
expected_ordinal < issue_count
```

因此 `issue_count=1` 时最多只允许 ordinal 0；第二条必须由即时 guard 拒绝。

### 2. 事务提交时 exact-count

增加一个数据库约束触发器：

```text
DEFERRABLE INITIALLY DEFERRED
```

在事务提交时检查：

- 如果 run 是 `succeeded + passed=false`：
  `COUNT(issue rows for run) = issue_count`；
- 如果 run 不是该状态：不额外检查。

要求：

1. 使用 `CREATE CONSTRAINT TRIGGER`，不得用普通 immediate trigger 替代；
2. 允许同一事务先写 succeeded run、再逐条写 issue，提交时再统一校验；
3. 实际 issue 少于 `issue_count` → 整个事务提交失败；
4. 实际 issue 多于声明数 → 即时 guard 先拒绝；
5. 实际行数等于 `issue_count` → 提交成功；
6. issue UPDATE / DELETE 仍被 append-only trigger 拒绝；
7. 成功 run 仍是不可更新终态，不能靠事后修改 issue_count 修正。

## 测试调整

现有 23 条全部保留。`passed=false` 的合法 run + issue 测试必须放入同一事务，
以便 deferred trigger 在事务提交时看到完整明细；不要关闭 / 绕过 deferred
trigger。

新增至少 5 条：

1. `issue_count=1`，同事务插入 1 条 → 成功；
2. `issue_count=1`，尝试第 2 条 → 即时 guard 拒绝实际行数保持 1；
3. `issue_count=2`，同事务只插入 1 条 → 提交失败并整体回滚（run / issue 均 0）；
4. `issue_count=2`，同事务插入 2 条 → 成功；
5. `passed=true` / running / failed 不受 exact-count false 分支影响。

直接断言：

- 提交失败后 run 不存在、issue 不存在；
- 合法提交后 `actualCount === issue_count`；
- 不接受“声明 1 条 + 实际 3 条”或“声明 2 条 + 实际 1 条”。

## 灵敏度

至少两项，必须真实复现失败后恢复：

1. 删除 deferred exact-count constraint trigger → 少插入用例失败，
   错误地被提交；
2. 删除即时 upper-bound 判断 → 超量插入用例失败，第二条成功进入明细。

恢复后本卡测试全绿。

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

- workflow 从 **1113** 起，全量从 **2339** 起；
- 九段 E2E **261** 回归；
- 修改后的 migration 在全新空库成功，重新记录实际
  migrations / tables / triggers / CHECK；
- 不新增 API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow /
  持久化服务 / 新错误码。

## 文档

更新 `docs/03` 数据模型、`docs/04`、`docs/07`、`docs/08`、`docs/09`。

## 不做

- run 创建 / 更新持久化服务；
- Provider 调用接线 / API / UI / Worker；
- 自动改写、自动采纳、重试 / 取消 / 问题处置；
- Librarian、Story Bible / Entity / WorkSetting 写回；
- 新增 migration 或修改已推送历史 migration；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、失败根因、即时 upper-bound、
deferred exact-count、回滚证据、测试数、空库计数、全量 / 九段 E2E、静态检查、
build、两项灵敏度与未做项。
