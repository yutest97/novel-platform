# Trae 任务卡：C1-D-D-D-Q-C Continuity 问题处置 UI 与浏览器 E2E

## 前置

Q-A 的首次不可变处置服务和 Q-B 的 POST / strict client 已本地复审通过。

产品边界：

- 作者可以人工选择 `handled`（已处理）或 `ignored`（忽略）；
- 首次决定不可撤销、不可改判；
- 不自动修改正文或候选；
- 不自动采纳；
- 不生成修订候选；
- 不写 Story Bible / Entity / WorkSetting。

本卡只把现有 Continuity review 只读卡变为可人工处置，不新增后端 / DB 能力。

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/automation/CURRENT.json`
4. 读取 `C1-D-D-D-K`、`P`、`Q-A`、`Q-B` 卡
5. 读取 continuity panel helper、章节工作台页面、Q-B client、
   `continuity-review-real-flow.spec.ts` 与 `continuity-review-flow.spec.ts`

代码基线：以 `CURRENT.json.baseCommit` 为准。
执行方：Trae。
工作区除 `.tmp/` 外必须干净；不得推送远端。

## 允许修改

- `apps/web/src/lib/continuity-review-panel.ts`
- `apps/web/src/lib/continuity-review-panel.css`（如现有样式需要）
- `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`
- `apps/web/test/continuity-review-panel.test.ts`
- `apps/web/e2e/continuity-review-real-flow.spec.ts`
- 新增 `apps/web/e2e/continuity-review-disposition-ui.spec.ts`
- 现有 continuity E2E 只允许做新字段 / 禁用旧按钮断言的必要同步
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- Q-A migration / disposition service
- Q-B route / client 契约
- continuity Agent / Schema / Worker / Queue / task / run 数据
- 正文候选、正式版本、Story Bible、Entity、WorkSetting
- 自动采纳 / 自动改写 / 自动重试 / 自动写回

## UI 行为

每条 issue 显示处置状态：

- `disposition=null`：显示两个并列按钮
  - `标记已处理`
  - `忽略`
- `disposition.decision='handled'`：显示只读徽标「已处理」和时间；
- `disposition.decision='ignored'`：显示只读徽标「已忽略」和时间；
- 已处置 issue 永远不显示两个操作按钮；
- 按钮旁明确显示一次性提示「首次决定不可撤销」。

按钮只在该面板已有当前 run 与 issue、且 `run.status='succeeded'`、
`run.passed=false` 时出现；loading / error / stale / not_found 均不可操作。

点击行为：

- 使用 Q-B 的 `saveContinuityIssueDisposition`；
- 请求参数只取当前 run / issue 的 id，decision 只由所点按钮固定；
- 操作中该 issue 两个按钮都 disabled，并显示 `aria-busy`；
- 同一 issue 同 tick 双击只发 1 次 POST；
- 成功后不乐观伪造状态，而是立即执行真实 GET，现有轮询 / 面板模型接管；
- 成功后按钮消失，显示数据库返回的 disposition；
- 409 固定提示「该问题已做出不同处置，已重新读取」并触发 GET；
- 404 固定提示「审阅记录已变化，已重新读取」并触发 GET；
- 403 固定无权限文案；401 走既有会话处理；
- 5xx / 网络 / 畸形响应只显示本 issue 局部失败，保留已有问题内容和按钮可重试；
- 切换候选、重新读取、页面隐藏后卸载、新一轮 GET 序号变化时 abort 旧 POST；
- 迟到旧 POST 响应不得写状态、不得重新显示按钮、不得覆盖新候选。

UI 不显示：

- 撤销、改判、批量处置；
- 生成修订候选、应用建议、采纳、写回；
- 任何自动动作。

## 测试

### 纯 helper / 页面单测

至少覆盖：

1. open issue 显示两个操作；
2. handled / ignored 显示正确徽标和时间且无操作；
3. loading / error / stale / not_found / run 非成功或 passed=true 不显示操作；
4. 单 issue in-flight 只锁当前 issue；
5. 每 issue 的按钮标签、aria-busy 与不可撤销提示稳定；
6. candidate / run / issue 身份不匹配时本地零请求。

### 真实浏览器 E2E

1. 扩展现有真实 Worker 成功链：
   - 真实候选 → 真实审阅产生 1 条 issue；
   - 点击「标记已处理」触发真实 POST；
   - DB disposition 行正确；
   - 页面立即 GET 后显示「已处理」徽标和时间；
   - 两个操作按钮消失；
   - issue / run / candidate / chapter / 正式版本 / 采纳入口不变；
   - 不自动采纳、不写回。
2. 新增浏览器 UI E2E（允许 `page.route` 控制时序，不得用于上面的真实成功链）：
   - ignored 成功；
   - 同 tick 双击只发 1 次 POST；
   - POST 200 幂等；
   - 409 冲突提示并重新 GET；
   - 404 变化提示并重新 GET；
   - 500 / 网络失败局部提示，原 issue 保留，可再次点击；
   - 已有 disposition 不显示操作；
   - 切换候选 abort 旧 POST，迟到失败 / 成功都静默；
   - 390×844 两按钮不撑破；
   - URL / storage 不含原因、正文或 decision 以外的敏感数据。

现有 `continuity-review-flow.spec.ts` 和真实 Worker spec 原断言不得放松。

## 灵敏度

至少两项，执行后恢复：

1. 忽略 `disposition !== null` → 已处置 issue 仍显示按钮，目标用例失败；
2. 移除单 issue in-flight gate → 双击用例出现 2 次 POST，方向失败。

可追加：切换候选不 abort 旧 POST → 迟到响应污染新候选，目标用例失败。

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

- 九段生产 E2E 全量；基线 **286**，本卡预计增加浏览器用例；
- 空库保持 **26 / 36 / 42 / 122**；
- 无 migration，无 workflow / worker 变更。

## 文档

- `docs/04` 从 `AT-WF-866` 开始新增；
- `docs/07` 记录 Q-C；
- `docs/08` 记录 UI 处置状态机；
- `docs/09` 更新下一步、测试计数、风险；
- `CURRENT.json` 完成后写 `ready_for_review` 与真实 `traeCommit`。

## 不做

- 撤销 / 改判 / 历史 decision；
- 基于问题生成修订候选；
- 自动采纳 / 自动处置 / 自动重试；
- 正文、Story Bible、Entity、WorkSetting 写回；
- 后端 / DB / migration / Worker / Coordinator 改动；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、UI 行为、测试计数、九段 E2E、
空库、静态 / build、两项灵敏度与未做项。
