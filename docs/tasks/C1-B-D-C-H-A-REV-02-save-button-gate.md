# Trae 任务卡：C1-B-D-C-H-A-REV-02 metadata 错误保存门禁

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-H-A-node-type-metadata-ui.md`
5. `docs/tasks/C1-B-D-C-H-A-REV-01-metadata-dirty-and-key-safety.md`
6. `apps/web/src/lib/novel-story-bible-structure-editor.ts`
7. `apps/web/test/novel-story-bible-structure-editor.test.ts`
8. `apps/web/app/works/[id]/story-bible/page.tsx`

代码基线：`dcf39de`（C1-B-D-C-H-A-REV-01 首次实现）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `dcf39de`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只修复保存按钮的 metadata 错误门禁；不改变 Map、merged dirty、保存请求
或服务端规则，不进入 H-B，不新增 E2E / API / service / DB / migration。

## 复审失败证据

REV-01 已正确让非法 metadata 文本进入 merged dirty：

```text
draftDirty = editing && (
  structureDirty || metadataErrors.length > 0
)
```

但页面保存按钮当前只判断：

```text
disabled={!draftDirty || editLocked}
```

因此非法 metadata 文本会把 `draftDirty` 变为 true，保存按钮反而从禁用变成
可点击。虽然 `handleSave` 会再次复检并阻止请求，但 H-A 验收明确要求非法文本
“禁用保存”，当前 UI 门禁不成立。

## 修复

新增可测试的提交准入 helper，例如：

```text
canSubmitStoryBibleStructureEditor(
  draftDirty,
  editLocked,
  metadataErrors,
)
```

语义固定为：

```text
draftDirty === true
&& editLocked === false
&& metadataErrors.length === 0
```

页面保存按钮只消费该 helper。`handleSave` 仍保留保存前复检，作为第二道防线。

要求：

- `draftDirty=false` → 不可提交；
- `draftDirty=true` 且无 metadata 错误、未锁 → 可提交；
- 任一 metadata 错误 → 不可提交，无论 draftDirty 是否为 true；
- 保存中 `editLocked=true` → 不可提交；
- 不改变取消 / `beforeunload` 使用 merged dirty 的逻辑；
- 不改变 Map、map 缺项、fixed messages 或服务端 G 规则。

## 测试

在原 23 条基础上新增至少 4 条：

1. clean draft → 保存按钮准入 false；
2. dirty draft、无 metadata 错误、未锁 → true；
3. dirty draft + 空文本 / 语法错误 / G 拒绝 → false；
4. editLocked → false，即使 dirty 且无 metadata 错误；
5. 原有 23 条继续通过。

页面代码复审必须确认：

```text
disabled={!canSubmitStoryBibleStructureEditor(
  draftDirty,
  editLocked,
  metadataErrors,
)}
```

或语义完全等价。

## 灵敏度

至少两项：

1. helper 删除 `metadataErrors.length === 0` → metadata 错误门禁用例失败；
2. 保存按钮忽略 helper、恢复 `!draftDirty || editLocked` → 页面代码复审失败。

恢复后 27/27 绿。

## 验证

```text
pnpm --filter @novel/web test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- 结构编辑器测试从 **23** 起，web 从 **782** 起、全量从 **1968** 起，
  不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 非法 metadata 文本仍保留作者输入、参与取消 / 离页 dirty，但保存按钮禁用；
- 不使用 `dangerouslySetInnerHTML`。

## 文档

更新：

- `docs/04`：merged dirty 与保存按钮门禁分离；
- `docs/08`：submit gate 契约；
- `docs/09`：复审失败原因、风险关闭 / 下一步；
- `docs/07`：REV-02 状态。

## 不做

- 新增 / 删除 / 同级移动 / 改父；
- 浏览器结构编辑 E2E；
- 历史版本结构编辑；
- API / service / DB / migration；
- 版本 diff、撤销 / 恢复、自动 revision；
- Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- submit gate helper、页面保存按钮接线；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
