/**
 * C1-D-D-D-A / C1-D-D-D-B：Continuity review **Provider 执行编排**。
 *
 * 把已验收能力串起来：
 * prepare 一次 → start / 复用 run（可选显式 retry claim）→ Provider 调用 →
 * success / fail 终结。
 *
 * 边界：
 * - 不接 Worker / HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
 * - 默认不自动 claim：只有显式 `retryFailed=true` 才把 failed run 升级为
 *   下一 attempt；
 * - 不做 renew / heartbeat / 自动 takeover；
 * - 每个 running attempt 只调用 Provider 一次；
 * - terminal / busy / retry_required 三种复用状态 Provider 0 次、零写入；
 * - 失败只写固定安全错误码，不落库原始异常、prompt、正文或 HTTP 响应；
 * - 本模块只在 workflow 内部使用，不进入 `src/index.ts`。
 */

import type { PrismaClient } from '@novel/db';

import { AgentInputInvalidError, AgentOutputInvalidError, AgentRunner } from '../agent.js';
import { NonRetryableTaskError, WorkflowError } from '../errors.js';
import {
  ModelProviderError,
  isModelProviderError,
  type ModelProvider,
  type ModelUsage,
} from '../model-types.js';
import { NOVEL_CONTINUITY_AGENT, runNovelContinuity } from './continuity-agent.js';
import {
  completeNovelContinuityReviewAttemptSuccess,
  startNovelContinuityReviewAttemptFromPrepared,
  type NovelContinuityReviewBusyAttempt,
  type NovelContinuityReviewRetryRequiredAttempt,
  type NovelContinuityReviewStartedAttempt,
  type NovelContinuityReviewSuccessRecord,
  type NovelContinuityReviewTerminalAttempt,
} from './continuity-review-attempts.js';
import {
  claimNovelContinuityReviewRetry,
  failNovelContinuityReviewAttempt,
  readNovelContinuityReviewLifecycle,
  type NovelContinuityReviewAttemptHandle,
  type NovelContinuityReviewLifecycleRecord,
} from './continuity-review-lifecycle.js';
import {
  prepareNovelChapterCandidateContinuityInput,
  type PreparedNovelContinuityCandidate,
  type PrepareNovelContinuityCandidateInput,
} from './continuity-service.js';

/** fail 只接受与 lifecycle 白名单一致的固定安全码。 */
type FailErrorCode =
  | 'PROVIDER_ERROR'
  | 'AGENT_INPUT_INVALID'
  | 'AGENT_OUTPUT_INVALID'
  | 'MODEL_TIMEOUT'
  | 'MODEL_NETWORK_ERROR'
  | 'MODEL_HTTP_ERROR'
  | 'MODEL_INVALID_RESPONSE'
  | 'WORKFLOW_STEP_FAILED';

function invalidInput(message: string): NonRetryableTaskError {
  return new NonRetryableTaskError('TASK_INPUT_INVALID', message);
}

export interface ExecuteNovelContinuityReviewAttemptInput extends PrepareNovelContinuityCandidateInput {
  /** 只在本次 attempt 内使用；不把 Key / prompt / 原始响应带出。 */
  readonly provider: ModelProvider;
  readonly writerWorkerId: string;
  readonly leaseMs?: number;
  readonly signal?: AbortSignal;
  /**
   * 默认 `false`：已有 failed 只返回 `retry_required`。
   *
   * 显式 `true` 时才读取当前 failed attempt 的 fence、调用既有 claim 服务
   * 升级到 attempt N+1，再用同一 prepared 执行。
   */
  readonly retryFailed?: boolean;
}

/**
 * 执行层成功结果：在 completion 安全 DTO 上附加**本轮真实** Provider 计量。
 *
 * `usage / latencyMs` 只存在于执行层结果，不写入 completion DTO、数据库或
 * input digest；terminal / busy / retry_required 不伪造这两个字段。
 */
export interface NovelContinuityReviewExecutionSuccessRecord extends NovelContinuityReviewSuccessRecord {
  readonly usage: ModelUsage;
  readonly latencyMs: number;
}

export type ExecuteNovelContinuityReviewAttemptResult =
  | NovelContinuityReviewTerminalAttempt
  | NovelContinuityReviewBusyAttempt
  | NovelContinuityReviewRetryRequiredAttempt
  | NovelContinuityReviewExecutionSuccessRecord;

/** 执行层遥测：只允许两个 token 字段与非负整数 latency。 */
export interface NovelContinuityExecutionTelemetry {
  readonly usage: ModelUsage;
  readonly latencyMs: number;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** 固定安全文案；不包含原始 usage、额外字段或底层对象。 */
function invalidTelemetryError(): ModelProviderError {
  return new ModelProviderError('MODEL_INVALID_RESPONSE', '模型调用遥测不合法');
}

/**
 * 校验并**重建**执行遥测，丢弃 Provider 原对象上的任意额外字段。
 *
 * 非法输入统一抛固定 `MODEL_INVALID_RESPONSE`，由调用方的现有失败路径
 * 写入 `error_code` 并原样重抛。
 */
export function sanitizeNovelContinuityExecutionTelemetry(
  result: Awaited<ReturnType<typeof runNovelContinuity>>,
): NovelContinuityExecutionTelemetry {
  const usage: unknown = result.usage;
  if (usage === null || typeof usage !== 'object') {
    throw invalidTelemetryError();
  }
  const { promptTokens, completionTokens } = usage as {
    readonly promptTokens?: unknown;
    readonly completionTokens?: unknown;
  };
  if (
    !isNonNegativeSafeInteger(promptTokens) ||
    !isNonNegativeSafeInteger(completionTokens) ||
    !isNonNegativeSafeInteger(result.latencyMs)
  ) {
    throw invalidTelemetryError();
  }
  return {
    usage: { promptTokens, completionTokens },
    latencyMs: result.latencyMs,
  };
}

/** Provider / Agent 错误 → lifecycle 白名单内的固定安全码。 */
function mapFailureErrorCode(error: unknown): FailErrorCode {
  if (error instanceof AgentInputInvalidError) {
    return 'AGENT_INPUT_INVALID';
  }
  if (error instanceof AgentOutputInvalidError) {
    return 'AGENT_OUTPUT_INVALID';
  }
  if (isModelProviderError(error)) {
    switch (error.code) {
      case 'MODEL_TIMEOUT':
      case 'MODEL_NETWORK_ERROR':
      case 'MODEL_HTTP_ERROR':
      case 'MODEL_INVALID_RESPONSE':
        return error.code;
      default:
        return 'PROVIDER_ERROR';
    }
  }
  return 'WORKFLOW_STEP_FAILED';
}

function resolveRetryFailed(value: unknown): boolean {
  if (value === undefined) {
    return false;
  }
  if (typeof value !== 'boolean') {
    throw invalidInput('retryFailed 不合法');
  }
  return value;
}

/**
 * start 返回的 failed run 必须与本次 prepared 的 work / chapter / candidate 一致；
 * 不按 candidateId 盲目 claim 其它 digest。
 */
function assertRetryTarget(
  prepared: PreparedNovelContinuityCandidate,
  runId: string,
  lifecycle: NovelContinuityReviewLifecycleRecord,
): void {
  if (
    lifecycle.runId !== runId ||
    lifecycle.workId !== prepared.workId ||
    lifecycle.chapterId !== prepared.chapterId ||
    lifecycle.candidateId !== prepared.candidateId
  ) {
    throw new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Continuity 审阅重试目标与输入不一致');
  }
}

export interface ExecuteRunningNovelContinuityReviewAttemptInput {
  readonly prepared: PreparedNovelContinuityCandidate;
  readonly handle: NovelContinuityReviewAttemptHandle;
  readonly authorId: string;
  readonly provider: ModelProvider;
  readonly signal?: AbortSignal;
}

/**
 * 用当前 running handle 执行一次 Provider，并按现有 success / fail 服务终结。
 *
 * 新 run 与显式 retry 共用本 helper，只有一套错误映射与 success / fail 逻辑。
 * completion fence 不符直接传播 `NOVEL_RUN_LEASE_LOST`，不尝试 fail；fail
 * 自身失败时传播 fail 的错误（fence 丢失 → `NOVEL_RUN_LEASE_LOST`）。
 */
export async function executeRunningNovelContinuityReviewAttempt(
  db: PrismaClient,
  input: ExecuteRunningNovelContinuityReviewAttemptInput,
): Promise<NovelContinuityReviewExecutionSuccessRecord> {
  const runner = new AgentRunner(input.provider);

  let result: Awaited<ReturnType<typeof runNovelContinuity>>;
  let telemetry: NovelContinuityExecutionTelemetry;
  try {
    result = await runNovelContinuity(runner, input.prepared.continuityInput, {
      temperature: 0,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    telemetry = sanitizeNovelContinuityExecutionTelemetry(result);
  } catch (error) {
    const errorCode = mapFailureErrorCode(error);
    let failError: unknown;
    try {
      await failNovelContinuityReviewAttempt(db, {
        authorId: input.authorId,
        runId: input.handle.runId,
        workerId: input.handle.lockedBy,
        expectedAttemptNo: input.handle.attemptNo,
        expectedAttemptToken: input.handle.attemptToken,
        errorCode,
      });
    } catch (caught) {
      failError = caught;
    }
    if (failError !== undefined) {
      throw failError instanceof Error
        ? failError
        : new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Continuity 审阅失败终结异常');
    }
    throw error;
  }

  const record = await completeNovelContinuityReviewAttemptSuccess(db, {
    authorId: input.authorId,
    runId: input.handle.runId,
    writerWorkerId: input.handle.lockedBy,
    expectedAttemptNo: input.handle.attemptNo,
    expectedAttemptToken: input.handle.attemptToken,
    passed: result.output.passed,
    memoryTruncated: result.output.memoryTruncated,
    issues: result.output.issues,
    provider: result.provider,
    model: result.model,
  });
  return { ...record, usage: telemetry.usage, latencyMs: telemetry.latencyMs };
}

export interface RetryNovelContinuityReviewAttemptFromPreparedInput {
  readonly prepared: PreparedNovelContinuityCandidate;
  readonly runId: string;
  /** 读取时的 failed attempt fence；claim 失败时 Provider 0 次。 */
  readonly failedAttemptNo: number;
  readonly failedAttemptToken: string;
  readonly authorId: string;
  readonly provider: ModelProvider;
  readonly writerWorkerId: string;
  readonly leaseMs?: number;
  readonly signal?: AbortSignal;
}

/**
 * 显式把 failed run claim 成 attempt N+1，再用同一 prepared 执行一次。
 *
 * claim 使用调用方提供的 failed fence（来自只读生命周期快照）；若读取后
 * attempt / token 已变化或被 takeover，claim 抛 `NOVEL_RUN_LEASE_LOST`，
 * Provider 0 次。claim 成功时同一事务写入当前服务端 Provider 身份。
 */
export async function retryNovelContinuityReviewAttemptFromPrepared(
  db: PrismaClient,
  input: RetryNovelContinuityReviewAttemptFromPreparedInput,
): Promise<NovelContinuityReviewExecutionSuccessRecord> {
  const runner = new AgentRunner(input.provider);
  const handle = await claimNovelContinuityReviewRetry(db, {
    authorId: input.authorId,
    runId: input.runId,
    workerId: input.writerWorkerId,
    expectedAttemptNo: input.failedAttemptNo,
    expectedAttemptToken: input.failedAttemptToken,
    provider: input.provider.name,
    model: runner.resolveModel(NOVEL_CONTINUITY_AGENT),
    ...(input.leaseMs === undefined ? {} : { leaseMs: input.leaseMs }),
  });
  return executeRunningNovelContinuityReviewAttempt(db, {
    prepared: input.prepared,
    handle,
    authorId: input.authorId,
    provider: input.provider,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}

/**
 * 执行一次 Continuity review attempt。
 *
 * 成功路径使用**同一份 prepared** 调用 Provider 与创建 run，避免重复装配
 * 产生不同 digest；默认不 claim failed run；只有 `retryFailed=true` 才读取
 * 当前 failed fence、显式 claim 下一 attempt 并执行。
 *
 * completion 的 fence 不符直接传播 `NOVEL_RUN_LEASE_LOST`，不尝试 fail，
 * 也不覆盖 takeover 后的新 attempt。
 */
export async function executeNovelContinuityReviewAttempt(
  db: PrismaClient,
  input: ExecuteNovelContinuityReviewAttemptInput,
): Promise<ExecuteNovelContinuityReviewAttemptResult> {
  const retryFailed = resolveRetryFailed(input.retryFailed);
  const prepared = await prepareNovelChapterCandidateContinuityInput(db, input);
  const runner = new AgentRunner(input.provider);

  const started = await startNovelContinuityReviewAttemptFromPrepared(db, prepared, {
    provider: input.provider.name,
    model: runner.resolveModel(NOVEL_CONTINUITY_AGENT),
    writerWorkerId: input.writerWorkerId,
    ...(input.leaseMs === undefined ? {} : { leaseMs: input.leaseMs }),
  });

  if (started.status === 'running') {
    const handle: NovelContinuityReviewStartedAttempt = started;
    return executeRunningNovelContinuityReviewAttempt(db, {
      prepared,
      handle,
      authorId: input.authorId,
      provider: input.provider,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  }

  if (started.status === 'retry_required' && retryFailed) {
    const lifecycle = await readNovelContinuityReviewLifecycle(db, {
      authorId: input.authorId,
      runId: started.runId,
    });
    assertRetryTarget(prepared, started.runId, lifecycle);
    return retryNovelContinuityReviewAttemptFromPrepared(db, {
      prepared,
      runId: started.runId,
      failedAttemptNo: lifecycle.attemptNo,
      failedAttemptToken: lifecycle.attemptToken,
      authorId: input.authorId,
      provider: input.provider,
      writerWorkerId: input.writerWorkerId,
      ...(input.leaseMs === undefined ? {} : { leaseMs: input.leaseMs }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  }

  return started;
}
