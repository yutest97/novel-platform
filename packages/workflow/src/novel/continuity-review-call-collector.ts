/**
 * C1-D-D-D-F：Continuity review **Provider 调用采集器**与 `llm_call_logs` 写入。
 *
 * 执行服务只在“调用已发生且结果可判定”的边界返回四态；但 Provider 成功、
 * completion 前被 takeover 时，成功结果与 usage 会随 completion 失败丢失。
 * 因此在 Provider 边界套一层采集包装器：
 *
 * - 包装器只**收集**每次实际调用的安全元数据（provider / model / usage /
 *   latency），失败时优先取 `ModelProviderError.callMetadata`；
 * - 没有 metadata 的错误不伪造 0 值调用；
 * - 原错误对象与 callMetadata 原样重抛；
 * - 一个 attempt 最多一次 `generateJson`，重复调用稳定失败；
 * - 包装器不写数据库、不写日志。
 *
 * `executeAndRecordNovelContinuityReviewTask` 复用 D-E 适配器执行，结束后按
 * 采集结果写 `llm_call_logs`：
 *
 * - 0 次调用：不写；
 * - 1 次调用：写恰好 1 条（成功 `success=true`；失败或执行期错误
 *   `success=false` + 稳定 code，包括 completion / fail 前 takeover 的
 *   `NOVEL_RUN_LEASE_LOST`）；
 * - stage 固定 `agent:<agent>@<promptVersion>`；只写安全白名单字段。
 *
 * 不注册 Worker / workflow、不写 task_contexts / audit、不改 generation task
 * 状态；不进入 `src/index.ts`。
 */

import type { PrismaClient } from '@novel/db';

import { sanitizeTaskError } from '../errors.js';
import {
  ModelProviderError,
  isModelProviderError,
  type ModelCallMetadata,
  type ModelJsonInput,
  type ModelJsonResult,
  type ModelProvider,
  type ModelTextInput,
  type ModelTextResult,
} from '../model-types.js';
import { recordLlmCall } from '../queue.js';
import { NOVEL_CONTINUITY_AGENT } from './continuity-agent.js';
import {
  executeNovelContinuityReviewTask,
  type ExecuteNovelContinuityReviewTaskInput,
} from './continuity-review-task-adapter.js';
import type { ExecuteNovelContinuityReviewAttemptResult } from './continuity-review-execution.js';

/** `llm_call_logs.stage` 固定值。 */
const CONTINUITY_REVIEW_STAGE = `agent:${NOVEL_CONTINUITY_AGENT.name}@${NOVEL_CONTINUITY_AGENT.promptVersion}`;

const MAX_PROVIDER_CHARS = 64;
const MAX_MODEL_CHARS = 128;

type TelemetryDb = Pick<PrismaClient, 'llmCallLog'>;

/** 固定安全文案；不包含原始 metadata、usage 或额外字段。 */
function invalidCallMetadata(): ModelProviderError {
  return new ModelProviderError('MODEL_INVALID_RESPONSE', 'continuity 审阅调用元数据不合法');
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSafeText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

/**
 * 校验并**重建**一次调用的安全元数据，丢弃 usage 上的任意额外字段。
 *
 * 非法 provider / model / usage / latency 统一抛固定
 * `MODEL_INVALID_RESPONSE`，不保存原 usage、额外字段或原错误对象之外的内容。
 */
function sanitizeContinuityCallMetadata(value: ModelCallMetadata): ModelCallMetadata {
  const { provider, model, usage, latencyMs } = value as {
    readonly provider?: unknown;
    readonly model?: unknown;
    readonly usage?: unknown;
    readonly latencyMs?: unknown;
  };
  if (!isSafeText(provider, MAX_PROVIDER_CHARS) || !isSafeText(model, MAX_MODEL_CHARS)) {
    throw invalidCallMetadata();
  }
  if (usage === null || typeof usage !== 'object') {
    throw invalidCallMetadata();
  }
  const { promptTokens, completionTokens } = usage as {
    readonly promptTokens?: unknown;
    readonly completionTokens?: unknown;
  };
  if (
    !isNonNegativeSafeInteger(promptTokens) ||
    !isNonNegativeSafeInteger(completionTokens) ||
    !isNonNegativeSafeInteger(latencyMs)
  ) {
    throw invalidCallMetadata();
  }
  return {
    provider,
    model,
    usage: { promptTokens, completionTokens },
    latencyMs,
  };
}

/** 采集器：包装后的 Provider + 已发生的安全调用元数据。 */
export interface ContinuityReviewCallCollector {
  readonly provider: ModelProvider;
  /** 只读视图；每次实际调用成功或带 callMetadata 失败时追加一条。 */
  readonly calls: readonly ModelCallMetadata[];
}

/**
 * 创建 Continuity review 的 Provider 采集包装器。
 *
 * - `name / defaultModel` 原样代理；
 * - `generateJson` 每次调用成功时采集安全 metadata；`ModelProviderError`
 *   带 `callMetadata` 时采集该 metadata；
 * - 非法 metadata 以固定 `MODEL_INVALID_RESPONSE` 抛出，不采集；
 * - 原错误对象与 callMetadata 原样重抛；
 * - 同一包装器第二次 `generateJson` 直接稳定失败，不再委托原 Provider。
 */
export function createContinuityReviewTelemetryProvider(
  provider: ModelProvider,
): ContinuityReviewCallCollector {
  const calls: ModelCallMetadata[] = [];
  let jsonCalls = 0;

  const wrapped: ModelProvider = {
    name: provider.name,
    defaultModel: provider.defaultModel,
    async generateJson(input: ModelJsonInput): Promise<ModelJsonResult> {
      jsonCalls += 1;
      if (jsonCalls > 1) {
        throw new ModelProviderError(
          'MODEL_INVALID_RESPONSE',
          'continuity 审阅单次 attempt 只允许一次模型调用',
        );
      }
      try {
        const result = await provider.generateJson(input);
        calls.push(
          sanitizeContinuityCallMetadata({
            provider: result.provider,
            model: result.model,
            usage: result.usage,
            latencyMs: result.latencyMs,
          }),
        );
        return result;
      } catch (error) {
        if (isModelProviderError(error) && error.callMetadata !== undefined) {
          calls.push(sanitizeContinuityCallMetadata(error.callMetadata));
        }
        throw error;
      }
    },
    generateText(input: ModelTextInput): Promise<ModelTextResult> {
      return provider.generateText(input);
    },
  };

  return { provider: wrapped, calls };
}

/** 记录已采集调用：每条 metadata 恰好写一行 `llm_call_logs`。 */
export interface RecordContinuityReviewCallsInput {
  readonly db: TelemetryDb;
  /** 真实 generation task id。 */
  readonly taskId: string;
  readonly calls: readonly ModelCallMetadata[];
  readonly success: boolean;
  /** 失败时的稳定错误码；成功时必须为空。 */
  readonly errorCode?: string | null;
}

/**
 * 按采集结果写 `llm_call_logs`。
 *
 * 0 条调用不写；每条调用写一行。失败行必须带稳定 `errorCode`
 * （未知异常已由 `sanitizeTaskError` 收敛为 `WORKFLOW_INTERNAL_ERROR`）。
 * 写库失败原样传播，不伪造成功。
 */
export async function recordCollectedContinuityReviewCalls(
  input: RecordContinuityReviewCallsInput,
): Promise<void> {
  if (input.calls.length === 0) {
    return;
  }
  const errorCode = input.success ? null : (input.errorCode ?? 'WORKFLOW_INTERNAL_ERROR');
  for (const call of input.calls) {
    await recordLlmCall(input.db, {
      taskId: input.taskId,
      stage: CONTINUITY_REVIEW_STAGE,
      provider: call.provider,
      model: call.model,
      promptTokens: call.usage.promptTokens,
      completionTokens: call.usage.completionTokens,
      latencyMs: call.latencyMs,
      success: input.success,
      ...(errorCode === null ? {} : { errorCode }),
    });
  }
}

/** 执行 + 记录输入：在 D-E adapter 输入上增加真实 generation task id。 */
export interface ExecuteAndRecordNovelContinuityReviewTaskInput extends ExecuteNovelContinuityReviewTaskInput {
  readonly taskId: string;
}

/**
 * 执行一次 Continuity review 任务并按实际调用写 `llm_call_logs`。
 *
 * - Provider 0 次（parser 失败 / terminal / busy / retry_required / 无
 *   metadata 的失败）不写日志；
 * - Provider 已调用但执行期错误（含 completion / fail 前 takeover 的
 *   `NOVEL_RUN_LEASE_LOST`）写 1 条 `success=false`；
 * - 成功后写 1 条 `success=true`；
 * - 返回 / 重抛执行服务原始四态或错误；写日志失败原样传播。
 */
export async function executeAndRecordNovelContinuityReviewTask(
  input: ExecuteAndRecordNovelContinuityReviewTaskInput,
): Promise<ExecuteNovelContinuityReviewAttemptResult> {
  const collector = createContinuityReviewTelemetryProvider(input.provider);

  let result: ExecuteNovelContinuityReviewAttemptResult;
  try {
    result = await executeNovelContinuityReviewTask({
      db: input.db,
      taskInput: input.taskInput,
      authorId: input.authorId,
      workId: input.workId,
      chapterId: input.chapterId,
      writerWorkerId: input.writerWorkerId,
      provider: collector.provider,
      ...(input.leaseMs === undefined ? {} : { leaseMs: input.leaseMs }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  } catch (error) {
    await recordCollectedContinuityReviewCalls({
      db: input.db,
      taskId: input.taskId,
      calls: collector.calls,
      success: false,
      errorCode: sanitizeTaskError(error).code,
    });
    throw error;
  }

  await recordCollectedContinuityReviewCalls({
    db: input.db,
    taskId: input.taskId,
    calls: collector.calls,
    success: true,
  });
  return result;
}
