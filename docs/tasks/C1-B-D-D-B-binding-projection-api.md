# Trae 任务卡：C1-B-D-D-B Work 绑定与 Story Bible 初始化 API

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-B-D-D-A-binding-projection-service.md`
5. 读取 `packages/workflow/src/novel/binding-projection-service.ts`
6. 读取现有 novel run API / session / Origin / 错误映射实现
7. 读取 `apps/web/test` 中相邻 novel run route handler 测试

代码基线：`2473c28`（D-D-A 编排服务）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `2473c28`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只新增一个作者会话下的一次性初始化 API；不做 UI / client / E2E，不改编排
服务、binding / projection 核心、数据库或正式设定写回。

## Endpoint

```text
POST /api/novel-runs/:runId/bind-work
```

请求体严格白名单：

```json
{
  "workId": "uuid"
}
```

作者身份只取会话，不接受 `authorId` / `artifactType` / provider / model 等字段。
调用：

```text
initializeStoryBibleForRun(db, {
  authorId: session.user.id,
  runId,
  workId,
})
```

## 响应

成功只返回 D-D-A 的 6 字段 DTO：

```text
bindingId
bindingDeduplicated
storyBibleId
versionNo
versionDeduplicated
nodeCount
```

状态码：

- 首次 binding + 首次 version：**201**；
- binding 已存在或 projection 已是同 digest：**200**；
- 不得把 dedup 信息只放在 header，body 必须显式标识；
- `Cache-Control: no-store`；
- 不返回 prompt / provider / model / lease / stateSummary / artifact 内容 / 正文。

## 权限与错误

- 未登录 401；
- 管理员 / 非作者会话 403；
- 不可信 Origin 403（沿用现有 helper）；
- malformed runId / workId / body / unknown field → 400；
- run / Work 不存在、跨作者 → 统一 404；
- run 未完成、缺 approved chapter_outline、改绑 / Work 复用、projection dependency
  invalid → 稳定 409；
- 任何错误不得返回部分 DTO；
- 不把 Prisma 错误、prompt、正文或数据库细节返回客户端。

## API 测试

新增至少 12 条真实 PostgreSQL / route handler 用例：

1. 首次初始化 201 + 6 字段；
2. 完全相同重试 200 + `bindingDeduplicated=true` /
   `versionDeduplicated=true`；
3. binding 已存在但未投影 → 200 + binding dedup / version 非 dedup；
4. 未登录 401；
5. 管理员 403；
6. 不可信 Origin 403；
7. runId / workId 非 UUID / 缺失 → 400；
8. unknown body field / 非 object / 非 JSON → 400；
9. run / Work 不存在 / 跨作者 → 404 统一 body；
10. run 未完成 / 缺 approved chapter_outline → 409；
11. 改绑 / Work 复用 → 409；
12. projection dependency invalid → 409，binding 保留但响应不含 DTO；
13. 失败路径零 Story Bible 半成品；
14. 响应无敏感字段。

## 灵敏度

1. 从请求体读取 `authorId` 或忽略会话隔离 → 跨作者 / 401 用例失败；
2. 只按 binding dedup 返回 201 / 忽略 projection dedup → dedup 状态码用例失败。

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

- web 从 **838** 起，全量从 **2038** 起，workflow 从 **882** 起；
- 七段既有 E2E **241** 回归；
- 无 migration，空库 24 / 33 / 35 / 101；
- 不新增 UI / client，不写正式 Entity / WorkSetting / Chapter / 正文。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的 endpoint、状态码、错误映射、测试数与风险。

## 不做

- UI / client / 新 E2E；
- Work 自动创建；
- 跨父拖拽 / 触摸手势；
- 正式 Entity / WorkSetting / Chapter / 正文；
- Coordinator / Runtime / ToolWorkflow；
- 新 migration / 表 / 列；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、endpoint、DTO、状态码、错误映射、
全量测试、七段 E2E、空库、静态检查、build、灵敏度与未做项。
