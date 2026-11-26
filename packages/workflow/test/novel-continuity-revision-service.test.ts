/**
 * C1-D-D-D-R-A：Continuity 修订草稿核心（真实 PostgreSQL）。
 *
 * 覆盖：
 * - 合法未处置 issue 生成 preview，Provider 恰好 1 次；
 * - Agent 输入使用 source candidate、目标 issue、冻结合同与同一快照；
 * - 返回正文 / 字数 / addressed evidence / summary / 七类 refs / 截断状态；
 * - 跨作者、错 Work / Chapter / candidate / run / issue 统一 404；
 * - 非最新 run / failed run / passed=true run → 404；
 * - handled / ignored issue → 409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN`；
 * - 失败零写入：run / issue / candidate / disposition / chapter / task /
 *   正式版本 / Story Bible / Entity / WorkSetting / llm_call_logs；不建 task；
 * - stale candidate / 非 candidate 状态 / 已关闭章节 → 404；
 * - 结果不含 prompt、raw response、Key、Cookie、租约。
 */

import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { countWords } from '../src/chapter/agents.js';
import type { ModelProvider } from '../src/model-types.js';
import { ModelProviderError } from '../src/model-types.js';
import {
  NOVEL_CONTINUITY_REVISION_MOCK_SUMMARY,
  createNovelContinuityRevisionMockProvider,
} from '../src/novel/continuity-revision-mock.js';
import {
  generateNovelContinuityRevisionDraft,
  type NovelContinuityRevisionDraft,
} from '../src/novel/continuity-revision-service.js';
import { STORY_MEMORY_SOURCE_KEYS } from '../src/novel/story-memory-snapshot.js';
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

const EVIDENCE = '雨落在青瓦上，他数着更声。';

interface Fixture {
  readonly chain: C1WorkChain;
  readonly chapterId: string;
  readonly chapterNo: number;
  readonly taskId: string;
  readonly candidateId: string;
  readonly content: string;
}

interface SeededIssue {
  readonly runId: string;
  readonly issueId: string;
}

interface RunOptions {
  readonly status?: 'succeeded' | 'failed';
  readonly passed?: boolean;
  readonly issueCount?: number;
  readonly secondsAgo?: number;
  readonly errorCode?: string;
}

type Executor = Pick<PrismaClient, '$executeRawUnsafe' | '$queryRawUnsafe'>;

const chains: C1WorkChain[] = [];
const taskIds: string[] = [];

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
      [
        'novel_continuity_issue_dispositions',
        'novel_continuity_review_issues',
        'novel_continuity_review_runs',
      ],
      async (tx) => {
        for (const workId of workIds) {
          await tx.$executeRawUnsafe(
            'DELETE FROM "novel_continuity_issue_dispositions" WHERE "work_id" = $1::uuid',
            workId,
          );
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
  taskIds.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

function digest64(): string {
  return `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`.slice(0, 64);
}

function sourceRevisions(): readonly unknown[] {
  return [{ artifactType: 'concept', artifactId: randomUUID(), revisionNo: 1 }];
}

const SCENE = {
  purpose: '让沈砚发现雾潮异常',
  location: '旧港灯塔',
  conflict: '灯塔看守阻拦',
  outcome: '沈砚取得第一枚铜钥匙',
};

/** 建 Work + Story Bible + 章节 + 冻结合同（含场景）+ 候选。 */
async function seedFixture(
  options: { readonly content?: string; readonly status?: string } = {},
): Promise<Fixture> {
  const chain = await seedC1Work(db, authorId);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const { taskId } = await createC1DraftTask(db, {
    authorId,
    workId: chain.workId,
    chapterId: chapter.chapterId,
  });
  taskIds.push(taskId);
  const contract = await db.chapterContract.create({
    data: {
      workId: chain.workId,
      chapterId: chapter.chapterId,
      generationTaskId: taskId,
      versionNo: 1,
      goal: '按已批准大纲推进',
      mustInclude: ['雾潮上涨'],
      mustNotInclude: ['现代枪械'],
      sceneBeats: { version: 1, characters: ['沈砚'], scenes: [SCENE] },
      targetWords: 3000,
    },
    select: { id: true },
  });
  const content = options.content ?? `${C1_LONG_TEXT}候选正文`;
  const candidate = await db.chapterCandidate.create({
    data: {
      workId: chain.workId,
      chapterId: chapter.chapterId,
      generationTaskId: taskId,
      contractId: contract.id,
      content,
      wordCount: countWords(content),
      structuredPlan: {},
      status: options.status ?? 'candidate',
    },
    select: { id: true },
  });
  return {
    chain,
    chapterId: chapter.chapterId,
    chapterNo: chapter.chapterNo,
    taskId,
    candidateId: candidate.id,
    content,
  };
}

/** 直接写 run 行（测试专用）。 */
async function insertRun(
  client: Executor,
  fixture: Fixture,
  options: RunOptions = {},
): Promise<string> {
  const id = randomUUID();
  const status = options.status ?? 'succeeded';
  const passed = status === 'succeeded' ? (options.passed ?? false) : null;
  const issueCount = status === 'succeeded' && passed === false ? (options.issueCount ?? 1) : 0;
  await client.$executeRawUnsafe(
    `INSERT INTO "novel_continuity_review_runs"
       ("id", "work_id", "chapter_id", "candidate_id", "story_bible_id",
        "story_bible_version_no", "source_revisions", "source_revisions_digest",
        "input_digest", "agent_name", "agent_version", "provider", "model",
        "status", "passed", "issue_count", "memory_truncated", "error_code",
        "created_at", "started_at", "finished_at",
        "attempt_no", "locked_by", "lease_until", "heartbeat_at")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 1, $6::jsonb, $7, $8,
             'novel.continuity', '1.0.0', 'mock', 'mock-model',
             $9, $10, $11, false, $13,
             clock_timestamp() - ($12::int * interval '1 second'),
             clock_timestamp() - ($12::int * interval '1 second'),
             CASE WHEN $9 IN ('succeeded', 'failed') THEN clock_timestamp() ELSE NULL END,
             1, NULL, NULL, NULL)`,
    id,
    fixture.chain.workId,
    fixture.chapterId,
    fixture.candidateId,
    fixture.chain.storyBibleId,
    JSON.stringify(sourceRevisions()),
    digest64(),
    digest64(),
    status,
    passed,
    issueCount,
    options.secondsAgo ?? 60,
    status === 'failed' ? (options.errorCode ?? 'PROVIDER_ERROR') : null,
  );
  return id;
}

/** 直接写 issue 行（测试专用）。 */
async function insertIssue(
  client: Executor,
  fixture: Fixture,
  runId: string,
  options: { readonly ordinal?: number; readonly evidence?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await client.$executeRawUnsafe(
    `INSERT INTO "novel_continuity_review_issues"
       ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
        "severity", "category", "evidence", "explanation", "suggestion",
        "related_fact_ids", "related_node_keys", "related_chapter_nos")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6,
             'medium', 'timeline', $7,
             '与既有事实的时间线冲突。', '把离开时间改为五年前，或补一段回港交代。',
             '{}'::uuid[], '{}'::text[], '{}'::int[])`,
    id,
    runId,
    fixture.chain.workId,
    fixture.chapterId,
    fixture.candidateId,
    options.ordinal ?? 0,
    options.evidence ?? EVIDENCE,
  );
  return id;
}

/** 同事务写 succeeded + passed=false 的 run 与全部 issue。 */
async function seedFailedConclusion(
  fixture: Fixture,
  options: {
    readonly secondsAgo?: number;
    readonly issueCount?: number;
    readonly evidence?: string;
  } = {},
): Promise<SeededIssue> {
  const issueCount = options.issueCount ?? 1;
  return db.$transaction(async (tx) => {
    const runId = await insertRun(tx, fixture, {
      status: 'succeeded',
      passed: false,
      issueCount,
      ...(options.secondsAgo === undefined ? {} : { secondsAgo: options.secondsAgo }),
    });
    const issueIds: string[] = [];
    for (let ordinal = 0; ordinal < issueCount; ordinal += 1) {
      issueIds.push(
        await insertIssue(tx, fixture, runId, {
          ordinal,
          ...(options.evidence === undefined ? {} : { evidence: options.evidence }),
        }),
      );
    }
    return { runId, issueId: issueIds[0] as string };
  });
}

/** 计数 Provider：包住正式 Mock，统计真实调用次数。 */
function countingMock(inner: ModelProvider = createNovelContinuityRevisionMockProvider()): {
  readonly provider: ModelProvider;
  readonly calls: () => number;
} {
  let calls = 0;
  return {
    calls: () => calls,
    provider: {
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
    },
  };
}

function createRevisionMock(): ModelProvider {
  return createNovelContinuityRevisionMockProvider();
}
async function generate(
  fixture: Fixture,
  seeded: SeededIssue,
  options: {
    readonly provider?: ModelProvider;
    readonly maxChapters?: unknown;
    readonly authorId?: string;
    readonly workId?: string;
    readonly chapterId?: string;
    readonly sourceCandidateId?: string;
    readonly runId?: string;
    readonly issueId?: string;
  } = {},
): Promise<NovelContinuityRevisionDraft> {
  const base = {
    authorId: options.authorId ?? authorId,
    workId: options.workId ?? fixture.chain.workId,
    chapterId: options.chapterId ?? fixture.chapterId,
    sourceCandidateId: options.sourceCandidateId ?? fixture.candidateId,
    runId: options.runId ?? seeded.runId,
    issueId: options.issueId ?? seeded.issueId,
    provider: options.provider ?? createRevisionMock(),
  };
  const input =
    options.maxChapters === undefined ? base : { ...base, maxChapters: options.maxChapters };
  return generateNovelContinuityRevisionDraft(
    db,
    input as unknown as Parameters<typeof generateNovelContinuityRevisionDraft>[1],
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

const RESULT_KEYS = [
  'addressedIssueEvidence',
  'changeSummary',
  'chapterId',
  'chapterNo',
  'memoryTruncated',
  'model',
  'provider',
  'revisedContent',
  'revisedWordCount',
  'sourceCandidateId',
  'sourceIssueId',
  'sourceRevisions',
  'sourceRunId',
  'sourceWordCount',
  'storyBibleId',
  'storyBibleVersionNo',
  'usage',
  'workId',
].sort();

/** 零写入快照：业务表、任务表、日志表与记忆表。 */
async function writeSnapshot(actorId: string, workId: string) {
  const chain = chains.find((item) => item.workId === workId);
  return {
    runs: await db.$queryRawUnsafe<Array<{ count: bigint }>>(
      'SELECT COUNT(*)::bigint AS "count" FROM "novel_continuity_review_runs" WHERE "work_id" = $1::uuid',
      workId,
    ),
    issues: await db.$queryRawUnsafe<Array<{ count: bigint }>>(
      'SELECT COUNT(*)::bigint AS "count" FROM "novel_continuity_review_issues" WHERE "work_id" = $1::uuid',
      workId,
    ),
    dispositions: await db.$queryRawUnsafe<Array<{ count: bigint }>>(
      'SELECT COUNT(*)::bigint AS "count" FROM "novel_continuity_issue_dispositions" WHERE "work_id" = $1::uuid',
      workId,
    ),
    candidates: await db.chapterCandidate.findMany({
      where: { workId },
      select: { id: true, status: true, content: true, wordCount: true },
      orderBy: { id: 'asc' },
    }),
    chapters: await db.chapter.findMany({
      where: { workId },
      select: { id: true, status: true, chapterNo: true },
      orderBy: { id: 'asc' },
    }),
    tasks: await db.generationTask.count({ where: { workId } }),
    versions: await db.chapterVersion.count({ where: { workId } }),
    bibles: await db.storyBible.count({ where: { workId } }),
    bibleVersions: await db.storyBibleVersion.count({
      where: { storyBible: { workId } },
    }),
    bibleNodes: await db.storyBibleNode.count({
      where: { version: { storyBible: { workId } } },
    }),
    entities: await db.entity.count({ where: { workId } }),
    settings: await db.workSetting.count({ where: { workId } }),
    contexts: await db.taskContext.count({ where: { taskId: { in: [...taskIds] } } }),
    llmLogs: await db.llmCallLog.count({ where: { taskId: { in: [...taskIds] } } }),
    audits: await db.auditLog.count({ where: { actorId } }),
    storyBibleId: chain?.storyBibleId ?? null,
  };
}

describe('generateNovelContinuityRevisionDraft', () => {
  it('1. 合法未处置 issue 生成 preview，Provider 恰好 1 次', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const { provider, calls } = countingMock();

    const result = await generate(fixture, seeded, { provider });

    expect(calls()).toBe(1);
    expect(Object.keys(result).sort()).toEqual(RESULT_KEYS);
    expect(result.workId).toBe(fixture.chain.workId);
    expect(result.chapterId).toBe(fixture.chapterId);
    expect(result.sourceCandidateId).toBe(fixture.candidateId);
    expect(result.sourceRunId).toBe(seeded.runId);
    expect(result.sourceIssueId).toBe(seeded.issueId);
    expect(result.chapterNo).toBe(fixture.chapterNo);
    expect(result.provider).toBe('mock');
    expect(result.model).toBe('mock-novel-continuity-revision');
    expect(result.sourceWordCount).toBe(countWords(fixture.content));
    expect(result.storyBibleVersionNo).toBeGreaterThanOrEqual(1);
    expect(result.memoryTruncated).toBe(false);
  });

  it('2. Agent 输入使用 source candidate / 目标 issue / 冻结合同 / 同一快照', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const inner = createRevisionMock();
    let received: string | null = null;
    const provider: ModelProvider = {
      name: inner.name,
      defaultModel: inner.defaultModel,
      generateJson(input) {
        const userMessage = [...input.messages]
          .reverse()
          .find((message) => message.role === 'user');
        received = userMessage?.content ?? null;
        return inner.generateJson(input);
      },
      generateText(input) {
        return inner.generateText(input);
      },
    };

    await generate(fixture, seeded, { provider });

    expect(received).not.toBeNull();
    const parsed = JSON.parse(received as unknown as string) as {
      chapter: { chapterNo: number; title: string };
      draft: string;
      issue: { evidence: string; category: string };
      contract: { goal: string; characters: string[]; scenes: unknown[]; targetWords: number };
      storyMemory: { storyBibleVersionNo: number; storyBibleNodes: unknown[] };
    };
    expect(parsed.chapter.chapterNo).toBe(fixture.chapterNo);
    expect(parsed.draft).toBe(fixture.content);
    expect(parsed.issue.evidence).toBe(EVIDENCE);
    expect(parsed.issue.category).toBe('timeline');
    expect(parsed.contract.goal).toBe('按已批准大纲推进');
    expect(parsed.contract.characters).toEqual(['沈砚']);
    expect(parsed.contract.scenes).toHaveLength(1);
    expect(parsed.contract.targetWords).toBe(3000);

    const header = await db.storyBible.findUniqueOrThrow({
      where: { workId: fixture.chain.workId },
      select: { currentVersion: true },
    });
    expect(parsed.storyMemory.storyBibleVersionNo).toBe(header.currentVersion);
    expect(parsed.storyMemory.storyBibleNodes.length).toBeGreaterThan(0);
  });

  it('3. 返回正文 / 字数 / addressed evidence / summary 正确', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    const result = await generate(fixture, seeded);

    expect(result.revisedContent.length).toBeGreaterThan(0);
    expect(result.revisedWordCount).toBe(countWords(result.revisedContent));
    expect(result.revisedWordCount).toBeGreaterThanOrEqual(1200);
    expect(result.addressedIssueEvidence).toBe(EVIDENCE);
    expect(result.changeSummary).toBe(NOVEL_CONTINUITY_REVISION_MOCK_SUMMARY);
    expect(result.revisedContent).not.toBe(fixture.content);
  });

  it('4. 跨作者 / 错 Work / Chapter / candidate / run / issue 统一 404；畸形 UUID 400', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const otherWork = await seedC1Work(db, otherAuthorId);
    chains.push(otherWork);
    const otherChapter = await seedC1Chapter(db, otherWork);

    const notFoundCases: Array<Parameters<typeof generate>[2]> = [
      { authorId: otherAuthorId },
      { workId: randomUUID() },
      { workId: otherWork.workId },
      { chapterId: otherChapter.chapterId },
      { sourceCandidateId: randomUUID() },
      { runId: randomUUID() },
      { issueId: randomUUID() },
    ];
    for (const overrides of notFoundCases) {
      const error = await expectCode(
        generate(fixture, seeded, overrides),
        'CONTINUITY_ISSUE_NOT_FOUND',
      );
      expect((error as { status?: number }).status).toBe(404);
    }

    await expectCode(generate(fixture, seeded, { workId: 'not-a-uuid' }), 'VALIDATION_FAILED');
    await expectCode(generate(fixture, seeded, { issueId: 'not-a-uuid' }), 'VALIDATION_FAILED');
  });

  it('5. 非最新 run / failed run / passed=true run → 404', async () => {
    const fixture = await seedFixture();
    const older = await seedFailedConclusion(fixture, { secondsAgo: 120 });
    // 更新的一次成功且无问题：目标旧 run 不再是 latest。
    await db.$transaction(async (tx) => {
      await insertRun(tx, fixture, { status: 'succeeded', passed: true, secondsAgo: 10 });
    });
    await expectCode(generate(fixture, older), 'CONTINUITY_ISSUE_NOT_FOUND');

    const second = await seedFixture();
    const target = await seedFailedConclusion(second);
    // 以 failed run 作为最新 run：目标 run 不在 latest，且 failed 本身不能生成。
    const failedRunId = await db.$transaction(async (tx) =>
      insertRun(tx, second, { status: 'failed', secondsAgo: 5 }),
    );
    await expectCode(
      generate(second, { ...target, runId: failedRunId }),
      'CONTINUITY_ISSUE_NOT_FOUND',
    );

    const third = await seedFixture();
    const target3 = await seedFailedConclusion(third, { secondsAgo: 120 });
    await db.$transaction(async (tx) => {
      await insertRun(tx, third, { status: 'succeeded', passed: true, secondsAgo: 5 });
    });
    await expectCode(generate(third, target3), 'CONTINUITY_ISSUE_NOT_FOUND');
  });

  it('6. handled / ignored issue → 409 CONTINUITY_REVISION_ISSUE_NOT_OPEN', async () => {
    for (const decision of ['handled', 'ignored'] as const) {
      const fixture = await seedFixture();
      const seeded = await seedFailedConclusion(fixture);
      await tamperWithDisabledTriggers(db, [], async (tx) => {
        await tx.$executeRawUnsafe(
          `INSERT INTO "novel_continuity_issue_dispositions"
             ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id",
              "author_id", "decision", "decided_at")
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7,
                   clock_timestamp())`,
          seeded.issueId,
          seeded.runId,
          fixture.chain.workId,
          fixture.chapterId,
          fixture.candidateId,
          authorId,
          decision,
        );
      });

      const error = await expectCode(
        generate(fixture, seeded),
        'CONTINUITY_REVISION_ISSUE_NOT_OPEN',
      );
      expect((error as { status?: number }).status).toBe(409);
    }
  });

  it('7. 成功生成后业务表零写入', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const before = await writeSnapshot(authorId, fixture.chain.workId);

    await generate(fixture, seeded);

    const after = await writeSnapshot(authorId, fixture.chain.workId);
    expect(after).toEqual(before);
    expect(await db.generationTask.count({ where: { workId: fixture.chain.workId } })).toBe(1);
  });

  it('8. stale candidate / 非 candidate 状态 / 已关闭章节 → 404', async () => {
    const adopted = await seedFixture({ status: 'adopted' });
    const adoptedIssue = await seedFailedConclusion(adopted);
    await expectCode(generate(adopted, adoptedIssue), 'CONTINUITY_ISSUE_NOT_FOUND');

    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    for (const status of ['finalized', 'abandoned'] as const) {
      await db.chapter.update({ where: { id: fixture.chapterId }, data: { status } });
      await expectCode(generate(fixture, seeded), 'CONTINUITY_ISSUE_NOT_FOUND');
    }
  });

  it('9. memoryTruncated 与七类 source refs 正确透传', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    for (const [index, chapterNo] of [91, 92].entries()) {
      const chapter = await db.chapter.create({
        data: {
          workId: fixture.chain.workId,
          chapterNo,
          title: `第 ${chapterNo} 章`,
          status: 'finalized',
        },
        select: { id: true },
      });
      await db.chapterVersion.create({
        data: {
          workId: fixture.chain.workId,
          chapterId: chapter.id,
          versionNo: 1,
          source: 'human',
          content: `${C1_LONG_TEXT}定稿-${index}`,
          wordCount: 1200,
          createdBy: authorId,
        },
      });
    }

    const result = await generate(fixture, seeded, { maxChapters: 1 });

    expect(result.memoryTruncated).toBe(true);
    expect(result.sourceRevisions.map((revision) => revision.artifactType)).toEqual([
      ...STORY_MEMORY_SOURCE_KEYS,
    ]);
    expect(result.sourceRevisions).toHaveLength(7);
    expect(result.storyBibleId).toBe(fixture.chain.storyBibleId);
  });

  it('10. Provider 失败 / Agent 输入失败 / 输出失败均零写入', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const before = await writeSnapshot(authorId, fixture.chain.workId);

    const failing: ModelProvider = {
      name: 'mock',
      defaultModel: 'mock-model',
      generateJson() {
        return Promise.reject(new ModelProviderError('MODEL_NETWORK_ERROR', '网络失败'));
      },
      generateText() {
        return Promise.reject(new ModelProviderError('MODEL_NETWORK_ERROR', '网络失败'));
      },
    };
    await expectCode(generate(fixture, seeded, { provider: failing }), 'MODEL_NETWORK_ERROR');

    // Agent 输入失败：issue evidence 已不在候选正文里。
    const inputFailure = await seedFixture();
    const brokenIssue = await seedFailedConclusion(inputFailure, {
      evidence: '正文中不存在的句子。',
    });
    await expectCode(generate(inputFailure, brokenIssue), 'AGENT_INPUT_INVALID');

    // Agent 输出失败：Provider 返回过短正文。
    const shortProvider: ModelProvider = {
      name: 'mock',
      defaultModel: 'mock-model',
      generateJson() {
        return Promise.resolve({
          json: {
            revisedContent: '太短。',
            addressedIssueEvidence: EVIDENCE,
            changeSummary: '无效输出。',
          },
          provider: 'mock',
          model: 'mock-model',
          usage: { promptTokens: 1, completionTokens: 1 },
          latencyMs: 0,
        });
      },
      generateText() {
        return Promise.reject(new ModelProviderError('MODEL_INVALID_RESPONSE', '不支持'));
      },
    };
    await expectCode(
      generate(fixture, seeded, { provider: shortProvider }),
      'AGENT_OUTPUT_INVALID',
    );

    expect(await writeSnapshot(authorId, fixture.chain.workId)).toEqual(before);
    expect(await writeSnapshot(authorId, inputFailure.chain.workId)).toMatchObject({
      runs: before.runs,
      issues: before.issues,
      tasks: 1,
    });
  });

  it('11. 结果不含 prompt / raw response / Key / Cookie / 租约', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    const result = await generate(fixture, seeded);
    const serialized = JSON.stringify(result);
    expect(Object.keys(result).sort()).toEqual(RESULT_KEYS);
    for (const forbidden of ['rawResponse', 'apiKey', 'Cookie', 'attemptToken', 'lease']) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(result).not.toHaveProperty('prompt');
    expect(result).not.toHaveProperty('messages');
    expect(result).not.toHaveProperty('draft');
    expect(result).not.toHaveProperty('issues');
  });

  it('12. 相同输入重复调用不建 task、不写日志', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const before = await writeSnapshot(authorId, fixture.chain.workId);

    const first = await generate(fixture, seeded);
    const second = await generate(fixture, seeded);

    expect(second).toEqual(first);
    const after = await writeSnapshot(authorId, fixture.chain.workId);
    expect(after.tasks).toBe(before.tasks);
    expect(after.llmLogs).toBe(before.llmLogs);
    expect(after.contexts).toBe(before.contexts);
    expect(after.audits).toBe(before.audits);
  });
});

describe('修订服务门禁顺序', () => {
  it('13. 畸形 maxChapters 稳定 VALIDATION_FAILED 且 Provider 0 次', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    for (const maxChapters of [null, 0, -1, 1.5, '10', Number.NaN, Number.POSITIVE_INFINITY]) {
      const { provider, calls } = countingMock();
      await expectCode(generate(fixture, seeded, { provider, maxChapters }), 'VALIDATION_FAILED');
      expect(calls()).toBe(0);
    }
  });
});
