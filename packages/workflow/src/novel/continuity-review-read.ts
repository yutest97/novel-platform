/**
 * C1-D-D-D-I：Continuity review 只读查询（作者视角）。
 *
 * 定位：
 * - 只读：不触发任务、不调 Provider、不重试 / 取消 / 采纳 / 改写，不写
 *   audit / task_contexts / llm_call_logs；
 * - 只暴露稳定白名单 DTO，不把 Prisma / SQL row 直接交给 HTTP 层；
 * - 身份只来自服务端会话与路径，候选必须同时属于当前 Work + Chapter，
 *   且 Work 属于当前 author；
 * - 统一 404 `CONTINUITY_REVIEW_NOT_FOUND`：候选不存在、跨 Work / Chapter、
 *   跨作者、从未入队、畸形 UUID 都不区分，避免探测；
 * - 不返回正文全文、prompt、原始响应、input / source digest、`input_snapshot`、
 *   requestId、租约、attemptToken、provider / model 或 Key。
 */

import { AuthError } from '@novel/auth';
import { Prisma, type PrismaClient } from '@novel/db';
import { isUuid } from '@novel/works';

import { NonRetryableTaskError } from '../errors.js';
import type { NovelContinuityCategory, NovelContinuitySeverity } from './continuity-agent.js';
import {
  NOVEL_CONTINUITY_ISSUE_DISPOSITIONS,
  type NovelContinuityIssueDispositionDecision,
} from './continuity-issue-disposition-service.js';

/** `continuity.review` 任务的公开状态（数据库 CHECK 同集合）。 */
export const CONTINUITY_REVIEW_TASK_STATUSES = [
  'queued',
  'processing',
  'succeeded',
  'failed',
  'cancelled',
] as const;

export type ContinuityReviewTaskStatus = (typeof CONTINUITY_REVIEW_TASK_STATUSES)[number];

/** 当前 workflow 的唯一步骤；未知步骤名一律不对外回显。 */
export const CONTINUITY_REVIEW_TASK_STEPS = ['execute_continuity_review'] as const;

export type ContinuityReviewTaskStep = (typeof CONTINUITY_REVIEW_TASK_STEPS)[number];

/** run 的状态（数据库 CHECK 同集合）。 */
export const CONTINUITY_REVIEW_RUN_STATUSES = ['running', 'succeeded', 'failed'] as const;

export type ContinuityReviewRunStatus = (typeof CONTINUITY_REVIEW_RUN_STATUSES)[number];

/** 审阅任务的公开视图（不含 id / requestId / inputSnapshot / 租约）。 */
export interface NovelContinuityReviewTaskView {
  readonly status: ContinuityReviewTaskStatus;
  readonly currentStep: ContinuityReviewTaskStep | null;
  /** 只回显稳定错误码；内部 / 历史值一律 null。 */
  readonly errorCode: string | null;
}

/** 一条 Continuity 问题的作者处置（只读投影）。 */
export interface NovelContinuityIssueDispositionView {
  readonly decision: NovelContinuityIssueDispositionDecision;
  /** PostgreSQL 生成的 UTC ISO 字符串；保持首次决定时间。 */
  readonly decidedAt: string;
}

/** 一条 Continuity 问题的公开视图。 */
export interface NovelContinuityReviewIssueView {
  readonly id: string;
  /** `null` 表示作者尚未处置；不引入额外的 `open` 字符串状态。 */
  readonly disposition: NovelContinuityIssueDispositionView | null;
  readonly severity: NovelContinuitySeverity;
  readonly category: NovelContinuityCategory;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly relatedFactIds: readonly string[];
  readonly relatedNodeKeys: readonly string[];
  readonly relatedChapterNos: readonly number[];
}

/** 最近一次 run 的公开视图。 */
export interface NovelContinuityReviewRunView {
  readonly id: string;
  readonly status: ContinuityReviewRunStatus;
  /** 只有 `succeeded` 才有结论；`running` / `failed` 为 null。 */
  readonly passed: boolean | null;
  readonly issueCount: number;
  readonly memoryTruncated: boolean;
  readonly errorCode: string | null;
  readonly attemptNo: number;
  /** PostgreSQL 生成的 UTC ISO 字符串。 */
  readonly createdAt: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  /** `ordinal` 升序；非 `succeeded` 时为空数组。 */
  readonly issues: readonly NovelContinuityReviewIssueView[];
}

/** 候选对应的 continuity review 结果。`task=null` 不会出现（从未入队统一 404）。 */
export interface NovelChapterCandidateContinuityReviewView {
  readonly task: NovelContinuityReviewTaskView;
  readonly run: NovelContinuityReviewRunView | null;
}

export interface GetNovelChapterCandidateContinuityReviewInput {
  readonly db: PrismaClient;
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
}

/**
 * 允许回显的稳定错误码白名单。
 *
 * 覆盖执行层（Provider / Agent）、任务队列（租约回收）与生命周期（run 租约）
 * 实际会落库的安全稳定码；不在表内的历史 / 内部值一律收敛为 null，避免把
 * 内部细节当成契约。
 */
const STABLE_CONTINUITY_REVIEW_ERROR_CODES = new Set([
  'MODEL_NOT_CONFIGURED',
  'MODEL_NETWORK_ERROR',
  'MODEL_TIMEOUT',
  'MODEL_ABORTED',
  'MODEL_HTTP_ERROR',
  'MODEL_INVALID_RESPONSE',
  'AGENT_INPUT_INVALID',
  'AGENT_OUTPUT_INVALID',
  'TASK_INPUT_INVALID',
  'TASK_VALIDATION_FAILED',
  'TASK_MODEL_CONFIG_MISMATCH',
  'TASK_LEASE_LOST',
  'TASK_CANCELLED',
  'WORKFLOW_NOT_REGISTERED',
  'WORKFLOW_STEP_FAILED',
  'WORKFLOW_INTERNAL_ERROR',
  // continuity-review-execution 把非专用 MODEL_* 的 Provider 错误落为稳定通用码
  'PROVIDER_ERROR',
  // queue 的租约回收：重试次数用尽 / 租约过期
  'LEASE_EXHAUSTED',
  'LEASE_EXPIRED',
  'NOVEL_RUN_LEASE_LOST',
]);

type Tx = Prisma.TransactionClient;

/** SQL 片段：timestamptz → 规范 UTC ISO 字符串；NULL 保持 NULL。 */
function iso(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

function notFound(): AuthError {
  return new AuthError('CONTINUITY_REVIEW_NOT_FOUND');
}

function internalStateError(message: string): NonRetryableTaskError {
  return new NonRetryableTaskError('WORKFLOW_INTERNAL_ERROR', message);
}

interface TaskRow {
  readonly status: string;
  readonly currentStep: string | null;
  readonly errorCode: string | null;
}

interface RunRow {
  readonly id: string;
  readonly status: string;
  readonly passed: boolean | null;
  readonly issueCount: number;
  readonly memoryTruncated: boolean;
  readonly errorCode: string | null;
  readonly attemptNo: number;
  readonly createdAt: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

interface IssueRow {
  readonly id: string;
  readonly severity: string;
  readonly category: string;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly relatedFactIds: readonly string[];
  readonly relatedNodeKeys: readonly string[];
  readonly relatedChapterNos: readonly number[];
  readonly dispositionDecision: string | null;
  readonly dispositionDecidedAt: string | null;
}

/** 候选必须同时属于当前 Work + Chapter，且 Work 属于当前 author。 */
async function assertCandidateOwned(
  tx: Tx,
  input: GetNovelChapterCandidateContinuityReviewInput,
): Promise<void> {
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT c."id"
       FROM "chapter_candidates" c
       JOIN "chapters" ch ON ch."id" = c."chapter_id" AND ch."work_id" = c."work_id"
       JOIN "works" w ON w."id" = c."work_id"
      WHERE c."id" = $1::uuid
        AND c."work_id" = $2::uuid
        AND c."chapter_id" = $3::uuid
        AND w."author_id" = $4::uuid`,
    input.candidateId,
    input.workId,
    input.chapterId,
    input.authorId,
  );
  if (rows.length === 0) {
    throw notFound();
  }
}

/**
 * 最近一次 `continuity.review` 任务：必须由 `input_snapshot.candidateId` 指回
 * 当前候选，不能靠 requestId / 任意客户端字段猜测身份。
 */
async function readLatestTask(
  tx: Tx,
  input: GetNovelChapterCandidateContinuityReviewInput,
): Promise<TaskRow> {
  const rows = await tx.$queryRawUnsafe<TaskRow[]>(
    `SELECT "status", "current_step" AS "currentStep", "error_code" AS "errorCode"
       FROM "generation_tasks"
      WHERE "work_id" = $1::uuid
        AND "chapter_id" = $2::uuid
        AND "task_type" = 'continuity.review'
        AND lower("input_snapshot" ->> 'candidateId') = $3
      ORDER BY "created_at" DESC, "id" DESC
      LIMIT 1`,
    input.workId,
    input.chapterId,
    input.candidateId,
  );
  const row = rows[0];
  // 候选存在但从未入队：与"不存在 / 不是你的"统一 404。
  if (row === undefined) {
    throw notFound();
  }
  return row;
}

/** 最近一次 run；不要求与 task 有直接外键关系。 */
async function readLatestRun(
  tx: Tx,
  input: GetNovelChapterCandidateContinuityReviewInput,
): Promise<RunRow | null> {
  const rows = await tx.$queryRawUnsafe<RunRow[]>(
    `SELECT "id", "status", "passed",
            "issue_count" AS "issueCount",
            "memory_truncated" AS "memoryTruncated",
            "error_code" AS "errorCode",
            "attempt_no" AS "attemptNo",
            ${iso('"created_at"')} AS "createdAt",
            ${iso('"started_at"')} AS "startedAt",
            ${iso('"finished_at"')} AS "finishedAt"
       FROM "novel_continuity_review_runs"
      WHERE "candidate_id" = $1::uuid
        AND "work_id" = $2::uuid
        AND "chapter_id" = $3::uuid
      ORDER BY "created_at" DESC, "id" DESC
      LIMIT 1`,
    input.candidateId,
    input.workId,
    input.chapterId,
  );
  return rows[0] ?? null;
}

/**
 * 只有 succeeded 的 run 才有问题；按 ordinal 升序。
 *
 * 处置通过 `LEFT JOIN` 投影到同一条 issue 上：没有处置时为 null，
 * 有处置时只带出 `decision` / `decided_at`。读取在同一个 RepeatableRead
 * 事务内完成，保证 issues 与 disposition 来自同一快照。
 */
async function readIssues(
  tx: Tx,
  input: GetNovelChapterCandidateContinuityReviewInput,
  runId: string,
): Promise<readonly NovelContinuityReviewIssueView[]> {
  const rows = await tx.$queryRawUnsafe<IssueRow[]>(
    `SELECT i."id",
            i."severity", i."category", i."evidence", i."explanation", i."suggestion",
            i."related_fact_ids" AS "relatedFactIds",
            i."related_node_keys" AS "relatedNodeKeys",
            i."related_chapter_nos" AS "relatedChapterNos",
            d."decision" AS "dispositionDecision",
            ${iso('d."decided_at"')} AS "dispositionDecidedAt"
       FROM "novel_continuity_review_issues" i
       LEFT JOIN "novel_continuity_issue_dispositions" d ON d."issue_id" = i."id"
      WHERE i."run_id" = $1::uuid
        AND i."candidate_id" = $2::uuid
        AND i."work_id" = $3::uuid
        AND i."chapter_id" = $4::uuid
      ORDER BY i."ordinal" ASC`,
    runId,
    input.candidateId,
    input.workId,
    input.chapterId,
  );
  return rows.map(toIssueView);
}

function toTaskStatus(value: string): ContinuityReviewTaskStatus {
  for (const status of CONTINUITY_REVIEW_TASK_STATUSES) {
    if (status === value) {
      return status;
    }
  }
  // 数据库 CHECK 保证不会出现；真出现说明数据被绕过服务层写入。
  throw internalStateError('Continuity 审阅任务状态不合法');
}

function toTaskStep(value: string | null): ContinuityReviewTaskStep | null {
  if (value === null) {
    return null;
  }
  for (const step of CONTINUITY_REVIEW_TASK_STEPS) {
    if (step === value) {
      return step;
    }
  }
  // 未知步骤名（未来 workflow 或数据异常）不对外回显。
  return null;
}

function toRunStatus(value: string): ContinuityReviewRunStatus {
  for (const status of CONTINUITY_REVIEW_RUN_STATUSES) {
    if (status === value) {
      return status;
    }
  }
  throw internalStateError('Continuity 审阅运行状态不合法');
}

function toStableErrorCode(value: string | null): string | null {
  return value !== null && STABLE_CONTINUITY_REVIEW_ERROR_CODES.has(value) ? value : null;
}

function toDisposition(row: IssueRow): NovelContinuityIssueDispositionView | null {
  if (row.dispositionDecision === null) {
    // 没有处置行；`decided_at` 也不该出现。
    if (row.dispositionDecidedAt !== null) {
      throw internalStateError('连续性问题处置缺少 decision');
    }
    return null;
  }
  const decision = row.dispositionDecision;
  if (!(NOVEL_CONTINUITY_ISSUE_DISPOSITIONS as readonly string[]).includes(decision)) {
    throw internalStateError('连续性问题处置决定不合法');
  }
  if (row.dispositionDecidedAt === null) {
    throw internalStateError('连续性问题处置缺少决定时间');
  }
  return {
    decision: decision as NovelContinuityIssueDispositionDecision,
    decidedAt: row.dispositionDecidedAt,
  };
}

function toIssueView(row: IssueRow): NovelContinuityReviewIssueView {
  return {
    id: row.id,
    disposition: toDisposition(row),
    severity: row.severity as NovelContinuitySeverity,
    category: row.category as NovelContinuityCategory,
    evidence: row.evidence,
    explanation: row.explanation,
    suggestion: row.suggestion,
    relatedFactIds: row.relatedFactIds,
    relatedNodeKeys: row.relatedNodeKeys,
    relatedChapterNos: row.relatedChapterNos,
  };
}

/**
 * 读取候选最近一次 continuity review 任务与 run / issues（只读）。
 *
 * 任务、run、issues 在同一个 RepeatableRead 事务里读取，避免跨快照组合。
 * 候选 / Work / Chapter 的归属校验也必须在事务内完成。
 */
export async function getNovelChapterCandidateContinuityReviewForAuthor(
  input: GetNovelChapterCandidateContinuityReviewInput,
): Promise<NovelChapterCandidateContinuityReviewView> {
  // 畸形 UUID 与"不存在 / 不是你的"统一 404，不暴露形态校验细节。
  if (
    !isUuid(input.authorId) ||
    !isUuid(input.workId) ||
    !isUuid(input.chapterId) ||
    !isUuid(input.candidateId)
  ) {
    throw notFound();
  }
  const scoped: GetNovelChapterCandidateContinuityReviewInput = {
    ...input,
    authorId: input.authorId.toLowerCase(),
    workId: input.workId.toLowerCase(),
    chapterId: input.chapterId.toLowerCase(),
    candidateId: input.candidateId.toLowerCase(),
  };

  return input.db.$transaction(
    async (tx) => {
      await assertCandidateOwned(tx, scoped);
      const taskRow = await readLatestTask(tx, scoped);
      const runRow = await readLatestRun(tx, scoped);

      const task: NovelContinuityReviewTaskView = {
        status: toTaskStatus(taskRow.status),
        currentStep: toTaskStep(taskRow.currentStep),
        errorCode: toStableErrorCode(taskRow.errorCode),
      };

      if (runRow === null) {
        return { task, run: null };
      }

      const status = toRunStatus(runRow.status);
      const issues = status === 'succeeded' ? await readIssues(tx, scoped, runRow.id) : [];

      return {
        task,
        run: {
          id: runRow.id,
          status,
          passed: runRow.passed,
          issueCount: runRow.issueCount,
          memoryTruncated: runRow.memoryTruncated,
          errorCode: toStableErrorCode(runRow.errorCode),
          attemptNo: runRow.attemptNo,
          createdAt: runRow.createdAt,
          startedAt: runRow.startedAt,
          finishedAt: runRow.finishedAt,
          issues,
        },
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}
