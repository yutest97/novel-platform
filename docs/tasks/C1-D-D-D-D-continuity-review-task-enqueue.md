# Trae 任务卡：C1-D-D-D-D Continuity review 任务幂等入队

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-C-REV-01-telemetry-runtime-validation.md`
4. 读取 `packages/workflow/src/queue.ts` 的 `createGenerationTask`
5. 读取 `packages/workflow/src/novel/continuity-service.ts`
6. 读取 `packages/workflow/src/novel/continuity-agent.ts`
7. 读取现有章节任务入队与幂等测试

代码基线：`362dc21`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`362dc21`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只实现 Continuity review 的作者授权、候选校验与 generation task 幂等
入队。不注册 Worker、不调 Provider、不创建 review run、不写
task_contexts / llm_call_logs / audit，不接 API / UI，无 migration。

## 任务类型与 snapshot

任务类型固定：

```text
continuity.review
```

安全 input snapshot 只允许：

```text
{
  candidateId: UUID,
  maxChapters?: positive safe integer
}
```

不得包含正文、Story Memory、Story Bible nodes、source refs JSON、digest、
prompt、messages、API Key 或原始 Provider 响应。

## 新入队服务

新增 workflow 内部函数，例如：

```text
enqueueNovelChapterCandidateContinuityReview
```

输入至少：

```text
authorId
workId
chapterId
candidateId
requestId
provider
model
maxChapters?
maxAttempts?
```

要求：

1. `authorId` 只来自服务端会话；
2. 校验 Work 属于作者；
3. 校验 Chapter 属于同一 Work；
4. 校验 Candidate 属于同一 Work / Chapter，且状态恰为 `candidate`；
5. 不存在、跨作者、跨 Work / Chapter、非 candidate、adopted / rejected
   统一安全拒绝，不泄漏是否存在；
6. 复用 `createGenerationTask`：
   - `taskType='continuity.review'`
   - `chapterId`
   - `requestId`
   - `provider / model`
   - `maxAttempts` 只在允许区间内透传，否则使用既有默认
   - `inputSnapshot` 只含 candidateId / maxChapters；
7. 同 Work + requestId + 相同 snapshot → 返回同一 task、
   `created=false`；
8. 同 requestId + 不同 snapshot → 既有 `TASK_REQUEST_CONFLICT`，不覆盖；
9. 入队本身 Provider 0 次、review run 0 条、issues 0 条、
   task_contexts / llm_call_logs / audit 0 条；
10. 不调用 `prepareNovelChapterCandidateContinuityInput`，避免入队时读取
    Story Memory 正文；只做归属 / 状态校验；
11. 返回既有 GenerationTaskView，不新增第二套 DTO。

推荐在 `runWorkWrite` 外做只读 Candidate 校验，然后复用
`createGenerationTask` 自身的 Work / Chapter 授权与幂等约束；不要复制队列
创建逻辑。

## 错误语义

- 非法 UUID / requestId / provider / model / maxChapters / maxAttempts：
  既有 `TASK_INPUT_INVALID` / `VALIDATION_FAILED`；
- Work 不存在或跨作者：既有 `WORK_NOT_FOUND` / 安全 404；
- Chapter / Candidate 不存在或跨边界：`CHAPTER_CANDIDATE_NOT_FOUND`；
- Candidate 非 `candidate`：同 404，不泄漏 adopted / rejected；
- requestId 冲突：既有 `TASK_REQUEST_CONFLICT`；
- 不回显候选正文、AuthorId、其它作者 ID 或 snapshot 原文。

## 测试

新增真实 PostgreSQL 测试，建议：
`packages/workflow/test/novel-continuity-review-enqueue.test.ts`。
至少覆盖 10 条：

1. 合法 candidate 入队：taskType / chapterId / provider / model /
   inputSnapshot 正确，created=true；
2. GenerationTaskView 安全，snapshot 只含 candidateId / maxChapters；
3. 同 requestId 同 snapshot 幂等：同一 taskId、created=false、无新行；
4. 同 requestId 不同 candidate / maxChapters → 409，不覆盖；
5. Work 跨作者 → 404；
6. Chapter 不属于 Work → 404；
7. Candidate 不属于 Chapter / Work → 404；
8. Candidate 状态 adopted / rejected → 404；
9. maxChapters 非法 / maxAttempts 越界 → 稳定输入错误、无任务；
10. 入队不创建 review run / issues / task_contexts / llm_call_logs /
    audit，不调用 Provider；
11. 正文 / Story Memory / prompt / digest 不进入 task input snapshot 或 DTO；
12. 现有 queue / continuity service / execution 测试全回归。

灵敏度至少三项，恢复后全绿：

1. 去掉 Candidate Work / Chapter 边界 → 跨章节用例被错误接受；
2. 去掉 status='candidate' → adopted 用例被错误接受；
3. inputSnapshot 多放 requestText / draft → 泄漏用例失败。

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

基线：workflow **1231**、全仓 **2457**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

本卡只增加服务与测试，迁移 / 表 / 触发器 / CHECK 必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-670` 开始。

## 不做

- 注册 Worker / 领取任务 / 写入 task lease；
- 调用 Continuity Provider；
- 创建 / claim / retry review run；
- `task_contexts` / `llm_call_logs` / audit；
- HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
- 新 migration / 表 / 列、放宽数据库约束；
- 自动采纳 / 问题处置 / 正文改写；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、任务类型 / snapshot、作者与
candidate 边界、requestId 幂等 / 冲突、零副作用、测试数、九段 E2E、
空库计数、静态检查、build、三项灵敏度与未做项。
