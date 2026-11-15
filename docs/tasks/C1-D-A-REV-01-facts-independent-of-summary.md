# Trae 任务卡：C1-D-A-REV-01 解耦 accepted facts 与摘要存在性

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-A-story-memory-snapshot.md`
4. 读取 `packages/workflow/src/novel/story-memory-snapshot.ts`
5. 读取 `packages/workflow/test/story-memory-snapshot.test.ts`
6. 读取 fact / summary 数据模型与现有过滤测试

代码基线：`4218158`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`4218158`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Story Memory 快照中 accepted facts 对摘要的错误依赖；不新增 Agent /
写回 / API / UI，无 migration。

## 复审失败事实

卡面要求 acceptedFacts 只依赖：

- decision = accepted；
- 章节属于同一 Work 且 finalized；
- fact source version = 该章当前最新正式版本；
- run succeeded、同 Work / 章节；
- 稳定排序与 limit。

没有要求该章已经存在摘要。

当前 `loadAcceptedFacts` 复用了包含 `JOIN chapter_summaries` 的 `included` CTE，
因此一个“已定稿 + 当前正式版本有 accepted fact + 暂无摘要”的章节，其 fact
被静默丢弃。

复审实验：

1. finalized chapter v1；
2. 写 accepted fact，source version = v1；
3. 不写 summary；
4. `finalizedChapters=[]` 正确；
5. `acceptedFacts` 也实际为 `[]`，预期应包含该 accepted fact。

## 必须修复

1. 用一个独立、稳定的 eligible finalized chapter 集合来选择 `maxChapters`；
   该集合不得要求 summary 存在；
2. facts 使用 eligible selected chapters：
   - finalized；
   - source version = current latest；
   - accepted decision；
   - run succeeded / 同 Work；
3. `finalizedChapters` 仍只返回“当前最新正式版本有摘要”的章节；
4. 有 summary 时该章进入 finalizedChapters；没有 summary 时它不出现在
   finalizedChapters，但 acceptedFacts 仍可出现；
5. 章节截断必须使用同一 eligible finalized 顺序；被截断章节的 fact 不出现；
6. `truncated` 必须综合：
   - eligible finalized chapter total > selected chapters；
   - accepted facts total > fact limit；
7. 重复调用稳定，无重复，不改现有 DTO 字段。

不要把 summary 改成 LEFT JOIN 后在 DTO 中伪造 summary；摘要与 facts 是两个
独立子集。

## 测试

现有 13 条全部保留，并新增至少 5 条真实 PostgreSQL：

1. finalized + accepted current-version fact + 无 summary →
   finalizedChapters 空、acceptedFacts 含该 fact；
2. 后续补当前版本 summary → finalizedChapters 含该章，fact 仍含且不重复；
3. finalized 无 summary 的 accepted fact 不依赖 summary 表；
4. 多个 finalized 章节、部分无 summary、`maxChapters` 截断：
   facts 只来自 selected chapter set，truncated=true；
5. 超过 fact/章节上限但被截断章节没有 summary 时，`truncated` 仍正确；
6. stale fact / rejected / undecided 仍排除，防止放宽过头。

## 灵敏度

1. 恢复 facts CTE 的 summary JOIN → 无 summary fact 用例失败；
2. facts 改用全部 finalized 章节而不是 selected set → 截断泄漏用例失败；
3. finalizedChapters 改成 LEFT JOIN 伪造空摘要 → 摘要存在性用例失败。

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

- workflow 从 **1036** 起，全量从 **2262** 起；
- 九段 E2E **261** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Agent / Runtime / ToolWorkflow。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的失败根因、facts / summaries 解耦契约和测试。

## 不做

- Continuity / Librarian / Reviewer Agent；
- Story Bible / Entity / WorkSetting 写回；
- Coordinator / ToolWorkflow / HTTP API / UI；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、eligible chapters、
finalized summaries、accepted facts 解耦、截断、零写入、测试数、九段 E2E、
空库、静态检查、build、三项灵敏度与未做项。
