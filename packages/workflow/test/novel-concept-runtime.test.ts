/**
 * C1-B-A2：Coordinator 1.1 + Concept ToolWorkflow + Runtime 单步事务。
 *
 * 全部使用真实 PostgreSQL，不联网、不 skip。
 *
 * 覆盖：
 * - 无候选 → concept.generate；
 * - artifact / revision / step / run 同一事务提交；
 * - draft → request_approval → waiting_approval；
 * - approved 后动态白名单不再开放 concept.generate；
 * - rejected 后允许新 revision；
 * - 旧 Worker 晚返回只留调用遥测，不写 artifact / step / run；
 * - 模型失败不写半成品；
 * - tool call telemetry 与 usage；
 * - 同步重试内容幂等，不重复 revision。
 */

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  NOVEL_ARTIFACT_TYPE_CONCEPT,
  NOVEL_CONCEPT_MOCK_OUTPUT,
  NOVEL_CONCEPT_SCHEMA_VERSION,
  NovelCoordinatorWorker,
  commitConceptCandidate,
  createNovelMockProvider,
  decideConceptArtifact,
  prepareConceptCandidate,
  startNovelRun,
} from '../src/index.js';
import type {
  ModelJsonInput,
  ModelJsonResult,
  ModelProvider,
  ModelTextResult,
} from '../src/model-types.js';
import { ModelProviderError } from '../src/model-types.js';
import { cleanupUser, closeTestDb, createTestUser, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId: string;
let otherAuthorId: string;
const createdRuns: string[] = [];

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
  otherAuthorId = (await createTestUser(db, 'author')).id;
});

beforeEach(() => {
  createdRuns.length = 0;
});

afterEach(async () => {
  if (createdRuns.length === 0) {
    return;
  }
  await db.$transaction(
    async (tx) => {
      for (const table of [
        'novel_artifact_decisions',
        'novel_artifact_revisions',
        'novel_artifacts',
        'novel_agent_calls',
        'novel_run_steps',
        'novel_runs',
      ]) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      await tx.novelArtifactDecision.deleteMany({
        where: { artifact: { runId: { in: createdRuns } } },
      });
      await tx.novelArtifactRevision.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelArtifact.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelAgentCall.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelRunStep.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelRun.deleteMany({ where: { id: { in: createdRuns } } });
      for (const table of [
        'novel_runs',
        'novel_run_steps',
        'novel_agent_calls',
        'novel_artifacts',
        'novel_artifact_revisions',
        'novel_artifact_decisions',
      ]) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
      }
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
});

afterAll(async () => {
  await cleanupUser(db, otherAuthorId);
  await cleanupUser(db, authorId);
  await closeTestDb();
});

async function startRun(owner = authorId, requestText = '想写一个悬疑向的东方玄幻长篇。') {
  const run = await startNovelRun(db, { authorId: owner, requestText });
  createdRuns.push(run.runId);
  return run;
}

function worker(provider: ModelProvider = createNovelMockProvider({ coordinatorMode: 'concept' })) {
  return new NovelCoordinatorWorker(db, {
    provider,
    workerId: 'worker-a2',
    claimAuthorId: authorId,
    leaseMs: 5_000,
    heartbeatIntervalMs: 1_000,
    maxAttempts: 1,
    modelCallTimeoutMs: 2_000,
  });
}

async function artifactOf(runId: string) {
  return db.novelArtifact.findUnique({
    where: { runId_artifactType: { runId, artifactType: NOVEL_ARTIFACT_TYPE_CONCEPT } },
    select: { id: true, status: true, currentRevision: true },
  });
}

async function runRow(runId: string) {
  return db.novelRun.findUnique({
    where: { id: runId },
    select: {
      status: true,
      stateVersion: true,
      stepCount: true,
      lockedBy: true,
      leaseUntil: true,
    },
  });
}

async function stepsOf(runId: string) {
  return db.novelRunStep.findMany({
    where: { runId },
    orderBy: { stepNo: 'asc' },
    select: { stepNo: true, toolName: true, status: true, errorCode: true },
  });
}

/** 记录 Coordinator 每次看到的动态 allowedTools。 */
function spyProvider(
  delegate: ModelProvider,
  seen: { readonly allowedTools: readonly string[] }[],
): ModelProvider {
  return {
    name: delegate.name,
    defaultModel: delegate.defaultModel,
    async generateJson(input: ModelJsonInput): Promise<ModelJsonResult> {
      const system = input.messages
        .filter((message) => message.role === 'system')
        .map((message) => message.content)
        .join('\n');
      if (system.includes('唯一语义调度中心')) {
        const user = input.messages.filter((message) => message.role === 'user').at(-1);
        if (user !== undefined) {
          const parsed = JSON.parse(user.content) as { allowedTools?: unknown };
          if (Array.isArray(parsed.allowedTools)) {
            seen.push({ allowedTools: parsed.allowedTools as string[] });
          }
        }
      }
      return delegate.generateJson(input);
    },
    async generateText(): Promise<ModelTextResult> {
      throw new ModelProviderError('MODEL_INVALID_RESPONSE', '测试 Provider 不支持文本输出');
    },
  };
}

/** 在 Concept 模型调用期间模拟另一个 Worker 抢占 run。 */
function takeoverDuringConcept(delegate: ModelProvider, runId: string): ModelProvider {
  return {
    name: delegate.name,
    defaultModel: delegate.defaultModel,
    async generateJson(input: ModelJsonInput): Promise<ModelJsonResult> {
      const system = input.messages
        .filter((message) => message.role === 'system')
        .map((message) => message.content)
        .join('\n');
      if (system.includes('你是 novel.concept')) {
        await db.novelRun.update({
          where: { id: runId },
          data: {
            stateVersion: { increment: 1 },
            lockedBy: 'worker-other',
            leaseUntil: new Date(Date.now() + 5_000),
          },
        });
      }
      return delegate.generateJson(input);
    },
    async generateText(): Promise<ModelTextResult> {
      throw new ModelProviderError('MODEL_INVALID_RESPONSE', '测试 Provider 不支持文本输出');
    },
  };
}

function failingConceptProvider(): ModelProvider {
  const delegate = createNovelMockProvider({ coordinatorMode: 'concept' });
  return {
    name: delegate.name,
    defaultModel: delegate.defaultModel,
    async generateJson(input: ModelJsonInput): Promise<ModelJsonResult> {
      const system = input.messages
        .filter((message) => message.role === 'system')
        .map((message) => message.content)
        .join('\n');
      if (system.includes('你是 novel.concept')) {
        throw new ModelProviderError('MODEL_TIMEOUT', '模拟 Concept 模型失败');
      }
      return delegate.generateJson(input);
    },
    async generateText(): Promise<ModelTextResult> {
      throw new ModelProviderError('MODEL_INVALID_RESPONSE', '测试 Provider 不支持文本输出');
    },
  };
}

describe('C1-B-A2 Runtime：concept.generate', () => {
  it('claimAuthorId 只领取本文件作者的 queued run，不抢占其它并行测试数据', async () => {
    const foreign = await startRun(otherAuthorId, '其它作者的并行测试 run');
    // created_at 只保留毫秒精度；留出确定的时间差，保证无过滤时会先领取 foreign。
    await new Promise((resolve) => setTimeout(resolve, 5));
    const target = await startRun(authorId, '本文件的隔离测试 run');

    expect(await worker().runOnce()).toBe('queued');

    expect(await artifactOf(target.runId)).not.toBeNull();
    expect(await artifactOf(foreign.runId)).toBeNull();
    expect((await runRow(foreign.runId))?.status).toBe('queued');
    expect((await runRow(foreign.runId))?.stepCount).toBe(0);
  });

  it('无候选 → concept.generate：artifact / revision / step / run 同一事务提交', async () => {
    const run = await startRun();
    const initialVersion = (await runRow(run.runId))!.stateVersion;
    const first = await worker().runOnce();
    expect(first).toBe('queued');

    const artifact = await artifactOf(run.runId);
    expect(artifact).not.toBeNull();
    expect(artifact?.status).toBe('draft');
    expect(artifact?.currentRevision).toBe(1);

    const revision = await db.novelArtifactRevision.findMany({
      where: { runId: run.runId },
      select: { revisionNo: true, schemaVersion: true, sourceAgent: true },
    });
    expect(revision).toEqual([
      {
        revisionNo: 1,
        schemaVersion: NOVEL_CONCEPT_SCHEMA_VERSION,
        sourceAgent: 'novel.concept',
      },
    ]);

    const row = await runRow(run.runId);
    expect(row?.status).toBe('queued');
    expect(row?.stepCount).toBe(1);
    expect(row?.stateVersion).toBe(initialVersion + 1);
    expect(row?.lockedBy).toBeNull();
    expect(row?.leaseUntil).toBeNull();

    const steps = await stepsOf(run.runId);
    expect(steps).toEqual([
      { stepNo: 1, toolName: 'concept.generate', status: 'succeeded', errorCode: null },
    ]);

    // tool 调用遥测与 step 解耦：模型调用完成即写，step_id 允许为空。
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, callKind: 'tool' },
      select: { callKind: true, stepId: true, success: true, provider: true, model: true },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      callKind: 'tool',
      stepId: null,
      success: true,
      provider: 'mock',
    });
  });

  it('draft → artifact.request_approval → waiting_approval（不调模型）', async () => {
    const run = await startRun();
    const spy = worker();
    expect(await spy.runOnce()).toBe('queued');

    const callsBefore = await db.novelAgentCall.count({
      where: { runId: run.runId, callKind: 'tool' },
    });
    expect(await spy.runOnce()).toBe('waiting_approval');

    const artifact = await artifactOf(run.runId);
    expect(artifact?.status).toBe('pending_approval');
    expect(artifact?.currentRevision).toBe(1);

    const row = await runRow(run.runId);
    expect(row?.status).toBe('waiting_approval');
    expect(row?.stepCount).toBe(2);
    expect(row?.lockedBy).toBeNull();
    expect(row?.leaseUntil).toBeNull();

    const steps = await stepsOf(run.runId);
    expect(steps[1]).toEqual({
      stepNo: 2,
      toolName: 'artifact.request_approval',
      status: 'succeeded',
      errorCode: null,
    });

    // 审批工具不调用模型，遥测数量保持不变。
    expect(await db.novelAgentCall.count({ where: { runId: run.runId, callKind: 'tool' } })).toBe(
      callsBefore,
    );
  });

  it('approved 后动态 allowedTools 不再包含 concept.generate，run 正常收尾', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const spy = worker(spyProvider(createNovelMockProvider({ coordinatorMode: 'concept' }), seen));

    expect(await spy.runOnce()).toBe('queued');
    expect(await spy.runOnce()).toBe('waiting_approval');
    const artifact = await artifactOf(run.runId);
    expect(artifact).not.toBeNull();

    await decideConceptArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: artifact!.id,
      expectedRunVersion: (await runRow(run.runId))!.stateVersion,
      revisionNo: 1,
      decision: 'approved',
    });

    expect(await spy.runOnce()).toBe('completed');
    const row = await runRow(run.runId);
    expect(row?.status).toBe('completed');
    expect(seen.at(-1)?.allowedTools).toEqual(['ask_user', 'world.generate', 'finish']);
  });

  it('rejected 后允许新 revision，且内容相同的旧 revision 不会被复用', async () => {
    const run = await startRun();
    const spy = worker();
    expect(await spy.runOnce()).toBe('queued');
    expect(await spy.runOnce()).toBe('waiting_approval');

    const artifact = await artifactOf(run.runId);
    const pendingVersion = (await runRow(run.runId))!.stateVersion;
    await decideConceptArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: artifact!.id,
      expectedRunVersion: pendingVersion,
      revisionNo: 1,
      decision: 'rejected',
    });

    expect(await spy.runOnce()).toBe('queued');
    const after = await artifactOf(run.runId);
    expect(after?.status).toBe('draft');
    expect(after?.currentRevision).toBe(2);
    const revisions = await db.novelArtifactRevision.findMany({
      where: { artifactId: artifact!.id },
      orderBy: { revisionNo: 'asc' },
      select: { revisionNo: true, content: true },
    });
    expect(revisions.map((revision) => revision.revisionNo)).toEqual([1, 2]);
    // Mock 输出固定，但 rejected → 新 revision 必须真正追加，而不是 dedup 复用旧 revision。
    expect(revisions[1]?.content).toEqual(NOVEL_CONCEPT_MOCK_OUTPUT as never);
  });
});

describe('C1-B-A2 Runtime：fence 与失败边界', () => {
  it('旧 Worker 晚返回：只写调用遥测，不写 artifact / step / run 状态', async () => {
    const run = await startRun();
    const initialVersion = (await runRow(run.runId))!.stateVersion;
    const provider = takeoverDuringConcept(
      createNovelMockProvider({ coordinatorMode: 'concept' }),
      run.runId,
    );

    expect(await worker(provider).runOnce()).toBe('lease-lost');

    expect(await artifactOf(run.runId)).toBeNull();
    expect(await stepsOf(run.runId)).toEqual([]);
    const row = await runRow(run.runId);
    expect(row?.status).toBe('running');
    expect(row?.stepCount).toBe(0);
    expect(row?.stateVersion).toBe(initialVersion + 1); // 只被模拟的另一个 Worker 推进一次

    // 模型调用确实发生并留下脱敏遥测。
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, callKind: 'tool' },
      select: { callKind: true, success: true },
    });
    expect(calls).toEqual([{ callKind: 'tool', success: true }]);
  });

  it('模型失败不写半成品，失败只影响当前 run step', async () => {
    const run = await startRun();
    expect(await worker(failingConceptProvider()).runOnce()).toBe('failed');

    expect(await artifactOf(run.runId)).toBeNull();
    const row = await runRow(run.runId);
    expect(row?.status).toBe('failed');
    expect(row?.stepCount).toBe(1);
    const steps = await stepsOf(run.runId);
    expect(steps).toEqual([
      { stepNo: 1, toolName: 'concept.generate', status: 'failed', errorCode: 'MODEL_TIMEOUT' },
    ]);

    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, callKind: 'tool' },
      select: { callKind: true, success: true, errorCode: true },
    });
    expect(calls).toEqual([{ callKind: 'tool', success: false, errorCode: 'MODEL_TIMEOUT' }]);
  });

  it('同步重试：同内容重复提交不新增 revision', async () => {
    const run = await startRun();
    const provider = createNovelMockProvider({ coordinatorMode: 'concept' });
    const prepared = await prepareConceptCandidate(db, {
      authorId,
      runId: run.runId,
      provider,
    });

    const first = await db.$transaction((tx) =>
      commitConceptCandidate(tx, { authorId, runId: run.runId, prepared }),
    );
    const second = await db.$transaction((tx) =>
      commitConceptCandidate(tx, { authorId, runId: run.runId, prepared }),
    );

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.revisionNo).toBe(1);
    expect(await db.novelArtifactRevision.count({ where: { runId: run.runId } })).toBe(1);
    expect(await db.novelRunStep.count({ where: { runId: run.runId } })).toBe(0);
  });

  it('跨作者：其他作者无法通过同一 run 生成候选', async () => {
    const run = await startRun();
    await expect(
      prepareConceptCandidate(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        provider: createNovelMockProvider({ coordinatorMode: 'concept' }),
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_NOT_FOUND' });
    expect(await artifactOf(run.runId)).toBeNull();
    expect(await stepsOf(run.runId)).toEqual([]);
  });
});
