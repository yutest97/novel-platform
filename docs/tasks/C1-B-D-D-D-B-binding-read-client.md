# Trae 任务卡：C1-B-D-D-D-B 绑定状态严格客户端

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-B-D-D-D-A-binding-read-api.md`
5. 读取 `apps/web/src/lib/api.ts` 中 `initializeNovelRunWork` 与现有严格 parser
6. 读取 `apps/web/app/api/novel-runs/[runId]/binding/route.ts`
7. 读取 `apps/web/test/novel-binding-read-api.test.ts`

代码基线：`9771a17`（D-D-D-A read API）。复审文档提交可位于实现与基线之间，
不改变代码基线。执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确
要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`9771a17`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只新增绑定状态读取的客户端类型、严格 parser 与 fetch 函数；不做 UI /
浏览器 E2E，不改 API、workflow 服务、DB 或正式设定写回。

## 客户端 API

在 `apps/web/src/lib/api.ts` 新增并导出：

```text
NovelRunWorkBinding
parseNovelRunWorkBinding
fetchNovelRunWorkBinding(runId, options?)
```

函数调用：

```text
GET /api/novel-runs/:runId/binding
```

作者身份由 same-origin 会话提供；runId 只放路径；支持可选 `AbortSignal`。
不得发送 query、body、`authorId`、`workId`、provider、model 或 prompt。

## 请求本地校验

- runId 必须是 UUID；缺失、非字符串、畸形时抛
  `ApiError('VALIDATION_FAILED', 400)`，不调用 `fetch`；
- 使用现有 `apiRequest`，不复制认证与错误响应实现；
- 不写 URL 查询参数、localStorage、日志或审计。

## 响应严格 parser

成功响应必须恰好 6 字段：

```text
bindingId
runId
workId
chapterOutlineArtifactId
chapterOutlineRevisionNo
boundAt
```

规则：

- 未知字段、缺失字段、数组 / null / 非 object 全部拒绝；
- `bindingId` / `runId` / `workId` / `chapterOutlineArtifactId` 必须是 UUID；
- `chapterOutlineRevisionNo` 必须是正整数；
- `boundAt` 必须是可解析时间戳字符串；
- 成功响应只接受 HTTP **200**；
- 返回对象必须重新构造为 6 字段白名单；
- 任何畸形成功响应收敛 `ApiError('INTERNAL_ERROR', status)`，不回显正文。

## 错误映射

- `NOVEL_RUN_WORK_BINDING_NOT_FOUND` 404 原样保留；
- 401 `UNAUTHENTICATED`、403 `FORBIDDEN` 原样保留；
- 未知错误码与畸形错误体收敛 `INTERNAL_ERROR`；
- 不把 Prisma、SQL、prompt、provider、model、租约或正文写入错误文案。

## 测试

新增 `apps/web/test/novel-binding-read-client.test.ts`，至少覆盖：

1. 合法 200 → 严格 6 字段结果；
2. URL、method、Accept / same-origin / no-store 与无 body；
3. `AbortSignal` 原样透传；
4. runId 缺失、畸形、非字符串 → 本地 400 且 fetch 0 次；
5. 401 / 403 稳定码保留；
6. 404 `NOVEL_RUN_WORK_BINDING_NOT_FOUND` 保留；
7. 未知 / 缺失字段、错误类型、非 UUID、非法 revision / 时间戳 → `INTERNAL_ERROR`；
8. 非 200 的 2xx 不按成功解析；
9. 畸形成功响应不回显响应正文。

## 灵敏度

必须实际执行并恢复：

1. 让 parser 忽略未知字段 → 未知字段相关用例失败；
2. 临时接受任意 2xx → 202 / 204 用例失败。

恢复后新增测试文件全绿。

## 验证

```text
pnpm --filter @novel/web test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm --filter @novel/web test:e2e
git diff --check
git show --check
```

必须：

- web 从 **878** 起，全量从 **2078** 起；
- workflow **882** 不变；
- 七段既有 E2E **241** 回归；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 不新增 UI / 页面 / 浏览器 E2E；
- 不写正式 Entity / WorkSetting / Chapter / 正文。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的 client 契约、错误映射、测试数、
风险与下一步。

## 不做

- UI / 页面 / 绑定按钮 / 自动绑定入口；
- 新 E2E；
- HTTP API / workflow 服务 / DB / migration 改动；
- Work 自动创建、改绑、删除 binding；
- 正式 Entity / WorkSetting / Chapter / 正文写回；
- Coordinator / Runtime / ToolWorkflow；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、函数与 DTO、测试数、七段 E2E、
空库、静态检查、build、两项灵敏度与未做项。
