/**
 * 规划 run → Work 一次性绑定核心测试（C1-B-D-A）。
 *
 * 覆盖：
 * - completed run + approved chapter_outline 当前 revision + 同作者 Work → 绑定成功，
 *   且不改 run / Work / artifact / 正文（零副作用）；
 * - 同一请求幂等；run 已绑定不能改绑；Work 已绑定不能复用；
 * - run 未完成、chapter_outline 未批准、只有 approved volume_outline → 依赖错误；
 * - 跨作者 / 不存在 / 畸形 Work → 统一 404，不产生行；
 * - 并发抢同一 Work 只有一个成功；并发同请求只产生一行；
 * - UPDATE / DELETE 被数据库拒绝；
 * - 绑定读取只对当前作者可见，跨作者 / 不存在统一 404。
 */

import { randomUUID } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { describe, expect, it, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';

import {
  bindNovelRunToWorkCore,
  readNovelRunWorkBinding,
  readWorkBindingByRun,
} from '../src/novel/work-binding-service.js';
import { cleanupUser, closeTestDb, createTestUser, createTestWork, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId: string;
let otherAuthorId: string;
const createdRuns: string[] = [];
const createdWorks: string[] = [];

interface SeedChainOptions {
  readonly status?: string;
  readonly chapterStatus?: 'approved' | 'pending_approval' | 'draft';
  readonly withChapter?: boolean;
}

interface SeedChainResult {
  readonly runId: string;
  readonly chapterArtifactId: string | null;
  readonly chapterRevisionNo: number | null;
}

const BINDING_TABLES = [
  'novel_run_work_bindings',
  'novel_artifact_decisions',
  'novel_artifact_revisions',
  'novel_artifacts',
  'novel_runs',
] as const;

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
  otherAuthorId = (await createTestUser(db, 'author')).id;
});

beforeEach(() => {
  createdRuns.length = 0;
  createdWorks.length = 0;
});

afterEach(async () => {
  if (createdRuns.length === 0 && createdWorks.length === 0) {
    return;
  }
  await db.$transaction(
    async (tx) => {
      for (const table of BINDING_TABLES) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      const authors = { in: [authorId, otherAuthorId] };
      await tx.novelRunWorkBinding.deleteMany({ where: { authorId: authors } });
      await tx.novelArtifactDecision.deleteMany({
        where: { artifact: { runId: { in: createdRuns } } },
      });
      await tx.novelArtifactRevision.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelArtifact.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelAgentCall.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelRunStep.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelRun.deleteMany({ where: { id: { in: createdRuns } } });
      for (const table of BINDING_TABLES) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
      }
      await tx.work.deleteMany({ where: { authorId: authors } });
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
});

afterAll(async () => {
  await cleanupUser(db, otherAuthorId);
  await cleanupUser(db, authorId);
  await closeTestDb();
});

async function createWork(owner = authorId): Promise<string> {
  const work = await createTestWork(db, owner);
  createdWorks.push(work.id);
  return work.id;
}

interface SeededArtifact {
  readonly artifactId: string;
  readonly revisionNo: number;
}

/** 直接落一条 approved artifact（真实表 + 真实触发器，不调用 Agent）。 */
async function seedApprovedArtifact(
  tx: Prisma.TransactionClient,
  input: {
    readonly runId: string;
    readonly authorId: string;
    readonly artifactType: string;
    readonly schemaVersion: string;
    readonly sourceAgent: string;
    readonly dependsOn?: SeededArtifact;
    readonly status?: 'approved' | 'pending_approval' | 'draft';
  },
): Promise<SeededArtifact> {
  const artifact = await tx.novelArtifact.create({
    data: {
      runId: input.runId,
      authorId: input.authorId,
      artifactType: input.artifactType,
      status: 'draft',
      currentRevision: 1,
    },
    select: { id: true },
  });
  await tx.novelArtifactRevision.create({
    data: {
      artifactId: artifact.id,
      runId: input.runId,
      authorId: input.authorId,
      revisionNo: 1,
      schemaVersion: input.schemaVersion,
      content: { note: `${input.artifactType}-fixture` },
      sourceAgent: input.sourceAgent,
      sourceAgentVersion: '1.0.0',
      dependsOnArtifactId: input.dependsOn?.artifactId ?? null,
      dependsOnRevisionNo: input.dependsOn?.revisionNo ?? null,
    },
  });
  const status = input.status ?? 'approved';
  if (status === 'draft') {
    return { artifactId: artifact.id, revisionNo: 1 };
  }
  await tx.novelArtifact.update({
    where: { id: artifact.id },
    data: { status: 'pending_approval' },
  });
  if (status === 'pending_approval') {
    return { artifactId: artifact.id, revisionNo: 1 };
  }
  await tx.novelArtifactDecision.create({
    data: {
      artifactId: artifact.id,
      revisionNo: 1,
      authorId: input.authorId,
      decision: 'approved',
    },
  });
  await tx.novelArtifact.update({
    where: { id: artifact.id },
    data: { status: 'approved' },
  });
  return { artifactId: artifact.id, revisionNo: 1 };
}

/**
 * 造一条真实合法的候选链：Concept → World → Characters → Plot → Master →
 * Volume →（可选）Chapter。只用于绑定测试夹具，不验证候选语义。
 */
async function seedChain(options: SeedChainOptions = {}): Promise<SeedChainResult> {
  const run = await db.novelRun.create({
    data: {
      authorId,
      status: options.status ?? 'completed',
      completedAt:
        options.status === undefined || options.status === 'completed' ? new Date() : null,
      requestText: 'C1-B-D-A 测试：写一个悬疑向的东方玄幻长篇。',
    },
    select: { id: true },
  });
  createdRuns.push(run.id);

  const seededChapter: SeededArtifact[] = [];
  await db.$transaction(
    async (tx) => {
      const concept = await seedApprovedArtifact(tx, {
        runId: run.id,
        authorId,
        artifactType: 'concept',
        schemaVersion: 'concept@1.0.0',
        sourceAgent: 'novel.concept',
      });
      const world = await seedApprovedArtifact(tx, {
        runId: run.id,
        authorId,
        artifactType: 'world',
        schemaVersion: 'world@1.0.0',
        sourceAgent: 'novel.world',
        dependsOn: concept,
      });
      const characters = await seedApprovedArtifact(tx, {
        runId: run.id,
        authorId,
        artifactType: 'characters',
        schemaVersion: 'characters@1.0.0',
        sourceAgent: 'novel.characters',
        dependsOn: world,
      });
      const plot = await seedApprovedArtifact(tx, {
        runId: run.id,
        authorId,
        artifactType: 'plot',
        schemaVersion: 'plot@1.0.0',
        sourceAgent: 'novel.plot',
        dependsOn: characters,
      });
      const master = await seedApprovedArtifact(tx, {
        runId: run.id,
        authorId,
        artifactType: 'master_outline',
        schemaVersion: 'master_outline@1.0.0',
        sourceAgent: 'novel.outline.master',
        dependsOn: plot,
      });
      const volume = await seedApprovedArtifact(tx, {
        runId: run.id,
        authorId,
        artifactType: 'volume_outline',
        schemaVersion: 'volume_outline@1.0.0',
        sourceAgent: 'novel.outline.volume',
        dependsOn: master,
      });
      if (options.withChapter !== false) {
        seededChapter.push(
          await seedApprovedArtifact(tx, {
            runId: run.id,
            authorId,
            artifactType: 'chapter_outline',
            schemaVersion: 'chapter_outline@1.0.0',
            sourceAgent: 'novel.outline.chapter',
            dependsOn: volume,
            status: options.chapterStatus ?? 'approved',
          }),
        );
      }
    },
    { maxWait: 15_000, timeout: 30_000 },
  );

  const chapter = seededChapter[0] ?? null;
  return {
    runId: run.id,
    chapterArtifactId: chapter?.artifactId ?? null,
    chapterRevisionNo: chapter?.revisionNo ?? null,
  };
}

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

async function bindingCount(runId: string): Promise<number> {
  return db.novelRunWorkBinding.count({ where: { runId } });
}

describe('bindNovelRunToWorkCore', () => {
  it('completed run + approved chapter_outline + 同作者 Work：绑定成功且零副作用', async () => {
    const workId = await createWork();
    const chain = await seedChain();
    const before = await db.novelRun.findUniqueOrThrow({
      where: { id: chain.runId },
      select: { status: true, updatedAt: true, stateVersion: true, stepCount: true },
    });
    const workBefore = await db.work.findUniqueOrThrow({
      where: { id: workId },
      select: { title: true, updatedAt: true },
    });

    const binding = await bindNovelRunToWorkCore(db, {
      authorId,
      runId: chain.runId,
      workId,
    });

    expect(binding.bindingId).toMatch(/^[0-9a-f-]{36}$/);
    expect(binding.runId).toBe(chain.runId);
    expect(binding.authorId).toBe(authorId);
    expect(binding.workId).toBe(workId);
    expect(binding.chapterOutlineArtifactId).toBe(chain.chapterArtifactId);
    expect(binding.chapterOutlineRevisionNo).toBe(chain.chapterRevisionNo);
    expect(binding.boundAt).toBeInstanceOf(Date);
    expect(binding.deduplicated).toBe(false);

    expect(await bindingCount(chain.runId)).toBe(1);

    const runAfter = await db.novelRun.findUniqueOrThrow({
      where: { id: chain.runId },
      select: { status: true, updatedAt: true, stateVersion: true, stepCount: true },
    });
    expect(runAfter).toEqual(before);

    const workAfter = await db.work.findUniqueOrThrow({
      where: { id: workId },
      select: { title: true, updatedAt: true },
    });
    expect(workAfter).toEqual(workBefore);

    const artifact = await db.novelArtifact.findUniqueOrThrow({
      where: { id: chain.chapterArtifactId as string },
      select: { workId: true, status: true, currentRevision: true },
    });
    expect(artifact).toEqual({ workId: null, status: 'approved', currentRevision: 1 });

    // 不创建章节、不写正文 / 实体
    expect(await db.chapter.count({ where: { workId } })).toBe(0);
    expect(await db.chapterVersion.count({ where: { workId } })).toBe(0);
    expect(await db.entity.count({ where: { workId } })).toBe(0);
  });

  it('同一 run + 同一 Work 重复调用幂等：只保留一行且返回同一 bindingId', async () => {
    const workId = await createWork();
    const chain = await seedChain();

    const first = await bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId });
    const second = await bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId });

    expect(second.bindingId).toBe(first.bindingId);
    expect(second.deduplicated).toBe(true);
    expect(await bindingCount(chain.runId)).toBe(1);
  });

  it('同一 run 改绑另一个 Work：NOVEL_RUN_ALREADY_BOUND，不新增行', async () => {
    const firstWorkId = await createWork();
    const secondWorkId = await createWork();
    const chain = await seedChain();

    await bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId: firstWorkId });
    await expectAuthError(
      bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId: secondWorkId }),
      'NOVEL_RUN_ALREADY_BOUND',
    );
    expect(await bindingCount(chain.runId)).toBe(1);
    expect(await db.novelRunWorkBinding.count({ where: { workId: secondWorkId } })).toBe(0);
  });

  it('同一 Work 被另一个 completed run 复用：WORK_ALREADY_BOUND，不新增行', async () => {
    const workId = await createWork();
    const first = await seedChain();
    const second = await seedChain();

    await bindNovelRunToWorkCore(db, { authorId, runId: first.runId, workId });
    await expectAuthError(
      bindNovelRunToWorkCore(db, { authorId, runId: second.runId, workId }),
      'WORK_ALREADY_BOUND',
    );
    expect(await db.novelRunWorkBinding.count({ where: { workId } })).toBe(1);
    expect(await bindingCount(second.runId)).toBe(0);
  });

  it('run 未完成：NOVEL_RUN_NOT_COMPLETED，不产生绑定', async () => {
    const workId = await createWork();
    const chain = await seedChain({ status: 'waiting_approval', withChapter: false });

    await expectAuthError(
      bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId }),
      'NOVEL_RUN_NOT_COMPLETED',
    );
    expect(await bindingCount(chain.runId)).toBe(0);
  });

  it('chapter_outline 仅 pending_approval：NOVEL_ARTIFACT_DEPENDENCY_REQUIRED', async () => {
    const workId = await createWork();
    const chain = await seedChain({ chapterStatus: 'pending_approval' });

    await expectAuthError(
      bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId }),
      'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED',
    );
    expect(await bindingCount(chain.runId)).toBe(0);
  });

  it('chapter_outline 推进到 revision 2 后：旧 revision 绑定被数据库拒绝', async () => {
    const workId = await createWork();
    const chain = await seedChain({ chapterStatus: 'pending_approval' });
    const artifactId = chain.chapterArtifactId as string;
    const volume = await db.novelArtifact.findFirstOrThrow({
      where: { runId: chain.runId, artifactType: 'volume_outline' },
      select: { id: true, currentRevision: true },
    });

    await db.$transaction(async (tx) => {
      await tx.novelArtifactDecision.create({
        data: { artifactId, revisionNo: 1, authorId, decision: 'rejected' },
      });
      await tx.novelArtifact.update({ where: { id: artifactId }, data: { status: 'rejected' } });
    });

    await db.$transaction(async (tx) => {
      await tx.novelArtifactRevision.create({
        data: {
          artifactId,
          runId: chain.runId,
          authorId,
          revisionNo: 2,
          schemaVersion: 'chapter_outline@1.0.0',
          content: { note: 'chapter_outline-rev2-fixture' },
          sourceAgent: 'novel.outline.chapter',
          sourceAgentVersion: '1.0.0',
          dependsOnArtifactId: volume.id,
          dependsOnRevisionNo: volume.currentRevision,
        },
      });
      await tx.novelArtifact.update({
        where: { id: artifactId },
        data: { status: 'draft', currentRevision: 2 },
      });
    });

    // 当前 revision 2 仍是 draft：服务层拒绝，不会退回去绑定旧的 revision 1
    await expectAuthError(
      bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId }),
      'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED',
    );
    expect(await bindingCount(chain.runId)).toBe(0);

    // 即使绕过服务层直接插旧 revision，数据库 INSERT guard 也会拒绝
    await expect(
      db.novelRunWorkBinding.create({
        data: {
          runId: chain.runId,
          authorId,
          workId,
          chapterOutlineArtifactId: artifactId,
          chapterOutlineRevisionNo: 1,
        },
      }),
    ).rejects.toThrow();
    expect(await bindingCount(chain.runId)).toBe(0);
  });

  it('只有 approved volume_outline、没有 chapter_outline：依赖错误且不绑定', async () => {
    const workId = await createWork();
    const chain = await seedChain({ withChapter: false });

    await expectAuthError(
      bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId }),
      'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED',
    );
    expect(await bindingCount(chain.runId)).toBe(0);
  });

  it('Work 属于其他作者：统一 WORK_NOT_FOUND，不产生绑定', async () => {
    const foreignWorkId = await createWork(otherAuthorId);
    const chain = await seedChain();

    await expectAuthError(
      bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId: foreignWorkId }),
      'WORK_NOT_FOUND',
    );
    expect(await bindingCount(chain.runId)).toBe(0);
  });

  it('Work 行已不存在（works 表无软删列）：统一 WORK_NOT_FOUND', async () => {
    const chain = await seedChain();
    const missingWorkId = randomUUID();

    await expectAuthError(
      bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId: missingWorkId }),
      'WORK_NOT_FOUND',
    );
    expect(await bindingCount(chain.runId)).toBe(0);
  });

  it('两个 run 并发抢同一 Work：只有一个成功，另一个 WORK_ALREADY_BOUND', async () => {
    const workId = await createWork();
    const first = await seedChain();
    const second = await seedChain();

    const results = await Promise.allSettled([
      bindNovelRunToWorkCore(db, { authorId, runId: first.runId, workId }),
      bindNovelRunToWorkCore(db, { authorId, runId: second.runId, workId }),
    ]);

    const fulfilled = results.filter((item) => item.status === 'fulfilled');
    const rejected = results.filter(
      (item): item is PromiseRejectedResult => item.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(AuthError);
    expect((rejected[0]?.reason as AuthError).code).toBe('WORK_ALREADY_BOUND');
    expect(await db.novelRunWorkBinding.count({ where: { workId } })).toBe(1);
  });

  it('数据库唯一约束拒绝同一 Work 的第二行（绕过服务层幂等检查）', async () => {
    const workId = await createWork();
    const first = await seedChain();
    const second = await seedChain();

    await bindNovelRunToWorkCore(db, { authorId, runId: first.runId, workId });
    await expect(
      db.novelRunWorkBinding.create({
        data: {
          runId: second.runId,
          authorId,
          workId,
          chapterOutlineArtifactId: second.chapterArtifactId as string,
          chapterOutlineRevisionNo: second.chapterRevisionNo as number,
        },
      }),
    ).rejects.toThrow();
    expect(await db.novelRunWorkBinding.count({ where: { workId } })).toBe(1);
  });

  it('并发同一 run + 同一 Work：只产生一行，另一次幂等命中', async () => {
    const workId = await createWork();
    const chain = await seedChain();

    const [first, second] = await Promise.all([
      bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId }),
      bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId }),
    ]);

    expect(first.bindingId).toBe(second.bindingId);
    expect([first.deduplicated, second.deduplicated].sort()).toEqual([false, true]);
    expect(await bindingCount(chain.runId)).toBe(1);
  });

  it('绑定行 UPDATE / DELETE 被数据库拒绝，原行保持不可变', async () => {
    const workId = await createWork();
    const otherWorkId = await createWork();
    const chain = await seedChain();
    const binding = await bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId });

    await expect(
      db.novelRunWorkBinding.update({
        where: { id: binding.bindingId },
        data: { workId: otherWorkId },
      }),
    ).rejects.toThrow();
    await expect(
      db.novelRunWorkBinding.delete({ where: { id: binding.bindingId } }),
    ).rejects.toThrow();

    const row = await db.novelRunWorkBinding.findUniqueOrThrow({
      where: { id: binding.bindingId },
      select: { workId: true, chapterOutlineRevisionNo: true },
    });
    expect(row).toEqual({ workId, chapterOutlineRevisionNo: 1 });
  });

  it('读取绑定只对当前作者可见：跨作者 / 不存在统一 404', async () => {
    const workId = await createWork();
    const chain = await seedChain();
    const binding = await bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId });

    const byId = await readNovelRunWorkBinding(db, { authorId, bindingId: binding.bindingId });
    const byRun = await readWorkBindingByRun(db, { authorId, runId: chain.runId });
    expect(byId.bindingId).toBe(binding.bindingId);
    expect(byRun).toEqual(byId);

    await expectAuthError(
      readNovelRunWorkBinding(db, { authorId: otherAuthorId, bindingId: binding.bindingId }),
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
    await expectAuthError(
      readWorkBindingByRun(db, { authorId: otherAuthorId, runId: chain.runId }),
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
    await expectAuthError(
      readNovelRunWorkBinding(db, { authorId, bindingId: randomUUID() }),
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
  });

  it('畸形 UUID：统一 404，不产生绑定', async () => {
    const workId = await createWork();
    const chain = await seedChain();

    await expectAuthError(
      bindNovelRunToWorkCore(db, { authorId, runId: 'not-a-uuid', workId }),
      'NOVEL_RUN_NOT_FOUND',
    );
    await expectAuthError(
      bindNovelRunToWorkCore(db, { authorId, runId: chain.runId, workId: 'not-a-uuid' }),
      'WORK_NOT_FOUND',
    );
    await expectAuthError(
      readNovelRunWorkBinding(db, { authorId, bindingId: 'not-a-uuid' }),
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
    await expectAuthError(
      readWorkBindingByRun(db, { authorId, runId: 'not-a-uuid' }),
      'NOVEL_RUN_NOT_FOUND',
    );
    expect(await bindingCount(chain.runId)).toBe(0);
  });
});
