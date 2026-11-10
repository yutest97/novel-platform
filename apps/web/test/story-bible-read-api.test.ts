/**
 * C1-B-D-C-B：Story Bible 只读 HTTP API 测试。
 *
 * 覆盖：当前 / 历史 manifest、版本列表、当前 / 历史 nodes；DTO 白名单；
 * 401 / 403 / 统一 404；畸形 workId / versionNo / 未知 query 不产生 500；
 * no-store；响应不含 prompt / provider / model / raw response / 租约；读取零写入。
 *
 * 夹具使用真实服务 + 确定性 mock 造七类 approved 链与 v1 → v2 revision。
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
  createStoryBibleRevision,
  createVolumeOutlineCandidate,
  createWorldCandidate,
  decideArtifact,
  projectStoryBibleV1,
  readStoryBibleNodes,
  requestChapterOutlineApproval,
  requestCharactersApproval,
  requestConceptApproval,
  requestMasterOutlineApproval,
  requestPlotApproval,
  requestVolumeOutlineApproval,
  requestWorldApproval,
  startNovelRun,
  type StoryBibleNodeView,
  type StoryBibleRevisionNodeInput,
} from '@novel/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GET as getCurrentRoute } from '../app/api/works/[id]/story-bible/route.js';
import { GET as getNodesRoute } from '../app/api/works/[id]/story-bible/nodes/route.js';
import { GET as getVersionRoute } from '../app/api/works/[id]/story-bible/versions/[versionNo]/route.js';
import { GET as getVersionsRoute } from '../app/api/works/[id]/story-bible/versions/route.js';

let db: PrismaClient;

interface TestUser {
  id: string;
  token: string;
}

interface SeededBible {
  workId: string;
  storyBibleId: string;
  bindingId: string;
}

const createdUsers: string[] = [];
const createdWorks: string[] = [];
const createdRuns: string[] = [];

let author: TestUser;
let otherAuthor: TestUser;
let admin: TestUser;
let bible: SeededBible;
let workWithoutBible: string;
/** v2 中被改标题的节点 key，用于区分 v1 / v2 内容。 */
let changedNodeKey = '';

const MANIFEST_KEYS = [
  'authorId',
  'bindingId',
  'createdAt',
  'currentVersion',
  'storyBibleId',
  'updatedAt',
  'version',
  'workId',
];

const VERSION_KEYS = ['createdAt', 'sourceDigest', 'sources', 'storyBibleId', 'versionNo'];

const NODE_KEYS = [
  'body',
  'createdAt',
  'metadata',
  'nodeId',
  'nodeKey',
  'nodeType',
  'ordinal',
  'parentKey',
  'title',
];

const SOURCE_KEYS = [
  'chapter_outline',
  'characters',
  'concept',
  'master_outline',
  'plot',
  'volume_outline',
  'world',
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
  'runId',
  'content',
  'requestText',
];

async function createUser(role: 'author' | 'admin'): Promise<TestUser> {
  const email = `story-bible-api-${role}-${randomUUID()}@example.test`;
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
  const session = await createSession(db, { userId: user.id, config: readAuthConfig() });
  return { id: user.id, token: session.token };
}

async function createWork(ownerId: string): Promise<string> {
  const work = await db.work.create({
    data: {
      authorId: ownerId,
      title: `Story Bible API 作品-${randomUUID()}`,
      genreRulePackage: 'xuanhuan',
    },
  });
  createdWorks.push(work.id);
  return work.id;
}

function getRequest(path: string, token?: string): Request {
  const headers: Record<string, string> = {};
  if (token !== undefined) {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${token}`;
  }
  return new Request(`http://127.0.0.1:3000${path}`, { method: 'GET', headers });
}

function workContext(workId: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id: workId }) };
}

function versionContext(
  workId: string,
  versionNo: string,
): { params: Promise<{ id: string; versionNo: string }> } {
  return { params: Promise.resolve({ id: workId, versionNo }) };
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
      lockedBy: 'story-bible-api-test',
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
        lockedBy: 'story-bible-api-test',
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

function toRevisionNodes(nodes: readonly StoryBibleNodeView[]): StoryBibleRevisionNodeInput[] {
  return nodes.map((node) => ({
    nodeType: node.nodeType,
    nodeKey: node.nodeKey,
    parentKey: node.parentKey,
    ordinal: node.ordinal,
    title: node.title,
    body: node.body,
    metadata: node.metadata as Record<string, unknown>,
  }));
}

/** 用真实服务 + 确定性 mock 造七类 approved 链，绑定 Work 后投影 v1，再生成 v2。 */
async function seedStoryBible(ownerId: string): Promise<SeededBible> {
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

  const binding = await bindNovelRunToWorkCore(db, { authorId: ownerId, runId: run.runId, workId });
  const projected = await projectStoryBibleV1(db, {
    authorId: ownerId,
    bindingId: binding.bindingId,
  });

  const v1 = await readStoryBibleNodes(db, {
    authorId: ownerId,
    storyBibleId: projected.storyBibleId,
  });
  const v1Nodes = toRevisionNodes(v1.nodes);
  const target = v1Nodes[0];
  if (target === undefined) {
    throw new Error('mock Story Bible 节点集为空');
  }
  changedNodeKey = target.nodeKey;
  const v2Nodes = v1Nodes.map((node) =>
    node.nodeKey === target.nodeKey ? { ...node, title: `${node.title}（v2）` } : node,
  );
  const revision = await createStoryBibleRevision(db, {
    authorId: ownerId,
    storyBibleId: projected.storyBibleId,
    expectedCurrentVersion: 1,
    nodes: v2Nodes,
  });
  if (revision.versionNo !== 2) {
    throw new Error(`预期创建 v2，实际 ${revision.versionNo}`);
  }

  return {
    workId,
    storyBibleId: projected.storyBibleId,
    bindingId: binding.bindingId,
  };
}

/** 递归断言响应不含 prompt / provider / model / 原始响应 / 租约等内部字段。 */
function assertNoForbiddenKeys(value: unknown, path = 'body'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenKeys(item, `${path}[${index}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.includes(key)) {
        throw new Error(`${path}.${key} 不应出现在只读响应中`);
      }
      assertNoForbiddenKeys(child, `${path}.${key}`);
    }
  }
}

/** 只统计本测试自己的数据，避免与并行 workspace 的全局计数互相干扰。 */
async function scopedCounts() {
  const [header, versions, nodes, artifacts, runs, works] = await Promise.all([
    db.storyBible.findUniqueOrThrow({
      where: { id: bible.storyBibleId },
      select: { currentVersion: true, updatedAt: true },
    }),
    db.storyBibleVersion.count({ where: { storyBibleId: bible.storyBibleId } }),
    db.storyBibleNode.count({ where: { storyBibleId: bible.storyBibleId } }),
    db.novelArtifact.findMany({
      where: { runId: { in: createdRuns } },
      select: { id: true, status: true, currentRevision: true },
      orderBy: { id: 'asc' },
    }),
    db.novelRun.findMany({
      where: { id: { in: createdRuns } },
      select: { id: true, status: true, stateVersion: true },
      orderBy: { id: 'asc' },
    }),
    db.work.findMany({
      where: { id: { in: createdWorks } },
      select: { id: true, title: true, updatedAt: true },
      orderBy: { id: 'asc' },
    }),
  ]);
  return {
    currentVersion: header.currentVersion,
    updatedAt: header.updatedAt.toISOString(),
    versions,
    nodes,
    artifacts,
    runs,
    works,
  };
}

beforeAll(async () => {
  db = getPrismaClient();
  author = await createUser('author');
  otherAuthor = await createUser('author');
  admin = await createUser('admin');
  bible = await seedStoryBible(author.id);
  workWithoutBible = await createWork(author.id);
}, 180_000);

afterAll(async () => {
  const storyTables = [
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
  ];
  await db.$transaction(
    async (tx) => {
      for (const table of storyTables) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      await tx.storyBibleNode.deleteMany({ where: { storyBibleId: bible.storyBibleId } });
      await tx.storyBibleVersion.deleteMany({ where: { storyBibleId: bible.storyBibleId } });
      await tx.storyBible.deleteMany({ where: { id: bible.storyBibleId } });
      await tx.novelRunWorkBinding.deleteMany({ where: { workId: { in: createdWorks } } });
      await tx.novelArtifactDecision.deleteMany({
        where: { artifact: { runId: { in: createdRuns } } },
      });
      await tx.novelArtifactRevision.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelArtifact.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelAgentCall.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelRunStep.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelRun.deleteMany({ where: { id: { in: createdRuns } } });
      for (const table of storyTables) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
      }
      await tx.work.deleteMany({ where: { id: { in: createdWorks } } });
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
  await db.user.deleteMany({ where: { id: { in: createdUsers } } });
  await db.$disconnect();
});

describe('Story Bible 只读 API（C1-B-D-C-B）', () => {
  it('当前 manifest：白名单字段与数据库一致，no-store', async () => {
    const response = await getCurrentRoute(
      getRequest(`/api/works/${bible.workId}/story-bible`, author.token),
      workContext(bible.workId),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(MANIFEST_KEYS);
    expect(body['storyBibleId']).toBe(bible.storyBibleId);
    expect(body['authorId']).toBe(author.id);
    expect(body['workId']).toBe(bible.workId);
    expect(body['bindingId']).toBe(bible.bindingId);
    expect(body['currentVersion']).toBe(2);

    const header = await db.storyBible.findUniqueOrThrow({
      where: { id: bible.storyBibleId },
      select: { createdAt: true, updatedAt: true },
    });
    expect(body['createdAt']).toBe(header.createdAt.toISOString());
    expect(body['updatedAt']).toBe(header.updatedAt.toISOString());

    const version = body['version'] as Record<string, unknown>;
    expect(Object.keys(version).sort()).toEqual(VERSION_KEYS);
    expect(version['storyBibleId']).toBe(bible.storyBibleId);
    expect(version['versionNo']).toBe(2);
    const sources = version['sources'] as Record<string, unknown>;
    expect(Object.keys(sources).sort()).toEqual(SOURCE_KEYS);

    assertNoForbiddenKeys(body);
  });

  it('版本列表按 versionNo DESC 返回 [2,1]，每项只含 manifest 白名单', async () => {
    const response = await getVersionsRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/versions`, author.token),
      workContext(bible.workId),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = (await response.json()) as { versions: Record<string, unknown>[] };
    expect(Object.keys(body)).toEqual(['versions']);
    expect(body.versions.map((item) => item['versionNo'])).toEqual([2, 1]);
    for (const item of body.versions) {
      expect(Object.keys(item).sort()).toEqual(VERSION_KEYS);
      expect(item['storyBibleId']).toBe(bible.storyBibleId);
    }

    const rows = await db.storyBibleVersion.findMany({
      where: { storyBibleId: bible.storyBibleId },
      select: { versionNo: true, sourceDigest: true },
      orderBy: { versionNo: 'desc' },
    });
    expect(body.versions.map((item) => item['sourceDigest'])).toEqual(
      rows.map((row) => row.sourceDigest),
    );

    assertNoForbiddenKeys(body);
  });

  it('指定 v1 / v2 manifest 与数据库 sourceDigest 一致', async () => {
    for (const versionNo of [1, 2]) {
      const response = await getVersionRoute(
        getRequest(`/api/works/${bible.workId}/story-bible/versions/${versionNo}`, author.token),
        versionContext(bible.workId, String(versionNo)),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(VERSION_KEYS);
      expect(body['versionNo']).toBe(versionNo);

      const row = await db.storyBibleVersion.findUniqueOrThrow({
        where: { storyBibleId_versionNo: { storyBibleId: bible.storyBibleId, versionNo } },
        select: { sourceDigest: true },
      });
      expect(body['sourceDigest']).toBe(row.sourceDigest);
      assertNoForbiddenKeys(body);
    }

    const [v1, v2] = await Promise.all(
      [1, 2].map((versionNo) =>
        getVersionRoute(
          getRequest(`/api/works/${bible.workId}/story-bible/versions/${versionNo}`, author.token),
          versionContext(bible.workId, String(versionNo)),
        ).then((response) => response.json() as Promise<Record<string, unknown>>),
      ),
    );
    expect(v1?.['sourceDigest']).not.toBe(v2?.['sourceDigest']);
  });

  it('nodes 省略 versionNo 读当前 v2，节点白名单与数据库一致', async () => {
    const response = await getNodesRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/nodes`, author.token),
      workContext(bible.workId),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = (await response.json()) as {
      storyBibleId: string;
      versionNo: number;
      sourceDigest: string;
      nodes: Record<string, unknown>[];
    };
    expect(Object.keys(body).sort()).toEqual([
      'nodes',
      'sourceDigest',
      'storyBibleId',
      'versionNo',
    ]);
    expect(body.storyBibleId).toBe(bible.storyBibleId);
    expect(body.versionNo).toBe(2);

    const rows = await db.storyBibleNode.findMany({
      where: { storyBibleId: bible.storyBibleId, versionNo: 2 },
      select: { id: true, nodeKey: true, title: true },
    });
    expect(body.nodes).toHaveLength(rows.length);
    for (const node of body.nodes) {
      expect(Object.keys(node).sort()).toEqual(NODE_KEYS);
    }
    const changed = body.nodes.find((node) => node['nodeKey'] === changedNodeKey);
    expect(String(changed?.['title'])).toContain('（v2）');

    assertNoForbiddenKeys(body);
  });

  it('nodes?versionNo=1 读历史 v1，与 v2 不串内容', async () => {
    const response = await getNodesRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/nodes?versionNo=1`, author.token),
      workContext(bible.workId),
    );
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      versionNo: number;
      nodes: Record<string, unknown>[];
    };
    expect(body.versionNo).toBe(1);
    const changed = body.nodes.find((node) => node['nodeKey'] === changedNodeKey);
    expect(String(changed?.['title'])).not.toContain('（v2）');

    const v2Response = await getNodesRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/nodes?versionNo=2`, author.token),
      workContext(bible.workId),
    );
    const v2 = (await v2Response.json()) as { nodes: Record<string, unknown>[] };
    const changedV2 = v2.nodes.find((node) => node['nodeKey'] === changedNodeKey);
    expect(String(changedV2?.['title'])).toContain('（v2）');
    expect(changed?.['nodeId']).not.toBe(changedV2?.['nodeId']);
  });

  it('畸形 workId / versionNo / 未知 query 返回 400 或 404，不产生 500', async () => {
    const cases: Array<{ response: Promise<Response>; status: number; code: string }> = [
      {
        response: getCurrentRoute(
          getRequest('/api/works/not-a-uuid/story-bible', author.token),
          workContext('not-a-uuid'),
        ),
        status: 404,
        code: 'NOVEL_STORY_BIBLE_NOT_FOUND',
      },
      {
        response: getNodesRoute(
          getRequest(`/api/works/${bible.workId}/story-bible/nodes?versionNo=abc`, author.token),
          workContext(bible.workId),
        ),
        status: 400,
        code: 'VALIDATION_FAILED',
      },
      {
        response: getNodesRoute(
          getRequest(`/api/works/${bible.workId}/story-bible/nodes?versionNo=0`, author.token),
          workContext(bible.workId),
        ),
        status: 400,
        code: 'VALIDATION_FAILED',
      },
      {
        response: getNodesRoute(
          getRequest(`/api/works/${bible.workId}/story-bible/nodes?versionNo=-1`, author.token),
          workContext(bible.workId),
        ),
        status: 400,
        code: 'VALIDATION_FAILED',
      },
      {
        response: getNodesRoute(
          getRequest(`/api/works/${bible.workId}/story-bible/nodes?versionNo=1.5`, author.token),
          workContext(bible.workId),
        ),
        status: 400,
        code: 'VALIDATION_FAILED',
      },
      {
        response: getNodesRoute(
          getRequest(`/api/works/${bible.workId}/story-bible/nodes?foo=1`, author.token),
          workContext(bible.workId),
        ),
        status: 400,
        code: 'VALIDATION_FAILED',
      },
      {
        response: getVersionRoute(
          getRequest(`/api/works/${bible.workId}/story-bible/versions/abc`, author.token),
          versionContext(bible.workId, 'abc'),
        ),
        status: 400,
        code: 'VALIDATION_FAILED',
      },
      {
        response: getVersionRoute(
          getRequest(`/api/works/${bible.workId}/story-bible/versions/0`, author.token),
          versionContext(bible.workId, '0'),
        ),
        status: 400,
        code: 'VALIDATION_FAILED',
      },
      {
        response: getVersionRoute(
          getRequest(`/api/works/${bible.workId}/story-bible/versions/3`, author.token),
          versionContext(bible.workId, '3'),
        ),
        status: 404,
        code: 'NOVEL_STORY_BIBLE_NOT_FOUND',
      },
      {
        response: getNodesRoute(
          getRequest(`/api/works/${bible.workId}/story-bible/nodes?versionNo=3`, author.token),
          workContext(bible.workId),
        ),
        status: 404,
        code: 'NOVEL_STORY_BIBLE_NOT_FOUND',
      },
    ];

    for (const item of cases) {
      const response = await item.response;
      expect(response.status).toBe(item.status);
      const body = (await response.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe(item.code);
    }
  });

  it('未登录 401、管理员 403', async () => {
    const anonymous = await getCurrentRoute(
      getRequest(`/api/works/${bible.workId}/story-bible`),
      workContext(bible.workId),
    );
    expect(anonymous.status).toBe(401);

    const adminResponse = await getCurrentRoute(
      getRequest(`/api/works/${bible.workId}/story-bible`, admin.token),
      workContext(bible.workId),
    );
    expect(adminResponse.status).toBe(403);

    const adminNodes = await getNodesRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/nodes`, admin.token),
      workContext(bible.workId),
    );
    expect(adminNodes.status).toBe(403);
  });

  it('跨作者 / 不存在 Work / Work 无 Story Bible 统一 404 且错误体一致', async () => {
    const missingWorkId = randomUUID();
    const crossAuthor = await getCurrentRoute(
      getRequest(`/api/works/${bible.workId}/story-bible`, otherAuthor.token),
      workContext(bible.workId),
    );
    const missingWork = await getCurrentRoute(
      getRequest(`/api/works/${missingWorkId}/story-bible`, author.token),
      workContext(missingWorkId),
    );
    const noBible = await getCurrentRoute(
      getRequest(`/api/works/${workWithoutBible}/story-bible`, author.token),
      workContext(workWithoutBible),
    );

    expect(crossAuthor.status).toBe(404);
    expect(missingWork.status).toBe(404);
    expect(noBible.status).toBe(404);
    const [crossBody, missingBody, noBibleBody] = await Promise.all([
      crossAuthor.json(),
      missingWork.json(),
      noBible.json(),
    ]);
    expect(crossBody).toEqual(missingBody);
    expect(noBibleBody).toEqual(missingBody);

    const crossVersions = await getVersionsRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/versions`, otherAuthor.token),
      workContext(bible.workId),
    );
    const crossHistory = await getVersionRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/versions/1`, otherAuthor.token),
      versionContext(bible.workId, '1'),
    );
    const crossNodes = await getNodesRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/nodes`, otherAuthor.token),
      workContext(bible.workId),
    );
    expect([crossVersions.status, crossHistory.status, crossNodes.status]).toEqual([404, 404, 404]);
  });

  it('所有读取都不改变 header / version / node / artifact / run', async () => {
    const before = await scopedCounts();

    await getCurrentRoute(
      getRequest(`/api/works/${bible.workId}/story-bible`, author.token),
      workContext(bible.workId),
    );
    await getVersionsRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/versions`, author.token),
      workContext(bible.workId),
    );
    for (const versionNo of [1, 2]) {
      await getVersionRoute(
        getRequest(`/api/works/${bible.workId}/story-bible/versions/${versionNo}`, author.token),
        versionContext(bible.workId, String(versionNo)),
      );
    }
    await getNodesRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/nodes`, author.token),
      workContext(bible.workId),
    );
    await getNodesRoute(
      getRequest(`/api/works/${bible.workId}/story-bible/nodes?versionNo=1`, author.token),
      workContext(bible.workId),
    );

    expect(await scopedCounts()).toEqual(before);
  });
});
