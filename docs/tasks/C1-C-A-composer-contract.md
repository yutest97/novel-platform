# Trae 任务卡：C1-C-A Composer Agent 契约与确定性 Mock

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `packages/workflow/src/chapter/agents.ts`
5. 读取 `packages/workflow/src/novel/chapter-outline-agent.ts`
6. 读取 `packages/workflow/src/novel/story-bible-service.ts`
7. 读取现有 AgentRunner / Mock / 语义校验测试模式

代码基线：`8947565`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`8947565`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只新增 Composer Agent 定义、严格语义校验、确定性 Mock 与纯内存运行入口；
不接 DB / Runtime / ToolWorkflow / API / UI，不生成正文。

## Agent 契约

新增：

```text
novel.composer@1.0.0
chapter_composer@1.0.0
```

输入严格白名单：

- `requestText` 1..4000；
- `authorFocus` 1..1000 或 null；
- approved `chapter_outline` 的 artifactId / revisionNo / content；
- approved Story Bible versionNo / nodes；
- 前章摘要 0..20 条；
- `style`：tone / pointOfView / pacing；
- `targetWords` 使用现有章节合同上下限。

不得包含 prompt / provider / model / API Key / Cookie / 正文候选 / 租约。

输出严格复用现有章节合同语义：

```text
goal
mustInclude[]
mustNotInclude[]
characters[]
scenes[{ purpose, location, conflict, outcome }]
targetWords
```

未知字段、空串、超长、场景数量越界、危险文本、SQL / Prisma / 路径 / shell /
正文或大纲替代稿一律拒绝，统一 `AGENT_INPUT_INVALID` /
`AGENT_OUTPUT_INVALID`，错误不回显原文。

## 语义要求

- 目标章节必须存在于 approved Chapter Outline 中，chapterNo 在源内唯一命中；
- `characters` 只能使用 Story Bible character 节点可解析出的角色名，不得自造；
- `scenes` 1..12 个，location 只能来自 Story Bible 的 location 类节点标题；
- `mustInclude` 必须覆盖 source foreshadowing；不得把正文当作计划；
- Story Bible / chapter outline 的 artifact + revision 引用必须原样保留在输入；
- 纯函数输出确定，不读时钟、网络、环境 Key 或数据库；
- Agent 不决定下一步。

## 文件建议

```text
packages/workflow/src/novel/chapter-composer-agent.ts
packages/workflow/src/novel/chapter-composer-mock.ts
packages/workflow/test/chapter-composer-agent.test.ts
```

可从现有章节合同类型复用；不要复制如果可以直接导入。

## Mock

- 按 system 身份 `novel.composer` 生成确定性合同；
- 至少 2 个场景、1 条 mustInclude、真实 Story Bible location / character；
- 不联网、不读时钟 / Key、不复制 requestText 或上游正文；
- 同一输入重复运行 byte-equivalent（JSON 序列化一致）。

## 测试

至少 20 条：

1. 合法输入 → 合同通过 Schema + 语义校验；
2. 未知顶层 / 嵌套字段 / 非 object → 输入错误；
3. chapterNo 不存在 / 重复命中 → 输入错误；
4. 非 approved 语义由调用方输入显式标志？不得信任额外 status 字段；
5. 非法 style / targetWords；
6. 角色名自造 / dangling characterKey → 输出错误；
7. location 不在 Story Bible → 输出错误；
8. 场景数 0 / 13 / ordinal 或字段畸形；
9. foreshadowing 未覆盖；
10. 正文 / 对白 / Story Bible 替代稿 / 大纲替代稿被拒绝；
11. HTML / script / SQL / Prisma / path / shell / tool name 被拒绝；
12. 错误不回显原文；
13. Mock 确定性与引用真实性；
14. 不读网络 / 时钟 / Key（通过 spy / fake）。

## 灵敏度

1. 允许 dangling characterKey → 对应用例失败；
2. Mock 复制 requestText → 确定 / 原文隔离用例失败。

恢复后测试全绿。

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

- workflow 从 **882** 起，全量从 **2107** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库保持 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Runtime / DB。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的 Composer 契约、测试、风险与下一步。

## 不做

- DB / Runtime / ToolWorkflow / Coordinator；
- HTTP API / UI / 新 E2E；
- 正文生成 / 采纳 / 定稿 / Reviser；
- Entity / WorkSetting 写回；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、Agent / Schema、语义边界、
Mock、测试数、E2E 回归、空库、静态检查、build、两项灵敏度与未做项。
