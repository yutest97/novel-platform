/**
 * C1-D-D-D-D：Continuity review 任务幂等入队（真实 PostgreSQL）。
 *
 * 覆盖任务类型 / 安全 snapshot、同 requestId 幂等与冲突、作者与 Candidate
 * 边界、状态门禁、输入校验与零副作用。
 */

import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { adoptChapterCandidate } from '../src/chapter/adoption.js';
import { enqueueNovelChapterCandidateContinuityReview } from '../src/novel/continuity-review-enqueue.js';
import { DEFAULT_MAX_ATTEMPTS } from '../src/queue.js';
import {
  C1_LONG_TEXT,
  cleanupC1,
  createC1DraftTask,
  seedC1Chapter,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from './helpers/c1-work.js';
import { closeTestDb, createTestUser, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId = '';
let otherAuthorId = '';

interface Fixture {
  readonly chain: C1WorkChain;
  readonly chapterId: string;
  readonly candidateId: string;
}

const chains: C1WorkChain[] = [];

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
  otherAuthorId = (await createTestUser(db, 'author')).id;
});

afterEach(async () => {
  const workIds = [...new Set(chains.map((chain) => chain.workId))];
  if (workIds.length > 0) {
    await tamperWithDisabledTriggers(
      db,
      ['novel_continuity_review_issues', 'novel_continuity_review_runs'],
      async (tx) => {
        for (const workId of workIds) {
          await tx.$executeRawUnsafe(
            'DELETE FROM "novel_continuity_review_issues" WHERE "work_id" = $1::uuid',
            workId,
          );
          await tx.$executeRawUnsafe(
            'DELETE FROM "novel_continuity_review_runs" WHERE "work_id" = $1::uuid',
            workId,
          );
        }
      },
    );
  }
  await cleanupC1(db, { runIds: chains.map((chain) => chain.runId), workIds });
  chains.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

async function seedCandidate(options: { readonly authorId?: string } = {}): Promise<Fixture> {
  const owner = options.authorId ?? authorId;
  const chain = await seedC1Work(db, owner);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const candidateId = await seedCandidateOnChapter(chain, chapter.chapterId, owner);
  return { chain, chapterId: chapter.chapterId, candidateId };
}

async function seedCandidateOnChapter(
  chain: C1WorkChain,
  chapterId: string,
  owner: string,
  content = `${C1_LONG_TEXT}候选正文`,
): Promise<string> {
  const { taskId } = await createC1DraftTask(db, {
    authorId: owner,
    workId: chain.workId,
    chapterId,
  });
  const existing = await db.chapterContract.count({ where: { chapterId } });
  const contract = await db.chapterContract.create({
    data: {
      workId: chain.workId,
      chapterId,
      generationTaskId: taskId,
      versionNo: existing + 1,
      goal: '按已批准大纲推进',
      mustInclude: [],
      mustNotInclude: [],
      sceneBeats: {},
      targetWords: 3000,
    },
    select: { id: true },
  });
  const candidate = await db.chapterCandidate.create({
    data: {
      workId: chain.workId,
      chapterId,
      generationTaskId: taskId,
      contractId: contract.id,
      content,
      wordCount: 1200,
      structuredPlan: {},
      status: 'candidate',
    },
    select: { id: true },
  });
  return candidate.id;
}

function enqueueInput(
  fixture: Fixture,
  overrides: {
    readonly requestId?: string;
    readonly authorId?: string;
    readonly workId?: string;
    readonly chapterId?: string;
    readonly candidateId?: string;
    readonly provider?: string;
    readonly model?: string;
    readonly maxChapters?: number;
    readonly maxAttempts?: number;
  } = {},
) {
  return {
    authorId: overrides.authorId ?? authorId,
    workId: overrides.workId ?? fixture.chain.workId,
    chapterId: overrides.chapterId ?? fixture.chapterId,
    candidateId: overrides.candidateId ?? fixture.candidateId,
    requestId: overrides.requestId ?? randomUUID(),
    provider: overrides.provider ?? 'stub',
    model: overrides.model ?? 'stub-model',
    ...(overrides.maxChapters === undefined ? {} : { maxChapters: overrides.maxChapters }),
    ...(overrides.maxAttempts === undefined ? {} : { maxAttempts: overrides.maxAttempts }),
  };
}

async function countReviewTasks(workId: string): Promise<number> {
  return db.generationTask.count({ where: { workId, taskType: 'continuity.review' } });
}

async function sideEffectSnapshot(fixture: Fixture): Promise<unknown> {
  const workId = fixture.chain.workId;
  const [runs, issues, contexts, logs, audits, candidates, chapters] = await Promise.all([
    db.$queryRawUnsafe<Array<{ total: number }>>(
      'SELECT count(*)::int AS "total" FROM "novel_continuity_review_runs" WHERE "work_id" = $1::uuid',
      workId,
    ),
    db.$queryRawUnsafe<Array<{ total: number }>>(
      'SELECT count(*)::int AS "total" FROM "novel_continuity_review_issues" WHERE "work_id" = $1::uuid',
      workId,
    ),
    db.taskContext.count(),
    db.llmCallLog.count(),
    db.auditLog.count(),
    db.chapterCandidate.findMany({
      where: { workId },
      select: { id: true, status: true, content: true },
      orderBy: { id: 'asc' },
    }),
    db.chapter.findMany({
      where: { workId },
      select: { id: true, status: true, updatedAt: true },
      orderBy: { id: 'asc' },
    }),
  ]);
  return {
    runs: runs[0]?.total ?? 0,
    issues: issues[0]?.total ?? 0,
    contexts,
    logs,
    audits,
    candidates,
    chapters,
  };
}

describe('Continuity review enqueue（C1-D-D-D-D）', () => {
  it('1. 合法 candidate 入队：taskType / chapter / provider / model / snapshot 正确', async () => {
    const fixture = await seedCandidate();

    const result = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { provider: 'gateway', model: 'gateway-model' }),
    );

    expect(result.created).toBe(true);
    expect(result.task).toMatchObject({
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      taskType: 'continuity.review',
      status: 'queued',
      provider: 'gateway',
      model: 'gateway-model',
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
    });
    expect(result.task.inputSnapshot).toEqual({ candidateId: fixture.candidateId });
    expect(await countReviewTasks(fixture.chain.workId)).toBe(1);
  });

  it('2. GenerationTaskView 安全：snapshot 只含 candidateId / maxChapters', async () => {
    const fixture = await seedCandidate();

    const result = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { maxChapters: 30 }),
    );

    expect(result.task.inputSnapshot).toEqual({
      candidateId: fixture.candidateId,
      maxChapters: 30,
    });
    expect(Object.keys(result.task.inputSnapshot as Record<string, unknown>).sort()).toEqual([
      'candidateId',
      'maxChapters',
    ]);
    const dto = JSON.stringify(result.task);
    for (const forbidden of [
      C1_LONG_TEXT,
      '候选正文',
      'storyBible',
      'sourceRevisions',
      'inputDigest',
      'digest',
      '"prompt"',
      'messages',
    ]) {
      expect(dto).not.toContain(forbidden);
    }
  });

  it('3. 同 requestId 同 snapshot：同一 taskId、created=false、无新行', async () => {
    const fixture = await seedCandidate();
    const requestId = randomUUID();

    const first = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId }),
    );
    const second = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId }),
    );

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.task.id).toBe(first.task.id);
    expect(second.task.inputHash).toBe(first.task.inputHash);
    expect(await countReviewTasks(fixture.chain.workId)).toBe(1);
  });

  it('4. 同 requestId 不同 snapshot：TASK_REQUEST_CONFLICT，不覆盖', async () => {
    const fixture = await seedCandidate();
    const secondCandidateId = await seedCandidateOnChapter(
      fixture.chain,
      fixture.chapterId,
      authorId,
      `${C1_LONG_TEXT}另一版候选`,
    );
    const requestId = randomUUID();
    const first = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId }),
    );

    const differentChapters = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId, maxChapters: 30 }),
    ).catch((error: unknown) => error);
    expect((differentChapters as { code?: string }).code).toBe('TASK_REQUEST_CONFLICT');

    const differentCandidate = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId, candidateId: secondCandidateId }),
    ).catch((error: unknown) => error);
    expect((differentCandidate as { code?: string }).code).toBe('TASK_REQUEST_CONFLICT');

    const tasks = await db.generationTask.findMany({
      where: { workId: fixture.chain.workId, taskType: 'continuity.review' },
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.id).toBe(first.task.id);
    expect(tasks[0]?.inputHash).toBe(first.task.inputHash);
  });

  it('5. Work 跨作者：既有安全 404，无任务', async () => {
    const fixture = await seedCandidate();

    const error = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { authorId: otherAuthorId }),
    ).catch((caught: unknown) => caught);

    expect((error as { code?: string }).code).toBe('NOT_FOUND');
    expect(await countReviewTasks(fixture.chain.workId)).toBe(0);
  });

  it('6. Chapter 不属于 Work：CHAPTER_CANDIDATE_NOT_FOUND，无任务', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();

    const error = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { chapterId: other.chapterId }),
    ).catch((caught: unknown) => caught);

    expect((error as { code?: string }).code).toBe('CHAPTER_CANDIDATE_NOT_FOUND');
    expect(await countReviewTasks(fixture.chain.workId)).toBe(0);
  });

  it('7. Candidate 不属于 Chapter / Work：CHAPTER_CANDIDATE_NOT_FOUND，无任务', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();

    const wrongCandidate = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { candidateId: other.candidateId }),
    ).catch((caught: unknown) => caught);
    expect((wrongCandidate as { code?: string }).code).toBe('CHAPTER_CANDIDATE_NOT_FOUND');

    const wrongChapter = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, {
        chapterId: other.chapterId,
        candidateId: other.candidateId,
        workId: fixture.chain.workId,
      }),
    ).catch((caught: unknown) => caught);
    expect((wrongChapter as { code?: string }).code).toBe('CHAPTER_CANDIDATE_NOT_FOUND');
    expect(await countReviewTasks(fixture.chain.workId)).toBe(0);
    expect(await countReviewTasks(other.chain.workId)).toBe(0);
  });

  it('8. Candidate 状态 adopted（非 candidate）：统一 404，无任务', async () => {
    const fixture = await seedCandidate();
    const adoptedId = await seedCandidateOnChapter(
      fixture.chain,
      fixture.chapterId,
      authorId,
      `${C1_LONG_TEXT}已采纳候选`,
    );
    await tamperWithDisabledTriggers(db, ['chapter_candidates'], async (tx) => {
      await tx.$executeRawUnsafe(
        'UPDATE "chapter_candidates" SET "status" = $2 WHERE "id" = $1::uuid',
        adoptedId,
        'adopted',
      );
    });

    const error = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { candidateId: adoptedId }),
    ).catch((caught: unknown) => caught);
    expect((error as { code?: string }).code).toBe('CHAPTER_CANDIDATE_NOT_FOUND');
    expect(await countReviewTasks(fixture.chain.workId)).toBe(0);
  });

  it('9. 非法 maxChapters / maxAttempts：稳定输入错误、无任务', async () => {
    const fixture = await seedCandidate();

    for (const maxChapters of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const error = await enqueueNovelChapterCandidateContinuityReview(
        db,
        enqueueInput(fixture, { maxChapters }),
      ).catch((caught: unknown) => caught);
      expect((error as { code?: string }).code, `maxChapters=${String(maxChapters)}`).toBe(
        'VALIDATION_FAILED',
      );
    }

    for (const maxAttempts of [0, 11, 1.5]) {
      const error = await enqueueNovelChapterCandidateContinuityReview(
        db,
        enqueueInput(fixture, { maxAttempts }),
      ).catch((caught: unknown) => caught);
      expect((error as { code?: string }).code, `maxAttempts=${String(maxAttempts)}`).toBe(
        'VALIDATION_FAILED',
      );
    }

    expect(await countReviewTasks(fixture.chain.workId)).toBe(0);
  });

  it('10. 非法 UUID / requestId / provider / model：稳定输入错误', async () => {
    const fixture = await seedCandidate();
    const invalidIds = [
      { authorId: 'not-a-uuid' },
      { workId: 'not-a-uuid' },
      { chapterId: 'not-a-uuid' },
      { candidateId: 'not-a-uuid' },
    ];
    for (const patch of invalidIds) {
      const error = await enqueueNovelChapterCandidateContinuityReview(
        db,
        enqueueInput(fixture, patch),
      ).catch((caught: unknown) => caught);
      expect((error as { code?: string }).code, JSON.stringify(patch)).toBe('VALIDATION_FAILED');
    }

    for (const patch of [
      { requestId: '' },
      { requestId: 'a'.repeat(129) },
      { provider: '' },
      { model: '' },
    ]) {
      const error = await enqueueNovelChapterCandidateContinuityReview(
        db,
        enqueueInput(fixture, patch),
      ).catch((caught: unknown) => caught);
      expect((error as { code?: string }).code, JSON.stringify(patch)).toBe('VALIDATION_FAILED');
    }

    expect(await countReviewTasks(fixture.chain.workId)).toBe(0);
  });

  it('11. 入队零副作用：无 review run / issue / task_contexts / llm_call_logs / audit', async () => {
    const fixture = await seedCandidate();
    const before = await sideEffectSnapshot(fixture);

    await enqueueNovelChapterCandidateContinuityReview(db, enqueueInput(fixture));

    expect(await sideEffectSnapshot(fixture)).toEqual(before);
    expect(await countReviewTasks(fixture.chain.workId)).toBe(1);
  });

  it('12. snapshot 不泄漏正文 / Story Memory / prompt / digest', async () => {
    const fixture = await seedCandidate();
    const result = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { maxChapters: 25 }),
    );

    const stored = await db.generationTask.findUnique({
      where: { id: result.task.id },
      select: { inputSnapshot: true },
    });
    expect(stored?.inputSnapshot).toEqual({ candidateId: fixture.candidateId, maxChapters: 25 });
    const snapshotJson = JSON.stringify(stored?.inputSnapshot);
    for (const forbidden of [
      C1_LONG_TEXT,
      '候选正文',
      'storyBible',
      'sourceRevisions',
      'prompt',
      'messages',
      'digest',
      'apiKey',
    ]) {
      expect(snapshotJson).not.toContain(forbidden);
    }
  });

  it('13. 入队后 Candidate → adopted：同 requestId / snapshot 仍幂等', async () => {
    const fixture = await seedCandidate();
    const requestId = randomUUID();
    const first = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId }),
    );

    await adoptChapterCandidate({
      db,
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
    });

    const retry = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId }),
    );
    expect(retry.created).toBe(false);
    expect(retry.task.id).toBe(first.task.id);
    expect(retry.task.inputHash).toBe(first.task.inputHash);
    expect(await countReviewTasks(fixture.chain.workId)).toBe(1);
  });

  it('14. 既有 requestId 同 fingerprint：Candidate 后来被删除仍返回同一 task', async () => {
    const fixture = await seedCandidate();
    const requestId = randomUUID();
    const first = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId }),
    );

    await tamperWithDisabledTriggers(db, ['chapter_candidates'], async (tx) => {
      await tx.$executeRawUnsafe(
        'DELETE FROM "chapter_candidates" WHERE "id" = $1::uuid',
        fixture.candidateId,
      );
    });
    expect(await db.chapterCandidate.findUnique({ where: { id: fixture.candidateId } })).toBeNull();

    const retry = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId }),
    );
    expect(retry.created).toBe(false);
    expect(retry.task.id).toBe(first.task.id);
    expect(await countReviewTasks(fixture.chain.workId)).toBe(1);
  });

  it('15. 入队后 adopted：同 requestId 异 fingerprint 仍 TASK_REQUEST_CONFLICT', async () => {
    const fixture = await seedCandidate();
    const otherCandidateId = await seedCandidateOnChapter(
      fixture.chain,
      fixture.chapterId,
      authorId,
      `${C1_LONG_TEXT}另一版候选`,
    );
    const requestId = randomUUID();
    const first = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId }),
    );
    await adoptChapterCandidate({
      db,
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
    });

    const differences = [
      { maxChapters: 30 },
      { provider: 'other-provider' },
      { model: 'other-model' },
      { candidateId: otherCandidateId },
    ];
    for (const patch of differences) {
      const error = await enqueueNovelChapterCandidateContinuityReview(
        db,
        enqueueInput(fixture, { requestId, ...patch }),
      ).catch((caught: unknown) => caught);
      expect((error as { code?: string }).code, JSON.stringify(patch)).toBe(
        'TASK_REQUEST_CONFLICT',
      );
    }

    const tasks = await db.generationTask.findMany({
      where: { workId: fixture.chain.workId, taskType: 'continuity.review' },
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.id).toBe(first.task.id);
  });

  it('16. 无既有 requestId 且 Candidate 已 adopted：404、无任务', async () => {
    const fixture = await seedCandidate();
    await adoptChapterCandidate({
      db,
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
    });

    const error = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture),
    ).catch((caught: unknown) => caught);

    expect((error as { code?: string }).code).toBe('CHAPTER_CANDIDATE_NOT_FOUND');
    expect(await countReviewTasks(fixture.chain.workId)).toBe(0);
  });

  it('17. 并发首次创建与 adoption：Work 锁串行化，无非法新建窗口', async () => {
    for (let index = 0; index < 3; index += 1) {
      const fixture = await seedCandidate();
      const requestId = randomUUID();

      const [enqueued, adopted] = await Promise.allSettled([
        enqueueNovelChapterCandidateContinuityReview(db, enqueueInput(fixture, { requestId })),
        adoptChapterCandidate({
          db,
          authorId,
          workId: fixture.chain.workId,
          chapterId: fixture.chapterId,
          candidateId: fixture.candidateId,
        }),
      ]);
      expect(adopted.status).toBe('fulfilled');

      const task = await db.generationTask.findUnique({
        where: { workId_requestId: { workId: fixture.chain.workId, requestId } },
        select: { id: true, createdAt: true },
      });
      const version = await db.chapterVersion.findUnique({
        where: { sourceCandidateId: fixture.candidateId },
        select: { createdAt: true },
      });
      if (version === null) {
        throw new Error('采纳未生成章节版本');
      }

      if (enqueued.status === 'fulfilled') {
        expect(task).not.toBeNull();
        expect(task?.id).toBe(enqueued.value.task.id);
        // 两个时间戳都来自 clock_timestamp()（语句时间）：合法顺序只能是
        // “Task INSERT 先于版本 INSERT”，否则说明候选校验与任务创建之间存在窗口。
        expect(task?.createdAt.getTime()).toBeLessThanOrEqual(version.createdAt.getTime());
      } else {
        expect((enqueued.reason as { code?: string }).code).toBe('CHAPTER_CANDIDATE_NOT_FOUND');
        expect(task).toBeNull();
      }
    }
  });

  it('18. 既有 task 幂等路径零副作用：不建 run / issue / 日志 / audit', async () => {
    const fixture = await seedCandidate();
    const requestId = randomUUID();
    const first = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId }),
    );
    await adoptChapterCandidate({
      db,
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
    });
    const before = await sideEffectSnapshot(fixture);

    const retry = await enqueueNovelChapterCandidateContinuityReview(
      db,
      enqueueInput(fixture, { requestId }),
    );

    expect(retry.created).toBe(false);
    expect(retry.task.id).toBe(first.task.id);
    expect(await sideEffectSnapshot(fixture)).toEqual(before);
    expect(await countReviewTasks(fixture.chain.workId)).toBe(1);
    expect(retry.task.inputSnapshot).toEqual({ candidateId: fixture.candidateId });
  });
});
