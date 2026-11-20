/**
 * C1-D-D-D-G：`continuity.review` WorkflowDefinition（真实 PostgreSQL + Kernel）。
 *
 * 覆盖 WorkflowDefinition 形状、入口 / 执行后 task fence、四态映射、
 * Provider 0/1 次、日志与零副作用。
 */

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { TaskLeaseLostError } from '../src/errors.js';
import {
  WorkflowKernel,
  WorkflowRegistry,
  WorkflowStepError,
  type WorkflowTaskEnvelope,
} from '../src/kernel.js';
import { ModelProviderError, type ModelProvider, type ModelUsage } from '../src/model-types.js';
import { startNovelContinuityReviewAttempt } from '../src/novel/continuity-review-attempts.js';
import { executeNovelContinuityReviewAttempt } from '../src/novel/continuity-review-execution.js';
import { createNovelContinuityReviewWorkflow } from '../src/novel/continuity-review-workflow.js';
import { createGenerationTask } from '../src/queue.js';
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

const TASK_TYPE = 'continuity.review';
const WORKER = 'worker-wf';

let db: PrismaClient;
let authorId = '';

interface Fixture {
  readonly chain: C1WorkChain;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly taskId: string;
  readonly requestId: string;
  readonly envelope: WorkflowTaskEnvelope;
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

async function seedCandidateOnChapter(chain: C1WorkChain, chapterId: string): Promise<string> {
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
  return candidate.id;
}

async function seedFixture(): Promise<Fixture> {
  const chain = await seedC1Work(db, authorId);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const candidateId = await seedCandidateOnChapter(chain, chapter.chapterId);
  const requestId = `wf-${chapter.chapterId}`;
  const { task } = await createGenerationTask(db, {
    authorId,
    workId: chain.workId,
    chapterId: chapter.chapterId,
    requestId,
    taskType: TASK_TYPE,
    inputSnapshot: { candidateId },
    provider: 'stub',
    model: 'stub-model',
  });
  return {
    chain,
    chapterId: chapter.chapterId,
    candidateId,
    taskId: task.id,
    requestId,
    envelope: {
      taskId: task.id,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      requestId,
      taskType: TASK_TYPE,
      provider: 'stub',
      model: 'stub-model',
      input: { candidateId },
    },
  };
}

/** 把 queued 任务显式推进到 processing（模拟 Worker 领取，不经过全局 claim）。 */
async function startTask(taskId: string, workerId: string): Promise<void> {
  const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `UPDATE "generation_tasks"
        SET "status" = 'processing',
            "locked_by" = $2,
            "lease_until" = clock_timestamp() + interval '10 minutes',
            "heartbeat_at" = clock_timestamp(),
            "attempt_count" = "attempt_count" + 1,
            "current_step" = NULL,
            "error_code" = NULL
      WHERE "id" = $1::uuid AND "status" = 'queued'
      RETURNING "id"`,
    taskId,
    workerId,
  );
  if (rows.length !== 1) {
    throw new Error('任务未进入 processing');
  }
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

interface TaskRow {
  readonly status: string;
  readonly lockedBy: string | null;
  readonly cancelRequested: boolean;
}

async function readTask(taskId: string): Promise<TaskRow> {
  const rows = await db.$queryRawUnsafe<TaskRow[]>(
    `SELECT "status", "locked_by" AS "lockedBy",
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

interface StubOptions {
  readonly fail?: Error;
  readonly onCall?: () => Promise<void>;
  readonly usage?: ModelUsage;
  readonly latencyMs?: number;
}

interface StubProvider {
  readonly provider: ModelProvider;
  readonly calls: () => number;
}

function stubProvider(respond: () => unknown, options: StubOptions = {}): StubProvider {
  let calls = 0;
  const provider: ModelProvider = {
    name: 'stub',
    defaultModel: 'stub-model',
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
        provider: 'stub',
        model: 'stub-model',
        usage: options.usage ?? { promptTokens: 11, completionTokens: 7 },
        latencyMs: options.latencyMs ?? 3,
      };
    },
    async generateText(): Promise<never> {
      throw new Error('stub 不支持 generateText');
    },
  };
  return { provider, calls: () => calls };
}

interface KernelOptions {
  readonly workerId?: string;
  readonly isCancelled?: () => Promise<boolean>;
  readonly signal?: AbortSignal;
}

async function runWorkflow(
  envelope: WorkflowTaskEnvelope,
  provider: ModelProvider,
  options: KernelOptions = {},
): Promise<{ readonly status: string; readonly completedSteps: readonly string[] }> {
  const registry = new WorkflowRegistry();
  registry.register(createNovelContinuityReviewWorkflow({ db, provider }));
  const kernel = new WorkflowKernel(registry);
  return kernel.execute(envelope, {
    signal: options.signal ?? new AbortController().signal,
    isCancelled: options.isCancelled ?? (async () => false),
    onStepCompleted: async () => undefined,
    ...(options.workerId === undefined ? {} : { workerId: options.workerId }),
  });
}

async function countLogs(taskId: string): Promise<number> {
  return db.llmCallLog.count({ where: { taskId } });
}

async function readRun(
  candidateId: string,
): Promise<{ readonly status: string; readonly errorCode: string | null }> {
  const rows = await db.$queryRawUnsafe<Array<{ status: string; errorCode: string | null }>>(
    'SELECT "status", "error_code" AS "errorCode" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
    candidateId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('run 不存在');
  }
  return row;
}

async function sideEffectSnapshot(fixture: Fixture): Promise<unknown> {
  const workId = fixture.chain.workId;
  const [contexts, audits, tasks, candidates, chapters] = await Promise.all([
    db.taskContext.count(),
    db.auditLog.count(),
    db.generationTask.findMany({
      where: { workId },
      select: { id: true, status: true, currentStep: true },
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

async function expectStepError(
  run: Promise<unknown>,
  expected: { readonly code: string; readonly retryable: boolean },
): Promise<WorkflowStepError> {
  const caught = await run.catch((error: unknown) => error);
  expect(caught).toBeInstanceOf(WorkflowStepError);
  const error = caught as WorkflowStepError;
  expect(error.code).toBe(expected.code);
  expect(error.retryable).toBe(expected.retryable);
  return error;
}

describe('createNovelContinuityReviewWorkflow（C1-D-D-D-G）', () => {
  it('1. WorkflowDefinition：taskType / 单一步骤名固定', () => {
    const definition = createNovelContinuityReviewWorkflow({
      db,
      provider: stubProvider(() => ({})).provider,
    });

    expect(definition.taskType).toBe(TASK_TYPE);
    expect(definition.steps.map((step) => step.name)).toEqual(['execute_continuity_review']);
  });

  it('2. task 缺 chapterId：TASK_INPUT_INVALID、Provider 0', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    const stub = stubProvider(() => ({ passed: true }));

    await expectStepError(
      runWorkflow({ ...fixture.envelope, chapterId: null }, stub.provider, { workerId: WORKER }),
      { code: 'TASK_INPUT_INVALID', retryable: false },
    );
    expect(stub.calls()).toBe(0);
    expect(await countLogs(fixture.taskId)).toBe(0);
  });

  it('3. workerId 缺失：WORKFLOW_INTERNAL_ERROR、Provider 0', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    const stub = stubProvider(() => ({ passed: true }));

    await expectStepError(runWorkflow(fixture.envelope, stub.provider), {
      code: 'WORKFLOW_INTERNAL_ERROR',
      retryable: false,
    });
    expect(stub.calls()).toBe(0);
  });

  it('4. 数据库任务 taskType 非 continuity.review：WORKFLOW_INTERNAL_ERROR', async () => {
    const fixture = await seedFixture();
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
    });
    await startTask(taskId, WORKER);
    const stub = stubProvider(() => ({ passed: true }));

    await expectStepError(
      runWorkflow({ ...fixture.envelope, taskId }, stub.provider, { workerId: WORKER }),
      { code: 'WORKFLOW_INTERNAL_ERROR', retryable: false },
    );
    expect(stub.calls()).toBe(0);
  });

  it('5. 任务仍 queued：TaskLeaseLostError、Provider 0', async () => {
    const fixture = await seedFixture();
    const stub = stubProvider(() => ({ passed: true }));

    const caught = await runWorkflow(fixture.envelope, stub.provider, {
      workerId: WORKER,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(TaskLeaseLostError);
    expect(stub.calls()).toBe(0);
  });

  it('6. locked_by 不符：TaskLeaseLostError、Provider 0', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, 'worker-other');
    const stub = stubProvider(() => ({ passed: true }));

    const caught = await runWorkflow(fixture.envelope, stub.provider, {
      workerId: WORKER,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(TaskLeaseLostError);
    expect(stub.calls()).toBe(0);
  });

  it('7. 已请求取消：TaskLeaseLostError、Provider 0', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    await requestCancel(fixture.taskId);
    const stub = stubProvider(() => ({ passed: true }));

    const caught = await runWorkflow(fixture.envelope, stub.provider, {
      workerId: WORKER,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(TaskLeaseLostError);
    expect(stub.calls()).toBe(0);
  });

  it('8. 新 run succeeded：Provider 1 次、Kernel 成功、llm_call_logs 1 条', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));

    const result = await runWorkflow(fixture.envelope, stub.provider, { workerId: WORKER });

    expect(result).toEqual({ status: 'succeeded', completedSteps: ['execute_continuity_review'] });
    expect(stub.calls()).toBe(1);
    expect(await countLogs(fixture.taskId)).toBe(1);
    expect(await readRun(fixture.candidateId)).toMatchObject({ status: 'succeeded' });
  });

  it('9. 已有 succeeded terminal：Provider 0、步骤成功、不新增日志', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    const first = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    await runWorkflow(fixture.envelope, first.provider, { workerId: WORKER });
    expect(await countLogs(fixture.taskId)).toBe(1);

    const second = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const result = await runWorkflow(fixture.envelope, second.provider, { workerId: WORKER });

    expect(result.status).toBe('succeeded');
    expect(second.calls()).toBe(0);
    expect(await countLogs(fixture.taskId)).toBe(1);
  });

  it('10. busy：可重试 WORKFLOW_STEP_FAILED、Provider 0', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    await startNovelContinuityReviewAttempt(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: 'stub',
      model: 'stub-model',
      writerWorkerId: 'worker-other',
    });
    const stub = stubProvider(() => ({ passed: true }));

    await expectStepError(runWorkflow(fixture.envelope, stub.provider, { workerId: WORKER }), {
      code: 'WORKFLOW_STEP_FAILED',
      retryable: true,
    });
    expect(stub.calls()).toBe(0);
    expect(await countLogs(fixture.taskId)).toBe(0);
  });

  it('11. retry_required：不可重试 WORKFLOW_STEP_FAILED、Provider 0', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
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
    await expectStepError(runWorkflow(fixture.envelope, stub.provider, { workerId: WORKER }), {
      code: 'WORKFLOW_STEP_FAILED',
      retryable: false,
    });
    expect(stub.calls()).toBe(0);
    expect(await countLogs(fixture.taskId)).toBe(0);
  });

  it('12. Provider timeout：错误码 / retryability 保持，日志 false', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    const failure = new ModelProviderError('MODEL_TIMEOUT', '模型超时', {
      retryable: true,
      callMetadata: {
        provider: 'stub',
        model: 'stub-model',
        usage: { promptTokens: 4, completionTokens: 2 },
        latencyMs: 5,
      },
    });
    const stub = stubProvider(() => ({ passed: true }), { fail: failure });

    await expectStepError(runWorkflow(fixture.envelope, stub.provider, { workerId: WORKER }), {
      code: 'MODEL_TIMEOUT',
      retryable: true,
    });
    expect(stub.calls()).toBe(1);
    const logs = await db.llmCallLog.findMany({ where: { taskId: fixture.taskId } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ success: false, errorCode: 'MODEL_TIMEOUT' });
    expect(await readRun(fixture.candidateId)).toMatchObject({
      status: 'failed',
      errorCode: 'MODEL_TIMEOUT',
    });
  });

  it('13. 执行后 cancel 请求：TaskLeaseLostError，不写 Kernel 成功', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      onCall: async () => requestCancel(fixture.taskId),
    });

    const caught = await runWorkflow(fixture.envelope, stub.provider, {
      workerId: WORKER,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(TaskLeaseLostError);
    expect(await readRun(fixture.candidateId)).toMatchObject({ status: 'succeeded' });
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'processing',
      cancelRequested: true,
    });
  });

  it('14. 执行后 owner 变化：TaskLeaseLostError', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }), {
      onCall: async () => changeOwner(fixture.taskId, 'worker-new'),
    });

    const caught = await runWorkflow(fixture.envelope, stub.provider, {
      workerId: WORKER,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(TaskLeaseLostError);
    expect(await readTask(fixture.taskId)).toMatchObject({ lockedBy: 'worker-new' });
  });

  it('15. 执行后 isCancelled=true：TaskLeaseLostError', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    let checks = 0;

    const caught = await runWorkflow(fixture.envelope, stub.provider, {
      workerId: WORKER,
      isCancelled: async () => {
        checks += 1;
        return checks > 1;
      },
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(TaskLeaseLostError);
    expect(checks).toBeGreaterThanOrEqual(2);
  });

  it('16. 成功路径不写 task_contexts / audit，也不改 task / candidate / chapter 状态', async () => {
    const fixture = await seedFixture();
    await startTask(fixture.taskId, WORKER);
    const before = await sideEffectSnapshot(fixture);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));

    const result = await runWorkflow(fixture.envelope, stub.provider, { workerId: WORKER });

    expect(result.status).toBe('succeeded');
    expect(await sideEffectSnapshot(fixture)).toEqual(before);
    expect(await countLogs(fixture.taskId)).toBe(1);
  });
});
