# Trae 任务卡：C1-B-D-D-C 绑定初始化严格客户端

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-B-D-D-B-binding-projection-api.md`
5. 读取 `apps/web/app/api/novel-runs/[runId]/bind-work/route.ts`
6. 读取 `apps/web/test/novel-bind-work-api.test.ts`
7. 读取 `apps/web/src/lib/api.ts` 现有严格 parser / fetch 模式

代码基线：`58c98f0`（D-D-B API）。复审文档提交可位于实现与基线之间，不改变代码基线。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `58c98f0`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只新增绑定初始化的客户端类型、严格 parser 与 fetch 函数；不做页面 / UI /
浏览器 E2E，不改 API、workflow 服务、数据库或正式设定写回。

## 客户端 API

在 `apps/web/src/lib/api.ts` 新增并导出：

```text
NovelRunWorkInitializationResult
parseNovelRunWorkInitializationResult
initializeNovelRunWork(runId, workId, options?)
```

`initializeNovelRunWork` 调用：

```text
POST /api/novel-runs/:runId/bind-work
```

请求体只能为：

```json
{
  "workId": "uuid"
}
```

不得发送 `authorId`、`runId`、`artifactType`、provider、model、prompt 或其它字段。
`runId` 放路径，身份由 same-origin 会话提供。支持可选 `AbortSignal`。

## 请求本地校验

- `runId` / `workId` 必须是 UUID；缺失、非字符串、畸形时不调用 `fetch`；
- 本地非法输入抛稳定 `ApiError('VALIDATION_FAILED', 400)`；
- 正文不进 URL、localStorage、日志或审计；
- 使用现有 `apiRequest` / 错误解析模式，不复制认证与错误响应实现。

## 响应严格 parser

成功响应必须恰好为 6 字段：

```text
bindingId
bindingDeduplicated
storyBibleId
versionNo
versionDeduplicated
nodeCount
```

规则：

- 未知字段、缺失字段、数组 / null / 非 object 全部拒绝；
- `bindingId` / `storyBibleId` 必须是 UUID；
- 两个 dedup 字段必须是 boolean；
- `versionNo` 必须是整数 **1**（本接口只初始化 v1）；
- `nodeCount` 必须是正整数；
- 成功响应只接受 HTTP **200 / 201**；
- 外层函数只传 6 字段白名单，不把其它属性扩散给调用方；
- 任何畸形成功响应收敛为 `ApiError('INTERNAL_ERROR', status)`，不回显正文。

## 错误映射

- 保留服务端 `VALIDATION_FAILED` / `UNAUTHORIZED` / `FORBIDDEN` /
  `NOVEL_RUN_NOT_FOUND` / `WORK_NOT_FOUND` /
  `NOVEL_RUN_NOT_COMPLETED` / `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED` /
  `NOVEL_RUN_ALREADY_BOUND` / `WORK_ALREADY_BOUND` /
  `NOVEL_RUN_WORK_BINDING_CONFLICT` /
  `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID` 等既有稳定码；
- 200 / 201 之外的“成功形态”或未知响应不得伪造成功；
- 不把 Prisma、SQL、prompt、provider、model、租约或正文写入客户端错误文案。

## 测试

新增 `apps/web/test/novel-bind-work-client.test.ts`，至少覆盖：

1. 首次 201 → 严格 6 字段结果；
2. 幂等 200 → dedup 字段原样返回；
3. URL、method、Content-Type、same-origin 与 body 仅 `{workId}`；
4. `AbortSignal` 原样透传；
5. runId / workId 缺失、畸形、非字符串时本地 400 且 fetch 0 次；
6. 401 / 403 稳定码保留；
7. run / Work 404 稳定码保留；
8. run 未完成 / 冲突 / dependency invalid 等 409 稳定码保留；
9. 未知 / 缺失字段、错误字段类型、非 UUID、非法 versionNo / nodeCount → `INTERNAL_ERROR`；
10. 非 200 / 201 响应不得按成功解析；
11. 畸形成功响应不回显响应正文。

## 灵敏度

必须实际执行并恢复：

1. 让 parser 忽略未知字段 → 未知字段用例失败；
2. 临时只接受 201、拒绝 200 → 幂等 200 用例失败。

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

- web 从 **852** 起，全量从 **2052** 起，新增测试不得减少既有数量；
- workflow **882** 保持不变；
- 七段既有 E2E **241** 回归；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 不新增 UI / 页面 / 浏览器 E2E；
- 不写正式 Entity / WorkSetting / Chapter / 正文。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的 client 契约、错误映射、测试数、
风险与下一步。

## 不做

- UI / 页面 / 按钮 / 自动绑定入口；
- 新 E2E；
- HTTP API / workflow 服务 / DB / migration 改动；
- Work 自动创建、改绑、删除绑定；
- 正式 Entity / WorkSetting / Chapter / 正文写回；
- Coordinator / Runtime / ToolWorkflow；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、函数与 DTO、测试数、七段 E2E、
空库、静态检查、build、两项灵敏度与未做项。
