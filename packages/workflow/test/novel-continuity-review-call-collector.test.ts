/**
 * C1-D-D-D-F：Continuity review Provider 调用采集器与 llm_call_logs（真实 PostgreSQL）。
 *
 * 覆盖采集器成功 / 失败 metadata、0/1 次日志、completion takeover 计量、
 * 非法 metadata、额外 usage 字段与零副作用。
 */

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { startNovelContinuityReviewAttempt } from '../src/novel/continuity-review-attempts.js';
import {
  createContinuityReviewTelemetryProvider,
  executeAndRecordNovelContinuityReviewTask,
  recordCollectedContinuityReviewCalls,
} from '../src/novel/continuity-review-call-collector.js';
import { executeNovelContinuityReviewAttempt } from '../src/novel/continuity-review-execution.js';
import { takeoverExpiredNovelContinuityReviewAttempt } from '../src/novel/continuity-review-lifecycle.js';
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

const STAGE_PREFIX = 'agent:novel.continuity@';

let db: PrismaClient;
let authorId = '';

interface Fixture {
  readonly chain: C1WorkChain;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly taskId: string;
}

const chains: C1WorkChain[] = [];

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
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

async function seedCandidate(): Promise<Fixture> {
  const chain = await seedC1Work(db, authorId);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const { taskId, candidateId } = await seedCandidateOnChapter(chain, chapter.chapterId);
  return { chain, chapterId: chapter.chapterId, candidateId, taskId };
}

async function seedCandidateOnChapter(
  chain: C1WorkChain,
  chapterId: string,
): Promise<{ readonly taskId: string; readonly candidateId: string }> {
  const { taskId } = await createC1DraftTask(db, {
    authorId,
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
      content: `${C1_LONG_TEXT}候选正文`,
      wordCount: 1200,
      structuredPlan: {},
      status: 'candidate',
    },
    select: { id: true },
  });
  return { taskId, candidateId: candidate.id };
}

interface StubOptions {
  readonly fail?: Error;
  readonly onCall?: () => Promise<void>;
  readonly usage?: unknown;
  readonly rawUsage?: unknown;
  readonly latencyMs?: unknown;
  readonly resultProvider?: unknown;
  readonly resultModel?: unknown;
  readonly name?: string;
  readonly defaultModel?: string;
}

interface StubProvider {
  readonly provider: ModelProvider;
  readonly calls: () => number;
}

function stubProvider(respond: () => unknown, options: StubOptions = {}): StubProvider {
  let calls = 0;
  const provider: ModelProvider = {
    name: options.name ?? 'stub',
    defaultModel: options.defaultModel ?? 'stub-model',
    async generateJson() {
      calls += 1;
      if (options.onCall !== undefined) {
        await options.onCall();
      }
      if (options.fail !== undefined) {
        throw options.fail;
      }
      return {
        json: respond(),
        provider: (options.resultProvider ?? 'stub') as string,
        model: (options.resultModel ?? 'stub-model') as string,
        usage: (Object.prototype.hasOwnProperty.call(options, 'rawUsage')
          ? options.rawUsage
          : (options.usage ?? { promptTokens: 11, completionTokens: 7 })) as ModelUsage,
        latencyMs: (options.latencyMs ?? 3) as number,
      };
    },
    async generateText(): Promise<never> {
      throw new Error('stub 不支持 generateText');
    },
  };
  return { provider, calls: () => calls };
}

function collectInput(
  fixture: Fixture,
  provider: ModelProvider,
  overrides: { readonly taskId?: string; readonly taskInput?: unknown } = {},
) {
  return {
    db,
    taskId: overrides.taskId ?? fixture.taskId,
    taskInput: overrides.taskInput ?? { candidateId: fixture.candidateId },
    authorId,
    workId: fixture.chain.workId,
    chapterId: fixture.chapterId,
    writerWorkerId: 'worker-collector',
    provider,
  };
}

interface LogRow {
  readonly taskId: string;
  readonly stage: string;
  readonly provider: string;
  readonly model: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly latencyMs: number;
  readonly success: boolean;
  readonly errorCode: string | null;
}

async function readLogs(taskId: string): Promise<LogRow[]> {
  return db.$queryRawUnsafe<LogRow[]>(
    `SELECT "task_id" AS "taskId", "stage", "provider", "model",
            "prompt_tokens" AS "promptTokens", "completion_tokens" AS "completionTokens",
            "latency_ms" AS "latencyMs", "success", "error_code" AS "errorCode"
       FROM "llm_call_logs" WHERE "task_id" = $1::uuid ORDER BY "created_at" ASC, "id" ASC`,
    taskId,
  );
}

async function countLogs(taskId: string): Promise<number> {
  return db.llmCallLog.count({ where: { taskId } });
}

async function readRun(candidateId: string): Promise<{
  readonly status: string;
  readonly attemptNo: number;
  readonly lockedBy: string | null;
  readonly errorCode: string | null;
}> {
  const rows = await db.$queryRawUnsafe<
    Array<{
      readonly status: string;
      readonly attemptNo: number;
      readonly lockedBy: string | null;
      readonly errorCode: string | null;
    }>
  >(
    `SELECT "status", "attempt_no" AS "attemptNo", "locked_by" AS "lockedBy",
            "error_code" AS "errorCode"
       FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid`,
    candidateId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('run 不存在');
  }
  return row;
}

async function createFailedAttempt(
  fixture: Fixture,
  options: { readonly usage?: ModelUsage } = {},
): Promise<string> {
  const failing = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
    fail: new ModelProviderError('MODEL_TIMEOUT', '第一次执行失败', {
      callMetadata: {
        provider: 'old-provider',
        model: 'old-model',
        usage: options.usage ?? { promptTokens: 999, completionTokens: 888 },
        latencyMs: 42,
      },
    }),
  });
  await executeNovelContinuityReviewAttempt(db, {
    authorId,
    workId: fixture.chain.workId,
    chapterId: fixture.chapterId,
    candidateId: fixture.candidateId,
    provider: failing.provider,
    writerWorkerId: 'worker-first',
  }).catch(() => undefined);
  const rows = await db.$queryRawUnsafe<Array<{ runId: string }>>(
    'SELECT "id" AS "runId" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
    fixture.candidateId,
  );
  const runId = rows[0]?.runId;
  if (runId === undefined) {
    throw new Error('没有 failed run');
  }
  return runId;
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

async function sideEffectSnapshot(fixture: Fixture): Promise<unknown> {
  const workId = fixture.chain.workId;
  const [contexts, audits, tasks, candidates, chapters] = await Promise.all([
    db.taskContext.count(),
    db.auditLog.count(),
    db.generationTask.findMany({
      where: { workId },
      select: { id: true, status: true },
      orderBy: { id: 'asc' },
    }),
    db.chapterCandidate.findMany({
      where: { workId },
      select: { id: true, status: true },
      orderBy: { id: 'asc' },
    }),
    db.chapter.findMany({
      where: { workId },
      select: { id: true, status: true },
      orderBy: { id: 'asc' },
    }),
  ]);
  return { contexts, audits, tasks, candidates, chapters };
}

describe('createContinuityReviewTelemetryProvider（C1-D-D-D-F）', () => {
  it('1. 代理 name / defaultModel，成功调用采集安全 metadata', async () => {
    const stub = stubProvider(() => ({ passed: true }), {
      usage: { promptTokens: 21, completionTokens: 8 },
      latencyMs: 5,
    });
    const collector = createContinuityReviewTelemetryProvider(stub.provider);

    expect(collector.provider.name).toBe('stub');
    expect(collector.provider.defaultModel).toBe('stub-model');

    const result = await collector.provider.generateJson({
      model: 'stub-model',
      messages: [],
      maxOutputTokens: 10,
    });

    expect(result.json).toEqual({ passed: true });
    expect(collector.calls).toEqual([
      {
        provider: 'stub',
        model: 'stub-model',
        usage: { promptTokens: 21, completionTokens: 8 },
        latencyMs: 5,
      },
    ]);
  });

  it('2. Provider 带 callMetadata 失败：采集该 metadata 并原样重抛', async () => {
    const failure = new ModelProviderError('MODEL_HTTP_ERROR', '模型服务返回 502', {
      status: 502,
      callMetadata: {
        provider: 'stub',
        model: 'stub-model',
        usage: { promptTokens: 5, completionTokens: 6 },
        latencyMs: 9,
      },
    });
    const stub = stubProvider(() => ({ passed: true }), { fail: failure });
    const collector = createContinuityReviewTelemetryProvider(stub.provider);

    const caught = await collector.provider
      .generateJson({ model: 'stub-model', messages: [], maxOutputTokens: 10 })
      .catch((error: unknown) => error);

    expect(caught).toBe(failure);
    expect(collector.calls).toEqual([
      {
        provider: 'stub',
        model: 'stub-model',
        usage: { promptTokens: 5, completionTokens: 6 },
        latencyMs: 9,
      },
    ]);
  });

  it('3. 无 callMetadata 的错误不采集; 额外 usage 字段被剥离', async () => {
    const noMeta = stubProvider(() => ({ passed: true }), {
      fail: new ModelProviderError('MODEL_NETWORK_ERROR', '网络错误'),
    });
    const plain = createContinuityReviewTelemetryProvider(noMeta.provider);
    await plain.provider
      .generateJson({ model: 'stub-model', messages: [], maxOutputTokens: 10 })
      .catch(() => undefined);
    expect(plain.calls).toEqual([]);

    const extra = stubProvider(() => ({ passed: true }), {
      rawUsage: { promptTokens: 3, completionTokens: 4, prompt: 'secret', messages: ['x'] },
      latencyMs: 2,
    });
    const withExtra = createContinuityReviewTelemetryProvider(extra.provider);
    await withExtra.provider.generateJson({
      model: 'stub-model',
      messages: [],
      maxOutputTokens: 10,
    });
    expect(withExtra.calls).toEqual([
      {
        provider: 'stub',
        model: 'stub-model',
        usage: { promptTokens: 3, completionTokens: 4 },
        latencyMs: 2,
      },
    ]);
    expect(JSON.stringify(withExtra.calls)).not.toContain('secret');
  });

  it('4. 非法 metadata：固定 MODEL_INVALID_RESPONSE，不采集', async () => {
    const cases: StubOptions[] = [
      { usage: { promptTokens: -1, completionTokens: 1 } },
      { usage: { promptTokens: 1.5, completionTokens: 1 } },
      { usage: { promptTokens: Number.NaN, completionTokens: 1 } },
      { latencyMs: -1 },
      { latencyMs: 1.5 },
      { resultProvider: '' },
      { resultModel: '' },
    ];
    for (const options of cases) {
      const stub = stubProvider(() => ({ passed: true }), options);
      const collector = createContinuityReviewTelemetryProvider(stub.provider);
      const caught = await collector.provider
        .generateJson({ model: 'stub-model', messages: [], maxOutputTokens: 10 })
        .catch((error: unknown) => error);
      expect((caught as { code?: string }).code).toBe('MODEL_INVALID_RESPONSE');
      expect(collector.calls).toEqual([]);
    }
  });

  it('5. 同一 attempt 第二次 generateJson：稳定失败且不产生第二条采集', async () => {
    const stub = stubProvider(() => ({ passed: true }));
    const collector = createContinuityReviewTelemetryProvider(stub.provider);
    const input = { model: 'stub-model', messages: [], maxOutputTokens: 10 };

    await collector.provider.generateJson(input);
    const caught = await collector.provider.generateJson(input).catch((error: unknown) => error);

    expect((caught as { code?: string }).code).toBe('MODEL_INVALID_RESPONSE');
    expect(stub.calls()).toBe(1);
    expect(collector.calls).toHaveLength(1);
  });
});

describe('executeAndRecordNovelContinuityReviewTask（C1-D-D-D-F）', () => {
  it('6. 新 run succeeded：恰好 1 条 success=true，字段与结果一致', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      usage: { promptTokens: 12, completionTokens: 6 },
      latencyMs: 4,
    });

    const result = await executeAndRecordNovelContinuityReviewTask(
      collectInput(fixture, stub.provider),
    );

    expect(result.status).toBe('succeeded');
    expect(stub.calls()).toBe(1);
    const logs = await readLogs(fixture.taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      taskId: fixture.taskId,
      provider: 'stub',
      model: 'stub-model',
      promptTokens: 12,
      completionTokens: 6,
      latencyMs: 4,
      success: true,
      errorCode: null,
    });
    expect(logs[0]?.stage).toContain(STAGE_PREFIX);
  });

  it('7. retry attempt N+1 succeeded：日志是本次调用的 metadata', async () => {
    const fixture = await seedCandidate();
    await createFailedAttempt(fixture, { usage: { promptTokens: 999, completionTokens: 888 } });

    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      usage: { promptTokens: 33, completionTokens: 22 },
      latencyMs: 6,
    });
    const collector = createContinuityReviewTelemetryProvider(stub.provider);
    const result = await executeNovelContinuityReviewAttempt(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: collector.provider,
      writerWorkerId: 'worker-retry',
      retryFailed: true,
    });
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }
    expect(result.attemptNo).toBe(2);

    await recordCollectedContinuityReviewCalls({
      db,
      taskId: fixture.taskId,
      calls: collector.calls,
      success: true,
    });

    const logs = await readLogs(fixture.taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      promptTokens: 33,
      completionTokens: 22,
      latencyMs: 6,
      success: true,
      errorCode: null,
    });
  });

  it('8. Provider 超时且带 callMetadata：1 条 false、固定码、原错误保留', async () => {
    const fixture = await seedCandidate();
    const failure = new ModelProviderError('MODEL_TIMEOUT', '模型超时', {
      callMetadata: {
        provider: 'stub',
        model: 'stub-model',
        usage: { promptTokens: 9, completionTokens: 4 },
        latencyMs: 7,
      },
    });
    const stub = stubProvider(() => ({ passed: true }), { fail: failure });

    const caught = await executeAndRecordNovelContinuityReviewTask(
      collectInput(fixture, stub.provider),
    ).catch((error: unknown) => error);

    expect(caught).toBe(failure);
    const logs = await readLogs(fixture.taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      provider: 'stub',
      model: 'stub-model',
      promptTokens: 9,
      completionTokens: 4,
      latencyMs: 7,
      success: false,
      errorCode: 'MODEL_TIMEOUT',
    });
    expect(await readRun(fixture.candidateId)).toMatchObject({
      status: 'failed',
      errorCode: 'MODEL_TIMEOUT',
    });
  });

  it('9. 真实调用后输出非法：1 条 false、稳定 AGENT_OUTPUT_INVALID', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true }));

    const caught = await executeAndRecordNovelContinuityReviewTask(
      collectInput(fixture, stub.provider),
    ).catch((error: unknown) => error);

    expect((caught as { code?: string }).code).toBe('AGENT_OUTPUT_INVALID');
    const logs = await readLogs(fixture.taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      success: false,
      errorCode: 'AGENT_OUTPUT_INVALID',
      promptTokens: 11,
      completionTokens: 7,
    });
  });

  it('10. completion 前 takeover：1 条 false NOVEL_RUN_LEASE_LOST，新 attempt 不被覆盖', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      onCall: async () => {
        await forceTakeover(fixture.candidateId);
      },
    });

    const caught = await executeAndRecordNovelContinuityReviewTask(
      collectInput(fixture, stub.provider),
    ).catch((error: unknown) => error);

    expect((caught as { code?: string }).code).toBe('NOVEL_RUN_LEASE_LOST');
    const logs = await readLogs(fixture.taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      success: false,
      errorCode: 'NOVEL_RUN_LEASE_LOST',
      promptTokens: 11,
      completionTokens: 7,
    });
    expect(await readRun(fixture.candidateId)).toMatchObject({
      status: 'running',
      attemptNo: 2,
      lockedBy: 'worker-new',
      errorCode: null,
    });
  });

  it('11. Provider 在 metadata 前失败：0 条日志', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true }), {
      fail: new ModelProviderError('MODEL_NETWORK_ERROR', '网络错误'),
    });

    const caught = await executeAndRecordNovelContinuityReviewTask(
      collectInput(fixture, stub.provider),
    ).catch((error: unknown) => error);

    expect((caught as { code?: string }).code).toBe('MODEL_NETWORK_ERROR');
    expect(await countLogs(fixture.taskId)).toBe(0);
  });

  it('12. parser / terminal / busy / retry_required：0 条', async () => {
    // parser 失败
    const parsed = await seedCandidate();
    const parserStub = stubProvider(() => ({ passed: true }));
    const parserError = await executeAndRecordNovelContinuityReviewTask(
      collectInput(parsed, parserStub.provider, { taskInput: { candidateId: 'x' } }),
    ).catch((error: unknown) => error);
    expect((parserError as { code?: string }).code).toBe('TASK_INPUT_INVALID');
    expect(parserStub.calls()).toBe(0);
    expect(await countLogs(parsed.taskId)).toBe(0);

    // terminal：首次成功后重试不再写第二条
    const terminal = await seedCandidate();
    const first = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    await executeAndRecordNovelContinuityReviewTask(collectInput(terminal, first.provider));
    const second = stubProvider(() => ({ passed: true }));
    const terminalResult = await executeAndRecordNovelContinuityReviewTask(
      collectInput(terminal, second.provider),
    );
    expect(terminalResult.status).toBe('terminal');
    expect(second.calls()).toBe(0);
    expect(await countLogs(terminal.taskId)).toBe(1);

    // busy
    const busy = await seedCandidate();
    await startNovelContinuityReviewAttempt(db, {
      authorId,
      workId: busy.chain.workId,
      chapterId: busy.chapterId,
      candidateId: busy.candidateId,
      provider: 'stub',
      model: 'stub-model',
      writerWorkerId: 'worker-other',
    });
    const busyStub = stubProvider(() => ({ passed: true }));
    const busyResult = await executeAndRecordNovelContinuityReviewTask(
      collectInput(busy, busyStub.provider),
    );
    expect(busyResult.status).toBe('busy');
    expect(busyStub.calls()).toBe(0);
    expect(await countLogs(busy.taskId)).toBe(0);

    // retry_required
    const retry = await seedCandidate();
    await createFailedAttempt(retry);
    const retryStub = stubProvider(() => ({ passed: true }));
    const retryResult = await executeAndRecordNovelContinuityReviewTask(
      collectInput(retry, retryStub.provider),
    );
    expect(retryResult.status).toBe('retry_required');
    expect(retryStub.calls()).toBe(0);
    expect(await countLogs(retry.taskId)).toBe(0);
  });

  it('13. 非法成功 metadata：固定 MODEL_INVALID_RESPONSE，不落日志 / 额外字段', async () => {
    const cases: StubOptions[] = [
      { usage: { promptTokens: -1, completionTokens: 7 } },
      { usage: { promptTokens: 1.5, completionTokens: 7 } },
      { latencyMs: Number.POSITIVE_INFINITY },
      { resultProvider: '' },
      { resultModel: '' },
    ];
    for (const options of cases) {
      const fixture = await seedCandidate();
      const stub = stubProvider(() => ({ passed: true }), options);

      const caught = await executeAndRecordNovelContinuityReviewTask(
        collectInput(fixture, stub.provider),
      ).catch((error: unknown) => error);

      expect((caught as { code?: string }).code).toBe('MODEL_INVALID_RESPONSE');
      expect(await countLogs(fixture.taskId)).toBe(0);
      expect(await readRun(fixture.candidateId)).toMatchObject({
        status: 'failed',
        errorCode: 'MODEL_INVALID_RESPONSE',
      });
    }
  });

  it('14. usage 额外 prompt / messages：采集与日志只保留 token 两列', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      rawUsage: {
        promptTokens: 11,
        completionTokens: 7,
        prompt: 'SECRET-PROMPT',
        messages: ['SECRET-MESSAGE'],
      },
      latencyMs: 3,
    });
    const collector = createContinuityReviewTelemetryProvider(stub.provider);
    const result = await executeNovelContinuityReviewAttempt(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: collector.provider,
      writerWorkerId: 'worker-collector',
    });
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }
    expect(result.usage).toEqual({ promptTokens: 11, completionTokens: 7 });
    expect(collector.calls).toHaveLength(1);
    expect(collector.calls[0]?.usage).toEqual({ promptTokens: 11, completionTokens: 7 });
    expect(JSON.stringify(collector.calls)).not.toContain('SECRET-PROMPT');

    await recordCollectedContinuityReviewCalls({
      db,
      taskId: fixture.taskId,
      calls: collector.calls,
      success: true,
    });

    const logs = await readLogs(fixture.taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ promptTokens: 11, completionTokens: 7, success: true });
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain('SECRET-PROMPT');
    expect(serialized).not.toContain('SECRET-MESSAGE');
  });

  it('15. taskId 非法：稳定错误传播，不伪造日志', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const before = await db.llmCallLog.count();

    const caught = await executeAndRecordNovelContinuityReviewTask(
      collectInput(fixture, stub.provider, { taskId: 'not-a-uuid' }),
    ).catch((error: unknown) => error);

    expect((caught as { code?: string }).code).toBe('VALIDATION_FAILED');
    expect(stub.calls()).toBe(1);
    expect(await db.llmCallLog.count()).toBe(before);
  });

  it('16. 执行路径不写 task_contexts / audit，也不改 task / candidate / chapter 状态', async () => {
    const fixture = await seedCandidate();
    const before = await sideEffectSnapshot(fixture);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));

    const result = await executeAndRecordNovelContinuityReviewTask(
      collectInput(fixture, stub.provider),
    );

    expect(result.status).toBe('succeeded');
    expect(await sideEffectSnapshot(fixture)).toEqual(before);
    expect(await countLogs(fixture.taskId)).toBe(1);
  });
});
