/**
 * C1-B-D-D-B：Work 绑定与 Story Bible 初始化 API 测试。
 *
 * 覆盖：首次 201 与重试 200 的双 dedup、binding 已存在未投影、401 / 403 /
 * Origin、runId / workId / body 形态 400、404 统一错误、409 稳定错误、投影
 * 依赖损坏保留 binding 且不返回 DTO、失败零 Story Bible 半成品、敏感字段白名单。
 *
 * 夹具使用真实服务 + 确定性 mock 造七类 approved 链；成功用例走 route handler。
 */

import { randomUUID } from 'node:crypto';

import { SESSION_COOKIE_NAME, createSession, readAuthConfig } from '@novel/auth';
import { getPrismaClient, type Prisma, type PrismaClient } from '@novel/db';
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
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { POST as bindWorkRoute } from '../app/api/novel-runs/[runId]/bind-work/route.js';

const ORIGIN = 'http://127.0.0.1:3000';

const DTO_KEYS = [
  'bindingDeduplicated',
  'bindingId',
  'nodeCount',
  'storyBibleId',
  'versionDeduplicated',
  'versionNo',
];

const FORBIDDEN_KEYS = [
  'prompt',
  'provider',
  'model',
  'rawResponse',
  'raw_response',
  'lease',
  'leaseUntil',
  'lockedBy',
  'stateSummary',
  'content',
  'requestText',
  'authorId',
  'artifactId',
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
});

afterEach(async () => {
  if (createdRuns.length === 0 && createdWorks.length === 0) {
    return;
  }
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
    { maxWait: 15_000, timeout: 30_000 },
  );
  createdRuns.length = 0;
  createdWorks.length = 0;
});

afterAll(async () => {
  await db.user.deleteMany({ where: { id: { in: createdUsers } } });
  await db.$disconnect();
});

async function createUser(role: 'author' | 'admin'): Promise<TestUser> {
  const user = await db.user.create({
    data: {
      email: `bind-work-api-${role}-${randomUUID()}@example.test`,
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
      title: `绑定初始化作品-${randomUUID()}`,
      genreRulePackage: 'xuanhuan',
    },
  });
  createdWorks.push(work.id);
  return work.id;
}

function bindRequest(
  runId: string,
  body: unknown,
  options: { token?: string; origin?: string | null } = {},
): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token !== undefined) {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${options.token}`;
  }
  if (options.origin !== null) {
    headers['origin'] = options.origin ?? ORIGIN;
  }
  return new Request(`${ORIGIN}/api/novel-runs/${runId}/bind-work`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function rawRequest(
  runId: string,
  init: { contentType?: string | null; body?: string; token?: string },
): Request {
  const headers: Record<string, string> = { origin: ORIGIN };
  if (init.contentType !== null) {
    headers['content-type'] = init.contentType ?? 'application/json';
  }
  if (init.token !== undefined) {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${init.token}`;
  }
  return new Request(`${ORIGIN}/api/novel-runs/${runId}/bind-work`, {
    method: 'POST',
    headers,
    body: init.body ?? '{}',
  });
}

function runContext(runId: string): { params: Promise<{ runId: string }> } {
  return { params: Promise.resolve({ runId }) };
}

async function expectAuthError(
  promise: Promise<Response>,
  status: number,
  code: string,
): Promise<{ error?: { code?: string } }> {
  const response = await promise;
  expect(response.status).toBe(status);
  const body = (await response.json()) as { error?: { code?: string } };
  expect(body.error?.code).toBe(code);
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
      lockedBy: 'bind-work-api-test',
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
        lockedBy: 'bind-work-api-test',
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
async function seedApprovedRun(ownerId = author.id): Promise<{ runId: string; workId: string }> {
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

/** 只建一条 completed run（无 artifact），用于缺依赖失败分支。 */
async function seedCompletedRunOnly(ownerId = author.id): Promise<string> {
  const run = await db.novelRun.create({
    data: {
      authorId: ownerId,
      status: 'completed',
      completedAt: new Date(),
      requestText: 'C1-B-D-D-B 测试：无 artifact 的 completed run。',
    },
    select: { id: true },
  });
  createdRuns.push(run.id);
  return run.id;
}

async function tamperWithDisabledTriggers(
  tables: readonly string[],
  action: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<void> {
  await db.$transaction(
    async (tx) => {
      for (const table of tables) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      await action(tx);
      for (const table of tables) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
      }
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
}

async function storyRowCounts(): Promise<{ bibles: number; versions: number; nodes: number }> {
  const [bibles, versions, nodes] = await Promise.all([
    db.storyBible.count(),
    db.storyBibleVersion.count(),
    db.storyBibleNode.count(),
  ]);
  return { bibles, versions, nodes };
}

function assertNoForbiddenKeys(value: unknown, path = 'body'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenKeys(item, `${path}[${index}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.includes(key)) {
        throw new Error(`${path}.${key} 不应出现在绑定初始化响应中`);
      }
      assertNoForbiddenKeys(child, `${path}.${key}`);
    }
  }
}

describe('POST /api/novel-runs/:runId/bind-work（C1-B-D-D-B）', () => {
  it('首次初始化 201：6 字段 DTO、双 dedup=false、no-store、不写正文', async () => {
    const chain = await seedApprovedRun();

    const response = await bindWorkRoute(
      bindRequest(chain.runId, { workId: chain.workId }, { token: author.token }),
      runContext(chain.runId),
    );

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([...DTO_KEYS].sort());
    expect(body['bindingDeduplicated']).toBe(false);
    expect(body['versionDeduplicated']).toBe(false);
    expect(body['versionNo']).toBe(1);
    expect(body['nodeCount']).toBeGreaterThan(20);

    expect(await db.novelRunWorkBinding.count({ where: { runId: chain.runId } })).toBe(1);
    expect(await storyRowCounts()).toEqual({
      bibles: 1,
      versions: 1,
      nodes: Number(body['nodeCount']),
    });

    const run = await db.novelRun.findUniqueOrThrow({
      where: { id: chain.runId },
      select: { workId: true, status: true },
    });
    expect(run).toEqual({ workId: null, status: 'completed' });
    expect(await db.chapter.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.chapterVersion.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.entity.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.workSetting.count({ where: { workId: chain.workId } })).toBe(0);
  });

  it('完全相同重试 200：bindingDeduplicated / versionDeduplicated 均为 true', async () => {
    const chain = await seedApprovedRun();
    const first = await bindWorkRoute(
      bindRequest(chain.runId, { workId: chain.workId }, { token: author.token }),
      runContext(chain.runId),
    );
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as Record<string, unknown>;
    const countsAfterFirst = await storyRowCounts();

    const retry = await bindWorkRoute(
      bindRequest(chain.runId, { workId: chain.workId }, { token: author.token }),
      runContext(chain.runId),
    );

    expect(retry.status).toBe(200);
    expect(retry.headers.get('cache-control')).toBe('no-store');
    const retryBody = (await retry.json()) as Record<string, unknown>;
    expect(retryBody).toMatchObject({
      bindingId: firstBody['bindingId'],
      bindingDeduplicated: true,
      storyBibleId: firstBody['storyBibleId'],
      versionNo: 1,
      versionDeduplicated: true,
      nodeCount: firstBody['nodeCount'],
    });
    expect(await db.novelRunWorkBinding.count({ where: { runId: chain.runId } })).toBe(1);
    expect(await storyRowCounts()).toEqual(countsAfterFirst);
  });

  it('binding 已存在但未投影：200，binding dedup=true、version dedup=false', async () => {
    const chain = await seedApprovedRun();
    const binding = await bindNovelRunToWorkCore(db, {
      authorId: author.id,
      runId: chain.runId,
      workId: chain.workId,
    });
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });

    const response = await bindWorkRoute(
      bindRequest(chain.runId, { workId: chain.workId }, { token: author.token }),
      runContext(chain.runId),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['bindingId']).toBe(binding.bindingId);
    expect(body['bindingDeduplicated']).toBe(true);
    expect(body['versionNo']).toBe(1);
    expect(body['versionDeduplicated']).toBe(false);
    expect(await storyRowCounts()).toEqual({
      bibles: 1,
      versions: 1,
      nodes: Number(body['nodeCount']),
    });
  });

  it('未登录 401', async () => {
    const chain = await seedApprovedRun();
    const response = await bindWorkRoute(
      bindRequest(chain.runId, { workId: chain.workId }),
      runContext(chain.runId),
    );
    expect(response.status).toBe(401);
    expect(await db.novelRunWorkBinding.count({ where: { runId: chain.runId } })).toBe(0);
  });

  it('管理员 403', async () => {
    const chain = await seedApprovedRun();
    const response = await bindWorkRoute(
      bindRequest(chain.runId, { workId: chain.workId }, { token: admin.token }),
      runContext(chain.runId),
    );
    expect(response.status).toBe(403);
    expect(await db.novelRunWorkBinding.count({ where: { runId: chain.runId } })).toBe(0);
  });

  it('不可信 Origin / 缺 Origin 403', async () => {
    const chain = await seedApprovedRun();
    const evil = await bindWorkRoute(
      bindRequest(
        chain.runId,
        { workId: chain.workId },
        { token: author.token, origin: 'http://evil.example' },
      ),
      runContext(chain.runId),
    );
    expect(evil.status).toBe(403);

    const missing = await bindWorkRoute(
      bindRequest(chain.runId, { workId: chain.workId }, { token: author.token, origin: null }),
      runContext(chain.runId),
    );
    expect(missing.status).toBe(403);
    expect(await db.novelRunWorkBinding.count({ where: { runId: chain.runId } })).toBe(0);
  });

  it('runId / workId 非 UUID、缺失或非字符串 400', async () => {
    const chain = await seedApprovedRun();

    await expectAuthError(
      bindWorkRoute(
        bindRequest('not-a-uuid', { workId: chain.workId }, { token: author.token }),
        runContext('not-a-uuid'),
      ),
      400,
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      bindWorkRoute(
        bindRequest(chain.runId, { workId: 'not-a-uuid' }, { token: author.token }),
        runContext(chain.runId),
      ),
      400,
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      bindWorkRoute(bindRequest(chain.runId, {}, { token: author.token }), runContext(chain.runId)),
      400,
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      bindWorkRoute(
        bindRequest(chain.runId, { workId: 123 }, { token: author.token }),
        runContext(chain.runId),
      ),
      400,
      'VALIDATION_FAILED',
    );

    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
    expect(await db.novelRunWorkBinding.count()).toBe(0);
  });

  it('未知字段 / 非对象 / 非法 JSON / 非 JSON Content-Type 400', async () => {
    const chain = await seedApprovedRun();

    await expectAuthError(
      bindWorkRoute(
        bindRequest(
          chain.runId,
          { workId: chain.workId, authorId: author.id },
          { token: author.token },
        ),
        runContext(chain.runId),
      ),
      400,
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      bindWorkRoute(
        bindRequest(chain.runId, [chain.workId], { token: author.token }),
        runContext(chain.runId),
      ),
      400,
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      bindWorkRoute(
        bindRequest(chain.runId, '{"workId":', { token: author.token }),
        runContext(chain.runId),
      ),
      400,
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      bindWorkRoute(
        rawRequest(chain.runId, {
          contentType: 'text/plain',
          body: JSON.stringify({ workId: chain.workId }),
          token: author.token,
        }),
        runContext(chain.runId),
      ),
      400,
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      bindWorkRoute(
        rawRequest(chain.runId, {
          contentType: null,
          body: JSON.stringify({ workId: chain.workId }),
          token: author.token,
        }),
        runContext(chain.runId),
      ),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('run / Work 不存在或跨作者统一 404', async () => {
    const chain = await seedApprovedRun();
    const foreignWorkId = await createWork(otherAuthor.id);
    const foreignRunId = await seedCompletedRunOnly(otherAuthor.id);
    const notFound = await expectAuthError(
      bindWorkRoute(
        bindRequest(randomUUID(), { workId: chain.workId }, { token: author.token }),
        runContext(randomUUID()),
      ),
      404,
      'NOVEL_RUN_NOT_FOUND',
    );
    expect(Object.keys(notFound).sort()).toEqual(['error']);

    await expectAuthError(
      bindWorkRoute(
        bindRequest(chain.runId, { workId: randomUUID() }, { token: author.token }),
        runContext(chain.runId),
      ),
      404,
      'WORK_NOT_FOUND',
    );
    await expectAuthError(
      bindWorkRoute(
        bindRequest(foreignRunId, { workId: chain.workId }, { token: author.token }),
        runContext(foreignRunId),
      ),
      404,
      'NOVEL_RUN_NOT_FOUND',
    );
    await expectAuthError(
      bindWorkRoute(
        bindRequest(chain.runId, { workId: foreignWorkId }, { token: author.token }),
        runContext(chain.runId),
      ),
      404,
      'WORK_NOT_FOUND',
    );

    expect(await db.novelRunWorkBinding.count()).toBe(0);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('run 未完成 / 缺 approved chapter_outline 409', async () => {
    const workId = await createWork(author.id);
    const waiting = await db.novelRun.create({
      data: {
        authorId: author.id,
        status: 'waiting_approval',
        requestText: 'C1-B-D-D-B 测试：未完成 run。',
      },
      select: { id: true },
    });
    createdRuns.push(waiting.id);

    await expectAuthError(
      bindWorkRoute(
        bindRequest(waiting.id, { workId }, { token: author.token }),
        runContext(waiting.id),
      ),
      409,
      'NOVEL_RUN_NOT_COMPLETED',
    );

    const completedWithoutOutline = await seedCompletedRunOnly();
    await expectAuthError(
      bindWorkRoute(
        bindRequest(completedWithoutOutline, { workId }, { token: author.token }),
        runContext(completedWithoutOutline),
      ),
      409,
      'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED',
    );

    expect(await db.novelRunWorkBinding.count()).toBe(0);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('改绑其它 Work / Work 已被其它 run 使用 409，不增行', async () => {
    const chainA = await seedApprovedRun();
    const chainB = await seedApprovedRun();
    const first = await bindWorkRoute(
      bindRequest(chainA.runId, { workId: chainA.workId }, { token: author.token }),
      runContext(chainA.runId),
    );
    expect(first.status).toBe(201);
    const workB = await createWork(author.id);

    await expectAuthError(
      bindWorkRoute(
        bindRequest(chainA.runId, { workId: workB }, { token: author.token }),
        runContext(chainA.runId),
      ),
      409,
      'NOVEL_RUN_ALREADY_BOUND',
    );
    await expectAuthError(
      bindWorkRoute(
        bindRequest(chainB.runId, { workId: chainA.workId }, { token: author.token }),
        runContext(chainB.runId),
      ),
      409,
      'WORK_ALREADY_BOUND',
    );

    expect(await db.novelRunWorkBinding.count({ where: { workId: chainA.workId } })).toBe(1);
    expect(await db.novelRunWorkBinding.count({ where: { workId: workB } })).toBe(0);
    expect(await storyRowCounts()).toEqual({ bibles: 1, versions: 1, nodes: await nodeCount() });
  });

  it('投影依赖非法 409：binding 保留、响应只有 error、零 Story Bible 行', async () => {
    const chain = await seedApprovedRun();
    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.updateMany({
        where: { runId: chain.runId, artifactType: 'concept' },
        data: { status: 'pending_approval' },
      });
    });

    const response = await bindWorkRoute(
      bindRequest(chain.runId, { workId: chain.workId }, { token: author.token }),
      runContext(chain.runId),
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['error']);
    expect((body['error'] as { code: string }).code).toBe('NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');
    for (const key of DTO_KEYS) {
      expect(body).not.toHaveProperty(key);
    }

    expect(await db.novelRunWorkBinding.count({ where: { runId: chain.runId } })).toBe(1);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });

    // 修复依赖后同 binding retry：binding dedup=true、投影首次成功。
    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.updateMany({
        where: { runId: chain.runId, artifactType: 'concept' },
        data: { status: 'approved' },
      });
    });
    const retry = await bindWorkRoute(
      bindRequest(chain.runId, { workId: chain.workId }, { token: author.token }),
      runContext(chain.runId),
    );
    expect(retry.status).toBe(200);
    const retryBody = (await retry.json()) as Record<string, unknown>;
    expect(retryBody['bindingDeduplicated']).toBe(true);
    expect(retryBody['versionDeduplicated']).toBe(false);
    expect(await storyRowCounts()).toEqual({
      bibles: 1,
      versions: 1,
      nodes: Number(retryBody['nodeCount']),
    });
  });

  it('所有失败路径零 Story Bible 半成品', async () => {
    const chain = await seedApprovedRun();
    const other = await createWork(otherAuthor.id);
    const waiting = await db.novelRun.create({
      data: {
        authorId: author.id,
        status: 'waiting_user',
        requestText: 'C1-B-D-D-B 测试：失败路径。',
      },
      select: { id: true },
    });
    createdRuns.push(waiting.id);

    const attempts: readonly [Request, string][] = [
      [bindRequest(chain.runId, { workId: other }, { token: author.token }), chain.runId],
      [bindRequest(waiting.id, { workId: chain.workId }, { token: author.token }), waiting.id],
      [
        bindRequest(chain.runId, { workId: chain.workId }, { token: otherAuthor.token }),
        chain.runId,
      ],
      [bindRequest(chain.runId, { workId: chain.workId }, { token: admin.token }), chain.runId],
    ];
    const outcomes: (string | number)[][] = [];
    for (const [request, runId] of attempts) {
      const response = await bindWorkRoute(request, runContext(runId));
      const body = (await response.json()) as Record<string, unknown>;
      outcomes.push([response.status, String((body['error'] as { code?: string })?.code)]);
      expect(body).toHaveProperty('error');
      for (const key of DTO_KEYS) {
        expect(body).not.toHaveProperty(key);
      }
    }
    expect(outcomes).toEqual([
      [404, 'WORK_NOT_FOUND'],
      [409, 'NOVEL_RUN_NOT_COMPLETED'],
      [404, 'NOVEL_RUN_NOT_FOUND'],
      [403, 'FORBIDDEN'],
    ]);

    expect(await db.novelRunWorkBinding.count()).toBe(0);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('响应无敏感字段：深度白名单与全键 DTO', async () => {
    const chain = await seedApprovedRun();
    const response = await bindWorkRoute(
      bindRequest(chain.runId, { workId: chain.workId }, { token: author.token }),
      runContext(chain.runId),
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;

    expect(Object.keys(body).sort()).toEqual([...DTO_KEYS].sort());
    assertNoForbiddenKeys(body);
    const serialized = JSON.stringify(body);
    for (const forbidden of FORBIDDEN_KEYS) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(serialized).not.toContain('novel_artifacts');
    expect(serialized).not.toContain('SELECT');
  });
});

async function nodeCount(): Promise<number> {
  return db.storyBibleNode.count();
}
