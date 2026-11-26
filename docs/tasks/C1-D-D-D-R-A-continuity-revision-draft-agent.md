# Trae 任务卡：C1-D-D-D-R-A Continuity 修订 Agent 与候选草稿核心

## 产品决策

用户已确认进入“根据 Continuity 问题生成修订候选”：

- 只针对当前候选最新一次 `succeeded + passed=false` 审阅中的**单条未处置**
  issue 生成完整章节修订草稿；
- 修订必须由 Agent 生成、服务端再次校验，作者后续确认；不得自动采纳；
- 不自动修改原候选、正式版本、Story Bible、Entity 或 WorkSetting；
- 本卡只做 Agent 与只读 prepare / 生成核心，不落库、不接 API、UI、
  Coordinator、Runtime、ToolWorkflow 或 Worker；
- 下一次持久化 / commit 卡另行建立。

本卡中的“修订候选”是内存中的完整替换草稿，不是数据库
`chapter_candidates` 新行。不得把 preview 说成已经持久化的候选。

## 前置

- Q-A 首次不可变处置服务已通过；
- Q-B disposition API / strict client 已通过；
- Q-C 处置 UI 与浏览器 E2E 已通过；
- 当前作者处置后仍不允许自动写回或自动采纳。

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/automation/CURRENT.json`
5. 读取 `C1-D-D-D-Q-A`、`Q-B`、`Q-C` 卡
6. 读取 `continuity-agent.ts`、`continuity-service.ts`、
   `story-memory-snapshot.ts`、`chapter/types.ts`、`chapter/persistence.ts`、
   `novel-mock-provider.ts` 与相邻 Agent / service 测试

代码基线：以 `CURRENT.json.baseCommit` 为准。
执行方：Trae。
工作区除 `.tmp/` 外必须干净；不得推送远端。

## 允许修改

- 新增 `packages/workflow/src/novel/continuity-revision-agent.ts`
- 新增 `packages/workflow/src/novel/continuity-revision-mock.ts`
- 新增 `packages/workflow/src/novel/continuity-revision-service.ts`
- `packages/workflow/src/novel/novel-mock-provider.ts`（仅身份分派）
- `packages/workflow/src/index.ts`（仅必要导出）
- `packages/auth/src/errors.ts`（仅新增本卡明确列出的稳定错误码）
- 新增 Agent 测试与真实 PostgreSQL service 测试
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- 已验收 migration、DB schema / CHECK / trigger / disposition 表；
- Q-A / Q-B / Q-C 服务、route、client、UI、测试语义；
- 原 `chapter_candidates`、合同、任务、章节状态、正式版本；
- Story Bible / Entity / WorkSetting；
- continuity review Agent / input / output schema；
- 自动采纳 / 自动处置 / 自动重试 / 自动写回。

## Agent 契约

新增：

```ts
NOVEL_CONTINUITY_REVISION_AGENT
name = 'novel.continuity.revision'
promptVersion = '1.0.0'
schemaVersion = 'continuity_revision_draft@1.0.0'
step = 'continuity.revision.generate'
```

输入顶层**恰好**：

```ts
{
  chapter: {
    chapterNo: positive integer,
    title: string
  },
  draft: string,
  issue: {
    severity: 'low' | 'medium' | 'high',
    category: ExistingContinuityCategory,
    evidence: string,
    explanation: string,
    suggestion: string,
    relatedFactIds: string[],
    relatedNodeKeys: string[],
    relatedChapterNos: number[]
  },
  contract: {
    goal: string,
    mustInclude: string[],
    mustNotInclude: string[],
    characters: string[],
    scenes: Scene[],
    targetWords: integer
  },
  storyMemory: ExistingSafeStoryMemoryProjection
}
```

- 不接受 author / work / chapter / candidate / run / issue UUID、prompt、
  provider、model、Cookie、Key、租约或数据库行；
- 顶层与所有嵌套对象 exact-key；未知字段、数组代替 object、`null` 必填项
  全部拒绝；
- draft 与 Story Memory 复用现有安全边界和上限；
- issue 引用集合必须命中本次 Story Memory；
- `evidence` 必须仍是 draft 的真实连续子串；
- contract 必须来自原候选冻结合同，字符白名单 / 数量策略与现有
  Composer / Writer 一致。

输出顶层**恰好**：

```ts
{
  revisedContent: string,
  addressedIssueEvidence: string,
  changeSummary: string
}
```

语义：

- `revisedContent` 必须是完整替换正文，不是 diff、patch、Markdown 代码块或
  操作说明；
- 按现有 `countWords` 口径重新统计必须 `>= 1200`；字符长度必须
  1200..200000；
- 必须与 source draft 不同，不得只复制原文；
- `addressedIssueEvidence` 必须逐字等于本次输入 issue 的 `evidence`；
- `changeSummary` trim 后 1..1000 字符；
- 不得输出 prompt、Story Memory 原文副本、provider / model、数据库字段或
  下一步工具动作；
- 任何 Schema / 语义错误统一 `AGENT_OUTPUT_INVALID`，错误不回显正文或原文。

Agent 提示词必须要求保留合同目标、必须包含 / 禁止包含、场景顺序、人物白名单
和既有剧情事实，只修复本 issue，不扩大重写范围。

## Mock

新增确定性 mock，并在 `novel-mock-provider.ts` 中按 system prompt 中的
`novel.continuity.revision` 身份分派：

- 返回完整替换正文且稳定不同；
- 仍满足 >= 1200 非空白字符与 200000 字符上限；
- `addressedIssueEvidence` 精确复制输入 issue evidence；
- `changeSummary` 固定、简短、无 prompt / provider / model / 数据库字段；
- 不复制候选正文全文、Story Memory、请求 JSON 或上游 suggestion；
- 相同输入重复调用输出完全相同。

## Prepare / 生成服务

新增：

```ts
generateNovelContinuityRevisionDraft(db, {
  authorId,
  workId,
  chapterId,
  sourceCandidateId,
  runId,
  issueId,
  maxChapters?,
  provider
})
```

建议同时拆出可测的只读 prepare 阶段；模型调用必须在数据库事务外。

### 只读门禁

使用同一个 `RepeatableRead` 快照读取并校验：

1. Work 属于 author；
2. Chapter 属于 Work 且仍允许生成候选；
3. source candidate 同时属于 Work / Chapter，`status='candidate'`；
4. 原冻结合同属于 source candidate 的同一 task / chapter / work；
5. 读取该候选最新一次 continuity run，必须是 `succeeded + passed=false`；
6. `runId` 必须命中这条最新 run；
7. `issueId` 必须属于该 run；
8. 该 issue 必须没有 disposition；
9. 在同一事务内构建 Story Memory 快照；
10. issue 的 relatedFactIds / relatedNodeKeys / relatedChapterNos 仍命中该快照。

错误契约：

- 缺失 / 畸形 UUID、`maxChapters`、内部必填字段：
  `VALIDATION_FAILED`；
- 合法 UUID 但 author / Work / Chapter / candidate / run / issue 不存在、
  不属于同一链、不是最新 run 或 review 不满足成功未通过：
  `CONTINUITY_ISSUE_NOT_FOUND` 404；
- issue 已 `handled` 或 `ignored`：
  `CONTINUITY_REVISION_ISSUE_NOT_OPEN` 409；
- Provider / Agent 错误原样传播；
- 所有错误不得回显正文、prompt、数据库 id 组合或服务端原始响应。

`CONTINUITY_REVISION_ISSUE_NOT_OPEN` 是唯一允许新增的稳定错误码，只加到
`packages/auth/src/errors.ts` 的 AuthErrorCode / status / message 白名单；
不得提前新增 HTTP route。

### 服务输出

返回内部结果，至少：

```ts
{
  workId,
  chapterId,
  sourceCandidateId,
  sourceRunId,
  sourceIssueId,
  chapterNo,
  sourceWordCount,
  revisedContent,
  revisedWordCount,
  addressedIssueEvidence,
  changeSummary,
  storyBibleId,
  storyBibleVersionNo,
  sourceRevisions,
  memoryTruncated,
  provider,
  model,
  usage
}
```

- `sourceRevisions` 只复制 Story Memory 的七类安全引用；
- `revisedWordCount` 由服务端调用现有 `countWords` 计算，不信任模型；
- 返回值只供后续 commit 卡使用，不得进入 URL、storage、日志或审计；
- Provider 必须恰好调用一次；
- 失败时 Provider 0 或 1 次按实际阶段记录，但所有业务表零写入。

### 零副作用

本卡不得写：

- generation_task / task_context / audit；
- chapter / chapter_candidate / chapter_version / review task；
- continuity run / issue / disposition；
- Story Bible / Entity / WorkSetting；
- `llm_call_logs`；
- URL / localStorage / sessionStorage / 日志。

原 candidate、issue、run、disposition 和章节状态必须逐字段不变。

## 测试

Agent / Mock 纯单测至少：

1. 合法输入 / 输出成功，输出 exact keys；
2. 顶层 / issue / contract / storyMemory 未知字段拒绝；
3. 必需字段缺失、null、错误类型拒绝；
4. evidence 不是 draft 连续子串拒绝；
5. issue 引用不命中 Story Memory 拒绝；
6. 输出 < 1200 非空白字符 / < 1200 或 > 200000 字符拒绝；
7. 输出与原文相同拒绝；
8. addressedIssueEvidence 不精确匹配拒绝；
9. changeSummary 空 / 超长拒绝；
10. 错误 `AGENT_OUTPUT_INVALID` 不回显正文 / evidence；
11. mock 确定性、字数合法、只解决目标 issue；
12. mock 身份分派不影响 continuity review / chapter mock。

真实 PostgreSQL service 测试至少：

1. 合法 issue 生成 preview，Provider 恰 1 次；
2. Agent 输入使用 source candidate、目标 issue、冻结合同与同一快照；
3. 返回正文 / 字数 / addressed evidence / summary 正确；
4. 跨作者、错 Work / Chapter / candidate / run / issue 统一 404；
5. 非最新 run / failed run / passed=true run → 404；
6. handled / ignored issue → 409；
7. run / issue / candidate / disposition / chapter / task / 正式版本 /
   Story Bible / Entity / WorkSetting 零写入；
8. stale candidate / 非 candidate 状态 → 404；
9. memoryTruncated 与七类 source refs 正确透传；
10. Provider 失败 / Agent 输入失败 / 输出失败均零写入；
11. 返回结果不含 prompt、raw response、Key、Cookie、租约；
12. 相同输入重复调用不建立任务、不起 Worker、不写日志。

现有 continuity 测试 fixture 不得放松。本卡没有页面改动。

## 灵敏度

至少两项，执行后恢复：

1. 移除 disposition=null / issue-open 门禁 →
   handled / ignored 用例失败；
2. 移除输出 `addressedIssueEvidence` 精确校验 →
   对应用例失败。

可追加：让 service 复用错误候选正文 → provider 输入 / 零副作用用例失败。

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

- 基线：workflow 1317 / web 1046 / worker 75 / 全仓 2690；
- 九段生产 E2E 保持 **296**，本卡预计无浏览器用例新增；
- 空库保持 **26 / 36 / 42 / 122**；
- 无 migration / API / client / UI / Worker / Coordinator 改动。

## 文档

- `docs/04` 从 `AT-WF-875` 开始增加验收；
- `docs/07` 记录 C1-D-D-D-R-A 与下一步持久化 / commit；
- `docs/08` 记录修订 Agent schema、prepare 门禁与 preview 边界；
- `docs/09` 更新完成能力、计数、当前下一步、风险；
- `CURRENT.json` 完成后写 `ready_for_review`、真实 `traeCommit`。

## 不做

- 持久化修订候选或新建 `chapter_candidates` 行；
- HTTP API / client / UI / 浏览器 E2E；
- 自动标记 handled / ignored；
- 自动采纳、正式版本、Story Bible / Entity / WorkSetting 写回；
- Coordinator / Runtime / ToolWorkflow / Worker / 队列；
- 自动重试、批量问题或自由重写循环；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区状态、Agent / service 测试、
全仓、九段 E2E、空库、静态 / build、两项灵敏度、零副作用证据与未做项。
