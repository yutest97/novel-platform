# Trae 任务卡：C1-B-D-C-E-REV-01 刷新与版本列表 loading 状态

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-E-story-bible-readonly-ui.md`
5. `apps/web/app/works/[id]/story-bible/page.tsx`
6. `apps/web/src/lib/novel-story-bible-view.ts`
7. `apps/web/test/novel-story-bible-view.test.ts`

代码基线：`a2c69a8`（C1-B-D-C-E 首次实现）。执行方：Trae。工作区除 `.tmp/`
外必须干净；未得到用户明确要求，不推送远端。

本卡只修复只读页面的刷新 / 版本列表 loading 状态；无 migration，不做编辑或 E2E。

## 复审失败证据

1. `loadManifest()` 刷新时会 abort versions / selected manifest / nodes 三个
   下游请求并递增序号，但没有同步把 `versionsLoading /
   selectedManifestLoading / nodesLoading` 置 false；
2. 旧下游请求的 `finally` 因 stale 被跳过；如果刷新后的 manifest 请求失败，
   页面会永久停留在“正在读取版本/节点”；
3. 版本列表加载期间 `storyBibleVersionsState(0, false)` 返回 `empty`；
   页面同时显示“正在读取版本列表”与“暂无历史版本”；
4. 现有 14 条测试只覆盖 stale / 404 helper，未覆盖 loading 状态机。

## 修复要求

### 1. 下游失效 helper

在纯展示策略中增加一个可测试 helper，例如：

```text
invalidateStoryBibleDownstreamRequests(state)
→ {
    versionsLoading: false,
    selectedManifestLoading: false,
    nodesLoading: false,
    versionsFailed: false,
    selectedManifestError: '',
    nodesError: ''
  }
```

页面在 `loadManifest()` 开始、abort / 递增三个下游序号后立即使用这些状态；
随后新的 `loadVersions()` / `loadNodes()` 再分别置 loading true。

要求：

- 不把“已 abort”误显示成失败；
- 不清除已展示的旧 manifest / nodes 数据，除非 404 分支明确清空；
- manifest 请求失败时三处 loading 仍为 false，可显示失败与重试；
- 不改变四路 seq / AbortController 语义。

### 2. 版本列表状态包含 loading

将：

```text
StoryBibleVersionsState = 'loading' | 'ready' | 'empty' | 'unavailable'
```

状态函数至少接收 `(count, failed, loading)`，优先级：

```text
loading → unavailable → empty → ready
```

页面只消费这一个状态：

- loading：只显示“正在读取版本列表…”；
- unavailable：显示局部失败 + 重试；
- empty：显示“暂无历史版本”；
- ready：显示版本数量。

不得同时显示 loading 与 empty。

## 测试

保留原 14 条，新增 4–6 条：

1. downstream invalidation 将三个 loading 全部置 false 并清空局部失败；
2. manifest 刷新失败后的纯状态为 loading false；
3. versions state：loading 优先于 empty；
4. count 0 / failed false / loading false → empty；
5. unavailable 优先于 empty；
6. ready 仅在非 loading、非 failed、count > 0 时成立。

如果页面继续直接拼接多个 `<p>`，至少通过 helper + code review 保证 loading 与
empty 不并列渲染。

## 灵敏度

1. downstream invalidation 保持原 loading true → 第 1 / 2 条失败；
2. versions state 去掉 loading 参数 → loading 与 empty 冲突用例失败；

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
- web 从 **702** 起，全量从 **1888** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 刷新失败零永久 spinner 的状态用例真实通过。

## 状态修订

- `C1-B-D-C-E` 为“首次复审不通过，REV-01 待修复”；
- 当前下一步为 `C1-B-D-C-E-REV-01`；
- 编辑 UI / 浏览器 E2E 暂缓；
- 记录风险 78 与 D-074。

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
- downstream loading 失效、版本列表状态机与测试；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
