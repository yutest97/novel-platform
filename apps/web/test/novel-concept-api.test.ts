/**
 * C1-B-A2：Concept 候选 GET / 作者决策 POST API 测试。
 *
 * 覆盖：鉴权 / 管理员 403 / 跨作者 404 / Origin / 请求体白名单、
 * DTO 字段白名单与脱敏、201/200/409、no-store、决策与 run queued 同事务、
 * 并发决策只产生一个决定且不重复推进 run。
 */

import { randomUUID } from 'node:crypto';

import { SESSION_COOKIE_NAME, createSession, readAuthConfig } from '@novel/auth';
import { getPrismaClient, type PrismaClient } from '@novel/db';
import { NovelCoordinatorWorker, createNovelMockProvider } from '@novel/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GET as getConceptRoute } from '../app/api/novel-runs/[runId]/artifacts/concept/route.js';
import { POST as decideConceptRoute } from '../app/api/novel-runs/[runId]/artifacts/[artifactId]/decision/route.js';
import { POST as createRunRoute } from '../app/api/novel-runs/route.js';

const ORIGIN = 'http://127.0.0.1:3000';
const TEST_WORKER_ID = `novel-concept-api-${randomUUID()}`;

let db: PrismaClient;

interface TestUser {
  id: string;
  token: string;
}

const createdRuns: string[] = [];
const createdUsers: string[] = [];

async function createUser(role: 'author' | 'admin'): Promise<TestUser> {
  const email = `novel-concept-api-${role}-${randomUUID()}@example.test`;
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

async function toWaitingApproval(runId: string): Promise<void> {
  const worker = new NovelCoordinatorWorker(db, {
    provider: createNovelMockProvider({ coordinatorMode: 'concept' }),
    workerId: TEST_WORKER_ID,
    leaseMs: 5_000,
    heartbeatIntervalMs: 1_000,
    sweepIntervalMs: 1,
    modelCallTimeoutMs: 2_000,
  });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const row = await db.novelRun.findUniqueOrThrow({
      where: { id: runId },
      select: { status: true },
    });
    if (row.status === 'waiting_approval') {
      return;
    }
    const outcome = await worker.runOnce();
    // Worker 可能先消费其它测试遗留的 queued run（例如已批准后 finish → completed），
    // 这里只要求本轮不失败，真正的目标 run 状态由循环条件判断。
    expect(outcome).not.toBe('failed');
  }
  throw new Error('run 未进入 waiting_approval');
}

async function conceptOf(runId: string, token: string) {
  const response = await getConceptRoute(
    getRequest(`/api/novel-runs/${runId}/artifacts/concept`, { token }),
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
    decision: { value: string; decidedAt: string } | null;
  };
}

async function runVersion(runId: string): Promise<number> {
  const row = await db.novelRun.findUniqueOrThrow({
    where: { id: runId },
    select: { stateVersion: true },
  });
  return row.stateVersion;
}

async function decide(
  runId: string,
  artifactId: string,
  body: unknown,
  options: { token?: string; origin?: string } = {},
): Promise<Response> {
  return decideConceptRoute(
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

describe('GET /api/novel-runs/:runId/artifacts/concept', () => {
  it('只返回允许字段，decision 初始为 null，并带 no-store', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toWaitingApproval(runId);

    const response = await getConceptRoute(
      getRequest(`/api/novel-runs/${runId}/artifacts/concept`, { token: author.token }),
      runContext(runId),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'artifactId',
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
    expect(body['sourceAgent']).toBe('novel.concept');
    expect(body['decision']).toBeNull();
    // 不泄露调度摘要、prompt、租约、step 决策。
    for (const forbidden of [
      'stateSummary',
      'prompt',
      'lockedBy',
      'leaseUntil',
      'decisionSummary',
    ]) {
      expect(body[forbidden]).toBeUndefined();
    }
  });

  it('未登录 401、管理员 403、跨作者 404、畸形 id 404', async () => {
    const author = await createUser('author');
    const other = await createUser('author');
    const admin = await createUser('admin');
    const runId = await createRunId(author.token);
    await toWaitingApproval(runId);

    expect(
      (
        await getConceptRoute(
          getRequest(`/api/novel-runs/${runId}/artifacts/concept`),
          runContext(runId),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await getConceptRoute(
          getRequest(`/api/novel-runs/${runId}/artifacts/concept`, { token: admin.token }),
          runContext(runId),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await getConceptRoute(
          getRequest(`/api/novel-runs/${runId}/artifacts/concept`, { token: other.token }),
          runContext(runId),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await getConceptRoute(
          getRequest('/api/novel-runs/not-a-uuid/artifacts/concept', { token: author.token }),
          runContext('not-a-uuid'),
        )
      ).status,
    ).toBe(404);
  });
});

describe('POST /api/novel-runs/:runId/artifacts/:artifactId/decision', () => {
  it('批准 201：decision 与 run queued 同事务，重复同决定 200 幂等', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toWaitingApproval(runId);
    const concept = await conceptOf(runId, author.token);
    const version = await runVersion(runId);

    const response = await decide(
      runId,
      concept.artifactId,
      {
        expectedVersion: version,
        revisionNo: 1,
        decision: 'approved',
      },
      { token: author.token },
    );
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as {
      artifactId: string;
      runId: string;
      revisionNo: number;
      decision: string;
      status: string;
      decidedAt: string;
      runVersion: number;
      deduplicated: boolean;
    };

    const row = await db.novelRun.findUniqueOrThrow({
      where: { id: runId },
      select: { status: true, stateVersion: true },
    });
    expect(row.status).toBe('queued');
    expect(row.stateVersion).toBe(version + 1);

    const after = await conceptOf(runId, author.token);
    expect(after.status).toBe('approved');
    expect(after.decision?.value).toBe('approved');

    const again = await decide(
      runId,
      concept.artifactId,
      {
        expectedVersion: version + 1,
        revisionNo: 1,
        decision: 'approved',
      },
      { token: author.token },
    );
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as typeof body;
    expect(againBody.deduplicated).toBe(true);
    expect(againBody).toMatchObject({
      artifactId: body.artifactId,
      runId: body.runId,
      revisionNo: body.revisionNo,
      decision: body.decision,
      status: body.status,
      decidedAt: body.decidedAt,
      runVersion: body.runVersion,
    });
    expect(await runVersion(runId)).toBe(version + 1);
  });

  it('不同决定 409；旧 version / 旧 revision 409', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toWaitingApproval(runId);
    const concept = await conceptOf(runId, author.token);
    const version = await runVersion(runId);

    expect(
      (
        await decide(
          runId,
          concept.artifactId,
          {
            expectedVersion: version,
            revisionNo: 1,
            decision: 'rejected',
          },
          { token: author.token },
        )
      ).status,
    ).toBe(201);

    const conflict = await decide(
      runId,
      concept.artifactId,
      {
        expectedVersion: version + 1,
        revisionNo: 1,
        decision: 'approved',
      },
      { token: author.token },
    );
    expect(conflict.status).toBe(409);
    expect((await conflict.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'NOVEL_ARTIFACT_ALREADY_DECIDED' },
    });

    const staleVersion = await decide(
      runId,
      concept.artifactId,
      {
        expectedVersion: version,
        revisionNo: 1,
        decision: 'approved',
      },
      { token: author.token },
    );
    expect(staleVersion.status).toBe(409);

    const staleRevision = await decide(
      runId,
      concept.artifactId,
      {
        expectedVersion: version + 1,
        revisionNo: 2,
        decision: 'approved',
      },
      { token: author.token },
    );
    expect(staleRevision.status).toBe(409);
  });

  it('未登录 401、管理员 403、跨作者 404、错误 Origin 403、未知字段 400', async () => {
    const author = await createUser('author');
    const other = await createUser('author');
    const admin = await createUser('admin');
    const runId = await createRunId(author.token);
    await toWaitingApproval(runId);
    const concept = await conceptOf(runId, author.token);
    const version = await runVersion(runId);
    const body = { expectedVersion: version, revisionNo: 1, decision: 'approved' };

    expect((await decide(runId, concept.artifactId, body)).status).toBe(401);
    expect((await decide(runId, concept.artifactId, body, { token: admin.token })).status).toBe(
      403,
    );
    expect((await decide(runId, concept.artifactId, body, { token: other.token })).status).toBe(
      404,
    );
    expect(
      (await decide(runId, concept.artifactId, body, { origin: 'http://evil.test' })).status,
    ).toBe(403);

    const unknown = await decide(
      runId,
      concept.artifactId,
      { ...body, note: '额外字段' },
      { token: author.token },
    );
    expect(unknown.status).toBe(400);
    expect((await unknown.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'VALIDATION_FAILED' },
    });

    // 校验失败的请求不得推进 run。
    expect(await runVersion(runId)).toBe(version);
  });

  it('并发同决定：只产生一个 decision，run 只推进一次', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await toWaitingApproval(runId);
    const concept = await conceptOf(runId, author.token);
    const version = await runVersion(runId);
    const body = { expectedVersion: version, revisionNo: 1, decision: 'approved' };

    const [first, second] = await Promise.all([
      decide(runId, concept.artifactId, body, { token: author.token }),
      decide(runId, concept.artifactId, body, { token: author.token }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 201]);

    const row = await db.novelRun.findUniqueOrThrow({
      where: { id: runId },
      select: { status: true, stateVersion: true },
    });
    expect(row.status).toBe('queued');
    expect(row.stateVersion).toBe(version + 1);
    expect(
      await db.novelArtifactDecision.count({ where: { artifactId: concept.artifactId } }),
    ).toBe(1);
    expect((await conceptOf(runId, author.token)).decision?.value).toBe('approved');
  });
});
