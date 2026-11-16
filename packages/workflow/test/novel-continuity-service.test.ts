/**
 * C1-D-C：Continuity 候选输入装配与纯调用（真实 PostgreSQL）。
 *
 * 覆盖卡内 17 类情形：合法装配 / draft 只来自候选 / 快照投影 / maxChapters /
 * 跨作者与畸形 id / Work 不存在 / 无 Story Bible / Chapter 与 Candidate 身份
 * 门禁 / adopted 候选 / Story Bible 版本与 source refs 损坏 / Provider 错误 /
 * 语义失败 / 输入 Schema 失败 / 零写入。
 */

import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { ModelProvider } from '../src/model-types.js';
import { createNovelContinuityMockProvider } from '../src/novel/continuity-mock.js';
import {
  DEFAULT_CONTINUITY_MAX_CHAPTERS,
  reviewNovelChapterCandidateContinuity,
  type NovelChapterCandidateContinuityReview,
} from '../src/novel/continuity-service.js';
import {
  C1_LONG_TEXT,
  cleanupC1,
  createC1DraftTask,
  seedC1Chapter,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from './helpers/c1-work.js';
import { cleanupWork, closeTestDb, createTestUser, createTestWork, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId = '';
let otherAuthorId = '';
const chains: C1WorkChain[] = [];
const extraWorkIds: string[] = [];
const taskIds: string[] = [];

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
  otherAuthorId = (await createTestUser(db, 'author')).id;
});

afterEach(async () => {
  await cleanupC1(db, {
    runIds: chains.map((chain) => chain.runId),
    workIds: chains.map((chain) => chain.workId),
  });
  for (const workId of extraWorkIds) {
    await cleanupWork(db, workId);
  }
  chains.length = 0;
  extraWorkIds.length = 0;
  taskIds.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

interface CandidateFixture {
  readonly chain: C1WorkChain;
  readonly chapterId: string;
  readonly chapterNo: number;
  readonly candidateId: string;
  readonly taskId: string;
}

/** 在某章下建任务 + 冻结合同 + 候选。 */
async function createCandidateInChapter(
  chain: C1WorkChain,
  chapterId: string,
  options: { readonly content?: string; readonly status?: string } = {},
): Promise<{ candidateId: string; taskId: string }> {
  const { taskId } = await createC1DraftTask(db, {
    authorId,
    workId: chain.workId,
    chapterId,
  });
  taskIds.push(taskId);
  const contract = await db.chapterContract.create({
    data: {
      workId: chain.workId,
      chapterId,
      generationTaskId: taskId,
      versionNo: 1,
      goal: '按已批准大纲推进',
      mustInclude: [],
      mustNotInclude: [],
      sceneBeats: {},
      targetWords: 3000,
    },
    select: { id: true },
  });
  const content = options.content ?? `${C1_LONG_TEXT}候选正文`;
  const candidate = await db.chapterCandidate.create({
    data: {
      workId: chain.workId,
      chapterId,
      generationTaskId: taskId,
      contractId: contract.id,
      content,
      wordCount: 1200,
      structuredPlan: {},
      status: options.status ?? 'candidate',
    },
    select: { id: true },
  });
  return { candidateId: candidate.id, taskId };
}

/** 建 Work + Story Bible + 章节 + 冻结合同 + 候选。 */
async function seedCandidate(
  options: { readonly content?: string; readonly status?: string } = {},
): Promise<CandidateFixture> {
  const chain = await seedC1Work(db, authorId);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const { candidateId, taskId } = await createCandidateInChapter(chain, chapter.chapterId, options);
  return {
    chain,
    chapterId: chapter.chapterId,
    chapterNo: chapter.chapterNo,
    candidateId,
    taskId,
  };
}

/** 计数 Provider：包住正式 Mock，统计真实调用次数。 */
function countingMock(): { readonly provider: ModelProvider; readonly calls: () => number } {
  const inner = createNovelContinuityMockProvider();
  let calls = 0;
  const provider: ModelProvider = {
    name: inner.name,
    defaultModel: inner.defaultModel,
    generateJson(input) {
      calls += 1;
      return inner.generateJson(input);
    },
    generateText(input) {
      calls += 1;
      return inner.generateText(input);
    },
  };
  return { provider, calls: () => calls };
}

async function review(
  fixture: CandidateFixture,
  options: {
    readonly provider?: ModelProvider;
    readonly maxChapters?: number;
    readonly authorId?: string;
    readonly workId?: string;
    readonly chapterId?: string;
    readonly candidateId?: string;
  } = {},
): Promise<NovelChapterCandidateContinuityReview> {
  return reviewNovelChapterCandidateContinuity(db, {
    authorId: options.authorId ?? authorId,
    workId: options.workId ?? fixture.chain.workId,
    chapterId: options.chapterId ?? fixture.chapterId,
    candidateId: options.candidateId ?? fixture.candidateId,
    provider: options.provider ?? createNovelContinuityMockProvider(),
    ...(options.maxChapters === undefined ? {} : { maxChapters: options.maxChapters }),
  });
}

/** 原样传入 `maxChapters`（含 null / 非 number / NaN 等运行时非法值）。 */
async function reviewRaw(
  fixture: CandidateFixture,
  options: {
    readonly provider: ModelProvider;
    readonly maxChapters?: unknown;
    readonly omit?: boolean;
  },
): Promise<NovelChapterCandidateContinuityReview> {
  const base = {
    authorId,
    workId: fixture.chain.workId,
    chapterId: fixture.chapterId,
    candidateId: fixture.candidateId,
    provider: options.provider,
  };
  const input = options.omit === true ? base : { ...base, maxChapters: options.maxChapters };
  return reviewNovelChapterCandidateContinuity(
    db,
    input as unknown as Parameters<typeof reviewNovelChapterCandidateContinuity>[1],
  );
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    const candidate = error as Error & { readonly code?: string };
    expect(candidate.code).toBe(code);
    return candidate;
  }
  throw new Error(`expected ${code}, but the call resolved`);
}

/** 零写入快照：Story Bible 三表、候选行、任务上下文、审计、LLM 日志。 */
async function writeSnapshot(
  fixture: CandidateFixture,
  actorId: string,
): Promise<Record<string, unknown>> {
  const workIds = [fixture.chain.workId];
  return {
    bibles: await db.storyBible.count({ where: { workId: { in: workIds } } }),
    versions: await db.storyBibleVersion.count({
      where: { storyBible: { workId: { in: workIds } } },
    }),
    nodes: await db.storyBibleNode.count({
      where: { version: { storyBible: { workId: { in: workIds } } } },
    }),
    candidates: await db.chapterCandidate.findMany({
      where: { workId: { in: workIds } },
      select: { id: true, status: true, content: true, wordCount: true },
      orderBy: { id: 'asc' },
    }),
    contexts: await db.taskContext.count({ where: { taskId: { in: [...taskIds] } } }),
    audits: await db.auditLog.count({ where: { actorId } }),
    llmLogs: await db.llmCallLog.count({ where: { taskId: { in: [...taskIds] } } }),
  };
}

const REVIEW_KEYS = [
  'candidateId',
  'chapterId',
  'chapterNo',
  'issues',
  'memoryTruncated',
  'model',
  'passed',
  'provider',
  'storyBibleId',
  'storyBibleVersionNo',
  'usage',
  'workId',
];

describe('reviewNovelChapterCandidateContinuity', () => {
  it('1. 合法候选返回 12 字段白名单与真实快照投影', async () => {
    const fixture = await seedCandidate();
    const { provider } = countingMock();
    const reviewResult = await review(fixture, { provider });

    expect(Object.keys(reviewResult).sort()).toEqual(REVIEW_KEYS);
    expect(reviewResult.workId).toBe(fixture.chain.workId);
    expect(reviewResult.chapterId).toBe(fixture.chapterId);
    expect(reviewResult.candidateId).toBe(fixture.candidateId);
    expect(reviewResult.chapterNo).toBe(fixture.chapterNo);

    const header = await db.storyBible.findUniqueOrThrow({
      where: { workId: fixture.chain.workId },
      select: { id: true, currentVersion: true },
    });
    expect(reviewResult.storyBibleId).toBe(header.id);
    expect(reviewResult.storyBibleVersionNo).toBe(header.currentVersion);
    expect(reviewResult.provider).toBe('mock');
    expect(reviewResult.model).toBe('mock-novel-continuity');
    expect(reviewResult.usage.promptTokens).toBeGreaterThan(0);
    expect(reviewResult.memoryTruncated).toBe(false);
    expect(reviewResult.passed).toBe(false);
    expect(reviewResult.issues).toHaveLength(1);
  });

  it('2. draft 只来自候选正文：evidence 命中候选首段，DTO 不含正文全文', async () => {
    const fixture = await seedCandidate({
      content: `雾潮漫过旧港石阶。\n${C1_LONG_TEXT}沈砚握紧铜钥匙。`,
    });
    const reviewResult = await review(fixture);
    expect(reviewResult.issues[0]?.evidence).toBe('雾潮漫过旧港石阶。');
    const serialized = JSON.stringify(reviewResult);
    expect(serialized).not.toContain(C1_LONG_TEXT);
    expect(serialized).not.toContain('沈砚握紧铜钥匙。');
  });

  it('3. 快照引用取自已定稿章节 / accepted fact / 节点投影', async () => {
    const fixture = await seedCandidate();
    const chapterVersion = await db.chapterVersion.create({
      data: {
        workId: fixture.chain.workId,
        chapterId: fixture.chapterId,
        versionNo: 1,
        source: 'human',
        content: `${C1_LONG_TEXT}已定稿正文`,
        wordCount: 1200,
        createdBy: authorId,
      },
      select: { id: true },
    });
    await db.chapter.update({
      where: { id: fixture.chapterId },
      data: { status: 'finalized' },
    });
    await db.chapterSummary.create({
      data: {
        workId: fixture.chain.workId,
        chapterId: fixture.chapterId,
        sourceVersionId: chapterVersion.id,
        agentName: 'summarizer.chapter',
        agentVersion: '1.0.0',
        provider: 'mock',
        model: 'mock-model',
        summary: '第一章摘要',
      },
    });
    const run = await db.chapterFactRun.create({
      data: {
        workId: fixture.chain.workId,
        chapterId: fixture.chapterId,
        sourceVersionId: chapterVersion.id,
        agentName: 'extractor.chapter_facts',
        agentVersion: '1.0.0',
        provider: 'mock',
        model: 'mock-model',
        status: 'succeeded',
        finishedAt: new Date(),
      },
      select: { id: true },
    });
    const fact = await db.chapterFactCandidate.create({
      data: {
        runId: run.id,
        workId: fixture.chain.workId,
        chapterId: fixture.chapterId,
        sourceVersionId: chapterVersion.id,
        factType: 'plot_thread',
        payload: { summary: '雾潮异常' },
      },
      select: { id: true },
    });
    await db.chapterFactDecision.create({
      data: {
        workId: fixture.chain.workId,
        chapterId: fixture.chapterId,
        sourceVersionId: chapterVersion.id,
        candidateId: fact.id,
        decision: 'accepted',
        decidedBy: authorId,
      },
    });

    const reviewResult = await review(fixture);
    expect(reviewResult.issues[0]?.relatedFactIds).toEqual([fact.id]);
    expect(reviewResult.issues[0]?.relatedChapterNos).toEqual([fixture.chapterNo]);
    expect(reviewResult.issues[0]?.relatedNodeKeys.length).toBe(1);

    // 清理事实表（append-only 触发器）。
    await tamperWithDisabledTriggers(
      db,
      ['chapter_fact_decisions', 'chapter_fact_candidates', 'chapter_fact_runs'],
      async (tx) => {
        await tx.chapterFactDecision.deleteMany({ where: { workId: fixture.chain.workId } });
        await tx.chapterFactCandidate.deleteMany({ where: { workId: fixture.chain.workId } });
        await tx.chapterFactRun.deleteMany({ where: { workId: fixture.chain.workId } });
      },
    );
  });

  it('4. maxChapters 缺省不截断、显式过小触发 memoryTruncated', async () => {
    const fixture = await seedCandidate();
    const first = await review(fixture);
    expect(first.memoryTruncated).toBe(false);

    // 造两个额外 finalized 章节（无摘要，仅用于 eligible 计数）。
    await db.chapter.update({ where: { id: fixture.chapterId }, data: { status: 'finalized' } });
    await db.chapter.createMany({
      data: [
        {
          workId: fixture.chain.workId,
          chapterNo: fixture.chapterNo + 1,
          title: '第二章',
          status: 'finalized',
        },
        {
          workId: fixture.chain.workId,
          chapterNo: fixture.chapterNo + 2,
          title: '第三章',
          status: 'finalized',
        },
      ],
    });
    const truncated = await review(fixture, { maxChapters: 1 });
    expect(truncated.memoryTruncated).toBe(true);
    expect(DEFAULT_CONTINUITY_MAX_CHAPTERS).toBe(50);
  });

  it('5. maxChapters 非法 → VALIDATION_FAILED 且 Provider 0 次', async () => {
    const fixture = await seedCandidate();
    const { provider, calls } = countingMock();
    await expectCode(review(fixture, { provider, maxChapters: 0 }), 'VALIDATION_FAILED');
    expect(calls()).toBe(0);
  });

  it('6. 跨作者 → NOVEL_STORY_BIBLE_NOT_FOUND 且 Provider 0 次', async () => {
    const fixture = await seedCandidate();
    const { provider, calls } = countingMock();
    await expectCode(
      review(fixture, { provider, authorId: otherAuthorId }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    expect(calls()).toBe(0);
  });

  it('7. 畸形 workId / authorId → NOVEL_STORY_BIBLE_NOT_FOUND', async () => {
    const fixture = await seedCandidate();
    const { provider, calls } = countingMock();
    await expectCode(
      review(fixture, { provider, workId: 'not-a-uuid' }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    await expectCode(
      review(fixture, { provider, authorId: '../etc' }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    expect(calls()).toBe(0);
  });

  it('8. Work 不存在 → NOVEL_STORY_BIBLE_NOT_FOUND', async () => {
    const fixture = await seedCandidate();
    const { provider, calls } = countingMock();
    await expectCode(
      review(fixture, { provider, workId: randomUUID() }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    expect(calls()).toBe(0);
  });

  it('9. Work 无 Story Bible → NOVEL_STORY_BIBLE_NOT_FOUND', async () => {
    const plainWork = await createTestWork(db, authorId);
    extraWorkIds.push(plainWork.id);
    const chapter = await db.chapter.create({
      data: { workId: plainWork.id, chapterNo: 1, title: '第一章' },
      select: { id: true },
    });
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: plainWork.id,
      chapterId: chapter.id,
    });
    taskIds.push(taskId);
    const contract = await db.chapterContract.create({
      data: {
        workId: plainWork.id,
        chapterId: chapter.id,
        generationTaskId: taskId,
        versionNo: 1,
        goal: '无 Story Bible 的候选',
        mustInclude: [],
        mustNotInclude: [],
        sceneBeats: {},
        targetWords: 3000,
      },
      select: { id: true },
    });
    const candidate = await db.chapterCandidate.create({
      data: {
        workId: plainWork.id,
        chapterId: chapter.id,
        generationTaskId: taskId,
        contractId: contract.id,
        content: `${C1_LONG_TEXT}无记忆候选`,
        wordCount: 1200,
        structuredPlan: {},
        status: 'candidate',
      },
      select: { id: true },
    });
    const { provider, calls } = countingMock();
    await expectCode(
      reviewNovelChapterCandidateContinuity(db, {
        authorId,
        workId: plainWork.id,
        chapterId: chapter.id,
        candidateId: candidate.id,
        provider,
      }),
      'NOVEL_STORY_BIBLE_NOT_FOUND',
    );
    expect(calls()).toBe(0);
  });

  it('10. Chapter 不属于该 Work → CHAPTER_CANDIDATE_NOT_FOUND', async () => {
    const fixture = await seedCandidate();
    const anotherWork = await createTestWork(db, authorId);
    extraWorkIds.push(anotherWork.id);
    const foreignChapter = await db.chapter.create({
      data: { workId: anotherWork.id, chapterNo: 1, title: '外部章节' },
      select: { id: true },
    });
    const { provider, calls } = countingMock();
    await expectCode(
      review(fixture, { provider, chapterId: foreignChapter.id }),
      'CHAPTER_CANDIDATE_NOT_FOUND',
    );
    expect(calls()).toBe(0);
  });

  it('11. 畸形 chapterId / candidateId → CHAPTER_CANDIDATE_NOT_FOUND', async () => {
    const fixture = await seedCandidate();
    const { provider, calls } = countingMock();
    await expectCode(
      review(fixture, { provider, chapterId: 'chapter-1' }),
      'CHAPTER_CANDIDATE_NOT_FOUND',
    );
    await expectCode(
      review(fixture, { provider, candidateId: 'undefined' }),
      'CHAPTER_CANDIDATE_NOT_FOUND',
    );
    expect(calls()).toBe(0);
  });

  it('12. Candidate 不属于该 Chapter → CHAPTER_CANDIDATE_NOT_FOUND', async () => {
    const fixture = await seedCandidate();
    const secondChapter = await db.chapter.create({
      data: { workId: fixture.chain.workId, chapterNo: fixture.chapterNo + 100, title: '另一章' },
      select: { id: true },
    });
    const other = await createCandidateInChapter(fixture.chain, secondChapter.id);
    const { provider, calls } = countingMock();
    await expectCode(
      review(fixture, { provider, candidateId: other.candidateId }),
      'CHAPTER_CANDIDATE_NOT_FOUND',
    );
    expect(calls()).toBe(0);
  });

  it('13. 随机 candidateId → CHAPTER_CANDIDATE_NOT_FOUND', async () => {
    const fixture = await seedCandidate();
    const { provider, calls } = countingMock();
    await expectCode(
      review(fixture, { provider, candidateId: randomUUID() }),
      'CHAPTER_CANDIDATE_NOT_FOUND',
    );
    expect(calls()).toBe(0);
  });

  it('14. 已 adopted 候选 → CHAPTER_CANDIDATE_NOT_FOUND', async () => {
    const fixture = await seedCandidate();
    await tamperWithDisabledTriggers(db, ['chapter_candidates'], async (tx) => {
      await tx.chapterCandidate.update({
        where: { id: fixture.candidateId },
        data: { status: 'adopted' },
      });
    });
    const { provider, calls } = countingMock();
    await expectCode(review(fixture, { provider }), 'CHAPTER_CANDIDATE_NOT_FOUND');
    expect(calls()).toBe(0);
  });

  it('15. Story Bible currentVersion 漂移 → DEPENDENCY_INVALID 且 Provider 0 次', async () => {
    const fixture = await seedCandidate();
    await tamperWithDisabledTriggers(db, ['story_bibles'], async (tx) => {
      await tx.storyBible.update({
        where: { workId: fixture.chain.workId },
        data: { currentVersion: 999 },
      });
    });
    const { provider, calls } = countingMock();
    await expectCode(review(fixture, { provider }), 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');
    expect(calls()).toBe(0);
  });

  it('16. Story Bible source refs 漂移 → DEPENDENCY_INVALID 且 Provider 0 次', async () => {
    const fixture = await seedCandidate();
    const header = await db.storyBible.findUniqueOrThrow({
      where: { workId: fixture.chain.workId },
      select: { id: true, currentVersion: true },
    });
    const version = await db.storyBibleVersion.findUniqueOrThrow({
      where: {
        storyBibleId_versionNo: {
          storyBibleId: header.id,
          versionNo: header.currentVersion,
        },
      },
      select: {
        worldArtifactId: true,
        worldRevisionNo: true,
      },
    });
    // 让 concept ref 指向 world 的 approved revision：FK 仍合法，但类型漂移。
    await tamperWithDisabledTriggers(db, ['story_bible_versions'], async (tx) => {
      await tx.storyBibleVersion.update({
        where: {
          storyBibleId_versionNo: {
            storyBibleId: header.id,
            versionNo: header.currentVersion,
          },
        },
        data: {
          conceptArtifactId: version.worldArtifactId,
          conceptRevisionNo: version.worldRevisionNo,
        },
      });
    });
    const { provider, calls } = countingMock();
    await expectCode(review(fixture, { provider }), 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');
    expect(calls()).toBe(0);
  });

  it('17. Provider 错误原样传播且只调用一次', async () => {
    const fixture = await seedCandidate();
    let calls = 0;
    const provider: ModelProvider = {
      name: 'failing',
      defaultModel: 'failing-model',
      generateJson() {
        calls += 1;
        return Promise.reject(new Error('provider-boom'));
      },
      generateText() {
        calls += 1;
        return Promise.reject(new Error('provider-boom'));
      },
    };
    await expect(review(fixture, { provider })).rejects.toThrow('provider-boom');
    expect(calls).toBe(1);
  });

  it('18. 语义失败 → AGENT_OUTPUT_INVALID 且调用一次', async () => {
    const fixture = await seedCandidate();
    let calls = 0;
    const provider: ModelProvider = {
      name: 'bad-output',
      defaultModel: 'bad-output-model',
      generateJson() {
        calls += 1;
        return Promise.resolve({
          json: {
            passed: false,
            memoryTruncated: false,
            issues: [
              {
                severity: 'medium',
                category: 'realm',
                evidence: '不存在的引文',
                explanation: '境界矛盾。',
                suggestion: '核对境界记录。',
                relatedFactIds: [],
                relatedNodeKeys: [],
                relatedChapterNos: [],
              },
            ],
          },
          provider: 'bad-output',
          model: 'bad-output-model',
          usage: { promptTokens: 10, completionTokens: 5 },
          latencyMs: 0,
        });
      },
      generateText() {
        calls += 1;
        return Promise.reject(new Error('not used'));
      },
    };
    await expect(review(fixture, { provider })).rejects.toMatchObject({
      code: 'AGENT_OUTPUT_INVALID',
    });
    expect(calls).toBe(1);
  });

  it('19. 候选正文恰好 200000 字（上界）仍可调用，DTO 不含正文', async () => {
    const fixture = await seedCandidate({ content: '雨'.repeat(200_000) });
    const { provider, calls } = countingMock();
    const reviewResult = await review(fixture, { provider });
    expect(calls()).toBe(1);
    expect(reviewResult.issues[0]?.evidence.length).toBeLessThanOrEqual(120);
    expect(JSON.stringify(reviewResult)).not.toContain('雨'.repeat(500));
  });

  it('20. 成功与失败路径都零写入', async () => {
    const fixture = await seedCandidate();
    const before = await writeSnapshot(fixture, authorId);
    const success = await review(fixture);
    expect(success.passed).toBe(false);
    expect(await writeSnapshot(fixture, authorId)).toEqual(before);

    await tamperWithDisabledTriggers(db, ['story_bibles'], async (tx) => {
      await tx.storyBible.update({
        where: { workId: fixture.chain.workId },
        data: { currentVersion: 999 },
      });
    });
    await expectCode(review(fixture), 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');
    expect(await writeSnapshot(fixture, authorId)).toEqual(before);
  });

  it('21. maxChapters 省略 / undefined 使用默认 50，Provider 一次', async () => {
    const fixture = await seedCandidate();
    expect(DEFAULT_CONTINUITY_MAX_CHAPTERS).toBe(50);

    const omitted = countingMock();
    const omittedResult = await reviewRaw(fixture, { provider: omitted.provider, omit: true });
    expect(omittedResult.memoryTruncated).toBe(false);
    expect(omitted.calls()).toBe(1);

    const explicit = countingMock();
    const explicitResult = await reviewRaw(fixture, {
      provider: explicit.provider,
      maxChapters: undefined,
    });
    expect(explicitResult.memoryTruncated).toBe(false);
    expect(explicit.calls()).toBe(1);
  });

  it('22. maxChapters 非法值统一 VALIDATION_FAILED、Provider 0 次且零写入', async () => {
    const fixture = await seedCandidate();
    const before = await writeSnapshot(fixture, authorId);
    const invalidValues: readonly (readonly [string, unknown])[] = [
      ['null', null],
      ["'50'", '50'],
      ['true', true],
      ['{}', {}],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['-Infinity', Number.NEGATIVE_INFINITY],
      ['0', 0],
      ['-1', -1],
      ['1.5', 1.5],
    ];

    for (const [label, value] of invalidValues) {
      const { provider, calls } = countingMock();
      await expectCode(reviewRaw(fixture, { provider, maxChapters: value }), 'VALIDATION_FAILED');
      expect(calls(), label).toBe(0);
      expect(await writeSnapshot(fixture, authorId), label).toEqual(before);
    }
  });

  it('23. maxChapters 1 / 50 / 101 / MAX_SAFE_INTEGER 按既有 clamp 与截断规则', async () => {
    const fixture = await seedCandidate();
    await db.chapter.update({ where: { id: fixture.chapterId }, data: { status: 'finalized' } });
    await db.chapter.createMany({
      data: [
        {
          workId: fixture.chain.workId,
          chapterNo: fixture.chapterNo + 1,
          title: '第二章',
          status: 'finalized',
        },
        {
          workId: fixture.chain.workId,
          chapterNo: fixture.chapterNo + 2,
          title: '第三章',
          status: 'finalized',
        },
      ],
    });
    const legalValues: readonly (readonly [number, boolean])[] = [
      [1, true],
      [50, false],
      [101, false],
      [Number.MAX_SAFE_INTEGER, false],
    ];

    for (const [value, truncated] of legalValues) {
      const { provider, calls } = countingMock();
      const result = await reviewRaw(fixture, { provider, maxChapters: value });
      expect(result.memoryTruncated, String(value)).toBe(truncated);
      expect(calls(), String(value)).toBe(1);
    }
  });
});
