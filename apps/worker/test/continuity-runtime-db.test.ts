/**
 * C1-D-D-D-H：`createWorkerRuntime` 的真实 PostgreSQL runOnce 回归。
 *
 * 复用 workflow 包的 C1 夹具，验证 runtime 注册、Provider 一致性与取消路径。
 *
 * 隔离（C1-D-D-D-H-REV-01）：本文件使用**专用临时数据库**，套件开始时在空库
 * 部署全部 migration，结束时删除。`WorkerRunner.runOnce()` 领取的是全局
 * `queued` 队列，因此不能依赖其它测试文件的清理或文件执行顺序：
 * - setup 先人为放入一个无关 `chapter.draft` queued task，再执行队列隔离；
 * - 隔离只允许作用于本文件创建的数据库（`current_database()` 校验）；
 * - 每例 afterEach 只清理本套件作品下的任务，并断言没有可领取残留。
 */

import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import type { PrismaClient } from '@novel/db';
import { createPrismaClient } from '@novel/db';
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

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

function requireDatabaseUrl(): string {
  const url = process.env['DATABASE_URL'];
  if (url === undefined || url.trim() === '') {
    throw new Error('集成测试需要真实 PostgreSQL：请设置 DATABASE_URL');
  }
  return url;
}

function withDatabase(connectionString: string, database: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  url.searchParams.set('schema', 'public');
  return url.toString();
}

const DATABASE_URL = requireDatabaseUrl();
const DATABASE_NAME = `novel_wc1dddh_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
const ADMIN_DATABASE_URL = withDatabase(DATABASE_URL, 'postgres');
const TEST_DATABASE_URL = withDatabase(DATABASE_URL, DATABASE_NAME);

const admin = createPrismaClient({ connectionString: ADMIN_DATABASE_URL, log: [] });
const db: PrismaClient = createPrismaClient({ connectionString: TEST_DATABASE_URL, log: [] });

let authorId = '';
let staleDraftTaskId = '';
let staleWorkId = '';

interface Fixture {
  readonly chain: C1WorkChain;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly taskId: string;
}

const chains: C1WorkChain[] = [];

/** 只允许对本文件创建的专用测试库执行队列级清理。 */
async function assertDedicatedDatabase(): Promise<void> {
  const rows = await db.$queryRawUnsafe<Array<{ name: string }>>(
    'SELECT current_database() AS "name"',
  );
  const current = rows[0]?.name;
  if (current !== DATABASE_NAME) {
    throw new Error(`队列隔离只允许在专用测试库执行，当前为 ${String(current)}`);
  }
}

/** 当前可领取（queued / processing）任务，按 claim 顺序返回。 */
async function claimableTaskIds(): Promise<string[]> {
  const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id" FROM "generation_tasks"
      WHERE "status" IN ('queued', 'processing')
      ORDER BY "created_at" ASC, "id" ASC`,
  );
  return rows.map((row) => row.id);
}

/**
 * 队列隔离：删除本专用库内所有可领取任务。
 *
 * 只用于 suite setup 模拟“其它测试遗留任务”；正常用例之间依赖
 * afterEach 按本套件 workId 精确清理，不会影响同库其它数据。
 */
async function isolateClaimableQueue(): Promise<number> {
  await assertDedicatedDatabase();
  return db.$executeRawUnsafe(
    `DELETE FROM "generation_tasks" WHERE "status" IN ('queued', 'processing')`,
  );
}

beforeAll(async () => {
  await admin.$executeRawUnsafe(`CREATE DATABASE "${DATABASE_NAME}"`);
  const migration = spawnSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['--filter', '@novel/db', 'migrate:deploy'],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
      encoding: 'utf8',
      shell: process.platform === 'win32',
    },
  );
  // 不回显 stdout/stderr：可能包含连接串。
  expect(migration.status, `migrate deploy exit=${String(migration.status)}`).toBe(0);
  await assertDedicatedDatabase();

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

  // 模拟其它测试遗留的 queued task：它比本套件任务更早，若未被隔离，
  // runOnce 会先领取它而不是 continuity task。
  const staleWork = await db.work.create({
    data: {
      authorId,
      title: `遗留作品-${randomUUID().slice(0, 8)}`,
      genreRulePackage: 'xuanhuan',
    },
    select: { id: true },
  });
  staleWorkId = staleWork.id;
  const staleChapter = await db.chapter.create({
    data: { workId: staleWork.id, chapterNo: 99, title: '遗留章节' },
    select: { id: true },
  });
  const staleDraft = await createC1DraftTask(db, {
    authorId,
    workId: staleWork.id,
    chapterId: staleChapter.id,
  });
  staleDraftTaskId = staleDraft.taskId;
  expect(await claimableTaskIds()).toEqual([staleDraftTaskId]);

  const deleted = await isolateClaimableQueue();
  expect(deleted).toBe(1);
  // setup 断言：隔离后当前数据库没有任何其它可领取任务。
  expect(await claimableTaskIds()).toEqual([]);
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
  // 失败 / cancel / mismatch 也必须清干净：专用库里不允许残留本套件任务。
  expect(await claimableTaskIds()).toEqual([]);
});

afterAll(async () => {
  try {
    if (staleWorkId !== '') {
      await cleanupC1(db, { runIds: [], workIds: [staleWorkId] }).catch(() => undefined);
    }
  } finally {
    await db.$disconnect().catch(() => undefined);
    // FORCE：即使还有残留连接也删除测试库。
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DATABASE_NAME}" WITH (FORCE)`);
    await admin.$disconnect().catch(() => undefined);
  }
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
  it('1. runOnce succeeded：只领取本套件任务、日志 1 条；后续任务仍可成功', async () => {
    const fixture = await seedFixture();
    // setup 后队列中只有本用例刚创建的 continuity task。
    expect(await claimableTaskIds()).toEqual([fixture.taskId]);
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
    expect(await claimableTaskIds()).toEqual([]);

    // 后续用例仍可成功：成功路径不留下阻碍下一次领取的残留状态。
    const second = await seedFixture();
    const secondStub = stubProvider();
    const secondRuntime = createWorkerRuntime(
      db,
      { MODEL_PROVIDER: 'mock' },
      { createProvider: () => secondStub.provider },
    );
    expect(await claimableTaskIds()).toEqual([second.taskId]);
    expect(await secondRuntime.runner.runOnce()).toBe('succeeded');
    expect(secondStub.calls()).toBe(1);
    expect(await readTask(second.taskId)).toMatchObject({ status: 'succeeded' });
    expect(await claimableTaskIds()).toEqual([]);
  });

  it('2. provider/model 不一致：TASK_MODEL_CONFIG_MISMATCH、Provider 0、仅领取 continuity task', async () => {
    // 预置的 chapter.draft 已在 suite setup 隔离；这里再次确认没有抢跑任务。
    expect(await db.generationTask.count({ where: { id: staleDraftTaskId } })).toBe(0);
    expect(await claimableTaskIds()).toEqual([]);

    const fixture = await seedFixture({ provider: 'other-provider', model: 'other-model' });
    expect(await claimableTaskIds()).toEqual([fixture.taskId]);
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
    expect(await claimableTaskIds()).toEqual([]);

    // 留下一个 queued continuity 任务：它必须由 afterEach 清理；若清理缺失，
    // 下一例会领取它并因 outcome 不符合预期而失败。
    const leftover = await seedFixture();
    expect(await claimableTaskIds()).toEqual([leftover.taskId]);
  });

  it('3. 执行期 cancel：lease-lost，不写 succeeded；processing 残留由 afterEach 清理', async () => {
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
    // cancel 后任务仍是 processing（不可再次 claim），必须由 afterEach 清掉。
    expect(await claimableTaskIds()).toEqual([fixture.taskId]);
  });
});
