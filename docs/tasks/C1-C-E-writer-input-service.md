# Trae 任务卡：C1-C-E Writer DB 输入装配与纯调用

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-C-D-composer-contract-persistence.md`
5. 读取 `packages/workflow/src/chapter/agents.ts`
6. 读取 `packages/workflow/src/chapter/workflow.ts` 的 Writer 阶段
7. 读取 `packages/workflow/src/chapter/persistence.ts` 的合同 / 候选持久化
8. 读取 `packages/workflow/src/novel/chapter-contract-persistence-service.ts`

代码基线：`97ee744`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`97ee744`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只完成 Writer 的数据库输入装配、现有 `writer.chapter` 纯调用与正文校验。
不把候选写入数据库，不改章节状态，不创建 Reviewer 任务，不接 Runtime / HTTP /
UI，无 migration。

## 服务入口

新增，例如：

```text
composeNovelChapterDraft(db, {
  authorId,
  fence,
  style,
  provider,
})
```

其中 `fence` 必须来自已冻结 Composer 合同的现有 `chapter.draft` task。

返回安全白名单：

```text
runId
chapterNo
contractId
contractVersionNo
chapterOutlineArtifactId
chapterOutlineRevisionNo
storyBibleId
storyBibleVersionNo
text
wordCount
provider
model
usage
```

不返回 prompt / raw response / Key / Cookie / lease / requestText / authorFocus。

## DB 装配与门禁

在 RepeatableRead 只读事务内完成：

1. `generation_tasks` 必须存在，类型为 `chapter.draft`；
2. task / Work / Chapter 与 fence 一致，Work 属于当前 author；
3. `chapter_contracts.generationTaskId = fence.taskId` 恰有一行，
   `status = frozen`，work / chapter / task 归属一致；
4. 章节状态必须允许 Writer 启动：至少 `outlined`，不得 `finalized / abandoned`；
5. Work 存在正式一次性 binding，绑定 run 属于同一 author 且已完成；
6. Story Bible header 的 work / binding / author 与 binding 一致，
   `currentVersion` 是最新版本；
7. 七类 source refs 均为同一 run / author、approved 当前 revision；
8. 合同中的 goal / mustInclude / mustNotInclude / characters / scenes /
   targetWords 是正文主约束，不得由模型或调用方改写；
9. Story Bible 节点只用于补足角色可读名称、地点、关系与连续性上下文；
10. 前章摘要继续使用 `chapter/review.ts` 同规则：同 Work、更早章、finalized、
    摘要对应当前最新正式版本，最多 20 条并升序。

失败时 Provider 调用次数为 0，错误码稳定，不可把 draft / rejected / pending
source 当作正式输入。

## Writer 纯调用

1. 复用现有 `WRITER_CHAPTER_AGENT` 与 Provider / AgentRunner 调用方式；
2. 若现有 Writer 输入需要 characters / realms，必须从 approved Story Bible /
   正式设定做确定性白名单映射，不使用候选正文、prompt 或客户端自报数据；
3. 保持合同 targetWords；不得让模型改写 goal、场景或 targetWords；
4. 用现有 `prepareDraftText` 做 trim、最大长度和“非空白字符数”校验；
5. Provider 失败 / 超时 / 输出 Schema 或长度失败原样稳定传播；
6. 成功与失败均不写 ChapterCandidate / ChapterVersion / Chapter / Entity /
   WorkSetting / chapter.review task，不修改 run / task / chapter 状态；
7. 长事务外调用模型；DB 事务只读。

## 测试

至少 12 条真实 PostgreSQL：

1. 合法 task + frozen contract + completed bound run → 返回正文与 wordCount；
2. DTO 恰为白名单，provider / model / usage 与调用一致；
3. 无合同 → 稳定错误且 Provider 0 次；
4. 合同属于其他 chapter / work → 拒绝；
5. 非 `chapter.draft` task → 拒绝且 Provider 0 次；
6. 跨作者 / 随机 task → 统一稳定 404 或现有统一错误语义；
7. run 未 completed / 无 binding → 拒绝且 Provider 0 次；
8. Story Bible 缺失 / draft source / 非当前 revision → 拒绝；
9. 前章摘要只取同 Work、更早、finalized、当前最新正式版本；
10. Provider 失败 → 零业务写入；
11. 输出过短 / 超长 → `AGENT_OUTPUT_INVALID`，零写入；
12. 成功 / 失败均不写候选、正式版本、Reviewer task、Entity、WorkSetting；
13. DTO 不含 prompt / raw / Key / Cookie / lease / requestText。

## 灵敏度

1. 去掉 frozen contract 的 work / chapter / task 归属校验 →
   错合同用例失败；
2. 放宽前章摘要为同 Work 全部章节 → 摘要过滤用例失败。

恢复后目标文件全绿。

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

- workflow 从 **952** 起，全量从 **2177** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增 HTTP / UI / Runtime / Coordinator / ToolWorkflow。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的 Writer 输入契约、测试和下一步。

## 不做

- 候选持久化、章节 `outlined → drafting / in_review`、Reviewer 入队；
- Reviser / 自动重写 / 多稿 Writer；
- Runtime / ToolWorkflow / Coordinator / HTTP API / UI / E2E 新用例；
- Entity / WorkSetting / Story Bible 写回；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、DB 门禁、Writer 输入映射、
正文校验、零副作用、测试数、八段 E2E、空库、静态检查、build、两项灵敏度
与未做项。
