import type { PrismaClient } from '@novel/db';

import { openE2EDatabase } from './story-bible-fixture.js';

/**
 * C1-B-D-D-D-D Work 绑定初始化 E2E 的测试夹具。
 *
 * - 只通过正式服务（`@novel/workflow`）与 Prisma 写入种子数据，
 *   不新增任何生产测试后门；
 * - Work 由作者通过正式 `POST /api/works` 创建，本夹具只负责
 *   「七类 approved 链 → completed run」，以及可选的「一次性绑定 + Story Bible v1」；
 * - run 全程持锁（running + lease），避免后台 Worker 抢占种子数据；
 * - 不写正文 / Entity / WorkSetting，不触碰其它 Work。
 */

const FIXTURE_LOCK_OWNER = 'novel-binding-e2e';

/** 夹具写入的 run 目标文本：E2E 用它断言页面 / URL / storage 不回显 prompt。 */
export const BINDING_REQUEST_TEXT = '写一部海边小镇悬疑成长长篇的设定集。';

/** 宿主机连接串自检与客户端创建（沿用既有 E2E 约定）。 */
export { openE2EDatabase };

/** 把 queued run 拿回 running 并持锁，避免后台 Worker 抢占种子数据。 */
async function holdRun(db: PrismaClient, runId: string): Promise<void> {
  const run = await db.novelRun.findUniqueOrThrow({ where: { id: runId } });
  if (run.status !== 'queued') {
    return;
  }
  await db.novelRun.update({
    where: { id: runId },
    data: {
      status: 'running',
      stateVersion: run.stateVersion + 1,
      lockedBy: FIXTURE_LOCK_OWNER,
      leaseUntil: new Date(Date.now() + 60 * 60_000),
      heartbeatAt: new Date(),
    },
  });
}

/** 规划链完成后把 run 置为 completed，满足一次性绑定前置。 */
async function markRunCompleted(db: PrismaClient, runId: string): Promise<void> {
  const run = await db.novelRun.findUniqueOrThrow({ where: { id: runId } });
  if (run.status === 'queued') {
    await db.novelRun.update({
      where: { id: runId },
      data: {
        status: 'running',
        stateVersion: run.stateVersion + 1,
        lockedBy: FIXTURE_LOCK_OWNER,
        leaseUntil: new Date(Date.now() + 60_000),
        heartbeatAt: new Date(),
      },
    });
  }
  const running = await db.novelRun.findUniqueOrThrow({ where: { id: runId } });
  if (running.status === 'running' || running.status === 'waiting_approval') {
    await db.novelRun.update({
      where: { id: runId },
      data: {
        status: 'completed',
        stateVersion: running.stateVersion + 1,
        completedAt: new Date(),
        lockedBy: null,
        leaseUntil: null,
        heartbeatAt: null,
      },
    });
  }
}

export interface PlanningRunFixture {
  readonly runId: string;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
}

/**
 * 造七类 approved 链并把 run 置为 completed（未绑定）。
 *
 * 调用方需保证该 run 不会被后台 Worker 接管（E2E 在独立段中停掉 Worker 后执行）。
 */
export async function seedCompletedPlanningRun(
  db: PrismaClient,
  input: { readonly authorId: string; readonly requestText?: string },
): Promise<PlanningRunFixture> {
  const workflow = await import('@novel/workflow');
  const { authorId, requestText = BINDING_REQUEST_TEXT } = input;

  const run = await workflow.startNovelRun(db, { authorId, requestText });
  await holdRun(db, run.runId);

  const latestRun = async (): Promise<{ stateVersion: number }> =>
    db.novelRun.findUniqueOrThrow({ where: { id: run.runId }, select: { stateVersion: true } });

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
      await workflow.requestConceptApproval(db, requestInput);
    } else if (artifactType === 'world') {
      await workflow.requestWorldApproval(db, requestInput);
    } else if (artifactType === 'characters') {
      await workflow.requestCharactersApproval(db, requestInput);
    } else if (artifactType === 'plot') {
      await workflow.requestPlotApproval(db, requestInput);
    } else if (artifactType === 'master_outline') {
      await workflow.requestMasterOutlineApproval(db, requestInput);
    } else if (artifactType === 'volume_outline') {
      await workflow.requestVolumeOutlineApproval(db, requestInput);
    } else if (artifactType === 'chapter_outline') {
      await workflow.requestChapterOutlineApproval(db, requestInput);
    }
    await workflow.decideArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: artifact.id,
      expectedRunVersion: (await latestRun()).stateVersion,
      revisionNo: artifact.currentRevision,
      decision: 'approved',
    });
    await holdRun(db, run.runId);
  };

  await workflow.createConceptCandidate(db, {
    authorId,
    runId: run.runId,
    provider: workflow.createNovelMockProvider({ coordinatorMode: 'concept' }),
  });
  await approveLatest('concept');

  await workflow.createWorldCandidate(db, {
    authorId,
    runId: run.runId,
    provider: workflow.createNovelMockProvider({ coordinatorMode: 'world' }),
  });
  await approveLatest('world');

  await workflow.createCharactersCandidate(db, {
    authorId,
    runId: run.runId,
    provider: workflow.createNovelMockProvider({ coordinatorMode: 'characters' }),
  });
  await approveLatest('characters');

  await workflow.createPlotCandidate(db, {
    authorId,
    runId: run.runId,
    provider: workflow.createNovelMockProvider({ coordinatorMode: 'plot' }),
  });
  await approveLatest('plot');

  await workflow.createMasterOutlineCandidate(db, {
    authorId,
    runId: run.runId,
    provider: workflow.createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('master_outline');

  await workflow.createVolumeOutlineCandidate(db, {
    authorId,
    runId: run.runId,
    provider: workflow.createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('volume_outline');

  await workflow.createChapterOutlineCandidate(db, {
    authorId,
    runId: run.runId,
    provider: workflow.createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('chapter_outline');

  await markRunCompleted(db, run.runId);

  const chapterOutline = await db.novelArtifact.findFirstOrThrow({
    where: { runId: run.runId, artifactType: 'chapter_outline' },
    select: { id: true, currentRevision: true },
  });

  return {
    runId: run.runId,
    chapterOutlineArtifactId: chapterOutline.id,
    chapterOutlineRevisionNo: chapterOutline.currentRevision,
  };
}

/** 造一个仍处于 running 的 run（只用于「未完成只显示等待文案」）。 */
export async function seedUnfinishedPlanningRun(
  db: PrismaClient,
  input: { readonly authorId: string },
): Promise<string> {
  const workflow = await import('@novel/workflow');
  const run = await workflow.startNovelRun(db, {
    authorId: input.authorId,
    requestText: BINDING_REQUEST_TEXT,
  });
  await holdRun(db, run.runId);
  return run.runId;
}

export interface BoundPlanningRunFixture extends PlanningRunFixture {
  readonly bindingId: string;
  readonly storyBibleId: string;
}

/**
 * 造 completed run 并预先完成「一次性绑定 + Story Bible v1 投影」。
 *
 * Story Bible v1 投影让绑定摘要里的入口可真实打开，而不是只断言 href。
 */
export async function seedBoundPlanningRun(
  db: PrismaClient,
  input: { readonly authorId: string; readonly workId: string },
): Promise<BoundPlanningRunFixture> {
  const workflow = await import('@novel/workflow');
  const seeded = await seedCompletedPlanningRun(db, { authorId: input.authorId });
  const binding = await workflow.bindNovelRunToWorkCore(db, {
    authorId: input.authorId,
    runId: seeded.runId,
    workId: input.workId,
  });
  const projected = await workflow.projectStoryBibleV1(db, {
    authorId: input.authorId,
    bindingId: binding.bindingId,
  });
  return { ...seeded, bindingId: binding.bindingId, storyBibleId: projected.storyBibleId };
}
