/**
 * C1-B-B2-A：Characters 候选数据域与服务层真实 PostgreSQL 集成测试。
 *
 * 覆盖：
 * - characters artifact type / schema CHECK 与「characters revision 必须有 approved world 依赖」；
 * - 依赖必须是 world，且必须是同一 run / author 的 approved 当前 revision；
 * - 无 world / draft / rejected / pending_approval world 一律拒绝生成；
 * - world 依赖的 concept 不再是 approved 当前 revision 时拒绝生成；
 * - 只读 approved world 的当前 revision，draft / rejected 内容不进入模型输入；
 * - revision 1、同内容幂等、rejected → revision 2、approved 后禁止生成；
 * - 申请确认 / 作者决定与 run 状态迁移、同决定幂等、跨作者 404；
 * - 旧 Worker 晚返回不写 characters / step / run state；
 * - `call_kind='tool'` 脱敏调用遥测（成功 / 失败）；
 * - 不创建 Work / 正式 Entity。
 */

import { randomUUID } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AgentOutputInvalidError } from '../src/agent.js';
import {
  NOVEL_ARTIFACT_TYPE_CHARACTERS,
  NOVEL_ARTIFACT_TYPE_WORLD,
  NOVEL_CHARACTERS_AGENT,
  NOVEL_CHARACTERS_MOCK_OUTPUT,
  NOVEL_CHARACTERS_SCHEMA_VERSION,
  NOVEL_CONCEPT_MOCK_OUTPUT,
  NOVEL_WORLD_MOCK_OUTPUT,
  createCharactersCandidate,
  createConceptCandidate,
  createNovelCharactersMockProvider,
  createNovelConceptMockProvider,
  createNovelWorldMockProvider,
  createWorldCandidate,
  decideCharactersArtifact,
  decideConceptArtifact,
  decideWorldArtifact,
  readCharactersArtifact,
  readCharactersArtifactByRun,
  requestCharactersApproval,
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

function worldVariantProvider(overview: string): ModelProvider {
  return new MockProvider({
    json: { ...NOVEL_WORLD_MOCK_OUTPUT, overview },
    model: 'mock-world',
  });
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

function charactersVariantProvider(name: string, latencyMs = 0): ModelProvider {
  const json = JSON.parse(JSON.stringify(NOVEL_CHARACTERS_MOCK_OUTPUT));
  json.characters[0].name = name;
  return new MockProvider({ json, model: 'mock-characters', latencyMs });
}

function slowCharactersProvider(name: string, delayMs: number): ModelProvider {
  const base = charactersVariantProvider(name);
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

async function createCharacters(
  runId: string,
  provider: ModelProvider = createNovelCharactersMockProvider(),
) {
  return createCharactersCandidate(db, { authorId, runId, provider });
}

async function charactersArtifactRow(runId: string) {
  return db.novelArtifact.findUnique({
    where: { runId_artifactType: { runId, artifactType: NOVEL_ARTIFACT_TYPE_CHARACTERS } },
    select: { id: true, status: true, currentRevision: true },
  });
}

async function worldArtifactRow(runId: string) {
  return db.novelArtifact.findUnique({
    where: { runId_artifactType: { runId, artifactType: NOVEL_ARTIFACT_TYPE_WORLD } },
    select: { id: true, status: true, currentRevision: true },
  });
}

async function charactersRevisionRows(artifactId: string) {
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
 * 构造一个「已 approved 但依赖的 concept 仍是 draft」的 world。
 *
 * 正常路径下 revision guard 不允许这种数据；这里只在测试里临时禁用触发器，
 * 用于证明服务层仍会二次校验间接依赖，而不是盲信 world.status。
 */
async function fabricateWorldWithDraftConcept(runId: string) {
  const concept = await createConceptCandidate(db, {
    authorId,
    runId,
    provider: createNovelConceptMockProvider(),
  });
  const worldId = randomUUID();
  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" DISABLE TRIGGER USER');
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifact_revisions" DISABLE TRIGGER USER');
      await tx.novelArtifact.create({
        data: {
          id: worldId,
          runId,
          authorId,
          workId: null,
          artifactType: NOVEL_ARTIFACT_TYPE_WORLD,
          status: 'approved',
          currentRevision: 1,
        },
      });
      await tx.novelArtifactRevision.create({
        data: {
          artifactId: worldId,
          runId,
          authorId,
          revisionNo: 1,
          schemaVersion: 'world@1.0.0',
          content: { ...NOVEL_WORLD_MOCK_OUTPUT },
          sourceAgent: 'novel.world',
          sourceAgentVersion: '1.0.0',
          sourceStepId: null,
          dependsOnArtifactId: concept.artifactId,
          dependsOnRevisionNo: 1,
        },
      });
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifact_revisions" ENABLE TRIGGER USER');
      await tx.$executeRawUnsafe('ALTER TABLE "novel_artifacts" ENABLE TRIGGER USER');
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
  return { concept, worldId };
}

// ---------------------------------------------------------------------------
// 1. 数据库约束
// ---------------------------------------------------------------------------

describe('characters artifact 数据约束', () => {
  it('artifact_type / schema_version 的 CHECK 定义包含 characters', async () => {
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
    expect(definitions.get('novel_artifacts_type_check')).toContain("'characters'");
    expect(definitions.get('novel_artifact_revisions_schema_version_check')).toContain(
      'characters@1.0.0',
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

  it('characters revision 必须记录 approved world 依赖', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);

    await expect(
      db.$transaction(async (tx) => {
        const artifactId = randomUUID();
        await tx.novelArtifact.create({
          data: {
            id: artifactId,
            runId: run.runId,
            authorId,
            workId: null,
            artifactType: NOVEL_ARTIFACT_TYPE_CHARACTERS,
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
            schemaVersion: NOVEL_CHARACTERS_SCHEMA_VERSION,
            content: { ...NOVEL_CHARACTERS_MOCK_OUTPUT },
            sourceAgent: NOVEL_CHARACTERS_AGENT.name,
            sourceAgentVersion: NOVEL_CHARACTERS_AGENT.promptVersion,
            sourceStepId: null,
          },
        });
      }),
    ).rejects.toThrow();
    expect(await charactersArtifactRow(run.runId)).toBeNull();
  });

  it('characters revision 只能依赖 world，不能直接依赖 concept', async () => {
    const run = await startRun();
    const concept = await approveConcept(run.runId);
    await approveWorld(run.runId);

    await expect(
      db.$transaction(async (tx) => {
        const artifactId = randomUUID();
        await tx.novelArtifact.create({
          data: {
            id: artifactId,
            runId: run.runId,
            authorId,
            workId: null,
            artifactType: NOVEL_ARTIFACT_TYPE_CHARACTERS,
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
            schemaVersion: NOVEL_CHARACTERS_SCHEMA_VERSION,
            content: { ...NOVEL_CHARACTERS_MOCK_OUTPUT },
            sourceAgent: NOVEL_CHARACTERS_AGENT.name,
            sourceAgentVersion: NOVEL_CHARACTERS_AGENT.promptVersion,
            sourceStepId: null,
            dependsOnArtifactId: concept.artifactId,
            dependsOnRevisionNo: 1,
          },
        });
      }),
    ).rejects.toThrow();
    expect(await charactersArtifactRow(run.runId)).toBeNull();
  });

  it('characters artifact 不接受 concept@1.0.0 / world@1.0.0，事务整体回滚', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const characters = await createCharacters(run.runId);

    for (const schemaVersion of ['concept@1.0.0', 'world@1.0.0']) {
      let caught: unknown = null;
      try {
        await db.$transaction(async (tx) => {
          await tx.novelArtifactRevision.create({
            data: {
              artifactId: characters.artifactId,
              runId: run.runId,
              authorId,
              revisionNo: 2,
              schemaVersion,
              content: { ...NOVEL_CHARACTERS_MOCK_OUTPUT },
              sourceAgent: NOVEL_CHARACTERS_AGENT.name,
              sourceAgentVersion: NOVEL_CHARACTERS_AGENT.promptVersion,
              sourceStepId: null,
              dependsOnArtifactId: characters.worldArtifactId,
              dependsOnRevisionNo: characters.worldRevisionNo,
            },
          });
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).not.toBeNull();
      // Prisma 把 PostgreSQL 的 restrict_violation 统一映射为 P2003，
      // 原始守卫消息在 meta.driverAdapterError 中。
      expect(JSON.stringify((caught as { meta?: unknown }).meta)).toContain(
        '必须使用 characters@1.0.0',
      );
    }
    expect(await charactersRevisionRows(characters.artifactId)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 2. 依赖门禁
// ---------------------------------------------------------------------------

describe('Characters 依赖门禁', () => {
  it('没有 world 时拒绝生成 characters', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await expectAuthError(createCharacters(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
    expect(await charactersArtifactRow(run.runId)).toBeNull();
  });

  it('draft / rejected world 不能进入 characters 生成，pending world 由 run 状态拦住', async () => {
    const run = await startRun();
    await approveConcept(run.runId);

    // draft
    const draftWorld = await createWorldCandidate(db, {
      authorId,
      runId: run.runId,
      provider: createNovelWorldMockProvider(),
    });
    await expectAuthError(createCharacters(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');

    // pending_approval：run 已进入 waiting_approval，生成被状态门禁拦住。
    let version = await currentRunVersion(run.runId);
    await requestWorldApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: draftWorld.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await expectAuthError(createCharacters(run.runId), 'NOVEL_RUN_INVALID_STATE');

    // rejected：run 回到 queued，但 world 不是 approved。
    version = await currentRunVersion(run.runId);
    await decideWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: draftWorld.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
      decision: 'rejected',
    });
    await expectAuthError(createCharacters(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
    expect(await charactersArtifactRow(run.runId)).toBeNull();
  });

  it('world 依赖的 concept 不是 approved 当前 revision 时拒绝生成', async () => {
    const run = await startRun();
    await fabricateWorldWithDraftConcept(run.runId);
    expect((await worldArtifactRow(run.runId))?.status).toBe('approved');

    await expectAuthError(createCharacters(run.runId), 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
    expect(await charactersArtifactRow(run.runId)).toBeNull();
  });

  it('只读取 approved world 的当前 revision，draft / rejected 内容不进入模型输入', async () => {
    const run = await startRun();
    await approveConcept(run.runId, conceptVariantProvider('CONCEPT-APPROVED-MARKER'));

    // revision 1：rejected
    const rejectedWorld = await createWorldCandidate(db, {
      authorId,
      runId: run.runId,
      provider: worldVariantProvider('REJECTED-WORLD-MARKER-LEMON'),
    });
    let version = await currentRunVersion(run.runId);
    await requestWorldApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: rejectedWorld.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: rejectedWorld.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });

    // revision 2：approved
    const approvedWorld = await createWorldCandidate(db, {
      authorId,
      runId: run.runId,
      provider: worldVariantProvider('APPROVED-WORLD-MARKER-VIOLET'),
    });
    version = await currentRunVersion(run.runId);
    await requestWorldApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: approvedWorld.artifactId,
      revisionNo: approvedWorld.revisionNo,
      expectedRunVersion: version,
    });
    await decideWorldArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: approvedWorld.artifactId,
      revisionNo: approvedWorld.revisionNo,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });

    let captured: ModelJsonInput | null = null;
    const base = createNovelCharactersMockProvider();
    const capturing: ModelProvider = {
      name: 'capture',
      defaultModel: base.defaultModel,
      generateJson: async (input: ModelJsonInput): Promise<ModelJsonResult> => {
        captured = input;
        return base.generateJson(input);
      },
      generateText: (input: ModelTextInput): Promise<ModelTextResult> => base.generateText(input),
    };
    const characters = await createCharacters(run.runId, capturing);
    expect(characters.revisionNo).toBe(1);
    expect(characters.worldArtifactId).toBe(approvedWorld.artifactId);
    expect(characters.worldRevisionNo).toBe(approvedWorld.revisionNo);

    const serialized = JSON.stringify(captured);
    expect(serialized).toContain('APPROVED-WORLD-MARKER-VIOLET');
    expect(serialized).toContain('CONCEPT-APPROVED-MARKER');
    expect(serialized).not.toContain('REJECTED-WORLD-MARKER-LEMON');
  });
});

// ---------------------------------------------------------------------------
// 3. revision / 幂等 / 终态
// ---------------------------------------------------------------------------

describe('Characters revision 与幂等', () => {
  it('生成 characters revision 1 并记录 approved world 依赖', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const world = await approveWorld(run.runId);
    const result = await createCharacters(run.runId);

    expect(result.revisionNo).toBe(1);
    expect(result.worldArtifactId).toBe(world.artifactId);
    expect(result.worldRevisionNo).toBe(world.revisionNo);
    expect(result.deduplicated).toBe(false);

    const rows = await charactersRevisionRows(result.artifactId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      revisionNo: 1,
      schemaVersion: NOVEL_CHARACTERS_SCHEMA_VERSION,
      dependsOnArtifactId: world.artifactId,
      dependsOnRevisionNo: world.revisionNo,
    });
    expect((await charactersArtifactRow(run.runId))?.status).toBe('draft');
  });

  it('同内容幂等，不新增 revision', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const first = await createCharacters(run.runId);
    const second = await createCharacters(run.runId);
    expect(second.deduplicated).toBe(true);
    expect(second.currentRevision).toBe(1);
    expect(await charactersRevisionRows(first.artifactId)).toHaveLength(1);
  });

  it('rejected 后可以生成 revision 2，旧决定保留', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const first = await createCharacters(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestCharactersApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });

    const second = await createCharacters(run.runId, charactersVariantProvider('拒绝后的新主角名'));
    expect(second.currentRevision).toBe(2);
    expect((await charactersArtifactRow(run.runId))?.status).toBe('draft');
    const decisions = await db.novelArtifactDecision.findMany({
      where: { artifactId: first.artifactId },
      select: { revisionNo: true },
    });
    expect(decisions.map((row) => row.revisionNo)).toEqual([1]);
  });

  it('approved 后禁止继续生成', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const first = await createCharacters(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestCharactersApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });

    await expectAuthError(
      createCharacters(run.runId, charactersVariantProvider('批准后的新主角名')),
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
    );
    expect(await charactersRevisionRows(first.artifactId)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 4. 决策 / 跨作者
// ---------------------------------------------------------------------------

describe('Characters 决策与作者隔离', () => {
  it('同决定幂等，不同决定冲突', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const characters = await createCharacters(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestCharactersApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    const first = await decideCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    expect(first.deduplicated).toBe(false);
    const again = await decideCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });
    expect(again.deduplicated).toBe(true);

    await expectAuthError(
      decideCharactersArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: characters.artifactId,
        revisionNo: 1,
        expectedRunVersion: version + 1,
        decision: 'rejected',
      }),
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
    );
  });

  it('申请确认后 run 进入 waiting_approval，批准后回到 queued', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const characters = await createCharacters(run.runId);

    const version = await currentRunVersion(run.runId);
    await requestCharactersApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    expect(
      await db.novelRun.findUnique({ where: { id: run.runId }, select: { status: true } }),
    ).toMatchObject({ status: 'waiting_approval' });

    await expectAuthError(
      createCharacters(run.runId, charactersVariantProvider('等待确认时的新主角名')),
      'NOVEL_RUN_INVALID_STATE',
    );

    await decideCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });
    expect(
      await db.novelRun.findUnique({ where: { id: run.runId }, select: { status: true } }),
    ).toMatchObject({ status: 'queued' });
  });

  it('跨作者读取 / 决策统一 404', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const characters = await createCharacters(run.runId);

    await expectAuthError(
      readCharactersArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: characters.artifactId,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      readCharactersArtifactByRun(db, { authorId: otherAuthorId, runId: run.runId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      requestCharactersApproval(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: characters.artifactId,
        revisionNo: 1,
        expectedRunVersion: await currentRunVersion(run.runId),
      }),
      'NOVEL_RUN_NOT_FOUND',
    );
    await expectAuthError(
      decideCharactersArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: characters.artifactId,
        revisionNo: 1,
        expectedRunVersion: await currentRunVersion(run.runId),
        decision: 'approved',
      }),
      'NOVEL_RUN_NOT_FOUND',
    );
  });

  it('读取 characters 候选暴露内容、world 依赖与 decision，不暴露 prompt / 租约', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const world = await approveWorld(run.runId);
    const characters = await createCharacters(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestCharactersApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });

    const view = await readCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
    });
    expect(view.status).toBe('approved');
    expect(view.content.characters).toEqual(NOVEL_CHARACTERS_MOCK_OUTPUT.characters);
    expect(view.worldArtifactId).toBe(world.artifactId);
    expect(view.worldRevisionNo).toBe(world.revisionNo);
    expect(view.decision?.value).toBe('approved');
    expect(JSON.stringify(view)).not.toContain('prompt');
    expect(JSON.stringify(view)).not.toContain('lease');

    const byRun = await readCharactersArtifactByRun(db, { authorId, runId: run.runId });
    expect(byRun.artifactId).toBe(characters.artifactId);
  });
});

// ---------------------------------------------------------------------------
// 4b. typed reader 类型隔离（C1-B-B2-A-REV-01）
// ---------------------------------------------------------------------------

describe('Characters typed reader 类型隔离', () => {
  it('同一 run 的 World id 传给 readCharactersArtifact → 404', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    const world = await approveWorld(run.runId);
    await createCharacters(run.runId);

    await expectAuthError(
      readCharactersArtifact(db, { authorId, runId: run.runId, artifactId: world.artifactId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });

  it('同一 run 的 Concept id 传给 readCharactersArtifact → 404', async () => {
    const run = await startRun();
    const concept = await approveConcept(run.runId);
    await approveWorld(run.runId);
    await createCharacters(run.runId);

    await expectAuthError(
      readCharactersArtifact(db, { authorId, runId: run.runId, artifactId: concept.artifactId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });

  it('随机 id / 跨 run / 跨作者继续统一 404', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const characters = await createCharacters(run.runId);

    const otherRun = await startRun();
    await approveConcept(otherRun.runId);
    await approveWorld(otherRun.runId);
    const otherCharacters = await createCharacters(otherRun.runId);

    await expectAuthError(
      readCharactersArtifact(db, { authorId, runId: run.runId, artifactId: randomUUID() }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      readCharactersArtifact(db, {
        authorId,
        runId: run.runId,
        artifactId: otherCharacters.artifactId,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
    await expectAuthError(
      readCharactersArtifact(db, {
        authorId: otherAuthorId,
        runId: run.runId,
        artifactId: characters.artifactId,
      }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );
  });

  it('正确类型返回 characters schema / content；无 characters 时 by-run 404', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);

    await expectAuthError(
      readCharactersArtifactByRun(db, { authorId, runId: run.runId }),
      'NOVEL_ARTIFACT_NOT_FOUND',
    );

    const characters = await createCharacters(run.runId);
    const view = await readCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
    });
    expect(view.schemaVersion).toBe(NOVEL_CHARACTERS_SCHEMA_VERSION);
    expect(view.content.characters).toEqual(NOVEL_CHARACTERS_MOCK_OUTPUT.characters);
  });
});

// ---------------------------------------------------------------------------
// 5. 旧 Worker fence / 遥测 / 不写正式实体
// ---------------------------------------------------------------------------

describe('Characters 旧 Worker 与遥测', () => {
  it('旧 Worker 晚返回不写 characters / step / run state', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const first = await createCharacters(run.runId);

    const slow = createCharactersCandidate(db, {
      authorId,
      runId: run.runId,
      provider: slowCharactersProvider('LATE-WORKER-NAME', 400),
    });
    await new Promise((resolve) => setTimeout(resolve, 80));

    const version = await currentRunVersion(run.runId);
    await requestCharactersApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: first.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'rejected',
    });

    await expectAuthError(slow, 'NOVEL_ARTIFACT_VERSION_CONFLICT');

    const artifact = await charactersArtifactRow(run.runId);
    expect(artifact?.status).toBe('rejected');
    expect(artifact?.currentRevision).toBe(1);
    expect(await charactersRevisionRows(first.artifactId)).toHaveLength(1);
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
      where: { runId: run.runId, agentName: NOVEL_CHARACTERS_AGENT.name },
      orderBy: { createdAt: 'asc' },
    });
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.callKind === 'tool')).toBe(true);
    expect(calls.every((call) => call.success)).toBe(true);
    expect(JSON.stringify(calls)).not.toContain('LATE-WORKER-NAME');
  });

  it('成功调用写 call_kind=tool 脱敏遥测，不含 prompt / 原始输出', async () => {
    const run = await startRun(authorId, '作者原文标记-SECRET-ORCHID');
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const characters = await createCharacters(run.runId);

    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: NOVEL_CHARACTERS_AGENT.name },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      callKind: 'tool',
      agentName: 'novel.characters',
      agentVersion: NOVEL_CHARACTERS_AGENT.promptVersion,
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

    const view = await readCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
    });
    expect(JSON.stringify(view)).not.toContain('SECRET-ORCHID');
  });

  it('非法输出写失败遥测并保留 Provider 已返回的安全元数据', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const json = JSON.parse(JSON.stringify(NOVEL_CHARACTERS_MOCK_OUTPUT));
    json.characters[0].identity = '<script>bad</script>';
    const bad = new MockProvider({ json, model: 'mock-characters' });
    await expect(createCharacters(run.runId, bad)).rejects.toBeInstanceOf(AgentOutputInvalidError);

    const calls = await db.novelAgentCall.findMany({
      where: { runId: run.runId, agentName: NOVEL_CHARACTERS_AGENT.name },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.success).toBe(false);
    expect(calls[0]?.errorCode).toBe('AGENT_OUTPUT_INVALID');
    expect(calls[0]?.model).toBe('mock-characters');
    expect(calls[0]?.promptTokens).toBeGreaterThan(0);
    expect(await charactersArtifactRow(run.runId)).toBeNull();
  });

  it('不创建 Work，也不写回正式 Entity', async () => {
    const run = await startRun();
    await approveConcept(run.runId);
    await approveWorld(run.runId);
    const beforeWorks = await db.work.count({ where: { authorId } });
    const beforeEntities = await db.entity.count({ where: { work: { authorId } } });

    const characters = await createCharacters(run.runId);
    const version = await currentRunVersion(run.runId);
    await requestCharactersApproval(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
      revisionNo: 1,
      expectedRunVersion: version,
    });
    await decideCharactersArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: characters.artifactId,
      revisionNo: 1,
      expectedRunVersion: version + 1,
      decision: 'approved',
    });

    expect(await db.work.count({ where: { authorId } })).toBe(beforeWorks);
    expect(await db.entity.count({ where: { work: { authorId } } })).toBe(beforeEntities);
    expect(
      await db.novelRun.findUnique({ where: { id: run.runId }, select: { workId: true } }),
    ).toMatchObject({ workId: null });
    expect((await worldArtifactRow(run.runId))?.status).toBe('approved');
  });
});
