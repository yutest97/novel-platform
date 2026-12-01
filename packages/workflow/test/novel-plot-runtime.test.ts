/**
 * C1-B-B3-B：Coordinator 1.4 Runtime 动态门禁 + plot.generate。
 *
 * 全部使用真实 PostgreSQL，不联网、不 skip。
 *
 * 覆盖：
 * - Characters 未 approved 时 plot.generate 不在 allowedTools，模型伪造时被 Runtime 拒绝；
 * - approved Characters + 无 Plot → plot.generate 同事务写 artifact / revision / step / run；
 * - Plot draft → 下一轮只允许 request approval；
 * - 通用 approval / decision 按数据库类型路由到 plot，Concept / World / Characters 不回归；
 * - 作者批准 Plot → run queued，再次运行 finish；
 * - Plot rejected → 只重新生成 plot revision N+1；
 * - 跨 run / 跨作者 / 随机 id 不能决定；
 * - 旧 Worker 晚返回只留遥测；
 * - 同内容 plot.generate 幂等；
 * - 依赖链失效返回 NOVEL_ARTIFACT_DEPENDENCY_REQUIRED。
 */

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  NOVEL_ARTIFACT_TYPE_CHARACTERS,
  NOVEL_ARTIFACT_TYPE_CONCEPT,
  NOVEL_ARTIFACT_TYPE_PLOT,
  NOVEL_ARTIFACT_TYPE_WORLD,
  NOVEL_CHARACTERS_MOCK_OUTPUT,
  NOVEL_PLOT_MOCK_OUTPUT,
  NOVEL_PLOT_SCHEMA_VERSION,
  NovelCoordinatorWorker,
  commitPlotCandidate,
  createNovelMockProvider,
  decideArtifact,
  decideConceptArtifact,
  preparePlotCandidate,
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

function plotWorker(
  provider: ModelProvider = createNovelMockProvider({ coordinatorMode: 'plot' }),
) {
  return new NovelCoordinatorWorker(db, {
    provider,
    workerId: 'worker-b3b',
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

/** 把 Coordinator 输出固定成 plot.generate，用于验证 Runtime 白名单。 */
function forgedPlotProvider(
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
            tool: 'plot.generate',
            objective: '伪造 Plot 生成',
            input: {
              question: null,
              options: [],
              finishReason: null,
              focus: null,
              artifactId: null,
              revisionNo: null,
            },
            decisionSummary: '模型试图越权生成 Plot 候选。',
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

/** 在 Plot 模型调用期间模拟另一个 Worker 抢占 run。 */
function takeoverDuringPlot(delegate: ModelProvider, runId: string): ModelProvider {
  return {
    name: delegate.name,
    defaultModel: delegate.defaultModel,
    async generateJson(input: ModelJsonInput): Promise<ModelJsonResult> {
      const system = input.messages
        .filter((message) => message.role === 'system')
        .map((message) => message.content)
        .join('\n');
      if (system.includes('你是 novel.plot')) {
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

async function approveWorld(runId: string, worker: NovelCoordinatorWorker) {
  expect(await worker.runOnce()).toBe('queued');
  expect(await worker.runOnce()).toBe('waiting_approval');
  const world = await artifactOf(runId, NOVEL_ARTIFACT_TYPE_WORLD);
  expect(world?.status).toBe('pending_approval');
  await decideArtifact(db, {
    authorId,
    runId,
    artifactId: world!.id,
    expectedRunVersion: (await runRow(runId))!.stateVersion,
    revisionNo: 1,
    decision: 'approved',
  });
  return world!;
}

async function approveCharacters(runId: string, worker: NovelCoordinatorWorker) {
  expect(await worker.runOnce()).toBe('queued');
  expect(await worker.runOnce()).toBe('waiting_approval');
  const characters = await artifactOf(runId, NOVEL_ARTIFACT_TYPE_CHARACTERS);
  expect(characters?.status).toBe('pending_approval');
  await decideArtifact(db, {
    authorId,
    runId,
    artifactId: characters!.id,
    expectedRunVersion: (await runRow(runId))!.stateVersion,
    revisionNo: 1,
    decision: 'approved',
  });
  return characters!;
}

/** 一路批准 concept / world / characters，停到 Plot 候选待生成。 */
async function toCharactersApproved(runId: string, worker: NovelCoordinatorWorker) {
  const concept = await approveConcept(runId, worker);
  const world = await approveWorld(runId, worker);
  const characters = await approveCharacters(runId, worker);
  return { concept, world, characters };
}

describe('C1-B-B3-B Runtime：plot.generate', () => {
  it('Characters 未 approved 时 plot.generate 不在 allowedTools，伪造调用被拒绝', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const worker = plotWorker(
      forgedPlotProvider(createNovelMockProvider({ coordinatorMode: 'plot' }), seen),
    );
    await approveConcept(run.runId, plotWorker());
    await approveWorld(run.runId, plotWorker());

    expect(await worker.runOnce()).toBe('failed');

    // concept + world 已批准、characters 尚未生成，只能 characters.generate。
    expect(seen.at(-1)?.allowedTools).toEqual(['ask_user', 'characters.generate', 'finish']);
    expect(await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_PLOT)).toBeNull();
    expect((await stepsOf(run.runId)).at(-1)).toEqual({
      stepNo: 5,
      toolName: 'plot.generate',
      status: 'failed',
      errorCode: 'NOVEL_RUN_TOOL_NOT_ALLOWED',
    });
    expect((await runRow(run.runId))?.stepCount).toBe(5);
  });

  it('approved Characters + 无 Plot → 同事务写 artifact / revision / step / run，并记录 characters 依赖', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const worker = plotWorker(
      spyProvider(createNovelMockProvider({ coordinatorMode: 'plot' }), seen),
    );
    const { concept, world, characters } = await toCharactersApproved(run.runId, worker);
    const initialVersion = (await runRow(run.runId))!.stateVersion;

    expect(await worker.runOnce()).toBe('queued');

    expect(seen.at(-1)?.allowedTools).toEqual(['ask_user', 'plot.generate', 'finish']);

    const plot = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_PLOT);
    expect(plot?.status).toBe('draft');
    expect(plot?.currentRevision).toBe(1);

    const revisions = await db.novelArtifactRevision.findMany({
      where: {
        runId: run.runId,
        artifact: { artifactType: NOVEL_ARTIFACT_TYPE_PLOT },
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
      schemaVersion: NOVEL_PLOT_SCHEMA_VERSION,
      sourceAgent: 'novel.plot',
      dependsOnArtifactId: characters.id,
      dependsOnRevisionNo: 1,
    });
    expect(revisions[0]?.content).toEqual(NOVEL_PLOT_MOCK_OUTPUT);

    // 前序类型内容与版本不受影响。
    expect(await db.novelArtifactRevision.count({ where: { artifactId: concept.id } })).toBe(1);
    expect(await db.novelArtifactRevision.count({ where: { artifactId: world.id } })).toBe(1);
    expect(
      (
        await db.novelArtifactRevision.findFirst({
          where: { artifactId: characters.id },
          select: { content: true },
        })
      )?.content,
    ).toEqual(NOVEL_CHARACTERS_MOCK_OUTPUT);

    const row = await runRow(run.runId);
    expect(row?.status).toBe('queued');
    expect(row?.stepCount).toBe(7);
    expect(row?.stateVersion).toBe(initialVersion + 1);
    expect(row?.lockedBy).toBeNull();
    expect(row?.leaseUntil).toBeNull();

    expect((await stepsOf(run.runId)).at(-1)).toEqual({
      stepNo: 7,
      toolName: 'plot.generate',
      status: 'succeeded',
      errorCode: null,
    });

    // concept + world + characters + plot 四次真实模型调用，各一条脱敏遥测。
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, callKind: 'tool' },
      orderBy: { createdAt: 'asc' },
      select: { callKind: true, stepId: true, success: true, provider: true, errorCode: true },
    });
    expect(calls).toHaveLength(4);
    expect(calls[3]).toMatchObject({
      callKind: 'tool',
      stepId: null,
      success: true,
      provider: 'mock',
      errorCode: null,
    });
  });

  it('Plot draft → 下一轮只允许 request approval，其它工具被拒绝', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const worker = plotWorker(
      spyProvider(createNovelMockProvider({ coordinatorMode: 'plot' }), seen),
    );
    await toCharactersApproved(run.runId, worker);
    expect(await worker.runOnce()).toBe('queued');

    const toolCallsBefore = await db.novelAgentCall.count({
      where: { runId: run.runId, callKind: 'tool' },
    });

    // 正常模式会把 Plot draft 送入审批；这里先验证「只允许送审」的门禁：
    // 伪造再次 plot.generate 必须被 Runtime 拒绝。
    expect(
      await plotWorker(
        forgedPlotProvider(createNovelMockProvider({ coordinatorMode: 'plot' }), seen),
      ).runOnce(),
    ).toBe('failed');

    expect(seen.at(-1)?.allowedTools).toEqual(['ask_user', 'artifact.request_approval', 'finish']);
    expect((await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_PLOT))?.status).toBe('draft');
    expect((await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_CHARACTERS))?.status).toBe('approved');

    const row = await runRow(run.runId);
    expect(row?.status).toBe('failed');
    expect(row?.stepCount).toBe(8);
    expect((await stepsOf(run.runId)).at(-1)).toEqual({
      stepNo: 8,
      toolName: 'plot.generate',
      status: 'failed',
      errorCode: 'NOVEL_RUN_TOOL_NOT_ALLOWED',
    });
    // 被拒绝的伪造调用没有产生新的模型调用遥测。
    expect(await db.novelAgentCall.count({ where: { runId: run.runId, callKind: 'tool' } })).toBe(
      toolCallsBefore,
    );
  });

  it('通用 decision 按数据库类型批准 Plot → run queued；再次运行 finish', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const worker = plotWorker(
      spyProvider(createNovelMockProvider({ coordinatorMode: 'plot' }), seen),
    );
    await toCharactersApproved(run.runId, worker);
    expect(await worker.runOnce()).toBe('queued');
    expect(await worker.runOnce()).toBe('waiting_approval');

    const plot = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_PLOT);
    const approved = await decideArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: plot!.id,
      expectedRunVersion: (await runRow(run.runId))!.stateVersion,
      revisionNo: 1,
      decision: 'approved',
    });
    expect(approved.status).toBe('approved');
    expect(approved.deduplicated).toBe(false);
    expect((await runRow(run.runId))?.status).toBe('queued');

    expect(await worker.runOnce()).toBe('completed');
    // C1-B-C-D：Plot approved 后不再直接终态，而是开放 Master Outline 生成；
    // mock-plot 仍以 finish 结束，验证旧的 finish 路径保持可用。
    expect(seen.at(-1)?.allowedTools).toEqual(['ask_user', 'outline.master.generate', 'finish']);
    expect((await stepsOf(run.runId)).at(-1)).toEqual({
      stepNo: 9,
      toolName: 'finish',
      status: 'succeeded',
      errorCode: null,
    });
    expect((await runRow(run.runId))?.status).toBe('completed');
  });

  it('Plot rejected → 只重新生成 plot revision N+1，前序类型保持不变', async () => {
    const run = await startRun();
    const seen: { readonly allowedTools: readonly string[] }[] = [];
    const worker = plotWorker(
      spyProvider(createNovelMockProvider({ coordinatorMode: 'plot' }), seen),
    );
    const { concept, world, characters } = await toCharactersApproved(run.runId, worker);
    expect(await worker.runOnce()).toBe('queued');
    expect(await worker.runOnce()).toBe('waiting_approval');

    const plot = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_PLOT);
    await decideArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: plot!.id,
      expectedRunVersion: (await runRow(run.runId))!.stateVersion,
      revisionNo: 1,
      decision: 'rejected',
    });

    expect(await worker.runOnce()).toBe('queued');
    expect(seen.at(-1)?.allowedTools).toEqual(['ask_user', 'plot.generate', 'finish']);

    const after = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_PLOT);
    expect(after?.status).toBe('draft');
    expect(after?.currentRevision).toBe(2);

    const revisions = await db.novelArtifactRevision.findMany({
      where: { artifactId: plot!.id },
      orderBy: { revisionNo: 'asc' },
      select: { revisionNo: true },
    });
    expect(revisions.map((revision) => revision.revisionNo)).toEqual([1, 2]);

    expect((await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_CONCEPT))?.status).toBe('approved');
    expect((await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_WORLD))?.status).toBe('approved');
    expect((await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_CHARACTERS))?.status).toBe('approved');
    expect(await db.novelArtifactRevision.count({ where: { artifactId: concept.id } })).toBe(1);
    expect(await db.novelArtifactRevision.count({ where: { artifactId: world.id } })).toBe(1);
    expect(await db.novelArtifactRevision.count({ where: { artifactId: characters.id } })).toBe(1);
  });
});

describe('C1-B-B3-B 通用审批边界（plot）', () => {
  it('跨 run / 跨作者 / 随机 artifactId 不能决定 Plot，状态不变', async () => {
    const run = await startRun();
    const worker = plotWorker();
    await toCharactersApproved(run.runId, worker);
    expect(await worker.runOnce()).toBe('queued');
    expect(await worker.runOnce()).toBe('waiting_approval');

    const plot = await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_PLOT);
    const pendingVersion = (await runRow(run.runId))!.stateVersion;
    // 目标 run 已进入待确认态后再创建干扰 run，避免同毫秒 created_at 并列时
    // 全局 Worker 因 UUID 次序变化领取到别的 queued run。
    const otherRun = await startRun();

    await expect(
      decideArtifact(db, {
        authorId,
        runId: otherRun.runId,
        artifactId: plot!.id,
        expectedRunVersion: pendingVersion,
        revisionNo: 1,
        decision: 'approved',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_ARTIFACT_NOT_FOUND' });

    await expect(
      decideArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: plot!.id,
        expectedRunVersion: pendingVersion,
        revisionNo: 1,
        decision: 'approved',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_NOT_FOUND' });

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

    expect((await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_PLOT))?.status).toBe(
      'pending_approval',
    );
    expect((await runRow(run.runId))?.stateVersion).toBe(pendingVersion);
  });
});

describe('C1-B-B3-B Runtime：fence、幂等与依赖', () => {
  it('旧 Worker 晚返回：只写 plot 调用遥测，不写 artifact / step / run 状态', async () => {
    const run = await startRun();
    const worker = plotWorker();
    await toCharactersApproved(run.runId, worker);
    const afterCharacters = await runRow(run.runId);

    const provider = takeoverDuringPlot(
      createNovelMockProvider({ coordinatorMode: 'plot' }),
      run.runId,
    );
    expect(await plotWorker(provider).runOnce()).toBe('lease-lost');

    expect(await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_PLOT)).toBeNull();
    expect(await stepsOf(run.runId)).toHaveLength(6);
    const row = await runRow(run.runId);
    expect(row?.status).toBe('running');
    expect(row?.stepCount).toBe(6);
    expect(row?.stateVersion).toBe((afterCharacters?.stateVersion ?? 0) + 1);

    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, callKind: 'tool' },
      orderBy: { createdAt: 'asc' },
      select: { success: true, errorCode: true },
    });
    expect(calls).toHaveLength(4);
    expect(calls[3]).toEqual({ success: true, errorCode: null });
  });

  it('同内容 plot.generate 提交幂等，不新增 revision', async () => {
    const run = await startRun();
    const worker = plotWorker();
    await toCharactersApproved(run.runId, worker);
    expect(await worker.runOnce()).toBe('queued');

    const provider = createNovelMockProvider({ coordinatorMode: 'plot' });
    const prepared = await preparePlotCandidate(db, {
      authorId,
      runId: run.runId,
      provider,
    });
    const committed = await db.$transaction((tx) =>
      commitPlotCandidate(tx, { authorId, runId: run.runId, prepared }),
    );

    expect(committed.deduplicated).toBe(true);
    expect(committed.status).toBe('draft');
    expect(committed.revisionNo).toBe(1);
    expect(
      await db.novelArtifactRevision.count({
        where: {
          runId: run.runId,
          artifact: { artifactType: NOVEL_ARTIFACT_TYPE_PLOT },
        },
      }),
    ).toBe(1);
  });

  it('Characters 缺失时 preparePlotCandidate 返回 NOVEL_ARTIFACT_DEPENDENCY_REQUIRED', async () => {
    const run = await startRun();
    const worker = plotWorker();
    await approveConcept(run.runId, worker);
    await approveWorld(run.runId, worker);

    await expect(
      preparePlotCandidate(db, {
        authorId,
        runId: run.runId,
        provider: createNovelMockProvider({ coordinatorMode: 'plot' }),
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED' });
    expect(await artifactOf(run.runId, NOVEL_ARTIFACT_TYPE_PLOT)).toBeNull();
  });
});
