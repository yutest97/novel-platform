# Trae 任务卡：C1-B-D-C-C Story Bible revision POST API

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/08-workflow-and-agents.md` 第 36.27.2 节
5. `packages/workflow/src/novel/story-bible-service.ts`
6. `apps/web/app/api/works/[id]/story-bible/nodes/route.ts`
7. `apps/web/test/story-bible-read-api.test.ts`

代码基线：`c3f807a`（C1-B-D-C-B 本地复审通过）。执行方：Trae。工作区除
`.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡只新增 Story Bible revision POST 路由；预计 1 个 route + 1 个 API 测试文件，
无 migration，不做 client parser / UI / E2E。

## 路由

新增：

```text
POST /api/works/:workId/story-bible/revisions
```

处理顺序：

1. `assertTrustedOrigin`；
2. `requireAuthorSession`；
3. `readJsonObject`，请求体上限 **32 * 1024 * 1024** 字符，并在有
   `Content-Length` 时先做上限检查；
4. 顶层只允许 `expectedCurrentVersion` / `nodes`；
5. 用 `readStoryBibleByWork` 按 `workId + 作者会话` 解析 storyBibleId；
6. 调用 `createStoryBibleRevision`；
7. 新版本返回 201，只读幂等返回 200。

请求体不得接受 `authorId` / `storyBibleId` / `versionNo` / `sources` /
owner 或任意 source artifact / revision。所有归属与服务端 ID 由会话与数据库推导。

## 请求契约

```text
{
  expectedCurrentVersion: positive integer,
  nodes: [
    {
      nodeType,
      nodeKey,
      parentKey,
      ordinal,
      title,
      body,
      metadata
    }
  ]
}
```

- node 仍严格 7 字段；完整节点集 1..1000；
- 其余节点 / metadata / 主动内容规则完全复用 `createStoryBibleRevision`，
  route 不复制一套宽松或不同语义；
- 未知顶层 / node 字段、空 nodes、非法 expected → `VALIDATION_FAILED` 400；
- 请求体超过上限 → `VALIDATION_FAILED` 400，不进入事务；
- 畸形 JSON / 非 object / 非 JSON Content-Type → 400。

## 响应与错误

新版本：

```text
201
{
  storyBibleId,
  versionNo,
  sourceDigest,
  nodeCount,
  deduplicated: false
}
```

同内容幂等：

```text
200
{
  storyBibleId,
  versionNo,       // current version
  sourceDigest,
  nodeCount,
  deduplicated: true
}
```

错误：

- 未登录 401；管理员 403；Origin 不可信 403；
- 畸形 workId / 跨作者 / Work 不存在 / 无 Story Bible
  `NOVEL_STORY_BIBLE_NOT_FOUND` 404；
- stale `expectedCurrentVersion` / 并发冲突 / dependency invalid → 稳定 409；
- 其它异常统一 `INTERNAL_ERROR` 500，不回显 SQL / prompt / node body；
- 全部响应 `Cache-Control: no-store`。

## 重复 query 参数收紧

顺带修正 C1-B-D-C-B 复审残余：`nodes` 路由遇到重复 `versionNo`
（如 `?versionNo=1&versionNo=2`）必须返回稳定 `VALIDATION_FAILED` 400，
不能静默取首个值。抽一个小型 query 解析 helper 或在本 route 内实现均可。

## 测试

新增 `apps/web/test/story-bible-revision-post-api.test.ts`，10–12 条真实
PostgreSQL / route handler 用例：

1. 合法完整节点集 → 201、v2、header currentVersion 推进、v1 不变；
2. 响应只含 5 个白名单字段；
3. 同内容 `expectedCurrentVersion=2` 重试 → 200、deduplicated=true、零新增；
4. stale expected → 409，header / version / node 零写入；
5. 两请求并发同 expected → 一个 201、一个 409、仅一套 v2；
6. 未知顶层字段（authorId / storyBibleId / sources / versionNo）→ 400；
7. node 未知字段 / 重复 key / 悬空 parent / 危险文本 → 400，零写入；
8. 畸形 JSON / 非 object / 非 JSON Content-Type / 超限请求 → 400；
9. 未登录 401、管理员 403、不可信 Origin 403；
10. 跨作者 / Work 不存在 / Work 无 Story Bible 统一 404；
11. source manifest 不能由请求修改，成功 v2 七类 sources 与当前版本一致；
12. `nodes?versionNo=1&versionNo=2` → 400，重复参数不会静默取首个。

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
- 全量单测从 **1833** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 至少两项灵敏度：
  1. 忽略 stale expected 改为无条件调用 → stale / 并发用例失败；
  2. 请求体保留 `authorId` / `sources` 并透传 → 越界字段用例失败；
- 恢复后对应测试和全量检查重新全绿。

## 文档

更新：

- `docs/04`：新增 POST 201/200/409/400/401/403/404 验收；
- `docs/08`：请求体、响应、Origin 与 body limit；
- `docs/09`：能力、测试数、关闭重复 query 风险 72、下一步；
- `docs/07`：C1-B-D-C-C 状态与 UI 边界。

## 不做

- web client parser / UI / 版本历史 / diff / 撤销 / 恢复；
- 自动 revision、自动采纳或后台重写；
- decision / Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 新 migration / 表 / 列 / 触发器；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 请求体 / 201/200/409 / Origin / 鉴权 / zero-write 证据；
- 重复 query 参数收紧结果；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
