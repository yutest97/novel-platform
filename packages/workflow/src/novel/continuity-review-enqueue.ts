/**
 * C1-D-D-D-D：Continuity review 任务幂等入队。
 *
 * 只做作者授权、Candidate 归属 / 状态校验与 generation task 创建：
 * - 任务类型固定 `continuity.review`；
 * - input snapshot 只允许 `{ candidateId, maxChapters? }`；
 * - 复用 `createGenerationTask` 的 `(work_id, request_id)` 幂等 / 冲突语义，
 *   不复制队列创建逻辑；
 * - 不调用 `prepareNovelChapterCandidateContinuityInput`，入队阶段不读取
 *   Story Memory / 正文；
 * - 不调 Provider、不创建 review run / issue、不写 task_contexts /
 *   llm_call_logs / audit，不接 API / UI，无 migration。
 */

import { AuthError } from '@novel/auth';
import type { PrismaClient } from '@novel/db';
import { normalizeUuid, requireOwnedWork, runWorkWrite } from '@novel/works';

import { createGenerationTask, type GenerationTaskView } from '../queue.js';

/** 固定任务类型；Worker 按此领取。 */
export const CONTINUITY_REVIEW_TASK_TYPE = 'continuity.review';

export interface EnqueueNovelChapterCandidateContinuityReviewInput {
  /** 只来自服务端会话；不接受客户端作者字段。 */
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly requestId: string;
  readonly provider: string;
  readonly model: string;
  readonly maxChapters?: number;
  readonly maxAttempts?: number;
}

export interface EnqueueNovelChapterCandidateContinuityReviewResult {
  readonly task: GenerationTaskView;
  readonly created: boolean;
}

/** Candidate 不存在、跨 Work / Chapter、或状态不是 candidate 统一 404。 */
function candidateNotFound(): AuthError {
  return new AuthError('CHAPTER_CANDIDATE_NOT_FOUND');
}

/** 仅为锁内安全查询 requestId；完整 transport 校验仍由 createGenerationTask 负责。 */
function assertRequestId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new AuthError('VALIDATION_FAILED', 'requestId 长度必须在 1..128');
  }
  return value;
}

/**
 * 只允许正安全整数；`undefined` 表示未提供，交给 Task snapshot 省略。
 *
 * 与后续 Worker 的章节取样约束保持一致，避免在入队阶段写入字符串 / 小数 /
 * NaN / Infinity 等不可稳定序列化的值。
 */
function normalizeMaxChapters(value: unknown): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new AuthError('VALIDATION_FAILED', 'maxChapters 必须是正整数');
  }
  return value as number;
}

/**
 * 入队 Continuity review 任务（幂等）。
 *
 * 整个决策都在同一个 `runWorkWrite` 事务内：
 * 1. `requireOwnedWork`：Work 不存在或跨作者 → 既有 `NOT_FOUND`；
 * 2. 先按 `(workId, requestId)` 查询既有任务；存在时**不读取 Candidate
 *    当前状态**，直接交给 `createGenerationTask` 复核完整 fingerprint：
 *    同 fingerprint → 既有任务 `created=false`；异 fingerprint →
 *    `TASK_REQUEST_CONFLICT`；
 * 3. 仅当不存在既有任务时，才在同一事务内校验 Candidate 同时属于
 *    Work + Chapter 且 `status='candidate'`，失败统一
 *    `CHAPTER_CANDIDATE_NOT_FOUND`；
 * 4. 校验通过后复用 `createGenerationTask` 创建。
 *
 * 入队本身不读取 Story Memory、不调用 Provider、不创建 review run。
 */
export async function enqueueNovelChapterCandidateContinuityReview(
  db: PrismaClient,
  input: EnqueueNovelChapterCandidateContinuityReviewInput,
): Promise<EnqueueNovelChapterCandidateContinuityReviewResult> {
  const authorId = normalizeUuid(input.authorId, '作者 id');
  const workId = normalizeUuid(input.workId, '作品 id');
  const chapterId = normalizeUuid(input.chapterId, '章节 id');
  const candidateId = normalizeUuid(input.candidateId, '候选 id');
  const maxChapters = normalizeMaxChapters(input.maxChapters);
  const inputSnapshot = maxChapters === undefined ? { candidateId } : { candidateId, maxChapters };

  return runWorkWrite(db, workId, async (tx) => {
    await requireOwnedWork(tx, workId, authorId);
    const requestId = assertRequestId(input.requestId);

    const existing = await tx.generationTask.findUnique({
      where: { workId_requestId: { workId, requestId } },
      select: { id: true },
    });
    if (existing === null) {
      const candidate = await tx.chapterCandidate.findFirst({
        where: { id: candidateId, workId, chapterId, status: 'candidate' },
        select: { id: true },
      });
      if (candidate === null) {
        throw candidateNotFound();
      }
    }

    return createGenerationTask(tx, {
      authorId,
      workId,
      chapterId,
      requestId,
      taskType: CONTINUITY_REVIEW_TASK_TYPE,
      inputSnapshot,
      provider: input.provider,
      model: input.model,
      ...(input.maxAttempts === undefined ? {} : { maxAttempts: input.maxAttempts }),
    });
  });
}
