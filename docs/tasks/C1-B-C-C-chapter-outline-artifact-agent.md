# Trae 任务卡：C1-B-C-C Chapter Outline artifact 与 Agent

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-C-B-volume-outline-artifact-agent.md`
5. `docs/plans/C1-coordinator-agent-runtime.md` 中“章节大纲 Agent”与正式投影设计
6. 本卡

基线：`4ce7304 C1-B-C-B: 增加 Volume Outline artifact、Agent 与服务层`
已完成本地复审。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。

## 边界

本卡完成三级大纲的第三层后端纵向切片：

```text
approved Concept / World / Characters / Plot / Master Outline / Volume Outline
→ Chapter Outline 候选
→ draft / pending_approval / approved / rejected
```

Chapter Outline 只描述章节级目标、冲突、结果、高层场景目标与伏笔意图，
不生成正文、正式章节、Story Bible 或正式 Entity。

本卡不改 Coordinator action 契约、不接 Runtime / ToolWorkflow / generic
artifact approval / HTTP API / UI，不创建 Work。

## Migration

新增一份 migration：

- `novel_artifacts.artifact_type` 增加 `chapter_outline`；
- `novel_artifact_revisions.schema_version` 增加 `chapter_outline@1.0.0`；
- 保持 artifact type ↔ schema version 一一对应 CHECK；
- `novel_artifact_revisions_guard` 增加 `chapter_outline` 分支：
  - revision 必须带依赖；
  - 依赖必须是同 run / author、`artifact_type='volume_outline'`、
    `status='approved'`，且 `current_revision = depends_on_revision_no`；
  - 不允许直接依赖 concept / world / characters / plot / master_outline /
    chapter_outline 自身；
  - 既有六类分支语义不变；
- 不新增业务表；继续复用 `novel_artifacts` / `novel_artifact_revisions` /
  `novel_artifact_decisions`；
- 不改已经验收的历史 migration，不放宽 append-only、decision 一致性、
  approved 终态、`current_revision = MAX(revision_no)`、run/author 复合外键。

## Agent

新增确定性契约：

```text
agent:  novel.outline.chapter
version: 1.0.0
schema: chapter_outline@1.0.0
tool:   outline.chapter.generate
```

本卡不把 `outline.chapter.generate` 加入 `NOVEL_ALLOWED_TOOLS`、
Coordinator 或 ToolWorkflow。

输入只允许：

```text
requestText
authorFocus
sourceRevisions:
  concept        { artifactId, revisionNo, content }
  world          { artifactId, revisionNo, content }
  characters     { artifactId, revisionNo, content }
  plot           { artifactId, revisionNo, content }
  master_outline { artifactId, revisionNo, content }
  volume_outline { artifactId, revisionNo, content }
```

限制：

- `requestText` trim 非空并设置明确长度上限；
- `authorFocus` 可为 null；
- `sourceRevisions` 六项必须齐全，id / revision 合法，content 使用既有强类型；
- 模型输入只能来自当前 approved revision，不包含 draft / rejected / 旧 revision、
  prompt、provider / model、stateSummary、step decision、租约或正文；
- 顶层、嵌套对象和 source revision 都拒绝未知字段。

输出严格只允许：

```text
overview
volumes
openQuestions
```

建议约束：

- `overview` 1..600，概述章节拆分策略；
- `volumes` 必须与 approved Volume Outline 的分卷数量、ordinal 和顺序完全一致：
  `{ volumeOrdinal, chapters }`；
- 每个 `chapters` 1..20：
  `{ chapterNo, title, goal, coreConflict, scenes, outcome, foreshadowing, characterKeys }`；
- `chapterNo` 为全书范围正整数，从 1 连续递增，不按卷重新计数；
- `title` 1..80，全书唯一；
- `goal / coreConflict / outcome` 1..300 / 400；
- `scenes` 1..5：
  `{ ordinal, goal, conflict, outcome }`；
  scene ordinal 从 1 连续；文本 1..300；
- `foreshadowing` 0..4，trim 非空、去重、每项 ≤300；
- `characterKeys` 1..6、合法 slug、去重，且命中 approved Characters 当前 revision；
- `openQuestions` 0..6，trim 非空、去重、每项 ≤300。

语义校验还必须拒绝：

- HTML / Markdown 代码围栏 / SQL / Prisma / 任意文件路径 / shell；
- tool 名、数据库写入意图、prompt / provider / model；
- 正文片段、完整对白稿、Story Bible、分卷大纲替代稿；
- volume 缺失 / 多余 / 顺序错误、重复 chapterNo / chapter title /
  characterKey、悬空 characterKey、scene ordinal 不连续。

所有契约失败统一 `AGENT_OUTPUT_INVALID`，不得回显原输入或原始模型输出。
失败调用仍要保留 Provider 已返回的安全 usage 元数据。

## Mock

新增 `createNovelChapterOutlineMockProvider()`：

- 确定性、不联网、不读时钟 / Key / 环境；
- 不复制作者 requestText / authorFocus、上游候选正文或事实原文；
- 严格跟随 approved Volume Outline 的卷数 / ordinal，每卷固定生成 3 章；
- chapterNo 全书连续，scene ordinal 连续；
- 只引用 approved Characters 的真实 key；
- 同一输入输出完全一致；
- 组合 Mock Provider 增加 `你是 novel.outline.chapter` 身份分派；
- 未知 Agent 身份继续返回 `MODEL_INVALID_RESPONSE`。

## 服务层

新增 Chapter Outline 服务：

```text
prepareChapterOutlineCandidate
commitChapterOutlineCandidate
createChapterOutlineCandidate
requestChapterOutlineApproval
decideChapterOutlineArtifact
readChapterOutlineArtifact
readChapterOutlineArtifactByRun
```

要求：

- `prepare` 先检查同 run / author 的 approved Volume Outline 当前 revision；
- 沿 Volume Outline 的依赖链校验 approved Master Outline → Plot →
  Characters → World → Concept 当前 revision；
- draft / rejected / pending / 旧 revision 立即
  `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
- 模型输入只投影六项 approved 当前 revision，不读取其它 run / author；
- `commit` 使用 run + artifact 双行锁、`state_version` + `current_revision`
  双 fence；Volume Outline 依赖 id / revision 在模型调用期间变化则 stale；
- chapter_outline revision 只记录 approved Volume Outline 为直接依赖；
- 规范 JSON 哈希幂等：同内容 `deduplicated=true` 不新增 revision / decision；
- 同决定幂等、不同决定冲突、旧 `expectedVersion` / `revisionNo` 409；
- `rejected` 后允许 revision N+1，`approved` 是终态并拒绝继续生成；
- 跨作者 / 错 run / 随机 artifactId 统一 `NOVEL_ARTIFACT_NOT_FOUND`；
- typed reader 必须在查询条件限定 `artifact_type='chapter_outline'`，并校验
  `chapter_outline@1.0.0` / `novel.outline.chapter`；异类型 id 必须 404；
- 每次实际 Agent 调用写一条 `call_kind='tool'` 脱敏遥测；
- 模型失败、Schema 失败、旧提交和事务失败不得留下 chapter artifact /
  revision / step / run 半成品。

## 审批边界

- direct service 内保留 request approval / decision 能力供后续 Runtime 使用；
- 本卡 **不得修改** `packages/workflow/src/novel/artifact-approval.ts`；
- 既有 HTTP decision route 仍只支持 concept / world / characters / plot；
- 不新增 master_outline / volume_outline / chapter_outline 的 generic approval
  或 HTTP 分派；
- 边界证据：`chapter_outline` / `CHAPTER_OUTLINE` 在
  `artifact-approval.ts` 零命中。

## 测试

至少覆盖：

1. Agent 合法输出、未知字段、卷覆盖 / 顺序、全局 chapterNo、scene ordinal、
   重复项与悬空 characterKey；
2. 危险输出、正文 / 对白稿 / Story Bible / 分卷大纲替代稿拒绝，
   错误不回显原文；
3. 输入只含六个 approved 当前 revision；draft / rejected / 旧 revision 不进入模型；
4. approved Volume Outline 缺失或依赖链断点 →
   `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
5. 首次生成 revision 1；同内容幂等；rejected 后 N+1；approved 后拒绝新 revision；
6. request approval / decision / stale / 并发同决定 / 不同决定；
7. artifact type ↔ schema version 错误配对在真实 PostgreSQL 事务中回滚；
8. chapter revision 依赖 draft / rejected / 旧 Volume Outline 或异类型 artifact
   被数据库拒绝；
9. typed reader 异类型 / 随机 id / 跨 run / 跨作者统一 404，by-run 只返回
   `chapter_outline`；
10. 模型调用期间 Volume Outline 或上游 revision 变化，旧 Worker 提交被双 fence
    拒绝，只保留真实调用的脱敏遥测；
11. 成功、失败调用遥测均只含白名单元数据，不含 prompt / 原始输出 / 正文 / 异常；
12. generic `commitArtifactApprovalInTx` / `decideArtifact` 仍拒绝
    chapter_outline 且零副作用；
13. 不创建 Work / 正式 Chapter / Entity / Story Bible。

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

- 全新空库运行 migration，报告实际 migrations / 表 / distinct 触发器 / CHECK；
  预期 **22 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- 五段浏览器 E2E **210** 回归通过（本卡无 UI）；
- 至少两项灵敏度：
  1. 去掉 approved Volume Outline / current revision 门禁 → 对应依赖测试失败；
  2. 去掉 typed reader 的 artifact_type 隔离，或移除 type ↔ schema 交叉约束
     → 对应异类型读取 / 错误配对回滚测试失败；
- 恢复后相关测试和全量检查重新全绿。

## 文档

更新：

- `docs/03`：`chapter_outline` artifact type / schema、approved Volume Outline
  依赖和 typed read；
- `docs/04`：Chapter Outline Agent / 服务 / 数据约束 / generic approval 边界；
- `docs/08`：`novel.outline.chapter@1.0.0`、输入 / 输出、依赖链与服务边界；
- `docs/09`：能力、测试 / migration 数字、风险、决策与下一步；
- `docs/07`：C1-B-C-C 状态与后续 Coordinator/API/UI 边界。

## 不做

- Coordinator / allowedTools / ToolWorkflow / Runtime；
- generic artifact approval / HTTP API / UI / 新浏览器 E2E；
- 正式 Chapter / 正文生成；
- Work 创建或绑定；
- Story Bible / 正式 Entity 写回；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- migration / DB 约束；
- Agent / 输入投影 / Mock / 服务层；
- approved 依赖链、卷覆盖、幂等、终态、typed reader 与脱敏遥测证据；
- 全量单测、E2E 回归、空库计数、静态检查与 build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
