# Trae 任务卡：C1-B-D-C-D Story Bible web client 与严格 parser

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/08-workflow-and-agents.md` 第 36.27.2 / 36.27.3 节
5. `apps/web/src/lib/api.ts` 中 Concept / Characters / Outline 的严格 parser 与 fetch
6. `apps/web/test/novel-outline-client.test.ts`

代码基线：`d531da9`（C1-B-D-C-C-REV-01 本地复审通过）。执行方：Trae。
工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡只做 web API client / 严格 DTO parser / fetch / revision request builder；
预计 `api.ts` + 1 个纯单测文件。不做页面、UI 状态机或浏览器 E2E。

## 类型

在 `apps/web/src/lib/api.ts` 增加：

```text
StoryBibleSourceRef
StoryBibleSources
StoryBibleVersion
StoryBibleManifest
StoryBibleNodeType
StoryBibleNode
StoryBibleNodes
StoryBibleRevisionNodeInput
StoryBibleRevisionRequest
StoryBibleRevisionResult
```

`StoryBibleNodeType` 必须冻结为服务端 16 类白名单，不从运行时响应扩宽。

## 严格 parser

新增：

```text
parseStoryBibleSourceRef
parseStoryBibleVersion
parseStoryBibleManifest
parseStoryBibleVersions
parseStoryBibleNode
parseStoryBibleNodes
parseStoryBibleRevisionResult
```

规则：

- 每层对象拒绝未知 / 缺失字段；不能 `passthrough`；
- UUID：storyBibleId / bindingId / workId / authorId / artifactId / nodeId；
- revisionNo / currentVersion / versionNo / ordinal / nodeCount：安全正整数或
  按契约 0..1,000,000；
- sourceDigest：64 位小写 hex；
- createdAt / updatedAt：可解析时间戳；解析后保持现有 API 的时间表示口径；
- `sources` 必须恰为七类：
  `concept / world / characters / plot / master_outline /
  volume_outline / chapter_outline`，不得缺失或增加；
- manifest 的 `version.storyBibleId === manifest.storyBibleId`，
  `version.versionNo === currentVersion`；
- 版本列表必须 `versionNo` 严格降序且无重复；
- nodes response 的 `storyBibleId / versionNo / sourceDigest` 必须为同一对象；
- node 字段严格 9 个：`nodeId / nodeType / nodeKey / parentKey / ordinal /
  title / body / metadata / createdAt`；
- `nodeKey` 唯一、parent 必须命中同一响应集合、禁止自指与环；
- title / body trim 非空并符合 1..200 / 1..20,000；metadata 必须 JSON object；
- revision result 严格 5 字段：`storyBibleId / versionNo / sourceDigest /
  nodeCount / deduplicated`；
- 任一矛盾或畸形成功响应收敛 `ApiError('INTERNAL_ERROR', status)`，
  不回显响应正文。

## fetch / request

新增：

```text
fetchStoryBible(workId, options?)
fetchStoryBibleVersions(workId, options?)
fetchStoryBibleVersion(workId, versionNo, options?)
fetchStoryBibleNodes(workId, versionNo?, options?)
saveStoryBibleRevision(workId, request, options?)
```

要求：

- workId 必须是 UUID；versionNo 必须是安全正整数；
- GET 使用 `credentials: 'same-origin'` 与可选 `AbortSignal`；
- POST `/revisions` 使用 `credentials: 'same-origin'`、
  `Content-Type: application/json`，只发送：

```json
{
  "expectedCurrentVersion": 2,
  "nodes": []
}
```

- 每个 node 只发送 7 个字段：
  `nodeType / nodeKey / parentKey / ordinal / title / body / metadata`；
- 不发送 authorId / storyBibleId / sources / versionNo / prompt / provider；
- POST 只接受 200 / 201 并调用 revision result parser；
- 404 `NOVEL_STORY_BIBLE_NOT_FOUND`、409
  `NOVEL_STORY_BIBLE_CONFLICT`、400 `VALIDATION_FAILED` 原样保留稳定错误码；
- 客户端自行构造的非法 workId / versionNo / request 抛
  `ApiError('VALIDATION_FAILED', 400)`，不得发请求；
- 不写 localStorage / sessionStorage、不记录正文、不把 body 放 URL。

## 测试

新增 `apps/web/test/novel-story-bible-client.test.ts`，只做纯单测 / mock fetch：

1. 合法 manifest / version / versions / nodes / revision result 全部通过；
2. 每层未知字段、缺失字段、错误类型 → `INTERNAL_ERROR`；
3. source keys 缺失 / 增加 / UUID / revisionNo / digest 非法 → 拒绝；
4. manifest currentVersion 与 version.versionNo 不一致 → 拒绝；
5. version 列表乱序 / 重复 → 拒绝；
6. node type 越界、重复 nodeKey、悬空 parent、自指、环 → 拒绝；
7. nodes 的 storyBibleId / versionNo / digest 不匹配 → 拒绝；
8. 404 / 409 / 400 稳定错误码原样保留；
9. fetch URL / method / credentials / Content-Type / signal 正确；
10. POST body 只含 expectedCurrentVersion + nodes，node 只含 7 字段；
11. 本地非法 workId / versionNo / request 不调用 fetch；
12. 畸形 JSON 成功响应不渲染半截数据。

目标 18–24 条断言型测试，避免一个巨型用例掩盖来源。

## 验证

```text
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
- web 从 **661** 起，全量从 **1847** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过（本卡无 UI）；
- 至少两项灵敏度：
  1. 移除 manifest/version 版本一致性检查 → 对应用例失败；
  2. 请求构造多带 `authorId` / `sources` 或 node 多带字段 → 请求体用例失败；
- 恢复后相关测试与全量检查重新全绿。

## 文档

更新：

- `docs/04`：新增 client parser / fetch / request 验收；
- `docs/08`：types / parser / fetch 契约；
- `docs/09`：能力、测试数、风险、下一步；
- `docs/07`：C1-B-D-C-D 状态与 UI / E2E 边界。

## 不做

- Story Bible 页面 / 编辑器 / 版本历史 UI；
- 浏览器 E2E；
- 自动 revision / 自动采纳 / 后台重写；
- decision / Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 新 migration / 表 / 列 / 触发器；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 类型、严格 parser、fetch 与请求构造；
- 全量单测、六段 E2E 回归、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
