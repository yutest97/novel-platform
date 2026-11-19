/**
 * C1-D-C：Continuity 候选输入的只读装配与纯调用。
 *
 * 边界：
 * - 在**同一个 `RepeatableRead` 事务**里读取 / 校验 Work、Chapter、Candidate
 *   与 Story Memory 快照，组装现有严格 `NovelContinuityInput`；
 * - 事务结束后才调用 `runNovelContinuity`（`temperature: 0`），Schema /
 *   evidence / 引用 / truncated 语义仍由 Agent 层校验；
 * - 不持久化问题结果，不写 `task_contexts` / audit / Story Bible / Entity /
 *   WorkSetting / `llm_call_logs`，不接 Coordinator / Runtime / ToolWorkflow /
 *   HTTP / UI，无 migration；
 * - 返回 12 字段安全 DTO：不含候选正文全文、prompt、原始响应、Key / Cookie、
 *   租约、任务行或数据库内部快照。
 */

import { AuthError } from '@novel/auth';
import type { PrismaClient } from '@novel/db';

import { AgentRunner } from '../agent.js';
import type { ModelProvider, ModelUsage } from '../model-types.js';
import {
  runNovelContinuity,
  type NovelContinuityInput,
  type NovelContinuityIssue,
} from './continuity-agent.js';
import {
  buildStoryMemorySnapshotInTransaction,
  MAX_STORY_MEMORY_CHAPTERS,
  type StoryMemorySnapshot,
} from './story-memory-snapshot.js';

/** 默认最多带入的已定稿章节数；仍由 Story Memory 服务校验 / clamp。 */
export const DEFAULT_CONTINUITY_MAX_CHAPTERS = 50;

/**
 * 装配 Continuity 输入所需的**身份字段**。
 *
 * 不包含 Provider：C1-D-D-C-C 的 start 只创建 running attempt，不调用模型，
 * 因此复用同一装配时不应该伪造一个 Provider。`ReviewNovelChapterCandidate
 * ContinuityInput` 在它之上追加 `provider`。
 */
export interface PrepareNovelContinuityCandidateInput {
  /** 只能来自会话；管理员不是作者，跨作者统一 404。 */
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  /**
   * 缺省 50；只有 `undefined` 表示未提供。显式 `null`、非 number、非安全正
   * 整数一律交给快照服务抛 `VALIDATION_FAILED`，超过 100 由快照服务 clamp。
   */
  readonly maxChapters?: number;
}

export interface ReviewNovelChapterCandidateContinuityInput extends PrepareNovelContinuityCandidateInput {
  readonly provider: ModelProvider;
}

/** Continuity 审阅的安全 DTO（12 字段白名单）。 */
export interface NovelChapterCandidateContinuityReview {
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly chapterNo: number;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
  readonly passed: boolean;
  readonly memoryTruncated: boolean;
  readonly issues: readonly NovelContinuityIssue[];
  readonly provider: string;
  readonly model: string;
  readonly usage: ModelUsage;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Work / Story Bible 不存在用同一 404，不泄露作品是否存在。 */
function storyBibleNotFound(): AuthError {
  return new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
}

/** Chapter / Candidate 路由不存在统一 404，不泄露章节或候选是否存在。 */
function candidateNotFound(): AuthError {
  return new AuthError('CHAPTER_CANDIDATE_NOT_FOUND');
}

function normalizeWorkId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw storyBibleNotFound();
  }
  return value.toLowerCase();
}

function normalizeCandidateRouteId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw candidateNotFound();
  }
  return value.toLowerCase();
}

/**
 * 同快照的候选 Continuity 输入（C1-D-C / C1-D-D-B 共用）。
 *
 * 只在本包内部流转：`snapshot` 含 Story Memory 安全投影，`continuityInput`
 * 是本轮 Agent 请求体。持久化服务据此计算摘要，但不得把 `draft` /
 * `sourceRevisions` 原始 JSON 放进公开 DTO。
 */
export interface PreparedNovelContinuityCandidate {
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly chapterNo: number;
  /** 校验 / clamp 后的有效章节上限。 */
  readonly maxChapters: number;
  readonly snapshot: StoryMemorySnapshot;
  readonly continuityInput: NovelContinuityInput;
}

/**
 * 装配候选的 Continuity 输入（同一 RepeatableRead 事务）。
 *
 * 门禁顺序（全部在 Provider 之前）：
 * 1. Work 属于 author（否则 Story Bible 404）；
 * 2. Chapter 属于该 Work（否则 `CHAPTER_CANDIDATE_NOT_FOUND`）；
 * 3. Candidate 同时属于 Work + Chapter 且 `status='candidate'`；
 * 4. 同一事务内构建 Story Memory 快照（当前 Story Bible 版本 / 七类 refs）；
 * 5. 组装 `NovelContinuityInput`，候选正文只作为本次 `draft`。
 *
 * 调用方不得复制这几步校验；`reviewNovelChapterCandidateContinuity` 与
 * `persistNovelChapterCandidateContinuityReview` 都走这里。
 */
export async function prepareNovelChapterCandidateContinuityInput(
  db: PrismaClient,
  input: PrepareNovelContinuityCandidateInput,
): Promise<PreparedNovelContinuityCandidate> {
  const authorId = normalizeWorkId(input.authorId);
  const workId = normalizeWorkId(input.workId);
  const chapterId = normalizeCandidateRouteId(input.chapterId);
  const candidateId = normalizeCandidateRouteId(input.candidateId);
  // 只有 undefined 才算未提供；null / 非 number / 非法数值一律交给 Story
  // Memory 既有校验（VALIDATION_FAILED），不在服务层复制长度规则，也不
  // 把非法值 catch 成默认 50。
  const maxChapters =
    input.maxChapters === undefined ? DEFAULT_CONTINUITY_MAX_CHAPTERS : input.maxChapters;

  return db.$transaction(
    async (tx) => {
      const work = await tx.work.findFirst({
        where: { id: workId, authorId },
        select: { id: true },
      });
      if (work === null) {
        throw storyBibleNotFound();
      }

      const chapter = await tx.chapter.findFirst({
        where: { id: chapterId, workId },
        select: { id: true, chapterNo: true, title: true },
      });
      if (chapter === null) {
        throw candidateNotFound();
      }

      const candidate = await tx.chapterCandidate.findFirst({
        where: { id: candidateId, workId, chapterId, status: 'candidate' },
        select: { id: true, content: true },
      });
      if (candidate === null) {
        throw candidateNotFound();
      }

      // 同一事务内复用 Story Memory 快照，禁止另开事务读记忆。
      const snapshot = await buildStoryMemorySnapshotInTransaction(tx, {
        authorId,
        workId,
        maxChapters,
      });

      const continuityInput: NovelContinuityInput = {
        chapter: { id: chapter.id, chapterNo: chapter.chapterNo, title: chapter.title },
        draft: candidate.content,
        storyMemory: {
          storyBibleVersionNo: snapshot.storyBibleVersionNo,
          storyBibleNodes: snapshot.storyBibleNodes,
          finalizedChapters: snapshot.finalizedChapters,
          acceptedFacts: snapshot.acceptedFacts,
          truncated: snapshot.truncated,
        },
      };
      return {
        workId,
        chapterId,
        candidateId,
        chapterNo: chapter.chapterNo,
        // 快照校验通过后 maxChapters 必为安全正整数；这里记录实际生效值。
        maxChapters: Math.min(maxChapters, MAX_STORY_MEMORY_CHAPTERS),
        snapshot,
        continuityInput,
      };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

/**
 * 装配候选的 Continuity 输入并调用 Agent。
 *
 * Provider error、`AGENT_INPUT_INVALID`、`AGENT_OUTPUT_INVALID` 原样传播；
 * 不自动采纳 / 改写 / 重试 / 取消，也不写任何数据库行。
 */
export async function reviewNovelChapterCandidateContinuity(
  db: PrismaClient,
  input: ReviewNovelChapterCandidateContinuityInput,
): Promise<NovelChapterCandidateContinuityReview> {
  const prepared = await prepareNovelChapterCandidateContinuityInput(db, input);

  const result = await runNovelContinuity(
    new AgentRunner(input.provider),
    prepared.continuityInput,
    { temperature: 0 },
  );

  return {
    workId: prepared.workId,
    chapterId: prepared.chapterId,
    candidateId: prepared.candidateId,
    chapterNo: prepared.chapterNo,
    storyBibleId: prepared.snapshot.storyBibleId,
    storyBibleVersionNo: prepared.snapshot.storyBibleVersionNo,
    passed: result.output.passed,
    memoryTruncated: result.output.memoryTruncated,
    issues: result.output.issues,
    provider: result.provider,
    model: result.model,
    usage: result.usage,
  };
}
