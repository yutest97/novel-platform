# Trae 任务卡：C1-D-D-D-N Continuity review 显式入队 API 与客户端

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/automation/CURRENT.json`
4. 读取 `docs/tasks/C1-D-D-D-D-continuity-review-task-enqueue.md` 与 M 卡
5. 读取现有 GET continuity-review route、`continuity-review-enqueue.ts`、
   `continuity-review-view.ts`、`apps/web/src/lib/api.ts` 和章节生成 route

代码基线：以 `CURRENT.json.baseCommit` 为准（M 卡本地复审提交）。执行方：Trae。
工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡补 C1-D 链目前缺失的**作者显式请求**入口：已有入队服务、Worker 和只读结果
UI，但 HTTP / client 尚无创建 `continuity.review` 任务的入口。本卡只做 API 与
严格客户端，不做 UI 按钮 / 浏览器 E2E。不得在候选生成后自动入队或自动消耗模型
调用。

## 允许修改

- `apps/web/app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/continuity-review/route.ts`
- 新增 `apps/web/test/continuity-review-enqueue-api.test.ts`
- `apps/web/src/lib/api.ts`
- 新增或修改 `apps/web/test/continuity-review-client.test.ts`
- `packages/workflow/src/index.ts`：只导出既有入队服务与其安全类型
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- 入队服务的状态机 / 锁顺序 / 幂等语义（除仅导出）；
- Worker、WorkflowDefinition、Provider 执行、run / issue 持久化；
- 候选、章节、Reviewer、Story Bible、Entity / WorkSetting；
- 数据库、migration、`artifact-approval.ts`；
- 页面 UI 或浏览器 E2E。

## HTTP 契约

在现有
`POST /api/works/:workId/chapters/:chapterId/candidates/:candidateId/continuity-review`
增加创建入口（GET 保持只读不变）。

请求顺序：

1. 可信 Origin；
2. 作者会话；
3. 三个路径 id 统一 UUID 校验；
4. 小请求体严格解析；
5. 解析服务端 Provider 配置；
6. 调用既有 `enqueueNovelChapterCandidateContinuityReview`。

请求体只允许：

```json
{ "requestId": "<uuid>" }
```

- `requestId` 必填、UUID、统一小写；未知字段 / 空 body / 超长 body → 400
  `VALIDATION_FAILED`；
- `authorId` / `provider` / `model` / `maxChapters` / task 状态均不得由请求体
  控制；
- provider / model 只由服务端 `MODEL_PROVIDER` / `MODEL_NAME`（或现有等价
  Provider 配置解析）得到；
- 不调用 Provider，只创建 generation task。

响应：

- 首次创建 → 201 `{ "taskId": "<uuid>", "created": true }`
- 同 requestId / 同 candidate fingerprint → 200 `{ "taskId": "<同 uuid>", "created": false }`
- invalid body / path → 400 `VALIDATION_FAILED`
- 未登录 401；管理员 / 无效作者 403
- Work / Chapter / Candidate 不存在、跨作者、跨章节、adopted、从未属于当前
  candidate → 既有安全 404（不得泄漏存在性）
- 同 requestId 不同 fingerprint → 409 `TASK_REQUEST_CONFLICT`
- 全部响应 `Cache-Control: no-store`；不返回正文、snapshot、prompt、provider
  Key、Worker 信息。

## Client 契约

在 `apps/web/src/lib/api.ts` 增加：

```text
requestContinuityReview(workId, chapterId, candidateId, requestId, { signal? })
```

- 四个参数本地校验；work / chapter / candidate / requestId 非法时不发 fetch；
- 只发同源 POST，body 恰好 `{ requestId }`，`credentials: 'same-origin'`；
- 只接受 200 / 201；
- 响应必须严格恰为 2 字段：`taskId` UUID、`created` boolean；
- 200 强制 `created=false`，201 强制 `created=true`，否则
  `INTERNAL_ERROR`；
- 401 / 403 / 404 / 409 稳定码原样保留；未知 2xx / 畸形响应收敛
  `INTERNAL_ERROR`，不回显响应正文；
- 不写 localStorage / sessionStorage / URL / 日志，不影响现有 GET / 轮询契约。

## 测试

至少新增：

1. 合法请求：201、created=true、taskType / chapter / provider / model /
   inputSnapshot 正确；
2. 同 requestId 重试：200、created=false、同 taskId、无新任务；
3. malformed JSON / 空 body / 未知字段 / requestId 非 UUID → 400 且零写入；
4. 路径 UUID 非法 → 400 且零写入；
5. 未登录 401、管理员 403；
6. 跨作者 Work / Chapter / Candidate → 统一 404；
7. Candidate 被 adopted 后首次 requestId → 404；
8. 同 requestId 不同 candidate fingerprint → 409；
9. Provider 配置不可用 → 稳定配置错误，不创建任务；
10. 响应与数据库 snapshot 不含正文 / prompt / prompt Key / lease / Worker；
11. client 本地非法参数零请求；
12. client 成功 201 / 200 严格解析与 created 一致性；
13. client 2xx 畸形、未知字段、taskId 非 UUID、created 不匹配 → INTERNAL_ERROR；
14. client 401 / 403 / 404 / 409 稳定码保留，POST 形状与 signal 透传正确。

使用真实 PostgreSQL route handler 测试；不依赖浏览器或真实模型。

## 灵敏度

至少两项，执行后恢复：

1. 去掉 `created` 与 HTTP 201 / 200 的一致性检查 → 客户端对应用例失败；
2. 去掉 Candidate 当前状态 / 归属门禁 → adopted 或跨章节用例失败并产生任务。

## 验证

```text
pnpm --filter @novel/web test -- test/continuity-review-enqueue-api.test.ts
pnpm --filter @novel/web test -- test/continuity-review-client.test.ts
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

基线：workflow **1303**、web **981**、worker **75**、全仓 **2611**、
九 E2E **271**、空库 **25 / 35 / 40 / 121**。本卡预计增加 web / workflow
收集数但可能不增加实际 workflow 用例；无 migration。E2E 只回归，不新增用例。

## 文档

- `docs/04` 新增验收编号从 `AT-WF-824` 开始；
- `docs/07` 记录 N 状态；
- `docs/08` 记录显式入队 API / client 契约与“不自动入队”决策；
- `docs/09` 更新能力、测试数、风险与下一步 UI / 浏览器 E2E 卡。

## 不做

- UI 按钮 / 自动触发 / 候选生成后自动审阅；
- 问题处置、采纳、写回、重试任务；
- Worker / Provider 执行逻辑；
- Story Bible / Entity / WorkSetting；
- migration / RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报真实提交号、HEAD、工作区、API / client、测试、两项
灵敏度、全仓 / E2E / 空库、静态检查、build 与未做项。
