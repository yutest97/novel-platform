/**
 * C1-B-B3-B：Plot 候选 GET / 通用 artifact decision API 测试。
 *
 * 覆盖：白名单与脱敏、no-store、characters 依赖、401/403/404、201/200/409/400、
 * decision 与 run queued 同事务、并发同决定只推进一次、拒绝后重新生成。
 */

import { randomUUID } from 'node:crypto';

import { SESSION_COOKIE_NAME, createSession, readAuthConfig } from '@novel/auth';
import { getPrismaClient, type PrismaClient } from '@novel/db';
import { NovelCoordinatorWorker, createNovelMockProvider } from '@novel/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { POST as decideArtifactRoute } from '../app/api/novel-runs/[runId]/artifacts/[artifactId]/decision/route.js';
import { GET as getPlotRoute } from '../app/api/novel-runs/[runId]/artifacts/plot/route.js';
import { POST as createRunRoute } from '../app/api/novel-runs/route.js';

const ORIGIN = 'http://127.0.0.1:3000';
const TEST_WORKER_ID = `novel-plot-api-${randomUUID()}`;

let db: PrismaClient;

interface TestUser {
  id: string;
  token: string;
}

const createdRuns: string[] = [];
const createdUsers: string[] = [];

async function createUser(role: 'author' | 'admin'): Promise<TestUser> {
  const email = `novel-plot-api-${role}-${randomUUID()}@example.test`;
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

function plotModeWorker(): NovelCoordinatorWorker {
  return new NovelCoordinatorWorker(db, {
    provider: createNovelMockProvider({ coordinatorMode: 'plot' }),
    workerId: TEST_WORKER_ID,
    leaseMs: 5_000,
    heartbeatIntervalMs: 1_000,
    sweepIntervalMs: 1,
    modelCallTimeoutMs: 2_000,
  });
}

async function artifactOf(
  runId: string,
  artifactType: 'concept' | 'world' | 'characters' | 'plot',
) {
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

async function pumpUntil(
  worker: NovelCoordinatorWorker,
  predicate: () => Promise<boolean>,
  label: string,
): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    expect(await worker.runOnce()).not.toBe('failed');
  }
  throw new Error(`run 未进入 ${label}`);
}

/** 用通用 decision 路由一路批准 Concept / World / Characters，驱动到 Plot pending_approval。 */
async function toPlotPending(runId: string, token: string): Promise<{ charactersId: string }> {
  const worker = plotModeWorker();

  for (const type of ['concept', 'world', 'characters'] as const) {
    await pumpUntil(
      worker,
      async () => (await artifactOf(runId, type))?.status === 'pending_approval',
      `${type} pending_approval`,
    );
    const artifact = await artifactOf(runId, type);
    expect(artifact?.status).toBe('pending_approval');
    expect(
      (
        await decide(
          runId,
          artifact!.id,
          { expectedVersion: await runVersion(runId), revisionNo: 1, decision: 'approved' },
          { token },
        )
      ).status,
    ).toBe(201);
  }
  const characters = await artifactOf(runId, 'characters');
  expect(characters?.status).toBe('approved');

  await pumpUntil(
    worker,
    async () => (await artifactOf(runId, 'plot'))?.status === 'pending_approval',
    'plot pending_approval',
  );
  expect((await artifactOf(runId, 'plot'))?.status).toBe('pending_approval');
  return { charactersId: characters!.id };
}

async function plotOf(runId: string, token: string) {
  const response = await getPlotRoute(
    getRequest(`/api/novel-runs/${runId}/artifacts/plot`, { token }),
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
    charactersArtifactId: string;
    charactersRevisionNo: number;
    decision: { value: string; decidedAt: string } | null;
  };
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

describe('GET /api/novel-runs/:runId/artifacts/plot', () => {
  it('只返回白名单字段、no-store，并带 approved characters 依赖', { timeout: 20_000 }, async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    const { charactersId } = await toPlotPending(runId, author.token);

    const response = await getPlotRoute(
      getRequest(`/api/novel-runs/${runId}/artifacts/plot`, { token: author.token }),
      runContext(runId),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'artifactId',
      'charactersArtifactId',
      'charactersRevisionNo',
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
    expect(body['schemaVersion']).toBe('plot@1.0.0');
    expect(body['sourceAgent']).toBe('novel.plot');
    expect(body['charactersArtifactId']).toBe(charactersId);
    expect(body['charactersRevisionNo']).toBe(1);
    expect(body['decision']).toBeNull();

    const content = body['content'] as {
      premise?: unknown;
      turningPoints?: unknown;
      subplots?: unknown;
      foreshadowing?: unknown;
    };
    expect(typeof content.premise).toBe('string');
    expect(Array.isArray(content.turningPoints)).toBe(true);
    expect(Array.isArray(content.subplots)).toBe(true);
    expect(Array.isArray(content.foreshadowing)).toBe(true);
    expect(content).not.toHaveProperty('chapters');
    expect(content).not.toHaveProperty('outline');

    for (const forbidden of [
      'stateSummary',
      'prompt',
      'provider',
      'model',
      'lockedBy',
      'leaseUntil',
      'decisionSummary',
      'stepDecision',
      'conceptArtifactId',
      'characters',
    ]) {
      expect(body[forbidden]).toBeUndefined();
    }
  });

  it(
    '未登录 401、管理员 403、跨作者 404、畸形 id 404、无候选 404',
    { timeout: 20_000 },
    async () => {
      const author = await createUser('author');
      const other = await createUser('author');
      const admin = await createUser('admin');
      const runId = await createRunId(author.token);
      await toPlotPending(runId, author.token);

      expect(
        (
          await getPlotRoute(
            getRequest(`/api/novel-runs/${runId}/artifacts/plot`),
            runContext(runId),
          )
        ).status,
      ).toBe(401);
      expect(
        (
          await getPlotRoute(
            getRequest(`/api/novel-runs/${runId}/artifacts/plot`, { token: admin.token }),
            runContext(runId),
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await getPlotRoute(
            getRequest(`/api/novel-runs/${runId}/artifacts/plot`, { token: other.token }),
            runContext(runId),
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await getPlotRoute(
            getRequest('/api/novel-runs/not-a-uuid/artifacts/plot', { token: author.token }),
            runContext('not-a-uuid'),
          )
        ).status,
      ).toBe(404);

      // 只有 Concept 的 run → 没有 Plot 候选。
      const conceptOnly = await createRunId(author.token);
      await pumpUntil(
        plotModeWorker(),
        async () => (await artifactOf(conceptOnly, 'concept'))?.status === 'pending_approval',
        'concept pending_approval',
      );
      const missing = await getPlotRoute(
        getRequest(`/api/novel-runs/${conceptOnly}/artifacts/plot`, { token: author.token }),
        runContext(conceptOnly),
      );
      expect(missing.status).toBe(404);
      expect((await missing.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' },
      });
    },
  );
});

describe('POST 通用 decision 路由到 plot', () => {
  it(
    '批准 Plot 201：候选与 run queued 同事务，重复同决定 200 幂等',
    { timeout: 20_000 },
    async () => {
      const author = await createUser('author');
      const runId = await createRunId(author.token);
      await toPlotPending(runId, author.token);
      const plot = await plotOf(runId, author.token);
      const version = await runVersion(runId);

      const response = await decide(
        runId,
        plot.artifactId,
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
        artifactId: plot.artifactId,
        status: 'approved',
        decision: 'approved',
        deduplicated: false,
        runVersion: version + 1,
      });

      const row = await runStatus(runId);
      expect(row.status).toBe('queued');
      expect(row.stateVersion).toBe(version + 1);
      // 前序候选状态不受 Plot 决定影响。
      expect((await artifactOf(runId, 'concept'))?.status).toBe('approved');
      expect((await artifactOf(runId, 'world'))?.status).toBe('approved');
      expect((await artifactOf(runId, 'characters'))?.status).toBe('approved');

      const again = await decide(
        runId,
        plot.artifactId,
        { expectedVersion: version + 1, revisionNo: 1, decision: 'approved' },
        { token: author.token },
      );
      expect(again.status).toBe(200);
      expect(((await again.json()) as { deduplicated: boolean }).deduplicated).toBe(true);
      expect(await runVersion(runId)).toBe(version + 1);
      expect((await plotOf(runId, author.token)).decision?.value).toBe('approved');
    },
  );

  it('拒绝 Plot 201 后下一次 Worker 只重做 Plot revision 2', { timeout: 20_000 }, async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toPlotPending(runId, author.token);
    const plot = await plotOf(runId, author.token);
    const version = await runVersion(runId);

    const rejected = await decide(
      runId,
      plot.artifactId,
      { expectedVersion: version, revisionNo: 1, decision: 'rejected' },
      { token: author.token },
    );
    expect(rejected.status).toBe(201);
    expect((await runStatus(runId)).status).toBe('queued');

    await pumpUntil(
      plotModeWorker(),
      async () => (await artifactOf(runId, 'plot'))?.currentRevision === 2,
      'plot revision 2',
    );
    const after = await plotOf(runId, author.token);
    expect(after.status).toBe('draft');
    expect(after.revisionNo).toBe(2);
    expect((await artifactOf(runId, 'characters'))?.status).toBe('approved');
  });

  it(
    '不同决定 409、旧 revision 409、旧 expectedVersion 409、伪造型 400、未知字段 400',
    { timeout: 20_000 },
    async () => {
      const author = await createUser('author');
      const runId = await createRunId(author.token);
      await toPlotPending(runId, author.token);
      const plot = await plotOf(runId, author.token);
      const version = await runVersion(runId);

      expect(
        (
          await decide(
            runId,
            plot.artifactId,
            { expectedVersion: version, revisionNo: 1, decision: 'rejected' },
            { token: author.token },
          )
        ).status,
      ).toBe(201);

      const conflict = await decide(
        runId,
        plot.artifactId,
        { expectedVersion: version + 1, revisionNo: 1, decision: 'approved' },
        { token: author.token },
      );
      expect(conflict.status).toBe(409);
      expect((await conflict.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'NOVEL_ARTIFACT_ALREADY_DECIDED' },
      });

      expect(
        (
          await decide(
            runId,
            plot.artifactId,
            { expectedVersion: version + 1, revisionNo: 2, decision: 'rejected' },
            { token: author.token },
          )
        ).status,
      ).toBe(409);

      expect(
        (
          await decide(
            runId,
            plot.artifactId,
            { expectedVersion: version, revisionNo: 1, decision: 'approved' },
            { token: author.token },
          )
        ).status,
      ).toBe(409);

      expect(
        (
          await decide(
            runId,
            plot.artifactId,
            {
              expectedVersion: version + 1,
              revisionNo: 1,
              decision: 'approved',
              artifactType: 'plot',
            },
            { token: author.token },
          )
        ).status,
      ).toBe(400);

      expect(
        (
          await decide(
            runId,
            plot.artifactId,
            { expectedVersion: version + 1, revisionNo: 1, decision: 'rejected', note: '额外字段' },
            { token: author.token },
          )
        ).status,
      ).toBe(400);

      expect(
        (
          await decide(
            runId,
            plot.artifactId,
            { expectedVersion: version + 1, revisionNo: 1 },
            { token: author.token },
          )
        ).status,
      ).toBe(400);
    },
  );

  it(
    '未登录 401、管理员 403、跨作者 404、跨 run 404、错误 Origin 403',
    { timeout: 20_000 },
    async () => {
      const author = await createUser('author');
      const other = await createUser('author');
      const admin = await createUser('admin');
      const runId = await createRunId(author.token);
      await toPlotPending(runId, author.token);
      const plot = await plotOf(runId, author.token);
      const version = await runVersion(runId);
      const body = { expectedVersion: version, revisionNo: 1, decision: 'approved' };

      expect((await decide(runId, plot.artifactId, body)).status).toBe(401);
      expect((await decide(runId, plot.artifactId, body, { token: admin.token })).status).toBe(403);
      expect((await decide(runId, plot.artifactId, body, { token: other.token })).status).toBe(404);
      expect(
        (await decide(runId, plot.artifactId, body, { origin: 'http://evil.test' })).status,
      ).toBe(403);

      const otherRun = await createRunId(author.token);
      expect((await decide(otherRun, plot.artifactId, body, { token: author.token })).status).toBe(
        404,
      );
      expect((await decide(runId, randomUUID(), body, { token: author.token })).status).toBe(404);
      expect(await runVersion(runId)).toBe(version);
    },
  );

  it('并发同决定：只产生一个 decision，run 只推进一次', { timeout: 20_000 }, async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toPlotPending(runId, author.token);
    const plot = await plotOf(runId, author.token);
    const version = await runVersion(runId);
    const body = { expectedVersion: version, revisionNo: 1, decision: 'approved' };

    const [first, second] = await Promise.all([
      decide(runId, plot.artifactId, body, { token: author.token }),
      decide(runId, plot.artifactId, body, { token: author.token }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 201]);

    const row = await runStatus(runId);
    expect(row.status).toBe('queued');
    expect(row.stateVersion).toBe(version + 1);
    expect(await db.novelArtifactDecision.count({ where: { artifactId: plot.artifactId } })).toBe(
      1,
    );
  });
});
