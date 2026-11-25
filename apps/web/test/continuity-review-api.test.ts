/**
 * Continuity review 只读 API（C1-D-D-D-I）。
 *
 * 覆盖：
 * - 任务状态：queued / processing / succeeded / failed / cancelled；
 * - run：null、running、succeeded（passed=true/false）、failed（稳定错误码）；
 * - issues：仅 succeeded 返回，按 ordinal 升序；
 * - 404：从未入队、候选跨作品 / 章节、他人作品、畸形 UUID；
 * - 权限：未登录 401、管理员 403；只读 GET 不依赖 Origin；
 * - 脱敏：不含正文、prompt、digest、inputSnapshot / requestId / 租约 /
 *   attemptToken / provider / model；
 * - latest：同候选多条 task / run 时选最近一条，旧请求不串数据；
 * - 只读：task / run / issue / candidate / chapter 快照不变，无 audit /
 *   llm_call_logs / task_contexts 新增。
 */

import { createHash, randomUUID } from 'node:crypto';

import { SESSION_COOKIE_NAME } from '@novel/auth';
import { getPrismaClient, type PrismaClient } from '@novel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GET as candidateGet } from '../app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/route.js';
import { GET as continuityGet } from '../app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/continuity-review/route.js';
import { GET as reviewGet } from '../app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/review/route.js';

import {
  cleanupC1,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from '../../../packages/workflow/test/helpers/c1-work.js';

/** 正文里的机密标记：绝不能出现在 continuity review 响应里。 */
const MARKER = `连续性机密-${randomUUID().slice(0, 8)}`;
const SECRET_PROMPT = `prompt-${randomUUID()}`;
const SECRET_SNAPSHOT = `snapshot-${randomUUID()}`;

const CONTENT = `${MARKER}，风从演武场尽头吹来。${'他握紧了手中的剑。'.repeat(160)}`;

let db: PrismaClient;
let chain: C1WorkChain;
let primaryWorkId = '';
let storyBibleId = '';
let storyBibleVersionNo = 1;
let otherWorkId = '';
let otherChapterId = '';
let strangerWorkId = '';
let strangerChapterId = '';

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

/** 造一个已保存的候选（draft 任务 + 冻结合同 + candidate）。 */
async function seedCandidate(
  options: {
    readonly workId?: string;
    readonly chapterId?: string;
  } = {},
): Promise<Fixture> {
  const workId = options.workId ?? primaryWorkId;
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

interface TaskSeed {
  readonly status?: 'queued' | 'processing' | 'succeeded' | 'failed' | 'cancelled';
  readonly currentStep?: string | null;
  readonly errorCode?: string | null;
  readonly attemptCount?: number;
  readonly ageSeconds?: number;
  readonly inputSnapshot?: unknown;
  readonly requestId?: string;
}

/** 造候选的 `continuity.review` 任务（快照默认指回当前候选）。 */
async function seedTask(fixture: Fixture, seed: TaskSeed = {}): Promise<string> {
  const status = seed.status ?? 'queued';
  const processing = status === 'processing';
  const task = await db.generationTask.create({
    data: {
      workId: fixture.workId,
      chapterId: fixture.chapterId,
      requestId: seed.requestId ?? `continuity:${randomUUID()}`,
      inputHash: hash(`continuity-${randomUUID()}`),
      taskType: 'continuity.review',
      status,
      currentStep: seed.currentStep === undefined ? null : seed.currentStep,
      inputSnapshot:
        seed.inputSnapshot === undefined
          ? { candidateId: fixture.candidateId }
          : (seed.inputSnapshot as object),
      provider: 'mock',
      model: 'mock-model',
      attemptCount: seed.attemptCount ?? (status === 'queued' ? 0 : 1),
      errorCode: seed.errorCode === undefined ? null : seed.errorCode,
      errorMessageSanitized: null,
      createdAt: new Date(Date.now() - (seed.ageSeconds ?? 0) * 1_000),
      ...(processing
        ? { lockedBy: 'test-continuity-worker', leaseUntil: new Date(Date.now() + 600_000) }
        : {}),
    },
    select: { id: true },
  });
  return task.id;
}

interface IssueSeed {
  readonly severity: 'high' | 'medium' | 'low';
  readonly category: string;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly relatedFactIds?: readonly string[];
  readonly relatedNodeKeys?: readonly string[];
  readonly relatedChapterNos?: readonly number[];
}

interface RunSeed {
  readonly status: 'running' | 'succeeded' | 'failed';
  readonly passed?: boolean;
  readonly errorCode?: string;
  readonly memoryTruncated?: boolean;
  readonly ageSeconds?: number;
  readonly provider?: string;
  readonly model?: string;
  readonly issues?: readonly IssueSeed[];
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * 造一条 continuity review run（run + issues 同事务，满足 deferred exact-count）。
 *
 * 时间一律用 SQL 表达式，避免 JS Date 写 timestamptz 的本地时区偏移。
 */
async function seedRun(fixture: Fixture, seed: RunSeed = { status: 'succeeded' }): Promise<string> {
  const runId = randomUUID();
  const issues = seed.issues ?? [];
  const passed = seed.status === 'succeeded' ? (seed.passed ?? true) : null;
  const issueCount = seed.status === 'succeeded' && passed === false ? issues.length : 0;
  const errorCode = seed.status === 'failed' ? (seed.errorCode ?? 'MODEL_TIMEOUT') : null;
  const ageSeconds = seed.ageSeconds ?? 0;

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
               '[]'::jsonb, $7, $8, 'novel.continuity', '1.0.0', $9, $10,
               $11, $12, $13, $14, $15,
               clock_timestamp() - ($16::int * interval '1 second'),
               CASE WHEN $11 = 'running' THEN clock_timestamp() - interval '1 second'
                    ELSE clock_timestamp() - ($16::int * interval '1 second') END,
               CASE WHEN $11 = 'running' THEN NULL ELSE clock_timestamp() END,
               1,
               CASE WHEN $11 = 'running' THEN 'test-continuity-worker' ELSE NULL END,
               CASE WHEN $11 = 'running' THEN clock_timestamp() + interval '5 minutes' ELSE NULL END,
               CASE WHEN $11 = 'running' THEN clock_timestamp() ELSE NULL END)`,
      runId,
      fixture.workId,
      fixture.chapterId,
      fixture.candidateId,
      storyBibleId,
      storyBibleVersionNo,
      hash(randomUUID()),
      hash(randomUUID()),
      seed.provider ?? 'openai-compatible',
      seed.model ?? 'gpt-4o-continuity',
      seed.status,
      passed,
      issueCount,
      seed.memoryTruncated ?? false,
      errorCode,
      ageSeconds,
    );

    for (const [ordinal, issue] of issues.entries()) {
      await tx.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_review_issues"
           ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
            "severity", "category", "evidence", "explanation", "suggestion",
            "related_fact_ids", "related_node_keys", "related_chapter_nos")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::int,
                 $7, $8, $9, $10, $11, $12::uuid[], $13::text[], $14::int[])`,
        randomUUID(),
        runId,
        fixture.workId,
        fixture.chapterId,
        fixture.candidateId,
        ordinal,
        issue.severity,
        issue.category,
        issue.evidence,
        issue.explanation,
        issue.suggestion,
        issue.relatedFactIds ?? [],
        issue.relatedNodeKeys ?? [],
        issue.relatedChapterNos ?? [],
      );
    }
  });
  return runId;
}

/** 直接写一条 issue 处置（测试专用；数据库仍会校验最新失败结论 run）。 */
async function seedDisposition(
  fixture: Fixture,
  input: {
    readonly issueId: string;
    readonly runId: string;
    readonly decision: 'handled' | 'ignored';
    readonly authorId?: string;
  },
): Promise<string> {
  const rows = await db.$queryRawUnsafe<Array<{ decidedAt: string }>>(
    `INSERT INTO "novel_continuity_issue_dispositions"
       ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id",
        "author_id", "decision", "decided_at")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7,
             clock_timestamp())
     RETURNING to_char("decided_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "decidedAt"`,
    input.issueId,
    input.runId,
    fixture.workId,
    fixture.chapterId,
    fixture.candidateId,
    input.authorId ?? authorId,
    input.decision,
  );
  return rows[0]?.decidedAt ?? '';
}

/** 读取某 run 的 issue id（按 ordinal 升序）。 */
async function issueIdsOf(runId: string): Promise<readonly string[]> {
  const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    'SELECT "id" FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid ORDER BY "ordinal"',
    runId,
  );
  return rows.map((row) => row.id);
}

async function createUser(role: 'author' | 'admin'): Promise<{ id: string; token: string }> {
  const user = await db.user.create({
    data: {
      email: `continuity-review-${role}-${randomUUID()}@example.test`,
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

async function createWork(authorIdValue: string, prefix: string): Promise<string> {
  const work = await db.work.create({
    data: {
      authorId: authorIdValue,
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

beforeAll(async () => {
  db = getPrismaClient();

  const author = await createUser('author');
  authorId = author.id;
  token = author.token;
  adminToken = (await createUser('admin')).token;
  strangerToken = (await createUser('author')).token;

  chain = await seedC1Work(db, authorId);
  works.push(chain.workId);
  primaryWorkId = chain.workId;
  const storyBible = await db.storyBible.findFirstOrThrow({
    where: { workId: primaryWorkId },
    select: { id: true, currentVersion: true },
  });
  storyBibleId = storyBible.id;
  storyBibleVersionNo = storyBible.currentVersion;

  otherWorkId = await createWork(authorId, '连续性-另一部');
  otherChapterId = await createChapter(otherWorkId, 1);
  strangerWorkId = await createWork((await createUser('author')).id, '连续性-他人作品');
  strangerChapterId = await createChapter(strangerWorkId, 1);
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

function getRequest(path: string, options: { token?: string; origin?: string } = {}): Request {
  const headers: Record<string, string> = {};
  if (options.token !== undefined) {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${options.token}`;
  }
  if (options.origin !== undefined) {
    headers['origin'] = options.origin;
  }
  return new Request(`http://127.0.0.1:3000${path}`, { method: 'GET', headers });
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

async function fetchContinuity(
  fixture: Fixture,
  options: { token?: string; workId?: string; chapterId?: string; candidateId?: string } = {},
): Promise<HttpResult> {
  const workId = options.workId ?? fixture.workId;
  const chapterId = options.chapterId ?? fixture.chapterId;
  const candidateId = options.candidateId ?? fixture.candidateId;
  const path = `/api/works/${workId}/chapters/${chapterId}/candidates/${candidateId}/continuity-review`;
  return read(
    await continuityGet(getRequest(path, { token: options.token ?? token }), {
      params: Promise.resolve({ id: workId, chapterId, candidateId }),
    }),
  );
}

interface ContinuityBody {
  readonly review: {
    task: {
      status: string;
      currentStep: string | null;
      errorCode: string | null;
    };
    run: {
      id: string;
      status: string;
      passed: boolean | null;
      issueCount: number;
      memoryTruncated: boolean;
      errorCode: string | null;
      attemptNo: number;
      createdAt: string;
      startedAt: string;
      finishedAt: string | null;
      issues: readonly {
        id: string;
        disposition: {
          decision: 'handled' | 'ignored';
          decidedAt: string;
        } | null;
        severity: string;
        category: string;
        evidence: string;
        explanation: string;
        suggestion: string;
        relatedFactIds: readonly string[];
        relatedNodeKeys: readonly string[];
        relatedChapterNos: readonly number[];
      }[];
    } | null;
  };
}

function reviewOf(result: HttpResult): ContinuityBody['review'] {
  return (result.json as unknown as ContinuityBody).review;
}

function errorCodeOf(result: HttpResult): string {
  return (result.json as { error?: { code?: string } }).error?.code ?? '';
}

describe('任务与 run 视图', () => {
  it('1. queued 任务 + 无 run → 200、run=null、no-store', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, { status: 'queued' });

    const result = await fetchContinuity(fixture);

    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(reviewOf(result)).toEqual({
      task: { status: 'queued', currentStep: null, errorCode: null },
      run: null,
    });
  });

  it('2. succeeded / passed=true → issues=[]、issueCount=0、时间字段完整', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, { status: 'succeeded', currentStep: 'execute_continuity_review' });
    const runId = await seedRun(fixture, {
      status: 'succeeded',
      passed: true,
      memoryTruncated: true,
    });

    const review = reviewOf(await fetchContinuity(fixture));

    expect(review.task).toEqual({
      status: 'succeeded',
      currentStep: 'execute_continuity_review',
      errorCode: null,
    });
    expect(review.run).toMatchObject({
      id: runId,
      status: 'succeeded',
      passed: true,
      issueCount: 0,
      memoryTruncated: true,
      errorCode: null,
      attemptNo: 1,
      issues: [],
    });
    expect(Number.isNaN(Date.parse(review.run?.createdAt ?? ''))).toBe(false);
    expect(Number.isNaN(Date.parse(review.run?.startedAt ?? ''))).toBe(false);
    expect(review.run?.finishedAt).not.toBeNull();
  });

  it('3. succeeded / passed=false → issues 按 ordinal 升序且字段原样回显', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, { status: 'succeeded', currentStep: 'execute_continuity_review' });
    const factId = randomUUID();
    await seedRun(fixture, {
      status: 'succeeded',
      passed: false,
      issues: [
        {
          severity: 'high',
          category: 'timeline',
          evidence: '他握紧了手中的剑。',
          explanation: '与前章弃剑设定冲突。',
          suggestion: '补上重新取剑的过程。',
          relatedFactIds: [factId],
          relatedNodeKeys: ['character:hero'],
          relatedChapterNos: [1, 2],
        },
        {
          severity: 'low',
          category: 'knowledge',
          evidence: '风从演武场尽头吹来。',
          explanation: '人物不该知道此事。',
          suggestion: '改为暗示。',
        },
      ],
    });

    const review = reviewOf(await fetchContinuity(fixture));

    expect(review.run).toMatchObject({
      status: 'succeeded',
      passed: false,
      issueCount: 2,
      issues: [
        {
          severity: 'high',
          category: 'timeline',
          evidence: '他握紧了手中的剑。',
          explanation: '与前章弃剑设定冲突。',
          suggestion: '补上重新取剑的过程。',
          relatedFactIds: [factId],
          relatedNodeKeys: ['character:hero'],
          relatedChapterNos: [1, 2],
        },
        {
          severity: 'low',
          category: 'knowledge',
          evidence: '风从演武场尽头吹来。',
          explanation: '人物不该知道此事。',
          suggestion: '改为暗示。',
          relatedFactIds: [],
          relatedNodeKeys: [],
          relatedChapterNos: [],
        },
      ],
    });
  });

  it('4. failed run → passed=null、issues=[]、只回显稳定 errorCode', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, {
      status: 'failed',
      currentStep: 'execute_continuity_review',
      errorCode: 'MODEL_TIMEOUT',
    });
    await seedRun(fixture, { status: 'failed', errorCode: 'MODEL_TIMEOUT' });

    const review = reviewOf(await fetchContinuity(fixture));

    expect(review.task).toEqual({
      status: 'failed',
      currentStep: 'execute_continuity_review',
      errorCode: 'MODEL_TIMEOUT',
    });
    expect(review.run).toMatchObject({
      status: 'failed',
      passed: null,
      issueCount: 0,
      errorCode: 'MODEL_TIMEOUT',
      issues: [],
    });
    expect(review.run?.finishedAt).not.toBeNull();
  });

  it('4a. failed + PROVIDER_ERROR → task / run 都原样返回通用 Provider 稳定码', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, {
      status: 'failed',
      currentStep: 'execute_continuity_review',
      errorCode: 'PROVIDER_ERROR',
    });
    await seedRun(fixture, { status: 'failed', errorCode: 'PROVIDER_ERROR' });

    const result = await fetchContinuity(fixture);
    const review = reviewOf(result);

    expect(review.task).toEqual({
      status: 'failed',
      currentStep: 'execute_continuity_review',
      errorCode: 'PROVIDER_ERROR',
    });
    expect(review.run).toMatchObject({
      status: 'failed',
      passed: null,
      errorCode: 'PROVIDER_ERROR',
      issues: [],
    });
    // 白名单命中时必须原样回显，不能被收敛成 null
    expect(result.text).toContain('PROVIDER_ERROR');
  });

  it('4b. task LEASE_EXHAUSTED / run LEASE_EXPIRED → 两个稳定租约码都原样返回', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, {
      status: 'failed',
      currentStep: 'execute_continuity_review',
      errorCode: 'LEASE_EXHAUSTED',
    });
    await seedRun(fixture, { status: 'failed', errorCode: 'LEASE_EXPIRED' });

    const result = await fetchContinuity(fixture);
    const review = reviewOf(result);

    expect(review.task.errorCode).toBe('LEASE_EXHAUSTED');
    expect(review.run).toMatchObject({
      status: 'failed',
      passed: null,
      errorCode: 'LEASE_EXPIRED',
      issues: [],
    });
    expect(result.text).toContain('LEASE_EXHAUSTED');
    expect(result.text).toContain('LEASE_EXPIRED');
  });

  it('5. running run → passed=null、finishedAt=null、issues=[]', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, { status: 'processing', currentStep: null });
    const runId = await seedRun(fixture, { status: 'running' });

    const review = reviewOf(await fetchContinuity(fixture));

    expect(review.task.status).toBe('processing');
    expect(review.run).toMatchObject({
      id: runId,
      status: 'running',
      passed: null,
      issueCount: 0,
      errorCode: null,
      attemptNo: 1,
      finishedAt: null,
      issues: [],
    });
  });

  it('6. 同候选多条 task / run → 选择最近一条（created_at DESC, id DESC）', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, {
      status: 'failed',
      errorCode: 'MODEL_TIMEOUT',
      ageSeconds: 120,
      currentStep: 'execute_continuity_review',
    });
    const latestTaskId = await seedTask(fixture, {
      status: 'succeeded',
      currentStep: 'execute_continuity_review',
      ageSeconds: 0,
    });
    const oldRunId = await seedRun(fixture, {
      status: 'failed',
      errorCode: 'MODEL_TIMEOUT',
      ageSeconds: 120,
    });
    const latestRunId = await seedRun(fixture, {
      status: 'succeeded',
      passed: true,
      ageSeconds: 0,
    });

    const result = await fetchContinuity(fixture);
    const review = reviewOf(result);

    expect(review.task).toEqual({
      status: 'succeeded',
      currentStep: 'execute_continuity_review',
      errorCode: null,
    });
    expect(review.run?.id).toBe(latestRunId);
    expect(review.run?.id).not.toBe(oldRunId);
    // 任务最新状态与 run 最新状态来自同一快照
    expect(await db.generationTask.count({ where: { id: latestTaskId } })).toBe(1);
  });

  it('7. 非白名单 errorCode（历史 / 内部值）收敛为 null', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, {
      status: 'failed',
      currentStep: 'execute_continuity_review',
      errorCode: 'SOME_INTERNAL_DB_DETAIL',
    });
    await seedRun(fixture, { status: 'failed', errorCode: 'SOME_INTERNAL_DB_DETAIL' });

    const result = await fetchContinuity(fixture);
    const review = reviewOf(result);

    expect(review.task.errorCode).toBeNull();
    expect(review.run?.errorCode).toBeNull();
    expect(result.text).not.toContain('SOME_INTERNAL_DB_DETAIL');
  });
});

describe('404 与作者隔离', () => {
  it('8. 候选从未入队 → 404 CONTINUITY_REVIEW_NOT_FOUND', async () => {
    const fixture = await seedCandidate();

    const result = await fetchContinuity(fixture);

    expect(result.status).toBe(404);
    expect(errorCodeOf(result)).toBe('CONTINUITY_REVIEW_NOT_FOUND');
  });

  it('9. 候选跨章节 / 跨作品 → 统一 404（即使存在错投的 continuity 任务）', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture);

    const otherChapter = await createChapter(primaryWorkId, chapterCounter++);
    // 人为制造"错投"任务：任务在另一章节，但快照指回当前候选。
    // 候选归属校验缺失时，这个任务会被当成当前候选的审阅结果。
    await seedTask({
      workId: primaryWorkId,
      chapterId: otherChapter,
      candidateId: fixture.candidateId,
    });
    const crossChapter = await fetchContinuity(fixture, { chapterId: otherChapter });
    expect(crossChapter.status).toBe(404);
    expect(errorCodeOf(crossChapter)).toBe('CONTINUITY_REVIEW_NOT_FOUND');

    // 同理：另一作品下存在指回当前候选的任务，也不能跨作品返回。
    await seedTask({
      workId: otherWorkId,
      chapterId: otherChapterId,
      candidateId: fixture.candidateId,
    });
    const crossWork = await fetchContinuity(fixture, {
      workId: otherWorkId,
      chapterId: otherChapterId,
    });
    expect(crossWork.status).toBe(404);
    expect(errorCodeOf(crossWork)).toBe('CONTINUITY_REVIEW_NOT_FOUND');
  });

  it('10. 他人作品 / 他人候选 → 统一 404（不泄露存在性）', async () => {
    const strangerCandidate = await seedCandidate({
      workId: strangerWorkId,
      chapterId: strangerChapterId,
    });
    await seedTask(strangerCandidate);

    const strangerWorkRead = await fetchContinuity(strangerCandidate);
    expect(strangerWorkRead.status).toBe(404);
    expect(errorCodeOf(strangerWorkRead)).toBe('CONTINUITY_REVIEW_NOT_FOUND');

    // 用自己的作品路径 + 他人候选
    const ownPath = await fetchContinuity(
      {
        ...strangerCandidate,
        workId: primaryWorkId,
        chapterId: await createChapter(primaryWorkId, chapterCounter++),
      },
      { candidateId: strangerCandidate.candidateId },
    );
    expect(ownPath.status).toBe(404);

    // 他人作者访问本作者的真实候选 → 同样 404
    const primaryCandidate = await seedCandidate();
    await seedTask(primaryCandidate);
    const otherAuthorRead = await fetchContinuity(primaryCandidate, { token: strangerToken });
    expect(otherAuthorRead.status).toBe(404);
    expect(errorCodeOf(otherAuthorRead)).toBe('CONTINUITY_REVIEW_NOT_FOUND');
  });

  it('11. 畸形 UUID → 404（不返回 400 / 校验细节）', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture);

    const badCandidate = await fetchContinuity(fixture, { candidateId: 'not-a-uuid' });
    expect(badCandidate.status).toBe(404);
    expect(errorCodeOf(badCandidate)).toBe('CONTINUITY_REVIEW_NOT_FOUND');

    const badWork = await fetchContinuity(fixture, { workId: 'not-a-uuid' });
    expect(badWork.status).toBe(404);
    expect(errorCodeOf(badWork)).toBe('CONTINUITY_REVIEW_NOT_FOUND');
  });

  it('12. 未登录 → 401；管理员 → 403', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture);

    const anonymous = await fetchContinuity(fixture, { token: '' });
    expect(anonymous.status).toBe(401);

    const admin = await fetchContinuity(fixture, { token: adminToken });
    expect(admin.status).toBe(403);
  });
});

describe('脱敏、只读与旧请求隔离', () => {
  it('13. 响应严格不含正文 / prompt / digest / snapshot / requestId / 租约 / Provider 身份', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, {
      status: 'succeeded',
      currentStep: 'execute_continuity_review',
      inputSnapshot: {
        candidateId: fixture.candidateId,
        prompt: SECRET_PROMPT,
        note: SECRET_SNAPSHOT,
      },
    });
    await seedRun(fixture, {
      status: 'succeeded',
      passed: false,
      issues: [
        {
          severity: 'medium',
          category: 'realm',
          evidence: '风从演武场尽头吹来。',
          explanation: '境界描述前后不一致。',
          suggestion: '统一为筑基初期。',
        },
      ],
    });

    const result = await fetchContinuity(fixture);

    expect(result.status).toBe(200);
    expect(Object.keys(result.json)).toEqual(['review']);
    const review = reviewOf(result);
    expect(Object.keys(review).sort()).toEqual(['run', 'task']);
    expect(Object.keys(review.task).sort()).toEqual(['currentStep', 'errorCode', 'status']);
    expect(Object.keys(review.run ?? {}).sort()).toEqual([
      'attemptNo',
      'createdAt',
      'errorCode',
      'finishedAt',
      'id',
      'issueCount',
      'issues',
      'memoryTruncated',
      'passed',
      'startedAt',
      'status',
    ]);

    expect(result.text).not.toContain(MARKER);
    expect(result.text).not.toContain('他握紧了手中的剑。'.repeat(3));
    for (const forbidden of [
      SECRET_PROMPT,
      SECRET_SNAPSHOT,
      'prompt',
      'inputSnapshot',
      'input_snapshot',
      'inputHash',
      'input_digest',
      'source_digest',
      'source_revisions',
      'requestId',
      'request_id',
      'lockedBy',
      'leaseUntil',
      'attemptToken',
      'provider',
      'model',
      'openai-compatible',
      'gpt-4o-continuity',
    ]) {
      expect(result.text).not.toContain(forbidden);
    }
  });

  it('14. GET 零写入：task / run / issue / candidate / chapter 快照不变，无 audit / llm / context 新增', async () => {
    const fixture = await seedCandidate();
    const taskId = await seedTask(fixture, {
      status: 'succeeded',
      currentStep: 'execute_continuity_review',
    });
    const runId = await seedRun(fixture, {
      status: 'succeeded',
      passed: false,
      issues: [
        {
          severity: 'high',
          category: 'item',
          evidence: '他握紧了手中的剑。',
          explanation: '物品已损毁。',
          suggestion: '改写持有状态。',
        },
      ],
    });

    const snapshot = async () => ({
      audit: await db.auditLog.count(),
      llm: await db.llmCallLog.count(),
      contexts: await db.taskContext.count(),
      task: await db.generationTask.findUniqueOrThrow({ where: { id: taskId } }),
      candidate: await db.chapterCandidate.findUniqueOrThrow({
        where: { id: fixture.candidateId },
      }),
      chapter: await db.chapter.findUniqueOrThrow({ where: { id: fixture.chapterId } }),
      run: await db.$queryRawUnsafe(
        'SELECT * FROM "novel_continuity_review_runs" WHERE "id" = $1::uuid',
        runId,
      ),
      issues: await db.$queryRawUnsafe(
        'SELECT * FROM "novel_continuity_review_issues" WHERE "run_id" = $1::uuid ORDER BY "ordinal"',
        runId,
      ),
    });

    const before = await snapshot();
    const first = await fetchContinuity(fixture);
    const second = await fetchContinuity(fixture);
    expect(first.status).toBe(200);
    expect(second.text).toBe(first.text);

    expect(await snapshot()).toEqual(before);
  });

  it('15. 旧请求属于其它候选时不串数据', async () => {
    const chapterId = await createChapter(primaryWorkId, chapterCounter++);
    const candidateA = await seedCandidate({ chapterId });
    const candidateB = await seedCandidate({ chapterId });
    await seedTask(candidateA, { status: 'failed', errorCode: 'MODEL_TIMEOUT', ageSeconds: 300 });
    await seedTask(candidateB, { status: 'succeeded', ageSeconds: 0 });
    const runA = await seedRun(candidateA, { status: 'failed', errorCode: 'MODEL_TIMEOUT' });
    const runB = await seedRun(candidateB, { status: 'succeeded', passed: true });

    const resultA = await fetchContinuity(candidateA);
    const reviewA = reviewOf(resultA);

    expect(reviewA.task.status).toBe('failed');
    expect(reviewA.run?.id).toBe(runA);
    expect(reviewA.run?.id).not.toBe(runB);

    // 快照被显式改成另一个候选的旧请求时，不能把 B 的结果串给 A
    const foreignSnapshot = await seedCandidate({ chapterId });
    await seedTask(candidateA, {
      status: 'processing',
      ageSeconds: -60,
      inputSnapshot: { candidateId: foreignSnapshot.candidateId },
    });
    const afterForeign = reviewOf(await fetchContinuity(candidateA));
    // latest 仍是失败请求（未来时间的请求不属于 A，被 candidateId 过滤掉）
    expect(afterForeign.task.status).toBe('failed');
    expect(afterForeign.run?.id).toBe(runA);
  });

  it('16. 现有 Reviewer 只读 route 与 Candidate 详情 route 不回归', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture);

    const path = `/api/works/${fixture.workId}/chapters/${fixture.chapterId}/candidates/${fixture.candidateId}`;
    const params = Promise.resolve({
      id: fixture.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
    });

    const candidateResult = await read(
      await candidateGet(getRequest(`${path}`, { token }), { params }),
    );
    expect(candidateResult.status).toBe(200);
    expect((candidateResult.json as { candidate?: unknown }).candidate).toBeDefined();

    const reviewResult = await read(
      await reviewGet(getRequest(`${path}/review`, { token }), {
        params: Promise.resolve({
          id: fixture.workId,
          chapterId: fixture.chapterId,
          candidateId: fixture.candidateId,
        }),
      }),
    );
    // 没有 chapter.review 任务时既有接口仍按自己的 404 语义返回
    expect(reviewResult.status).toBe(404);
    expect(errorCodeOf(reviewResult)).toBe('REVIEW_NOT_FOUND');
  });
});

describe('问题 id 与处置投影（C1-D-D-D-Q-B）', () => {
  const ISSUE_KEY_SET = [
    'category',
    'disposition',
    'evidence',
    'explanation',
    'id',
    'relatedChapterNos',
    'relatedFactIds',
    'relatedNodeKeys',
    'severity',
    'suggestion',
  ];

  it('17. 每条 issue 返回稳定 id，未处置时 disposition=null', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, { status: 'succeeded', currentStep: 'execute_continuity_review' });
    const runId = await seedRun(fixture, {
      status: 'succeeded',
      passed: false,
      issues: [
        {
          severity: 'high',
          category: 'timeline',
          evidence: '第一条问题。',
          explanation: '说明一。',
          suggestion: '建议一。',
        },
        {
          severity: 'low',
          category: 'item',
          evidence: '第二条问题。',
          explanation: '说明二。',
          suggestion: '建议二。',
        },
      ],
    });
    const dbIssueIds = await issueIdsOf(runId);

    const result = await fetchContinuity(fixture);
    const review = reviewOf(result);

    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(review.run?.issues.map((issue) => issue.id)).toEqual(dbIssueIds);
    expect(new Set(review.run?.issues.map((issue) => issue.id)).size).toBe(2);
    for (const issue of review.run?.issues ?? []) {
      expect(issue.disposition).toBeNull();
      expect(Object.keys(issue).sort()).toEqual(ISSUE_KEY_SET);
    }
  });

  it('18. 已处置的 issue 返回 decision / decidedAt，未处置保持 null 且一一对应', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, { status: 'succeeded', currentStep: 'execute_continuity_review' });
    const runId = await seedRun(fixture, {
      status: 'succeeded',
      passed: false,
      issues: [
        {
          severity: 'high',
          category: 'realm',
          evidence: '第一条问题。',
          explanation: '说明一。',
          suggestion: '建议一。',
        },
        {
          severity: 'medium',
          category: 'power',
          evidence: '第二条问题。',
          explanation: '说明二。',
          suggestion: '建议二。',
        },
      ],
    });
    const [firstId, secondId] = await issueIdsOf(runId);
    const decidedAt = await seedDisposition(fixture, {
      issueId: secondId as string,
      runId,
      decision: 'ignored',
    });

    const review = reviewOf(await fetchContinuity(fixture));

    expect(review.run?.issues[0]).toMatchObject({ id: firstId, disposition: null });
    expect(review.run?.issues[1]?.id).toBe(secondId);
    expect(review.run?.issues[1]?.disposition).toEqual({
      decision: 'ignored',
      decidedAt,
    });
    expect(Object.keys(review.run?.issues[1]?.disposition ?? {}).sort()).toEqual([
      'decidedAt',
      'decision',
    ]);
  });

  it('19. 只投影最新 run 的 issue 与处置，旧 run 的处置不串数据', async () => {
    const fixture = await seedCandidate();
    await seedTask(fixture, { status: 'succeeded', currentStep: 'execute_continuity_review' });

    const oldRunId = await seedRun(fixture, {
      status: 'succeeded',
      passed: false,
      ageSeconds: 3600,
      issues: [
        {
          severity: 'high',
          category: 'knowledge',
          evidence: '旧 run 的问题。',
          explanation: '旧说明。',
          suggestion: '旧建议。',
        },
      ],
    });
    const [oldIssueId] = await issueIdsOf(oldRunId);
    await seedDisposition(fixture, {
      issueId: oldIssueId as string,
      runId: oldRunId,
      decision: 'handled',
    });

    const latestRunId = await seedRun(fixture, {
      status: 'succeeded',
      passed: false,
      ageSeconds: 0,
      issues: [
        {
          severity: 'low',
          category: 'foreshadow',
          evidence: '最新 run 的问题。',
          explanation: '新说明。',
          suggestion: '新建议。',
        },
      ],
    });
    const [latestIssueId] = await issueIdsOf(latestRunId);

    const review = reviewOf(await fetchContinuity(fixture));

    expect(review.run?.id).toBe(latestRunId);
    expect(review.run?.issues).toHaveLength(1);
    expect(review.run?.issues[0]).toMatchObject({ id: latestIssueId, disposition: null });
  });
});
