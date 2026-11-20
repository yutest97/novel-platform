# Trae 任务卡：C1-D-D-D-H Continuity review Worker runtime

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-G-continuity-review-workflow-definition.md`
4. 读取 `apps/worker/src/runtime.ts`
5. 读取 `packages/workflow/src/worker.ts`
6. 读取 `packages/workflow/src/chapter/mock.ts`
7. 读取 `packages/workflow/src/novel/continuity-mock.ts`
8. 读取 `apps/worker/test/runtime.test.ts` 与现有 Worker E2E / fixture

代码基线：`f850e20`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`f850e20`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只把 `continuity.review` WorkflowDefinition 接入 generation-task Worker
runtime，并补 mock continuity 分派。不改 API / UI、不写 task_contexts /
audit、不新增 migration。

## Worker runtime 注册

在 `createWorkerRuntime` 的 generation-task registry 中注册：

```text
createNovelContinuityReviewWorkflow({ db, provider })
```

要求：

1. `WorkerRunner` 的 Provider 预检与 workflow 执行必须是**同一 Provider
   实例 / 同一 name + defaultModel**；
2. 现有 `chapter.draft` / `chapter.review` / `chapter.summarize` 注册与行为
   不变；
3. novel coordinator 使用独立 `novelRunner` / `novelProvider`，不得把
   continuity task 路由到 novel run 队列；
4. 任务 provider/model 与当前 Worker 不一致时仍由 WorkerRunner 预检
   `TASK_MODEL_CONFIG_MISMATCH`，不进入 workflow / Provider；
5. 不修改 `WorkerRunner` 的通用租约、心跳、重试、取消、日志协议。

## Mock continuity 分派

生产配置继续使用同一个真实 Provider。Mock 配置下：

1. `createChapterMockProvider` 或 generation 专用组合 Provider 必须能识别
   `NOVEL_CONTINUITY_AGENT` 的 system prompt 身份；
2. continuity JSON 输出复用
   `createNovelContinuityMockProvider` / 现有确定性 continuity mock，
   不复制第二套业务输出算法；
3. 现有 chapter Planner / Writer / Reviewer / Summarizer 按原 system prompt
   分派保持不变；
4. 无身份匹配或未知 Agent 仍按现有错误 / 默认行为处理，不静默串到错误角色；
5. Mock 不联网、不读时钟、不需要 Key，输出确定。

建议把“按 system prompt 身份分派”的通用组合逻辑放在 worker runtime 内，
避免污染 `createChapterMockProvider` 的章节专用契约。

## Worker 执行

新增的 `continuity.review` task 被 `WorkerRunner.runOnce()` 领取后：

1. 预检 provider/model 一致；
2. Kernel 运行 D-G workflow；
3. workflow 入口 / 执行后 task fence 照常；
4. 成功任务最终 status=succeeded / current_step 由 Kernel 负责；
5. Provider timeout 等可重试错误由现有 Worker fail/retry 协议处理；
6. busy / retry_required 的任务级映射沿用 D-G；
7. 每次实际 Provider 调用仍只写 1 条 `llm_call_logs`；
8. 不写 task_contexts / audit，也不改 candidate / chapter 业务状态。

## 安全

- Worker 日志仍只含 taskId / taskType / status / errorCode；
- 不打印 input snapshot、candidateId、prompt、正文或 Provider 原始响应；
- 不把 task input / GenerationTaskView 完整写入 DTO 或日志；
- 不新增公开 API / UI；
- 不进入 `src/index.ts` 的新内部服务导出。

## 测试

至少新增 10 条：

1. runtime 成功注册 `continuity.review`；
2. continuity task provider/model 与 Worker 一致时 runOnce succeeded；
3. review run succeeded、llm_call_logs 恰好 1 条、task succeeded；
4. provider/model 不一致 → `TASK_MODEL_CONFIG_MISMATCH`、Provider 0、
   workflow 未进入；
5. mock continuity 输出确定性、pass Schema / 语义校验；
6. 现有 mock chapter draft 角色输出不变；
7. review / summary mock 回归；
8. continuity Provider timeout → task retry / failed 按既有 retryability；
9. continuity task cancel / lease lost 不写成功；
10. runtime 不创建 task_contexts / audit，不改 candidate / chapter；
11. 现有 WorkerRunner / runtime / chapter workflow 测试全回归。

灵敏度至少三项：

1. 不注册 continuity workflow → runOnce 永久失败 / 未注册；
2. mock 组合未分派 continuity → 返回通用 mock 错误；
3. 预检与 workflow 使用不同 Provider → 任务配置漂移用例失败。

## 验证

```text
pnpm --filter @novel/workflow test
pnpm --filter @novel/worker test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm --filter @novel/web test:e2e
git diff --check
git show --check
```

基线：workflow **1295**、全仓 **2521**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

不新增 migration；表 / 触发器 / CHECK 必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-721` 开始。

## 不做

- HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
- task_contexts / audit；
- 自动 claim / Provider 重试策略变更 / heartbeat / takeover；
- 新 migration / 表 / 列、放宽数据库约束；
- 自动采纳 / 问题处置 / 正文改写；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、runtime 注册、Provider 一致、
mock continuity 分派、Worker runOnce、日志 / cancel / timeout、测试数、
九段 E2E、空库计数、静态检查、build、三项灵敏度与未做项。
