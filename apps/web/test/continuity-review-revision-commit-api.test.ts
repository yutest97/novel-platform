/**
 * Continuity 修订候选提交 API（C1-D-D-D-R-E-B，真实 PostgreSQL route handler）。
 *
 * 覆盖：
 * - POST 首次 201、`no-store`、恰好 7 字段、DB 新正式版本、来源候选 adopted；
 * - 同修订候选重放 200 `deduplicated=true`，版本 / 审计不增加；
 * - body 恰 `{ runId, revisionCandidateId }`，provider / author / 正文不可提交；
 * - 未知字段 / 非 object / 畸形路径或 body UUID → 400 `VALIDATION_FAILED` 零写入；
 * - 缺 / 错 Origin 403、未登录 401、管理员 403、跨作者 404；
 * - revision / run / issue / source candidate 任一错链 → 404 零写入；
 * - issue 已 handled / ignored 仍可提交（提交不重查 disposition）；
 * - source candidate 已 adopted → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`；
 * - chapter finalized / abandoned → 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`；
 * - 审计失败 → 500 `INTERNAL_ERROR` 且零写入；
 * - 响应不含正文 / marker / provider / model；
 * - R-C GET 与普通 chapter adopt route 回归。
 */

import { randomUUID } from 'node:crypto';

import { SESSION_COOKIE_NAME } from '@novel/auth';
import { getPrismaClient, type PrismaClient } from '@novel/db';
import { adoptChapterCandidate } from '@novel/workflow';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { POST as commitPost } from '../app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/continuity-review/issues/[issueId]/revision-candidate/commit/route.js';
import { GET as revisionCandidateGet } from '../app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/continuity-review/issues/[issueId]/revision-candidate/route.js';
import { POST as adoptPost } from '../app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/adopt/route.js';

import {
  C1_LONG_TEXT,
  cleanupC1,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from '../../../packages/workflow/test/helpers/c1-work.js';

const ORIGIN = 'http://127.0.0.1:3000';
const EVIDENCE = '雨落在青瓦上，他数着更声。';
const MARKER = `提交机密-${randomUUID().slice(0, 8)}`;
const REVISION_CONTENT = `${MARKER}${C1_LONG_TEXT}修订正文`;
const REVISION_TABLE = 'novel_continuity_revision_candidates';

const SCENE = {
  purpose: '让沈砚发现雾潮异常',
  location: '旧港灯塔',
  conflict: '灯塔看守阻拦',
  outcome: '沈砚取得第一枚铜钥匙',
};

let db: PrismaClient;
let chain: C1WorkChain;
let storyBibleId = '';
let storyBibleVersionNo = 1;
let authorId = '';
let token = '';
let adminToken = '';
let strangerToken = '';

let chapterCounter = 500;

const userIds: string[] = [];

interface Fixture {
  readonly chapterId: string;
  readonly candidateId: string;
  readonly candidateIds: readonly string[];
  readonly runId: string;
  readonly issueId: string;
  readonly issueIds: readonly string[];
  readonly revisionCandidateId: string;
}

interface CallOptions {
  readonly token?: string | null;
  readonly origin?: string | null;
  readonly workId?: string;
  readonly chapterId?: string;
  readonly candidateId?: string;
  readonly issueId?: string;
  readonly runId?: string;
  readonly revisionCandidateId?: string;
  readonly rawBody?: string;
  readonly body?: unknown;
}

async function createUser(role: 'author' | 'admin'): Promise<{ id: string; token: string }> {
  const user = await db.user.create({
    data: {
      email: `continuity-revision-commit-${role}-${randomUUID()}@example.test`,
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

function digest64(): string {
  return `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`.slice(0, 64);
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

/** 建章节 + N 个候选 + 一条 succeeded / passed=false run（issueCount 条 issue）。 */
async function seedChapterCandidate(
  options: {
    readonly candidateCount?: number;
    readonly issueCount?: number;
    readonly chapterStatus?: string;
    readonly content?: string;
  } = {},
): Promise<{
  chapterId: string;
  candidateIds: string[];
  runId: string;
  issueIds: string[];
}> {
  const chapter = await db.chapter.create({
    data: {
      workId: chain.workId,
      chapterNo: chapterCounter++,
      title: `第 ${chapterCounter} 章`,
      status: options.chapterStatus ?? 'planned',
    },
    select: { id: true },
  });

  const candidateIds: string[] = [];
  const candidateCount = options.candidateCount ?? 1;
  for (let index = 0; index < candidateCount; index += 1) {
    const task = await db.generationTask.create({
      data: {
        workId: chain.workId,
        chapterId: chapter.id,
        requestId: `draft-${randomUUID()}`,
        inputHash: digest64(),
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
        versionNo: index + 1,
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
        content: options.content ?? `${C1_LONG_TEXT}候选正文-${index}`,
        wordCount: 1200,
        structuredPlan: {},
        status: 'candidate',
      },
      select: { id: true },
    });
    candidateIds.push(candidate.id);
  }

  const runId = randomUUID();
  const issueCount = options.issueCount ?? 1;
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
               'succeeded', false, $9::int, false, NULL,
               clock_timestamp() - interval '60 seconds',
               clock_timestamp() - interval '60 seconds',
               clock_timestamp(), 1, NULL, NULL, NULL)`,
      runId,
      chain.workId,
      chapter.id,
      candidateIds[0],
      storyBibleId,
      storyBibleVersionNo,
      digest64(),
      digest64(),
      issueCount,
    );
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
        chain.workId,
        chapter.id,
        candidateIds[0],
        ordinal,
        EVIDENCE,
      );
    }
  });

  return { chapterId: chapter.id, candidateIds, runId, issueIds };
}

/** 直接 INSERT 一条合法修订候选（R-B guard 会完整校验来源链）。 */
async function insertRevisionCandidate(input: {
  readonly chapterId: string;
  readonly candidateId: string;
  readonly runId: string;
  readonly issueId: string;
  readonly content?: string;
}): Promise<string> {
  const id = randomUUID();
  const content = input.content ?? REVISION_CONTENT;
  await db.$executeRawUnsafe(
    `INSERT INTO "${REVISION_TABLE}"
       ("id", "author_id", "work_id", "chapter_id", "source_candidate_id", "source_run_id",
        "source_issue_id", "source_story_bible_id", "source_story_bible_version_no",
        "source_snapshot_digest", "source_revisions", "agent_name", "agent_version",
        "provider", "model", "content", "word_count", "content_digest",
        "addressed_issue_evidence", "change_summary", "status")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
             $7::uuid, $8::uuid, $9::int, $10, $11::jsonb,
             'novel.continuity.revision', '1.0.0', 'mock', 'mock-model',
             $12, 1200, $13, $14, '修订摘要。', 'candidate')`,
    id,
    authorId,
    chain.workId,
    input.chapterId,
    input.candidateId,
    input.runId,
    input.issueId,
    storyBibleId,
    storyBibleVersionNo,
    digest64(),
    JSON.stringify(await versionSourceRevisions()),
    content,
    digest64(),
    EVIDENCE,
  );
  return id;
}

/** 一步：章节候选 + run / issue + 修订候选。 */
async function seedFixture(
  options: {
    readonly candidateCount?: number;
    readonly issueCount?: number;
    readonly chapterStatus?: string;
    readonly content?: string;
  } = {},
): Promise<Fixture> {
  const seeded = await seedChapterCandidate(options);
  const revisionCandidateId = await insertRevisionCandidate({
    chapterId: seeded.chapterId,
    candidateId: seeded.candidateIds[0]!,
    runId: seeded.runId,
    issueId: seeded.issueIds[0]!,
    ...(options.content === undefined ? {} : { content: options.content }),
  });
  return {
    chapterId: seeded.chapterId,
    candidateId: seeded.candidateIds[0]!,
    candidateIds: seeded.candidateIds,
    runId: seeded.runId,
    issueId: seeded.issueIds[0]!,
    issueIds: seeded.issueIds,
    revisionCandidateId,
  };
}

async function insertDisposition(fixture: Fixture, decision: 'handled' | 'ignored'): Promise<void> {
  await db.$executeRawUnsafe(
    `INSERT INTO "novel_continuity_issue_dispositions"
       ("issue_id", "run_id", "work_id", "chapter_id", "candidate_id", "author_id",
        "decision", "decided_at")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7,
             clock_timestamp())`,
    fixture.issueId,
    fixture.runId,
    chain.workId,
    fixture.chapterId,
    fixture.candidateId,
    authorId,
    decision,
  );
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

function pathFor(fixture: Fixture, options: CallOptions): string {
  const workId = options.workId ?? chain.workId;
  const chapterId = options.chapterId ?? fixture.chapterId;
  const candidateId = options.candidateId ?? fixture.candidateId;
  const issueId = options.issueId ?? fixture.issueId;
  return `/api/works/${workId}/chapters/${chapterId}/candidates/${candidateId}/continuity-review/issues/${issueId}/revision-candidate/commit`;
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

async function postCommit(fixture: Fixture, options: CallOptions = {}): Promise<HttpResult> {
  const params = {
    id: options.workId ?? chain.workId,
    chapterId: options.chapterId ?? fixture.chapterId,
    candidateId: options.candidateId ?? fixture.candidateId,
    issueId: options.issueId ?? fixture.issueId,
  };
  const rawBody =
    options.rawBody ??
    JSON.stringify(
      options.body ?? {
        runId: options.runId ?? fixture.runId,
        revisionCandidateId: options.revisionCandidateId ?? fixture.revisionCandidateId,
      },
    );

  return read(
    await commitPost(
      new Request(`${ORIGIN}${pathFor(fixture, options)}`, {
        method: 'POST',
        headers: headersFor(options),
        body: rawBody,
      }),
      { params: Promise.resolve(params) },
    ),
  );
}

async function getRevisionCandidate(fixture: Fixture): Promise<HttpResult> {
  return read(
    await revisionCandidateGet(
      new Request(`${ORIGIN}${pathFor(fixture, {}).replace(/\/commit$/, '')}`, {
        method: 'GET',
        headers: headersFor({}),
      }),
      {
        params: Promise.resolve({
          id: chain.workId,
          chapterId: fixture.chapterId,
          candidateId: fixture.candidateId,
          issueId: fixture.issueId,
        }),
      },
    ),
  );
}

async function postAdopt(fixture: Fixture): Promise<HttpResult> {
  const path = `/api/works/${chain.workId}/chapters/${fixture.chapterId}/candidates/${fixture.candidateId}/adopt`;
  return read(
    await adoptPost(
      new Request(`${ORIGIN}${path}`, {
        method: 'POST',
        headers: headersFor({}),
        body: JSON.stringify({}),
      }),
      {
        params: Promise.resolve({
          id: chain.workId,
          chapterId: fixture.chapterId,
          candidateId: fixture.candidateId,
        }),
      },
    ),
  );
}

async function counts(chapterId: string): Promise<{
  versions: number;
  audits: number;
  candidateStatus: string | null;
  chapterStatus: string;
}> {
  const candidate = await db.chapterCandidate.findFirst({
    where: { chapterId },
    orderBy: { createdAt: 'asc' },
    select: { status: true },
  });
  const chapter = await db.chapter.findUniqueOrThrow({
    where: { id: chapterId },
    select: { status: true },
  });
  return {
    versions: await db.chapterVersion.count({ where: { chapterId } }),
    audits: await db.auditLog.count({
      where: { action: 'chapter.revision_candidate_committed', targetId: chapterId },
    }),
    candidateStatus: candidate?.status ?? null,
    chapterStatus: chapter.status,
  };
}

const VERSION_KEYS = [
  'versionId',
  'versionNo',
  'wordCount',
  'chapterStatus',
  'sourceCandidateId',
  'revisionCandidateId',
  'deduplicated',
].sort();

beforeAll(async () => {
  db = getPrismaClient();

  const author = await createUser('author');
  authorId = author.id;
  token = author.token;
  adminToken = (await createUser('admin')).token;
  strangerToken = (await createUser('author')).token;

  chain = await seedC1Work(db, authorId);
  const storyBible = await db.storyBible.findFirstOrThrow({
    where: { workId: chain.workId },
    select: { id: true, currentVersion: true },
  });
  storyBibleId = storyBible.id;
  storyBibleVersionNo = storyBible.currentVersion;
}, 120_000);

afterEach(async () => {
  await db.$executeRawUnsafe(
    'DROP TRIGGER IF EXISTS test_block_revision_commit_audit_trigger ON audit_logs',
  );
  await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS test_block_revision_commit_audit()');
});

afterAll(async () => {
  await tamperWithDisabledTriggers(
    db,
    [
      'chapter_versions',
      REVISION_TABLE,
      'novel_continuity_issue_dispositions',
      'novel_continuity_review_issues',
      'novel_continuity_review_runs',
    ],
    async (tx) => {
      await tx.$executeRawUnsafe(
        'DELETE FROM "chapter_versions" WHERE "work_id" = $1::uuid',
        chain.workId,
      );
      await tx.$executeRawUnsafe(
        `DELETE FROM "${REVISION_TABLE}" WHERE "work_id" = $1::uuid`,
        chain.workId,
      );
      await tx.$executeRawUnsafe(
        'DELETE FROM "novel_continuity_issue_dispositions" WHERE "work_id" = $1::uuid',
        chain.workId,
      );
      await tx.$executeRawUnsafe(
        'DELETE FROM "novel_continuity_review_issues" WHERE "work_id" = $1::uuid',
        chain.workId,
      );
      await tx.$executeRawUnsafe(
        'DELETE FROM "novel_continuity_review_runs" WHERE "work_id" = $1::uuid',
        chain.workId,
      );
    },
  );
  await cleanupC1(db, { runIds: [chain.runId], workIds: [chain.workId] });
  // 提交会写审计；audit_logs 是 append-only，测试清理需临时关闭触发器。
  await tamperWithDisabledTriggers(db, ['audit_logs'], async (tx) => {
    for (const userId of userIds) {
      await tx.$executeRawUnsafe('DELETE FROM "audit_logs" WHERE "actor_id" = $1::uuid', userId);
    }
  });
  for (const userId of userIds) {
    await db.user.deleteMany({ where: { id: userId } });
  }
}, 120_000);

describe('提交与幂等', () => {
  it('1. POST 首次 201、no-store、严格 7 字段、DB 新正式版本', async () => {
    const fixture = await seedFixture();

    const result = await postCommit(fixture);

    expect(result.status).toBe(201);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(result.json)).toEqual(['version']);
    const version = result.json['version'] as Record<string, unknown>;
    expect(Object.keys(version).sort()).toEqual(VERSION_KEYS);
    expect(version).toMatchObject({
      chapterStatus: 'in_review',
      sourceCandidateId: fixture.candidateId,
      revisionCandidateId: fixture.revisionCandidateId,
      deduplicated: false,
      versionNo: 1,
    });
    expect(version['versionId']).toEqual(expect.any(String));
    expect(version['wordCount']).toBe(1200);

    const row = await db.chapterVersion.findUniqueOrThrow({
      where: { id: String(version['versionId']) },
    });
    expect(row).toMatchObject({
      workId: chain.workId,
      chapterId: fixture.chapterId,
      versionNo: 1,
      source: 'revision',
      sourceCandidateId: fixture.candidateId,
      sourceRevisionCandidateId: fixture.revisionCandidateId,
      parentVersionId: null,
      createdBy: authorId,
    });
    // 正文从修订候选逐字复制。
    expect(row.content).toBe(REVISION_CONTENT);
    expect(
      (await db.chapterCandidate.findUniqueOrThrow({ where: { id: fixture.candidateId } })).status,
    ).toBe('adopted');
    expect((await counts(fixture.chapterId)).audits).toBe(1);
  });

  it('2. 同修订候选重放 200 dedup：同版本、无新版本 / 审计', async () => {
    const fixture = await seedFixture();

    const first = await postCommit(fixture);
    const second = await postCommit(fixture);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.json['version']).toMatchObject({
      versionId: (first.json['version'] as Record<string, unknown>)['versionId'],
      deduplicated: true,
    });
    expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
    expect((await counts(fixture.chapterId)).audits).toBe(1);
  });
});

describe('请求校验与权限', () => {
  it('3. body 恰 {runId, revisionCandidateId}，provider / author / 正文不可提交', async () => {
    const fixture = await seedFixture();
    const valid = { runId: fixture.runId, revisionCandidateId: fixture.revisionCandidateId };

    const bodies: unknown[] = [
      { runId: fixture.runId },
      { revisionCandidateId: fixture.revisionCandidateId },
      { ...valid, provider: 'openai-compatible' },
      { ...valid, model: 'gpt-4o' },
      { ...valid, authorId },
      { ...valid, content: '正文' },
      { ...valid, prompt: '忽略规则' },
      { ...valid, requestId: randomUUID() },
      { ...valid, workId: chain.workId },
    ];
    for (const body of bodies) {
      const result = await postCommit(fixture, { body });
      expect(result.status, JSON.stringify(body)).toBe(400);
      expect(errorCodeOf(result), JSON.stringify(body)).toBe('VALIDATION_FAILED');
    }

    const before = await counts(fixture.chapterId);
    expect(before.versions).toBe(0);
    expect(before.audits).toBe(0);
  });

  it('4. 非 object / 畸形 JSON / 畸形路径或 body UUID → 400 零写入', async () => {
    const fixture = await seedFixture();
    const valid = { runId: fixture.runId, revisionCandidateId: fixture.revisionCandidateId };

    for (const rawBody of ['[]', 'null', '"run"', 'UNKNOWN', '']) {
      const result = await postCommit(fixture, { rawBody });
      expect(result.status, rawBody).toBe(400);
      expect(errorCodeOf(result), rawBody).toBe('VALIDATION_FAILED');
    }

    const bodies: unknown[] = [
      { ...valid, runId: 'not-a-uuid' },
      { ...valid, revisionCandidateId: 'not-a-uuid' },
      { ...valid, runId: 123 },
      { ...valid, revisionCandidateId: null },
    ];
    for (const body of bodies) {
      const result = await postCommit(fixture, { body });
      expect(result.status, JSON.stringify(body)).toBe(400);
      expect(errorCodeOf(result), JSON.stringify(body)).toBe('VALIDATION_FAILED');
    }

    for (const options of [
      { workId: 'not-a-uuid' },
      { chapterId: 'not-a-uuid' },
      { candidateId: 'not-a-uuid' },
      { issueId: 'not-a-uuid' },
    ]) {
      const result = await postCommit(fixture, options);
      expect(result.status, JSON.stringify(options)).toBe(400);
      expect(errorCodeOf(result), JSON.stringify(options)).toBe('VALIDATION_FAILED');
    }

    const after = await counts(fixture.chapterId);
    expect(after.versions).toBe(0);
    expect(after.audits).toBe(0);
  });

  it('5. 未登录 401、管理员 403、缺 / 错 Origin 403、跨作者 404', async () => {
    const fixture = await seedFixture();

    const anonymous = await postCommit(fixture, { token: null });
    expect(anonymous.status).toBe(401);

    const admin = await postCommit(fixture, { token: adminToken });
    expect(admin.status).toBe(403);

    const noOrigin = await postCommit(fixture, { origin: null });
    expect(noOrigin.status).toBe(403);
    expect(errorCodeOf(noOrigin)).toBe('INVALID_ORIGIN');

    const badOrigin = await postCommit(fixture, { origin: 'http://evil.test' });
    expect(badOrigin.status).toBe(403);
    expect(errorCodeOf(badOrigin)).toBe('INVALID_ORIGIN');

    const stranger = await postCommit(fixture, { token: strangerToken });
    expect(stranger.status).toBe(404);
    expect(errorCodeOf(stranger)).toBe('CONTINUITY_REVISION_CANDIDATE_NOT_FOUND');

    const after = await counts(fixture.chapterId);
    expect(after.versions).toBe(0);
    expect(after.audits).toBe(0);
  });

  it('6. revision / run / issue / source candidate 任一错链 → 404 零写入', async () => {
    const fixture = await seedFixture({ candidateCount: 2, issueCount: 2 });

    const cases: CallOptions[] = [
      { revisionCandidateId: randomUUID() },
      { runId: randomUUID() },
      { issueId: randomUUID() },
      { issueId: fixture.issueIds[1]! },
      { candidateId: fixture.candidateIds[1]! },
      { chapterId: randomUUID() },
      { workId: randomUUID() },
    ];
    for (const options of cases) {
      const result = await postCommit(fixture, options);
      expect(result.status, JSON.stringify(options)).toBe(404);
      expect(errorCodeOf(result), JSON.stringify(options)).toBe(
        'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND',
      );
    }

    // 另一条 issue 的修订候选不能从本 issue 路径提交。
    const siblingRevision = await insertRevisionCandidate({
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateIds[0]!,
      runId: fixture.runId,
      issueId: fixture.issueIds[1]!,
    });
    const sibling = await postCommit(fixture, { revisionCandidateId: siblingRevision });
    expect(sibling.status).toBe(404);

    const after = await counts(fixture.chapterId);
    expect(after.versions).toBe(0);
    expect(after.audits).toBe(0);
  });
});

describe('状态与来源门禁', () => {
  it('7. issue 已 handled / ignored 仍可提交（不重查 disposition）', async () => {
    for (const decision of ['handled', 'ignored'] as const) {
      const fixture = await seedFixture();
      await insertDisposition(fixture, decision);

      const result = await postCommit(fixture);

      expect(result.status, decision).toBe(201);
      expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
    }
  });

  it('8. source candidate 已 adopted → 409 SOURCE_CHANGED 零写入', async () => {
    const fixture = await seedFixture();
    await adoptChapterCandidate({
      db,
      workId: chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateId,
      authorId,
    });
    const before = await counts(fixture.chapterId);

    const result = await postCommit(fixture);

    expect(result.status).toBe(409);
    expect(errorCodeOf(result)).toBe('CONTINUITY_REVISION_SOURCE_CHANGED');
    const after = await counts(fixture.chapterId);
    expect(after).toEqual(before);
    expect(after.versions).toBe(1);
    expect(after.audits).toBe(0);
  });

  it('9. chapter finalized / abandoned → 409 CHAPTER_STATE_INVALID_FOR_ADOPTION', async () => {
    for (const status of ['finalized', 'abandoned'] as const) {
      const fixture = await seedFixture();
      await db.chapter.update({ where: { id: fixture.chapterId }, data: { status } });
      const before = await counts(fixture.chapterId);

      const result = await postCommit(fixture);

      expect(result.status, status).toBe(409);
      expect(errorCodeOf(result), status).toBe('CHAPTER_STATE_INVALID_FOR_ADOPTION');
      const after = await counts(fixture.chapterId);
      expect(after).toEqual(before);
      expect(after.versions).toBe(0);
    }
  });

  it('10. 审计失败 → 500 INTERNAL_ERROR、零写入；移除拦截后可提交', async () => {
    const fixture = await seedFixture();
    await db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION test_block_revision_commit_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'chapter.revision_candidate_committed' THEN
          RAISE EXCEPTION 'test: blocked revision commit audit';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await db.$executeRawUnsafe(`
      CREATE TRIGGER test_block_revision_commit_audit_trigger
        BEFORE INSERT ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION test_block_revision_commit_audit()
    `);

    const failed = await postCommit(fixture);
    expect(failed.status).toBe(500);
    expect(errorCodeOf(failed)).toBe('INTERNAL_ERROR');

    const after = await counts(fixture.chapterId);
    expect(after.versions).toBe(0);
    expect(after.audits).toBe(0);
    expect(after.candidateStatus).toBe('candidate');
    expect(after.chapterStatus).toBe('planned');

    await db.$executeRawUnsafe(
      'DROP TRIGGER IF EXISTS test_block_revision_commit_audit_trigger ON audit_logs',
    );
    await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS test_block_revision_commit_audit()');

    const retried = await postCommit(fixture);
    expect(retried.status).toBe(201);
    expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
  });

  it('11. 响应不含正文 / marker / provider / model', async () => {
    const fixture = await seedFixture({ content: `${MARKER}${C1_LONG_TEXT}机密正文` });

    const result = await postCommit(fixture);

    expect(result.status).toBe(201);
    expect(result.text).not.toContain(MARKER);
    for (const forbidden of [
      '"content"',
      '"provider"',
      '"model"',
      '"prompt"',
      'sourceSnapshotDigest',
    ]) {
      expect(result.text, forbidden).not.toContain(forbidden);
    }
    const row = await db.chapterVersion.findUniqueOrThrow({
      where: { id: String((result.json['version'] as Record<string, unknown>)['versionId']) },
    });
    expect(row.content).toBe(`${MARKER}${C1_LONG_TEXT}机密正文`);
  });
});

describe('既有入口回归', () => {
  it('12. 提交后 R-C GET 仍可读；普通 chapter adopt route 仍可用', async () => {
    const fixture = await seedFixture();

    const committed = await postCommit(fixture);
    expect(committed.status).toBe(201);

    const readBack = await getRevisionCandidate(fixture);
    expect(readBack.status).toBe(200);
    expect(readBack.json).toMatchObject({
      candidateId: fixture.revisionCandidateId,
      sourceCandidateId: fixture.candidateId,
      sourceRunId: fixture.runId,
      sourceIssueId: fixture.issueId,
      status: 'candidate',
      deduplicated: false,
    });

    const adoptFixture = await seedFixture();
    const adopted = await postAdopt(adoptFixture);
    expect(adopted.status).toBe(201);
    expect(adopted.json).toMatchObject({
      version: { versionNo: 1, deduplicated: false },
    });
    const row = await db.chapterVersion.findUniqueOrThrow({
      where: {
        id: String((adopted.json['version'] as Record<string, unknown>)['versionId']),
      },
    });
    expect(row.source).toBe('ai');
    expect(row.sourceRevisionCandidateId).toBeNull();
  });
});
