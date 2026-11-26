/**
 * C1-D-D-D-R-A：Continuity 修订草稿的只读 prepare 与生成核心。
 *
 * 边界（本卡）：
 * - 只针对**当前候选最新一次 `succeeded + passed=false` 审阅中的单条
 *   `disposition=null` issue**，生成一份**内存中的完整章节修订草稿 preview**；
 * - 不落库：不新建 `chapter_candidates` / `chapter_versions`，不改原候选、
 *   章节状态、正式版本、Story Bible / Entity / WorkSetting；
 * - 不建 task、不写 `llm_call_logs` / audit / `task_contexts`，不接 API / client /
 *   UI / Worker / Coordinator / Runtime / ToolWorkflow；
 * - 所有门禁与 Story Memory 快照在同一个 `RepeatableRead` 事务内完成；
 *   模型调用在该事务**之后**，Provider 恰好调用一次；
 * - 返回值只供后续 commit 卡使用，不进入 URL / storage / 日志或审计。
 */

import { AuthError } from '@novel/auth';
import type { PrismaClient } from '@novel/db';
import { normalizeUuid } from '@novel/works';

import { AgentRunner } from '../agent.js';
import { countWords } from '../chapter/agents.js';
import { asScenes, asStringArray } from '../chapter/persistence.js';
import { isChapterOpenForGeneration } from '../chapter/types.js';
import type { ModelProvider, ModelUsage } from '../model-types.js';
import type {
  NovelContinuityCategory,
  NovelContinuityIssue,
  NovelContinuitySeverity,
} from './continuity-agent.js';
import {
  runNovelContinuityRevision,
  type NovelContinuityRevisionContract,
  type NovelContinuityRevisionInput,
} from './continuity-revision-agent.js';
import { DEFAULT_CONTINUITY_MAX_CHAPTERS } from './continuity-service.js';
import {
  buildStoryMemorySnapshotInTransaction,
  type StoryMemorySnapshot,
  type StoryMemorySnapshotSourceRevision,
} from './story-memory-snapshot.js';

/** 修订 prepare / 生成输入（身份只来自服务端会话与路径）。 */
export interface PrepareNovelContinuityRevisionDraftInput {
  /** 只能来自会话；管理员不是作者，跨作者统一 404。 */
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly sourceCandidateId: string;
  readonly runId: string;
  readonly issueId: string;
  /**
   * 缺省 50；只有 `undefined` 表示未提供。显式 `null`、非 number、非安全正
   * 整数一律交给快照服务抛 `VALIDATION_FAILED`，超过 100 由快照服务 clamp。
   */
  readonly maxChapters?: number;
}

export interface GenerateNovelContinuityRevisionDraftInput extends PrepareNovelContinuityRevisionDraftInput {
  readonly provider: ModelProvider;
}

/** 修订草稿 preview（只供后续 commit 卡使用；不含 prompt / 原始响应 / 租约）。 */
export interface NovelContinuityRevisionDraft {
  readonly workId: string;
  readonly chapterId: string;
  readonly sourceCandidateId: string;
  readonly sourceRunId: string;
  readonly sourceIssueId: string;
  readonly chapterNo: number;
  readonly sourceWordCount: number;
  readonly revisedContent: string;
  readonly revisedWordCount: number;
  readonly addressedIssueEvidence: string;
  readonly changeSummary: string;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
  /** 只复制 Story Memory 的七类安全引用。 */
  readonly sourceRevisions: readonly StoryMemorySnapshotSourceRevision[];
  readonly memoryTruncated: boolean;
  readonly provider: string;
  readonly model: string;
  readonly usage: ModelUsage;
}

/** 同一 RepeatableRead 快照内装配出的修订输入（包内流转，不对外暴露正文全文）。 */
export interface PreparedNovelContinuityRevisionDraft {
  readonly workId: string;
  readonly chapterId: string;
  readonly sourceCandidateId: string;
  readonly sourceRunId: string;
  readonly sourceIssueId: string;
  readonly chapterNo: number;
  readonly sourceWordCount: number;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
  readonly sourceRevisions: readonly StoryMemorySnapshotSourceRevision[];
  readonly memoryTruncated: boolean;
  readonly snapshot: StoryMemorySnapshot;
  readonly revisionInput: NovelContinuityRevisionInput;
}

/** 问题不存在 / 不属于同一链 / 不是最新失败结论 run：统一 404，不泄露存在性。 */
function issueNotFound(): AuthError {
  return new AuthError('CONTINUITY_ISSUE_NOT_FOUND');
}

/** 问题已被作者处置（handled / ignored）：本卡唯一新增的稳定错误码。 */
function issueNotOpen(): AuthError {
  return new AuthError('CONTINUITY_REVISION_ISSUE_NOT_OPEN');
}

interface NormalizedInput {
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly sourceCandidateId: string;
  readonly runId: string;
  readonly issueId: string;
  readonly maxChapters: number;
}

interface RunRow {
  readonly id: string;
}

interface IssueRow {
  readonly severity: string;
  readonly category: string;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly relatedFactIds: string[];
  readonly relatedNodeKeys: string[];
  readonly relatedChapterNos: number[];
}

/** 缺失 / 畸形 UUID 一律 `VALIDATION_FAILED`（不是 404）。 */
function normalizeInput(input: PrepareNovelContinuityRevisionDraftInput): NormalizedInput {
  const authorId = normalizeUuid(input.authorId, '作者 id');
  const workId = normalizeUuid(input.workId, '作品 id');
  const chapterId = normalizeUuid(input.chapterId, '章节 id');
  const sourceCandidateId = normalizeUuid(input.sourceCandidateId, '候选 id');
  const runId = normalizeUuid(input.runId, '审阅运行 id');
  const issueId = normalizeUuid(input.issueId, '问题 id');
  // 只有 undefined 才算未提供；其它非法值交给 Story Memory 既有校验。
  const maxChapters =
    input.maxChapters === undefined ? DEFAULT_CONTINUITY_MAX_CHAPTERS : input.maxChapters;
  return { authorId, workId, chapterId, sourceCandidateId, runId, issueId, maxChapters };
}

function toIssue(row: IssueRow): NovelContinuityIssue {
  return {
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
 * 装配修订输入（同一 RepeatableRead 事务，只读）。
 *
 * 门禁顺序（全部在 Provider 之前）：
 * 1. Work 属于 author；
 * 2. Chapter 属于该 Work 且仍允许生成候选；
 * 3. source candidate 同时属于 Work / Chapter，`status='candidate'`；
 * 4. 原冻结合同属于 source candidate 的同一 task / chapter / work；
 * 5. 读取该候选**最新一次** continuity run，必须 `succeeded + passed=false`，
 *    且 `runId` 命中这条最新 run；
 * 6. `issueId` 属于该 run，且没有 disposition（否则 409）；
 * 7. 同一事务内构建 Story Memory 快照；
 * 8. issue 三类引用仍命中该快照。
 */
export async function prepareNovelContinuityRevisionDraft(
  db: PrismaClient,
  input: PrepareNovelContinuityRevisionDraftInput,
): Promise<PreparedNovelContinuityRevisionDraft> {
  const normalized = normalizeInput(input);

  return db.$transaction(
    async (tx) => {
      const work = await tx.work.findFirst({
        where: { id: normalized.workId, authorId: normalized.authorId },
        select: { id: true },
      });
      if (work === null) {
        throw issueNotFound();
      }

      const chapter = await tx.chapter.findFirst({
        where: { id: normalized.chapterId, workId: normalized.workId },
        select: { id: true, chapterNo: true, title: true, status: true },
      });
      if (chapter === null || !isChapterOpenForGeneration(chapter.status)) {
        throw issueNotFound();
      }

      const candidate = await tx.chapterCandidate.findFirst({
        where: {
          id: normalized.sourceCandidateId,
          workId: normalized.workId,
          chapterId: normalized.chapterId,
          status: 'candidate',
        },
        select: {
          id: true,
          content: true,
          contractId: true,
          generationTaskId: true,
        },
      });
      if (candidate === null) {
        throw issueNotFound();
      }

      const contractRow = await tx.chapterContract.findFirst({
        where: {
          id: candidate.contractId,
          workId: normalized.workId,
          chapterId: normalized.chapterId,
          generationTaskId: candidate.generationTaskId,
        },
        select: {
          goal: true,
          mustInclude: true,
          mustNotInclude: true,
          sceneBeats: true,
          targetWords: true,
        },
      });
      if (contractRow === null) {
        throw issueNotFound();
      }
      const beats =
        typeof contractRow.sceneBeats === 'object' && contractRow.sceneBeats !== null
          ? (contractRow.sceneBeats as Record<string, unknown>)
          : {};
      const contract: NovelContinuityRevisionContract = {
        goal: contractRow.goal,
        mustInclude: asStringArray(contractRow.mustInclude),
        mustNotInclude: asStringArray(contractRow.mustNotInclude),
        characters: asStringArray(beats['characters']),
        scenes: asScenes(beats['scenes']),
        targetWords: contractRow.targetWords,
      };

      // 最新一次 run 必须成功且有问题；`runId` 必须命中这条最新 run。
      const runRows = await tx.$queryRawUnsafe<RunRow[]>(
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
        normalized.runId,
        normalized.sourceCandidateId,
        normalized.chapterId,
        normalized.workId,
      );
      if (runRows.length === 0) {
        throw issueNotFound();
      }

      const issueRows = await tx.$queryRawUnsafe<IssueRow[]>(
        `SELECT i."severity", i."category", i."evidence", i."explanation", i."suggestion",
                i."related_fact_ids" AS "relatedFactIds",
                i."related_node_keys" AS "relatedNodeKeys",
                i."related_chapter_nos" AS "relatedChapterNos"
           FROM "novel_continuity_review_issues" i
          WHERE i."id" = $1::uuid
            AND i."run_id" = $2::uuid
            AND i."candidate_id" = $3::uuid
            AND i."chapter_id" = $4::uuid
            AND i."work_id" = $5::uuid`,
        normalized.issueId,
        normalized.runId,
        normalized.sourceCandidateId,
        normalized.chapterId,
        normalized.workId,
      );
      const issueRow = issueRows[0];
      if (issueRow === undefined) {
        throw issueNotFound();
      }

      // 只有「未处置」的 issue 才能生成修订草稿；已 handled / ignored 稳定 409。
      const dispositionRows = await tx.$queryRawUnsafe<Array<{ issueId: string }>>(
        `SELECT "issue_id" AS "issueId"
           FROM "novel_continuity_issue_dispositions"
          WHERE "issue_id" = $1::uuid`,
        normalized.issueId,
      );
      if (dispositionRows.length > 0) {
        throw issueNotOpen();
      }

      // 同一事务内复用 Story Memory 快照，禁止另开事务读记忆。
      const snapshot = await buildStoryMemorySnapshotInTransaction(tx, {
        authorId: normalized.authorId,
        workId: normalized.workId,
        maxChapters: normalized.maxChapters,
      });

      // issue 引用必须仍命中本次快照，否则说明问题已经与当前记忆脱节。
      const factIds = new Set(snapshot.acceptedFacts.map((fact) => fact.candidateId));
      const nodeKeys = new Set(snapshot.storyBibleNodes.map((node) => node.nodeKey));
      const chapterNos = new Set(snapshot.finalizedChapters.map((item) => item.chapterNo));
      if (
        issueRow.relatedFactIds.some((factId) => !factIds.has(factId)) ||
        issueRow.relatedNodeKeys.some((nodeKey) => !nodeKeys.has(nodeKey)) ||
        issueRow.relatedChapterNos.some((chapterNo) => !chapterNos.has(chapterNo))
      ) {
        throw issueNotFound();
      }

      const revisionInput: NovelContinuityRevisionInput = {
        chapter: { chapterNo: chapter.chapterNo, title: chapter.title },
        draft: candidate.content,
        issue: toIssue(issueRow),
        contract,
        storyMemory: {
          storyBibleVersionNo: snapshot.storyBibleVersionNo,
          storyBibleNodes: snapshot.storyBibleNodes,
          finalizedChapters: snapshot.finalizedChapters,
          acceptedFacts: snapshot.acceptedFacts,
          truncated: snapshot.truncated,
        },
      };

      return {
        workId: normalized.workId,
        chapterId: normalized.chapterId,
        sourceCandidateId: normalized.sourceCandidateId,
        sourceRunId: normalized.runId,
        sourceIssueId: normalized.issueId,
        chapterNo: chapter.chapterNo,
        sourceWordCount: countWords(candidate.content),
        storyBibleId: snapshot.storyBibleId,
        storyBibleVersionNo: snapshot.storyBibleVersionNo,
        sourceRevisions: snapshot.sourceRevisions,
        memoryTruncated: snapshot.truncated,
        snapshot,
        revisionInput,
      };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

/**
 * 生成 Continuity 修订草稿 preview。
 *
 * 固定顺序：只读 prepare 事务 → 事务外调用修订 Agent（`temperature: 0`）。
 * Provider / Agent 错误原样传播；任何阶段失败都不写业务表。
 */
export async function generateNovelContinuityRevisionDraft(
  db: PrismaClient,
  input: GenerateNovelContinuityRevisionDraftInput,
): Promise<NovelContinuityRevisionDraft> {
  const prepared = await prepareNovelContinuityRevisionDraft(db, {
    authorId: input.authorId,
    workId: input.workId,
    chapterId: input.chapterId,
    sourceCandidateId: input.sourceCandidateId,
    runId: input.runId,
    issueId: input.issueId,
    ...(input.maxChapters === undefined ? {} : { maxChapters: input.maxChapters }),
  });

  const result = await runNovelContinuityRevision(
    new AgentRunner(input.provider),
    prepared.revisionInput,
    { temperature: 0 },
  );

  return {
    workId: prepared.workId,
    chapterId: prepared.chapterId,
    sourceCandidateId: prepared.sourceCandidateId,
    sourceRunId: prepared.sourceRunId,
    sourceIssueId: prepared.sourceIssueId,
    chapterNo: prepared.chapterNo,
    sourceWordCount: prepared.sourceWordCount,
    revisedContent: result.output.revisedContent,
    // 服务端重新统计，不信任模型自报。
    revisedWordCount: countWords(result.output.revisedContent),
    addressedIssueEvidence: result.output.addressedIssueEvidence,
    changeSummary: result.output.changeSummary,
    storyBibleId: prepared.storyBibleId,
    storyBibleVersionNo: prepared.storyBibleVersionNo,
    sourceRevisions: prepared.sourceRevisions,
    memoryTruncated: prepared.memoryTruncated,
    provider: result.provider,
    model: result.model,
    usage: result.usage,
  };
}
