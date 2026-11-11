# Trae 任务卡：C1-B-D-C-E-REV-02 下游不可用态渲染

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-E-REV-01-refresh-loading-state.md`
5. `apps/web/app/works/[id]/story-bible/page.tsx`
6. `apps/web/src/lib/novel-story-bible-view.ts`
7. `apps/web/test/novel-story-bible-view.test.ts`

代码基线：`fcbc186`（C1-B-D-C-E-REV-01）。执行方：Trae。工作区除 `.tmp/`
外必须干净；未得到用户明确要求，不推送远端。

本卡只修复页面“取消 / 失败被渲染成 loading 或合法空数据”的展示状态；
无 migration，不做编辑或 E2E。

## 复审失败证据

- REV-01 已让三路 loading state 归零，19 条 helper 用例通过；
- 但页面仍直接使用：

```text
activeVersion === null → 正在读取版本信息 / 来源
!nodesLoading && nodes.length === 0 → 该版本没有节点
```

- 当历史版本请求已启动，随后刷新 manifest 并 abort 下游：
  - selectedVersion 仍是历史版本；
  - selectedManifest 被清空；
  - selectedManifestLoading 已为 false；
  - manifest 刷新失败后 activeVersion 仍为 null；
  - 页面继续显示“正在读取版本信息/来源”；
- 历史 nodes 请求已启动并清空 nodes，随后被刷新 abort；刷新失败后 nodes 仍为
  []，页面显示“该版本没有节点”，把 unavailable 误报成合法空节点集；
- 客户端 parser 已规定 nodes 恒为 1..1000，因此 0 节点不可能是合法 ready 数据。

## 修复

### 1. 版本详情展示状态

新增纯 helper：

```text
type StoryBibleContentState = 'loading' | 'ready' | 'unavailable'

storyBibleVersionDetailState(
  hasVersion,
  loading,
  hasError
): StoryBibleContentState
```

优先级：

```text
loading → ready → unavailable
```

页面来源摘要与来源列表：

- loading：显示“正在读取版本信息…”；
- ready：显示 digest / sources；
- unavailable：显示固定“版本信息暂不可用”；
- 若 selectedVersion 非空，提供“重试读取版本”；
- 不得继续用 activeVersion === null 直接推断 loading。

### 2. 节点展示状态

新增纯 helper：

```text
storyBibleNodesDisplayState(
  loading,
  hasError,
  count
): StoryBibleContentState
```

优先级：

```text
loading → (hasError || count === 0) ? unavailable : ready
```

- loading：显示“正在读取节点…”；
- ready：渲染 nodes；
- unavailable：显示固定“节点暂不可用”，并提供当前 selectedVersion 的重试；
- 删除“该版本没有节点”文案：客户端契约下 0 节点不是合法 ready 空态；
- 已有 nodes 数据且新请求失败时，可继续保留旧数据，但必须同时显示局部错误，
  不能伪装成新版本成功内容。

## 测试

保留原 19 条，新增 5–7 条：

1. version detail：loading / ready / unavailable 三态；
2. selected version 已取消、loading=false、activeVersion=null →
   unavailable，不是 loading；
3. nodes：loading 优先；
4. nodes：error / count0 → unavailable；
5. nodes：count>0 且无 loading / error → ready；
6. 0 节点永远不会得到 ready / empty 成功态；
7. 页面使用的 helper 名称与分支可由 code review 验证；不为复杂 props 复制第二套
   状态判定。

## 灵敏度

1. version detail helper 在 loading=false 且 version=null 时返回 loading
   → 对应用例失败；
2. nodes helper 把 count0 判 ready → 对应用例失败；

恢复后相关测试与全量检查重新全绿。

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
- web 从 **707** 起，全量从 **1893** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 新增 unavailable 状态用例真实通过。

## 状态修订

- `C1-B-D-C-E` 为“REV-01 复审不通过，REV-02 待修复”；
- 当前下一步为 `C1-B-D-C-E-REV-02`；
- 编辑 UI / 浏览器 E2E 暂缓；
- 记录风险 79 与 D-075。

## 不做

- 编辑 / 保存 / revision POST；
- 版本 diff / 撤销 / 恢复；
- 浏览器 E2E；
- API / service / DB 改动；
- Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 新 migration / 表 / 列 / 触发器；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- version detail / nodes 三态 helper 与页面分支；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
