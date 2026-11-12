import type { PrismaClient } from '@novel/db';

/**
 * C1-B-D-C-H-C-A Story Bible 结构编辑 E2E 的测试夹具。
 *
 * - 只通过正式服务（`@novel/workflow`）与 Prisma 写入种子数据，
 *   不新增任何生产测试后门；
 * - Work 由作者通过正式 `POST /api/works` 创建，本夹具只负责
 *   「七类 approved 链 → 一次性绑定 → Story Bible v1 投影」；
 * - 为了让结构编辑用例有稳定的小数据集，投影后追加：
 *   - v1 追加一个 XSS fixture 节点（只读渲染用例，不经 API 保存）；
 *   - v2 用固定的 5 个节点替换投影节点集（编辑用例的稳定基线）；
 * - 不写正文 / Entity / WorkSetting，不触碰其它 Work。
 */

const FIXTURE_LOCK_OWNER = 'story-bible-e2e';

/** XSS fixture：只允许经数据库种入，服务端 API 会拒绝主动内容。 */
export const XSS_FIXTURE_TITLE = '<img src=x onerror="window.__xss=1">危险标题';
export const XSS_FIXTURE_BODY = '<script>window.__xss=2</script>正文';

/** v2 固定节点集：两个根、两个子节点 + 一个跨组子节点。 */
export const FIXTURE_NODES = [
  {
    nodeType: 'world_overview',
    nodeKey: 'world_root',
    parentKey: null,
    ordinal: 0,
    title: '世界总览',
    body: '世界正文',
    metadata: { note: 'keep-me' },
  },
  {
    nodeType: 'character',
    nodeKey: 'char_a',
    parentKey: 'world_root',
    ordinal: 0,
    title: '人物甲',
    body: '人物甲正文',
    metadata: { rank: 1 },
  },
  {
    nodeType: 'character',
    nodeKey: 'char_b',
    parentKey: 'world_root',
    ordinal: 1,
    title: '人物乙',
    body: '人物乙正文',
    metadata: {},
  },
  {
    nodeType: 'plot',
    nodeKey: 'plot_root',
    parentKey: null,
    ordinal: 1,
    title: '剧情总览',
    body: '剧情正文',
    metadata: {},
  },
  {
    nodeType: 'scene',
    nodeKey: 'plot_child',
    parentKey: 'plot_root',
    ordinal: 0,
    title: '场景一',
    body: '场景正文',
    metadata: {},
  },
] as const;

/** 宿主机连接串自检与客户端创建（沿用既有 E2E 约定）。 */
export async function openE2EDatabase(): Promise<PrismaClient> {
  const raw = process.env['DATABASE_URL'];
  if (raw === undefined || raw.trim() === '') {
    throw new Error(
      'E2E 直连数据库需要 DATABASE_URL（宿主机连接串：postgresql://…@127.0.0.1:5433/novel_e2e_<run_id>）',
    );
  }
  const url = new URL(raw);
  if (url.hostname === 'postgres') {
    throw new Error(
      'DATABASE_URL 不能使用容器内主机名 postgres：Playwright 运行在宿主机上，请改为 127.0.0.1',
    );
  }
  const database = url.pathname.replace(/^\//, '');
  if (database === '' || database === 'novel') {
    throw new Error(
      `DATABASE_URL 不能指向默认库 ${database === '' ? '(空)' : database}：E2E 必须使用独立的 novel_e2e_ 库`,
    );
  }
  const { createPrismaClient } = await import('@novel/db');
  return createPrismaClient({ connectionString: raw });
}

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

export interface StoryBibleFixture {
  readonly runId: string;
  readonly bindingId: string;
  readonly storyBibleId: string;
}

/**
 * 造七类 approved 链 → 绑定 Work → 投影 v1 → 追加 XSS fixture 与固定 v2。
 *
 * 必须由测试持有 run 锁（本夹具内完成），且调用方需保证该 run 不会被
 * 后台 Worker 接管（E2E 在独立段中停掉 Worker 后执行）。
 */
export async function seedStoryBibleFixture(
  db: PrismaClient,
  input: { readonly authorId: string; readonly workId: string },
): Promise<StoryBibleFixture> {
  const workflow = await import('@novel/workflow');
  const { authorId, workId } = input;

  const run = await workflow.startNovelRun(db, {
    authorId,
    requestText: '写一部海边小镇悬疑成长长篇的设定集。',
  });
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

  const binding = await workflow.bindNovelRunToWorkCore(db, {
    authorId,
    runId: run.runId,
    workId,
  });
  const projected = await workflow.projectStoryBibleV1(db, {
    authorId,
    bindingId: binding.bindingId,
  });

  await seedFixtureVersions(db, projected.storyBibleId);

  return {
    runId: run.runId,
    bindingId: binding.bindingId,
    storyBibleId: projected.storyBibleId,
  };
}

/**
 * v1 追加 XSS 节点；v2 用固定节点集替换。
 *
 * 两步都在事务内完成，让 current_version = MAX(version_no) 的延迟约束在
 * 提交时看到一致状态；节点 append-only，故只做 INSERT。
 */
async function seedFixtureVersions(db: PrismaClient, storyBibleId: string): Promise<void> {
  const v1 = await db.storyBibleVersion.findUniqueOrThrow({
    where: { storyBibleId_versionNo: { storyBibleId, versionNo: 1 } },
  });
  await db.$transaction(
    async (tx) => {
      await tx.storyBibleNode.create({
        data: {
          storyBibleId,
          versionNo: 1,
          nodeType: 'concept',
          nodeKey: 'xss_fixture',
          parentKey: null,
          ordinal: 90,
          title: XSS_FIXTURE_TITLE,
          body: XSS_FIXTURE_BODY,
          metadata: {},
        },
      });
      await tx.storyBibleVersion.create({
        data: {
          storyBibleId,
          versionNo: 2,
          conceptArtifactId: v1.conceptArtifactId,
          conceptRevisionNo: v1.conceptRevisionNo,
          worldArtifactId: v1.worldArtifactId,
          worldRevisionNo: v1.worldRevisionNo,
          charactersArtifactId: v1.charactersArtifactId,
          charactersRevisionNo: v1.charactersRevisionNo,
          plotArtifactId: v1.plotArtifactId,
          plotRevisionNo: v1.plotRevisionNo,
          masterOutlineArtifactId: v1.masterOutlineArtifactId,
          masterOutlineRevisionNo: v1.masterOutlineRevisionNo,
          volumeOutlineArtifactId: v1.volumeOutlineArtifactId,
          volumeOutlineRevisionNo: v1.volumeOutlineRevisionNo,
          chapterOutlineArtifactId: v1.chapterOutlineArtifactId,
          chapterOutlineRevisionNo: v1.chapterOutlineRevisionNo,
          sourceDigest: 'f'.repeat(64),
        },
      });
      for (const node of FIXTURE_NODES) {
        await tx.storyBibleNode.create({
          data: {
            storyBibleId,
            versionNo: 2,
            nodeType: node.nodeType,
            nodeKey: node.nodeKey,
            parentKey: node.parentKey,
            ordinal: node.ordinal,
            title: node.title,
            body: node.body,
            metadata: node.metadata,
          },
        });
      }
      await tx.storyBible.update({
        where: { id: storyBibleId },
        data: { currentVersion: 2 },
      });
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
}
