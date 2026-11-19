/**
 * C1 `chapter.draft` workflow 测试夹具：真实 PostgreSQL 的七类 approved 链、
 * 正式 binding、Story Bible、章节与 draft task，以及清理与触发器临时关闭工具。
 *
 * 只供测试使用；与 C1-C-F candidate 测试的夹具保持同一数据形状。
 */

import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@novel/db';

import { decideArtifact } from '../../src/novel/artifact-approval.js';
import { createNovelChapterComposerMockProvider } from '../../src/novel/chapter-composer-mock.js';
import type { NovelChapterOutlineOutput } from '../../src/novel/chapter-outline-agent.js';
import {
  createChapterOutlineCandidate,
  requestChapterOutlineApproval,
} from '../../src/novel/chapter-outline-service.js';
import {
  createCharactersCandidate,
  requestCharactersApproval,
} from '../../src/novel/characters-service.js';
import { createConceptCandidate, requestConceptApproval } from '../../src/novel/concept-service.js';
import {
  createMasterOutlineCandidate,
  requestMasterOutlineApproval,
} from '../../src/novel/master-outline-service.js';
import { createNovelMockProvider } from '../../src/novel/novel-mock-provider.js';
import { createPlotCandidate, requestPlotApproval } from '../../src/novel/plot-service.js';
import { startNovelRun } from '../../src/novel/service.js';
import { projectStoryBibleV1 } from '../../src/novel/story-bible-service.js';
import {
  createVolumeOutlineCandidate,
  requestVolumeOutlineApproval,
} from '../../src/novel/volume-outline-service.js';
import { bindNovelRunToWorkCore } from '../../src/novel/work-binding-service.js';
import { createWorldCandidate, requestWorldApproval } from '../../src/novel/world-service.js';
import { createGenerationTask } from '../../src/queue.js';
import { CHAPTER_DRAFT_TASK_TYPE } from '../../src/chapter/types.js';

export const C1_WORKER_ID = 'c1-chapter-worker';
export const C1_TARGET_WORDS = 3000;
export const C1_STYLE = {
  tone: '冷峻',
  pointOfView: '第三人称限知',
  pacing: '中速',
} as const;
export const C1_LONG_TEXT = '雨落在青瓦上，他数着更声。'.repeat(200);

export interface C1WorkChain {
  readonly runId: string;
  readonly workId: string;
  readonly bindingId: string;
  readonly storyBibleId: string;
}

const CLEANUP_TABLES = [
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
  'chapter_candidates',
  'chapter_contracts',
  'chapter_summaries',
  'chapter_versions',
  'chapters',
] as const;

async function closeRun(
  client: PrismaClient,
  runId: string,
  status: 'running' | 'completed',
): Promise<void> {
  const run = await client.novelRun.findUniqueOrThrow({ where: { id: runId } });
  if (status === 'running') {
    if (run.status !== 'queued') {
      return;
    }
    await client.novelRun.update({
      where: { id: runId },
      data: {
        status: 'running',
        stateVersion: run.stateVersion + 1,
        lockedBy: 'c1-workflow-test',
        leaseUntil: new Date(Date.now() + 60 * 60_000),
        heartbeatAt: new Date(),
      },
    });
    return;
  }
  if (run.status === 'completed') {
    return;
  }
  await client.novelRun.update({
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

/** 造七类 approved 链，投影 Story Bible 并绑定 Work。 */
export async function seedC1Work(client: PrismaClient, authorId: string): Promise<C1WorkChain> {
  const work = await client.work.create({
    data: {
      authorId,
      title: `C1-G 作品-${randomUUID().slice(0, 8)}`,
      genreRulePackage: 'xuanhuan',
    },
    select: { id: true },
  });
  const run = await startNovelRun(client, {
    authorId,
    requestText: '写一部关于海边小镇的悬疑成长长篇。',
  });
  await closeRun(client, run.runId, 'running');

  const latestRun = async () => client.novelRun.findUniqueOrThrow({ where: { id: run.runId } });
  const approveLatest = async (artifactType: string): Promise<void> => {
    const artifact = await client.novelArtifact.findFirstOrThrow({
      where: { runId: run.runId, artifactType },
    });
    const requestInput = {
      authorId,
      runId: run.runId,
      artifactId: artifact.id,
      revisionNo: artifact.currentRevision,
      expectedRunVersion: (await latestRun()).stateVersion,
    };
    if (artifactType === 'concept') {
      await requestConceptApproval(client, requestInput);
    } else if (artifactType === 'world') {
      await requestWorldApproval(client, requestInput);
    } else if (artifactType === 'characters') {
      await requestCharactersApproval(client, requestInput);
    } else if (artifactType === 'plot') {
      await requestPlotApproval(client, requestInput);
    } else if (artifactType === 'master_outline') {
      await requestMasterOutlineApproval(client, requestInput);
    } else if (artifactType === 'volume_outline') {
      await requestVolumeOutlineApproval(client, requestInput);
    } else if (artifactType === 'chapter_outline') {
      await requestChapterOutlineApproval(client, requestInput);
    }
    await decideArtifact(client, {
      authorId,
      runId: run.runId,
      artifactId: artifact.id,
      expectedRunVersion: (await latestRun()).stateVersion,
      revisionNo: artifact.currentRevision,
      decision: 'approved',
    });
    await closeRun(client, run.runId, 'running');
  };

  await createConceptCandidate(client, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'concept' }),
  });
  await approveLatest('concept');
  await createWorldCandidate(client, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'world' }),
  });
  await approveLatest('world');
  await createCharactersCandidate(client, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'characters' }),
  });
  await approveLatest('characters');
  await createPlotCandidate(client, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'plot' }),
  });
  await approveLatest('plot');
  await createMasterOutlineCandidate(client, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('master_outline');
  await createVolumeOutlineCandidate(client, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('volume_outline');
  await createChapterOutlineCandidate(client, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('chapter_outline');

  await closeRun(client, run.runId, 'completed');
  const binding = await bindNovelRunToWorkCore(client, {
    authorId,
    runId: run.runId,
    workId: work.id,
  });
  const storyBible = await projectStoryBibleV1(client, {
    authorId,
    bindingId: binding.bindingId,
  });
  return {
    runId: run.runId,
    workId: work.id,
    bindingId: binding.bindingId,
    storyBibleId: storyBible.storyBibleId,
  };
}

/** 在已绑定 Work 下建章节，chapterNo 取自 approved chapter_outline。 */
export async function seedC1Chapter(
  client: PrismaClient,
  chain: C1WorkChain,
): Promise<{ chapterId: string; chapterNo: number }> {
  const artifact = await client.novelArtifact.findFirstOrThrow({
    where: { runId: chain.runId, artifactType: 'chapter_outline' },
    select: { id: true, currentRevision: true },
  });
  const revision = await client.novelArtifactRevision.findFirstOrThrow({
    where: { artifactId: artifact.id, revisionNo: artifact.currentRevision },
    select: { content: true },
  });
  const outline = revision.content as unknown as NovelChapterOutlineOutput;
  const chapterNo = outline.volumes[0]?.chapters[0]?.chapterNo;
  if (chapterNo === undefined) {
    throw new Error('approved chapter_outline 缺少章节');
  }
  const chapter = await client.chapter.create({
    data: { workId: chain.workId, chapterNo, title: `第 ${chapterNo} 章` },
    select: { id: true },
  });
  return { chapterId: chapter.id, chapterNo };
}

/** 建 `chapter.draft` 任务（由 Worker 自己领取；测试不预占租约）。 */
export async function createC1DraftTask(
  client: PrismaClient,
  input: {
    readonly authorId: string;
    readonly workId: string;
    readonly chapterId: string;
    readonly inputSnapshot?: unknown;
    readonly maxAttempts?: number;
  },
): Promise<{ taskId: string }> {
  const { task } = await createGenerationTask(client, {
    authorId: input.authorId,
    workId: input.workId,
    chapterId: input.chapterId,
    requestId: `c1g-${randomUUID()}`,
    taskType: CHAPTER_DRAFT_TASK_TYPE,
    inputSnapshot: input.inputSnapshot ?? { targetWords: C1_TARGET_WORDS, style: C1_STYLE },
    provider: 'mock',
    model: 'mock-model',
    maxAttempts: input.maxAttempts ?? 3,
  });
  return { taskId: task.id };
}

/** 清理 C1 夹具（作品 / run / 绑定 / Story Bible / 合同 / 候选 / 任务）。 */
export async function cleanupC1(
  client: PrismaClient,
  params: {
    readonly runIds: readonly string[];
    readonly workIds: readonly string[];
  },
): Promise<void> {
  if (params.runIds.length === 0 && params.workIds.length === 0) {
    return;
  }
  await client.$transaction(
    async (tx) => {
      for (const table of CLEANUP_TABLES) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      const workIds = { in: [...params.workIds] };
      await tx.storyBibleNode.deleteMany({
        where: { version: { storyBible: { workId: workIds } } },
      });
      await tx.storyBibleVersion.deleteMany({ where: { storyBible: { workId: workIds } } });
      await tx.storyBible.deleteMany({ where: { workId: workIds } });
      await tx.novelRunWorkBinding.deleteMany({ where: { workId: workIds } });
      await tx.novelArtifactDecision.deleteMany({
        where: { artifact: { runId: { in: [...params.runIds] } } },
      });
      await tx.novelArtifactRevision.deleteMany({ where: { runId: { in: [...params.runIds] } } });
      await tx.novelArtifact.deleteMany({ where: { runId: { in: [...params.runIds] } } });
      await tx.novelAgentCall.deleteMany({ where: { runId: { in: [...params.runIds] } } });
      await tx.novelRunStep.deleteMany({ where: { runId: { in: [...params.runIds] } } });
      await tx.novelRun.deleteMany({ where: { id: { in: [...params.runIds] } } });
      // 摘要把版本作为外键，版本又把候选作为外键：
      // 顺序必须是 摘要 → 版本 → 候选 → 合同。
      await tx.chapterSummary.deleteMany({ where: { workId: workIds } });
      await tx.chapterVersion.deleteMany({ where: { workId: workIds } });
      await tx.chapterCandidate.deleteMany({ where: { workId: workIds } });
      await tx.chapterContract.deleteMany({ where: { workId: workIds } });
      await tx.generationTask.deleteMany({ where: { workId: workIds } });
      await tx.chapter.deleteMany({ where: { workId: workIds } });
      await tx.workSetting.deleteMany({ where: { workId: workIds } });
      await tx.work.deleteMany({ where: { id: workIds } });
      for (const table of CLEANUP_TABLES) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
      }
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
}

/** 在测试库内临时关闭 USER 触发器执行一次写入（仅用于漂移构造）。 */
export async function tamperWithDisabledTriggers(
  client: PrismaClient,
  tables: readonly string[],
  action: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<void> {
  await client.$transaction(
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

/** Composer mock 输出（测试里复用正式实现，不复制业务规则）。 */
export function composerMockProvider() {
  return createNovelChapterComposerMockProvider();
}

export type { Prisma };
