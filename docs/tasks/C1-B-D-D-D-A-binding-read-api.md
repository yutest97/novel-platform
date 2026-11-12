# Trae 任务卡：C1-B-D-D-D-A 绑定状态只读 API

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-B-D-D-A-binding-projection-service.md`
5. 读取 `docs/tasks/C1-B-D-D-B-binding-projection-api.md`
6. 读取 `packages/workflow/src/novel/work-binding-service.ts`
7. 读取现有 novel run 只读 route 与 route-handler 测试

代码基线：`ae7a774`（D-D-C client）。复审文档提交可位于实现与基线之间，
不改变代码基线。执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确
要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`ae7a774`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只新增一个作者会话下的只读 GET API；不做 client / UI / 新浏览器 E2E，
不改 workflow 服务、数据库或正式设定写回。

## Endpoint

```text
GET /api/novel-runs/:runId/binding
```

作者身份只取会话，调用：

```text
readWorkBindingByRun(db, {
  authorId: session.user.id,
  runId,
})
```

GET 不要求不可信 Origin 拦截，不接受 `authorId` / `workId` / provider / model
等 query 或 body 参数。

## 响应

成功 **200**，只返回 6 字段：

```text
bindingId
runId
workId
chapterOutlineArtifactId
chapterOutlineRevisionNo
boundAt
```

要求：

- UUID 字段必须是 UUID；revision 为正整数；`boundAt` 为可解析时间戳；
- 不返回 workflow 服务视图中的 `authorId` / `deduplicated`；
- 不返回 prompt / provider / model / lease / stateSummary / artifact 内容 /
  Work 正文或任何数据库细节；
- `Cache-Control: no-store`；
- 读取零写入，不写 audit / 日志 / Story Bible / Entity / WorkSetting。

## 权限与 404

- 未登录 401；
- 管理员 / 非作者会话 403；
- run 不存在、无 binding、跨作者、畸形 runId 统一
  **404 `NOVEL_RUN_WORK_BINDING_NOT_FOUND`**；
- 任何错误只返回 `{ error }`，不返回部分 DTO；
- 不新增与底层含义重叠的新错误码。

## API 测试

新增 `apps/web/test/novel-binding-read-api.test.ts`，至少 8 条真实 PostgreSQL /
route handler 用例：

1. 当前作者已有 binding → 200，恰好 6 字段且值与库一致；
2. 响应不出现 authorId / deduplicated / prompt / provider / model / 正文；
3. 未登录 401；
4. 管理员 403；
5. 随机 runId → 404 统一错误体；
6. 畸形 runId → 404，不下降到 500 / 400；
7. 跨作者 run → 404；
8. 合法 run 但尚无 binding → 404；
9. 读取前后 binding / artifact / run/v1 / Story Bible 计数与状态不变；
10. `Cache-Control: no-store`。

测试可使用现有正式服务构造 completed run、approved Chapter Outline、Work 与
binding；不得直接放宽数据库约束。

## 灵敏度

必须实际执行并恢复：

1. 临时移除按 run 读取的 `authorId` 过滤 → 跨作者用例失败；
2. 临时把 `authorId` 或 `deduplicated` 加入响应 → DTO 白名单用例失败。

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

- web 从 **868** 起，全量从 **2068** 起；
- workflow **882** 不变；
- 七段既有 E2E **241** 回归；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 不新增 client / UI / 浏览器 E2E；
- 不写正式 Entity / WorkSetting / Chapter / 正文。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的 endpoint、DTO、404、测试数、风险与下一步。

## 不做

- client parser / fetch；
- UI / 页面 / 自动绑定入口 / 新 E2E；
- 初始化 POST、workflow 服务、DB / migration 改动；
- Work 自动创建、改绑、删除 binding；
- 正式 Entity / WorkSetting / Chapter / 正文写回；
- Coordinator / Runtime / ToolWorkflow；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、endpoint、6 字段 DTO、404、
零写入证据、测试数、七段 E2E、空库、静态检查、build、两项灵敏度与未做项。
