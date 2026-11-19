/**
 * C1-D-D-D-A：Continuity review Provider 执行编排（真实 PostgreSQL）。
 *
 * 覆盖四态、单一 prepared 快照、Provider 0/1 次、成功 / 失败终结、
 * 错误码映射、lease 丢失与并发。
 */

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { NovelContinuityIssue } from '../src/novel/continuity-agent.js';
import {
  executeNovelContinuityReviewAttempt,
  retryNovelContinuityReviewAttemptFromPrepared,
} from '../src/novel/continuity-review-execution.js';
import { startNovelContinuityReviewAttempt } from '../src/novel/continuity-review-attempts.js';
import {
  failNovelContinuityReviewAttempt,
  readNovelContinuityReviewLifecycle,
  takeoverExpiredNovelContinuityReviewAttempt,
} from '../src/novel/continuity-review-lifecycle.js';
import { prepareNovelChapterCandidateContinuityInput } from '../src/novel/continuity-service.js';
import { ModelProviderError, type ModelProvider, type ModelUsage } from '../src/model-types.js';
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
  const candidateId = await seedCandidateOnChapter(chain, chapter.chapterId, owner);
  return {
    chain,
    chapterId: chapter.chapterId,
    chapterNo: chapter.chapterNo,
    candidateId,
  };
}

/** 在已有章节上追加任务 + 合同 + 候选；不同正文即不同 digest。 */
async function seedCandidateOnChapter(
  chain: C1WorkChain,
  chapterId: string,
  owner: string,
  content = `${C1_LONG_TEXT}候选正文`,
): Promise<string> {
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
  return candidate.id;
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

interface StubProvider {
  readonly provider: ModelProvider;
  readonly calls: () => number;
}

interface StubOptions {
  readonly delayMs?: number;
  readonly fail?: Error;
  readonly onCall?: () => Promise<void>;
  readonly resultIdentity?: { readonly provider: string; readonly model: string };
  readonly name?: string;
  readonly defaultModel?: string;
  readonly usage?: { readonly promptTokens: number; readonly completionTokens: number };
  readonly rawUsage?: unknown;
  readonly latencyMs?: number;
}

function stubProvider(respond: () => unknown, options: StubOptions = {}): StubProvider {
  let calls = 0;
  const identity = options.resultIdentity ?? { provider: 'stub', model: 'stub-model' };
  const provider: ModelProvider = {
    name: options.name ?? 'stub',
    defaultModel: options.defaultModel ?? 'stub-model',
    async generateJson() {
      calls += 1;
      if (options.delayMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
      if (options.onCall !== undefined) {
        await options.onCall();
      }
      if (options.fail !== undefined) {
        throw options.fail;
      }
      return {
        json: respond(),
        provider: identity.provider,
        model: identity.model,
        usage: (Object.prototype.hasOwnProperty.call(options, 'rawUsage')
          ? options.rawUsage
          : (options.usage ?? {
              promptTokens: 11,
              completionTokens: 7,
            })) as ModelUsage,
        latencyMs: options.latencyMs ?? 3,
      };
    },
    async generateText(): Promise<never> {
      throw new Error('stub 不支持 generateText');
    },
  };
  return { provider, calls: () => calls };
}

function executeInput(
  fixture: Fixture,
  provider: ModelProvider,
  overrides: {
    readonly authorId?: string;
    readonly chapterId?: string;
    readonly candidateId?: string;
    readonly maxChapters?: number;
    readonly writerWorkerId?: string;
    readonly retryFailed?: boolean;
  } = {},
) {
  return {
    authorId: overrides.authorId ?? authorId,
    workId: fixture.chain.workId,
    chapterId: overrides.chapterId ?? fixture.chapterId,
    candidateId: overrides.candidateId ?? fixture.candidateId,
    ...(overrides.maxChapters === undefined ? {} : { maxChapters: overrides.maxChapters }),
    ...(overrides.retryFailed === undefined ? {} : { retryFailed: overrides.retryFailed }),
    provider,
    writerWorkerId: overrides.writerWorkerId ?? 'worker-exec',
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
  readonly inputDigest: string;
  readonly sourceRevisionsDigest: string;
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
            "input_digest" AS "inputDigest",
            "source_revisions_digest" AS "sourceRevisionsDigest"
       FROM "novel_continuity_review_runs" WHERE "id" = $1::uuid`,
    runId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('run 不存在');
  }
  return { ...row, attemptToken: row.attemptToken.toLowerCase() };
}

async function countRunsByWork(workId: string): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM "novel_continuity_review_runs" WHERE "work_id" = $1::uuid',
    workId,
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
    db.taskContext.count(),
    db.llmCallLog.count(),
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

/** 把当前 running attempt 的租约拨到过去，再由 worker-new 接管。 */
async function forceTakeover(candidateId: string): Promise<void> {
  const rows = await db.$queryRawUnsafe<
    Array<{ runId: string; attemptNo: number; attemptToken: string; lockedBy: string }>
  >(
    `SELECT "id" AS "runId", "attempt_no" AS "attemptNo",
            "attempt_token" AS "attemptToken", "locked_by" AS "lockedBy"
       FROM "novel_continuity_review_runs"
      WHERE "candidate_id" = $1::uuid AND "status" = 'running'`,
    candidateId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('没有 running run');
  }
  await tamperWithDisabledTriggers(db, ['novel_continuity_review_runs'], async (tx) => {
    await tx.$executeRawUnsafe(
      `UPDATE "novel_continuity_review_runs"
          SET "started_at" = clock_timestamp() - interval '1 hour',
              "heartbeat_at" = clock_timestamp() - interval '30 minutes',
              "lease_until" = clock_timestamp() - interval '10 minutes'
        WHERE "id" = $1::uuid`,
      row.runId,
    );
  });
  await takeoverExpiredNovelContinuityReviewAttempt(db, {
    authorId,
    runId: row.runId,
    workerId: 'worker-new',
    expectedWorkerId: row.lockedBy,
    expectedAttemptNo: row.attemptNo,
    expectedAttemptToken: row.attemptToken,
  });
}

/** 用旧 Provider 身份制造 attempt 1 failed，返回 runId。 */
async function createFailedAttempt(
  fixture: Fixture,
  candidateId = fixture.candidateId,
): Promise<string> {
  const failing = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
    fail: new ModelProviderError('MODEL_TIMEOUT', '第一次执行失败'),
    name: 'old-provider',
    defaultModel: 'old-model',
  });
  await expect(
    executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, failing.provider, { candidateId }),
    ),
  ).rejects.toMatchObject({ code: 'MODEL_TIMEOUT' });

  const rows = await db.$queryRawUnsafe<Array<{ runId: string }>>(
    'SELECT "id" AS "runId" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
    candidateId,
  );
  const runId = rows[0]?.runId;
  if (runId === undefined) {
    throw new Error('没有 failed run');
  }
  return runId;
}

/** 非法遥测统一固定安全错误，不携带原始 usage / 额外字段 / callMetadata。 */
function expectInvalidTelemetry(caught: unknown): void {
  expect(caught).toBeInstanceOf(ModelProviderError);
  expect((caught as { code?: string }).code).toBe('MODEL_INVALID_RESPONSE');
  expect((caught as Error).message).toBe('模型调用遥测不合法');
  expect((caught as { callMetadata?: unknown }).callMetadata).toBeUndefined();
}

async function executeWithRawUsage(
  fixture: Fixture,
  candidateId: string,
  options: StubOptions,
): Promise<{ caught: unknown; stub: StubProvider }> {
  const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), options);
  const caught = await executeNovelContinuityReviewAttempt(
    db,
    executeInput(fixture, stub.provider, { candidateId }),
  ).catch((error: unknown) => error);
  return { caught, stub };
}

async function failedRunIdFor(candidateId: string): Promise<string> {
  const rows = await db.$queryRawUnsafe<Array<{ runId: string }>>(
    'SELECT "id" AS "runId" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
    candidateId,
  );
  const runId = rows[0]?.runId;
  if (runId === undefined) {
    throw new Error('没有 run');
  }
  return runId;
}

describe('Continuity review execution（C1-D-D-D-A）', () => {
  it('1. 新 run + passed=true：Provider 1 次、succeeded、0 issue、清锁、实际身份落库', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      resultIdentity: { provider: 'gateway', model: 'gateway-model' },
    });

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    );

    expect(result).toMatchObject({
      status: 'succeeded',
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      attemptNo: 1,
      passed: true,
      issueCount: 0,
      issues: [],
      provider: 'gateway',
      model: 'gateway-model',
    });
    expect(stub.calls()).toBe(1);
    expect(await countRunsByWork(fixture.chain.workId)).toBe(1);

    const row = await readRun(result.runId);
    expect(row).toMatchObject({
      status: 'succeeded',
      passed: true,
      issueCount: 0,
      lockedBy: null,
      leaseUntil: null,
      heartbeatAt: null,
      provider: 'gateway',
      model: 'gateway-model',
    });
    expect(row.inputDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(await countIssues(result.runId)).toBe(0);
  });

  it('2. 新 run + passed=false：N 条 issue 精确落库且 ordinal 连续', async () => {
    const fixture = await seedCandidate();
    const issues = [
      issue({ severity: 'high', category: 'power' }),
      issue({ severity: 'low', category: 'foreshadow' }),
      issue({ severity: 'medium', category: 'item' }),
    ];
    const stub = stubProvider(() => ({ passed: false, memoryTruncated: false, issues }));

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    );

    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }
    expect(result.passed).toBe(false);
    expect(result.issueCount).toBe(3);
    expect(result.issues).toEqual(issues);
    expect(await countIssues(result.runId)).toBe(3);

    const stored = await db.$queryRawUnsafe<Array<{ ordinal: number; severity: string }>>(
      `SELECT "ordinal", "severity" FROM "novel_continuity_review_issues"
        WHERE "run_id" = $1::uuid ORDER BY "ordinal" ASC`,
      result.runId,
    );
    expect(stored).toEqual([
      { ordinal: 0, severity: 'high' },
      { ordinal: 1, severity: 'low' },
      { ordinal: 2, severity: 'medium' },
    ]);
  });

  it('3. 已有 succeeded：terminal、Provider 0 次、逐字段零写入', async () => {
    const fixture = await seedCandidate();
    const first = stubProvider(() => ({
      passed: false,
      memoryTruncated: false,
      issues: [issue()],
    }));
    const created = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, first.provider),
    );
    if (created.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }
    const before = await readRun(created.runId);

    const second = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const again = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, second.provider),
    );

    expect(again).toMatchObject({
      status: 'terminal',
      runId: created.runId,
      attemptNo: 1,
      passed: false,
      issueCount: 1,
    });
    if (again.status !== 'terminal') {
      throw new Error('期望 terminal');
    }
    expect(again.issues).toEqual([issue()]);
    expect(second.calls()).toBe(0);
    expect(await readRun(created.runId)).toEqual(before);
    expect(await countRunsByWork(fixture.chain.workId)).toBe(1);
  });

  it('4. 已有 running：busy、Provider 0 次、owner / token / lease 不变', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: 'manual',
      model: 'manual-model',
      writerWorkerId: 'worker-owner',
    });
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    const before = await readRun(started.runId);

    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    );

    expect(result).toEqual({ status: 'busy', runId: started.runId, attemptNo: 1 });
    expect(stub.calls()).toBe(0);
    expect(await readRun(started.runId)).toEqual(before);
    expect(before).toMatchObject({
      lockedBy: 'worker-owner',
      provider: 'manual',
      model: 'manual-model',
    });
  });

  it('5. 已有 failed：retry_required、Provider 0 次、attempt 不自动 +1', async () => {
    const fixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: 'manual',
      model: 'manual-model',
      writerWorkerId: 'worker-owner',
    });
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    await failNovelContinuityReviewAttempt(db, {
      authorId,
      runId: started.runId,
      workerId: 'worker-owner',
      expectedAttemptNo: 1,
      expectedAttemptToken: started.attemptToken,
      errorCode: 'PROVIDER_ERROR',
    });

    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    );

    expect(result).toEqual({ status: 'retry_required', runId: started.runId, attemptNo: 1 });
    expect(stub.calls()).toBe(0);
    expect(await readRun(started.runId)).toMatchObject({
      status: 'failed',
      attemptNo: 1,
      errorCode: 'PROVIDER_ERROR',
    });
    expect(await countRunsByWork(fixture.chain.workId)).toBe(1);
  });

  it('6. 并发 execute 同 candidate + digest：只一条 run、Provider 最多 1 次', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      delayMs: 200,
    });

    const results = await Promise.all([
      executeNovelContinuityReviewAttempt(
        db,
        executeInput(fixture, stub.provider, { writerWorkerId: 'worker-a' }),
      ),
      executeNovelContinuityReviewAttempt(
        db,
        executeInput(fixture, stub.provider, { writerWorkerId: 'worker-b' }),
      ),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual(['busy', 'succeeded']);
    expect(new Set(results.map((result) => result.runId)).size).toBe(1);
    expect(stub.calls()).toBe(1);
    expect(await countRunsByWork(fixture.chain.workId)).toBe(1);
  });

  it('7. 不同 candidates：各自 execute，互不覆盖', async () => {
    const fixture = await seedCandidate();
    const secondCandidateId = await seedCandidateOnChapter(
      fixture.chain,
      fixture.chapterId,
      authorId,
      `${C1_LONG_TEXT}另一版候选正文`,
    );
    const first = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const second = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));

    const a = await executeNovelContinuityReviewAttempt(db, executeInput(fixture, first.provider));
    const b = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, second.provider, { candidateId: secondCandidateId }),
    );

    expect(a.status).toBe('succeeded');
    expect(b.status).toBe('succeeded');
    expect(a.runId).not.toBe(b.runId);
    expect(first.calls()).toBe(1);
    expect(second.calls()).toBe(1);
    expect(await countRunsByWork(fixture.chain.workId)).toBe(2);
    expect((await readRun(a.runId)).inputDigest).not.toBe((await readRun(b.runId)).inputDigest);
  });

  it('8. 输入门禁失败：稳定错误、Provider 0 次、零 run', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();

    const cases = [
      { patch: { authorId: otherAuthorId }, code: 'NOVEL_STORY_BIBLE_NOT_FOUND' },
      { patch: { chapterId: other.chapterId }, code: 'CHAPTER_CANDIDATE_NOT_FOUND' },
      { patch: { candidateId: other.candidateId }, code: 'CHAPTER_CANDIDATE_NOT_FOUND' },
      { patch: { maxChapters: 0 }, code: 'VALIDATION_FAILED' },
    ];
    for (const entry of cases) {
      const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
      const error = await executeNovelContinuityReviewAttempt(
        db,
        executeInput(fixture, stub.provider, entry.patch),
      ).catch((caught: unknown) => caught);
      expect((error as { code?: string }).code, JSON.stringify(entry.patch)).toBe(entry.code);
      expect(stub.calls()).toBe(0);
    }

    await tamperWithDisabledTriggers(db, ['chapter_candidates'], async (tx) => {
      await tx.$executeRawUnsafe(
        'UPDATE "chapter_candidates" SET "status" = $2 WHERE "id" = $1::uuid',
        fixture.candidateId,
        'adopted',
      );
    });
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const error = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    ).catch((caught: unknown) => caught);
    expect((error as { code?: string }).code).toBe('CHAPTER_CANDIDATE_NOT_FOUND');
    expect(stub.calls()).toBe(0);
    expect(await countRunsByWork(fixture.chain.workId)).toBe(0);
    expect(await countRunsByWork(other.chain.workId)).toBe(0);
  });

  it('9. Provider 网络 / 超时类错误：run failed 固定安全码，原错误重抛', async () => {
    const fixture = await seedCandidate();
    const codes = [
      'MODEL_TIMEOUT',
      'MODEL_NETWORK_ERROR',
      'MODEL_HTTP_ERROR',
      'MODEL_INVALID_RESPONSE',
    ] as const;

    for (const [index, code] of codes.entries()) {
      const candidateId = await seedCandidateOnChapter(
        fixture.chain,
        fixture.chapterId,
        authorId,
        `${C1_LONG_TEXT}失败候选 ${index}`,
      );
      const failure = new ModelProviderError(code, 'provider 调用失败');
      const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
        fail: failure,
      });

      const caught = await executeNovelContinuityReviewAttempt(
        db,
        executeInput(fixture, stub.provider, { candidateId }),
      ).catch((error: unknown) => error);

      expect(caught).toBe(failure);
      expect(stub.calls()).toBe(1);

      const rows = await db.$queryRawUnsafe<Array<{ runId: string }>>(
        'SELECT "id" AS "runId" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
        candidateId,
      );
      const runId = rows[0]?.runId as string;
      expect(await readRun(runId)).toMatchObject({
        status: 'failed',
        attemptNo: 1,
        errorCode: code,
        passed: null,
        issueCount: 0,
        lockedBy: null,
        provider: 'stub',
        model: 'stub-model',
      });
      expect(await countIssues(runId)).toBe(0);
    }
  });

  it('10. Agent 输出校验失败：failed AGENT_OUTPUT_INVALID，无 issue / raw', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true }));

    const caught = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    ).catch((error: unknown) => error);

    expect((caught as { code?: string }).code).toBe('AGENT_OUTPUT_INVALID');
    expect(stub.calls()).toBe(1);

    const rows = await db.$queryRawUnsafe<Array<{ runId: string }>>(
      'SELECT "id" AS "runId" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
      fixture.candidateId,
    );
    const runId = rows[0]?.runId as string;
    expect(await readRun(runId)).toMatchObject({
      status: 'failed',
      errorCode: 'AGENT_OUTPUT_INVALID',
      passed: null,
      issueCount: 0,
      lockedBy: null,
    });
    expect(await countIssues(runId)).toBe(0);
  });

  it('11. 未知异常：failed WORKFLOW_STEP_FAILED，原异常重抛且 DB 无原文', async () => {
    const fixture = await seedCandidate();
    const failure = new Error('boom-secret');
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      fail: failure,
    });

    const caught = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    ).catch((error: unknown) => error);

    expect(caught).toBe(failure);
    const rows = await db.$queryRawUnsafe<Array<{ runId: string }>>(
      'SELECT "id" AS "runId" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
      fixture.candidateId,
    );
    const runId = rows[0]?.runId as string;
    expect(await readRun(runId)).toMatchObject({
      status: 'failed',
      errorCode: 'WORKFLOW_STEP_FAILED',
      passed: null,
      issueCount: 0,
    });

    const raw = await db.$queryRawUnsafe<Array<{ j: string }>>(
      'SELECT row_to_json(r)::text AS "j" FROM "novel_continuity_review_runs" r WHERE "id" = $1::uuid',
      runId,
    );
    expect(raw[0]?.j ?? '').not.toContain('boom-secret');
  });

  it('12. Provider 成功后 completion 前被 takeover：LEASE_LOST，新 attempt 不被旧结果覆盖', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      onCall: async () => {
        await forceTakeover(fixture.candidateId);
      },
    });

    await expect(
      executeNovelContinuityReviewAttempt(db, executeInput(fixture, stub.provider)),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    expect(stub.calls()).toBe(1);

    const rows = await db.$queryRawUnsafe<Array<{ runId: string }>>(
      'SELECT "id" AS "runId" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
      fixture.candidateId,
    );
    const runId = rows[0]?.runId as string;
    expect(await readRun(runId)).toMatchObject({
      status: 'running',
      attemptNo: 2,
      lockedBy: 'worker-new',
      passed: null,
      issueCount: 0,
    });
    expect(await countIssues(runId)).toBe(0);
  });

  it('13. Provider 失败后 fail 前被 takeover：LEASE_LOST，新 attempt 保持', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      fail: new ModelProviderError('MODEL_TIMEOUT', 'provider 超时'),
      onCall: async () => {
        await forceTakeover(fixture.candidateId);
      },
    });

    const caught = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    ).catch((error: unknown) => error);
    expect((caught as { code?: string }).code).toBe('NOVEL_RUN_LEASE_LOST');

    const rows = await db.$queryRawUnsafe<Array<{ runId: string }>>(
      'SELECT "id" AS "runId" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
      fixture.candidateId,
    );
    const runId = rows[0]?.runId as string;
    expect(await readRun(runId)).toMatchObject({
      status: 'running',
      attemptNo: 2,
      lockedBy: 'worker-new',
      passed: null,
      errorCode: null,
    });
  });

  it('14. 一次失败后再次 execute：retry_required、Provider 0 次', async () => {
    const fixture = await seedCandidate();
    const failing = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      fail: new ModelProviderError('MODEL_TIMEOUT', 'provider 超时'),
    });
    await expect(
      executeNovelContinuityReviewAttempt(db, executeInput(fixture, failing.provider)),
    ).rejects.toMatchObject({ code: 'MODEL_TIMEOUT' });
    expect(failing.calls()).toBe(1);

    const next = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, next.provider),
    );

    expect(result.status).toBe('retry_required');
    expect(result.attemptNo).toBe(1);
    expect(next.calls()).toBe(0);
  });

  it('15. 安全 DTO / 数据库行 / 业务表零副作用', async () => {
    const fixture = await seedCandidate();
    const before = await sideEffectSnapshot(fixture);
    const stub = stubProvider(() => ({
      passed: false,
      memoryTruncated: false,
      issues: [issue()],
    }));

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    );
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }

    const dto = JSON.stringify(result);
    for (const forbidden of [
      C1_LONG_TEXT,
      '候选正文',
      'inputDigest',
      'sourceRevisions',
      'digest',
      '"prompt"',
      'messages',
      'lease',
      'locked',
    ]) {
      expect(dto).not.toContain(forbidden);
    }

    const rows = await db.$queryRawUnsafe<Array<{ runJson: string; issueJson: string }>>(
      `SELECT (SELECT row_to_json(r)::text FROM "novel_continuity_review_runs" r
                WHERE r."id" = $1::uuid) AS "runJson",
              (SELECT row_to_json(i)::text FROM "novel_continuity_review_issues" i
                WHERE i."run_id" = $1::uuid) AS "issueJson"`,
      result.runId,
    );
    const stored = `${rows[0]?.runJson ?? ''}${rows[0]?.issueJson ?? ''}`;
    expect(stored).not.toContain(C1_LONG_TEXT);
    expect(stored).not.toContain('候选正文');
    expect(stored).not.toContain('messages');

    expect(await sideEffectSnapshot(fixture)).toEqual(before);

    const terminalStub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const terminal = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, terminalStub.provider),
    );
    expect(terminal.status).toBe('terminal');
    expect(terminalStub.calls()).toBe(0);
    expect(JSON.stringify(terminal)).not.toContain(C1_LONG_TEXT);
  });

  it('16. 默认 retryFailed=false：failed → retry_required、Provider 0 次、attempt 不变', async () => {
    const fixture = await seedCandidate();
    const runId = await createFailedAttempt(fixture);
    const before = await readRun(runId);

    const next = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, next.provider),
    );

    expect(result).toEqual({ status: 'retry_required', runId, attemptNo: 1 });
    expect(next.calls()).toBe(0);
    expect(await readRun(runId)).toEqual(before);
    expect(before).toMatchObject({
      status: 'failed',
      attemptNo: 1,
      provider: 'old-provider',
      model: 'old-model',
    });
  });

  it('17. retryFailed=true：failed attempt1 → claim attempt2、Provider 1 次、succeeded', async () => {
    const fixture = await seedCandidate();
    const runId = await createFailedAttempt(fixture);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      resultIdentity: { provider: 'gateway', model: 'gateway-model' },
    });

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider, {
        retryFailed: true,
        writerWorkerId: 'worker-retry',
      }),
    );

    expect(result).toMatchObject({
      status: 'succeeded',
      runId,
      attemptNo: 2,
      passed: true,
      issueCount: 0,
      provider: 'gateway',
      model: 'gateway-model',
    });
    expect(stub.calls()).toBe(1);
    expect(await countRunsByWork(fixture.chain.workId)).toBe(1);
    expect(await readRun(runId)).toMatchObject({
      status: 'succeeded',
      attemptNo: 2,
      passed: true,
      issueCount: 0,
      lockedBy: null,
      provider: 'gateway',
      model: 'gateway-model',
    });
  });

  it('18. retry attempt2 Provider 失败：attempt2 failed、固定码、无 issue、claim 写入当前身份', async () => {
    const fixture = await seedCandidate();
    const runId = await createFailedAttempt(fixture);
    const failure = new ModelProviderError('MODEL_TIMEOUT', '重试仍然超时');
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      fail: failure,
      name: 'stub',
      defaultModel: 'stub-model',
    });

    const caught = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider, {
        retryFailed: true,
        writerWorkerId: 'worker-retry',
      }),
    ).catch((error: unknown) => error);

    expect(caught).toBe(failure);
    expect(stub.calls()).toBe(1);
    const row = await readRun(runId);
    expect(row).toMatchObject({
      status: 'failed',
      attemptNo: 2,
      errorCode: 'MODEL_TIMEOUT',
      passed: null,
      issueCount: 0,
      lockedBy: null,
      provider: 'stub',
      model: 'stub-model',
    });
    expect(await countIssues(runId)).toBe(0);
  });

  it('19. retry 成功后 completion 前 takeover：LEASE_LOST，attempt3 不被旧结果覆盖', async () => {
    const fixture = await seedCandidate();
    const runId = await createFailedAttempt(fixture);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      onCall: async () => {
        await forceTakeover(fixture.candidateId);
      },
    });

    await expect(
      executeNovelContinuityReviewAttempt(
        db,
        executeInput(fixture, stub.provider, { retryFailed: true, writerWorkerId: 'worker-retry' }),
      ),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    expect(stub.calls()).toBe(1);

    const row = await readRun(runId);
    expect(row).toMatchObject({
      status: 'running',
      attemptNo: 3,
      lockedBy: 'worker-new',
      passed: null,
      issueCount: 0,
    });
    expect(await countIssues(runId)).toBe(0);
  });

  it('20. retry Provider 失败后 fail 前 takeover：LEASE_LOST，新 attempt 保持', async () => {
    const fixture = await seedCandidate();
    const runId = await createFailedAttempt(fixture);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      fail: new ModelProviderError('MODEL_TIMEOUT', '重试超时'),
      onCall: async () => {
        await forceTakeover(fixture.candidateId);
      },
    });

    const caught = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider, { retryFailed: true, writerWorkerId: 'worker-retry' }),
    ).catch((error: unknown) => error);

    expect((caught as { code?: string }).code).toBe('NOVEL_RUN_LEASE_LOST');
    expect(await readRun(runId)).toMatchObject({
      status: 'running',
      attemptNo: 3,
      lockedBy: 'worker-new',
      passed: null,
      errorCode: null,
    });
  });

  it('21. 并发 retryFailed=true：只一个 claim 成功、Provider 最多 1 次', async () => {
    const fixture = await seedCandidate();
    const runId = await createFailedAttempt(fixture);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      delayMs: 200,
    });

    const settled = await Promise.allSettled([
      executeNovelContinuityReviewAttempt(
        db,
        executeInput(fixture, stub.provider, { retryFailed: true, writerWorkerId: 'worker-a' }),
      ),
      executeNovelContinuityReviewAttempt(
        db,
        executeInput(fixture, stub.provider, { retryFailed: true, writerWorkerId: 'worker-b' }),
      ),
    ]);

    const succeeded = settled.filter(
      (entry) => entry.status === 'fulfilled' && entry.value.status === 'succeeded',
    );
    expect(succeeded).toHaveLength(1);
    for (const entry of settled) {
      if (entry.status === 'fulfilled') {
        if (entry.value.status !== 'succeeded') {
          expect(entry.value.status).toBe('busy');
        }
      } else {
        expect((entry.reason as { code?: string }).code).toBe('NOVEL_RUN_LEASE_LOST');
      }
    }
    expect(stub.calls()).toBe(1);
    expect(await readRun(runId)).toMatchObject({
      status: 'succeeded',
      attemptNo: 2,
      passed: true,
    });
    expect(await countRunsByWork(fixture.chain.workId)).toBe(1);
  });

  it('22. read 后 claim 前 token 变化：LEASE_LOST、Provider 0 次', async () => {
    const fixture = await seedCandidate();
    const runId = await createFailedAttempt(fixture);
    const prepared = await prepareNovelChapterCandidateContinuityInput(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
    });
    const stale = await readNovelContinuityReviewLifecycle(db, { authorId, runId });
    expect(stale).toMatchObject({ status: 'failed', attemptNo: 1 });

    await tamperWithDisabledTriggers(db, ['novel_continuity_review_runs'], async (tx) => {
      await tx.$executeRawUnsafe(
        'UPDATE "novel_continuity_review_runs" SET "attempt_token" = gen_random_uuid() WHERE "id" = $1::uuid',
        runId,
      );
    });

    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const caught = await retryNovelContinuityReviewAttemptFromPrepared(db, {
      prepared,
      runId,
      failedAttemptNo: stale.attemptNo,
      failedAttemptToken: stale.attemptToken,
      authorId,
      provider: stub.provider,
      writerWorkerId: 'worker-retry',
    }).catch((error: unknown) => error);

    expect((caught as { code?: string }).code).toBe('NOVEL_RUN_LEASE_LOST');
    expect(stub.calls()).toBe(0);
    expect(await readRun(runId)).toMatchObject({ status: 'failed', attemptNo: 1 });
  });

  it('23. terminal / busy 即使 retryFailed=true：Provider 0 次、零覆盖', async () => {
    const terminalFixture = await seedCandidate();
    const first = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const created = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(terminalFixture, first.provider),
    );
    if (created.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }
    const terminalBefore = await readRun(created.runId);
    const terminalStub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const terminal = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(terminalFixture, terminalStub.provider, { retryFailed: true }),
    );
    expect(terminal.status).toBe('terminal');
    expect(terminalStub.calls()).toBe(0);
    expect(await readRun(created.runId)).toEqual(terminalBefore);

    const busyFixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, {
      authorId,
      workId: busyFixture.chain.workId,
      chapterId: busyFixture.chapterId,
      candidateId: busyFixture.candidateId,
      provider: 'manual',
      model: 'manual-model',
      writerWorkerId: 'worker-owner',
    });
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    const busyBefore = await readRun(started.runId);
    const busyStub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const busy = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(busyFixture, busyStub.provider, { retryFailed: true }),
    );
    expect(busy).toEqual({ status: 'busy', runId: started.runId, attemptNo: 1 });
    expect(busyStub.calls()).toBe(0);
    expect(await readRun(started.runId)).toEqual(busyBefore);
  });

  it('24. 无现有 run 时 retryFailed=true：正常创建并执行 attempt1', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider, { retryFailed: true }),
    );

    expect(result).toMatchObject({
      status: 'succeeded',
      attemptNo: 1,
      passed: true,
      issueCount: 0,
    });
    expect(stub.calls()).toBe(1);
    expect(await countRunsByWork(fixture.chain.workId)).toBe(1);
  });

  it('25. retry 成功 DTO / 数据库行 / 业务表零副作用', async () => {
    const fixture = await seedCandidate();
    const before = await sideEffectSnapshot(fixture);
    const runId = await createFailedAttempt(fixture);
    expect(await sideEffectSnapshot(fixture)).toEqual(before);

    const stub = stubProvider(() => ({
      passed: false,
      memoryTruncated: false,
      issues: [issue()],
    }));
    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider, { retryFailed: true, writerWorkerId: 'worker-retry' }),
    );
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }
    expect(result).toMatchObject({ runId, attemptNo: 2, passed: false, issueCount: 1 });

    const dto = JSON.stringify(result);
    for (const forbidden of [
      C1_LONG_TEXT,
      '候选正文',
      'inputDigest',
      'sourceRevisions',
      'digest',
      '"prompt"',
      'messages',
      'lease',
      'locked',
    ]) {
      expect(dto).not.toContain(forbidden);
    }

    const rows = await db.$queryRawUnsafe<Array<{ runJson: string; issueJson: string }>>(
      `SELECT (SELECT row_to_json(r)::text FROM "novel_continuity_review_runs" r
                WHERE r."id" = $1::uuid) AS "runJson",
              (SELECT row_to_json(i)::text FROM "novel_continuity_review_issues" i
                WHERE i."run_id" = $1::uuid) AS "issueJson"`,
      runId,
    );
    const stored = `${rows[0]?.runJson ?? ''}${rows[0]?.issueJson ?? ''}`;
    expect(stored).not.toContain(C1_LONG_TEXT);
    expect(stored).not.toContain('候选正文');
    expect(stored).not.toContain('messages');

    expect(await sideEffectSnapshot(fixture)).toEqual(before);
  });

  it('26. 新 run passed=true：usage / latency 与本轮 Provider 返回完全一致', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      resultIdentity: { provider: 'gateway', model: 'gateway-model' },
      usage: { promptTokens: 37, completionTokens: 23 },
      latencyMs: 9,
    });

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    );
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }

    expect(result.provider).toBe('gateway');
    expect(result.model).toBe('gateway-model');
    expect(result.usage).toEqual({ promptTokens: 37, completionTokens: 23 });
    expect(result.latencyMs).toBe(9);
    expect(stub.calls()).toBe(1);
  });

  it('27. 新 run passed=false：issue 落库同时返回同一 usage / latency', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(
      () => ({
        passed: false,
        memoryTruncated: false,
        issues: [issue(), issue({ severity: 'high', category: 'power', evidence: '他数着更声。' })],
      }),
      { usage: { promptTokens: 19, completionTokens: 5 }, latencyMs: 4 },
    );

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    );
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }

    expect(result.issueCount).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 19, completionTokens: 5 });
    expect(result.latencyMs).toBe(4);
    expect(await countIssues(result.runId)).toBe(2);
  });

  it('28. retry attempt2 成功：返回本次 retry Provider 的 usage / latency', async () => {
    const fixture = await seedCandidate();
    await createFailedAttempt(fixture);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      resultIdentity: { provider: 'gateway', model: 'gateway-model' },
      usage: { promptTokens: 61, completionTokens: 29 },
      latencyMs: 12,
    });

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider, { retryFailed: true, writerWorkerId: 'worker-retry' }),
    );
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }

    expect(result.attemptNo).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 61, completionTokens: 29 });
    expect(result.latencyMs).toBe(12);
  });

  it('29. terminal / busy / retry_required：Provider 0 次且不含伪造遥测', async () => {
    const terminalFixture = await seedCandidate();
    const first = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const created = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(terminalFixture, first.provider),
    );
    if (created.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }
    const terminalBefore = await readRun(created.runId);
    const terminalStub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const terminal = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(terminalFixture, terminalStub.provider),
    );
    expect(terminal.status).toBe('terminal');
    expect('usage' in terminal).toBe(false);
    expect('latencyMs' in terminal).toBe(false);
    expect(terminalStub.calls()).toBe(0);
    expect(await readRun(created.runId)).toEqual(terminalBefore);

    const busyFixture = await seedCandidate();
    const started = await startNovelContinuityReviewAttempt(db, {
      authorId,
      workId: busyFixture.chain.workId,
      chapterId: busyFixture.chapterId,
      candidateId: busyFixture.candidateId,
      provider: 'manual',
      model: 'manual-model',
      writerWorkerId: 'worker-owner',
    });
    if (started.status !== 'running') {
      throw new Error('期望 running');
    }
    const busyStub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const busy = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(busyFixture, busyStub.provider),
    );
    expect(busy.status).toBe('busy');
    expect('usage' in busy).toBe(false);
    expect('latencyMs' in busy).toBe(false);
    expect(busyStub.calls()).toBe(0);

    const retryFixture = await seedCandidate();
    await createFailedAttempt(retryFixture);
    const retryStub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const retryRequired = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(retryFixture, retryStub.provider),
    );
    expect(retryRequired.status).toBe('retry_required');
    expect('usage' in retryRequired).toBe(false);
    expect('latencyMs' in retryRequired).toBe(false);
    expect(retryStub.calls()).toBe(0);
  });

  it('30. Agent 输出校验失败：callMetadata 保留，failed 行安全且无原文', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true }), {
      usage: { promptTokens: 41, completionTokens: 13 },
      latencyMs: 7,
    });

    const caught = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    ).catch((error: unknown) => error);

    expect((caught as { code?: string }).code).toBe('AGENT_OUTPUT_INVALID');
    expect((caught as { callMetadata?: unknown }).callMetadata).toEqual({
      provider: 'stub',
      model: 'stub-model',
      usage: { promptTokens: 41, completionTokens: 13 },
      latencyMs: 7,
    });

    const rows = await db.$queryRawUnsafe<Array<{ runId: string }>>(
      'SELECT "id" AS "runId" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
      fixture.candidateId,
    );
    const runId = rows[0]?.runId as string;
    expect(await readRun(runId)).toMatchObject({
      status: 'failed',
      errorCode: 'AGENT_OUTPUT_INVALID',
      passed: null,
      issueCount: 0,
      lockedBy: null,
    });
    expect(await countIssues(runId)).toBe(0);

    const raw = await db.$queryRawUnsafe<Array<{ j: string }>>(
      'SELECT row_to_json(r)::text AS "j" FROM "novel_continuity_review_runs" r WHERE "id" = $1::uuid',
      runId,
    );
    expect(raw[0]?.j ?? '').not.toContain('messages');
    expect(raw[0]?.j ?? '').not.toContain(C1_LONG_TEXT);
  });

  it('31. 成功 DTO 只新增安全 usage / latency，不含 prompt / body / raw / digest', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(
      () => ({ passed: false, memoryTruncated: false, issues: [issue()] }),
      {
        usage: { promptTokens: 17, completionTokens: 11 },
        latencyMs: 6,
      },
    );

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    );
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }

    const dto = JSON.stringify(result);
    expect(dto).toContain('"usage"');
    expect(dto).toContain('"latencyMs"');
    for (const forbidden of [
      C1_LONG_TEXT,
      '候选正文',
      'inputDigest',
      'sourceRevisions',
      'digest',
      '"prompt"',
      'messages',
      'lease',
      'locked',
    ]) {
      expect(dto).not.toContain(forbidden);
    }

    const rows = await db.$queryRawUnsafe<Array<{ runJson: string; issueJson: string }>>(
      `SELECT (SELECT row_to_json(r)::text FROM "novel_continuity_review_runs" r
                WHERE r."id" = $1::uuid) AS "runJson",
              (SELECT row_to_json(i)::text FROM "novel_continuity_review_issues" i
                WHERE i."run_id" = $1::uuid) AS "issueJson"`,
      result.runId,
    );
    const stored = `${rows[0]?.runJson ?? ''}${rows[0]?.issueJson ?? ''}`;
    expect(stored).not.toContain(C1_LONG_TEXT);
    expect(stored).not.toContain('候选正文');
    expect(stored).not.toContain('messages');
  });

  it('32. 负 token：failed MODEL_INVALID_RESPONSE，无 issue', async () => {
    const fixture = await seedCandidate();
    const rawUsages = [
      { promptTokens: -1, completionTokens: 1 },
      { promptTokens: 1, completionTokens: -2 },
    ];
    for (const [index, rawUsage] of rawUsages.entries()) {
      const candidateId = await seedCandidateOnChapter(
        fixture.chain,
        fixture.chapterId,
        authorId,
        `${C1_LONG_TEXT}负 token ${index}`,
      );
      const { caught, stub } = await executeWithRawUsage(fixture, candidateId, { rawUsage });
      expectInvalidTelemetry(caught);
      expect(stub.calls()).toBe(1);

      const runId = await failedRunIdFor(candidateId);
      expect(await readRun(runId)).toMatchObject({
        status: 'failed',
        errorCode: 'MODEL_INVALID_RESPONSE',
        passed: null,
        issueCount: 0,
        lockedBy: null,
        leaseUntil: null,
        heartbeatAt: null,
      });
      expect(await countIssues(runId)).toBe(0);
    }
  });

  it('33. 小数 token：failed MODEL_INVALID_RESPONSE，无 issue', async () => {
    const fixture = await seedCandidate();
    const rawUsages = [
      { promptTokens: 1.5, completionTokens: 1 },
      { promptTokens: 1, completionTokens: 2.5 },
    ];
    for (const [index, rawUsage] of rawUsages.entries()) {
      const candidateId = await seedCandidateOnChapter(
        fixture.chain,
        fixture.chapterId,
        authorId,
        `${C1_LONG_TEXT}小数 token ${index}`,
      );
      const { caught } = await executeWithRawUsage(fixture, candidateId, { rawUsage });
      expectInvalidTelemetry(caught);
      expect(await readRun(await failedRunIdFor(candidateId))).toMatchObject({
        status: 'failed',
        errorCode: 'MODEL_INVALID_RESPONSE',
        issueCount: 0,
      });
    }
  });

  it('34. NaN / Infinity token：failed MODEL_INVALID_RESPONSE，无 issue', async () => {
    const fixture = await seedCandidate();
    const rawUsages = [
      { promptTokens: Number.NaN, completionTokens: 1 },
      { promptTokens: 1, completionTokens: Number.POSITIVE_INFINITY },
    ];
    for (const [index, rawUsage] of rawUsages.entries()) {
      const candidateId = await seedCandidateOnChapter(
        fixture.chain,
        fixture.chapterId,
        authorId,
        `${C1_LONG_TEXT}非有限 token ${index}`,
      );
      const { caught } = await executeWithRawUsage(fixture, candidateId, { rawUsage });
      expectInvalidTelemetry(caught);
      expect(await readRun(await failedRunIdFor(candidateId))).toMatchObject({
        status: 'failed',
        errorCode: 'MODEL_INVALID_RESPONSE',
        issueCount: 0,
      });
    }
  });

  it('35. 负 / 小数 / NaN / Infinity latencyMs：failed MODEL_INVALID_RESPONSE', async () => {
    const fixture = await seedCandidate();
    const latencies = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY];
    for (const [index, latencyMs] of latencies.entries()) {
      const candidateId = await seedCandidateOnChapter(
        fixture.chain,
        fixture.chapterId,
        authorId,
        `${C1_LONG_TEXT}非法延迟 ${index}`,
      );
      const { caught } = await executeWithRawUsage(fixture, candidateId, {
        rawUsage: { promptTokens: 1, completionTokens: 2 },
        latencyMs,
      });
      expectInvalidTelemetry(caught);
      expect(await readRun(await failedRunIdFor(candidateId))).toMatchObject({
        status: 'failed',
        errorCode: 'MODEL_INVALID_RESPONSE',
        issueCount: 0,
      });
    }
  });

  it('36. usage=null / 非对象 / 缺字段：安全错误而非原生 TypeError', async () => {
    const fixture = await seedCandidate();
    const rawUsages: unknown[] = [null, 'not-an-object', 42, {}, { promptTokens: 1 }, []];
    for (const [index, rawUsage] of rawUsages.entries()) {
      const candidateId = await seedCandidateOnChapter(
        fixture.chain,
        fixture.chapterId,
        authorId,
        `${C1_LONG_TEXT}非法 usage 形状 ${index}`,
      );
      const { caught } = await executeWithRawUsage(fixture, candidateId, { rawUsage });
      expect(caught).not.toBeInstanceOf(TypeError);
      expectInvalidTelemetry(caught);
      expect(await readRun(await failedRunIdFor(candidateId))).toMatchObject({
        status: 'failed',
        errorCode: 'MODEL_INVALID_RESPONSE',
        issueCount: 0,
      });
    }
  });

  it('37. usage 额外字段被丢弃：成功结果只含两个 token 字段', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      rawUsage: {
        promptTokens: 5,
        completionTokens: 6,
        prompt: 'must-not-leak',
        messages: ['secret'],
      },
      latencyMs: 8,
    });

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    );
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }

    expect(result.usage).toEqual({ promptTokens: 5, completionTokens: 6 });
    expect(Object.keys(result.usage).sort()).toEqual(['completionTokens', 'promptTokens']);
    expect(result.latencyMs).toBe(8);
    const dto = JSON.stringify(result);
    expect(dto).not.toContain('must-not-leak');
    expect(dto).not.toContain('secret');
  });

  it('38. 合法 0 值：succeeded 且 usage / latency 均为 0', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      rawUsage: { promptTokens: 0, completionTokens: 0 },
      latencyMs: 0,
    });

    const result = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider),
    );
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }

    expect(result.usage).toEqual({ promptTokens: 0, completionTokens: 0 });
    expect(result.latencyMs).toBe(0);
  });

  it('39. 显式 retry attempt2 非法遥测：该 attempt failed、无 issue', async () => {
    const fixture = await seedCandidate();
    await createFailedAttempt(fixture);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      rawUsage: { promptTokens: -1, completionTokens: 0 },
      latencyMs: 5,
    });

    const caught = await executeNovelContinuityReviewAttempt(
      db,
      executeInput(fixture, stub.provider, { retryFailed: true, writerWorkerId: 'worker-retry' }),
    ).catch((error: unknown) => error);

    expectInvalidTelemetry(caught);
    const runId = await failedRunIdFor(fixture.candidateId);
    expect(await readRun(runId)).toMatchObject({
      status: 'failed',
      attemptNo: 2,
      errorCode: 'MODEL_INVALID_RESPONSE',
      passed: null,
      issueCount: 0,
      lockedBy: null,
    });
    expect(await countIssues(runId)).toBe(0);
  });

  it('40. 非法遥测 DB 行只含固定错误码，无原始 usage / 额外字段', async () => {
    const fixture = await seedCandidate();
    const candidateId = await seedCandidateOnChapter(
      fixture.chain,
      fixture.chapterId,
      authorId,
      `${C1_LONG_TEXT}非法遥测落库`,
    );
    const { caught } = await executeWithRawUsage(fixture, candidateId, {
      rawUsage: {
        promptTokens: -1,
        completionTokens: 0,
        prompt: 'must-not-leak',
        messages: ['secret'],
      },
      latencyMs: 3,
    });
    expectInvalidTelemetry(caught);

    const runId = await failedRunIdFor(candidateId);
    expect(await readRun(runId)).toMatchObject({
      status: 'failed',
      errorCode: 'MODEL_INVALID_RESPONSE',
      passed: null,
      issueCount: 0,
      lockedBy: null,
      leaseUntil: null,
      heartbeatAt: null,
    });
    const raw = await db.$queryRawUnsafe<Array<{ j: string }>>(
      'SELECT row_to_json(r)::text AS "j" FROM "novel_continuity_review_runs" r WHERE "id" = $1::uuid',
      runId,
    );
    const stored = raw[0]?.j ?? '';
    expect(stored).not.toContain('must-not-leak');
    expect(stored).not.toContain('secret');
    expect(stored).not.toContain('promptTokens');
    expect(await countIssues(runId)).toBe(0);
  });
});
