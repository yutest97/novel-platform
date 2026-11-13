# Trae 任务卡：C1-C-D Composer 合同持久化

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-C-C-composer-input-service.md`
5. 读取 `packages/workflow/src/novel/chapter-composer-service.ts`
6. 读取 `packages/workflow/src/chapter/persistence.ts` 的
   `freezeChapterContract`
7. 读取现有 `chapter.draft` task 创建 / fence / 审计测试

代码基线：`cdd084c`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`cdd084c`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只把 C1-C-C 生成的 Composer 合同安全持久化到现有
`chapter_contracts`，不生成正文、不接 HTTP / UI / Writer / Runtime，无 migration。

## 服务入口

新增，例如：

```text
persistComposedChapterContract(db, {
  authorId,
  fence,
  runId,
  chapterNo,
  authorFocus,
  style,
  targetWords,
  provider,
})
```

其中 `fence` 必须来自现有 `chapter.draft` generation task。

返回安全白名单：

```text
contractId
chapterId
taskId
contractVersionNo
goal
targetWords
sceneCount
chapterOutlineArtifactId
chapterOutlineRevisionNo
storyBibleId
storyBibleVersionNo
```

不返回 prompt / raw response / Key / Cookie / lease / 正文。

## 事务与 fence

1. Provider 调用前先用现有 C1-C-C `composeNovelChapterContract`；
2. 模型返回后，在 Work 写锁事务内重新验证：
   - task fence / work / chapter / author 一致；
   - completed bound run 与 chapterNo 仍匹配；
   - Chapter Outline / Story Bible refs 与 Composer 返回引用完全一致；
   - 七类 approved current revision 未变化；
3. 验证通过后只用现有 `freezeChapterContract` 或等价正式持久化逻辑写合同；
4. 不复制 task fence、锁序、审计或版本分配规则；
5. Provider 失败、fence 丢失、引用变化或并发竞争时不写合同、不改章节状态。

## 合同持久化语义

- 首次：新增 `chapter_contracts` 一行，`version_no = max + 1`；
- 同 task 已有合同：按现有 `freezeChapterContract` 规则复用；
- Composer 输出只映射现有合同 7 个字段语义；
- 合同写入与章节 `planned → outlined`、审计同事务；
- 不写 ChapterCandidate / ChapterVersion / Entity / WorkSetting / 正文。

## 测试

至少 12 条真实 PostgreSQL：

1. 合法 task + completed bound run → 合同行、章节 outlined、审计成立；
2. 返回 DTO 与 DB 合同逐字段一致；
3. 同 task 重试复用合同，不新增第二行；
4. 不同 task 同 chapter → versionNo +1；
5. fence work / chapter / author 不一致 → 拒绝且零写入；
6. 非 chapter.draft task → 拒绝；
7. Composer 后 Story Bible current version 变化 → 拒绝；
8. Composer 后 source refs 变化 → 拒绝；
9. Provider 失败 → 无合同、无章节状态变化；
10. 合同写入失败整体回滚；
11. 不写正文 / 候选 / 正式版本 / Entity / WorkSetting；
12. 响应不含 prompt / raw / Key / lease。

## 灵敏度

1. 移除持久化前 source refs 复核 → 引用变化用例失败；
2. 去掉 Work / task fence 校验 → 错 fence 用例失败。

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

- workflow 从 **933** 起，全量从 **2158** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Runtime。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的持久化契约、测试、风险与下一步。

## 不做

- Writer / 正文生成 / Reviser；
- Coordinator / ToolWorkflow / Runtime / API / UI；
- Chapter / Work 自动创建；
- Entity / WorkSetting / Story Bible 写回；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、事务 / fence、合同版本、
零副作用、测试数、八段 E2E、空库、静态检查、build、两项灵敏度与未做项。
