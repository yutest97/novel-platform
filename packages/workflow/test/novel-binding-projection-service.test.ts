/**
 * Work 绑定与 Story Bible 投影编排测试（C1-B-D-D-A）。
 *
 * 覆盖：
 * - 首次绑定 + 投影：两个 deduplicated 均为 false，DTO 严格白名单；
 * - 同 run + 同一 Work 重试：binding dedup + 同 digest 投影 dedup，行数不变；
 * - binding 已存在但尚未投影：复用 binding 完成 v1；
 * - run / Work 不存在、跨作者、run 未完成、缺 approved chapter_outline 沿用
 *   底层稳定 404 / 409，且不产生 binding / Story Bible；
 * - 改绑 / Work 复用冲突沿用既有 409；
 * - 投影依赖损坏：错误原样传播、binding 保留、无 Story Bible 半成品；
 * - 修复依赖后用同一 binding retry 成功；
 * - 不写正式 Entity / WorkSetting / Chapter / 正文，也不改 run / Work / artifact。
 */

import { randomUUID } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { decideArtifact } from '../src/novel/artifact-approval.js';
import { initializeStoryBibleForRun } from '../src/novel/binding-projection-service.js';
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
import { readStoryBible, readStoryBibleNodes } from '../src/novel/story-bible-service.js';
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

const DTO_KEYS = [
  'bindingDeduplicated',
  'bindingId',
  'nodeCount',
  'storyBibleId',
  'versionDeduplicated',
  'versionNo',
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
 * "已批准来源缺失"，用于验证编排层不吞投影依赖错误。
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
      lockedBy: 'binding-projection-test',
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
        lockedBy: 'binding-projection-test',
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
async function seedApprovedChain(): Promise<{ runId: string; workId: string }> {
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

  return { runId: run.runId, workId };
}

/** 只建一条 completed run（无 artifact），用于失败分支。 */
async function seedCompletedRunOnly(owner = authorId): Promise<string> {
  const run = await db.novelRun.create({
    data: {
      authorId: owner,
      status: 'completed',
      completedAt: new Date(),
      requestText: 'C1-B-D-D-A 测试：无 artifact 的 completed run。',
    },
    select: { id: true },
  });
  createdRuns.push(run.id);
  return run.id;
}

async function storyRowCounts(): Promise<{ bibles: number; versions: number; nodes: number }> {
  const [bibles, versions, nodes] = await Promise.all([
    db.storyBible.count(),
    db.storyBibleVersion.count(),
    db.storyBibleNode.count(),
  ]);
  return { bibles, versions, nodes };
}

describe('initializeStoryBibleForRun', () => {
  it('首次绑定 + 投影：binding / projection 的 deduplicated 均为 false', async () => {
    const chain = await seedApprovedChain();

    const result = await initializeStoryBibleForRun(db, {
      authorId,
      runId: chain.runId,
      workId: chain.workId,
    });

    expect(result.bindingId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.bindingDeduplicated).toBe(false);
    expect(result.storyBibleId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.versionNo).toBe(1);
    expect(result.versionDeduplicated).toBe(false);
    expect(result.nodeCount).toBeGreaterThan(20);

    expect(await db.novelRunWorkBinding.count({ where: { runId: chain.runId } })).toBe(1);
    expect(await storyRowCounts()).toEqual({
      bibles: 1,
      versions: 1,
      nodes: result.nodeCount,
    });

    const binding = await db.novelRunWorkBinding.findUniqueOrThrow({
      where: { id: result.bindingId },
      select: { runId: true, workId: true, authorId: true },
    });
    expect(binding).toEqual({ runId: chain.runId, workId: chain.workId, authorId });

    const header = await db.storyBible.findUniqueOrThrow({
      where: { id: result.storyBibleId },
      select: { bindingId: true, workId: true },
    });
    expect(header).toEqual({ bindingId: result.bindingId, workId: chain.workId });
  });

  it('DTO 严格白名单：只有 6 个字段，nodeCount 与 v1 nodes 一致', async () => {
    const chain = await seedApprovedChain();

    const result = await initializeStoryBibleForRun(db, {
      authorId,
      runId: chain.runId,
      workId: chain.workId,
    });

    expect(Object.keys(result).sort()).toEqual([...DTO_KEYS]);

    const { nodes } = await readStoryBibleNodes(db, {
      authorId,
      storyBibleId: result.storyBibleId,
    });
    expect(result.nodeCount).toBe(nodes.length);

    const manifest = await readStoryBible(db, {
      authorId,
      storyBibleId: result.storyBibleId,
    });
    expect(manifest.currentVersion).toBe(result.versionNo);
    expect(manifest.bindingId).toBe(result.bindingId);

    // 不泄露 prompt / provider / model / lease / stateSummary / 正文等内部字段。
    const serialized = JSON.stringify(result);
    for (const forbidden of [
      'prompt',
      'provider',
      'model',
      'lease',
      'stateSummary',
      'rawResponse',
      'content',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('同 run + 同一 Work 重试：binding dedup 且投影同 digest dedup', async () => {
    const chain = await seedApprovedChain();

    const first = await initializeStoryBibleForRun(db, {
      authorId,
      runId: chain.runId,
      workId: chain.workId,
    });
    const countsAfterFirst = await storyRowCounts();
    const second = await initializeStoryBibleForRun(db, {
      authorId,
      runId: chain.runId,
      workId: chain.workId,
    });

    expect(second.bindingId).toBe(first.bindingId);
    expect(second.bindingDeduplicated).toBe(true);
    expect(second.storyBibleId).toBe(first.storyBibleId);
    expect(second.versionNo).toBe(1);
    expect(second.versionDeduplicated).toBe(true);
    expect(second.nodeCount).toBe(first.nodeCount);
    expect(await db.novelRunWorkBinding.count({ where: { runId: chain.runId } })).toBe(1);
    expect(await storyRowCounts()).toEqual(countsAfterFirst);
  });

  it('同内容重复投影：版本 / 节点行数与 v1 createdAt 不变', async () => {
    const chain = await seedApprovedChain();

    const first = await initializeStoryBibleForRun(db, {
      authorId,
      runId: chain.runId,
      workId: chain.workId,
    });
    const versionBefore = await db.storyBibleVersion.findFirstOrThrow({
      where: { storyBibleId: first.storyBibleId },
      select: { versionNo: true, sourceDigest: true, createdAt: true },
    });

    const second = await initializeStoryBibleForRun(db, {
      authorId,
      runId: chain.runId,
      workId: chain.workId,
    });

    const versionAfter = await db.storyBibleVersion.findFirstOrThrow({
      where: { storyBibleId: first.storyBibleId },
      select: { versionNo: true, sourceDigest: true, createdAt: true },
    });
    expect(versionAfter).toEqual(versionBefore);
    expect(second.versionDeduplicated).toBe(true);
    expect(second.versionNo).toBe(1);
    expect(second.nodeCount).toBe(first.nodeCount);
  });

  it('binding 已存在但尚未投影：复用 binding 完成 v1 投影', async () => {
    const chain = await seedApprovedChain();
    const binding = await bindNovelRunToWorkCore(db, {
      authorId,
      runId: chain.runId,
      workId: chain.workId,
    });
    expect(binding.deduplicated).toBe(false);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });

    const result = await initializeStoryBibleForRun(db, {
      authorId,
      runId: chain.runId,
      workId: chain.workId,
    });

    expect(result.bindingId).toBe(binding.bindingId);
    expect(result.bindingDeduplicated).toBe(true);
    expect(result.versionNo).toBe(1);
    expect(result.versionDeduplicated).toBe(false);
    expect(await storyRowCounts()).toEqual({
      bibles: 1,
      versions: 1,
      nodes: result.nodeCount,
    });
  });

  it('run 不存在 / 跨作者：NOVEL_RUN_NOT_FOUND，不产生任何行', async () => {
    const workId = await createWork();
    const foreignRunId = await seedCompletedRunOnly(otherAuthorId);

    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId: foreignRunId, workId }),
      'NOVEL_RUN_NOT_FOUND',
    );
    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId: randomUUID(), workId }),
      'NOVEL_RUN_NOT_FOUND',
    );
    expect(await db.novelRunWorkBinding.count()).toBe(0);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('Work 不存在 / 跨作者：WORK_NOT_FOUND，不产生任何行', async () => {
    const chain = await seedApprovedChain();
    const foreignWorkId = await createWork(otherAuthorId);

    await expectAuthError(
      initializeStoryBibleForRun(db, {
        authorId,
        runId: chain.runId,
        workId: foreignWorkId,
      }),
      'WORK_NOT_FOUND',
    );
    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId: chain.runId, workId: randomUUID() }),
      'WORK_NOT_FOUND',
    );
    expect(await db.novelRunWorkBinding.count()).toBe(0);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('run 非 completed：NOVEL_RUN_NOT_COMPLETED，不产生任何行', async () => {
    const workId = await createWork();
    const run = await db.novelRun.create({
      data: {
        authorId,
        status: 'waiting_approval',
        requestText: 'C1-B-D-D-A 测试：未完成的 run。',
      },
      select: { id: true },
    });
    createdRuns.push(run.id);

    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId: run.id, workId }),
      'NOVEL_RUN_NOT_COMPLETED',
    );
    expect(await db.novelRunWorkBinding.count()).toBe(0);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('缺 approved chapter_outline：NOVEL_ARTIFACT_DEPENDENCY_REQUIRED，不绑定', async () => {
    const workId = await createWork();
    const runId = await seedCompletedRunOnly();

    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId, workId }),
      'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED',
    );
    expect(await db.novelRunWorkBinding.count()).toBe(0);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('改绑其它 Work / Work 已被其它 run 使用：沿用既有 409，不增行', async () => {
    const workA = await createWork();
    const workB = await createWork();
    const chainA = await seedApprovedChain();
    const chainB = await seedApprovedChain();
    await bindNovelRunToWorkCore(db, { authorId, runId: chainA.runId, workId: workA });

    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId: chainA.runId, workId: workB }),
      'NOVEL_RUN_ALREADY_BOUND',
    );
    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId: chainB.runId, workId: workA }),
      'WORK_ALREADY_BOUND',
    );

    expect(await db.novelRunWorkBinding.count({ where: { workId: workA } })).toBe(1);
    expect(await db.novelRunWorkBinding.count({ where: { workId: workB } })).toBe(0);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('投影依赖损坏：错误原样传播、binding 保留、零 Story Bible 半成品', async () => {
    const chain = await seedApprovedChain();
    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.updateMany({
        where: { runId: chain.runId, artifactType: 'concept' },
        data: { status: 'pending_approval' },
      });
    });

    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId: chain.runId, workId: chain.workId }),
      'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID',
    );

    // 绑定先提交、投影整体回滚：binding 保留，Story Bible 三表零行。
    expect(await db.novelRunWorkBinding.count({ where: { runId: chain.runId } })).toBe(1);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('修复依赖后用同一 binding retry 成功：binding dedup、投影首次成功', async () => {
    const chain = await seedApprovedChain();
    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.updateMany({
        where: { runId: chain.runId, artifactType: 'concept' },
        data: { status: 'pending_approval' },
      });
    });
    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId: chain.runId, workId: chain.workId }),
      'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID',
    );
    const retained = await db.novelRunWorkBinding.findUniqueOrThrow({
      where: { runId: chain.runId },
      select: { id: true },
    });

    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.updateMany({
        where: { runId: chain.runId, artifactType: 'concept' },
        data: { status: 'approved' },
      });
    });

    const retry = await initializeStoryBibleForRun(db, {
      authorId,
      runId: chain.runId,
      workId: chain.workId,
    });

    expect(retry.bindingId).toBe(retained.id);
    expect(retry.bindingDeduplicated).toBe(true);
    expect(retry.versionNo).toBe(1);
    expect(retry.versionDeduplicated).toBe(false);
    expect(await db.novelRunWorkBinding.count({ where: { runId: chain.runId } })).toBe(1);
    expect(await storyRowCounts()).toEqual({
      bibles: 1,
      versions: 1,
      nodes: retry.nodeCount,
    });
  });

  it('畸形 UUID：沿用底层 404，不产生任何行', async () => {
    const chain = await seedApprovedChain();

    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId: 'not-a-uuid', workId: chain.workId }),
      'NOVEL_RUN_NOT_FOUND',
    );
    await expectAuthError(
      initializeStoryBibleForRun(db, { authorId, runId: chain.runId, workId: 'not-a-uuid' }),
      'WORK_NOT_FOUND',
    );
    expect(await db.novelRunWorkBinding.count()).toBe(0);
    expect(await storyRowCounts()).toEqual({ bibles: 0, versions: 0, nodes: 0 });
  });

  it('不写正式 Entity / WorkSetting / Chapter / 正文，也不改 run / Work / artifact', async () => {
    const chain = await seedApprovedChain();
    const runBefore = await db.novelRun.findUniqueOrThrow({
      where: { id: chain.runId },
      select: { status: true, updatedAt: true, stateVersion: true, stepCount: true },
    });
    const workBefore = await db.work.findUniqueOrThrow({
      where: { id: chain.workId },
      select: { title: true, updatedAt: true },
    });

    await initializeStoryBibleForRun(db, {
      authorId,
      runId: chain.runId,
      workId: chain.workId,
    });

    expect(
      await db.novelRun.findUniqueOrThrow({
        where: { id: chain.runId },
        select: { status: true, updatedAt: true, stateVersion: true, stepCount: true },
      }),
    ).toEqual(runBefore);
    expect(
      await db.work.findUniqueOrThrow({
        where: { id: chain.workId },
        select: { title: true, updatedAt: true },
      }),
    ).toEqual(workBefore);

    expect(await db.chapter.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.chapterVersion.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.entity.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.entityAttribute.count({ where: { entity: { workId: chain.workId } } })).toBe(0);
    expect(await db.workSetting.count({ where: { workId: chain.workId } })).toBe(0);
    expect(
      await db.novelArtifact.count({ where: { runId: chain.runId, workId: { not: null } } }),
    ).toBe(0);
  });
});
