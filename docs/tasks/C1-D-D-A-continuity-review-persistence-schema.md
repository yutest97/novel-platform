# Trae 任务卡：C1-D-D-A Continuity 审阅持久化表结构与约束

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/03-data-model.md` 的 Story Bible / chapter candidate / review run
4. 读取 `docs/tasks/C1-D-C-continuity-candidate-service.md`
5. 读取 `packages/workflow/src/novel/continuity-agent.ts`
6. 读取 `packages/workflow/src/novel/continuity-service.ts`
7. 读取 `chapter_review_runs` / `chapter_review_issues` 的既有 migration 与 guard

代码基线：`79050ec`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`79050ec`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只新增 Continuity 审阅结果的持久化表结构、数据库约束和真实 PostgreSQL
测试。不新增持久化服务、Provider 调用接线、Worker / Coordinator /
ToolWorkflow / HTTP API / UI，不做自动采纳或写回。

## Migration

新增一份 migration，创建两张表：

```text
novel_continuity_review_runs
novel_continuity_review_issues
```

不修改已推送 / 已验收的历史 migration。

## review runs

`novel_continuity_review_runs` 至少包含：

```text
id
work_id
chapter_id
candidate_id
story_bible_id
story_bible_version_no
source_revisions jsonb
source_revisions_digest char(64)
input_digest char(64)
agent_name
agent_version
provider
model
status
passed nullable
issue_count
memory_truncated
error_code nullable
created_at
started_at
finished_at nullable
```

要求：

1. `source_revisions` 只能是本次 Story Memory 的七类
   `{artifactType, artifactId, revisionNo}` 安全快照，不存 prompt / 正文 /
   raw response；
2. `source_revisions_digest` / `input_digest` 必须是 64 位小写 hex；
3. Agent 身份固定白名单 `novel.continuity` / `1.0.0`；
4. status 只允许 `running|succeeded|failed`；
5. `issue_count` 0..20；
6. `succeeded` ⇔ `passed IS NOT NULL`、`finished_at IS NOT NULL`、
   `error_code IS NULL`；
7. `passed=true` 时 `issue_count=0`；`passed=false` 时 `issue_count>0`；
8. `running|failed` 时 `passed IS NULL`；`failed` 必须有 `error_code`；
9. `UNIQUE(candidate_id, input_digest)`：同输入幂等，失败重试复用同一行；
10. candidate 使用 `(candidate_id, chapter_id, work_id)` 复合外键；
11. chapter / work 复合外键；
12. Story Bible version 必须属于同一 Work / author；
13. run 可受控更新 `status / provider / model / passed / issue_count /
    memory_truncated / error_code / started_at / finished_at`；归属、摘要、
    digest、Agent 身份、created_at 不可改；
14. DELETE 一律拒绝。

Story Bible 同 Work 约束如无法用现有复合唯一键表达，可在 migration 内增加
必要的复合唯一键或使用现有受控 trigger 模式；不得放宽任何既有约束。

## review issues

`novel_continuity_review_issues` 至少包含：

```text
id
run_id
work_id
chapter_id
candidate_id
ordinal
severity
category
evidence
explanation
suggestion
related_fact_ids uuid[]
related_node_keys text[]
related_chapter_nos integer[]
created_at
```

要求：

1. `(run_id, ordinal)` 唯一，ordinal 从 0 连续；
2. severity `high|medium|low`；
3. category `realm|power|resource|item|knowledge|timeline|foreshadow`；
4. evidence 1..300、explanation / suggestion 1..500，trim 后非空；
5. 三类引用数组各 0..20，数组内不得重复；
6. issue 使用 `(run_id, candidate_id, chapter_id, work_id)` 复合外键指向 run；
7. 只有 `succeeded` 且 `passed=false` 的 run 能插入问题；
8. issue append-only：UPDATE / DELETE 一律拒绝；
9. 表中没有正文全文、prompt、模型原始响应或租约列。

## 测试

新增真实 PostgreSQL 测试文件，至少 15 条：

1. 合法 succeeded/passed=true 的 run；
2. 合法 succeeded/passed=false + 1..20 条 issue；
3. running / failed 状态与 passed / finished / error 约束；
4. passed=true + issue_count>0 拒绝；
5. passed=false + issue_count=0 拒绝；
6. issue_count 21 拒绝；
7. 非小写 / 非 64 hex digest 拒绝；
8. 非白名单 Agent 身份拒绝；
9. 同 candidate + input_digest 重复拒绝；
10. candidate 跨 Work / Chapter 的组合外键拒绝；
11. Story Bible version 跨 Work 拒绝；
12. run 身份 / digest / created_at 篡改拒绝；
13. run DELETE 拒绝；
14. issue 重复 ordinal / 非法 severity / category / 超长文本拒绝；
15. issue 引用数组重复 / 超量拒绝；
16. non-succeeded 或 passed=true run 插 issue 拒绝；
17. issue UPDATE / DELETE 拒绝；
18. 空库 migration 成功，并记录实际 migrations / tables / triggers / CHECK。

## 灵敏度

至少三项，必须真实复现失败后恢复：

1. 删除 candidate 三列复合外键 → 跨 Work / Chapter 用例失败；
2. 放宽 issue insert guard → non-succeeded / passed=true 插问题用例失败；
3. 删除 issue UPDATE / DELETE trigger → append-only 用例失败。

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

- workflow 从 **1090** 起，全量从 **2316** 起；
- 九段 E2E **261** 回归；
- migration 必须能在全新空库成功；
- 不新增 API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow /
  持久化服务 / 新错误码。

## 文档

更新 `docs/03` 数据模型、`docs/04`、`docs/07`、`docs/08`、`docs/09`。

## 不做

- run 创建 / 更新服务，Continuity Provider 调用持久化；
- API / UI / Worker / Coordinator / Runtime / ToolWorkflow；
- Librarian、Story Bible / Entity / WorkSetting 写回；
- 自动改写、自动采纳、重试 / 取消 / 问题处置；
- RAG / 图谱；
- 修改历史 migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、migration 名称、两张表、
复合外键 / guard / append-only、测试数、空库计数、全量 / 九段 E2E、静态检查、
build、三项灵敏度与未做项。
