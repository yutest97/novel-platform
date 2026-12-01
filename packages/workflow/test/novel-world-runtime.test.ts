/**
 * C1-B-B1-B1：Coordinator 1.2 + world.generate + 通用 artifact 审批路由。
 *
 * 全部使用真实 PostgreSQL，不联网、不 skip。
 *
 * 覆盖：
 * - 未 approved Concept 时 world.generate 不在 allowedTools，模型伪造时被 Runtime 拒绝；
 * - approved Concept + 无 World → world.generate 同事务写 artifact / revision / step / run；
 * - World draft → 下一轮只允许 request approval；
 * - 通用 approval / decision 按数据库类型路由到 world，Concept 行为不回归；
 * - 作者批准 World → run queued，再次运行 finish；
 * - World rejected → 只重新生成 World revision N+1；
 * - 跨 run / 伪造型不能审批；
 * - 旧 Worker 晚返回只留遥测；
 * - 同内容 world.generate 幂等。
 */

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  NOVEL_ARTIFACT_TYPE_CONCEPT,
  NOVEL_ARTIFACT_TYPE_WORLD,
  NOVEL_WORLD_MOCK_OUTPUT,
  NOVEL_WORLD_SCHEMA_VERSION,
  NovelCoordinatorWorker,
  commitWorldCandidate,
  createNovelMockProvider,
  decideArtifact,
  decideConceptArtifact,
  prepareWorldCandidate,
  requestConceptApproval,
  requestWorldApproval,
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

function worldWorker(
  provider: ModelProvider = createNovelMockProvider({ coordinatorMode: 'world' }),
) {
  return new NovelCoordinatorWorker(db, {
    provider,
    workerId: 'worker-b1b1',
    claimAuthorId: authorId,
    leaseMs: 5_000,
    heartbeatIntervalMs: 1_000,
    maxAttempts: 1,
    modelCallTimeoutMs: 2_000,
  });
}

async function artifactOf(runId: string, artifactType: string) {
  return db.novelArtifact.findUnique({
    where: { runId_artifactType: { runId, artifactType } },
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

/** 从 Coordinator 的 user JSON 输入里记录动态 allowedTools。 */
function recordAllowedTools(
  input: ModelJsonInput,
  seen: { readonly allowedTools: readonly string[] }[],
): void {
  const user = input.messages.filter((message) => message.role === 'user').at(-1);
  if (user === undefined) {
    return;
  }
  const parsed = JSON.parse(user.content) as { allowedTools?: unknown };
  if (Array.isArray(parsed.allowedTools)) {
    seen.push({ allowedTools: parsed.allowedTools as string[] });
  }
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
        recordAllowedTools(input, seen);
      }
      return delegate.generateJson(input);
    },
    async generateText(): Promise<ModelTextResult> {
      throw new ModelProviderError('MODEL_INVALID_RESPONSE', '测试 Provider 不支持文本输出');
    },
  };
}

/** 把 Coordinator 输出固定成 world.generate，用于验证 Runtime 白名单。 */
function forgedWorldProvider(
  delegate: ModelProvider,
  seen: { readonly allowedTools: readonly string[] }[] = [],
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
        recordAllowedTools(input, seen);
        return {
          json: {
            action: 'call_tool',
            tool: 'world.generate',
            objective: '伪造世界观生成',
            input: {
              question: null,
              options: [],
              finishReason: null,
              focus: null,
              artifactId: null,
              revisionNo: null,
            },
            decisionSummary: '模型试图越权生成世界观。',
          },
          provider: 'test',
          model: 'forced',
          usage: { promptTokens: 0, completionTokens: 0 },
          latencyMs: 0,
        };
      }
      return delegate.generateJson(input);
    },
    async generateText(): Promise<ModelTextResult> {
      throw new ModelProviderError('MODEL_INVALID_RESPONSE', '测试 Provider 不支持文本输出');
    },
  };
}

/** 在 World 模型调用期间模拟另一个 Worker 抢占 run。 */
function takeoverDuringWorld(delegate: ModelProvider, runId: string): ModelProvider {
  return {
    name: delegate.name,
    defaultModel: delegate.defaultModel,
    async generateJson(input: ModelJsonInput): Promise<ModelJsonResult> {
      const system = input.messages
        .filter((message) => message.role === 'system')
        .map((message) => message.content)
        .join('\n');
      if (system.includes('你是 novel.world')) {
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

async function approveConcept(runId: string, worker: NovelCoordinatorWorker) {
  expect(await worker.runOnce()).toBe('queued');
  expect(await worker.runOnce()).toBe('waiting_approval');
  const concept = await artifactOf(runId, NOVEL_ARTIFACT_TYPE_CONCEPT);
  expect(concept?.status).toBe('pending_approval');
  await decideConceptArtifact(db, {
    authorId,
    runId,
    artifactId: concept!.id,
    expectedRunVersion: (await runRow(runId))!.stateVersion,
    revisionNo: 1,
    decision: 'approved',
  });
  return concept!;
}

describe('C1-B-B1-B1 Runtime：world.generate', () => {
  it('未 approved Concept 时 world.generate 不在 allowedTools，伪造调用被拒绝', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const provider = forgedWorldProvider(
      createNovelMockProvider({ coordinatorMode: 'world' }),
      seen,
    );

    expect(await worldWorker(provider).runOnce()).toBe('failed');

    // Runtime 在调用任何工具前按数据库状态拒绝。
    expect(seen[0]?.allowedTools).toEqual(['ask_user', 'concept.generate', 'finish']);
    expect(await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD)).toBeNull();
    expect(await stepsOf(run.runId)).toEqual([
      {
        stepNo: 1,
        toolName: 'world.generate',
        status: 'failed',
        errorCode: 'NOVEL_RUN_TOOL_NOT_ALLOWED',
      },
    ]);
    expect((await runRow(run.runId))?.stepCount).toBe(1);
  });

  it('approved Concept + 无 World → world.generate 同事务写 artifact / revision / step / run', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const worker = worldWorker(
      spyProvider(createNovelMockProvider({ coordinatorMode: 'world' }), seen),
    );
    const concept = await approveConcept(run.runId, worker);
    const initialVersion = (await runRow(run.runId))!.stateVersion;

    expect(await worker.runOnce()).toBe('queued');

    expect(seen.at(-1)?.allowedTools).toEqual(['ask_user', 'world.generate', 'finish']);

    const world = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD);
    expect(world?.status).toBe('draft');
    expect(world?.currentRevision).toBe(1);

    const revisions = await db.novelArtifactRevision.findMany({
      where: {
        runId: run.runId,
        artifact: { artifactType: NOVEL_ARTIFACT_TYPE_WORLD },
      },
      select: {
        revisionNo: true,
        schemaVersion: true,
        sourceAgent: true,
        sourceAgentVersion: true,
        dependsOnArtifactId: true,
        dependsOnRevisionNo: true,
        content: true,
      },
    });
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({
      revisionNo: 1,
      schemaVersion: NOVEL_WORLD_SCHEMA_VERSION,
      sourceAgent: 'novel.world',
      dependsOnArtifactId: concept.id,
      dependsOnRevisionNo: 1,
    });
    expect(revisions[0]?.content).toEqual(NOVEL_WORLD_MOCK_OUTPUT);

    const row = await runRow(run.runId);
    expect(row?.status).toBe('queued');
    expect(row?.stepCount).toBe(3);
    expect(row?.stateVersion).toBe(initialVersion + 1);
    expect(row?.lockedBy).toBeNull();
    expect(row?.leaseUntil).toBeNull();

    expect((await stepsOf(run.runId)).at(-1)).toEqual({
      stepNo: 3,
      toolName: 'world.generate',
      status: 'succeeded',
      errorCode: null,
    });

    // concept + world 两次真实模型调用，各一条脱敏遥测。
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, callKind: 'tool' },
      orderBy: { createdAt: 'asc' },
      select: {
        callKind: true,
        stepId: true,
        success: true,
        provider: true,
        errorCode: true,
      },
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      callKind: 'tool',
      stepId: null,
      success: true,
      provider: 'mock',
      errorCode: null,
    });
  });

  it('World draft → 下一轮只允许 request approval，并由通用审批路由送审 world', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const worker = worldWorker(
      spyProvider(createNovelMockProvider({ coordinatorMode: 'world' }), seen),
    );
    await approveConcept(run.runId, worker);
    expect(await worker.runOnce()).toBe('queued');

    const toolCallsBefore = await db.novelAgentCall.count({
      where: { runId: run.runId, callKind: 'tool' },
    });

    expect(await worker.runOnce()).toBe('waiting_approval');

    expect(seen.at(-1)?.allowedTools).toEqual(['ask_user', 'artifact.request_approval', 'finish']);
    expect((await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD))?.status).toBe(
      'pending_approval',
    );
    // Concept 已 approved，通用审批没有把它重置。
    expect((await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_CONCEPT))?.status).toBe('approved');

    const row = await runRow(run.runId);
    expect(row?.status).toBe('waiting_approval');
    expect(row?.stepCount).toBe(4);
    expect((await stepsOf(run.runId)).at(-1)).toEqual({
      stepNo: 4,
      toolName: 'artifact.request_approval',
      status: 'succeeded',
      errorCode: null,
    });
    // 审批工具不调用模型。
    expect(await db.novelAgentCall.count({ where: { runId: run.runId, callKind: 'tool' } })).toBe(
      toolCallsBefore,
    );
  });

  it('通用 decision 按数据库类型批准 World → run queued；再次运行 finish', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const worker = worldWorker(
      spyProvider(createNovelMockProvider({ coordinatorMode: 'world' }), seen),
    );
    await approveConcept(run.runId, worker);
    expect(await worker.runOnce()).toBe('queued');
    expect(await worker.runOnce()).toBe('waiting_approval');

    const world = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD);
    const approved = await decideArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: world!.id,
      expectedRunVersion: (await runRow(run.runId))!.stateVersion,
      revisionNo: 1,
      decision: 'approved',
    });
    expect(approved.status).toBe('approved');
    expect(approved.deduplicated).toBe(false);
    expect((await runRow(run.runId))?.status).toBe('queued');

    expect(await worker.runOnce()).toBe('completed');
    expect(seen.at(-1)?.allowedTools).toEqual(['ask_user', 'characters.generate', 'finish']);
    expect((await stepsOf(run.runId)).at(-1)).toEqual({
      stepNo: 5,
      toolName: 'finish',
      status: 'succeeded',
      errorCode: null,
    });
    expect((await runRow(run.runId))?.status).toBe('completed');
  });

  it('World rejected → 只重新生成 World revision N+1，Concept 保持不变', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const worker = worldWorker(
      spyProvider(createNovelMockProvider({ coordinatorMode: 'world' }), seen),
    );
    const concept = await approveConcept(run.runId, worker);
    expect(await worker.runOnce()).toBe('queued');
    expect(await worker.runOnce()).toBe('waiting_approval');

    const world = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD);
    await decideArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: world!.id,
      expectedRunVersion: (await runRow(run.runId))!.stateVersion,
      revisionNo: 1,
      decision: 'rejected',
    });

    expect(await worker.runOnce()).toBe('queued');
    expect(seen.at(-1)?.allowedTools).toEqual(['ask_user', 'world.generate', 'finish']);

    const after = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD);
    expect(after?.status).toBe('draft');
    expect(after?.currentRevision).toBe(2);

    const worldRevisions = await db.novelArtifactRevision.findMany({
      where: { artifactId: world!.id },
      orderBy: { revisionNo: 'asc' },
      select: { revisionNo: true },
    });
    expect(worldRevisions.map((revision) => revision.revisionNo)).toEqual([1, 2]);

    const conceptAfter = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_CONCEPT);
    expect(conceptAfter?.status).toBe('approved');
    expect(conceptAfter?.currentRevision).toBe(1);
    expect(conceptAfter?.id).toBe(concept.id);
    expect(await db.novelArtifactRevision.count({ where: { artifactId: concept.id } })).toBe(1);
  });

  it('Concept draft → 通用 request_approval 仍路由到 concept，不回归', async () => {
    const run = await startRun();
    const worker = worldWorker();
    expect(await worker.runOnce()).toBe('queued');
    expect(await worker.runOnce()).toBe('waiting_approval');

    expect((await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_CONCEPT))?.status).toBe(
      'pending_approval',
    );
    expect(await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD)).toBeNull();
    expect((await stepsOf(run.runId)).at(-1)).toEqual({
      stepNo: 2,
      toolName: 'artifact.request_approval',
      status: 'succeeded',
      errorCode: null,
    });
  });
});

describe('C1-B-B1-B1 通用审批边界', () => {
  it('跨 run / 随机 artifactId / 伪造型不能审批或决定', async () => {
    const run = await startRun();
    const worker = worldWorker();
    const concept = await approveConcept(run.runId, worker);
    expect(await worker.runOnce()).toBe('queued'); // world draft，run 仍是 queued

    const world = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD);
    const activeVersion = (await runRow(run.runId))!.stateVersion;

    // 单类型审批入口不能被伪造型：concept 接口拿 world id，world 接口拿 concept id。
    await expect(
      requestConceptApproval(db, {
        authorId,
        runId: run.runId,
        artifactId: world!.id,
        revisionNo: 1,
        expectedRunVersion: activeVersion,
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_ARTIFACT_NOT_FOUND' });
    await expect(
      requestWorldApproval(db, {
        authorId,
        runId: run.runId,
        artifactId: concept.id,
        revisionNo: 1,
        expectedRunVersion: activeVersion,
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_ARTIFACT_NOT_FOUND' });

    // 进入待确认态后再验证 decision 的跨 run / 跨作者 / 随机 id。
    expect(await worker.runOnce()).toBe('waiting_approval');
    const pendingVersion = (await runRow(run.runId))!.stateVersion;
    const pendingWorld = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD);
    // 目标 run 已进入待确认态后再创建干扰 run，避免同毫秒 created_at 并列时
    // 全局 Worker 因 UUID 次序变化领取到别的 queued run。
    const otherRun = await startRun();

    // 跨 run：世界候选不属于 otherRun。
    await expect(
      decideArtifact(db, {
        authorId,
        runId: otherRun.runId,
        artifactId: pendingWorld!.id,
        expectedRunVersion: pendingVersion,
        revisionNo: 1,
        decision: 'approved',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_ARTIFACT_NOT_FOUND' });

    // 跨作者：真实 run 但他人 session。
    await expect(
      decideArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: pendingWorld!.id,
        expectedRunVersion: pendingVersion,
        revisionNo: 1,
        decision: 'approved',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_NOT_FOUND' });

    // 随机 artifactId。
    await expect(
      decideArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: '11111111-1111-4111-8111-111111111111',
        expectedRunVersion: pendingVersion,
        revisionNo: 1,
        decision: 'approved',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_ARTIFACT_NOT_FOUND' });

    // 失败不改变任何状态。
    expect((await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD))?.status).toBe(
      'pending_approval',
    );
    expect((await runRow(run.runId))?.stateVersion).toBe(pendingVersion);
  });
});

describe('C1-B-B1-B1 Runtime：fence 与幂等', () => {
  it('旧 Worker 晚返回：只写 world 调用遥测，不写 artifact / step / run 状态', async () => {
    const run = await startRun();
    const worker = worldWorker();
    await approveConcept(run.runId, worker);
    const afterApproval = await runRow(run.runId);

    const provider = takeoverDuringWorld(
      createNovelMockProvider({ coordinatorMode: 'world' }),
      run.runId,
    );
    expect(await worldWorker(provider).runOnce()).toBe('lease-lost');

    expect(await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD)).toBeNull();
    expect(await stepsOf(run.runId)).toHaveLength(2);
    const row = await runRow(run.runId);
    expect(row?.status).toBe('running');
    expect(row?.stepCount).toBe(2);
    expect(row?.stateVersion).toBe((afterApproval?.stateVersion ?? 0) + 1);

    // concept 与晚返回的 world 调用都留下真实遥测。
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, callKind: 'tool' },
      select: { success: true, errorCode: true },
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ success: true, errorCode: null });
  });

  it('同内容 world.generate 提交幂等，不新增 revision', async () => {
    const run = await startRun();
    const worker = worldWorker();
    await approveConcept(run.runId, worker);
    expect(await worker.runOnce()).toBe('queued');

    const provider = createNovelMockProvider({ coordinatorMode: 'world' });
    const prepared = await prepareWorldCandidate(db, {
      authorId,
      runId: run.runId,
      provider,
    });
    const committed = await db.$transaction((tx) =>
      commitWorldCandidate(tx, { authorId, runId: run.runId, prepared }),
    );

    expect(committed.deduplicated).toBe(true);
    expect(committed.status).toBe('draft');
    expect(committed.revisionNo).toBe(1);
    expect(
      await db.novelArtifactRevision.count({
        where: {
          runId: run.runId,
          artifact: { artifactType: NOVEL_ARTIFACT_TYPE_WORLD },
        },
      }),
    ).toBe(1);
  });
});
