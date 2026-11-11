# Trae 任务卡：C1-B-D-C-H-B-A-REV-01 新增表单离页保护

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-H-B-A-add-delete-ui.md`
5. `apps/web/src/lib/novel-story-bible-structure-editor.ts`
6. `apps/web/test/novel-story-bible-structure-editor.test.ts`
7. `apps/web/app/works/[id]/story-bible/page.tsx`

代码基线：`afdcdd7`（H-B-A 首次实现）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `afdcdd7`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只补新增节点表单的取消 / 离页保护；不改变新增、删除、submit gate、
服务端规则或 H-B-B。

## 复审失败证据

`newNodeForm` 是独立的作者输入状态：

```text
nodeType / nodeKey / parentKey / title / body
```

填写但尚未点击“新增节点”时，草稿没有变化：

```text
draftDirty = false
```

页面取消确认和 `beforeunload` 只消费 `draftDirty`，因此：

- 点击“取消编辑”不会确认；
- 关闭 / 离开页面不会触发浏览器提示；
- `resetEditing` 会直接清空表单。

这与 F / H-A 已建立的未保存输入保护不一致，会导致新增表单内容无提示丢失。

## 修复

新增纯 helper：

```text
isStoryBibleNewNodeFormDirty(form)
```

以固定空白表单为基线，任一字段变化即 true：

```text
nodeType: 'concept'
nodeKey: ''
parentKey: null
title: ''
body: ''
```

要求：

- 空 baseline → false；
- nodeType / nodeKey / parentKey / title / body 任一变化 → true；
- 输入后恢复完全相同的 baseline → false；
- 纯空白 nodeKey / title / body 仍算作者输入，必须 dirty；
- helper 不 fetch、不碰 DOM、不回显文本。

页面分别计算：

```text
draftDirty      = 草稿 semantic dirty 或 metadata 错误
newNodeFormDirty = 新增表单未提交输入
leaveDirty       = draftDirty || newNodeFormDirty
```

- 取消确认使用 `leaveDirty`；
- `beforeunload` 使用 `leaveDirty`；
- 保存按钮继续只使用
  `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)`；
- 只有新增表单内容时不得开启保存按钮，避免保存未加入草稿的表单；
- 新增成功后表单复位，草稿 dirty 继续提供保护；
- resetEditing 仍清空表单，但必须先经过新确认门禁。

## 测试

在原 41 条基础上新增至少 5 条：

1. baseline 表单不 dirty；
2. 五个字段逐项变化均 dirty；
3. 改值后恢复 baseline 不 dirty；
4. 纯空白输入仍 dirty；
5. 新增表单 dirty 但草稿 clean 时 leaveDirty=true，submit gate 仍 false；
6. 既有草稿 dirty 时 leaveDirty=true；
7. 两者均 clean 时 leaveDirty=false。

页面代码复审必须确认取消确认与 `beforeunload` 使用 `leaveDirty`，保存按钮不消费
`newNodeFormDirty`。

## 灵敏度

至少两项：

1. helper 恒 false → 表单字段 dirty 用例失败；
2. 取消 / beforeunload 恢复只看 `draftDirty` → 页面代码复审失败。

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

- 结构编辑器测试从 **41** 起，web 从 **800** 起、全量从 **1986** 起，
  不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 新增 / 删除、Map、保存锁与 submit gate 均不回归；
- 不使用 `dangerouslySetInnerHTML`。

## 文档

更新：

- `docs/04`：新增表单 leave-dirty 与 submit gate 分离；
- `docs/08`：新增表单取消 / 离页契约；
- `docs/09`：复审失败原因、风险关闭 / 下一步；
- `docs/07`：REV-01 状态。

## 不做

- 同级移动 / 改父 / 拖拽；
- 浏览器结构编辑 E2E；
- 历史版本结构编辑；
- API / service / DB / migration；
- 保存请求或服务端契约；
- Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- new-form dirty helper、leaveDirty 页面接线；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
