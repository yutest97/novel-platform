# Trae 任务卡：C1-C-B Story Bible 可读地点标题

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-C-A-composer-contract.md`
5. 读取 `docs/tasks/C1-C-A-REV-01-active-content-bypass.md`
6. 读取 `packages/workflow/src/novel/story-bible-service.ts`
7. 读取 `packages/workflow/test/novel-story-bible-service.test.ts`

代码基线：`236ce5a`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`236ce5a`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Story Bible v1 新投影的 location 标题可读性，为后续 Composer
DB/Runtime 接线解除风险 100；不改 Composer Agent、Runtime、API、UI、DB schema。

## 问题

当前 `projectStoryBibleV1` 生成：

```text
title: 地点 N
body: 实际地点文本
```

Composer 契约只接受 Story Bible location 节点标题作为 scene location，因此
接线后合同地点会退化为「地点 N」。

## 修复要求

- 新投影的 `location` 节点：
  - `title` 使用 source World `locations[]` 的实际文本；
  - `body` 同时保留同一实际文本，避免 UI / 检索丢失；
  - trim 后必须非空，长度遵守现有 Story Bible title 上限；
  - `nodeType / nodeKey / parentKey / ordinal / metadata` 保持不变；
- 不修改任何已经存在的 append-only v1/v2+ 节点行；
- 新 digest 必须基于新的可读标题稳定计算；
- 同一输入重复投影仍幂等；
- 不引入 migration、表、列或触发器变更；
- 不改 Composer Agent 或自动从 body 解析地点的旁路。

## 测试

在现有 Story Bible 真实 PostgreSQL 测试中至少新增：

1. 新投影 location 节点标题等于 approved World 的实际地点文本；
2. body 仍保留同一地点文本；
3. `world:location:<n>` key / ordinal / metadata 不变；
4. 同一 binding 重试 dedup，不新增 v1 / 节点；
5. 既有已投影节点不会被 UPDATE；
6. 把新投影节点装配到 `resolveNovelChapterComposerContext` 时，
   `allowedLocations` 使用可读地点名而不是「地点 N」；
7. Story Bible UI API / reader 返回的节点 title 为可读地点名；
8. 空 / 超长地点仍遵守原 input 校验，不产生非法节点。

不新增浏览器 E2E。

## 灵敏度

1. 恢复 `title: 地点 N` → location 标题与 Composer context 用例失败；
2. 把 body 清空或改成序号 → body 保留用例失败。

恢复后相关测试全绿。

## 验证

```text
pnpm --filter @novel/workflow test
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

- workflow 从 **912** 起，全量从 **2137** 起；
- 八段既有 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101** 不变；
- 不新增 API / UI / Runtime。

## 文档

更新 `docs/03` / `04` / `07` / `08` / `09` 的 location 投影规则，
关闭风险 100，并记录下一步 Composer 输入装配。

## 不做

- Composer Runtime / DB service；
- HTTP API / UI / 新 E2E；
- migration；
- 已有 append-only 节点改写；
- Writer / Reviser / 正文生成；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、location 标题 / body 规则、
dedup / append-only 证据、测试数、八段 E2E、空库、静态检查、build、
两项灵敏度与未做项。
