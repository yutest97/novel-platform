/**
 * C1-B-B1-B1：World 候选 GET / 通用 artifact decision API 测试。
 *
 * 覆盖：字段白名单与脱敏、no-store、401/403/404/400/409、201/200、
 * decision 与 run queued 同事务、并发同决定只推进一次、
 * 通用 decision 路由按数据库类型识别 Concept / World 且 Concept 行为不回归。
 */

import { randomUUID } from 'node:crypto';

import { SESSION_COOKIE_NAME, createSession, readAuthConfig } from '@novel/auth';
import { getPrismaClient, type PrismaClient } from '@novel/db';
import { NovelCoordinatorWorker, createNovelMockProvider } from '@novel/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GET as getWorldRoute } from '../app/api/novel-runs/[runId]/artifacts/world/route.js';
import { POST as decideArtifactRoute } from '../app/api/novel-runs/[runId]/artifacts/[artifactId]/decision/route.js';
import { POST as createRunRoute } from '../app/api/novel-runs/route.js';

const ORIGIN = 'http://127.0.0.1:3000';
const TEST_WORKER_ID = `novel-world-api-${randomUUID()}`;

let db: PrismaClient;

interface TestUser {
  id: string;
  token: string;
}

const createdRuns: string[] = [];
const createdUsers: string[] = [];

async function createUser(role: 'author' | 'admin'): Promise<TestUser> {
  const email = `novel-world-api-${role}-${randomUUID()}@example.test`;
  const user = await db.user.create({
    data: {
      email,
      passwordHash: '$argon2id$stub',
      role,
      status: 'active',
      mustChangePassword: false,
    },
  });
  createdUsers.push(user.id);
  const config = readAuthConfig();
  const session = await createSession(db, { userId: user.id, config });
  return { id: user.id, token: session.token };
}

function jsonRequest(
  path: string,
  body: unknown,
  options: { token?: string; origin?: string } = {},
): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token !== undefined) {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${options.token}`;
  }
  if (options.origin !== undefined) {
    headers['origin'] = options.origin;
  }
  return new Request(`http://127.0.0.1:3000${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

function getRequest(path: string, options: { token?: string } = {}): Request {
  const headers: Record<string, string> = {};
  if (options.token !== undefined) {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${options.token}`;
  }
  return new Request(`http://127.0.0.1:3000${path}`, { method: 'GET', headers });
}

function runContext(runId: string): { params: Promise<{ runId: string }> } {
  return { params: Promise.resolve({ runId }) };
}

function artifactContext(runId: string, artifactId: string) {
  return { params: Promise.resolve({ runId, artifactId }) };
}

async function createRunId(token: string, requestText = '写一个东方玄幻故事'): Promise<string> {
  const response = await createRunRoute(
    jsonRequest('/api/novel-runs', { requestText }, { token, origin: ORIGIN }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { runId: string };
  createdRuns.push(body.runId);
  return body.runId;
}

function worldModeWorker(): NovelCoordinatorWorker {
  return new NovelCoordinatorWorker(db, {
    provider: createNovelMockProvider({ coordinatorMode: 'world' }),
    workerId: TEST_WORKER_ID,
    leaseMs: 5_000,
    heartbeatIntervalMs: 1_000,
    sweepIntervalMs: 1,
    modelCallTimeoutMs: 2_000,
  });
}

async function workspaceArtifact(runId: string, artifactType: 'concept' | 'world') {
  return db.novelArtifact.findUnique({
    where: { runId_artifactType: { runId, artifactType } },
    select: { id: true, status: true, currentRevision: true },
  });
}

async function runVersion(runId: string): Promise<number> {
  const row = await db.novelRun.findUniqueOrThrow({
    where: { id: runId },
    select: { stateVersion: true },
  });
  return row.stateVersion;
}

async function runStatus(runId: string) {
  return db.novelRun.findUniqueOrThrow({
    where: { id: runId },
    select: { status: true, stateVersion: true },
  });
}

/** 驱动到 Concept draft → pending_approval（通用审批仍走 concept）。 */
async function toConceptPending(runId: string): Promise<void> {
  const worker = worldModeWorker();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await workspaceArtifact(runId, 'concept'))?.status === 'pending_approval') {
      return;
    }
    expect(await worker.runOnce()).not.toBe('failed');
  }
  throw new Error('run 未进入 concept pending_approval');
}

/** 经通用 decision 路由批准 Concept，再驱动到 World pending_approval。 */
async function toWorldPending(runId: string, token: string): Promise<{ conceptId: string }> {
  await toConceptPending(runId);
  const concept = await workspaceArtifact(runId, 'concept');
  expect(concept).not.toBeNull();
  const version = await runVersion(runId);

  const approved = await decide(
    runId,
    concept!.id,
    { expectedVersion: version, revisionNo: 1, decision: 'approved' },
    { token },
  );
  expect(approved.status).toBe(201);

  const worker = worldModeWorker();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await workspaceArtifact(runId, 'world'))?.status === 'pending_approval') {
      return { conceptId: concept!.id };
    }
    expect(await worker.runOnce()).not.toBe('failed');
  }
  throw new Error('run 未进入 world pending_approval');
}

async function worldOf(runId: string, token: string) {
  const response = await getWorldRoute(
    getRequest(`/api/novel-runs/${runId}/artifacts/world`, { token }),
    runContext(runId),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as {
    artifactId: string;
    runId: string;
    status: string;
    currentRevision: number;
    revisionNo: number;
    schemaVersion: string;
    content: Record<string, unknown>;
    sourceAgent: string;
    sourceAgentVersion: string;
    conceptArtifactId: string;
    conceptRevisionNo: number;
    decision: { value: string; decidedAt: string } | null;
  };
}

async function decide(
  runId: string,
  artifactId: string,
  body: unknown,
  options: { token?: string; origin?: string } = {},
): Promise<Response> {
  return decideArtifactRoute(
    jsonRequest(
      `/api/novel-runs/${runId}/artifacts/${artifactId}/decision`,
      body,
      options.token === undefined
        ? { origin: options.origin ?? ORIGIN }
        : { token: options.token, origin: options.origin ?? ORIGIN },
    ),
    artifactContext(runId, artifactId),
  );
}

beforeAll(async () => {
  db = getPrismaClient();
});

afterAll(async () => {
  if (createdRuns.length > 0) {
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
  }
  await db.user.deleteMany({ where: { id: { in: createdUsers } } });
  await db.$disconnect();
});

describe('GET /api/novel-runs/:runId/artifacts/world', () => {
  it('只返回白名单字段、no-store，并带 approved concept 依赖', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    const { conceptId } = await toWorldPending(runId, author.token);

    const response = await getWorldRoute(
      getRequest(`/api/novel-runs/${runId}/artifacts/world`, { token: author.token }),
      runContext(runId),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'artifactId',
      'conceptArtifactId',
      'conceptRevisionNo',
      'content',
      'currentRevision',
      'decision',
      'revisionNo',
      'runId',
      'schemaVersion',
      'sourceAgent',
      'sourceAgentVersion',
      'status',
    ]);
    expect(body['runId']).toBe(runId);
    expect(body['status']).toBe('pending_approval');
    expect(body['currentRevision']).toBe(1);
    expect(body['revisionNo']).toBe(1);
    expect(body['sourceAgent']).toBe('novel.world');
    expect(body['conceptArtifactId']).toBe(conceptId);
    expect(body['conceptRevisionNo']).toBe(1);
    expect(body['decision']).toBeNull();

    for (const forbidden of [
      'stateSummary',
      'prompt',
      'provider',
      'model',
      'lockedBy',
      'leaseUntil',
      'decisionSummary',
      'stepDecision',
    ]) {
      expect(body[forbidden]).toBeUndefined();
    }
  });

  it('未登录 401、管理员 403、跨作者 404、畸形 id 404、无候选 404', async () => {
    const author = await createUser('author');
    const other = await createUser('author');
    const admin = await createUser('admin');
    const runId = await createRunId(author.token);
    await toWorldPending(runId, author.token);

    expect(
      (
        await getWorldRoute(
          getRequest(`/api/novel-runs/${runId}/artifacts/world`),
          runContext(runId),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await getWorldRoute(
          getRequest(`/api/novel-runs/${runId}/artifacts/world`, { token: admin.token }),
          runContext(runId),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await getWorldRoute(
          getRequest(`/api/novel-runs/${runId}/artifacts/world`, { token: other.token }),
          runContext(runId),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await getWorldRoute(
          getRequest('/api/novel-runs/not-a-uuid/artifacts/world', { token: author.token }),
          runContext('not-a-uuid'),
        )
      ).status,
    ).toBe(404);

    // 只有 Concept、没有任何 World 候选的 run → 404 NOVEL_ARTIFACT_NOT_FOUND。
    const conceptOnly = await createRunId(author.token);
    await toConceptPending(conceptOnly);
    const missing = await getWorldRoute(
      getRequest(`/api/novel-runs/${conceptOnly}/artifacts/world`, { token: author.token }),
      runContext(conceptOnly),
    );
    expect(missing.status).toBe(404);
    expect((await missing.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' },
    });
  });
});

describe('POST /api/novel-runs/:runId/artifacts/:artifactId/decision（通用路由）', () => {
  it('批准 World 201：世界状态与 run queued 同事务，重复同决定 200 幂等', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toWorldPending(runId, author.token);
    const world = await worldOf(runId, author.token);
    const version = await runVersion(runId);

    const response = await decide(
      runId,
      world.artifactId,
      { expectedVersion: version, revisionNo: 1, decision: 'approved' },
      { token: author.token },
    );
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as {
      artifactId: string;
      status: string;
      decision: string;
      deduplicated: boolean;
      runVersion: number;
    };
    expect(body).toMatchObject({
      artifactId: world.artifactId,
      status: 'approved',
      decision: 'approved',
      deduplicated: false,
      runVersion: version + 1,
    });

    const row = await runStatus(runId);
    expect(row.status).toBe('queued');
    expect(row.stateVersion).toBe(version + 1);
    expect((await worldOf(runId, author.token)).decision?.value).toBe('approved');

    const again = await decide(
      runId,
      world.artifactId,
      { expectedVersion: version + 1, revisionNo: 1, decision: 'approved' },
      { token: author.token },
    );
    expect(again.status).toBe(200);
    expect(((await again.json()) as { deduplicated: boolean }).deduplicated).toBe(true);
    expect(await runVersion(runId)).toBe(version + 1);
  });

  it('不同决定 409、旧 version / 旧 revision 409', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toWorldPending(runId, author.token);
    const world = await worldOf(runId, author.token);
    const version = await runVersion(runId);

    expect(
      (
        await decide(
          runId,
          world.artifactId,
          { expectedVersion: version, revisionNo: 1, decision: 'rejected' },
          { token: author.token },
        )
      ).status,
    ).toBe(201);

    const conflict = await decide(
      runId,
      world.artifactId,
      { expectedVersion: version + 1, revisionNo: 1, decision: 'approved' },
      { token: author.token },
    );
    expect(conflict.status).toBe(409);
    expect((await conflict.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'NOVEL_ARTIFACT_ALREADY_DECIDED' },
    });

    // 同决定重复提交保持既有幂等语义：即使 version 已推进也返回 200。
    expect(
      (
        await decide(
          runId,
          world.artifactId,
          { expectedVersion: version, revisionNo: 1, decision: 'rejected' },
          { token: author.token },
        )
      ).status,
    ).toBe(200);
    // 旧 revision（从未存在）仍然是 409。
    expect(
      (
        await decide(
          runId,
          world.artifactId,
          { expectedVersion: version + 1, revisionNo: 2, decision: 'rejected' },
          { token: author.token },
        )
      ).status,
    ).toBe(409);
  });

  it('伪造型 artifactType 被 400 拒绝，且不推进 run', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toWorldPending(runId, author.token);
    const world = await worldOf(runId, author.token);
    const version = await runVersion(runId);

    const response = await decide(
      runId,
      world.artifactId,
      { expectedVersion: version, revisionNo: 1, decision: 'approved', artifactType: 'concept' },
      { token: author.token },
    );
    expect(response.status).toBe(400);
    expect((await response.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'VALIDATION_FAILED' },
    });
    expect(await runVersion(runId)).toBe(version);
  });

  it('未登录 401、管理员 403、跨作者 404、错误 Origin 403、未知字段 400', async () => {
    const author = await createUser('author');
    const other = await createUser('author');
    const admin = await createUser('admin');
    const runId = await createRunId(author.token);
    await toWorldPending(runId, author.token);
    const world = await worldOf(runId, author.token);
    const version = await runVersion(runId);
    const body = { expectedVersion: version, revisionNo: 1, decision: 'approved' };

    expect((await decide(runId, world.artifactId, body)).status).toBe(401);
    expect((await decide(runId, world.artifactId, body, { token: admin.token })).status).toBe(403);
    expect((await decide(runId, world.artifactId, body, { token: other.token })).status).toBe(404);
    expect(
      (await decide(runId, world.artifactId, body, { origin: 'http://evil.test' })).status,
    ).toBe(403);
    expect(
      (
        await decide(
          runId,
          world.artifactId,
          { ...body, note: '额外字段' },
          { token: author.token },
        )
      ).status,
    ).toBe(400);
    expect(await runVersion(runId)).toBe(version);
  });

  it('并发同决定：只产生一个 decision，run 只推进一次', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toWorldPending(runId, author.token);
    const world = await worldOf(runId, author.token);
    const version = await runVersion(runId);
    const body = { expectedVersion: version, revisionNo: 1, decision: 'approved' };

    const [first, second] = await Promise.all([
      decide(runId, world.artifactId, body, { token: author.token }),
      decide(runId, world.artifactId, body, { token: author.token }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 201]);

    const row = await runStatus(runId);
    expect(row.status).toBe('queued');
    expect(row.stateVersion).toBe(version + 1);
    expect(await db.novelArtifactDecision.count({ where: { artifactId: world.artifactId } })).toBe(
      1,
    );
    expect((await worldOf(runId, author.token)).decision?.value).toBe('approved');
  });

  it('同一个 decision 路由仍可批准 Concept（不回归）', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toConceptPending(runId);
    const concept = await workspaceArtifact(runId, 'concept');
    const version = await runVersion(runId);

    const response = await decide(
      runId,
      concept!.id,
      { expectedVersion: version, revisionNo: 1, decision: 'approved' },
      { token: author.token },
    );
    expect(response.status).toBe(201);

    expect((await workspaceArtifact(runId, 'concept'))?.status).toBe('approved');
    expect((await runStatus(runId)).status).toBe('queued');
  });
});
