# Trae 任务卡：C1-C-F Writer 候选持久化与 Reviewer 入队

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-C-E-writer-input-service.md`
4. 读取 `docs/tasks/C1-C-E-REV-01-writer-fence-and-character-gates.md`
5. 读取 `packages/workflow/src/novel/writer-input-service.ts`
6. 读取 `packages/workflow/src/chapter/persistence.ts` 的
   `markChapterDrafting` / `persistChapterCandidate`
7. 读取 `packages/workflow/src/chapter/workflow.ts` 的 Writer → candidate 阶段

代码基线：`d06693a`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`d06693a`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只把 `composeNovelChapterDraft` 的结果安全落为 `chapter_candidates`，
同事务推进章节 `drafting → in_review`、写审计并幂等创建 Reviewer task。
不接 Runtime / Coordinator / HTTP / UI，不生成正式 ChapterVersion，无 migration。

## 服务入口

新增，例如：

```text
persistNovelChapterCandidate(db, {
  authorId,
  fence,
  style,
  provider,
  reviewTaskSpec,
})
```

`reviewTaskSpec` 只接受服务端配置 `{ provider, model }`，不接受客户端 prompt。

返回安全白名单：

```text
candidateId
chapterId
taskId
contractId
contractVersionNo
wordCount
reviewTaskId
chapterOutlineArtifactId
chapterOutlineRevisionNo
storyBibleId
storyBibleVersionNo
```

不返回 prompt / raw response / Key / Cookie / lease / requestText / authorFocus。

## 事务与状态

1. Provider 前复用现有 `markChapterDrafting`，允许 `planned / outlined → drafting`；
2. 调用本卡基线已有的 `composeNovelChapterDraft`；模型调用必须在长事务外；
3. Provider 返回后重新进入 Work 写锁事务，不复用 Provider 前的只读快照；
4. 事务内重新校验：
   - `assertTaskFence`：task / work / chapter / worker，processing，未取消；
   - frozen contract 仍存在且 work / chapter / task 归属一致；
   - 章节仍是可写开放状态，不能 finalized / abandoned；
   - completed bound run、Story Bible 当前版本与七类 approved 当前 revision；
   - contract.characters 仍全部命中当前 Story Bible character；
   - Provider 返回的 contract / outline / Story Bible refs 与事务内重读一致；
5. 复核通过后只复用或抽取现有候选持久化逻辑：
   - 新增 `chapter_candidates`；
   - 章节进入 `in_review`；
   - 写 `chapter.candidate_created` 审计；
   - 同事务幂等创建 `chapter.review` task；
6. 不复制版本分配、fence、章节状态或 Reviewer task 规则。

## 幂等与失败

- 同 task 已有候选：返回既有 candidate，不新增第二行、不重复审计；
- 既有候选但 Reviewer task 缺失：同事务补齐，不能只返回 candidate；
- 不同 task 同 chapter：允许各自 candidate，不覆盖旧候选；
- Provider 失败：不写 candidate，不推进 `in_review`，不建 Reviewer task；
- Provider 后引用 / worker / task / 章节状态变化：整体回滚，零写入；
- 候选写入或 Reviewer task 创建失败：candidate、章节状态、审计全部回滚；
- 不写 ChapterVersion / Entity / WorkSetting / Story Bible。

章节在 Provider 失败后保留 `drafting` 是现有 A1 语义；本卡不得把失败伪装成
从未启动，也不得推进到 `in_review`。

## 测试

至少 14 条真实 PostgreSQL：

1. 合法 task / contract / Writer → candidate、章节 `in_review`、审计、review task；
2. 返回 DTO 与 candidate / review task 逐字段一致；
3. 同 task 重试复用 candidate，不新增行 / 审计 / review task；
4. 既有 candidate 缺 review task → 补齐；
5. 不同 task 同 chapter → 两条 candidate，互不覆盖；
6. Provider 前 task fence 错误 → 拒绝且 Provider 0 次；
7. Provider 返回后 worker / cancel 状态变化 → 拒绝且零写入；
8. Provider 返回后 Story Bible current version 变化 → 拒绝；
9. Provider 返回后七类 source refs 变化 → 拒绝；
10. Provider 返回后合同人物白名单失效 → 拒绝；
11. 章节 Provider 后 finalized / abandoned → 拒绝且不写 candidate；
12. Provider 失败 → 无 candidate / review task / `in_review`；
13. candidate 或 review task 写入失败 → candidate、章节、审计整体回滚；
14. 不写 ChapterVersion / Entity / WorkSetting，DTO 不含敏感字段。

## 灵敏度

1. 删除 Provider 后写锁事务里的 task fence 重验 → stale worker / cancel 用例失败；
2. 删除 source refs / Story Bible version 复核 → 引用变化用例失败；
3. 删除“既有 candidate 缺 review task 时补齐” → 对应幂等恢复用例失败。

恢复后测试文件全绿。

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

- workflow 从 **974** 起，全量从 **2199** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Runtime / ToolWorkflow。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的候选持久化、Reviewer 入队、幂等与下一步。

## 不做

- Runtime / ToolWorkflow / Coordinator；
- HTTP API / UI / 新 E2E；
- 正式版本采纳 / 定稿 / Reviser / 自动重写；
- Entity / WorkSetting / Story Bible 写回；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、事务 / fence 重验、幂等、
章节状态、审计、Reviewer task、零副作用、测试数、八段 E2E、空库、静态检查、
build、三项灵敏度与未做项。
