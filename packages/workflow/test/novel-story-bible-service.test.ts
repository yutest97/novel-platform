/**
 * Story Bible v1 初始投影核心测试（C1-B-D-B）。
 *
 * 覆盖：
 * - 七类 approved 当前 revision → 一个 Story Bible / v1 manifest / 规范化 nodes；
 * - 同 binding / 同 digest 重复调用幂等，不新增行；并发只产生一个 v1；
 * - 节点 key / 排序 / parent / ordinal / metadata 确定性，关系指向角色、章节指向卷、
 *   场景指向章节，问题保留来源类型；
 * - 不写 work_settings / entities / chapters / 正文，不改 Work / artifact；
 * - 缺失来源 / 依赖链断点 → 稳定 dependency 错误，跨作者 / 畸形 id 统一 404；
 * - 数据库 append-only、node_type 白名单、current_version 延迟一致性兜底。
 */

import { randomUUID } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { decideArtifact } from '../src/novel/artifact-approval.js';
import {
  createCharactersCandidate,
  requestCharactersApproval,
} from '../src/novel/characters-service.js';
import {
  createChapterOutlineCandidate,
  requestChapterOutlineApproval,
} from '../src/novel/chapter-outline-service.js';
import { createConceptCandidate, requestConceptApproval } from '../src/novel/concept-service.js';
import {
  createMasterOutlineCandidate,
  requestMasterOutlineApproval,
} from '../src/novel/master-outline-service.js';
import { createNovelMockProvider } from '../src/novel/novel-mock-provider.js';
import { createPlotCandidate, requestPlotApproval } from '../src/novel/plot-service.js';
import { startNovelRun } from '../src/novel/service.js';
import {
  resolveNovelChapterComposerContext,
  type NovelChapterComposerInput,
  type NovelComposerStoryBibleNode,
} from '../src/novel/chapter-composer-agent.js';
import type { NovelChapterOutlineOutput } from '../src/novel/chapter-outline-agent.js';
import {
  createStoryBibleRevision,
  listStoryBibleVersions,
  projectStoryBibleV1,
  readStoryBible,
  readStoryBibleNodes,
  readStoryBibleVersion,
  type CreateStoryBibleRevisionInput,
  type StoryBibleRevisionNodeInput,
} from '../src/novel/story-bible-service.js';
import {
  createVolumeOutlineCandidate,
  requestVolumeOutlineApproval,
} from '../src/novel/volume-outline-service.js';
import { bindNovelRunToWorkCore } from '../src/novel/work-binding-service.js';
import { createWorldCandidate, requestWorldApproval } from '../src/novel/world-service.js';
import { cleanupUser, closeTestDb, createTestUser, createTestWork, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId: string;
let otherAuthorId: string;
const createdRuns: string[] = [];
const createdWorks: string[] = [];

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

const EXPECTED_SOURCE_KEYS = [
  'concept',
  'world',
  'characters',
  'plot',
  'master_outline',
  'volume_outline',
  'chapter_outline',
] as const;

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
  otherAuthorId = (await createTestUser(db, 'author')).id;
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
      const authors = { in: [authorId, otherAuthorId] };
      await tx.storyBibleNode.deleteMany({
        where: { version: { storyBible: { authorId: authors } } },
      });
      await tx.storyBibleVersion.deleteMany({ where: { storyBible: { authorId: authors } } });
      await tx.storyBible.deleteMany({ where: { authorId: authors } });
      await tx.novelRunWorkBinding.deleteMany({ where: { authorId: authors } });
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
      await tx.work.deleteMany({ where: { authorId: authors } });
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
  createdRuns.length = 0;
  createdWorks.length = 0;
});

afterAll(async () => {
  await cleanupUser(db, otherAuthorId);
  await cleanupUser(db, authorId);
  await closeTestDb();
});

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

async function createWork(owner = authorId): Promise<string> {
  const work = await createTestWork(db, owner);
  createdWorks.push(work.id);
  return work.id;
}

/**
 * 测试专用：在事务内临时关掉指定表的用户触发器，篡改出生产不可能出现的
 * "已批准来源缺失 / 依赖链断点"，用于验证投影服务的防御分支。
 */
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

/**
 * 把 run 从 queued 拿回 running（持锁），避免同库并行测试文件的 Coordinator Worker
 * 抢占本测试正在造数据的 run。
 */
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
      lockedBy: 'story-bible-test',
      leaseUntil: new Date(Date.now() + 60 * 60_000),
      heartbeatAt: new Date(),
    },
  });
}

/** run 通过合法状态迁移走到 completed：queued → running → completed。 */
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
        lockedBy: 'story-bible-test',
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

/** 用真实服务 + 确定性 mock 造七类 approved 链，再绑定到 Work。 */
async function seedApprovedChainWithServices(): Promise<{
  runId: string;
  workId: string;
  bindingId: string;
}> {
  const workId = await createWork();
  const run = await startNovelRun(db, {
    authorId,
    requestText: '写一部关于海边小镇的悬疑成长长篇。',
  });
  createdRuns.push(run.runId);
  await holdRun(run.runId);

  const latestRun = async () => db.novelRun.findUniqueOrThrow({ where: { id: run.runId } });

  const approveLatest = async (artifactType: string): Promise<void> => {
    const artifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId: run.runId, artifactType },
    });
    const current = await latestRun();
    const requestInput = {
      authorId,
      runId: run.runId,
      artifactId: artifact.id,
      revisionNo: artifact.currentRevision,
      expectedRunVersion: current.stateVersion,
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
    } else if (artifactType === 'chapter_outline') {
      await requestChapterOutlineApproval(db, requestInput);
    }
    await decideArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: artifact.id,
      expectedRunVersion: (await latestRun()).stateVersion,
      revisionNo: artifact.currentRevision,
      decision: 'approved',
    });
    await holdRun(run.runId);
  };

  await createConceptCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'concept' }),
  });
  await approveLatest('concept');

  await createWorldCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'world' }),
  });
  await approveLatest('world');

  await createCharactersCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'characters' }),
  });
  await approveLatest('characters');

  await createPlotCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'plot' }),
  });
  await approveLatest('plot');

  await createMasterOutlineCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('master_outline');

  await createVolumeOutlineCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('volume_outline');

  await createChapterOutlineCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('chapter_outline');

  await markRunCompleted(run.runId);

  const binding = await bindNovelRunToWorkCore(db, {
    authorId,
    runId: run.runId,
    workId,
  });
  return { runId: run.runId, workId, bindingId: binding.bindingId };
}

async function storyRowCounts(): Promise<{
  bibles: number;
  versions: number;
  nodes: number;
}> {
  const [bibles, versions, nodes] = await Promise.all([
    db.storyBible.count(),
    db.storyBibleVersion.count(),
    db.storyBibleNode.count(),
  ]);
  return { bibles, versions, nodes };
}

describe('projectStoryBibleV1', () => {
  it('七类 approved 当前 revision 投影为 v1：manifest + 确定性 nodes，且零业务副作用', async () => {
    const chain = await seedApprovedChainWithServices();
    const workBefore = await db.work.findUniqueOrThrow({
      where: { id: chain.workId },
      select: { title: true, updatedAt: true },
    });

    const result = await projectStoryBibleV1(db, {
      authorId,
      bindingId: chain.bindingId,
    });

    expect(result.storyBibleId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.workId).toBe(chain.workId);
    expect(result.bindingId).toBe(chain.bindingId);
    expect(result.versionNo).toBe(1);
    expect(result.sourceDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.nodeCount).toBeGreaterThan(20);
    expect(result.deduplicated).toBe(false);

    const manifest = await readStoryBible(db, {
      authorId,
      storyBibleId: result.storyBibleId,
    });
    expect(manifest.currentVersion).toBe(1);
    expect(manifest.version.versionNo).toBe(1);
    expect(manifest.version.sourceDigest).toBe(result.sourceDigest);
    expect(Object.keys(manifest.version.sources).sort()).toEqual([...EXPECTED_SOURCE_KEYS].sort());

    const sourceArtifacts = await db.novelArtifact.findMany({
      where: { runId: chain.runId },
      select: { id: true, artifactType: true, currentRevision: true, status: true },
    });
    for (const key of EXPECTED_SOURCE_KEYS) {
      const artifact = sourceArtifacts.find((row) => row.artifactType === key);
      expect(artifact?.status).toBe('approved');
      expect(manifest.version.sources[key].artifactId).toBe(artifact?.id);
      expect(manifest.version.sources[key].revisionNo).toBe(artifact?.currentRevision);
    }

    const { nodes } = await readStoryBibleNodes(db, {
      authorId,
      storyBibleId: result.storyBibleId,
    });
    expect(nodes).toHaveLength(result.nodeCount);
    const keys = new Set(nodes.map((node) => node.nodeKey));
    expect(keys.size).toBe(nodes.length);

    const types = new Set(nodes.map((node) => node.nodeType));
    for (const type of [
      'concept',
      'world_overview',
      'world_rule',
      'location',
      'faction',
      'world_history',
      'constraint',
      'character',
      'relationship',
      'plot',
      'master_act',
      'volume',
      'chapter',
      'scene',
      'foreshadowing',
      'question',
    ]) {
      expect(types.has(type as never)).toBe(true);
    }

    for (const node of nodes) {
      expect(node.title.length).toBeGreaterThan(0);
      expect(node.body.length).toBeGreaterThan(0);
      if (node.parentKey !== null) {
        expect(keys.has(node.parentKey)).toBe(true);
      }
    }

    for (const node of nodes.filter((item) => item.nodeType === 'relationship')) {
      expect(node.parentKey?.startsWith('character:')).toBe(true);
    }
    for (const node of nodes.filter((item) => item.nodeType === 'chapter')) {
      expect(node.parentKey?.startsWith('volume:')).toBe(true);
    }
    for (const node of nodes.filter((item) => item.nodeType === 'scene')) {
      expect(node.parentKey?.startsWith('chapter:')).toBe(true);
    }
    for (const node of nodes.filter((item) => item.nodeType === 'question')) {
      const metadata = node.metadata as { source?: string };
      expect(EXPECTED_SOURCE_KEYS).toContain(metadata.source as never);
    }

    const sorted = [...nodes].sort((left, right) => {
      if (left.nodeType !== right.nodeType) {
        return left.nodeType < right.nodeType ? -1 : 1;
      }
      if (left.ordinal !== right.ordinal) {
        return left.ordinal - right.ordinal;
      }
      return left.nodeKey < right.nodeKey ? -1 : 1;
    });
    expect(nodes.map((node) => node.nodeKey)).toEqual(sorted.map((node) => node.nodeKey));

    const workAfter = await db.work.findUniqueOrThrow({
      where: { id: chain.workId },
      select: { title: true, updatedAt: true },
    });
    expect(workAfter).toEqual(workBefore);

    // 不创建章节 / 正文 / 实体 / 兼容 setting，也不把 artifact 挂到 Work。
    expect(await db.chapter.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.chapterVersion.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.entity.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.entityAttribute.count({ where: { entity: { workId: chain.workId } } })).toBe(0);
    expect(await db.workSetting.count({ where: { workId: chain.workId } })).toBe(0);
    expect(
      await db.novelArtifact.count({ where: { runId: chain.runId, workId: { not: null } } }),
    ).toBe(0);
  });

  it('location 标题使用 approved World 实际地点文本，body 保留同一文本，key / ordinal / metadata 不变', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });

    const worldArtifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId: chain.runId, artifactType: 'world' },
      select: { id: true, currentRevision: true },
    });
    const worldRevision = await db.novelArtifactRevision.findFirstOrThrow({
      where: { artifactId: worldArtifact.id, revisionNo: worldArtifact.currentRevision },
      select: { content: true },
    });
    const world = worldRevision.content as unknown as { locations: readonly string[] };
    const { nodes } = await readStoryBibleNodes(db, {
      authorId,
      storyBibleId: result.storyBibleId,
    });
    const locations = nodes.filter((node) => node.nodeType === 'location');

    expect(locations.length).toBe(world.locations.length);
    locations.forEach((node, index) => {
      const expected = world.locations[index] as string;
      expect(node.title).toBe(expected);
      expect(node.body).toBe(expected);
      expect(node.title).not.toBe(`地点 ${index + 1}`);
      expect(node.nodeKey).toBe(`world:location:${index + 1}`);
      expect(node.ordinal).toBe(index + 1);
      expect(node.parentKey).toBeNull();
      expect(node.metadata).toEqual({ source: 'world', ordinal: index + 1 });
    });
  });

  it('重投影 dedup：不新增 v1 / 节点，既有节点逐字段不被 UPDATE', async () => {
    const chain = await seedApprovedChainWithServices();
    const first = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });
    const nodesBefore = await db.storyBibleNode.findMany({
      where: { version: { storyBibleId: first.storyBibleId } },
      orderBy: { nodeKey: 'asc' },
    });

    const second = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });

    expect(second.deduplicated).toBe(true);
    expect(second.storyBibleId).toBe(first.storyBibleId);
    expect(second.versionNo).toBe(1);
    expect(second.sourceDigest).toBe(first.sourceDigest);
    expect(await storyRowCounts()).toEqual({
      bibles: 1,
      versions: 1,
      nodes: first.nodeCount,
    });
    const nodesAfter = await db.storyBibleNode.findMany({
      where: { version: { storyBibleId: first.storyBibleId } },
      orderBy: { nodeKey: 'asc' },
    });
    expect(nodesAfter).toEqual(nodesBefore);
  });

  it('reader 返回可读标题，Composer context 的 allowedLocations 不再是「地点 N」', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });
    const { nodes } = await readStoryBibleNodes(db, {
      authorId,
      storyBibleId: result.storyBibleId,
    });
    const chapterArtifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId: chain.runId, artifactType: 'chapter_outline' },
      select: { id: true, currentRevision: true },
    });
    const chapterRevision = await db.novelArtifactRevision.findFirstOrThrow({
      where: { artifactId: chapterArtifact.id, revisionNo: chapterArtifact.currentRevision },
      select: { content: true },
    });
    const outline = chapterRevision.content as unknown as NovelChapterOutlineOutput;
    const firstChapter = outline.volumes[0]?.chapters[0];
    if (firstChapter === undefined) {
      throw new Error('approved chapter_outline 缺少第一章');
    }
    const worldArtifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId: chain.runId, artifactType: 'world' },
      select: { id: true, currentRevision: true },
    });
    const worldRevision = await db.novelArtifactRevision.findFirstOrThrow({
      where: { artifactId: worldArtifact.id, revisionNo: worldArtifact.currentRevision },
      select: { content: true },
    });
    const world = worldRevision.content as unknown as { locations: readonly string[] };
    const composerNodes: NovelComposerStoryBibleNode[] = nodes.map((node) => ({
      nodeType: node.nodeType,
      nodeKey: node.nodeKey,
      ordinal: node.ordinal,
      title: node.title,
      body: node.body,
    }));
    const input: NovelChapterComposerInput = {
      requestText: '把已批准的章节细化成合同。',
      authorFocus: null,
      chapterNo: firstChapter.chapterNo,
      chapterOutline: {
        artifactId: chapterArtifact.id,
        revisionNo: chapterArtifact.currentRevision,
        content: outline,
      },
      storyBible: { versionNo: 1, nodes: composerNodes },
      priorChapterSummaries: [],
      style: { tone: '冷峻', pointOfView: '第三人称限知', pacing: '中速' },
      targetWords: 3000,
    };

    const context = resolveNovelChapterComposerContext(input);
    expect(context.allowedLocations).toEqual(world.locations);
    expect(context.allowedLocations.some((title) => /^地点 \d+$/.test(title))).toBe(false);
    expect(context.allowedCharacters.length).toBeGreaterThan(0);
  });

  it('空 / 超长地点在 source 校验阶段被拒绝，不产生 Story Bible / location 节点', async () => {
    const invalidLocations: readonly (readonly string[])[] = [
      ['', '旧港灯塔', '商盟栈桥'],
      ['x'.repeat(121), '旧港灯塔', '商盟栈桥'],
    ];
    for (const locations of invalidLocations) {
      const chain = await seedApprovedChainWithServices();
      await tamperWithDisabledTriggers(['novel_artifact_revisions'], async (tx) => {
        const artifact = await tx.novelArtifact.findFirstOrThrow({
          where: { runId: chain.runId, artifactType: 'world' },
          select: { id: true, currentRevision: true },
        });
        const revision = await tx.novelArtifactRevision.findFirstOrThrow({
          where: { artifactId: artifact.id, revisionNo: artifact.currentRevision },
          select: { content: true },
        });
        const content = revision.content as Record<string, unknown>;
        await tx.novelArtifactRevision.updateMany({
          where: { artifactId: artifact.id, revisionNo: artifact.currentRevision },
          data: { content: { ...content, locations } },
        });
      });

      await expectAuthError(
        projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId }),
        'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID',
      );
      expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
    }
  });

  it('同 binding / 同 digest 重复调用幂等：不新增任何行', async () => {
    const chain = await seedApprovedChainWithServices();

    const first = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });
    const countsAfterFirst = await storyRowCounts();
    const second = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });

    expect(second.storyBibleId).toBe(first.storyBibleId);
    expect(second.versionNo).toBe(1);
    expect(second.sourceDigest).toBe(first.sourceDigest);
    expect(second.nodeCount).toBe(first.nodeCount);
    expect(second.deduplicated).toBe(true);
    expect(await storyRowCounts()).toEqual(countsAfterFirst);
  });

  it('并发初始化同一 binding：只产生一个 Story Bible / v1，另一次幂等返回', async () => {
    const chain = await seedApprovedChainWithServices();

    const [left, right] = await Promise.all([
      projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId }),
      projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId }),
    ]);

    expect(left.storyBibleId).toBe(right.storyBibleId);
    expect(left.sourceDigest).toBe(right.sourceDigest);
    expect([left.deduplicated, right.deduplicated].sort()).toEqual([false, true]);
    expect(await storyRowCounts()).toEqual({
      bibles: 1,
      versions: 1,
      nodes: left.nodeCount,
    });
  });

  it('readStoryBibleVersion 读取 v1 manifest；版本 / 畸形 id 统一 404', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });

    const version = await readStoryBibleVersion(db, {
      authorId,
      storyBibleId: result.storyBibleId,
      versionNo: 1,
    });
    expect(version.sourceDigest).toBe(result.sourceDigest);
    expect(version.sources.chapter_outline.artifactId).toMatch(/^[0-9a-f-]{36}$/);

    await expectAuthError(
      readStoryBibleVersion(db, {
        authorId,
        storyBibleId: result.storyBibleId,
        versionNo: 2,
      }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    await expectAuthError(
      readStoryBibleVersion(db, {
        authorId,
        storyBibleId: 'not-a-uuid',
        versionNo: 1,
      }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    await expectAuthError(
      readStoryBibleVersion(db, {
        authorId,
        storyBibleId: result.storyBibleId,
        versionNo: 0,
      }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
  });

  it('跨作者读取 / 投影统一 404，跨作者 projection 不产生任何行', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });
    const counts = await storyRowCounts();

    await expectAuthError(
      readStoryBible(db, { authorId: otherAuthorId, storyBibleId: result.storyBibleId }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    await expectAuthError(
      readStoryBibleNodes(db, {
        authorId: otherAuthorId,
        storyBibleId: result.storyBibleId,
      }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    await expectAuthError(
      projectStoryBibleV1(db, { authorId: otherAuthorId, bindingId: chain.bindingId }),
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
    expect(await storyRowCounts()).toEqual(counts);
  });

  it('不存在 / 畸形 binding 统一 404', async () => {
    await expectAuthError(
      projectStoryBibleV1(db, { authorId, bindingId: randomUUID() }),
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
    await expectAuthError(
      projectStoryBibleV1(db, { authorId, bindingId: 'not-a-uuid' }),
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
    await expectAuthError(
      projectStoryBibleV1(db, { authorId, bindingId: '00000000-0000-4000-8000-000000000000' }),
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
  });

  it('七类来源缺失（concept 不再是 approved）→ dependency 错误且不建 Story Bible', async () => {
    const chain = await seedApprovedChainWithServices();
    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.updateMany({
        where: { runId: chain.runId, artifactType: 'concept' },
        data: { status: 'pending_approval' },
      });
    });

    await expectAuthError(
      projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId }),
      'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID',
    );
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('依赖链断点（world revision 未指向 concept）→ dependency 错误且不建 Story Bible', async () => {
    const chain = await seedApprovedChainWithServices();
    await tamperWithDisabledTriggers(['novel_artifact_revisions'], async (tx) => {
      await tx.novelArtifactRevision.updateMany({
        where: { runId: chain.runId, schemaVersion: 'world@1.0.0' },
        data: { dependsOnArtifactId: null, dependsOnRevisionNo: null },
      });
    });

    await expectAuthError(
      projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId }),
      'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID',
    );
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('Story Bible 归属 / 绑定不可修改', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });

    await expect(
      db.storyBible.update({
        where: { id: result.storyBibleId },
        data: { workId: randomUUID() },
      }),
    ).rejects.toThrow();
    await expect(
      db.storyBible.update({
        where: { id: result.storyBibleId },
        data: { bindingId: randomUUID() },
      }),
    ).rejects.toThrow();
    await expect(
      db.storyBible.update({
        where: { id: result.storyBibleId },
        data: { authorId: otherAuthorId },
      }),
    ).rejects.toThrow();
  });

  it('version / node append-only：UPDATE / DELETE 均被数据库拒绝', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });
    const version = await db.storyBibleVersion.findFirstOrThrow({
      where: { storyBibleId: result.storyBibleId },
    });
    const node = await db.storyBibleNode.findFirstOrThrow({
      where: { storyBibleId: version.storyBibleId },
    });

    await expect(
      db.storyBibleVersion.update({
        where: { id: version.id },
        data: { sourceDigest: 'a'.repeat(64) },
      }),
    ).rejects.toThrow();
    await expect(db.storyBibleVersion.delete({ where: { id: version.id } })).rejects.toThrow();
    await expect(
      db.storyBibleNode.update({
        where: { id: node.id },
        data: { title: '被修改' },
      }),
    ).rejects.toThrow();
    await expect(db.storyBibleNode.delete({ where: { id: node.id } })).rejects.toThrow();
  });

  it('current_version 延迟一致性：直接插 v2 但不更新头版本会在提交时失败', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });
    const version = await db.storyBibleVersion.findFirstOrThrow({
      where: { storyBibleId: result.storyBibleId },
    });

    await expect(
      db.storyBibleVersion.create({
        data: {
          storyBibleId: result.storyBibleId,
          versionNo: 2,
          conceptArtifactId: version.conceptArtifactId,
          conceptRevisionNo: version.conceptRevisionNo,
          worldArtifactId: version.worldArtifactId,
          worldRevisionNo: version.worldRevisionNo,
          charactersArtifactId: version.charactersArtifactId,
          charactersRevisionNo: version.charactersRevisionNo,
          plotArtifactId: version.plotArtifactId,
          plotRevisionNo: version.plotRevisionNo,
          masterOutlineArtifactId: version.masterOutlineArtifactId,
          masterOutlineRevisionNo: version.masterOutlineRevisionNo,
          volumeOutlineArtifactId: version.volumeOutlineArtifactId,
          volumeOutlineRevisionNo: version.volumeOutlineRevisionNo,
          chapterOutlineArtifactId: version.chapterOutlineArtifactId,
          chapterOutlineRevisionNo: version.chapterOutlineRevisionNo,
          sourceDigest: 'b'.repeat(64),
        },
      }),
    ).rejects.toThrow();

    expect(await db.storyBibleVersion.count({ where: { storyBibleId: result.storyBibleId } })).toBe(
      1,
    );
    const header = await db.storyBible.findUniqueOrThrow({ where: { id: result.storyBibleId } });
    expect(header.currentVersion).toBe(1);
  });

  it('悬空 parent_key 被复合外键拒绝', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });

    await expect(
      db.storyBibleNode.create({
        data: {
          storyBibleId: result.storyBibleId,
          versionNo: 1,
          nodeType: 'relationship',
          nodeKey: 'relationship:orphan',
          parentKey: 'character:not-exist',
          title: '悬空关系',
          body: 'x',
        },
      }),
    ).rejects.toThrow();
  });

  it('node_type 白名单与空标题由数据库拒绝', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });

    await expect(
      db.storyBibleNode.create({
        data: {
          storyBibleId: result.storyBibleId,
          versionNo: 1,
          nodeType: 'unknown_type',
          nodeKey: 'invalid:type',
          title: '非法类型',
          body: 'x',
        },
      }),
    ).rejects.toThrow();
    await expect(
      db.storyBibleNode.create({
        data: {
          storyBibleId: result.storyBibleId,
          versionNo: 1,
          nodeType: 'concept',
          nodeKey: 'invalid:empty-title',
          title: '',
          body: 'x',
        },
      }),
    ).rejects.toThrow();
  });
});

/* -------------------------------------------------------------------------- */
/* C1-B-D-C-A：Story Bible revision 服务                                      */
/* -------------------------------------------------------------------------- */

async function seedStoryBible(): Promise<{ storyBibleId: string; workId: string }> {
  const chain = await seedApprovedChainWithServices();
  const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });
  return { storyBibleId: result.storyBibleId, workId: chain.workId };
}

async function currentNodesAsInput(storyBibleId: string): Promise<StoryBibleRevisionNodeInput[]> {
  const { nodes } = await readStoryBibleNodes(db, { authorId, storyBibleId });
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

/**
 * 基于 v1 节点集构造一个合法变更集：改一个节点的标题 / 正文、改另一个的
 * ordinal、删一个叶子、加一个根节点；返回用于断言的 key。
 */
async function modifiedNodeSet(storyBibleId: string): Promise<{
  nodes: StoryBibleRevisionNodeInput[];
  removedKey: string;
  addedKey: string;
  modifiedKey: string;
  ordinalKey: string;
}> {
  const nodes = await currentNodesAsInput(storyBibleId);
  const parentKeys = new Set(
    nodes.map((node) => node.parentKey).filter((key): key is string => key !== null),
  );
  const removableIndex = nodes.findIndex((node) => !parentKeys.has(node.nodeKey));
  if (removableIndex < 0) {
    throw new Error('mock 节点集中没有可删除的叶子节点');
  }
  const removable = nodes[removableIndex];
  if (removable === undefined) {
    throw new Error('mock 节点集为空');
  }

  let modifiedKey = '';
  let ordinalKey = '';
  const next: StoryBibleRevisionNodeInput[] = [];
  nodes.forEach((node, index) => {
    if (index === removableIndex) {
      return;
    }
    if (modifiedKey === '') {
      modifiedKey = node.nodeKey;
      next.push({ ...node, title: `${node.title}（修订）`, body: `修订后的正文：${node.body}` });
      return;
    }
    if (ordinalKey === '') {
      ordinalKey = node.nodeKey;
      next.push({ ...node, ordinal: 999_999 });
      return;
    }
    next.push(node);
  });

  const addedKey = `question:author:${randomUUID()}`;
  next.push({
    nodeType: 'question',
    nodeKey: addedKey,
    parentKey: null,
    ordinal: 1,
    title: '作者新增问题',
    body: '作者新增的问题正文。',
    metadata: { source: 'author', ordinal: 1 },
  });

  return { nodes: next, removedKey: removable.nodeKey, addedKey, modifiedKey, ordinalKey };
}

function createRevision(input: Record<string, unknown>) {
  return createStoryBibleRevision(db, input as unknown as CreateStoryBibleRevisionInput);
}

/** 单节点完整集：parentKey 为 null，避免安全 / parent 校验互相干扰。 */
function rootNodeInput(
  overrides: Partial<StoryBibleRevisionNodeInput> = {},
): StoryBibleRevisionNodeInput {
  return {
    nodeType: 'concept',
    nodeKey: 'concept:test-root',
    parentKey: null,
    ordinal: 0,
    title: '测试根节点',
    body: '测试根节点正文。',
    metadata: {},
    ...overrides,
  };
}

async function revisionCounts(storyBibleId: string): Promise<{
  versions: number;
  nodes: number;
  currentVersion: number;
}> {
  const [versions, nodes, header] = await Promise.all([
    db.storyBibleVersion.count({ where: { storyBibleId } }),
    db.storyBibleNode.count({ where: { storyBibleId } }),
    db.storyBible.findUniqueOrThrow({
      where: { id: storyBibleId },
      select: { currentVersion: true },
    }),
  ]);
  return { versions, nodes, currentVersion: header.currentVersion };
}

describe('createStoryBibleRevision', () => {
  it('修改 / 新增 / 删除 / 调整 ordinal 生成 v2，并写入完整节点副本', async () => {
    const { storyBibleId } = await seedStoryBible();
    const before = await currentNodesAsInput(storyBibleId);
    const change = await modifiedNodeSet(storyBibleId);

    const result = await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: change.nodes,
    });

    expect(result.storyBibleId).toBe(storyBibleId);
    expect(result.versionNo).toBe(2);
    expect(result.deduplicated).toBe(false);
    expect(result.sourceDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.nodeCount).toBe(before.length);

    const manifest = await readStoryBible(db, { authorId, storyBibleId });
    expect(manifest.currentVersion).toBe(2);
    expect(manifest.version.versionNo).toBe(2);
    expect(manifest.version.sourceDigest).toBe(result.sourceDigest);

    const v2 = await readStoryBibleNodes(db, { authorId, storyBibleId, versionNo: 2 });
    expect(v2.nodes).toHaveLength(before.length);
    const byKey = new Map(v2.nodes.map((node) => [node.nodeKey, node]));
    expect(byKey.has(change.removedKey)).toBe(false);
    expect(byKey.get(change.addedKey)?.title).toBe('作者新增问题');
    expect(byKey.get(change.modifiedKey)?.body.startsWith('修订后的正文：')).toBe(true);
    expect(byKey.get(change.ordinalKey)?.ordinal).toBe(999_999);

    // 输入数组顺序不影响写入 / digest：倒序提交同一内容应幂等。
    const dedup = await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 2,
      nodes: [...change.nodes].reverse(),
    });
    expect(dedup.deduplicated).toBe(true);
    expect(dedup.versionNo).toBe(2);
    expect(dedup.sourceDigest).toBe(result.sourceDigest);
  });

  it('创建 v2 后 v1 manifest 与 nodes 完全不变', async () => {
    const { storyBibleId } = await seedStoryBible();
    const v1Manifest = await readStoryBibleVersion(db, { authorId, storyBibleId, versionNo: 1 });
    const v1Nodes = await readStoryBibleNodes(db, { authorId, storyBibleId, versionNo: 1 });
    const change = await modifiedNodeSet(storyBibleId);

    await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: change.nodes,
    });

    expect(await readStoryBibleVersion(db, { authorId, storyBibleId, versionNo: 1 })).toEqual(
      v1Manifest,
    );
    expect(await readStoryBibleNodes(db, { authorId, storyBibleId, versionNo: 1 })).toEqual(
      v1Nodes,
    );
  });

  it('版本列表严格 [2, 1]，且只返回 manifest 白名单字段', async () => {
    const { storyBibleId } = await seedStoryBible();
    const change = await modifiedNodeSet(storyBibleId);
    await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: change.nodes,
    });

    const versions = await listStoryBibleVersions(db, { authorId, storyBibleId });
    expect(versions.map((version) => version.versionNo)).toEqual([2, 1]);
    const [latest, previous] = versions;
    expect(latest?.storyBibleId).toBe(storyBibleId);
    expect(previous?.versionNo).toBe(1);
    expect(Object.keys(latest ?? {}).sort()).toEqual(
      ['createdAt', 'sourceDigest', 'sources', 'storyBibleId', 'versionNo'].sort(),
    );
    expect(Object.keys(latest?.sources ?? {}).sort()).toEqual([...EXPECTED_SOURCE_KEYS].sort());
    expect(JSON.stringify(versions)).not.toContain('修订后的正文：');
  });

  it('同内容 / 同 expected 重试幂等：deduplicated=true 且三张表行数不变', async () => {
    const { storyBibleId } = await seedStoryBible();
    const change = await modifiedNodeSet(storyBibleId);
    const first = await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: change.nodes,
    });
    const counts = await revisionCounts(storyBibleId);

    const second = await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 2,
      nodes: change.nodes,
    });

    expect(second.deduplicated).toBe(true);
    expect(second.versionNo).toBe(2);
    expect(second.sourceDigest).toBe(first.sourceDigest);
    expect(second.nodeCount).toBe(first.nodeCount);
    expect(await revisionCounts(storyBibleId)).toEqual(counts);
  });

  it('旧 expectedCurrentVersion → conflict 且零写入', async () => {
    const { storyBibleId } = await seedStoryBible();
    const change = await modifiedNodeSet(storyBibleId);
    await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: change.nodes,
    });
    const counts = await revisionCounts(storyBibleId);
    const snapshot = await currentNodesAsInput(storyBibleId);

    const another = await modifiedNodeSet(storyBibleId);
    await expectAuthError(
      createRevision({
        authorId,
        storyBibleId,
        expectedCurrentVersion: 1,
        nodes: another.nodes,
      }),
      'NOVEL_STORY_BIBLE_CONFLICT',
    );

    expect(await revisionCounts(storyBibleId)).toEqual(counts);
    expect(await currentNodesAsInput(storyBibleId)).toEqual(snapshot);
  });

  it('空 / 未知 / 重复 / 超长输入统一 VALIDATION_FAILED 且零写入', async () => {
    const { storyBibleId } = await seedStoryBible();
    const change = await modifiedNodeSet(storyBibleId);
    const counts = await revisionCounts(storyBibleId);
    const base = { authorId, storyBibleId, expectedCurrentVersion: 1, nodes: change.nodes };
    const first = change.nodes[0];
    if (first === undefined) {
      throw new Error('mock 节点集为空');
    }

    const cases: Record<string, unknown>[] = [
      { ...base, nodes: [] },
      { ...base, versionNo: 2 },
      { ...base, expectedCurrentVersion: '1' },
      { ...base, nodes: [{ ...first, prompt: '泄露' }] },
      { ...base, nodes: [{ ...first, nodeType: 'unknown_type' }] },
      { ...base, nodes: [first, { ...first }] },
      { ...base, nodes: [{ ...first, nodeKey: '' }] },
      { ...base, nodes: [{ ...first, nodeKey: 'k'.repeat(121) }] },
      { ...base, nodes: [{ ...first, title: '' }] },
      { ...base, nodes: [{ ...first, title: '标'.repeat(201) }] },
      { ...base, nodes: [{ ...first, body: '' }] },
      { ...base, nodes: [{ ...first, body: '文'.repeat(20_001) }] },
      { ...base, nodes: [{ ...first, ordinal: -1 }] },
      { ...base, nodes: [{ ...first, ordinal: 1.5 }] },
    ];

    for (const input of cases) {
      await expectAuthError(createRevision(input), 'VALIDATION_FAILED');
    }
    expect(await revisionCounts(storyBibleId)).toEqual(counts);
  });

  it('悬空 parent / 自指 / parent 环统一 VALIDATION_FAILED', async () => {
    const { storyBibleId } = await seedStoryBible();
    const change = await modifiedNodeSet(storyBibleId);
    const first = change.nodes[0];
    if (first === undefined) {
      throw new Error('mock 节点集为空');
    }
    const base = { authorId, storyBibleId, expectedCurrentVersion: 1 };

    await expectAuthError(
      createRevision({
        ...base,
        nodes: [{ ...first, parentKey: 'missing:parent' }],
      }),
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      createRevision({
        ...base,
        nodes: [{ ...first, parentKey: first.nodeKey }],
      }),
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      createRevision({
        ...base,
        nodes: [
          { ...first, nodeKey: 'cycle:a', parentKey: 'cycle:b' },
          { ...first, nodeKey: 'cycle:b', parentKey: 'cycle:a' },
        ],
      }),
      'VALIDATION_FAILED',
    );
  });

  it('metadata 非 object / 超 4096 bytes / 敏感键 / 危险字符串统一拒绝', async () => {
    const { storyBibleId } = await seedStoryBible();
    const change = await modifiedNodeSet(storyBibleId);
    const first = change.nodes[0];
    if (first === undefined) {
      throw new Error('mock 节点集为空');
    }
    const base = { authorId, storyBibleId, expectedCurrentVersion: 1 };
    const withMetadata = (metadata: unknown) => ({
      ...base,
      nodes: [{ ...first, metadata }],
    });

    for (const metadata of [
      [],
      'text',
      null,
      { note: 'x'.repeat(5000) },
      { prompt: 'x' },
      { api_key: 'x' },
      { model: 'gpt' },
      { constructor: 'x' },
      { note: '<script>alert(1)</script>' },
    ]) {
      await expectAuthError(createRevision(withMetadata(metadata)), 'VALIDATION_FAILED');
    }
  });

  it('title / body 中的 script / onerror / javascript: 被拒绝且错误不回显原文', async () => {
    const { storyBibleId } = await seedStoryBible();
    const counts = await revisionCounts(storyBibleId);
    const base = { authorId, storyBibleId, expectedCurrentVersion: 1 };
    const samples: Array<{ title?: string; body?: string }> = [
      { title: '<script>alert(1)</script>' },
      { title: '<SCRIPT>alert(1)</SCRIPT>' },
      { body: '<img src=x onerror=alert(1)>' },
      { body: 'javascript:alert(1)' },
      { body: '<svg/onload=alert(1)>' },
      { body: '<a/href=javascript:alert(1)>' },
    ];

    for (const sample of samples) {
      const error = await expectAuthError(
        createRevision({ ...base, nodes: [rootNodeInput(sample)] }),
        'VALIDATION_FAILED',
      );
      expect(error.message).not.toContain('<script>');
      expect(error.message).not.toContain('onerror');
      expect(error.message).not.toContain('javascript:');
      expect(error.message).not.toContain('<svg');
    }
    expect(await revisionCounts(storyBibleId)).toEqual(counts);
  });

  it('metadata 敏感键按语义族拒绝：分隔符 / 大小写 / 嵌套对象 / 数组不能绕过', async () => {
    const { storyBibleId } = await seedStoryBible();
    const counts = await revisionCounts(storyBibleId);
    const base = { authorId, storyBibleId, expectedCurrentVersion: 1 };
    const cases: unknown[] = [
      { nested: { accessToken: 'x' } },
      { nested: { refresh_token: 'x' } },
      { nested: { clientSecret: 'x' } },
      { headers: [{ Authorization: 'Bearer x' }] },
      { privateKey: 'x' },
      { access_key: 'x' },
      { modelName: 'x' },
      { providerName: 'x' },
      { systemPrompt: 'x' },
    ];

    for (const metadata of cases) {
      await expectAuthError(
        createRevision({ ...base, nodes: [rootNodeInput({ metadata: metadata as never })] }),
        'VALIDATION_FAILED',
      );
    }
    expect(await revisionCounts(storyBibleId)).toEqual(counts);
  });

  it('普通创作 metadata（targetKey / characterKeys）不会被误判', async () => {
    const { storyBibleId } = await seedStoryBible();
    const node = rootNodeInput({
      metadata: {
        source: 'author',
        targetKey: 'character:1',
        characterKeys: ['character:1', 'character:2'],
      },
    });

    const result = await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: [node],
    });
    expect(result.deduplicated).toBe(false);
    expect(result.versionNo).toBe(2);

    const v2 = await readStoryBibleNodes(db, { authorId, storyBibleId, versionNo: 2 });
    expect(v2.nodes[0]?.metadata).toEqual({
      source: 'author',
      targetKey: 'character:1',
      characterKeys: ['character:1', 'character:2'],
    });
  });

  it('metadata 字符串中的 slash 分隔 HTML 属性同样被拒绝', async () => {
    const { storyBibleId } = await seedStoryBible();
    const counts = await revisionCounts(storyBibleId);
    const base = { authorId, storyBibleId, expectedCurrentVersion: 1 };

    for (const metadata of [
      { note: '<svg/onload=alert(1)>' },
      { note: '<a/href=javascript:alert(1)>' },
      { note: '<!-- comment -->' },
    ]) {
      await expectAuthError(
        createRevision({ ...base, nodes: [rootNodeInput({ metadata })] }),
        'VALIDATION_FAILED',
      );
    }
    expect(await revisionCounts(storyBibleId)).toEqual(counts);
  });

  it('数据库中的 CRLF / CR 正文与规范化输入视为同内容：幂等且零写入', async () => {
    const { storyBibleId } = await seedStoryBible();
    const [target] = await currentNodesAsInput(storyBibleId);
    if (target === undefined) {
      throw new Error('mock 节点集为空');
    }

    await tamperWithDisabledTriggers(['story_bible_nodes'], async (tx) => {
      await tx.storyBibleNode.updateMany({
        where: { storyBibleId, versionNo: 1, nodeKey: target.nodeKey },
        data: { body: '第一行\r\n第二行\r第三行' },
      });
    });

    const tampered = await currentNodesAsInput(storyBibleId);
    const changed = tampered.find((node) => node.nodeKey === target.nodeKey);
    expect(changed?.body.includes('\r')).toBe(true);
    const counts = await revisionCounts(storyBibleId);

    const result = await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: tampered,
    });

    expect(result.deduplicated).toBe(true);
    expect(result.versionNo).toBe(1);
    expect(await revisionCounts(storyBibleId)).toEqual(counts);
  });

  it('canonical 后正文实际变化仍生成 v2，并把换行统一为 LF', async () => {
    const { storyBibleId } = await seedStoryBible();
    const [target] = await currentNodesAsInput(storyBibleId);
    if (target === undefined) {
      throw new Error('mock 节点集为空');
    }

    await tamperWithDisabledTriggers(['story_bible_nodes'], async (tx) => {
      await tx.storyBibleNode.updateMany({
        where: { storyBibleId, versionNo: 1, nodeKey: target.nodeKey },
        data: { body: '第一行\r\n第二行' },
      });
    });

    const tampered = await currentNodesAsInput(storyBibleId).then((nodes) =>
      nodes.map((node) =>
        node.nodeKey === target.nodeKey
          ? { ...node, body: '第一行\r\n第二行\r\n新增第三行' }
          : node,
      ),
    );

    const result = await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: tampered,
    });
    expect(result.deduplicated).toBe(false);
    expect(result.versionNo).toBe(2);

    const v2 = await readStoryBibleNodes(db, { authorId, storyBibleId, versionNo: 2 });
    const node = v2.nodes.find((item) => item.nodeKey === target.nodeKey);
    expect(node?.body).toBe('第一行\n第二行\n新增第三行');
  });

  it('不能通过入参修改七类 source manifest：v2 sources 与 v1 完全一致', async () => {
    const { storyBibleId } = await seedStoryBible();
    const v1 = await readStoryBibleVersion(db, { authorId, storyBibleId, versionNo: 1 });
    const change = await modifiedNodeSet(storyBibleId);
    const first = change.nodes[0];
    if (first === undefined) {
      throw new Error('mock 节点集为空');
    }

    await expectAuthError(
      createRevision({
        authorId,
        storyBibleId,
        expectedCurrentVersion: 1,
        nodes: change.nodes,
        sources: { concept: { artifactId: randomUUID(), revisionNo: 9 } },
      }),
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      createRevision({
        authorId,
        storyBibleId,
        expectedCurrentVersion: 1,
        nodes: [{ ...first, prompt: 'x' }],
      }),
      'VALIDATION_FAILED',
    );

    const result = await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: change.nodes,
    });
    const versions = await listStoryBibleVersions(db, { authorId, storyBibleId });
    expect(versions[0]?.versionNo).toBe(result.versionNo);
    expect(versions[0]?.sources).toEqual(v1.sources);
  });

  it('跨作者 / 不存在 / 畸形 Story Bible id 统一 404', async () => {
    const { storyBibleId } = await seedStoryBible();
    const change = await modifiedNodeSet(storyBibleId);
    const base = { authorId, storyBibleId, expectedCurrentVersion: 1, nodes: change.nodes };

    await expectAuthError(
      createRevision({ ...base, storyBibleId: randomUUID() }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    await expectAuthError(
      createRevision({ ...base, storyBibleId: 'not-a-uuid' }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    await expectAuthError(
      createRevision({ ...base, authorId: otherAuthorId }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    await expectAuthError(
      listStoryBibleVersions(db, { authorId: otherAuthorId, storyBibleId }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    await expectAuthError(
      listStoryBibleVersions(db, { authorId, storyBibleId: 'not-a-uuid' }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
  });

  it('并发同 expected：一个成功、一个 stale conflict，仅新增一套 v2', async () => {
    const { storyBibleId } = await seedStoryBible();
    const before = await revisionCounts(storyBibleId);
    const change = await modifiedNodeSet(storyBibleId);
    const input = {
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: change.nodes,
    };

    const settled = await Promise.allSettled([createRevision(input), createRevision(input)]);
    const fulfilled = settled.filter(
      (item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof createRevision>>> =>
        item.status === 'fulfilled',
    );
    const rejected = settled.filter(
      (item): item is PromiseRejectedResult => item.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: 'NOVEL_STORY_BIBLE_CONFLICT' });
    expect(fulfilled[0]?.value.versionNo).toBe(2);

    const after = await revisionCounts(storyBibleId);
    expect(after.versions).toBe(before.versions + 1);
    expect(after.nodes).toBe(before.nodes + change.nodes.length);
    expect(after.currentVersion).toBe(2);
  });

  it('v2 version / node 仍 append-only：UPDATE / DELETE 被数据库拒绝', async () => {
    const { storyBibleId } = await seedStoryBible();
    const change = await modifiedNodeSet(storyBibleId);
    await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: change.nodes,
    });

    const version = await db.storyBibleVersion.findFirstOrThrow({
      where: { storyBibleId, versionNo: 2 },
    });
    const node = await db.storyBibleNode.findFirstOrThrow({
      where: { storyBibleId, versionNo: 2 },
    });

    await expect(
      db.storyBibleVersion.update({
        where: { id: version.id },
        data: { sourceDigest: 'c'.repeat(64) },
      }),
    ).rejects.toThrow();
    await expect(db.storyBibleVersion.delete({ where: { id: version.id } })).rejects.toThrow();
    await expect(
      db.storyBibleNode.update({ where: { id: node.id }, data: { title: '改写' } }),
    ).rejects.toThrow();
    await expect(db.storyBibleNode.delete({ where: { id: node.id } })).rejects.toThrow();
  });

  it('来源不再 approved → DEPENDENCY_INVALID，header / version / node 全部不变', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });
    const storyBibleId = result.storyBibleId;
    const change = await modifiedNodeSet(storyBibleId);
    const counts = await revisionCounts(storyBibleId);

    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.updateMany({
        where: { runId: chain.runId, artifactType: 'world' },
        data: { status: 'pending_approval' },
      });
    });

    await expectAuthError(
      createRevision({
        authorId,
        storyBibleId,
        expectedCurrentVersion: 1,
        nodes: change.nodes,
      }),
      'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID',
    );
    expect(await revisionCounts(storyBibleId)).toEqual(counts);
  });

  it('revision 不修改 binding / artifacts / Work / Entity / WorkSetting / Chapter', async () => {
    const chain = await seedApprovedChainWithServices();
    const result = await projectStoryBibleV1(db, { authorId, bindingId: chain.bindingId });
    const storyBibleId = result.storyBibleId;
    const workId = chain.workId;

    const before = {
      work: await db.work.findUniqueOrThrow({
        where: { id: workId },
        select: { title: true, updatedAt: true },
      }),
      binding: await db.novelRunWorkBinding.findUniqueOrThrow({ where: { id: chain.bindingId } }),
      artifacts: await db.novelArtifact.findMany({
        where: { runId: chain.runId },
        orderBy: { artifactType: 'asc' },
        select: { id: true, status: true, currentRevision: true, workId: true },
      }),
      entities: await db.entity.count({ where: { workId } }),
      workSettings: await db.workSetting.count({ where: { workId } }),
      chapters: await db.chapter.count({ where: { workId } }),
      chapterVersions: await db.chapterVersion.count({ where: { workId } }),
    };

    const change = await modifiedNodeSet(storyBibleId);
    await createRevision({
      authorId,
      storyBibleId,
      expectedCurrentVersion: 1,
      nodes: change.nodes,
    });

    expect(
      await db.work.findUniqueOrThrow({
        where: { id: workId },
        select: { title: true, updatedAt: true },
      }),
    ).toEqual(before.work);
    expect(
      await db.novelRunWorkBinding.findUniqueOrThrow({ where: { id: chain.bindingId } }),
    ).toEqual(before.binding);
    expect(
      await db.novelArtifact.findMany({
        where: { runId: chain.runId },
        orderBy: { artifactType: 'asc' },
        select: { id: true, status: true, currentRevision: true, workId: true },
      }),
    ).toEqual(before.artifacts);
    expect(await db.entity.count({ where: { workId } })).toBe(before.entities);
    expect(await db.workSetting.count({ where: { workId } })).toBe(before.workSettings);
    expect(await db.chapter.count({ where: { workId } })).toBe(before.chapters);
    expect(await db.chapterVersion.count({ where: { workId } })).toBe(before.chapterVersions);
  });
});
