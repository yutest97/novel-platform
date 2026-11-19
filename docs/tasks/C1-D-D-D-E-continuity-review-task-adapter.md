# Trae 任务卡：C1-D-D-D-E Continuity review 任务输入与执行适配器

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-D-continuity-review-task-enqueue.md`
4. 读取 `docs/tasks/C1-D-D-D-D-REV-01-enqueue-idempotency-precedence.md`
5. 读取 `packages/workflow/src/novel/continuity-review-enqueue.ts`
6. 读取 `packages/workflow/src/novel/continuity-review-execution.ts`
7. 读取 `packages/workflow/src/queue.ts` 的任务输入 / 错误类型
8. 读取现有 chapter review / summary workflow 的输入解析模式

代码基线：`75738b6`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`75738b6`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只实现 `continuity.review` generation task 的严格输入解析与纯执行适配器。
不注册 Worker / workflow、不领取任务、不写 `llm_call_logs` / task_contexts /
audit、不接 API / UI，无 migration。

## 任务输入 parser

新增内部纯函数，例如：

```text
parseNovelContinuityReviewTaskInput
```

只接受精确形状：

```text
{
  candidateId: UUID,
  maxChapters?: positive safe integer
}
```

要求：

1. 输入必须是 null 原型或普通对象；
2. 只允许 `candidateId / maxChapters` 两个键；
3. 缺失 / 未知 / 原型 / 数组 / 字符串 / null 一律稳定
   `TASK_INPUT_INVALID`；
4. candidateId 必须是 UUID，统一返回小写；
5. maxChapters 只有 `undefined` 表示省略；显式 null / 字符串 / boolean /
   NaN / Infinity / 0 / 负数 / 小数 / 非安全整数 → `TASK_INPUT_INVALID`；
6. 解析结果只含白名单字段，丢弃原对象引用；
7. 错误文案固定，不回显输入、正文、candidateId 或 snapshot JSON。

## 执行适配器

新增内部函数，例如：

```text
executeNovelContinuityReviewTask
```

输入只来自服务端：

```text
db
taskInput: unknown
authorId
workId
chapterId
writerWorkerId
provider: ModelProvider
leaseMs?
signal?
```

要求：

1. 先严格 parse task input；
2. 调 `executeNovelContinuityReviewAttempt`：
   - candidateId / maxChapters 来自 parser；
   - author / work / chapter / worker 来自服务端任务上下文；
   - provider / signal / leaseMs 直接透传；
   - 不额外读取 / 覆盖正文、Story Memory 或 digest；
3. 返回四态安全透传：
   - `succeeded`：执行结果含安全 usage / latency；
   - `terminal`：既有 succeeded 安全结果；
   - `busy`：runId / attemptNo；
   - `retry_required`：runId / attemptNo；
4. terminal / busy / retry_required Provider 0 次、零写入；
5. 输入 parser 失败 Provider 0 次、零 run；
6. 不自动 `retryFailed=true`，不自动 claim；
7. 不注册 workflow / Worker，不写 task_contexts / llm_call_logs / audit；
8. 不改 generation task 状态、租约或 cancel 标志。

## 类型与安全

- 可在 `continuity-review-task-adapter.ts` 中定义不含正文的公开内部返回类型；
- task input DTO 只含 `candidateId / maxChapters?`；
- 不把 GenerationTaskView 整行、inputSnapshot 原文、正文、prompt、raw、
  digest、source refs JSON 或 API Key 放入结果；
- Provider / Agent 错误仍按执行服务既有固定映射传播；
- 不进入 `src/index.ts`。

## 测试

新增真实 PostgreSQL / 纯 parser 测试，建议：
`packages/workflow/test/novel-continuity-review-task-adapter.test.ts`。
至少覆盖 12 条：

1. 合法 `{candidateId}` parser，精确返回白名单对象；
2. 合法 candidateId + maxChapters；
3. null / 字符串 / 数组 / 普通对象缺 candidateId → TASK_INPUT_INVALID；
4. 未知键 / `__proto__` / constructor / snapshot JSON 字符串 → TASK_INPUT_INVALID；
5. 随机 / 畸形 candidateId → TASK_INPUT_INVALID；
6. maxChapters null / 0 / 负数 / 小数 / NaN / Infinity / 字符串 → TASK_INPUT_INVALID；
7. 只含 maxChapters 缺 candidate → TASK_INPUT_INVALID；
8. 解析错误不回显输入 / candidateId / snapshot；
9. 新 run 执行：Parser + 执行服务串通，Provider 1 次、succeeded；
10. 已有 succeeded：terminal、Provider 0 次；
11. 已有 running / failed：busy / retry_required、Provider 0 次、不自动 claim；
12. parser 失败零 run / Provider 0；执行路径不写 task_contexts /
    llm_call_logs / audit，也不改 task / candidate / chapter 状态；
13. 安全 DTO 不含正文 / Story Memory / prompt / raw / digest / 租约；
14. 现有 enqueue 18、execution 40、queue、lifecycle、start/completion 全回归。

灵敏度至少三项，恢复后全绿：

1. parser 允许未知键 → 未知键用例失败；
2. maxChapters 用 `??` 吞 null → null 用例失败；
3. adapter 对 retry_required 自动 `retryFailed=true` → Provider 0 次用例失败。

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

基线：workflow **1249**、全仓 **2475**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

本卡只增加服务与测试，迁移 / 表 / 触发器 / CHECK 必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-682` 开始。

## 不做

- Worker / workflow 注册、任务领取、task lease / cancel / retry 状态机；
- `llm_call_logs` / task_contexts / audit；
- 自动 claim / Provider 重试 / heartbeat / takeover；
- HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
- 新 migration / 表 / 列、放宽数据库约束；
- 自动采纳 / 问题处置 / 正文改写；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、parser 白名单、maxChapters
边界、四态透传、Provider 0/1 次、零副作用、测试数、九段 E2E、空库计数、
静态检查、build、三项灵敏度与未做项。
