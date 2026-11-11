# Trae 任务卡：C1-B-D-C-H-B-B-A 同级前移 / 后移 UI

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-H-B-A-add-delete-ui.md`
5. `docs/tasks/C1-B-D-C-H-B-A-REV-01-new-form-dirty.md`
6. `apps/web/src/lib/novel-story-bible-structure.ts`
7. `apps/web/src/lib/novel-story-bible-structure-editor.ts`
8. `apps/web/app/works/[id]/story-bible/page.tsx`
9. `apps/web/test/novel-story-bible-structure-editor.test.ts`

代码基线：`8579bf6`（H-B-A REV-01 新增表单离页保护）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `8579bf6`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只实现当前版本编辑态的同级前移 / 后移。改父、拖拽、历史版本结构编辑和
浏览器 E2E 不在本卡。

## 页面范围

在编辑态每个节点旁提供：

```text
上移
下移
```

同一 parentKey 的节点为兄弟组：

- 上移 / 下移只影响兄弟组 ordinal；
- 首节点上移、末节点下移为无操作；
- 边界时对应按钮禁用；
- 数组顺序与所有 parentKey 不变；
- metadata Map 不变（nodeKey 集合不变）；
- 成功操作立即使草稿 dirty；
- 保存仍提交完整 `expectedCurrentVersion + 7 字段 nodes`；
- handler 复用 `savingRef.current` 与
  `canRunStoryBibleEditorAction('draft-change')`；
- 保存按钮继续只消费
  `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)`；
- 不使用 drag / drop，不新增 API / service / DB / migration。

## 纯策略

在 `novel-story-bible-structure-editor.ts` 或 G helper 上增加可测试的同级移动
适配器，例如：

```text
canMoveStoryBibleNodeInDirection(draft, nodeKey, direction)
moveStoryBibleNodeWithDirection(draft, nodeKey, direction)
```

要求：

- 仅使用 G 的 `moveStoryBibleStructureNode`，不复制 sibling 排序规则；
- 边界返回 `ok=true` 且原草稿引用；
- 成功返回 G 的新草稿；
- nodeKey 不存在返回稳定 `NODE_NOT_FOUND`；
- metadata Map 不参与移动，页面保留原 Map 引用；
- 不改变 title / body / type / parent / metadata。

页面错误只显示固定文案，不回显节点正文。

## 测试

在原 48 条基础上新增至少 8 条：

1. 中间节点上移；
2. 中间节点下移；
3. 首节点上移无操作；
4. 末节点下移无操作；
5. 不同 parent 组互不影响；
6. 移动后 dirty；
7. nodeKey 不存在返回固定错误；
8. 移动不改变 metadata Map / parentKey / 其它字段；
9. 原型同名 nodeKey 的移动安全。

## 灵敏度

至少两项：

1. 让边界移动错误跨越兄弟组 → 对应边界用例失败；
2. 页面忽略保存锁或未接 G move → 页面代码复审 / 移动用例失败。

恢复后全绿。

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

- 结构编辑器测试从 **48** 起，web 从 **807** 起、全量从 **1993** 起，
  不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 新增 / 删除、表单 leave-dirty、Map 与 submit gate 不回归；
- 不使用 `dangerouslySetInnerHTML`。

## 文档

更新：

- `docs/04`：同级移动、边界和 dirty 验收；
- `docs/08`：H-B-B-A 与 G / F 接线；
- `docs/09`：能力、数字、风险、下一步；
- `docs/07`：H-B-B-A 状态与 H-B-B-B 边界。

## 不做

- 改父；
- 拖拽；
- 历史版本结构编辑；
- 浏览器结构编辑 E2E；
- API / service / DB / migration；
- 版本 diff、撤销 / 恢复、自动 revision；
- Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 同级移动 helper、边界按钮、保存锁接线；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
