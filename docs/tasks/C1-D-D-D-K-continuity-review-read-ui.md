# Trae 任务卡：C1-D-D-D-K Continuity review 只读 UI

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-I-continuity-review-read-api.md`
4. 读取 `docs/tasks/C1-D-D-D-J-continuity-review-read-client.md`
5. 读取 `apps/web/src/lib/continuity-review-view.ts`
6. 读取章节工作台页面及 `chapter-review-panel.ts` 的只读展示模式

代码基线：`30c60ae`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。

本卡只增加章节候选详情中的 Continuity review **只读展示卡**。本卡不做自动
轮询、页面可见性刷新、问题处置、重试、采纳、写回或 browser E2E；这些留给
下一张 E2E / 轮询卡。

## 允许修改

- `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`
- 新增 `apps/web/src/lib/continuity-review-panel.ts`
- 新增 `apps/web/test/continuity-review-panel.test.ts`
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- 后端 service / route / DTO、数据库、migration；
- `continuity-review-view.ts` parser 与 `fetchContinuityReview` 契约；
- 既有 Chapter Reviewer、候选、事实、摘要、正文编辑与定稿行为；
- URL 参数、storage、日志或审计；
- 已验收任务卡和历史摘要。

## 页面行为

1. 只有候选详情成功加载且拿到当前 `selectedCandidate.id` 后才读取
   Continuity review；页面列表阶段、无选中候选或候选加载中不得请求。
2. 每次打开候选、手动重读或切换候选都创建新的
   `AbortController` 与单调请求序号：
   - 切换候选 / 卸载时 abort 旧请求；
   - 旧序号响应即使晚返回也不得写数据、错误或 loading；
   - 不得只按 candidateId 判断新旧，因为切换后可能回到同一候选。
3. 初始读取、手动重读、成功、404 信息态、局部错误态互相独立；本地错误
   不得清空候选正文、Chapter Reviewer、事实区或版本区。
4. `CONTINUITY_REVIEW_NOT_FOUND` 显示固定信息文案，不显示红色系统错误；
   `INTERNAL_ERROR` 与网络错误显示局部失败和“重新读取”，不得回显响应正文。
5. 只读展示：
   - task 状态、step、稳定 errorCode（如后端安全返回）；
   - `run=null` 时显示尚未创建审阅运行；
   - run 状态、passed、issueCount、memoryTruncated、attemptNo、时间；
   - issues 按服务端顺序展示；severity / category 使用稳定中文标签；
   - evidence / explanation / suggestion 全部按纯文本渲染；
   - 引用展示 fact UUID、nodeKey 与章节号；空引用不渲染空壳标签；
   - 不展示 provider / model / prompt / digest / snapshot / 租约。
6. 本卡隐藏 Continuity 卡时不需要额外全局状态；展示卡不得出现
   “审阅”“重试”“采纳”“写回”“修改人物资料”等动作入口。
7. 不改现有 Chapter Reviewer 的成功 / 404 / 错误布局；新卡与它并列但视觉
   标题明确区分。

## 展示纯函数

`continuity-review-panel.ts` 至少导出：

- 面板状态类型：`idle | loading | ready | not_found | error`；
- task / run 状态、severity、category 的中文标签；
- `continuityReviewPanelView(state, data, errorCode)`；
- `isStaleContinuityReviewRequest(...)`，输入当前序号 / 响应序号 / 当前候选 /
  响应候选，防止同候选回切和旧请求覆盖；
- 问题引用摘要 helper；不得把空数组渲染成含混文案。

## 测试

至少新增 12 条纯单测：

1. task 五种状态标签与 run 三种状态标签；
2. severity 三种、category 七种标签；
3. idle / loading / not_found / error 四态；
4. queued + run=null；
5. running；
6. succeeded + passed=true；
7. succeeded + passed=false + issue 顺序；
8. failed + 稳定错误码；
9. `memoryTruncated=true` 提示；
10. 空引用与多引用 helper；
11. 当前 / 响应候选不同 → stale；
12. 当前 / 响应序号不同 → stale；两者都相同才 fresh。

## 灵敏度

至少两项，执行后恢复：

1. 让 `isStaleContinuityReviewRequest` 恒返回 false → stale 用例失败；
2. 移除 404 分支或把它当 error → not_found 用例失败。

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

基线：workflow **1303**、web **947**、worker **75**、全仓 **2577**、
九段 E2E **261**、空库 **25 / 35 / 40 / 121**。本卡预计只增加 web 与全仓
测试数，不新增 migration。

若 PostgreSQL 不可用，先按项目既有方式恢复；不得用环境失败冒充通过。

## 文档

- `docs/04` 新增验收编号从 `AT-WF-780` 开始；
- `docs/07` 记录 K 卡与下一张轮询 / E2E 卡；
- `docs/08` 记录只读 UI 的请求隔离与展示契约；
- `docs/09` 更新能力、测试数、风险与下一步。

## 不做

- 自动轮询、visibilitychange / focus 刷新、浏览器 E2E；
- task 入队、Provider、retry、cancel、claim、takeover；
- 问题处置、自动采纳、正文改写；
- Story Bible / Entity / WorkSetting 写回；
- Coordinator / Runtime / ToolWorkflow；
- migration / 表 / 列 / 约束；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报真实提交号、HEAD、工作区、页面路径、helper 契约、
请求隔离、四态文案、12+ 测试、两项灵敏度、全仓 / E2E / 空库、静态检查、
build 与未做项。

## Codex 复审结果

- 2026-11-22：**本地复审通过**。
- 实现提交 `7932c85` 只新增 panel helper、测试、章节页只读卡和文档；
  `5355fb5` 仅登记真实 traeCommit。
- 页面只在候选详情成功后读取；AbortController、单调序号和 candidate id
  三重防止旧响应覆盖。四态、404 信息态、纯文本 issues / refs 与无动作入口
  均符合卡面。
- Codex 独立实跑：目标 18/18、全仓 **2595**、九段 E2E **261**、空库
  **25 / 35 / 40 / 121**；format / lint / typecheck / build / whitespace
  全部通过。
- 两项灵敏度：request identity 恒 fresh 时 2 条失败；移除 not_found 分支
  时 1 条失败；恢复后 18/18。
- 按用户要求，K 验收后暂停：不创建或派发 C1-D-D-D-L；后续轮询、
  可见性刷新与 browser E2E 保持未开始。
