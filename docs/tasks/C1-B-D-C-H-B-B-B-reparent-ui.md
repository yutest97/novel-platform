# Trae 任务卡：C1-B-D-C-H-B-B-B 改父 UI

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-H-B-B-A-sibling-move-ui.md`
5. `apps/web/src/lib/novel-story-bible-structure.ts`
6. `apps/web/src/lib/novel-story-bible-structure-editor.ts`
7. `apps/web/app/works/[id]/story-bible/page.tsx`
8. `apps/web/test/novel-story-bible-structure-editor.test.ts`

代码基线：`3dbffa8`（H-B-B-A 同级前移 / 后移）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `3dbffa8`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只实现当前版本编辑态的改父（reparent）。拖拽、历史版本结构编辑和浏览器
E2E 不在本卡。

## 页面范围

编辑态每个节点增加“父节点”选择器：

```text
（根节点）
当前草稿中的节点
```

- 选择新父后调用 G 的 `reparentStoryBibleStructureNode`；
- 当前父节点相同的选择为无操作；
- 禁止挂到自身；
- 禁止挂到自己的后代或形成环；
- 新父组末尾追加，原父组与新父组 ordinal 由 G 规范化；
- 数组顺序、title / body / type / metadata Map 不变；
- G 拒绝时保留原草稿并显示固定文案；
- 成功立即 dirty；
- handler 复用 `savingRef.current` 与
  `canRunStoryBibleEditorAction('draft-change')`；
- 保存按钮继续只消费
  `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)`。

不得引入拖拽或拖放依赖。

## 纯策略

在 `novel-story-bible-structure-editor.ts` 增加薄适配器，例如：

```text
reparentStoryBibleNode(draft, nodeKey, parentKey)
```

要求：

- 只调用 G 的 reparent，不复制环 / 后代 / ordinal 规则；
- 成功返回 G 的新草稿；
- 同父无操作返回原草稿；
- 失败返回原草稿与固定 `PARENT_KEY` / `PARENT_IS_SELF` /
  `PARENT_WOULD_CYCLE` 文案；
- 不修改 metadata Map。

页面可以在生成父节点选项时做轻度展示过滤，但最终合法性必须由 G 判断。
过滤不得吞掉错误，也不能只依赖禁用属性。

## 测试

在原 57 条基础上新增至少 10 条：

1. 改到新父成功；
2. 改到根成功；
3. 同父无操作返回原引用；
4. 自身父拒绝；
5. 后代父拒绝；
6. 既有环拒绝；
7. 不存在父拒绝；
8. 原组 / 新组 ordinal 正确且其它组不变；
9. metadata Map 与其它字段不变；
10. 改父成功 dirty；
11. 原型同名 nodeKey 的改父安全。

## 灵敏度

至少两项：

1. helper 绕过 G 的自身 / 后代 / 环判断 → 对应用例失败；
2. 页面忽略保存锁或错误未阻止 → 页面代码复审失败。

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

- 结构编辑器测试从 **57** 起，web 从 **816** 起、全量从 **2002** 起，
  不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 同级移动、新增 / 删除、表单 leave-dirty、Map 与 submit gate 不回归；
- 不使用 `dangerouslySetInnerHTML`。

## 文档

更新：

- `docs/04`：改父、环 / 后代、ordinal 与 dirty 验收；
- `docs/08`：H-B-B-B 与 G / F 接线；
- `docs/09`：能力、数字、风险、下一步；
- `docs/07`：H-B-B-B 状态与拖拽 / E2E 边界。

## 不做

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
- reparent helper、父节点选择器、边界与保存锁接线；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
