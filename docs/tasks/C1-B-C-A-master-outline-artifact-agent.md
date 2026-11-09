# Trae 任务卡：C1-B-C-A Master Outline artifact 与 Agent

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/plans/C1-coordinator-agent-runtime.md` 第 6、7、9、11 节
5. `docs/tasks/C1-B-B3-A-plot-artifact-agent.md`
6. 本卡

基线：`15a3cab C1-B-B3-C: Plot 候选 UI、五路请求隔离与浏览器 E2E` 已完成复审；
本卡从复审收尾提交之后开始。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。

## 边界

本卡只完成三级大纲的第一层后端纵向切片：

```text
approved Concept
→ approved World
→ approved Characters
→ approved Plot
→ Master Outline 候选
→ draft / pending_approval / approved / rejected
```

Master Outline 是“全书高层结构”，不是分卷大纲、章节大纲、Story Bible 或正文。

本卡不改 Coordinator action 契约、不接 Runtime / HTTP API / UI、不创建 Work、
不写回正式 Entity，也不生成 Volume / Chapter Outline。

## Migration

新增一份 migration：

- `novel_artifacts.artifact_type` 增加 `master_outline`；
- `novel_artifact_revisions.schema_version` 增加 `master_outline@1.0.0`；
- 保持 artifact type ↔ schema version 的一一对应 CHECK；
- `novel_artifact_revisions_guard` 增加 `master_outline` 分支：
  - revision 必须带依赖；
  - 依赖必须是同 run / author、`artifact_type='plot'`、`status='approved'`，
    且 `current_revision = depends_on_revision_no`；
  - 不允许依赖 concept / world / characters / master_outline 本身；
  - concept / world / characters / plot 既有分支语义不变；
- 不新增业务表；继续复用 `novel_artifacts` / `novel_artifact_revisions` /
  `novel_artifact_decisions`；
- 不改已经完成阶段的 migration。

数据库仍需保留既有 append-only、decision 一致性、approved 终态、
`current_revision = MAX(revision_no)`、run/author 复合外键和唯一 revision 约束。

## Agent

新增确定性契约：

```text
agent:  novel.outline.master
version: 1.0.0
schema: master_outline@1.0.0
tool:   outline.master.generate
```

本卡不把 `outline.master.generate` 加入 `NOVEL_ALLOWED_TOOLS` 或 Coordinator
工具集合；它只由服务层直接测试，留给后续 C1-B-C-B 接 Runtime。

输入只允许：

```text
requestText
authorFocus
sourceRevisions:
  concept    { artifactId, revisionNo, content }
  world      { artifactId, revisionNo, content }
  characters { artifactId, revisionNo, content }
  plot       { artifactId, revisionNo, content }
```

限制：

- `requestText` 必须 trim 非空并有明确长度上限；
- `authorFocus` 可为 null；
- `sourceRevisions` 四项必须齐全，id / revision 合法，content 使用既有强类型；
- 模型输入只能来自当前 approved revision，不包含 draft / rejected、旧 revision、
  prompt、provider / model、stateSummary、step decision、租约或正文；
- 顶层、嵌套对象和 source revision 都拒绝未知字段。

输出严格只允许：

```text
title
logline
themes
centralQuestion
characterArcs
acts
ending
openQuestions
```

建议约束：

- `title` 1..100；`logline` 1..300；`centralQuestion` 1..300；
- `themes` 1..6，trim 非空、去重、每项 ≤80；
- `characterArcs` 1..8：
  `{ characterKey, startingState, desire, turningPoint, endingState }`；
  `characterKey` 必须是合法 slug，且命中 approved Characters 的真实 key；
  文本字段 trim 非空、有长度上限；
- `acts` 3..7：
  `{ ordinal, title, purpose, conflict, turningPoint, outcome }`；
  `ordinal` 为整数且从 1 连续递增；每项文本 trim 非空、有长度上限；
- `ending` 1..600；
- `openQuestions` 0..6，trim 非空、去重、每项 ≤300。

语义校验还必须拒绝：

- HTML / Markdown 代码围栏 / SQL / Prisma / 任意文件路径 / shell；
- tool 名、数据库写入意图、prompt / provider / model；
- 正文片段、章节场景表、逐章计划、Volume / Chapter Outline、Story Bible；
- 重复 title（acts）/ 重复 characterKey / 悬空 characterKey。

所有契约失败统一 `AGENT_OUTPUT_INVALID`，不得回显原输入或原始模型输出。
失败调用仍要保留 Provider 已返回的安全 usage 元数据。

## Mock

新增 `createNovelMasterOutlineMockProvider()`：

- 确定性、不联网、不读时钟 / Key / 环境；
- 不复制作者 requestText / authorFocus、上游候选正文或事实原文；
- 固定输出 3..7 个连续 acts、至少 1 个 characterArc，并只引用输入中
  approved Characters 的真实 key；
- 同一输入输出完全一致；
- 未识别 Agent 身份继续由组合 Mock Provider 返回 `MODEL_INVALID_RESPONSE`。

## 服务层

新增 Master Outline 服务：

```text
prepareMasterOutlineCandidate
commitMasterOutlineCandidate
createMasterOutlineCandidate
requestMasterOutlineApproval
decideMasterOutlineArtifact
readMasterOutlineArtifact
readMasterOutlineArtifactByRun
```

要求：

- `prepare` 先检查同 run / author 的 approved Plot 当前 revision；
- 沿 Plot 的依赖链验证 approved Characters 当前 revision，再沿 Characters
  revision 的依赖链验证 approved World 当前 revision，再验证 approved Concept；
  draft / rejected / pending / 旧 revision 立即
  `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
- 模型输入只投影上述四条 approved 当前 revision，不读取其它 run / author；
- `commit` 使用 run + artifact 双行锁、`state_version` + `current_revision`
  双 fence；Plot 依赖 id / revision 在模型调用期间变化则 stale；
- master outline 只把 approved Plot revision 记为直接依赖；服务层负责完整链校验；
- 规范 JSON 哈希幂等：同内容 `deduplicated=true` 不新增 revision / decision；
- 同决定幂等、不同决定冲突、旧 `expectedVersion` / `revisionNo` 409；
- `rejected` 后允许 revision N+1，`approved` 是终态并拒绝继续生成；
- 跨作者 / 错 run / 随机 artifactId 统一 `NOVEL_ARTIFACT_NOT_FOUND`；
- typed reader 必须在查询条件限定 `artifact_type='master_outline'`，并校验
  `master_outline@1.0.0` / `novel.outline.master`；异类型 id 必须 404；
- 每次实际 Agent 调用写一条 `call_kind='tool'` 脱敏遥测；
- 模型失败、Schema 失败、旧提交和事务失败不得留下 master artifact /
  revision / step / run 半成品。

## 测试

至少覆盖：

1. Agent 合法输出、未知字段、字段长度 / 数量、act ordinal、重复项与悬空
   characterKey；
2. 危险输出、正文 / 章节场景 / Volume / Chapter Outline / Story Bible 拒绝，
   错误不回显原文；
3. 输入只含四个 approved 当前 revision；draft / rejected / 旧 revision 不进入模型；
4. approved Plot 缺失或依赖链断点 → `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
5. 首次生成 revision 1；同内容幂等；rejected 后 N+1；approved 后拒绝新 revision；
6. request approval / decision / stale / 并发同决定 / 不同决定；
7. artifact type ↔ schema version 错误配对在真实 PostgreSQL 事务中回滚；
8. master revision 依赖 draft / rejected / 旧 Plot 或异类型 artifact 被数据库拒绝；
9. typed reader 异类型 / 随机 id / 跨 run / 跨作者统一 404，by-run 只返回
   `master_outline`；
10. 模型调用期间 Plot 或上游 revision 变化，旧 Worker 提交被双 fence 拒绝，
    只保留真实调用的脱敏遥测；
11. 成功、失败调用遥测均只含白名单元数据，不含 prompt / 原始输出 / 正文 / 异常；
12. Concept / World / Characters / Plot 既有服务不回归；
13. 不创建 Work、不写 Entity / Story Bible、不生成 Volume / Chapter Outline。

## 验证

```bash
pnpm --filter @novel/workflow test
pnpm --filter @novel/web test
pnpm --filter @novel/worker test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- 全新空库运行 migration，报告实际 migrations / 表 / distinct 触发器 / CHECK；
  预期只新增 1 个 migration，业务表仍为 29，触发器仍为 27，CHECK 不因类型扩展
  发生非预期变化；
- 五段浏览器 E2E **210** 回归通过（本卡无 UI）；
- 至少两项灵敏度：
  1. 去掉 approved Plot / current revision 门禁 → 对应依赖测试失败；
  2. 去掉 typed reader 的 artifact_type 隔离，或移除 type ↔ schema 交叉约束
     → 对应异类型读取 / 错误配对回滚测试失败；
- 恢复后相关测试和全量检查重新全绿。

## 文档

更新：

- `docs/03`：`master_outline` artifact type / schema、approved Plot 依赖和 typed read；
- `docs/04`：Master Outline Agent / 服务 / 数据约束验收项；
- `docs/08`：`novel.outline.master@1.0.0`、输入 / 输出、依赖链与服务边界；
- `docs/09`：完成能力、测试 / migration 数字、风险、决策与下一步；
- `docs/07`：C1-B-C-A 状态与 C1-B-C-B 边界。

## 不做

- Coordinator / allowedTools / ToolWorkflow / Runtime；
- HTTP API / UI / 新浏览器 E2E；
- Volume Outline / Chapter Outline；
- Work 创建或绑定；
- Story Bible / 正式 Entity 写回；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- migration / DB 约束；
- Agent / 输入投影 / Mock / 服务层；
- approved 依赖链、幂等、终态、typed reader 与脱敏遥测证据；
- 全量单测、E2E 回归、空库计数、静态检查与 build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
