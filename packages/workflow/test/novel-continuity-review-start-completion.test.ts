/**
 * C1-D-D-C-C：Continuity review running start / success completion（真实 PostgreSQL）。
 *
 * 覆盖首次 start、状态复用（terminal / busy / retry_required）、并发 start、
 * 共享 digest、显式 fence、issue 整事务写入与回滚、零副作用与安全 DTO。
 */

import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { NovelContinuityIssue } from '../src/novel/continuity-agent.js';
import {
  completeNovelContinuityReviewAttemptSuccess,
  startNovelContinuityReviewAttempt,
} from '../src/novel/continuity-review-attempts.js';
import {
  CONTINUITY_REVIEW_LEASE_MS,
  claimNovelContinuityReviewRetry,
  failNovelContinuityReviewAttempt,
  takeoverExpiredNovelContinuityReviewAttempt,
} from '../src/novel/continuity-review-lifecycle.js';
import {
  buildInputDigest,
  buildSourceRevisionsDigest,
} from '../src/novel/continuity-review-store.js';
import {
  prepareNovelChapterCandidateContinuityInput,
  type PreparedNovelContinuityCandidate,
} from '../src/novel/continuity-service.js';
import {
  C1_LONG_TEXT,
  cleanupC1,
  createC1DraftTask,
  seedC1Chapter,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from './helpers/c1-work.js';
import { closeTestDb, createTestUser, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId = '';
let otherAuthorId = '';

interface Fixture {
  readonly chain: C1WorkChain;
  readonly chapterId: string;
  readonly chapterNo: number;
  readonly taskId: string;
  readonly candidateId: string;
}

const chains: C1WorkChain[] = [];

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
  otherAuthorId = (await createTestUser(db, 'author')).id;
});

afterEach(async () => {
  const workIds = [...new Set(chains.map((chain) => chain.workId))];
  if (workIds.length > 0) {
    await tamperWithDisabledTriggers(
      db,
      ['novel_continuity_review_issues', 'novel_continuity_review_runs'],
      async (tx) => {
        for (const workId of workIds) {
          await tx.$executeRawUnsafe(
            'DELETE FROM "novel_continuity_review_issues" WHERE "work_id" = $1::uuid',
            workId,
          );
          await tx.$executeRawUnsafe(
            'DELETE FROM "novel_continuity_review_runs" WHERE "work_id" = $1::uuid',
            workId,
          );
        }
      },
    );
  }
  await cleanupC1(db, { runIds: chains.map((chain) => chain.runId), workIds });
  chains.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

function iso(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

async function seedCandidate(options: { readonly authorId?: string } = {}): Promise<Fixture> {
  const owner = options.authorId ?? authorId;
  const chain = await seedC1Work(db, owner);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const seeded = await seedCandidateOnChapter(chain, chapter.chapterId, owner);
  return {
    chain,
    chapterId: chapter.chapterId,
    chapterNo: chapter.chapterNo,
    taskId: seeded.taskId,
    candidateId: seeded.candidateId,
  };
}

/** 在已有章节上追加一个任务 + 合同 + 候选（正文可不同，digest 因而不同）。 */
async function seedCandidateOnChapter(
  chain: C1WorkChain,
  chapterId: string,
  owner: string,
  content = `${C1_LONG_TEXT}候选正文`,
): Promise<{ taskId: string; candidateId: string }> {
  const { taskId } = await createC1DraftTask(db, {
    authorId: owner,
    workId: chain.workId,
    chapterId,
  });
  const existing = await db.chapterContract.count({ where: { chapterId } });
  const contract = await db.chapterContract.create({
    data: {
      workId: chain.workId,
      chapterId,
      generationTaskId: taskId,
      versionNo: existing + 1,
      goal: '按已批准大纲推进',
      mustInclude: [],
      mustNotInclude: [],
      sceneBeats: {},
      targetWords: 3000,
    },
    select: { id: true },
  });
  const candidate = await db.chapterCandidate.create({
    data: {
      workId: chain.workId,
      chapterId,
      generationTaskId: taskId,
      contractId: contract.id,
      content,
      wordCount: 1200,
      structuredPlan: {},
      status: 'candidate',
    },
    select: { id: true },
  });
  return { taskId, candidateId: candidate.id };
}

function issue(overrides: Partial<NovelContinuityIssue> = {}): NovelContinuityIssue {
  return {
    severity: 'medium',
    category: 'timeline',
    evidence: '雨落在青瓦上，他数着更声。',
    explanation: '与既有事实的时间线冲突。',
    suggestion: '改为五年前，或补一段回港交代。',
    relatedFactIds: [],
    relatedNodeKeys: [],
    relatedChapterNos: [],
    ...overrides,
  };
}

interface StartInputOptions {
  readonly authorId?: string;
  readonly workId?: string;
  readonly chapterId?: string;
  readonly candidateId?: string;
  readonly maxChapters?: number;
  readonly provider?: string;
  readonly model?: string;
  readonly writerWorkerId?: string;
}

function startInput(fixture: Fixture, overrides: StartInputOptions = {}) {
  return {
    authorId: overrides.authorId ?? authorId,
    workId: overrides.workId ?? fixture.chain.workId,
    chapterId: overrides.chapterId ?? fixture.chapterId,
    candidateId: overrides.candidateId ?? fixture.candidateId,
    ...(overrides.maxChapters === undefined ? {} : { maxChapters: overrides.maxChapters }),
    provider: overrides.provider ?? 'mock',
    model: overrides.model ?? 'mock-model',
    writerWorkerId: overrides.writerWorkerId ?? 'worker-start',
  };
}

interface RunRow {
  readonly status: string;
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly lockedBy: string | null;
  readonly leaseUntil: string | null;
  readonly heartbeatAt: string | null;
  readonly passed: boolean | null;
  readonly issueCount: number;
  readonly memoryTruncated: boolean;
  readonly errorCode: string | null;
  readonly provider: string;
  readonly model: string;
  readonly createdAt: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly sourceRevisionsDigest: string;
  readonly inputDigest: string;
}

async function readRun(runId: string): Promise<RunRow> {
  const rows = await db.$queryRawUnsafe<RunRow[]>(
    `SELECT "status", "attempt_no" AS "attemptNo", "attempt_token" AS "attemptToken",
            "locked_by" AS "lockedBy",
            ${iso('"lease_until"')} AS "leaseUntil",
            ${iso('"heartbeat_at"')} AS "heartbeatAt",
            "passed", "issue_count" AS "issueCount",
            "memory_truncated" AS "memoryTruncated",
            "error_code" AS "errorCode", "provider", "model",
            ${iso('"created_at"')} AS "createdAt",
            ${iso('"started_at"')} AS "startedAt",
            ${iso('"finished_at"')} AS "finishedAt",
            "source_revisions_digest" AS "sourceRevisionsDigest",
            "input_digest" AS "inputDigest"
       FROM "novel_continuity_review_runs" WHERE "id" = $1::uuid`,
    runId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('run 不存在');
  }
  return { ...row, attemptToken: row.attemptToken.toLowerCase() };
}

async function countRuns(fixture: Fixture): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
    fixture.candidateId,
  );
  return rows[0]?.total ?? 0;
}

async function countIssues(runId: string): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid',
    runId,
  );
  return rows[0]?.total ?? 0;
}

async function sideEffectSnapshot(fixture: Fixture): Promise<unknown> {
  const workId = fixture.chain.workId;
  const [bibles, versions, nodes, chapters, candidates, tasks, contracts] = await Promise.all([
    db.storyBible.count({ where: { workId } }),
    db.storyBibleVersion.count({ where: { storyBible: { workId } } }),
    db.storyBibleNode.count({ where: { version: { storyBible: { workId } } } }),
    db.chapter.findMany({
      where: { workId },
      select: { id: true, status: true, updatedAt: true },
      orderBy: { id: 'asc' },
    }),
    db.chapterCandidate.findMany({
      where: { workId },
      select: { id: true, status: true, content: true, wordCount: true },
      orderBy: { id: 'asc' },
    }),
    db.generationTask.findMany({
      where: { workId },
      select: { id: true, status: true, updatedAt: true },
      orderBy: { id: 'asc' },
    }),
    db.chapterContract.findMany({
      where: { workId },
      select: { id: true },
      orderBy: { id: 'asc' },
    }),
  ]);
  const [audits, contexts, logs] = await Promise.all([
    db.auditLog.count({ where: { actorId: authorId } }),
    db.taskContext.count({ where: { taskId: fixture.taskId } }),
    db.llmCallLog.count({ where: { taskId: fixture.taskId } }),
  ]);
  return {
    bibles,
    versions,
    nodes,
    chapters,
    candidates,
    tasks,
    contracts,
    audits,
    contexts,
    logs,
  };
}

/** 递归反转对象键的插入顺序；数组顺序保持不变。 */
function reorderKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(reorderKeys);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .reverse()
        .map(([key, inner]) => [key, reorderKeys(inner)]),
    );
  }
  return value;
}

async function expectNoTemporaryObjects(triggerName: string, functionName: string): Promise<void> {
  const triggers = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM pg_trigger WHERE "tgname" = $1',
    triggerName,
  );
  const functions = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM pg_proc WHERE "proname" = $1',
    functionName,
  );
  expect(triggers[0]?.total).toBe(0);
  expect(functions[0]?.total).toBe(0);
}

describe('Continuity review start / success completion（C1-D-D-C-C）', () => {
  it('1. 首次 start：running / attempt 1 / token UUID / 锁三件套 / SQL UTC DTO', async () => {
    const fixture = await seedCandidate();

    const result = await startNovelContinuityReviewAttempt(db, startInput(fixture));

    if (result.status !== 'running') {
      throw new Error(`期望 running，实际 ${result.status}`);
    }
    expect(result).toMatchObject({
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      attemptNo: 1,
      lockedBy: 'worker-start',
    });
    expect(result.attemptToken).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    for (const value of [result.leaseUntil, result.heartbeatAt]) {
      expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    expect(result.leaseUntil > result.heartbeatAt).toBe(true);

    const row = await readRun(result.runId);
    expect(row).toMatchObject({
      status: 'running',
      attemptNo: 1,
      attemptToken: result.attemptToken,
      lockedBy: 'worker-start',
      passed: null,
      issueCount: 0,
      errorCode: null,
      finishedAt: null,
      provider: 'mock',
      model: 'mock-model',
    });
    expect(row.leaseUntil).toBe(result.leaseUntil);
    expect(row.heartbeatAt).toBe(result.heartbeatAt);
    expect(row.inputDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(row.sourceRevisionsDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(await countRuns(fixture)).toBe(1);
  });

  it('2. 数据库默认 attempt=1：failed 返回 retry_required，不自动 +1；claim 后才 busy', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error(`期望 running，实际 ${started.status}`);
    }

    await failNovelContinuityReviewAttempt(db, {
      authorId,
      runId: started.runId,
      workerId: 'worker-start',
      expectedAttemptNo: 1,
      expectedAttemptToken: started.attemptToken,
      errorCode: 'PROVIDER_ERROR',
    });

    const again = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    expect(again).toEqual({ status: 'retry_required', runId: started.runId, attemptNo: 1 });
    expect(await readRun(started.runId)).toMatchObject({
      status: 'failed',
      attemptNo: 1,
      passed: null,
      issueCount: 0,
      errorCode: 'PROVIDER_ERROR',
    });
    expect(await countRuns(fixture)).toBe(1);

    const failed = await readRun(started.runId);
    const retried = await startAfterClaim(fixture, started.runId, failed);
    expect(retried).toEqual({ status: 'busy', runId: started.runId, attemptNo: 2 });
    expect(await countRuns(fixture)).toBe(1);
  });

  it('3. 已有 succeeded：terminal 返回现有 run / issues，零写入', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error(`期望 running，实际 ${started.status}`);
    }
    await completeNovelContinuityReviewAttemptSuccess(db, {
      authorId,
      runId: started.runId,
      writerWorkerId: 'worker-start',
      expectedAttemptNo: started.attemptNo,
      expectedAttemptToken: started.attemptToken,
      passed: false,
      memoryTruncated: false,
      issues: [issue()],
      provider: 'mock',
      model: 'mock-model',
    });
    const before = await readRun(started.runId);

    const terminal = await startNovelContinuityReviewAttempt(db, startInput(fixture));

    expect(terminal).toMatchObject({
      status: 'terminal',
      runId: started.runId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      attemptNo: 1,
      passed: false,
      issueCount: 1,
      provider: 'mock',
      model: 'mock-model',
    });
    if (terminal.status !== 'terminal') {
      throw new Error('期望 terminal');
    }
    expect(terminal.issues).toEqual([issue()]);
    expect(await readRun(started.runId)).toEqual(before);
    expect(await countRuns(fixture)).toBe(1);
  });

  it('4. 已有 running：busy，不覆盖 owner / token / lease', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error(`期望 running，实际 ${started.status}`);
    }
    const before = await readRun(started.runId);

    const busy = await startNovelContinuityReviewAttempt(
      db,
      startInput(fixture, { writerWorkerId: 'worker-other' }),
    );

    expect(busy).toEqual({ status: 'busy', runId: started.runId, attemptNo: 1 });
    expect(await readRun(started.runId)).toEqual(before);
    expect(before).toMatchObject({ lockedBy: 'worker-start', attemptToken: started.attemptToken });
  });

  it('5. 并发 start 同一 candidate + digest：只一条 run、同一 runId、attempt 1', async () => {
    const fixture = await seedCandidate();

    const results = await Promise.all([
      startNovelContinuityReviewAttempt(db, startInput(fixture, { writerWorkerId: 'worker-a' })),
      startNovelContinuityReviewAttempt(db, startInput(fixture, { writerWorkerId: 'worker-b' })),
    ]);

    const statuses = results.map((result) => result.status).sort();
    expect(statuses).toEqual(['busy', 'running']);
    const runIds = new Set(results.map((result) => result.runId));
    expect(runIds.size).toBe(1);
    expect(results.map((result) => result.attemptNo)).toEqual([1, 1]);
    expect(await countRuns(fixture)).toBe(1);
  });

  it('6. start 跨作者 / 跨候选 / 非 candidate / 非法 maxChapters：稳定错误且零写入', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();

    const cases: Array<{ patch: StartInputOptions; code: string }> = [
      { patch: { authorId: otherAuthorId }, code: 'NOVEL_STORY_BIBLE_NOT_FOUND' },
      { patch: { chapterId: other.chapterId }, code: 'CHAPTER_CANDIDATE_NOT_FOUND' },
      { patch: { candidateId: other.candidateId }, code: 'CHAPTER_CANDIDATE_NOT_FOUND' },
      { patch: { provider: '   ' }, code: 'TASK_INPUT_INVALID' },
      { patch: { model: '' }, code: 'TASK_INPUT_INVALID' },
      { patch: { maxChapters: 0 }, code: 'VALIDATION_FAILED' },
      { patch: { maxChapters: 1.5 }, code: 'VALIDATION_FAILED' },
    ];
    for (const entry of cases) {
      const error = await startNovelContinuityReviewAttempt(
        db,
        startInput(fixture, entry.patch),
      ).catch((caught: unknown) => caught);
      expect((error as { code?: string }).code, JSON.stringify(entry.patch)).toBe(entry.code);
    }

    await tamperWithDisabledTriggers(db, ['chapter_candidates'], async (tx) => {
      await tx.$executeRawUnsafe(
        'UPDATE "chapter_candidates" SET "status" = $2 WHERE "id" = $1::uuid',
        fixture.candidateId,
        'adopted',
      );
    });
    const error = await startNovelContinuityReviewAttempt(db, startInput(fixture)).catch(
      (caught: unknown) => caught,
    );
    expect((error as { code?: string }).code).toBe('CHAPTER_CANDIDATE_NOT_FOUND');

    expect(await countRuns(fixture)).toBe(0);
    expect(await countRuns(other)).toBe(0);
  });

  it('7. 正文 / Story Memory / refs 变化生成不同 digest；键序不影响 input digest', async () => {
    const fixture = await seedCandidate();
    const prepared = await prepareNovelChapterCandidateContinuityInput(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
    });
    const sourceDigest = buildSourceRevisionsDigest(prepared);
    const base = buildInputDigest(prepared, sourceDigest);

    const reordered = reorderKeys(prepared) as PreparedNovelContinuityCandidate;
    expect(buildInputDigest(reordered, sourceDigest)).toBe(base);
    expect(buildSourceRevisionsDigest(reordered)).toBe(sourceDigest);

    const draftChanged: PreparedNovelContinuityCandidate = {
      ...prepared,
      continuityInput: {
        ...prepared.continuityInput,
        draft: `${prepared.continuityInput.draft}另加一句`,
      },
    };
    expect(buildInputDigest(draftChanged, sourceDigest)).not.toBe(base);

    const firstNode = prepared.snapshot.storyBibleNodes[0];
    if (firstNode === undefined) {
      throw new Error('Story Memory 快照缺少 Story Bible 节点');
    }
    const memoryChanged: PreparedNovelContinuityCandidate = {
      ...prepared,
      snapshot: {
        ...prepared.snapshot,
        storyBibleNodes: [
          { ...firstNode, body: `${firstNode.body}变化` },
          ...prepared.snapshot.storyBibleNodes.slice(1),
        ],
      },
    };
    expect(buildInputDigest(memoryChanged, sourceDigest)).not.toBe(base);

    const firstRevision = prepared.snapshot.sourceRevisions[0];
    if (firstRevision === undefined) {
      throw new Error('Story Memory 快照缺少 source revision');
    }
    const refsChanged: PreparedNovelContinuityCandidate = {
      ...prepared,
      snapshot: {
        ...prepared.snapshot,
        sourceRevisions: [
          { ...firstRevision, revisionNo: firstRevision.revisionNo + 1 },
          ...prepared.snapshot.sourceRevisions.slice(1),
        ],
      },
    };
    const refsDigest = buildSourceRevisionsDigest(refsChanged);
    expect(refsDigest).not.toBe(sourceDigest);
    expect(buildInputDigest(refsChanged, refsDigest)).not.toBe(base);
  });

  it('8. 不同候选（不同 digest）各自可 start，同输入仍复用同一 run', async () => {
    const fixture = await seedCandidate();
    const first = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (first.status !== 'running') {
      throw new Error('期望 running');
    }
    const second = await seedCandidateOnChapter(
      fixture.chain,
      fixture.chapterId,
      authorId,
      `${C1_LONG_TEXT}另一版候选正文`,
    );

    const other = await startNovelContinuityReviewAttempt(
      db,
      startInput(fixture, { candidateId: second.candidateId }),
    );
    if (other.status !== 'running') {
      throw new Error('期望 running');
    }
    expect(other.runId).not.toBe(first.runId);
    expect((await readRun(first.runId)).inputDigest).not.toBe(
      (await readRun(other.runId)).inputDigest,
    );
    expect(await countRuns(fixture)).toBe(1);

    const again = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    expect(again).toEqual({ status: 'busy', runId: first.runId, attemptNo: 1 });
  });

  it('9. success passed=true：running → succeeded、0 issue、清锁', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }

    const record = await completeNovelContinuityReviewAttemptSuccess(db, {
      authorId,
      runId: started.runId,
      writerWorkerId: 'worker-start',
      expectedAttemptNo: 1,
      expectedAttemptToken: started.attemptToken,
      passed: true,
      memoryTruncated: true,
      issues: [],
      provider: 'mock',
      model: 'mock-final',
    });

    expect(record).toMatchObject({
      runId: started.runId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      status: 'succeeded',
      attemptNo: 1,
      attemptToken: started.attemptToken,
      passed: true,
      memoryTruncated: true,
      issueCount: 0,
      issues: [],
      provider: 'mock',
      model: 'mock-final',
    });
    expect(record.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Object.keys(record)).not.toContain('leaseUntil');
    expect(Object.keys(record)).not.toContain('lockedBy');

    const row = await readRun(started.runId);
    expect(row).toMatchObject({
      status: 'succeeded',
      passed: true,
      issueCount: 0,
      memoryTruncated: true,
      lockedBy: null,
      leaseUntil: null,
      heartbeatAt: null,
      errorCode: null,
      provider: 'mock',
      model: 'mock-final',
    });
    expect(row.finishedAt).toBe(record.finishedAt);
    expect(await countIssues(started.runId)).toBe(0);
  });

  it('10. success passed=false：N 条 issue 与 issue_count 严格一致，按 ordinal 读回', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    const issues = [
      issue({ severity: 'high', category: 'power', evidence: '一击碎石。' }),
      issue({ severity: 'low', category: 'foreshadow', relatedChapterNos: [fixture.chapterNo] }),
      issue({ severity: 'medium', category: 'item' }),
    ];

    const record = await completeNovelContinuityReviewAttemptSuccess(db, {
      authorId,
      runId: started.runId,
      writerWorkerId: 'worker-start',
      expectedAttemptNo: 1,
      expectedAttemptToken: started.attemptToken,
      passed: false,
      memoryTruncated: false,
      issues,
      provider: 'mock',
      model: 'mock-model',
    });

    expect(record.issueCount).toBe(3);
    const row = await readRun(started.runId);
    expect(row).toMatchObject({ status: 'succeeded', passed: false, issueCount: 3 });

    const stored = await db.$queryRawUnsafe<
      Array<{ ordinal: number; severity: string; category: string; relatedChapterNos: number[] }>
    >(
      `SELECT "ordinal", "severity", "category",
              "related_chapter_nos" AS "relatedChapterNos"
         FROM "novel_continuity_review_issues"
        WHERE "run_id" = $1::uuid ORDER BY "ordinal" ASC`,
      started.runId,
    );
    expect(stored).toEqual([
      { ordinal: 0, severity: 'high', category: 'power', relatedChapterNos: [] },
      {
        ordinal: 1,
        severity: 'low',
        category: 'foreshadow',
        relatedChapterNos: [fixture.chapterNo],
      },
      { ordinal: 2, severity: 'medium', category: 'item', relatedChapterNos: [] },
    ]);
  });

  it('11. completion fence 任一不符 / 非法结论：LEASE_LOST 或 TASK_INPUT_INVALID，零写入', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    const before = await readRun(started.runId);
    const base = {
      authorId,
      runId: started.runId,
      writerWorkerId: 'worker-start',
      expectedAttemptNo: 1,
      expectedAttemptToken: started.attemptToken,
      passed: true,
      memoryTruncated: false,
      issues: [] as readonly NovelContinuityIssue[],
      provider: 'mock',
      model: 'mock-model',
    };

    const lost = [
      { ...base, writerWorkerId: 'worker-other' },
      { ...base, expectedAttemptNo: 2 },
      { ...base, expectedAttemptToken: randomUUID() },
      { ...base, authorId: otherAuthorId },
      { ...base, runId: randomUUID() },
    ];
    for (const input of lost) {
      await expect(completeNovelContinuityReviewAttemptSuccess(db, input)).rejects.toMatchObject({
        code: 'NOVEL_RUN_LEASE_LOST',
      });
    }

    const invalid = [
      { ...base, passed: true, issues: [issue()] },
      { ...base, passed: false, issues: [] },
      { ...base, passed: false, issues: Array.from({ length: 21 }, () => issue()) },
      { ...base, expectedAttemptNo: 0 },
      { ...base, expectedAttemptToken: 'not-a-uuid' },
      { ...base, provider: '  ' },
    ];
    for (const input of invalid) {
      await expect(completeNovelContinuityReviewAttemptSuccess(db, input)).rejects.toMatchObject({
        code: 'TASK_INPUT_INVALID',
      });
    }

    expect(await readRun(started.runId)).toEqual(before);
    expect(await countIssues(started.runId)).toBe(0);
  });

  it('12. stale attempt 不覆盖 takeover 后的新 attempt', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    await tamperWithDisabledTriggers(db, ['novel_continuity_review_runs'], async (tx) => {
      await tx.$executeRawUnsafe(
        `UPDATE "novel_continuity_review_runs"
            SET "started_at" = clock_timestamp() - interval '1 hour',
                "heartbeat_at" = clock_timestamp() - interval '30 minutes',
                "lease_until" = clock_timestamp() - interval '10 minutes'
          WHERE "id" = $1::uuid`,
        started.runId,
      );
    });
    const taken = await takeoverExpiredNovelContinuityReviewAttempt(db, {
      authorId,
      runId: started.runId,
      workerId: 'worker-new',
      expectedWorkerId: 'worker-start',
      expectedAttemptNo: 1,
      expectedAttemptToken: started.attemptToken,
    });
    expect(taken.attemptNo).toBe(2);

    await expect(
      completeNovelContinuityReviewAttemptSuccess(db, {
        authorId,
        runId: started.runId,
        writerWorkerId: 'worker-start',
        expectedAttemptNo: 1,
        expectedAttemptToken: started.attemptToken,
        passed: true,
        memoryTruncated: false,
        issues: [],
        provider: 'mock',
        model: 'mock-model',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    expect(await readRun(started.runId)).toMatchObject({
      status: 'running',
      attemptNo: 2,
      lockedBy: 'worker-new',
      attemptToken: taken.attemptToken,
    });

    await completeNovelContinuityReviewAttemptSuccess(db, {
      authorId,
      runId: started.runId,
      writerWorkerId: 'worker-new',
      expectedAttemptNo: 2,
      expectedAttemptToken: taken.attemptToken,
      passed: true,
      memoryTruncated: false,
      issues: [],
      provider: 'mock',
      model: 'mock-model',
    });
    expect(await readRun(started.runId)).toMatchObject({
      status: 'succeeded',
      attemptNo: 2,
      passed: true,
      lockedBy: null,
    });
  });

  it('13. issue 写入异常：整事务回滚，run 仍 running 且无残留 issue', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    const before = await readRun(started.runId);

    await db.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION "aaa_c1ddcc_block_issue_fn"() RETURNS trigger AS $$
       BEGIN
         RAISE EXCEPTION 'c1ddcc 模拟 issue 写入异常'
           USING ERRCODE = 'restrict_violation';
       END;
       $$ LANGUAGE plpgsql`,
    );
    await db.$executeRawUnsafe(
      `CREATE TRIGGER "aaa_c1ddcc_block_issue"
         BEFORE INSERT ON "novel_continuity_review_issues"
         FOR EACH ROW
         WHEN (NEW."run_id" = '${started.runId}'::uuid AND NEW."ordinal" = 1)
         EXECUTE FUNCTION "aaa_c1ddcc_block_issue_fn"()`,
    );

    try {
      await expect(
        completeNovelContinuityReviewAttemptSuccess(db, {
          authorId,
          runId: started.runId,
          writerWorkerId: 'worker-start',
          expectedAttemptNo: 1,
          expectedAttemptToken: started.attemptToken,
          passed: false,
          memoryTruncated: false,
          issues: [issue(), issue({ severity: 'high' })],
          provider: 'mock',
          model: 'mock-model',
        }),
      ).rejects.toThrow(/c1ddcc 模拟 issue 写入异常/);
    } finally {
      await db.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS "aaa_c1ddcc_block_issue" ON "novel_continuity_review_issues"',
      );
      await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS "aaa_c1ddcc_block_issue_fn"()');
    }

    expect(await readRun(started.runId)).toEqual(before);
    expect(await countIssues(started.runId)).toBe(0);
    await expectNoTemporaryObjects('aaa_c1ddcc_block_issue', 'aaa_c1ddcc_block_issue_fn');

    const record = await completeNovelContinuityReviewAttemptSuccess(db, {
      authorId,
      runId: started.runId,
      writerWorkerId: 'worker-start',
      expectedAttemptNo: 1,
      expectedAttemptToken: started.attemptToken,
      passed: false,
      memoryTruncated: false,
      issues: [issue(), issue({ severity: 'high' })],
      provider: 'mock',
      model: 'mock-model',
    });
    expect(record.issueCount).toBe(2);
    expect(await countIssues(started.runId)).toBe(2);
  });

  it('14. start / completion 不产生业务表 / audit / task_contexts / llm_call_logs 副作用', async () => {
    const fixture = await seedCandidate();
    const before = await sideEffectSnapshot(fixture);

    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    await completeNovelContinuityReviewAttemptSuccess(db, {
      authorId,
      runId: started.runId,
      writerWorkerId: 'worker-start',
      expectedAttemptNo: 1,
      expectedAttemptToken: started.attemptToken,
      passed: false,
      memoryTruncated: false,
      issues: [issue()],
      provider: 'mock',
      model: 'mock-model',
    });

    expect(await sideEffectSnapshot(fixture)).toEqual(before);
  });

  it('15. 安全 DTO 与数据库行不泄漏正文 / digest / source JSON / prompt / raw', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    const startDto = JSON.stringify(started);
    for (const forbidden of [
      C1_LONG_TEXT,
      '候选正文',
      'inputDigest',
      'sourceRevisions',
      'digest',
      'prompt',
      'messages',
    ]) {
      expect(startDto).not.toContain(forbidden);
    }

    const record = await completeNovelContinuityReviewAttemptSuccess(db, {
      authorId,
      runId: started.runId,
      writerWorkerId: 'worker-start',
      expectedAttemptNo: 1,
      expectedAttemptToken: started.attemptToken,
      passed: false,
      memoryTruncated: false,
      issues: [issue()],
      provider: 'mock',
      model: 'mock-model',
    });
    const successDto = JSON.stringify(record);
    for (const forbidden of [
      C1_LONG_TEXT,
      '候选正文',
      'inputDigest',
      'sourceRevisions',
      'digest',
      'prompt',
      'messages',
      'lease',
      'locked',
    ]) {
      expect(successDto).not.toContain(forbidden);
    }

    const rows = await db.$queryRawUnsafe<Array<{ runJson: string; issueJson: string }>>(
      `SELECT (SELECT row_to_json(r)::text FROM "novel_continuity_review_runs" r
                WHERE r."id" = $1::uuid) AS "runJson",
              (SELECT row_to_json(i)::text FROM "novel_continuity_review_issues" i
                WHERE i."run_id" = $1::uuid) AS "issueJson"`,
      started.runId,
    );
    const stored = `${rows[0]?.runJson ?? ''}${rows[0]?.issueJson ?? ''}`;
    expect(stored).not.toContain(C1_LONG_TEXT);
    expect(stored).not.toContain('候选正文');
    expect(stored).not.toContain('messages');
    expect(stored).toContain('"locked_by":null');
    expect(stored).toContain('"lease_until":null');
  });

  it('16. exact-count / append-only / succeeded 终态仍成立', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, startInput(fixture));
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    await completeNovelContinuityReviewAttemptSuccess(db, {
      authorId,
      runId: started.runId,
      writerWorkerId: 'worker-start',
      expectedAttemptNo: 1,
      expectedAttemptToken: started.attemptToken,
      passed: false,
      memoryTruncated: false,
      issues: [issue()],
      provider: 'mock',
      model: 'mock-model',
    });

    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_review_issues"
           ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
            "severity", "category", "evidence", "explanation", "suggestion")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 1, 'low', 'timeline',
                 'e', 'x', 'y')`,
        randomUUID(),
        started.runId,
        fixture.chain.workId,
        fixture.chapterId,
        fixture.candidateId,
      ),
    ).rejects.toThrow(/必须小于 issue_count（1）/);
    await expect(
      db.$executeRawUnsafe(
        'UPDATE "novel_continuity_review_runs" SET "provider" = $2 WHERE "id" = $1::uuid',
        started.runId,
        'other',
      ),
    ).rejects.toThrow(/已成功的 continuity review run 不可再修改/);
    await expect(
      db.$executeRawUnsafe(
        'UPDATE "novel_continuity_review_issues" SET "severity" = $1 WHERE "run_id" = $2::uuid',
        'low',
        started.runId,
      ),
    ).rejects.toThrow(/不可修改或删除/);
    await expect(
      db.$executeRawUnsafe(
        'DELETE FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid',
        started.runId,
      ),
    ).rejects.toThrow(/不可修改或删除/);

    expect(await countIssues(started.runId)).toBe(1);
    expect(await readRun(started.runId)).toMatchObject({ status: 'succeeded', issueCount: 1 });
  });
});

/** 用 failed 行自带的 fence 显式 claim 一次，再 start 观察 busy。 */
async function startAfterClaim(
  fixture: Fixture,
  runId: string,
  failed: RunRow,
): Promise<{ status: string; runId: string; attemptNo: number }> {
  const claimed = await claimNovelContinuityReviewRetry(db, {
    authorId,
    runId,
    workerId: 'worker-retry',
    expectedAttemptNo: failed.attemptNo,
    expectedAttemptToken: failed.attemptToken,
    leaseMs: CONTINUITY_REVIEW_LEASE_MS,
  });
  expect(claimed.attemptNo).toBe(2);
  const again = await startNovelContinuityReviewAttempt(
    db,
    startInput(fixture, { writerWorkerId: 'worker-other' }),
  );
  return { status: again.status, runId: again.runId, attemptNo: again.attemptNo };
}
