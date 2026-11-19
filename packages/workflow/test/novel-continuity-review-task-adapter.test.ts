/**
 * C1-D-D-D-E：Continuity review 任务输入解析与执行适配器（真实 PostgreSQL）。
 *
 * 覆盖严格 parser 白名单、maxChapters 边界、四态透传、Provider 0/1 次、
 * parser 失败零副作用与安全 DTO。
 */

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { NonRetryableTaskError } from '../src/errors.js';
import type { NovelContinuityIssue } from '../src/novel/continuity-agent.js';
import { startNovelContinuityReviewAttempt } from '../src/novel/continuity-review-attempts.js';
import { executeNovelContinuityReviewAttempt } from '../src/novel/continuity-review-execution.js';
import {
  executeNovelContinuityReviewTask,
  parseNovelContinuityReviewTaskInput,
} from '../src/novel/continuity-review-task-adapter.js';
import { ModelProviderError, type ModelProvider, type ModelUsage } from '../src/model-types.js';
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

const VALID_CANDIDATE_ID = '11111111-2222-4333-8444-555555555555';

let db: PrismaClient;
let authorId = '';

interface Fixture {
  readonly chain: C1WorkChain;
  readonly chapterId: string;
  readonly candidateId: string;
}

const chains: C1WorkChain[] = [];

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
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

function issue(overrides: Partial<NovelContinuityIssue> = {}): NovelContinuityIssue {
  return {
    severity: 'medium',
    category: 'timeline',
    evidence: '雨落在青瓦上，他数着更声。',
    explanation: '与既有事实的时间线冲突。',
    suggestion: '改为五年前，或补一段回港交代。',
    relatedFactIds: [],
    relatedNodeKeys: [],
    relatedChapterNos: [],
    ...overrides,
  };
}

interface StubProvider {
  readonly provider: ModelProvider;
  readonly calls: () => number;
}

function stubProvider(
  respond: () => unknown,
  options: { readonly fail?: Error; readonly usage?: ModelUsage } = {},
): StubProvider {
  let calls = 0;
  const provider: ModelProvider = {
    name: 'stub',
    defaultModel: 'stub-model',
    async generateJson() {
      calls += 1;
      if (options.fail !== undefined) {
        throw options.fail;
      }
      return {
        json: respond(),
        provider: 'stub',
        model: 'stub-model',
        usage: options.usage ?? { promptTokens: 11, completionTokens: 7 },
        latencyMs: 3,
      };
    },
    async generateText(): Promise<never> {
      throw new Error('stub 不支持 generateText');
    },
  };
  return { provider, calls: () => calls };
}

function adapterInput(
  fixture: Fixture,
  provider: ModelProvider,
  taskInput: unknown,
  overrides: { readonly authorId?: string; readonly writerWorkerId?: string } = {},
) {
  return {
    db,
    taskInput,
    authorId: overrides.authorId ?? authorId,
    workId: fixture.chain.workId,
    chapterId: fixture.chapterId,
    writerWorkerId: overrides.writerWorkerId ?? 'worker-adapter',
    provider,
  };
}

async function runRow(candidateId: string): Promise<{
  readonly status: string;
  readonly attemptNo: number;
  readonly lockedBy: string | null;
}> {
  const rows = await db.$queryRawUnsafe<
    Array<{ readonly status: string; readonly attemptNo: number; readonly lockedBy: string | null }>
  >(
    `SELECT "status", "attempt_no" AS "attemptNo", "locked_by" AS "lockedBy"
       FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid`,
    candidateId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('run 不存在');
  }
  return row;
}

async function countRuns(workId: string): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM "novel_continuity_review_runs" WHERE "work_id" = $1::uuid',
    workId,
  );
  return rows[0]?.total ?? 0;
}

async function sideEffectSnapshot(fixture: Fixture): Promise<unknown> {
  const workId = fixture.chain.workId;
  const [runs, contexts, logs, audits, tasks, candidates, chapters] = await Promise.all([
    countRuns(workId),
    db.taskContext.count(),
    db.llmCallLog.count(),
    db.auditLog.count(),
    db.generationTask.findMany({
      where: { workId },
      select: { id: true, status: true },
      orderBy: { id: 'asc' },
    }),
    db.chapterCandidate.findMany({
      where: { workId },
      select: { id: true, status: true },
      orderBy: { id: 'asc' },
    }),
    db.chapter.findMany({
      where: { workId },
      select: { id: true, status: true },
      orderBy: { id: 'asc' },
    }),
  ]);
  return { runs, contexts, logs, audits, tasks, candidates, chapters };
}

async function expectInvalid(value: unknown): Promise<NonRetryableTaskError> {
  const caught = await Promise.resolve()
    .then(() => parseNovelContinuityReviewTaskInput(value))
    .catch((error: unknown) => error);
  expect(caught).toBeInstanceOf(NonRetryableTaskError);
  const error = caught as NonRetryableTaskError;
  expect(error.code).toBe('TASK_INPUT_INVALID');
  return error;
}

describe('parseNovelContinuityReviewTaskInput（C1-D-D-D-E）', () => {
  it('1. 合法 {candidateId}：精确返回白名单对象', () => {
    const input = { candidateId: VALID_CANDIDATE_ID };

    const parsed = parseNovelContinuityReviewTaskInput(input);

    expect(parsed).toEqual({ candidateId: VALID_CANDIDATE_ID });
    expect(Object.keys(parsed)).toEqual(['candidateId']);
    expect(parsed).not.toBe(input);
  });

  it('2. 合法 candidateId + maxChapters，且 UUID 统一小写', () => {
    const parsed = parseNovelContinuityReviewTaskInput({
      candidateId: VALID_CANDIDATE_ID.toUpperCase(),
      maxChapters: 30,
    });

    expect(parsed).toEqual({ candidateId: VALID_CANDIDATE_ID, maxChapters: 30 });
    expect(Object.keys(parsed).sort()).toEqual(['candidateId', 'maxChapters']);
  });

  it('3. null / 字符串 / 数组 / 缺 candidateId → TASK_INPUT_INVALID', async () => {
    for (const value of [null, 'candidate', [], {}, 123, true, undefined]) {
      await expectInvalid(value);
    }
  });

  it('4. 未知键 / __proto__ / constructor / snapshot JSON / Symbol → TASK_INPUT_INVALID', async () => {
    const unknown = { candidateId: VALID_CANDIDATE_ID, extra: 1 };
    const proto = JSON.parse(
      `{"candidateId":"${VALID_CANDIDATE_ID}","__proto__":{"polluted":true}}`,
    ) as unknown;
    const ctor = { candidateId: VALID_CANDIDATE_ID, constructor: 'x' };
    const snapshotJson = JSON.stringify({ candidateId: VALID_CANDIDATE_ID });
    const symbolKey = { candidateId: VALID_CANDIDATE_ID, [Symbol('snapshot')]: 1 };

    for (const value of [unknown, proto, ctor, snapshotJson, symbolKey]) {
      await expectInvalid(value);
    }
  });

  it('5. 随机 / 畸形 candidateId → TASK_INPUT_INVALID', async () => {
    for (const candidateId of [
      'abc',
      '',
      '1111',
      `${VALID_CANDIDATE_ID}0`,
      VALID_CANDIDATE_ID.replace('1', 'g'),
      123,
      null,
    ]) {
      await expectInvalid({ candidateId });
    }
  });

  it('6. maxChapters null / 0 / 负数 / 小数 / NaN / Infinity / 字符串 / boolean → TASK_INPUT_INVALID', async () => {
    for (const maxChapters of [
      null,
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '30',
      true,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      await expectInvalid({ candidateId: VALID_CANDIDATE_ID, maxChapters });
    }
  });

  it('7. 只含 maxChapters 缺 candidateId → TASK_INPUT_INVALID', async () => {
    await expectInvalid({ maxChapters: 30 });
  });

  it('8. 解析错误文案固定，不回显输入 / candidateId / snapshot', async () => {
    const secret = 'SECRET-CANDIDATE-文字-不要回显';
    const error = await expectInvalid({ candidateId: secret, extra: 'snapshot raw' });

    expect(error.message).toBe('continuity.review 任务输入包含未知字段');
    expect(error.message).not.toContain(secret);
    expect(error.message).not.toContain('snapshot');
    expect(error.message).not.toContain('raw');
    expect(error.message.length).toBeLessThan(64);
  });
});

describe('executeNovelContinuityReviewTask（C1-D-D-D-E）', () => {
  it('9. 新 run：Parser + 执行服务串通，Provider 1 次、succeeded', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));

    const result = await executeNovelContinuityReviewTask(
      adapterInput(fixture, stub.provider, { candidateId: fixture.candidateId, maxChapters: 20 }),
    );

    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') {
      throw new Error('期望 succeeded');
    }
    expect(stub.calls()).toBe(1);
    expect(result.usage).toEqual({ promptTokens: 11, completionTokens: 7 });
    expect(result.latencyMs).toBe(3);
    expect(await runRow(fixture.candidateId)).toMatchObject({ status: 'succeeded', attemptNo: 1 });
  });

  it('10. 已有 succeeded：terminal、Provider 0 次、无新 run', async () => {
    const fixture = await seedCandidate();
    const first = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    await executeNovelContinuityReviewTask(
      adapterInput(fixture, first.provider, { candidateId: fixture.candidateId }),
    );

    const second = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const result = await executeNovelContinuityReviewTask(
      adapterInput(fixture, second.provider, { candidateId: fixture.candidateId }),
    );

    expect(result.status).toBe('terminal');
    expect(result.attemptNo).toBe(1);
    expect(second.calls()).toBe(0);
    expect(await countRuns(fixture.chain.workId)).toBe(1);
  });

  it('11. 已有 running：busy、Provider 0 次、不覆盖 owner', async () => {
    const fixture = await seedCandidate();
    await startNovelContinuityReviewAttempt(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: 'stub',
      model: 'stub-model',
      writerWorkerId: 'worker-other',
    });

    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const result = await executeNovelContinuityReviewTask(
      adapterInput(fixture, stub.provider, { candidateId: fixture.candidateId }),
    );

    expect(result.status).toBe('busy');
    expect(stub.calls()).toBe(0);
    expect(await runRow(fixture.candidateId)).toMatchObject({
      status: 'running',
      attemptNo: 1,
      lockedBy: 'worker-other',
    });
  });

  it('12. 已有 failed：retry_required、Provider 0 次、不自动 claim', async () => {
    const fixture = await seedCandidate();
    const failing = stubProvider(() => ({ passed: true }), {
      fail: new ModelProviderError('MODEL_TIMEOUT', '模型超时'),
    });
    await executeNovelContinuityReviewAttempt(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: failing.provider,
      writerWorkerId: 'worker-first',
    }).catch(() => undefined);

    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));
    const result = await executeNovelContinuityReviewTask(
      adapterInput(fixture, stub.provider, { candidateId: fixture.candidateId }),
    );

    expect(result.status).toBe('retry_required');
    expect(result.attemptNo).toBe(1);
    expect(stub.calls()).toBe(0);
    expect(await runRow(fixture.candidateId)).toMatchObject({ status: 'failed', attemptNo: 1 });
  });

  it('13. parser 失败：Provider 0 次、零 run、零副作用、不改状态', async () => {
    const fixture = await seedCandidate();
    const before = await sideEffectSnapshot(fixture);
    const stub = stubProvider(() => ({ passed: true, memoryTruncated: false, issues: [] }));

    const error = await executeNovelContinuityReviewTask(
      adapterInput(fixture, stub.provider, { candidateId: 'not-a-uuid', snapshot: 'raw' }),
    ).catch((caught: unknown) => caught);

    expect((error as { code?: string }).code).toBe('TASK_INPUT_INVALID');
    expect(stub.calls()).toBe(0);
    expect(await sideEffectSnapshot(fixture)).toEqual(before);
  });

  it('14. 安全 DTO 不含正文 / Story Memory / prompt / raw / digest / 租约', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({
      passed: false,
      memoryTruncated: false,
      issues: [issue()],
    }));

    const result = await executeNovelContinuityReviewTask(
      adapterInput(fixture, stub.provider, { candidateId: fixture.candidateId }),
    );

    const dto = JSON.stringify(result);
    for (const forbidden of [
      C1_LONG_TEXT,
      '候选正文',
      'storyBible',
      'inputSnapshot',
      '"prompt"',
      'promptText',
      'messages',
      '"raw"',
      'digest',
      'leaseUntil',
      'lockedBy',
      'apiKey',
    ]) {
      expect(dto).not.toContain(forbidden);
    }
    expect(result.status).toBe('succeeded');
  });
});
