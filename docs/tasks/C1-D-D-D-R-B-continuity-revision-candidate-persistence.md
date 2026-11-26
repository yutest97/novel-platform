# Trae 任务卡：C1-D-D-D-R-B Continuity 修订候选持久化核心

## 产品决策

R-A 已通过：作者可以针对当前候选最新 `succeeded + passed=false` 审阅中的
单条未处置 issue，生成完整章节修订 preview。

本卡把作者明确确认的 preview 持久化为**独立、append-only 的修订候选**：

- 不写现有 `chapter_candidates`，不改章节状态或正式正文；
- 保存内容、来源 issue / run / candidate / Story Bible 快照、摘要和安全模型身份；
- 同一 issue + 同一来源快照的重复提交幂等，不新增第二条；
- 后续 API / UI / 采纳卡另行建立；
- 作者仍是最终签发者，不自动采纳、不写正式版本、不写回 Story Bible /
  Entity / WorkSetting。

## 前置

- Q-A disposition 核心已通过；
- Q-B disposition API / client 已通过；
- Q-C disposition UI / E2E 已通过；
- R-A `novel.continuity.revision@1.0.0`、Mock、只读 prepare 与内存草稿
  已通过。

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/automation/CURRENT.json`
5. 读取 `C1-D-D-D-Q-A`、`Q-B`、`Q-C`、`R-A` 卡
6. 读取 R-A Agent / service、continuity persistence migration、
   `story-memory-snapshot.ts`、`work-lock.ts`、chapter candidate /
   version schema 与相邻真实 PostgreSQL 测试模式

代码基线：以 `CURRENT.json.baseCommit` 为准。
执行方：Trae。
工作区除 `.tmp/` 外必须干净；不得推送远端。

## 允许修改

- 新增一份 migration：
  `packages/db/prisma/migrations/<new>_c1d_ddd_rb_continuity_revision_candidate/`
- `packages/db/prisma/schema.prisma`（只新增表 / 关系 / 唯一键）
- `packages/workflow/src/novel/continuity-revision-service.ts`
- 新增
  `packages/workflow/src/novel/continuity-revision-candidate-service.ts`
- `packages/workflow/src/index.ts`（仅必要导出）
- `packages/auth/src/errors.ts`（仅本卡明确新增的稳定错误码）
- 新增真实 PostgreSQL persistence / service 测试
- `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- R-A Agent / Schema / Mock 输出语义；
- Q-A / Q-B / Q-C 服务、route、client、UI；
- 已验收的 continuity run / issue / disposition migration；
- 现有 `chapter_candidates` / `chapter_versions` 表语义与状态机；
- Story Bible / Entity / WorkSetting；
- Worker / Coordinator / Runtime / ToolWorkflow / API / client / UI。

## 数据模型

新增 append-only 表 `novel_continuity_revision_candidates`：

```text
id
author_id
work_id
chapter_id
source_candidate_id
source_run_id
source_issue_id
source_story_bible_id
source_story_bible_version_no
source_snapshot_digest       -- 64 位小写 hex
source_revisions             -- Story Memory 七类安全引用 JSON array
agent_name
agent_version
provider
model
content
word_count
content_digest               -- 64 位小写 hex
addressed_issue_evidence
change_summary
status                       -- 当前只允许 candidate
created_at
```

要求：

- `id` 默认 `gen_random_uuid()`，单主键；
- `UNIQUE(source_issue_id, source_snapshot_digest)`；
- 供后续 API / 引用使用的 `UNIQUE(id, work_id, chapter_id)`；
- `(work_id, author_id)` → `works(id, author_id)`；
- `(chapter_id, work_id)` → `chapters(id, work_id)`；
- `(source_candidate_id, chapter_id, work_id)` →
  `chapter_candidates(id, chapter_id, work_id)`；
- `(source_run_id, chapter_id, source_candidate_id, work_id)` →
  continuity run identity；
- `(source_issue_id, source_run_id, chapter_id, source_candidate_id, work_id)` →
  continuity issue identity；
- `(source_story_bible_id, source_story_bible_version_no)` →
  `story_bible_versions(story_bible_id, version_no)`；
- `status='candidate'` CHECK；
- `word_count >= 1200` 且 `word_count <= char_length(content)`；
- `char_length(content) BETWEEN 1200 AND 200000`；
- `addressed_issue_evidence` / `change_summary` 非空白且长度受限；
- digest CHECK：恰好 64 位小写 hex；
- `source_revisions` 必须是 JSON array，恰 7 项，类型集合与 Story Memory
  七类 source key 一致且不重复；
- UPDATE / DELETE 一律由触发器拒绝；
- 直接 INSERT 绕过服务时，数据库仍必须拒绝：
  - 非 `candidate` 状态；
  - chapter 已定稿 / 废弃；
  - source candidate 不是 `candidate`；
  - source run 不是该 candidate 最新一次；
  - source run 不是 `succeeded + passed=false`；
  - source issue 不属于该 run；
  - issue 已有 disposition；
  - source Story Bible 版本不是该 Work 当前版本；
  - 跨作者 / 错 Work / Chapter / candidate / run / issue。

新增错误码仅：

```text
CONTINUITY_REVISION_SOURCE_CHANGED = 409
```

用于生成完成后、写锁重验时发现 candidate / run / issue / disposition /
Story Memory / source refs 与 preview 来源快照不一致。

## 服务契约

新增：

```ts
createNovelContinuityRevisionCandidate(db, {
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

流程：

1. 复用 R-A 的只读 prepare，组装 revision input 与七类 source refs；
2. 计算 `source_snapshot_digest`，必须覆盖：
   - source candidate id + content；
   - source run id + issue id + issue 全部字段；
   - 冻结合同全部字段；
   - Story Bible id / version；
   - 七类 source revisions；
   - 与 Agent 相同的安全 Story Memory 投影；
3. 按 `(source_issue_id, source_snapshot_digest)` 查询既有候选：
   - 命中 → 返回既有候选，`deduplicated=true`，Provider 0 次；
4. 未命中 → 调 R-A `runNovelContinuityRevision`，Provider 恰 1 次；
5. 重新进入 `runWorkWrite` Work 锁事务：
   - 重新执行 R-A 全部只读门禁；
   - 重新计算 `source_snapshot_digest`；
   - 与 preview 不一致 → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`，零写入；
   - 再次确认 issue 无 disposition；
   - 重新校验输出内容 / 字数 / evidence / summary；
   - INSERT candidate；
6. 并发同快照只允许一行；唯一键竞态后重读既有行并返回
   `deduplicated=true`；
7. Provider / Agent / 写锁重验 / INSERT 任一失败均零写入。

`source_snapshot_digest` 使用现有 canonical JSON / SHA-256 模式，不保存原始
snapshot JSON。Provider 结果若与 preview source digest 不再匹配，不得入库。

### 返回 DTO

至少包含：

```ts
{
  candidateId,
  workId,
  chapterId,
  sourceCandidateId,
  sourceRunId,
  sourceIssueId,
  sourceSnapshotDigest,
  contentDigest,
  content,
  wordCount,
  addressedIssueEvidence,
  changeSummary,
  storyBibleId,
  storyBibleVersionNo,
  sourceRevisions,
  status: 'candidate',
  provider,
  model,
  createdAt,
  deduplicated
}
```

- `wordCount` 由服务端重新计算；
- 不返回 prompt、原始响应、Key / Cookie、租约、数据库 snapshot、task context；
- 不把正文写入 URL / storage / 日志；
- 当前无 API，因此 DTO 只供服务层与测试使用。

## 作者确认边界

- 该函数只由作者显式“保存修订候选”动作调用；本卡不接入口；
- 不自动把 issue 标为 handled / ignored；
- 不调用 `/adopt`、不定稿、不创建 `chapter_version`；
- 不修改原 candidate、chapter status、正式版本、Story Bible / Entity /
  WorkSetting；
- 不创建 generation task、不写 task context / audit / `llm_call_logs`。

## 测试

真实 PostgreSQL 至少覆盖：

1. 合法 preview 持久化成功，恰 1 行、字段 / 状态 / 时间正确；
2. 同 issue + 同 source snapshot 重试：
   `deduplicated=true`、Provider 0 次、原行 / 时间不变；
3. 并发同快照：最终恰好 1 行，服务返回同一 candidate；
4. source candidate content 变化 → 409 source changed，零写入；
5. Story Bible 版本 / 七类 ref 变化 → 409 source changed，零写入；
6. 生成期间 issue 被 handled / ignored → 409，零写入；
7. 生成期间出现更新 run / candidate 失效 / chapter 关闭 → 409 或 404，
   零写入；
8. Provider / Agent 输出失败 → 原错误或 `AGENT_OUTPUT_INVALID`，零写入；
9. 跨作者 / 错 Work / Chapter / candidate / run / issue → 404；
10. malformed UUID / maxChapters / 非法 content / digest → 400
    `VALIDATION_FAILED`，零写入；
11. 直接 SQL 绕过：旧 run、disposition、错 Story Bible version、
    跨链 issue、非 candidate 状态均被数据库 guard 拒绝；
12. UPDATE / DELETE candidate 被触发器拒绝；
13. 成功 / 失败 / 幂等后原 candidate、chapter、task、正式版本、Story Bible /
    Entity / WorkSetting 计数与字段不变；
14. DTO 不含 prompt / raw response / Cookie / Key / 租约。

迁移验证：

- 全新空库执行全部 migration；
- 记录真实 migrations / tables / triggers / CHECK；
- 基线 **26 / 36 / 42 / 122**，本卡新增 1 张表；
- 必须同时验证 Prisma schema / migrate deploy。

## 灵敏度

至少两项，执行后恢复：

1. 去掉写锁内 source snapshot digest 重验 →
   “生成期间 Story Memory 变化”用例失败；
2. 去掉唯一键或幂等早退 →
   重复 / 并发用例出现第二行或 Provider 重调，目标用例失败。

可追加：去掉数据库 issue-disposition guard → 直接 SQL 绕过用例失败。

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

- 允许 migration；空库计数必须记录真实结果；
- 既有九段生产 E2E 必须保持 **296** 且全部 exit 0；
- 本卡无 API / client / UI / Worker / Coordinator 改动。

## 文档

- `docs/03`：新增表、复合外键、唯一键、append-only 与状态；
- `docs/04`：从 `AT-WF-886` 开始增加持久化验收；
- `docs/07`：记录 R-B 与下一步 API / client；
- `docs/08`：记录 preview → commit 的 source snapshot / digest / 幂等语义；
- `docs/09`：更新能力、当前下一步、计数、决策与风险；
- `CURRENT.json` 完成后写 `ready_for_review`、真实 `traeCommit`。

## 不做

- HTTP API / client / UI / 浏览器 E2E；
- 把修订候选写入现有 `chapter_candidates`；
- 自动采纳、正式版本、Story Bible / Entity / WorkSetting 写回；
- 自动处置 issue、自动重试 Provider；
- Worker / Coordinator / Runtime / ToolWorkflow / 队列；
- 修订 diff UI、历史、撤销、改判或批量问题；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区状态、迁移 / 空库计数、
增量与全仓测试、九段 E2E、静态 / build、两项灵敏度、幂等 / 并发 /
source-stale 证据与未做项。
