# Trae 任务卡：C1-D-C Continuity 候选输入装配与纯调用

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md` 的 C1-D
4. 读取 `docs/tasks/C1-D-B-continuity-agent.md`
5. 读取 `docs/tasks/C1-D-B-REV-01-input-validation-order.md`
6. 读取 `packages/workflow/src/novel/story-memory-snapshot.ts`
7. 读取 `packages/workflow/src/novel/continuity-agent.ts`
8. 读取 `packages/workflow/src/novel/chapter-composer-service.ts` 的 DB 装配模式
9. 读取 `packages/workflow/src/chapter/service.ts` 的候选读取边界

代码基线：`2054f65`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`2054f65`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只新增 Continuity 候选只读输入装配与纯调用服务。不持久化问题结果，
不写 `task_contexts` / audit / Story Bible / Entity / WorkSetting，
不接 Coordinator / Runtime / ToolWorkflow / HTTP / UI，无 migration。

## 服务入口

新增 `packages/workflow/src/novel/continuity-service.ts`：

```text
reviewNovelChapterCandidateContinuity(db, {
  authorId,
  workId,
  chapterId,
  candidateId,
  maxChapters?,          // 默认 50；仍由 Story Memory 服务校验 / clamp
  provider,
})
```

公开返回安全 DTO：

```text
workId
chapterId
candidateId
chapterNo
storyBibleId
storyBibleVersionNo
passed
memoryTruncated
issues
provider
model
usage
```

不返回候选正文全文、prompt、模型原始响应、Key / Cookie、租约、任务行或
数据库内部快照。`issues` 只来自已通过 `runNovelContinuity` 语义校验的输出。

## 输入装配

必须使用**同一个 `RepeatableRead` 事务**读取 / 校验：

1. Work 属于 `authorId`；
2. Chapter 属于该 Work；
3. Candidate 同时属于该 Work + Chapter，且 `status='candidate'`；
4. Candidate 正文作为 Agent `draft`；
5. Story Memory 快照属于同一 Work / 当前 Story Bible version / 七类 approved
   current source refs；
6. 组装现有严格 `NovelContinuityInput`：

```text
chapter { id, chapterNo, title }
draft
storyMemory {
  storyBibleVersionNo
  storyBibleNodes
  finalizedChapters
  acceptedFacts
  truncated
}
```

为复用同一快照，允许把 `buildStoryMemorySnapshot` 的现有实现抽成内部
`buildStoryMemorySnapshotInTransaction(tx, input)`，公开入口继续开
`RepeatableRead` 事务并保持现有行为 / 错误码 / 19 条测试不变。
Continuity 服务在自身事务内调用该内部函数，禁止先读候选后另开事务读记忆。

## 错误语义

- 畸形 / 跨作者 Work、无 Story Bible：沿用 `NOVEL_STORY_BIBLE_NOT_FOUND`；
- Chapter 不属于 Work、Candidate 不属于 Work + Chapter、随机 id、
  已 adopted 候选：统一 `CHAPTER_CANDIDATE_NOT_FOUND` 404；
- Story Bible / source refs / nodes 损坏：沿用
  `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`；
- `maxChapters` 非安全正整数：沿用 `VALIDATION_FAILED`；
- 所有 DB 输入门禁必须在 Provider 之前完成；失败 Provider 0 次、零写入。

不新增 migration，不新增 `/api` 错误码类型。

## 调用边界

只读事务结束后，用现有 `runNovelContinuity(new AgentRunner(provider), input)`
调用 Agent，`temperature: 0`。Provider 返回后：

- Schema / evidence / 引用 / truncated 语义校验仍由现有 `runNovelContinuity`
  执行；
- 成功只返回安全 DTO；
- Provider error、`AGENT_INPUT_INVALID`、`AGENT_OUTPUT_INVALID` 原样传播；
- 不写数据库、不写审计、不写 `task_contexts`、不写 `llm_call_logs`；
- 不自动采纳 / 改写 / 重试 / 取消 / 决定下一步。

## 测试

新增 `packages/workflow/test/novel-continuity-service.test.ts`，真实 PostgreSQL，
至少 15 条：

1. 合法 candidate → 恰好 1 次 Provider，返回 passed / issues 与安全 DTO；
2. Agent draft 精确等于候选正文，chapter id / no / title 精确来自 DB；
3. Story Memory 与同一 Work / current Story Bible version 一致；
4. 同事务 helper 重构后，原 Story Memory 测试 19 条仍全绿；
5. 跨作者 Work → 404、Provider 0 次；
6. 随机 / 畸形 workId / chapterId / candidateId → 统一错误、Provider 0 次；
7. Chapter 不属于 Work → `CHAPTER_CANDIDATE_NOT_FOUND`；
8. Candidate 属于同 Work 的另一 Chapter → 同上；
9. adopted candidate → 同上；
10. 不存在 candidate → 同上；
11. 无 Story Bible / 未绑定 Work → `NOVEL_STORY_BIBLE_NOT_FOUND`；
12. Story Bible source refs / current version 损坏 → dependency invalid、
    Provider 0 次；
13. Provider 失败 → 原错传播，候选 / Story Bible / audit / task_contexts /
    llm_call_logs 均零写入；
14. 非法 Agent 输出 → `AGENT_OUTPUT_INVALID`，保留 callMetadata，仍零写入；
15. 成功结果 DTO 不含正文全文、prompt、provider 原始响应、Key、租约、DB 行；
16. `maxChapters` 默认 / 非法 / clamp 行为沿用 Story Memory；
17. 同一输入重复调用确定性（使用 Continuity Mock）且无数据库写入。

“读取零写入”比较成功与失败前后的关键表计数 / 行快照：

- Story Bible 三表；
- chapter candidates；
- `task_contexts`；
- `audit_logs`；
- `llm_call_logs`。

## 灵敏度

至少三项，必须真实复现失败后恢复：

1. Candidate 查询去掉 `chapterId`（仅 id + workId）→ 跨章节用例失败；
2. Candidate 状态过滤改为接受 adopted → adopted 用例失败；
3. 返回 DTO 临时加入候选正文 / source artifact UUID → 泄漏用例失败。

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

- workflow 从 **1067** 起，全量从 **2293** 起；
- 九段 E2E **261** 回归；
- 无 migration，空库仍为 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow /
  持久化服务 / 新错误码。

## 文档

更新 `docs/04` / `docs/07` / `docs/08` / `docs/09` 的服务入口、同快照输入、
错误语义、测试与下一步。无数据模型变化，不修改 `docs/03`。

## 不做

- Continuity 结果持久化 / review_report / API / UI / E2E；
- Runtime 工具 / allowedTools / ToolWorkflow / Coordinator；
- 自动改写、自动采纳、重试 / 取消 / 问题处置；
- Librarian、Story Bible / Entity / WorkSetting 写回；
- RAG / 图谱、migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、服务入口、同快照字段、
candidate 身份 / 状态门禁、错误语义、零写入、Provider 次数、测试数、
九段 E2E、空库、静态检查、build、三项灵敏度与未做项。
