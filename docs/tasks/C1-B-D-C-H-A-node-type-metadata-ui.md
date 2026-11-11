# Trae 任务卡：C1-B-D-C-H-A nodeType 与 metadata 编辑 UI

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-F-story-bible-text-editor.md`
5. `docs/tasks/C1-B-D-C-F-REV-01-save-inflight-lock.md`
6. `docs/tasks/C1-B-D-C-G-structure-draft-core.md`
7. `apps/web/src/lib/novel-story-bible-editor.ts`
8. `apps/web/src/lib/novel-story-bible-structure.ts`
9. `apps/web/app/works/[id]/story-bible/page.tsx`
10. `apps/web/test/novel-story-bible-editor.test.ts`
11. `apps/web/test/novel-story-bible-structure.test.ts`

代码基线：`09d15db`（C1-B-D-C-G 结构编辑草稿模型）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后必须把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切换到本卡，
状态写为 `ready_for_review`，`baseCommit` 写 `09d15db`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只把 `nodeType` 与 `metadata` 编辑接入当前 Story Bible 文本编辑页。
不实现新增 / 删除 / 同级移动 / 改父节点；不新增 E2E、API、service、DB 或
migration。

## 页面范围

仅当前版本且 nodes ready 的编辑态显示：

- 每个节点的 `nodeType` 选择器；
- 每个节点的 metadata JSON 编辑器；
- 现有 title / body 编辑、dirty、取消确认、保存、400 / 409 / 404 与
  `beforeunload` 行为保持。

历史版本、不可用态和保存请求在途时严格只读。保存中的输入锁必须继续复用
F-REV-01 的 `savingRef`、`isStoryBibleEditorLocked` 和 handler 同步守卫，
不得为 nodeType / metadata 另造一套锁。

## 纯策略

新增小型 helper，例如
`apps/web/src/lib/novel-story-bible-structure-editor.ts`，不 fetch、不碰 DOM。
至少提供：

1. 16 类 nodeType 的稳定选项顺序与中文标签；
2. metadata object → pretty JSON 文本；
3. metadata 文本解析：
   - 只接受单个 JSON object；
   - 空文本必须明确拒绝，不静默当作 `{}`；
   - 数组 / null / 数字 / 字符串 / JSON 语法错误返回稳定错误；
   - 成功文本交给 G 的 `updateStoryBibleStructureNodeMetadata` 再校验；
4. 把 G 的结构化错误码映射为固定中文提示，不回显 title / body / metadata；
5. 生成页面所需的 nodeType / metadata 草稿更新，失败返回原草稿引用。

页面不得复制 G 的树、metadata 敏感键、4096 bytes 或主动内容规则。

## 草稿一致性

- 进入编辑时仍从 current nodes 构建完整 7 字段草稿；
- nodeType 通过 `changeStoryBibleStructureNodeType` 更新；
- metadata 文本先 parse，再通过 `updateStoryBibleStructureNodeMetadata` 更新；
- 页面最终 dirty 使用 `isStoryBibleStructureDraftDirty`，不能只比较
  title / body；
- metadata JSON 文本非法时保留作者输入并显示逐节点固定错误，禁止保存；
- 保存仍只提交 `expectedCurrentVersion + 完整 7 字段节点集`；
- 成功后沿用现有 manifest / nodes 重载；400 / 409 / 404 行为不变；
- 不写 URL、localStorage、日志或服务端响应原文。

## 测试

新增 14-20 条纯单测，至少覆盖：

1. 16 类 label / value 一一对应且顺序稳定；
2. `{}`、嵌套 object、array 值可格式化并 round-trip；
3. 空文本、语法错误、array、null、number、string 拒绝；
4. metadata 超 4096 bytes / 敏感键 / 主动内容经 G helper 拒绝；
5. nodeType 合法更新、越界拒绝；
6. 操作失败返回原草稿引用；
7. 结构或 metadata 改变 dirty；
8. 仅 JSON 文本空白变化但对象相同不 dirty；
9. 非法 metadata 文本阻止提交；
10. 错误映射固定且不回显原文。

## 灵敏度

至少两项，必须先复现失败再恢复：

1. 把空 metadata 文本静默当作 `{}` → 对应空文本用例失败；
2. 保存锁只覆盖 title / body、不覆盖 nodeType / metadata → 页面代码复审失败，
   或新增的锁定 helper 用例失败。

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

- web 从 **759** 起、全量从 **1945** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 不使用 `dangerouslySetInnerHTML`；
- 保存中所有新增输入与版本 / 刷新 / 返回 / 退出入口继续锁定。

## 文档

更新：

- `docs/04`：nodeType / metadata UI、非法 JSON、dirty 与保存锁验收；
- `docs/08`：页面只消费 G helper，错误映射不重复安全规则；
- `docs/09`：能力、数字、风险、下一步；
- `docs/07`：H-A 状态与后续 H-B 树结构 UI 边界。

## 不做

- 新增 / 删除节点；
- 同级移动 / 拖拽 / 改父；
- 历史版本结构编辑；
- 浏览器 E2E；
- API / service / DB / migration；
- 版本 diff、撤销 / 恢复、自动 revision；
- 正式 Entity / WorkSetting 写回；
- Coordinator / Runtime / ToolWorkflow；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- nodeType / metadata UI、纯策略与 G / F 接线；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
