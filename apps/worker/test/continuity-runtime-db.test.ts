/**
 * C1-D-D-D-H：`createWorkerRuntime` 的真实 PostgreSQL runOnce 回归。
 *
 * 复用 workflow 包的 C1 夹具，验证 runtime 注册、Provider 一致性与取消路径。
 */

import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { disconnectPrisma, getPrismaClient } from '@novel/db';
import { createGenerationTask, type ModelProvider } from '@novel/workflow';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  C1_LONG_TEXT,
  cleanupC1,
  createC1DraftTask,
  seedC1Chapter,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from '../../../packages/workflow/test/helpers/c1-work.js';

import { createWorkerRuntime } from '../src/runtime.js';

const TASK_TYPE = 'continuity.review';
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
  db = getPrismaClient();
  const user = await db.user.create({
    data: {
      email: `c1d-h-${randomUUID()}@example.test`,
      passwordHash: '$argon2id$stub',
      role: 'author',
      status: 'active',
      mustChangePassword: false,
    },
    select: { id: true },
  });
  authorId = user.id;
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
  await disconnectPrisma();
});

interface StubProvider {
  readonly provider: ModelProvider;
  readonly calls: () => number;
}

function stubProvider(onCall?: () => Promise<void>): StubProvider {
  let calls = 0;
  const provider: ModelProvider = {
    name: PROVIDER_NAME,
    defaultModel: MODEL_NAME,
    async generateJson() {
      calls += 1;
      if (onCall !== undefined) {
        await onCall();
      }
      return {
        json: { passed: true, memoryTruncated: false, issues: [] },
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

async function seedFixture(
  options: { readonly provider?: string; readonly model?: string } = {},
): Promise<Fixture> {
  const chain = await seedC1Work(db, authorId);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const { taskId: draftTaskId } = await createC1DraftTask(db, {
    authorId,
    workId: chain.workId,
    chapterId: chapter.chapterId,
  });
  const existing = await db.chapterContract.count({ where: { chapterId: chapter.chapterId } });
  const contract = await db.chapterContract.create({
    data: {
      workId: chain.workId,
      chapterId: chapter.chapterId,
      generationTaskId: draftTaskId,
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
      chapterId: chapter.chapterId,
      generationTaskId: draftTaskId,
      contractId: contract.id,
      content: `${C1_LONG_TEXT}候选正文`,
      wordCount: 1200,
      structuredPlan: {},
      status: 'candidate',
    },
    select: { id: true },
  });
  // 只保留 continuity 任务可被领取：draft 任务标记 cancelled。
  await db.$executeRawUnsafe(
    `UPDATE "generation_tasks" SET "status" = 'cancelled'
      WHERE "id" = $1::uuid AND "status" = 'queued'`,
    draftTaskId,
  );
  const { task } = await createGenerationTask(db, {
    authorId,
    workId: chain.workId,
    chapterId: chapter.chapterId,
    requestId: `wfh-${randomUUID()}`,
    taskType: TASK_TYPE,
    inputSnapshot: { candidateId: candidate.id },
    provider: options.provider ?? PROVIDER_NAME,
    model: options.model ?? MODEL_NAME,
  });
  return { chain, chapterId: chapter.chapterId, candidateId: candidate.id, taskId: task.id };
}

interface TaskRow {
  readonly status: string;
  readonly errorCode: string | null;
  readonly currentStep: string | null;
  readonly cancelRequested: boolean;
}

async function readTask(taskId: string): Promise<TaskRow> {
  const rows = await db.$queryRawUnsafe<TaskRow[]>(
    `SELECT "status", "error_code" AS "errorCode", "current_step" AS "currentStep",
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

async function countLogs(taskId: string): Promise<number> {
  return db.llmCallLog.count({ where: { taskId } });
}

describe('createWorkerRuntime continuity runOnce（C1-D-D-D-H）', () => {
  it('1. runtime runOnce succeeded：task succeeded、review succeeded、日志 1 条且身份一致', async () => {
    const fixture = await seedFixture();
    const stub = stubProvider();
    const runtime = createWorkerRuntime(
      db,
      { MODEL_PROVIDER: 'mock' },
      { createProvider: () => stub.provider },
    );

    const outcome = await runtime.runner.runOnce();

    expect(outcome).toBe('succeeded');
    expect(stub.calls()).toBe(1);
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'succeeded',
      currentStep: 'execute_continuity_review',
      errorCode: null,
    });
    const logs = await db.llmCallLog.findMany({ where: { taskId: fixture.taskId } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      provider: PROVIDER_NAME,
      model: MODEL_NAME,
      success: true,
    });
  });

  it('2. provider/model 不一致：TASK_MODEL_CONFIG_MISMATCH、Provider 0', async () => {
    const fixture = await seedFixture({ provider: 'other-provider', model: 'other-model' });
    const stub = stubProvider();
    const runtime = createWorkerRuntime(
      db,
      { MODEL_PROVIDER: 'mock' },
      { createProvider: () => stub.provider },
    );

    const outcome = await runtime.runner.runOnce();

    expect(outcome).toBe('failed');
    expect(stub.calls()).toBe(0);
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'failed',
      errorCode: 'TASK_MODEL_CONFIG_MISMATCH',
    });
    expect(await countLogs(fixture.taskId)).toBe(0);
  });

  it('3. 执行期 cancel：lease-lost，不写 succeeded', async () => {
    const fixture = await seedFixture();
    const stub = stubProvider(async () => {
      await db.$executeRawUnsafe(
        'UPDATE "generation_tasks" SET "cancel_requested_at" = clock_timestamp() WHERE "id" = $1::uuid',
        fixture.taskId,
      );
    });
    const runtime = createWorkerRuntime(
      db,
      { MODEL_PROVIDER: 'mock' },
      { createProvider: () => stub.provider },
    );

    const outcome = await runtime.runner.runOnce();

    expect(outcome).toBe('lease-lost');
    expect(await readTask(fixture.taskId)).toMatchObject({
      status: 'processing',
      cancelRequested: true,
    });
  });
});
