/**
 * Continuity 问题处置 API（C1-D-D-D-Q-B，真实 PostgreSQL route handler）。
 *
 * 覆盖：
 * - 首次 handled / ignored → 201，响应恰好 5 字段，`no-store`，DB 恰一行；
 * - 同 decision 重试 → 200 `deduplicated=true`，不刷新 decidedAt、不增行；
 * - 不同 decision → 409 `CONTINUITY_ISSUE_DISPOSITION_CONFLICT`，原决定不变；
 * - 跨作者 / 错误 work / chapter / candidate / run / issue、旧 run → 统一 404
 *   `CONTINUITY_ISSUE_NOT_FOUND`；
 * - 未知字段 / 非 object / 非法 decision / 畸形 UUID → 400 `VALIDATION_FAILED`
 *   且零写入；
 * - 未登录 401、管理员 403、可信 Origin；
 * - 失败时 task / run / issue / candidate / chapter 零副作用，无 audit /
 *   llm_call_logs / task_contexts 新增。
 */

import { createHash, randomUUID } from 'node:crypto';

import { SESSION_COOKIE_NAME } from '@novel/auth';
import { getPrismaClient, type PrismaClient } from '@novel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { POST as dispositionPost } from '../app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/continuity-review/issues/[issueId]/disposition/route.js';

import {
  cleanupC1,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from '../../../packages/workflow/test/helpers/c1-work.js';

const ORIGIN = 'http://127.0.0.1:3000';
const MARKER = `处置机密-${randomUUID().slice(0, 8)}`;
const CONTENT = `${MARKER}，风从演武场尽头吹来。${'他握紧了手中的剑。'.repeat(160)}`;

let db: PrismaClient;
let chain: C1WorkChain;
let storyBibleId = '';
let storyBibleVersionNo = 1;
let authorId = '';
let token = '';
let adminToken = '';
let strangerToken = '';

let chapterCounter = 1;

const works: string[] = [];
const userIds: string[] = [];

interface Fixture {
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
}

interface SeededConclusion {
  readonly runId: string;
  readonly issueIds: readonly string[];
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function createUser(role: 'author' | 'admin'): Promise<{ id: string; token: string }> {
  const user = await db.user.create({
    data: {
      email: `continuity-disposition-${role}-${randomUUID()}@example.test`,
      passwordHash: '$argon2id$stub',
      role,
      status: 'active',
      mustChangePassword: false,
    },
  });
  userIds.push(user.id);
  const { createSession, readAuthConfig } = await import('@novel/auth');
  const session = await createSession(db, { userId: user.id, config: readAuthConfig() });
  return { id: user.id, token: session.token };
}

async function createWork(owner: string, prefix: string): Promise<string> {
  const work = await db.work.create({
    data: {
      authorId: owner,
      title: `${prefix}-${randomUUID().slice(0, 8)}`,
      genreRulePackage: 'xuanhuan',
    },
    select: { id: true },
  });
  works.push(work.id);
  return work.id;
}

async function createChapter(workId: string, chapterNo: number): Promise<string> {
  const chapter = await db.chapter.create({
    data: { workId, chapterNo, title: `第 ${chapterNo} 章` },
    select: { id: true },
  });
  return chapter.id;
}

/** 造一个已保存的候选（draft 任务 + 冻结合同 + candidate）。 */
async function seedCandidate(
  options: {
    readonly workId?: string;
    readonly chapterId?: string;
  } = {},
): Promise<Fixture> {
  const workId = options.workId ?? chain.workId;
  const chapterId = options.chapterId ?? (await createChapter(workId, chapterCounter++));

  const draftTask = await db.generationTask.create({
    data: {
      workId,
      chapterId,
      requestId: `draft-${randomUUID()}`,
      inputHash: hash(`draft-${randomUUID()}`),
      taskType: 'chapter.draft',
      status: 'succeeded',
      inputSnapshot: { targetWords: 3000 },
      provider: 'mock',
      model: 'mock-model',
      attemptCount: 1,
    },
    select: { id: true },
  });

  const contract = await db.chapterContract.create({
    data: {
      workId,
      chapterId,
      generationTaskId: draftTask.id,
      versionNo: (await db.chapterContract.count({ where: { chapterId } })) + 1,
      goal: '主角在演武场证明自己',
      mustInclude: ['演武场'],
      mustNotInclude: [],
      sceneBeats: { scenes: [] },
      targetWords: 3000,
    },
    select: { id: true },
  });

  const candidate = await db.chapterCandidate.create({
    data: {
      workId,
      chapterId,
      generationTaskId: draftTask.id,
      contractId: contract.id,
      content: CONTENT,
      wordCount: CONTENT.length,
      structuredPlan: { scenes: [] },
    },
    select: { id: true },
  });

  return { workId, chapterId, candidateId: candidate.id };
}

/**
 * 造一次 succeeded + passed=false 的 run 与 issue（同事务，满足 deferred 数量校验）。
 *
 * 时间用 SQL 表达式，避免 JS Date 写 timestamptz 的本地时区偏移。
 */
async function seedFailedConclusion(
  fixture: Fixture,
  options: { readonly issueCount?: number; readonly secondsAgo?: number } = {},
): Promise<SeededConclusion> {
  const runId = randomUUID();
  const issueCount = options.issueCount ?? 1;
  const secondsAgo = options.secondsAgo ?? 0;
  const issueIds: string[] = [];

  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `INSERT INTO "novel_continuity_review_runs"
         ("id", "work_id", "chapter_id", "candidate_id", "story_bible_id",
          "story_bible_version_no", "source_revisions", "source_revisions_digest",
          "input_digest", "agent_name", "agent_version", "provider", "model",
          "status", "passed", "issue_count", "memory_truncated", "error_code",
          "created_at", "started_at", "finished_at", "attempt_no",
          "locked_by", "lease_until", "heartbeat_at")
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::int,
               '[]'::jsonb, $7, $8, 'novel.continuity', '1.0.0', 'mock', 'mock-model',
               'succeeded', false, $9, false, NULL,
               clock_timestamp() - ($10::int * interval '1 second'),
               clock_timestamp() - ($10::int * interval '1 second'),
               clock_timestamp(),
               1, NULL, NULL, NULL)`,
      runId,
      fixture.workId,
      fixture.chapterId,
      fixture.candidateId,
      storyBibleId,
      storyBibleVersionNo,
      hash(randomUUID()),
      hash(randomUUID()),
      issueCount,
      secondsAgo,
    );

    for (let ordinal = 0; ordinal < issueCount; ordinal += 1) {
      const issueId = randomUUID();
      issueIds.push(issueId);
      await tx.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_review_issues"
           ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
            "severity", "category", "evidence", "explanation", "suggestion",
            "related_fact_ids", "related_node_keys", "related_chapter_nos")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::int,
                 'medium', 'timeline', '他三年前已经离开旧港。',
                 '与既有事实的时间线冲突。', '把离开时间改为五年前，或补一段回港交代。',
                 '{}'::uuid[], '{}'::text[], '{}'::int[])`,
        issueId,
        runId,
        fixture.workId,
        fixture.chapterId,
        fixture.candidateId,
        ordinal,
      );
    }
  });

  return { runId, issueIds };
}

/** 造一次 succeeded + passed=true 的 run（制造"更新的一次 run"）。 */
async function seedPassedRun(fixture: Fixture, secondsAgo: number): Promise<string> {
  const runId = randomUUID();
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `INSERT INTO "novel_continuity_review_runs"
         ("id", "work_id", "chapter_id", "candidate_id", "story_bible_id",
          "story_bible_version_no", "source_revisions", "source_revisions_digest",
          "input_digest", "agent_name", "agent_version", "provider", "model",
          "status", "passed", "issue_count", "memory_truncated", "error_code",
          "created_at", "started_at", "finished_at", "attempt_no",
          "locked_by", "lease_until", "heartbeat_at")
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::int,
               '[]'::jsonb, $7, $8, 'novel.continuity', '1.0.0', 'mock', 'mock-model',
               'succeeded', true, 0, false, NULL,
               clock_timestamp() - ($9::int * interval '1 second'),
               clock_timestamp() - ($9::int * interval '1 second'),
               clock_timestamp(),
               1, NULL, NULL, NULL)`,
      runId,
      fixture.workId,
      fixture.chapterId,
      fixture.candidateId,
      storyBibleId,
      storyBibleVersionNo,
      hash(randomUUID()),
      hash(randomUUID()),
      secondsAgo,
    );
  });
  return runId;
}

interface HttpResult {
  readonly status: number;
  readonly json: Record<string, unknown>;
  readonly text: string;
  readonly headers: Headers;
}

async function read(response: Response): Promise<HttpResult> {
  const text = await response.text();
  return {
    status: response.status,
    json: JSON.parse(text) as Record<string, unknown>,
    text,
    headers: response.headers,
  };
}

function errorCodeOf(result: HttpResult): string {
  return (result.json as { error?: { code?: string } }).error?.code ?? '';
}

interface PostOptions {
  readonly token?: string | null;
  readonly origin?: string | null;
  readonly workId?: string;
  readonly chapterId?: string;
  readonly candidateId?: string;
  readonly issueId?: string;
  readonly rawBody?: string;
  readonly body?: unknown;
}

async function postDisposition(
  fixture: Fixture,
  seeded: SeededConclusion,
  options: PostOptions = {},
): Promise<HttpResult> {
  const workId = options.workId ?? fixture.workId;
  const chapterId = options.chapterId ?? fixture.chapterId;
  const candidateId = options.candidateId ?? fixture.candidateId;
  const issueId = options.issueId ?? seeded.issueIds[0] ?? '';
  const rawBody =
    options.rawBody ?? JSON.stringify(options.body ?? { runId: seeded.runId, decision: 'handled' });

  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const sessionToken = options.token === undefined ? token : options.token;
  if (sessionToken !== null && sessionToken !== '') {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${sessionToken}`;
  }
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) {
    headers['origin'] = origin;
  }

  const path = `/api/works/${workId}/chapters/${chapterId}/candidates/${candidateId}/continuity-review/issues/${issueId}/disposition`;
  return read(
    await dispositionPost(
      new Request(`${ORIGIN}${path}`, { method: 'POST', headers, body: rawBody }),
      {
        params: Promise.resolve({ id: workId, chapterId, candidateId, issueId }),
      },
    ),
  );
}

interface DispositionRow {
  readonly issueId: string;
  readonly runId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly authorId: string;
  readonly decision: string;
  readonly decidedAt: string;
}

async function dispositionRows(fixture: Fixture): Promise<readonly DispositionRow[]> {
  return db.$queryRawUnsafe<DispositionRow[]>(
    `SELECT "issue_id" AS "issueId", "run_id" AS "runId", "work_id" AS "workId",
            "chapter_id" AS "chapterId", "candidate_id" AS "candidateId",
            "author_id" AS "authorId", "decision",
            to_char("decided_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "decidedAt"
       FROM "novel_continuity_issue_dispositions"
      WHERE "work_id" = $1::uuid
        AND "candidate_id" = $2::uuid`,
    fixture.workId,
    fixture.candidateId,
  );
}

beforeAll(async () => {
  db = getPrismaClient();

  const author = await createUser('author');
  authorId = author.id;
  token = author.token;
  adminToken = (await createUser('admin')).token;
  strangerToken = (await createUser('author')).token;

  chain = await seedC1Work(db, authorId);
  works.push(chain.workId);
  const storyBible = await db.storyBible.findFirstOrThrow({
    where: { workId: chain.workId },
    select: { id: true, currentVersion: true },
  });
  storyBibleId = storyBible.id;
  storyBibleVersionNo = storyBible.currentVersion;
}, 60_000);

afterAll(async () => {
  await tamperWithDisabledTriggers(
    db,
    [
      'novel_continuity_issue_dispositions',
      'novel_continuity_review_issues',
      'novel_continuity_review_runs',
    ],
    async (tx) => {
      for (const workId of works) {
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
  await cleanupC1(db, { runIds: [chain.runId], workIds: works });
  for (const userId of userIds) {
    await db.user.deleteMany({ where: { id: userId } });
  }
}, 60_000);

describe('首次处置', () => {
  it('1. 首次 handled → 201、5 字段、no-store、DB 恰一行', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const result = await postDisposition(fixture, seeded, {
      body: { runId: seeded.runId, decision: 'handled' },
    });

    expect(result.status).toBe(201);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(result.json).toMatchObject({
      issueId: seeded.issueIds[0],
      runId: seeded.runId,
      decision: 'handled',
      deduplicated: false,
    });
    expect(Object.keys(result.json).sort()).toEqual(
      ['decidedAt', 'decision', 'deduplicated', 'issueId', 'runId'].sort(),
    );
    expect(Number.isNaN(Date.parse(String(result.json['decidedAt'])))).toBe(false);

    const rows = await dispositionRows(fixture);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      issueId: seeded.issueIds[0],
      runId: seeded.runId,
      workId: fixture.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      authorId,
      decision: 'handled',
    });
  });

  it('2. 首次 ignored → 201', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const result = await postDisposition(fixture, seeded, {
      body: { runId: seeded.runId, decision: 'ignored' },
    });

    expect(result.status).toBe(201);
    expect(result.json['decision']).toBe('ignored');
    expect(result.json['deduplicated']).toBe(false);
    expect((await dispositionRows(fixture))[0]?.decision).toBe('ignored');
  });
});

describe('幂等与冲突', () => {
  it('3. 同 decision 重试 → 200 dedup=true，时间不变、不增行', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const first = await postDisposition(fixture, seeded, {
      body: { runId: seeded.runId, decision: 'handled' },
    });
    const second = await postDisposition(fixture, seeded, {
      body: { runId: seeded.runId, decision: 'handled' },
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.json['deduplicated']).toBe(true);
    expect(second.json['decidedAt']).toBe(first.json['decidedAt']);
    expect(await dispositionRows(fixture)).toHaveLength(1);
  });

  it('4. 不同 decision → 409，原决定不变', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    await postDisposition(fixture, seeded, { body: { runId: seeded.runId, decision: 'handled' } });
    const conflict = await postDisposition(fixture, seeded, {
      body: { runId: seeded.runId, decision: 'ignored' },
    });

    expect(conflict.status).toBe(409);
    expect(errorCodeOf(conflict)).toBe('CONTINUITY_ISSUE_DISPOSITION_CONFLICT');

    const rows = await dispositionRows(fixture);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.decision).toBe('handled');
  });
});

describe('归属与 404', () => {
  it('5. 跨作者 / 错误 work / chapter / candidate / run / issue → 统一 404', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);
    const otherFixture = await seedCandidate();
    const otherConclusion = await seedFailedConclusion(otherFixture);
    const otherWorkId = await createWork(authorId, '处置-其它作品');
    const otherChapterId = await createChapter(otherWorkId, 1);
    const invalid = randomUUID();

    const cases: readonly PostOptions[] = [
      { token: strangerToken },
      { workId: otherWorkId, chapterId: otherChapterId },
      { chapterId: otherFixture.chapterId },
      { candidateId: otherFixture.candidateId },
      { body: { runId: otherConclusion.runId, decision: 'handled' } },
      { issueId: invalid },
      { body: { runId: invalid, decision: 'handled' } },
    ];

    for (const options of cases) {
      const result = await postDisposition(fixture, seeded, {
        body: { runId: seeded.runId, decision: 'handled' },
        ...options,
      });
      expect(result.status, JSON.stringify(options)).toBe(404);
      expect(errorCodeOf(result), JSON.stringify(options)).toBe('CONTINUITY_ISSUE_NOT_FOUND');
    }
    expect(await dispositionRows(fixture)).toHaveLength(0);
  });

  it('6. 旧 run → 404，即使 issue 本身存在', async () => {
    const fixture = await seedCandidate();
    const older = await seedFailedConclusion(fixture, { secondsAgo: 3600 });
    await seedPassedRun(fixture, 60);

    const result = await postDisposition(fixture, older, {
      body: { runId: older.runId, decision: 'handled' },
    });

    expect(result.status).toBe(404);
    expect(errorCodeOf(result)).toBe('CONTINUITY_ISSUE_NOT_FOUND');
    expect(await dispositionRows(fixture)).toHaveLength(0);
  });
});

describe('请求校验与权限', () => {
  it('7. 未知字段 / 非 object / 非法 decision / 畸形 UUID → 400 零写入', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);
    const valid = { runId: seeded.runId, decision: 'handled' };

    const bodies: unknown[] = [
      { ...valid, authorId },
      { ...valid, reason: '因为我' },
      { ...valid, provider: 'mock' },
      { runId: seeded.runId },
      { decision: 'handled' },
      { runId: seeded.runId, decision: 'accepted' },
      { runId: seeded.runId, decision: 1 },
      { runId: 'not-a-uuid', decision: 'handled' },
    ];

    for (const body of bodies) {
      const result = await postDisposition(fixture, seeded, { body });
      expect(result.status, JSON.stringify(body)).toBe(400);
      expect(errorCodeOf(result), JSON.stringify(body)).toBe('VALIDATION_FAILED');
    }

    for (const rawBody of ['[]', 'null', '"handled"', 'not-json', '{}']) {
      const result = await postDisposition(fixture, seeded, { rawBody });
      expect(result.status, rawBody).toBe(400);
      expect(errorCodeOf(result), rawBody).toBe('VALIDATION_FAILED');
    }

    // 路径 issueId / workId 畸形：400，不是 404
    const badIssue = await postDisposition(fixture, seeded, {
      body: valid,
      issueId: 'not-a-uuid',
    });
    expect(badIssue.status).toBe(400);
    expect(errorCodeOf(badIssue)).toBe('VALIDATION_FAILED');

    const badWork = await postDisposition(fixture, seeded, {
      body: valid,
      workId: 'not-a-uuid',
    });
    expect(badWork.status).toBe(400);
    expect(errorCodeOf(badWork)).toBe('VALIDATION_FAILED');

    expect(await dispositionRows(fixture)).toHaveLength(0);
  });

  it('8. 未登录 401、管理员 403、缺 / 错 Origin 403', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const anonymous = await postDisposition(fixture, seeded, { token: null });
    expect(anonymous.status).toBe(401);

    const admin = await postDisposition(fixture, seeded, { token: adminToken });
    expect(admin.status).toBe(403);

    const noOrigin = await postDisposition(fixture, seeded, { origin: null });
    expect(noOrigin.status).toBe(403);
    expect(errorCodeOf(noOrigin)).toBe('INVALID_ORIGIN');

    const badOrigin = await postDisposition(fixture, seeded, { origin: 'http://evil.test' });
    expect(badOrigin.status).toBe(403);
    expect(errorCodeOf(badOrigin)).toBe('INVALID_ORIGIN');

    expect(await dispositionRows(fixture)).toHaveLength(0);
  });
});

describe('零副作用与脱敏', () => {
  it('9. 处置不修改 run / issue / task / candidate / chapter，不新增 audit / llm / context', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const snapshot = async () => ({
      audit: await db.auditLog.count(),
      llm: await db.llmCallLog.count({ where: { task: { workId: fixture.workId } } }),
      contexts: await db.taskContext.count(),
      task: await db.generationTask.findMany({
        where: { workId: fixture.workId },
        select: { id: true, status: true, attemptCount: true },
        orderBy: { id: 'asc' },
      }),
      run: await db.$queryRawUnsafe(
        'SELECT "status", "passed", "issue_count", "finished_at" FROM "novel_continuity_review_runs" WHERE "id" = $1::uuid',
        seeded.runId,
      ),
      issues: await db.$queryRawUnsafe(
        'SELECT "id", "ordinal", "severity", "category" FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid ORDER BY "ordinal"',
        seeded.runId,
      ),
      candidate: await db.chapterCandidate.findUniqueOrThrow({
        where: { id: fixture.candidateId },
        select: { status: true, content: true, wordCount: true },
      }),
      chapter: await db.chapter.findUniqueOrThrow({
        where: { id: fixture.chapterId },
        select: { status: true, updatedAt: true, title: true },
      }),
      versions: await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } }),
    });

    const before = await snapshot();
    const result = await postDisposition(fixture, seeded, {
      body: { runId: seeded.runId, decision: 'handled' },
    });
    expect(result.status).toBe(201);

    const after = await snapshot();
    expect(after).toEqual(before);
  });

  it('10. 响应与错误体不含正文 / 原因 / Provider / 模型 / 租约', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const ok = await postDisposition(fixture, seeded, {
      body: { runId: seeded.runId, decision: 'handled' },
    });
    expect(ok.text).not.toContain(MARKER);
    for (const forbidden of ['provider', 'model', 'mock-model', 'attempt', 'lease', 'authorId']) {
      expect(ok.text).not.toContain(forbidden);
    }

    const conflict = await postDisposition(fixture, seeded, {
      body: { runId: seeded.runId, decision: 'ignored' },
    });
    expect(conflict.text).not.toContain(MARKER);
    expect(conflict.json).toEqual({
      error: {
        code: 'CONTINUITY_ISSUE_DISPOSITION_CONFLICT',
        message: '该连续性问题已做出不同处置，不能改判',
      },
    });
  });
});
