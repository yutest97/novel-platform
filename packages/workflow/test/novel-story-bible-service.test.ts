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
  projectStoryBibleV1,
  readStoryBible,
  readStoryBibleNodes,
  readStoryBibleVersion,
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
