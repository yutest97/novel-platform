# Trae 任务卡：C1-C-E-REV-01 收紧 Writer fence 与人物白名单

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-C-E-writer-input-service.md`
4. 读取 `packages/workflow/src/novel/writer-input-service.ts`
5. 读取 `packages/workflow/test/novel-writer-input-service.test.ts`
6. 读取 `packages/workflow/src/chapter/persistence.ts` 的 `assertTaskFence`

代码基线：`9777d11`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`9777d11`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Writer 纯调用前的 task fence 与合同人物白名单；不写候选，不改章节
状态，不接 Runtime / HTTP / UI，无 migration。

## 复审失败事实 1：worker fence 未验证

`ComposeNovelChapterDraftInput.fence` 含 `workerId`，但当前只检查它是非空字符串。
DB 装配只比较 task 类型 / work / chapter，没有检查：

- `generation_tasks.status = 'processing'`
- `generation_tasks.locked_by = fence.workerId`
- `cancel_requested_at IS NULL`

复审实验把正确 fence 的 `workerId` 改为 `forged-writer-worker` 后，
`composeNovelChapterDraft` 仍成功调用 Writer。

修复时不需要在只读事务里执行 `FOR UPDATE`；应读取上述字段并在 Provider 前
拒绝不一致状态。若项目已有只读等价 helper，可复用；不要复制整套写锁。

## 复审失败事实 2：合同点名人物被静默放宽

当前：

```text
matched = Story Bible 中与 contract.characters 同名的节点
picked = matched.length > 0 ? matched : 全部 characters
```

复审实验将 Story Bible 当前 character 节点标题全部换成合同未包含的名称后，
Provider 仍被调用，且 Writer 收到“全部新人物”。这违反了：

- frozen contract 是正文主约束；
- 合同点名人物必须优先且从 approved Story Bible 精确解析；
- 只有 `contract.characters.length === 0` 时才允许回落到全部人物。

必须改为：合同人物非空时，至少所有合同人物都必须命中 approved Story Bible
当前版本的 character 节点标题；任一缺失即 `TASK_INPUT_INVALID`，Provider 0 次。
合同人物为空时才使用全部 Story Bible 人物。

如存在同名 character 节点，保持稳定服务端顺序；不得让模型或调用方绕过。

## 测试

现有 16 条全部保留，并新增至少 4 条真实 PostgreSQL：

1. `workerId` 与 task `locked_by` 不一致 → `TASK_INPUT_INVALID`、Provider 0 次；
2. task 不是 `processing`（cancelled 或 succeeded fixture）→ 拒绝、Provider 0 次；
3. `cancel_requested_at` 非空 → 拒绝、Provider 0 次；
4. contract.characters 非空，但 Story Bible 当前 character 标题全部不匹配
   → 拒绝、Provider 0 次、零业务写入；
5. contract.characters 只有部分匹配 → 同样拒绝；
6. contract.characters 为空 → 保持回落全部人物的现有正例；
7. 正确 worker + 全部合同人物均命中 → 原合法路径继续成功。

可合并部分条件，但必须分别证明 worker 身份、任务状态/取消与人物白名单，
不能依赖同一个错误碰巧通过。

## 灵敏度

1. 删除 `locked_by = fence.workerId` 校验 → worker mismatch 用例失败；
2. 恢复“匹配为空就回落全部人物” → 全不匹配 / 部分匹配用例失败。

恢复后 Writer 测试文件全绿。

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

- workflow 从 **968** 起，全量从 **2193** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不写候选 / Chapter / ChapterVersion / Entity / WorkSetting / Reviewer task；
- 不新增 API / UI / Runtime / ToolWorkflow。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的失败根因、修复契约、测试与下一步。

## 不做

- 候选持久化 / 章节状态迁移 / Reviewer 入队；
- Writer 输出语义重写或 Reviser；
- Runtime / ToolWorkflow / Coordinator / HTTP API / UI；
- Entity / WorkSetting / Story Bible 写回；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、worker / status / cancel gate、
人物白名单精确匹配、Provider 0 次与零写入、测试数、八段 E2E、空库、
静态检查、build、两项灵敏度与未做项。
