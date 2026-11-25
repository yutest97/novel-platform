# Trae 任务卡：C1-D-D-D-O Continuity review 显式入队 UI 与浏览器 E2E

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/automation/CURRENT.json`
4. 读取 N 卡、当前 continuity route / client、panel helper、章节页、
   M 卡的 `continuity-review-flow.spec.ts` 与现有章节 E2E 夹具

代码基线：以 `CURRENT.json.baseCommit` 为准（N 卡本地复审提交）。执行方：Trae。
工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡只补作者显式请求连续性审阅的 UI 按钮和真实浏览器 E2E。仍不做自动入队、
问题处置、任务重试、采纳、写回、入队后台调度或任何后端 / migration 改动。

## 允许修改

- `apps/web/src/lib/continuity-review-panel.ts`
- `apps/web/test/continuity-review-panel.test.ts`
- `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`
- `apps/web/e2e/continuity-review-flow.spec.ts`
- 如确有必要可新增 `apps/web/e2e/continuity-review-enqueue-fixture.ts`
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- `apps/web/src/lib/api.ts` 中 N 已验收的 `requestContinuityReview` 契约；
- continuity GET / POST route、enqueue service、Worker、Provider、数据库；
- 已有 Reviewer / candidate / chapter / Story Bible / Entity / WorkSetting；
- migration、自动入队、问题处置、重试 / 取消 / 采纳 / 写回；
- 既有 M 浏览器用例的语义，除非为共享 helper 做不削弱原断言的抽取。

## UI 门禁

“请求连续性审阅”按钮只在以下条件全部满足时出现：

- 当前 candidate 详情已成功加载且 `status='candidate'`；
- continuity GET 已完成并返回 404 信息态（`continuityState='not_found'`）；
- 当前 candidate 与当前 run / chapter 上下文有效；
- 没有同候选入队请求在途。

任务已存在（queued / processing / succeeded / failed / cancelled）、
continuity 读取 loading / error、adopted candidate、无选中 candidate 时均不显示
按钮。按钮只发作者显式请求，绝不自动触发。

建议新增纯 helper：

```text
canRequestContinuityReview({ candidateStatus, continuityState, inFlight })
continuityReviewEnqueueControl(...)
```

具体名称可调整，但页面必须消费纯函数，不把门禁散落成多个布尔条件。

## 交互

1. 点击时在组件内存中生成新的 UUID `requestId`；不得写入 URL / storage / 日志；
2. 通过当前 candidate id 调用 N 卡 `requestContinuityReview`，使用独立
   `AbortController` + 单调序号 + candidate id；
3. 请求期间按钮禁用并显示「正在请求…」；双击 / 同 tick 多次点击只发 1 次 POST；
4. 201 / 200 成功：立即重新调用现有 continuity GET，读取 queued / running
   结果并让现有轮询接管；成功不改 candidate / chapter 状态；
5. 401 / 403 沿用 session error；404 恢复「暂无连续性审阅记录」信息态；
   409 `TASK_REQUEST_CONFLICT` 提示固定冲突文案并重读当前 continuity；
   其它错误显示局部可重试文案，不泄漏响应正文；
6. 切换 candidate、刷新 / 重读、卸载时 abort 入队请求并让迟到响应静默；
7. entered state 不得与既有 GET 请求的 abort / seq 冲突，入队完成后只以
   GET 结果作为后续轮询事实来源。

## 浏览器 E2E（新增至少 8 条）

延续 M 卡的真实生产章节页与真实候选种子；Continuity GET / POST 由
`page.route` 精确控制，不依赖真实模型或 Worker：

1. continuity GET 404 → 显示「请求连续性审阅」按钮，不显示其它动作入口；
2. 点击后 POST 恰好一次，body 只有 UUID `requestId`；随后 GET 自动读到
   queued / running / succeeded 并由轮询收敛；
3. 同一 tick 双击 / 多次点击只发 1 次 POST，按钮在途禁用；
4. POST 200 幂等后重读 GET，展示既有 queued / running 任务；
5. POST 409 冲突显示固定提示并重读 continuity，不伪造任务成功；
6. POST 404 恢复信息态；POST 502 / 500 显示局部失败并可重试；
7. 已有 continuity task（ready 任一状态）或 candidate 为 adopted 时按钮不出现；
8. candidate 切换后旧 POST 迟到不覆盖新候选；新候选按钮 / 状态独立；
9. 移动端 390×844 按钮与状态区不横向溢出；
10. URL / localStorage / sessionStorage / candidate / chapter 不因入队改变；
    POST 不带 prompt、正文、provider、model 或 Cookie token 字段。

如复用 M spec，M 原 10 条必须原样保留。

## 测试与灵敏度

至少新增 8 条单元 / 浏览器测试；建议新增纯 helper 单测覆盖门禁与在途逻辑。

至少两项灵敏度，执行后恢复：

1. 忽略 `continuityState='not_found'` 门禁 → 已有任务 / error 状态出现按钮用例失败；
2. 去掉 POST in-flight 守卫 → 双击产生 2 次 POST，浏览器用例失败。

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
```

基线：workflow **1303**、web **1000**、worker **75**、全仓 **2630**、
九段 E2E **271**、空库 **25 / 35 / 40 / 121**。预计只增加 web 单测与
`@continuity-review` E2E；无 migration。

## 文档

- `docs/04` 新增验收编号从 `AT-WF-838` 开始；
- `docs/07` 记录 O 状态；
- `docs/08` 记录显式入队按钮门禁 / 并发 / 失败处理；
- `docs/09` 更新能力、测试数、E2E 数、风险与下一步。

## 不做

- 自动入队、后台重写、问题处置、任务重试、采纳、写回；
- Candidate / Chapter / Story Bible / Entity / WorkSetting 写回；
- Worker / Provider / Coordinator / Runtime / ToolWorkflow；
- API / service / DB 语义改动或 migration；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报真实提交号、HEAD、工作区、UI 门禁、8+ 浏览器用例、
两项灵敏度、全仓 / 完整 E2E / 空库、静态检查、build 与未做项。
