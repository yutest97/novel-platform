# Trae 任务卡：C1-C-D-REV-01 精确复核七类 source refs

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-C-D-composer-contract-persistence.md`
5. 读取 `packages/workflow/src/novel/chapter-composer-service.ts`
6. 读取 `packages/workflow/src/novel/chapter-contract-persistence-service.ts`
7. 读取 `packages/workflow/test/novel-composer-persistence.test.ts`

代码基线：`49b63fe`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`49b63fe`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Composer 合同持久化前的 source refs 精确复核；不改合同持久化业务、
公开 DTO、Runtime / Writer / API / UI，无 migration。

## 复审失败事实

`49b63fe` 的最终写锁事务只比较：

- `workId`
- Chapter Outline `artifactId + revisionNo`
- Story Bible `id + versionNo`

七类 source refs 虽然会被重新读取并验证“当前仍是 approved”，但没有与
Provider 调用前实际装配给 Composer 的七组 `(artifactId, revisionNo)` 逐项比较。

复审实验：

1. Composer 开始使用 Concept revision 1；
2. Provider 返回前，在测试中禁用触发器，将 Concept 当前 revision 改为 2，
   并把同一个 Story Bible version 的 `conceptRevisionNo` 改为 2；
3. Story Bible `currentVersion` 不变，Concept 仍为 approved 当前 revision 2；
4. `persistComposedChapterContract` 实际成功写入合同，而任务卡要求拒绝。

现有“Composer 后 source refs 变化”用例只把 Concept artifact 状态改为
`rejected`，验证的是 source 不再 approved，不验证 refs 是否仍与 Composer
初次装配的快照完全相同。

## 必须修复

1. 在 C1-C-C 内部装配结果中保留七类 source refs 的精确快照：
   `concept / world / characters / plot / master_outline / volume_outline /
   chapter_outline`，每项均为 `{ artifactId, revisionNo }`。
2. Provider 调用必须使用该快照对应的输入；公开
   `ComposeNovelChapterContractResult` 白名单保持不变，不得把内部快照直接
   扩进公开 DTO。
3. Provider 返回后，在现有 Work 写锁事务内重新读取七类 refs，并将七组
   `(artifactId, revisionNo)` 与初次 Composer 快照逐组比较。
4. “当前均为 approved 当前 revision”不能替代“与初次快照完全一致”。
5. 任一 app / revision 改变即拒绝，合同、章节状态、审计均零写入。
6. 保留现有 work / task fence、completed bound run、Chapter Outline、
   Story Bible current version、provider / model / usage、版本分配与审计语义。

可以把内部快照通过不进入公开 DTO 的服务内接口返回，或把“从已加载 sources
调用 Composer”拆成内部函数；不要复制 Composer 的 Schema / Mock / 输入语义。

## 测试

现有 14 条必须保留，并至少新增 3 条真实 PostgreSQL：

1. Provider 返回后 Concept `revisionNo` 从 1 改为 2，并让同一 Story Bible
   version 指向 revision 2；revision 2 仍为 approved 当前 revision。
   预期拒绝、Provider 调用 1 次、合同 / 章节状态 / 审计零变化。
2. 用同类实验修改一个非 Concept 来源（World / Characters / Plot / 大纲之一），
   证明比较不是只硬编码 Concept。
3. 七个 refs 均未变化时成功持久化，证明精确比较不会误伤正常路径。

如实现采用循环比较，优先参数化覆盖全部七类，但至少必须包含任务卡指定的
多种 source 类型。测试造数可以继续使用现有 `tamperWithDisabledTriggers`，
但断言的失败原因必须是 source refs 精确不匹配，而不是 artifact 非 approved。

## 灵敏度

1. 移除七组 `(artifactId, revisionNo)` 逐项比较 → 新增 source revision
   变化用例失败；
2. 只比较 `artifactId`、忽略 `revisionNo` → 新增 revision 变化用例失败；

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

- workflow 从 **947** 起，全量从 **2172** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 公开 Composer DTO 仍为既有 10 字段；
- 不新增 API / UI / Runtime / Writer / 正文。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的失败根因、修复契约、测试与下一步。

## 不做

- 改 Composer Agent Schema / Mock / 合同字段；
- Writer / 正文生成 / Reviser；
- Coordinator / ToolWorkflow / Runtime / API / UI；
- Chapter / Work 自动创建；
- Entity / WorkSetting / Story Bible 写回；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、七类 refs 快照机制、
revision 变化零写入证据、测试数、八段 E2E、空库、静态检查、build、
两项灵敏度与未做项。
