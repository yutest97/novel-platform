# Trae 任务卡：C1-B-D-C-H-B-A 新增与删除节点 UI

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-H-A-node-type-metadata-ui.md`
5. `docs/tasks/C1-B-D-C-H-A-REV-01-metadata-dirty-and-key-safety.md`
6. `docs/tasks/C1-B-D-C-H-A-REV-02-save-button-gate.md`
7. `apps/web/src/lib/novel-story-bible-structure.ts`
8. `apps/web/src/lib/novel-story-bible-structure-editor.ts`
9. `apps/web/app/works/[id]/story-bible/page.tsx`
10. `apps/web/test/novel-story-bible-structure-editor.test.ts`

代码基线：`689fe6a`（H-A REV-02 保存门禁）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `689fe6a`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只实现当前版本编辑态的新增节点和无子节点删除。移动、同级重排、改父、
拖拽、历史版本结构编辑和浏览器 E2E 不在本卡。

## 页面范围

### 新增节点

在编辑态显示新增节点表单，字段：nodeType、nodeKey、parentKey、title、body。
metadata 新建为 `{}`，创建后继续使用 H-A 的 metadata 编辑器。

- 新节点追加到目标父组末尾；
- sibling ordinal 由页面 helper 计算：该父组现有最大 ordinal + 1；
- 计算值必须仍在 0..1,000,000；超限固定报错，不提交；
- key trim 后必须 1..120 且草稿内唯一；
- parent 可为根（`null`）或当前草稿已有节点；
- title / body 必须满足现有 canonical 1..200 / 1..20,000；
- 成功后清空表单、更新草稿与 metadata Map，并立即 dirty；
- 失败保留表单，显示固定错误，不回显正文或 metadata。

### 删除节点

每个节点显示删除入口；仅当前版本编辑态可用，保存锁仍按 F-REV-01 生效。

- 有子节点时禁止删除，显示固定“请先处理子节点”提示；
- 草稿只剩一个节点时禁止删除，显示固定“至少保留一个节点”提示；
- 成功删除叶节点后同步删除 metadata Map 中的该 nodeKey；
- 删除失败返回原草稿与 Map，不改变输入；
- 删除不自动改动其它兄弟 ordinal；本卡不做重排。

## 纯策略

在 `novel-story-bible-structure-editor.ts` 或独立小 helper 中新增：

1. `nextStoryBibleSiblingOrdinal(draft, parentKey)`：只读取同一 parent 组，
   返回最大 ordinal + 1；超过上限返回固定错误；不依赖数组偶然顺序。
2. `createStoryBibleNodeInput(...)`：生成完整 7 字段，metadata 固定 `{}`，
   仍交给 G 的 `addStoryBibleStructureNode` 做最终校验。
3. `deleteStoryBibleStructureNodeWithMeta` 或等价纯操作：至少保留一个节点，
   调 G 删除叶节点，返回新 metadata Map 并移除被删 key；失败保留原引用。

页面和 helper 都不得复制 G 的树 / metadata / key / ordinal 安全规则；
只允许在 G 之前做 UI 表单预检查和固定文案映射。

## 保存与隔离

- 新增 / 删除 handler 复用 `savingRef.current` 与
  `canRunStoryBibleEditorAction('draft-change')`；
- 保存按钮继续只消费
  `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)`；
- 新增表单、删除按钮、标题 / body / nodeType / metadata 都受同一保存锁；
- 保存仍提交完整 `expectedCurrentVersion + 7 字段 nodes`；
- 不把 node body、metadata 或 nodeKey 写入 URL / localStorage / 日志；
- 新节点 nodeKey 为任何合法字符串，metadata Map 继续原型安全。

## 测试

在原 27 条基础上新增至少 12 条：

1. 根组最大 ordinal + 1；
2. 子组最大 ordinal + 1，不影响其它组；
3. 空组追加 0；
4. ordinal 上限拒绝；
5. 新节点默认 metadata `{}`、父 / 类型 / 标题 / body 原样；
6. 新增成功 dirty；
7. 新增成功 metadata Map 有 key；
8. 重复 key / 悬空 parent / 非法文本由 G 拒绝，草稿不变；
9. 有子节点删除拒绝且 Map 不变；
10. 删除唯一节点拒绝；
11. 删除叶节点后 key / metadata Map 同步移除且仍可校验；
12. 原型同名 nodeKey 的新增 / 删除 / Map 同步安全；
13. 新增 / 删除错误固定且不回显原文。

## 灵敏度

至少两项：

1. 删除最后节点门禁 → 对应用例失败；
2. 删除失败仍移除 Map entry，或新节点未加入 Map → 对应用例失败。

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

- 结构编辑器测试从 **27** 起，web 从 **786** 起、全量从 **1972** 起，
  不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 新增 / 删除、H-A metadata 编辑与 REV-02 保存门禁同时成立；
- 不使用 `dangerouslySetInnerHTML`。

## 文档

更新：

- `docs/04`：新增 / 删除表单、ordinal、最后节点与 Map 同步验收；
- `docs/08`：H-B-A 与 G / F 接线边界；
- `docs/09`：能力、数字、风险、下一步；
- `docs/07`：H-B-A 状态与 H-B-B 边界。

## 不做

- 同级前移 / 后移 / 拖拽；
- 改父；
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
- ordinal / 新增 / 删除 / metadata Map 同步；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
