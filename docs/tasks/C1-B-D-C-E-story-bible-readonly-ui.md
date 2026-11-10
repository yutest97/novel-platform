# Trae 任务卡：C1-B-D-C-E Story Bible 只读 UI

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/08-workflow-and-agents.md` 第 36.27.4 节
5. `apps/web/src/lib/api.ts` Story Bible client
6. `apps/web/app/works/[id]/page.tsx`
7. `apps/web/app/novel-runs/[runId]/page.tsx` 的请求隔离模式

代码基线：`cadac5e`（C1-B-D-C-D-REV-01 本地复审通过）。执行方：Trae。
工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡只做 Work 级 Story Bible **只读查看**；预计 1 个页面、1 个纯展示策略文件、
1–2 个测试文件和 Work 入口链接。不做编辑 / 保存 / 撤销 / 浏览器 E2E。

## 入口与页面

新增：

```text
/works/:workId/story-bible
```

并在 Work 页提供明确入口。页面只使用：

```text
fetchStoryBible
fetchStoryBibleVersions
fetchStoryBibleVersion
fetchStoryBibleNodes
```

不得直接 `fetch` Story Bible API，不得消费 `unknown` JSON。

## 只读展示

- 标题显示 Work 入口与 `Story Bible · 版本 vN`；
- 显示 currentVersion、updatedAt、sourceDigest 前缀 / 完整值选择；
- 七类 source 只显示 artifactId 短标识 + revisionNo，不展示上游内容；
- 版本选择器来自 manifest 列表，按服务端严格降序；当前版本明确标记；
- 切换版本后读取对应 version manifest 与 nodes；
- 节点按服务端稳定顺序展示，至少呈现：

```text
nodeType 中文标签
nodeKey
parentKey
ordinal
title
body
metadata（只读、格式化纯文本 / 简单 JSON 展示）
createdAt
```

- body / metadata 使用 React 文本节点 + `pre-wrap`，禁止
  `dangerouslySetInnerHTML`；
- 页面明确声明“当前为只读查看；编辑与保存将在后续卡开放”；
- 不提供输入框、保存按钮、自动 revision、恢复、撤销或改写入口。

## 状态与请求隔离

- 404 `NOVEL_STORY_BIBLE_NOT_FOUND` 显示固定信息态“该作品尚未生成故事设定集”，
  提供返回 Work；不当作 500；
- 401 / 403 沿用全局会话处理；
- versions / selected manifest / selected nodes 各自独立单调序号 +
  AbortController；
- 快速切换版本时，旧 manifest / nodes 响应不得覆盖新选择；
- 版本列表失败：当前版本仍可展示，局部显示历史不可用；
- 节点失败：保留版本摘要并局部重试；
- 页面无轮询；提供手动刷新入口即可；
- 错误只显示稳定文案，不回显服务器原文 / body。

## 纯展示策略

新增 `apps/web/src/lib/novel-story-bible-view.ts`，只负责：

- nodeType 中文标签与排序组；
- source 短标识 / revision 文案；
- selected version / current version 文案；
- 404 / 空列表 / stale 响应判定；
- parent 展示文案；
- 不访问浏览器 storage、不 fetch。

## 测试

新增 10–14 条纯单测，至少覆盖：

1. 16 类 nodeType 中文标签完整；
2. current / historical 版本文案与 source revision 文案；
3. selected version 与 current version 区分；
4. 404 信息态判定；
5. nodes 排序稳定且不改写 server 顺序语义；
6. parent 缺失时固定“无父节点”，不抛错；
7. metadata 只读格式化不把对象渲染成 `[object Object]`；
8. 旧 selected response 身份判定为 stale；
9. versions 为空 / 失败时的局部状态策略；
10. 不允许编辑态 / 按钮策略（helper 返回 false）。

如页面逻辑可无 DOM 测试，抽 helper 测试，不新增 jsdom 基础设施。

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
- web 从 **688** 起，全量从 **1874** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；本卡不新增 E2E；
- 至少两项灵敏度：
  1. 去掉 selected version 的单调序号 / stale 判定 → 对应用例失败；
  2. 去掉 404 专门分支 → 404 信息态用例失败；
- 恢复后相关测试和全量检查重新全绿。

## 文档

更新：

- `docs/04`：新增只读 UI 验收；
- `docs/08`：页面入口、版本切换、请求隔离与只读边界；
- `docs/09`：能力、测试数、风险、下一步；
- `docs/07`：C1-B-D-C-E 状态与编辑 / E2E 边界。

## 不做

- 节点编辑、新增、删除、重排、保存 / revision POST；
- 版本恢复 / 撤销 / diff / 改判；
- 自动 revision / 自动采纳 / 后台重写；
- 浏览器 E2E（后续独立卡）；
- decision / Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 新 migration / 表 / 列 / 触发器；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 入口、只读展示、版本切换与请求隔离；
- 全量单测、六段 E2E 回归、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
