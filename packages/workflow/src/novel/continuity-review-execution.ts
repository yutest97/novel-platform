/**
 * C1-D-D-D-A：Continuity review **Provider 执行编排**。
 *
 * 只把已验收的四段能力串起来：
 * prepare 一次 → start / 复用 run → Provider 调用 → success / fail 终结。
 *
 * 边界：
 * - 不接 Worker / HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
 * - 不自动 claim / 重试 / renew / heartbeat / takeover；
 * - 每个新 running attempt 只调用 Provider 一次；
 * - terminal / busy / retry_required 三种复用状态 Provider 0 次、零写入；
 * - 失败只写固定安全错误码，不落库原始异常、prompt、正文或 HTTP 响应；
 * - 本模块只在 workflow 内部使用，不进入 `src/index.ts`。
 */

import type { PrismaClient } from '@novel/db';

import { AgentInputInvalidError, AgentOutputInvalidError, AgentRunner } from '../agent.js';
import { WorkflowError } from '../errors.js';
import { isModelProviderError, type ModelProvider } from '../model-types.js';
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
import { failNovelContinuityReviewAttempt } from './continuity-review-lifecycle.js';
import {
  prepareNovelChapterCandidateContinuityInput,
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

export interface ExecuteNovelContinuityReviewAttemptInput extends PrepareNovelContinuityCandidateInput {
  /** 只在本次 attempt 内使用；不把 Key / prompt / 原始响应带出。 */
  readonly provider: ModelProvider;
  readonly writerWorkerId: string;
  readonly leaseMs?: number;
  readonly signal?: AbortSignal;
}

export type ExecuteNovelContinuityReviewAttemptResult =
  | NovelContinuityReviewTerminalAttempt
  | NovelContinuityReviewBusyAttempt
  | NovelContinuityReviewRetryRequiredAttempt
  | NovelContinuityReviewSuccessRecord;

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

/**
 * 执行一次 Continuity review attempt。
 *
 * 成功路径使用**同一份 prepared** 调用 Provider 与创建 run，避免重复装配
 * 产生不同 digest；失败路径先用本轮 handle 的四项 fence 把 running 稳定终结
 * 为 failed，再原样抛出 Provider / Agent 错误。fail 自身失败时优先传播
 * fail 的错误（fence 丢失 → `NOVEL_RUN_LEASE_LOST`），不用旧错误掩盖。
 *
 * completion 的 fence 不符直接传播 `NOVEL_RUN_LEASE_LOST`，不尝试 fail，
 * 也不覆盖 takeover 后的新 attempt。
 */
export async function executeNovelContinuityReviewAttempt(
  db: PrismaClient,
  input: ExecuteNovelContinuityReviewAttemptInput,
): Promise<ExecuteNovelContinuityReviewAttemptResult> {
  const prepared = await prepareNovelChapterCandidateContinuityInput(db, input);
  const runner = new AgentRunner(input.provider);

  const started = await startNovelContinuityReviewAttemptFromPrepared(db, prepared, {
    provider: input.provider.name,
    model: runner.resolveModel(NOVEL_CONTINUITY_AGENT),
    writerWorkerId: input.writerWorkerId,
    ...(input.leaseMs === undefined ? {} : { leaseMs: input.leaseMs }),
  });
  if (started.status !== 'running') {
    return started;
  }
  const handle: NovelContinuityReviewStartedAttempt = started;

  let result: Awaited<ReturnType<typeof runNovelContinuity>>;
  try {
    result = await runNovelContinuity(runner, prepared.continuityInput, {
      temperature: 0,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  } catch (error) {
    const errorCode = mapFailureErrorCode(error);
    let failError: unknown;
    try {
      await failNovelContinuityReviewAttempt(db, {
        authorId: input.authorId,
        runId: handle.runId,
        workerId: handle.lockedBy,
        expectedAttemptNo: handle.attemptNo,
        expectedAttemptToken: handle.attemptToken,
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

  return completeNovelContinuityReviewAttemptSuccess(db, {
    authorId: input.authorId,
    runId: handle.runId,
    writerWorkerId: handle.lockedBy,
    expectedAttemptNo: handle.attemptNo,
    expectedAttemptToken: handle.attemptToken,
    passed: result.output.passed,
    memoryTruncated: result.output.memoryTruncated,
    issues: result.output.issues,
    provider: result.provider,
    model: result.model,
  });
}
