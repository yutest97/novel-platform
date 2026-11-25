/**
 * C1-D-D-D-Q-A：Continuity 问题处置持久化核心（真实 PostgreSQL）。
 *
 * 覆盖：
 * - handled / ignored 首次写入；
 * - 同 decision 幂等（deduplicated=true，decided_at 不变）；
 * - 不同 decision 稳定 409；
 * - 跨作者、错误 work / chapter / candidate / run / issue、非最新 run 统一 404；
 * - 非法 decision、非 succeeded / passed=true run、旧 run 的绕过写入被数据库拒绝；
 * - UPDATE / DELETE 被触发器拒绝；
 * - 并发同 decision 只落一行；
 * - 失败零副作用：run / issue / task / candidate / chapter 均不变。
 */

import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  decideNovelContinuityIssueDisposition,
  type NovelContinuityIssueDispositionDecision,
} from '../src/novel/continuity-issue-disposition-service.js';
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
  readonly taskId: string;
}

interface SeededIssue {
  readonly runId: string;
  readonly issueId: string;
}

type Executor = Pick<PrismaClient, '$executeRawUnsafe' | '$queryRawUnsafe'>;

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

/** 建 Work + Story Bible + 章节 + 合同 + 候选。 */
async function seedFixture(options: { readonly authorId?: string } = {}): Promise<Fixture> {
  const owner = options.authorId ?? authorId;
  const chain = await seedC1Work(db, owner);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const { taskId } = await createC1DraftTask(db, {
    authorId: owner,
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
  return { chain, chapterId: chapter.chapterId, candidateId: candidate.id, taskId };
}

interface RunInsertOptions {
  readonly status?: 'succeeded' | 'running';
  readonly passed?: boolean;
  readonly issueCount?: number;
  /** 让 run 的 created_at 早于当前时刻的秒数；越大越旧。 */
  readonly secondsAgo?: number;
  readonly candidateId?: string;
}

interface IssueInsertOptions {
  readonly candidateId?: string;
  readonly runId?: string;
  readonly ordinal?: number;
}

/** 直接写 run 行（测试专用）。running 必须带齐租约。 */
async function insertRun(
  client: Executor,
  fixture: Fixture,
  options: RunInsertOptions = {},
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
             $9, $10, $11, false, NULL,
             clock_timestamp() - ($12::int * interval '1 second'),
             clock_timestamp() - ($12::int * interval '1 second'),
             CASE WHEN $9 = 'succeeded' THEN clock_timestamp() ELSE NULL END,
             1,
             CASE WHEN $9 = 'running' THEN 'worker-test-1' ELSE NULL END,
             CASE WHEN $9 = 'running' THEN clock_timestamp() + interval '300 seconds' ELSE NULL END,
             CASE WHEN $9 = 'running' THEN clock_timestamp() - interval '10 seconds' ELSE NULL END)`,
    id,
    fixture.chain.workId,
    fixture.chapterId,
    options.candidateId ?? fixture.candidateId,
    fixture.chain.storyBibleId,
    JSON.stringify(sourceRevisions()),
    digest64(),
    digest64(),
    status,
    passed,
    issueCount,
    options.secondsAgo ?? 60,
  );
  return id;
}

/** 直接写 issue 行（测试专用）。 */
async function insertIssue(
  client: Executor,
  fixture: Fixture,
  runId: string,
  options: IssueInsertOptions = {},
): Promise<string> {
  const id = randomUUID();
  await client.$executeRawUnsafe(
    `INSERT INTO "novel_continuity_review_issues"
       ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
        "severity", "category", "evidence", "explanation", "suggestion",
        "related_fact_ids", "related_node_keys", "related_chapter_nos")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6,
             'medium', 'timeline', '他三年前已经离开旧港。',
             '与既有事实的时间线冲突。', '把离开时间改为五年前，或补一段回港交代。',
             '{}'::uuid[], '{}'::text[], '{}'::int[])`,
    id,
    runId,
    fixture.chain.workId,
    fixture.chapterId,
    options.candidateId ?? fixture.candidateId,
    options.ordinal ?? 0,
  );
  return id;
}

/** 同事务写 succeeded + passed=false 的 run 与全部 issue（deferred 提交时校验）。 */
async function seedFailedConclusion(
  fixture: Fixture,
  options: { readonly secondsAgo?: number; readonly issueCount?: number } = {},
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
      issueIds.push(await insertIssue(tx, fixture, runId, { ordinal }));
    }
    return { runId, issueId: issueIds[0] as string };
  });
}

/** succeeded + passed=true 的 run（没有问题，可用于制造"更新的一次 run"）。 */
async function seedPassedRun(fixture: Fixture, secondsAgo: number): Promise<string> {
  return db.$transaction(async (tx) =>
    insertRun(tx, fixture, { status: 'succeeded', passed: true, secondsAgo }),
  );
}

function decide(
  fixture: Fixture,
  seeded: SeededIssue,
  decision: NovelContinuityIssueDispositionDecision,
  overrides: Partial<{
    authorId: string;
    workId: string;
    chapterId: string;
    candidateId: string;
    runId: string;
    issueId: string;
  }> = {},
) {
  return decideNovelContinuityIssueDisposition(db, {
    authorId: overrides.authorId ?? authorId,
    workId: overrides.workId ?? fixture.chain.workId,
    chapterId: overrides.chapterId ?? fixture.chapterId,
    candidateId: overrides.candidateId ?? fixture.candidateId,
    runId: overrides.runId ?? seeded.runId,
    issueId: overrides.issueId ?? seeded.issueId,
    decision,
  });
}

interface DispositionRow {
  readonly issueId: string;
  readonly runId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly authorId: string;
  readonly decision: string;
}

async function dispositionRows(workId: string): Promise<readonly DispositionRow[]> {
  return db.$queryRawUnsafe<DispositionRow[]>(
    `SELECT "issue_id" AS "issueId", "run_id" AS "runId", "work_id" AS "workId",
            "chapter_id" AS "chapterId", "candidate_id" AS "candidateId",
            "author_id" AS "authorId", "decision"
       FROM "novel_continuity_issue_dispositions"
      WHERE "work_id" = $1::uuid`,
    workId,
  );
}

describe('首次处置', () => {
  it('1. handled 首次写入成功，归属与 decision 原样保存', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    const result = await decide(fixture, seeded, 'handled');

    expect(result).toMatchObject({
      issueId: seeded.issueId,
      runId: seeded.runId,
      decision: 'handled',
      deduplicated: false,
    });
    expect(Number.isNaN(Date.parse(result.decidedAt))).toBe(false);
    expect(Object.keys(result).sort()).toEqual(
      ['issueId', 'runId', 'decision', 'decidedAt', 'deduplicated'].sort(),
    );

    const rows = await dispositionRows(fixture.chain.workId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      issueId: seeded.issueId,
      runId: seeded.runId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      authorId,
      decision: 'handled',
    });
  });

  it('2. ignored 首次写入成功', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    const result = await decide(fixture, seeded, 'ignored');

    expect(result.decision).toBe('ignored');
    expect(result.deduplicated).toBe(false);
    expect((await dispositionRows(fixture.chain.workId))[0]?.decision).toBe('ignored');
  });
});

describe('幂等与冲突', () => {
  it('3. 同 decision 幂等，decidedAt 不变且只有一行', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    const first = await decide(fixture, seeded, 'handled');
    const second = await decide(fixture, seeded, 'handled');

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.decidedAt).toBe(first.decidedAt);
    expect(await dispositionRows(fixture.chain.workId)).toHaveLength(1);
  });

  it('4. 不同 decision 稳定 409，不翻转', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    await decide(fixture, seeded, 'handled');
    await expect(decide(fixture, seeded, 'ignored')).rejects.toMatchObject({
      code: 'CONTINUITY_ISSUE_DISPOSITION_CONFLICT',
      status: 409,
    });

    const rows = await dispositionRows(fixture.chain.workId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.decision).toBe('handled');
  });

  it('11. 并发同 decision 最终只有一行，服务结果稳定', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    const results = await Promise.all([
      decide(fixture, seeded, 'handled'),
      decide(fixture, seeded, 'handled'),
    ]);

    expect(results.map((result) => result.deduplicated).sort()).toEqual([false, true]);
    expect(new Set(results.map((result) => result.decidedAt)).size).toBe(1);
    expect(await dispositionRows(fixture.chain.workId)).toHaveLength(1);
  });
});

describe('归属与 404', () => {
  it('5. 跨作者统一 CONTINUITY_ISSUE_NOT_FOUND，零写入', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    await expect(
      decide(fixture, seeded, 'handled', { authorId: otherAuthorId }),
    ).rejects.toMatchObject({
      code: 'CONTINUITY_ISSUE_NOT_FOUND',
      status: 404,
    });
    expect(await dispositionRows(fixture.chain.workId)).toHaveLength(0);
  });

  it('6. 错误 work / chapter / candidate / run / issue 统一 404', async () => {
    const fixture = await seedFixture();
    const other = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const invalid = randomUUID();

    const cases: ReadonlyArray<
      Partial<{
        authorId: string;
        workId: string;
        chapterId: string;
        candidateId: string;
        runId: string;
        issueId: string;
      }>
    > = [
      { workId: other.chain.workId },
      { chapterId: other.chapterId },
      { candidateId: other.candidateId },
      { runId: invalid },
      { issueId: invalid },
    ];

    for (const overrides of cases) {
      await expect(decide(fixture, seeded, 'handled', overrides)).rejects.toMatchObject({
        code: 'CONTINUITY_ISSUE_NOT_FOUND',
        status: 404,
      });
    }
    expect(await dispositionRows(fixture.chain.workId)).toHaveLength(0);
  });

  it('6a. 畸形 UUID 与非法 decision 统一 VALIDATION_FAILED', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    await expect(
      decide(fixture, seeded, 'handled', { issueId: 'not-a-uuid' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });

    await expect(
      decide(fixture, seeded, 'discarded' as NovelContinuityIssueDispositionDecision),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });

    expect(await dispositionRows(fixture.chain.workId)).toHaveLength(0);
  });

  it('7. 非最新 run 统一 404，即使 issue 本身存在', async () => {
    const fixture = await seedFixture();
    const older = await seedFailedConclusion(fixture, { secondsAgo: 3600 });
    await seedPassedRun(fixture, 60);

    await expect(decide(fixture, older, 'handled')).rejects.toMatchObject({
      code: 'CONTINUITY_ISSUE_NOT_FOUND',
      status: 404,
    });
    expect(await dispositionRows(fixture.chain.workId)).toHaveLength(0);
  });

  it('12. 失败零副作用：run / issue / task / candidate / chapter 均不变', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    const other = await seedFixture();

    const snapshot = async () => ({
      run: await db.$queryRawUnsafe<Array<{ status: string; passed: boolean; issueCount: number }>>(
        'SELECT "status", "passed", "issue_count" AS "issueCount" FROM "novel_continuity_review_runs" WHERE "id" = $1::uuid',
        seeded.runId,
      ),
      issue: await db.$queryRawUnsafe<Array<{ id: string; ordinal: number }>>(
        'SELECT "id", "ordinal" FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid',
        seeded.runId,
      ),
      task: await db.generationTask.findUniqueOrThrow({
        where: { id: fixture.taskId },
        select: { status: true, attemptCount: true },
      }),
      candidate: await db.chapterCandidate.findUniqueOrThrow({
        where: { id: fixture.candidateId },
        select: { status: true, content: true, wordCount: true },
      }),
      chapter: await db.chapter.findUniqueOrThrow({
        where: { id: fixture.chapterId },
        select: { status: true, updatedAt: true },
      }),
      versions: await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } }),
    });

    const before = await snapshot();
    await expect(
      decide(fixture, seeded, 'handled', { authorId: otherAuthorId }),
    ).rejects.toMatchObject({ code: 'CONTINUITY_ISSUE_NOT_FOUND' });
    await expect(
      decide(fixture, seeded, 'handled', { runId: other.chain.runId }),
    ).rejects.toMatchObject({ code: 'CONTINUITY_ISSUE_NOT_FOUND' });
    const after = await snapshot();

    expect(after).toEqual(before);
    expect(await dispositionRows(fixture.chain.workId)).toHaveLength(0);
  });
});

describe('数据库兜底', () => {
  it('8. 非 succeeded / passed=true run 的绕过写入被数据库拒绝', async () => {
    const fixture = await seedFixture();
    const runningRunId = await db.$transaction(async (tx) =>
      insertRun(tx, fixture, { status: 'running', secondsAgo: 60 }),
    );
    // 正常路径无法在 running run 上写 issue；用受控触发器关闭构造漂移。
    await tamperWithDisabledTriggers(db, ['novel_continuity_review_issues'], async (tx) => {
      await insertIssue(tx, fixture, runningRunId, { ordinal: 0 });
    });

    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_issue_dispositions"
           ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id", "author_id", "decision")
         SELECT "id", "run_id", "work_id", "chapter_id", "candidate_id", $2::uuid, 'handled'
           FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid`,
        runningRunId,
        authorId,
      ),
    ).rejects.toThrow(/succeeded 且 passed=false/);

    const passedRunId = await seedPassedRun(fixture, 30);
    await tamperWithDisabledTriggers(db, ['novel_continuity_review_issues'], async (tx) => {
      await insertIssue(tx, fixture, passedRunId, { ordinal: 0 });
    });
    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_issue_dispositions"
           ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id", "author_id", "decision")
         SELECT "id", "run_id", "work_id", "chapter_id", "candidate_id", $2::uuid, 'handled'
           FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid`,
        passedRunId,
        authorId,
      ),
    ).rejects.toThrow(/succeeded 且 passed=false/);
  });

  it('9. 非法 decision 被数据库 CHECK 拒绝', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);

    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_issue_dispositions"
           ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id", "author_id", "decision")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, 'accepted')`,
        seeded.issueId,
        seeded.runId,
        fixture.chain.workId,
        fixture.chapterId,
        fixture.candidateId,
        authorId,
      ),
    ).rejects.toThrow();
  });

  it('10. 直接 UPDATE / DELETE disposition 被触发器拒绝', async () => {
    const fixture = await seedFixture();
    const seeded = await seedFailedConclusion(fixture);
    await decide(fixture, seeded, 'handled');

    await expect(
      db.$executeRawUnsafe(
        `UPDATE "novel_continuity_issue_dispositions" SET "decision" = 'ignored' WHERE "issue_id" = $1::uuid`,
        seeded.issueId,
      ),
    ).rejects.toThrow(/append-only/);

    await expect(
      db.$executeRawUnsafe(
        `DELETE FROM "novel_continuity_issue_dispositions" WHERE "issue_id" = $1::uuid`,
        seeded.issueId,
      ),
    ).rejects.toThrow(/append-only/);

    const rows = await dispositionRows(fixture.chain.workId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.decision).toBe('handled');
  });

  it('13. 直接 SQL 跨作者 / 旧 run 绕过仍被数据库拒绝', async () => {
    const fixture = await seedFixture();
    const older = await seedFailedConclusion(fixture, { secondsAgo: 3600 });
    await seedPassedRun(fixture, 60);
    const latest = await seedFailedConclusion(fixture, { secondsAgo: 30 });

    // 跨作者：最新 run 通过时间校验后，works(id, author_id) 复合外键仍拒绝
    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_issue_dispositions"
           ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id", "author_id", "decision")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, 'handled')`,
        latest.issueId,
        latest.runId,
        fixture.chain.workId,
        fixture.chapterId,
        fixture.candidateId,
        otherAuthorId,
      ),
    ).rejects.toThrow();

    // 旧 run：即使作者正确，也因不是候选最近一次 run 被触发拒绝
    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_issue_dispositions"
           ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id", "author_id", "decision")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, 'handled')`,
        older.issueId,
        older.runId,
        fixture.chain.workId,
        fixture.chapterId,
        fixture.candidateId,
        authorId,
      ),
    ).rejects.toThrow(/最近一次/);

    expect(await dispositionRows(fixture.chain.workId)).toHaveLength(0);
  });
});
