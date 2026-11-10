/**
 * C1-B-C-A：Master Outline 候选数据域与服务层真实 PostgreSQL 集成测试。
 *
 * 覆盖：
 * - schema_version / artifact_type CHECK 扩展为 master_outline@1.0.0；
 * - master_outline revision 必须有 approved plot 依赖，且只能依赖 plot；
 * - 依赖必须同一 run / author、approved 当前 revision；draft / rejected / pending 拒绝；
 * - 沿 plot → characters → world → concept 的间接依赖失效时拒绝生成；
 * - 只读 approved 当前 revision；额外 secret 字段不会进入模型输入；
 * - revision 1、同内容幂等、rejected → revision 2、approved 后禁止生成；
 * - 申请确认 / 作者决定与 run 状态迁移、同决定幂等、不同决定冲突、stale / 版本冲突；
 * - 跨作者统一 404、typed reader 只接受 master_outline；
 * - 旧 Worker 晚返回不写 revision；脱敏调用遥测（成功 / 失败 / 超时）；
 * - 不创建 Work / 正式 Entity，既有 Concept / World / Characters / Plot 不被改写。
 */

import { randomUUID } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AgentOutputInvalidError } from '../src/agent.js';
import {
  NOVEL_ARTIFACT_TYPE_MASTER_OUTLINE,
  NOVEL_ARTIFACT_TYPE_PLOT,
  NOVEL_CHARACTERS_MOCK_OUTPUT,
  NOVEL_CONCEPT_MOCK_OUTPUT,
  NOVEL_MASTER_OUTLINE_AGENT,
  NOVEL_MASTER_OUTLINE_MOCK_OUTPUT,
  NOVEL_MASTER_OUTLINE_SCHEMA_VERSION,
  NOVEL_PLOT_MOCK_OUTPUT,
  NOVEL_WORLD_MOCK_OUTPUT,
  commitArtifactApprovalInTx,
  createCharactersCandidate,
  createConceptCandidate,
  createMasterOutlineCandidate,
  createNovelCharactersMockProvider,
  createNovelConceptMockProvider,
  createNovelMasterOutlineMockProvider,
  createNovelPlotMockProvider,
  createNovelWorldMockProvider,
  createPlotCandidate,
  createWorldCandidate,
  decideArtifact,
  decideCharactersArtifact,
  decideConceptArtifact,
  decideMasterOutlineArtifact,
  decidePlotArtifact,
  decideWorldArtifact,
  prepareMasterOutlineCandidate,
  readMasterOutlineArtifact,
  readMasterOutlineArtifactByRun,
  readPlotArtifactByRun,
  requestCharactersApproval,
  requestConceptApproval,
  requestMasterOutlineApproval,
  requestPlotApproval,
  requestWorldApproval,
  startNovelRun,
  commitMasterOutlineCandidate,
  type NovelMasterOutlineInput,
} from '../src/index.js';
import {
  ModelProviderError,
  type ModelJsonInput,
  type ModelJsonResult,
  type ModelProvider,
  type ModelTextInput,
  type ModelTextResult,
} from '../src/model-types.js';
import { MockProvider, type MockJsonValue } from '../src/providers/mock.js';
import { cleanupUser, closeTestDb, createTestUser, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId: string;
let otherAuthorId: string;
const createdRuns: string[] = [];

const ARTIFACT_TABLES = [
  'novel_artifact_decisions',
  'novel_artifact_revisions',
  'novel_artifacts',
  'novel_agent_calls',
  'novel_run_steps',
  'novel_runs',
] as const;

const MASTER_JSON = JSON.parse(
  JSON.stringify(NOVEL_MASTER_OUTLINE_MOCK_OUTPUT),
) as Prisma.InputJsonValue;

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
      for (const table of ARTIFACT_TABLES) {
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
      for (const table of ARTIFACT_TABLES) {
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

async function currentRunVersion(runId: string): Promise<number> {
  const row = await db.novelRun.findUnique({
    where: { id: runId },
    select: { stateVersion: true },
  });
  if (row === null) {
    throw new Error('run 不存在');
  }
  return row.stateVersion;
}

async function expectAuthError(promise: Promise<unknown>, code: string): Promise<AuthError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AuthError);
    const authError = error as AuthError;
    expect(authError.code).toBe(code);
    return authError;
  }
  throw new Error(`预期抛出 ${code}，实际成功`);
}

async function expectModelError(
  promise: Promise<unknown>,
  code: string,
): Promise<ModelProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ModelProviderError);
    expect((error as ModelProviderError).code).toBe(code);
    return error as ModelProviderError;
  }
  throw new Error(`预期抛出 ${code}，实际成功`);
}

async function approveConcept(
  runId: string,
  provider: ModelProvider = createNovelConceptMockProvider(),
) {
  const concept = await createConceptCandidate(db, { authorId, runId, provider });
  const version = await currentRunVersion(runId);
  await requestConceptApproval(db, {
    authorId,
    runId,
    artifactId: concept.artifactId,
    revisionNo: concept.revisionNo,
    expectedRunVersion: version,
  });
  await decideConceptArtifact(db, {
    authorId,
    runId,
    artifactId: concept.artifactId,
    revisionNo: concept.revisionNo,
    expectedRunVersion: version + 1,
    decision: 'approved',
  });
  return concept;
}

async function approveWorld(
  runId: string,
  provider: ModelProvider = createNovelWorldMockProvider(),
) {
  const world = await createWorldCandidate(db, { authorId, runId, provider });
  const version = await currentRunVersion(runId);
  await requestWorldApproval(db, {
    authorId,
    runId,
    artifactId: world.artifactId,
    revisionNo: world.revisionNo,
    expectedRunVersion: version,
  });
  await decideWorldArtifact(db, {
    authorId,
    runId,
    artifactId: world.artifactId,
    revisionNo: world.revisionNo,
    expectedRunVersion: version + 1,
    decision: 'approved',
  });
  return world;
}

async function approveCharacters(
  runId: string,
  provider: ModelProvider = createNovelCharactersMockProvider(),
) {
  const characters = await createCharactersCandidate(db, { authorId, runId, provider });
  const version = await currentRunVersion(runId);
  await requestCharactersApproval(db, {
    authorId,
    runId,
    artifactId: characters.artifactId,
    revisionNo: characters.revisionNo,
    expectedRunVersion: version,
  });
  await decideCharactersArtifact(db, {
    authorId,
    runId,
    artifactId: characters.artifactId,
    revisionNo: characters.revisionNo,
    expectedRunVersion: version + 1,
    decision: 'approved',
  });
  return characters;
}

async function approvePlot(runId: string, provider: ModelProvider = createNovelPlotMockProvider()) {
  const plot = await createPlotCandidate(db, { authorId, runId, provider });
  const version = await currentRunVersion(runId);
  await requestPlotApproval(db, {
    authorId,
    runId,
    artifactId: plot.artifactId,
    revisionNo: plot.revisionNo,
    expectedRunVersion: version,
  });
  await decidePlotArtifact(db, {
    authorId,
    runId,
    artifactId: plot.artifactId,
    revisionNo: plot.revisionNo,
    expectedRunVersion: version + 1,
    decision: 'approved',
  });
  return plot;
}

/** 准备「完整 approved 链」：Concept → World → Characters → Plot 全部 approved。 */
async function approveFullChain(runId: string) {
  await approveConcept(runId);
  await approveWorld(runId);
  const characters = await approveCharacters(runId);
  const plot = await approvePlot(runId);
  return { characters, plot };
}

function masterVariantProvider(title: string, latencyMs = 0): ModelProvider {
  const json = JSON.parse(JSON.stringify(NOVEL_MASTER_OUTLINE_MOCK_OUTPUT));
  json.title = title;
  return new MockProvider({ json, model: 'mock-master-outline', latencyMs });
}

function masterInvalidProvider(): ModelProvider {
  const json = JSON.parse(JSON.stringify(NOVEL_MASTER_OUTLINE_MOCK_OUTPUT));
  json.characterArcs[0].characterKey = 'dangling-key';
  return new MockProvider({ json, model: 'mock-master-outline' });
}

function failingProvider(): ModelProvider {
  return {
    name: 'mock',
    defaultModel: 'mock-master-outline',
    generateJson(): Promise<ModelJsonResult> {
      return Promise.reject(
        new ModelProviderError('MODEL_NETWORK_ERROR', '网络错误', { retryable: true }),
      );
    },
    generateText(): Promise<ModelTextResult> {
      return Promise.reject(new Error('unused'));
    },
  };
}

function slowMasterProvider(title: string, delayMs: number): ModelProvider {
  const base = masterVariantProvider(title);
  return {
    name: base.name,
    defaultModel: base.defaultModel,
    generateJson: async (input: ModelJsonInput): Promise<ModelJsonResult> => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return base.generateJson(input);
    },
    generateText: (input: ModelTextInput): Promise<ModelTextResult> => base.generateText(input),
  };
}

function capturingMasterProvider(output: unknown): {
  provider: ModelProvider;
  captured: () => NovelMasterOutlineInput | null;
} {
  let captured: NovelMasterOutlineInput | null = null;
  const base = new MockProvider({
    json: output as MockJsonValue,
    model: 'mock-master-outline',
  });
  return {
    provider: {
      name: base.name,
      defaultModel: base.defaultModel,
      generateJson: (input: ModelJsonInput): Promise<ModelJsonResult> => {
        const user = [...input.messages].reverse().find((message) => message.role === 'user');
        if (user !== undefined) {
          captured = JSON.parse(user.content) as NovelMasterOutlineInput;
        }
        return base.generateJson(input);
      },
      generateText: (input: ModelTextInput): Promise<ModelTextResult> => base.generateText(input),
    },
    captured: () => captured,
  };
}

async function createMaster(
  runId: string,
  provider?: ModelProvider,
  options: { modelCallTimeoutMs?: number } = {},
) {
  const input = {
    authorId,
    runId,
    provider: provider ?? createNovelMasterOutlineMockProvider(),
  };
  return createMasterOutlineCandidate(
    db,
    options.modelCallTimeoutMs === undefined
      ? input
      : { ...input, modelCallTimeoutMs: options.modelCallTimeoutMs },
  );
}

async function masterArtifactRow(runId: string) {
  return db.novelArtifact.findUnique({
    where: {
      runId_artifactType: { runId, artifactType: NOVEL_ARTIFACT_TYPE_MASTER_OUTLINE },
    },
    select: { id: true, status: true, currentRevision: true, workId: true },
  });
}

async function masterRevisionRows(artifactId: string) {
  return db.novelArtifactRevision.findMany({
    where: { artifactId },
    orderBy: { revisionNo: 'asc' },
    select: {
      revisionNo: true,
      schemaVersion: true,
      sourceAgent: true,
      sourceAgentVersion: true,
      dependsOnArtifactId: true,
      dependsOnRevisionNo: true,
    },
  });
}

/**
 * 构造「approved plot 指向 approved characters，但 characters 仍依赖 draft world」
 * 的历史脏数据。正常写入路径不允许，用于证明服务层会沿依赖链二次校验。
 */
async function fabricateBrokenPlotChain(runId: string) {
  await approveConcept(runId);
  const draftWorld = await createWorldCandidate(db, {
    authorId,
    runId,
    provider: createNovelWorldMockProvider(),
  });
  const charactersId = randomUUID();
  const plotId = randomUUID();
  const content = JSON.parse(JSON.stringify(NOVEL_PLOT_MOCK_OUTPUT));
  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" DISABLE TRIGGER USER');
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifact_revisions" DISABLE TRIGGER USER');
      await tx.novelArtifact.create({
        data: {
          id: charactersId,
          runId,
          authorId,
          workId: null,
          artifactType: 'characters',
          status: 'approved',
          currentRevision: 1,
        },
      });
      await tx.novelArtifactRevision.create({
        data: {
          artifactId: charactersId,
          runId,
          authorId,
          revisionNo: 1,
          schemaVersion: 'characters@1.0.0',
          content: { ...NOVEL_CHARACTERS_MOCK_OUTPUT },
          sourceAgent: 'novel.characters',
          sourceAgentVersion: '1.0.0',
          sourceStepId: null,
          dependsOnArtifactId: draftWorld.artifactId,
          dependsOnRevisionNo: draftWorld.revisionNo,
        },
      });
      await tx.novelArtifact.create({
        data: {
          id: plotId,
          runId,
          authorId,
          workId: null,
          artifactType: 'plot',
          status: 'approved',
          currentRevision: 1,
        },
      });
      await tx.novelArtifactRevision.create({
        data: {
          artifactId: plotId,
          runId,
          authorId,
          revisionNo: 1,
          schemaVersion: 'plot@1.0.0',
          content: content as Prisma.InputJsonValue,
          sourceAgent: 'novel.plot',
          sourceAgentVersion: '1.0.0',
          sourceStepId: null,
          dependsOnArtifactId: charactersId,
          dependsOnRevisionNo: 1,
        },
      });
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifact_revisions" ENABLE TRIGGER USER');
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" ENABLE TRIGGER USER');
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
  return { charactersId, plotId };
}

describe('master_outline 数据域与依赖门禁', () => {
  it('写入 approve 链后生成 revision 1：schema / source / plot 依赖正确', async () => {
    const run = await startRun();
    const { plot } = await approveFullChain(run.runId);
    const master = await createMaster(run.runId);

    expect(master.currentRevision).toBe(1);
    expect(master.plotArtifactId).toBe(plot.artifactId);
    expect(master.plotRevisionNo).toBe(plot.revisionNo);
    expect((await masterArtifactRow(run.runId))?.status).toBe('draft');
    const rows = await masterRevisionRows(master.artifactId);
    expect(rows).toEqual([
      {
        revisionNo: 1,
        schemaVersion: NOVEL_MASTER_OUTLINE_SCHEMA_VERSION,
        sourceAgent: 'novel.outline.master',
        sourceAgentVersion: NOVEL_MASTER_OUTLINE_AGENT.promptVersion,
        dependsOnArtifactId: plot.artifactId,
        dependsOnRevisionNo: plot.revisionNo,
      },
    ]);
  });

  it('缺少 approved plot 时拒绝生成，且不调用模型', async () => {
    const run = await startRun();
    await expectAuthError(createMaster(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
    const calls = await db.novelAgentCall.findMany({ where: { runId: run.runId } });
    expect(calls).toHaveLength(0);
  });

  it('仅有 draft / rejected plot 时拒绝生成', async () => {
    const draftRun = await startRun();
    await approveConcept(draftRun.runId);
    await approveWorld(draftRun.runId);
    await approveCharacters(draftRun.runId);
    await createPlotCandidate(db, {
      authorId,
      runId: draftRun.runId,
      provider: createNovelPlotMockProvider(),
    });
    await expectAuthError(createMaster(draftRun.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');

    const rejectedRun = await startRun();
    await approveConcept(rejectedRun.runId);
    await approveWorld(rejectedRun.runId);
    await approveCharacters(rejectedRun.runId);
    const plot = await createPlotCandidate(db, {
      authorId,
      runId: rejectedRun.runId,
      provider: createNovelPlotMockProvider(),
    });
    const version = await currentRunVersion(rejectedRun.runId);
    await requestPlotApproval(db, {
      authorId,
      runId: rejectedRun.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decidePlotArtifact(db, {
      authorId,
      runId: rejectedRun.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });
    await expectAuthError(createMaster(rejectedRun.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  });

  it('plot 为 pending_approval 时拒绝生成', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const plot = await createPlotCandidate(db, {
      authorId,
      runId: run.runId,
      provider: createNovelPlotMockProvider(),
    });
    await db.novelArtifact.update({
      where: { id: plot.artifactId },
      data: { status: 'pending_approval' },
    });
    await expectAuthError(createMaster(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  });

  it('plot 的 characters → world → concept 间接依赖失效时拒绝生成', async () => {
    const run = await startRun();
    await fabricateBrokenPlotChain(run.runId);
    await expectAuthError(createMaster(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  });

  it('数据库 guard 拒绝 master_outline 依赖 draft / rejected / 旧 revision 或异类型 artifact', async () => {
    // 直接写一条 master_outline artifact + revision，验证数据库层门禁。
    const insertMasterRevision = (
      runId: string,
      dependency: { artifactId: string; revisionNo: number },
    ) =>
      db.$transaction(async (tx) => {
        const id = randomUUID();
        await tx.novelArtifact.create({
          data: {
            id,
            runId,
            authorId,
            workId: null,
            artifactType: NOVEL_ARTIFACT_TYPE_MASTER_OUTLINE,
            status: 'draft',
            currentRevision: 1,
          },
        });
        await tx.novelArtifactRevision.create({
          data: {
            artifactId: id,
            runId,
            authorId,
            revisionNo: 1,
            schemaVersion: NOVEL_MASTER_OUTLINE_SCHEMA_VERSION,
            content: MASTER_JSON,
            sourceAgent: 'novel.outline.master',
            sourceAgentVersion: '1.0.0',
            sourceStepId: null,
            dependsOnArtifactId: dependency.artifactId,
            dependsOnRevisionNo: dependency.revisionNo,
          },
        });
      });

    // 异类型：已批准的 characters 不是 plot。
    const typedRun = await startRun();
    const typed = await approveFullChain(typedRun.runId);
    await expect(
      insertMasterRevision(typedRun.runId, {
        artifactId: typed.plot.charactersArtifactId,
        revisionNo: typed.plot.charactersRevisionNo,
      }),
    ).rejects.toThrow();
    expect(await masterArtifactRow(typedRun.runId)).toBeNull();

    // draft plot：revision 存在但不是 approved。
    const draftRun = await startRun();
    await approveConcept(draftRun.runId);
    await approveWorld(draftRun.runId);
    await approveCharacters(draftRun.runId);
    const draftPlot = await createPlotCandidate(db, {
      authorId,
      runId: draftRun.runId,
      provider: createNovelPlotMockProvider(),
    });
    await expect(
      insertMasterRevision(draftRun.runId, {
        artifactId: draftPlot.artifactId,
        revisionNo: draftPlot.revisionNo,
      }),
    ).rejects.toThrow();
    expect(await masterArtifactRow(draftRun.runId)).toBeNull();

    // rejected plot：revision 存在但状态为 rejected。
    const rejectedRun = await startRun();
    await approveConcept(rejectedRun.runId);
    await approveWorld(rejectedRun.runId);
    await approveCharacters(rejectedRun.runId);
    const rejectedPlot = await createPlotCandidate(db, {
      authorId,
      runId: rejectedRun.runId,
      provider: createNovelPlotMockProvider(),
    });
    const rejectedVersion = await currentRunVersion(rejectedRun.runId);
    await requestPlotApproval(db, {
      authorId,
      runId: rejectedRun.runId,
      artifactId: rejectedPlot.artifactId,
      revisionNo: rejectedPlot.revisionNo,
      expectedRunVersion: rejectedVersion,
    });
    await decidePlotArtifact(db, {
      authorId,
      runId: rejectedRun.runId,
      artifactId: rejectedPlot.artifactId,
      revisionNo: rejectedPlot.revisionNo,
      expectedRunVersion: rejectedVersion + 1,
      decision: 'rejected',
    });
    await expect(
      insertMasterRevision(rejectedRun.runId, {
        artifactId: rejectedPlot.artifactId,
        revisionNo: rejectedPlot.revisionNo,
      }),
    ).rejects.toThrow();
    expect(await masterArtifactRow(rejectedRun.runId)).toBeNull();

    // 旧 revision：draft plot 存在 revision 1 / 2，current_revision 为 2。
    const staleRun = await startRun();
    await approveConcept(staleRun.runId);
    await approveWorld(staleRun.runId);
    const characters = await approveCharacters(staleRun.runId);
    const stalePlotId = randomUUID();
    const plotContent = JSON.parse(JSON.stringify(NOVEL_PLOT_MOCK_OUTPUT)) as Prisma.InputJsonValue;
    await db.$transaction(async (tx) => {
      await tx.novelArtifact.create({
        data: {
          id: stalePlotId,
          runId: staleRun.runId,
          authorId,
          workId: null,
          artifactType: NOVEL_ARTIFACT_TYPE_PLOT,
          status: 'draft',
          currentRevision: 1,
        },
      });
      for (const revisionNo of [1, 2]) {
        await tx.novelArtifactRevision.create({
          data: {
            artifactId: stalePlotId,
            runId: staleRun.runId,
            authorId,
            revisionNo,
            schemaVersion: 'plot@1.0.0',
            content: plotContent,
            sourceAgent: 'novel.plot',
            sourceAgentVersion: '1.0.0',
            sourceStepId: null,
            dependsOnArtifactId: characters.artifactId,
            dependsOnRevisionNo: characters.revisionNo,
          },
        });
      }
      await tx.novelArtifact.update({
        where: { id: stalePlotId },
        data: { currentRevision: 2 },
      });
    });
    await expect(
      insertMasterRevision(staleRun.runId, {
        artifactId: stalePlotId,
        revisionNo: 1,
      }),
    ).rejects.toThrow();
    expect(await masterArtifactRow(staleRun.runId)).toBeNull();
  });
});

describe('master_outline 生成内容与幂等', () => {
  it('模型输入只投影四个 approved 当前 revision', async () => {
    const run = await startRun();
    const { plot } = await approveFullChain(run.runId);
    const capture = capturingMasterProvider(NOVEL_MASTER_OUTLINE_MOCK_OUTPUT);
    await createMaster(run.runId, capture.provider);
    const captured = capture.captured();
    expect(captured).not.toBeNull();
    expect(Object.keys(captured!.sourceRevisions).sort()).toEqual([
      'characters',
      'concept',
      'plot',
      'world',
    ]);
    expect(captured!.sourceRevisions.plot).toMatchObject({
      artifactId: plot.artifactId,
      revisionNo: plot.revisionNo,
    });
    expect(captured!.sourceRevisions.plot.content).toEqual(NOVEL_PLOT_MOCK_OUTPUT);
    expect(captured!.sourceRevisions.characters.content).toEqual(NOVEL_CHARACTERS_MOCK_OUTPUT);
    expect(captured!.sourceRevisions.world.content).toEqual(NOVEL_WORLD_MOCK_OUTPUT);
    expect(captured!.sourceRevisions.concept.content).toEqual(NOVEL_CONCEPT_MOCK_OUTPUT);
    // 模型输入不含数据层字段（如 currentRevision / status / authorId）。
    expect(JSON.stringify(captured)).not.toContain('currentRevision');
  });

  it('同内容幂等，不新增 revision', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const first = await createMaster(run.runId);
    const second = await createMaster(run.runId);
    expect(second.deduplicated).toBe(true);
    expect(second.currentRevision).toBe(1);
    expect(await masterRevisionRows(first.artifactId)).toHaveLength(1);
  });

  it('rejected 后可以生成 revision 2，旧决定保留且仍依赖同一 plot', async () => {
    const run = await startRun();
    const { plot } = await approveFullChain(run.runId);
    const first = await createMaster(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestMasterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideMasterOutlineArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });

    const second = await createMaster(run.runId, masterVariantProvider('退回后重写的全书结构'));
    expect(second.currentRevision).toBe(2);
    expect((await masterArtifactRow(run.runId))?.status).toBe('draft');
    const decisions = await db.novelArtifactDecision.findMany({
      where: { artifactId: first.artifactId },
      select: { revisionNo: true },
    });
    expect(decisions.map((row) => row.revisionNo)).toEqual([1]);
    const rows = await masterRevisionRows(first.artifactId);
    expect(rows.map((row) => row.revisionNo)).toEqual([1, 2]);
    expect(rows[1]?.dependsOnArtifactId).toBe(plot.artifactId);
    expect(rows[1]?.dependsOnRevisionNo).toBe(plot.revisionNo);
  });

  it('approved 后禁止继续生成', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const first = await createMaster(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestMasterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideMasterOutlineArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    await expectAuthError(
      createMaster(run.runId, masterVariantProvider('不应写入的全书结构')),
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
    );
  });

  it('不创建 Work / 正式 Entity，workId 保持 null', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const master = await createMaster(run.runId);
    expect((await masterArtifactRow(run.runId))?.workId).toBeNull();
    expect(master.artifactId).toBeTruthy();
    expect(await db.work.count({ where: { authorId } })).toBe(0);
  });
});

describe('master_outline 申请确认与作者决定', () => {
  it('申请确认把 artifact 置 pending_approval、run 置 waiting_approval', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const master = await createMaster(run.runId);
    const version = await currentRunVersion(run.runId);
    const result = await requestMasterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: master.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    expect(result.status).toBe('pending_approval');
    expect((await masterArtifactRow(run.runId))?.status).toBe('pending_approval');
    const runRow = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true },
    });
    expect(runRow?.status).toBe('waiting_approval');
  });

  it('批准：decision 落库、artifact approved、run 回到 queued', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const master = await createMaster(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestMasterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: master.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    const decided = await decideMasterOutlineArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: master.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    expect(decided.decision).toBe('approved');
    expect(decided.status).toBe('approved');
    expect((await masterArtifactRow(run.runId))?.status).toBe('approved');
    const decision = await db.novelArtifactDecision.findUnique({
      where: { artifactId_revisionNo: { artifactId: master.artifactId, revisionNo: 1 } },
      select: { decision: true },
    });
    expect(decision?.decision).toBe('approved');
    const runRow = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true },
    });
    expect(runRow?.status).toBe('queued');
  });

  it('同一决定幂等，不同决定 409', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const master = await createMaster(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestMasterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: master.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    const first = await decideMasterOutlineArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: master.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    const again = await decideMasterOutlineArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: master.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    expect(again.deduplicated).toBe(true);
    expect(again.decidedAt).toBe(first.decidedAt);

    await expectAuthError(
      decideMasterOutlineArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: master.artifactId,
        revisionNo: 1,
        expectedRunVersion: version + 1,
        decision: 'rejected',
      }),
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
    );
  });

  it('stale revision / 非 waiting_approval run 拒绝决定', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const master = await createMaster(run.runId);
    await expectAuthError(
      decideMasterOutlineArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: master.artifactId,
        revisionNo: 1,
        expectedRunVersion: await currentRunVersion(run.runId),
        decision: 'approved',
      }),
      'NOVEL_ARTIFACT_DECISION_STALE',
    );

    const version = await currentRunVersion(run.runId);
    await requestMasterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: master.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await expectAuthError(
      decideMasterOutlineArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: master.artifactId,
        revisionNo: 2,
        expectedRunVersion: version + 1,
        decision: 'approved',
      }),
      'NOVEL_ARTIFACT_DECISION_STALE',
    );
  });

  it('expectedRunVersion 落后时返回版本冲突', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const master = await createMaster(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestMasterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: master.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await expectAuthError(
      decideMasterOutlineArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: master.artifactId,
        revisionNo: 1,
        expectedRunVersion: version,
        decision: 'approved',
      }),
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
    );
  });
});

describe('master_outline 读取与隔离', () => {
  it('typed reader 只接受 master_outline artifact', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const master = await createMaster(run.runId);
    const view = await readMasterOutlineArtifactByRun(db, { authorId, runId: run.runId });
    expect(view.artifactId).toBe(master.artifactId);
    expect(view.content.title).toBe(NOVEL_MASTER_OUTLINE_MOCK_OUTPUT.title);
    expect(view.plotArtifactId).toBe(master.plotArtifactId);
    expect(view.plotRevisionNo).toBe(master.plotRevisionNo);
    expect(view.decision).toBeNull();

    const plotView = await readPlotArtifactByRun(db, { authorId, runId: run.runId });
    await expectAuthError(
      readMasterOutlineArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: plotView.artifactId,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });

  it('跨作者读取 / 决定统一 404', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const master = await createMaster(run.runId);
    await expectAuthError(
      readMasterOutlineArtifactByRun(db, { authorId: otherAuthorId, runId: run.runId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      requestMasterOutlineApproval(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: master.artifactId,
        revisionNo: 1,
        expectedRunVersion: 0,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      decideMasterOutlineArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: master.artifactId,
        revisionNo: 1,
        expectedRunVersion: 0,
        decision: 'approved',
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      createMasterOutlineCandidate(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        provider: createNovelMasterOutlineMockProvider(),
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });

  it('未创建 master_outline 时按 run 读取返回 404', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    await expectAuthError(
      readMasterOutlineArtifactByRun(db, { authorId, runId: run.runId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });
});

describe('master_outline 接入通用审批 / HTTP decision 分派（REV-01）', () => {
  it('通用 commitArtifactApprovalInTx 接受 master_outline draft 并写入 pending_approval', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const master = await createMaster(run.runId);
    const before = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true, stateVersion: true },
    });

    const result = await db.$transaction((tx) =>
      commitArtifactApprovalInTx(tx, {
        authorId,
        runId: run.runId,
        artifactId: master.artifactId,
        revisionNo: 1,
        expectedRunVersion: before!.stateVersion,
      }),
    );
    expect(result.artifactType).toBe('master_outline');
    expect(result.status).toBe('pending_approval');

    expect((await masterArtifactRow(run.runId))?.status).toBe('pending_approval');
    const after = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true, stateVersion: true },
    });
    // 通用 commit 只负责 artifact 状态迁移；run 状态由 Runtime 的事务更新。
    expect(after?.status).toBe('queued');
    expect(after?.stateVersion).toBe(before!.stateVersion);
  });

  it('通用 decideArtifact 接受 master_outline pending_approval 并写入 decision', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const master = await createMaster(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestMasterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: master.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    const waitingVersion = await currentRunVersion(run.runId);

    const result = await decideArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: master.artifactId,
      revisionNo: 1,
      expectedRunVersion: waitingVersion,
      decision: 'approved',
    });
    expect(result.status).toBe('approved');

    expect((await masterArtifactRow(run.runId))?.status).toBe('approved');
    expect(await db.novelArtifactDecision.count({ where: { artifactId: master.artifactId } })).toBe(
      1,
    );
    const after = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true },
    });
    expect(after?.status).toBe('queued');
  });
});

describe('master_outline 失败、fence 与脱敏遥测', () => {
  it('模型输出不合法：AGENT_OUTPUT_INVALID，写入失败遥测，不落 revision', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    let error: unknown;
    try {
      await createMaster(run.runId, masterInvalidProvider());
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AgentOutputInvalidError);
    expect(await masterArtifactRow(run.runId)).toBeNull();
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: 'novel.outline.master' },
      select: { success: true, errorCode: true, callKind: true },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.success).toBe(false);
    expect(calls[0]?.errorCode).toBe('AGENT_OUTPUT_INVALID');
    expect(calls[0]?.callKind).toBe('tool');
  });

  it('Provider 失败与超时：只记录脱敏遥测，不写 revision', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    await expectModelError(createMaster(run.runId, failingProvider()), 'MODEL_NETWORK_ERROR');
    expect(await masterArtifactRow(run.runId)).toBeNull();
    const failedCalls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: 'novel.outline.master' },
      select: { success: true, errorCode: true },
    });
    expect(failedCalls).toHaveLength(1);
    expect(failedCalls[0]?.success).toBe(false);
    expect(failedCalls[0]?.errorCode).toBe('MODEL_NETWORK_ERROR');

    await expectModelError(
      createMaster(run.runId, slowMasterProvider('超时不应写入', 400), {
        modelCallTimeoutMs: 100,
      }),
      'MODEL_TIMEOUT',
    );
  });

  it('旧 Worker 晚返回：run stateVersion 变化后提交被 fence，不写 revision', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const prepared = await prepareMasterOutlineCandidate(db, {
      authorId,
      runId: run.runId,
      provider: slowMasterProvider('晚返回的结构', 400),
    });
    await db.novelRun.update({
      where: { id: run.runId },
      data: { stateVersion: { increment: 1 } },
    });
    await expectAuthError(
      commitMasterOutlineCandidate(db, { authorId, runId: run.runId, prepared }),
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
    );
    expect(await masterArtifactRow(run.runId)).toBeNull();
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: 'novel.outline.master' },
      select: { success: true },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.success).toBe(true);
  });

  it('提交阶段 plot 依赖不再是同一 revision 时拒绝写入', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const prepared = await prepareMasterOutlineCandidate(db, {
      authorId,
      runId: run.runId,
      provider: createNovelMasterOutlineMockProvider(),
    });
    // 构造 approved plot 的 current_revision 在调用期间被推进的脏数据，
    // 验证 commit 的 Plot 依赖 id / revision 复核会拒绝写入。
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" DISABLE TRIGGER USER');
      await tx.novelArtifact.update({
        where: {
          runId_artifactType: { runId: run.runId, artifactType: NOVEL_ARTIFACT_TYPE_PLOT },
        },
        data: { currentRevision: 2 },
      });
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" ENABLE TRIGGER USER');
    });
    await expectAuthError(
      commitMasterOutlineCandidate(db, { authorId, runId: run.runId, prepared }),
      'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED',
    );
    expect(await masterArtifactRow(run.runId)).toBeNull();
  });
});
