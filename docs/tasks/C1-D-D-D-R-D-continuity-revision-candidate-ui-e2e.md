# Trae 任务卡：C1-D-D-D-R-D Continuity 修订候选 UI 与浏览器 E2E

## 前置

- R-A 修订 Agent / 内存 preview 已通过；
- R-B append-only 修订候选持久化已通过；
- R-C 修订候选 GET / POST API 与 strict client 已通过；
- Q-C 连续性问题的 `handled / ignored` 一次性处置 UI 已通过。

本卡只把 R-C 暴露给作者界面：

- 作者在**单条未处置 issue**上显式生成修订候选；
- 已有候选时只读展示；
- 不做自动生成、自动处置、自动采纳、正文替换或任何写回。

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/automation/CURRENT.json`
5. 读取 R-A、R-B、R-B-REV-01、R-C、Q-C 卡
6. 读取 chapter workbench 页面、`continuity-review-panel.ts`、
   `continuity-review-view.ts`、R-C client 与 Q-C 浏览器 E2E 模式

代码基线：以 `CURRENT.json.baseCommit` 为准。
执行方：Trae。
工作区除 `.tmp/` 外必须干净；不得推送远端。

## 允许修改

- `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`
- `apps/web/src/lib/continuity-review-panel.ts`
- 可新增纯展示 / 状态 helper，例如
  `apps/web/src/lib/continuity-revision-candidate-view.ts`
- 新增或更新 web 单测
- 新增或更新 Playwright E2E
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- R-C route、R-A / R-B 服务、mock 或 Agent 输出；
- migration / 表 / 列 / 触发器 / CHECK；
- `apps/web/src/lib/api.ts` 的 R-C DTO / parser / fetch 语义；
- Q-A / Q-B / Q-C disposition 语义；
- `chapter_candidates` / `chapter_versions` / 正式正文；
- Story Bible / Entity / WorkSetting；
- Worker / Coordinator / Runtime / ToolWorkflow；
- 自动采纳、自动写回、自动处置或自动重试。

## 页面契约

### 入口门禁

每条 issue 独立判断，只有同时满足以下条件才可显示
`生成修订候选`：

- continuity review 面板已 `ready`；
- 当前 run 为 `succeeded`；
- 当前 run `passed=false`；
- issue 的 `disposition=null`；
- 该 issue 的修订候选 GET 明确返回
  `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`。

不得把 5xx、401、403、网络失败或畸形响应误判为“尚无候选”。
读取失败时只显示局部错误和“重新读取”，不得显示生成按钮。

`disposition` 已为 `handled` / `ignored` 时：

- 永不显示生成按钮；
- 若已有修订候选，仍可按 R-C GET 只读展示；
- 不把 READY 候选自动标记为已处理 / 忽略。

### 候选读取与展示

- 只调用 R-C `fetchContinuityRevisionCandidate`；
- issue / run / candidate 归属变化后必须重新读取；
- 每个 issue 独立 state，不能串用同 run 其它 issue 的候选；
- 展示字段只使用 R-C 20 字段 DTO 中适合作者查看的内容：
  `changeSummary`、`addressedIssueEvidence`、`content`、
  `wordCount`、`createdAt`；
- `sourceRevisions` 只显示“七类来源已锁定”等摘要，不展开数据库字段；
- 不显示 prompt、raw response、Key、Cookie、租约或内部 digest；
- `content` / summary / evidence 一律纯文本渲染，禁止
  `dangerouslySetInnerHTML`；
- 不把正文、summary、evidence、id 以外的敏感内容写入 URL、
  localStorage、sessionStorage 或日志。

### 显式生成

- 只调用 R-C `createContinuityRevisionCandidate`；
- POST body 只含 `{ runId }`；
- 按钮文案固定为 `生成修订候选`；
- 同 issue 同 tick 双击、连点只能发 1 次 POST；
- 生成中只锁当前 issue，显示 `aria-busy`，其它 issue 仍可查看；
- 201 / 200 dedup 均以真实响应替换当前 issue 的候选状态，不乐观伪造；
- 成功后按钮消失，展示候选正文、摘要、证据、字数与时间；
- 不自动采纳、不标记 issue、不跳转、不修改当前候选正文。

### 失败与竞态

稳定文案至少覆盖：

- 409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN`：
  该问题已处置；重新读取 continuity，服务端结果接管；
- 409 `CONTINUITY_REVISION_SOURCE_CHANGED`：
  来源已变化；保留页面其它内容，当前 issue 可重新读取；
- 404 `CONTINUITY_ISSUE_NOT_FOUND`：
  记录已变化；重新读取 continuity；
- 502 `MODEL_NOT_CONFIGURED`：
  模型服务未配置；不显示成功候选；
- 其它 5xx / 网络失败：
  局部失败并可重试，不清空其它 issue 或正文。

切换 candidate、重新读取 continuity、页面卸载时必须：

- 中止该页面的候选 GET / POST；
- 递增 epoch / 序号；
- 忽略迟到成功或失败，不得污染新 candidate。

### 移动端与边界

- 390×844 下长正文自然换行，不横向溢出；
- 按钮、错误、候选卡不遮挡正文 / 处置按钮；
- 页面隐藏时不得启动新的候选请求；
- 不自动轮询修订候选或 POST。

## 测试

新增纯逻辑 / 页面单测至少覆盖：

1. 未处置 + candidate 404 → 唯一生成入口；
2. 已处置 → 无入口；
3. read 5xx / 畸形响应不误显示生成入口；
4. 已有候选只读展示，按钮消失；
5. 201 / 200 dedup 一致；
6. 双击只发一个 POST；
7. issue 各自独立 state；
8. 409 issue not open / source changed 文案与重读；
9. 404 / 502 / 5xx / 网络失败局部隔离；
10. 切换 candidate / 卸载 abort；
11. 纯文本与无 URL / storage / log；
12. 移动端布局状态。

新增浏览器 E2E 至少 10 条：

1. candidate GET 404 → 显示入口；
2. 显式生成 201 → 真实 POST body `{runId}`、GET / UI 展示；
3. 200 dedup 幂等展示；
4. 同 tick 双击只发 1 次；
5. candidate GET 500 不显示生成入口；
6. 409 issue not open 重读 continuity；
7. 409 source changed 固定提示；
8. 404 / 502 / 网络失败局部可重试；
9. 切换 candidate 后旧 GET / POST 迟到不污染；
10. 已处置 issue 只读已有候选，无生成入口，390×844 不溢出且
    URL / storage 无正文。

现有 continuity review / disposition / browser E2E 不得放松。

## 灵敏度

至少两项，执行后恢复：

1. 去掉 `disposition=null` 门禁 → 已处置 issue 入口用例失败；
2. 把候选读取 5xx 当成 404 → “读取失败不显示生成入口”用例失败；
3. 可追加：去掉同 issue in-flight 锁 → 双击只一次 POST 用例失败。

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

- 无 migration；空库保持 **27 / 37 / 44 / 131**；
- 完整九段生产 E2E 从 **296** 增至至少 **306**，全部 exit 0；
- 跑后还原 `docs/screenshots`、`apps/web/next-env.d.ts` 并清理
  `.e2e-*`；不得把 E2E 产物纳入提交。

## 文档

- `docs/04`：从后续 AT-WF 编号新增候选 UI / E2E 验收；
- `docs/07`：记录 R-D 与下一张“候选采纳 / 正式版本 commit”卡；
- `docs/08`：记录 UI 门禁、请求时序与无自动写回边界；
- `docs/09`：更新能力、计数、下一步与风险；
- `CURRENT.json` 完成后写 `ready_for_review`、真实 `traeCommit`。

## 不做

- 自动生成 / 自动重试 / 自动处置 / 自动采纳；
- 修改 chapter candidate / 正式正文 / 正式版本；
- 写 Story Bible / Entity / WorkSetting；
- Worker / Coordinator / Runtime / ToolWorkflow；
- 新 migration / 表 / 列；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、UI / client / E2E 测试、
全仓、九段 E2E、空库、静态 / build、两项灵敏度、真实 POST / GET 证据与
未做项。
