# Trae 任务卡：C1-B-D-C-A Story Bible revision 服务

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/03-data-model.md` 中 `story_bibles` / `story_bible_versions` /
   `story_bible_nodes`
5. `docs/04-acceptance-tests.md` 第 46 节
6. `docs/tasks/C1-B-D-B-story-bible-projection-core.md`
7. `packages/workflow/src/novel/story-bible-service.ts`
8. `packages/workflow/test/novel-story-bible-service.test.ts`

代码基线：`676cb63`（C1-B-D-B 本地复审通过）。执行方：Trae。工作区除
`.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡是一张原子能力卡：只完成 Story Bible 的 revision 写入、版本列表与历史读取。
预计代码改动 3–4 个文件、新增 12–16 条真实 PostgreSQL 测试；文档更新另计。

## 边界

本卡只实现：

```text
current Story Bible version
+ author complete node set
+ expectedCurrentVersion
→ append-only version N+1
→ complete node snapshot
→ history query
```

不新增 migration，不接 HTTP API、UI、Coordinator、ToolWorkflow、Entity /
WorkSetting 写回，不创建 Chapter / 正文，不做 diff、撤销或恢复。

## 服务接口

在 `packages/workflow/src/novel/story-bible-service.ts` 新增：

```text
createStoryBibleRevision
listStoryBibleVersions
```

复用并验证现有：

```text
readStoryBibleVersion
readStoryBibleNodes
```

若现有 reader 已能按 `versionNo` 读取指定历史版本，不重写签名；只补历史读取测试。

### `createStoryBibleRevision`

输入只允许：

```text
authorId
storyBibleId
expectedCurrentVersion
nodes[]
```

每个 node 只允许：

```text
nodeType
nodeKey
parentKey
ordinal
title
body
metadata
```

顶层和 node 的未知字段一律 `VALIDATION_FAILED`；不得接受
`versionNo`、source artifact / revision、owner、prompt、provider / model 或
raw response。

返回白名单：

```text
storyBibleId
versionNo
sourceDigest
nodeCount
deduplicated
```

### `listStoryBibleVersions`

输入只有 `authorId` / `storyBibleId`，按 `versionNo DESC` 返回现有
`StoryBibleVersionView[]`。只返回版本 manifest，不返回 node title / body 或 prompt。

## Node 校验

- 完整节点集 1..1000 个；不是 patch，不按 key 增量合并；
- `nodeType` 必须命中 `STORY_BIBLE_NODE_TYPES`；
- `nodeKey` trim 后 1..120 字符，同一提交内唯一；
- `parentKey` 为 null 或 trim 后非空，且必须指向同一提交节点；
- 禁止自指和 parent 环；允许根节点和无序输入，服务负责规范排序；
- `ordinal` 为 0..1,000,000 的整数；
- `title` trim 后 1..200 字符；`body` 规范化换行并 trim 后 1..20,000 字符；
- title / body / metadata 字符串值拒绝 HTML / script / `javascript:` 等主动内容；
- `metadata` 必须是 JSON object，不能是 null / array；UTF-8 规范 JSON 不超过
  4096 bytes；
- metadata 拒绝 `__proto__` / `constructor` / `prototype`，以及 prompt、provider、
  model、raw response、Key、Cookie、token、password 等敏感键；
- 所有失败统一稳定错误，不回显作者正文或 metadata。

## 事务与版本语义

1. 事务外只读 `story_bibles` 的 `work_id` 以取得锁目标；ID 畸形、跨作者或不存在
   统一 `NOVEL_STORY_BIBLE_NOT_FOUND`。
2. 单事务内先调用 `lockWork(tx, workId)`，再重读 header、current version 和
   current nodes。
3. `expectedCurrentVersion !== currentVersion` →
   `NOVEL_STORY_BIBLE_CONFLICT`，零写入。
4. 新 version 的七类 source artifact / revision 原样继承 current version；
   调用方不能修改 source manifest。
5. 对七类 sources + 完整 nodes 计算规范化内容 digest；排序必须稳定，输入数组顺序
   不影响 digest。digest 不得包含目标 `versionNo`，否则相同节点无法幂等。
6. 若当前版本 sources + nodes 的规范化 digest 与新输入相同，返回当前版本，
   `deduplicated=true`，不新增 version / node。
7. 否则创建 `versionNo = currentVersion + 1` 及完整 nodes 副本；最后更新
   header `currentVersion` / `updatedAt`。version、nodes、header 必须同事务提交。
8. 旧 version / nodes 永不改写；任意失败整体回滚。
9. 七类 source 的数据库 guard 仍必须通过；来源已不再 approved / 当前 revision
   或约束失败时映射为 `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`，零写入。
10. 并发同 `expectedCurrentVersion` 时，Work 锁后只有一个请求能创建下一版本；
    后到请求返回 stale conflict，不生成重复 version。

现有 `source_digest` 列继续保存 64 位小写 hex。v1 的旧 digest 不改写；D-C-A 从
规范化 current sources + current nodes 重新计算比较 digest，不原地修复历史行。

## 测试

在 `packages/workflow/test/novel-story-bible-service.test.ts` 或同目录新测试文件
中新增 12–16 条真实 PostgreSQL 用例，至少覆盖：

1. 修改 title / body、增加节点、删除节点、调整 ordinal → v2；
2. v2 创建后 v1 manifest / nodes 完全不变；
3. `currentVersion = 2`，版本列表严格 `[2, 1]`；
4. 同 content、`expectedCurrentVersion = 2` 重试 → `deduplicated=true`，
   三张表行数不变；
5. 旧 `expectedCurrentVersion` → conflict 且零写入；
6. 空 nodes、未知字段 / type、重复 key、空 / 超长 title / body 拒绝；
7. 悬空 parent / 自指 / parent 环拒绝；
8. metadata 非 object、超过 4096 bytes、敏感键或危险字符串拒绝；
9. `<script>` / `<img onerror>` / `javascript:` 拒绝且错误不回显原文；
10. 不传 source 字段也无法修改七类 source manifest；
11. 跨作者、不存在、畸形 Story Bible id 统一 404；
12. 两请求并发同 revision：一个成功，另一个 stale conflict，仅新增一套 v2；
13. 数据库 append-only 仍拒绝 version / node UPDATE / DELETE；
14. 失败后 header、currentVersion、version、node 均不变；
15. 不修改 binding、`novel_artifacts`、Work、Entity、WorkSetting、Chapter。

错误码优先复用现有：

```text
VALIDATION_FAILED
NOVEL_STORY_BIBLE_NOT_FOUND
NOVEL_STORY_BIBLE_CONFLICT
NOVEL_STORY_BIBLE_DEPENDENCY_INVALID
```

本卡不新增错误码，除非现有错误模型明确要求。

## 验证

```text
pnpm --filter @novel/workflow test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须报告：

- 无新增 migration；全新空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 全量单测基线从 **1804** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；本卡无 UI；
- 至少两项灵敏度：
  1. 去掉 `expectedCurrentVersion` fence → stale / 并发用例失败；
  2. 去掉 parent 环检测，或移除规范排序 / digest 幂等 → 对应测试失败；
- 灵敏度改动恢复后相关测试与全量检查重新全绿。

## 文档

更新：

- `docs/03`：完整节点集、v2+、source manifest 继承与 digest 语义；
- `docs/04`：新增 AT-WF-408 起的 revision / 历史 / 冲突 / 安全验收；
- `docs/08`：Story Bible revision 服务及边界；
- `docs/09`：能力、实际测试数、风险、下一步；
- `docs/07`：C1-B-D-C-A 状态，以及后续 API / UI 尚未开始。

## 不做

- HTTP API、decision 路由、DTO、client；
- 作者编辑 UI、历史列表 UI、diff / 撤销 / 恢复；
- Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文写回；
- RAG / 图谱；
- 新 migration / 表 / 列 / 触发器；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 新增接口、节点校验、事务 / fence / digest / 并发证据；
- 全量单测、六段 E2E 回归、空库计数、静态检查和 build；
- 两项灵敏度；
- 未做项；
- 等待复审。
