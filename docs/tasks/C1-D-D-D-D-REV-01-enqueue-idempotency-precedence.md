# Trae 任务卡：C1-D-D-D-D-REV-01 入队幂等优先与原子边界

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-D-continuity-review-task-enqueue.md`
4. 读取 `packages/workflow/src/novel/continuity-review-enqueue.ts`
5. 读取 `packages/workflow/src/queue.ts` 的 `createGenerationTask`
6. 读取 `packages/workflow/test/novel-continuity-review-enqueue.test.ts`
7. 读取本卡「复审失败事实」

代码基线：`616fbf6`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`616fbf6`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Continuity review 入队的 requestId 幂等优先级与 Work 锁原子性。
不改任务类型、snapshot 字段、Worker、Provider、review run、公开类型或
数据库，无 migration。

## 复审失败事实

当前顺序：

1. `requireOwnedWork`；
2. Candidate 必须属于 Work / Chapter 且当前仍为 `candidate`；
3. 才调用 `createGenerationTask` 处理 `(workId, requestId)` 幂等 / 冲突。

Codex 探针：

1. 第一次以某 requestId 成功入队；
2. 把同一 Candidate 状态改为 `adopted`；
3. 用完全相同的 requestId / snapshot 重试；
4. 当前返回 `CHAPTER_CANDIDATE_NOT_FOUND`，而不是既有 task /
   `created=false`。

这违反“同 Work + requestId + 相同 snapshot 返回同一 task”的明确契约。
此外，Candidate 状态校验与 `createGenerationTask` 不在同一 Work 写锁事务，
状态变化存在竞争窗口。

## 必须修复

将整个入队决策放进 `runWorkWrite(db, workId, async (tx) => ...)`：

1. Work 锁内先按 `(work_id, request_id)` 查询既有 generation task；
2. 若存在：
   - 不得读取 / 依赖 Candidate 当前状态；
   - 用同一个 `createGenerationTask(tx, input)` 复核完整 fingerprint：
     同 fingerprint → 返回既有 task、`created=false`；
     异 fingerprint → 既有 `TASK_REQUEST_CONFLICT`；
3. 若不存在：
   - 在同一个 tx 内校验 Candidate 仍属于 Work / Chapter 且
     `status='candidate'`；
   - 不存在 / 跨边界 / 非 candidate → `CHAPTER_CANDIDATE_NOT_FOUND`；
   - 校验通过后调 `createGenerationTask(tx, ...)`；
4. 不得在 `runWorkWrite` 内再开嵌套事务；
5. 不复制 queue fingerprint / unique-conflict 逻辑，仍复用
   `createGenerationTask`；
6. 已有 task 路径 Provider 0 次、review run / issue / 日志 / audit 0 条；
7. 首次创建路径仍不读 Story Memory / 正文。

如果先做一次轻量既有 task 查询，也必须全部位于同一 Work 锁事务；不能锁外
查询后再锁内创建。

## 幂等语义

必须区分：

1. **没有既有 requestId，Candidate 当前 adopted** → 404；
2. **已有 requestId + 同 fingerprint，Candidate 后来 adopted** →
   返回同一 task、`created=false`；
3. **已有 requestId + 异 fingerprint，Candidate 后来 adopted** →
   `TASK_REQUEST_CONFLICT`；
4. **已有 requestId + 同 fingerprint，Candidate 后来 deleted / 跨边界**
   → 仍返回既有 task，不因事后状态变化破坏幂等；
5. 首次创建与 Candidate adoption 并发：
   - 同 Work 锁串行化；
   - 只有 adoption 前成功的首次请求能创建 task；
   - adoption 后新 requestId 必须 404。

## 测试

扩展现有 enqueue 测试，至少新增 6 条真实 PostgreSQL：

1. 入队成功后 Candidate → adopted，同 requestId / snapshot 重试返回同一 task、
   `created=false`；
2. 同 requestId 同 fingerprint 时 Candidate 改成 rejected 仍幂等；
3. 入队后 Candidate → adopted，同 requestId 不同 candidate / maxChapters /
   provider / model 仍返回 `TASK_REQUEST_CONFLICT`；
4. 无既有 requestId，Candidate 已 adopted → 404；
5. 并发首次创建与 Candidate adoption 通过 Work advisory lock 串行化：
   无“校验通过但 adoption 后仍新建”的窗口；
6. 既有 task 幂等路径不创建 run / issue / task_contexts / llm_call_logs /
   audit，也不读取 Story Memory / 正文；
7. 原有 12 条 enqueue、execution 40、workflow 全量回归。

灵敏度至少三项，恢复后全绿：

1. 把既有 task 查询移到 Candidate 状态门禁之后 → 第 1 条失败；
2. 去掉 Work 写锁 → 并发 adoption 用例出现非法新 task；
3. 既有 task 路径重新要求 Candidate 当前状态 → rejected / adopted 幂等用例失败。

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

基线：workflow **1243**、全仓 **2469**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

本卡只增加服务与测试，迁移 / 表 / 触发器 / CHECK 必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-675` 开始。

## 不做

- 注册 Worker / 领取任务；
- 调 Provider / 创建 review run / claim retry；
- `task_contexts` / `llm_call_logs` / audit；
- HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
- 新 migration / 表 / 列、放宽数据库约束；
- 自动采纳 / 问题处置 / 正文改写；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、幂等优先顺序、Work 锁事务、
既有 / 首次创建分流、冲突语义、并发 adoption、测试数、九段 E2E、
空库计数、静态检查、build、三项灵敏度与未做项。
