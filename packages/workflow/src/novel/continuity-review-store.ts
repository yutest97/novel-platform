/**
 * C1-D-D-B：Continuity **成功**结果持久化服务。
 *
 * 边界：
 * - 只保存 A-REV-01 之后的成功结果（`succeeded` + `passed` 二态）；
 *   失败结论 / Provider error / 校验错误一律不落库，沿用现有错误码；
 * - 复用 C1-D-C 的同一 RepeatableRead 快照装配（`prepareNovelChapterCandidate
 *   ContinuityInput`），不复制身份 / Story Bible / 候选校验；
 * - 摘要覆盖候选正文、章节、Story Memory 七类 ref 与完整输入，保证同输入
 *   幂等；同一 `(candidate_id, input_digest)` 已成功时直接读回，不重复调
 *   Provider、不覆盖旧结论；
 * - 写入阶段重新进入 Work 写锁事务，先查同 digest 行，再在同事务内写
 *   run + 全部 issues，让 `DEFERRABLE INITIALLY DEFERRED` 的 exact-count
 *   触发器在提交时看到完整明细；
 * - 不改候选 / 章节 / 任务 / Story Bible / Entity / WorkSetting，不写
 *   audit / task_contexts / llm_call_logs，无 migration、无新错误码。
 */

import { createHash, randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@novel/db';
import { runWorkWrite } from '@novel/works';

import { AgentRunner } from '../agent.js';
import { WorkflowError } from '../errors.js';
import type { ModelUsage } from '../model-types.js';
import { stableStringify } from './artifact-support.js';
import {
  NOVEL_CONTINUITY_AGENT_NAME,
  NOVEL_CONTINUITY_PROMPT_VERSION,
  runNovelContinuity,
  type NovelContinuityIssue,
} from './continuity-agent.js';
import {
  prepareNovelChapterCandidateContinuityInput,
  type PreparedNovelContinuityCandidate,
  type ReviewNovelChapterCandidateContinuityInput,
} from './continuity-service.js';

export interface PersistNovelChapterCandidateContinuityReviewInput {
  readonly authorId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly maxChapters?: number;
  readonly provider: ReviewNovelChapterCandidateContinuityInput['provider'];
}

/** 安全白名单 DTO：不含正文全文、prompt、原始响应、digest 原文、Key / 租约。 */
export interface NovelChapterCandidateContinuityReviewRecord {
  readonly runId: string;
  /** true = 同 `(candidate_id, input_digest)` 已有成功结果，本次直接读回。 */
  readonly deduplicated: boolean;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly chapterNo: number;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
  readonly passed: boolean;
  readonly memoryTruncated: boolean;
  readonly issueCount: number;
  readonly issues: readonly NovelContinuityIssue[];
  readonly provider: string;
  readonly model: string;
  readonly usage: ModelUsage | null;
}

type DbClient = Pick<Prisma.TransactionClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;

interface RunRecordRow {
  readonly id: string;
  readonly status: string;
  readonly passed: boolean | null;
  readonly issueCount: number;
  readonly memoryTruncated: boolean;
  readonly provider: string;
  readonly model: string;
}

interface IssueRow {
  readonly severity: string;
  readonly category: string;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly relatedFactIds: readonly string[];
  readonly relatedNodeKeys: readonly string[];
  readonly relatedChapterNos: readonly number[];
}

interface StoredReview {
  readonly row: RunRecordRow;
  readonly issues: readonly NovelContinuityIssue[];
}

function internalStateError(): WorkflowError {
  return new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Continuity 审阅记录状态损坏');
}

function sha256(value: unknown): string {
  return createHash('sha256').update(stableStringify(value), 'utf8').digest('hex');
}

/** `source_revisions` 摘要：只覆盖七类安全 ref。内部共享，不进入公开 API。 */
export function buildSourceRevisionsDigest(prepared: PreparedNovelContinuityCandidate): string {
  return sha256(prepared.snapshot.sourceRevisions);
}

/**
 * `input_digest`：候选正文 + 章节 + Story Bible 版本 + 七类 ref + 完整快照 +
 * 有效章节上限 + Agent 身份。使用 `stableStringify`，对象键顺序不影响结果。
 * 内部共享，不进入公开 API。
 */
export function buildInputDigest(
  prepared: PreparedNovelContinuityCandidate,
  sourceRevisionsDigest: string,
): string {
  return sha256({
    agent: {
      name: NOVEL_CONTINUITY_AGENT_NAME,
      version: NOVEL_CONTINUITY_PROMPT_VERSION,
    },
    workId: prepared.workId,
    chapterId: prepared.chapterId,
    candidateId: prepared.candidateId,
    chapterNo: prepared.chapterNo,
    chapterTitle: prepared.continuityInput.chapter.title,
    draft: prepared.continuityInput.draft,
    storyBibleId: prepared.snapshot.storyBibleId,
    storyBibleVersionNo: prepared.snapshot.storyBibleVersionNo,
    sourceRevisionsDigest,
    storyBibleNodes: prepared.snapshot.storyBibleNodes,
    finalizedChapters: prepared.snapshot.finalizedChapters,
    acceptedFacts: prepared.snapshot.acceptedFacts,
    memoryTruncated: prepared.snapshot.truncated,
    maxChapters: prepared.maxChapters,
  });
}

/** 读取一条 run 的结构化问题（按 ordinal）；内部共享，不进入公开 API。 */
export async function readNovelContinuityReviewIssues(
  client: DbClient,
  runId: string,
): Promise<readonly NovelContinuityIssue[]> {
  const rows = await client.$queryRawUnsafe<IssueRow[]>(
    `SELECT "severity", "category", "evidence", "explanation", "suggestion",
            "related_fact_ids" AS "relatedFactIds",
            "related_node_keys" AS "relatedNodeKeys",
            "related_chapter_nos" AS "relatedChapterNos"
       FROM "novel_continuity_review_issues"
      WHERE "run_id" = $1::uuid
      ORDER BY "ordinal" ASC`,
    runId,
  );
  return rows.map((row) => ({
    severity: row.severity as NovelContinuityIssue['severity'],
    category: row.category as NovelContinuityIssue['category'],
    evidence: row.evidence,
    explanation: row.explanation,
    suggestion: row.suggestion,
    relatedFactIds: row.relatedFactIds,
    relatedNodeKeys: row.relatedNodeKeys,
    relatedChapterNos: row.relatedChapterNos,
  }));
}

/** 查找同候选 + 同 digest 的 run；非 succeeded 视为数据库状态损坏。 */
async function readExistingReview(
  client: DbClient,
  candidateId: string,
  inputDigest: string,
): Promise<StoredReview | null> {
  const rows = await client.$queryRawUnsafe<RunRecordRow[]>(
    `SELECT "id", "status", "passed",
            "issue_count" AS "issueCount",
            "memory_truncated" AS "memoryTruncated",
            "provider", "model"
       FROM "novel_continuity_review_runs"
      WHERE "candidate_id" = $1::uuid AND "input_digest" = $2`,
    candidateId,
    inputDigest,
  );
  const row = rows[0];
  if (row === undefined) {
    return null;
  }
  if (row.status !== 'succeeded') {
    throw internalStateError();
  }
  return { row, issues: await readNovelContinuityReviewIssues(client, row.id) };
}

/** 同事务写入 run + 全部 issues；deferred exact-count 在提交时校验。 */
async function insertRunWithIssues(
  tx: Prisma.TransactionClient,
  prepared: PreparedNovelContinuityCandidate,
  result: Awaited<ReturnType<typeof runNovelContinuity>>,
  inputDigest: string,
  sourceRevisionsDigest: string,
): Promise<StoredReview> {
  const runId = randomUUID();
  const issues = result.output.issues;

  await tx.$executeRawUnsafe(
    `INSERT INTO "novel_continuity_review_runs"
       ("id", "work_id", "chapter_id", "candidate_id", "story_bible_id",
        "story_bible_version_no", "source_revisions", "source_revisions_digest",
        "input_digest", "agent_name", "agent_version", "provider", "model",
        "status", "passed", "issue_count", "memory_truncated", "error_code",
        "created_at", "started_at", "finished_at")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7::jsonb, $8, $9,
             $10, $11, $12, $13, 'succeeded', $14, $15, $16, NULL,
             clock_timestamp(), clock_timestamp(), clock_timestamp())`,
    runId,
    prepared.workId,
    prepared.chapterId,
    prepared.candidateId,
    prepared.snapshot.storyBibleId,
    prepared.snapshot.storyBibleVersionNo,
    JSON.stringify(prepared.snapshot.sourceRevisions),
    sourceRevisionsDigest,
    inputDigest,
    NOVEL_CONTINUITY_AGENT_NAME,
    NOVEL_CONTINUITY_PROMPT_VERSION,
    result.provider,
    result.model,
    result.output.passed,
    issues.length,
    result.output.memoryTruncated,
  );

  for (const [ordinal, issue] of issues.entries()) {
    await tx.$executeRawUnsafe(
      `INSERT INTO "novel_continuity_review_issues"
         ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
          "severity", "category", "evidence", "explanation", "suggestion",
          "related_fact_ids", "related_node_keys", "related_chapter_nos")
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7, $8, $9, $10, $11,
               $12::uuid[], $13::text[], $14::int[])`,
      randomUUID(),
      runId,
      prepared.workId,
      prepared.chapterId,
      prepared.candidateId,
      ordinal,
      issue.severity,
      issue.category,
      issue.evidence,
      issue.explanation,
      issue.suggestion,
      issue.relatedFactIds,
      issue.relatedNodeKeys,
      issue.relatedChapterNos,
    );
  }

  return {
    row: {
      id: runId,
      status: 'succeeded',
      passed: result.output.passed,
      issueCount: issues.length,
      memoryTruncated: result.output.memoryTruncated,
      provider: result.provider,
      model: result.model,
    },
    issues,
  };
}

function toRecord(
  prepared: PreparedNovelContinuityCandidate,
  stored: StoredReview,
  deduplicated: boolean,
  usage: ModelUsage | null,
): NovelChapterCandidateContinuityReviewRecord {
  return {
    runId: stored.row.id,
    deduplicated,
    workId: prepared.workId,
    chapterId: prepared.chapterId,
    candidateId: prepared.candidateId,
    chapterNo: prepared.chapterNo,
    storyBibleId: prepared.snapshot.storyBibleId,
    storyBibleVersionNo: prepared.snapshot.storyBibleVersionNo,
    passed: stored.row.passed === true,
    memoryTruncated: stored.row.memoryTruncated,
    issueCount: stored.row.issueCount,
    issues: stored.issues,
    provider: stored.row.provider,
    model: stored.row.model,
    usage,
  };
}

/**
 * 审阅候选 Continuity 并持久化**成功**结果。
 *
 * 流程：
 * 1. 复用 C1-D-C 的同一快照装配（DB 门禁全部在 Provider 之前）；
 * 2. 计算 `source_revisions_digest` / `input_digest`；
 * 3. 已有 succeeded 同 digest 行 → 直接读回（`deduplicated=true`、`usage=null`），
 *    不调 Provider；
 * 4. 否则调用 Agent；Provider error / 输入 / 输出错误原样传播且零写入；
 * 5. 成功后进入 Work 写锁事务：再查同 digest 行（并发去重），没有才写
 *    run + 全部 issues；同事务提交，deferred 校验问题数一致。
 *
 * 不自动采纳 / 改写 / 重试 / 取消；不改候选 / 章节 / 任务 / Story Bible /
 * Entity / WorkSetting，不写 audit / task_contexts / llm_call_logs。
 */
export async function persistNovelChapterCandidateContinuityReview(
  db: PrismaClient,
  input: PersistNovelChapterCandidateContinuityReviewInput,
): Promise<NovelChapterCandidateContinuityReviewRecord> {
  const prepared = await prepareNovelChapterCandidateContinuityInput(db, input);
  const sourceRevisionsDigest = buildSourceRevisionsDigest(prepared);
  const inputDigest = buildInputDigest(prepared, sourceRevisionsDigest);

  // Provider 之前先查同 digest 的成功结果；非 succeeded 视为状态损坏。
  const existing = await readExistingReview(db, prepared.candidateId, inputDigest);
  if (existing !== null) {
    return toRecord(prepared, existing, true, null);
  }

  const result = await runNovelContinuity(
    new AgentRunner(input.provider),
    prepared.continuityInput,
    { temperature: 0 },
  );

  const outcome = await runWorkWrite(db, prepared.workId, async (tx) => {
    const duplicate = await readExistingReview(tx, prepared.candidateId, inputDigest);
    if (duplicate !== null) {
      return { stored: duplicate, created: false };
    }
    const stored = await insertRunWithIssues(
      tx,
      prepared,
      result,
      inputDigest,
      sourceRevisionsDigest,
    );
    return { stored, created: true };
  });

  return toRecord(
    prepared,
    outcome.stored,
    !outcome.created,
    outcome.created ? result.usage : null,
  );
}
