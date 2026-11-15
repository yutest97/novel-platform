# Trae 任务卡：C1-D-A Story Memory 只读快照

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md` 的 C1-D
4. 读取 `docs/03-data-model.md` 中 Story Bible / chapter facts / summaries
5. 读取 `packages/workflow/src/novel/story-bible-service.ts`
6. 读取 `packages/workflow/src/chapter/fact-read.ts` 与 `fact-decision.ts`
7. 读取 `packages/workflow/src/chapter/summary-read.ts`
8. 读取 `docs/tasks/C1-C-H-bound-work-chapter-e2e.md`

代码基线：`56df6b7`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`56df6b7`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只新增 Work 级 Story Memory 的 RepeatableRead 只读快照服务，为后续
Continuity / Reviewer / Librarian 提供统一事实源。不新增 Agent、不写回
Story Bible / Entity / WorkSetting、不接 Coordinator / HTTP / UI，无 migration。

## 服务入口

新增，例如：

```text
buildStoryMemorySnapshot(db, {
  authorId,
  workId,
  maxChapters: 50,
})
```

`maxChapters` 由调用方给安全正整数，服务端再限制最大值。返回安全 DTO：

```text
workId
storyBibleId
storyBibleVersionNo
storyBibleNodes
sourceRevisions
finalizedChapters
acceptedFacts
truncated
```

不返回 prompt / raw response / Key / Cookie / 正文全文 / 租约。

## 快照规则

在 RepeatableRead 事务内读取：

1. Work 必须存在且属于 author；
2. Story Bible header 必须属于该 Work / author，`currentVersion` 为最大版本；
3. 当前版本七类 source refs 必须仍指向同一 run / author 的 approved 当前 revision；
4. Story Bible nodes 按 `nodeType / ordinal / nodeKey` 稳定排序；
5. finalizedChapters：
   - 同一 Work、`chapterNo` 升序；
   - 只取 `finalized` 章节；
   - 摘要必须对应该章当前最新正式版本；
   - 旧摘要 / 候选正文 / 未定稿章节不进入；
6. acceptedFacts：
   - 只取 decision = `accepted`；
   - fact source version 必须是该章当前最新正式版本；
   - 只取同一 Work / author / final chapter；
   - 按 chapterNo / createdAt / candidateId 稳定排序；
7. rejected / undecided / stale facts 不进入；
8. chapter / fact 数量超限时按稳定顺序截断并显式 `truncated=true`，
   不允许静默丢数据；
9. 所有 DTO 字段白名单化；fact payload 只暴露现有安全结构化字段。

## 快照一致性

- 只读事务内所有读取必须来自同一 RepeatableRead 快照；
- 不得先读 header、再另开事务读 facts / summaries；
- 跨作者 / Work 不存在 / 无 Story Bible 使用现有稳定 404 语义；
- Story Bible source / current version 损坏使用现有 dependency invalid 语义；
- 不写 task_contexts / audit / 任何数据库行。

## 测试

至少 12 条真实 PostgreSQL：

1. 合法 Work → header、version、nodes、source revisions 与 DB 一致；
2. accepted fact 进入，rejected / undecided 不进入；
3. 非最新正式版本 fact 不进入；
4. 未定稿章节 fact / summary 不进入；
5. 旧 summary 不进入，当前 summary 命中；
6. 跨 Work / 跨 author fact 不泄漏；
7. chapterNo / createdAt / node 排序稳定；
8. maxChapters 截断显式 `truncated=true`；
9. 截断顺序稳定、无重复；
10. Story Bible current version / source refs 损坏 → dependency error；
11. 跨作者 / 随机 Work → 统一 404；
12. 成功 / 失败均零写入；DTO 不含正文全文、prompt、Key。

## 灵敏度

1. 清空 accepted decision 过滤 → fact 用例失败；
2. 忽略“当前最新正式版本” → stale fact / summary 用例失败；
3. 去掉稳定排序 → 截断 / 排序用例失败。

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

- workflow 从 **1023** 起，全量从 **2249** 起；
- 九段 E2E **261** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Agent / Runtime / ToolWorkflow。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的 Story Memory 快照契约、测试与下一步。

## 不做

- Continuity / Librarian / Reviewer Agent；
- Story Bible 写回、Entity / WorkSetting 投影；
- Coordinator / ToolWorkflow / HTTP API / UI；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、快照字段、accepted facts /
current summaries 规则、截断、跨作者 404、零写入、测试数、九段 E2E、空库、
静态检查、build、三项灵敏度与未做项。
