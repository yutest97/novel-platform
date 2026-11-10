/**
 * C1-B-C-D：Master / Volume / Chapter Outline 只读 GET API 测试。
 *
 * 覆盖：未登录 401 / 管理员 403、DTO 白名单与脱敏、no-store、
 * 跨作者 / 错 run / 畸形 id / 不存在候选 404、通用 decision POST 接受大纲候选。
 */

import { randomUUID } from 'node:crypto';

import { SESSION_COOKIE_NAME, createSession, readAuthConfig } from '@novel/auth';
import { getPrismaClient, type PrismaClient } from '@novel/db';
import {
  createCharactersCandidate,
  createChapterOutlineCandidate,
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
} from '@novel/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GET as getMasterOutlineRoute } from '../app/api/novel-runs/[runId]/artifacts/master-outline/route.js';
import { GET as getVolumeOutlineRoute } from '../app/api/novel-runs/[runId]/artifacts/volume-outline/route.js';
import { GET as getChapterOutlineRoute } from '../app/api/novel-runs/[runId]/artifacts/chapter-outline/route.js';
import { POST as decideArtifactRoute } from '../app/api/novel-runs/[runId]/artifacts/[artifactId]/decision/route.js';
import { POST as createRunRoute } from '../app/api/novel-runs/route.js';

const ORIGIN = 'http://127.0.0.1:3000';
const READER_KEYS = [
  'artifactId',
  'runId',
  'status',
  'currentRevision',
  'revisionNo',
  'schemaVersion',
  'content',
  'sourceAgent',
  'sourceAgentVersion',
  'decision',
];

/** 每层大纲的 direct reader view 额外公开其已批准上游依赖引用，不含任何内部字段。 */
const READER_DEPENDENCY_KEYS = {
  'master-outline': ['plotArtifactId', 'plotRevisionNo'],
  'volume-outline': ['masterOutlineArtifactId', 'masterOutlineRevisionNo'],
  'chapter-outline': ['volumeOutlineArtifactId', 'volumeOutlineRevisionNo'],
} as const;

let db: PrismaClient;
const createdRuns: string[] = [];
const createdUsers: string[] = [];

interface TestUser {
  id: string;
  token: string;
}

async function createUser(role: 'author' | 'admin'): Promise<TestUser> {
  const email = `novel-outline-api-${role}-${randomUUID()}@example.test`;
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

function runContext(runId: string) {
  return { params: Promise.resolve({ runId }) };
}

function artifactContext(runId: string, artifactId: string) {
  return { params: Promise.resolve({ runId, artifactId }) };
}

async function createRunId(token: string): Promise<string> {
  const response = await createRunRoute(
    jsonRequest(
      '/api/novel-runs',
      { requestText: '写一部科幻悬疑小说' },
      { token, origin: ORIGIN },
    ),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { runId: string };
  createdRuns.push(body.runId);
  return body.runId;
}

async function runVersion(runId: string): Promise<number> {
  const run = await db.novelRun.findUniqueOrThrow({
    where: { id: runId },
    select: { stateVersion: true },
  });
  return run.stateVersion;
}

async function decideOutline(
  authorId: string,
  runId: string,
  artifactId: string,
  revisionNo: number,
  decision: 'approved' | 'rejected',
): Promise<void> {
  await decideArtifact(db, {
    authorId,
    runId,
    artifactId,
    revisionNo,
    expectedRunVersion: await runVersion(runId),
    decision,
  });
}

/** 通过服务层创建并批准 concept → … → volume，最后留下 chapter draft。 */
async function seedOutlineChain(authorId: string, runId: string): Promise<void> {
  const concept = await createConceptCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider({ coordinatorMode: 'concept' }),
  });
  const conceptApproval = await requestConceptApproval(db, {
    authorId,
    runId,
    artifactId: concept.artifactId,
    revisionNo: concept.revisionNo,
    expectedRunVersion: await runVersion(runId),
  });
  await decideOutline(authorId, runId, concept.artifactId, conceptApproval.revisionNo, 'approved');

  const world = await createWorldCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider({ coordinatorMode: 'world' }),
  });
  const worldApproval = await requestWorldApproval(db, {
    authorId,
    runId,
    artifactId: world.artifactId,
    revisionNo: world.revisionNo,
    expectedRunVersion: await runVersion(runId),
  });
  await decideOutline(authorId, runId, world.artifactId, worldApproval.revisionNo, 'approved');

  const characters = await createCharactersCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider({ coordinatorMode: 'characters' }),
  });
  const charactersApproval = await requestCharactersApproval(db, {
    authorId,
    runId,
    artifactId: characters.artifactId,
    revisionNo: characters.revisionNo,
    expectedRunVersion: await runVersion(runId),
  });
  await decideOutline(
    authorId,
    runId,
    characters.artifactId,
    charactersApproval.revisionNo,
    'approved',
  );

  const plot = await createPlotCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider({ coordinatorMode: 'plot' }),
  });
  const plotApproval = await requestPlotApproval(db, {
    authorId,
    runId,
    artifactId: plot.artifactId,
    revisionNo: plot.revisionNo,
    expectedRunVersion: await runVersion(runId),
  });
  await decideOutline(authorId, runId, plot.artifactId, plotApproval.revisionNo, 'approved');

  const master = await createMasterOutlineCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  const masterApproval = await requestMasterOutlineApproval(db, {
    authorId,
    runId,
    artifactId: master.artifactId,
    revisionNo: master.revisionNo,
    expectedRunVersion: await runVersion(runId),
  });
  await decideOutline(authorId, runId, master.artifactId, masterApproval.revisionNo, 'approved');

  const volume = await createVolumeOutlineCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  const volumeApproval = await requestVolumeOutlineApproval(db, {
    authorId,
    runId,
    artifactId: volume.artifactId,
    revisionNo: volume.revisionNo,
    expectedRunVersion: await runVersion(runId),
  });
  await decideOutline(authorId, runId, volume.artifactId, volumeApproval.revisionNo, 'approved');

  await createChapterOutlineCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
}

beforeAll(() => {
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
      { maxWait: 10_000, timeout: 30_000 },
    );
  }
  if (createdUsers.length > 0) {
    await db.user.deleteMany({ where: { id: { in: createdUsers } } });
  }
});

describe('大纲候选 GET API', () => {
  it('未登录 401，管理员访问普通作品接口 403', async () => {
    const author = await createUser('author');
    const admin = await createUser('admin');
    const runId = await createRunId(author.token);

    const anonymous = await getMasterOutlineRoute(
      getRequest(`/api/novel-runs/${runId}/artifacts/master-outline`),
      runContext(runId),
    );
    expect(anonymous.status).toBe(401);

    const forbidden = await getVolumeOutlineRoute(
      getRequest(`/api/novel-runs/${runId}/artifacts/volume-outline`, { token: admin.token }),
      runContext(runId),
    );
    expect(forbidden.status).toBe(403);
  });

  it('三个 GET 只返回 direct reader 白名单字段并带 no-store', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await seedOutlineChain(author.id, runId);

    const cases = [
      { route: getMasterOutlineRoute, path: 'master-outline' },
      { route: getVolumeOutlineRoute, path: 'volume-outline' },
      { route: getChapterOutlineRoute, path: 'chapter-outline' },
    ] as const;

    for (const entry of cases) {
      const response = await entry.route(
        getRequest(`/api/novel-runs/${runId}/artifacts/${entry.path}`, { token: author.token }),
        runContext(runId),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('no-store');
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(
        [...READER_KEYS, ...READER_DEPENDENCY_KEYS[entry.path]].sort(),
      );
      expect(body['runId']).toBe(runId);
      const serialized = JSON.stringify(body);
      for (const forbidden of [
        'stateSummary',
        'state_summary',
        'prompt',
        'provider',
        'model',
        'lease',
        'step',
        'requestText',
        'rawResponse',
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    }
  });

  it('跨作者 / 错 run / 畸形 id / 不存在候选统一 404', async () => {
    const author = await createUser('author');
    const other = await createUser('author');
    const runId = await createRunId(author.token);
    await seedOutlineChain(author.id, runId);
    const otherRunId = await createRunId(other.token);

    const crossAuthor = await getMasterOutlineRoute(
      getRequest(`/api/novel-runs/${runId}/artifacts/master-outline`, { token: other.token }),
      runContext(runId),
    );
    expect(crossAuthor.status).toBe(404);

    const wrongRun = await getChapterOutlineRoute(
      getRequest(`/api/novel-runs/${otherRunId}/artifacts/chapter-outline`, {
        token: author.token,
      }),
      runContext(otherRunId),
    );
    expect(wrongRun.status).toBe(404);

    const malformed = await getVolumeOutlineRoute(
      getRequest('/api/novel-runs/not-a-uuid/artifacts/volume-outline', { token: author.token }),
      runContext('not-a-uuid'),
    );
    expect(malformed.status).toBe(404);

    const missing = await getVolumeOutlineRoute(
      getRequest(`/api/novel-runs/${runId}/artifacts/volume-outline`, { token: author.token }),
      runContext(randomUUID()),
    );
    expect(missing.status).toBe(404);
  });

  it('通用 decision POST 接受 chapter_outline，且请求体不接受 artifactType', async () => {
    const author = await createUser('author');
    const runId = await createRunId(author.token);
    await seedOutlineChain(author.id, runId);
    const chapter = await db.novelArtifact.findFirstOrThrow({
      where: { runId, artifactType: 'chapter_outline' },
    });
    await requestChapterOutlineApproval(db, {
      authorId: author.id,
      runId,
      artifactId: chapter.id,
      revisionNo: chapter.currentRevision,
      expectedRunVersion: await runVersion(runId),
    });

    const injectedType = await decideArtifactRoute(
      jsonRequest(
        `/api/novel-runs/${runId}/artifacts/${chapter.id}/decision`,
        {
          expectedVersion: await runVersion(runId),
          revisionNo: chapter.currentRevision,
          decision: 'approved',
          artifactType: 'concept',
        },
        { token: author.token, origin: ORIGIN },
      ),
      artifactContext(runId, chapter.id),
    );
    expect(injectedType.status).toBe(400);

    const accepted = await decideArtifactRoute(
      jsonRequest(
        `/api/novel-runs/${runId}/artifacts/${chapter.id}/decision`,
        {
          expectedVersion: await runVersion(runId),
          revisionNo: chapter.currentRevision,
          decision: 'approved',
        },
        { token: author.token, origin: ORIGIN },
      ),
      artifactContext(runId, chapter.id),
    );
    expect(accepted.status).toBe(201);
    const body = (await accepted.json()) as { status: string };
    expect(body.status).toBe('approved');

    const stored = await db.novelArtifact.findUniqueOrThrow({ where: { id: chapter.id } });
    expect(stored.status).toBe('approved');
    expect(await db.novelArtifactDecision.count({ where: { artifactId: chapter.id } })).toBe(1);
  });
});
