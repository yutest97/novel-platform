# Trae 任务卡：C1-D-D-B Continuity 成功结果原子持久化服务

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-C-continuity-candidate-service.md`
4. 读取 `docs/tasks/C1-D-D-A-continuity-review-persistence-schema.md`
5. 读取 `docs/tasks/C1-D-D-A-REV-01-issue-count-consistency.md`
6. 读取 `packages/workflow/src/novel/continuity-service.ts`
7. 读取 `packages/workflow/src/novel/story-memory-snapshot.ts`
8. 读取 `packages/workflow/src/novel/artifact-support.ts` 的 `stableStringify`
9. 读取 `packages/works/src/work-lock.ts`

代码基线：`4a8602d`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`4a8602d`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只实现 **成功结果** 的原子持久化服务：复用 Continuity 只读候选装配与
Agent，在一次事务中写 succeeded run 和完整 issue 明细。暂不引入
running / failed 生命周期、重试 / 租约 / Worker / Coordinator /
ToolWorkflow / API / UI。

## 服务入口

新增 `packages/workflow/src/novel/continuity-review-store.ts`：

```text
persistNovelChapterCandidateContinuityReview(db, {
  authorId,
  workId,
  chapterId,
  candidateId,
  maxChapters?,
  provider,
})
```

复用 C1-D-C 的候选 / Chapter / Work / Story Memory 同快照校验；不得复制另一套
身份或 Story Bible 校验。

公开返回：

```text
runId
deduplicated
workId
chapterId
candidateId
chapterNo
storyBibleId
storyBibleVersionNo
passed
memoryTruncated
issueCount
issues
provider
model
usage: ModelUsage | null
```

不返回候选正文全文、prompt、原始响应、Key / Cookie、source refs 原始 JSON、
input_digest、租约或数据库内部行。

## 输入摘要与来源

1. 从同一 Story Memory 快照取七类 `sourceRevisions`；
2. `source_revisions_digest` = SHA-256(`stableStringify(sourceRevisions)`)；
3. `input_digest` = SHA-256(canonical JSON)，至少包含：
   - `agent_name=novel.continuity` / `agent_version=1.0.0`；
   - work / chapter / candidate 身份；
   - candidate 正文；
   - chapterNo / title；
   - Story Bible id / version；
   - seven source refs；
   - finalizedChapters / acceptedFacts / truncated；
   - effective maxChapters。
4. digest 必须 64 位小写 hex；
5. 正文只用于摘要计算和 Provider 请求，不写入任何表。

## 读取与幂等

1. 只读准备事务内查找 `UNIQUE(candidate_id, input_digest)` 对应的现有 run；
2. 若已有 `succeeded` run：
   - 读取 issues（按 ordinal）；
   - 返回 `deduplicated=true`、`usage=null`；
   - Provider 0 次；
3. 没有现有 run 才调用现有 `runNovelContinuity`，`temperature: 0`；
4. Provider / Agent 失败时零写入，run / issue 均 0；
5. 本卡不创建 `running` 或 `failed` run；遇到非 succeeded 的同 digest 行
   属于数据库状态损坏，稳定 `WORKFLOW_INTERNAL_ERROR`，不得覆盖。

## 成功提交

Provider 成功后，在 `runWorkWrite(db, workId, ...)` 作品级 advisory lock 与单事务内：

1. 再次读取同 candidate + input_digest，处理并发唯一键竞争；
2. 若已有 succeeded run，读取后返回 `deduplicated=true`；
3. 否则 INSERT 一条 `succeeded` run：
   - `passed` / `memory_truncated` / `issue_count` 来自 Agent 校验输出；
   - `agent_name/version`、provider/model 来自真实调用结果；
   - `source_revisions` 及两个 digest 使用准备阶段值；
4. 按 ordinal 0..N-1 插入全部 issue；
5. run + issues 必须同事务；deferred exact-count trigger 不关闭；
6. 任一行写入失败整体回滚；
7. 返回 `deduplicated=false` 与真实 usage。

成功后不更新 run / issue，不写 audit / task_contexts / llm_call_logs /
Story Bible / Entity / WorkSetting；不自动采纳或处置问题。

## 并发边界

允许两个并发调用都实际调用 Provider；数据库唯一键与 Work 写锁必须保证：

- 只持久化一套 run + issues；
- 两个调用最终返回同一 `runId`；
- 数据库 `actualCount = issue_count`；
- 不能插入第二套问题或覆盖已完成 run。

不承诺本卡消除并发 Provider 重复调用；running claim / lease 留给后续生命周期卡。

## 测试

新增真实 PostgreSQL 测试，至少 18 条：

1. passed=true 成功 → 1 run、0 issues、usage 非空；
2. passed=false 成功 → 1 run、N issues、actualCount=issue_count；
3. 候选正文只进入 input digest / Provider draft，表中与 DTO 均无正文全文；
4. source_revisions 与 Story Memory 七类一致，digest 正确；
5. input_digest 对对象键顺序稳定；
6. 同输入第二次调用 → deduplicated=true、Provider 0 次、同 runId；
7. 不同 input_digest → 新 run；
8. Provider 失败 → 0 run / 0 issue，原错传播；
9. `AGENT_OUTPUT_INVALID` → 0 run / 0 issue，保留安全 callMetadata；
10. 跨作者 / 跨章节 / adopted candidate → Provider 0、0 写入；
11. Story Bible version / source refs 损坏 → Provider 0、0 写入；
12. 两个并发同输入调用 → 数据库恰 1 run + 1 套 issues，返回值 runId 一致；
13. candidate / Story Bible / audit / task_contexts / llm_call_logs 不被服务改动；
14. DTO 不含 draft / prompt / raw response / Key / lease / source JSON；
15. 已有 succeeded run 的 provider/model/passed/issues 正确回读；
16. 遇到人为写入的非 succeeded 同 digest 行 → `WORKFLOW_INTERNAL_ERROR`，
    不覆盖该行；
17. input maxChapters 仍沿用 C1-D-C 的 `undefined` / 非法值规则；
18. 成功提交后 deferred exact-count 与 append-only 约束继续成立。

## 灵敏度

至少三项，必须真实复现失败后恢复：

1. 删除现有 succeeded run 的幂等前置读取 → Provider 0 次用例失败；
2. 临时把候选正文写入 run 的某个测试列 / 返回值 → 泄漏用例失败；
3. 临时跳过 issue INSERT（最多少插）→ deferred exact-count 使成功事务整体失败；

恢复后本卡测试全绿。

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

- workflow 从 **1118** 起，全量从 **2344** 起；
- 九段 E2E **261** 回归；
- 空库仍为 **25 / 35 / 40 / 116**；
- 无 migration / API / UI / Worker 模式 / Coordinator / Runtime /
  ToolWorkflow / 新错误码。

## 文档

更新 `docs/03`（仅服务口径，无表变化）、`docs/04`、`docs/07`、`docs/08`、
`docs/09`。

## 不做

- running / failed 生命周期、失败 run、租约 / attempt token / 重试；
- Worker / Coordinator / Runtime / ToolWorkflow；
- API / UI / 浏览器 E2E；
- 问题处置 / 自动采纳 / 改写；
- Librarian、Story Bible / Entity / WorkSetting 写回；
- RAG / 图谱、migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、服务入口、digest 规则、
幂等 / 并发边界、原子提交、失败零写入、Provider 次数、测试数、九段 E2E、
空库、静态检查、build、三项灵敏度与未做项。
