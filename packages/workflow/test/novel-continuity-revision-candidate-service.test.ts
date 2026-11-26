/**
 * C1-D-D-D-R-B：Continuity 修订候选持久化（真实 PostgreSQL）。
 *
 * 覆盖：
 * - 合法 preview 持久化为独立修订候选，恰 1 行且字段 / 状态 / 时间正确；
 * - 同 issue + 同来源快照重试幂等：`deduplicated=true`、Provider 0 次、原行不变；
 * - 并发同快照最终只落 1 行并返回同一 candidate；
 * - 生成期间 source candidate 正文 / Story Bible 版本 / 七类 ref / issue 处置 /
 *   更新 run / candidate 失效 / 章节关闭 → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`，
 *   零写入；
 * - Provider / Agent 输出失败 → 原错误或 `AGENT_OUTPUT_INVALID`，零写入；
 * - 跨作者、错 Work / Chapter / candidate / run / issue → 404；
 * - 畸形 UUID / maxChapters → 400 `VALIDATION_FAILED`，Provider 0 次；
 * - 直接 SQL 绕过被数据库 guard / CHECK / 复合外键拒绝；
 * - UPDATE / DELETE 被 append-only 触发器拒绝；
 * - 成功 / 失败 / 幂等均不改原候选、章节、task、正式版本、Story Bible / Entity /
 *   WorkSetting；
 * - DTO 不含 prompt / raw response / Cookie / Key / 租约。
 */

import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { countWords } from '../src/chapter/agents.js';
import type { ModelProvider } from '../src/model-types.js';
import { ModelProviderError } from '../src/model-types.js';
import {
  NOVEL_CONTINUITY_REVISION_MOCK_SUMMARY,
  buildNovelContinuityRevisionMockContent,
  createNovelContinuityRevisionMockProvider,
} from '../src/novel/continuity-revision-mock.js';
import {
  createNovelContinuityRevisionCandidate,
  type NovelContinuityRevisionCandidateRecord,
} from '../src/novel/continuity-revision-candidate-service.js';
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
const CANDIDATE_TABLE = 'novel_continuity_revision_candidates';

interface Fixture {
  readonly chain: C1WorkChain;
  readonly chapterId: string;
  readonly chapterNo: number;
  readonly chapterTitle: string;
  readonly taskId: string;
  readonly candidateId: string;
  readonly content: string;
}

interface SeededIssue {
  readonly runId: string;
  readonly issueId: string;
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
        CANDIDATE_TABLE,
        'novel_continuity_issue_dispositions',
        'novel_continuity_review_issues',
        'novel_continuity_review_runs',
      ],
      async (tx) => {
        for (const workId of workIds) {
          await tx.$executeRawUnsafe(
            `DELETE FROM "${CANDIDATE_TABLE}" WHERE "work_id" = $1::uuid`,
            workId,
          );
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

function sevenSourceRevisions(): readonly unknown[] {
  return STORY_MEMORY_SOURCE_KEYS.map((artifactType) => ({
    artifactType,
    artifactId: randomUUID(),
    revisionNo: 1,
  }));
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
    chapterTitle: `第 ${chapter.chapterNo} 章`,
    taskId,
    candidateId: candidate.id,
    content,
  };
}

async function insertRun(
  client: Executor,
  fixture: Fixture,
  options: {
    readonly status?: 'succeeded' | 'failed';
    readonly passed?: boolean;
    readonly secondsAgo?: number;
  } = {},
): Promise<string> {
  const id = randomUUID();
  const status = options.status ?? 'succeeded';
  const passed = status === 'succeeded' ? (options.passed ?? false) : null;
  const issueCount = status === 'succeeded' && passed === false ? 1 : 0;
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
    JSON.stringify(sevenSourceRevisions()),
    digest64(),
    digest64(),
    status,
    passed,
    issueCount,
    options.secondsAgo ?? 60,
    status === 'failed' ? 'PROVIDER_ERROR' : null,
  );
  return id;
}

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
  options: { readonly secondsAgo?: number } = {},
): Promise<SeededIssue> {
  return db.$transaction(async (tx) => {
    const runId = await insertRun(tx, fixture, {
      status: 'succeeded',
      passed: false,
      ...(options.secondsAgo === undefined ? {} : { secondsAgo: options.secondsAgo }),
    });
    const issueId = await insertIssue(tx, fixture, runId, { ordinal: 0 });
    return { runId, issueId };
  });
}

/** 直接写 disposition（正常 guard 应放行：最近一次 succeeded + passed=false）。 */
async function insertDisposition(fixture: Fixture, seeded: SeededIssue, decision = 'handled') {
  await db.$executeRawUnsafe(
    `INSERT INTO "novel_continuity_issue_dispositions"
       ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id", "author_id",
        "decision", "decided_at")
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

async function create(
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
): Promise<NovelContinuityRevisionCandidateRecord> {
  const base = {
    authorId: options.authorId ?? authorId,
    workId: options.workId ?? fixture.chain.workId,
    chapterId: options.chapterId ?? fixture.chapterId,
    sourceCandidateId: options.sourceCandidateId ?? fixture.candidateId,
    runId: options.runId ?? seeded.runId,
    issueId: options.issueId ?? seeded.issueId,
    provider: options.provider ?? createNovelContinuityRevisionMockProvider(),
  };
  const input =
    options.maxChapters === undefined ? base : { ...base, maxChapters: options.maxChapters };
  return createNovelContinuityRevisionCandidate(
    db,
    input as unknown as Parameters<typeof createNovelContinuityRevisionCandidate>[1],
  );
}

/**
 * 在 Provider 调用期间改动数据库：用于构造“生成完成后来源已变化”。
 * Mock Provider 的 generateJson 在事务外被调用，因此这些改动会真实提交。
 */
function mutatingProvider(mutate: () => Promise<void>): ModelProvider {
  const inner = createNovelContinuityRevisionMockProvider();
  return {
    name: inner.name,
    defaultModel: inner.defaultModel,
    async generateJson(input) {
      await mutate();
      return inner.generateJson(input);
    },
    generateText(input) {
      return inner.generateText(input);
    },
  };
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

async function candidateRows(workId: string) {
  return db.$queryRawUnsafe<
    Array<{
      candidateId: string;
      status: string;
      content: string;
      wordCount: number;
      addressedIssueEvidence: string;
      changeSummary: string;
      provider: string;
      model: string;
      sourceSnapshotDigest: string;
      contentDigest: string;
      sourceRevisions: unknown;
      createdAt: string;
    }>
  >(
    `SELECT "id" AS "candidateId", "status", "content", "word_count" AS "wordCount",
            "addressed_issue_evidence" AS "addressedIssueEvidence",
            "change_summary" AS "changeSummary", "provider", "model",
            "source_snapshot_digest" AS "sourceSnapshotDigest",
            "content_digest" AS "contentDigest", "source_revisions" AS "sourceRevisions",
            to_char("created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt"
       FROM "${CANDIDATE_TABLE}"
      WHERE "work_id" = $1::uuid
      ORDER BY "created_at" ASC, "id" ASC`,
    workId,
  );
}

interface InsertCandidateOverrides {
  readonly issueId?: string;
  readonly runId?: string;
  readonly storyBibleId?: string;
  readonly storyBibleVersionNo?: number;
  readonly status?: string;
  readonly content?: string;
  readonly wordCount?: number;
  readonly sourceSnapshotDigest?: string;
  readonly contentDigest?: string;
  readonly addressedIssueEvidence?: string;
  readonly changeSummary?: string;
  readonly sourceRevisions?: unknown;
}

/** 读取 Story Bible 当前版本行的七类真实 artifact / revision 引用。 */
async function versionSourceRevisions(
  fixture: Fixture,
): Promise<Array<{ artifactType: string; artifactId: string; revisionNo: number }>> {
  const rows = await db.$queryRawUnsafe<
    Array<{
      conceptArtifactId: string;
      conceptRevisionNo: number;
      worldArtifactId: string;
      worldRevisionNo: number;
      charactersArtifactId: string;
      charactersRevisionNo: number;
      plotArtifactId: string;
      plotRevisionNo: number;
      masterOutlineArtifactId: string;
      masterOutlineRevisionNo: number;
      volumeOutlineArtifactId: string;
      volumeOutlineRevisionNo: number;
      chapterOutlineArtifactId: string;
      chapterOutlineRevisionNo: number;
    }>
  >(
    `SELECT "concept_artifact_id" AS "conceptArtifactId", "concept_revision_no" AS "conceptRevisionNo",
            "world_artifact_id" AS "worldArtifactId", "world_revision_no" AS "worldRevisionNo",
            "characters_artifact_id" AS "charactersArtifactId", "characters_revision_no" AS "charactersRevisionNo",
            "plot_artifact_id" AS "plotArtifactId", "plot_revision_no" AS "plotRevisionNo",
            "master_outline_artifact_id" AS "masterOutlineArtifactId", "master_outline_revision_no" AS "masterOutlineRevisionNo",
            "volume_outline_artifact_id" AS "volumeOutlineArtifactId", "volume_outline_revision_no" AS "volumeOutlineRevisionNo",
            "chapter_outline_artifact_id" AS "chapterOutlineArtifactId", "chapter_outline_revision_no" AS "chapterOutlineRevisionNo"
       FROM "story_bible_versions"
      WHERE "story_bible_id" = $1::uuid AND "version_no" = 1`,
    fixture.chain.storyBibleId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('story bible version 1 missing');
  }
  return [
    {
      artifactType: 'concept',
      artifactId: row.conceptArtifactId,
      revisionNo: row.conceptRevisionNo,
    },
    { artifactType: 'world', artifactId: row.worldArtifactId, revisionNo: row.worldRevisionNo },
    {
      artifactType: 'characters',
      artifactId: row.charactersArtifactId,
      revisionNo: row.charactersRevisionNo,
    },
    { artifactType: 'plot', artifactId: row.plotArtifactId, revisionNo: row.plotRevisionNo },
    {
      artifactType: 'master_outline',
      artifactId: row.masterOutlineArtifactId,
      revisionNo: row.masterOutlineRevisionNo,
    },
    {
      artifactType: 'volume_outline',
      artifactId: row.volumeOutlineArtifactId,
      revisionNo: row.volumeOutlineRevisionNo,
    },
    {
      artifactType: 'chapter_outline',
      artifactId: row.chapterOutlineArtifactId,
      revisionNo: row.chapterOutlineRevisionNo,
    },
  ];
}

/** 直接 INSERT 一条“看起来合法”的修订候选；用于数据库兜底与绕过测试。 */
async function insertCandidateRow(
  fixture: Fixture,
  seeded: SeededIssue,
  overrides: InsertCandidateOverrides = {},
): Promise<void> {
  const content = overrides.content ?? `${C1_LONG_TEXT}直接插入正文`;
  const sourceRevisions = overrides.sourceRevisions ?? (await versionSourceRevisions(fixture));
  await db.$executeRawUnsafe(
    `INSERT INTO "${CANDIDATE_TABLE}"
       ("author_id", "work_id", "chapter_id", "source_candidate_id", "source_run_id",
        "source_issue_id", "source_story_bible_id", "source_story_bible_version_no",
        "source_snapshot_digest", "source_revisions", "agent_name", "agent_version",
        "provider", "model", "content", "word_count", "content_digest",
        "addressed_issue_evidence", "change_summary", "status")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8,
             $9, $10::jsonb, 'novel.continuity.revision', '1.0.0', 'mock', 'mock-model',
             $11, $12, $13, $14, $15, $16)`,
    authorId,
    fixture.chain.workId,
    fixture.chapterId,
    fixture.candidateId,
    overrides.runId ?? seeded.runId,
    overrides.issueId ?? seeded.issueId,
    overrides.storyBibleId ?? fixture.chain.storyBibleId,
    overrides.storyBibleVersionNo ?? 1,
    overrides.sourceSnapshotDigest ?? digest64(),
    JSON.stringify(sourceRevisions),
    content,
    overrides.wordCount ?? 1200,
    overrides.contentDigest ?? digest64(),
    overrides.addressedIssueEvidence ?? EVIDENCE,
    overrides.changeSummary ?? '直接插入摘要。',
    overrides.status ?? 'candidate',
  );
}

/** 零副作用快照：业务表、任务表、日志表与记忆表。 */
async function writeSnapshot(actorId: string, workId: string) {
  return {
    revisionCandidates: await db.$queryRawUnsafe<Array<{ count: bigint }>>(
      `SELECT COUNT(*)::bigint AS "count" FROM "${CANDIDATE_TABLE}" WHERE "work_id" = $1::uuid`,
      workId,
    ),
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
  };
}

const RESULT_KEYS = [
  'addressedIssueEvidence',
  'candidateId',
  'changeSummary',
  'chapterId',
  'content',
  'contentDigest',
  'createdAt',
  'deduplicated',
  'model',
  'provider',
  'sourceCandidateId',
  'sourceIssueId',
  'sourceRevisions',
  'sourceRunId',
  'sourceSnapshotDigest',
  'status',
  'storyBibleId',
  'storyBibleVersionNo',
  'wordCount',
  'workId',
].sort();

describe('合法持久化', () => {
  it('1. 合法 preview 持久化成功：恰 1 行、字段 / 状态 / 时间正确', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const { provider, calls } = countingMock();

    const result = await create(fixture, seeded, { provider });

    expect(calls()).toBe(1);
    expect(Object.keys(result).sort()).toEqual(RESULT_KEYS);
    expect(result.status).toBe('candidate');
    expect(result.deduplicated).toBe(false);
    expect(result.workId).toBe(fixture.chain.workId);
    expect(result.chapterId).toBe(fixture.chapterId);
    expect(result.sourceCandidateId).toBe(fixture.candidateId);
    expect(result.sourceRunId).toBe(seeded.runId);
    expect(result.sourceIssueId).toBe(seeded.issueId);
    expect(result.storyBibleId).toBe(fixture.chain.storyBibleId);
    expect(result.storyBibleVersionNo).toBeGreaterThanOrEqual(1);
    expect(result.provider).toBe('mock');
    expect(result.model).toBe('mock-novel-continuity-revision');
    expect(result.sourceSnapshotDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.contentDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.wordCount).toBe(countWords(result.content));
    expect(result.wordCount).toBeGreaterThanOrEqual(1200);
    expect(result.addressedIssueEvidence).toBe(EVIDENCE);
    expect(result.changeSummary).toBe(NOVEL_CONTINUITY_REVISION_MOCK_SUMMARY);
    expect(result.content).toBe(
      buildNovelContinuityRevisionMockContent(fixture.chapterNo, fixture.chapterTitle, EVIDENCE),
    );
    expect(result.sourceRevisions).toHaveLength(7);
    expect(result.sourceRevisions.map((revision) => revision.artifactType)).toEqual([
      ...STORY_MEMORY_SOURCE_KEYS,
    ]);
    expect(Number.isNaN(Date.parse(result.createdAt))).toBe(false);

    const rows = await candidateRows(fixture.chain.workId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      candidateId: result.candidateId,
      status: 'candidate',
      content: result.content,
      wordCount: result.wordCount,
      addressedIssueEvidence: EVIDENCE,
      changeSummary: NOVEL_CONTINUITY_REVISION_MOCK_SUMMARY,
      provider: 'mock',
      model: 'mock-novel-continuity-revision',
    });
    expect(rows[0]?.sourceSnapshotDigest).toBe(result.sourceSnapshotDigest);
    expect(rows[0]?.contentDigest).toBe(result.contentDigest);
    expect(rows[0]?.createdAt).toBe(result.createdAt);
  });
});

describe('幂等与并发', () => {
  it('2. 同 issue + 同来源快照重试：deduplicated=true、Provider 0 次、原行不变', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    const first = await create(fixture, seeded);
    expect(first.deduplicated).toBe(false);

    const { provider, calls } = countingMock();
    const second = await create(fixture, seeded, { provider });

    expect(calls()).toBe(0);
    expect(second.deduplicated).toBe(true);
    expect(second.candidateId).toBe(first.candidateId);
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.content).toBe(first.content);
    expect(second.sourceSnapshotDigest).toBe(first.sourceSnapshotDigest);

    const rows = await candidateRows(fixture.chain.workId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.createdAt).toBe(first.createdAt);
  });

  it('3. 并发同快照：最终恰好 1 行并返回同一 candidate', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    const results = await Promise.all([create(fixture, seeded), create(fixture, seeded)]);

    expect(results[0]?.candidateId).toBe(results[1]?.candidateId);
    expect(new Set(results.map((result) => result.candidateId)).size).toBe(1);
    expect(results.map((result) => result.deduplicated).sort()).toEqual([false, true]);
    expect(new Set(results.map((result) => result.createdAt)).size).toBe(1);

    const rows = await candidateRows(fixture.chain.workId);
    expect(rows).toHaveLength(1);
  });
});

describe('写入前来源重验', () => {
  it('4. 生成期间 source candidate 正文变化 → 409 SOURCE_CHANGED，零写入', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const before = await writeSnapshot(authorId, fixture.chain.workId);
    const changed = `${C1_LONG_TEXT}生成期间被修改的候选正文`;

    const error = await expectCode(
      create(fixture, seeded, {
        provider: mutatingProvider(async () => {
          await tamperWithDisabledTriggers(db, ['chapter_candidates'], async (tx) => {
            await tx.$executeRawUnsafe(
              'UPDATE "chapter_candidates" SET "content" = $2 WHERE "id" = $1::uuid',
              fixture.candidateId,
              changed,
            );
          });
        }),
      }),
      'CONTINUITY_REVISION_SOURCE_CHANGED',
    );
    expect((error as { status?: number }).status).toBe(409);
    expect(await writeSnapshot(authorId, fixture.chain.workId)).toMatchObject({
      revisionCandidates: before.revisionCandidates,
      runs: before.runs,
      issues: before.issues,
      dispositions: before.dispositions,
      versions: before.versions,
      tasks: before.tasks,
    });
    expect(await candidateRows(fixture.chain.workId)).toHaveLength(0);
  });

  it('5. 生成期间 Story Bible 版本 / 七类 ref 变化 → 409 SOURCE_CHANGED，零写入', async () => {
    // 5a. current_version 被推进到不存在的版本 → 快照依赖失效
    const versionFixture = await seedFixture();
    const versionIssue = await seedFailedConclusion(versionFixture);
    const error = await expectCode(
      create(versionFixture, versionIssue, {
        provider: mutatingProvider(async () => {
          await tamperWithDisabledTriggers(db, ['story_bibles'], async (tx) => {
            await tx.$executeRawUnsafe(
              'UPDATE "story_bibles" SET "current_version" = 2 WHERE "id" = $1::uuid',
              versionFixture.chain.storyBibleId,
            );
          });
        }),
      }),
      'CONTINUITY_REVISION_SOURCE_CHANGED',
    );
    expect((error as { status?: number }).status).toBe(409);
    expect(await candidateRows(versionFixture.chain.workId)).toHaveLength(0);

    // 5b. 某个 source artifact 的当前 revision 被推进 → 七类 ref 校验失败
    const refFixture = await seedFixture();
    const refIssue = await seedFailedConclusion(refFixture);
    const artifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId: refFixture.chain.runId, artifactType: 'concept' },
      select: { id: true, currentRevision: true },
    });
    await expectCode(
      create(refFixture, refIssue, {
        provider: mutatingProvider(async () => {
          await tamperWithDisabledTriggers(db, ['novel_artifacts'], async (tx) => {
            await tx.$executeRawUnsafe(
              'UPDATE "novel_artifacts" SET "current_revision" = $2 WHERE "id" = $1::uuid',
              artifact.id,
              artifact.currentRevision + 1,
            );
          });
        }),
      }),
      'CONTINUITY_REVISION_SOURCE_CHANGED',
    );
    expect(await candidateRows(refFixture.chain.workId)).toHaveLength(0);
  });

  it('6. 生成期间 issue 被 handled / ignored → 409，零写入', async () => {
    for (const decision of ['handled', 'ignored'] as const) {
      const fixture = await seedFixture();
      const seeded = await seedFailedConclusion(fixture);

      const error = await expectCode(
        create(fixture, seeded, {
          provider: mutatingProvider(async () => {
            await insertDisposition(fixture, seeded, decision);
          }),
        }),
        'CONTINUITY_REVISION_SOURCE_CHANGED',
      );
      expect((error as { status?: number }).status).toBe(409);
      expect(await candidateRows(fixture.chain.workId)).toHaveLength(0);
    }
  });

  it('7. 生成期间出现更新 run / candidate 失效 / 章节关闭 → 409 或 404，零写入', async () => {
    // 7a. 出现更新的一次 run：目标 run 不再是 latest
    const newerRunFixture = await seedFixture();
    const newerRunIssue = await seedFailedConclusion(newerRunFixture);
    const newerError = await expectCode(
      create(newerRunFixture, newerRunIssue, {
        provider: mutatingProvider(async () => {
          await db.$transaction(async (tx) => {
            await insertRun(tx, newerRunFixture, {
              status: 'succeeded',
              passed: true,
              secondsAgo: 0,
            });
          });
        }),
      }),
      'CONTINUITY_REVISION_SOURCE_CHANGED',
    );
    expect((newerError as { status?: number }).status).toBe(409);
    expect(await candidateRows(newerRunFixture.chain.workId)).toHaveLength(0);

    // 7b. 来源候选失效（adopted）
    const adoptedFixture = await seedFixture();
    const adoptedIssue = await seedFailedConclusion(adoptedFixture);
    await expectCode(
      create(adoptedFixture, adoptedIssue, {
        provider: mutatingProvider(async () => {
          await tamperWithDisabledTriggers(db, ['chapter_candidates'], async (tx) => {
            await tx.$executeRawUnsafe(
              `UPDATE "chapter_candidates" SET "status" = 'adopted' WHERE "id" = $1::uuid`,
              adoptedFixture.candidateId,
            );
          });
        }),
      }),
      'CONTINUITY_REVISION_SOURCE_CHANGED',
    );
    expect(await candidateRows(adoptedFixture.chain.workId)).toHaveLength(0);

    // 7c. 章节关闭（finalized）
    const closedFixture = await seedFixture();
    const closedIssue = await seedFailedConclusion(closedFixture);
    await expectCode(
      create(closedFixture, closedIssue, {
        provider: mutatingProvider(async () => {
          await db.chapter.update({
            where: { id: closedFixture.chapterId },
            data: { status: 'finalized' },
          });
        }),
      }),
      'CONTINUITY_REVISION_SOURCE_CHANGED',
    );
    expect(await candidateRows(closedFixture.chain.workId)).toHaveLength(0);
  });
});

describe('失败零写入', () => {
  it('8. Provider / Agent 输出失败 → 原错误或 AGENT_OUTPUT_INVALID，零写入', async () => {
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
    await expectCode(create(fixture, seeded, { provider: failing }), 'MODEL_NETWORK_ERROR');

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
    await expectCode(create(fixture, seeded, { provider: shortProvider }), 'AGENT_OUTPUT_INVALID');

    const after = await writeSnapshot(authorId, fixture.chain.workId);
    expect(after).toEqual(before);
    expect(await candidateRows(fixture.chain.workId)).toHaveLength(0);
  });

  it('9. 跨作者 / 错 Work / Chapter / candidate / run / issue → 404', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const otherWork = await seedC1Work(db, otherAuthorId);
    chains.push(otherWork);
    const otherChapter = await seedC1Chapter(db, otherWork);

    const notFoundCases: Array<Parameters<typeof create>[2]> = [
      { authorId: otherAuthorId },
      { workId: randomUUID() },
      { workId: otherWork.workId },
      { chapterId: otherChapter.chapterId },
      { sourceCandidateId: randomUUID() },
      { runId: randomUUID() },
      { issueId: randomUUID() },
    ];
    for (const overrides of notFoundCases) {
      const { provider, calls } = countingMock();
      const error = await expectCode(
        create(fixture, seeded, { ...overrides, provider }),
        'CONTINUITY_ISSUE_NOT_FOUND',
      );
      expect((error as { status?: number }).status).toBe(404);
      expect(calls()).toBe(0);
    }
    expect(await candidateRows(fixture.chain.workId)).toHaveLength(0);
  });

  it('10. 畸形 UUID / maxChapters → 400 VALIDATION_FAILED，Provider 0 次、零写入', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    const { provider, calls } = countingMock();
    await expectCode(
      create(fixture, seeded, { provider, workId: 'not-a-uuid' }),
      'VALIDATION_FAILED',
    );
    await expectCode(
      create(fixture, seeded, { provider, issueId: 'not-a-uuid' }),
      'VALIDATION_FAILED',
    );
    for (const maxChapters of [null, 0, -1, 1.5, '10', Number.NaN, Number.POSITIVE_INFINITY]) {
      await expectCode(create(fixture, seeded, { provider, maxChapters }), 'VALIDATION_FAILED');
    }
    expect(calls()).toBe(0);
    expect(await candidateRows(fixture.chain.workId)).toHaveLength(0);
  });
});

describe('数据库兜底', () => {
  it('11. 直接 SQL 绕过：旧 run / disposition / 错版本 / 跨链 issue / 非 candidate / 非法 content 与 digest 均被拒绝', async () => {
    // 一个“当前最新且未处置”的来源链，用于各类不会被写入的越权插入。
    const fixture = await seedFixture();
    const older = await seedFailedConclusion(fixture, { secondsAgo: 3600 });
    const latest = await seedFailedConclusion(fixture, { secondsAgo: 30 });

    // 旧 run：issue 存在但 run 不是候选最近一次
    await expect(insertCandidateRow(fixture, older)).rejects.toThrow(/最近一次/);

    // Story Bible 版本不存在（复合外键）
    await expect(
      insertCandidateRow(fixture, latest, { storyBibleVersionNo: 999 }),
    ).rejects.toThrow();

    // 跨链 issue：借用另一个 fixture 的 issue id
    const other = await seedFixture();
    const otherIssue = await seedFailedConclusion(other);
    await expect(
      insertCandidateRow(fixture, latest, { issueId: otherIssue.issueId }),
    ).rejects.toThrow();

    // 非 candidate 状态
    await expect(insertCandidateRow(fixture, latest, { status: 'adopted' })).rejects.toThrow();

    // 非法正文 / 字数 / digest / source_revisions
    await expect(insertCandidateRow(fixture, latest, { content: '太短。' })).rejects.toThrow();
    await expect(
      insertCandidateRow(fixture, latest, { sourceSnapshotDigest: 'zz' }),
    ).rejects.toThrow();
    await expect(insertCandidateRow(fixture, latest, { contentDigest: 'zz' })).rejects.toThrow();
    await expect(
      insertCandidateRow(fixture, latest, { sourceRevisions: [{ artifactType: 'concept' }] }),
    ).rejects.toThrow();

    // issue 已有 disposition（单独 fixture，避免其它 guard 抢先命中）
    const disposed = await seedFixture();
    const disposedIssue = await seedFailedConclusion(disposed);
    await insertDisposition(disposed, disposedIssue, 'handled');
    await expect(insertCandidateRow(disposed, disposedIssue)).rejects.toThrow(/已有处置/);

    expect(await candidateRows(fixture.chain.workId)).toHaveLength(0);
    expect(await candidateRows(disposed.chain.workId)).toHaveLength(0);
  });

  it('15. source_revisions 必须与 Story Bible 版本七类引用逐项一致：交换 / 篡改 revision / 换合法 artifactId 均拒绝', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const refs = await versionSourceRevisions(fixture);
    const [concept, world] = refs;
    if (concept === undefined || world === undefined) {
      throw new Error('missing refs');
    }
    const rest = refs.slice(2);

    // 交换两个 artifactId
    await expect(
      insertCandidateRow(fixture, seeded, {
        sourceRevisions: [
          { ...concept, artifactId: world.artifactId },
          { ...world, artifactId: concept.artifactId },
          ...rest,
        ],
      }),
    ).rejects.toThrow(/Story Bible 版本/);

    // 篡改一个 revisionNo
    await expect(
      insertCandidateRow(fixture, seeded, {
        sourceRevisions: [{ ...concept, revisionNo: concept.revisionNo + 1 }, world, ...rest],
      }),
    ).rejects.toThrow(/Story Bible 版本/);

    // 换成另一个真实存在的 artifactId（world 的 id 放在 concept 槽位）
    await expect(
      insertCandidateRow(fixture, seeded, {
        sourceRevisions: [{ ...concept, artifactId: world.artifactId }, world, ...rest],
      }),
    ).rejects.toThrow(/Story Bible 版本/);

    expect(await candidateRows(fixture.chain.workId)).toHaveLength(0);

    // 精确七项才允许写入
    await insertCandidateRow(fixture, seeded, { sourceRevisions: refs });
    expect(await candidateRows(fixture.chain.workId)).toHaveLength(1);
  });

  it('12. UPDATE / DELETE 修订候选被 append-only 触发器拒绝', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const created = await create(fixture, seeded);

    await expect(
      db.$executeRawUnsafe(
        `UPDATE "${CANDIDATE_TABLE}" SET "status" = 'candidate' WHERE "id" = $1::uuid`,
        created.candidateId,
      ),
    ).rejects.toThrow(/append-only/);

    await expect(
      db.$executeRawUnsafe(
        `DELETE FROM "${CANDIDATE_TABLE}" WHERE "id" = $1::uuid`,
        created.candidateId,
      ),
    ).rejects.toThrow(/append-only/);

    const rows = await candidateRows(fixture.chain.workId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.candidateId).toBe(created.candidateId);
  });

  it('13. 成功 / 失败 / 幂等后原候选、章节、task、正式版本、Story Bible / Entity / WorkSetting 不变', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const before = await writeSnapshot(authorId, fixture.chain.workId);

    // 先失败（Provider 错误）：零写入。
    await expectCode(
      create(fixture, seeded, {
        provider: {
          name: 'mock',
          defaultModel: 'mock-model',
          generateJson() {
            return Promise.reject(new ModelProviderError('MODEL_NETWORK_ERROR', '网络失败'));
          },
          generateText() {
            return Promise.reject(new ModelProviderError('MODEL_NETWORK_ERROR', '网络失败'));
          },
        },
      }),
      'MODEL_NETWORK_ERROR',
    );

    // 再成功，然后幂等重试。
    const created = await create(fixture, seeded);
    const duplicate = await create(fixture, seeded);
    expect(duplicate.candidateId).toBe(created.candidateId);
    expect(duplicate.deduplicated).toBe(true);

    const after = await writeSnapshot(authorId, fixture.chain.workId);
    expect(after.candidates).toEqual(before.candidates);
    expect(after.chapters).toEqual(before.chapters);
    expect(after.tasks).toBe(before.tasks);
    expect(after.versions).toBe(before.versions);
    expect(after.bibles).toBe(before.bibles);
    expect(after.bibleVersions).toBe(before.bibleVersions);
    expect(after.bibleNodes).toBe(before.bibleNodes);
    expect(after.entities).toBe(before.entities);
    expect(after.settings).toBe(before.settings);
    expect(after.contexts).toBe(before.contexts);
    expect(after.llmLogs).toBe(before.llmLogs);
    expect(after.audits).toBe(before.audits);
    expect(await candidateRows(fixture.chain.workId)).toHaveLength(1);
    expect((await candidateRows(fixture.chain.workId))[0]?.candidateId).toBe(created.candidateId);
  });

  it('14. DTO 不含 prompt / raw response / Cookie / Key / 租约', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    const result = await create(fixture, seeded);
    const serialized = JSON.stringify(result);
    expect(Object.keys(result).sort()).toEqual(RESULT_KEYS);
    for (const forbidden of ['rawResponse', 'apiKey', 'Cookie', 'attemptToken', 'lease']) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(result).not.toHaveProperty('prompt');
    expect(result).not.toHaveProperty('messages');
    expect(result).not.toHaveProperty('draft');
    expect(result).not.toHaveProperty('issues');
    expect(result).not.toHaveProperty('snapshot');
  });
});
