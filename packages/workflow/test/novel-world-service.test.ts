/**
 * C1-B-B1-A：Worldbuilding 候选数据域与服务层真实 PostgreSQL 集成测试。
 *
 * 覆盖：
 * - world artifact type / schema CHECK 与「world revision 必须有 approved concept 依赖」；
 * - 无 approved concept / draft concept / rejected concept 一律拒绝生成；
 * - 只读 approved concept 的当前 revision，draft / rejected 内容不进入模型输入；
 * - world revision 1、同内容幂等、rejected → revision 2、approved 后禁止生成；
 * - 申请确认 / 作者决定与 run 状态迁移、同决定幂等、跨作者 404；
 * - 旧 Worker 晚返回不写 world / step / run state；
 * - `call_kind='tool'` 脱敏调用遥测（成功 / 失败）。
 */

import { randomUUID } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AgentOutputInvalidError } from '../src/agent.js';
import {
  NOVEL_ARTIFACT_TYPE_CONCEPT,
  NOVEL_ARTIFACT_TYPE_WORLD,
  NOVEL_CONCEPT_MOCK_OUTPUT,
  NOVEL_WORLD_AGENT,
  NOVEL_WORLD_MOCK_OUTPUT,
  NOVEL_WORLD_SCHEMA_VERSION,
  createCharactersCandidate,
  createConceptCandidate,
  createNovelCharactersMockProvider,
  createNovelConceptMockProvider,
  createNovelWorldMockProvider,
  createWorldCandidate,
  decideConceptArtifact,
  decideWorldArtifact,
  readWorldArtifact,
  readWorldArtifactByRun,
  requestConceptApproval,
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

function conceptVariantProvider(logline: string): ModelProvider {
  return new MockProvider({
    json: { ...NOVEL_CONCEPT_MOCK_OUTPUT, logline },
    model: 'mock-concept',
  });
}

/** 生成 concept 并完成批准，返回 concept artifact / revision。 */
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

function worldVariantProvider(overview: string, latencyMs = 0): ModelProvider {
  return new MockProvider({
    json: { ...NOVEL_WORLD_MOCK_OUTPUT, overview },
    model: 'mock-world',
    latencyMs,
  });
}

function slowWorldProvider(overview: string, delayMs: number): ModelProvider {
  const base = worldVariantProvider(overview);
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

async function worldArtifactRow(runId: string) {
  return db.novelArtifact.findUnique({
    where: { runId_artifactType: { runId, artifactType: NOVEL_ARTIFACT_TYPE_WORLD } },
    select: { id: true, status: true, currentRevision: true },
  });
}

async function worldRevisionRows(artifactId: string) {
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

async function createWorld(
  runId: string,
  provider: ModelProvider = createNovelWorldMockProvider(),
) {
  return createWorldCandidate(db, { authorId, runId, provider });
}

// ---------------------------------------------------------------------------
// 1. 数据库约束
// ---------------------------------------------------------------------------

describe('world artifact 数据约束', () => {
  async function createConceptFixture(runId: string) {
    const artifactId = randomUUID();
    await db.$transaction(async (tx) => {
      await tx.novelArtifact.create({
        data: {
          id: artifactId,
          runId,
          authorId,
          workId: null,
          artifactType: NOVEL_ARTIFACT_TYPE_CONCEPT,
          status: 'draft',
          currentRevision: 1,
        },
      });
      await tx.novelArtifactRevision.create({
        data: {
          artifactId,
          runId,
          authorId,
          revisionNo: 1,
          schemaVersion: 'concept@1.0.0',
          content: { ...NOVEL_CONCEPT_MOCK_OUTPUT },
          sourceAgent: 'novel.concept',
          sourceAgentVersion: '1.0.0',
          sourceStepId: null,
        },
      });
    });
    return artifactId;
  }

  it('artifact_type / schema_version 的 CHECK 定义包含 world', async () => {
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
    expect(definitions.get('novel_artifacts_type_check')).toContain("'world'");
    expect(definitions.get('novel_artifact_revisions_schema_version_check')).toContain(
      'world@1.0.0',
    );
  });

  it('artifact_type 只允许 concept | world | characters | plot', async () => {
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

  it('schema_version 只允许 concept@1.0.0 | world@1.0.0', async () => {
    const run = await startRun();
    const conceptArtifactId = await createConceptFixture(run.runId);
    await expect(
      db.novelArtifactRevision.create({
        data: {
          artifactId: conceptArtifactId,
          runId: run.runId,
          authorId,
          revisionNo: 2,
          schemaVersion: 'character@1.0.0',
          content: {},
          sourceAgent: 'novel.character',
          sourceAgentVersion: '1.0.0',
          sourceStepId: null,
        },
      }),
    ).rejects.toThrow();
  });

  it('world revision 必须记录 approved concept 依赖', async () => {
    const run = await startRun();
    await expect(
      db.$transaction(async (tx) => {
        const worldArtifactId = randomUUID();
        await tx.novelArtifact.create({
          data: {
            id: worldArtifactId,
            runId: run.runId,
            authorId,
            workId: null,
            artifactType: NOVEL_ARTIFACT_TYPE_WORLD,
            status: 'draft',
            currentRevision: 1,
          },
        });
        await tx.novelArtifactRevision.create({
          data: {
            artifactId: worldArtifactId,
            runId: run.runId,
            authorId,
            revisionNo: 1,
            schemaVersion: NOVEL_WORLD_SCHEMA_VERSION,
            content: { ...NOVEL_WORLD_MOCK_OUTPUT },
            sourceAgent: NOVEL_WORLD_AGENT.name,
            sourceAgentVersion: NOVEL_WORLD_AGENT.promptVersion,
            sourceStepId: null,
          },
        });
      }),
    ).rejects.toThrow();
    expect(await worldArtifactRow(run.runId)).toBeNull();
  });

  it('world artifact + concept@1.0.0 必须被拒绝，事务整体回滚', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const world = await createWorld(run.runId);
    const before = await worldArtifactRow(run.runId);
    expect(before?.currentRevision).toBe(1);

    // 即使 concept 依赖合法 approved，也不能把 world revision 写成 concept Schema。
    await expect(
      db.$transaction(async (tx) => {
        await tx.novelArtifactRevision.create({
          data: {
            artifactId: world.artifactId,
            runId: run.runId,
            authorId,
            revisionNo: 2,
            schemaVersion: 'concept@1.0.0',
            content: { ...NOVEL_CONCEPT_MOCK_OUTPUT },
            sourceAgent: 'novel.concept',
            sourceAgentVersion: '1.0.0',
            sourceStepId: null,
            dependsOnArtifactId: world.conceptArtifactId,
            dependsOnRevisionNo: world.conceptRevisionNo,
          },
        });
        await tx.novelArtifact.update({
          where: { id: world.artifactId },
          data: { currentRevision: 2 },
        });
      }),
    ).rejects.toThrow();

    expect(await worldRevisionRows(world.artifactId)).toHaveLength(1);
    const after = await worldArtifactRow(run.runId);
    expect(after?.currentRevision).toBe(1);
    expect(after?.status).toBe('draft');
  });

  it('concept artifact + world@1.0.0 必须被拒绝，事务整体回滚', async () => {
    const run = await startRun();
    const conceptArtifactId = await createConceptFixture(run.runId);

    await expect(
      db.$transaction(async (tx) => {
        await tx.novelArtifactRevision.create({
          data: {
            artifactId: conceptArtifactId,
            runId: run.runId,
            authorId,
            revisionNo: 2,
            schemaVersion: NOVEL_WORLD_SCHEMA_VERSION,
            content: { ...NOVEL_WORLD_MOCK_OUTPUT },
            sourceAgent: NOVEL_WORLD_AGENT.name,
            sourceAgentVersion: NOVEL_WORLD_AGENT.promptVersion,
            sourceStepId: null,
          },
        });
        await tx.novelArtifact.update({
          where: { id: conceptArtifactId },
          data: { currentRevision: 2 },
        });
      }),
    ).rejects.toThrow();

    const revisions = await db.novelArtifactRevision.findMany({
      where: { artifactId: conceptArtifactId },
      select: { revisionNo: true, schemaVersion: true },
    });
    expect(revisions).toHaveLength(1);
    expect(revisions[0]?.schemaVersion).toBe('concept@1.0.0');
    const artifact = await db.novelArtifact.findUnique({
      where: { id: conceptArtifactId },
      select: { currentRevision: true },
    });
    expect(artifact?.currentRevision).toBe(1);
  });

  it('正确配对继续成功：concept@1.0.0 与 world@1.0.0', async () => {
    const run = await startRun();
    // concept artifact + concept@1.0.0：首个 revision 与下一 revision 都成功。
    const conceptArtifactId = await createConceptFixture(run.runId);
    await db.$transaction(async (tx) => {
      await tx.novelArtifactRevision.create({
        data: {
          artifactId: conceptArtifactId,
          runId: run.runId,
          authorId,
          revisionNo: 2,
          schemaVersion: 'concept@1.0.0',
          content: { ...NOVEL_CONCEPT_MOCK_OUTPUT },
          sourceAgent: 'novel.concept',
          sourceAgentVersion: '1.0.0',
          sourceStepId: null,
        },
      });
      await tx.novelArtifact.update({
        where: { id: conceptArtifactId },
        data: { currentRevision: 2 },
      });
    });
    const conceptRevisions = await db.novelArtifactRevision.findMany({
      where: { artifactId: conceptArtifactId },
      select: { revisionNo: true, schemaVersion: true },
      orderBy: { revisionNo: 'asc' },
    });
    expect(conceptRevisions.map((row) => row.schemaVersion)).toEqual([
      'concept@1.0.0',
      'concept@1.0.0',
    ]);

    // world artifact + 合法 approved concept 依赖 + world@1.0.0：成功推进。
    const worldRun = await startRun();
    const approved = await approveConcept(worldRun.runId);
    const world = await createWorld(worldRun.runId);
    expect(world.conceptArtifactId).toBe(approved.artifactId);
    await db.$transaction(async (tx) => {
      await tx.novelArtifactRevision.create({
        data: {
          artifactId: world.artifactId,
          runId: worldRun.runId,
          authorId,
          revisionNo: 2,
          schemaVersion: NOVEL_WORLD_SCHEMA_VERSION,
          content: { ...NOVEL_WORLD_MOCK_OUTPUT },
          sourceAgent: NOVEL_WORLD_AGENT.name,
          sourceAgentVersion: NOVEL_WORLD_AGENT.promptVersion,
          sourceStepId: null,
          dependsOnArtifactId: world.conceptArtifactId,
          dependsOnRevisionNo: world.conceptRevisionNo,
        },
      });
      await tx.novelArtifact.update({
        where: { id: world.artifactId },
        data: { currentRevision: 2 },
      });
    });
    const worldRevisions = await worldRevisionRows(world.artifactId);
    expect(worldRevisions.map((row) => row.schemaVersion)).toEqual(['world@1.0.0', 'world@1.0.0']);
    expect((await worldArtifactRow(worldRun.runId))?.currentRevision).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 2. 依赖门禁
// ---------------------------------------------------------------------------

describe('Worldbuilding 依赖门禁', () => {
  it('没有概念候选时拒绝生成 world', async () => {
    const run = await startRun();
    await expectAuthError(createWorld(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
    expect(await worldArtifactRow(run.runId)).toBeNull();
  });

  it('draft concept 不能进入 world 生成', async () => {
    const run = await startRun();
    await createConceptCandidate(db, {
      authorId,
      runId: run.runId,
      provider: createNovelConceptMockProvider(),
    });
    await expectAuthError(createWorld(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  });

  it('rejected concept 不能进入 world 生成', async () => {
    const run = await startRun();
    const concept = await createConceptCandidate(db, {
      authorId,
      runId: run.runId,
      provider: createNovelConceptMockProvider(),
    });
    const version = await currentRunVersion(run.runId);
    await requestConceptApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: concept.artifactId,
      revisionNo: concept.revisionNo,
      expectedRunVersion: version,
    });
    await decideConceptArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: concept.artifactId,
      revisionNo: concept.revisionNo,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });
    await expectAuthError(createWorld(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  });

  it('只读取 approved concept 的当前 revision，模型输入不含 draft / rejected 内容', async () => {
    const run = await startRun();
    const concept = await createConceptCandidate(db, {
      authorId,
      runId: run.runId,
      provider: conceptVariantProvider('REJECTED-MARKER-LEMON'),
    });
    let version = await currentRunVersion(run.runId);
    await requestConceptApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: concept.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideConceptArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: concept.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });
    const approved = await createConceptCandidate(db, {
      authorId,
      runId: run.runId,
      provider: conceptVariantProvider('APPROVED-MARKER-VIOLET'),
    });
    version = await currentRunVersion(run.runId);
    await requestConceptApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: concept.artifactId,
      revisionNo: approved.revisionNo,
      expectedRunVersion: version,
    });
    await decideConceptArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: concept.artifactId,
      revisionNo: approved.revisionNo,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });

    let captured: ModelJsonInput | null = null;
    const base = createNovelWorldMockProvider();
    const capturing: ModelProvider = {
      name: 'capture',
      defaultModel: base.defaultModel,
      generateJson: async (input: ModelJsonInput): Promise<ModelJsonResult> => {
        captured = input;
        return base.generateJson(input);
      },
      generateText: (input: ModelTextInput): Promise<ModelTextResult> => base.generateText(input),
    };
    const world = await createWorld(run.runId, capturing);
    expect(world.revisionNo).toBe(1);
    const serialized = JSON.stringify(captured);
    expect(serialized).toContain('APPROVED-MARKER-VIOLET');
    expect(serialized).not.toContain('REJECTED-MARKER-LEMON');
    expect(serialized).not.toContain('secret');
  });
});

// ---------------------------------------------------------------------------
// 3. revision / 幂等 / 终态
// ---------------------------------------------------------------------------

describe('Worldbuilding revision 与幂等', () => {
  it('生成 world revision 1 并记录 concept 依赖', async () => {
    const run = await startRun();
    const concept = await approveConcept(run.runId);
    const result = await createWorld(run.runId);

    expect(result.revisionNo).toBe(1);
    expect(result.conceptArtifactId).toBe(concept.artifactId);
    expect(result.conceptRevisionNo).toBe(1);
    expect(result.deduplicated).toBe(false);

    const rows = await worldRevisionRows(result.artifactId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      revisionNo: 1,
      schemaVersion: NOVEL_WORLD_SCHEMA_VERSION,
      dependsOnArtifactId: concept.artifactId,
      dependsOnRevisionNo: 1,
    });
    expect((await worldArtifactRow(run.runId))?.status).toBe('draft');
  });

  it('同内容幂等，不新增 revision', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const first = await createWorld(run.runId);
    const second = await createWorld(run.runId);
    expect(second.deduplicated).toBe(true);
    expect(second.currentRevision).toBe(1);
    expect(await worldRevisionRows(first.artifactId)).toHaveLength(1);
  });

  it('rejected 后可以生成 revision 2，旧决定保留', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const first = await createWorld(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestWorldApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });

    const second = await createWorld(run.runId, worldVariantProvider('拒绝后的新世界总览'));
    expect(second.currentRevision).toBe(2);
    expect((await worldArtifactRow(run.runId))?.status).toBe('draft');
    const decisions = await db.novelArtifactDecision.findMany({
      where: { artifactId: first.artifactId },
      select: { revisionNo: true },
    });
    expect(decisions.map((row) => row.revisionNo)).toEqual([1]);
  });

  it('approved 后禁止继续生成', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const first = await createWorld(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestWorldApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });

    await expectAuthError(
      createWorld(run.runId, worldVariantProvider('批准后的新世界总览')),
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
    );
    expect(await worldRevisionRows(first.artifactId)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 4. 决策 / 跨作者
// ---------------------------------------------------------------------------

describe('Worldbuilding 决策与作者隔离', () => {
  it('同决定幂等，不同决定冲突', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const world = await createWorld(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestWorldApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: world.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    const first = await decideWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: world.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    expect(first.deduplicated).toBe(false);
    const again = await decideWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: world.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    expect(again.deduplicated).toBe(true);

    // 已批准后再次尝试相反决定：同一 revision 已有决定 → 冲突。
    await expectAuthError(
      decideWorldArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: world.artifactId,
        revisionNo: 1,
        expectedRunVersion: version + 1,
        decision: 'rejected',
      }),
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
    );
  });

  it('跨作者读取 / 决策统一 404', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const world = await createWorld(run.runId);

    await expectAuthError(
      readWorldArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: world.artifactId,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      readWorldArtifactByRun(db, { authorId: otherAuthorId, runId: run.runId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      requestWorldApproval(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: world.artifactId,
        revisionNo: 1,
        expectedRunVersion: await currentRunVersion(run.runId),
      }),
      'NOVEL_RUN_NOT_FOUND',
    );
  });

  it('读取 world 候选暴露内容、依赖与 decision，不暴露 prompt / 租约', async () => {
    const run = await startRun();
    const concept = await approveConcept(run.runId);
    const world = await createWorld(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestWorldApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: world.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: world.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });

    const view = await readWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: world.artifactId,
    });
    expect(view.status).toBe('approved');
    expect(view.content.overview).toBe(NOVEL_WORLD_MOCK_OUTPUT.overview);
    expect(view.conceptArtifactId).toBe(concept.artifactId);
    expect(view.conceptRevisionNo).toBe(1);
    expect(view.decision?.value).toBe('approved');
    expect(JSON.stringify(view)).not.toContain('prompt');
    expect(JSON.stringify(view)).not.toContain('lease');
  });
});

// ---------------------------------------------------------------------------
// 5. 旧 Worker fence / 遥测
// ---------------------------------------------------------------------------

describe('Worldbuilding 旧 Worker 与遥测', () => {
  it('旧 Worker 晚返回不写 world / step / run state', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const first = await createWorld(run.runId);

    const slow = createWorldCandidate(db, {
      authorId,
      runId: run.runId,
      provider: slowWorldProvider('LATE-WORKER-OVERVIEW', 400),
    });
    // 等模型调用真正开始后再推进作者决定。
    await new Promise((resolve) => setTimeout(resolve, 80));

    const version = await currentRunVersion(run.runId);
    await requestWorldApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });

    await expectAuthError(slow, 'NOVEL_ARTIFACT_VERSION_CONFLICT');

    const artifact = await worldArtifactRow(run.runId);
    expect(artifact?.status).toBe('rejected');
    expect(artifact?.currentRevision).toBe(1);
    expect(await worldRevisionRows(first.artifactId)).toHaveLength(1);
    const runner = await db.novelRun.findUnique({
      where: { id: run.runId },
      select: { status: true, stateVersion: true },
    });
    expect(runner?.status).toBe('queued');
    expect(runner?.stateVersion).toBe(version + 2);
    const steps = await db.novelRunStep.count({ where: { runId: run.runId } });
    expect(steps).toBe(0);
  });

  it('成功调用写 call_kind=tool 脱敏遥测，不含 prompt / 原始输出', async () => {
    const run = await startRun(authorId, '作者原文标记-SECRET-ORCHID');
    await approveConcept(run.runId);
    const world = await createWorld(run.runId);

    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: NOVEL_WORLD_AGENT.name },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      callKind: 'tool',
      agentName: 'novel.world',
      agentVersion: NOVEL_WORLD_AGENT.promptVersion,
      success: true,
      errorCode: null,
    });
    expect(calls[0]?.promptTokens).toBeGreaterThan(0);
    expect(calls[0]?.completionTokens).toBeGreaterThan(0);
    const serialized = JSON.stringify(calls[0]);
    expect(serialized).not.toContain('SECRET-ORCHID');
    const keys = Object.keys(calls[0] ?? {});
    expect(keys).not.toContain('prompt');
    expect(keys).not.toContain('rawResponse');
    expect(keys).not.toContain('raw');

    const view = await readWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: world.artifactId,
    });
    expect(JSON.stringify(view)).not.toContain('SECRET-ORCHID');
  });

  it('非法输出写失败遥测并保留 Provider 已返回的安全元数据', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const bad = new MockProvider({
      json: { ...NOVEL_WORLD_MOCK_OUTPUT, overview: '<script>bad</script>' },
      model: 'mock-world',
    });
    await expect(createWorld(run.runId, bad)).rejects.toBeInstanceOf(AgentOutputInvalidError);

    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: NOVEL_WORLD_AGENT.name },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.success).toBe(false);
    expect(calls[0]?.errorCode).toBe('AGENT_OUTPUT_INVALID');
    expect(calls[0]?.model).toBe('mock-world');
    expect(calls[0]?.promptTokens).toBeGreaterThan(0);
    expect(await worldArtifactRow(run.runId)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// world typed reader 类型隔离（C1-B-B2-A-REV-01）
// ---------------------------------------------------------------------------

describe('World typed reader 类型隔离', () => {
  async function approveWorld(runId: string) {
    const world = await createWorld(runId);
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

  it('同一 run 的 Concept id 传给 readWorldArtifact → 404，正确类型仍返回 world', async () => {
    const run = await startRun();
    const concept = await approveConcept(run.runId);
    const world = await approveWorld(run.runId);

    await expectAuthError(
      readWorldArtifact(db, { authorId, runId: run.runId, artifactId: concept.artifactId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );

    const view = await readWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: world.artifactId,
    });
    expect(view.schemaVersion).toBe(NOVEL_WORLD_SCHEMA_VERSION);
    expect(view.content.overview).toBe(NOVEL_WORLD_MOCK_OUTPUT.overview);
    expect(view.conceptArtifactId).toBe(concept.artifactId);
  });

  it('同一 run 的 Characters id 传给 readWorldArtifact → 404', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const characters = await createCharactersCandidate(db, {
      authorId,
      runId: run.runId,
      provider: createNovelCharactersMockProvider(),
    });

    await expectAuthError(
      readWorldArtifact(db, { authorId, runId: run.runId, artifactId: characters.artifactId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });

  it('by-run reader 只返回 world：只有 concept 时 404，创建 world 后返回 world', async () => {
    const run = await startRun();
    const concept = await approveConcept(run.runId);

    await expectAuthError(
      readWorldArtifactByRun(db, { authorId, runId: run.runId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );

    const world = await approveWorld(run.runId);
    const byRun = await readWorldArtifactByRun(db, { authorId, runId: run.runId });
    expect(byRun.artifactId).toBe(world.artifactId);
    expect(byRun.conceptArtifactId).toBe(concept.artifactId);
  });
});
