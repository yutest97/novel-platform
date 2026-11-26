/**
 * C1-D-D-D-R-B：把作者确认的 Continuity 修订 preview 持久化为独立修订候选。
 *
 * 边界：
 * - 只写新增的 `novel_continuity_revision_candidates`（append-only）；
 * - 不写 `chapter_candidates` / `chapter_versions`，不改原候选、章节状态、正式
 *   正文、Story Bible / Entity / WorkSetting；
 * - 不创建 generation task，不写 `task_contexts` / `audit_logs` /
 *   `llm_call_logs`，不接 API / client / UI / Worker / Coordinator / Runtime /
 *   ToolWorkflow；
 * - 不自动采纳、不处置 issue、不自动重试 Provider。
 *
 * 幂等与并发：
 * - `(source_issue_id, source_snapshot_digest)` 是幂等键；
 * - 同一 issue + 同一来源快照已在库中时直接返回既有行，Provider 0 次；
 * - 并发同快照由作品级写锁 + 唯一键兜底，最终只落一行。
 *
 * 写入前重验：
 * - 事务外调用 Provider 后，重新进入 `runWorkWrite` 的 Work 锁事务；
 * - 在同一事务内重跑 R-A 的全部只读门禁与 Story Memory 投影，重算
 *   `source_snapshot_digest`；
 * - 与 preview 不一致（candidate / run / issue / disposition / Story Memory /
 *   source refs 任一变化）→ `CONTINUITY_REVISION_SOURCE_CHANGED` 409，零写入。
 */

import { createHash } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { runWorkWrite } from '@novel/works';

import { AgentRunner } from '../agent.js';
import { countWords } from '../chapter/agents.js';
import { WorkflowError } from '../errors.js';
import type { ModelProvider } from '../model-types.js';
import { stableStringify } from './artifact-support.js';
import {
  NOVEL_CONTINUITY_REVISION_AGENT_NAME,
  NOVEL_CONTINUITY_REVISION_PROMPT_VERSION,
  resolveNovelContinuityRevisionContext,
  runNovelContinuityRevision,
  validateNovelContinuityRevisionOutput,
} from './continuity-revision-agent.js';
import {
  prepareNovelContinuityRevisionDraft,
  prepareNovelContinuityRevisionDraftInTransaction,
  type PrepareNovelContinuityRevisionDraftInput,
  type PreparedNovelContinuityRevisionDraft,
} from './continuity-revision-service.js';
import {
  STORY_MEMORY_SOURCE_KEYS,
  type StoryMemorySnapshotSourceRevision,
} from './story-memory-snapshot.js';

/** 修订候选状态（当前只允许 candidate）。 */
export const NOVEL_CONTINUITY_REVISION_CANDIDATE_STATUS = 'candidate';

/** 创建修订候选的输入；身份只来自服务端会话与路径。 */
export interface CreateNovelContinuityRevisionCandidateInput extends PrepareNovelContinuityRevisionDraftInput {
  readonly provider: ModelProvider;
}

/** 安全白名单 DTO：不含 prompt、原始响应、Key / Cookie、租约或数据库快照。 */
export interface NovelContinuityRevisionCandidateRecord {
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
  readonly status: 'candidate';
  readonly provider: string;
  readonly model: string;
  readonly createdAt: string;
  /** `true` 表示同 issue + 同来源快照已有候选，本次没有新增行。 */
  readonly deduplicated: boolean;
}

type Tx = Prisma.TransactionClient;
type DbClient = Pick<Prisma.TransactionClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;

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

/** timestamptz → 规范 UTC ISO 字符串。 */
function iso(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

function sha256(value: unknown): string {
  return createHash('sha256').update(stableStringify(value), 'utf8').digest('hex');
}

/**
 * 来源快照摘要：覆盖 source candidate id + 正文、source run / issue 全部字段、
 * 冻结合同全部字段、Story Bible id / version、七类 source revisions，以及与
 * Agent 完全相同的安全 Story Memory 投影。
 *
 * 只保存 64 位小写 hex，不保存原始 snapshot JSON。
 */
export function buildContinuityRevisionSourceSnapshotDigest(
  prepared: PreparedNovelContinuityRevisionDraft,
): string {
  return sha256({
    agent: {
      name: NOVEL_CONTINUITY_REVISION_AGENT_NAME,
      version: NOVEL_CONTINUITY_REVISION_PROMPT_VERSION,
    },
    workId: prepared.workId,
    chapterId: prepared.chapterId,
    chapterNo: prepared.chapterNo,
    chapterTitle: prepared.revisionInput.chapter.title,
    sourceCandidateId: prepared.sourceCandidateId,
    sourceCandidateContent: prepared.revisionInput.draft,
    sourceRunId: prepared.sourceRunId,
    sourceIssueId: prepared.sourceIssueId,
    sourceIssue: prepared.revisionInput.issue,
    contract: prepared.revisionInput.contract,
    storyBibleId: prepared.storyBibleId,
    storyBibleVersionNo: prepared.storyBibleVersionNo,
    sourceRevisions: prepared.sourceRevisions,
    storyMemory: prepared.revisionInput.storyMemory,
  });
}

function sourceChanged(): AuthError {
  return new AuthError('CONTINUITY_REVISION_SOURCE_CHANGED');
}

function internalStateError(): WorkflowError {
  return new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Continuity 修订候选状态损坏');
}

/** 写锁重验失败：来源链已与 preview 不一致，统一 409 且不写任何行。 */
function isSourceGateError(error: unknown): error is AuthError {
  if (!(error instanceof AuthError)) {
    return false;
  }
  return (
    error.code === 'CONTINUITY_ISSUE_NOT_FOUND' ||
    error.code === 'CONTINUITY_REVISION_ISSUE_NOT_OPEN' ||
    error.code === 'NOVEL_STORY_BIBLE_NOT_FOUND' ||
    error.code === 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID'
  );
}

/** 读取同 issue + 同来源快照的既有候选；不存在返回 null。 */
async function readExistingCandidate(
  client: DbClient,
  issueId: string,
  sourceSnapshotDigest: string,
): Promise<CandidateRow | null> {
  const rows = await client.$queryRawUnsafe<CandidateRow[]>(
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
        AND "source_snapshot_digest" = $2`,
    issueId,
    sourceSnapshotDigest,
  );
  return rows[0] ?? null;
}

/** 唯一的 source_revisions 顺序校验输入来自快照服务常量。 */
function isSourceRevisionsShape(value: unknown): value is StoryMemorySnapshotSourceRevision[] {
  if (!Array.isArray(value) || value.length !== STORY_MEMORY_SOURCE_KEYS.length) {
    return false;
  }
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'object' || item === null) {
      return false;
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record['artifactType'] !== 'string' ||
      !(STORY_MEMORY_SOURCE_KEYS as readonly string[]).includes(record['artifactType']) ||
      typeof record['artifactId'] !== 'string' ||
      typeof record['revisionNo'] !== 'number'
    ) {
      return false;
    }
    seen.add(record['artifactType']);
  }
  return seen.size === STORY_MEMORY_SOURCE_KEYS.length;
}

/**
 * 插入一条修订候选；并发唯一键竞态由 `ON CONFLICT DO NOTHING` 收敛为“读既有行”。
 * 返回 null 表示同键已被其它事务写入。
 */
async function insertCandidate(
  tx: Tx,
  input: {
    readonly authorId: string;
    readonly prepared: PreparedNovelContinuityRevisionDraft;
    readonly sourceSnapshotDigest: string;
    readonly content: string;
    readonly wordCount: number;
    readonly contentDigest: string;
    readonly addressedIssueEvidence: string;
    readonly changeSummary: string;
    readonly provider: string;
    readonly model: string;
  },
): Promise<CandidateRow | null> {
  const rows = await tx.$queryRawUnsafe<CandidateRow[]>(
    `INSERT INTO "novel_continuity_revision_candidates"
       ("author_id", "work_id", "chapter_id", "source_candidate_id", "source_run_id",
        "source_issue_id", "source_story_bible_id", "source_story_bible_version_no",
        "source_snapshot_digest", "source_revisions", "agent_name", "agent_version",
        "provider", "model", "content", "word_count", "content_digest",
        "addressed_issue_evidence", "change_summary", "status", "created_at")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8,
             $9, $10::jsonb, $11, $12, $13, $14, $15, $16, $17, $18, $19, 'candidate',
             clock_timestamp())
     ON CONFLICT ("source_issue_id", "source_snapshot_digest") DO NOTHING
     RETURNING "id" AS "candidateId",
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
               ${iso('"created_at"')} AS "createdAt"`,
    input.authorId,
    input.prepared.workId,
    input.prepared.chapterId,
    input.prepared.sourceCandidateId,
    input.prepared.sourceRunId,
    input.prepared.sourceIssueId,
    input.prepared.storyBibleId,
    input.prepared.storyBibleVersionNo,
    input.sourceSnapshotDigest,
    JSON.stringify(input.prepared.sourceRevisions),
    NOVEL_CONTINUITY_REVISION_AGENT_NAME,
    NOVEL_CONTINUITY_REVISION_PROMPT_VERSION,
    input.provider,
    input.model,
    input.content,
    input.wordCount,
    input.contentDigest,
    input.addressedIssueEvidence,
    input.changeSummary,
  );
  return rows[0] ?? null;
}

function toRecord(
  row: CandidateRow,
  deduplicated: boolean,
): NovelContinuityRevisionCandidateRecord {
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
    deduplicated,
  };
}

/**
 * 把作者确认的修订 preview 持久化为独立修订候选。
 *
 * 固定顺序：R-A 只读 prepare → 计算来源快照摘要 → 查同键既有候选（命中直接
 * 返回，Provider 0 次）→ 事务外调用修订 Agent（Provider 恰 1 次）→
 * `runWorkWrite` 写锁事务内重跑门禁 / 重算摘要 / 重验输出 → 插入。
 *
 * 任一阶段失败都零业务写入；来源变化统一 `CONTINUITY_REVISION_SOURCE_CHANGED`
 * 409，不覆盖既有候选、不改任何其它表。
 */
export async function createNovelContinuityRevisionCandidate(
  db: PrismaClient,
  input: CreateNovelContinuityRevisionCandidateInput,
): Promise<NovelContinuityRevisionCandidateRecord> {
  const prepared = await prepareNovelContinuityRevisionDraft(db, input);
  const sourceSnapshotDigest = buildContinuityRevisionSourceSnapshotDigest(prepared);
  if (!isSourceRevisionsShape(prepared.sourceRevisions)) {
    throw internalStateError();
  }

  // Provider 之前先看同 issue + 同来源快照：命中即返回既有行。
  const existing = await readExistingCandidate(db, prepared.sourceIssueId, sourceSnapshotDigest);
  if (existing !== null) {
    return toRecord(existing, true);
  }

  const result = await runNovelContinuityRevision(
    new AgentRunner(input.provider),
    prepared.revisionInput,
    { temperature: 0 },
  );

  const outcome = await runWorkWrite(db, prepared.workId, async (tx) => {
    let current: PreparedNovelContinuityRevisionDraft;
    try {
      current = await prepareNovelContinuityRevisionDraftInTransaction(tx, input);
    } catch (error) {
      if (isSourceGateError(error)) {
        throw sourceChanged();
      }
      throw error;
    }

    const currentDigest = buildContinuityRevisionSourceSnapshotDigest(current);
    if (currentDigest !== sourceSnapshotDigest) {
      throw sourceChanged();
    }

    // 用写锁内重读的上下文再校验一次输出（正文 / 字数 / evidence / summary）。
    const revalidated = validateNovelContinuityRevisionOutput(
      result.output,
      resolveNovelContinuityRevisionContext(current.revisionInput),
    );
    const content = revalidated.revisedContent;
    const wordCount = countWords(content);
    const contentDigest = sha256(content);

    const inserted = await insertCandidate(tx, {
      authorId: current.authorId,
      prepared: current,
      sourceSnapshotDigest: currentDigest,
      content,
      wordCount,
      contentDigest,
      addressedIssueEvidence: revalidated.addressedIssueEvidence,
      changeSummary: revalidated.changeSummary,
      provider: result.provider,
      model: result.model,
    });
    if (inserted !== null) {
      return { row: inserted, created: true };
    }

    // 唯一键竞态：另一事务已写入同键，读回既有行。
    const duplicate = await readExistingCandidate(tx, current.sourceIssueId, currentDigest);
    if (duplicate === null) {
      throw internalStateError();
    }
    return { row: duplicate, created: false };
  });

  return toRecord(outcome.row, !outcome.created);
}
