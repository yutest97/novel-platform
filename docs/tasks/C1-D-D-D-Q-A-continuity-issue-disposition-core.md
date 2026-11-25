# Trae 任务卡：C1-D-D-D-Q-A Continuity 问题处置持久化核心

## 产品决策

用户已确认连续性问题的处置边界：

1. 先允许作者把问题标记为 `handled`（已处理）或 `ignored`（忽略）；
2. 后续再单独实现“根据问题生成新的正文修订候选”；
3. 暂不允许 Continuity 直接写回 Story Bible / Entity / WorkSetting；
4. 不允许自动采纳、自动重试或自动改正文。

本卡只做第 1 步的持久化与服务核心，不做 HTTP API、client、UI 或浏览器 E2E。

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/automation/CURRENT.json`
4. 读取 `C1-D-D-A`、`C1-D-D-D-I`、`C1-D-D-D-P` 卡
5. 读取 continuity review migration、`continuity-review-read.ts`、
   `continuity-review-store.ts`、`work-lock.ts` 与相邻服务测试模式

代码基线：以 `CURRENT.json.baseCommit` 为准。
执行方：Trae。
工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 允许修改

- 新增一份 migration：
  `packages/db/prisma/migrations/<new>_c1d_ddd_qa_continuity_issue_disposition/`
- 新增服务：
  `packages/workflow/src/novel/continuity-issue-disposition-service.ts`
- `packages/workflow/src/index.ts` 只补必要导出
- 新增真实 PostgreSQL 测试：
  `packages/workflow/test/novel-continuity-issue-disposition-service.test.ts`
- `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- 已验收的 migration；只能新增 migration
- continuity review run / issue 的既有业务字段与状态机
- read API 的响应形状
- Agent / Provider / Worker / 队列 / Coordinator
- 正文候选、正式版本、Story Bible、Entity、WorkSetting
- 自动采纳 / 自动重试 / 自动写回

## 数据模型

新增 append-only 表 `novel_continuity_issue_dispositions`：

- 一条 issue 最多一条 disposition，以 `issue_id` 为主键；
- `issue_id / run_id / work_id / chapter_id / candidate_id / author_id`
  必须用复合外键钉死同一 issue、run、候选与 Work；
- `issue.work_id + author_id` 必须命中 `works(id, author_id)`；
- `decision` 只允许：
  - `handled`
  - `ignored`
- `decided_at` 使用数据库时钟；
- UPDATE / DELETE 一律由触发器拒绝；
- 不新增自由文本、原因、prompt、正文副本或模型响应。

数据库必须兜底：

1. issue 必须属于一个 `succeeded` 且 `passed=false` 的 run；
2. disposition 的 issue / run / candidate / chapter / work / author 全部同源；
3. 目标 run 必须是该 candidate 当前最近一次 run；
4. 同一 issue 只能有一条 disposition；
5. 非法 decision、跨作者、旧 run、悬空 / 错配 issue 一律拒绝并回滚。

服务层还需做同样的作者与最新 run 校验，不能只依赖触发器的报错文本。

## 服务契约

新增纯服务：

```ts
decideNovelContinuityIssueDispositionInTx(tx, input)
decideNovelContinuityIssueDisposition(db, input)
```

输入至少：

```ts
{
  authorId,
  workId,
  chapterId,
  candidateId,
  runId,
  issueId,
  decision: 'handled' | 'ignored'
}
```

行为：

- 身份只来自服务端会话；workId / chapterId / candidateId / runId / issueId
  全部严格 UUID 校验；
- 使用作品级 advisory lock：开事务 → `lockWork` → 事务内重读全部事实；
- issue 不存在、跨作者、跨 Work / Chapter / Candidate、run 不匹配、
  run 不是最新一次、issue 不属于 succeeded + passed=false run：
  统一 `CONTINUITY_ISSUE_NOT_FOUND` 404；
- 首次写入返回：

```ts
{
  issueId,
  runId,
  decision,
  decidedAt,
  deduplicated: false
}
```

- 同 issue + 同 decision 重试：返回既有行，`deduplicated=true`，
  不更新 `decided_at`；
- 同 issue + 不同 decision：稳定
  `CONTINUITY_ISSUE_DISPOSITION_CONFLICT` 409；
- 非法 decision：`VALIDATION_FAILED`；
- 任何失败零写入；
- 不修改 run、issue、task、candidate、chapter、Story Bible 或正式版本；
- 不调用 Provider、不创建 generation task、不写 `llm_call_logs` / audit /
  `task_contexts`。

本卡定义 disposition 是首次作者决定且不可改判；若以后需要撤销 / 改判，
另建 append-only decision history 卡，不在本卡夹带。

## 测试

必须使用真实 PostgreSQL，至少覆盖：

1. `handled` 首次写入成功；
2. `ignored` 首次写入成功；
3. 同 decision 幂等，返回 `deduplicated=true` 且时间不变；
4. 不同 decision 稳定 409；
5. 跨作者统一 404；
6. 错误 workId / chapterId / candidateId / runId / issueId 统一 404；
7. 非最新 run 统一 404；
8. 非 succeeded / passed=true run 的绕过写入被数据库拒绝；
9. 非法 decision 被数据库 CHECK 拒绝；
10. 直接 UPDATE / DELETE disposition 被触发器拒绝；
11. 并发同 decision 最终只有一行，服务结果稳定；
12. 服务失败零副作用：run / issue / task / candidate / chapter 均不变；
13. 直接 SQL 绕过服务写跨作者或旧 run 仍被数据库 guard 拒绝。

## 灵敏度

至少两项，执行后恢复：

1. 移除“最新 run”校验 → 旧 run 用例失败；
2. 移除同 decision 的幂等分支或不同 decision 的冲突分支 →
   对应用例失败。

如额外移除数据库 `issue_id` 唯一键，证明服务层兜底仍不能替代数据库约束，
可作为第三项。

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

- 空库运行全部 migration，记录真实的 migrations / tables / triggers / CHECK；
- 本卡无 API / client / UI，完整 E2E 继续跑既有九段回归；
- 基线：workflow 1303 / web 1013 / worker 75 / 全仓 2643 /
  E2E 286 / 空库 25 / 35 / 40 / 121。

## 文档

- `docs/03` 增加 disposition 表、约束和不可变性；
- `docs/04` 从 `AT-WF-849` 开始增加验收；
- `docs/07` 记录 Q-A；
- `docs/08` 记录作者处置服务契约与“不改正文、不写回”的边界；
- `docs/09` 更新当前下一步、计数、决策与风险；
- `CURRENT.json` 完成后写 `ready_for_review`、真实 `traeCommit`。

## 不做

- HTTP API / client / UI / 浏览器 E2E；
- 根据问题生成修订候选；
- 正文改写、候选采纳、正式版本；
- Story Bible / Entity / WorkSetting 写回；
- 撤销 / 改判历史；
- 自动重试、自动处置、自动入队；
- Coordinator / Runtime / ToolWorkflow；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、迁移与空库计数、全仓测试、
九段 E2E、静态检查、build、两项灵敏度、未做项。
