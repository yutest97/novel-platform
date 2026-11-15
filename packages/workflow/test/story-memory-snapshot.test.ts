/**
 * C1-D-A：Work 级 Story Memory 只读快照（真实 PostgreSQL）。
 *
 * 覆盖卡内 12 类情形：
 * 1. header / 版本 / 节点 / 七类 source refs 与 DB 一致；
 * 2. accepted facts 进入，rejected / 未决定不进入；
 * 3. 非当前最新正式版本的 fact 不进入；
 * 4. 未定稿章节的摘要 / fact 不进入；
 * 5. 旧摘要不进入，当前版本摘要命中；
 * 6. 跨 Work fact 不泄漏；
 * 7. 章节 / 节点 / fact 稳定排序（chapterNo / createdAt / candidateId）；
 * 8. 数量超限显式 truncated，且截断章节的 fact 不出现；
 * 9. 截断稳定、可重复、clamp 到上限且无重复；
 * 10. Story Bible 当前版本 / source refs 损坏 → dependency invalid；
 * 11. 跨作者 / Work 不存在 / 无 Story Bible / 非法 id → 稳定 404；
 * 12. 零写入 + 白名单 DTO 不泄漏 prompt / raw / Key / 正文 / 租约。
 */

import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { saveHumanChapterVersion } from '../src/chapter/human.js';
import {
  buildStoryMemorySnapshot,
  MAX_STORY_MEMORY_CHAPTERS,
  STORY_MEMORY_SOURCE_KEYS,
} from '../src/novel/story-memory-snapshot.js';
import {
  C1_LONG_TEXT,
  cleanupC1,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from './helpers/c1-work.js';
import { cleanupWork, closeTestDb, createTestUser, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId = '';
const chains: C1WorkChain[] = [];
const extraWorkIds: string[] = [];

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
});

afterEach(async () => {
  for (const chain of chains) {
    await cleanupFacts([chain.workId]);
  }
  await cleanupC1(db, {
    runIds: chains.map((chain) => chain.runId),
    workIds: chains.map((chain) => chain.workId),
  });
  for (const workId of extraWorkIds) {
    await cleanupWork(db, workId);
  }
  chains.length = 0;
  extraWorkIds.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

async function newChain(): Promise<C1WorkChain> {
  const chain = await seedC1Work(db, authorId);
  chains.push(chain);
  return chain;
}

/** fact 表 append-only，清理时显式关闭触发器。 */
async function cleanupFacts(workIds: readonly string[]): Promise<void> {
  if (workIds.length === 0) {
    return;
  }
  const tables = ['chapter_fact_decisions', 'chapter_fact_candidates', 'chapter_fact_runs'];
  await db.$transaction(
    async (tx) => {
      for (const table of tables) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      try {
        await tx.chapterFactDecision.deleteMany({ where: { workId: { in: [...workIds] } } });
        await tx.chapterFactCandidate.deleteMany({ where: { workId: { in: [...workIds] } } });
        await tx.chapterFactRun.deleteMany({ where: { workId: { in: [...workIds] } } });
      } finally {
        for (const table of tables) {
          await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
        }
      }
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
}

interface SeededChapter {
  readonly chapterId: string;
  readonly chapterNo: number;
  readonly versionId: string;
  readonly versionNo: number;
}

/**
 * 建章节 + 一版正式版本；`finalized` 在版本与摘要都写完后统一设置，
 * 因为人工保存会把章节状态推回 `in_review`。
 */
async function createChapter(
  chain: C1WorkChain,
  chapterNo: number,
  options: { readonly content?: string } = {},
): Promise<SeededChapter> {
  const chapter = await db.chapter.create({
    data: { workId: chain.workId, chapterNo, title: `第${chapterNo}章` },
    select: { id: true },
  });
  const version = await saveHumanChapterVersion({
    db,
    workId: chain.workId,
    chapterId: chapter.id,
    authorId,
    content: options.content ?? `${C1_LONG_TEXT}第${chapterNo}章`,
    baseVersionId: null,
  });
  return {
    chapterId: chapter.id,
    chapterNo,
    versionId: version.versionId,
    versionNo: version.versionNo,
  };
}

async function appendVersion(
  chain: C1WorkChain,
  chapter: SeededChapter,
  content: string,
): Promise<SeededChapter> {
  const version = await saveHumanChapterVersion({
    db,
    workId: chain.workId,
    chapterId: chapter.chapterId,
    authorId,
    content,
    baseVersionId: chapter.versionId,
  });
  return {
    chapterId: chapter.chapterId,
    chapterNo: chapter.chapterNo,
    versionId: version.versionId,
    versionNo: version.versionNo,
  };
}

async function finalizeChapter(chain: C1WorkChain, chapterId: string): Promise<void> {
  await db.chapter.update({ where: { id: chapterId }, data: { status: 'finalized' } });
  const work = await db.chapter.findUniqueOrThrow({
    where: { id: chapterId },
    select: { workId: true },
  });
  expect(work.workId).toBe(chain.workId);
}

async function addSummary(
  chain: C1WorkChain,
  chapterId: string,
  versionId: string,
  summary: string,
): Promise<string> {
  const row = await db.chapterSummary.create({
    data: {
      workId: chain.workId,
      chapterId,
      sourceVersionId: versionId,
      agentName: 'summarizer.chapter',
      agentVersion: '1.0.0',
      provider: 'mock',
      model: 'mock-model',
      summary,
    },
    select: { id: true },
  });
  return row.id;
}

interface FactOptions {
  readonly decision?: 'accepted' | 'rejected' | null;
  readonly payload?: Record<string, unknown>;
  readonly createdAt?: Date;
  readonly candidateId?: string;
}

/** 一个版本一条 run：已有 run 时复用，只追加候选。 */
async function addFact(
  chain: C1WorkChain,
  chapterId: string,
  sourceVersionId: string,
  options: FactOptions = {},
): Promise<{ runId: string; candidateId: string }> {
  const existingRun = await db.chapterFactRun.findUnique({
    where: { sourceVersionId },
    select: { id: true },
  });
  const run =
    existingRun ??
    (await db.chapterFactRun.create({
      data: {
        workId: chain.workId,
        chapterId,
        sourceVersionId,
        agentName: 'extractor.chapter_facts',
        agentVersion: '1.0.0',
        provider: 'mock',
        model: 'mock-model',
        status: 'succeeded',
        finishedAt: new Date(),
      },
      select: { id: true },
    }));
  const payload = options.payload ?? {
    summary: '主角确认雾潮异常',
    reason: '章节正文已明确描写',
    subjectId: 'character:shen-yan',
    name: '沈砚',
    threadStatus: 'active',
  };
  const candidate = await db.chapterFactCandidate.create({
    data: {
      ...(options.candidateId === undefined ? {} : { id: options.candidateId }),
      runId: run.id,
      workId: chain.workId,
      chapterId,
      sourceVersionId,
      factType: 'plot_thread',
      payload: payload as Prisma.InputJsonValue,
      ...(options.createdAt === undefined ? {} : { createdAt: options.createdAt }),
    },
    select: { id: true },
  });
  if (options.decision !== null && options.decision !== undefined) {
    await db.chapterFactDecision.create({
      data: {
        workId: chain.workId,
        chapterId,
        sourceVersionId,
        candidateId: candidate.id,
        decision: options.decision,
        decidedBy: authorId,
      },
    });
  }
  return { runId: run.id, candidateId: candidate.id };
}

async function snapshotFor(chain: C1WorkChain, maxChapters = 50) {
  return buildStoryMemorySnapshot(db, { authorId, workId: chain.workId, maxChapters });
}

function expectAuthCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

/** 断言 Promise 以指定稳定错误码拒绝，且不吞掉成功返回。 */
async function expectSnapshotCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(expectAuthCode(error, code)).toBe(true);
    return;
  }
  throw new Error(`expected ${code}, but the call resolved`);
}

const SNAPSHOT_KEYS = [
  'acceptedFacts',
  'finalizedChapters',
  'sourceRevisions',
  'storyBibleId',
  'storyBibleNodes',
  'storyBibleVersionNo',
  'truncated',
  'workId',
];

describe('buildStoryMemorySnapshot', () => {
  it('1. header / 版本 / 节点 / 七类 source refs 与 DB 一致', async () => {
    const chain = await newChain();
    const snapshot = await snapshotFor(chain);

    const header = await db.storyBible.findUniqueOrThrow({
      where: { workId: chain.workId },
      select: { id: true, currentVersion: true },
    });
    expect(snapshot.workId).toBe(chain.workId);
    expect(snapshot.storyBibleId).toBe(chain.storyBibleId);
    expect(snapshot.storyBibleVersionNo).toBe(header.currentVersion);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.finalizedChapters).toEqual([]);
    expect(snapshot.acceptedFacts).toEqual([]);
    expect(Object.keys(snapshot).sort()).toEqual(SNAPSHOT_KEYS);

    const version = await db.storyBibleVersion.findUniqueOrThrow({
      where: {
        storyBibleId_versionNo: {
          storyBibleId: chain.storyBibleId,
          versionNo: header.currentVersion,
        },
      },
      select: {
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
    });
    expect(snapshot.sourceRevisions.map((item) => item.artifactType)).toEqual([
      ...STORY_MEMORY_SOURCE_KEYS,
    ]);
    expect(snapshot.sourceRevisions).toEqual([
      {
        artifactType: 'concept',
        artifactId: version.conceptArtifactId,
        revisionNo: version.conceptRevisionNo,
      },
      {
        artifactType: 'world',
        artifactId: version.worldArtifactId,
        revisionNo: version.worldRevisionNo,
      },
      {
        artifactType: 'characters',
        artifactId: version.charactersArtifactId,
        revisionNo: version.charactersRevisionNo,
      },
      {
        artifactType: 'plot',
        artifactId: version.plotArtifactId,
        revisionNo: version.plotRevisionNo,
      },
      {
        artifactType: 'master_outline',
        artifactId: version.masterOutlineArtifactId,
        revisionNo: version.masterOutlineRevisionNo,
      },
      {
        artifactType: 'volume_outline',
        artifactId: version.volumeOutlineArtifactId,
        revisionNo: version.volumeOutlineRevisionNo,
      },
      {
        artifactType: 'chapter_outline',
        artifactId: version.chapterOutlineArtifactId,
        revisionNo: version.chapterOutlineRevisionNo,
      },
    ]);

    const nodes = await db.storyBibleNode.findMany({
      where: { storyBibleId: chain.storyBibleId, versionNo: header.currentVersion },
      orderBy: [{ nodeType: 'asc' }, { ordinal: 'asc' }, { nodeKey: 'asc' }],
      select: {
        nodeType: true,
        nodeKey: true,
        parentKey: true,
        ordinal: true,
        title: true,
        body: true,
      },
    });
    expect(snapshot.storyBibleNodes.length).toBe(nodes.length);
    expect(
      snapshot.storyBibleNodes.map((node) => ({
        nodeType: node.nodeType,
        nodeKey: node.nodeKey,
        parentKey: node.parentKey,
        ordinal: node.ordinal,
        title: node.title,
        body: node.body,
      })),
    ).toEqual(nodes);
  });

  it('2. accepted 进入，rejected / 未决定不进入，payload 只暴露白名单字段', async () => {
    const chain = await newChain();
    const chapter = await createChapter(chain, 1);
    await finalizeChapter(chain, chapter.chapterId);
    await addSummary(chain, chapter.chapterId, chapter.versionId, '第一章摘要');

    const accepted = await addFact(chain, chapter.chapterId, chapter.versionId, {
      decision: 'accepted',
      payload: {
        summary: '主角确认雾潮异常',
        reason: '正文已明确',
        subjectId: 'character:shen-yan',
        name: '沈砚',
        threadStatus: 'active',
        prompt: 'SECRET-PROMPT',
        raw: 'RAW-MODEL-RESPONSE',
      },
    });
    await addFact(chain, chapter.chapterId, chapter.versionId, { decision: 'rejected' });

    const snapshot = await snapshotFor(chain);
    expect(snapshot.acceptedFacts.map((fact) => fact.candidateId)).toEqual([accepted.candidateId]);
    const fact = snapshot.acceptedFacts[0];
    expect(fact).toMatchObject({
      chapterId: chapter.chapterId,
      chapterNo: 1,
      factType: 'plot_thread',
      summary: '主角确认雾潮异常',
      reason: '正文已明确',
      subjectId: 'character:shen-yan',
      name: '沈砚',
      threadStatus: 'active',
      sourceVersionId: chapter.versionId,
      sourceVersionNo: 1,
    });
    expect(Object.keys(fact ?? {}).sort()).toEqual([
      'candidateId',
      'chapterId',
      'chapterNo',
      'createdAt',
      'factType',
      'name',
      'objectId',
      'reason',
      'sourceVersionId',
      'sourceVersionNo',
      'subjectId',
      'summary',
      'threadStatus',
    ]);
    expect(JSON.stringify(snapshot)).not.toContain('SECRET-PROMPT');
    expect(JSON.stringify(snapshot)).not.toContain('RAW-MODEL-RESPONSE');
  });

  it('3. 非当前最新正式版本的 fact 不进入', async () => {
    const chain = await newChain();
    const v1 = await createChapter(chain, 1);
    const v2 = await appendVersion(chain, v1, `${C1_LONG_TEXT}第二版`);
    await finalizeChapter(chain, v1.chapterId);
    await addSummary(chain, v1.chapterId, v1.versionId, '第一版摘要');
    await addSummary(chain, v1.chapterId, v2.versionId, '第二版摘要');

    await addFact(chain, v1.chapterId, v1.versionId, { decision: 'accepted' });
    const current = await addFact(chain, v1.chapterId, v2.versionId, { decision: 'accepted' });

    const snapshot = await snapshotFor(chain);
    expect(snapshot.finalizedChapters).toHaveLength(1);
    expect(snapshot.finalizedChapters[0]).toMatchObject({
      versionId: v2.versionId,
      versionNo: 2,
      summary: '第二版摘要',
    });
    expect(snapshot.acceptedFacts.map((fact) => fact.candidateId)).toEqual([current.candidateId]);
    expect(snapshot.acceptedFacts[0]?.sourceVersionNo).toBe(2);
  });

  it('4. 未定稿章节的摘要与 fact 不进入', async () => {
    const chain = await newChain();
    const chapter = await createChapter(chain, 1);
    await addSummary(chain, chapter.chapterId, chapter.versionId, '未定稿摘要');
    await addFact(chain, chapter.chapterId, chapter.versionId, { decision: 'accepted' });

    const snapshot = await snapshotFor(chain);
    expect(snapshot.finalizedChapters).toEqual([]);
    expect(snapshot.acceptedFacts).toEqual([]);
  });

  it('5. 旧摘要不进入；当前版本没有摘要时整章不进入', async () => {
    const chain = await newChain();
    const withBoth = await createChapter(chain, 1);
    const v2 = await appendVersion(chain, withBoth, `${C1_LONG_TEXT}第一章第二版`);
    await finalizeChapter(chain, withBoth.chapterId);
    await addSummary(chain, withBoth.chapterId, withBoth.versionId, '旧摘要');
    await addSummary(chain, withBoth.chapterId, v2.versionId, '当前摘要');

    const staleOnly = await createChapter(chain, 2);
    const staleV2 = await appendVersion(chain, staleOnly, `${C1_LONG_TEXT}第二章第二版`);
    await finalizeChapter(chain, staleOnly.chapterId);
    await addSummary(chain, staleOnly.chapterId, staleOnly.versionId, '只有旧版本摘要');

    const snapshot = await snapshotFor(chain);
    expect(snapshot.finalizedChapters.map((item) => item.chapterNo)).toEqual([1]);
    expect(snapshot.finalizedChapters[0]?.summary).toBe('当前摘要');
    expect(snapshot.finalizedChapters[0]?.versionId).toBe(v2.versionId);
    expect(snapshot.finalizedChapters[0]?.versionId).not.toBe(staleV2.versionId);
  });

  it('6. 跨 Work 的 accepted fact 不泄漏', async () => {
    const chainA = await newChain();
    const chainB = await newChain();
    const chapterA = await createChapter(chainA, 1);
    const chapterB = await createChapter(chainB, 1);
    await finalizeChapter(chainA, chapterA.chapterId);
    await finalizeChapter(chainB, chapterB.chapterId);
    await addSummary(chainA, chapterA.chapterId, chapterA.versionId, 'A 摘要');
    await addSummary(chainB, chapterB.chapterId, chapterB.versionId, 'B 摘要');
    await addFact(chainA, chapterA.chapterId, chapterA.versionId, { decision: 'accepted' });
    const factB = await addFact(chainB, chapterB.chapterId, chapterB.versionId, {
      decision: 'accepted',
    });

    const snapshotA = await snapshotFor(chainA);
    const snapshotB = await snapshotFor(chainB);
    expect(snapshotA.acceptedFacts).toHaveLength(1);
    expect(snapshotA.acceptedFacts[0]?.candidateId).not.toBe(factB.candidateId);
    expect(snapshotB.acceptedFacts.map((fact) => fact.candidateId)).toEqual([factB.candidateId]);
  });

  it('7. 章节按 chapterNo、fact 按 createdAt / candidateId 稳定排序', async () => {
    const chain = await newChain();
    const created = await Promise.all([3, 1, 2].map((no) => createChapter(chain, no)));
    for (const chapter of created) {
      await finalizeChapter(chain, chapter.chapterId);
      await addSummary(chain, chapter.chapterId, chapter.versionId, `第${chapter.chapterNo}章`);
    }
    const chapter1 = created.find((chapter) => chapter.chapterNo === 1);
    if (chapter1 === undefined) {
      throw new Error('缺少第 1 章');
    }
    const createdAt = new Date('2026-01-01T00:00:00.000Z');
    const highId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const lowId = '00000000-0000-4000-8000-000000000001';
    await addFact(chain, chapter1.chapterId, chapter1.versionId, {
      decision: 'accepted',
      createdAt,
      candidateId: highId,
    });
    await addFact(chain, chapter1.chapterId, chapter1.versionId, {
      decision: 'accepted',
      createdAt,
      candidateId: lowId,
    });
    await addFact(chain, chapter1.chapterId, chapter1.versionId, {
      decision: 'accepted',
      createdAt: new Date('2025-12-31T23:59:59.000Z'),
    });

    const snapshot = await snapshotFor(chain);
    expect(snapshot.finalizedChapters.map((item) => item.chapterNo)).toEqual([1, 2, 3]);
    expect(snapshot.acceptedFacts.map((fact) => fact.candidateId).slice(-2)).toEqual([
      lowId,
      highId,
    ]);
    const createdAtList = snapshot.acceptedFacts.map((fact) => fact.createdAt);
    expect([...createdAtList].sort()).toEqual(createdAtList);
  });

  it('8. 超限按稳定顺序截断并显式 truncated，截断章节的 fact 不出现', async () => {
    const chain = await newChain();
    for (const no of [1, 2, 3]) {
      const chapter = await createChapter(chain, no);
      await finalizeChapter(chain, chapter.chapterId);
      await addSummary(chain, chapter.chapterId, chapter.versionId, `第${no}章摘要`);
      await addFact(chain, chapter.chapterId, chapter.versionId, { decision: 'accepted' });
    }

    const truncated = await snapshotFor(chain, 2);
    expect(truncated.finalizedChapters.map((item) => item.chapterNo)).toEqual([1, 2]);
    expect(truncated.acceptedFacts.map((fact) => fact.chapterNo)).toEqual([1, 2]);
    expect(truncated.truncated).toBe(true);

    const full = await snapshotFor(chain, 3);
    expect(full.finalizedChapters.map((item) => item.chapterNo)).toEqual([1, 2, 3]);
    expect(full.acceptedFacts.map((fact) => fact.chapterNo)).toEqual([1, 2, 3]);
    expect(full.truncated).toBe(false);
  });

  it('9. 截断稳定可重复、clamp 上限且无重复', async () => {
    const chain = await newChain();
    for (const no of [1, 2, 3]) {
      const chapter = await createChapter(chain, no);
      await finalizeChapter(chain, chapter.chapterId);
      await addSummary(chain, chapter.chapterId, chapter.versionId, `第${no}章摘要`);
    }
    const first = await snapshotFor(chain, 1);
    const second = await snapshotFor(chain, 1);
    expect(second).toEqual(first);
    expect(first.finalizedChapters).toHaveLength(1);

    const clamped = await snapshotFor(chain, MAX_STORY_MEMORY_CHAPTERS * 10);
    expect(clamped.finalizedChapters).toHaveLength(3);
    const chapterNos = clamped.finalizedChapters.map((item) => item.chapterNo);
    expect(new Set(chapterNos).size).toBe(chapterNos.length);
  });

  it('10. Story Bible 当前版本 / source refs 损坏 → dependency invalid', async () => {
    const driftVersion = await newChain();
    await tamperWithDisabledTriggers(db, ['story_bibles'], async (tx) => {
      await tx.storyBible.update({
        where: { id: driftVersion.storyBibleId },
        data: { currentVersion: 999 },
      });
    });
    await expectSnapshotCode(snapshotFor(driftVersion), 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');

    const driftStatus = await newChain();
    await tamperWithDisabledTriggers(db, ['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.updateMany({
        where: { runId: driftStatus.runId, artifactType: 'world' },
        data: { status: 'pending_approval' },
      });
    });
    await expectSnapshotCode(snapshotFor(driftStatus), 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');

    const driftRevision = await newChain();
    await tamperWithDisabledTriggers(db, ['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.updateMany({
        where: { runId: driftRevision.runId, artifactType: 'plot' },
        data: { currentRevision: 99 },
      });
    });
    await expectSnapshotCode(snapshotFor(driftRevision), 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');
  });

  it('11. 跨作者 / Work 不存在 / 无 Story Bible / 非法 id → 稳定 404', async () => {
    const chain = await newChain();
    const otherAuthor = await createTestUser(db, 'author');
    await expectSnapshotCode(
      buildStoryMemorySnapshot(db, {
        authorId: otherAuthor.id,
        workId: chain.workId,
        maxChapters: 10,
      }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );

    await expectSnapshotCode(
      buildStoryMemorySnapshot(db, {
        authorId,
        workId: randomUUID(),
        maxChapters: 10,
      }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );

    await expectSnapshotCode(
      buildStoryMemorySnapshot(db, {
        authorId,
        workId: 'not-a-uuid',
        maxChapters: 10,
      }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );

    const plainWork = await db.work.create({
      data: {
        authorId,
        title: `无 Story Bible-${randomUUID().slice(0, 8)}`,
        genreRulePackage: 'xuanhuan',
      },
      select: { id: true },
    });
    extraWorkIds.push(plainWork.id);
    await expectSnapshotCode(
      buildStoryMemorySnapshot(db, { authorId, workId: plainWork.id, maxChapters: 10 }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
  });

  it('12. 快照零写入且 DTO 不含 prompt / raw / Key / 正文 / 租约', async () => {
    const chain = await newChain();
    const chapter = await createChapter(chain, 1);
    await finalizeChapter(chain, chapter.chapterId);
    await addSummary(chain, chapter.chapterId, chapter.versionId, '第一章摘要');
    await addFact(chain, chapter.chapterId, chapter.versionId, { decision: 'accepted' });

    const failing = await newChain();
    await tamperWithDisabledTriggers(db, ['story_bibles'], async (tx) => {
      await tx.storyBible.update({
        where: { id: failing.storyBibleId },
        data: { currentVersion: 999 },
      });
    });

    const countRows = async () => ({
      audit: await db.auditLog.count(),
      chapters: await db.chapter.count(),
      versions: await db.chapterVersion.count(),
      summaries: await db.chapterSummary.count(),
      factRuns: await db.chapterFactRun.count(),
      factCandidates: await db.chapterFactCandidate.count(),
      factDecisions: await db.chapterFactDecision.count(),
      storyBibles: await db.storyBible.count(),
      storyBibleVersions: await db.storyBibleVersion.count(),
      storyBibleNodes: await db.storyBibleNode.count(),
      artifacts: await db.novelArtifact.count(),
      artifactRevisions: await db.novelArtifactRevision.count(),
      runs: await db.novelRun.count(),
      tasks: await db.generationTask.count(),
      taskContexts: await db.taskContext.count(),
    });

    const before = await countRows();
    const snapshot = await snapshotFor(chain);
    await expectSnapshotCode(snapshotFor(failing), 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');
    expect(await countRows()).toEqual(before);

    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('写一部关于海边小镇的悬疑成长长篇。');
    expect(serialized).not.toContain(C1_LONG_TEXT.slice(0, 20));
    for (const forbidden of [
      'prompt',
      'apiKey',
      'api_key',
      'Cookie',
      'Bearer',
      'attemptToken',
      'attempt_token',
      'leaseUntil',
      'lease_until',
      'requestText',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('13. maxChapters 必须是安全正整数', async () => {
    const chain = await newChain();
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expectSnapshotCode(
        buildStoryMemorySnapshot(db, { authorId, workId: chain.workId, maxChapters: value }),
        'VALIDATION_FAILED',
      );
    }
    await expectSnapshotCode(
      buildStoryMemorySnapshot(db, {
        authorId,
        workId: chain.workId,
        maxChapters: '3' as unknown as number,
      }),
      'VALIDATION_FAILED',
    );
  });

  it('14. 有 accepted fact 但当前版本无摘要：章节不进摘要子集，fact 仍进入', async () => {
    const chain = await newChain();
    const chapter = await createChapter(chain, 1);
    await finalizeChapter(chain, chapter.chapterId);
    const fact = await addFact(chain, chapter.chapterId, chapter.versionId, {
      decision: 'accepted',
    });

    const snapshot = await snapshotFor(chain);
    expect(snapshot.finalizedChapters).toEqual([]);
    expect(snapshot.acceptedFacts.map((item) => item.candidateId)).toEqual([fact.candidateId]);
    expect(snapshot.acceptedFacts[0]?.chapterNo).toBe(1);
    expect(snapshot.truncated).toBe(false);
  });

  it('15. 后续补当前版本摘要：章节进入摘要子集，fact 仍恰好一条且不重复', async () => {
    const chain = await newChain();
    const chapter = await createChapter(chain, 1);
    await finalizeChapter(chain, chapter.chapterId);
    const fact = await addFact(chain, chapter.chapterId, chapter.versionId, {
      decision: 'accepted',
    });

    const beforeSummary = await snapshotFor(chain);
    expect(beforeSummary.finalizedChapters).toEqual([]);

    await addSummary(chain, chapter.chapterId, chapter.versionId, '第一章摘要');
    const afterSummary = await snapshotFor(chain);
    expect(afterSummary.finalizedChapters.map((item) => item.chapterNo)).toEqual([1]);
    expect(afterSummary.finalizedChapters[0]?.summary).toBe('第一章摘要');
    expect(afterSummary.acceptedFacts.map((item) => item.candidateId)).toEqual([fact.candidateId]);
    expect(new Set(afterSummary.acceptedFacts.map((item) => item.candidateId)).size).toBe(1);
  });

  it('16. 部分章节无摘要：摘要子集只含有摘要的章，facts 覆盖全部选中章', async () => {
    const chain = await newChain();
    const withSummary = await createChapter(chain, 1);
    const withoutSummary = await createChapter(chain, 2);
    await finalizeChapter(chain, withSummary.chapterId);
    await finalizeChapter(chain, withoutSummary.chapterId);
    await addSummary(chain, withSummary.chapterId, withSummary.versionId, '第一章摘要');
    const fact1 = await addFact(chain, withSummary.chapterId, withSummary.versionId, {
      decision: 'accepted',
    });
    const fact2 = await addFact(chain, withoutSummary.chapterId, withoutSummary.versionId, {
      decision: 'accepted',
    });

    const snapshot = await snapshotFor(chain);
    expect(snapshot.finalizedChapters.map((item) => item.chapterNo)).toEqual([1]);
    expect(snapshot.finalizedChapters[0]?.summary).toBe('第一章摘要');
    expect(snapshot.acceptedFacts.map((item) => item.chapterNo)).toEqual([1, 2]);
    expect(snapshot.acceptedFacts.map((item) => item.candidateId)).toEqual([
      fact1.candidateId,
      fact2.candidateId,
    ]);
  });

  it('17. 章节截断使用 eligible 顺序；被截断的无摘要章节 fact 不泄漏', async () => {
    const chain = await newChain();
    const c1 = await createChapter(chain, 1);
    const c2 = await createChapter(chain, 2);
    const c3 = await createChapter(chain, 3);
    const c4 = await createChapter(chain, 4);
    for (const chapter of [c1, c2, c3, c4]) {
      await finalizeChapter(chain, chapter.chapterId);
    }
    for (const chapter of [c1, c2, c3]) {
      await addSummary(chain, chapter.chapterId, chapter.versionId, `第${chapter.chapterNo}章摘要`);
    }
    const fact1 = await addFact(chain, c1.chapterId, c1.versionId, { decision: 'accepted' });
    const fact3 = await addFact(chain, c3.chapterId, c3.versionId, { decision: 'accepted' });
    await addFact(chain, c4.chapterId, c4.versionId, { decision: 'accepted' });

    const snapshot = await snapshotFor(chain, 3);
    expect(snapshot.finalizedChapters.map((item) => item.chapterNo)).toEqual([1, 2, 3]);
    expect(snapshot.acceptedFacts.map((item) => item.chapterNo)).toEqual([1, 3]);
    expect(snapshot.acceptedFacts.map((item) => item.candidateId)).toEqual([
      fact1.candidateId,
      fact3.candidateId,
    ]);
    expect(snapshot.truncated).toBe(true);
  });

  it('18. 截断章节没有摘要时 truncated 仍按 eligible 总数判定', async () => {
    const chain = await newChain();
    const c1 = await createChapter(chain, 1);
    const c2 = await createChapter(chain, 2);
    const c3 = await createChapter(chain, 3);
    for (const chapter of [c1, c2, c3]) {
      await finalizeChapter(chain, chapter.chapterId);
    }
    await addSummary(chain, c1.chapterId, c1.versionId, '第1章摘要');
    await addSummary(chain, c2.chapterId, c2.versionId, '第2章摘要');
    const fact3 = await addFact(chain, c3.chapterId, c3.versionId, { decision: 'accepted' });

    const truncated = await snapshotFor(chain, 2);
    expect(truncated.finalizedChapters.map((item) => item.chapterNo)).toEqual([1, 2]);
    expect(truncated.acceptedFacts).toEqual([]);
    expect(truncated.truncated).toBe(true);

    const full = await snapshotFor(chain, 3);
    expect(full.finalizedChapters.map((item) => item.chapterNo)).toEqual([1, 2]);
    expect(full.acceptedFacts.map((item) => item.candidateId)).toEqual([fact3.candidateId]);
    expect(full.truncated).toBe(false);
  });

  it('19. 解耦后仍排除 rejected / undecided / stale fact', async () => {
    const chain = await newChain();
    const chapter = await createChapter(chain, 1);
    const v2 = await appendVersion(chain, chapter, `${C1_LONG_TEXT}第二版`);
    await finalizeChapter(chain, chapter.chapterId);
    await addSummary(chain, chapter.chapterId, v2.versionId, '第二版摘要');

    const accepted = await addFact(chain, chapter.chapterId, v2.versionId, {
      decision: 'accepted',
    });
    await addFact(chain, chapter.chapterId, v2.versionId, { decision: 'rejected' });
    await addFact(chain, chapter.chapterId, v2.versionId, { decision: null });
    await addFact(chain, chapter.chapterId, chapter.versionId, { decision: 'accepted' });

    const snapshot = await snapshotFor(chain);
    expect(snapshot.acceptedFacts.map((item) => item.candidateId)).toEqual([accepted.candidateId]);
    expect(snapshot.acceptedFacts[0]?.sourceVersionNo).toBe(2);
  });
});
