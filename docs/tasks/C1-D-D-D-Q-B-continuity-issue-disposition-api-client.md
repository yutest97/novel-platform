# Trae 任务卡：C1-D-D-D-Q-B Continuity 问题处置 API 与 client

## 前置

Q-A 的服务核心已本地复审通过：

- disposition 只允许一次 `handled / ignored`；
- 同 decision 幂等，不同 decision 409；
- 作者、最新 run、复合外键、append-only 与数据库 guard 已锁定。

本卡只把 Q-A 服务接到作者 HTTP API 和严格 web client，不实现页面按钮。

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/automation/CURRENT.json`
4. 读取 `C1-D-D-D-I`、`C1-D-D-D-J`、`C1-D-D-D-Q-A` 卡
5. 读取现有 continuity-review route、`continuity-review-read.ts`、
   `continuity-issue-disposition-service.ts`、web `api.ts` /
   `continuity-review-view.ts` 与现有 API/client 测试

代码基线：以 `CURRENT.json.baseCommit` 为准。
执行方：Trae。
工作区除 `.tmp/` 外必须干净；不得推送远端。

## 允许修改

- `packages/workflow/src/novel/continuity-review-read.ts`
- `packages/workflow/src/index.ts`（仅必要导出）
- 新增 disposition POST route
- `apps/web/src/lib/api.ts`
- `apps/web/src/lib/continuity-review-view.ts`
- 现有 continuity read / view / panel 测试的 fixture
- 新增 route 与 client 测试
- 现有 E2E 中 continuity 响应 fixture（如因新增只读字段必须同步）
- `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- 已验收 migration、Q-A disposition 表 / 触发器 / 服务业务语义
- continuity Agent / input / output schema / Worker / 队列 / runtime
- 正文候选、正式版本、Story Bible、Entity、WorkSetting
- 页面操作 UI（本卡不加按钮）
- 自动重试 / 采纳 / 写回

## 只读 GET 契约扩展

现有：

```text
GET /api/works/:workId/chapters/:chapterId/candidates/:candidateId/continuity-review
```

`run.issues` 每项增加且仅增加：

```ts
{
  id: uuid,
  disposition: null | {
    decision: 'handled' | 'ignored',
    decidedAt: ISO-8601 string
  }
}
```

原有字段全部保留。`disposition=null` 表示尚未处置，不引入额外的 `open`
字符串状态。读取仍必须：

- 只返回当前最新 run 的 issues；
- ordinal 升序；
- Work / Chapter / Candidate / author 归属不变；
- 无匹配 disposition 时返回 `null`；
- 同一次 GET 的 task / run / issues / disposition 来自同一 RepeatableRead 快照；
- 不写任何表、不触发 Provider / task。

## 处置 POST

新增：

```text
POST /api/works/:workId/chapters/:chapterId/candidates/:candidateId/
     continuity-review/issues/:issueId/disposition
```

请求体必须恰好：

```ts
{
  runId: uuid,
  decision: 'handled' | 'ignored'
}
```

- author 只来自会话；
- 严格可信 Origin、会话、UUID、JSON object、顶层 exact keys；
- 未知字段、数组 / null、非法 decision、畸形 UUID → 400 `VALIDATION_FAILED`；
- 首次创建 → 201；
- 同 issue + 同 decision 幂等 → 200，`deduplicated=true`；
- 同 issue + 不同 decision → 409
  `CONTINUITY_ISSUE_DISPOSITION_CONFLICT`；
- issue / run / candidate / Work / Chapter 不匹配、跨作者、旧 run →
  404 `CONTINUITY_ISSUE_NOT_FOUND`；
- 响应只允许 Q-A 的 5 字段：

```ts
{
  issueId,
  runId,
  decision,
  decidedAt,
  deduplicated
}
```

- 全部 `Cache-Control: no-store`；
- 不接收 `authorId`、正文、原因、provider、model、requestId；
- 不调用 Provider、不创建 task、不改 issue / run / 正文 / 设定；
- 失败零写入。

如现有 auth / route 错误映射已覆盖无需修改；确需新增错误码时只允许最小白名单映射，
并补反例。

## Web client

更新严格类型与 parser：

- issue 必须有 `id`；
- `disposition` 必须是 `null` 或 exact `{ decision, decidedAt }`；
- decision 白名单、UUID、时间戳、未知字段全严格；
- issue `id` 唯一（同一 run 内）；
- disposition 不影响既有 run / issueCount 一致性校验。

新增：

```ts
saveContinuityIssueDisposition({
  workId,
  chapterId,
  candidateId,
  issueId,
  runId,
  decision,
  signal?
})
```

- 本地 UUID / decision 非法时零请求；
- 请求只发上述 POST，body 恰好 `{ runId, decision }`；
- `credentials: 'same-origin'`；
- 只接受 200 / 201；
- 严格解析 5 字段响应并拒绝未知字段；
- 200 必须 `deduplicated=true`，201 必须 `deduplicated=false`；
- 保留 401 / 403 / 404 / 409 稳定错误码；
- 任何畸形成功响应收敛 `INTERNAL_ERROR`，不回显服务端正文；
- 不写 localStorage / sessionStorage / URL / 日志。

## UI 边界

本卡不渲染按钮、不调用新 client、不做乐观更新。现有页面必须继续只读；
类型和 fixture 更新不得引入“已处理 / 忽略”操作入口。

## 测试

新增真实 PostgreSQL route handler 测试，至少：

1. 首次 handled → 201，5 字段，no-store，DB 恰一行；
2. 首次 ignored → 201；
3. 同 decision 重试 → 200 dedup，不刷新时间、不增行；
4. 不同 decision → 409，原决定不变；
5. cross author / wrong work / chapter / candidate / run / issue → 统一 404；
6. stale run → 404；
7. 未知字段 / 非 object / 非法 decision / 畸形 UUID → 400 零写入；
8. 401 / 403 / trusted Origin；
9. GET issues 返回正确 id / disposition null 或 decided；
10. GET 仍只返回最新 run，disposition 与 issue 一一对应；
11. 失败时 task / run / issue / candidate / chapter 零副作用。

新增纯 client 测试，至少：

1. GET 新字段合法；
2. issue id / disposition 畸形拒绝；
3. disposition decision / decidedAt 畸形拒绝；
4. save 本地非法参数零请求；
5. POST URL / body / headers 正确；
6. 201 dedup=false、200 dedup=true；
7. 未知响应字段、错误 dedup、畸形时间戳收敛 `INTERNAL_ERROR`；
8. 400 / 404 / 409 / 401 / 403 稳定码保留；
9. 请求体不含 authorId / 正文 / provider / model；
10. 不写 URL / storage / 日志。

现有 continuity read / view / panel 与 E2E fixture 同步新字段，原断言不得放松。

## 灵敏度

至少两项，恢复后全绿：

1. 去掉 GET 的 disposition join（恒 null）→ GET 已处置用例失败；
2. 去掉 client 的 200/201 dedup 一致性检查 → 对应用例失败。

可追加：让 POST 忽略 issueId 归属 → 404 矩阵用例失败。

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

- 既有九段 E2E 必须保持 **286**；
- 空库保持 **26 / 36 / 42 / 122**；
- 不新增 migration。

## 文档

- `docs/03` 说明 GET issue id / disposition 投影；
- `docs/04` 从 `AT-WF-855` 开始新增验收；
- `docs/07` / `08` 记录 Q-B；
- `docs/09` 更新当前下一步、测试计数和风险；
- `CURRENT.json` 完成后写 `ready_for_review` 与真实 `traeCommit`。

## 不做

- 页面按钮 / 编辑器 / 历史处置列表；
- 撤销 / 改判；
- 修订候选生成；
- 正文、Story Bible、Entity、WorkSetting 写回；
- Coordinator / Runtime / ToolWorkflow / Worker 改动；
- 自动重试 / 采纳 / 处置；
- 新 migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、GET / POST 契约、测试计数、
九段 E2E、空库、静态 / build、两项灵敏度与未做项。
