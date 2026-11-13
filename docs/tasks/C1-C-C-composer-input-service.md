# Trae 任务卡：C1-C-C Composer DB 输入装配与纯调用

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-C-A-composer-contract.md`
5. 读取 `docs/tasks/C1-C-B-readable-location-titles.md`
6. 读取 `packages/workflow/src/novel/chapter-composer-agent.ts`
7. 读取 `packages/workflow/src/novel/story-bible-service.ts`
8. 读取 `packages/workflow/src/chapter/review.ts` 的前章摘要查询模式

代码基线：`a9b7414`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`a9b7414`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只新增 Composer 的数据库输入装配与纯模型调用服务；不持久化合同、不接
Runtime / ToolWorkflow / API / UI，不生成正文，无 migration。

## 服务入口

新增，例如：

```text
composeNovelChapterContract(db, {
  authorId,
  runId,
  chapterNo,
  authorFocus,
  style,
  targetWords,
  provider,
})
```

返回安全白名单：

```text
contract
runId
chapterNo
chapterOutlineArtifactId
chapterOutlineRevisionNo
storyBibleId
storyBibleVersionNo
provider
model
usage
```

不得返回 prompt / raw response / Key / Cookie / lease / 正文 / DB 内部字段。

## DB 装配门禁

读取并在调用 Provider 前校验：

- run 属于作者且 completed；
- run 有正式一次性 Work binding；
- binding 的 Chapter Outline artifact / revision 仍是 approved 当前 revision；
- Chapter Outline schema / source agent 正确，chapterNo 唯一存在；
- Work 有 Story Bible，且 current version 就是本次装配版本；
- Story Bible header 的 work / binding / author 与 run 一致；
- Story Bible version 的七类 source refs 与 approved current revisions 一致；
- Story Bible nodes 按服务端顺序映射为 Composer 五字段节点；
- 前章摘要只取同一 Work、chapterNo 更小、章节 finalized 且摘要对应当前最新
  formal version，按时间线升序最多 20 条；
- 不把未来章 / 旧 revision 摘要 / 跨作品摘要带入；
- 所有失败稳定映射现有 404 / 409 语义，不泄露其它作者资源。

## 调用与边界

- 只调用现有 `runNovelChapterComposer` / 正式 Provider；
- Provider 调用前完成全部 DB 读取与输入语义检查；
- 不写 ChapterContract / Chapter / ChapterVersion / Entity / WorkSetting；
- 不决定下一步，不自动采纳，不修改 run；
- 模型调用超时 / 失败原样安全传播，不写半成品；
- 输入只含安全摘要，不带 prompt / Key / lease。

## 测试

至少 15 条真实 PostgreSQL：

1. completed bound run + 当前 approved 链 + Story Bible → 成功合同；
2. 输入 chapter outline / story bible refs 正确；
3. 可读 location 进入 Composer allowedLocations；
4. 目标 chapterNo 缺失 / 重复 → 输入错误且 Provider 0 次；
5. 未完成 / 未绑定 run → 409 或现有稳定语义；
6. Story Bible 不存在 / source mismatch → 409；
7. chapter outline 非 approved / 旧 revision → 409；
8. Story Bible current version 非最新 → 409 / stale；
9. 前章摘要只收同 Work、更早章、finalized 当前版本；
10. 旧 formal version / 未来章 / 跨 Work 摘要不进入；
11. Provider 失败 / 超时不产生合同行或业务写入；
12. 成功不写 ChapterContract / Entity / WorkSetting / Chapter；
13. 响应无 raw response / prompt / Key / lease；
14. 跨作者 run / Work / storyBible 统一 404；
15. 输入输出引用与 DB 当前 revision 完全一致。

## 灵敏度

1. 去掉 Story Bible current version / source refs 校验 → mismatch 用例失败；
2. 放宽前章摘要为同 Work 全部章节 → 未来章 / 旧 revision 用例失败。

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

- workflow 从 **916** 起，全量从 **2141** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Runtime / 持久化合同。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的服务契约、测试、风险与下一步。

## 不做

- ChapterContract 持久化 / Runtime / ToolWorkflow；
- API / UI / 新 E2E；
- Writer / Reviser / 正文生成；
- Entity / WorkSetting / Chapter 写回；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、DB 门禁、摘要查询规则、DTO、
测试数、八段 E2E、空库、静态检查、build、两项灵敏度与未做项。
