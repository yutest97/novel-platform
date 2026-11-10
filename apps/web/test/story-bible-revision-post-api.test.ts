/**
 * C1-B-D-C-C：Story Bible revision POST API 测试。
 *
 * 覆盖：201 新版本 / header 推进 / v1 不变；响应 5 字段白名单；
 * 同内容 200 dedup 零新增；stale 409 零写入；并发同 expected → 一 201 一 409；
 * 未知顶层字段、node 级非法输入、畸形 JSON / Content-Type / 超限 → 400 零写入；
 * 401 / 403 / 不可信 Origin；跨作者 / 不存在 Work / 无 Story Bible 统一 404；
 * v2 七类 sources 继承当前版本；nodes 重复 query 参数 → 400。
 *
 * 夹具使用真实服务 + 确定性 mock 造七类 approved 链、绑定 Work 并投影 v1。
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

import { GET as getNodesRoute } from '../app/api/works/[id]/story-bible/nodes/route.js';
import { POST as postRevisionRoute } from '../app/api/works/[id]/story-bible/revisions/route.js';

const ORIGIN = 'http://127.0.0.1:3000';
/** 字符上限（request.text().length）与 wire byte 上限（Content-Length）是不同指标。 */
const MAX_TEXT_CHARS = 32 * 1024 * 1024;
const MAX_WIRE_BYTES = 96 * 1024 * 1024;

let db: PrismaClient;

interface TestUser {
  id: string;
  token: string;
}

interface SeededBible {
  workId: string;
  storyBibleId: string;
  bindingId: string;
  v1Nodes: StoryBibleRevisionNodeInput[];
  v1Digest: string;
}

const createdUsers: string[] = [];
const createdWorks: string[] = [];
const createdRuns: string[] = [];

let author: TestUser;
let otherAuthor: TestUser;
let admin: TestUser;
let mainBible: SeededBible;
let staleBible: SeededBible;
let raceBible: SeededBible;
let workWithoutBible: string;

const RESPONSE_KEYS = ['deduplicated', 'nodeCount', 'sourceDigest', 'storyBibleId', 'versionNo'];

const SOURCE_COLUMNS = [
  'conceptArtifactId',
  'conceptRevisionNo',
  'worldArtifactId',
  'worldRevisionNo',
  'charactersArtifactId',
  'charactersRevisionNo',
  'plotArtifactId',
  'plotRevisionNo',
  'masterOutlineArtifactId',
  'masterOutlineRevisionNo',
  'volumeOutlineArtifactId',
  'volumeOutlineRevisionNo',
  'chapterOutlineArtifactId',
  'chapterOutlineRevisionNo',
] as const;

async function createUser(role: 'author' | 'admin'): Promise<TestUser> {
  const email = `story-bible-post-${role}-${randomUUID()}@example.test`;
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
      title: `Story Bible POST 作品-${randomUUID()}`,
      genreRulePackage: 'xuanhuan',
    },
  });
  createdWorks.push(work.id);
  return work.id;
}

function workContext(workId: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id: workId }) };
}

function postRequest(
  workId: string,
  body: unknown,
  options: { token?: string | null; origin?: string | null; contentType?: string } = {},
): Request {
  const headers: Record<string, string> = {
    'content-type': options.contentType ?? 'application/json',
  };
  const token = options.token === undefined ? author.token : options.token;
  if (token !== null) {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${token}`;
  }
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) {
    headers['origin'] = origin;
  }
  return new Request(`http://127.0.0.1:3000/api/works/${workId}/story-bible/revisions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

function postRawRequest(
  workId: string,
  rawBody: string,
  options: { token?: string; headers?: Record<string, string> } = {},
): Request {
  return new Request(`http://127.0.0.1:3000/api/works/${workId}/story-bible/revisions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      cookie: `${SESSION_COOKIE_NAME}=${options.token ?? author.token}`,
      ...options.headers,
    },
    body: rawBody,
  });
}

function getNodesRequest(workId: string, query: string, token?: string): Request {
  const headers: Record<string, string> = {};
  if (token !== undefined) {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${token}`;
  }
  return new Request(`http://127.0.0.1:3000/api/works/${workId}/story-bible/nodes${query}`, {
    method: 'GET',
    headers,
  });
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
      lockedBy: 'story-bible-post-test',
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
        lockedBy: 'story-bible-post-test',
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

/** 完整节点集只改首个节点标题，保证与 v1 digest 不同。 */
function revisedNodes(
  nodes: readonly StoryBibleRevisionNodeInput[],
  suffix: string,
): StoryBibleRevisionNodeInput[] {
  const target = nodes[0];
  if (target === undefined) {
    throw new Error('mock Story Bible 节点集为空');
  }
  return nodes.map((node) =>
    node.nodeKey === target.nodeKey ? { ...node, title: `${node.title}（${suffix}）` } : node,
  );
}

/** 用真实服务 + 确定性 mock 造七类 approved 链，绑定 Work 后投影 v1。 */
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

  return {
    workId,
    storyBibleId: projected.storyBibleId,
    bindingId: binding.bindingId,
    v1Nodes: toRevisionNodes(v1.nodes),
    v1Digest: v1.sourceDigest,
  };
}

/** 只统计本测试自己的数据，避免与并行 workspace 的全局计数互相干扰。 */
async function scopedCounts(storyBibleId: string) {
  const [header, versions, nodes] = await Promise.all([
    db.storyBible.findUniqueOrThrow({
      where: { id: storyBibleId },
      select: { currentVersion: true, updatedAt: true },
    }),
    db.storyBibleVersion.findMany({
      where: { storyBibleId },
      select: { versionNo: true, sourceDigest: true },
      orderBy: { versionNo: 'asc' },
    }),
    db.storyBibleNode.count({ where: { storyBibleId } }),
  ]);
  return {
    currentVersion: header.currentVersion,
    updatedAt: header.updatedAt.toISOString(),
    versions,
    nodes,
  };
}

async function readErrorCode(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as { error?: { code?: string } };
  return body.error?.code;
}

beforeAll(async () => {
  db = getPrismaClient();
  author = await createUser('author');
  otherAuthor = await createUser('author');
  admin = await createUser('admin');
  mainBible = await seedStoryBible(author.id);
  staleBible = await seedStoryBible(author.id);
  raceBible = await seedStoryBible(author.id);
  workWithoutBible = await createWork(author.id);
}, 300_000);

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
  const storyBibleIds = [mainBible.storyBibleId, staleBible.storyBibleId, raceBible.storyBibleId];
  await db.$transaction(
    async (tx) => {
      for (const table of storyTables) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      await tx.storyBibleNode.deleteMany({ where: { storyBibleId: { in: storyBibleIds } } });
      await tx.storyBibleVersion.deleteMany({ where: { storyBibleId: { in: storyBibleIds } } });
      await tx.storyBible.deleteMany({ where: { id: { in: storyBibleIds } } });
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

describe('Story Bible revision POST API（C1-B-D-C-C）', () => {
  it('合法完整节点集 → 201、v2、header 推进、v1 不变，响应只含 5 个字段', async () => {
    const v1Rows = await db.storyBibleNode.findMany({
      where: { storyBibleId: mainBible.storyBibleId, versionNo: 1 },
      select: {
        id: true,
        nodeKey: true,
        parentKey: true,
        ordinal: true,
        title: true,
        body: true,
        metadata: true,
      },
      orderBy: { id: 'asc' },
    });

    const response = await postRevisionRoute(
      postRequest(mainBible.workId, {
        expectedCurrentVersion: 1,
        nodes: revisedNodes(mainBible.v1Nodes, 'POST v2'),
      }),
      workContext(mainBible.workId),
    );
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(RESPONSE_KEYS);
    expect(body['storyBibleId']).toBe(mainBible.storyBibleId);
    expect(body['versionNo']).toBe(2);
    expect(body['nodeCount']).toBe(mainBible.v1Nodes.length);
    expect(body['deduplicated']).toBe(false);
    expect(typeof body['sourceDigest']).toBe('string');

    const header = await db.storyBible.findUniqueOrThrow({
      where: { id: mainBible.storyBibleId },
      select: { currentVersion: true },
    });
    expect(header.currentVersion).toBe(2);

    const v1After = await db.storyBibleNode.findMany({
      where: { storyBibleId: mainBible.storyBibleId, versionNo: 1 },
      select: {
        id: true,
        nodeKey: true,
        parentKey: true,
        ordinal: true,
        title: true,
        body: true,
        metadata: true,
      },
      orderBy: { id: 'asc' },
    });
    expect(v1After).toEqual(v1Rows);
    expect(v1Rows).toHaveLength(mainBible.v1Nodes.length);

    const v1Version = await db.storyBibleVersion.findUniqueOrThrow({
      where: {
        storyBibleId_versionNo: { storyBibleId: mainBible.storyBibleId, versionNo: 1 },
      },
      select: { sourceDigest: true },
    });
    expect(v1Version.sourceDigest).toBe(mainBible.v1Digest);

    const v2Rows = await db.storyBibleNode.count({
      where: { storyBibleId: mainBible.storyBibleId, versionNo: 2 },
    });
    expect(v2Rows).toBe(mainBible.v1Nodes.length);
  });

  it('同内容 expected=2 重试 → 200、deduplicated=true、零新增', async () => {
    const before = await scopedCounts(mainBible.storyBibleId);

    const response = await postRevisionRoute(
      postRequest(mainBible.workId, {
        expectedCurrentVersion: 2,
        nodes: revisedNodes(mainBible.v1Nodes, 'POST v2'),
      }),
      workContext(mainBible.workId),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(RESPONSE_KEYS);
    expect(body['storyBibleId']).toBe(mainBible.storyBibleId);
    expect(body['versionNo']).toBe(2);
    expect(body['deduplicated']).toBe(true);

    const after = await scopedCounts(mainBible.storyBibleId);
    expect(after).toEqual(before);
    expect(after.currentVersion).toBe(2);
    expect(after.versions.map((row) => row.versionNo)).toEqual([1, 2]);
    expect(after.nodes).toBe(mainBible.v1Nodes.length * 2);
  });

  it('v2 七类 sources 与 v1 完全一致，请求不能修改 source manifest', async () => {
    const rows = await db.storyBibleVersion.findMany({
      where: { storyBibleId: mainBible.storyBibleId },
      select: {
        versionNo: true,
        conceptArtifactId: true,
        conceptRevisionNo: true,
        worldArtifactId: true,
        worldRevisionNo: true,
        charactersArtifactId: true,
        charactersRevisionNo: true,
        plotArtifactId: true,
        plotRevisionNo: true,
        masterOutlineArtifactId: true,
        masterOutlineRevisionNo: true,
        volumeOutlineArtifactId: true,
        volumeOutlineRevisionNo: true,
        chapterOutlineArtifactId: true,
        chapterOutlineRevisionNo: true,
      },
      orderBy: { versionNo: 'asc' },
    });
    expect(rows.map((row) => row.versionNo)).toEqual([1, 2]);
    const [v1, v2] = rows;
    if (v1 === undefined || v2 === undefined) {
      throw new Error('缺少 v1 / v2');
    }
    for (const column of SOURCE_COLUMNS) {
      expect(v2[column]).toBe(v1[column]);
    }
    for (const column of SOURCE_COLUMNS) {
      expect(v2[column]).not.toBeNull();
    }
  });

  it('stale expectedCurrentVersion → 409，header / version / node 零写入', async () => {
    const before = await scopedCounts(staleBible.storyBibleId);

    const response = await postRevisionRoute(
      postRequest(staleBible.workId, {
        expectedCurrentVersion: 2,
        nodes: revisedNodes(staleBible.v1Nodes, 'stale'),
      }),
      workContext(staleBible.workId),
    );
    expect(response.status).toBe(409);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await readErrorCode(response)).toBe('NOVEL_STORY_BIBLE_CONFLICT');

    const after = await scopedCounts(staleBible.storyBibleId);
    expect(after).toEqual(before);
    expect(after.currentVersion).toBe(1);
    expect(after.versions.map((row) => row.versionNo)).toEqual([1]);
  });

  it('两请求并发同 expected → 一个 201、一个 409、仅一套 v2', async () => {
    const payload = {
      expectedCurrentVersion: 1,
      nodes: revisedNodes(raceBible.v1Nodes, 'race'),
    };
    const [first, second] = await Promise.all([
      postRevisionRoute(postRequest(raceBible.workId, payload), workContext(raceBible.workId)),
      postRevisionRoute(postRequest(raceBible.workId, payload), workContext(raceBible.workId)),
    ]);

    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const winner = first.status === 201 ? first : second;
    const winnerBody = (await winner.json()) as Record<string, unknown>;
    expect(winnerBody['versionNo']).toBe(2);
    expect(winnerBody['deduplicated']).toBe(false);

    const loser = first.status === 409 ? first : second;
    expect(await readErrorCode(loser)).toBe('NOVEL_STORY_BIBLE_CONFLICT');

    const counts = await scopedCounts(raceBible.storyBibleId);
    expect(counts.currentVersion).toBe(2);
    expect(counts.versions.map((row) => row.versionNo)).toEqual([1, 2]);
    expect(counts.nodes).toBe(raceBible.v1Nodes.length * 2);
  });

  it('未知顶层字段（authorId / storyBibleId / sources / versionNo）→ 400 零写入', async () => {
    const before = await scopedCounts(mainBible.storyBibleId);
    const base = {
      expectedCurrentVersion: 2,
      nodes: revisedNodes(mainBible.v1Nodes, 'POST v2'),
    };
    const cases: Array<Record<string, unknown>> = [
      { ...base, authorId: otherAuthor.id },
      { ...base, storyBibleId: randomUUID() },
      { ...base, sources: { concept: { artifactId: randomUUID(), revisionNo: 1 } } },
      { ...base, versionNo: 9 },
    ];

    for (const body of cases) {
      const response = await postRevisionRoute(
        postRequest(mainBible.workId, body),
        workContext(mainBible.workId),
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe('VALIDATION_FAILED');
    }

    expect(await scopedCounts(mainBible.storyBibleId)).toEqual(before);
  });

  it('node 未知字段 / 重复 key / 悬空 parent / 危险文本 → 400 零写入', async () => {
    const before = await scopedCounts(mainBible.storyBibleId);
    const nodes = revisedNodes(mainBible.v1Nodes, 'POST v2');
    const first = nodes[0];
    if (first === undefined) {
      throw new Error('mock Story Bible 节点集为空');
    }

    const cases: StoryBibleRevisionNodeInput[][] = [
      [{ ...first, nodeId: randomUUID() } as StoryBibleRevisionNodeInput, ...nodes.slice(1)],
      [first, ...nodes.slice(1), { ...first }],
      nodes.map((node) =>
        node.nodeKey === first.nodeKey ? { ...node, parentKey: 'missing-parent' } : node,
      ),
      nodes.map((node) =>
        node.nodeKey === first.nodeKey ? { ...node, title: '<script>alert(1)</script>' } : node,
      ),
    ];

    for (const caseNodes of cases) {
      const response = await postRevisionRoute(
        postRequest(mainBible.workId, { expectedCurrentVersion: 2, nodes: caseNodes }),
        workContext(mainBible.workId),
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe('VALIDATION_FAILED');
    }

    expect(await scopedCounts(mainBible.storyBibleId)).toEqual(before);
  });

  it('畸形 JSON / 非 object / 非 JSON Content-Type / 超限请求 → 400 零写入', async () => {
    const before = await scopedCounts(mainBible.storyBibleId);

    const malformed = await postRevisionRoute(
      postRawRequest(mainBible.workId, '{"expectedCurrentVersion":'),
      workContext(mainBible.workId),
    );
    expect(malformed.status).toBe(400);

    const arrayBody = await postRevisionRoute(
      postRawRequest(mainBible.workId, '[]'),
      workContext(mainBible.workId),
    );
    expect(arrayBody.status).toBe(400);

    const nonJson = await postRevisionRoute(
      postRequest(
        mainBible.workId,
        { expectedCurrentVersion: 2, nodes: mainBible.v1Nodes },
        { contentType: 'text/plain' },
      ),
      workContext(mainBible.workId),
    );
    expect(nonJson.status).toBe(400);

    const declaredTooLarge = await postRevisionRoute(
      postRawRequest(
        mainBible.workId,
        JSON.stringify({
          expectedCurrentVersion: 2,
          nodes: revisedNodes(mainBible.v1Nodes, 'POST v2'),
        }),
        { headers: { 'content-length': String(MAX_WIRE_BYTES + 1) } },
      ),
      workContext(mainBible.workId),
    );
    expect(declaredTooLarge.status).toBe(400);

    const oversized = 'x'.repeat(MAX_TEXT_CHARS + 16);
    const actualTooLarge = await postRevisionRoute(
      postRawRequest(mainBible.workId, `{"expectedCurrentVersion":2,"nodes":"${oversized}"}`),
      workContext(mainBible.workId),
    );
    expect(actualTooLarge.status).toBe(400);

    for (const response of [malformed, arrayBody, nonJson, declaredTooLarge, actualTooLarge]) {
      expect(await readErrorCode(response)).toBe('VALIDATION_FAILED');
    }
    expect(await scopedCounts(mainBible.storyBibleId)).toEqual(before);
  }, 60_000);

  it('未登录 401、管理员 403、不可信 / 缺失 Origin 403', async () => {
    const body = { expectedCurrentVersion: 2, nodes: revisedNodes(mainBible.v1Nodes, 'auth') };

    const anonymous = await postRevisionRoute(
      postRequest(mainBible.workId, body, { token: null }),
      workContext(mainBible.workId),
    );
    expect(anonymous.status).toBe(401);

    const adminResponse = await postRevisionRoute(
      postRequest(mainBible.workId, body, { token: admin.token }),
      workContext(mainBible.workId),
    );
    expect(adminResponse.status).toBe(403);

    const untrusted = await postRevisionRoute(
      postRequest(mainBible.workId, body, {
        token: author.token,
        origin: 'http://evil.example',
      }),
      workContext(mainBible.workId),
    );
    expect(untrusted.status).toBe(403);
    expect(await readErrorCode(untrusted)).toBe('INVALID_ORIGIN');

    const missingOrigin = await postRevisionRoute(
      postRequest(mainBible.workId, body, { token: author.token, origin: null }),
      workContext(mainBible.workId),
    );
    expect(missingOrigin.status).toBe(403);
    expect(await readErrorCode(missingOrigin)).toBe('INVALID_ORIGIN');
  });

  it('跨作者 / 畸形 workId / Work 不存在 / Work 无 Story Bible 统一 404', async () => {
    const missingWorkId = randomUUID();
    const validBody = { expectedCurrentVersion: 1, nodes: revisedNodes(mainBible.v1Nodes, '404') };

    const crossAuthor = await postRevisionRoute(
      postRequest(mainBible.workId, validBody, { token: otherAuthor.token }),
      workContext(mainBible.workId),
    );
    const malformedWorkId = await postRevisionRoute(
      postRequest('not-a-uuid', validBody),
      workContext('not-a-uuid'),
    );
    const missingWork = await postRevisionRoute(
      postRequest(missingWorkId, validBody),
      workContext(missingWorkId),
    );
    const noBible = await postRevisionRoute(
      postRequest(workWithoutBible, validBody),
      workContext(workWithoutBible),
    );

    expect([
      crossAuthor.status,
      malformedWorkId.status,
      missingWork.status,
      noBible.status,
    ]).toEqual([404, 404, 404, 404]);
    const [crossBody, malformedBody, missingBody, noBibleBody] = await Promise.all([
      crossAuthor.json(),
      malformedWorkId.json(),
      missingWork.json(),
      noBible.json(),
    ]);
    expect(crossBody).toEqual(missingBody);
    expect(malformedBody).toEqual(missingBody);
    expect(noBibleBody).toEqual(missingBody);
    expect((missingBody as { error?: { code?: string } }).error?.code).toBe(
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
  });

  it('nodes 重复 versionNo query → 400，不再静默取首个值', async () => {
    const duplicate = await getNodesRoute(
      getNodesRequest(mainBible.workId, '?versionNo=1&versionNo=2', author.token),
      workContext(mainBible.workId),
    );
    expect(duplicate.status).toBe(400);
    expect(await readErrorCode(duplicate)).toBe('VALIDATION_FAILED');

    const sameValue = await getNodesRoute(
      getNodesRequest(mainBible.workId, '?versionNo=2&versionNo=2', author.token),
      workContext(mainBible.workId),
    );
    expect(sameValue.status).toBe(400);
    expect(await readErrorCode(sameValue)).toBe('VALIDATION_FAILED');

    const single = await getNodesRoute(
      getNodesRequest(mainBible.workId, '?versionNo=1', author.token),
      workContext(mainBible.workId),
    );
    expect(single.status).toBe(200);
  });

  it('620 × 18k 中文：字符数未超 32M、wire bytes 超 32MiB 但未超 96MiB → 201 且新版本可读', async () => {
    const nodes = Array.from({ length: 620 }, (_, index) => ({
      nodeType: 'location',
      nodeKey: `cjk-node-${index + 1}`,
      parentKey: null,
      ordinal: index + 1,
      title: `节点 ${index + 1}`,
      body: '海'.repeat(18_000),
      metadata: {},
    }));
    const rawBody = JSON.stringify({ expectedCurrentVersion: 2, nodes });
    const wireBytes = Buffer.byteLength(rawBody, 'utf8');

    // 先证明单位分离：字符不超限，但 UTF-8 字节数超过旧的 32MB 预检。
    expect(rawBody.length).toBeLessThan(MAX_TEXT_CHARS);
    expect(wireBytes).toBeGreaterThan(32 * 1024 * 1024);
    expect(wireBytes).toBeLessThanOrEqual(MAX_WIRE_BYTES);

    const response = await postRevisionRoute(
      postRawRequest(mainBible.workId, rawBody, {
        headers: { 'content-length': String(wireBytes) },
      }),
      workContext(mainBible.workId),
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['versionNo']).toBe(3);
    expect(body['nodeCount']).toBe(620);
    expect(body['deduplicated']).toBe(false);

    const version = await readStoryBibleNodes(db, {
      authorId: author.id,
      storyBibleId: mainBible.storyBibleId,
      versionNo: 3,
    });
    expect(version.nodes).toHaveLength(620);
    expect(version.nodes[0]?.body.length).toBe(18_000);

    const header = await db.storyBible.findUniqueOrThrow({
      where: { id: mainBible.storyBibleId },
      select: { currentVersion: true },
    });
    expect(header.currentVersion).toBe(3);
  }, 180_000);

  it('Content-Length = 96MiB + 1 → 400，合法 body 也不会进入事务', async () => {
    const before = await scopedCounts(staleBible.storyBibleId);
    const response = await postRevisionRoute(
      postRawRequest(
        staleBible.workId,
        JSON.stringify({
          expectedCurrentVersion: 1,
          nodes: revisedNodes(staleBible.v1Nodes, 'wire-limit'),
        }),
        { headers: { 'content-length': String(MAX_WIRE_BYTES + 1) } },
      ),
      workContext(staleBible.workId),
    );
    expect(response.status).toBe(400);
    expect(await readErrorCode(response)).toBe('VALIDATION_FAILED');
    expect(await scopedCounts(staleBible.storyBibleId)).toEqual(before);
  });

  it('Content-Length 非数字 / 负数 / 小数 → 400，不退化为未提供', async () => {
    const before = await scopedCounts(staleBible.storyBibleId);
    const rawBody = JSON.stringify({
      expectedCurrentVersion: 1,
      nodes: revisedNodes(staleBible.v1Nodes, 'bad-content-length'),
    });

    for (const value of ['abc', '-1', '1.5']) {
      const response = await postRevisionRoute(
        postRawRequest(staleBible.workId, rawBody, {
          headers: { 'content-length': value },
        }),
        workContext(staleBible.workId),
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe('VALIDATION_FAILED');
    }

    expect(await scopedCounts(staleBible.storyBibleId)).toEqual(before);
  });
});
