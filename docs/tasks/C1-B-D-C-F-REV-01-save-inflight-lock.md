# Trae 任务卡：C1-B-D-C-F-REV-01 保存中编辑锁

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-F-story-bible-text-editor.md`
5. `apps/web/src/lib/novel-story-bible-editor.ts`
6. `apps/web/app/works/[id]/story-bible/page.tsx`
7. `apps/web/test/novel-story-bible-editor.test.ts`

代码基线：`b888dd2`（C1-B-D-C-F 首次实现）。执行方：Trae。工作区除 `.tmp/`
外必须干净；未得到用户明确要求，不推送远端。

本卡只修复保存请求在途时的并发输入 / 上下文切换；无 migration，不做结构编辑或 E2E。

## 复审失败证据

- 14 条纯策略用例与 web typecheck 通过，编辑器 helper 本身成立；
- 保存开始时只禁用“保存 / 取消”两个按钮；
- 保存请求在途期间：
  - title input 与 body textarea 仍可编辑；
  - 版本选择器仍可切换历史 / 当前版本；
  - 刷新按钮仍可触发 manifest 重载；
  - 返回 / 退出入口仍可离开；
- 若旧保存请求成功，`resetEditing()` + `loadManifest()` 会退出编辑并清草稿；
  请求期间新输入的内容没有提示就被丢弃；
- 若切换版本 / 刷新，旧的 backend 写仍可能成功，但 UI 已进入新上下文，
  用户难判断最终版本状态。

## 修复

### 1. 单一编辑锁 helper

在编辑策略中增加可测试 helper，例如：

```text
isStoryBibleEditorLocked(saving)
canMutateStoryBibleDraft(saving)
canChangeStoryBibleViewContext(saving)
```

语义统一：`saving === true` 时全部返回禁止；不按控件类型复制多套判断。

页面设置：

```text
const editLocked = isStoryBibleEditorLocked(saving);
```

### 2. 控件层冻结

保存中必须禁用：

- title input / body textarea；
- 版本 `<select>`；
- 刷新按钮；
- 退出登录按钮；
- 返回作品链接（`aria-disabled` + click preventDefault，或等价可控实现）；
- 编辑 / 保存 / 取消按钮继续禁用。

“保存中…”状态必须是页面唯一可预期动作，避免并发输入与上下文切换。

### 3. Handler 同步守卫

即使控件被绕过，以下 handler 在 `savingRef.current` 为 true 时必须直接返回：

```text
handleDraftChange
handleStartEdit
handleSave
handleCancelEdit
handleSelectVersion
handleRefresh
```

回到 Work / logout 的点击处理也必须检查同一锁；不得只依赖 `disabled` 属性。

### 4. 成功提交快照

- 发出保存前保留 submitted draft 快照；
- 成功响应只在该 request seq / edit session 仍有效时应用；
- 在编辑锁保证下，成功后清理由本次请求提交的 draft；
- 若未来允许请求期间产生新输入，必须比较 draft 版本并保留新草稿，不得静默丢弃；
- 当前卡采用“全锁”，不实现并行编辑。

## 测试

保留原 14 条，新增 4–6 条：

1. `saving=false` 时编辑锁关闭；
2. `saving=true` 时 draft mutation 禁止；
3. `saving=true` 时 view context change 禁止；
4. `saving=true` 时 start / save / cancel / select / refresh 使用同一锁；
5. 旧 save seq / edit session 仍判定 stale；
6. 保存成功只清理提交会话，不改变历史版本节点（helper / code review）。

页面代码复审必须确认所有输入、版本选择、刷新、返回、退出入口均绑定
`editLocked`，且 handlers 有同步守卫。

## 灵敏度

1. 编辑锁 helper 恒返回 false → 锁相关测试与页面 branch 用例失败；
2. 仅依赖 disabled 属性、移除 handler 守卫 → code review / helper 接入检查失败；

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
- web 从 **727** 起，全量从 **1913** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 至少两项灵敏度；
- 保存中控件 / handler 锁的证据完整。

## 状态修订

- `C1-B-D-C-F` 为“首次复审不通过，REV-01 待修复”；
- 当前下一步为 `C1-B-D-C-F-REV-01`；
- 结构编辑 / 浏览器 E2E 暂缓；
- 记录风险 81 与 D-077。

## 不做

- 结构编辑、metadata 编辑；
- diff / 撤销 / 恢复 / 自动 revision；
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
- 编辑锁 helper、所有控件与 handler 守卫、保存快照；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
