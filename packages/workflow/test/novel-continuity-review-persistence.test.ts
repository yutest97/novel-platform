/**
 * C1-D-D-A：Continuity 审阅持久化表结构与约束（真实 PostgreSQL）。
 *
 * 只验证 migration 的数据库边界：复合外键 / CHECK / INSERT guard /
 * 受控更新 / append-only / 幂等唯一键。不引入持久化服务或 Provider 接线。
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

const chains: C1WorkChain[] = [];
const fixtures: Fixture[] = [];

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
  fixtures.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

/** 建 Work + Story Bible + 章节 + 合同 + 候选。 */
async function seedCandidate(options: { readonly authorId?: string } = {}): Promise<Fixture> {
  const prefixChain = await seedC1Work(db, options.authorId ?? authorId);
  chains.push(prefixChain);
  const chapter = await seedC1Chapter(db, prefixChain);
  const { taskId } = await createC1DraftTask(db, {
    authorId: options.authorId ?? authorId,
    workId: prefixChain.workId,
    chapterId: chapter.chapterId,
  });
  const contract = await db.chapterContract.create({
    data: {
      workId: prefixChain.workId,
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
      workId: prefixChain.workId,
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
  const fixture = {
    chain: prefixChain,
    chapterId: chapter.chapterId,
    chapterNo: chapter.chapterNo,
    candidateId: candidate.id,
  };
  fixtures.push(fixture);
  return fixture;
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
async function insertRun(fixture: Fixture, overrides: RunOverrides = {}): Promise<string> {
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
  await db.$executeRawUnsafe(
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
  fixture: Fixture,
  runId: string,
  overrides: IssueOverrides = {},
): Promise<string> {
  const id = randomUUID();
  await db.$executeRawUnsafe(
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

describe('novel_continuity_review_runs / issues（C1-D-D-A）', () => {
  it('1. succeeded + passed=true 可写入，字段原样保存', async () => {
    const fixture = await seedCandidate();
    const id = await insertRun(fixture, {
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

  it('2. succeeded + passed=false 可写 1..20 条问题，ordinal 从 0 连续', async () => {
    const fixture = await seedCandidate();
    const runId = await insertRun(fixture, {
      status: 'succeeded',
      passed: false,
      issueCount: 2,
    });
    await insertIssue(fixture, runId, { ordinal: 0, severity: 'high', category: 'realm' });
    await insertIssue(fixture, runId, {
      ordinal: 1,
      severity: 'low',
      category: 'foreshadow',
      relatedFactIds: [randomUUID()],
      relatedNodeKeys: ['characters:沈砚'],
      relatedChapterNos: [fixture.chapterNo],
    });

    const rows = await db.$queryRawUnsafe<Array<{ ordinal: number }>>(
      'SELECT "ordinal" FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid ORDER BY "ordinal"',
      runId,
    );
    expect(rows.map((row) => row.ordinal)).toEqual([0, 1]);
  });

  it('3. running 合法；failed 必须带 error_code 与 finished_at', async () => {
    const fixture = await seedCandidate();
    const runningId = await insertRun(fixture);
    expect((await readRun(runningId)).status).toBe('running');

    const failedId = await insertRun(fixture, { status: 'failed', inputDigest: digest('e') });
    expect(await readRun(failedId)).toMatchObject({
      status: 'failed',
      passed: null,
      issueCount: 0,
      errorCode: 'PROVIDER_ERROR',
    });
  });

  it('4. running 带 passed / failed 缺 error_code / succeeded 缺 finished_at 被 CHECK 拒绝', async () => {
    const fixture = await seedCandidate();
    await expect(insertRun(fixture, { status: 'running', passed: true })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(
      insertRun(fixture, { status: 'failed', errorCode: null, inputDigest: digest('f') }),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      insertRun(fixture, { status: 'succeeded', finishedAt: null, inputDigest: digest('g') }),
    ).rejects.toThrow(/check constraint/i);
  });

  it('5. passed=true 配 issue_count>0 被拒绝', async () => {
    const fixture = await seedCandidate();
    await expect(
      insertRun(fixture, { status: 'succeeded', passed: true, issueCount: 1 }),
    ).rejects.toThrow(/check constraint/i);
  });

  it('6. passed=false 配 issue_count=0 被拒绝', async () => {
    const fixture = await seedCandidate();
    await expect(
      insertRun(fixture, { status: 'succeeded', passed: false, issueCount: 0 }),
    ).rejects.toThrow(/check constraint/i);
  });

  it('7. issue_count 超出 0..20 被拒绝', async () => {
    const fixture = await seedCandidate();
    await expect(
      insertRun(fixture, { status: 'succeeded', passed: false, issueCount: 21 }),
    ).rejects.toThrow(/check constraint/i);
  });

  it('8. digest 必须是 64 位小写 hex', async () => {
    const fixture = await seedCandidate();
    await expect(insertRun(fixture, { sourceRevisionsDigest: 'A'.repeat(64) })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(insertRun(fixture, { inputDigest: 'short' })).rejects.toThrow(/check constraint/i);
  });

  it('9. Agent 身份必须是 novel.continuity@1.0.0', async () => {
    const fixture = await seedCandidate();
    await expect(insertRun(fixture, { agentName: 'reviewer.chapter' })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(insertRun(fixture, { agentVersion: '2.0.0' })).rejects.toThrow(
      /check constraint/i,
    );
  });

  it('10. 同 candidate + 同 input_digest 幂等冲突', async () => {
    const fixture = await seedCandidate();
    const first = digest('1');
    await insertRun(fixture, { inputDigest: first });
    await expect(insertRun(fixture, { inputDigest: first })).rejects.toThrow(/unique constraint/i);
    const second = await insertRun(fixture, { inputDigest: digest('2') });
    expect((await readRun(second)).candidateId).toBe(fixture.candidateId);
  });

  it('11. Candidate 与 Chapter / Work 不一致被复合外键拒绝', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();
    await expect(insertRun(fixture, { candidateId: other.candidateId })).rejects.toThrow(
      /foreign key constraint/i,
    );
    await expect(
      insertRun(fixture, {
        workId: other.chain.workId,
        storyBibleId: other.chain.storyBibleId,
      }),
    ).rejects.toThrow(/foreign key constraint/i);
  });

  it('12. Story Bible / 版本跨 Work 或版本不存在被复合外键拒绝', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();
    await expect(insertRun(fixture, { storyBibleId: other.chain.storyBibleId })).rejects.toThrow(
      /Story Bible 必须与 Work \/ author 同源/,
    );
    await expect(insertRun(fixture, { storyBibleVersionNo: 999 })).rejects.toThrow(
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
    await insertRun(fixture);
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
      await expect(insertRun(fixture, { sourceRevisions: revisions }), label).rejects.toThrow(
        /source_revisions|source_revisions\./,
      );
    }
  });

  it('15. run 归属 / 摘要 / digest / Agent 身份 / created_at 不可变', async () => {
    const fixture = await seedCandidate();
    const id = await insertRun(fixture);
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
    const runningId = await insertRun(fixture);
    await expect(
      db.$executeRawUnsafe(
        `UPDATE "novel_continuity_review_runs" SET "status" = 'succeeded' WHERE "id" = '${runningId}'`,
      ),
    ).rejects.toThrow(/check constraint/i);

    const succeededId = await insertRun(fixture, {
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
    const id = await insertRun(fixture);
    await expect(
      db.$executeRawUnsafe('DELETE FROM "novel_continuity_review_runs" WHERE "id" = $1::uuid', id),
    ).rejects.toThrow(/不可删除/);
  });

  it('18. issue 只能插入 succeeded 且 passed=false 的 run', async () => {
    const fixture = await seedCandidate();
    const runningId = await insertRun(fixture);
    await expect(insertIssue(fixture, runningId)).rejects.toThrow(/只有 succeeded 且 passed=false/);

    const passedId = await insertRun(fixture, {
      status: 'succeeded',
      passed: true,
      inputDigest: digest('4'),
    });
    await expect(insertIssue(fixture, passedId)).rejects.toThrow(/只有 succeeded 且 passed=false/);

    const failedId = await insertRun(fixture, {
      status: 'failed',
      inputDigest: digest('5'),
    });
    await expect(insertIssue(fixture, failedId)).rejects.toThrow(/只有 succeeded 且 passed=false/);
  });

  it('19. issue ordinal 必须从 0 连续，重复或跳号被拒绝', async () => {
    const fixture = await seedCandidate();
    const runId = await insertRun(fixture, {
      status: 'succeeded',
      passed: false,
      issueCount: 2,
    });
    await expect(insertIssue(fixture, runId, { ordinal: 1 })).rejects.toThrow(
      /ordinal 必须从 0 连续/,
    );
    await insertIssue(fixture, runId, { ordinal: 0 });
    await expect(insertIssue(fixture, runId, { ordinal: 0 })).rejects.toThrow(
      /ordinal 必须从 0 连续/,
    );
    await expect(insertIssue(fixture, runId, { ordinal: 2 })).rejects.toThrow(
      /ordinal 必须从 0 连续/,
    );
    await insertIssue(fixture, runId, { ordinal: 1 });
  });

  it('20. issue severity / category / 长度 / 空白被 CHECK 拒绝', async () => {
    const fixture = await seedCandidate();
    const runId = await insertRun(fixture, {
      status: 'succeeded',
      passed: false,
      issueCount: 2,
    });
    await expect(insertIssue(fixture, runId, { severity: 'critical' })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(insertIssue(fixture, runId, { category: 'style' })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(insertIssue(fixture, runId, { evidence: '   ' })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(insertIssue(fixture, runId, { evidence: 'a'.repeat(301) })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(insertIssue(fixture, runId, { explanation: 'b'.repeat(501) })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(insertIssue(fixture, runId, { suggestion: '' })).rejects.toThrow(
      /check constraint/i,
    );
  });

  it('21. issue 引用数组最多 20 项，且组内不得重复', async () => {
    const fixture = await seedCandidate();
    const runId = await insertRun(fixture, {
      status: 'succeeded',
      passed: false,
      issueCount: 2,
    });
    const tooMany = Array.from({ length: 21 }, (_, index) => index + 1);
    await expect(insertIssue(fixture, runId, { relatedChapterNos: tooMany })).rejects.toThrow(
      /check constraint/i,
    );

    const duplicateFact = randomUUID();
    await expect(
      insertIssue(fixture, runId, { relatedFactIds: [duplicateFact, duplicateFact] }),
    ).rejects.toThrow(/related_fact_ids 不得重复/);
    await expect(insertIssue(fixture, runId, { relatedNodeKeys: ['a', 'a'] })).rejects.toThrow(
      /related_node_keys 不得重复/,
    );
    await expect(insertIssue(fixture, runId, { relatedChapterNos: [1, 1] })).rejects.toThrow(
      /related_chapter_nos 不得重复/,
    );
  });

  it('22. issue UPDATE / DELETE 一律拒绝', async () => {
    const fixture = await seedCandidate();
    const runId = await insertRun(fixture, {
      status: 'succeeded',
      passed: false,
      issueCount: 1,
    });
    const issueId = await insertIssue(fixture, runId, { ordinal: 0 });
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
  });

  it('23. issue 的 work / chapter / candidate 必须与 run 完全一致', async () => {
    const fixture = await seedCandidate();
    const other = await seedCandidate();
    const runId = await insertRun(fixture, {
      status: 'succeeded',
      passed: false,
      issueCount: 1,
    });
    await expect(insertIssue(fixture, runId, { candidateId: other.candidateId })).rejects.toThrow(
      /foreign key constraint/i,
    );
    await expect(insertIssue(fixture, runId, { chapterId: other.chapterId })).rejects.toThrow(
      /foreign key constraint/i,
    );
    await expect(insertIssue(fixture, runId, { workId: other.chain.workId })).rejects.toThrow(
      /foreign key constraint/i,
    );
  });
});
