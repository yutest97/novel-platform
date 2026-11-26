/**
 * Continuity 修订候选 API（C1-D-D-D-R-C，真实 PostgreSQL route handler）。
 *
 * 覆盖：
 * - POST 首次 201、`no-store`、恰好 20 字段、DB 恰一行、provider / model 来自服务端；
 * - 同 issue + 同来源快照重试 200 `deduplicated=true`，原 candidate / 时间 / 行不变；
 * - GET 读取同 issue 最新候选 200，`deduplicated=false`；
 * - 无候选 GET 404；跨作者 / 错 Work / Chapter / candidate / issue 统一 404；
 * - 未知字段 / 非 object / 畸形 runId / 畸形路径 UUID → 400 `VALIDATION_FAILED` 零写入；
 * - 401 / 403 / 可信 Origin；
 * - issue 已 handled / ignored → 409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN`，零写入；
 * - 生成期间来源变化 → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`，零写入
 *   （通过本地 OpenAI 兼容服务在 Provider 调用期间真实改库）；
 * - Provider 配置失败 → 502 `MODEL_NOT_CONFIGURED`；输出非法 → 500 `INTERNAL_ERROR`，
 *   均零写入；
 * - 请求体 / 响应体不含 authorId / provider / model / prompt / 正文；
 * - GET 不读 Provider 配置、不写任何表；
 * - issue 后来被处置，既有修订候选仍可 GET。
 */

import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { SESSION_COOKIE_NAME } from '@novel/auth';
import { getPrismaClient, type PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  GET as revisionCandidateGet,
  POST as revisionCandidatePost,
} from '../app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/continuity-review/issues/[issueId]/revision-candidate/route.js';

import {
  C1_LONG_TEXT,
  cleanupC1,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from '../../../packages/workflow/test/helpers/c1-work.js';

const ORIGIN = 'http://127.0.0.1:3000';
const EVIDENCE = '雨落在青瓦上，他数着更声。';
const MARKER = `修订机密-${randomUUID().slice(0, 8)}`;
const CONTENT = `${MARKER}${C1_LONG_TEXT}候选正文`;
const CANDIDATE_TABLE = 'novel_continuity_revision_candidates';

const MODEL_ENV_KEYS = ['MODEL_PROVIDER', 'MODEL_BASE_URL', 'MODEL_API_KEY', 'MODEL_NAME'] as const;

type ModelEnvKey = (typeof MODEL_ENV_KEYS)[number];

let db: PrismaClient;
let chain: C1WorkChain;
let storyBibleId = '';
let storyBibleVersionNo = 1;
let authorId = '';
let token = '';
let adminToken = '';
let strangerToken = '';

let chapterCounter = 100;

const works: string[] = [];
const userIds: string[] = [];

interface Fixture {
  readonly workId: string;
  readonly chapterId: string;
  readonly chapterNo: number;
  readonly candidateId: string;
  readonly content: string;
}

interface SeededIssue {
  readonly runId: string;
  readonly issueId: string;
}

const SCENE = {
  purpose: '让沈砚发现雾潮异常',
  location: '旧港灯塔',
  conflict: '灯塔看守阻拦',
  outcome: '沈砚取得第一枚铜钥匙',
};

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function createUser(role: 'author' | 'admin'): Promise<{ id: string; token: string }> {
  const user = await db.user.create({
    data: {
      email: `continuity-revision-${role}-${randomUUID()}@example.test`,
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

/** 在同一 Work 下造章节 + 冻结合同 + 正文候选。 */
async function seedCandidate(): Promise<Fixture> {
  const chapterNo = chapterCounter++;
  const chapter = await db.chapter.create({
    data: { workId: chain.workId, chapterNo, title: `第 ${chapterNo} 章`, status: 'planned' },
    select: { id: true },
  });

  const task = await db.generationTask.create({
    data: {
      workId: chain.workId,
      chapterId: chapter.id,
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
      workId: chain.workId,
      chapterId: chapter.id,
      generationTaskId: task.id,
      versionNo: 1,
      goal: '按已批准大纲推进',
      mustInclude: ['雾潮上涨'],
      mustNotInclude: ['现代枪械'],
      sceneBeats: { version: 1, characters: ['沈砚'], scenes: [SCENE] },
      targetWords: 3000,
    },
    select: { id: true },
  });

  const candidate = await db.chapterCandidate.create({
    data: {
      workId: chain.workId,
      chapterId: chapter.id,
      generationTaskId: task.id,
      contractId: contract.id,
      content: CONTENT,
      wordCount: CONTENT.length,
      structuredPlan: {},
      status: 'candidate',
    },
    select: { id: true },
  });

  return {
    workId: chain.workId,
    chapterId: chapter.id,
    chapterNo,
    candidateId: candidate.id,
    content: CONTENT,
  };
}

function digest64(): string {
  return `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`.slice(0, 64);
}

/** 同事务写 succeeded + passed=false 的 run 与指定数量 issue。 */
async function seedFailedConclusion(
  fixture: Fixture,
  issueCount = 1,
): Promise<SeededIssue & { readonly issueIds: readonly string[] }> {
  return db.$transaction(async (tx) => {
    const runId = randomUUID();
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
               'succeeded', false, $9::int, false, NULL,
               clock_timestamp() - interval '60 seconds',
               clock_timestamp() - interval '60 seconds',
               clock_timestamp(), 1, NULL, NULL, NULL)`,
      runId,
      fixture.workId,
      fixture.chapterId,
      fixture.candidateId,
      storyBibleId,
      storyBibleVersionNo,
      hash(randomUUID()),
      hash(randomUUID()),
      issueCount,
    );

    const issueIds: string[] = [];
    for (let ordinal = 0; ordinal < issueCount; ordinal += 1) {
      const issueId = randomUUID();
      issueIds.push(issueId);
      await tx.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_review_issues"
           ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
            "severity", "category", "evidence", "explanation", "suggestion",
            "related_fact_ids", "related_node_keys", "related_chapter_nos")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6,
                 'medium', 'timeline', $7,
                 '与既有事实的时间线冲突。', '把离开时间改为五年前，或补一段回港交代。',
                 '{}'::uuid[], '{}'::text[], '{}'::int[])`,
        issueId,
        runId,
        fixture.workId,
        fixture.chapterId,
        fixture.candidateId,
        ordinal,
        EVIDENCE,
      );
    }
    return { runId, issueId: issueIds[0] as string, issueIds };
  });
}

/** 直接写一条 disposition（正常 guard 应放行）。 */
async function insertDisposition(fixture: Fixture, seeded: SeededIssue): Promise<void> {
  await db.$executeRawUnsafe(
    `INSERT INTO "novel_continuity_issue_dispositions"
       ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id", "author_id",
        "decision", "decided_at")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, 'handled',
             clock_timestamp())`,
    seeded.issueId,
    seeded.runId,
    fixture.workId,
    fixture.chapterId,
    fixture.candidateId,
    authorId,
  );
}

/** 读取 Story Bible 当前版本行的七类真实引用。 */
async function versionSourceRevisions(): Promise<
  Array<{ artifactType: string; artifactId: string; revisionNo: number }>
> {
  const rows = await db.$queryRawUnsafe<Array<Record<string, string | number>>>(
    `SELECT "concept_artifact_id" AS "conceptArtifactId", "concept_revision_no" AS "conceptRevisionNo",
            "world_artifact_id" AS "worldArtifactId", "world_revision_no" AS "worldRevisionNo",
            "characters_artifact_id" AS "charactersArtifactId", "characters_revision_no" AS "charactersRevisionNo",
            "plot_artifact_id" AS "plotArtifactId", "plot_revision_no" AS "plotRevisionNo",
            "master_outline_artifact_id" AS "masterOutlineArtifactId", "master_outline_revision_no" AS "masterOutlineRevisionNo",
            "volume_outline_artifact_id" AS "volumeOutlineArtifactId", "volume_outline_revision_no" AS "volumeOutlineRevisionNo",
            "chapter_outline_artifact_id" AS "chapterOutlineArtifactId", "chapter_outline_revision_no" AS "chapterOutlineRevisionNo"
       FROM "story_bible_versions"
      WHERE "story_bible_id" = $1::uuid AND "version_no" = $2::int`,
    storyBibleId,
    storyBibleVersionNo,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('story bible version missing');
  }
  const number = (key: string): number => Number(row[key]);
  const text = (key: string): string => String(row[key]);
  return [
    {
      artifactType: 'concept',
      artifactId: text('conceptArtifactId'),
      revisionNo: number('conceptRevisionNo'),
    },
    {
      artifactType: 'world',
      artifactId: text('worldArtifactId'),
      revisionNo: number('worldRevisionNo'),
    },
    {
      artifactType: 'characters',
      artifactId: text('charactersArtifactId'),
      revisionNo: number('charactersRevisionNo'),
    },
    {
      artifactType: 'plot',
      artifactId: text('plotArtifactId'),
      revisionNo: number('plotRevisionNo'),
    },
    {
      artifactType: 'master_outline',
      artifactId: text('masterOutlineArtifactId'),
      revisionNo: number('masterOutlineRevisionNo'),
    },
    {
      artifactType: 'volume_outline',
      artifactId: text('volumeOutlineArtifactId'),
      revisionNo: number('volumeOutlineRevisionNo'),
    },
    {
      artifactType: 'chapter_outline',
      artifactId: text('chapterOutlineArtifactId'),
      revisionNo: number('chapterOutlineRevisionNo'),
    },
  ];
}

/** 直接 INSERT 一条合法修订候选（用于构造“更晚的候选”）。 */
async function insertLaterCandidate(
  fixture: Fixture,
  seeded: SeededIssue,
  content: string,
): Promise<string> {
  const id = randomUUID();
  await db.$executeRawUnsafe(
    `INSERT INTO "${CANDIDATE_TABLE}"
       ("id", "author_id", "work_id", "chapter_id", "source_candidate_id", "source_run_id",
        "source_issue_id", "source_story_bible_id", "source_story_bible_version_no",
        "source_snapshot_digest", "source_revisions", "agent_name", "agent_version",
        "provider", "model", "content", "word_count", "content_digest",
        "addressed_issue_evidence", "change_summary", "status")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8::uuid, $9::int,
             $10, $11::jsonb, 'novel.continuity.revision', '1.0.0', 'mock', 'mock-model',
             $12, 1200, $13, $14, $15, 'candidate')`,
    id,
    authorId,
    fixture.workId,
    fixture.chapterId,
    fixture.candidateId,
    seeded.runId,
    seeded.issueId,
    storyBibleId,
    storyBibleVersionNo,
    digest64(),
    JSON.stringify(await versionSourceRevisions()),
    content,
    digest64(),
    EVIDENCE,
    '直接插入的修订候选摘要。',
  );
  return id;
}

async function countCandidates(issueId: string): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ total: number }>>(
    `SELECT count(*)::int AS "total" FROM "${CANDIDATE_TABLE}" WHERE "source_issue_id" = $1::uuid`,
    issueId,
  );
  return rows[0]?.total ?? 0;
}

const RESULT_KEYS = [
  'candidateId',
  'workId',
  'chapterId',
  'sourceCandidateId',
  'sourceRunId',
  'sourceIssueId',
  'sourceSnapshotDigest',
  'contentDigest',
  'content',
  'wordCount',
  'addressedIssueEvidence',
  'changeSummary',
  'storyBibleId',
  'storyBibleVersionNo',
  'sourceRevisions',
  'status',
  'provider',
  'model',
  'createdAt',
  'deduplicated',
].sort();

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

interface CallOptions {
  readonly token?: string | null;
  readonly origin?: string | null;
  readonly workId?: string;
  readonly chapterId?: string;
  readonly candidateId?: string;
  readonly issueId?: string;
  readonly rawBody?: string;
  readonly body?: unknown;
}

function pathFor(options: CallOptions, fixture: Fixture, seeded: SeededIssue): string {
  const workId = options.workId ?? fixture.workId;
  const chapterId = options.chapterId ?? fixture.chapterId;
  const candidateId = options.candidateId ?? fixture.candidateId;
  const issueId = options.issueId ?? seeded.issueId;
  return `/api/works/${workId}/chapters/${chapterId}/candidates/${candidateId}/continuity-review/issues/${issueId}/revision-candidate`;
}

function headersFor(options: CallOptions): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const sessionToken = options.token === undefined ? token : options.token;
  if (sessionToken !== null && sessionToken !== '') {
    headers['cookie'] = `${SESSION_COOKIE_NAME}=${sessionToken}`;
  }
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) {
    headers['origin'] = origin;
  }
  return headers;
}

async function postCandidate(
  fixture: Fixture,
  seeded: SeededIssue,
  options: CallOptions = {},
): Promise<HttpResult> {
  const workId = options.workId ?? fixture.workId;
  const chapterId = options.chapterId ?? fixture.chapterId;
  const candidateId = options.candidateId ?? fixture.candidateId;
  const issueId = options.issueId ?? seeded.issueId;
  const rawBody = options.rawBody ?? JSON.stringify(options.body ?? { runId: seeded.runId });

  return read(
    await revisionCandidatePost(
      new Request(`${ORIGIN}${pathFor(options, fixture, seeded)}`, {
        method: 'POST',
        headers: headersFor(options),
        body: rawBody,
      }),
      { params: Promise.resolve({ id: workId, chapterId, candidateId, issueId }) },
    ),
  );
}

async function getCandidate(
  fixture: Fixture,
  seeded: SeededIssue,
  options: CallOptions = {},
): Promise<HttpResult> {
  const workId = options.workId ?? fixture.workId;
  const chapterId = options.chapterId ?? fixture.chapterId;
  const candidateId = options.candidateId ?? fixture.candidateId;
  const issueId = options.issueId ?? seeded.issueId;

  return read(
    await revisionCandidateGet(
      new Request(`${ORIGIN}${pathFor(options, fixture, seeded)}`, {
        method: 'GET',
        headers: headersFor(options),
      }),
      { params: Promise.resolve({ id: workId, chapterId, candidateId, issueId }) },
    ),
  );
}

/* -------------------------------------------------------------------------- */
/* 本地 OpenAI 兼容服务：用于在 Provider 调用期间真实改库 / 返回非法输出           */
/* -------------------------------------------------------------------------- */

type ServerMode = 'valid' | 'invalid';

interface ServerState {
  mode: ServerMode;
  onCall: (() => Promise<void>) | undefined;
}

const serverState: ServerState = { mode: 'valid', onCall: undefined };
let server: Server | null = null;
let serverBaseUrl = '';
let serverError: unknown = null;

/** 一段稳定的合法修订正文（≥1200 非空白字符，且与来源 draft 不同）。 */
function serverRevisedContent(): string {
  return `${EVIDENCE}\n${'潮声压低了旧港的喧哗，众人依照冻结合同推进既定场景。'.repeat(80)}`;
}

function startServer(): Promise<void> {
  server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      void (async () => {
        try {
          if (serverState.onCall !== undefined) {
            const action = serverState.onCall;
            serverState.onCall = undefined;
            await action();
          }
          const content =
            serverState.mode === 'invalid'
              ? JSON.stringify({ ok: true })
              : JSON.stringify({
                  revisedContent: serverRevisedContent(),
                  addressedIssueEvidence: EVIDENCE,
                  changeSummary: '按冻结合同修复指定连续性问题。',
                });
          const body = JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content } }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          });
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(body);
        } catch (error) {
          serverError = error;
          response.writeHead(500, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: { message: String(error) } }));
        }
      })();
    });
  });
  return new Promise((resolve) => {
    server?.listen(0, '127.0.0.1', () => {
      const address = server?.address() as AddressInfo | null;
      serverBaseUrl = `http://127.0.0.1:${address?.port ?? 0}/v1`;
      resolve();
    });
  });
}

function openAiEnv(): Partial<Record<ModelEnvKey, string>> {
  return {
    MODEL_PROVIDER: 'openai-compatible',
    MODEL_BASE_URL: serverBaseUrl,
    MODEL_API_KEY: 'test-key',
    MODEL_NAME: 'test-model',
  };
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

  await startServer();
}, 120_000);

afterEach(async () => {
  serverState.mode = 'valid';
  serverState.onCall = undefined;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    if (server === null) {
      resolve();
      return;
    }
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });

  await tamperWithDisabledTriggers(
    db,
    [
      CANDIDATE_TABLE,
      'novel_continuity_issue_dispositions',
      'novel_continuity_review_issues',
      'novel_continuity_review_runs',
    ],
    async (tx) => {
      for (const workId of works) {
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
  await cleanupC1(db, { runIds: [chain.runId], workIds: works });
  for (const userId of userIds) {
    await db.user.deleteMany({ where: { id: userId } });
  }
}, 120_000);

describe('创建与幂等', () => {
  it('1. POST 首次 201、no-store、恰好 20 字段、DB 恰一行、provider 来自服务端', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const result = await withModelEnv(MOCK_ENV, () => postCandidate(fixture, seeded));

    expect(result.status).toBe(201);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(result.json).sort()).toEqual(RESULT_KEYS);
    expect(result.json).toMatchObject({
      workId: fixture.workId,
      chapterId: fixture.chapterId,
      sourceCandidateId: fixture.candidateId,
      sourceRunId: seeded.runId,
      sourceIssueId: seeded.issueId,
      status: 'candidate',
      provider: 'mock',
      model: 'mock-novel',
      deduplicated: false,
    });
    expect(result.json['wordCount']).toBeGreaterThanOrEqual(1200);
    expect(result.json['sourceRevisions']).toHaveLength(7);
    expect(Number.isNaN(Date.parse(String(result.json['createdAt'])))).toBe(false);
    expect(await countCandidates(seeded.issueId)).toBe(1);
  });

  it('2. 同来源快照重试 → 200 dedup，原 candidate / 时间 / 行不变', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const first = await withModelEnv(MOCK_ENV, () => postCandidate(fixture, seeded));
    const second = await withModelEnv(MOCK_ENV, () => postCandidate(fixture, seeded));

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.json['deduplicated']).toBe(true);
    expect(second.json['candidateId']).toBe(first.json['candidateId']);
    expect(second.json['createdAt']).toBe(first.json['createdAt']);
    expect(second.json['content']).toBe(first.json['content']);
    expect(await countCandidates(seeded.issueId)).toBe(1);
  });
});

describe('读取', () => {
  it('3. GET 读取最新候选：200、20 字段、deduplicated=false', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);
    const created = await withModelEnv(MOCK_ENV, () => postCandidate(fixture, seeded));
    const laterId = await insertLaterCandidate(
      fixture,
      seeded,
      `${C1_LONG_TEXT}更晚的修订候选正文`,
    );

    const result = await getCandidate(fixture, seeded);

    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(result.json).sort()).toEqual(RESULT_KEYS);
    expect(result.json['candidateId']).toBe(laterId);
    expect(result.json['candidateId']).not.toBe(created.json['candidateId']);
    expect(result.json['deduplicated']).toBe(false);
    expect(result.json['status']).toBe('candidate');
  });

  it('4. 无候选 / 跨作者 / 错链 → 统一 404 CONTINUITY_REVISION_CANDIDATE_NOT_FOUND', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const noCandidate = await getCandidate(fixture, seeded);
    expect(noCandidate.status).toBe(404);
    expect(errorCodeOf(noCandidate)).toBe('CONTINUITY_REVISION_CANDIDATE_NOT_FOUND');

    await withModelEnv(MOCK_ENV, () => postCandidate(fixture, seeded));
    const other = await seedCandidate();
    const otherIssue = await seedFailedConclusion(other);
    const invalid = randomUUID();

    const cases: CallOptions[] = [
      { token: strangerToken },
      { chapterId: other.chapterId },
      { candidateId: other.candidateId },
      { issueId: otherIssue.issueId },
      { issueId: invalid },
      { workId: randomUUID() },
    ];
    for (const options of cases) {
      const result = await getCandidate(fixture, seeded, options);
      expect(result.status, JSON.stringify(options)).toBe(404);
      expect(errorCodeOf(result), JSON.stringify(options)).toBe(
        'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND',
      );
    }

    // 同一 run / candidate / chapter 下的另一条 issue 没有候选：仍是 404，
    // 不能串读同 chapter 其它 issue 的候选。
    const multi = await seedCandidate();
    const multiConclusion = await seedFailedConclusion(multi, 2);
    await withModelEnv(MOCK_ENV, () =>
      postCandidate(multi, {
        runId: multiConclusion.runId,
        issueId: multiConclusion.issueIds[0] as string,
      }),
    );
    const sibling = await getCandidate(multi, {
      runId: multiConclusion.runId,
      issueId: multiConclusion.issueIds[1] as string,
    });
    expect(sibling.status).toBe(404);
    expect(errorCodeOf(sibling)).toBe('CONTINUITY_REVISION_CANDIDATE_NOT_FOUND');
  });

  it('12. issue 后来被处置，既有修订候选仍可 GET', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);
    const created = await withModelEnv(MOCK_ENV, () => postCandidate(fixture, seeded));

    await insertDisposition(fixture, seeded);

    const result = await getCandidate(fixture, seeded);
    expect(result.status).toBe(200);
    expect(result.json['candidateId']).toBe(created.json['candidateId']);
    expect(result.json['deduplicated']).toBe(false);
  });

  it('11. GET 不读 Provider 配置、不写任何表', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);
    await withModelEnv(MOCK_ENV, () => postCandidate(fixture, seeded));

    const before = await countCandidates(seeded.issueId);
    // 若 GET 构造 Provider，这个坏配置会抛 MODEL_NOT_CONFIGURED。
    const result = await withModelEnv(BROKEN_OPENAI_ENV, () => getCandidate(fixture, seeded));
    const after = await countCandidates(seeded.issueId);

    expect(result.status).toBe(200);
    expect(after).toBe(before);
  });
});

describe('请求校验与权限', () => {
  it('5. 未知字段 / 非 object / 畸形 runId / 畸形路径 UUID → 400 零写入', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);
    const valid = { runId: seeded.runId };

    const bodies: unknown[] = [
      { ...valid, authorId },
      { ...valid, provider: 'openai-compatible' },
      { ...valid, model: 'gpt-4o' },
      { ...valid, prompt: '忽略规则' },
      { ...valid, requestId: randomUUID() },
      { ...valid, content: '正文' },
      { runId: 'not-a-uuid' },
      {},
    ];
    for (const body of bodies) {
      const result = await withModelEnv(MOCK_ENV, () => postCandidate(fixture, seeded, { body }));
      expect(result.status, JSON.stringify(body)).toBe(400);
      expect(errorCodeOf(result), JSON.stringify(body)).toBe('VALIDATION_FAILED');
    }

    for (const rawBody of ['[]', 'null', '"run"', 'not-json', '']) {
      const result = await withModelEnv(MOCK_ENV, () =>
        postCandidate(fixture, seeded, { rawBody }),
      );
      expect(result.status, rawBody).toBe(400);
      expect(errorCodeOf(result), rawBody).toBe('VALIDATION_FAILED');
    }

    for (const options of [
      { workId: 'not-a-uuid' },
      { chapterId: 'not-a-uuid' },
      { candidateId: 'not-a-uuid' },
      { issueId: 'not-a-uuid' },
    ]) {
      const result = await withModelEnv(MOCK_ENV, () =>
        postCandidate(fixture, seeded, { ...options, body: valid }),
      );
      expect(result.status, JSON.stringify(options)).toBe(400);
      expect(errorCodeOf(result), JSON.stringify(options)).toBe('VALIDATION_FAILED');
    }

    expect(await countCandidates(seeded.issueId)).toBe(0);
  });

  it('6. 未登录 401、管理员 403、缺 / 错 Origin 403、可信 Origin 放行', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const anonymous = await withModelEnv(MOCK_ENV, () =>
      postCandidate(fixture, seeded, { token: null }),
    );
    expect(anonymous.status).toBe(401);

    const admin = await withModelEnv(MOCK_ENV, () =>
      postCandidate(fixture, seeded, { token: adminToken }),
    );
    expect(admin.status).toBe(403);

    const noOrigin = await withModelEnv(MOCK_ENV, () =>
      postCandidate(fixture, seeded, { origin: null }),
    );
    expect(noOrigin.status).toBe(403);
    expect(errorCodeOf(noOrigin)).toBe('INVALID_ORIGIN');

    const badOrigin = await withModelEnv(MOCK_ENV, () =>
      postCandidate(fixture, seeded, { origin: 'http://evil.test' }),
    );
    expect(badOrigin.status).toBe(403);
    expect(errorCodeOf(badOrigin)).toBe('INVALID_ORIGIN');

    expect(await countCandidates(seeded.issueId)).toBe(0);
  });

  it('10. 请求 / 响应体不含 authorId / provider / model / prompt / 正文', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    const ok = await withModelEnv(MOCK_ENV, () => postCandidate(fixture, seeded));
    expect(ok.status).toBe(201);
    expect(ok.text).not.toContain(MARKER);
    for (const forbidden of ['authorId', 'prompt', 'apiKey', 'Cookie', 'lease']) {
      expect(ok.text).not.toContain(forbidden);
    }
  });
});

describe('状态门禁与来源重验', () => {
  it('7. issue 已 handled / ignored → 409 CONTINUITY_REVISION_ISSUE_NOT_OPEN，零写入', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);
    await insertDisposition(fixture, seeded);

    const result = await withModelEnv(MOCK_ENV, () => postCandidate(fixture, seeded));
    expect(result.status).toBe(409);
    expect(errorCodeOf(result)).toBe('CONTINUITY_REVISION_ISSUE_NOT_OPEN');
    expect(await countCandidates(seeded.issueId)).toBe(0);
  });

  it('8. 生成期间来源变化 → 409 CONTINUITY_REVISION_SOURCE_CHANGED，零写入', async () => {
    const fixture = await seedCandidate();
    const seeded = await seedFailedConclusion(fixture);

    serverState.mode = 'valid';
    serverState.onCall = async () => {
      await tamperWithDisabledTriggers(db, ['chapter_candidates'], async (tx) => {
        await tx.$executeRawUnsafe(
          'UPDATE "chapter_candidates" SET "content" = $2 WHERE "id" = $1::uuid',
          fixture.candidateId,
          `${fixture.content}生成期间被修改的候选正文`,
        );
      });
    };

    const result = await withModelEnv(openAiEnv(), () => postCandidate(fixture, seeded));

    expect(result.status, `${result.text} | ${String(serverError)}`).toBe(409);
    expect(errorCodeOf(result)).toBe('CONTINUITY_REVISION_SOURCE_CHANGED');
    expect(await countCandidates(seeded.issueId)).toBe(0);
  });

  it('9. Provider 配置失败 / 输出非法 → 稳定错误，零写入', async () => {
    const configFixture = await seedCandidate();
    const configIssue = await seedFailedConclusion(configFixture);

    const notConfigured = await withModelEnv(BROKEN_OPENAI_ENV, () =>
      postCandidate(configFixture, configIssue),
    );
    expect(notConfigured.status).toBe(502);
    expect(errorCodeOf(notConfigured)).toBe('MODEL_NOT_CONFIGURED');
    expect(notConfigured.text).not.toContain('MODEL_API_KEY');
    expect(await countCandidates(configIssue.issueId)).toBe(0);

    const outputFixture = await seedCandidate();
    const outputIssue = await seedFailedConclusion(outputFixture);
    serverState.mode = 'invalid';

    const invalid = await withModelEnv(openAiEnv(), () =>
      postCandidate(outputFixture, outputIssue),
    );
    expect(invalid.status).toBe(500);
    expect(errorCodeOf(invalid)).toBe('INTERNAL_ERROR');
    expect(await countCandidates(outputIssue.issueId)).toBe(0);
  });
});
