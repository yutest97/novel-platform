/**
 * C1-D-D-C-B：Continuity review run 生命周期**纯服务**。
 *
 * 只管理已存在 run 的 claim / renew / fail / retry / takeover：
 * - 不调用 Provider，不创建 run，不改 C1-D-D-B 成功持久化；
 * - 不接 Worker / API / UI / Coordinator / Runtime / ToolWorkflow；
 * - 所有写操作先只读取 `workId`，再进 `runWorkWrite` 的 Work 级 advisory
 *   lock，事务内重读并锁定目标 run，逐项重验 fence；条件不满足零副作用。
 * - 租约、heartbeat、过期一律用 PostgreSQL `clock_timestamp()` 计算；
 *   绝不把 JS `Date` 传给 `timestamptz`（Prisma 写 timestamptz 有本地时区偏移）。
 * - 时间对调用方一律返回 SQL 生成的 UTC ISO 字符串，避免 Date 反序列化偏移。
 *
 * 不新增 migration，不放宽任何 CHECK / guard，不新增错误码。
 */

import type { Prisma, PrismaClient } from '@novel/db';
import { isUuid, runWorkWrite } from '@novel/works';

import { NonRetryableTaskError, WorkflowError } from '../errors.js';

/** 默认租约 10 分钟；调用方只能传安全正整数区间。 */
export const CONTINUITY_REVIEW_LEASE_MS = 10 * 60 * 1000;

const MIN_LEASE_MS = 1_000;
const MAX_LEASE_MS = 24 * 60 * 60 * 1000;
const MAX_WORKER_ID_LENGTH = 128;

/** `fail` 只接受固定安全码，禁止原始异常文本落库。 */
const SAFE_FAILURE_ERROR_CODES = new Set([
  'PROVIDER_ERROR',
  'AGENT_INPUT_INVALID',
  'AGENT_OUTPUT_INVALID',
  'MODEL_TIMEOUT',
  'MODEL_NETWORK_ERROR',
  'MODEL_HTTP_ERROR',
  'MODEL_INVALID_RESPONSE',
  'WORKFLOW_STEP_FAILED',
]);

const TAKEOVER_ERROR_CODE = 'LEASE_EXPIRED';

/** SQL 片段：timestamptz → 规范 UTC ISO 字符串。 */
function iso(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

type DbClient = Pick<Prisma.TransactionClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;

interface RunFenceRow {
  readonly runId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly status: string;
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly lockedBy: string | null;
  readonly leaseExpired: boolean;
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

/** 事务内锁定目标 run；行缺失视为状态损坏。 */
async function lockRunFence(
  tx: Prisma.TransactionClient,
  runId: string,
  workId: string,
): Promise<RunFenceRow> {
  const rows = await tx.$queryRawUnsafe<RunFenceRow[]>(
    `SELECT "id" AS "runId", "work_id" AS "workId", "chapter_id" AS "chapterId",
            "candidate_id" AS "candidateId", "status",
            "attempt_no" AS "attemptNo", "attempt_token" AS "attemptToken",
            "locked_by" AS "lockedBy",
            (clock_timestamp() >= "lease_until") AS "leaseExpired"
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
  return row;
}

function assertFence(
  row: RunFenceRow,
  fence: { readonly workerId: string; readonly attemptNo: number; readonly attemptToken: string },
): void {
  if (
    row.status !== 'running' ||
    row.lockedBy !== fence.workerId ||
    row.attemptNo !== fence.attemptNo ||
    row.attemptToken.toLowerCase() !== fence.attemptToken
  ) {
    throw leaseLost();
  }
}

interface AttemptUpdateRow {
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly leaseUntil: string;
  readonly heartbeatAt: string;
}

async function updateToRunning(
  tx: Prisma.TransactionClient,
  runId: string,
  workerId: string,
  leaseMs: number,
  provider?: string,
  model?: string,
): Promise<AttemptUpdateRow> {
  const rows = await tx.$queryRawUnsafe<AttemptUpdateRow[]>(
    `UPDATE "novel_continuity_review_runs"
        SET "status" = 'running',
            "attempt_no" = "attempt_no" + 1,
            "attempt_token" = gen_random_uuid(),
            "started_at" = clock_timestamp(),
            "locked_by" = $2,
            "lease_until" = clock_timestamp() + ($3::int * interval '1 millisecond'),
            "heartbeat_at" = clock_timestamp(),
            "provider" = COALESCE($4::text, "provider"),
            "model" = COALESCE($5::text, "model"),
            "passed" = NULL,
            "issue_count" = 0,
            "error_code" = NULL,
            "finished_at" = NULL
      WHERE "id" = $1::uuid
        AND "status" = 'failed'
      RETURNING "attempt_no" AS "attemptNo",
                "attempt_token" AS "attemptToken",
                ${iso('"lease_until"')} AS "leaseUntil",
                ${iso('"heartbeat_at"')} AS "heartbeatAt"`,
    runId,
    workerId,
    leaseMs,
    provider ?? null,
    model ?? null,
  );
  const row = rows[0];
  if (row === undefined) {
    throw leaseLost();
  }
  return row;
}

export interface NovelContinuityReviewAttemptHandle {
  readonly runId: string;
  readonly workId: string;
  readonly status: 'running';
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly lockedBy: string;
  /** PostgreSQL 生成的 UTC ISO 字符串。 */
  readonly leaseUntil: string;
  readonly heartbeatAt: string;
}

export interface NovelContinuityReviewLeaseRecord {
  readonly runId: string;
  readonly workerId: string;
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly leaseUntil: string;
  readonly heartbeatAt: string;
}

export interface FailNovelContinuityReviewAttemptInput {
  readonly authorId: string;
  readonly runId: string;
  readonly workerId: string;
  readonly expectedAttemptNo: number;
  readonly expectedAttemptToken: string;
  readonly errorCode: string;
}

export interface NovelContinuityReviewFailureRecord {
  readonly runId: string;
  readonly status: 'failed';
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly errorCode: string;
  readonly finishedAt: string;
}

export interface NovelContinuityReviewLifecycleRecord {
  readonly runId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly status: string;
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly lockedBy: string | null;
  readonly leaseUntil: string | null;
  readonly heartbeatAt: string | null;
  readonly errorCode: string | null;
  readonly createdAt: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

export interface ClaimNovelContinuityReviewRetryInput {
  readonly authorId: string;
  readonly runId: string;
  readonly workerId: string;
  readonly expectedAttemptNo: number;
  readonly expectedAttemptToken: string;
  readonly leaseMs?: number;
  /**
   * 可选：claim 成功时同时记录本次服务端 Provider 身份。
   *
   * 只允许 failed → running 或 running 期间更新（由数据库 guard 保证）；
   * 未提供时保持原值，既有调用方行为不变。
   */
  readonly provider?: string;
  readonly model?: string;
}

const MAX_IDENTITY_LENGTH = 128;

function resolveOptionalIdentity(value: unknown, label: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.trim().length > MAX_IDENTITY_LENGTH
  ) {
    throw invalidInput(`${label} 不合法`);
  }
  return value.trim();
}

/**
 * claim 一条 `failed` run 作为下一次尝试。
 *
 * 四项 fence（worker / attemptNo / attemptToken）必须与旧 attempt 一致；
 * 同一事务内 `attempt_no + 1`、轮换 token、刷新 started_at、写数据库时钟租约，
 * 并清空失败结论。并发 claim 由 Work 锁串行化，只有一个成功。
 */
export async function claimNovelContinuityReviewRetry(
  db: PrismaClient,
  input: ClaimNovelContinuityReviewRetryInput,
): Promise<NovelContinuityReviewAttemptHandle> {
  const runId = assertRunId(input.runId);
  const workerId = assertWorkerId(input.workerId);
  const expectedAttemptNo = assertAttemptNo(input.expectedAttemptNo);
  const expectedAttemptToken = assertAttemptToken(input.expectedAttemptToken);
  const leaseMs = resolveLeaseMs(input.leaseMs);
  const provider = resolveOptionalIdentity(input.provider, 'provider');
  const model = resolveOptionalIdentity(input.model, 'model');
  if ((provider === undefined) !== (model === undefined)) {
    throw invalidInput('provider / model 必须同时提供');
  }
  const workId = await readWorkIdForAuthor(db, runId, input.authorId);

  return runWorkWrite(db, workId, async (tx) => {
    const row = await lockRunFence(tx, runId, workId);
    if (row.status !== 'failed') {
      throw leaseLost();
    }
    if (
      row.attemptNo !== expectedAttemptNo ||
      row.attemptToken.toLowerCase() !== expectedAttemptToken
    ) {
      throw leaseLost();
    }
    const attempt = await updateToRunning(tx, runId, workerId, leaseMs, provider, model);
    return {
      runId,
      workId,
      status: 'running' as const,
      attemptNo: attempt.attemptNo,
      attemptToken: attempt.attemptToken.toLowerCase(),
      lockedBy: workerId,
      leaseUntil: attempt.leaseUntil,
      heartbeatAt: attempt.heartbeatAt,
    };
  });
}

export interface RenewNovelContinuityReviewLeaseInput {
  readonly authorId: string;
  readonly runId: string;
  readonly workerId: string;
  readonly expectedAttemptNo: number;
  readonly expectedAttemptToken: string;
  readonly leaseMs?: number;
}

/**
 * 精确识别「续租时数据库 guard 才发现 lease 已过期」的竞态错误。
 *
 * 仅当 Prisma `P2010` + PostgreSQL `23001` + 数据库固定文案三者同时匹配时
 * 才视为租约丢失；其它 23001（例如别的 guard 或 CHECK 触发器）、网络错误与
 * 未知异常必须原样传播，不能 catch-all 伪装成 LEASE_LOST。
 */
function isContinuityReviewLeaseExpiredDatabaseError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as {
    readonly code?: unknown;
    readonly meta?: {
      readonly code?: unknown;
      readonly driverAdapterError?: {
        readonly cause?: {
          readonly originalCode?: unknown;
          readonly originalMessage?: unknown;
        };
      };
    };
    readonly message?: unknown;
  };
  if (candidate.code !== 'P2010') {
    return false;
  }
  const cause = candidate.meta?.driverAdapterError?.cause;
  const pgCode = String(cause?.originalCode ?? candidate.meta?.code);
  if (pgCode !== '23001') {
    return false;
  }
  const fixedText = 'continuity review run 的 lease 已过期，不能续租';
  if (typeof cause?.originalMessage === 'string') {
    return cause.originalMessage === fixedText;
  }
  return typeof candidate.message === 'string' && candidate.message.includes(fixedText);
}

/**
 * 续租：必须同时匹配 run / worker / attemptNo / attemptToken，且旧 lease 未过期。
 *
 * `lease_until` 用 `GREATEST` 保证只延不缩；heartbeat 取数据库当前时间。
 * 任何 fence 不符、过期或非 running 都返回 `NOVEL_RUN_LEASE_LOST` 且零写入。
 *
 * 事务内首次读取与 UPDATE guard 之间的时间窗内 lease 可能过期；此时数据库
 * 抛 `23001`，这里只把该固定文案映射为 `NOVEL_RUN_LEASE_LOST`，其余错误原样传播。
 */
export async function renewNovelContinuityReviewLease(
  db: PrismaClient,
  input: RenewNovelContinuityReviewLeaseInput,
): Promise<NovelContinuityReviewLeaseRecord> {
  const runId = assertRunId(input.runId);
  const workerId = assertWorkerId(input.workerId);
  const expectedAttemptNo = assertAttemptNo(input.expectedAttemptNo);
  const expectedAttemptToken = assertAttemptToken(input.expectedAttemptToken);
  const leaseMs = resolveLeaseMs(input.leaseMs);
  const workId = await readWorkIdForAuthor(db, runId, input.authorId);

  return runWorkWrite(db, workId, async (tx) => {
    const row = await lockRunFence(tx, runId, workId);
    assertFence(row, {
      workerId,
      attemptNo: expectedAttemptNo,
      attemptToken: expectedAttemptToken,
    });
    if (row.leaseExpired) {
      throw leaseLost();
    }

    let rows: Array<{
      attemptNo: number;
      attemptToken: string;
      leaseUntil: string;
      heartbeatAt: string;
    }>;
    try {
      rows = await tx.$queryRawUnsafe(
        `UPDATE "novel_continuity_review_runs"
            SET "lease_until" = GREATEST("lease_until",
                  clock_timestamp() + ($3::int * interval '1 millisecond')),
                "heartbeat_at" = clock_timestamp()
          WHERE "id" = $1::uuid
            AND "locked_by" = $2
            AND "status" = 'running'
          RETURNING "attempt_no" AS "attemptNo",
                    "attempt_token" AS "attemptToken",
                    ${iso('"lease_until"')} AS "leaseUntil",
                    ${iso('"heartbeat_at"')} AS "heartbeatAt"`,
        runId,
        workerId,
        leaseMs,
      );
    } catch (error) {
      if (isContinuityReviewLeaseExpiredDatabaseError(error)) {
        throw leaseLost();
      }
      throw error;
    }
    const updated = rows[0];
    if (updated === undefined) {
      throw leaseLost();
    }
    return {
      runId,
      workerId,
      attemptNo: updated.attemptNo,
      attemptToken: updated.attemptToken.toLowerCase(),
      leaseUntil: updated.leaseUntil,
      heartbeatAt: updated.heartbeatAt,
    };
  });
}

/**
 * 把一个 `running` attempt 终结为 `failed`。
 *
 * 只接受固定安全错误码；不接受原始异常文本。error_code、finished_at 用固定值 /
 * 数据库时钟写入，attempt 身份不变，锁字段清空。旧 token 无法覆盖重试后的新 attempt。
 */
export async function failNovelContinuityReviewAttempt(
  db: PrismaClient,
  input: FailNovelContinuityReviewAttemptInput,
): Promise<NovelContinuityReviewFailureRecord> {
  const runId = assertRunId(input.runId);
  const workerId = assertWorkerId(input.workerId);
  const expectedAttemptNo = assertAttemptNo(input.expectedAttemptNo);
  const expectedAttemptToken = assertAttemptToken(input.expectedAttemptToken);
  if (typeof input.errorCode !== 'string' || !SAFE_FAILURE_ERROR_CODES.has(input.errorCode)) {
    throw invalidInput('errorCode 不合法');
  }
  const workId = await readWorkIdForAuthor(db, runId, input.authorId);

  return runWorkWrite(db, workId, async (tx) => {
    const row = await lockRunFence(tx, runId, workId);
    assertFence(row, {
      workerId,
      attemptNo: expectedAttemptNo,
      attemptToken: expectedAttemptToken,
    });

    const rows = await tx.$queryRawUnsafe<
      Array<{ attemptNo: number; attemptToken: string; errorCode: string; finishedAt: string }>
    >(
      `UPDATE "novel_continuity_review_runs"
          SET "status" = 'failed',
              "error_code" = $2,
              "finished_at" = clock_timestamp(),
              "locked_by" = NULL,
              "lease_until" = NULL,
              "heartbeat_at" = NULL
        WHERE "id" = $1::uuid
          AND "status" = 'running'
        RETURNING "attempt_no" AS "attemptNo",
                  "attempt_token" AS "attemptToken",
                  "error_code" AS "errorCode",
                  ${iso('"finished_at"')} AS "finishedAt"`,
      runId,
      input.errorCode,
    );
    const failed = rows[0];
    if (failed === undefined) {
      throw leaseLost();
    }
    return {
      runId,
      status: 'failed' as const,
      attemptNo: failed.attemptNo,
      attemptToken: failed.attemptToken.toLowerCase(),
      errorCode: failed.errorCode,
      finishedAt: failed.finishedAt,
    };
  });
}

export interface TakeoverExpiredNovelContinuityReviewAttemptInput {
  readonly authorId: string;
  readonly runId: string;
  /** 接管后的新 owner。 */
  readonly workerId: string;
  /** 被接管 attempt 的旧 owner，用于四项 fence。 */
  readonly expectedWorkerId: string;
  readonly expectedAttemptNo: number;
  readonly expectedAttemptToken: string;
  readonly leaseMs?: number;
}

/**
 * 接管一个**已过期**的 running attempt。
 *
 * 同一事务内先把旧 attempt 终结为 `failed`（固定 `LEASE_EXPIRED`、清锁），
 * 再走 `failed → running`：attempt +1、轮换 token、刷新 started_at、写新
 * worker 与数据库时钟租约。未过期、succeeded、token / worker / attempt 不符
 * 都返回 `NOVEL_RUN_LEASE_LOST` 且零写入。
 */
export async function takeoverExpiredNovelContinuityReviewAttempt(
  db: PrismaClient,
  input: TakeoverExpiredNovelContinuityReviewAttemptInput,
): Promise<NovelContinuityReviewAttemptHandle> {
  const runId = assertRunId(input.runId);
  const workerId = assertWorkerId(input.workerId);
  const expectedWorkerId = assertWorkerId(input.expectedWorkerId);
  const expectedAttemptNo = assertAttemptNo(input.expectedAttemptNo);
  const expectedAttemptToken = assertAttemptToken(input.expectedAttemptToken);
  const leaseMs = resolveLeaseMs(input.leaseMs);
  const workId = await readWorkIdForAuthor(db, runId, input.authorId);

  return runWorkWrite(db, workId, async (tx) => {
    const row = await lockRunFence(tx, runId, workId);
    assertFence(row, {
      workerId: expectedWorkerId,
      attemptNo: expectedAttemptNo,
      attemptToken: expectedAttemptToken,
    });
    if (!row.leaseExpired) {
      throw leaseLost();
    }

    const expired = await tx.$executeRawUnsafe(
      `UPDATE "novel_continuity_review_runs"
          SET "status" = 'failed',
              "error_code" = $2,
              "finished_at" = clock_timestamp(),
              "locked_by" = NULL,
              "lease_until" = NULL,
              "heartbeat_at" = NULL
        WHERE "id" = $1::uuid
          AND "status" = 'running'`,
      runId,
      TAKEOVER_ERROR_CODE,
    );
    if (expired !== 1) {
      throw internalStateError();
    }

    const attempt = await updateToRunning(tx, runId, workerId, leaseMs);
    return {
      runId,
      workId,
      status: 'running' as const,
      attemptNo: attempt.attemptNo,
      attemptToken: attempt.attemptToken.toLowerCase(),
      lockedBy: workerId,
      leaseUntil: attempt.leaseUntil,
      heartbeatAt: attempt.heartbeatAt,
    };
  });
}

export interface ReadNovelContinuityReviewLifecycleInput {
  readonly authorId: string;
  readonly runId: string;
}

/**
 * 读取生命周期内部白名单 DTO。
 *
 * 不含候选正文、Story Memory、source revisions JSON、digest、prompt、原始响应、
 * API Key。随机 id / 跨作者 / 不存在统一 `NOVEL_RUN_LEASE_LOST`，不泄漏是否存在。
 */
export async function readNovelContinuityReviewLifecycle(
  db: PrismaClient,
  input: ReadNovelContinuityReviewLifecycleInput,
): Promise<NovelContinuityReviewLifecycleRecord> {
  const runId = assertRunId(input.runId);
  if (!isUuid(input.authorId)) {
    throw invalidInput('authorId 不合法');
  }

  const rows = await db.$queryRawUnsafe<NovelContinuityReviewLifecycleRecord[]>(
    `SELECT r."id" AS "runId", r."work_id" AS "workId",
            r."chapter_id" AS "chapterId", r."candidate_id" AS "candidateId",
            r."status", r."attempt_no" AS "attemptNo",
            r."attempt_token" AS "attemptToken", r."locked_by" AS "lockedBy",
            ${iso('r."lease_until"')} AS "leaseUntil",
            ${iso('r."heartbeat_at"')} AS "heartbeatAt",
            r."error_code" AS "errorCode",
            ${iso('r."created_at"')} AS "createdAt",
            ${iso('r."started_at"')} AS "startedAt",
            ${iso('r."finished_at"')} AS "finishedAt"
       FROM "novel_continuity_review_runs" r
       JOIN "works" w ON w."id" = r."work_id"
      WHERE r."id" = $1::uuid AND w."author_id" = $2::uuid`,
    runId,
    input.authorId.toLowerCase(),
  );
  const row = rows[0];
  if (row === undefined) {
    throw leaseLost();
  }
  return { ...row, attemptToken: row.attemptToken.toLowerCase() };
}
