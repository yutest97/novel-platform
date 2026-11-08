/**
 * C1-B-B3-A：Plot 候选数据域与服务层真实 PostgreSQL 集成测试。
 *
 * 覆盖：
 * - artifact_type / schema_version CHECK 包含 plot，且 plot revision 必须有 approved characters 依赖；
 * - 依赖必须是 characters，且必须是同一 run / author 的 approved 当前 revision；
 * - 无 / draft / rejected / pending_approval characters 一律拒绝生成 plot；
 * - characters 自身依赖链中的 world / concept 失效时拒绝生成；
 * - 只读 approved characters 的当前 revision，draft / rejected 内容不进入模型输入；
 * - 只投影 characterKey / name / role / coreGoal / innerConflict，不泄漏 secret；
 * - revision 1、同内容幂等、rejected → revision 2、approved 后禁止生成；
 * - 申请确认 / 作者决定与 run 状态迁移、同决定幂等、跨作者 404；
 * - typed reader 只接受 plot artifact；
 * - 旧 Worker 晚返回不写 plot / step / run state；
 * - `call_kind='tool'` 脱敏调用遥测（成功 / 失败）；
 * - 不创建 Work / 正式 Entity，既有 Concept / World / Characters 候选不被改写。
 */

import { randomUUID } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AgentOutputInvalidError } from '../src/agent.js';
import {
  NOVEL_ARTIFACT_TYPE_CHARACTERS,
  NOVEL_ARTIFACT_TYPE_PLOT,
  NOVEL_CHARACTERS_MOCK_OUTPUT,
  NOVEL_CONCEPT_MOCK_OUTPUT,
  NOVEL_PLOT_AGENT,
  NOVEL_PLOT_MOCK_OUTPUT,
  NOVEL_PLOT_SCHEMA_VERSION,
  createCharactersCandidate,
  createConceptCandidate,
  createNovelCharactersMockProvider,
  createNovelConceptMockProvider,
  createNovelPlotMockProvider,
  createNovelWorldMockProvider,
  createPlotCandidate,
  createWorldCandidate,
  decideCharactersArtifact,
  decideConceptArtifact,
  decidePlotArtifact,
  decideWorldArtifact,
  readPlotArtifact,
  readPlotArtifactByRun,
  requestCharactersApproval,
  requestConceptApproval,
  requestPlotApproval,
  requestWorldApproval,
  startNovelRun,
} from '../src/index.js';
import type {
  ModelJsonInput,
  ModelJsonResult,
  ModelProvider,
  ModelTextInput,
  ModelTextResult,
} from '../src/model-types.js';
import { MockProvider } from '../src/providers/mock.js';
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

/** 直接写入 jsonb 时使用宽松的 Prisma InputJsonValue 值。 */
const PLOT_JSON = JSON.parse(JSON.stringify(NOVEL_PLOT_MOCK_OUTPUT)) as Prisma.InputJsonValue;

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

function charactersCoreGoalProvider(marker: string): ModelProvider {
  const json = JSON.parse(JSON.stringify(NOVEL_CHARACTERS_MOCK_OUTPUT));
  json.characters[0].coreGoal = marker;
  json.characters[0].secret = 'CHARACTERS-SECRET-MARKER-HIDDEN';
  return new MockProvider({ json, model: 'mock-characters' });
}

function charactersNameProvider(name: string): ModelProvider {
  const json = JSON.parse(JSON.stringify(NOVEL_CHARACTERS_MOCK_OUTPUT));
  json.characters[0].name = name;
  return new MockProvider({ json, model: 'mock-characters' });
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

function conceptVariantProvider(logline: string): ModelProvider {
  const json = JSON.parse(JSON.stringify(NOVEL_CONCEPT_MOCK_OUTPUT));
  json.logline = logline;
  return new MockProvider({ json, model: 'mock-concept' });
}

function plotVariantProvider(premise: string, latencyMs = 0): ModelProvider {
  const json = JSON.parse(JSON.stringify(NOVEL_PLOT_MOCK_OUTPUT));
  json.premise = premise;
  return new MockProvider({ json, model: 'mock-plot', latencyMs });
}

function slowPlotProvider(premise: string, delayMs: number): ModelProvider {
  const base = plotVariantProvider(premise);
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

async function createPlot(runId: string, provider: ModelProvider = createNovelPlotMockProvider()) {
  return createPlotCandidate(db, { authorId, runId, provider });
}

async function plotArtifactRow(runId: string) {
  return db.novelArtifact.findUnique({
    where: { runId_artifactType: { runId, artifactType: NOVEL_ARTIFACT_TYPE_PLOT } },
    select: { id: true, status: true, currentRevision: true },
  });
}

async function plotRevisionRows(artifactId: string) {
  return db.novelArtifactRevision.findMany({
    where: { artifactId },
    orderBy: { revisionNo: 'asc' },
    select: {
      revisionNo: true,
      schemaVersion: true,
      dependsOnArtifactId: true,
      dependsOnRevisionNo: true,
    },
  });
}

/**
 * 构造「characters 已 approved，但它依赖的 world 仍是 draft」的历史脏数据。
 *
 * 正常写入路径不允许；这里临时禁用触发器，用于证明服务层会沿依赖链二次校验，
 * 而不是盲信 characters.status。
 */
async function fabricateCharactersWithDraftWorld(runId: string) {
  await approveConcept(runId);
  const draftWorld = await createWorldCandidate(db, {
    authorId,
    runId,
    provider: createNovelWorldMockProvider(),
  });

  const charactersId = randomUUID();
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
          artifactType: NOVEL_ARTIFACT_TYPE_CHARACTERS,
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
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifact_revisions" ENABLE TRIGGER USER');
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" ENABLE TRIGGER USER');
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
  return { charactersId, draftWorld };
}

// ---------------------------------------------------------------------------
// 1. 数据库约束
// ---------------------------------------------------------------------------

describe('plot artifact 数据约束', () => {
  it('artifact_type / schema_version 的 CHECK 定义包含 plot', async () => {
    const rows = await db.$queryRaw<Array<{ name: string; definition: string }>>`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conrelid IN ('novel_artifacts'::regclass, 'novel_artifact_revisions'::regclass)
        AND conname IN (
          'novel_artifacts_type_check',
          'novel_artifact_revisions_schema_version_check'
        )
    `;
    const definitions = new Map(rows.map((row) => [row.name, row.definition]));
    expect(definitions.get('novel_artifacts_type_check')).toContain("'plot'");
    expect(definitions.get('novel_artifact_revisions_schema_version_check')).toContain(
      'plot@1.0.0',
    );
  });

  it('artifact_type 仍拒绝 concept | world | characters | plot 之外的枚举', async () => {
    const run = await startRun();
    await expect(
      db.novelArtifact.create({
        data: {
          runId: run.runId,
          authorId,
          workId: null,
          artifactType: 'outline',
          status: 'draft',
          currentRevision: 1,
        },
      }),
    ).rejects.toThrow();
  });

  it('plot revision 必须记录 approved characters 依赖', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);

    await expect(
      db.$transaction(async (tx) => {
        const artifactId = randomUUID();
        await tx.novelArtifact.create({
          data: {
            id: artifactId,
            runId: run.runId,
            authorId,
            workId: null,
            artifactType: NOVEL_ARTIFACT_TYPE_PLOT,
            status: 'draft',
            currentRevision: 1,
          },
        });
        await tx.novelArtifactRevision.create({
          data: {
            artifactId,
            runId: run.runId,
            authorId,
            revisionNo: 1,
            schemaVersion: NOVEL_PLOT_SCHEMA_VERSION,
            content: PLOT_JSON,
            sourceAgent: NOVEL_PLOT_AGENT.name,
            sourceAgentVersion: NOVEL_PLOT_AGENT.promptVersion,
            sourceStepId: null,
          },
        });
      }),
    ).rejects.toThrow();
    expect(await plotArtifactRow(run.runId)).toBeNull();
  });

  it('plot revision 只能依赖 characters，不能直接依赖 world / concept', async () => {
    const run = await startRun();
    const concept = await approveConcept(run.runId);
    const world = await approveWorld(run.runId);
    await approveCharacters(run.runId);

    for (const dependency of [world, concept]) {
      await expect(
        db.$transaction(async (tx) => {
          const artifactId = randomUUID();
          await tx.novelArtifact.create({
            data: {
              id: artifactId,
              runId: run.runId,
              authorId,
              workId: null,
              artifactType: NOVEL_ARTIFACT_TYPE_PLOT,
              status: 'draft',
              currentRevision: 1,
            },
          });
          await tx.novelArtifactRevision.create({
            data: {
              artifactId,
              runId: run.runId,
              authorId,
              revisionNo: 1,
              schemaVersion: NOVEL_PLOT_SCHEMA_VERSION,
              content: PLOT_JSON,
              sourceAgent: NOVEL_PLOT_AGENT.name,
              sourceAgentVersion: NOVEL_PLOT_AGENT.promptVersion,
              sourceStepId: null,
              dependsOnArtifactId: dependency.artifactId,
              dependsOnRevisionNo: dependency.revisionNo,
            },
          });
        }),
      ).rejects.toThrow();
    }
    expect(await plotArtifactRow(run.runId)).toBeNull();
  });

  it('plot artifact 不接受非 plot@1.0.0 的 schema，事务整体回滚', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const characters = await approveCharacters(run.runId);
    const plot = await createPlot(run.runId);

    for (const schemaVersion of ['concept@1.0.0', 'world@1.0.0', 'characters@1.0.0']) {
      let caught: unknown = null;
      try {
        await db.$transaction(async (tx) => {
          await tx.novelArtifactRevision.create({
            data: {
              artifactId: plot.artifactId,
              runId: run.runId,
              authorId,
              revisionNo: 2,
              schemaVersion,
              content: PLOT_JSON,
              sourceAgent: NOVEL_PLOT_AGENT.name,
              sourceAgentVersion: NOVEL_PLOT_AGENT.promptVersion,
              sourceStepId: null,
              dependsOnArtifactId: characters.artifactId,
              dependsOnRevisionNo: characters.revisionNo,
            },
          });
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).not.toBeNull();
      expect(JSON.stringify((caught as { meta?: unknown }).meta)).toContain('必须使用 plot@1.0.0');
    }
    expect(await plotRevisionRows(plot.artifactId)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 2. 依赖门禁
// ---------------------------------------------------------------------------

describe('Plot 依赖门禁', () => {
  it('没有 approved characters 时拒绝生成 plot', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await expectAuthError(createPlot(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
    expect(await plotArtifactRow(run.runId)).toBeNull();
  });

  it('draft / rejected characters 不能进入 plot 生成，pending 由 run 状态拦住', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);

    // draft
    const draftCharacters = await createCharactersCandidate(db, {
      authorId,
      runId: run.runId,
      provider: createNovelCharactersMockProvider(),
    });
    await expectAuthError(createPlot(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');

    // pending_approval：run 已进入 waiting_approval。
    const version = await currentRunVersion(run.runId);
    await requestCharactersApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: draftCharacters.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await expectAuthError(createPlot(run.runId), 'NOVEL_RUN_INVALID_STATE');

    // rejected：run 回到 queued，但 characters 不是 approved。
    const rejectedVersion = await currentRunVersion(run.runId);
    await decideCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: draftCharacters.artifactId,
      revisionNo: 1,
      expectedRunVersion: rejectedVersion,
      decision: 'rejected',
    });
    await expectAuthError(createPlot(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
    expect(await plotArtifactRow(run.runId)).toBeNull();
  });

  it('characters 依赖链中的 world 不是 approved 时拒绝生成', async () => {
    const run = await startRun();
    const fabricated = await fabricateCharactersWithDraftWorld(run.runId);
    expect(
      await db.novelArtifact.findUnique({
        where: { id: fabricated.charactersId },
        select: { status: true },
      }),
    ).toMatchObject({ status: 'approved' });

    await expectAuthError(createPlot(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
    expect(await plotArtifactRow(run.runId)).toBeNull();
  });

  it('只读取 approved characters 当前 revision，且只投影引用字段', async () => {
    const run = await startRun();
    await approveConcept(run.runId, conceptVariantProvider('CONCEPT-APPROVED-PLOT-MARKER'));
    await approveWorld(run.runId);

    // revision 1：rejected，内容标记不进入模型输入。
    const rejected = await createCharactersCandidate(db, {
      authorId,
      runId: run.runId,
      provider: charactersNameProvider('REJECTED-CHARACTERS-MARKER-LEMON'),
    });
    const version = await currentRunVersion(run.runId);
    await requestCharactersApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: rejected.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: rejected.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });

    // revision 2：approved，coreGoal 标记进入模型输入；secret 不进入。
    const approved = await approveCharacters(
      run.runId,
      charactersCoreGoalProvider('CORE-GOAL-APPROVED-MARKER'),
    );

    let captured: ModelJsonInput | null = null;
    const base = createNovelPlotMockProvider();
    const capturing: ModelProvider = {
      name: 'capture',
      defaultModel: base.defaultModel,
      generateJson: async (input: ModelJsonInput): Promise<ModelJsonResult> => {
        captured = input;
        return base.generateJson(input);
      },
      generateText: (input: ModelTextInput): Promise<ModelTextResult> => base.generateText(input),
    };
    const plot = await createPlot(run.runId, capturing);
    expect(plot.revisionNo).toBe(1);
    expect(plot.charactersArtifactId).toBe(approved.artifactId);
    expect(plot.charactersRevisionNo).toBe(approved.revisionNo);

    const serialized = JSON.stringify(captured);
    expect(serialized).toContain('CORE-GOAL-APPROVED-MARKER');
    expect(serialized).not.toContain('REJECTED-CHARACTERS-MARKER-LEMON');
    expect(serialized).not.toContain('CHARACTERS-SECRET-MARKER-HIDDEN');
    expect(serialized).not.toContain('"secret"');
    expect(serialized).not.toContain('"relationships"');
    // 前置候选原文只以结构化字段进入，不包含 prompt / provider / Key。
    expect(serialized).not.toContain('"prompt"');
    expect(serialized).not.toContain('apiKey');
  });
});

// ---------------------------------------------------------------------------
// 3. revision / 幂等 / 终态
// ---------------------------------------------------------------------------

describe('Plot revision 与幂等', () => {
  it('生成 plot revision 1 并记录 approved characters 依赖', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const characters = await approveCharacters(run.runId);
    const result = await createPlot(run.runId);

    expect(result.revisionNo).toBe(1);
    expect(result.charactersArtifactId).toBe(characters.artifactId);
    expect(result.charactersRevisionNo).toBe(characters.revisionNo);
    expect(result.deduplicated).toBe(false);

    const rows = await plotRevisionRows(result.artifactId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      revisionNo: 1,
      schemaVersion: NOVEL_PLOT_SCHEMA_VERSION,
      dependsOnArtifactId: characters.artifactId,
      dependsOnRevisionNo: characters.revisionNo,
    });
    expect((await plotArtifactRow(run.runId))?.status).toBe('draft');
  });

  it('同内容幂等，不新增 revision', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const first = await createPlot(run.runId);
    const second = await createPlot(run.runId);
    expect(second.deduplicated).toBe(true);
    expect(second.currentRevision).toBe(1);
    expect(await plotRevisionRows(first.artifactId)).toHaveLength(1);
  });

  it('rejected 后可以生成 revision 2，旧决定保留', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const first = await createPlot(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestPlotApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decidePlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });

    const second = await createPlot(run.runId, plotVariantProvider('退回后重写的主线命题'));
    expect(second.currentRevision).toBe(2);
    expect((await plotArtifactRow(run.runId))?.status).toBe('draft');
    const decisions = await db.novelArtifactDecision.findMany({
      where: { artifactId: first.artifactId },
      select: { revisionNo: true },
    });
    expect(decisions.map((row) => row.revisionNo)).toEqual([1]);

    // 新 revision 仍钉在原 approved characters。
    const rows = await plotRevisionRows(first.artifactId);
    expect(rows.map((row) => row.revisionNo)).toEqual([1, 2]);
    expect(rows[1]?.dependsOnArtifactId).toBe(first.charactersArtifactId);
  });

  it('approved 后禁止继续生成', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const first = await createPlot(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestPlotApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decidePlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });

    await expectAuthError(
      createPlot(run.runId, plotVariantProvider('批准后不应继续生成的主线')),
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
    );
    expect(await plotRevisionRows(first.artifactId)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 4. 决策 / 跨作者
// ---------------------------------------------------------------------------

describe('Plot 决策与作者隔离', () => {
  it('申请确认后 run 进入 waiting_approval，决定后回到 queued', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const plot = await createPlot(run.runId);

    const version = await currentRunVersion(run.runId);
    await requestPlotApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    expect(
      await db.novelRun.findUnique({ where: { id: run.runId }, select: { status: true } }),
    ).toMatchObject({ status: 'waiting_approval' });
    await expectAuthError(
      createPlot(run.runId, plotVariantProvider('等待确认时不应生成的新主线')),
      'NOVEL_RUN_INVALID_STATE',
    );

    const decided = await decidePlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });
    expect(decided.decision).toBe('rejected');
    expect(decided.status).toBe('rejected');
    expect(
      await db.novelRun.findUnique({ where: { id: run.runId }, select: { status: true } }),
    ).toMatchObject({ status: 'queued' });
  });

  it('同决定幂等，不同决定冲突', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const plot = await createPlot(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestPlotApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    const first = await decidePlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    expect(first.deduplicated).toBe(false);
    const again = await decidePlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    expect(again.deduplicated).toBe(true);

    await expectAuthError(
      decidePlotArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: plot.artifactId,
        revisionNo: 1,
        expectedRunVersion: version + 1,
        decision: 'rejected',
      }),
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
    );
  });

  it('跨作者读取 / 申请 / 决定统一 404', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const plot = await createPlot(run.runId);

    await expectAuthError(
      readPlotArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: plot.artifactId,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      readPlotArtifactByRun(db, { authorId: otherAuthorId, runId: run.runId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      requestPlotApproval(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: plot.artifactId,
        revisionNo: 1,
        expectedRunVersion: await currentRunVersion(run.runId),
      }),
      'NOVEL_RUN_NOT_FOUND',
    );
    await expectAuthError(
      decidePlotArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: plot.artifactId,
        revisionNo: 1,
        expectedRunVersion: await currentRunVersion(run.runId),
        decision: 'approved',
      }),
      'NOVEL_RUN_NOT_FOUND',
    );
  });

  it('读取 plot 候选暴露内容、characters 依赖与 decision，不暴露 prompt / 租约', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const characters = await approveCharacters(run.runId);
    const plot = await createPlot(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestPlotApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decidePlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });

    const view = await readPlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
    });
    expect(view.status).toBe('approved');
    expect(view.content).toEqual(NOVEL_PLOT_MOCK_OUTPUT);
    expect(view.charactersArtifactId).toBe(characters.artifactId);
    expect(view.charactersRevisionNo).toBe(characters.revisionNo);
    expect(view.decision?.value).toBe('approved');
    expect(JSON.stringify(view)).not.toContain('prompt');
    expect(JSON.stringify(view)).not.toContain('lease');

    const byRun = await readPlotArtifactByRun(db, { authorId, runId: run.runId });
    expect(byRun.artifactId).toBe(plot.artifactId);
  });
});

// ---------------------------------------------------------------------------
// 4b. typed reader 类型隔离
// ---------------------------------------------------------------------------

describe('Plot typed reader 类型隔离', () => {
  it('同一 run 的 Concept / World / Characters id → 404', async () => {
    const run = await startRun();
    const concept = await approveConcept(run.runId);
    const world = await approveWorld(run.runId);
    const characters = await approveCharacters(run.runId);
    await createPlot(run.runId);

    for (const artifactId of [concept.artifactId, world.artifactId, characters.artifactId]) {
      await expectAuthError(
        readPlotArtifact(db, { authorId, runId: run.runId, artifactId }),
        'NOVEL_ARTIFACT_NOT_FOUND',
      );
    }
  });

  it('随机 id / 跨 run / 跨作者继续统一 404', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const plot = await createPlot(run.runId);

    const otherRun = await startRun();
    await approveConcept(otherRun.runId);
    await approveWorld(otherRun.runId);
    await approveCharacters(otherRun.runId);
    const otherPlot = await createPlot(otherRun.runId);

    await expectAuthError(
      readPlotArtifact(db, { authorId, runId: run.runId, artifactId: randomUUID() }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      readPlotArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: otherPlot.artifactId,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      readPlotArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: plot.artifactId,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });

  it('正确类型返回 plot schema / content；无 plot 时 by-run 404', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);

    await expectAuthError(
      readPlotArtifactByRun(db, { authorId, runId: run.runId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );

    const plot = await createPlot(run.runId);
    const view = await readPlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
    });
    expect(view.schemaVersion).toBe(NOVEL_PLOT_SCHEMA_VERSION);
    expect(view.sourceAgent).toBe(NOVEL_PLOT_AGENT.name);
    expect(view.content).toEqual(NOVEL_PLOT_MOCK_OUTPUT);
  });
});

// ---------------------------------------------------------------------------
// 5. 旧 Worker fence / 遥测 / 不写正式实体
// ---------------------------------------------------------------------------

describe('Plot 旧 Worker 与遥测', () => {
  it('旧 Worker 晚返回不写 plot / step / run state', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const first = await createPlot(run.runId);

    const slow = createPlot(run.runId, slowPlotProvider('LATE-WORKER-PLOT-MARKER', 400));
    await new Promise((resolve) => setTimeout(resolve, 80));

    const version = await currentRunVersion(run.runId);
    await requestPlotApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decidePlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });

    await expectAuthError(slow, 'NOVEL_ARTIFACT_VERSION_CONFLICT');

    const artifact = await plotArtifactRow(run.runId);
    expect(artifact?.status).toBe('rejected');
    expect(artifact?.currentRevision).toBe(1);
    expect(await plotRevisionRows(first.artifactId)).toHaveLength(1);
    const runner = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true, stateVersion: true },
    });
    expect(runner?.status).toBe('queued');
    expect(runner?.stateVersion).toBe(version + 2);
    const steps = await db.novelRunStep.count({ where: { runId: run.runId } });
    expect(steps).toBe(0);

    // 旧 Worker 仍留下真实调用遥测（脱敏），但不写 artifact。
    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: NOVEL_PLOT_AGENT.name },
      orderBy: { createdAt: 'asc' },
    });
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.callKind === 'tool')).toBe(true);
    expect(calls.every((call) => call.success)).toBe(true);
    expect(JSON.stringify(calls)).not.toContain('LATE-WORKER-PLOT-MARKER');
  });

  it('成功调用写 call_kind=tool 脱敏遥测，不含 prompt / 原始输出', async () => {
    const run = await startRun(authorId, '作者原文标记-PLOT-SECRET-ORCHID');
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const plot = await createPlot(run.runId);

    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: NOVEL_PLOT_AGENT.name },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      callKind: 'tool',
      agentName: 'novel.plot',
      agentVersion: NOVEL_PLOT_AGENT.promptVersion,
      success: true,
      errorCode: null,
    });
    expect(calls[0]?.promptTokens).toBeGreaterThan(0);
    expect(calls[0]?.completionTokens).toBeGreaterThan(0);
    const serialized = JSON.stringify(calls[0]);
    expect(serialized).not.toContain('PLOT-SECRET-ORCHID');
    const keys = Object.keys(calls[0] ?? {});
    expect(keys).not.toContain('prompt');
    expect(keys).not.toContain('rawResponse');
    expect(keys).not.toContain('raw');

    const view = await readPlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
    });
    expect(JSON.stringify(view)).not.toContain('PLOT-SECRET-ORCHID');
  });

  it('非法输出写失败遥测并保留 Provider 已返回的安全元数据', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    await approveCharacters(run.runId);
    const json = JSON.parse(JSON.stringify(NOVEL_PLOT_MOCK_OUTPUT));
    json.premise = '<script>bad</script>';
    const bad = new MockProvider({ json, model: 'mock-plot' });
    await expect(createPlot(run.runId, bad)).rejects.toBeInstanceOf(AgentOutputInvalidError);

    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: NOVEL_PLOT_AGENT.name },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.success).toBe(false);
    expect(calls[0]?.errorCode).toBe('AGENT_OUTPUT_INVALID');
    expect(calls[0]?.model).toBe('mock-plot');
    expect(calls[0]?.promptTokens).toBeGreaterThan(0);
    expect(await plotArtifactRow(run.runId)).toBeNull();
  });

  it('不创建 Work，也不写回正式 Entity，既有候选不被改写', async () => {
    const run = await startRun();
    const concept = await approveConcept(run.runId);
    const world = await approveWorld(run.runId);
    const characters = await approveCharacters(run.runId);
    const beforeWorks = await db.work.count({ where: { authorId } });
    const beforeEntities = await db.entity.count({ where: { work: { authorId } } });

    const plot = await createPlot(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestPlotApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decidePlotArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: plot.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });

    expect(await db.work.count({ where: { authorId } })).toBe(beforeWorks);
    expect(await db.entity.count({ where: { work: { authorId } } })).toBe(beforeEntities);
    expect(
      await db.novelRun.findUnique({ where: { id: run.runId }, select: { workId: true } }),
    ).toMatchObject({ workId: null });

    for (const artifactId of [concept.artifactId, world.artifactId, characters.artifactId]) {
      const row = await db.novelArtifact.findUnique({
        where: { id: artifactId },
        select: { status: true, currentRevision: true },
      });
      expect(row).toMatchObject({ status: 'approved', currentRevision: 1 });
    }
    expect(
      await db.novelArtifactRevision.count({
        where: {
          artifactId: { in: [concept.artifactId, world.artifactId, characters.artifactId] },
        },
      }),
    ).toBe(3);
  });
});
