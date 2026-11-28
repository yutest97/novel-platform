/**
 * C1-D-D-D-R-E-A：把作者已保存的 Continuity 修订候选提交为新的正式章节版本。
 *
 * 边界：
 * - 只追加新的 `chapter_versions`（正文从修订候选**逐字复制**）；
 * - 原来源章节候选只允许一次 `candidate → adopted`，防止之后又被独立采纳；
 * - 章节进入 `in_review`，不进入 finalized；
 * - 不重新检查 issue disposition：候选已按 R-B 的未处置快照生成，作者之后把
 *   issue 标为 handled / ignored 不应让已保存候选永久无法提交；
 * - 不写 summary / facts，不写 Story Bible / Entity / WorkSetting，不创建 task；
 * - 不接 HTTP / client / UI / Worker / Coordinator / Runtime / ToolWorkflow。
 *
 * 事务边界（全部在**同一个** `runWorkWrite` 事务里）：
 * 1. 作品级 advisory lock；
 * 2. `requireOwnedWork`（他人作品按 404 处理，不泄露存在性）；
 * 3. `FOR UPDATE` 锁章节行；
 * 4. `FOR UPDATE` 锁修订候选行（如提供 expected source candidate / run / issue，
 *    在同一查询内精确匹配，错链 404）；
 * 5. 幂等分支：同修订候选已有正式版本 → 原样返回（章节后来 finalized 也一样）；
 * 6. `FOR UPDATE` 锁来源章节候选行；
 * 7. 重读当前最新正式版本并分配 `versionNo + 1` / `parentVersionId`；
 * 8. INSERT 正式版本、来源候选 `candidate → adopted`、章节 → `in_review`、写审计；
 * 9. 任一步失败整体回滚。
 */

import { AUDIT_ACTIONS, AuthError, writeAuditLog } from '@novel/auth';
import { Prisma, type PrismaClient } from '@novel/db';
import {
  isConcurrencyError,
  normalizeUuid,
  requireOwnedWork,
  runWorkWrite,
  uniqueConstraintMarker,
} from '@novel/works';

import { isChapterOpenForGeneration } from '../chapter/types.js';

/** 提交后章节进入的状态（与候选采纳一致）。 */
const COMMITTED_CHAPTER_STATUS = 'in_review';

/** 提交调用的可选元信息。 */
export interface CommitNovelContinuityRevisionMeta {
  /**
   * 调用方请求标识。
   *
   * 预留给后续 HTTP 层做请求关联：**不落库、不进审计、不参与幂等判断**，
   * 提交结果只由 `(workId, chapterId, revisionCandidateId)` 决定。
   */
  readonly requestId?: string;
}

/** 提交输入；身份只来自服务端会话与路径。 */
export interface CommitNovelContinuityRevisionInput {
  readonly db: PrismaClient;
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly revisionCandidateId: string;
  /**
   * 可选的**期望归属**（C1-D-D-D-R-E-B）。
   *
   * HTTP 层从路径拿到 source candidate / run / issue 后传入：三项会在锁修订
   * 候选的同一原子查询里精确比对，错链统一 404，不做事务外预读。
   */
  readonly expectedSourceCandidateId?: string;
  readonly expectedRunId?: string;
  readonly expectedIssueId?: string;
  readonly meta?: CommitNovelContinuityRevisionMeta;
}

/** 提交结果。 */
export interface CommittedNovelContinuityRevisionVersion {
  readonly versionId: string;
  readonly versionNo: number;
  readonly wordCount: number;
  /** 调用结束后章节的实际状态。 */
  readonly chapterStatus: string;
  readonly sourceCandidateId: string;
  readonly revisionCandidateId: string;
  /** true 表示幂等重放：未新建版本、未改状态、未写审计。 */
  readonly deduplicated: boolean;
}

interface LockedChapterRow {
  status: string;
}

interface LockedRevisionCandidateRow {
  id: string;
  work_id: string;
  chapter_id: string;
  source_candidate_id: string;
  content: string;
  word_count: number;
  status: string;
}

interface LockedCandidateRow {
  id: string;
  status: string;
}

/** 已归一化的期望归属；`undefined` 表示调用方不校验该维度。 */
interface ExpectedOwnership {
  readonly sourceCandidateId: string | undefined;
  readonly runId: string | undefined;
  readonly issueId: string | undefined;
}

/** 归一化可选的期望归属；畸形 UUID 统一 `VALIDATION_FAILED`。 */
function normalizeExpectedOwnership(input: CommitNovelContinuityRevisionInput): ExpectedOwnership {
  return {
    sourceCandidateId:
      input.expectedSourceCandidateId === undefined
        ? undefined
        : normalizeUuid(input.expectedSourceCandidateId, '来源候选 id'),
    runId:
      input.expectedRunId === undefined
        ? undefined
        : normalizeUuid(input.expectedRunId, '审阅运行 id'),
    issueId:
      input.expectedIssueId === undefined
        ? undefined
        : normalizeUuid(input.expectedIssueId, '问题 id'),
  };
}

/** 校验可选的 meta（不接受空 requestId，避免日志里出现无意义的空串）。 */
function assertMeta(meta: CommitNovelContinuityRevisionMeta | undefined): void {
  if (meta === undefined || meta.requestId === undefined) {
    return;
  }
  const requestId = meta.requestId;
  if (typeof requestId !== 'string' || requestId.trim() === '' || requestId.length > 128) {
    throw new AuthError('VALIDATION_FAILED', 'requestId 不合法');
  }
}

/** 不存在 / 跨作者 / 错链统一 404，不泄露是哪一环不匹配。 */
function revisionCandidateNotFound(): AuthError {
  return new AuthError('CONTINUITY_REVISION_CANDIDATE_NOT_FOUND');
}

/** 来源候选已被其它操作采纳 / 不再是 candidate。 */
function sourceChanged(): AuthError {
  return new AuthError('CONTINUITY_REVISION_SOURCE_CHANGED');
}

/** 锁章节行（`FOR UPDATE`），确认章节属于该作品。 */
async function lockChapter(
  tx: Prisma.TransactionClient,
  workId: string,
  chapterId: string,
): Promise<LockedChapterRow> {
  const rows = await tx.$queryRaw<LockedChapterRow[]>`
    SELECT status
      FROM chapters
     WHERE id = ${chapterId} AND work_id = ${workId}
     FOR UPDATE
  `;
  const row = rows[0];
  if (row === undefined) {
    throw revisionCandidateNotFound();
  }
  return row;
}

/**
 * 锁修订候选行（`FOR UPDATE`）。
 *
 * 查询条件同时带 `work_id` / `chapter_id` 与 HTTP 层传入的期望归属：
 * 跨作品 / 跨章节 / 来源候选、run、issue 任一错链一律 404，且全部发生在
 * 同一个加锁查询里，不使用事务外预读。
 */
async function lockRevisionCandidate(
  tx: Prisma.TransactionClient,
  workId: string,
  chapterId: string,
  revisionCandidateId: string,
  expected: ExpectedOwnership,
): Promise<LockedRevisionCandidateRow> {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`id = ${revisionCandidateId}`,
    Prisma.sql`work_id = ${workId}`,
    Prisma.sql`chapter_id = ${chapterId}`,
  ];
  if (expected.sourceCandidateId !== undefined) {
    conditions.push(Prisma.sql`source_candidate_id = ${expected.sourceCandidateId}`);
  }
  if (expected.runId !== undefined) {
    conditions.push(Prisma.sql`source_run_id = ${expected.runId}`);
  }
  if (expected.issueId !== undefined) {
    conditions.push(Prisma.sql`source_issue_id = ${expected.issueId}`);
  }
  const rows = await tx.$queryRaw<LockedRevisionCandidateRow[]>(Prisma.sql`
    SELECT id, work_id, chapter_id, source_candidate_id, content, word_count, status
      FROM novel_continuity_revision_candidates
     WHERE ${Prisma.join(conditions, ' AND ')}
     FOR UPDATE
  `);
  const row = rows[0];
  if (row === undefined) {
    throw revisionCandidateNotFound();
  }
  return row;
}

/** 锁来源章节候选行；不在该 Work / Chapter 视为错链 404。 */
async function lockSourceCandidate(
  tx: Prisma.TransactionClient,
  workId: string,
  chapterId: string,
  sourceCandidateId: string,
): Promise<LockedCandidateRow> {
  const rows = await tx.$queryRaw<LockedCandidateRow[]>`
    SELECT id, status
      FROM chapter_candidates
     WHERE id = ${sourceCandidateId}
       AND work_id = ${workId}
       AND chapter_id = ${chapterId}
     FOR UPDATE
  `;
  const row = rows[0];
  if (row === undefined) {
    throw revisionCandidateNotFound();
  }
  return row;
}

/**
 * 把数据库层的写冲突翻译成稳定错误码。
 *
 * - 唯一约束（`chapter_id + version_no` 或来源修订候选）→ 版本冲突 409；
 * - 死锁 / 序列化失败 → 并发冲突 409（可重试）；
 * - 已经是 `AuthError` 的原样抛出（业务拒绝）。
 */
function translateCommitError(error: unknown): unknown {
  if (error instanceof AuthError) {
    return error;
  }
  if (isConcurrencyError(error)) {
    return new AuthError('CONCURRENT_MODIFICATION');
  }
  if (uniqueConstraintMarker(error) !== null) {
    return new AuthError('CHAPTER_VERSION_CONFLICT');
  }
  return error;
}

/**
 * 把一条已保存的 Continuity 修订候选提交为新的正式章节版本。
 *
 * @throws AuthError
 * - `VALIDATION_FAILED`：畸形 UUID / requestId；
 * - `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`：修订候选不存在、跨作者、错 Work /
 *   Chapter，或期望的 source candidate / run / issue 与实际归属不符
 *   （统一 404，不泄露存在性）；
 * - `CONTINUITY_REVISION_SOURCE_CHANGED`：来源候选已被其它操作 adopted /
 *   不再是 candidate；
 * - `CHAPTER_STATE_INVALID_FOR_ADOPTION`：章节 finalized / abandoned；
 * - `CHAPTER_VERSION_CONFLICT`：版本号或来源修订候选唯一冲突；
 * - `CONCURRENT_MODIFICATION`：数据库层死锁 / 序列化失败（可重试）。
 */
export async function commitNovelContinuityRevisionAsChapterVersion(
  input: CommitNovelContinuityRevisionInput,
): Promise<CommittedNovelContinuityRevisionVersion> {
  const { db, authorId } = input;
  const workId = normalizeUuid(input.workId, '作品 id');
  const chapterId = normalizeUuid(input.chapterId, '章节 id');
  const revisionCandidateId = normalizeUuid(input.revisionCandidateId, '修订候选 id');
  const expected = normalizeExpectedOwnership(input);
  assertMeta(input.meta);

  try {
    return await runWorkWrite(db, workId, async (tx) => {
      try {
        await requireOwnedWork(tx, workId, authorId);
      } catch (error) {
        // 跨作者与"作品不存在"同样返回修订候选 404，不泄露作品归属。
        if (error instanceof AuthError && error.code === 'NOT_FOUND') {
          throw revisionCandidateNotFound();
        }
        throw error;
      }

      const chapter = await lockChapter(tx, workId, chapterId);
      const revision = await lockRevisionCandidate(
        tx,
        workId,
        chapterId,
        revisionCandidateId,
        expected,
      );

      // ---- 幂等分支：修订候选已有正式版本 → 原样返回 ----
      // 判断放在章节状态之前：章节后来被定稿（finalized）也不影响幂等性。
      const existing = await tx.chapterVersion.findUnique({
        where: { sourceRevisionCandidateId: revisionCandidateId },
        select: { id: true, versionNo: true, wordCount: true },
      });
      if (existing !== null) {
        return {
          versionId: existing.id,
          versionNo: existing.versionNo,
          wordCount: existing.wordCount,
          chapterStatus: chapter.status,
          sourceCandidateId: revision.source_candidate_id,
          revisionCandidateId,
          deduplicated: true,
        };
      }

      // 修订候选在数据库层只允许 candidate（append-only），这里兜底损坏数据。
      if (revision.status !== 'candidate') {
        throw sourceChanged();
      }

      const sourceCandidate = await lockSourceCandidate(
        tx,
        workId,
        chapterId,
        revision.source_candidate_id,
      );
      if (sourceCandidate.status !== 'candidate') {
        throw sourceChanged();
      }

      // 与生成 / 候选采纳共用同一份"章节开放状态"白名单（types.ts）。
      if (!isChapterOpenForGeneration(chapter.status)) {
        throw new AuthError('CHAPTER_STATE_INVALID_FOR_ADOPTION', '章节已定稿或已废弃');
      }

      // ---- 版本号：章节行已加锁，max+1 不会撞号 ----
      const latest = await tx.chapterVersion.findFirst({
        where: { chapterId, workId },
        orderBy: { versionNo: 'desc' },
        select: { id: true, versionNo: true },
      });
      const versionNo = (latest?.versionNo ?? 0) + 1;
      const parentVersionId = latest?.id ?? null;

      // ---- 正式版本：正文与字数从修订候选**逐字复制**，不做任何改写 ----
      const version = await tx.chapterVersion.create({
        data: {
          workId,
          chapterId,
          versionNo,
          content: revision.content,
          wordCount: revision.word_count,
          source: 'revision',
          sourceCandidateId: revision.source_candidate_id,
          sourceRevisionCandidateId: revisionCandidateId,
          parentVersionId,
          createdBy: authorId,
        },
        select: { id: true, versionNo: true, wordCount: true },
      });

      // ---- 来源候选：唯一允许的状态迁移（触发器兜底只放行 candidate → adopted） ----
      const adopted = await tx.chapterCandidate.updateMany({
        where: {
          id: revision.source_candidate_id,
          workId,
          chapterId,
          status: 'candidate',
        },
        data: { status: 'adopted' },
      });
      if (adopted.count !== 1) {
        // 锁内不应发生；发生了说明数据被绕过服务层改过，整体回滚。
        throw sourceChanged();
      }

      // ---- 章节状态：只前进，不降级 ----
      let chapterStatus = chapter.status;
      if (chapterStatus !== COMMITTED_CHAPTER_STATUS) {
        const moved = await tx.chapter.updateMany({
          where: { id: chapterId, workId, status: chapterStatus },
          data: { status: COMMITTED_CHAPTER_STATUS },
        });
        if (moved.count !== 1) {
          throw new AuthError('CONCURRENT_MODIFICATION', '章节状态已被其它操作修改');
        }
        chapterStatus = COMMITTED_CHAPTER_STATUS;
      }

      // ---- 审计：只记 ids / 版本号 / 字数，不含正文 / prompt / snapshot ----
      await writeAuditLog(tx, {
        action: AUDIT_ACTIONS.CHAPTER_REVISION_CANDIDATE_COMMITTED,
        actorId: authorId,
        targetType: 'chapter',
        targetId: chapterId,
        detail: {
          workId,
          chapterId,
          sourceCandidateId: revision.source_candidate_id,
          revisionCandidateId,
          versionId: version.id,
          versionNo: version.versionNo,
          wordCount: version.wordCount,
        },
      });

      return {
        versionId: version.id,
        versionNo: version.versionNo,
        wordCount: version.wordCount,
        chapterStatus,
        sourceCandidateId: revision.source_candidate_id,
        revisionCandidateId,
        deduplicated: false,
      };
    });
  } catch (error) {
    throw translateCommitError(error);
  }
}
