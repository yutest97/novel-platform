/**
 * C1-D-D-C-C：Continuity review **running start / success completion** 纯服务。
 *
 * 只补数据库生命周期的两端：
 * 1. `startNovelContinuityReviewAttempt`：首次创建 / 复用 `(candidate_id,
 *    input_digest)` 的 run，按现有状态返回 running / terminal / busy /
 *    retry_required；
 * 2. `completeNovelContinuityReviewAttemptSuccess`：按显式 fence 把 running
 *    原子终结为 succeeded，并在同一事务写入全部 issues。
 *
 * 边界：
 * - 不调用 Provider，不做 start → invoke → success / fail 编排；
 * - 不改 D-B `persistNovelChapterCandidateContinuityReview` 的公开签名；
 * - 不改 claim / renew / fail / takeover / read 行为，不新增 migration；
 * - digest 直接复用 store 的同一实现，避免两套摘要漂移；
 * - 租约、heartbeat、finished_at 一律用 PostgreSQL `clock_timestamp()`；
 *   返回给调用方的时间是 SQL 生成的 UTC ISO 字符串；
 * - DTO 不含正文、Story Memory、source refs JSON、digest、prompt、原始响应。
 */

import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@novel/db';
import { isUuid, runWorkWrite } from '@novel/works';

import { NonRetryableTaskError, WorkflowError } from '../errors.js';
import {
  NOVEL_CONTINUITY_AGENT_NAME,
  NOVEL_CONTINUITY_PROMPT_VERSION,
  type NovelContinuityIssue,
} from './continuity-agent.js';
import { CONTINUITY_REVIEW_LEASE_MS } from './continuity-review-lifecycle.js';
import {
  buildInputDigest,
  buildSourceRevisionsDigest,
  readNovelContinuityReviewIssues,
} from './continuity-review-store.js';
import {
  prepareNovelChapterCandidateContinuityInput,
  type PreparedNovelContinuityCandidate,
  type PrepareNovelContinuityCandidateInput,
} from './continuity-service.js';

const MIN_LEASE_MS = 1_000;
const MAX_LEASE_MS = 24 * 60 * 60 * 1000;
const MAX_WORKER_ID_LENGTH = 128;
const MAX_IDENTITY_LENGTH = 128;
const MAX_ISSUE_COUNT = 20;

/** SQL 片段：timestamptz → 规范 UTC ISO 字符串。 */
function iso(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

type DbClient = Pick<Prisma.TransactionClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;

interface ExistingRunRow {
  readonly runId: string;
  readonly status: string;
  readonly attemptNo: number;
  readonly passed: boolean | null;
  readonly issueCount: number;
  readonly memoryTruncated: boolean;
  readonly provider: string;
  readonly model: string;
}

interface AttemptFenceRow {
  readonly status: string;
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly lockedBy: string | null;
}

function invalidInput(message: string): NonRetryableTaskError {
  return new NonRetryableTaskError('TASK_INPUT_INVALID', message);
}

function leaseLost(): WorkflowError {
  return new WorkflowError('NOVEL_RUN_LEASE_LOST', 'Continuity 审阅租约已失效');
}

function internalStateError(): WorkflowError {
  return new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Continuity 审阅记录状态损坏');
}

function assertRunId(value: unknown): string {
  if (!isUuid(value)) {
    throw invalidInput('runId 不合法');
  }
  return value.toLowerCase();
}

function assertWorkerId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.trim().length > MAX_WORKER_ID_LENGTH
  ) {
    throw invalidInput('workerId 不合法');
  }
  return value.trim();
}

function assertAttemptNo(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw invalidInput('attemptNo 不合法');
  }
  return value as number;
}

function assertAttemptToken(value: unknown): string {
  if (!isUuid(value)) {
    throw invalidInput('attemptToken 不合法');
  }
  return value.toLowerCase();
}

function assertIdentity(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.trim().length > MAX_IDENTITY_LENGTH
  ) {
    throw invalidInput(`${label} 不合法`);
  }
  return value.trim();
}

function resolveLeaseMs(value: unknown): number {
  if (value === undefined) {
    return CONTINUITY_REVIEW_LEASE_MS;
  }
  if (
    !Number.isInteger(value) ||
    (value as number) < MIN_LEASE_MS ||
    (value as number) > MAX_LEASE_MS
  ) {
    throw invalidInput('leaseMs 不合法');
  }
  return value as number;
}

/** 只读解析 run 归属；不存在与跨作者统一 lease lost，不返回行内容。 */
async function readWorkIdForAuthor(
  client: DbClient,
  runId: string,
  authorId: string,
): Promise<string> {
  if (!isUuid(authorId)) {
    throw invalidInput('authorId 不合法');
  }
  const rows = await client.$queryRawUnsafe<Array<{ workId: string }>>(
    `SELECT r."work_id" AS "workId"
       FROM "novel_continuity_review_runs" r
       JOIN "works" w ON w."id" = r."work_id"
      WHERE r."id" = $1::uuid AND w."author_id" = $2::uuid`,
    runId,
    authorId.toLowerCase(),
  );
  const row = rows[0];
  if (row === undefined) {
    throw leaseLost();
  }
  return row.workId;
}

export interface StartNovelContinuityReviewAttemptInput extends PrepareNovelContinuityCandidateInput {
  /** 服务端配置的 Provider 名称，不接受客户端任意值。 */
  readonly provider: string;
  /** 服务端配置的模型名。 */
  readonly model: string;
  /** 本次 running attempt 的 owner。 */
  readonly writerWorkerId: string;
  readonly leaseMs?: number;
}

/** 新建 running attempt 的安全 handle。 */
export interface NovelContinuityReviewStartedAttempt {
  readonly status: 'running';
  readonly runId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly lockedBy: string;
  /** PostgreSQL 生成的 UTC ISO 字符串。 */
  readonly leaseUntil: string;
  readonly heartbeatAt: string;
}

/** 同 `(candidate_id, input_digest)` 已有成功结果：零写入，直接读回。 */
export interface NovelContinuityReviewTerminalAttempt {
  readonly status: 'terminal';
  readonly runId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly attemptNo: number;
  readonly passed: boolean;
  readonly memoryTruncated: boolean;
  readonly issueCount: number;
  readonly issues: readonly NovelContinuityIssue[];
  readonly provider: string;
  readonly model: string;
}

/** 已有其它 worker 正在运行：不覆盖 owner / token / lease。 */
export interface NovelContinuityReviewBusyAttempt {
  readonly status: 'busy';
  readonly runId: string;
  readonly attemptNo: number;
}

/** 已有失败尝试：必须由调用方显式走 retry claim。 */
export interface NovelContinuityReviewRetryRequiredAttempt {
  readonly status: 'retry_required';
  readonly runId: string;
  readonly attemptNo: number;
}

export type StartNovelContinuityReviewAttemptResult =
  | NovelContinuityReviewStartedAttempt
  | NovelContinuityReviewTerminalAttempt
  | NovelContinuityReviewBusyAttempt
  | NovelContinuityReviewRetryRequiredAttempt;

/** start helper 的服务端身份与租约配置（不含任何客户端输入）。 */
export interface StartNovelContinuityReviewAttemptFromPreparedOptions {
  readonly provider: string;
  readonly model: string;
  readonly writerWorkerId: string;
  readonly leaseMs?: number;
}

/**
 * 用**同一份已准备快照**创建或复用 run。
 *
 * 执行服务只 prepare 一次，再与本 helper 共用 `prepared`，避免两次装配产生
 * 不同正文 / Story Memory / digest。本函数只在 workflow 内部使用，不进入
 * `src/index.ts`。
 *
 * 并发 start 由 Work 锁串行化，只会产生一条 run。
 */
export async function startNovelContinuityReviewAttemptFromPrepared(
  db: PrismaClient,
  prepared: PreparedNovelContinuityCandidate,
  options: StartNovelContinuityReviewAttemptFromPreparedOptions,
): Promise<StartNovelContinuityReviewAttemptResult> {
  const writerWorkerId = assertWorkerId(options.writerWorkerId);
  const provider = assertIdentity(options.provider, 'provider');
  const model = assertIdentity(options.model, 'model');
  const leaseMs = resolveLeaseMs(options.leaseMs);

  const sourceRevisionsDigest = buildSourceRevisionsDigest(prepared);
  const inputDigest = buildInputDigest(prepared, sourceRevisionsDigest);

  return runWorkWrite(db, prepared.workId, async (tx) => {
    const existing = await tx.$queryRawUnsafe<ExistingRunRow[]>(
      `SELECT "id" AS "runId", "status", "attempt_no" AS "attemptNo",
              "passed", "issue_count" AS "issueCount",
              "memory_truncated" AS "memoryTruncated", "provider", "model"
         FROM "novel_continuity_review_runs"
        WHERE "candidate_id" = $1::uuid AND "input_digest" = $2
        FOR UPDATE`,
      prepared.candidateId,
      inputDigest,
    );
    const row = existing[0];

    if (row !== undefined) {
      if (row.status === 'succeeded') {
        return {
          status: 'terminal' as const,
          runId: row.runId,
          workId: prepared.workId,
          chapterId: prepared.chapterId,
          candidateId: prepared.candidateId,
          attemptNo: row.attemptNo,
          passed: row.passed === true,
          memoryTruncated: row.memoryTruncated,
          issueCount: row.issueCount,
          issues: await readNovelContinuityReviewIssues(tx, row.runId),
          provider: row.provider,
          model: row.model,
        };
      }
      if (row.status === 'running') {
        return {
          status: 'busy' as const,
          runId: row.runId,
          attemptNo: row.attemptNo,
        };
      }
      if (row.status === 'failed') {
        return {
          status: 'retry_required' as const,
          runId: row.runId,
          attemptNo: row.attemptNo,
        };
      }
      throw internalStateError();
    }

    const inserted = await tx.$queryRawUnsafe<
      Array<{
        runId: string;
        attemptNo: number;
        attemptToken: string;
        leaseUntil: string;
        heartbeatAt: string;
      }>
    >(
      `INSERT INTO "novel_continuity_review_runs"
         ("id", "work_id", "chapter_id", "candidate_id", "story_bible_id",
          "story_bible_version_no", "source_revisions", "source_revisions_digest",
          "input_digest", "agent_name", "agent_version", "provider", "model",
          "status", "passed", "issue_count", "memory_truncated", "error_code",
          "created_at", "started_at", "finished_at",
          "locked_by", "lease_until", "heartbeat_at")
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7::jsonb, $8, $9,
               $10, $11, $12, $13, 'running', NULL, 0, false, NULL,
               clock_timestamp(), clock_timestamp(), NULL,
               $14, clock_timestamp() + ($15::int * interval '1 millisecond'),
               clock_timestamp())
       RETURNING "id" AS "runId",
                 "attempt_no" AS "attemptNo",
                 "attempt_token" AS "attemptToken",
                 ${iso('"lease_until"')} AS "leaseUntil",
                 ${iso('"heartbeat_at"')} AS "heartbeatAt"`,
      randomUUID(),
      prepared.workId,
      prepared.chapterId,
      prepared.candidateId,
      prepared.snapshot.storyBibleId,
      prepared.snapshot.storyBibleVersionNo,
      JSON.stringify(prepared.snapshot.sourceRevisions),
      sourceRevisionsDigest,
      inputDigest,
      NOVEL_CONTINUITY_AGENT_NAME,
      NOVEL_CONTINUITY_PROMPT_VERSION,
      provider,
      model,
      writerWorkerId,
      leaseMs,
    );
    const attempt = inserted[0];
    if (attempt === undefined) {
      throw internalStateError();
    }

    return {
      status: 'running' as const,
      runId: attempt.runId,
      workId: prepared.workId,
      chapterId: prepared.chapterId,
      candidateId: prepared.candidateId,
      attemptNo: attempt.attemptNo,
      attemptToken: attempt.attemptToken.toLowerCase(),
      lockedBy: writerWorkerId,
      leaseUntil: attempt.leaseUntil,
      heartbeatAt: attempt.heartbeatAt,
    };
  });
}

/**
 * 创建或复用一条 Continuity review run 的首次 attempt。
 *
 * 流程：
 * 1. 复用 `prepareNovelChapterCandidateContinuityInput` 的同一装配与门禁
 *    （身份 / 候选 / Story Bible / Story Memory 全部在 Provider 之前）；
 * 2. 计算与 D-B 完全相同的 `source_revisions_digest` / `input_digest`；
 * 3. 进入 Work 写锁事务，按 `(candidate_id, input_digest)` 锁读现有 run；
 * 4. 无行 → 插入 running（attempt_no / attempt_token 交给数据库默认值）；
 * 5. succeeded → terminal；running → busy；failed → retry_required。
 *
 * 并发 start 由 Work 锁串行化，只会产生一条 run。
 */
export async function startNovelContinuityReviewAttempt(
  db: PrismaClient,
  input: StartNovelContinuityReviewAttemptInput,
): Promise<StartNovelContinuityReviewAttemptResult> {
  const writerWorkerId = assertWorkerId(input.writerWorkerId);
  const provider = assertIdentity(input.provider, 'provider');
  const model = assertIdentity(input.model, 'model');
  const leaseMs = resolveLeaseMs(input.leaseMs);

  const prepared = await prepareNovelChapterCandidateContinuityInput(db, input);
  return startNovelContinuityReviewAttemptFromPrepared(db, prepared, {
    provider,
    model,
    writerWorkerId,
    leaseMs,
  });
}

export interface CompleteNovelContinuityReviewAttemptSuccessInput {
  readonly authorId: string;
  readonly runId: string;
  readonly writerWorkerId: string;
  readonly expectedAttemptNo: number;
  readonly expectedAttemptToken: string;
  readonly passed: boolean;
  readonly memoryTruncated: boolean;
  /** 只能来自已通过 Schema / 业务校验的 Continuity 输出。 */
  readonly issues: readonly NovelContinuityIssue[];
  readonly provider: string;
  readonly model: string;
}

/** 成功终结的安全 DTO：不含正文、digest、source JSON、prompt 或租约。 */
export interface NovelContinuityReviewSuccessRecord {
  readonly runId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly status: 'succeeded';
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly passed: boolean;
  readonly memoryTruncated: boolean;
  readonly issueCount: number;
  readonly issues: readonly NovelContinuityIssue[];
  readonly provider: string;
  readonly model: string;
  readonly finishedAt: string;
}

/**
 * 按显式 fence 把一个 running attempt 原子终结为 succeeded。
 *
 * 事务内 `FOR UPDATE` 后必须同时匹配 running / worker / attemptNo /
 * attemptToken；随后更新结论、清空租约，并按 ordinal 写入全部 issues。
 *
 * 任一 fence 不符、run 不存在或跨作者 → `NOVEL_RUN_LEASE_LOST` 且零写入。
 * issue 数量与 `issue_count` 由数据库即时上界与提交时的 deferred exact-count
 * 双重校验；少写 / 多写 / 写入异常都会整体回滚，run 保持 running。
 */
export async function completeNovelContinuityReviewAttemptSuccess(
  db: PrismaClient,
  input: CompleteNovelContinuityReviewAttemptSuccessInput,
): Promise<NovelContinuityReviewSuccessRecord> {
  const runId = assertRunId(input.runId);
  const writerWorkerId = assertWorkerId(input.writerWorkerId);
  const expectedAttemptNo = assertAttemptNo(input.expectedAttemptNo);
  const expectedAttemptToken = assertAttemptToken(input.expectedAttemptToken);
  const provider = assertIdentity(input.provider, 'provider');
  const model = assertIdentity(input.model, 'model');
  if (typeof input.passed !== 'boolean') {
    throw invalidInput('passed 不合法');
  }
  if (typeof input.memoryTruncated !== 'boolean') {
    throw invalidInput('memoryTruncated 不合法');
  }
  if (!Array.isArray(input.issues)) {
    throw invalidInput('issues 不合法');
  }
  // `Array.isArray` 会把只读数组窄化成 any[]；这里显式收回白名单元素类型。
  const issues: readonly NovelContinuityIssue[] = input.issues;
  if (input.passed) {
    if (issues.length !== 0) {
      throw invalidInput('passed=true 时 issues 必须为空');
    }
  } else if (issues.length < 1 || issues.length > MAX_ISSUE_COUNT) {
    throw invalidInput(`passed=false 时 issues 必须为 1..${MAX_ISSUE_COUNT} 条`);
  }

  const workId = await readWorkIdForAuthor(db, runId, input.authorId);

  return runWorkWrite(db, workId, async (tx) => {
    const rows = await tx.$queryRawUnsafe<AttemptFenceRow[]>(
      `SELECT "status", "attempt_no" AS "attemptNo",
              "attempt_token" AS "attemptToken", "locked_by" AS "lockedBy"
         FROM "novel_continuity_review_runs"
        WHERE "id" = $1::uuid AND "work_id" = $2::uuid
        FOR UPDATE`,
      runId,
      workId,
    );
    const row = rows[0];
    if (row === undefined) {
      throw internalStateError();
    }
    if (
      row.status !== 'running' ||
      row.lockedBy !== writerWorkerId ||
      row.attemptNo !== expectedAttemptNo ||
      row.attemptToken.toLowerCase() !== expectedAttemptToken
    ) {
      throw leaseLost();
    }

    const updated = await tx.$queryRawUnsafe<
      Array<{
        runId: string;
        workId: string;
        chapterId: string;
        candidateId: string;
        attemptNo: number;
        attemptToken: string;
        finishedAt: string;
      }>
    >(
      `UPDATE "novel_continuity_review_runs"
          SET "status" = 'succeeded',
              "passed" = $2,
              "issue_count" = $3,
              "memory_truncated" = $4,
              "provider" = $5,
              "model" = $6,
              "finished_at" = clock_timestamp(),
              "error_code" = NULL,
              "locked_by" = NULL,
              "lease_until" = NULL,
              "heartbeat_at" = NULL
        WHERE "id" = $1::uuid
          AND "status" = 'running'
          AND "locked_by" = $7
          AND "attempt_no" = $8
          AND "attempt_token" = $9::uuid
        RETURNING "id" AS "runId", "work_id" AS "workId",
                  "chapter_id" AS "chapterId", "candidate_id" AS "candidateId",
                  "attempt_no" AS "attemptNo", "attempt_token" AS "attemptToken",
                  ${iso('"finished_at"')} AS "finishedAt"`,
      runId,
      input.passed,
      issues.length,
      input.memoryTruncated,
      provider,
      model,
      writerWorkerId,
      expectedAttemptNo,
      expectedAttemptToken,
    );
    const result = updated[0];
    if (result === undefined) {
      throw leaseLost();
    }

    for (const [ordinal, issue] of issues.entries()) {
      await tx.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_review_issues"
           ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
            "severity", "category", "evidence", "explanation", "suggestion",
            "related_fact_ids", "related_node_keys", "related_chapter_nos")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7, $8, $9, $10, $11,
                 $12::uuid[], $13::text[], $14::int[])`,
        randomUUID(),
        result.runId,
        result.workId,
        result.chapterId,
        result.candidateId,
        ordinal,
        issue.severity,
        issue.category,
        issue.evidence,
        issue.explanation,
        issue.suggestion,
        issue.relatedFactIds,
        issue.relatedNodeKeys,
        issue.relatedChapterNos,
      );
    }

    return {
      runId: result.runId,
      workId: result.workId,
      chapterId: result.chapterId,
      candidateId: result.candidateId,
      status: 'succeeded' as const,
      attemptNo: result.attemptNo,
      attemptToken: result.attemptToken.toLowerCase(),
      passed: input.passed,
      memoryTruncated: input.memoryTruncated,
      issueCount: issues.length,
      issues,
      provider,
      model,
      finishedAt: result.finishedAt,
    };
  });
}
