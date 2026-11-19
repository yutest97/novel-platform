/**
 * C1-D-D-B：Continuity 成功结果持久化服务（真实 PostgreSQL）。
 *
 * 覆盖：成功落库、同输入幂等、非成功不落库、摘要、并发去重、零副作用、
 * 手工坏行不覆盖、issue 数量一致、maxChapters 语义。
 */

import { createHash, randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { stableStringify } from '../src/novel/artifact-support.js';
import { createNovelContinuityMockProvider } from '../src/novel/continuity-mock.js';
import { persistNovelChapterCandidateContinuityReview } from '../src/novel/continuity-review-store.js';
import { buildStoryMemorySnapshot } from '../src/novel/story-memory-snapshot.js';
import type { ModelProvider } from '../src/model-types.js';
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
  readonly chapterNo: number;
  readonly taskId: string;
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
  await cleanupC1(db, {
    runIds: chains.map((chain) => chain.runId),
    workIds,
  });
  chains.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

async function seedCandidate(options: { readonly authorId?: string } = {}): Promise<Fixture> {
  const chain = await seedC1Work(db, options.authorId ?? authorId);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const { taskId } = await createC1DraftTask(db, {
    authorId: options.authorId ?? authorId,
    workId: chain.workId,
    chapterId: chapter.chapterId,
  });
  const contract = await db.chapterContract.create({
    data: {
      workId: chain.workId,
      chapterId: chapter.chapterId,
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
  const candidate = await db.chapterCandidate.create({
    data: {
      workId: chain.workId,
      chapterId: chapter.chapterId,
      generationTaskId: taskId,
      contractId: contract.id,
      content: `${C1_LONG_TEXT}候选正文`,
      wordCount: 1200,
      structuredPlan: {},
      status: 'candidate',
    },
    select: { id: true },
  });
  return {
    chain,
    chapterId: chapter.chapterId,
    chapterNo: chapter.chapterNo,
    taskId,
    candidateId: candidate.id,
  };
}

function stubOutput(overrides: Record<string, unknown> = {}): unknown {
  return {
    passed: true,
    memoryTruncated: false,
    issues: [],
    ...overrides,
  };
}

interface CountingProvider {
  readonly provider: ModelProvider;
  readonly calls: () => number;
}

function stubProvider(
  respond: () => unknown,
  options: { readonly delayMs?: number; readonly fail?: Error } = {},
): CountingProvider {
  let calls = 0;
  const provider: ModelProvider = {
    name: 'stub',
    defaultModel: 'stub-model',
    async generateJson() {
      calls += 1;
      if (options.delayMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
      if (options.fail !== undefined) {
        throw options.fail;
      }
      return {
        json: respond(),
        provider: 'stub',
        model: 'stub-model',
        usage: { promptTokens: 11, completionTokens: 7 },
        latencyMs: 3,
      };
    },
    async generateText(): Promise<never> {
      throw new Error('stub 不支持 generateText');
    },
  };
  return { provider, calls: () => calls };
}

function oneIssueOutput(): unknown {
  return {
    passed: false,
    memoryTruncated: false,
    issues: [
      {
        severity: 'high',
        category: 'timeline',
        evidence: '雨落在青瓦上，他数着更声。',
        explanation: '与既有事实的时间线冲突。',
        suggestion: '改为五年前，或补一段回港交代。',
        relatedFactIds: [],
        relatedNodeKeys: [],
        relatedChapterNos: [],
      },
    ],
  };
}

async function countRuns(fixture: Fixture): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
    fixture.candidateId,
  );
  return rows[0]?.total ?? 0;
}

async function countIssues(fixture: Fixture): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM "novel_continuity_review_issues" WHERE "candidate_id" = $1::uuid',
    fixture.candidateId,
  );
  return rows[0]?.total ?? 0;
}

async function readRunRows(fixture: Fixture): Promise<
  Array<{
    id: string;
    status: string;
    passed: boolean | null;
    issueCount: number;
    memoryTruncated: boolean;
    sourceRevisions: unknown;
    sourceRevisionsDigest: string;
    inputDigest: string;
    provider: string;
    model: string;
  }>
> {
  return db.$queryRawUnsafe(
    `SELECT "id", "status", "passed", "issue_count" AS "issueCount",
            "memory_truncated" AS "memoryTruncated",
            "source_revisions" AS "sourceRevisions",
            "source_revisions_digest" AS "sourceRevisionsDigest",
            "input_digest" AS "inputDigest",
            "provider", "model"
       FROM "novel_continuity_review_runs"
      WHERE "candidate_id" = $1::uuid`,
    fixture.candidateId,
  );
}

function sha256(value: unknown): string {
  return createHash('sha256').update(stableStringify(value), 'utf8').digest('hex');
}

/** 成功持久化不涉及的既有数据快照。 */
async function sideEffectSnapshot(fixture: Fixture): Promise<unknown> {
  const workId = fixture.chain.workId;
  const [bibles, versions, nodes, chapters, candidates, tasks, contracts] = await Promise.all([
    db.storyBible.count({ where: { workId } }),
    db.storyBibleVersion.count({ where: { storyBible: { workId } } }),
    db.storyBibleNode.count({ where: { version: { storyBible: { workId } } } }),
    db.chapter.findMany({
      where: { workId },
      select: { id: true, status: true, updatedAt: true },
      orderBy: { id: 'asc' },
    }),
    db.chapterCandidate.findMany({
      where: { workId },
      select: { id: true, status: true, content: true, wordCount: true },
      orderBy: { id: 'asc' },
    }),
    db.generationTask.findMany({
      where: { workId },
      select: { id: true, status: true, updatedAt: true },
      orderBy: { id: 'asc' },
    }),
    db.chapterContract.findMany({
      where: { workId },
      select: { id: true },
      orderBy: { id: 'asc' },
    }),
  ]);
  const [contexts, audits, logs] = await Promise.all([
    db.taskContext.count({ where: { taskId: fixture.taskId } }),
    db.auditLog.count({ where: { actorId: authorId } }),
    db.llmCallLog.count({ where: { taskId: fixture.taskId } }),
  ]);
  return {
    bibles,
    versions,
    nodes,
    chapters,
    candidates,
    tasks,
    contracts,
    contexts,
    audits,
    logs,
  };
}

describe('persistNovelChapterCandidateContinuityReview（C1-D-D-B）', () => {
  it('1. 成功落库：1 条 run + 1 条 issue，DTO 白名单字段正确', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(oneIssueOutput);

    const record = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stub.provider,
    });

    expect(record).toMatchObject({
      deduplicated: false,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      chapterNo: fixture.chapterNo,
      storyBibleId: fixture.chain.storyBibleId,
      passed: false,
      memoryTruncated: false,
      issueCount: 1,
      provider: 'stub',
      model: 'stub-model',
      usage: { promptTokens: 11, completionTokens: 7 },
    });
    expect(record.issues).toHaveLength(1);
    expect(record.issues[0]).toMatchObject({ severity: 'high', category: 'timeline' });

    const runs = await readRunRows(fixture);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: record.runId,
      status: 'succeeded',
      passed: false,
      issueCount: 1,
      memoryTruncated: false,
    });
    expect(await countIssues(fixture)).toBe(1);
    expect(stub.calls()).toBe(1);
  });

  it('2. 同输入第二次直接读回：deduplicated=true、不重复调 Provider、不覆盖', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(oneIssueOutput);
    const input = {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stub.provider,
    };

    const first = await persistNovelChapterCandidateContinuityReview(db, input);
    const second = await persistNovelChapterCandidateContinuityReview(db, input);

    expect(second.deduplicated).toBe(true);
    expect(second.runId).toBe(first.runId);
    expect(second.issues).toEqual(first.issues);
    expect(second.usage).toBeNull();
    expect(second.provider).toBe('stub');
    expect(stub.calls()).toBe(1);
    expect(await countRuns(fixture)).toBe(1);
    expect(await countIssues(fixture)).toBe(1);
  });

  it('3. run / issue 行与 DTO 都不含正文、prompt、原始响应或租约', async () => {
    const fixture = await seedCandidate();
    const record = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stubProvider(oneIssueOutput).provider,
    });

    const runJson = await db.$queryRawUnsafe<Array<{ j: string }>>(
      'SELECT row_to_json(r)::text AS "j" FROM "novel_continuity_review_runs" r WHERE "candidate_id" = $1::uuid',
      fixture.candidateId,
    );
    const issueJson = await db.$queryRawUnsafe<Array<{ j: string }>>(
      'SELECT row_to_json(i)::text AS "j" FROM "novel_continuity_review_issues" i WHERE "candidate_id" = $1::uuid',
      fixture.candidateId,
    );
    const stored = `${runJson[0]?.j ?? ''}${issueJson[0]?.j ?? ''}`;
    expect(stored).not.toContain(C1_LONG_TEXT);
    expect(stored).not.toContain('候选正文');
    expect(stored).not.toContain('messages');
    // 生命周期列存在，但成功结果必须是终止态：锁 / 租约全部为 null
    expect(stored).toContain('"locked_by":null');
    expect(stored).toContain('"lease_until":null');
    expect(stored).toContain('"heartbeat_at":null');

    const dto = JSON.stringify(record);
    expect(dto).not.toContain(C1_LONG_TEXT);
    expect(dto).not.toContain('"prompt"');
    expect(dto).not.toContain('inputDigest');
    expect(dto).not.toContain('sourceRevisions');
    expect(dto).not.toContain('lease');
    expect(dto).not.toContain('locked');
  });

  it('4. source_revisions 与 Story Memory 七类完全一致，两个 digest 为 64 位小写 hex', async () => {
    const fixture = await seedCandidate();
    await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stubProvider(oneIssueOutput).provider,
    });

    const snapshot = await buildStoryMemorySnapshot(db, {
      authorId,
      workId: fixture.chain.workId,
      maxChapters: 50,
    });
    const runs = await readRunRows(fixture);
    expect(runs[0]?.sourceRevisions).toEqual(snapshot.sourceRevisions);
    expect(runs[0]?.sourceRevisionsDigest).toBe(sha256(snapshot.sourceRevisions));
    expect(runs[0]?.sourceRevisionsDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(runs[0]?.inputDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(runs[0]?.inputDigest).not.toBe(runs[0]?.sourceRevisionsDigest);
  });

  it('5. input_digest 对对象键顺序稳定（stableStringify）', () => {
    expect(sha256({ b: 2, a: 1, c: { y: 2, x: 1 } })).toBe(
      sha256({ c: { x: 1, y: 2 }, a: 1, b: 2 }),
    );
    expect(sha256({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('6. passed=true 成功：issue_count=0、不写 issue', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => stubOutput());

    const record = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stub.provider,
    });

    expect(record.passed).toBe(true);
    expect(record.issueCount).toBe(0);
    expect(record.issues).toEqual([]);
    expect(await countIssues(fixture)).toBe(0);
  });

  it('7. 结构化问题原样读回（severity / category / 文本 / 引用）', async () => {
    const fixture = await seedCandidate();
    const snapshot = await buildStoryMemorySnapshot(db, {
      authorId,
      workId: fixture.chain.workId,
      maxChapters: 50,
    });
    const nodeKey = snapshot.storyBibleNodes[0]?.nodeKey as string;
    expect(nodeKey).toBeDefined();

    await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stubProvider(() => ({
        passed: false,
        memoryTruncated: false,
        issues: [
          {
            severity: 'low',
            category: 'foreshadow',
            evidence: '雨落在青瓦上，他数着更声。',
            explanation: '道具外观前后不一致。',
            suggestion: '统一为潮纹，或在第十章解释磨损。',
            relatedFactIds: [],
            relatedNodeKeys: [nodeKey],
            relatedChapterNos: [],
          },
        ],
      })).provider,
    });

    const record = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: createNovelContinuityMockProvider(),
    });
    expect(record.deduplicated).toBe(true);
    expect(record.issues[0]).toEqual({
      severity: 'low',
      category: 'foreshadow',
      evidence: '雨落在青瓦上，他数着更声。',
      explanation: '道具外观前后不一致。',
      suggestion: '统一为潮纹，或在第十章解释磨损。',
      relatedFactIds: [],
      relatedNodeKeys: [nodeKey],
      relatedChapterNos: [],
    });
  });

  it('8. Provider error 原样传播且零写入', async () => {
    const fixture = await seedCandidate();
    const failure = new Error('provider boom');
    const stub = stubProvider(() => stubOutput(), { fail: failure });

    await expect(
      persistNovelChapterCandidateContinuityReview(db, {
        authorId,
        workId: fixture.chain.workId,
        chapterId: fixture.chapterId,
        candidateId: fixture.candidateId,
        provider: stub.provider,
      }),
    ).rejects.toThrow('provider boom');
    expect(stub.calls()).toBe(1);
    expect(await countRuns(fixture)).toBe(0);
    expect(await countIssues(fixture)).toBe(0);
  });

  it('9. AGENT_OUTPUT_INVALID：保留调用元数据且零写入', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(() => ({ passed: true }));

    const error = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stub.provider,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as { code?: string }).code).toBe('AGENT_OUTPUT_INVALID');
    expect((error as { callMetadata?: unknown }).callMetadata).toEqual({
      provider: 'stub',
      model: 'stub-model',
      usage: { promptTokens: 11, completionTokens: 7 },
      latencyMs: 3,
    });
    expect(await countRuns(fixture)).toBe(0);
    expect(await countIssues(fixture)).toBe(0);
  });

  it('10. 非法 maxChapters 沿用 VALIDATION_FAILED，Provider 0 次、零写入', async () => {
    const fixture = await seedCandidate();
    const invalid: readonly unknown[] = [null, '50', true, {}, Number.NaN, 0, -1, 1.5];
    for (const value of invalid) {
      const stub = stubProvider(oneIssueOutput);
      const error = await persistNovelChapterCandidateContinuityReview(db, {
        authorId,
        workId: fixture.chain.workId,
        chapterId: fixture.chapterId,
        candidateId: fixture.candidateId,
        maxChapters: value as number,
        provider: stub.provider,
      }).catch((caught: unknown) => caught);
      expect((error as { code?: string }).code, String(value)).toBe('VALIDATION_FAILED');
      expect(stub.calls(), String(value)).toBe(0);
    }
    expect(await countRuns(fixture)).toBe(0);
  });

  it('11. 跨作者 / 跨章节 / adopted 候选：Provider 0 次、零写入', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();

    const cases = [
      { authorId: otherAuthorId },
      { chapterId: other.chapterId },
      { candidateId: other.candidateId },
    ];
    for (const patch of cases) {
      const stub = stubProvider(oneIssueOutput);
      const error = await persistNovelChapterCandidateContinuityReview(db, {
        authorId,
        workId: fixture.chain.workId,
        chapterId: fixture.chapterId,
        candidateId: fixture.candidateId,
        ...patch,
        provider: stub.provider,
      }).catch((caught: unknown) => caught);
      expect(['NOVEL_STORY_BIBLE_NOT_FOUND', 'CHAPTER_CANDIDATE_NOT_FOUND']).toContain(
        (error as { code?: string }).code,
      );
      expect(stub.calls()).toBe(0);
    }

    await tamperWithDisabledTriggers(db, ['chapter_candidates'], async (tx) => {
      await tx.$executeRawUnsafe(
        'UPDATE "chapter_candidates" SET "status" = $2 WHERE "id" = $1::uuid',
        fixture.candidateId,
        'adopted',
      );
    });
    const stub = stubProvider(oneIssueOutput);
    const error = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stub.provider,
    }).catch((caught: unknown) => caught);
    expect((error as { code?: string }).code).toBe('CHAPTER_CANDIDATE_NOT_FOUND');
    expect(stub.calls()).toBe(0);
    expect(await countRuns(fixture)).toBe(0);
    expect(await countRuns(other)).toBe(0);
  });

  it('12. 并发同输入只落一条 run，另一方 deduplicated=true', async () => {
    const fixture = await seedCandidate();
    const stub = stubProvider(oneIssueOutput, { delayMs: 100 });
    const input = {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stub.provider,
    };

    const [first, second] = await Promise.all([
      persistNovelChapterCandidateContinuityReview(db, input),
      persistNovelChapterCandidateContinuityReview(db, input),
    ]);

    expect(first.runId).toBe(second.runId);
    expect([first.deduplicated, second.deduplicated].sort()).toEqual([false, true]);
    // 契约只要求唯一 run / issues：第二个并发调用可能在前置读取阶段就命中
    // 已成功结果（Provider 1 次），也可能两个都真正调用 Provider（2 次）。
    expect([1, 2]).toContain(stub.calls());
    expect(await countRuns(fixture)).toBe(1);
    expect(await countIssues(fixture)).toBe(1);
  });

  it('13. 成功持久化不改候选 / 章节 / 任务 / Story Bible / audit / task_contexts / llm_call_logs', async () => {
    const fixture = await seedCandidate();
    const before = await sideEffectSnapshot(fixture);

    await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stubProvider(oneIssueOutput).provider,
    });

    expect(await sideEffectSnapshot(fixture)).toEqual(before);
  });

  it('14. 同 digest 的 succeeded 行不会被覆盖；非 succeeded 行报 WORKFLOW_INTERNAL_ERROR', async () => {
    const fixture = await seedCandidate();
    const first = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stubProvider(oneIssueOutput).provider,
    });
    const stored = (await readRunRows(fixture))[0];
    expect(stored?.inputDigest).toBeDefined();
    const inputDigest = stored?.inputDigest as string;
    const sourceRevisionsDigest = stored?.sourceRevisionsDigest as string;
    const snapshot = await buildStoryMemorySnapshot(db, {
      authorId,
      workId: fixture.chain.workId,
      maxChapters: 50,
    });

    await tamperWithDisabledTriggers(
      db,
      ['novel_continuity_review_issues', 'novel_continuity_review_runs'],
      async (tx) => {
        await tx.$executeRawUnsafe(
          'DELETE FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid',
          first.runId,
        );
        await tx.$executeRawUnsafe(
          'DELETE FROM "novel_continuity_review_runs" WHERE "id" = $1::uuid',
          first.runId,
        );
      },
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "novel_continuity_review_runs"
         ("id", "work_id", "chapter_id", "candidate_id", "story_bible_id",
          "story_bible_version_no", "source_revisions", "source_revisions_digest",
          "input_digest", "agent_name", "agent_version", "provider", "model",
          "status", "passed", "issue_count", "memory_truncated", "error_code",
          "created_at", "started_at", "finished_at",
          "locked_by", "lease_until", "heartbeat_at")
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7::jsonb, $8, $9,
               'novel.continuity', '1.0.0', 'broken', 'broken', 'running', NULL, 0, false, NULL,
               clock_timestamp(), clock_timestamp(), NULL,
               'broken-worker', clock_timestamp() + interval '5 minutes', clock_timestamp())`,
      randomUUID(),
      fixture.chain.workId,
      fixture.chapterId,
      fixture.candidateId,
      fixture.chain.storyBibleId,
      snapshot.storyBibleVersionNo,
      JSON.stringify(snapshot.sourceRevisions),
      sourceRevisionsDigest,
      inputDigest,
    );

    const stub = stubProvider(oneIssueOutput);
    const error = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stub.provider,
    }).catch((caught: unknown) => caught);

    expect((error as { code?: string }).code).toBe('WORKFLOW_INTERNAL_ERROR');
    expect(stub.calls()).toBe(0);
    const rows = await readRunRows(fixture);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('running');
    expect(rows[0]?.provider).toBe('broken');
  });

  it('15. 落库后实际 issue 行数严格等于 issue_count，追加被数据库拒绝', async () => {
    const fixture = await seedCandidate();
    const record = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stubProvider(oneIssueOutput).provider,
    });

    const rows = await readRunRows(fixture);
    expect(rows[0]?.issueCount).toBe(1);
    expect(await countIssues(fixture)).toBe(1);

    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_review_issues"
           ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
            "severity", "category", "evidence", "explanation", "suggestion")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 1, 'low', 'timeline',
                 'e', 'x', 'y')`,
        randomUUID(),
        record.runId,
        fixture.chain.workId,
        fixture.chapterId,
        fixture.candidateId,
      ),
    ).rejects.toThrow(/必须小于 issue_count（1）/);
  });

  it('16. maxChapters 默认 50 / 显式 101 clamp 为 100：digest 不同、各自落一条', async () => {
    const fixture = await seedCandidate();
    const defaultRecord = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stubProvider(oneIssueOutput).provider,
    });
    const clamped = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      maxChapters: 101,
      provider: stubProvider(oneIssueOutput).provider,
    });

    expect(defaultRecord.memoryTruncated).toBe(false);
    expect(clamped.memoryTruncated).toBe(false);
    expect(clamped.deduplicated).toBe(false);
    expect(clamped.runId).not.toBe(defaultRecord.runId);
    expect(await countRuns(fixture)).toBe(2);
    expect(await countIssues(fixture)).toBe(2);
  });

  it('17. 成功后 attempt 修改 run / issue 均被数据库拒绝', async () => {
    const fixture = await seedCandidate();
    const record = await persistNovelChapterCandidateContinuityReview(db, {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      provider: stubProvider(oneIssueOutput).provider,
    });

    await expect(
      db.$executeRawUnsafe(
        'UPDATE "novel_continuity_review_runs" SET "provider" = $2 WHERE "id" = $1::uuid',
        record.runId,
        'other',
      ),
    ).rejects.toThrow(/已成功的 continuity review run 不可再修改/);
    await expect(
      db.$executeRawUnsafe(
        'UPDATE "novel_continuity_review_issues" SET "severity" = $1 WHERE "run_id" = $2::uuid',
        'low',
        record.runId,
      ),
    ).rejects.toThrow(/不可修改或删除/);

    expect((await readRunRows(fixture))[0]?.provider).toBe('stub');
  });

  it('18. 落库失败（Provider error）不产生 run / issue，重试成功后只有一条', async () => {
    const fixture = await seedCandidate();
    const failing = stubProvider(oneIssueOutput, { fail: new Error('temporary') });
    const input = {
      authorId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
    };

    await expect(
      persistNovelChapterCandidateContinuityReview(db, { ...input, provider: failing.provider }),
    ).rejects.toThrow('temporary');
    expect(await countRuns(fixture)).toBe(0);

    const record = await persistNovelChapterCandidateContinuityReview(db, {
      ...input,
      provider: stubProvider(oneIssueOutput).provider,
    });
    expect(record.deduplicated).toBe(false);
    expect(await countRuns(fixture)).toBe(1);
    expect(await countIssues(fixture)).toBe(1);
  });
});
