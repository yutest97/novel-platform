# Trae 任务卡：C1-D-D-D-R-E-C 修订候选提交 UI 与浏览器 E2E

## 前置

- R-E-A 修订候选提交服务已通过；
- R-E-B POST API / strict client 已通过；
- R-D 修订候选只读 UI 已通过；
- 正式章节版本 append-only，提交后只新增版本。

本卡只把 R-E-B client 接到章节工作台：

- 作者在已有修订候选上显式“提交为正式版本”；
- 成功后真实刷新正式版本 / 章节状态；
- 不自动提交、不自动处置 issue、不写 Story Bible / Entity / WorkSetting。

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/automation/CURRENT.json`
5. 读取 R-D、R-E-A、R-E-B 卡
6. 读取 chapter workbench 页面、现有 adopt confirm dialog、R-D candidate
   state、R-E-B client / UI tests / browser E2E 模式

代码基线：以 `CURRENT.json.baseCommit` 为准。
执行方：Trae。
工作区除 `.tmp/` 外必须干净；不得推送远端。

## 允许修改

- `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`
- `apps/web/src/lib/continuity-revision-candidate-view.ts`
- 可新增纯状态 helper
- 新增 / 更新 web 单测与 Playwright E2E
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- R-A / R-B / R-C / R-D 的 Agent、candidate、route / parser 语义；
- R-E-A schema / migration / commit service；
- R-E-B API / client DTO / body / error mapping；
- Q-A / Q-B / Q-C disposition；
- 既有 chapter adopt / human / finalize；
- Worker / Coordinator / Runtime / ToolWorkflow；
- Story Bible / Entity / WorkSetting。

## UI 契约

### 入口门禁

已有修订候选只读卡显示后，只有同时满足以下条件显示
`提交为正式版本`：

- 当前 revision candidate state=`present`；
- 当前 source chapter candidate `status='candidate'`；
- chapter 状态不是 `finalized / abandoned`；
- 当前 revision candidate 没有提交在途；
- 页面仍有当前 `runId` / `revisionCandidateId`。

issue disposition 不是门禁：

- `handled / ignored` 后仍可提交已保存候选；
- 但 UI 不因提交而自动把 issue 标记为 handled / ignored。

### 确认

点击按钮必须先显示作者确认弹窗，固定文案至少说明：

- 会新增一个 append-only 正式章节版本；
- 原章节候选会进入已采纳；
- 不会自动处理 Continuity 问题；
- 不会修改 Story Bible / Entity / WorkSetting。

取消不发请求；确认后只发一次。

### 请求

只调用 R-E-B `commitContinuityRevisionCandidate`：

```text
workId
chapterId
candidateId              路径 source candidate
issueId
runId
revisionCandidateId
```

不自行写版本、不推断 expected 字段、不发正文 / provider / model。

### 成功

201 / 200 dedup 都视为服务端成功：

- 关闭确认弹窗；
- 显示稳定成功提示（区分新建 / 已存在可选）；
- 不乐观伪造正式版本；
- 真实重新读取：
  - 当前 source chapter candidate；
  - 当前章节正式版本列表 / 选中最新版本；
  - 当前章节状态；
- source candidate 的 `adopted` 状态和 `revision` 来源标签以真实 GET 为准；
- 不自动切换其他候选、不跳转、不处置 issue；
- revision candidate 卡保留只读，不再显示提交按钮。

### 失败

固定分类：

- 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`：记录已变化，局部提示并重读当前候选 / 版本；
- 409 `CONTINUITY_REVISION_SOURCE_CHANGED`：来源已变化，局部提示并重读；
- 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`：章节已定稿 / 废弃，局部提示并重读章节；
- 409 `CHAPTER_VERSION_CONFLICT` / `CONCURRENT_MODIFICATION`：冲突提示并重读；
- 401 复用会话；
- 403 / 502 / 5xx / 网络：固定局部失败，保留确认前内容，可重试；
- 任何失败不得显示成功版本，不得修改候选正文。

### 并发与生命周期

- 同一 revision candidate 同 tick 双击只发 1 次 POST；
- 确认提交期间按钮 disabled + `aria-busy`；
- 其它 revision candidate 不受影响；
- 切换 source candidate / 重新读取 continuity / 提交成功刷新 / 卸载时
  abort 在途提交并递增 epoch；
- 迟到成功或失败完全静默，不污染新候选；
- POST 序号与现有 R-D candidate GET 序号隔离；
- 不轮询提交。

### 展示与安全

- 纯文本渲染；
- 390×844 不横向溢出；
- 不写 URL / localStorage / sessionStorage / 日志；
- 不显示正文以外的 prompt / provider / model / digest / 内部租约；
- UI 明确提示“问题仍需作者单独处理”。

## 测试

新增 helper / 页面单测至少 14 条：

1. candidate present + source candidate candidate + chapter 开放 → 显示提交入口；
2. source candidate adopted → 不显示入口；
3. finalized / abandoned → 不显示入口；
4. issue handled / ignored 仍允许提交；
5. confirm 取消零请求；
6. confirm 后 body 六项身份正确；
7. 201 / 200 dedup 成功一致；
8. 同 tick 双击一次；
9. 404 / source changed 固定提示 + 重读；
10. chapter state / version conflict / concurrent 固定提示；
11. 403 / 502 / 5xx / 网络局部可重试；
12. 提交中只锁当前 revision candidate；
13. 切换 candidate / 卸载 abort 与迟到隔离；
14. 成功后真实刷新 source candidate / versions / chapter，不处置 issue；
15. 纯文本、URL / storage / log、移动端状态；
16. 任何失败无乐观成功状态。

新增浏览器 E2E 至少 10 条：

1. 已有候选显示提交入口；
2. 点击出现确认；取消零 POST；
3. 确认 201 → POST body、真实刷新版本 / 状态；
4. 200 dedup 成功；
5. 同 tick 双击一次；
6. source changed 409 固定提示并重读；
7. chapter state / conflict 409 固定提示；
8. 404 / 502 / 5xx / 网络局部重试；
9. 切换 candidate 后迟到响应静默；
10. issue 已处置仍可提交，但不会自动改 disposition；
11. 390×844 与 URL / storage 安全。

九段 E2E 从 **307** 增至至少 **317**，全部 exit 0。

## 灵敏度

至少两项，执行后恢复：

1. 去掉 source candidate `status='candidate'` UI 门禁 → adopted 来源仍显示入口，
   对应用例失败；
2. 去掉 confirm 确认门禁 → 点击直接 POST，取消用例失败；
3. 可追加：去掉提交成功后的真实 refresh → 版本 / 状态用例失败。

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

- 无 migration；空库保持 **28 / 37 / 44 / 131**；
- 九段生产 E2E 至少 **317** 且全部 exit 0；
- 跑后还原 `docs/screenshots`、`apps/web/next-env.d.ts` 并清理 `.e2e-*`；
- 不得提交 E2E 产物。

## 文档

- `docs/04`：从后续 AT-WF 编号新增 UI / E2E 验收；
- `docs/07`：记录 R-E-C 与下一步候选提交后的阅读 / 后续工作；
- `docs/08`：记录确认、成功刷新、失败恢复与 no-auto 边界；
- `docs/09`：更新能力、计数、下一步、风险；
- `CURRENT.json` 完成后写 `ready_for_review`、真实 `traeCommit`。

## 不做

- 自动提交 / 自动处置 / 自动采纳；
- 修改提交 API / service / schema / migration；
- Story Bible / Entity / WorkSetting 写回；
- Worker / Coordinator / Runtime / ToolWorkflow；
- 新 migration / 表 / 列；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、helper / 页面单测、
浏览器 E2E、全仓、九段 E2E、空库、静态 / build、两项灵敏度、
201/200 / 409 / 404 / 502 / 网络与未做项。
