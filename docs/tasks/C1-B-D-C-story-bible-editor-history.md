# Trae 任务卡：C1-B-D-C Story Bible 编辑版本历史核心

> **已拆分，暂停执行。**本卡范围过大，拆为：
> - `C1-B-D-C-A`：Story Bible revision 服务与版本历史；
> - 后续 API 卡；
> - 后续 UI/E2E 卡。
>
> 请以 `C1-B-D-C-A-story-bible-revision-service.md` 为准。

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-B-story-bible-projection-core.md`
5. 本卡

基线：`095da9c feat(workflow): 建立 C1-B-D-B Story Bible 初始投影核心`
已完成本地复审。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。

## 边界

本卡只做 Story Bible 的编辑版本历史后端：

```text
current Story Bible version
+ author complete node set
+ expectedCurrentVersion
→ append-only version N+1
→ nodes snapshot
```

本卡不接 HTTP / UI，不写 Entity / WorkSetting，不创建 Chapter / 正文。

## 服务

新增 `createStoryBibleRevision`。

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

约束：

- 1..1000 个 node；
- `nodeType` 使用 `STORY_BIBLE_NODE_TYPES` 白名单；
- `nodeKey` 1..120，trim 非空，同提交内唯一；
- `parentKey` 可空，但必须指向同提交 node；禁止自指和 parent 环；
- `ordinal` 整数 0..1,000,000；
- `title` 1..200，`body` 1..20,000，trim 非空；
- 所有文本纯文本；拒绝 HTML / script / `javascript:` 等主动内容；
- `metadata` 必须是 object，规范 JSON ≤ 4096 bytes，只允许结构性小字段；
- 不接受 prompt、provider / model、raw response、正文候选或任意大 content。

服务要求：

- Work 级 advisory lock + 单事务；
- 锁后重读 Story Bible header、current version、current nodes；
- `expectedCurrentVersion` 必须等于 header `currentVersion`，否则
  `NOVEL_STORY_BIBLE_CONFLICT`；
- 新 version 的七类来源 manifest 继承 current version，不允许通过编辑修改；
- 对完整 node set 做规范排序与 digest；
- 若 node digest 与 current version 完全一致，返回
  `deduplicated=true`，不新增 version / node；
- 否则创建 `versionNo = currentVersion + 1`、完整 nodes 副本，最后在同一事务
  更新 `current_version`；
- 新 version / nodes append-only；旧版不变；
- 任意失败回滚 header、version、nodes；
- 同作者和不存在 Story Bible 的隔离语义保持一致；
- 不允许调用方传入 source artifact / revision 或 owner 字段。

新增只读：

```text
listStoryBibleVersions
```

按 `versionNo DESC` 返回白名单 manifest，不返回 node body 或 prompt。

现有 `readStoryBibleVersion` / `readStoryBibleNodes(versionNo)` 必须能读取历史
版本。

## 版本内容

新 version 的 `source_digest` 至少覆盖：

- 当前七个来源 artifact / revision；
- `versionNo`；
- 完整 nodes（类型、key、parent、ordinal、title、body、metadata）；
- 规范 JSON / 稳定排序。

允许作者删除某个旧 node、修改文本、调整 ordinal、增加新 node；所有变化只体现在
新 version。

## 测试

至少覆盖：

1. v1 → 编辑文本 / 新增 / 删除 / 重排 nodes → v2；旧 v1 完全不变；
2. `current_version` 推进到 2，历史版本列表 [2,1]；
3. 同 nodes 重试幂等，不新增 version / node；
4. `expectedCurrentVersion` 过期 → conflict 且零写入；
5. 空 nodes、未知 type、重复 key、空 / 超长文本、危险 HTML 拒绝；
6. parent 悬空 / 自指 / 环拒绝；
7. metadata 非 object、超 4096 bytes、含敏感大字段拒绝；
8. 编辑不能修改七类 source manifest；
9. 跨作者 / 不存在 Story Bible 统一 404；
10. 并发同 revision 请求只有一个成功，另一个 stale / dedup；
11. version / node UPDATE / DELETE 仍被数据库拒绝；
12. 失败不改变 header、当前版本或 nodes；
13. 不修改 binding、novel_artifacts、Work、Entity、WorkSetting、Chapter。

## 验证

```bash
pnpm --filter @novel/workflow test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- 预期无新增 migration，空库保持
  **24 migrations / 33 表 / 35 触发器 / 101 CHECK**；
- 六段既有浏览器 E2E **227** 回归通过（本卡无 UI）；
- 至少两项灵敏度：
  1. 去掉 `expectedCurrentVersion` fence → 并发 / stale 用例失败；
  2. 去掉 parent 环检测或 node digest 幂等 → 对应编辑 / 重复提交用例失败；
- 恢复后相关测试和全量检查重新全绿。

## 文档

更新：

- `docs/03`：编辑版本语义、完整 node set 与 source manifest 继承；
- `docs/04`：编辑 / 历史 / 冲突 / 安全验收；
- `docs/08`：编辑 revision 服务；
- `docs/09`：能力、数字、风险、决策与下一步；
- `docs/07`：C1-B-D-C-A 状态与后续 API / UI 边界。

## 不做

- HTTP API / UI / 浏览器 E2E；
- Entity / WorkSetting 投影；
- 撤销 / 恢复 / diff；
- Chapter / 正文；
- RAG / 图谱；
- 新 migration；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 编辑校验 / digest / v2+ 事务 / 幂等 / 历史列表；
- 安全与数据库约束证据；
- 全量单测、E2E 回归、空库计数、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
