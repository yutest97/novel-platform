/**
 * C1-D-D-D-R-C：读取某条 Continuity 问题最新的修订候选（作者视角，只读）。
 *
 * 边界：
 * - 只读：不调用 Provider、不写任何表、不处置 issue；
 * - 身份只来自服务端会话与路径：Work 必须属于 author，Chapter / candidate /
 *   issue 必须与同一 Work + Chapter + candidate 同链；
 * - 统一 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`：作者归属不同、链路不匹配
 *   或该 issue 还没有修订候选都不区分，避免探测；
 * - 畸形 UUID 统一 400 `VALIDATION_FAILED`（由 `normalizeUuid` 抛出）；
 * - 不检查 issue disposition：问题后来被处理，仍允许读取已有修订候选；
 * - 返回与 R-B 完全相同的 20 字段 DTO，`deduplicated` 固定为 `false`
 *   （读取不是幂等命中）。
 */

import { AuthError } from '@novel/auth';
import type { PrismaClient } from '@novel/db';
import { normalizeUuid } from '@novel/works';

import {
  NOVEL_CONTINUITY_REVISION_CANDIDATE_STATUS,
  type NovelContinuityRevisionCandidateRecord,
} from './continuity-revision-candidate-service.js';
import type { StoryMemorySnapshotSourceRevision } from './story-memory-snapshot.js';

export interface ReadLatestNovelContinuityRevisionCandidateInput {
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly sourceCandidateId: string;
  readonly issueId: string;
}

interface CandidateRow {
  readonly candidateId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly sourceCandidateId: string;
  readonly sourceRunId: string;
  readonly sourceIssueId: string;
  readonly sourceSnapshotDigest: string;
  readonly contentDigest: string;
  readonly content: string;
  readonly wordCount: number;
  readonly addressedIssueEvidence: string;
  readonly changeSummary: string;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
  readonly sourceRevisions: readonly StoryMemorySnapshotSourceRevision[];
  readonly provider: string;
  readonly model: string;
  readonly createdAt: string;
}

/** timestamptz → 规范 UTC ISO 字符串（与 R-B 服务一致）。 */
function iso(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

/** 统一 404：不区分"没有候选"与"不是你的"，避免探测。 */
function candidateNotFound(): AuthError {
  return new AuthError('CONTINUITY_REVISION_CANDIDATE_NOT_FOUND');
}

function toRecord(row: CandidateRow): NovelContinuityRevisionCandidateRecord {
  return {
    candidateId: row.candidateId,
    workId: row.workId,
    chapterId: row.chapterId,
    sourceCandidateId: row.sourceCandidateId,
    sourceRunId: row.sourceRunId,
    sourceIssueId: row.sourceIssueId,
    sourceSnapshotDigest: row.sourceSnapshotDigest,
    contentDigest: row.contentDigest,
    content: row.content,
    wordCount: row.wordCount,
    addressedIssueEvidence: row.addressedIssueEvidence,
    changeSummary: row.changeSummary,
    storyBibleId: row.storyBibleId,
    storyBibleVersionNo: row.storyBibleVersionNo,
    sourceRevisions: row.sourceRevisions,
    status: NOVEL_CONTINUITY_REVISION_CANDIDATE_STATUS,
    provider: row.provider,
    model: row.model,
    createdAt: row.createdAt,
    deduplicated: false,
  };
}

/**
 * 读取同 issue 下**最新一条**修订候选。
 *
 * 固定顺序（同一 `RepeatableRead` 事务，只读）：
 * 1. Work 属于 author；
 * 2. Chapter 属于该 Work；
 * 3. source candidate 同时属于该 Work / Chapter；
 * 4. issue 同时属于该 run 链的 Work / Chapter / candidate；
 * 5. `ORDER BY created_at DESC, id DESC LIMIT 1`；没有行 → 404。
 *
 * 不检查 disposition、不读 Provider 配置、不写任何表。
 */
export async function readLatestNovelContinuityRevisionCandidate(
  db: PrismaClient,
  input: ReadLatestNovelContinuityRevisionCandidateInput,
): Promise<NovelContinuityRevisionCandidateRecord> {
  const authorId = normalizeUuid(input.authorId, '作者 id');
  const workId = normalizeUuid(input.workId, '作品 id');
  const chapterId = normalizeUuid(input.chapterId, '章节 id');
  const sourceCandidateId = normalizeUuid(input.sourceCandidateId, '候选 id');
  const issueId = normalizeUuid(input.issueId, '问题 id');

  return db.$transaction(
    async (tx) => {
      const work = await tx.work.findFirst({
        where: { id: workId, authorId },
        select: { id: true },
      });
      if (work === null) {
        throw candidateNotFound();
      }

      const chapter = await tx.chapter.findFirst({
        where: { id: chapterId, workId },
        select: { id: true },
      });
      if (chapter === null) {
        throw candidateNotFound();
      }

      const candidate = await tx.chapterCandidate.findFirst({
        where: { id: sourceCandidateId, chapterId, workId },
        select: { id: true },
      });
      if (candidate === null) {
        throw candidateNotFound();
      }

      const issues = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT i."id"
           FROM "novel_continuity_review_issues" i
          WHERE i."id" = $1::uuid
            AND i."candidate_id" = $2::uuid
            AND i."chapter_id" = $3::uuid
            AND i."work_id" = $4::uuid`,
        issueId,
        sourceCandidateId,
        chapterId,
        workId,
      );
      if (issues.length === 0) {
        throw candidateNotFound();
      }

      const rows = await tx.$queryRawUnsafe<CandidateRow[]>(
        `SELECT "id" AS "candidateId",
                "work_id" AS "workId",
                "chapter_id" AS "chapterId",
                "source_candidate_id" AS "sourceCandidateId",
                "source_run_id" AS "sourceRunId",
                "source_issue_id" AS "sourceIssueId",
                "source_snapshot_digest" AS "sourceSnapshotDigest",
                "content_digest" AS "contentDigest",
                "content",
                "word_count" AS "wordCount",
                "addressed_issue_evidence" AS "addressedIssueEvidence",
                "change_summary" AS "changeSummary",
                "source_story_bible_id" AS "storyBibleId",
                "source_story_bible_version_no" AS "storyBibleVersionNo",
                "source_revisions" AS "sourceRevisions",
                "provider", "model",
                ${iso('"created_at"')} AS "createdAt"
           FROM "novel_continuity_revision_candidates"
          WHERE "source_issue_id" = $1::uuid
            AND "source_candidate_id" = $2::uuid
            AND "chapter_id" = $3::uuid
            AND "work_id" = $4::uuid
          ORDER BY "created_at" DESC, "id" DESC
          LIMIT 1`,
        issueId,
        sourceCandidateId,
        chapterId,
        workId,
      );

      const row = rows[0];
      if (row === undefined) {
        throw candidateNotFound();
      }
      return toRecord(row);
    },
    { isolationLevel: 'RepeatableRead' },
  );
}
