# Trae 任务卡：C1-D-D-D-R-C Continuity 修订候选 API 与 strict client

## 前置

- R-A 修订 Agent / 内存 preview 已通过；
- R-B 独立 append-only 修订候选表、幂等、source-stale 重验和数据库
  guard 已通过；
- 当前修订候选没有 HTTP / client / UI 入口。

本卡只补作者会话下的 HTTP API 和严格 web client：

- `POST` 由作者显式创建修订候选，服务端调用现有 R-B 核心；
- `GET` 读取该 issue 的最新候选；
- 不渲染页面、不自动创建 Work / 正文 / 正式版本；
- 不接 Worker / Coordinator / Runtime / ToolWorkflow。

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/automation/CURRENT.json`
5. 读取 `R-A`、`R-B`、`R-B-REV-01` 卡
6. 读取现有 continuity GET / disposition route、web `api.ts`、
   `continuity-review-view.ts`、R-B candidate service / migration 与 route
   handler / strict client 测试模式

代码基线：以 `CURRENT.json.baseCommit` 为准。
执行方：Trae。
工作区除 `.tmp/` 外必须干净；不得推送远端。

## 允许修改

- 新增修订候选 read service（如需要）：
  `packages/workflow/src/novel/continuity-revision-candidate-read.ts`
- `packages/workflow/src/index.ts`（仅必要导出）
- `packages/auth/src/errors.ts`（仅本卡明确错误码）
- 新增两个 route：
  `GET|POST /api/works/:workId/chapters/:chapterId/candidates/:candidateId/`
  `continuity-review/issues/:issueId/revision-candidate`
- `apps/web/src/lib/api.ts`
- 新增 route / strict client 测试
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- R-A Agent / Mock 输出语义；
- R-B migration / candidate 表 / insert guard / append-only；
- Q-A / Q-B / Q-C disposition 语义；
- 页面、UI、浏览器 E2E；
- 原 `chapter_candidates` / `chapter_versions` / 正式正文；
- Story Bible / Entity / WorkSetting；
- Worker / Coordinator / Runtime / ToolWorkflow；
- 自动采纳 / 自动处置 / 自动写回。

## HTTP 契约

路径：

```text
/api/works/:workId/chapters/:chapterId/candidates/:candidateId/
continuity-review/issues/:issueId/revision-candidate
```

### POST

请求体必须恰好：

```ts
{
  runId: uuid
}
```

- author 只来自会话；provider / model 只来自服务端配置；
- 严格可信 Origin、会话、UUID、JSON object、顶层 exact keys；
- 未知字段、数组 / null、畸形 UUID → 400 `VALIDATION_FAILED`；
- 首次创建 → 201；
- 同 issue + 同 source snapshot 幂等 → 200，
  `deduplicated=true`；
- issue 已处置 → 409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN`；
- 生成期间来源变化 → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`；
- issue / run / candidate / Work / Chapter 不匹配、跨作者、旧 run →
  404 `CONTINUITY_ISSUE_NOT_FOUND`；
- 401 / 403 / trusted Origin 遵循现有 route；
- 不接收正文、prompt、provider、model、requestId 或 authorId；
- 响应体恰为 R-B candidate DTO 的 20 个字段（见右）；
- 全部 `Cache-Control: no-store`。

模型调用只允许通过 R-B `createNovelContinuityRevisionCandidate`；
route 不自行重写 Provider / source digest / 幂等逻辑。

### GET

- 读取同 issue 下最新一条修订候选；
- author / Work / Chapter / candidate / issue 归属校验；
- 没有候选 → 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`；
- 返回同一 20 字段 DTO，`deduplicated` 固定为 `false`（读取不是幂等命中）；
- 404 / 401 / 403 / no-store；
- 只读，不调用 Provider，不写任何表。

本卡唯一新增错误码：

```text
CONTINUITY_REVISION_CANDIDATE_NOT_FOUND = 404
```

## DTO

严格 20 字段：

```ts
{
  candidateId,
  workId,
  chapterId,
  sourceCandidateId,
  sourceRunId,
  sourceIssueId,
  sourceSnapshotDigest,
  contentDigest,
  content,
  wordCount,
  addressedIssueEvidence,
  changeSummary,
  storyBibleId,
  storyBibleVersionNo,
  sourceRevisions,
  status: 'candidate',
  provider,
  model,
  createdAt,
  deduplicated
}
```

- UUID / digest / 时间戳严格；
- `wordCount` 正安全整数；
- `sourceRevisions` 恰 7 项，类型集合、UUID、正整数 revision；
- `status='candidate'`；
- content 1..200000、summary 1..1000；
- 未知字段 / 缺失字段 / Symbol 键拒绝；
- 不回显 prompt / raw response / Key / Cookie / 租约 / DB snapshot。

## Web client

在 `api.ts` 新增严格 types / parsers / 函数：

```ts
fetchContinuityRevisionCandidate({
  workId, chapterId, candidateId, issueId, signal?
})

createContinuityRevisionCandidate({
  workId, chapterId, candidateId, issueId, runId, signal?
})
```

- 所有 UUID 本地校验，非法时零请求；
- GET / POST 都 `credentials: 'same-origin'`、支持 signal；
- POST body 恰好 `{ runId }`；
- GET 只接受 200；POST 只接受 200 / 201；
- POST 200 必须 `deduplicated=true`，201 必须 false；
- GET 的 `deduplicated` 必须 false；
- 严格 parser 任一畸形 → `INTERNAL_ERROR`，不回显正文；
- 保留 400 / 401 / 403 / 404 / 409 稳定码；
- 不写 URL / localStorage / sessionStorage / 日志。

本卡不新增页面按钮或 React 状态。

## Read service

如 route 直接使用 R-B 表读取，必须抽成服务：

```ts
readLatestNovelContinuityRevisionCandidate(db, {
  authorId,
  workId,
  chapterId,
  sourceCandidateId,
  issueId
})
```

- `RepeatableRead`；
- Work 属于 author；
- Chapter / candidate / issue 同链；
- `ORDER BY created_at DESC, id DESC LIMIT 1`；
- 只读，不检查 disposition（已处置先打开页仍可查看既有候选）；
- 返回同 DTO 内容，标记 `deduplicated=false`；
- 畸形 UUID `VALIDATION_FAILED`；不存在 / 跨作者统一
  `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` 404；
- 不返回 DB 原始行 / snapshot / prompt。

## 测试

新增真实 PostgreSQL route handler 测试至少：

1. POST 首次 201、no-store、20 字段、DB 恰一行；
2. 同快照重试 200 dedup，Provider 0 次，原时间 / 行不变；
3. GET latest 200、20 字段、deduplicated=false；
4. 无候选 GET 404；跨作者 / 错链统一 404；
5. 未知字段 / 非 object / 畸形 runId → 400 零 Provider 零写入；
6. 401 / 403 / trusted Origin；
7. handled / ignored → 409 issue not open；
8. source changed → 409 source changed，零写入；
9. Provider / output failure → 稳定错误、零写入；
10. POST body 不含 authorId / provider / model / prompt；
11. GET 不调用 Provider、不写任何表；
12. 既有候选即使 issue 后来处置，GET 仍可读取。

新增 strict client 测试至少：

1. GET 合法完整 DTO；
2. POST 201 / 200 合法；
3. 未知 / 缺失字段、Symbol、错误 UUID / digest / time / status；
4. sourceRevisions 七类重复 / 缺项 / 非法 revisionNo；
5. content / summary / wordCount 边界；
6. 本地非法 UUID 零请求；
7. POST URL / body / credentials 正确；
8. 200 / 201 dedup 一致性；
9. 400 / 401 / 403 / 404 / 409 稳定码；
10. GET 404 candidate not found；
11. AbortSignal 透传；
12. 不写 URL / storage / 日志。

现有 continuity route / client / panel / E2E 不得放松。

## 灵敏度

至少两项，执行后恢复：

1. GET 去掉 sourceIssueId / candidateId 归属过滤 →
   跨链读取用例失败；
2. client 去掉 200/201 dedup 一致性 →
   对应用例失败。

可追加：POST route 自行生成 provider request 而不调用 R-B service →
幂等 / source digest 用例失败。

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

- 无 migration；空库保持 **27 / 37 / 44 / 131**；
- 九段生产 E2E 保持 **296** 且全部 exit 0；
- 基线：workflow 1358 / web 1046 / worker 75 / 全仓 2731。

## 文档

- `docs/04`：从 `AT-WF-901` 开始新增 API / client 验收；
- `docs/07`：记录 R-C 与下一步 UI / E2E；
- `docs/08`：记录 route 契约、server provider 与幂等状态；
- `docs/09`：更新能力、计数、下一步、风险；
- `CURRENT.json` 完成后写 `ready_for_review`、真实 `traeCommit`。

## 不做

- UI / React 状态 / 浏览器 E2E；
- 自动采纳 / 修改正文 / 写正式版本；
- 自动处置 issue、自动重试 Provider；
- Worker / Coordinator / Runtime / ToolWorkflow / 新队列；
- Story Bible / Entity / WorkSetting 写回；
- 新 migration / 表 / 列；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、API / parser / client 测试、
全仓、九段 E2E、空库、静态 / build、两项灵敏度、幂等 / source changed /
401-403 证据与未做项。
