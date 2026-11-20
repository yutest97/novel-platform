/**
 * C1-D-D-D-H：`continuity.review` 接入 WorkerRunner 的运行时回归。
 *
 * 覆盖 runOnce 成功 / 预检不一致 / Provider 超时重试 / busy / retry_required /
 * 执行期 cancel / owner 变化 / 零副作用。
 */

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ModelProviderError, type ModelProvider } from '../src/model-types.js';
import { startNovelContinuityReviewAttempt } from '../src/novel/continuity-review-attempts.js';
import { executeNovelContinuityReviewAttempt } from '../src/novel/continuity-review-execution.js';
import { createNovelContinuityReviewWorkflow } from '../src/novel/continuity-review-workflow.js';
import { createGenerationTask } from '../src/queue.js';
import { WorkflowKernel, WorkflowRegistry } from '../src/kernel.js';
import { WorkerRunner } from '../src/worker.js';
import {
  C1_LONG_TEXT,
  cleanupC1,
  createC1DraftTask,
  seedC1Chapter,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from './helpers/c1-work.js';
import { closeTestDb, createTestUser, silentLogger, testDb } from './helpers/db.js';

const TASK_TYPE = 'continuity.review';
const WORKER = 'worker-continuity';
const PROVIDER_NAME = 'stub';
const MODEL_NAME = 'stub-model';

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

async function seedCandidateOnChapter(
  chain: C1WorkChain,
  chapterId: string,
): Promise<{ readonly taskId: string; readonly candidateId: string }> {
  const { taskId } = await createC1DraftTask(db, { authorId, workId: chain.workId, chapterId });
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
  // 只保留 continuity 任务可被领取：draft 任务标记 cancelled（queued → cancelled 合法）。
  await db.$executeRawUnsafe(
    `UPDATE "generation_tasks" SET "status" = 'cancelled'
      WHERE "id" = $1::uuid AND "status" = 'queued'`,
    taskId,
  );
  return { taskId, candidateId: candidate.id };
}

async function seedFixture(
  options: { readonly provider?: string; readonly model?: string } = {},
): Promise<Fixture> {
  const chain = await seedC1Work(db, authorId);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const { candidateId } = await seedCandidateOnChapter(chain, chapter.chapterId);
  const { task } = await createGenerationTask(db, {
    authorId,
    workId: chain.workId,
    chapterId: chapter.chapterId,
    requestId: `wfh-${chapter.chapterId}`,
    taskType: TASK_TYPE,
    inputSnapshot: { candidateId },
    provider: options.provider ?? PROVIDER_NAME,
    model: options.model ?? MODEL_NAME,
  });
  return { chain, chapterId: chapter.chapterId, candidateId, taskId: task.id };
}

interface StubOptions {
  readonly fail?: Error;
  readonly onCall?: () => Promise<void>;
}

interface StubProvider {
  readonly provider: ModelProvider;
  readonly calls: () => number;
}

function stubProvider(respond: () => unknown, options: StubOptions = {}): StubProvider {
  let calls = 0;
  const provider: ModelProvider = {
    name: PROVIDER_NAME,
    defaultModel: MODEL_NAME,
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
        provider: PROVIDER_NAME,
        model: MODEL_NAME,
        usage: { promptTokens: 11, completionTokens: 7 },
        latencyMs: 3,
      };
    },
    async generateText(): Promise<never> {
      throw new Error('stub 不支持 generateText');
    },
  };
  return { provider, calls: () => calls };
}

function createRunner(provider: ModelProvider): WorkerRunner {
  const registry = new WorkflowRegistry();
  registry.register(createNovelContinuityReviewWorkflow({ db, provider }));
  return new WorkerRunner(db, new WorkflowKernel(registry), {
    provider,
    workerId: WORKER,
    leaseMs: 30_000,
    heartbeatIntervalMs: 120_000,
    pollIntervalMs: 10,
    sweepIntervalMs: 120_000,
    logger: silentLogger,
  });
}

interface TaskRow {
  readonly status: string;
  readonly attemptCount: number;
  readonly currentStep: string | null;
  readonly errorCode: string | null;
  readonly lockedBy: string | null;
  readonly cancelRequested: boolean;
}

async function readTask(taskId: string): Promise<TaskRow> {
  const rows = await db.$queryRawUnsafe<TaskRow[]>(
    `SELECT "status", "attempt_count" AS "attemptCount", "current_step" AS "currentStep",
            "error_code" AS "errorCode", "locked_by" AS "lockedBy",
            ("cancel_requested_at" IS NOT NULL) AS "cancelRequested"
       FROM "generation_tasks" WHERE "id" = $1::uuid`,
    taskId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('任务不存在');
  }
  return row;
}

async function countRuns(candidateId: string): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
    candidateId,
  );
  return rows[0]?.total ?? 0;
}

async function countLogs(taskId: string): Promise<number> {
  return db.llmCallLog.count({ where: { taskId } });
}

async function readRun(candidateId: string): Promise<{ readonly status: string }> {
  const rows = await db.$queryRawUnsafe<Array<{ status: string }>>(
    'SELECT "status" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
    candidateId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('run 不存在');
  }
  return row;
}

async function requestCancel(taskId: string): Promise<void> {
  await db.$executeRawUnsafe(
    'UPDATE "generation_tasks" SET "cancel_requested_at" = clock_timestamp() WHERE "id" = $1::uuid',
    taskId,
  );
}

async function changeOwner(taskId: string, workerId: string): Promise<void> {
  await db.$executeRawUnsafe(
    'UPDATE "generation_tasks" SET "locked_by" = $2 WHERE "id" = $1::uuid',
    taskId,
    workerId,
  );
}

async function sideEffectSnapshot(fixture: Fixture): Promise<unknown> {
  const workId = fixture.chain.workId;
  const [contexts, audits, candidates, chapters] = await Promise.all([
    db.taskContext.count(),
    db.auditLog.count(),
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
  return { contexts, audits, candidates, chapters };
}

describe('continuity.review WorkerRunner（C1-D-D-D-H）', () => {
  it('1. runOnce 成功：task succeeded、current_step、review succeeded、日志 1 条', async () => {
    const fixture = await seedFixture();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));

    const outcome = await createRunner(stub.provider).runOnce();

    expect(outcome).toBe('succeeded');
    expect(stub.calls()).toBe(1);
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'succeeded',
      attemptCount: 1,
      currentStep: 'execute_continuity_review',
      errorCode: null,
    });
    expect(await readRun(fixture.candidateId)).toMatchObject({ status: 'succeeded' });
    expect(await countLogs(fixture.taskId)).toBe(1);
  });

  it('2. provider/model 不一致：TASK_MODEL_CONFIG_MISMATCH、Provider 0、未进 workflow', async () => {
    const fixture = await seedFixture({ provider: 'other-provider', model: 'other-model' });
    const stub = stubProvider(() => ({ passed: true }));

    const outcome = await createRunner(stub.provider).runOnce();

    expect(outcome).toBe('failed');
    expect(stub.calls()).toBe(0);
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'failed',
      errorCode: 'TASK_MODEL_CONFIG_MISMATCH',
    });
    expect(await countRuns(fixture.candidateId)).toBe(0);
    expect(await countLogs(fixture.taskId)).toBe(0);
  });

  it('3. Provider 超时可重试：任务回到 queued，错误码保留', async () => {
    const fixture = await seedFixture();
    const stub = stubProvider(() => ({ passed: true }), {
      fail: new ModelProviderError('MODEL_TIMEOUT', '模型超时', { retryable: true }),
    });

    const outcome = await createRunner(stub.provider).runOnce();

    expect(outcome).toBe('retried');
    expect(stub.calls()).toBe(1);
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'queued',
      attemptCount: 1,
      errorCode: 'MODEL_TIMEOUT',
    });
    expect(await readRun(fixture.candidateId)).toMatchObject({ status: 'failed' });
    expect(await countLogs(fixture.taskId)).toBe(0);
  });

  it('4. busy：可重试 WORKFLOW_STEP_FAILED，任务回到 queued', async () => {
    const fixture = await seedFixture();
    await startNovelContinuityReviewAttempt(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: PROVIDER_NAME,
      model: MODEL_NAME,
      writerWorkerId: 'worker-other',
    });
    const stub = stubProvider(() => ({ passed: true }));

    const outcome = await createRunner(stub.provider).runOnce();

    expect(outcome).toBe('retried');
    expect(stub.calls()).toBe(0);
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'queued',
      errorCode: 'WORKFLOW_STEP_FAILED',
    });
    expect(await countLogs(fixture.taskId)).toBe(0);
  });

  it('5. retry_required：不可重试 WORKFLOW_STEP_FAILED，任务 failed', async () => {
    const fixture = await seedFixture();
    const failing = stubProvider(() => ({ passed: true }), {
      fail: new ModelProviderError('MODEL_TIMEOUT', '首次失败'),
    });
    await executeNovelContinuityReviewAttempt(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: failing.provider,
      writerWorkerId: 'worker-first',
    }).catch(() => undefined);

    const stub = stubProvider(() => ({ passed: true }));
    const outcome = await createRunner(stub.provider).runOnce();

    expect(outcome).toBe('failed');
    expect(stub.calls()).toBe(0);
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'failed',
      errorCode: 'WORKFLOW_STEP_FAILED',
    });
    expect(await countLogs(fixture.taskId)).toBe(0);
  });

  it('6. 执行期 cancel：lease-lost，不写 succeeded，run 已 atomic 成功', async () => {
    const fixture = await seedFixture();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      onCall: async () => requestCancel(fixture.taskId),
    });

    const outcome = await createRunner(stub.provider).runOnce();

    expect(outcome).toBe('lease-lost');
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'processing',
      cancelRequested: true,
    });
    expect(await readRun(fixture.candidateId)).toMatchObject({ status: 'succeeded' });
    expect(await countLogs(fixture.taskId)).toBe(1);
  });

  it('7. 执行期 owner 变化：lease-lost，不写 succeeded', async () => {
    const fixture = await seedFixture();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      onCall: async () => changeOwner(fixture.taskId, 'worker-new'),
    });

    const outcome = await createRunner(stub.provider).runOnce();

    expect(outcome).toBe('lease-lost');
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'processing',
      lockedBy: 'worker-new',
    });
  });

  it('8. 成功路径不写 task_contexts / audit，不改 candidate / chapter', async () => {
    const fixture = await seedFixture();
    const before = await sideEffectSnapshot(fixture);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));

    const outcome = await createRunner(stub.provider).runOnce();

    expect(outcome).toBe('succeeded');
    expect(await sideEffectSnapshot(fixture)).toEqual(before);
    expect(await countLogs(fixture.taskId)).toBe(1);
  });
});
