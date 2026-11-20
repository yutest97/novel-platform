# Trae 任务卡：C1-D-D-D-G Continuity review WorkflowDefinition

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-E-continuity-review-task-adapter.md`
4. 读取 `docs/tasks/C1-D-D-D-F-continuity-review-call-collector.md`
5. 读取 `packages/workflow/src/kernel.ts` 的 `WorkflowDefinition`
6. 读取 `packages/workflow/src/novel/continuity-review-call-collector.ts`
7. 读取 `packages/workflow/src/chapter/review-workflow.ts` 的 task fence 模式
8. 读取 `packages/workflow/src/queue.ts` 的 cancellation / task view

代码基线：`8a4e1a7`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`8a4e1a7`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只建立 `continuity.review` 的 WorkflowDefinition，并在 WorkflowKernel
测试中执行。暂不把新 workflow 注册到 Worker 进程 / runtime，不写
task_contexts / audit、不接 API / UI，无 migration。

## WorkflowDefinition

新增内部工厂，例如：

```text
createNovelContinuityReviewWorkflow({ db, provider })
```

返回固定：

```text
taskType = 'continuity.review'
steps = [execute_continuity_review]
```

### 入口 task fence

步骤开始时必须：

1. 要求 `context.task.chapterId` 非空，否则 `TASK_INPUT_INVALID`；
2. 要求 `context.workerId` 非空，否则 `WORKFLOW_INTERNAL_ERROR`；
3. 读取 generation task 当前行并确认：
   - taskType = `continuity.review`；
   - status = `processing`；
   - `locked_by = context.workerId`；
   - `cancel_requested_at IS NULL`；
4. 任一不符：
   - 任务被取消 / 不再 processing / owner 变化 → `TaskLeaseLostError`；
   - taskType 非法 → `WORKFLOW_INTERNAL_ERROR`；
5. 不读正文 / Story Memory；只校验 task 身份与 ownership。

### 执行

调用 D-E + D-F：

```text
executeAndRecordNovelContinuityReviewTask({
  db,
  taskId: context.task.taskId,
  taskInput: context.task.input,
  authorId,
  workId,
  chapterId,
  writerWorkerId: context.workerId,
  provider,
  signal: context.signal,
})
```

authorId 由 task / work 关系确定，但必须复用现有安全 owner 查询；不得从
input snapshot 接受作者 / work / chapter。

### 四态映射

步骤级固定映射：

1. `succeeded` → step 成功；
2. `terminal` → step 成功（既有 succeeded review 可复用）；
3. `busy` → `RetryableTaskError('WORKFLOW_STEP_FAILED',
   'Continuity 审阅正在执行')`，Provider 0 次；
4. `retry_required` → `NonRetryableTaskError('WORKFLOW_STEP_FAILED',
   'Continuity 审阅需要显式重试')`，Provider 0 次；
5. Provider / Agent / lease 错误保持原错误码和 retryability；
6. 不自动传 `retryFailed=true`，不自动 claim。

### 执行后 fence

步骤返回前再次：

1. 调 `context.isCancelled()`；为 true 时抛 `TaskLeaseLostError`；
2. 重新读取 task 状态 / locked_by / cancel；
3. 任一丢失时抛 `TaskLeaseLostError`，不让 Kernel 把任务写成 succeeded；
4. 不尝试回滚已成功 / 已失败且 atomic 完成的 review run；
5. 不写 task 状态 / current_step / 日志；这些仍由 Kernel / Worker 负责。

## 注册边界

- 导出 workflow 工厂供测试和后续 runtime；
- 不修改 `apps/worker/src/runtime.ts`；
- 不修改 Worker 进程入口；
- 不把 workflow 加入现有 worker registry；
- 不进入公开 `src/index.ts`，除非现有 workflow 工厂都在 index 导出；
  如导出，只导出工厂与 task type，不导出内部输入。

## 测试

新增真实 PostgreSQL / Kernel 测试，建议：
`packages/workflow/test/novel-continuity-review-workflow.test.ts`。
至少覆盖 12 条：

1. WorkflowDefinition taskType / step name 固定；
2. task 缺 chapterId → TASK_INPUT_INVALID、Provider 0；
3. workerId 缺失 → WORKFLOW_INTERNAL_ERROR、Provider 0；
4. taskType 非 continuity.review → WORKFLOW_INTERNAL_ERROR；
5. task 非 processing / locked_by 不符 / cancel 请求 → TaskLeaseLost，
   Provider 0；
6. 新 run succeeded：Provider 1 次、Kernel step 成功、llm_call_logs 1 条；
7. 已有 succeeded terminal：Provider 0、step 成功、不新增日志；
8. busy：retryable WORKFLOW_STEP_FAILED、Provider 0；
9. retry_required：non-retryable WORKFLOW_STEP_FAILED、Provider 0；
10. Provider timeout：错误码 / retryability 保持，review failed，日志 false；
11. 执行后 task cancel / owner 变化：抛 TaskLeaseLost，不写 Kernel 成功；
12. 成功 / failure 均不写 task_contexts / audit，也不改 task / candidate /
    chapter 状态；
13. D-E adapter 14、D-F collector 16、execution 40、WorkflowKernel 既有
    测试全回归。

灵敏度至少三项，恢复后全绿：

1. 去掉入口 task fence → 非 processing / cancel 用例被错误执行；
2. busy / retry_required 自动 claim 或调用 Provider → Provider 0 用例失败；
3. 去掉执行后 `isCancelled` / task 重验 → cancel 后 Kernel 仍写成功。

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

基线：workflow **1279**、全仓 **2505**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

本卡只增加服务与测试，迁移 / 表 / 触发器 / CHECK 必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-706` 开始。

## 不做

- 修改 `apps/worker` runtime / entry / registry；
- task_contexts / audit；
- 自动 claim / Provider 重试 / heartbeat / takeover；
- HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
- 新 migration / 表 / 列、放宽数据库约束；
- 自动采纳 / 问题处置 / 正文改写；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、WorkflowDefinition、入口 /
执行后 fence、四态映射、Provider 0/1 次、日志与零副作用、测试数、
九段 E2E、空库计数、静态检查、build、三项灵敏度与未做项。
