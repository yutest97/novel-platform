/**
 * C1-B-D-D-D-A：绑定状态只读 API 测试。
 *
 * 覆盖：200 恰好 6 字段且与库一致、敏感字段不出现、401 / 403、随机 / 畸形 /
 * 跨作者 / 无 binding 统一 404、读取零写入（binding / artifact / run / Story
 * Bible / audit 计数与状态不变）、`Cache-Control: no-store`。
 *
 * 夹具用真实服务造七类 approved 链、completed run、Work 与 binding；
 * 不放宽数据库约束。
 */

import { randomUUID } from 'node:crypto';

import { SESSION_COOKIE_NAME, createSession, readAuthConfig } from '@novel/auth';
import { getPrismaClient, type PrismaClient } from '@novel/db';
import {
  bindNovelRunToWorkCore,
  createChapterOutlineCandidate,
  createCharactersCandidate,
  createConceptCandidate,
  createMasterOutlineCandidate,
  createNovelMockProvider,
  createPlotCandidate,
  createVolumeOutlineCandidate,
  createWorldCandidate,
  decideArtifact,
  requestChapterOutlineApproval,
  requestCharactersApproval,
  requestConceptApproval,
  requestMasterOutlineApproval,
  requestPlotApproval,
  requestVolumeOutlineApproval,
  requestWorldApproval,
  startNovelRun,
} from '@novel/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GET as readBindingRoute } from '../app/api/novel-runs/[runId]/binding/route.js';

const ORIGIN = 'http://127.0.0.1:3000';

const DTO_KEYS = [
  'bindingId',
  'boundAt',
  'chapterOutlineArtifactId',
  'chapterOutlineRevisionNo',
  'runId',
  'workId',
];

const FORBIDDEN_KEYS = [
  'authorId',
  'deduplicated',
  'prompt',
  'provider',
  'model',
  'rawResponse',
  'lease',
  'leaseUntil',
  'lockedBy',
  'stateSummary',
  'content',
  'requestText',
  'artifactId',
  'revisionNo',
  'nodeCount',
];

let db: PrismaClient;

interface TestUser {
  id: string;
  token: string;
}

const createdUsers: string[] = [];
const createdWorks: string[] = [];
const createdRuns: string[] = [];

let author: TestUser;
let otherAuthor: TestUser;
let admin: TestUser;

/** 当前作者的已绑定 run。 */
let bound: { runId: string; workId: string; bindingId: string };
/** 另一个作者的已绑定 run（用于跨作者 404）。 */
let otherBound: { runId: string; workId: string; bindingId: string };
/** 当前作者已批准但未绑定的 run（用于合法 run 无 binding 404）。 */
let unboundRunId: string;

const STORY_TABLES = [
  'story_bible_nodes',
  'story_bible_versions',
  'story_bibles',
  'novel_run_work_bindings',
  'novel_artifact_decisions',
  'novel_artifact_revisions',
  'novel_artifacts',
  'novel_agent_calls',
  'novel_run_steps',
  'novel_runs',
] as const;

beforeAll(async () => {
  db = getPrismaClient();
  author = await createUser('author');
  otherAuthor = await createUser('author');
  admin = await createUser('admin');

  const mine = await seedApprovedRun(author.id);
  const mineBinding = await bindNovelRunToWorkCore(db, {
    authorId: author.id,
    runId: mine.runId,
    workId: mine.workId,
  });
  bound = { ...mine, bindingId: mineBinding.bindingId };

  const theirs = await seedApprovedRun(otherAuthor.id);
  const theirBinding = await bindNovelRunToWorkCore(db, {
    authorId: otherAuthor.id,
    runId: theirs.runId,
    workId: theirs.workId,
  });
  otherBound = { ...theirs, bindingId: theirBinding.bindingId };

  const unbound = await seedApprovedRun(author.id);
  unboundRunId = unbound.runId;
}, 300_000);

afterAll(async () => {
  await db.$transaction(
    async (tx) => {
      for (const table of STORY_TABLES) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      const authorIds = { in: [author.id, otherAuthor.id] };
      await tx.storyBibleNode.deleteMany({
        where: { version: { storyBible: { authorId: authorIds } } },
      });
      await tx.storyBibleVersion.deleteMany({ where: { storyBible: { authorId: authorIds } } });
      await tx.storyBible.deleteMany({ where: { authorId: authorIds } });
      await tx.novelRunWorkBinding.deleteMany({ where: { authorId: authorIds } });
      await tx.novelArtifactDecision.deleteMany({
        where: { artifact: { runId: { in: createdRuns } } },
      });
      await tx.novelArtifactRevision.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelArtifact.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelAgentCall.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelRunStep.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelRun.deleteMany({ where: { id: { in: createdRuns } } });
      for (const table of STORY_TABLES) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
      }
      await tx.work.deleteMany({ where: { id: { in: createdWorks } } });
    },
    { maxWait: 15_000, timeout: 60_000 },
  );
  await db.user.deleteMany({ where: { id: { in: createdUsers } } });
  await db.$disconnect();
}, 120_000);

async function createUser(role: 'author' | 'admin'): Promise<TestUser> {
  const user = await db.user.create({
    data: {
      email: `binding-read-api-${role}-${randomUUID()}@example.test`,
      passwordHash: '$argon2id$stub',
      role,
      status: 'active',
      mustChangePassword: false,
    },
  });
  createdUsers.push(user.id);
  const session = await createSession(db, { userId: user.id, config: readAuthConfig() });
  return { id: user.id, token: session.token };
}

async function createWork(ownerId: string): Promise<string> {
  const work = await db.work.create({
    data: {
      authorId: ownerId,
      title: `绑定读取作品-${randomUUID()}`,
      genreRulePackage: 'xuanhuan',
    },
  });
  createdWorks.push(work.id);
  return work.id;
}

function readRequest(runId: string, token?: string): Request {
  const headers: Record<string, string> = {};
  if (token !== undefined) {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${token}`;
  }
  return new Request(`${ORIGIN}/api/novel-runs/${encodeURIComponent(runId)}/binding`, {
    method: 'GET',
    headers,
  });
}

function runContext(runId: string): { params: Promise<{ runId: string }> } {
  return { params: Promise.resolve({ runId }) };
}

async function expectError(
  promise: Promise<Response>,
  status: number,
  code: string,
): Promise<Record<string, unknown>> {
  const response = await promise;
  expect(response.status).toBe(status);
  const body = (await response.json()) as Record<string, unknown>;
  expect(Object.keys(body)).toEqual(['error']);
  expect((body['error'] as { code?: string }).code).toBe(code);
  return body;
}

/** 保证 run 不被同库其它测试文件的 Coordinator Worker 抢走。 */
async function holdRun(runId: string): Promise<void> {
  const run = await db.novelRun.findUniqueOrThrow({ where: { id: runId } });
  if (run.status !== 'queued') {
    return;
  }
  await db.novelRun.update({
    where: { id: runId },
    data: {
      status: 'running',
      stateVersion: run.stateVersion + 1,
      lockedBy: 'binding-read-api-test',
      leaseUntil: new Date(Date.now() + 60 * 60_000),
      heartbeatAt: new Date(),
    },
  });
}

async function markRunCompleted(runId: string): Promise<void> {
  let run = await db.novelRun.findUniqueOrThrow({ where: { id: runId } });
  if (run.status === 'completed') {
    return;
  }
  if (run.status === 'queued') {
    run = await db.novelRun.update({
      where: { id: runId },
      data: {
        status: 'running',
        stateVersion: run.stateVersion + 1,
        lockedBy: 'binding-read-api-test',
        leaseUntil: new Date(Date.now() + 60_000),
        heartbeatAt: new Date(),
      },
    });
  }
  if (run.status === 'running' || run.status === 'waiting_approval') {
    await db.novelRun.update({
      where: { id: runId },
      data: {
        status: 'completed',
        stateVersion: run.stateVersion + 1,
        completedAt: new Date(),
        lockedBy: null,
        leaseUntil: null,
        heartbeatAt: null,
      },
    });
  }
}

/** 用真实服务 + 确定性 mock 造七类 approved 链；不预先绑定。 */
async function seedApprovedRun(ownerId: string): Promise<{ runId: string; workId: string }> {
  const workId = await createWork(ownerId);
  const run = await startNovelRun(db, {
    authorId: ownerId,
    requestText: '写一部关于海边小镇的悬疑成长长篇。',
  });
  createdRuns.push(run.runId);
  await holdRun(run.runId);

  const latestRun = async () => db.novelRun.findUniqueOrThrow({ where: { id: run.runId } });

  const approveLatest = async (artifactType: string): Promise<void> => {
    const artifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId: run.runId, artifactType },
    });
    const requestInput = {
      authorId: ownerId,
      runId: run.runId,
      artifactId: artifact.id,
      revisionNo: artifact.currentRevision,
      expectedRunVersion: (await latestRun()).stateVersion,
    };
    if (artifactType === 'concept') {
      await requestConceptApproval(db, requestInput);
    } else if (artifactType === 'world') {
      await requestWorldApproval(db, requestInput);
    } else if (artifactType === 'characters') {
      await requestCharactersApproval(db, requestInput);
    } else if (artifactType === 'plot') {
      await requestPlotApproval(db, requestInput);
    } else if (artifactType === 'master_outline') {
      await requestMasterOutlineApproval(db, requestInput);
    } else if (artifactType === 'volume_outline') {
      await requestVolumeOutlineApproval(db, requestInput);
    } else {
      await requestChapterOutlineApproval(db, requestInput);
    }
    await decideArtifact(db, {
      authorId: ownerId,
      runId: run.runId,
      artifactId: artifact.id,
      expectedRunVersion: (await latestRun()).stateVersion,
      revisionNo: artifact.currentRevision,
      decision: 'approved',
    });
    await holdRun(run.runId);
  };

  await createConceptCandidate(db, {
    authorId: ownerId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'concept' }),
  });
  await approveLatest('concept');

  await createWorldCandidate(db, {
    authorId: ownerId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'world' }),
  });
  await approveLatest('world');

  await createCharactersCandidate(db, {
    authorId: ownerId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'characters' }),
  });
  await approveLatest('characters');

  await createPlotCandidate(db, {
    authorId: ownerId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'plot' }),
  });
  await approveLatest('plot');

  await createMasterOutlineCandidate(db, {
    authorId: ownerId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('master_outline');

  await createVolumeOutlineCandidate(db, {
    authorId: ownerId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('volume_outline');

  await createChapterOutlineCandidate(db, {
    authorId: ownerId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('chapter_outline');

  await markRunCompleted(run.runId);

  return { runId: run.runId, workId };
}

function assertNoForbiddenKeys(value: unknown, path = 'body'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenKeys(item, `${path}[${index}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.includes(key)) {
        throw new Error(`${path}.${key} 不应出现在绑定读取响应中`);
      }
      assertNoForbiddenKeys(child, `${path}.${key}`);
    }
  }
}

/** 读取零写入：快照 binding / artifact / run / Story Bible / audit。 */
async function stateSnapshot(runId: string): Promise<string> {
  const [binding, artifacts, revisions, decisions, run, bibles, versions, nodes, audit] =
    await Promise.all([
      db.novelRunWorkBinding.findMany({
        where: { id: { in: [bound.bindingId, otherBound.bindingId] } },
        orderBy: { id: 'asc' },
      }),
      db.novelArtifact.findMany({ where: { runId }, orderBy: { id: 'asc' } }),
      db.novelArtifactRevision.findMany({ where: { runId }, orderBy: { id: 'asc' } }),
      db.novelArtifactDecision.findMany({
        where: { artifact: { runId } },
        orderBy: { id: 'asc' },
      }),
      db.novelRun.findUniqueOrThrow({ where: { id: runId } }),
      db.storyBible.count(),
      db.storyBibleVersion.count(),
      db.storyBibleNode.count(),
      db.auditLog.count(),
    ]);
  return JSON.stringify({
    binding,
    artifacts,
    revisions,
    decisions,
    run,
    bibles,
    versions,
    nodes,
    audit,
  });
}

describe('GET /api/novel-runs/:runId/binding（C1-B-D-D-D-A）', () => {
  it('已有 binding → 200，恰好 6 字段且与库一致', async () => {
    const response = await readBindingRoute(
      readRequest(bound.runId, author.token),
      runContext(bound.runId),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([...DTO_KEYS].sort());

    const row = await db.novelRunWorkBinding.findUniqueOrThrow({ where: { runId: bound.runId } });
    expect(body['bindingId']).toBe(row.id);
    expect(body['runId']).toBe(row.runId);
    expect(body['workId']).toBe(row.workId);
    expect(body['chapterOutlineArtifactId']).toBe(row.chapterOutlineArtifactId);
    expect(body['chapterOutlineRevisionNo']).toBe(row.chapterOutlineRevisionNo);
    expect(body['boundAt']).toBe(row.boundAt.toISOString());
    expect(Number.isInteger(body['chapterOutlineRevisionNo'])).toBe(true);
    expect(Number(body['chapterOutlineRevisionNo'])).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(String(body['boundAt'])))).toBe(false);
  });

  it('响应不出现 authorId / deduplicated / prompt / provider / model / 正文', async () => {
    const response = await readBindingRoute(
      readRequest(bound.runId, author.token),
      runContext(bound.runId),
    );
    const text = await response.text();
    const body = JSON.parse(text) as Record<string, unknown>;

    assertNoForbiddenKeys(body);
    for (const key of FORBIDDEN_KEYS) {
      expect(text).not.toContain(`"${key}"`);
    }
    expect(text).not.toContain('海边小镇');
  });

  it('未登录 401', async () => {
    await expectError(
      readBindingRoute(readRequest(bound.runId), runContext(bound.runId)),
      401,
      'UNAUTHENTICATED',
    );
  });

  it('管理员 403', async () => {
    await expectError(
      readBindingRoute(readRequest(bound.runId, admin.token), runContext(bound.runId)),
      403,
      'FORBIDDEN',
    );
  });

  it('随机 runId → 404 统一错误体', async () => {
    const runId = randomUUID();
    await expectError(
      readBindingRoute(readRequest(runId, author.token), runContext(runId)),
      404,
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
  });

  it('畸形 runId → 404，不下降到 400 / 500', async () => {
    for (const runId of ['not-a-uuid', '', '123', `${bound.runId}x`]) {
      const response = await readBindingRoute(readRequest(runId, author.token), runContext(runId));
      expect(response.status).toBe(404);
      const body = (await response.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
    }
  });

  it('跨作者 run → 404', async () => {
    await expectError(
      readBindingRoute(readRequest(otherBound.runId, author.token), runContext(otherBound.runId)),
      404,
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
  });

  it('合法 run 但尚无 binding → 404', async () => {
    await expectError(
      readBindingRoute(readRequest(unboundRunId, author.token), runContext(unboundRunId)),
      404,
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
  });

  it('读取前后 binding / artifact / run/v1 / Story Bible / audit 计数与状态不变', async () => {
    const before = await stateSnapshot(bound.runId);

    for (const runId of [bound.runId, otherBound.runId, unboundRunId, randomUUID(), 'bad']) {
      const response = await readBindingRoute(readRequest(runId, author.token), runContext(runId));
      expect([200, 404]).toContain(response.status);
      await response.json();
    }

    const after = await stateSnapshot(bound.runId);
    expect(after).toBe(before);
  });

  it('成功与 404 响应都带 Cache-Control: no-store', async () => {
    const ok = await readBindingRoute(
      readRequest(bound.runId, author.token),
      runContext(bound.runId),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');

    const missing = await readBindingRoute(
      readRequest(randomUUID(), author.token),
      runContext(randomUUID()),
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('no-store');
  });
});
