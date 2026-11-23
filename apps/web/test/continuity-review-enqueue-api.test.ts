/**
 * Continuity review 显式入队 API（C1-D-D-D-N，真实 PostgreSQL route handler）。
 *
 * 覆盖：
 * - 首次创建 201 `{ taskId, created: true }`，taskType / chapter / provider /
 *   model / inputSnapshot 正确；
 * - 同 requestId 重试 200 `created=false`、同 taskId、无新任务；
 * - malformed JSON / 空 body / 未知字段 / requestId 非 UUID / 超长 body → 400
 *   且零写入；
 * - 路径 UUID 非法 → 400 且零写入；
 * - 未登录 401、管理员 403、缺 Origin 403；
 * - 跨作者 Work / 跨章节 / 跨作品 Candidate → 统一安全 404；
 * - Candidate 被 adopted 后首次 requestId → 404；
 * - 同 requestId 不同 candidate fingerprint → 409 `TASK_REQUEST_CONFLICT`；
 * - Provider 配置不可用 → 稳定 502，不创建任务；
 * - 响应与数据库 snapshot 不含正文 / prompt / Key / 租约 / Worker；
 * - 入队不调 Provider、不写 run / issue / 日志 / 上下文 / 审计。
 */

import { createHash, randomUUID } from 'node:crypto';

import { SESSION_COOKIE_NAME } from '@novel/auth';
import { getPrismaClient, type PrismaClient } from '@novel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { POST as continuityPost } from '../app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/continuity-review/route.js';

import {
  cleanupC1,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from '../../../packages/workflow/test/helpers/c1-work.js';

const ORIGIN = 'http://127.0.0.1:3000';
const MARKER = `入队机密-${randomUUID().slice(0, 8)}`;
const CONTENT = `${MARKER}，风从演武场尽头吹来。${'他握紧了手中的剑。'.repeat(160)}`;

const MODEL_ENV_KEYS = ['MODEL_PROVIDER', 'MODEL_BASE_URL', 'MODEL_API_KEY', 'MODEL_NAME'] as const;

type ModelEnvKey = (typeof MODEL_ENV_KEYS)[number];

let db: PrismaClient;
let chain: C1WorkChain;
let authorId = '';
let token = '';
let adminToken = '';
let strangerWorkId = '';
let strangerChapterId = '';

let chapterCounter = 1;

const works: string[] = [];
const userIds: string[] = [];

interface Fixture {
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function createUser(role: 'author' | 'admin'): Promise<{ id: string; token: string }> {
  const user = await db.user.create({
    data: {
      email: `continuity-enqueue-${role}-${randomUUID()}@example.test`,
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
  options: { readonly workId?: string; readonly chapterId?: string } = {},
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
      status: 'candidate',
    },
    select: { id: true },
  });

  return { workId, chapterId, candidateId: candidate.id };
}

async function countReviewTasks(workId: string): Promise<number> {
  return db.generationTask.count({ where: { workId, taskType: 'continuity.review' } });
}

interface SideEffects {
  readonly runs: number;
  readonly issues: number;
  readonly contexts: number;
  readonly logs: number;
  readonly audits: number;
}

/** 与具体作品相关的副作用快照（不含任务本身）。 */
async function sideEffects(workId: string): Promise<SideEffects> {
  const [runs, issues, contexts, logs, audits] = await Promise.all([
    db.$queryRawUnsafe<Array<{ total: number }>>(
      'SELECT count(*)::int AS "total" FROM "novel_continuity_review_runs" WHERE "work_id" = $1::uuid',
      workId,
    ),
    db.$queryRawUnsafe<Array<{ total: number }>>(
      'SELECT count(*)::int AS "total" FROM "novel_continuity_review_issues" WHERE "work_id" = $1::uuid',
      workId,
    ),
    db.taskContext.count(),
    db.llmCallLog.count({ where: { task: { workId } } }),
    db.auditLog.count(),
  ]);
  return {
    runs: runs[0]?.total ?? 0,
    issues: issues[0]?.total ?? 0,
    contexts,
    logs,
    audits,
  };
}

async function withModelEnv<T>(
  env: Partial<Record<ModelEnvKey, string>>,
  run: () => Promise<T>,
): Promise<T> {
  const backup = new Map<ModelEnvKey, string | undefined>(
    MODEL_ENV_KEYS.map((key) => [key, process.env[key]]),
  );
  try {
    for (const key of MODEL_ENV_KEYS) {
      const value = env[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    return await run();
  } finally {
    for (const key of MODEL_ENV_KEYS) {
      const value = backup.get(key);
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

const MOCK_ENV = { MODEL_PROVIDER: 'mock' } as const;
const BROKEN_OPENAI_ENV = { MODEL_PROVIDER: 'openai-compatible' } as const;

function postRequest(
  path: string,
  rawBody: string,
  options: { token?: string | null; origin?: string | null } = {},
): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const sessionToken = options.token === undefined ? token : options.token;
  if (sessionToken !== null && sessionToken !== '') {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${sessionToken}`;
  }
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) {
    headers['origin'] = origin;
  }
  return new Request(`${ORIGIN}${path}`, { method: 'POST', headers, body: rawBody });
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

async function enqueue(
  fixture: Fixture,
  rawBody: string,
  options: {
    readonly token?: string | null;
    readonly origin?: string | null;
    readonly workId?: string;
    readonly chapterId?: string;
    readonly candidateId?: string;
  } = {},
): Promise<HttpResult> {
  const workId = options.workId ?? fixture.workId;
  const chapterId = options.chapterId ?? fixture.chapterId;
  const candidateId = options.candidateId ?? fixture.candidateId;
  const path = `/api/works/${workId}/chapters/${chapterId}/candidates/${candidateId}/continuity-review`;
  return read(
    await continuityPost(
      postRequest(path, rawBody, {
        ...(options.token === undefined ? {} : { token: options.token }),
        ...(options.origin === undefined ? {} : { origin: options.origin }),
      }),
      { params: Promise.resolve({ id: workId, chapterId, candidateId }) },
    ),
  );
}

function enqueueJson(
  fixture: Fixture,
  body: unknown,
  options: Parameters<typeof enqueue>[2] = {},
): Promise<HttpResult> {
  return enqueue(fixture, JSON.stringify(body), options);
}

function errorCode(result: HttpResult): string {
  return (result.json['error'] as { code: string }).code;
}

beforeAll(async () => {
  db = getPrismaClient();

  const author = await createUser('author');
  authorId = author.id;
  token = author.token;
  adminToken = (await createUser('admin')).token;
  const stranger = await createUser('author');

  chain = await seedC1Work(db, authorId);
  works.push(chain.workId);

  strangerWorkId = await createWork(stranger.id, '入队-他人作品');
  strangerChapterId = await createChapter(strangerWorkId, 1);
}, 120_000);

afterAll(async () => {
  await cleanupC1(db, { runIds: [chain.runId], workIds: works });
  for (const userId of userIds) {
    await db.user.deleteMany({ where: { id: userId } });
  }
}, 120_000);

describe('首次创建与幂等', () => {
  it('合法请求 → 201，任务字段正确且只返回 taskId / created', async () => {
    const fixture = await seedCandidate();
    const requestId = randomUUID();
    const before = await sideEffects(fixture.workId);

    const result = await withModelEnv(MOCK_ENV, () => enqueueJson(fixture, { requestId }));

    expect(result.status).toBe(201);
    expect(Object.keys(result.json).sort()).toEqual(['created', 'taskId']);
    expect(result.json['created']).toBe(true);
    expect(result.headers.get('cache-control')).toBe('no-store');

    const taskId = result.json['taskId'];
    expect(typeof taskId).toBe('string');
    const task = await db.generationTask.findUniqueOrThrow({
      where: { id: taskId as string },
      select: {
        id: true,
        workId: true,
        chapterId: true,
        requestId: true,
        taskType: true,
        status: true,
        provider: true,
        model: true,
        inputSnapshot: true,
        lockedBy: true,
        leaseUntil: true,
      },
    });
    expect(task).toMatchObject({
      workId: fixture.workId,
      chapterId: fixture.chapterId,
      requestId,
      taskType: 'continuity.review',
      status: 'queued',
      provider: 'mock',
      model: 'mock-model',
      inputSnapshot: { candidateId: fixture.candidateId },
      lockedBy: null,
      leaseUntil: null,
    });

    // 只创建任务：不写 run / issue / 上下文 / 日志 / 审计
    expect(await sideEffects(fixture.workId)).toEqual(before);
    expect(await countReviewTasks(fixture.workId)).toBe(1);
  });

  it('同 requestId 重试 → 200 created=false、同 taskId、无新任务', async () => {
    const fixture = await seedCandidate();
    const requestId = randomUUID();

    const first = await withModelEnv(MOCK_ENV, () => enqueueJson(fixture, { requestId }));
    const beforeRetry = await countReviewTasks(fixture.workId);
    const second = await withModelEnv(MOCK_ENV, () => enqueueJson(fixture, { requestId }));

    expect(first.status).toBe(201);
    expect(first.json['created']).toBe(true);
    expect(second.status).toBe(200);
    expect(Object.keys(second.json).sort()).toEqual(['created', 'taskId']);
    expect(second.json['created']).toBe(false);
    expect(second.json['taskId']).toBe(first.json['taskId']);
    expect(await countReviewTasks(fixture.workId)).toBe(beforeRetry);
  });

  it('同 requestId 不同 candidate fingerprint → 409 TASK_REQUEST_CONFLICT', async () => {
    const fixture = await seedCandidate();
    const otherCandidate = await seedCandidate({ chapterId: fixture.chapterId });
    const requestId = randomUUID();

    const first = await withModelEnv(MOCK_ENV, () => enqueueJson(fixture, { requestId }));
    expect(first.status).toBe(201);
    const beforeConflict = await countReviewTasks(fixture.workId);

    const conflict = await withModelEnv(MOCK_ENV, () =>
      enqueueJson({ ...fixture, candidateId: otherCandidate.candidateId }, { requestId }),
    );
    expect(conflict.status).toBe(409);
    expect(errorCode(conflict)).toBe('TASK_REQUEST_CONFLICT');
    expect(await countReviewTasks(fixture.workId)).toBe(beforeConflict);
  });
});

describe('请求校验与零写入', () => {
  it('malformed / 空 body / 未知字段 / 非 UUID / 超长 → 400 且零写入', async () => {
    const fixture = await seedCandidate();
    const validId = randomUUID();
    const before = await countReviewTasks(fixture.workId);

    const cases: Array<{ label: string; raw: string }> = [
      { label: '空 body', raw: '' },
      { label: 'malformed JSON', raw: '{' },
      { label: '数组 body', raw: '[]' },
      { label: '缺 requestId', raw: JSON.stringify({}) },
      { label: 'requestId 非 UUID', raw: JSON.stringify({ requestId: 'not-a-uuid' }) },
      { label: 'requestId 非字符串', raw: JSON.stringify({ requestId: 123 }) },
      { label: 'requestId null', raw: JSON.stringify({ requestId: null }) },
      {
        label: '未知 provider 字段',
        raw: JSON.stringify({ requestId: validId, provider: 'openai-compatible' }),
      },
      {
        label: '未知 model 字段',
        raw: JSON.stringify({ requestId: validId, model: 'gpt-4o' }),
      },
      {
        label: '未知 authorId 字段',
        raw: JSON.stringify({ requestId: validId, authorId: randomUUID() }),
      },
      {
        label: '未知 maxChapters 字段',
        raw: JSON.stringify({ requestId: validId, maxChapters: 30 }),
      },
      { label: '超长 body', raw: JSON.stringify({ requestId: 'x'.repeat(9000) }) },
    ];

    for (const item of cases) {
      const result = await withModelEnv(MOCK_ENV, () => enqueue(fixture, item.raw));
      expect(result.status, item.label).toBe(400);
      expect(errorCode(result), item.label).toBe('VALIDATION_FAILED');
    }
    expect(await countReviewTasks(fixture.workId)).toBe(before);
  });

  it('路径 UUID 非法 → 400 且零写入', async () => {
    const fixture = await seedCandidate();
    const body = { requestId: randomUUID() };
    const before = await countReviewTasks(fixture.workId);

    const badWorks = await withModelEnv(MOCK_ENV, () =>
      enqueueJson(fixture, body, { workId: 'not-a-uuid' }),
    );
    const badChapters = await withModelEnv(MOCK_ENV, () =>
      enqueueJson(fixture, body, { chapterId: 'not-a-uuid' }),
    );
    const badCandidates = await withModelEnv(MOCK_ENV, () =>
      enqueueJson(fixture, body, { candidateId: 'not-a-uuid' }),
    );

    for (const result of [badWorks, badChapters, badCandidates]) {
      expect(result.status).toBe(400);
      expect(errorCode(result)).toBe('VALIDATION_FAILED');
    }
    expect(await countReviewTasks(fixture.workId)).toBe(before);
  });

  it('未登录 401、管理员 403、缺 Origin 403，且零写入', async () => {
    const fixture = await seedCandidate();
    const body = { requestId: randomUUID() };
    const before = await countReviewTasks(fixture.workId);

    const anonymous = await withModelEnv(MOCK_ENV, () =>
      enqueueJson(fixture, body, { token: null }),
    );
    expect(anonymous.status).toBe(401);

    const admin = await withModelEnv(MOCK_ENV, () =>
      enqueueJson(fixture, body, { token: adminToken }),
    );
    expect(admin.status).toBe(403);

    const noOrigin = await withModelEnv(MOCK_ENV, () =>
      enqueueJson(fixture, body, { origin: null }),
    );
    expect(noOrigin.status).toBe(403);
    expect(errorCode(noOrigin)).toBe('INVALID_ORIGIN');

    expect(await countReviewTasks(fixture.workId)).toBe(before);
  });
});

describe('归属与状态门禁', () => {
  it('跨作者 Work → 统一安全 404，零写入', async () => {
    const strangerCandidate = await seedCandidate({
      workId: strangerWorkId,
      chapterId: strangerChapterId,
    });

    const crossAuthor = await withModelEnv(MOCK_ENV, () =>
      enqueueJson(strangerCandidate, { requestId: randomUUID() }),
    );
    expect(crossAuthor.status).toBe(404);
    expect(await countReviewTasks(strangerWorkId)).toBe(0);
  });

  it('跨章节 / 跨作品 Candidate → 统一 404，零写入', async () => {
    const fixture = await seedCandidate();
    const otherChapter = await seedCandidate();
    const strangerCandidate = await seedCandidate({
      workId: strangerWorkId,
      chapterId: strangerChapterId,
    });
    const body = { requestId: randomUUID() };
    const before = await countReviewTasks(fixture.workId);
    const beforeStranger = await countReviewTasks(strangerWorkId);

    // 同作品但候选属于另一章节
    const crossChapter = await withModelEnv(MOCK_ENV, () =>
      enqueueJson(fixture, body, { candidateId: otherChapter.candidateId }),
    );
    expect(crossChapter.status).toBe(404);

    // 他人作品里的候选，套用当前作品的路径
    const crossWork = await withModelEnv(MOCK_ENV, () =>
      enqueueJson(fixture, body, { candidateId: strangerCandidate.candidateId }),
    );
    expect(crossWork.status).toBe(404);

    expect(await countReviewTasks(fixture.workId)).toBe(before);
    expect(await countReviewTasks(strangerWorkId)).toBe(beforeStranger);
  });

  it('Candidate 被 adopted 后首次 requestId → 404，零写入', async () => {
    const fixture = await seedCandidate();
    const before = await countReviewTasks(fixture.workId);
    await tamperWithDisabledTriggers(db, ['chapter_candidates'], async (tx) => {
      await tx.$executeRawUnsafe(
        'UPDATE "chapter_candidates" SET "status" = $2 WHERE "id" = $1::uuid',
        fixture.candidateId,
        'adopted',
      );
    });

    const result = await withModelEnv(MOCK_ENV, () =>
      enqueueJson(fixture, { requestId: randomUUID() }),
    );
    expect(result.status).toBe(404);
    expect(await countReviewTasks(fixture.workId)).toBe(before);
  });
});

describe('Provider 配置与脱敏', () => {
  it('Provider 配置不可用 → 稳定 502，不创建任务且不回显 Key', async () => {
    const fixture = await seedCandidate();
    const before = await countReviewTasks(fixture.workId);

    const result = await withModelEnv(BROKEN_OPENAI_ENV, () =>
      enqueueJson(fixture, { requestId: randomUUID() }),
    );
    expect(result.status).toBe(502);
    expect(errorCode(result)).toBe('MODEL_NOT_CONFIGURED');
    expect(result.text).not.toContain('MODEL_API_KEY');
    expect(result.text).not.toContain('MODEL_BASE_URL');
    expect(await countReviewTasks(fixture.workId)).toBe(before);
  });

  it('响应与数据库 snapshot 不含正文 / prompt / Key / 租约 / Worker', async () => {
    const fixture = await seedCandidate();
    const requestId = randomUUID();

    const result = await withModelEnv(MOCK_ENV, () => enqueueJson(fixture, { requestId }));
    expect(result.status).toBe(201);
    for (const forbidden of [
      MARKER,
      '风吹',
      'prompt',
      'apiKey',
      'lease',
      'lockedBy',
      'worker',
      'inputSnapshot',
      'requestId',
    ]) {
      expect(result.text).not.toContain(forbidden);
    }

    const stored = await db.generationTask.findUniqueOrThrow({
      where: { workId_requestId: { workId: fixture.workId, requestId } },
      select: { inputSnapshot: true },
    });
    expect(stored.inputSnapshot).toEqual({ candidateId: fixture.candidateId });
    expect(Object.keys(stored.inputSnapshot as Record<string, unknown>)).toEqual(['candidateId']);
    const snapshotJson = JSON.stringify(stored.inputSnapshot);
    for (const forbidden of [MARKER, 'prompt', 'digest', 'apiKey', 'storyBible', 'messages']) {
      expect(snapshotJson).not.toContain(forbidden);
    }
  });
});
