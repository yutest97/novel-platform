# Trae 任务卡：C1-D-D-D-P Continuity review 真实入队与 Worker E2E

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/automation/CURRENT.json`
4. 读取 O 卡、`chapter-workbench-c1.spec.ts`、`novel-c1-chapter-fixture.ts`、
   continuity enqueue route / Worker runtime / continuity mock
5. 读取现有完整 E2E 分段方式与 `mock-c1-chapters` Worker 模式

代码基线：以 `CURRENT.json.baseCommit` 为准（O 卡本地复审提交）。执行方：Trae。
工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡只验证并补齐 Continuity review 的真实纵向链路：

```text
绑定 Work 的章节候选
  → 404 信息态「请求连续性审阅」
  → 真实 POST /continuity-review
  → generation_tasks(continuity.review)
  → Worker 领取并使用 mock-c1-chapters 的 novel.continuity
  → review run / issues
  → 页面轮询回显
```

不使用 `page.route` 伪造 Continuity GET / POST。仍不实现问题处置、采纳、写回、
自动入队或任何产品语义选择。

## 允许修改

- 新增 `apps/web/e2e/continuity-review-real-flow.spec.ts`
- 如确需共享造数，可新增 `apps/web/e2e/continuity-review-real-fixture.ts`
- 可对 `apps/web/e2e/novel-c1-chapter-fixture.ts` 做不改变语义的 helper 导出
- 若真实 E2E 发现可复现接线缺陷，可最小修改：
  - `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`
  - `apps/web/src/lib/continuity-review-panel.ts`
  - `apps/web/test/continuity-review-panel.test.ts`
  - `apps/worker/src/runtime.ts`（仅 Provider / workflow 接线，不改契约）
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- continuity route / client / enqueue service 的已验收契约；
- continuity Agent、输入 / 输出 Schema、WorkflowDefinition 业务语义；
- 数据库、migration、Story Bible / Entity / WorkSetting；
- Reviewer / candidate / chapter 既有行为；
- 自动入队、问题处置、重试、采纳或写回。

## E2E 前置与执行

- 使用真实生产构建 Web、真实 PostgreSQL、作者凭据和真实 UI。
- 使用 `CHAPTER_MOCK_MODE=mock-c1-chapters` Worker；该 Worker 必须同时提供
  `novel.composer`、`writer.chapter` 与 `novel.continuity` Mock 身份。
- 通过现有夹具创建 approved 链、completed bound run、Story Bible v1，再由页面
  创建章节并提交生成，得到真实 `chapter_candidate`。
- 打开候选后必须看到「请求连续性审阅」；点击后不拦截 continuity POST / GET。
- 真实等待 `continuity.review` 任务和 Worker 完成；允许使用失败后局部重试，
  但不得缩短生产轮询或伪造成功。

## 必须覆盖（至少 2 条，建议 3 条）

1. **真实成功链路**
   - C1 候选生成成功后打开候选；
   - 点击「请求连续性审阅」；
   - DB 出现 `taskType='continuity.review'`、安全 snapshot 只含 candidateId；
   - Worker 将 task 推进到 succeeded 并产生对应 run；
   - 页面自动从「等待审阅」收敛到 succeeded 结论，无需手工刷新；
   - UI 展示的任务 / run / issue 与 DB 一致。

2. **幂等与入口消失**
   - 同一候选完成一次真实连续性审阅后，按钮不再出现；
   - 用同一候选重新打开 / 刷新页面仍读取同一条任务与 run，不重复创建；
   - 不新增 issue、Provider 调用或 task。

3. **失败隔离（可与其他既有用例合并）**
   - 人为让 continuity Worker 输出无效或暂时不可用，必须显示局部失败且不回退 /
     不自动重试；
   - 作者可再次显式点击“重新读取”；
   - 该失败不得改变候选正文、Reviewer、章节状态或采纳入口；
   - 不新增数据库字段或测试后门。

第三项如需要新增生产测试开关，禁止实现并报告阻塞；不得用 `page.route` 绕过
真实 Worker。

## 测试方式与隔离

- 新 spec 测试标题必须包含 `@c1-writing`，使现有生产 E2E 的
  `mock-c1-chapters` 段自动执行。
- 必须保留 O/M spec 的 `page.route` 生命周期测试不变。
- 测试数据使用独立 Work / Chapter / candidate。
- afterEach / afterAll 清理本 spec 未终态任务和临时凭据；不得依赖其它文件
  执行顺序。
- 不使用固定 sleep 等待 Worker；使用 `expect.poll` 或页面状态轮询。
- URL / storage / 日志不得含正文、prompt、Key、租约或 token。

## 灵敏度

至少两项，执行后恢复：

1. 删除 Worker runtime 的 continuity workflow 注册 → 真实链路线程 / 任务
   无法完成，目标 E2E 失败；
2. 让页面成功后不重新 GET（保留 loading / not_found）→ 页面不收敛，目标 E2E
   失败。

若修改点在测试夹具，可用等价、可复现的灵敏度证明真实 E2E 对接线敏感。

## 验证

```text
pnpm --filter @novel/web test:e2e -- --grep @c1-writing
pnpm --filter @novel/web test
pnpm --filter @novel/workflow test
pnpm --filter @novel/worker test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
```

同时执行现有完整生产 E2E 分段。基线：workflow **1303**、web **1012**、
worker **75**、全仓 **2642**、E2E **283**、空库 **25 / 35 / 40 / 121**。
本卡预计增加 E2E 用例；无 migration。

## 文档

- `docs/04` 新增验收编号从 `AT-WF-845` 开始；
- `docs/07` 记录 P 状态；
- `docs/08` 记录真实 POST / Worker / Mock / UI 全链；
- `docs/09` 更新 E2E 数、风险和“问题处置仍待产品决策”的边界。

## 不做

- 自动入队、自动重试、问题处置 / 采纳 / 写回；
- 新 API / client / schema / migration；
- 历史审阅列表、diff、撤销；
- Story Bible / Entity / WorkSetting 写回；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报真实提交号、HEAD、工作区、真实 Worker E2E 条数、两项
灵敏度、全仓 / 完整 E2E / 空库、静态检查、build 与未做项。
