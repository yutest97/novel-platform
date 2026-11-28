# Trae 任务卡：C1-D-D-D-R-E-B 修订候选提交 API 与严格 client

## 前置

- R-E-A `commitNovelContinuityRevisionAsChapterVersion` 已本地复审通过；
- R-C 修订候选 GET / POST API 与 strict client 已通过；
- R-D 修订候选只读 UI 已通过；
- 正式章节版本仍 append-only，作者确认后才能新增。

本卡只补作者会话下的 HTTP API 和严格 web client：

- `POST` 显式提交一条已保存修订候选为正式章节版本；
- 不新增页面按钮或 React 状态；
- 不接 Worker / Coordinator / Runtime / ToolWorkflow。

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/automation/CURRENT.json`
5. 读取 R-A、R-B、R-C、R-D、R-E-A 卡
6. 读取 R-C route / client、chapter adopt route / client、R-E-A commit
   service / test、`auth-http`、错误响应与现有 strict DTO 模式

代码基线：以 `CURRENT.json.baseCommit` 为准。
执行方：Trae。
工作区除 `.tmp/` 外必须干净；不得推送远端。

## 允许修改

- R-E-A commit service：仅增加提交时对 expected `runId` / `issueId`
  的原子归属校验（如原有 API 未覆盖）
- `packages/workflow/test/novel-continuity-revision-commit-service.test.ts`
- 新增 POST route：
  `apps/web/app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/
  continuity-review/issues/[issueId]/revision-candidate/commit/route.ts`
- `apps/web/src/lib/api.ts`
- 新增 route / strict client 测试
- `apps/web/src/lib/chapter-workbench.ts`：仅补 `versionSourceLabel('revision')`
- `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- R-A / R-B / R-C / R-D 的 Agent、candidate 表、read service、parser / UI
  语义；
- R-E-A 的 schema / migration / 三来源约束 / 幂等语义；
- Q-A / Q-B / Q-C disposition；
- 既有 chapter adopt / human save / finalize / restore；
- 页面、浏览器 E2E、Worker / Coordinator / Runtime / ToolWorkflow；
- Story Bible / Entity / WorkSetting；
- 自动提交、自动处置、自动写回；
- 已验收并推送的历史 migration。

## HTTP 契约

路径：

```text
POST /api/works/:workId/chapters/:chapterId/candidates/:candidateId/
continuity-review/issues/:issueId/revision-candidate/commit
```

### 请求

请求体必须恰好：

```ts
{
  runId: uuid,
  revisionCandidateId: uuid
}
```

- author 只来自会话；
- 不接收 provider / model / prompt / content / authorId / requestId；
- 未知字段、数组 / null、非 object、畸形 UUID → 400
  `VALIDATION_FAILED`；
- trusted Origin / 401 / 403 遵循现有 route。

### 服务原子归属

route 调用 `commitNovelContinuityRevisionAsChapterVersion`，不得自行写版本。

commit service 在锁定 revision candidate 时还必须精确匹配：

```text
workId
chapterId
sourceCandidateId
sourceRunId = runId
sourceIssueId = issueId
author
```

任一不匹配统一 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`。
该归属校验必须与服务现有 Work 锁 / 事务在**同一原子路径**内完成，
不能使用事务外预读猜测。

issue disposition 不参与提交门禁。

### 响应

响应体严格：

```ts
{
  version: {
    versionId,
    versionNo,
    wordCount,
    chapterStatus,
    sourceCandidateId,
    revisionCandidateId,
    deduplicated
  }
}
```

- 首次提交 201，`deduplicated=false`；
- 同修订候选重放 200，`deduplicated=true`；
- `versionId / sourceCandidateId / revisionCandidateId` UUID；
- `versionNo` / `wordCount` 正安全整数；
- `chapterStatus` 非空字符串；
- `deduplicated` boolean；
- 全部 `Cache-Control: no-store`；
- 不返回正文、prompt、provider、model、Story Memory、digest、租约。

### 错误码

- 400 `VALIDATION_FAILED`
- 401 / 403 沿用现有会话 / Origin
- 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`
- 409 `CONTINUITY_REVISION_SOURCE_CHANGED`
- 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`
- 409 `CHAPTER_VERSION_CONFLICT`
- 409 `CONCURRENT_MODIFICATION`
- 500 `INTERNAL_ERROR`：畸形 / 意外错误，不回显正文

## Web client

在 `api.ts` 新增严格类型 / parser / 函数：

```ts
commitContinuityRevisionCandidate({
  workId,
  chapterId,
  candidateId,
  issueId,
  runId,
  revisionCandidateId,
  signal?
})
```

- 六个 UUID 本地校验；非法时零请求；
- 同源 POST、`credentials: 'same-origin'`、`cache: 'no-store'`；
- body 恰 `{ runId, revisionCandidateId }`；
- 只接受 200 / 201；
- 201 必须 `deduplicated=false`，200 必须 `true`；
- DTO 任一未知 / 缺失 / Symbol / 类型错误 → `INTERNAL_ERROR`，
  不回显正文；
- 400 / 401 / 403 / 404 / 409 稳定码原样保留；
- 支持 signal；
- 不写 URL / localStorage / sessionStorage / 日志。

`versionSourceLabel` 增加：

```text
ai -> AI
human -> 人工
revision -> 修订
其他 -> AI（保持现有兼容）
```

本卡不新增页面或按钮。

## 测试

新增真实 PostgreSQL route 测试至少 10 条：

1. POST 首次 201、no-store、严格 7 字段、DB 新版本；
2. 同 candidate 重放 200 dedup，版本 / 审计不增加；
3. body 恰 `{runId,revisionCandidateId}`，provider / author / 正文不可提交；
4. 未知 / 非 object / 畸形路径或 body UUID → 400 零写入；
5. 缺 / 错 Origin、401、403；
6. revision / run / issue / source candidate 任一错链 → 404 零写入；
7. issue 已 handled / ignored 仍可提交（本接口不重查 disposition）；
8. source candidate 已 adopted → 409 SOURCE_CHANGED；
9. finalized / abandoned → 409 CHAPTER_STATE_INVALID_FOR_ADOPTION；
10. service 失败 / 审计失败 → 稳定错误、零写入；
11. 响应不含正文 / marker / provider / model；
12. 既有 R-C GET 与普通 chapter adopt route 回归。

新增 strict client 测试至少 10 条：

1. 200 / 201 合法；
2. URL、body、credentials、no-store、signal；
3. 本地非法 UUID 零请求；
4. 未知 / 缺失 / Symbol / 错误字段类型拒绝；
5. 200/201 dedup 一致性；
6. 400 / 401 / 403 / 404 / 409 稳定码；
7. malformed success → INTERNAL_ERROR，不回显正文；
8. 不写 URL / storage / 日志；
9. 6 个 UUID 全部参与路径/body 校验；
10. `versionSourceLabel('revision')`。

现有 R-C / R-D / chapter adopt 测试不得放松。

## 灵敏度

至少两项，执行后恢复：

1. 去掉 commit service 的 expected `sourceIssueId` 匹配 →
   issue 错链用例失败；
2. 去掉 client 200/201 dedup 一致性 → 对应用例失败；
3. 可追加：route 事务外预读后直接提交，原子归属负例失败。

## 验证

```text
pnpm --filter @novel/workflow test
pnpm --filter @novel/web test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

- 无新 migration；空库保持 **28 / 37 / 44 / 131**；
- 九段生产 E2E 保持 **307** 且全部 exit 0；
- 跑后还原 `docs/screenshots`、`apps/web/next-env.d.ts` 并清理 `.e2e-*`；
- 不得把 E2E 产物纳入提交。

## 文档

- `docs/04`：从后续 AT-WF 编号新增 API / client 验收；
- `docs/07`：记录 R-E-B 与下一步提交按钮 UI / E2E；
- `docs/08`：记录 route、原子归属、200/201 与无正文响应；
- `docs/09`：更新能力、计数、下一步、风险；
- `CURRENT.json` 完成后写 `ready_for_review`、真实 `traeCommit`。

## 不做

- UI / React 状态 / 浏览器 E2E；
- 自动提交 / 自动采纳 / 自动处置；
- 修改正文候选或正式版本已写内容；
- Story Bible / Entity / WorkSetting 写回；
- Worker / Coordinator / Runtime / ToolWorkflow；
- 新 migration / 表 / 列；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、service / route / client 测试、
全仓、九段 E2E、空库、静态 / build、两项灵敏度、原子归属与 200/201 证据、
未做项。
