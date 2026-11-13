# Trae 任务卡：C1-B-D-D-D-C Work 绑定初始化 UI

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-B-D-D-B-binding-projection-api.md`
5. 读取 `docs/tasks/C1-B-D-D-D-A-binding-read-api.md`
6. 读取 `docs/tasks/C1-B-D-D-D-B-binding-read-client.md`
7. 读取 `apps/web/app/novel-runs/[runId]/page.tsx`
8. 读取 `fetchWorks` / `initializeNovelRunWork` / `fetchNovelRunWorkBinding`

代码基线：`c4d1043`（D-D-D-B client）。复审文档提交可位于实现与基线之间，
不改变代码基线。执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确
要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`c4d1043`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只接现有 run 页的 Work 绑定状态、Work 选择与一次初始化；
不改 API、workflow 服务、DB / migration，不做新浏览器 E2E，不创建 Work，
不写 Entity / WorkSetting / Chapter / 正文。

## 页面行为

在 `/novel-runs/[runId]` 增加「绑定作品与故事圣经」区。

### run 未完成

- 不请求 binding / Work 列表；
- 显示固定等待文案，说明完整规划批准后才能绑定；
- 不显示 Work 选择器和初始化按钮。

### run 已完成

并行读取：

```text
fetchNovelRunWorkBinding(runId)
fetchWorks()
```

- binding 200：显示只读绑定摘要（Work、chapter outline artifact / revision、
  绑定时间）与「打开故事圣经」入口；
- binding 404 `NOVEL_RUN_WORK_BINDING_NOT_FOUND`：视为未绑定，而非红色错误；
- 其它读取失败：只影响绑定区，固定中文提示与「重新读取」；
- Work 列表读取失败：未绑定时显示局部错误与重试，不伪造空列表；
- Work 列表为空：提示先创建作品，不自动创建 Work。

### 初始化

- 只能选择当前作者 `fetchWorks()` 返回的 Work；
- 点击「绑定并初始化故事圣经」调用
  `initializeNovelRunWork(runId, selectedWorkId)`；
- 请求中禁用选择器和按钮，双击 / 重复点击只发一个请求；
- 201 / 200 成功后重新读取 binding，并显示新绑定摘要与 Story Bible 入口；
- 409 等稳定错误显示固定局部文案，保留当前选择，不显示伪成功；
- 失败不清空已加载的 Work 列表或已有 binding 摘要。

## 请求隔离与安全

- binding 请求使用独立 AbortController + 单调序号；cleanup、runId 变化和手动
  重试后，迟到响应不得覆盖新状态；
- 初始化请求使用单独 in-flight ref；组件卸载后不更新状态；
- 身份只来自 same-origin 会话，请求体只经现有 client 发送；
- 页面不写正文 / prompt / token 到 URL、localStorage 或日志；
- 全部文本按 React 文本节点 / `pre-wrap`，不使用
  `dangerouslySetInnerHTML`；
- 现有 Concept / World / Characters / Plot / Outline 行为不得回归。

## 展示 helper

新增 `apps/web/src/lib/novel-binding-view.ts`，纯函数至少覆盖：

- binding 区域状态：`waiting / loading / bound / unbound / unavailable`；
- `canInitializeNovelBinding(input)` 必须同时检查 run completed、未绑定、
  已选合法 Work、非 loading、非 in-flight；
- 404 判定只认 `NOVEL_RUN_WORK_BINDING_NOT_FOUND`；
- Work 标题解析命中返回 title，未命中显示安全短 id；
- 绑定摘要的 revision / 时间固定中文文案；
- 稳定错误固定文案，不回显异常正文。

## 测试

新增 `apps/web/test/novel-binding-view.test.ts`，至少 10 条纯单测：

1. 未完成 run → waiting；
2. 已完成 + loading / bound / unbound / unavailable 各状态；
3. 404 判定为 unbound，其它 404 不误判；
4. 初始化门禁：只有 completed + unbound + Work + 空闲才 true；
5. loading / in-flight / 无选择 / run 未完成分别禁用；
6. Work 标题命中与短 id 回退；
7. revision / 时间文案；
8. 稳定错误文案与未知错误兜底；
9. 页面静态断言：使用三个现有 client、AbortController、in-flight ref、
   不使用 `dangerouslySetInnerHTML`；
10. Story Bible 链接只使用 binding.workId。

## 灵敏度

必须实际执行并恢复：

1. 让 `canInitializeNovelBinding` 忽略 saving / in-flight → 相关门禁用例失败；
2. 把 binding 404 当普通 unavailable → 未绑定面板用例失败。

恢复后 UI helper / 静态测试全绿。

## 验证

```text
pnpm --filter @novel/web test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm --filter @novel/web test:e2e
git diff --check
git show --check
```

必须：

- web 从 **892** 起，全量从 **2092** 起；
- workflow **882** 不变；
- 七段既有 E2E **241** 回归；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 不新增浏览器 E2E；
- 不创建 Work、不改绑 / 删除 binding、不写正式设定。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的 UI 行为、测试数、风险与下一步。

## 不做

- 新浏览器 E2E；
- Work 自动创建；
- HTTP API / workflow 服务 / DB / migration 改动；
- 改绑 / 删除 binding；
- 正式 Entity / WorkSetting / Chapter / 正文写回；
- Coordinator / Runtime / ToolWorkflow；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、UI 状态、初始化门禁、请求隔离、
测试数、七段 E2E、空库、静态检查、build、两项灵敏度与未做项。
