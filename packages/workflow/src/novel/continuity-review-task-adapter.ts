/**
 * C1-D-D-D-E：Continuity review **任务输入解析**与**纯执行适配器**。
 *
 * 只把 generation task 的安全输入 `{ candidateId, maxChapters? }` 解析成白名单
 * DTO，再交给既有的 `executeNovelContinuityReviewAttempt` 执行：
 * - 任务类型、Task 状态、租约、取消、retry claim 全部不在本模块；
 * - 不注册 Worker / workflow，不领取任务，不写 task_contexts /
 *   llm_call_logs / audit；
 * - 不自动 `retryFailed`（默认 false），failed 只返回 `retry_required`；
 * - 四态（succeeded / terminal / busy / retry_required）原样透传；
 * - 不额外读取正文 / Story Memory / digest，也不覆盖它们；
 * - 本模块只在 workflow 内部使用，不进入 `src/index.ts`。
 */

import type { PrismaClient } from '@novel/db';

import { NonRetryableTaskError } from '../errors.js';
import type { ModelProvider } from '../model-types.js';
import {
  executeNovelContinuityReviewAttempt,
  type ExecuteNovelContinuityReviewAttemptResult,
} from './continuity-review-execution.js';

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function invalidInput(message: string): NonRetryableTaskError {
  return new NonRetryableTaskError('TASK_INPUT_INVALID', message);
}

/** 解析后的任务输入：只有这两个白名单字段，不含任何原始引用。 */
export interface NovelContinuityReviewTaskInput {
  readonly candidateId: string;
  readonly maxChapters?: number;
}

/**
 * 解析 `continuity.review` 任务输入。
 *
 * 只接受 null 原型或普通对象，且只允许 `candidateId / maxChapters` 两个键：
 * - 缺失 / 未知键 / 数组 / 字符串 / null / 自定义原型 / Symbol 键一律
 *   `TASK_INPUT_INVALID`；
 * - `candidateId` 必须是 UUID，统一返回小写；
 * - `maxChapters` 只有 `undefined` 表示省略；显式 null / 0 / 负数 / 小数 /
 *   NaN / Infinity / 字符串 / boolean / 非安全整数一律 `TASK_INPUT_INVALID`。
 *
 * 错误文案固定，不回显输入、正文、candidateId 或 snapshot JSON。
 */
export function parseNovelContinuityReviewTaskInput(
  value: unknown,
): NovelContinuityReviewTaskInput {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidInput('continuity.review 任务输入必须是对象');
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw invalidInput('continuity.review 任务输入必须是纯对象');
  }
  const record = value as Record<string, unknown>;
  for (const key of Reflect.ownKeys(record)) {
    if (key !== 'candidateId' && key !== 'maxChapters') {
      throw invalidInput('continuity.review 任务输入包含未知字段');
    }
  }

  const candidateId = record['candidateId'];
  if (typeof candidateId !== 'string' || !UUID_PATTERN.test(candidateId)) {
    throw invalidInput('candidateId 必须是 UUID');
  }

  const maxChapters = record['maxChapters'];
  if (maxChapters === undefined) {
    return { candidateId: candidateId.toLowerCase() };
  }
  if (typeof maxChapters !== 'number' || !Number.isSafeInteger(maxChapters) || maxChapters < 1) {
    throw invalidInput('maxChapters 必须是正整数');
  }
  return { candidateId: candidateId.toLowerCase(), maxChapters };
}

/** 执行适配器输入：上下文全部来自服务端任务行 / 会话。 */
export interface ExecuteNovelContinuityReviewTaskInput {
  readonly db: PrismaClient;
  /** generation task 的 `input_snapshot`，先经过严格 parser。 */
  readonly taskInput: unknown;
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly writerWorkerId: string;
  readonly provider: ModelProvider;
  readonly leaseMs?: number;
  readonly signal?: AbortSignal;
}

/**
 * 把一个 `continuity.review` 任务输入适配到既有执行服务。
 *
 * 先严格 parse（失败时 Provider 0 次、零 run），再把 candidateId /
 * maxChapters 与**服务端** author / work / chapter / worker 组合后调用
 * `executeNovelContinuityReviewAttempt`；provider / signal / leaseMs 直接透传。
 * 不传 `retryFailed`，因此 failed 只返回 `retry_required`，不会自动 claim。
 *
 * 返回值即执行服务的四态安全结果：`succeeded` 含本轮 usage / latency；
 * `terminal` / `busy` / `retry_required` 为既有安全 DTO。
 */
export async function executeNovelContinuityReviewTask(
  input: ExecuteNovelContinuityReviewTaskInput,
): Promise<ExecuteNovelContinuityReviewAttemptResult> {
  const taskInput = parseNovelContinuityReviewTaskInput(input.taskInput);

  return executeNovelContinuityReviewAttempt(input.db, {
    authorId: input.authorId,
    workId: input.workId,
    chapterId: input.chapterId,
    candidateId: taskInput.candidateId,
    ...(taskInput.maxChapters === undefined ? {} : { maxChapters: taskInput.maxChapters }),
    provider: input.provider,
    writerWorkerId: input.writerWorkerId,
    ...(input.leaseMs === undefined ? {} : { leaseMs: input.leaseMs }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}
