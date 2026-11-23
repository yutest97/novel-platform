# Trae 任务卡：C1-D-D-D-L Continuity review 自动轮询

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-J-continuity-review-read-client.md`
4. 读取 `docs/tasks/C1-D-D-D-K-continuity-review-read-ui.md`
5. 读取章节页与 `continuity-review-panel.ts`
6. 读取既有 Chapter Reviewer 的轮询 / 可见性实现模式

代码基线：`fa14f44`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。

本卡只给 K 卡只读 UI 增加自动轮询、页面隐藏暂停、恢复可见 / 窗口聚焦
立即刷新。不做 browser E2E，不做问题处置、重试、采纳、写回、入队或后端改动。

## 允许修改

- `apps/web/src/lib/continuity-review-panel.ts`
- `apps/web/test/continuity-review-panel.test.ts`
- `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- `continuity-review-view.ts` parser 或 `fetchContinuityReview` 契约；
- 后端 service / route / DTO、数据库、migration；
- 既有 Chapter Reviewer、候选、事实、版本、编辑、定稿行为；
- URL、storage、日志、审计；
- 已验收任务卡和历史摘要。

## 轮询语义

新增纯 helper，至少包括：

- `shouldPollContinuityReview(data)`：
  - task `queued / processing` → true；
  - run `running` → true；
  - task `succeeded / failed / cancelled` 且 run 为 null / terminal → false；
  - data 为 null → false。
- `nextContinuityReviewPollDelay(current)`：1s → 2s → 5s，封顶 5s；非法值
  回到 1s。
- `continuityReviewPollingAction({state, data, visibility, focused, disposed})`：
  统一推导 `idle / schedule / refresh-now / stop`，页面只执行动作。

页面接线：

1. 只有 `continuityState='ready'` 且 `shouldPollContinuityReview` 为 true 时
   调度轮询；candidate 切换、手动重读、卸载或进入终态立即停止旧循环。
2. 每次轮询仍使用当前 candidate id、AbortController 和单调序号；轮询响应
   继续通过 `isStaleContinuityReviewRequest` 判定，旧响应完全静默。
3. 后台轮询不得先把面板切回 `loading` 或清空已有数据；成功原子替换；
  失败保留最近成功数据并在面板显示局部错误 / 重新读取，不再继续调度。
4. `document.visibilityState='hidden'` 时清除 timer，不发起新请求；
   恢复 `visible` 时立即后台刷新一次，再按重置后的 1s 退避继续。
5. 窗口 `focus` 且页面 visible 时立即后台刷新；不得与已有轮询并发。
6. 轮询不改变 URI、storage、candidate、chapter、review task 或任何业务状态。

不得把 `not_found`、普通 error、idle 或 loading 状态当作轮询触发条件。

## 测试

至少新增 12 条纯 helper 测试：

1. task queued → poll；
2. task processing → poll；
3. run running → poll；
4. task terminal + run null → stop；
5. task terminal + run succeeded / failed → stop；
6. data null → stop；
7. 1s → 2s → 5s；
8. 5s 保持 5s；
9. 非法 / 负数 / NaN → 1s；
10. hidden → stop；
11. visible + ready + pollable → immediate refresh 后再按 1s 调度；
12. focus / disposed / 非 ready 状态的行为。

页面接线通过 typecheck + 任务卡既有全量回归保护；browser E2E 留给下一张卡。

## 灵敏度

至少两项，执行后恢复：

1. `shouldPollContinuityReview` 恒 false → 3 个可轮询用例失败；
2. hidden 仍返回 immediate refresh → hidden 用例失败。

## 验证

```text
pnpm --filter @novel/web test -- test/continuity-review-panel.test.ts
pnpm --filter @novel/web test
pnpm --filter @novel/workflow test
pnpm --filter @novel/worker test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm --filter @novel/web test:e2e
git diff --check
git show --check
```

基线：workflow **1303**、web **965**、worker **75**、全仓 **2595**、
九段 E2E **261**、空库 **25 / 35 / 40 / 121**。本卡预计只增加 web 与全仓
测试数，无 migration。

## 文档

- `docs/04` 新增验收编号从 `AT-WF-795` 开始；
- `docs/07` 记录 L 状态，并明确 M 卡才做 browser E2E；
- `docs/08` 记录轮询 / 可见性 / focus 契约；
- `docs/09` 更新能力、测试数、风险与下一步。

## 不做

- browser E2E / 新 UI 布局 / 分享 / 导出；
- 问题处置、自动采纳、正文改写、写回；
- task 入队、Provider、retry、cancel、claim、takeover；
- Story Bible / Entity / WorkSetting；
- Coordinator / Runtime / ToolWorkflow；
- migration / 表 / 列 / 约束；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报真实提交号、HEAD、工作区、轮询 helper、页面接线、
12+ 测试、两项灵敏度、全仓 / E2E / 空库、静态检查、build 与未做项。
