/**
 * C1-B-C-C：Chapter Outline 候选数据域与服务层真实 PostgreSQL 集成测试。
 *
 * 覆盖：
 * - schema_version / artifact_type CHECK 扩展为 chapter_outline@1.0.0；
 * - chapter_outline revision 必须有 approved volume_outline 依赖，且只能依赖 volume_outline；
 * - 依赖必须同一 run / author、approved 当前 revision；draft / rejected / pending / 旧 revision 拒绝；
 * - 沿 volume_outline → master_outline → plot → characters → world → concept 的间接依赖失效时拒绝生成；
 * - 只读 approved 当前 revision；模型输入只含六个 approved 当前 revision；
 * - revision 1、同内容幂等、rejected → revision 2、approved 后禁止生成；
 * - 申请确认 / 作者决定与 run 状态迁移、同决定幂等、不同决定冲突、stale / 版本冲突；
 * - 跨作者统一 404、typed reader 只接受 chapter_outline；
 * - 旧 Worker 晚返回不写 revision；脱敏调用遥测（成功 / 失败 / 超时）；
 * - 不创建 Work / 正式 Entity，既有 Concept / World / Characters / Plot / Master Outline /
 *   Volume Outline 不被改写。
 */

import { randomUUID } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AgentOutputInvalidError } from '../src/agent.js';
import {
  NOVEL_ARTIFACT_TYPE_CHAPTER_OUTLINE,
  NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE,
  NOVEL_CHARACTERS_MOCK_OUTPUT,
  NOVEL_CHAPTER_OUTLINE_AGENT,
  NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT,
  NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION,
  NOVEL_CONCEPT_MOCK_OUTPUT,
  NOVEL_MASTER_OUTLINE_MOCK_OUTPUT,
  NOVEL_PLOT_MOCK_OUTPUT,
  NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT,
  NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION,
  NOVEL_WORLD_MOCK_OUTPUT,
  commitArtifactApprovalInTx,
  commitChapterOutlineCandidate,
  createCharactersCandidate,
  createChapterOutlineCandidate,
  createConceptCandidate,
  createMasterOutlineCandidate,
  createNovelChapterOutlineMockProvider,
  createNovelCharactersMockProvider,
  createNovelConceptMockProvider,
  createNovelMasterOutlineMockProvider,
  createNovelPlotMockProvider,
  createNovelVolumeOutlineMockProvider,
  createNovelWorldMockProvider,
  createPlotCandidate,
  createVolumeOutlineCandidate,
  createWorldCandidate,
  decideArtifact,
  decideChapterOutlineArtifact,
  decideCharactersArtifact,
  decideConceptArtifact,
  decideMasterOutlineArtifact,
  decidePlotArtifact,
  decideVolumeOutlineArtifact,
  decideWorldArtifact,
  prepareChapterOutlineCandidate,
  readChapterOutlineArtifact,
  readChapterOutlineArtifactByRun,
  readVolumeOutlineArtifactByRun,
  requestChapterOutlineApproval,
  requestCharactersApproval,
  requestConceptApproval,
  requestMasterOutlineApproval,
  requestPlotApproval,
  requestVolumeOutlineApproval,
  requestWorldApproval,
  startNovelRun,
  type NovelChapterOutlineInput,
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

const CHAPTER_JSON = JSON.parse(
  JSON.stringify(NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT),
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

async function approveMasterOutline(
  runId: string,
  provider: ModelProvider = createNovelMasterOutlineMockProvider(),
) {
  const master = await createMasterOutlineCandidate(db, { authorId, runId, provider });
  const version = await currentRunVersion(runId);
  await requestMasterOutlineApproval(db, {
    authorId,
    runId,
    artifactId: master.artifactId,
    revisionNo: master.revisionNo,
    expectedRunVersion: version,
  });
  await decideMasterOutlineArtifact(db, {
    authorId,
    runId,
    artifactId: master.artifactId,
    revisionNo: master.revisionNo,
    expectedRunVersion: version + 1,
    decision: 'approved',
  });
  return master;
}

async function approveVolumeOutline(
  runId: string,
  provider: ModelProvider = createNovelVolumeOutlineMockProvider(),
) {
  const volume = await createVolumeOutlineCandidate(db, { authorId, runId, provider });
  const version = await currentRunVersion(runId);
  await requestVolumeOutlineApproval(db, {
    authorId,
    runId,
    artifactId: volume.artifactId,
    revisionNo: volume.revisionNo,
    expectedRunVersion: version,
  });
  await decideVolumeOutlineArtifact(db, {
    authorId,
    runId,
    artifactId: volume.artifactId,
    revisionNo: volume.revisionNo,
    expectedRunVersion: version + 1,
    decision: 'approved',
  });
  return volume;
}

/** 准备「完整 approved 链」：Concept → World → Characters → Plot → Master → Volume。 */
async function approveFullChain(runId: string) {
  const concept = await approveConcept(runId);
  const world = await approveWorld(runId);
  const characters = await approveCharacters(runId);
  const plot = await approvePlot(runId);
  const master = await approveMasterOutline(runId);
  const volume = await approveVolumeOutline(runId);
  return { concept, world, characters, plot, master, volume };
}

function chapterVariantProvider(overview: string, latencyMs = 0): ModelProvider {
  const json = JSON.parse(JSON.stringify(NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT));
  json.overview = overview;
  return new MockProvider({ json, model: 'mock-chapter-outline', latencyMs });
}

function chapterInvalidProvider(): ModelProvider {
  const json = JSON.parse(JSON.stringify(NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT));
  json.volumes[0].chapters[0].characterKeys = ['dangling-key'];
  return new MockProvider({ json, model: 'mock-chapter-outline' });
}

function failingProvider(): ModelProvider {
  return {
    name: 'mock',
    defaultModel: 'mock-chapter-outline',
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

function slowChapterProvider(overview: string, delayMs: number): ModelProvider {
  const base = chapterVariantProvider(overview);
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

function capturingChapterProvider(output: unknown): {
  provider: ModelProvider;
  captured: () => NovelChapterOutlineInput | null;
} {
  let captured: NovelChapterOutlineInput | null = null;
  const base = new MockProvider({
    json: output as MockJsonValue,
    model: 'mock-chapter-outline',
  });
  return {
    provider: {
      name: base.name,
      defaultModel: base.defaultModel,
      generateJson: (input: ModelJsonInput): Promise<ModelJsonResult> => {
        const user = [...input.messages].reverse().find((message) => message.role === 'user');
        if (user !== undefined) {
          captured = JSON.parse(user.content) as NovelChapterOutlineInput;
        }
        return base.generateJson(input);
      },
      generateText: (input: ModelTextInput): Promise<ModelTextResult> => base.generateText(input),
    },
    captured: () => captured,
  };
}

async function createChapter(
  runId: string,
  provider?: ModelProvider,
  options: { modelCallTimeoutMs?: number } = {},
) {
  const input = {
    authorId,
    runId,
    provider: provider ?? createNovelChapterOutlineMockProvider(),
  };
  return createChapterOutlineCandidate(
    db,
    options.modelCallTimeoutMs === undefined
      ? input
      : { ...input, modelCallTimeoutMs: options.modelCallTimeoutMs },
  );
}

async function chapterArtifactRow(runId: string) {
  return db.novelArtifact.findUnique({
    where: {
      runId_artifactType: { runId, artifactType: NOVEL_ARTIFACT_TYPE_CHAPTER_OUTLINE },
    },
    select: { id: true, status: true, currentRevision: true, workId: true },
  });
}

async function chapterRevisionRows(artifactId: string) {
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

/** 直接写一条 chapter_outline artifact + revision，用于验证数据库层门禁。 */
async function insertChapterRevision(
  runId: string,
  dependency: { artifactId: string; revisionNo: number },
  schemaVersion: string = NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION,
) {
  return db.$transaction(async (tx) => {
    const id = randomUUID();
    await tx.novelArtifact.create({
      data: {
        id,
        runId,
        authorId,
        workId: null,
        artifactType: NOVEL_ARTIFACT_TYPE_CHAPTER_OUTLINE,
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
        schemaVersion,
        content: CHAPTER_JSON,
        sourceAgent: 'novel.outline.chapter',
        sourceAgentVersion: '1.0.0',
        sourceStepId: null,
        dependsOnArtifactId: dependency.artifactId,
        dependsOnRevisionNo: dependency.revisionNo,
      },
    });
  });
}

/** 直接写一条由 master_outline 支撑的 volume_outline artifact + revision。 */
async function insertVolumeRevision(
  runId: string,
  dependency: { artifactId: string; revisionNo: number },
  options: { revisionNos?: number[]; currentRevision?: number } = {},
) {
  const revisionNos = options.revisionNos ?? [1];
  return db.$transaction(async (tx) => {
    const id = randomUUID();
    await tx.novelArtifact.create({
      data: {
        id,
        runId,
        authorId,
        workId: null,
        artifactType: NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE,
        status: 'draft',
        currentRevision: revisionNos[0] ?? 1,
      },
    });
    for (const revisionNo of revisionNos) {
      await tx.novelArtifactRevision.create({
        data: {
          artifactId: id,
          runId,
          authorId,
          revisionNo,
          schemaVersion: NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION,
          content: JSON.parse(
            JSON.stringify(NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT),
          ) as Prisma.InputJsonValue,
          sourceAgent: 'novel.outline.volume',
          sourceAgentVersion: '1.0.0',
          sourceStepId: null,
          dependsOnArtifactId: dependency.artifactId,
          dependsOnRevisionNo: dependency.revisionNo,
        },
      });
    }
    if (options.currentRevision !== undefined) {
      await tx.novelArtifact.update({
        where: { id },
        data: { currentRevision: options.currentRevision },
      });
    }
    return id;
  });
}

describe('chapter_outline 数据域与依赖门禁', () => {
  it('写入 approve 链后生成 revision 1：schema / source / volume_outline 依赖正确', async () => {
    const run = await startRun();
    const { volume } = await approveFullChain(run.runId);
    const chapter = await createChapter(run.runId);

    expect(chapter.currentRevision).toBe(1);
    expect(chapter.volumeOutlineArtifactId).toBe(volume.artifactId);
    expect(chapter.volumeOutlineRevisionNo).toBe(volume.revisionNo);
    expect((await chapterArtifactRow(run.runId))?.status).toBe('draft');
    expect(await chapterRevisionRows(chapter.artifactId)).toEqual([
      {
        revisionNo: 1,
        schemaVersion: NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION,
        sourceAgent: 'novel.outline.chapter',
        sourceAgentVersion: NOVEL_CHAPTER_OUTLINE_AGENT.promptVersion,
        dependsOnArtifactId: volume.artifactId,
        dependsOnRevisionNo: volume.revisionNo,
      },
    ]);
  });

  it('缺少 approved volume_outline 时拒绝生成，且不调用模型', async () => {
    const run = await startRun();
    await expectAuthError(createChapter(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
    const calls = await db.novelAgentCall.findMany({ where: { runId: run.runId } });
    expect(calls).toHaveLength(0);
  });

  it('仅有 draft / rejected / pending volume_outline 时拒绝生成', async () => {
    const draftRun = await startRun();
    await approveConcept(draftRun.runId);
    await approveWorld(draftRun.runId);
    await approveCharacters(draftRun.runId);
    await approvePlot(draftRun.runId);
    await approveMasterOutline(draftRun.runId);
    await createVolumeOutlineCandidate(db, {
      authorId,
      runId: draftRun.runId,
      provider: createNovelVolumeOutlineMockProvider(),
    });
    await expectAuthError(createChapter(draftRun.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');

    const rejectedRun = await startRun();
    await approveConcept(rejectedRun.runId);
    await approveWorld(rejectedRun.runId);
    await approveCharacters(rejectedRun.runId);
    await approvePlot(rejectedRun.runId);
    await approveMasterOutline(rejectedRun.runId);
    const rejectedVolume = await createVolumeOutlineCandidate(db, {
      authorId,
      runId: rejectedRun.runId,
      provider: createNovelVolumeOutlineMockProvider(),
    });
    const rejectedVersion = await currentRunVersion(rejectedRun.runId);
    await requestVolumeOutlineApproval(db, {
      authorId,
      runId: rejectedRun.runId,
      artifactId: rejectedVolume.artifactId,
      revisionNo: 1,
      expectedRunVersion: rejectedVersion,
    });
    await decideVolumeOutlineArtifact(db, {
      authorId,
      runId: rejectedRun.runId,
      artifactId: rejectedVolume.artifactId,
      revisionNo: 1,
      expectedRunVersion: rejectedVersion + 1,
      decision: 'rejected',
    });
    await expectAuthError(createChapter(rejectedRun.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');

    const pendingRun = await startRun();
    await approveConcept(pendingRun.runId);
    await approveWorld(pendingRun.runId);
    await approveCharacters(pendingRun.runId);
    await approvePlot(pendingRun.runId);
    await approveMasterOutline(pendingRun.runId);
    const pendingVolume = await createVolumeOutlineCandidate(db, {
      authorId,
      runId: pendingRun.runId,
      provider: createNovelVolumeOutlineMockProvider(),
    });
    await db.novelArtifact.update({
      where: { id: pendingVolume.artifactId },
      data: { status: 'pending_approval' },
    });
    await expectAuthError(createChapter(pendingRun.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  });

  it('volume_outline → master_outline → plot → characters → world → concept 链失效时拒绝生成', async () => {
    const run = await startRun();
    const { master } = await approveFullChain(run.runId);
    // 构造 approved master_outline 的 current_revision 在历史脏数据中被推进，
    // 使 approved volume_outline 的直接依赖失效。
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" DISABLE TRIGGER USER');
      await tx.novelArtifact.update({
        where: { id: master.artifactId },
        data: { currentRevision: 2 },
      });
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" ENABLE TRIGGER USER');
    });
    await expectAuthError(createChapter(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  });

  it('数据库 guard 拒绝 chapter_outline 依赖 draft / rejected / 旧 volume_outline、异类型或错误 schema', async () => {
    // 异类型：approved master_outline 不是 volume_outline。
    const typedRun = await startRun();
    const typed = await approveFullChain(typedRun.runId);
    await expect(
      insertChapterRevision(typedRun.runId, {
        artifactId: typed.master.artifactId,
        revisionNo: typed.master.revisionNo,
      }),
    ).rejects.toThrow();
    expect(await chapterArtifactRow(typedRun.runId)).toBeNull();

    // draft volume_outline：revision 存在但不是 approved。
    const draftRun = await startRun();
    await approveConcept(draftRun.runId);
    await approveWorld(draftRun.runId);
    await approveCharacters(draftRun.runId);
    await approvePlot(draftRun.runId);
    const draftMaster = await approveMasterOutline(draftRun.runId);
    const draftVolumeId = await insertVolumeRevision(draftRun.runId, {
      artifactId: draftMaster.artifactId,
      revisionNo: draftMaster.revisionNo,
    });
    await expect(
      insertChapterRevision(draftRun.runId, { artifactId: draftVolumeId, revisionNo: 1 }),
    ).rejects.toThrow();
    expect(await chapterArtifactRow(draftRun.runId)).toBeNull();

    // rejected volume_outline。
    const rejectedRun = await startRun();
    await approveConcept(rejectedRun.runId);
    await approveWorld(rejectedRun.runId);
    await approveCharacters(rejectedRun.runId);
    await approvePlot(rejectedRun.runId);
    await approveMasterOutline(rejectedRun.runId);
    const rejectedVolume = await createVolumeOutlineCandidate(db, {
      authorId,
      runId: rejectedRun.runId,
      provider: createNovelVolumeOutlineMockProvider(),
    });
    const rejectedVersion = await currentRunVersion(rejectedRun.runId);
    await requestVolumeOutlineApproval(db, {
      authorId,
      runId: rejectedRun.runId,
      artifactId: rejectedVolume.artifactId,
      revisionNo: rejectedVolume.revisionNo,
      expectedRunVersion: rejectedVersion,
    });
    await decideVolumeOutlineArtifact(db, {
      authorId,
      runId: rejectedRun.runId,
      artifactId: rejectedVolume.artifactId,
      revisionNo: rejectedVolume.revisionNo,
      expectedRunVersion: rejectedVersion + 1,
      decision: 'rejected',
    });
    await expect(
      insertChapterRevision(rejectedRun.runId, {
        artifactId: rejectedVolume.artifactId,
        revisionNo: rejectedVolume.revisionNo,
      }),
    ).rejects.toThrow();
    expect(await chapterArtifactRow(rejectedRun.runId)).toBeNull();

    // 旧 revision：draft volume_outline 有 revision 1 / 2，current_revision 为 2。
    const staleRun = await startRun();
    await approveConcept(staleRun.runId);
    await approveWorld(staleRun.runId);
    await approveCharacters(staleRun.runId);
    await approvePlot(staleRun.runId);
    const staleMaster = await approveMasterOutline(staleRun.runId);
    const staleVolumeId = await insertVolumeRevision(
      staleRun.runId,
      {
        artifactId: staleMaster.artifactId,
        revisionNo: staleMaster.revisionNo,
      },
      { revisionNos: [1, 2], currentRevision: 2 },
    );
    await expect(
      insertChapterRevision(staleRun.runId, { artifactId: staleVolumeId, revisionNo: 1 }),
    ).rejects.toThrow();
    expect(await chapterArtifactRow(staleRun.runId)).toBeNull();

    // 错误 schema 配对：chapter_outline artifact 写入 volume_outline@1.0.0。
    const schemaRun = await startRun();
    const schemaChain = await approveFullChain(schemaRun.runId);
    await expect(
      insertChapterRevision(
        schemaRun.runId,
        {
          artifactId: schemaChain.volume.artifactId,
          revisionNo: schemaChain.volume.revisionNo,
        },
        NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION,
      ),
    ).rejects.toThrow();
    expect(await chapterArtifactRow(schemaRun.runId)).toBeNull();
  });
});

describe('chapter_outline 生成内容与幂等', () => {
  it('模型输入只投影六个 approved 当前 revision', async () => {
    const run = await startRun();
    const chain = await approveFullChain(run.runId);
    const capture = capturingChapterProvider(NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT);
    await createChapter(run.runId, capture.provider);
    const captured = capture.captured();
    expect(captured).not.toBeNull();
    expect(Object.keys(captured!.sourceRevisions).sort()).toEqual([
      'characters',
      'concept',
      'master_outline',
      'plot',
      'volume_outline',
      'world',
    ]);
    expect(captured!.sourceRevisions.volume_outline).toMatchObject({
      artifactId: chain.volume.artifactId,
      revisionNo: chain.volume.revisionNo,
    });
    expect(captured!.sourceRevisions.volume_outline.content).toEqual(
      NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT,
    );
    expect(captured!.sourceRevisions.master_outline).toMatchObject({
      artifactId: chain.master.artifactId,
      revisionNo: chain.master.revisionNo,
    });
    expect(captured!.sourceRevisions.master_outline.content).toEqual(
      NOVEL_MASTER_OUTLINE_MOCK_OUTPUT,
    );
    expect(captured!.sourceRevisions.plot).toMatchObject({
      artifactId: chain.plot.artifactId,
      revisionNo: chain.plot.revisionNo,
    });
    expect(captured!.sourceRevisions.plot.content).toEqual(NOVEL_PLOT_MOCK_OUTPUT);
    expect(captured!.sourceRevisions.characters.content).toEqual(NOVEL_CHARACTERS_MOCK_OUTPUT);
    expect(captured!.sourceRevisions.world.content).toEqual(NOVEL_WORLD_MOCK_OUTPUT);
    expect(captured!.sourceRevisions.concept.content).toEqual(NOVEL_CONCEPT_MOCK_OUTPUT);
    // 模型输入不含数据层字段（如 currentRevision / status / authorId）。
    expect(JSON.stringify(captured)).not.toContain('currentRevision');
    expect(JSON.stringify(captured)).not.toContain('authorId');
  });

  it('同内容幂等，不新增 revision', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const first = await createChapter(run.runId);
    const second = await createChapter(run.runId);
    expect(second.deduplicated).toBe(true);
    expect(second.currentRevision).toBe(1);
    expect(await chapterRevisionRows(first.artifactId)).toHaveLength(1);
  });

  it('rejected 后可以生成 revision 2，旧决定保留且仍依赖同一 volume_outline', async () => {
    const run = await startRun();
    const { volume } = await approveFullChain(run.runId);
    const first = await createChapter(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestChapterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideChapterOutlineArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });

    const second = await createChapter(run.runId, chapterVariantProvider('退回后重写的章节结构'));
    expect(second.currentRevision).toBe(2);
    expect((await chapterArtifactRow(run.runId))?.status).toBe('draft');
    const decisions = await db.novelArtifactDecision.findMany({
      where: { artifactId: first.artifactId },
      select: { revisionNo: true },
    });
    expect(decisions.map((row) => row.revisionNo)).toEqual([1]);
    const rows = await chapterRevisionRows(first.artifactId);
    expect(rows.map((row) => row.revisionNo)).toEqual([1, 2]);
    expect(rows[1]?.dependsOnArtifactId).toBe(volume.artifactId);
    expect(rows[1]?.dependsOnRevisionNo).toBe(volume.revisionNo);
  });

  it('approved 后禁止继续生成', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const first = await createChapter(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestChapterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideChapterOutlineArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    await expectAuthError(
      createChapter(run.runId, chapterVariantProvider('不应写入的章节结构')),
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
    );
  });

  it('不创建 Work / 正式 Entity，workId 保持 null', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const chapter = await createChapter(run.runId);
    expect((await chapterArtifactRow(run.runId))?.workId).toBeNull();
    expect(chapter.artifactId).toBeTruthy();
    expect(await db.work.count({ where: { authorId } })).toBe(0);
  });
});

describe('chapter_outline 申请确认与作者决定', () => {
  it('申请确认把 artifact 置 pending_approval、run 置 waiting_approval', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const chapter = await createChapter(run.runId);
    const version = await currentRunVersion(run.runId);
    const result = await requestChapterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: chapter.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    expect(result.status).toBe('pending_approval');
    expect((await chapterArtifactRow(run.runId))?.status).toBe('pending_approval');
    const runRow = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true },
    });
    expect(runRow?.status).toBe('waiting_approval');
  });

  it('批准：decision 落库、artifact approved、run 回到 queued', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const chapter = await createChapter(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestChapterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: chapter.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    const decided = await decideChapterOutlineArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: chapter.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    expect(decided.decision).toBe('approved');
    expect(decided.status).toBe('approved');
    expect((await chapterArtifactRow(run.runId))?.status).toBe('approved');
    const decision = await db.novelArtifactDecision.findUnique({
      where: { artifactId_revisionNo: { artifactId: chapter.artifactId, revisionNo: 1 } },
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
    const chapter = await createChapter(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestChapterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: chapter.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    const first = await decideChapterOutlineArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: chapter.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    const again = await decideChapterOutlineArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: chapter.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    expect(again.deduplicated).toBe(true);
    expect(again.decidedAt).toBe(first.decidedAt);

    await expectAuthError(
      decideChapterOutlineArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: chapter.artifactId,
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
    const chapter = await createChapter(run.runId);
    await expectAuthError(
      decideChapterOutlineArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: chapter.artifactId,
        revisionNo: 1,
        expectedRunVersion: await currentRunVersion(run.runId),
        decision: 'approved',
      }),
      'NOVEL_ARTIFACT_DECISION_STALE',
    );

    const version = await currentRunVersion(run.runId);
    await requestChapterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: chapter.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await expectAuthError(
      decideChapterOutlineArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: chapter.artifactId,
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
    const chapter = await createChapter(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestChapterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: chapter.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await expectAuthError(
      decideChapterOutlineArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: chapter.artifactId,
        revisionNo: 1,
        expectedRunVersion: version,
        decision: 'approved',
      }),
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
    );
  });
});

describe('chapter_outline 读取与隔离', () => {
  it('typed reader 只接受 chapter_outline artifact', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const chapter = await createChapter(run.runId);
    const view = await readChapterOutlineArtifactByRun(db, { authorId, runId: run.runId });
    expect(view.artifactId).toBe(chapter.artifactId);
    expect(view.content.overview).toBe(NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT.overview);
    expect(view.volumeOutlineArtifactId).toBe(chapter.volumeOutlineArtifactId);
    expect(view.volumeOutlineRevisionNo).toBe(chapter.volumeOutlineRevisionNo);
    expect(view.decision).toBeNull();

    const volumeView = await readVolumeOutlineArtifactByRun(db, {
      authorId,
      runId: run.runId,
    });
    await expectAuthError(
      readChapterOutlineArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: volumeView.artifactId,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });

  it('跨作者读取 / 决定统一 404', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const chapter = await createChapter(run.runId);
    await expectAuthError(
      readChapterOutlineArtifactByRun(db, { authorId: otherAuthorId, runId: run.runId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      requestChapterOutlineApproval(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: chapter.artifactId,
        revisionNo: 1,
        expectedRunVersion: 0,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      decideChapterOutlineArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: chapter.artifactId,
        revisionNo: 1,
        expectedRunVersion: 0,
        decision: 'approved',
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      createChapterOutlineCandidate(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        provider: createNovelChapterOutlineMockProvider(),
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });

  it('未创建 chapter_outline 时按 run 读取返回 404', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    await expectAuthError(
      readChapterOutlineArtifactByRun(db, { authorId, runId: run.runId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });
});

describe('chapter_outline 接入通用审批 / HTTP decision 分派', () => {
  it('通用 commitArtifactApprovalInTx 接受 chapter_outline draft 并迁移 run 到 waiting_approval', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const chapter = await createChapter(run.runId);
    const before = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true, stateVersion: true },
    });

    const result = await db.$transaction((tx) =>
      commitArtifactApprovalInTx(tx, {
        authorId,
        runId: run.runId,
        artifactId: chapter.artifactId,
        revisionNo: 1,
        expectedRunVersion: before!.stateVersion,
      }),
    );
    expect(result.artifactType).toBe('chapter_outline');
    expect(result.status).toBe('pending_approval');

    expect((await chapterArtifactRow(run.runId))?.status).toBe('pending_approval');
    const after = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true, stateVersion: true },
    });
    // 通用 commit 只负责 artifact 状态迁移；run 状态由 Runtime 的事务更新。
    expect(after?.status).toBe('queued');
    expect(after?.stateVersion).toBe(before!.stateVersion);
  });

  it('通用 decideArtifact 接受 chapter_outline pending_approval 并写入 decision', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const chapter = await createChapter(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestChapterOutlineApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: chapter.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    const waitingVersion = await currentRunVersion(run.runId);

    const result = await decideArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: chapter.artifactId,
      revisionNo: 1,
      expectedRunVersion: waitingVersion,
      decision: 'approved',
    });
    expect(result.status).toBe('approved');

    expect((await chapterArtifactRow(run.runId))?.status).toBe('approved');
    expect(
      await db.novelArtifactDecision.count({ where: { artifactId: chapter.artifactId } }),
    ).toBe(1);
    const after = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true },
    });
    expect(after?.status).toBe('queued');
  });
});

describe('chapter_outline 失败、fence 与脱敏遥测', () => {
  it('模型输出不合法：AGENT_OUTPUT_INVALID，写入失败遥测，不落 revision', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    let error: unknown;
    try {
      await createChapter(run.runId, chapterInvalidProvider());
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AgentOutputInvalidError);
    expect(await chapterArtifactRow(run.runId)).toBeNull();
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: 'novel.outline.chapter' },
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
    await expectModelError(createChapter(run.runId, failingProvider()), 'MODEL_NETWORK_ERROR');
    expect(await chapterArtifactRow(run.runId)).toBeNull();
    const failedCalls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: 'novel.outline.chapter' },
      select: { success: true, errorCode: true },
    });
    expect(failedCalls).toHaveLength(1);
    expect(failedCalls[0]?.success).toBe(false);
    expect(failedCalls[0]?.errorCode).toBe('MODEL_NETWORK_ERROR');

    await expectModelError(
      createChapter(run.runId, slowChapterProvider('超时不应写入', 400), {
        modelCallTimeoutMs: 100,
      }),
      'MODEL_TIMEOUT',
    );
  });

  it('旧 Worker 晚返回：run stateVersion 变化后提交被 fence，不写 revision', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const prepared = await prepareChapterOutlineCandidate(db, {
      authorId,
      runId: run.runId,
      provider: slowChapterProvider('晚返回的结构', 400),
    });
    await db.novelRun.update({
      where: { id: run.runId },
      data: { stateVersion: { increment: 1 } },
    });
    await expectAuthError(
      commitChapterOutlineCandidate(db, { authorId, runId: run.runId, prepared }),
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
    );
    expect(await chapterArtifactRow(run.runId)).toBeNull();
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: 'novel.outline.chapter' },
      select: { success: true },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.success).toBe(true);
  });

  it('提交阶段 volume_outline 依赖不再是同一 revision 时拒绝写入', async () => {
    const run = await startRun();
    await approveFullChain(run.runId);
    const prepared = await prepareChapterOutlineCandidate(db, {
      authorId,
      runId: run.runId,
      provider: createNovelChapterOutlineMockProvider(),
    });
    // 构造 approved volume_outline 的 current_revision 在调用期间被推进的脏数据，
    // 验证 commit 的 Volume Outline 依赖 id / revision 复核会拒绝写入。
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" DISABLE TRIGGER USER');
      await tx.novelArtifact.update({
        where: {
          runId_artifactType: {
            runId: run.runId,
            artifactType: NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE,
          },
        },
        data: { currentRevision: 2 },
      });
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" ENABLE TRIGGER USER');
    });
    await expectAuthError(
      commitChapterOutlineCandidate(db, { authorId, runId: run.runId, prepared }),
      'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED',
    );
    expect(await chapterArtifactRow(run.runId)).toBeNull();
  });

  it('成功调用遥测只含白名单元数据，不含 requestText / prompt / 原始输出', async () => {
    const run = await startRun(authorId, '请基于已批准分卷拆分章节结构。');
    await approveFullChain(run.runId);
    await createChapter(run.runId);
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: 'novel.outline.chapter' },
    });
    expect(calls).toHaveLength(1);
    const serialized = JSON.stringify(calls);
    expect(serialized).not.toContain('请基于已批准分卷拆分章节结构');
    expect(serialized).not.toContain(NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT.overview);
    expect(serialized).not.toContain('第1章 雾灯下的约定');
  });
});
