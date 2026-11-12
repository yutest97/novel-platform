# Trae 任务卡：C1-B-D-C-H-B-B-C-A 同级拖拽重排

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-B-D-C-H-B-B-B-reparent-ui.md`
5. 读取 `apps/web/src/lib/novel-story-bible-structure.ts`
6. 读取 `apps/web/src/lib/novel-story-bible-structure-editor.ts`
7. 读取 `apps/web/app/works/[id]/story-bible/page.tsx`
8. 读取 `apps/web/test/novel-story-bible-structure-editor.test.ts`

代码基线：`cb7ca9d`（H-B-B-B 改父 UI）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `cb7ca9d`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只实现同一 parentKey 兄弟组内的拖拽重排。跨父拖拽、触摸手势、
浏览器结构编辑 E2E 不在本卡；已有上移 / 下移和父节点选择继续保留。

## 页面范围

- 编辑态每个节点显示拖拽把手；
- native drag 只允许在同一 parentKey 组内放下；
- 从源位置拖到目标位置后，顺序按目标位置变化；
- 跨父组拖放显示固定“只能在同级节点间拖拽”提示，不修改草稿；
- 首尾位置、无效源 / 目标不产生变更；
- 拖拽过程中和保存中不得产生并发移动；
- 成功立即 dirty；metadata Map、parentKey、title / body / type 不变；
- 保存按钮继续只消费
  `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)`；
- 不新增依赖，不使用 `dangerouslySetInnerHTML`，不写 URL / storage / 日志。

## 纯策略

新增可测试 helper：

```text
canDropStoryBibleNode(draft, sourceKey, targetKey)
moveStoryBibleNodeToSiblingIndex(draft, sourceKey, targetKey)
```

要求：

- 只使用 G 的 `moveStoryBibleStructureNode` 逐步改变兄弟组 ordinal；
- 不得自行重写 sibling 排序、环或 tree 规则；
- source / target 必须存在；
- source.parentKey 必须等于 target.parentKey；
- 同一节点拖到自身为无操作；
- 目标位置必须由 G 维护的 ordinal 顺序解释，不依赖数组相邻；
- 失败返回原草稿与固定错误码；
- 成功 metadata Map 不参与、保持原引用。

页面只消费 helper 的 `ok / errors`，不复制规则。

## 测试

在原 68 条基础上新增至少 10 条：

1. 中间节点拖到前面；
2. 中间节点拖到后面；
3. 拖到首 / 尾；
4. 同节点无操作；
5. 不同 parent 组拒绝；
6. source / target 不存在拒绝；
7. 拖拽后其它组 ordinal 不变；
8. parentKey / 文本 / 类型 / metadata Map 不变；
9. 拖拽成功 dirty；
10. 原型同名 nodeKey 安全；
11. 错误对象不含原文。

## 灵敏度

1. 去掉 parent 组一致检查 → 跨组用例失败；
2. 让 helper 直接按数组位置重排、绕过 G ordinal → 边界 / dirty 用例失败。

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

- 结构编辑器测试从 **68** 起，web 从 **827** 起、全量从 **2013** 起，
  不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 改父、上下移动、新增 / 删除、表单 leave-dirty、Map 与 submit gate 不回归；
- 不使用 `dangerouslySetInnerHTML`。

## 文档

更新：

- `docs/04`：同级拖拽、跨组拒绝与 dirty 验收；
- `docs/08`：H-B-B-C-A 与 G / F 接线；
- `docs/09`：能力、数字、风险、下一步；
- `docs/07`：H-B-B-C-A 状态与跨父拖拽 / E2E 边界。

## 不做

- 跨父拖拽；
- 触摸手势；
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
- drag / drop helper、页面接线与保存锁；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
