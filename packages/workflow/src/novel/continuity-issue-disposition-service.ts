/**
 * C1-D-D-D-Q-A：Continuity 问题处置持久化核心。
 *
 * 边界：
 * - 只记录作者对**当前最新 succeeded + passed=false run** 的单条 issue 的
 *   首次处置（`handled` / `ignored`）；
 * - 不生成修订候选、不改正文 / 候选 / 正式版本 / Story Bible / Entity /
 *   WorkSetting；不调 Provider、不创建任务、不写 `llm_call_logs` / audit /
 *   `task_contexts`；
 * - 同 issue 的处置不可变：同 decision 幂等，不同 decision 稳定 409；
 * - 所有归属校验先于幂等 / 冲突判断：issue 不存在、跨作者、跨 Work / Chapter /
 *   Candidate、run 不匹配、run 不是最新一次、issue 不属于 succeeded +
 *   passed=false run，统一 `CONTINUITY_ISSUE_NOT_FOUND` 404；
 * - 失败零写入：校验全部在插入之前，插入失败由事务整体回滚。
 *
 * 事务与并发：
 * - 开事务 → 作品级 advisory lock → 事务内重读全部事实 → 幂等 / 冲突判断 →
 *   首次插入；
 * - 同一作品的处置串行化，并发同 decision 只会落一行。
 */

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { lockWork, normalizeUuid } from '@novel/works';

import { WorkflowError } from '../errors.js';

/** 允许的处置（稳定白名单，与数据库 CHECK 一致）。 */
export const NOVEL_CONTINUITY_ISSUE_DISPOSITIONS = ['handled', 'ignored'] as const;

export type NovelContinuityIssueDispositionDecision =
  (typeof NOVEL_CONTINUITY_ISSUE_DISPOSITIONS)[number];

/** 处置输入：身份只来自服务端会话，其余 id 由调用方从路径传入。 */
export interface DecideNovelContinuityIssueDispositionInput {
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly runId: string;
  readonly issueId: string;
  readonly decision: NovelContinuityIssueDispositionDecision;
}

/** 安全白名单 DTO：不含问题正文、prompt、模型响应或任何租约字段。 */
export interface NovelContinuityIssueDispositionRecord {
  readonly issueId: string;
  readonly runId: string;
  readonly decision: NovelContinuityIssueDispositionDecision;
  /** PostgreSQL 生成的 UTC ISO 字符串；幂等重试不刷新。 */
  readonly decidedAt: string;
  /** `true` 表示同一决定的幂等重试，没有新增行。 */
  readonly deduplicated: boolean;
}

interface NormalizedInput {
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly runId: string;
  readonly issueId: string;
  readonly decision: NovelContinuityIssueDispositionDecision;
}

type Tx = Prisma.TransactionClient;

/** SQL 片段：timestamptz → 规范 UTC ISO 字符串；NULL 保持 NULL。 */
function iso(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

function notFound(): AuthError {
  return new AuthError('CONTINUITY_ISSUE_NOT_FOUND');
}

function normalizeInput(input: DecideNovelContinuityIssueDispositionInput): NormalizedInput {
  const authorId = normalizeUuid(input.authorId, '作者 id');
  const workId = normalizeUuid(input.workId, '作品 id');
  const chapterId = normalizeUuid(input.chapterId, '章节 id');
  const candidateId = normalizeUuid(input.candidateId, '候选 id');
  const runId = normalizeUuid(input.runId, '审阅运行 id');
  const issueId = normalizeUuid(input.issueId, '问题 id');
  if (!(NOVEL_CONTINUITY_ISSUE_DISPOSITIONS as readonly string[]).includes(input.decision)) {
    throw new AuthError('VALIDATION_FAILED', 'decision 必须是 handled 或 ignored');
  }
  return {
    authorId,
    workId,
    chapterId,
    candidateId,
    runId,
    issueId,
    decision: input.decision,
  };
}

/** Work 必须属于当前作者；否则与"不存在"统一 404。 */
async function assertWorkOwned(tx: Tx, input: NormalizedInput): Promise<void> {
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id" FROM "works" WHERE "id" = $1::uuid AND "author_id" = $2::uuid`,
    input.workId,
    input.authorId,
  );
  if (rows.length === 0) {
    throw notFound();
  }
}

/** 候选必须同时属于当前 Work + Chapter。 */
async function assertCandidateOwned(tx: Tx, input: NormalizedInput): Promise<void> {
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id"
       FROM "chapter_candidates"
      WHERE "id" = $1::uuid
        AND "work_id" = $2::uuid
        AND "chapter_id" = $3::uuid`,
    input.candidateId,
    input.workId,
    input.chapterId,
  );
  if (rows.length === 0) {
    throw notFound();
  }
}

/**
 * 目标 run 必须同源、succeeded + passed=false，且是该 candidate 的**最近一次** run。
 * 最新口径与只读服务保持一致：`created_at DESC, id DESC`。
 */
async function assertLatestFailedConclusionRun(tx: Tx, input: NormalizedInput): Promise<void> {
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT r."id"
       FROM "novel_continuity_review_runs" r
      WHERE r."id" = $1::uuid
        AND r."candidate_id" = $2::uuid
        AND r."chapter_id" = $3::uuid
        AND r."work_id" = $4::uuid
        AND r."status" = 'succeeded'
        AND r."passed" = false
        AND NOT EXISTS (
          SELECT 1
            FROM "novel_continuity_review_runs" newer
           WHERE newer."candidate_id" = r."candidate_id"
             AND (newer."created_at", newer."id") > (r."created_at", r."id")
        )`,
    input.runId,
    input.candidateId,
    input.chapterId,
    input.workId,
  );
  if (rows.length === 0) {
    throw notFound();
  }
}

/** issue 必须属于该 run / candidate / chapter / Work。 */
async function assertIssueOwned(tx: Tx, input: NormalizedInput): Promise<void> {
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id"
       FROM "novel_continuity_review_issues"
      WHERE "id" = $1::uuid
        AND "run_id" = $2::uuid
        AND "candidate_id" = $3::uuid
        AND "chapter_id" = $4::uuid
        AND "work_id" = $5::uuid`,
    input.issueId,
    input.runId,
    input.candidateId,
    input.chapterId,
    input.workId,
  );
  if (rows.length === 0) {
    throw notFound();
  }
}

async function readExistingDecision(
  tx: Tx,
  issueId: string,
): Promise<{ decision: string; decidedAt: string } | null> {
  const rows = await tx.$queryRawUnsafe<Array<{ decision: string; decidedAt: string }>>(
    `SELECT "decision", ${iso('"decided_at"')} AS "decidedAt"
       FROM "novel_continuity_issue_dispositions"
      WHERE "issue_id" = $1::uuid`,
    issueId,
  );
  return rows[0] ?? null;
}

async function insertDecision(tx: Tx, input: NormalizedInput): Promise<string> {
  const rows = await tx.$queryRawUnsafe<Array<{ decidedAt: string }>>(
    `INSERT INTO "novel_continuity_issue_dispositions"
       ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id",
        "author_id", "decision", "decided_at")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7,
             clock_timestamp())
     RETURNING ${iso('"decided_at"')} AS "decidedAt"`,
    input.issueId,
    input.runId,
    input.workId,
    input.chapterId,
    input.candidateId,
    input.authorId,
    input.decision,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new WorkflowError('WORKFLOW_INTERNAL_ERROR', '连续性问题处置写入失败');
  }
  return row.decidedAt;
}

/**
 * 在调用方事务内处置一条 Continuity 问题。
 *
 * 本函数自行获取作品级 advisory lock：调用方只需保证传入真实事务客户端。
 * 所有校验都在写入之前；任何失败都不会留下行。
 *
 * @throws AuthError
 * - `VALIDATION_FAILED`：任一 id 不是合法 UUID，或 decision 不在白名单；
 * - `CONTINUITY_ISSUE_NOT_FOUND`：Work / 候选 / run / issue 任一不匹配或不是
 *   当前最新失败结论 run；
 * - `CONTINUITY_ISSUE_DISPOSITION_CONFLICT`：该 issue 已做出不同处置。
 */
export async function decideNovelContinuityIssueDispositionInTx(
  tx: Tx,
  input: DecideNovelContinuityIssueDispositionInput,
): Promise<NovelContinuityIssueDispositionRecord> {
  const normalized = normalizeInput(input);
  await lockWork(tx, normalized.workId);

  // 1. 作者与候选归属
  await assertWorkOwned(tx, normalized);
  await assertCandidateOwned(tx, normalized);

  // 2. run 必须同源、成功且存在问题，并且是候选最近一次 run
  await assertLatestFailedConclusionRun(tx, normalized);
  await assertIssueOwned(tx, normalized);

  // 3. 幂等 / 冲突：决不允许改判
  const existing = await readExistingDecision(tx, normalized.issueId);
  if (existing !== null) {
    if (existing.decision !== normalized.decision) {
      throw new AuthError('CONTINUITY_ISSUE_DISPOSITION_CONFLICT');
    }
    return {
      issueId: normalized.issueId,
      runId: normalized.runId,
      decision: normalized.decision,
      decidedAt: existing.decidedAt,
      deduplicated: true,
    };
  }

  // 4. 首次写入；数据库 guard 再兜底一次
  const decidedAt = await insertDecision(tx, normalized);
  return {
    issueId: normalized.issueId,
    runId: normalized.runId,
    decision: normalized.decision,
    decidedAt,
    deduplicated: false,
  };
}

/**
 * 处置一条 Continuity 问题（独立事务入口）。
 *
 * 固定顺序：开事务 → 作品级 advisory lock → 事务内重读 → 首次插入。
 * 失败整体回滚；不修改 run / issue / task / candidate / chapter / 正式版本。
 */
export async function decideNovelContinuityIssueDisposition(
  db: PrismaClient,
  input: DecideNovelContinuityIssueDispositionInput,
): Promise<NovelContinuityIssueDispositionRecord> {
  return db.$transaction(async (tx) => decideNovelContinuityIssueDispositionInTx(tx, input), {
    maxWait: 15000,
    timeout: 30000,
  });
}
