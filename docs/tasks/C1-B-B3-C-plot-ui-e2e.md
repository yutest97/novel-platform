# Trae 任务卡：C1-B-B3-C Plot 候选 UI 与 E2E

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B3-A-plot-artifact-agent.md`
5. `docs/tasks/C1-B-B3-B-plot-runtime-api.md`
6. 本卡

基线：`2ca552d C1-B-B3-B: Plot 动态工具门禁、Runtime 提交与只读/决策 API`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

本卡完成作者可见的 Plot 候选纵向切片：

```text
approved Characters
→ Plot 候选生成
→ 主线 / 转折 / 支线 / 伏笔展示
→ 作者批准 / 退回
→ run 继续或重做
```

复用 B3-B 的 GET API、通用 decision API、Runtime 与 `mock-plot`。

不改数据库、Plot Agent、Coordinator action 契约，不生成三级大纲或 Story Bible。

## 前端 decision client

B3-B 已有 GET DTO；本卡补：

```text
ChapterPlotDecisionResult
parseChapterPlotDecisionResult
fetchPlotArtifact
decidePlotArtifact
```

要求：

- POST 继续走通用 decision 路由；
- 请求体只含 `{ expectedVersion, revisionNo, decision }`；
- 不发送 `artifactType`；
- 响应严格校验 `status === decision`、UUID、revision / runVersion、时间戳、
  boolean `deduplicated`；
- 409 稳定码原样保留，畸形响应收敛 `INTERNAL_ERROR`。

## GET DTO / parser

`GET /api/novel-runs/:runId/artifacts/plot` 严格解析 12 字段，并校验：

- status、`currentRevision === revisionNo`；
- `plot@1.0.0`、`novel.plot`；
- approved / rejected 与 decision 自洽；
- artifactId / runId / charactersArtifactId 为 UUID；
- charactersRevisionNo 为正整数；
- decidedAt 可解析；
- 未知字段拒绝；
- 404 保留 `NOVEL_ARTIFACT_NOT_FOUND`。

Plot content 严格解析：

```text
premise / centralConflict / stakes / climax / resolution
turningPoints 3..10，ordinal 必须从 1 连续
subplots 0..6
foreshadowing 0..10
openQuestions 0..6
```

每个 turning point 必须有 title / description / intendedChange / characterKeys；
每个 subplot 必须有 title / description / payoff / characterKeys；
每个 foreshadowing 必须有 label / setupHint / plannedPayoff；
characterKeys 1..6、去重、引用当前 approved Characters 的真实 key。

## 纯展示策略

新增 `apps/web/src/lib/novel-plot-view.ts`：

- Plot 四状态中文标签与说明；
- `版本 vN · revision N`；
- `基于人物候选版本 vN`；
- 批准 / 退回提示；
- 404 信息态、冲突码判定；
- 按钮双门禁：run `waiting_approval` + Plot `pending_approval`；
- turningPoints 排序稳定为 ordinal 升序；
- characterKey 到人物名解析，未知 key 显示「未知角色」；
- 旧响应序号判定。

## 页面

在 `/novel-runs/[runId]`，Characters approved 后才读取 Plot：

- Concept / World / Characters 卡继续保留；
- Characters 未 approved 时只显示固定等待态，不请求 Plot；
- Plot 卡覆盖 loading / 404 / 5xx / parser 失败 / draft / pending / approved / rejected；
- 展示：
  - premise / centralConflict / stakes；
  - turningPoints：ordinal、title、description、intendedChange、人物名；
  - climax / resolution；
  - subplots：title、description、payoff、人物名；
  - foreshadowing：label、setupHint、plannedPayoff；
  - openQuestions；
- Plot 的 `charactersArtifactId + charactersRevisionNo` 必须匹配当前展示的
  approved Characters；
- characterKeys 引用当前 Characters 候选；
- 所有内容 React 文本节点 + `pre-wrap`，禁止 `dangerouslySetInnerHTML`；
- 不显示 prompt、provider / model、stateSummary、step decision、租约或 Key。

批准 / 退回：

- 只在正确 run + Plot 状态出现；
- in-flight 去重；
- 409 / stale / already decided 后重读
  run + Concept + World + Characters + Plot；
- 失败保留已有 Plot 和前置候选。

## 请求隔离

run / Concept / World / Characters / Plot 各用独立单调序号 + AbortController。

- Plot 响应必须通过五路序号 + approved Characters artifact / revision 校验；
- hidden 暂停轮询与后续读取，visible 立即刷新五处数据；
- 卸载 abort 五个 controller，清理 timer / listener；
- 同一 Plot 候选重读不能只靠 artifactId 判新旧。

## E2E 编排

新增 `@plot` spec，五段编排：

```text
pass A：mock-questions
pass B：mock-concept
pass C：mock-world
pass D：mock-characters
pass E：mock-plot
```

既有段落排除新增标签；每段干净数据库 + 同套凭据，不按调用次数 / 随机值切换 Mock。

## 浏览器 E2E

新增 `apps/web/e2e/novel-plot-flow.spec.ts`，至少覆盖：

1. 真实闭环：批准 Concept → World → Characters → Plot pending →
   主线 / 转折 / 支线 / 伏笔完整展示 → 批准 → completed；
2. Plot 退回 → revision 2 → 再批准 → completed；
3. 双击 / 两按钮并发只发一个 decision；
4. 409 / stale 后重读五路再批准成功；
5. 无 Plot 404 信息态；
6. 读取失败保留已加载 Plot 并局部重试；
7. `<script>` / `<img onerror>` 只显示原文；
8. hidden 暂停五路，visible 立即刷新；
9. 迟到旧 Plot / run 响应不覆盖新状态；
10. 375 宽无横向溢出；
11. Characters 未 approved 不请求 Plot；
12. 按钮只在正确 run + Plot 状态出现；
13. characterKey 正确解析人物名，未知 key 安全回退；
14. ordinal 非连续、第 11 转折或悬空 characterKey 被 parser 拒绝。

## 单元测试

至少覆盖：

- Plot DTO 与 content 严格 parser；
- decision client 三字段请求体与响应验证；
- 状态标签、版本 / provenance、按钮门禁、冲突判定、旧序号；
- turningPoints 排序与 characterKey 名称解析；
- 页面无 `dangerouslySetInnerHTML`；
- 既有 Concept / World / Characters UI / client 测试不回归。

## 验证

```bash
pnpm --filter @novel/web test
pnpm --filter @novel/web typecheck
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- 空库保持 **19 migrations / 29 表 / 27 distinct 触发器 / 87 CHECK**；
- pass A–E 全部 exit=0，记录最终 E2E 总数；
- 至少两项灵敏度：
  1. 去掉 Plot 按钮的 run / artifact 双门禁 → 对应 E2E 失败；
  2. 去掉 Plot 序号 / abort 或 current Characters dependency 校验 →
     迟到 / 旧依赖隔离用例失败；
- 恢复后全量检查重新全绿。

## 文档

更新：

- `docs/04`：Plot UI 验收项；
- `docs/08`：Plot UI 与五段 E2E；
- `docs/09`：能力、测试数、E2E、灵敏度、风险、决策、下一步；
- `docs/07`：B3-C 状态与 C1-B-C 大纲边界。

## 不做

- Work 绑定；
- 全书 / 分卷 / 章节大纲；
- 正式 Story Bible / Entity 写回；
- 增量编辑、撤销 / 改判；
- RAG / 图谱；
- 新 migration 或后端契约变更；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- DTO / decision client / Plot 卡 / 五路请求隔离 / 五段 E2E；
- 状态、冲突与依赖处理；
- 纯文本 XSS 证据；
- 全量测试、E2E、空库计数、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
