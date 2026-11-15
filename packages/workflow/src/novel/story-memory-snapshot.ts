/**
 * C1-D-A：Work 级 Story Memory 只读快照。
 *
 * 定位：
 * - 给后续 Continuity / Reviewer / Librarian 提供**统一事实源**；
 * - 只读：不开 Agent、不写 Story Bible / Entity / WorkSetting，也不写
 *   task_contexts / audit / 任何数据库行；
 * - 所有读取在**同一个 RepeatableRead 事务**内完成，避免 header 与
 *   summaries / facts 落在不同快照；
 * - 只暴露稳定白名单 DTO：不含 prompt、模型原始响应、Key / Cookie、
 *   正文全文或租约。
 */

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';

import { STORY_BIBLE_NODE_TYPES, type StoryBibleNodeType } from './story-bible-service.js';

/** 调用方传入的 chapter 上限；超过时服务端压到这里。 */
export const MAX_STORY_MEMORY_CHAPTERS = 100;

/** 快照内 accepted facts 的硬上限；超过时显式 `truncated=true`。 */
export const MAX_STORY_MEMORY_FACTS = 500;

/** 七类 Story Bible 来源的稳定顺序（与投影 / Composer 一致）。 */
export const STORY_MEMORY_SOURCE_KEYS = [
  'concept',
  'world',
  'characters',
  'plot',
  'master_outline',
  'volume_outline',
  'chapter_outline',
] as const;

export type StoryMemorySourceKey = (typeof STORY_MEMORY_SOURCE_KEYS)[number];

export interface BuildStoryMemorySnapshotInput {
  /** 只能来自会话；管理员不是作者，跨作者统一 404。 */
  readonly authorId: string;
  readonly workId: string;
  /** 安全正整数；超过 `MAX_STORY_MEMORY_CHAPTERS` 时按上限截断。 */
  readonly maxChapters: number;
}

/** Story Bible 节点（白名单字段，按 nodeType / ordinal / nodeKey 稳定排序）。 */
export interface StoryMemorySnapshotNode {
  readonly nodeType: StoryBibleNodeType;
  readonly nodeKey: string;
  readonly parentKey: string | null;
  readonly ordinal: number;
  readonly title: string;
  readonly body: string;
  readonly metadata: Record<string, unknown>;
}

/** 七类 approved source revision 引用。 */
export interface StoryMemorySnapshotSourceRevision {
  readonly artifactType: StoryMemorySourceKey;
  readonly artifactId: string;
  readonly revisionNo: number;
}

/** 已定稿章节 + 该章**当前最新正式版本**的摘要。 */
export interface StoryMemorySnapshotChapter {
  readonly chapterId: string;
  readonly chapterNo: number;
  readonly title: string;
  readonly versionId: string;
  readonly versionNo: number;
  readonly summaryId: string;
  readonly summary: string;
  readonly summaryCreatedAt: string;
}

/** 已采纳事实（只暴露现有安全结构化字段）。 */
export interface StoryMemorySnapshotFact {
  readonly candidateId: string;
  readonly chapterId: string;
  readonly chapterNo: number;
  readonly factType: string;
  readonly summary: string;
  readonly reason: string;
  readonly subjectId: string | null;
  readonly objectId: string | null;
  readonly name: string | null;
  readonly threadStatus: string | null;
  readonly sourceVersionId: string;
  readonly sourceVersionNo: number;
  readonly createdAt: string;
}

/** Work 级 Story Memory 快照（八个白名单字段）。 */
export interface StoryMemorySnapshot {
  readonly workId: string;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
  readonly storyBibleNodes: readonly StoryMemorySnapshotNode[];
  readonly sourceRevisions: readonly StoryMemorySnapshotSourceRevision[];
  readonly finalizedChapters: readonly StoryMemorySnapshotChapter[];
  readonly acceptedFacts: readonly StoryMemorySnapshotFact[];
  readonly truncated: boolean;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Work / Story Bible 不存在用同一 404，不泄露作品是否存在。 */
function storyBibleNotFound(): AuthError {
  return new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
}

/** Story Bible 版本 / 来源链损坏。 */
function dependencyInvalid(): AuthError {
  return new AuthError('NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');
}

function normalizeSnapshotId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw storyBibleNotFound();
  }
  return value.toLowerCase();
}

/**
 * `maxChapters` 必须是安全正整数；超上限不是错误，按上限截断并在
 * `truncated` 里如实反映实际是否丢了数据。
 */
function normalizeMaxChapters(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new AuthError('VALIDATION_FAILED', 'maxChapters 必须是正整数');
  }
  return Math.min(value, MAX_STORY_MEMORY_CHAPTERS);
}

/**
 * 构建 Work 级 Story Memory 只读快照。
 *
 * 门槛与读取全部在同一 RepeatableRead 事务内：
 * 1. Work 属于 author；
 * 2. Story Bible header 属于该 Work / author，`currentVersion` 是最大版本；
 * 3. 七类 source refs 仍指向同一 run / author 的 approved 当前 revision；
 * 4. 节点按 nodeType / ordinal / nodeKey 稳定排序；
 * 5. finalized 章节只取「已定稿 + 当前最新正式版本有摘要」；
 * 6. accepted facts 只取本人 / 本 Work / 已定稿章节 / 当前最新正式版本。
 */
export async function buildStoryMemorySnapshot(
  db: PrismaClient,
  input: BuildStoryMemorySnapshotInput,
): Promise<StoryMemorySnapshot> {
  const workId = normalizeSnapshotId(input.workId);
  const authorId = normalizeSnapshotId(input.authorId);
  const maxChapters = normalizeMaxChapters(input.maxChapters);

  return db.$transaction(
    async (tx) => {
      const work = await tx.work.findFirst({
        where: { id: workId, authorId },
        select: { id: true },
      });
      if (work === null) {
        throw storyBibleNotFound();
      }

      const header = await tx.storyBible.findUnique({
        where: { workId },
        select: {
          id: true,
          authorId: true,
          workId: true,
          bindingId: true,
          currentVersion: true,
        },
      });
      if (header === null || header.authorId !== authorId || header.workId !== workId) {
        throw storyBibleNotFound();
      }

      const version = await tx.storyBibleVersion.findUnique({
        where: {
          storyBibleId_versionNo: {
            storyBibleId: header.id,
            versionNo: header.currentVersion,
          },
        },
        select: {
          versionNo: true,
          conceptArtifactId: true,
          conceptRevisionNo: true,
          worldArtifactId: true,
          worldRevisionNo: true,
          charactersArtifactId: true,
          charactersRevisionNo: true,
          plotArtifactId: true,
          plotRevisionNo: true,
          masterOutlineArtifactId: true,
          masterOutlineRevisionNo: true,
          volumeOutlineArtifactId: true,
          volumeOutlineRevisionNo: true,
          chapterOutlineArtifactId: true,
          chapterOutlineRevisionNo: true,
        },
      });
      if (version === null) {
        throw dependencyInvalid();
      }

      // current_version 必须是该 Story Bible 的最新版本；不回退旧版本。
      const latest = await tx.storyBibleVersion.aggregate({
        where: { storyBibleId: header.id },
        _max: { versionNo: true },
      });
      if (latest._max.versionNo === null || latest._max.versionNo !== header.currentVersion) {
        throw dependencyInvalid();
      }

      const binding = await tx.novelRunWorkBinding.findUnique({
        where: { id: header.bindingId },
        select: { id: true, runId: true, authorId: true, workId: true },
      });
      if (binding === null || binding.authorId !== authorId || binding.workId !== workId) {
        throw dependencyInvalid();
      }

      const sourceRevisions = await loadSourceRevisions(tx, {
        authorId,
        runId: binding.runId,
        version,
      });

      const nodeRows = await tx.storyBibleNode.findMany({
        where: { storyBibleId: header.id, versionNo: header.currentVersion },
        select: {
          nodeType: true,
          nodeKey: true,
          parentKey: true,
          ordinal: true,
          title: true,
          body: true,
          metadata: true,
        },
        orderBy: [{ nodeType: 'asc' }, { ordinal: 'asc' }, { nodeKey: 'asc' }],
      });
      if (nodeRows.length === 0) {
        throw dependencyInvalid();
      }

      // 摘要与 facts 是两个独立子集，共用 eligible finalized 的前若干章。
      const eligibleTotal = await countEligibleChapters(tx, { workId });
      const chapterRows = await loadFinalizedChapters(tx, { workId, maxChapters });
      const chapters: StoryMemorySnapshotChapter[] = chapterRows.map((row) => ({
        chapterId: row.chapter_id,
        chapterNo: row.chapter_no,
        title: row.title,
        versionId: row.version_id,
        versionNo: row.version_no,
        summaryId: row.summary_id,
        summary: row.summary,
        summaryCreatedAt: row.summary_created_at.toISOString(),
      }));

      const factRows = await loadAcceptedFacts(tx, { workId, maxChapters });
      const factTotal = factRows.length === 0 ? 0 : Number(factRows[0]?.total ?? 0n);
      const acceptedFacts: StoryMemorySnapshotFact[] = factRows.map((row) => {
        const payload = (row.payload ?? {}) as Record<string, unknown>;
        return {
          candidateId: row.candidate_id,
          chapterId: row.chapter_id,
          chapterNo: row.chapter_no,
          factType: row.fact_type,
          summary: asString(payload['summary']),
          reason: asString(payload['reason']),
          subjectId: asNullableString(payload['subjectId']),
          objectId: asNullableString(payload['objectId']),
          name: asNullableString(payload['name']),
          threadStatus: asNullableString(payload['threadStatus']),
          sourceVersionId: row.source_version_id,
          sourceVersionNo: row.version_no,
          createdAt: row.created_at.toISOString(),
        };
      });

      return {
        workId,
        storyBibleId: header.id,
        storyBibleVersionNo: header.currentVersion,
        storyBibleNodes: nodeRows.map((row) => ({
          nodeType: toNodeType(row.nodeType),
          nodeKey: row.nodeKey,
          parentKey: row.parentKey,
          ordinal: row.ordinal,
          title: row.title,
          body: row.body,
          metadata: toMetadata(row.metadata),
        })),
        sourceRevisions,
        finalizedChapters: chapters,
        acceptedFacts,
        truncated:
          eligibleTotal > Math.min(eligibleTotal, maxChapters) || factTotal > acceptedFacts.length,
      };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

interface VersionSourceRow {
  readonly conceptArtifactId: string;
  readonly conceptRevisionNo: number;
  readonly worldArtifactId: string;
  readonly worldRevisionNo: number;
  readonly charactersArtifactId: string;
  readonly charactersRevisionNo: number;
  readonly plotArtifactId: string;
  readonly plotRevisionNo: number;
  readonly masterOutlineArtifactId: string;
  readonly masterOutlineRevisionNo: number;
  readonly volumeOutlineArtifactId: string;
  readonly volumeOutlineRevisionNo: number;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
}

/** 七类 source refs → 稳定顺序的引用数组；任一损坏即 dependency invalid。 */
async function loadSourceRevisions(
  tx: Prisma.TransactionClient,
  params: { readonly authorId: string; readonly runId: string; readonly version: VersionSourceRow },
): Promise<StoryMemorySnapshotSourceRevision[]> {
  const { authorId, runId, version } = params;
  const refs: Record<StoryMemorySourceKey, { artifactId: string; revisionNo: number }> = {
    concept: { artifactId: version.conceptArtifactId, revisionNo: version.conceptRevisionNo },
    world: { artifactId: version.worldArtifactId, revisionNo: version.worldRevisionNo },
    characters: {
      artifactId: version.charactersArtifactId,
      revisionNo: version.charactersRevisionNo,
    },
    plot: { artifactId: version.plotArtifactId, revisionNo: version.plotRevisionNo },
    master_outline: {
      artifactId: version.masterOutlineArtifactId,
      revisionNo: version.masterOutlineRevisionNo,
    },
    volume_outline: {
      artifactId: version.volumeOutlineArtifactId,
      revisionNo: version.volumeOutlineRevisionNo,
    },
    chapter_outline: {
      artifactId: version.chapterOutlineArtifactId,
      revisionNo: version.chapterOutlineRevisionNo,
    },
  };

  const artifacts = await tx.novelArtifact.findMany({
    where: { id: { in: STORY_MEMORY_SOURCE_KEYS.map((key) => refs[key].artifactId) } },
    select: {
      id: true,
      runId: true,
      authorId: true,
      artifactType: true,
      status: true,
      currentRevision: true,
    },
  });
  const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]));

  return STORY_MEMORY_SOURCE_KEYS.map((key) => {
    const ref = refs[key];
    const artifact = byId.get(ref.artifactId);
    if (
      artifact === undefined ||
      artifact.runId !== runId ||
      artifact.authorId !== authorId ||
      artifact.artifactType !== key ||
      artifact.status !== 'approved' ||
      artifact.currentRevision !== ref.revisionNo
    ) {
      throw dependencyInvalid();
    }
    return { artifactType: key, artifactId: ref.artifactId, revisionNo: ref.revisionNo };
  });
}

interface FinalizedChapterRow {
  readonly chapter_id: string;
  readonly chapter_no: number;
  readonly title: string;
  readonly version_id: string;
  readonly version_no: number;
  readonly summary_id: string;
  readonly summary: string;
  readonly summary_created_at: Date;
}

/**
 * eligible finalized 章节总数（**不要求摘要存在**）。
 *
 * 这是章节选择与截断的唯一顺序来源；摘要与 facts 都基于同一 eligible 集合
 * 的前 `maxChapters` 章，避免 facts 因为该章暂无摘要而被静默丢弃。
 */
async function countEligibleChapters(
  tx: Prisma.TransactionClient,
  params: { readonly workId: string },
): Promise<number> {
  const rows = await tx.$queryRaw<{ total: bigint }[]>`
    SELECT COUNT(*) AS "total"
      FROM "chapters" c
     WHERE c."work_id" = ${params.workId}::uuid
       AND c."status" = 'finalized'
  `;
  return Number(rows[0]?.total ?? 0n);
}

/**
 * 已定稿章节 + 当前最新正式版本摘要（同一 SQL、同一快照）。
 *
 * - 候选章节来自 eligible 集合的前 `maxChapters` 章（**不要求摘要**）；
 * - INNER JOIN 摘要：当前版本没有摘要时该章不出现在 `finalizedChapters`，
 *   旧版本摘要也不会顶替；但该章的 accepted facts 仍可出现在快照里；
 * - 排序 `chapterNo asc, chapterId asc`，截断顺序稳定。
 */
async function loadFinalizedChapters(
  tx: Prisma.TransactionClient,
  params: { readonly workId: string; readonly maxChapters: number },
): Promise<FinalizedChapterRow[]> {
  return tx.$queryRaw<FinalizedChapterRow[]>`
    WITH "eligible" AS (
      SELECT c."id" AS "id", c."chapter_no" AS "chapter_no"
        FROM "chapters" c
       WHERE c."work_id" = ${params.workId}::uuid
         AND c."status" = 'finalized'
       ORDER BY c."chapter_no" ASC, c."id" ASC
       LIMIT ${params.maxChapters}
    )
    SELECT
      c."id" AS "chapter_id",
      e."chapter_no" AS "chapter_no",
      c."title" AS "title",
      v."id" AS "version_id",
      v."version_no" AS "version_no",
      s."id" AS "summary_id",
      s."summary" AS "summary",
      s."created_at" AS "summary_created_at"
    FROM "eligible" e
    JOIN "chapters" c
      ON c."id" = e."id"
     AND c."work_id" = ${params.workId}::uuid
    JOIN "chapter_versions" v
      ON v."chapter_id" = c."id"
     AND v."work_id" = c."work_id"
    JOIN "chapter_summaries" s
      ON s."source_version_id" = v."id"
     AND s."chapter_id" = c."id"
     AND s."work_id" = c."work_id"
    WHERE v."version_no" = (
        SELECT max(v2."version_no")
          FROM "chapter_versions" v2
         WHERE v2."chapter_id" = c."id"
           AND v2."work_id" = c."work_id"
      )
    ORDER BY e."chapter_no" ASC, c."id" ASC
  `;
}

interface AcceptedFactRow {
  readonly candidate_id: string;
  readonly chapter_id: string;
  readonly chapter_no: number;
  readonly fact_type: string;
  readonly payload: unknown;
  readonly created_at: Date;
  readonly source_version_id: string;
  readonly version_no: number;
  readonly total: bigint;
}

/**
 * 已采纳事实（同一 SQL、同一快照）。
 *
 * 过滤链：
 * - decision = accepted（rejected / undecided 不进）；
 * - 决定与候选的 source version 一致；
 * - fact 来源版本 = 该章当前最新正式版本（stale 不进）；
 * - 章节属于 eligible finalized 集合的前 `maxChapters` 章（**不要求摘要**，
 *   被截断掉的章节不会泄漏 fact）；
 * - run 成功且属于同一 Work / 章节。
 */
async function loadAcceptedFacts(
  tx: Prisma.TransactionClient,
  params: { readonly workId: string; readonly maxChapters: number },
): Promise<AcceptedFactRow[]> {
  return tx.$queryRaw<AcceptedFactRow[]>`
    WITH "eligible" AS (
      SELECT c."id" AS "id", c."chapter_no" AS "chapter_no"
        FROM "chapters" c
       WHERE c."work_id" = ${params.workId}::uuid
         AND c."status" = 'finalized'
       ORDER BY c."chapter_no" ASC, c."id" ASC
       LIMIT ${params.maxChapters}
    )
    SELECT
      cand."id" AS "candidate_id",
      cand."chapter_id" AS "chapter_id",
      i."chapter_no" AS "chapter_no",
      cand."fact_type" AS "fact_type",
      cand."payload" AS "payload",
      cand."created_at" AS "created_at",
      cand."source_version_id" AS "source_version_id",
      v."version_no" AS "version_no",
      COUNT(*) OVER() AS "total"
    FROM "eligible" i
    JOIN "chapter_fact_candidates" cand
      ON cand."chapter_id" = i."id"
     AND cand."work_id" = ${params.workId}::uuid
    JOIN "chapter_fact_runs" r
      ON r."id" = cand."run_id"
     AND r."status" = 'succeeded'
     AND r."work_id" = cand."work_id"
     AND r."chapter_id" = cand."chapter_id"
    JOIN "chapter_fact_decisions" d
      ON d."candidate_id" = cand."id"
     AND d."work_id" = cand."work_id"
     AND d."chapter_id" = cand."chapter_id"
     AND d."source_version_id" = cand."source_version_id"
     AND d."decision" = 'accepted'
    JOIN "chapter_versions" v
      ON v."id" = cand."source_version_id"
     AND v."chapter_id" = cand."chapter_id"
     AND v."work_id" = cand."work_id"
    WHERE v."version_no" = (
        SELECT max(v2."version_no")
          FROM "chapter_versions" v2
         WHERE v2."chapter_id" = cand."chapter_id"
           AND v2."work_id" = cand."work_id"
      )
    ORDER BY i."chapter_no" ASC, cand."created_at" ASC, cand."id" ASC
    LIMIT ${MAX_STORY_MEMORY_FACTS}
  `;
}

function toNodeType(value: string): StoryBibleNodeType {
  if (!(STORY_BIBLE_NODE_TYPES as readonly string[]).includes(value)) {
    throw dependencyInvalid();
  }
  return value as StoryBibleNodeType;
}

function toMetadata(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
