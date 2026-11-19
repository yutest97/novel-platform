# Trae 任务卡：C1-D-D-C-C running start / success completion

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-C-B-continuity-review-lifecycle-service.md`
4. 读取 `docs/tasks/C1-D-D-C-B-REV-01-renew-lease-expiry-error.md`
5. 读取 `packages/db/prisma/migrations/20261116100000_c1d_d_a_continuity_review_persistence/migration.sql`
6. 读取 `packages/workflow/src/novel/continuity-service.ts`
7. 读取 `packages/workflow/src/novel/continuity-review-lifecycle.ts`
8. 读取 `packages/workflow/src/novel/continuity-review-store.ts`
9. 读取对应 persistence / lifecycle / store 测试

代码基线：`5058481`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`5058481`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只补 Continuity review 数据库生命周期中的两个服务原语：

1. 创建首次 `running` attempt；
2. 按显式 fence 把 `running` 原子终结为 `succeeded` 并写完整 issues。

不调用 Provider，不接 Worker / API / UI，不改变 claim / renew / fail /
takeover / read，不新增 migration。

## 共享身份与 digest

从现有 `continuity-review-store.ts` 抽取可复用的内部纯函数，禁止复制一套
易漂移的实现：

- `buildSourceRevisionsDigest(prepared)`
- `buildInputDigest(prepared, sourceRevisionsDigest)`

只允许在 workflow 内部导出；不得扩大公开 API 返回正文、Story Memory、
source refs JSON 或 digest。现有 `persistNovelChapterCandidateContinuityReview`
必须继续使用同一实现，既有 18 条 store 测试保持不变。

## start service

新增内部函数，名称可调整：

```text
startNovelContinuityReviewAttempt
```

输入至少：

```text
authorId
workId
chapterId
candidateId
maxChapters?
provider
model
writerWorkerId
leaseMs?
```

要求：

1. 复用 `prepareNovelChapterCandidateContinuityInput`，不接受客户端传入的
   正文、Story Bible、source refs 或 digest；
2. 计算同一套 `source_revisions_digest` / `input_digest`；
3. 进入 `runWorkWrite` 后按 `(candidate_id, input_digest)` 查询现有 run；
4. 无现有行：
   - 插入 `running`；
   - `attempt_no=1`、`attempt_token` 由数据库默认生成；
   - `locked_by=writerWorkerId`；
   - `started_at / lease_until / heartbeat_at` 全部用
     `clock_timestamp()`；
   - provider / model 使用服务端身份；
   - 返回安全的 attempt handle；
5. 已存在 `succeeded`：
   - 返回 terminal 状态与现有 runId；
   - 零写入、不创建新 attempt；
   - 可复用安全 issues reader；
6. 已存在 `running`：
   - 返回 busy，不覆盖 owner / token / lease；
7. 已存在 `failed`：
   - 返回 retry_required，不自动 claim；调用方必须显式走
     `claimNovelContinuityReviewRetry`；
8. 并发 start 同一 candidate + digest：
   - Work 锁串行化；
   - 只创建一条 run；
   - 两个调用返回同一 runId / 同一 attempt；
9. 跨作者、candidate / chapter / work 不匹配、候选非 `candidate`、
   Story Bible 缺失或非法 `maxChapters`，沿用 C1-D-C 的既有稳定错误，
   且 Provider 0 次、零写入。

不得返回正文、Story Memory、prompt、raw response、source refs JSON 或
digest 原文。

## success completion service

新增内部函数，名称可调整：

```text
completeNovelContinuityReviewAttemptSuccess
```

输入至少：

```text
authorId, runId, writerWorkerId,
expectedAttemptNo, expectedAttemptToken,
passed, memoryTruncated, issues,
provider, model
```

要求：

1. `issues` 只能接收 C1-D-B 已通过 Schema / 业务校验的安全结构化问题；
2. 先只读取得 workId，再进入 `runWorkWrite`；
3. 事务内 `FOR UPDATE`，必须同时匹配：
   - run 仍为 `running`；
   - `locked_by = writerWorkerId`；
   - `attempt_no = expectedAttemptNo`；
   - `attempt_token = expectedAttemptToken`；
4. 匹配后同一事务：
   - 更新为 `succeeded`；
   - `passed / issue_count / memory_truncated / finished_at` 自洽；
   - provider / model 更新为本次安全身份；
   - 清空 `locked_by / lease_until / heartbeat_at`；
   - 按 ordinal 写全部 issues；
5. `passed=true` 必须 issue_count=0、不写 issue；
   `passed=false` 必须 1..20 条，实际行数严格相等；
6. 任一 issue 写失败、deferred exact-count 失败或 fence 变化，整个事务回滚；
7. 旧 token、旧 attempt、错误 worker、非 running、不存在 / 跨作者：
   - `NOVEL_RUN_LEASE_LOST`；
   - 零写入，不覆盖 succeeded / failed / 新 attempt；
8. 返回安全 DTO，不含正文 / digest / source JSON / prompt / raw / 租约；
9. 不改 candidate / chapter / Story Bible / generation_tasks / audit /
   task_contexts / llm_call_logs / Entity / WorkSetting。

## 与现有 D-B 的关系

- 本卡不调用 `runNovelContinuity`；
- 不改变 `persistNovelChapterCandidateContinuityReview` 的公开签名与直接
  succeeded 行为，避免把 Provider 执行混入本卡；
- 只共享 digest / issue reader / 安全 DTO 等纯逻辑；
- Provider 驱动的 start → invoke → success / fail 编排留给后续卡。

## 测试

新增真实 PostgreSQL 测试，建议放在
`packages/workflow/test/novel-continuity-review-start-completion.test.ts`，
至少覆盖 16 条：

1. 首次 start：running / attempt 1 / token UUID / 锁三件套 / SQL UTC DTO；
2. 省略 attempt 的数据库默认仍为 1，服务不伪造更高 attempt；
3. 同候选同 digest 已有 succeeded：terminal 返回、零写入；
4. 已有 running：busy、不覆盖 owner / token / lease；
5. 已有 failed：retry_required、不自动重试；
6. 并发 start：只一条 run、两个调用同 runId、attempt 1；
7. start 跨作者 / 跨候选 / 非 candidate / 非法 maxChapters：稳定错误且零写入；
8. 输入正文 / Story Memory / refs 变化会生成不同 digest，各自可 start；
9. 对象键顺序变化不影响 input digest；
10. success passed=true：running→succeeded、0 issue、清锁；
11. success passed=false：N issue 与 issue_count 严格一致；
12. success fence 任一不符：LEASE_LOST，逐字段不变；
13. stale attempt 不覆盖 takeover 后的新 attempt；
14. 少插 issue / issue 写入异常：整事务回滚，run 仍 running；
15. success 不产生业务表 / audit / task_contexts / llm_call_logs 副作用；
16. 安全 DTO 与数据库行不泄漏正文 / digest / source JSON / prompt / raw；
17. persistence 45、store 18、lifecycle 22 全回归；
18. exact-count / append-only / succeeded 终态仍成立。

灵敏度至少三项，恢复后全绿：

1. 去掉 start 的 `locked_by / lease / heartbeat` 写入 → 首次 start 用例失败；
2. 去掉 completion 的 attempt token fence → stale token 用例失败；
3. 少写一条 issue → deferred exact-count 用例失败并整体回滚。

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

基线：workflow **1175**、全量 **2401**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

不做新 migration；如果只增加服务与测试，空库计数必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-645` 开始。

## 不做

- 调用 Continuity Provider；
- 改造现有 D-B 公开函数为生命周期编排；
- Worker / HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
- claim / renew / fail / takeover / read 行为改动；
- 新 migration / 表 / 列、放宽数据库约束；
- 自动采纳 / 问题处置 / 正文改写；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、start / completion 合同、
共享 digest、幂等与状态返回、fence、exact-count / 回滚、测试数、
九段 E2E、空库计数、静态检查、build、三项灵敏度与未做项。
