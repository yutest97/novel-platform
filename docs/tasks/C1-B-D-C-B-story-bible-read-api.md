# Trae 任务卡：C1-B-D-C-B Story Bible 只读 HTTP API

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/08-workflow-and-agents.md` 第 36.27 / 36.27.1 节
5. `packages/workflow/src/novel/story-bible-service.ts`
6. `apps/web/app/api/works/[id]/settings/route.ts`
7. `apps/web/src/auth-http.ts` / `apps/web/src/work-guard.ts`

代码基线：`0c463a7`（C1-B-D-C-A-REV-01 本地复审通过）。执行方：Trae。
工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡只做 Story Bible 的**只读 HTTP API**，预计 4 个 route 文件 +
1 个 API 测试文件；不新增 migration，不做 revision POST、client parser、UI 或 E2E。

## 边界

新增仅作者可访问的 GET：

```text
GET /api/works/:workId/story-bible
GET /api/works/:workId/story-bible/versions
GET /api/works/:workId/story-bible/versions/:versionNo
GET /api/works/:workId/story-bible/nodes?versionNo=N
```

语义：

- `story-bible`：当前 manifest；
- `versions`：manifest 列表，`versionNo DESC`；
- `versions/:versionNo`：指定历史 manifest；
- `nodes`：指定版本的完整 nodes；省略 `versionNo` 时读当前版本。

不提供写入口、不自动 projection、不创建 Work / 绑定 / Story Bible。

## 服务适配

允许在 workflow 增加一个最小的 work → Story Bible 解析 reader，例如

```text
readStoryBibleByWork(db, { authorId, workId })
```

只返回当前 `StoryBibleManifestView`。要求：

- `workId` 畸形、其他作者、无 Story Bible 统一
  `NOVEL_STORY_BIBLE_NOT_FOUND` 404；
- 使用 `workId + authorId` 定位，不接受请求体 / query 自报 author；
- 不用客户端提供的 `storyBibleId` 换取跨 Work 读取；
- 不复制既有 reader 的业务校验。

顺手修正 `story-bible-service.ts` 顶部仍只描述 D-B / v1 的过时文件头注释，
只改注释，不改行为。

## HTTP 契约

所有路由：

- `runtime = 'nodejs'`、`dynamic = 'force-dynamic'`；
- GET 不要求 Origin；但必须 `requireAuthorSession`；
- 未登录 401，管理员 403，跨作者 / 不存在 / 无 Story Bible 统一 404；
- 使用 `authJson`，天然 `cache-control: no-store`；
- 其它异常走 `authErrorResponse`，不得回显 SQL、prompt、provider 或内部字段。

manifest DTO 白名单：

```text
storyBibleId
authorId
workId
bindingId
currentVersion
createdAt
updatedAt
version:
  storyBibleId
  versionNo
  sourceDigest
  sources:
    concept / world / characters / plot /
    master_outline / volume_outline / chapter_outline
  createdAt
```

nodes DTO 白名单：

```text
storyBibleId
versionNo
sourceDigest
nodes:
  nodeId
  nodeType
  nodeKey
  parentKey
  ordinal
  title
  body
  metadata
  createdAt
```

不得返回 prompt、provider、model、raw response、租约、服务内部错误、
其它 Work / run / artifact content。

## 输入 / 错误

- `workId`、`versionNo` 只来自 path / query；
- `versionNo` 必须正整数；畸形值统一 `VALIDATION_FAILED` 或与现有 API
  一致的 400，不得落到 Prisma 500；
- `nodes` query 只接受 `versionNo`，未知 query key 拒绝；
- 跨作者与不存在保持同一错误体，不能借 404 / 409 差异探测资源；
- 读取失败零写入。

## 测试

在 `apps/web/test/story-bible-read-api.test.ts`（或同目录既有 API 测试模式）
新增 9–12 条真实 PostgreSQL / route handler 用例：

1. 作者可读当前 manifest，DTO 白名单与数据库一致；
2. 作者可读 `[2,1]` 版本列表，顺序与白名单正确；
3. 可读指定 v1 / v2 manifest；
4. `nodes` 省略 versionNo 读当前版本；
5. `nodes?versionNo=1` 读历史版本，v1 / v2 不串内容；
6. 畸形 workId / versionNo / 未知 query 不产生 500；
7. 未登录 401、管理员 403；
8. 跨作者 / 不存在 / Work 存在但无 Story Bible 均统一 404；
9. 响应不含 prompt / provider / model / raw response / lease；
10. 所有读取不改变 header / version / node / artifact / Work 行数。

不新增浏览器 E2E。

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

必须：

- 无 migration；空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 全量单测从 **1824** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 至少两项灵敏度：
  1. 去掉 `workId + authorId` 归属条件 → 跨作者用例失败；
  2. 把 nodes 的 version 选择改为总是 current → 历史 v1 用例失败；
- 恢复后对应测试和全量检查重新全绿。

## 文档

更新：

- `docs/04`：新增只读 API 验收编号；
- `docs/08`：4 个 GET、DTO 白名单与 404 / 401 / 403；
- `docs/09`：能力、测试数、风险、下一步；
- `docs/07`：C1-B-D-C-B 状态与 revision POST / UI 边界。

## 不做

- revision POST / `createStoryBibleRevision` HTTP 接入；
- web `api.ts` client parser / UI / 版本历史 / diff / 撤销 / 恢复；
- 自动投影、Work / binding 创建或修改；
- Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 新 migration / 表 / 列 / 触发器；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 4 个 GET 的鉴权 / DTO / 错误语义；
- 全量单测、六段 E2E 回归、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
