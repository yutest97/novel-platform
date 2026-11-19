/**
 * C1-D-D-C-B：Continuity review run 生命周期纯服务（真实 PostgreSQL）。
 *
 * 覆盖 claim / renew / fail / expired takeover / read，显式 fence、数据库时钟
 * 租约、并发串行化、零副作用与安全 DTO。
 */

import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  CONTINUITY_REVIEW_LEASE_MS,
  claimNovelContinuityReviewRetry,
  failNovelContinuityReviewAttempt,
  readNovelContinuityReviewLifecycle,
  renewNovelContinuityReviewLease,
  takeoverExpiredNovelContinuityReviewAttempt,
} from '../src/index.js';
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

function digest(seed: string): string {
  return seed.repeat(64).slice(0, 64);
}

function iso(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

async function seedCandidate(options: { readonly authorId?: string } = {}): Promise<Fixture> {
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
  return { chain, chapterId: chapter.chapterId, candidateId: candidate.id };
}

interface InsertRunOptions {
  readonly status?: 'running' | 'failed' | 'succeeded';
  readonly attemptNo?: number;
  readonly attemptToken?: string;
  readonly lockedBy?: string | null;
  readonly startedSecondsAgo?: number;
  readonly heartbeatSecondsAgo?: number | null;
  readonly leaseSecondsFromNow?: number | null;
  readonly errorCode?: string;
  readonly inputDigest?: string;
}

async function insertRun(fixture: Fixture, options: InsertRunOptions = {}): Promise<string> {
  const status = options.status ?? 'failed';
  const attemptNo = options.attemptNo ?? 1;
  const attemptToken = options.attemptToken ?? randomUUID();
  const lockedBy =
    options.lockedBy === undefined
      ? status === 'running'
        ? 'worker-seed'
        : null
      : options.lockedBy;
  const heartbeatSecondsAgo =
    options.heartbeatSecondsAgo === undefined
      ? status === 'running'
        ? 10
        : null
      : options.heartbeatSecondsAgo;
  const leaseSecondsFromNow =
    options.leaseSecondsFromNow === undefined
      ? status === 'running'
        ? 300
        : null
      : options.leaseSecondsFromNow;
  const passed = status === 'succeeded' ? true : null;
  const finishedExpr = status === 'running' ? 'NULL' : 'clock_timestamp()';
  const errorCode = status === 'failed' ? (options.errorCode ?? 'PROVIDER_ERROR') : null;

  const id = randomUUID();
  await db.$executeRawUnsafe(
    `INSERT INTO "novel_continuity_review_runs"
       ("id", "work_id", "chapter_id", "candidate_id", "story_bible_id",
        "story_bible_version_no", "source_revisions", "source_revisions_digest",
        "input_digest", "agent_name", "agent_version", "provider", "model",
        "status", "passed", "issue_count", "memory_truncated", "error_code",
        "created_at", "started_at", "finished_at",
        "attempt_no", "attempt_token", "locked_by", "lease_until", "heartbeat_at")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 1,
             $6::jsonb, $7, $8, 'novel.continuity', '1.0.0', 'mock', 'mock-model',
             $9, $10, 0, false, $11,
             clock_timestamp(),
             clock_timestamp() - ($12::int * interval '1 second'), ${finishedExpr},
             $13, $14::uuid, $15,
             CASE WHEN $16::int IS NULL THEN NULL
                  ELSE clock_timestamp() + ($16::int * interval '1 second') END,
             CASE WHEN $17::int IS NULL THEN NULL
                  ELSE clock_timestamp() - ($17::int * interval '1 second') END)`,
    id,
    fixture.chain.workId,
    fixture.chapterId,
    fixture.candidateId,
    fixture.chain.storyBibleId,
    JSON.stringify([{ artifactType: 'concept', artifactId: randomUUID(), revisionNo: 1 }]),
    digest('a'),
    options.inputDigest ?? digest('b'),
    status,
    passed,
    errorCode,
    options.startedSecondsAgo ?? 60,
    attemptNo,
    attemptToken,
    lockedBy,
    leaseSecondsFromNow,
    heartbeatSecondsAgo,
  );
  return id;
}

interface RunRow {
  readonly status: string;
  readonly attemptNo: number;
  readonly attemptToken: string;
  readonly lockedBy: string | null;
  readonly leaseUntil: string | null;
  readonly heartbeatAt: string | null;
  readonly errorCode: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

async function readRun(runId: string): Promise<RunRow> {
  const rows = await db.$queryRawUnsafe<RunRow[]>(
    `SELECT "status", "attempt_no" AS "attemptNo", "attempt_token" AS "attemptToken",
            "locked_by" AS "lockedBy",
            ${iso('"lease_until"')} AS "leaseUntil",
            ${iso('"heartbeat_at"')} AS "heartbeatAt",
            "error_code" AS "errorCode",
            ${iso('"started_at"')} AS "startedAt",
            ${iso('"finished_at"')} AS "finishedAt"
       FROM "novel_continuity_review_runs" WHERE "id" = $1::uuid`,
    runId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('run 不存在');
  }
  return { ...row, attemptToken: row.attemptToken.toLowerCase() };
}

async function countSideEffects(fixture: Fixture): Promise<unknown> {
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
  const [audits, contexts, logs] = await Promise.all([
    db.auditLog.count({ where: { actorId: authorId } }),
    db.taskContext.count(),
    db.llmCallLog.count(),
  ]);
  return {
    bibles,
    versions,
    nodes,
    chapters,
    candidates,
    tasks,
    contracts,
    audits,
    contexts,
    logs,
  };
}

function claimInput(runId: string, attemptNo: number, token: string) {
  return {
    authorId,
    runId,
    workerId: 'worker-claim',
    expectedAttemptNo: attemptNo,
    expectedAttemptToken: token,
  };
}

describe('Continuity review lifecycle（C1-D-D-C-B）', () => {
  it('1. claim failed：attempt +1、token 轮换、锁字段合法、返回 UTC ISO', async () => {
    const fixture = await seedCandidate();
    const oldToken = randomUUID();
    const runId = await insertRun(fixture, { status: 'failed', attemptToken: oldToken });

    const handle = await claimNovelContinuityReviewRetry(db, claimInput(runId, 1, oldToken));

    expect(handle).toMatchObject({
      runId,
      workId: fixture.chain.workId,
      status: 'running',
      attemptNo: 2,
      lockedBy: 'worker-claim',
    });
    expect(handle.attemptToken).not.toBe(oldToken);
    expect(handle.attemptToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(handle.leaseUntil).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const row = await readRun(runId);
    expect(row).toMatchObject({
      status: 'running',
      attemptNo: 2,
      lockedBy: 'worker-claim',
      errorCode: null,
      finishedAt: null,
    });
    expect(row.attemptToken).toBe(handle.attemptToken);
    expect(row.leaseUntil).toBe(handle.leaseUntil);
    expect(row.heartbeatAt).toBe(handle.heartbeatAt);
  });

  it('2. 旧 attempt 再 claim → NOVEL_RUN_LEASE_LOST 且新状态不变', async () => {
    const fixture = await seedCandidate();
    const oldToken = randomUUID();
    const runId = await insertRun(fixture, { status: 'failed', attemptToken: oldToken });

    // 同一 failed 行、正确 attemptNo、错误 token：必须被 token fence 拒绝。
    await expect(
      claimNovelContinuityReviewRetry(db, claimInput(runId, 1, randomUUID())),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    expect(await readRun(runId)).toMatchObject({
      status: 'failed',
      attemptNo: 1,
      attemptToken: oldToken,
    });

    const handle = await claimNovelContinuityReviewRetry(db, claimInput(runId, 1, oldToken));
    const before = await readRun(runId);

    await expect(
      claimNovelContinuityReviewRetry(db, claimInput(runId, 1, oldToken)),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });

    const after = await readRun(runId);
    expect(after).toEqual(before);
    expect(after.attemptToken).toBe(handle.attemptToken);
  });

  it('3. 并发 claim 同一条 failed run：一个成功、一个 LEASE_LOST、attempt 只 +1', async () => {
    const fixture = await seedCandidate();
    const oldToken = randomUUID();
    const runId = await insertRun(fixture, { status: 'failed', attemptToken: oldToken });

    const results = await Promise.allSettled([
      claimNovelContinuityReviewRetry(db, claimInput(runId, 1, oldToken)),
      claimNovelContinuityReviewRetry(db, claimInput(runId, 1, oldToken)),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 'NOVEL_RUN_LEASE_LOST',
    });

    const row = await readRun(runId);
    expect(row).toMatchObject({ status: 'running', attemptNo: 2 });
  });

  it('4. running / succeeded / 不存在 run 不可 claim', async () => {
    const fixture = await seedCandidate();
    const runningToken = randomUUID();
    const runningId = await insertRun(fixture, {
      status: 'running',
      attemptToken: runningToken,
    });
    await expect(
      claimNovelContinuityReviewRetry(db, claimInput(runningId, 1, runningToken)),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });

    const succeededToken = randomUUID();
    const succeededId = await insertRun(fixture, {
      status: 'succeeded',
      attemptToken: succeededToken,
      inputDigest: digest('c'),
    });
    await expect(
      claimNovelContinuityReviewRetry(db, claimInput(succeededId, 1, succeededToken)),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });

    await expect(
      claimNovelContinuityReviewRetry(db, claimInput(randomUUID(), 1, randomUUID())),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
  });

  it('5. 跨作者 run 不可读取、claim、renew、fail 或 takeover', async () => {
    const fixture = await seedCandidate({ authorId: otherAuthorId });
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'failed',
      attemptToken: token,
      inputDigest: digest('d'),
    });

    await expect(readNovelContinuityReviewLifecycle(db, { authorId, runId })).rejects.toMatchObject(
      { code: 'NOVEL_RUN_LEASE_LOST' },
    );
    await expect(
      claimNovelContinuityReviewRetry(db, claimInput(runId, 1, token)),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    await expect(
      renewNovelContinuityReviewLease(db, {
        ...claimInput(runId, 1, token),
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    await expect(
      failNovelContinuityReviewAttempt(db, {
        ...claimInput(runId, 1, token),
        errorCode: 'PROVIDER_ERROR',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    await expect(
      takeoverExpiredNovelContinuityReviewAttempt(db, {
        authorId,
        runId,
        workerId: 'worker-claim',
        expectedWorkerId: 'worker-claim',
        expectedAttemptNo: 1,
        expectedAttemptToken: token,
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });

    const row = await readRun(runId);
    expect(row).toMatchObject({ status: 'failed', attemptNo: 1, attemptToken: token });
  });

  it('6. renew 成功延长 lease / heartbeat，返回值来自数据库时钟', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: token,
      lockedBy: 'worker-renew',
      leaseSecondsFromNow: 300,
      heartbeatSecondsAgo: 30,
    });
    const before = await readRun(runId);

    const record = await renewNovelContinuityReviewLease(db, {
      authorId,
      runId,
      workerId: 'worker-renew',
      expectedAttemptNo: 1,
      expectedAttemptToken: token,
      leaseMs: CONTINUITY_REVIEW_LEASE_MS,
    });

    expect(record.attemptNo).toBe(1);
    expect(record.attemptToken).toBe(token);
    expect(record.leaseUntil > (before.leaseUntil as string)).toBe(true);
    expect(record.heartbeatAt > (before.heartbeatAt as string)).toBe(true);
    const after = await readRun(runId);
    expect(after.leaseUntil).toBe(record.leaseUntil);
    expect(after.heartbeatAt).toBe(record.heartbeatAt);
  });

  it('7. renew 的 token / worker / attempt 任一不符都 LEASE_LOST 且零写入', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: token,
      lockedBy: 'worker-renew',
    });
    const before = await readRun(runId);

    const wrongFences = [
      { workerId: 'worker-other', expectedAttemptNo: 1, expectedAttemptToken: token },
      { workerId: 'worker-renew', expectedAttemptNo: 2, expectedAttemptToken: token },
      { workerId: 'worker-renew', expectedAttemptNo: 1, expectedAttemptToken: randomUUID() },
    ];
    for (const fence of wrongFences) {
      await expect(
        renewNovelContinuityReviewLease(db, { authorId, runId, ...fence }),
      ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    }
    expect(await readRun(runId)).toEqual(before);
  });

  it('8. renew 已过期 lease 被拒绝且零写入', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: token,
      lockedBy: 'worker-expired',
      startedSecondsAgo: 600,
      heartbeatSecondsAgo: 300,
      leaseSecondsFromNow: -60,
    });
    const before = await readRun(runId);

    await expect(
      renewNovelContinuityReviewLease(db, {
        authorId,
        runId,
        workerId: 'worker-expired',
        expectedAttemptNo: 1,
        expectedAttemptToken: token,
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    expect(await readRun(runId)).toEqual(before);
  });

  it('9. renew 不会缩短 lease 或 heartbeat', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: token,
      lockedBy: 'worker-renew',
      leaseSecondsFromNow: 600,
      heartbeatSecondsAgo: 10,
    });
    const before = await readRun(runId);

    const record = await renewNovelContinuityReviewLease(db, {
      authorId,
      runId,
      workerId: 'worker-renew',
      expectedAttemptNo: 1,
      expectedAttemptToken: token,
      leaseMs: 1_000,
    });

    expect(record.leaseUntil >= (before.leaseUntil as string)).toBe(true);
    expect(record.heartbeatAt >= (before.heartbeatAt as string)).toBe(true);
  });

  it('10. fail 成功：清锁、保持 attempt 身份、写固定 errorCode', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: token,
      attemptNo: 1,
      lockedBy: 'worker-fail',
    });

    const result = await failNovelContinuityReviewAttempt(db, {
      authorId,
      runId,
      workerId: 'worker-fail',
      expectedAttemptNo: 1,
      expectedAttemptToken: token,
      errorCode: 'AGENT_OUTPUT_INVALID',
    });

    expect(result).toMatchObject({
      runId,
      status: 'failed',
      attemptNo: 1,
      attemptToken: token,
      errorCode: 'AGENT_OUTPUT_INVALID',
    });
    expect(result.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const row = await readRun(runId);
    expect(row).toMatchObject({
      status: 'failed',
      attemptNo: 1,
      attemptToken: token,
      lockedBy: null,
      leaseUntil: null,
      heartbeatAt: null,
      errorCode: 'AGENT_OUTPUT_INVALID',
    });
  });

  it('11. fail 旧 token 被拒，不覆盖重试后的新 attempt', async () => {
    const fixture = await seedCandidate();
    const oldToken = randomUUID();
    const runId = await insertRun(fixture, { status: 'failed', attemptToken: oldToken });
    const handle = await claimNovelContinuityReviewRetry(db, claimInput(runId, 1, oldToken));
    const before = await readRun(runId);

    await expect(
      failNovelContinuityReviewAttempt(db, {
        authorId,
        runId,
        workerId: 'worker-claim',
        expectedAttemptNo: 1,
        expectedAttemptToken: oldToken,
        errorCode: 'PROVIDER_ERROR',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });

    const after = await readRun(runId);
    expect(after).toEqual(before);
    expect(after.attemptNo).toBe(2);
    expect(after.attemptToken).toBe(handle.attemptToken);
  });

  it('12. 非法 errorCode / 原始错误文本被拒且零写入', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: token,
      lockedBy: 'worker-fail',
    });
    const before = await readRun(runId);

    const invalidCodes = [
      'provider blew up at https://secret.example/key',
      'PROVIDER_ERROR\nstacktrace',
      'lower_case',
      '',
    ];
    for (const errorCode of invalidCodes) {
      await expect(
        failNovelContinuityReviewAttempt(db, {
          authorId,
          runId,
          workerId: 'worker-fail',
          expectedAttemptNo: 1,
          expectedAttemptToken: token,
          errorCode,
        }),
      ).rejects.toMatchObject({ code: 'TASK_INPUT_INVALID' });
    }
    expect(await readRun(runId)).toEqual(before);
  });

  it('13. 未过期的 running attempt 不可 takeover', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: token,
      lockedBy: 'worker-old',
      leaseSecondsFromNow: 300,
    });
    const before = await readRun(runId);

    await expect(
      takeoverExpiredNovelContinuityReviewAttempt(db, {
        authorId,
        runId,
        workerId: 'worker-new',
        expectedWorkerId: 'worker-old',
        expectedAttemptNo: 1,
        expectedAttemptToken: token,
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    expect(await readRun(runId)).toEqual(before);
  });

  it('14. 过期 takeover 成功：attempt +1、新 token、新 worker、旧锁清空', async () => {
    const fixture = await seedCandidate();
    const oldToken = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: oldToken,
      lockedBy: 'worker-old',
      startedSecondsAgo: 900,
      heartbeatSecondsAgo: 600,
      leaseSecondsFromNow: -120,
    });

    const handle = await takeoverExpiredNovelContinuityReviewAttempt(db, {
      authorId,
      runId,
      workerId: 'worker-new',
      expectedWorkerId: 'worker-old',
      expectedAttemptNo: 1,
      expectedAttemptToken: oldToken,
    });

    expect(handle).toMatchObject({
      runId,
      status: 'running',
      attemptNo: 2,
      lockedBy: 'worker-new',
    });
    expect(handle.attemptToken).not.toBe(oldToken);
    const row = await readRun(runId);
    expect(row).toMatchObject({
      status: 'running',
      attemptNo: 2,
      attemptToken: handle.attemptToken,
      lockedBy: 'worker-new',
      errorCode: null,
      finishedAt: null,
    });
    expect(row.leaseUntil).toBe(handle.leaseUntil);
  });

  it('15. 并发 takeover 同一过期 attempt 只一个成功，attempt 精确 +1', async () => {
    const fixture = await seedCandidate();
    const oldToken = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: oldToken,
      lockedBy: 'worker-old',
      startedSecondsAgo: 900,
      heartbeatSecondsAgo: 600,
      leaseSecondsFromNow: -120,
    });

    const results = await Promise.allSettled([
      takeoverExpiredNovelContinuityReviewAttempt(db, {
        authorId,
        runId,
        workerId: 'worker-a',
        expectedWorkerId: 'worker-old',
        expectedAttemptNo: 1,
        expectedAttemptToken: oldToken,
      }),
      takeoverExpiredNovelContinuityReviewAttempt(db, {
        authorId,
        runId,
        workerId: 'worker-b',
        expectedWorkerId: 'worker-old',
        expectedAttemptNo: 1,
        expectedAttemptToken: oldToken,
      }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 'NOVEL_RUN_LEASE_LOST',
    });

    const row = await readRun(runId);
    expect(row).toMatchObject({ status: 'running', attemptNo: 2 });
  });

  it('16. takeover 后旧 worker 的 renew / fail / takeover 均 LEASE_LOST', async () => {
    const fixture = await seedCandidate();
    const oldToken = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: oldToken,
      lockedBy: 'worker-old',
      startedSecondsAgo: 900,
      heartbeatSecondsAgo: 600,
      leaseSecondsFromNow: -120,
    });
    await takeoverExpiredNovelContinuityReviewAttempt(db, {
      authorId,
      runId,
      workerId: 'worker-new',
      expectedWorkerId: 'worker-old',
      expectedAttemptNo: 1,
      expectedAttemptToken: oldToken,
    });
    const before = await readRun(runId);

    await expect(
      renewNovelContinuityReviewLease(db, {
        authorId,
        runId,
        workerId: 'worker-old',
        expectedAttemptNo: 1,
        expectedAttemptToken: oldToken,
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    await expect(
      failNovelContinuityReviewAttempt(db, {
        authorId,
        runId,
        workerId: 'worker-old',
        expectedAttemptNo: 1,
        expectedAttemptToken: oldToken,
        errorCode: 'PROVIDER_ERROR',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    await expect(
      takeoverExpiredNovelContinuityReviewAttempt(db, {
        authorId,
        runId,
        workerId: 'worker-old',
        expectedWorkerId: 'worker-old',
        expectedAttemptNo: 1,
        expectedAttemptToken: oldToken,
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });

    expect(await readRun(runId)).toEqual(before);
  });

  it('17. succeeded run 不可 takeover', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'succeeded',
      attemptToken: token,
      inputDigest: digest('e'),
    });

    await expect(
      takeoverExpiredNovelContinuityReviewAttempt(db, {
        authorId,
        runId,
        workerId: 'worker-new',
        expectedWorkerId: 'worker-seed',
        expectedAttemptNo: 1,
        expectedAttemptToken: token,
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });
    expect((await readRun(runId)).status).toBe('succeeded');
  });

  it('18. reader 白名单：无正文 / digest / source JSON / prompt，时间字段为 UTC ISO', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: token,
      lockedBy: 'worker-read',
    });

    const record = await readNovelContinuityReviewLifecycle(db, { authorId, runId });
    expect(record).toMatchObject({
      runId,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      status: 'running',
      attemptNo: 1,
      attemptToken: token,
      lockedBy: 'worker-read',
    });
    for (const value of [
      record.createdAt,
      record.startedAt,
      record.leaseUntil,
      record.heartbeatAt,
    ]) {
      expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    expect(record.finishedAt).toBeNull();
    expect(record.errorCode).toBeNull();

    const serialized = JSON.stringify(record);
    for (const forbidden of [
      C1_LONG_TEXT,
      '候选正文',
      'sourceRevisions',
      'inputDigest',
      'source_revisions',
      'digest',
      'prompt',
      'evidence',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(Object.keys(record).sort()).toEqual(
      [
        'attemptNo',
        'attemptToken',
        'candidateId',
        'chapterId',
        'createdAt',
        'errorCode',
        'finishedAt',
        'heartbeatAt',
        'leaseUntil',
        'lockedBy',
        'runId',
        'startedAt',
        'status',
        'workId',
      ].sort(),
    );
  });

  it('19. claim / renew / fail / takeover 不产生业务表副作用', async () => {
    const fixture = await seedCandidate();
    const before = await countSideEffects(fixture);
    const token1 = randomUUID();
    const runId = await insertRun(fixture, { status: 'failed', attemptToken: token1 });

    const claimed = await claimNovelContinuityReviewRetry(db, claimInput(runId, 1, token1));
    await renewNovelContinuityReviewLease(db, {
      authorId,
      runId,
      workerId: claimed.lockedBy,
      expectedAttemptNo: claimed.attemptNo,
      expectedAttemptToken: claimed.attemptToken,
    });
    await failNovelContinuityReviewAttempt(db, {
      authorId,
      runId,
      workerId: claimed.lockedBy,
      expectedAttemptNo: claimed.attemptNo,
      expectedAttemptToken: claimed.attemptToken,
      errorCode: 'WORKFLOW_STEP_FAILED',
    });
    const retried = await claimNovelContinuityReviewRetry(db, {
      authorId,
      runId,
      workerId: 'worker-again',
      expectedAttemptNo: claimed.attemptNo,
      expectedAttemptToken: claimed.attemptToken,
    });
    // 把当前 attempt 的 lease 拨到过去（仅测试 fixture 用），验证 takeover 也不产生副作用。
    await tamperWithDisabledTriggers(db, ['novel_continuity_review_runs'], async (tx) => {
      await tx.$executeRawUnsafe(
        `UPDATE "novel_continuity_review_runs"
            SET "started_at" = clock_timestamp() - interval '1 hour',
                "heartbeat_at" = clock_timestamp() - interval '30 minutes',
                "lease_until" = clock_timestamp() - interval '10 minutes'
          WHERE "id" = $1::uuid`,
        runId,
      );
    });
    await takeoverExpiredNovelContinuityReviewAttempt(db, {
      authorId,
      runId,
      workerId: 'worker-takeover',
      expectedWorkerId: 'worker-again',
      expectedAttemptNo: retried.attemptNo,
      expectedAttemptToken: retried.attemptToken,
    });

    expect(await countSideEffects(fixture)).toEqual(before);
  });

  it('20. 非法输入统一 TASK_INPUT_INVALID', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, { status: 'failed', attemptToken: token });

    const invalidCalls = [
      () => claimNovelContinuityReviewRetry(db, { ...claimInput('not-a-uuid', 1, token) }),
      () => claimNovelContinuityReviewRetry(db, { ...claimInput(runId, 0, token) }),
      () =>
        claimNovelContinuityReviewRetry(db, {
          ...claimInput(runId, 1, token),
          workerId: '   ',
        }),
      () =>
        claimNovelContinuityReviewRetry(db, {
          ...claimInput(runId, 1, token),
          leaseMs: 0,
        }),
      () =>
        claimNovelContinuityReviewRetry(db, {
          ...claimInput(runId, 1, token),
          leaseMs: 24 * 60 * 60 * 1000 + 1,
        }),
    ];
    for (const call of invalidCalls) {
      await expect(call()).rejects.toMatchObject({ code: 'TASK_INPUT_INVALID' });
    }
    await expect(
      readNovelContinuityReviewLifecycle(db, { authorId, runId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_LEASE_LOST' });

    const row = await readRun(runId);
    expect(row).toMatchObject({ status: 'failed', attemptNo: 1 });
  });

  it('21. 续租竞态：首读未过期、UPDATE 时已过期，归一为 NOVEL_RUN_LEASE_LOST 且零写入', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: token,
      lockedBy: 'worker-renew',
      startedSecondsAgo: 10,
      heartbeatSecondsAgo: 1,
      leaseSecondsFromNow: 1,
    });
    const before = await readRun(runId);

    // 按字母序先于既有 guard 执行；只匹配本测试 run，避免影响并发测试。
    await db.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION "aaa_c1ddcb_rev01_sleep_fn"() RETURNS trigger AS $$
       BEGIN
         PERFORM pg_sleep(1.5);
         RETURN NEW;
       END;
       $$ LANGUAGE plpgsql`,
    );
    await db.$executeRawUnsafe(
      `CREATE TRIGGER "aaa_c1ddcb_rev01_sleep"
         BEFORE UPDATE ON "novel_continuity_review_runs"
         FOR EACH ROW
         WHEN (OLD."id" = '${runId}'::uuid)
         EXECUTE FUNCTION "aaa_c1ddcb_rev01_sleep_fn"()`,
    );

    try {
      await expect(
        renewNovelContinuityReviewLease(db, {
          authorId,
          runId,
          workerId: 'worker-renew',
          expectedAttemptNo: 1,
          expectedAttemptToken: token,
        }),
      ).rejects.toMatchObject({
        code: 'NOVEL_RUN_LEASE_LOST',
        message: 'Continuity 审阅租约已失效',
      });
    } finally {
      await db.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS "aaa_c1ddcb_rev01_sleep" ON "novel_continuity_review_runs"',
      );
      await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS "aaa_c1ddcb_rev01_sleep_fn"()');
    }

    expect(await readRun(runId)).toEqual(before);
    await expectNoTemporaryObjects('aaa_c1ddcb_rev01_sleep', 'aaa_c1ddcb_rev01_sleep_fn');
  });

  it('22. 其它 23001 / 非固定文案不会被误映射为 LEASE_LOST', async () => {
    const fixture = await seedCandidate();
    const token = randomUUID();
    const runId = await insertRun(fixture, {
      status: 'running',
      attemptToken: token,
      lockedBy: 'worker-renew',
      leaseSecondsFromNow: 300,
    });
    const before = await readRun(runId);

    await db.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION "aab_c1ddcb_rev01_other_fn"() RETURNS trigger AS $$
       BEGIN
         RAISE EXCEPTION 'c1ddcb_rev01 其它 guard 错误'
           USING ERRCODE = 'restrict_violation';
       END;
       $$ LANGUAGE plpgsql`,
    );
    await db.$executeRawUnsafe(
      `CREATE TRIGGER "aab_c1ddcb_rev01_other"
         BEFORE UPDATE ON "novel_continuity_review_runs"
         FOR EACH ROW
         WHEN (OLD."id" = '${runId}'::uuid)
         EXECUTE FUNCTION "aab_c1ddcb_rev01_other_fn"()`,
    );

    let caught: unknown;
    try {
      await renewNovelContinuityReviewLease(db, {
        authorId,
        runId,
        workerId: 'worker-renew',
        expectedAttemptNo: 1,
        expectedAttemptToken: token,
      });
    } catch (error) {
      caught = error;
    } finally {
      await db.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS "aab_c1ddcb_rev01_other" ON "novel_continuity_review_runs"',
      );
      await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS "aab_c1ddcb_rev01_other_fn"()');
    }

    expect(caught).toBeDefined();
    expect((caught as { code?: string }).code).not.toBe('NOVEL_RUN_LEASE_LOST');
    expect((caught as Error).message).toContain('c1ddcb_rev01 其它 guard 错误');
    expect(await readRun(runId)).toEqual(before);
    await expectNoTemporaryObjects('aab_c1ddcb_rev01_other', 'aab_c1ddcb_rev01_other_fn');
  });
});

/** 断言本卡创建的临时 trigger / function 已完全清理。 */
async function expectNoTemporaryObjects(triggerName: string, functionName: string): Promise<void> {
  const triggers = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM pg_trigger WHERE "tgname" = $1',
    triggerName,
  );
  const functions = await db.$queryRawUnsafe<Array<{ total: number }>>(
    'SELECT count(*)::int AS "total" FROM pg_proc WHERE "proname" = $1',
    functionName,
  );
  expect(triggers[0]?.total).toBe(0);
  expect(functions[0]?.total).toBe(0);
}
