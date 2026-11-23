# Trae 任务卡：C1-D-D-D-M Continuity review 浏览器 E2E

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/automation/CURRENT.json`
4. 读取 `docs/tasks/C1-D-D-D-L-continuity-review-polling.md`
5. 读取 `apps/web/e2e/chapter-review-ui.spec.ts`、`chapter-summary-ui.spec.ts`、
   `novel-c1-chapter-fixture.ts` 与现有章节工作台轮询用例
6. 读取章节页、`continuity-review-panel.ts` 与 `continuity-review-view.ts`

代码基线：以 `CURRENT.json.baseCommit` 为准（L 卡本地复审提交）。执行方：Trae。
工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡只给 C1-D-D-D-L 的自动轮询 / 可见性刷新补浏览器 E2E。E2E 必须验证真实
页面生命周期和请求行为，不新增业务功能；不实现问题处置、重试任务、采纳、
写回、入队、Provider、Coordinator、Runtime 或 ToolWorkflow。

## 允许修改

- 新增 `apps/web/e2e/continuity-review-flow.spec.ts`
- 如确需共享造数，可新增 `apps/web/e2e/continuity-review-fixture.ts`
- 如 E2E 发现 L 的真实缺陷，可最小修改：
  - `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`
  - `apps/web/src/lib/continuity-review-panel.ts`
  - `apps/web/test/continuity-review-panel.test.ts`
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- 后端 service / route / DTO、数据库、migration；
- `continuity-review-view.ts` parser 或 `fetchContinuityReview` 契约；
- 既有 Chapter Reviewer、候选、事实、版本、编辑、定稿或 Worker 行为；
- 为通过测试新增后台后门、可变测试开关或放宽生产校验；
- URL、storage、日志、审计中的数据泄漏。

## E2E 前置与隔离

- 使用现有作者凭据、真实页面、真实章节 / 候选数据；Continuity review
  响应可用 `page.route` 提供，以便精确控制 task / run 状态与响应时序。
- 种子数据必须属于当前 E2E 作者与 Work，不得复用其它 spec 的固定候选。
- 不依赖真实模型或真实 continuity Worker；不得启动可领取任务的遗留 Worker。
- 用例串行执行；在 afterEach / afterAll 释放挂起 route、停止 timer 页面并清理
  本 spec 创建的未终态任务与临时数据。
- 不保留 trace / screenshot / video；如需人工截图，必须遵守项目脱敏规则。

## 必须覆盖（至少 10 条）

1. **queued → processing / running → succeeded 自动更新**
   - 打开候选后自动请求，依次返回 queued、processing/running、succeeded；
   - 无需点击“重新读取”即可看到最终任务 / run / issues；
   - 后台刷新期间已有内容可见且不切回整块 loading。
2. **1s → 2s → 5s 退避**
   - 使用 Playwright clock 或可控路由时间点断言请求间隔；
   - 5s 后保持 5s，不能继续增长。
3. **hidden 暂停**
   - 页面隐藏后 clearing timer，不产生新 continuity GET；
   - 在途响应可结束，但隐藏期间不得再调度。
4. **visible 立即刷新并重置退避**
   - 恢复可见立即恰好多一次后台刷新；
   - 后续从 1s 重新退避，不继承隐藏前的 5s。
5. **window focus 立即刷新且防并发**
   - visible 且 ready 时 focus 触发一次后台刷新；
   - 若已有请求在途，不并发第二请求。
6. **候选切换停止旧循环并隔离迟到响应**
   - A 轮询中切到 B，A 的迟到 response 不得覆盖 B；
   - A 的 timer 不再产生新请求；B 从 1s 退避开始。
7. **手动重新读取取代旧轮询**
   - 点击“重新读取”后作废旧在途请求；
   - 新响应成功展示，旧响应迟到完全静默。
8. **终态停止**
   - task succeeded / failed / cancelled 且 run 为 null 或终态后不再请求；
   - 等待多个退避窗口，请求计数保持稳定。
9. **后台失败保留上次结果**
   - 先成功展示 task / run / issues；
   - 下一轮 GET 返回 500 后仍显示上一份结果，新增局部失败提示与“重新读取”；
   - 不再继续自动调度；点击重试后可恢复。
10. **只读与安全边界**
   - 页面无处置 / 重试任务 / 采纳 / 写回 / 入队入口；
   - polling 不改变 URL、localStorage、sessionStorage、candidate / chapter；
   - evidence / explanation / suggestion 保持纯文本；移动端 390×844 不横向溢出；
   - 网络请求不包含正文、prompt、Cookie、token 或 provider / model 字段。

如实际组件结构不支持某条时间断言，可拆成更稳定的等价断言，但必须真实覆盖
同一行为，不得删除语义或用无条件 `waitForTimeout` 掩盖竞态。

## 灵敏度

至少两项，执行后恢复：

1. 让 hidden 仍返回 `refresh-now` 或继续 schedule → 第 3 / 4 条失败；
2. 去掉后台失败的数据保留分支 → 第 9 条失败。

可额外验证 stale 候选判定、终态停止或 focus 防并发，但不得降低主卡标准。

## 验证

```text
pnpm --filter @novel/web test:e2e -- --grep @continuity-review
pnpm --filter @novel/web test
pnpm --filter @novel/workflow test
pnpm --filter @novel/worker test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
```

同时按项目现有方式执行完整生产模式 E2E；新增 `@continuity-review` 用例数
应使九段 **261** 基线增加相同数量。报告真实总例数、每段退出码与脚本退出码。

基线：workflow **1303**、web **981**、worker **75**、全仓 **2611**、
九段 E2E **261**、空库 **25 / 35 / 40 / 121**。本卡预计只增加 web E2E，
若需补 unit regression 可增加 web 单测；无 migration。

## 文档

- `docs/04` 新增验收编号从 `AT-WF-811` 开始，并记录实际 E2E 条数；
- `docs/07` 记录 M 状态与结果；
- `docs/08` 记录浏览器生命周期 / 请求时序验收；
- `docs/09` 更新测试数、E2E 数、风险与下一步。

## 不做

- 问题处置、任务重试、采纳、正文改写、Entity / WorkSetting 写回；
- task 入队、Provider、cancel、claim、takeover、Coordinator、Runtime；
- Story Bible 编辑、版本 diff / 撤销 / 恢复；
- 后端 / DTO / parser / fetch 契约或 migration；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报真实提交号、HEAD、工作区、10+ E2E 用例、两项灵敏度、
全仓 / 完整 E2E / 空库、静态检查、build 与未做项。
