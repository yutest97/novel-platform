# Trae 任务卡：C1-B-D-C-F Story Bible 当前版本文本编辑

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/08-workflow-and-agents.md` 第 36.27.4 / 36.27.5 节
5. `apps/web/app/works/[id]/story-bible/page.tsx`
6. `apps/web/src/lib/novel-story-bible-view.ts`
7. `apps/web/test/novel-story-bible-view.test.ts`
8. `apps/web/src/lib/api.ts` 的 `saveStoryBibleRevision`

代码基线：`5f86e8c`（C1-B-D-C-E-REV-02 本地复审通过）。执行方：Trae。
工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡只给 Story Bible **当前版本的既有节点**编辑 `title / body` 并保存；
预计 editor helper + 页面编辑区 + 1–2 个纯单测文件。无 migration、无 E2E。

## 可编辑边界

仅当：

- 当前 `selectedVersion === manifest.currentVersion`；
- 当前版本 manifest / nodes 已成功加载；
- 当前没有保存请求在途；

允许进入编辑态；历史版本严格只读。

节点字段策略：

```text
可编辑：title、body
原样保留：nodeType、nodeKey、parentKey、ordinal、metadata
```

不得提供新增、删除、改 nodeType、改 key、改 parent、重排、metadata 编辑、
diff、撤销 / 恢复或自动 revision。

## 草稿策略

新增纯 helper，例如：

```text
buildStoryBibleTextDraft(nodes)
updateStoryBibleTextDraftNode(draft, nodeId, { title?, body? })
isStoryBibleDraftDirty(draft, currentNodes)
buildStoryBibleRevisionRequest(manifest.currentVersion, draft)
canEditStoryBibleCurrentVersion(selectedVersion, currentVersion)
```

要求：

- 草稿是完整节点集，保持服务端顺序与所有不可编辑字段；
- 编辑 title / body 使用不可变更新，不修改响应对象；
- title trim 非空 1..200；body trim 非空 1..20,000；
- dirty 比较至少包含 title/body；字段顺序不影响；
- request 只包含 `{ expectedCurrentVersion, nodes }`，node 只含 7 字段；
- 取消编辑：无 dirty 直接退出；有 dirty 必须二次确认；
- 切换历史版本 / 刷新 / 404 时退出编辑并清 draft；
- dirty 页面绑定 `beforeunload` 提示；不写 localStorage / URL / 日志。

## 保存

使用既有 `saveStoryBibleRevision`：

- 保存按钮仅 dirty 时可用；
- in-flight 去重，双击只发一个请求；
- 201 或 200 → 退出编辑并重读当前 manifest + nodes；
- 400 `VALIDATION_FAILED`：保留 draft，显示固定错误与字段提示；
- 409 `NOVEL_STORY_BIBLE_CONFLICT`：保留 draft，显示“内容已被其他操作更新”，
  提供显式“载入最新版本”操作；载入前二次确认丢弃草稿；
- 404 / 网络 / 其他失败：保留 draft 与当前页面状态；
- 不自动覆盖、不自动重试、不自动丢弃 draft。

## 页面交互

- 当前版本卡增加“编辑文本 / 保存 / 取消编辑”；
- 编辑态中每个 node 的 title / body 使用 input / textarea；
- 其他字段继续只读展示；
- 正文与错误均纯文本，不使用 `dangerouslySetInnerHTML`；
- 保存状态与页面现有的 manifest / selected / nodes 请求序号隔离：
  旧保存响应不得覆盖已切换 Work / 版本或已开始的新编辑会话；
- 成功后刷新由现有四路序号控制，不重复引入第五套轮询。

## 测试

新增 10–14 条纯单测，至少覆盖：

1. 当前版本可编辑，历史版本不可编辑；
2. 构建 draft 保留完整 7 字段与服务端顺序；
3. title / body 更新为不可变且不修改其它字段；
4. title / body 空值 / 超长拒绝；
5. title / body 修改后 dirty；无修改不 dirty；
6. 节点顺序变化不参与 dirty；
7. request expectedCurrentVersion = 当前版本；
8. request 只发完整节点集 7 字段，不带 nodeId / storyBibleId / sources；
9. 409 状态策略保留 draft，并要求显式 reload；
10. 取消 dirty 需确认；
11. 历史版本 / 刷新 / 404 清编辑态；
12. 旧保存响应不得应用到新编辑会话。

目标 10–14 条断言型测试，不新增 jsdom 基础设施。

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

- 无 migration；空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- web 从 **713** 起，全量从 **1899** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；本卡不新增 E2E；
- 至少两项灵敏度：
  1. 允许历史版本进入编辑 → 只读策略用例失败；
  2. request 多带 nodeId / metadata 丢失或 expected version 失效 →
     请求体 / dirty 用例失败；
- 恢复后相关测试和全量检查重新全绿。

## 文档

更新：

- `docs/04`：新增文本编辑 / dirty / 保存 / 409 验收；
- `docs/08`：编辑边界、草稿、保存冲突；
- `docs/09`：能力、测试数、风险、下一步；
- `docs/07`：C1-B-D-C-F 状态与结构编辑 / E2E 边界。

## 不做

- 新增 / 删除 / 重排 / 改 parent / 改 nodeType / 改 key / metadata 编辑；
- revision diff / 撤销 / 恢复 / 自动 revision；
- 浏览器 E2E（后续独立卡）；
- API / service / DB 改动；
- Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 新 migration / 表 / 列 / 触发器；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 编辑态门禁、draft / dirty、保存与冲突策略；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
