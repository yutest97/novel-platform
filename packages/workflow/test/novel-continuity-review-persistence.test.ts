/**
 * C1-D-D-A / REV-01：Continuity 审阅持久化表结构与约束（真实 PostgreSQL）。
 *
 * 只验证 migration 的数据库边界：复合外键 / CHECK / INSERT guard /
 * 受控更新 / append-only / 幂等唯一键 / issue_count 与明细一致。
 *
 * `passed=false` 的 run 必须与全部 issue 写在**同一事务**里：
 * 即时 guard 限制 ordinal < issue_count，DEFERRABLE 约束触发器在提交时
 * 核对实际行数严格等于 issue_count。测试不关闭、不绕过该触发器。
 */

import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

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
  readonly candidateId: string;
}

type Executor = Pick<PrismaClient, '$executeRawUnsafe'>;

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

/** 建 Work + Story Bible + 章节 + 合同 + 候选。 */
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
    candidateId: candidate.id,
  };
}

function digest(seed: string): string {
  return seed.repeat(64).slice(0, 64);
}

function sourceRevisions(): readonly unknown[] {
  return [{ artifactType: 'concept', artifactId: randomUUID(), revisionNo: 1 }];
}

interface RunOverrides {
  readonly workId?: string;
  readonly chapterId?: string;
  readonly candidateId?: string;
  readonly storyBibleId?: string;
  readonly storyBibleVersionNo?: number;
  readonly sourceRevisions?: unknown;
  readonly sourceRevisionsDigest?: string;
  readonly inputDigest?: string;
  readonly agentName?: string;
  readonly agentVersion?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly status?: 'running' | 'succeeded' | 'failed';
  readonly passed?: boolean | null;
  readonly issueCount?: number;
  readonly memoryTruncated?: boolean;
  readonly errorCode?: string | null;
  readonly createdAt?: Date;
  readonly startedAt?: Date;
  readonly finishedAt?: Date | null;
}

interface RunRow {
  readonly id: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly status: string;
  readonly passed: boolean | null;
  readonly issueCount: number;
  readonly memoryTruncated: boolean;
  readonly errorCode: string | null;
}

/** 直接写 run 行（测试专用，绕过服务层）。 */
async function insertRun(
  client: Executor,
  fixture: Fixture,
  overrides: RunOverrides = {},
): Promise<string> {
  const status = overrides.status ?? 'running';
  const passed =
    'passed' in overrides ? (overrides.passed ?? null) : status === 'succeeded' ? true : null;
  const issueCount = overrides.issueCount ?? (status === 'succeeded' && passed === false ? 1 : 0);
  const finishedAt =
    'finishedAt' in overrides
      ? (overrides.finishedAt ?? null)
      : status === 'running'
        ? null
        : new Date();
  const errorCode =
    'errorCode' in overrides
      ? (overrides.errorCode ?? null)
      : status === 'failed'
        ? 'PROVIDER_ERROR'
        : null;
  const id = randomUUID();
  await client.$executeRawUnsafe(
    `INSERT INTO "novel_continuity_review_runs"
       ("id", "work_id", "chapter_id", "candidate_id", "story_bible_id",
        "story_bible_version_no", "source_revisions", "source_revisions_digest",
        "input_digest", "agent_name", "agent_version", "provider", "model",
        "status", "passed", "issue_count", "memory_truncated", "error_code",
        "created_at", "started_at", "finished_at")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7::jsonb, $8, $9,
             $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
    id,
    overrides.workId ?? fixture.chain.workId,
    overrides.chapterId ?? fixture.chapterId,
    overrides.candidateId ?? fixture.candidateId,
    overrides.storyBibleId ?? fixture.chain.storyBibleId,
    overrides.storyBibleVersionNo ?? 1,
    JSON.stringify(overrides.sourceRevisions ?? sourceRevisions()),
    overrides.sourceRevisionsDigest ?? digest('a'),
    overrides.inputDigest ?? digest('b'),
    overrides.agentName ?? 'novel.continuity',
    overrides.agentVersion ?? '1.0.0',
    overrides.provider ?? 'mock',
    overrides.model ?? 'mock-model',
    status,
    passed,
    issueCount,
    overrides.memoryTruncated ?? false,
    errorCode,
    overrides.createdAt ?? new Date(),
    overrides.startedAt ?? new Date(),
    finishedAt,
  );
  return id;
}

function textArray(values: readonly string[]): string {
  return `'{${values.join(',')}}'::text[]`;
}

function uuidArray(values: readonly string[]): string {
  return `'{${values.join(',')}}'::uuid[]`;
}

function intArray(values: readonly number[]): string {
  return `'{${values.join(',')}}'::int[]`;
}

interface IssueOverrides {
  readonly workId?: string;
  readonly chapterId?: string;
  readonly candidateId?: string;
  readonly ordinal?: number;
  readonly severity?: string;
  readonly category?: string;
  readonly evidence?: string;
  readonly explanation?: string;
  readonly suggestion?: string;
  readonly relatedFactIds?: readonly string[];
  readonly relatedNodeKeys?: readonly string[];
  readonly relatedChapterNos?: readonly number[];
}

/** 直接写 issue 行；数组以 SQL 字面量拼入，避免驱动层数组绑定差异。 */
async function insertIssue(
  client: Executor,
  fixture: Fixture,
  runId: string,
  overrides: IssueOverrides = {},
): Promise<string> {
  const id = randomUUID();
  await client.$executeRawUnsafe(
    `INSERT INTO "novel_continuity_review_issues"
       ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
        "severity", "category", "evidence", "explanation", "suggestion",
        "related_fact_ids", "related_node_keys", "related_chapter_nos")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7, $8, $9, $10, $11,
             ${uuidArray(overrides.relatedFactIds ?? [])},
             ${textArray(overrides.relatedNodeKeys ?? [])},
             ${intArray(overrides.relatedChapterNos ?? [])})`,
    id,
    runId,
    overrides.workId ?? fixture.chain.workId,
    overrides.chapterId ?? fixture.chapterId,
    overrides.candidateId ?? fixture.candidateId,
    overrides.ordinal ?? 0,
    overrides.severity ?? 'medium',
    overrides.category ?? 'timeline',
    overrides.evidence ?? '他三年前已经离开旧港。',
    overrides.explanation ?? '与既有事实的时间线冲突。',
    overrides.suggestion ?? '把离开时间改为五年前，或补一段回港交代。',
  );
  return id;
}

async function readRun(id: string): Promise<RunRow> {
  const rows = await db.$queryRawUnsafe<RunRow[]>(
    `SELECT "id", "work_id" AS "workId", "chapter_id" AS "chapterId",
            "candidate_id" AS "candidateId", "status", "passed",
            "issue_count" AS "issueCount", "memory_truncated" AS "memoryTruncated",
            "error_code" AS "errorCode"
       FROM "novel_continuity_review_runs" WHERE "id" = $1::uuid`,
    id,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('run 不存在');
  }
  return row;
}

async function countIssues(runId: string): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid',
    runId,
  );
  return rows[0]?.total ?? 0;
}

async function countRuns(fixture: Fixture): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM "novel_continuity_review_runs" WHERE "candidate_id" = $1::uuid',
    fixture.candidateId,
  );
  return rows[0]?.total ?? 0;
}

/** 同事务写入 passed=false 的 run 与其全部 issue（deferred 在提交时校验）。 */
async function commitFailedConclusion(
  fixture: Fixture,
  issueCount: number,
): Promise<{ runId: string; issueIds: readonly string[] }> {
  return db.$transaction(async (tx) => {
    const runId = await insertRun(tx, fixture, {
      status: 'succeeded',
      passed: false,
      issueCount,
    });
    const issueIds: string[] = [];
    for (let ordinal = 0; ordinal < issueCount; ordinal += 1) {
      issueIds.push(await insertIssue(tx, fixture, runId, { ordinal }));
    }
    return { runId, issueIds };
  });
}

describe('novel_continuity_review_runs / issues（C1-D-D-A + REV-01）', () => {
  it('1. succeeded + passed=true 可写入，字段原样保存', async () => {
    const fixture = await seedCandidate();
    const id = await insertRun(db, fixture, {
      status: 'succeeded',
      memoryTruncated: true,
      sourceRevisions: [{ artifactType: 'concept', artifactId: randomUUID(), revisionNo: 3 }],
      sourceRevisionsDigest: digest('c'),
      inputDigest: digest('d'),
    });

    const row = await readRun(id);
    expect(row).toMatchObject({
      id,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      status: 'succeeded',
      passed: true,
      issueCount: 0,
      memoryTruncated: true,
      errorCode: null,
    });
  });

  it('2. succeeded + passed=false 同事务写 2 条问题，ordinal 从 0 连续', async () => {
    const fixture = await seedCandidate();
    const runId = await db.$transaction(async (tx) => {
      const created = await insertRun(tx, fixture, {
        status: 'succeeded',
        passed: false,
        issueCount: 2,
      });
      await insertIssue(tx, fixture, created, { ordinal: 0, severity: 'high', category: 'realm' });
      await insertIssue(tx, fixture, created, {
        ordinal: 1,
        severity: 'low',
        category: 'foreshadow',
        relatedFactIds: [randomUUID()],
        relatedNodeKeys: ['characters:沈砚'],
        relatedChapterNos: [fixture.chapterNo],
      });
      return created;
    });

    const rows = await db.$queryRawUnsafe<Array<{ ordinal: number }>>(
      'SELECT "ordinal" FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid ORDER BY "ordinal"',
      runId,
    );
    expect(rows.map((row) => row.ordinal)).toEqual([0, 1]);
    expect(await countIssues(runId)).toBe(2);
  });

  it('3. running 合法；failed 必须带 error_code 与 finished_at', async () => {
    const fixture = await seedCandidate();
    const runningId = await insertRun(db, fixture);
    expect((await readRun(runningId)).status).toBe('running');

    const failedId = await insertRun(db, fixture, {
      status: 'failed',
      inputDigest: digest('e'),
    });
    expect(await readRun(failedId)).toMatchObject({
      status: 'failed',
      passed: null,
      issueCount: 0,
      errorCode: 'PROVIDER_ERROR',
    });
  });

  it('4. running 带 passed / failed 缺 error_code / succeeded 缺 finished_at 被 CHECK 拒绝', async () => {
    const fixture = await seedCandidate();
    await expect(insertRun(db, fixture, { status: 'running', passed: true })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(
      insertRun(db, fixture, { status: 'failed', errorCode: null, inputDigest: digest('f') }),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      insertRun(db, fixture, { status: 'succeeded', finishedAt: null, inputDigest: digest('g') }),
    ).rejects.toThrow(/check constraint/i);
  });

  it('5. passed=true 配 issue_count>0 被拒绝', async () => {
    const fixture = await seedCandidate();
    await expect(
      insertRun(db, fixture, { status: 'succeeded', passed: true, issueCount: 1 }),
    ).rejects.toThrow(/check constraint/i);
  });

  it('6. passed=false 配 issue_count=0 被拒绝', async () => {
    const fixture = await seedCandidate();
    await expect(
      insertRun(db, fixture, { status: 'succeeded', passed: false, issueCount: 0 }),
    ).rejects.toThrow(/check constraint/i);
  });

  it('7. issue_count 超出 0..20 被拒绝', async () => {
    const fixture = await seedCandidate();
    await expect(
      insertRun(db, fixture, { status: 'succeeded', passed: false, issueCount: 21 }),
    ).rejects.toThrow(/check constraint/i);
  });

  it('8. digest 必须是 64 位小写 hex', async () => {
    const fixture = await seedCandidate();
    await expect(insertRun(db, fixture, { sourceRevisionsDigest: 'A'.repeat(64) })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(insertRun(db, fixture, { inputDigest: 'short' })).rejects.toThrow(
      /check constraint/i,
    );
  });

  it('9. Agent 身份必须是 novel.continuity@1.0.0', async () => {
    const fixture = await seedCandidate();
    await expect(insertRun(db, fixture, { agentName: 'reviewer.chapter' })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(insertRun(db, fixture, { agentVersion: '2.0.0' })).rejects.toThrow(
      /check constraint/i,
    );
  });

  it('10. 同 candidate + 同 input_digest 幂等冲突', async () => {
    const fixture = await seedCandidate();
    const first = digest('1');
    await insertRun(db, fixture, { inputDigest: first });
    await expect(insertRun(db, fixture, { inputDigest: first })).rejects.toThrow(
      /unique constraint/i,
    );
    const second = await insertRun(db, fixture, { inputDigest: digest('2') });
    expect((await readRun(second)).candidateId).toBe(fixture.candidateId);
  });

  it('11. Candidate 与 Chapter / Work 不一致被复合外键拒绝', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();
    await expect(insertRun(db, fixture, { candidateId: other.candidateId })).rejects.toThrow(
      /foreign key constraint/i,
    );
    await expect(
      insertRun(db, fixture, {
        workId: other.chain.workId,
        storyBibleId: other.chain.storyBibleId,
      }),
    ).rejects.toThrow(/foreign key constraint/i);
  });

  it('12. Story Bible / 版本跨 Work 或版本不存在被复合外键拒绝', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();
    await expect(
      insertRun(db, fixture, { storyBibleId: other.chain.storyBibleId }),
    ).rejects.toThrow(/Story Bible 必须与 Work \/ author 同源/);
    await expect(insertRun(db, fixture, { storyBibleVersionNo: 999 })).rejects.toThrow(
      /foreign key constraint/i,
    );
  });

  it('13. Story Bible 与 Work 的 author 同源由既有绑定外键钉死，无法篡改', async () => {
    const fixture = await seedCandidate();
    await expect(
      tamperWithDisabledTriggers(db, ['story_bibles'], async (tx) => {
        await tx.$executeRawUnsafe(
          'UPDATE "story_bibles" SET "author_id" = $2::uuid WHERE "id" = $1::uuid',
          fixture.chain.storyBibleId,
          otherAuthorId,
        );
      }),
    ).rejects.toThrow(/foreign key constraint/i);

    // 同源时 INSERT guard 正常放行
    await insertRun(db, fixture);
  });

  it('14. source_revisions 形状非法被 INSERT guard 拒绝', async () => {
    const fixture = await seedCandidate();
    const uuid = randomUUID();
    const invalid: readonly (readonly [string, unknown])[] = [
      ['非数组', { artifactType: 'concept', artifactId: uuid, revisionNo: 1 }],
      ['额外键', [{ artifactType: 'concept', artifactId: uuid, revisionNo: 1, extra: 'x' }]],
      ['缺少键', [{ artifactType: 'concept', artifactId: uuid }]],
      ['类型不在七类', [{ artifactType: 'style', artifactId: uuid, revisionNo: 1 }]],
      [
        'artifactId 非 UUID',
        [{ artifactType: 'concept', artifactId: 'not-a-uuid', revisionNo: 1 }],
      ],
      ['revisionNo 非正整数', [{ artifactType: 'concept', artifactId: uuid, revisionNo: 0 }]],
      [
        '类型重复',
        [
          { artifactType: 'concept', artifactId: uuid, revisionNo: 1 },
          { artifactType: 'concept', artifactId: randomUUID(), revisionNo: 1 },
        ],
      ],
    ];

    for (const [label, revisions] of invalid) {
      await expect(insertRun(db, fixture, { sourceRevisions: revisions }), label).rejects.toThrow(
        /source_revisions|source_revisions\./,
      );
    }
  });

  it('15. run 归属 / 摘要 / digest / Agent 身份 / created_at 不可变', async () => {
    const fixture = await seedCandidate();
    const id = await insertRun(db, fixture);
    const updates = [
      `UPDATE "novel_continuity_review_runs" SET "input_digest" = '${digest('9')}' WHERE "id" = '${id}'`,
      `UPDATE "novel_continuity_review_runs" SET "agent_name" = 'reviewer.chapter' WHERE "id" = '${id}'`,
      `UPDATE "novel_continuity_review_runs" SET "source_revisions" = '[{"artifactType":"concept","artifactId":"${randomUUID()}","revisionNo":2}]'::jsonb WHERE "id" = '${id}'`,
      `UPDATE "novel_continuity_review_runs" SET "created_at" = clock_timestamp() WHERE "id" = '${id}'`,
    ];
    for (const sql of updates) {
      await expect(db.$executeRawUnsafe(sql)).rejects.toThrow(
        /归属、摘要、digest 与 Agent 身份不可修改/,
      );
    }
  });

  it('16. run 非法状态迁移与成功后修改被拒绝', async () => {
    const fixture = await seedCandidate();
    const runningId = await insertRun(db, fixture);
    await expect(
      db.$executeRawUnsafe(
        `UPDATE "novel_continuity_review_runs" SET "status" = 'succeeded' WHERE "id" = '${runningId}'`,
      ),
    ).rejects.toThrow(/check constraint/i);

    const succeededId = await insertRun(db, fixture, {
      status: 'succeeded',
      inputDigest: digest('3'),
    });
    await expect(
      db.$executeRawUnsafe(
        `UPDATE "novel_continuity_review_runs" SET "provider" = 'openai' WHERE "id" = '${succeededId}'`,
      ),
    ).rejects.toThrow(/已成功的 continuity review run 不可再修改/);

    await expect(
      db.$executeRawUnsafe(
        `UPDATE "novel_continuity_review_runs" SET "issue_count" = 2 WHERE "id" = '${runningId}'`,
      ),
    ).rejects.toThrow(/只允许在落库或重试开始时变化/);
  });

  it('17. run DELETE 一律拒绝', async () => {
    const fixture = await seedCandidate();
    const id = await insertRun(db, fixture);
    await expect(
      db.$executeRawUnsafe('DELETE FROM "novel_continuity_review_runs" WHERE "id" = $1::uuid', id),
    ).rejects.toThrow(/不可删除/);
  });

  it('18. issue 只能插入 succeeded 且 passed=false 的 run', async () => {
    const fixture = await seedCandidate();
    const runningId = await insertRun(db, fixture);
    await expect(insertIssue(db, fixture, runningId)).rejects.toThrow(
      /只有 succeeded 且 passed=false/,
    );

    const passedId = await insertRun(db, fixture, {
      status: 'succeeded',
      passed: true,
      inputDigest: digest('4'),
    });
    await expect(insertIssue(db, fixture, passedId)).rejects.toThrow(
      /只有 succeeded 且 passed=false/,
    );

    const failedId = await insertRun(db, fixture, {
      status: 'failed',
      inputDigest: digest('5'),
    });
    await expect(insertIssue(db, fixture, failedId)).rejects.toThrow(
      /只有 succeeded 且 passed=false/,
    );
  });

  it('19. issue ordinal 必须从 0 连续，且不能跳号', async () => {
    const fixture = await seedCandidate();

    // 跳号：同事务写 run(3) + ordinal 0 + ordinal 2 → 即时 guard 拒绝并整体回滚
    await expect(
      db.$transaction(async (tx) => {
        const runId = await insertRun(tx, fixture, {
          status: 'succeeded',
          passed: false,
          issueCount: 3,
        });
        await insertIssue(tx, fixture, runId, { ordinal: 0 });
        await insertIssue(tx, fixture, runId, { ordinal: 2 });
      }),
    ).rejects.toThrow(/ordinal 必须从 0 连续/);
    expect(await countRuns(fixture)).toBe(0);
    expect(
      await db.$queryRawUnsafe<Array<{ total: number }>>(
        'SELECT count(*)::int AS "total" FROM "novel_continuity_review_issues" WHERE "candidate_id" = $1::uuid',
        fixture.candidateId,
      ),
    ).toEqual([{ total: 0 }]);

    // 重复 ordinal：同事务 run(2) + ordinal 0 两次 → 拒绝
    await expect(
      db.$transaction(async (tx) => {
        const runId = await insertRun(tx, fixture, {
          status: 'succeeded',
          passed: false,
          issueCount: 2,
        });
        await insertIssue(tx, fixture, runId, { ordinal: 0 });
        await insertIssue(tx, fixture, runId, { ordinal: 0 });
      }),
    ).rejects.toThrow(/ordinal 必须从 0 连续/);

    // 完整连续：run(3) + 0/1/2 → 提交成功
    const { runId } = await db.$transaction(async (tx) => {
      const created = await insertRun(tx, fixture, {
        status: 'succeeded',
        passed: false,
        issueCount: 3,
      });
      for (let ordinal = 0; ordinal < 3; ordinal += 1) {
        await insertIssue(tx, fixture, created, { ordinal });
      }
      return { runId: created };
    });
    expect(await countIssues(runId)).toBe(3);
  });

  it('20. issue severity / category / 长度 / 空白被 CHECK 拒绝', async () => {
    const fixture = await seedCandidate();
    const invalid: readonly (readonly [string, IssueOverrides])[] = [
      ['severity', { severity: 'critical' }],
      ['category', { category: 'style' }],
      ['evidence 空白', { evidence: '   ' }],
      ['evidence 超长', { evidence: 'a'.repeat(301) }],
      ['explanation 超长', { explanation: 'b'.repeat(501) }],
      ['suggestion 空串', { suggestion: '' }],
    ];

    for (const [label, overrides] of invalid) {
      await expect(
        db.$transaction(async (tx) => {
          const runId = await insertRun(tx, fixture, {
            status: 'succeeded',
            passed: false,
            issueCount: 1,
          });
          await insertIssue(tx, fixture, runId, { ordinal: 0, ...overrides });
        }),
        label,
      ).rejects.toThrow(/check constraint/i);
    }
    expect(await countRuns(fixture)).toBe(0);
  });

  it('21. issue 引用数组最多 20 项，且组内不得重复', async () => {
    const fixture = await seedCandidate();
    await expect(
      db.$transaction(async (tx) => {
        const runId = await insertRun(tx, fixture, {
          status: 'succeeded',
          passed: false,
          issueCount: 1,
        });
        await insertIssue(tx, fixture, runId, {
          ordinal: 0,
          relatedChapterNos: Array.from({ length: 21 }, (_, index) => index + 1),
        });
      }),
    ).rejects.toThrow(/check constraint/i);

    const duplicateFact = randomUUID();
    const duplicates: readonly (readonly [string, IssueOverrides, RegExp])[] = [
      ['fact', { relatedFactIds: [duplicateFact, duplicateFact] }, /related_fact_ids 不得重复/],
      ['node', { relatedNodeKeys: ['a', 'a'] }, /related_node_keys 不得重复/],
      ['chapter', { relatedChapterNos: [1, 1] }, /related_chapter_nos 不得重复/],
    ];
    for (const [label, overrides, pattern] of duplicates) {
      await expect(
        db.$transaction(async (tx) => {
          const runId = await insertRun(tx, fixture, {
            status: 'succeeded',
            passed: false,
            issueCount: 1,
          });
          await insertIssue(tx, fixture, runId, { ordinal: 0, ...overrides });
        }),
        label,
      ).rejects.toThrow(pattern);
    }
    expect(await countRuns(fixture)).toBe(0);
  });

  it('22. issue UPDATE / DELETE 一律拒绝', async () => {
    const fixture = await seedCandidate();
    const { runId, issueIds } = await commitFailedConclusion(fixture, 1);
    const issueId = issueIds[0] as string;

    await expect(
      db.$executeRawUnsafe(
        `UPDATE "novel_continuity_review_issues" SET "severity" = 'high' WHERE "id" = $1::uuid`,
        issueId,
      ),
    ).rejects.toThrow(/不可修改或删除/);
    await expect(
      db.$executeRawUnsafe(
        'DELETE FROM "novel_continuity_review_issues" WHERE "id" = $1::uuid',
        issueId,
      ),
    ).rejects.toThrow(/不可修改或删除/);

    expect(await countIssues(runId)).toBe(1);
  });

  it('23. issue 的 work / chapter / candidate 必须与 run 完全一致', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();
    const { runId } = await commitFailedConclusion(fixture, 1);

    // 已满额时任何追加都先被即时 upper-bound 拒绝
    await expect(
      insertIssue(db, fixture, runId, { ordinal: 1, candidateId: other.candidateId }),
    ).rejects.toThrow(/必须小于 issue_count/);

    // 复合外键定义仍在（身份一致性由数据库兜底）
    const constraints = await db.$queryRawUnsafe<Array<{ definition: string }>>(
      `SELECT pg_get_constraintdef(oid) AS "definition"
         FROM pg_constraint
        WHERE conname = 'novel_continuity_review_issues_run_fkey'`,
    );
    expect(constraints[0]?.definition).toMatch(
      /FOREIGN KEY \(run_id, candidate_id, chapter_id, work_id\)/i,
    );
  });

  it('24. issue_count=1，同事务写 1 条问题提交成功', async () => {
    const fixture = await seedCandidate();
    const { runId } = await commitFailedConclusion(fixture, 1);
    expect(await countIssues(runId)).toBe(1);
    expect((await readRun(runId)).issueCount).toBe(1);
  });

  it('25. issue_count=1，第二条被即时 upper-bound 拒绝，实际仍 1 行', async () => {
    const fixture = await seedCandidate();
    const { runId } = await commitFailedConclusion(fixture, 1);

    await expect(insertIssue(db, fixture, runId, { ordinal: 1 })).rejects.toThrow(
      /必须小于 issue_count（1）/,
    );
    expect(await countIssues(runId)).toBe(1);
  });

  it('26. issue_count=2 只写 1 条，提交失败并整体回滚', async () => {
    const fixture = await seedCandidate();

    await expect(
      db.$transaction(async (tx) => {
        const runId = await insertRun(tx, fixture, {
          status: 'succeeded',
          passed: false,
          issueCount: 2,
        });
        await insertIssue(tx, fixture, runId, { ordinal: 0 });
      }),
    ).rejects.toThrow(/RestrictViolation/);

    expect(await countRuns(fixture)).toBe(0);
    const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
      'SELECT count(*)::int AS "total" FROM "novel_continuity_review_issues" WHERE "candidate_id" = $1::uuid',
      fixture.candidateId,
    );
    expect(rows).toEqual([{ total: 0 }]);
  });

  it('27. issue_count=2，同事务写 2 条问题提交成功', async () => {
    const fixture = await seedCandidate();
    const { runId } = await commitFailedConclusion(fixture, 2);
    expect(await countIssues(runId)).toBe(2);
    expect((await readRun(runId)).issueCount).toBe(2);
  });

  it('28. passed=true / running / failed 不受 exact-count 分支影响', async () => {
    const fixture = await seedCandidate();
    const passedId = await insertRun(db, fixture, { status: 'succeeded', passed: true });
    const runningId = await insertRun(db, fixture, { inputDigest: digest('6') });
    const failedId = await insertRun(db, fixture, {
      status: 'failed',
      inputDigest: digest('7'),
    });

    expect(await countIssues(passedId)).toBe(0);
    expect(await countIssues(runningId)).toBe(0);
    expect(await countIssues(failedId)).toBe(0);
    expect((await readRun(passedId)).issueCount).toBe(0);
  });
});
