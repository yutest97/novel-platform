# Trae 任务卡：C1-D-D-D-R-E-A 修订候选提交为正式章节版本

## 前置

- R-A 修订 Agent / 内存 preview 已通过；
- R-B 修订候选 append-only 持久化已通过；
- R-C 修订候选 API / strict client 已通过；
- R-D 修订候选 UI / 浏览器 E2E 已通过；
- 正式章节版本仍由作者显式采纳，append-only，不原地覆盖。

本卡只做数据库约束和 workflow 服务层：

- 作者显式把一条已保存的修订候选提交为**新的正式章节版本**；
- 正文从修订候选逐字复制；
- 原来源章节候选只完成一次 `candidate → adopted`，防止之后又被独立采纳；
- 不接 HTTP / client / UI，不自动提交。

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/automation/CURRENT.json`
5. 读取 R-A、R-B、R-B-REV-01、R-C、R-D 卡
6. 读取 `chapter/adoption.ts`、`chapter_versions` migration、R-B
   migration / Prisma model、audit 与真实 PostgreSQL 测试模式

代码基线：以 `CURRENT.json.baseCommit` 为准。
执行方：Trae。
工作区除 `.tmp/` 外必须干净；不得推送远端。

## 允许修改

- 新增 migration：
  `packages/db/prisma/migrations/<timestamp>_c1d_ddd_re_a_revision_formal_version_commit/migration.sql`
- `packages/db/prisma/schema.prisma`
- `packages/auth/src/audit.ts`（仅新增审计 action）
- `packages/workflow/src/novel/continuity-revision-commit-service.ts`
- `packages/workflow/src/index.ts`
- 新增 workflow 真实 PostgreSQL 测试
- `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- R-A / R-B / R-C / R-D 的既有 Agent、candidate、route、client、UI 语义；
- Q-A / Q-B / Q-C disposition 语义；
- 既有 `adoptChapterCandidate` / human save / finalize / restore 行为；
- Story Bible / Entity / WorkSetting；
- Worker / Coordinator / Runtime / ToolWorkflow；
- 自动采纳 / 自动处置 / 自动写回；
- 已验收并推送的历史 migration。

## 数据模型

扩展 `chapter_versions`，保留 append-only：

```text
source = ai | human | revision

ai:
  source_candidate_id IS NOT NULL
  source_revision_candidate_id IS NULL

human:
  source_candidate_id IS NULL
  source_revision_candidate_id IS NULL

revision:
  source_candidate_id IS NOT NULL
  source_revision_candidate_id IS NOT NULL
```

新增列：

```text
source_revision_candidate_id UUID NULL
```

约束：

- `source_revision_candidate_id` 部分唯一（非空时唯一）：
  同一修订候选最多产生一个正式版本；
- `(source_revision_candidate_id, work_id, chapter_id)` 复合外键指向
  `novel_continuity_revision_candidates(id, work_id, chapter_id)`；
- 既有 `source_candidate_id` 部分唯一保留；
- source / 两列组合必须满足上表；
- 既有正式版本行不回填：`ai` / `human` 行为不变；
- Prisma 增加对应可选列、relation、反向 relation 与唯一约束；
- migration 必须能在全新空库和已有 27 条 migration 的库运行。

## 服务契约

新增：

```ts
commitNovelContinuityRevisionAsChapterVersion(db, {
  authorId,
  workId,
  chapterId,
  revisionCandidateId,
  meta?
})
```

### 事务与锁

固定在同一 `runWorkWrite` 事务内：

1. 取 Work 级 advisory lock；
2. `requireOwnedWork`；
3. 锁 chapter 行；
4. 锁 revision candidate 行；
5. 锁 source chapter candidate 行；
6. 重读当前最新正式版本并分配 `versionNo + 1` / `parentVersionId`；
7. INSERT `chapter_versions`；
8. source candidate `candidate → adopted`；
9. chapter 状态 → `in_review`；
10. 写审计；
11. 任一步失败整体回滚。

### 准入

- revision candidate 必须属于同一 author / Work / Chapter；
- 来源候选必须就是 revision candidate 的 `source_candidate_id`，
  且同 Work / Chapter；
- revision candidate 状态仍是 `candidate`；
- source chapter candidate 状态必须是 `candidate`；
- chapter 状态必须允许采纳（与 `adoptChapterCandidate` 同一开放状态集合）；
- 畸形 UUID `VALIDATION_FAILED`；
- 不存在 / 跨作者 / 错链统一 404
  `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`；
- source candidate 已被其它操作 adopted / 不再是 candidate → 409
  `CONTINUITY_REVISION_SOURCE_CHANGED`，零写入；
- chapter 已 finalized / abandoned → 409
  `CHAPTER_STATE_INVALID_FOR_ADOPTION`，零写入。

本卡**不**重新检查 issue disposition：

- 修订候选已经按 R-B 的未处置快照生成；
- 作者之后把 issue 标为 handled / ignored，不应让已保存候选永久无法提交；
- 这是“提交已保存候选”，不是再次生成。

### 创建正式版本

- `content` / `word_count` 从 revision candidate 原样复制，
  不做 trim、换行归一或重新生成；
- `source='revision'`；
- `source_candidate_id = revision.source_candidate_id`；
- `source_revision_candidate_id = revision.id`；
- `parent_version_id` = 当前最新正式版本；
- `created_by` = 会话 author；
- source chapter candidate：唯一允许 `candidate → adopted`；
- chapter 状态：进入 `in_review`，不进入 finalized；
- 不写 summary / facts；
- 不修改 issue disposition；
- 不写 Story Bible / Entity / WorkSetting。

### 幂等与冲突

- 同一 `revisionCandidateId` 已有正式版本：
  - 返回既有 version；
  - `deduplicated=true`；
  - 不新增版本、不重复改状态、不重复写审计；
  - 即使章节后来 finalized，重复提交仍幂等返回既有版本；
- 并发同 revision candidate：
  - Work 锁串行；
  - 数据库部分唯一兜底；
  - 最终只有一个正式版本；
- 同章节两个不同 revision candidate 指向同一 source candidate：
  - 第一个成功后 source candidate 已 adopted；
  - 第二个返回 409 `CONTINUITY_REVISION_SOURCE_CHANGED`；
- 版本号 / 来源唯一冲突 → `CHAPTER_VERSION_CONFLICT`；
- 死锁 / 序列化失败 → `CONCURRENT_MODIFICATION`。

### 审计

新增 action，例如：

```text
chapter.revision_candidate_committed
```

detail 只允许：

```text
workId
chapterId
sourceCandidateId
revisionCandidateId
versionId
versionNo
wordCount
```

不得包含正文、prompt、provider raw response、Key、Cookie、Story Memory 或
snapshot。

## 测试

新增真实 PostgreSQL 至少 14 条：

1. 合法提交：versionNo / parent / 正文 / 字数 / source 三列精确；
2. 原 source candidate 变 adopted，revision candidate 仍 candidate；
3. chapter → in_review，audit 恰一条且无正文；
4. 同 revision candidate 重放 200-equivalent：同 version、无新行 / 审计；
5. 章节后来 finalized 后重复提交仍幂等；
6. 不存在 / 跨作者 / 错 Work / 错 Chapter / 错 source candidate 统一 404；
7. chapter finalized / abandoned 首次提交拒绝零写入；
8. source candidate 先被普通采纳 → 409 source changed 零写入；
9. 两个 revision candidate 共用同一 source candidate：一个成功、另一个 409；
10. 并发同 revision candidate 最终只一个版本；
11. 并发同章节不同 source candidate 得到连续版本号；
12. 数据库 source 组合约束：
    ai 缺 source candidate / revision 缺任一来源 / human 带来源均拒绝；
13. 跨 Work / Chapter 的 revision FK 直接写库拒绝；
14. UPDATE / DELETE `chapter_versions` 仍 append-only。
15. 既有 AI / human 采纳路径全部回归。
16. 失败路径不改 chapter / candidates / versions / audit。

现有测试不得放宽或删除。

## 灵敏度

至少两项，执行后恢复：

1. 去掉 source candidate `status='candidate'` 校验 →
   已被采纳来源的 409 用例失败；
2. 去掉 revision candidate 幂等早退 → 重复提交新增第二个版本 / 审计，
   对应用例失败；
3. 可追加：移除 revision source FK → 跨链直接写库用例失败。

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

- 空库 expected：**28 migrations / 37 表 / 44 触发器 / 131 CHECK**；
  若 migration 合理改变 CHECK，必须给出精确原因和新计数。
- 九段生产 E2E 保持 **307** 且全部 exit 0；
- 跑后还原 `docs/screenshots`、`apps/web/next-env.d.ts` 并清理
  `.e2e-*`；不得把 E2E 产物纳入提交。

## 文档

- `docs/03`：chapter_versions 新 source / 两来源列 / FK / 唯一约束；
- `docs/04`：从后续 AT-WF 编号新增服务验收与幂等 / 并发 / 数据库约束；
- `docs/07`：记录 R-E-A 与下一步 API / client；
- `docs/08`：记录 commit 服务顺序、状态迁移、审计与不做边界；
- `docs/09`：更新能力、计数、下一步、风险；
- `CURRENT.json` 完成后写 `ready_for_review`、真实 `traeCommit`。

## 不做

- HTTP route / client / UI / 浏览器 E2E；
- 自动提交 / 自动采纳 / 自动处置 issue；
- 修改正文候选内容；
- Story Bible / Entity / WorkSetting 写回；
- Worker / Coordinator / Runtime / ToolWorkflow；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、schema / migration、
真实 PostgreSQL 测试、全仓、九段 E2E、空库、静态 / build、两项以上灵敏度、
幂等 / 并发 / 失败零写入证据与未做项。
