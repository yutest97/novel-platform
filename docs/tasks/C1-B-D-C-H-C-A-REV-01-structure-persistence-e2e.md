# Trae 任务卡：C1-B-D-C-H-C-A-REV-01 结构持久化 E2E

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-B-D-C-H-C-A-structure-e2e.md`
5. 读取 `apps/web/e2e/novel-story-bible-structure.spec.ts`
6. 读取 `apps/web/e2e/story-bible-fixture.ts`

代码基线：`ca3d9ed`（H-C-A 首次实现）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `ca3d9ed`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只修 E2E 覆盖强度，不改页面 / helper / API / service / DB / migration。

## 复审失败证据

### 1. 结构变化没有进入保存持久化闭环

当前用例：

- 新增根 / 子节点后取消；
- 删除叶节点后取消；
- 上移 / 下移后取消；
- 改父后取消；
- 同父拖拽后取消；
- 唯一保存用例只修改 title / body / nodeType / metadata。

因此即使保存请求错误丢弃新增 / 删除节点，或没有保存 move / reparent 后的
parentKey / ordinal，当前 13 条 E2E 仍可能全绿。未证明结构编辑真正端到端落库。

### 2. leave-dirty 取消确认没有硬断言

测试 9 使用 `acceptNextDialog(page)`，若取消编辑根本没有弹出 dialog：

- helper 只是注册 `once('dialog')`，不会失败；
- cancel 会直接退出编辑；
- 后续断言 `story-bible-edit` 可见仍会通过。

虽然 `beforeunload` 被单独断言，但页面内取消确认失效时仍可能漏检。

## 修复

### 1. 新增结构持久化 E2E

在现有 serial 流程中增加一条真实保存用例，至少执行：

1. 当前 v3 进入编辑；
2. 新增一个根节点和一个子节点；
3. 删除一个叶节点；
4. 对同父节点执行上下移动或拖拽；
5. 对一个节点改父；
6. 保存完整草稿 → 版本推进到 v4；
7. 重新读取 v4，逐项断言：
   - 新增节点 / 子节点存在；
   - 被删节点不存在；
   - moved ordinal 为预期；
   - reparent 后的 parentKey 为预期；
   - title / body / nodeType / metadata 对应值保持；
8. 历史 v3 保持旧节点集，不被覆盖。

不得只检查响应版本号；必须从页面重新读取 v4 的节点内容。

### 2. 严格 dialog 断言

为 leave-dirty 用例增加 helper，例如：

```text
async function expectNextDialog(page, action, expectedText)
```

要求：

- `waitForEvent('dialog')` 与动作同步订阅；
- dialog 必须真实出现，否则测试失败；
- 断言固定确认文案；
- dismiss 后断言仍处于编辑态且表单输入仍在；
- 第二次 accept 后才退出编辑；
- 不保留可静默跳过的 `acceptNextDialog` 作为该用例的唯一证据。

### 3. 版本引用更新

结构持久化用例把当前版本推进到 v4 后，后续只读 / 重新读取 / XSS / 移动端用例
必须改用正确版本号，不能继续硬写 v3。

## 测试与灵敏度

- 新增至少 1 条 E2E，总数从 13 增加到至少 14，总 E2E 从 240 至少增加到 241；
- 灵敏度 1：保存时丢新增节点或保留被删节点 → 新持久化用例失败；
- 灵敏度 2：取消按钮跳过 dialog → leave-dirty 用例失败；
- 灵敏度 3：move / reparent 后提交旧 parentKey / ordinal → 新持久化用例失败。

至少执行前两项真实灵敏度，恢复后新 spec 全绿。

## 验证

```text
pnpm --filter @novel/web test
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

- 既有六段 E2E **227** 回归；
- `@story-bible-structure` 至少 **14** 条全绿；
- 总 E2E 数如实增加，不得 skip / fixme；
- 单测数量不得减少；
- 无 migration，空库 24 / 33 / 35 / 101 不变；
- `.e2e-*` 在真实退出后清理，screenshots / `next-env.d.ts` 还原。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的复审状态、E2E 数和持久化证据。

## 不做

- 跨父拖拽 / 触摸手势；
- 页面 / helper / API / service / DB 变更；
- 正式 Entity / WorkSetting / Chapter / 正文；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、结构持久化断言、dialog 硬断言、
完整 E2E 数、灵敏度和未做项。
