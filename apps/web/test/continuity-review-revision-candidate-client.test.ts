/**
 * Continuity 修订候选严格 client（C1-D-D-D-R-C）。
 *
 * 只测客户端封装（无数据库、无浏览器）：
 * - GET 合法完整 DTO、POST 201 / 200 合法；
 * - 未知 / 缺失字段、Symbol 键、错误 UUID / digest / 时间 / status 一律拒绝；
 * - sourceRevisions 七类重复 / 缺项 / 非法 revisionNo 拒绝；
 * - content / summary / evidence / wordCount 边界；
 * - 本地非法 UUID 零请求；
 * - POST URL / body 恰好 `{ runId }`、same-origin、no-store、signal；
 * - 200 / 201 dedup 一致性；GET 的 dedup 必须 false；
 * - 400 / 401 / 403 / 404 / 409 稳定错误码原样保留；
 * - GET 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`；
 * - AbortSignal 透传；
 * - 不写 URL / localStorage / sessionStorage / 日志。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  createContinuityRevisionCandidate,
  fetchContinuityRevisionCandidate,
  parseContinuityRevisionCandidate,
} from '../src/lib/api.js';

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '22222222-2222-4222-8222-222222222222';
const CANDIDATE_ID = '33333333-3333-4333-8333-333333333333';
const ISSUE_ID = '55555555-5555-4555-8555-555555555555';
const RUN_ID = '44444444-4444-4444-8444-444444444444';
const REVISION_CANDIDATE_ID = '66666666-6666-4666-8666-666666666666';
const STORY_BIBLE_ID = '77777777-7777-4777-8777-777777777777';
const ARTIFACT_IDS = [
  'a1111111-1111-4111-8111-111111111111',
  'a2222222-2222-4222-8222-222222222222',
  'a3333333-3333-4333-8333-333333333333',
  'a4444444-4444-4444-8444-444444444444',
  'a5555555-5555-4555-8555-555555555555',
  'a6666666-6666-4666-8666-666666666666',
  'a7777777-7777-4777-8777-777777777777',
];
const CREATED_AT = '2026-11-26T03:00:00.000Z';
const SNAPSHOT_DIGEST = 'a'.repeat(64);
const CONTENT_DIGEST = 'b'.repeat(64);
const SOURCE_KEYS = [
  'concept',
  'world',
  'characters',
  'plot',
  'master_outline',
  'volume_outline',
  'chapter_outline',
] as const;

function validSourceRevisions(): Array<Record<string, unknown>> {
  return SOURCE_KEYS.map((artifactType, index) => ({
    artifactType,
    artifactId: ARTIFACT_IDS[index],
    revisionNo: index + 1,
  }));
}

function validCandidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    candidateId: REVISION_CANDIDATE_ID,
    workId: WORK_ID,
    chapterId: CHAPTER_ID,
    sourceCandidateId: CANDIDATE_ID,
    sourceRunId: RUN_ID,
    sourceIssueId: ISSUE_ID,
    sourceSnapshotDigest: SNAPSHOT_DIGEST,
    contentDigest: CONTENT_DIGEST,
    content: '修订后的完整正文。'.repeat(120),
    wordCount: 1200,
    addressedIssueEvidence: '雨落在青瓦上。',
    changeSummary: '按冻结合同修复指定连续性问题。',
    storyBibleId: STORY_BIBLE_ID,
    storyBibleVersionNo: 1,
    sourceRevisions: validSourceRevisions(),
    status: 'candidate',
    provider: 'mock',
    model: 'mock-novel',
    createdAt: CREATED_AT,
    deduplicated: false,
    ...overrides,
  };
}

function readArguments(overrides: Record<string, unknown> = {}) {
  return {
    workId: WORK_ID,
    chapterId: CHAPTER_ID,
    candidateId: CANDIDATE_ID,
    issueId: ISSUE_ID,
    ...overrides,
  };
}

function createArguments(overrides: Record<string, unknown> = {}) {
  return { ...readArguments(), runId: RUN_ID, ...overrides };
}

function stubFetch(status: number, body: unknown): ReturnType<typeof vi.fn> {
  const fn = vi.fn(() =>
    Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(body),
    }),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

async function capture(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (reason: unknown) => reason,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('parseContinuityRevisionCandidate', () => {
  it('合法 20 字段原样重建', () => {
    const parsed = parseContinuityRevisionCandidate(validCandidate());
    expect(Object.keys(parsed).sort()).toEqual(
      [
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
      ].sort(),
    );
    expect(parsed.candidateId).toBe(REVISION_CANDIDATE_ID);
    expect(parsed.sourceRevisions).toHaveLength(7);
    expect(parsed.status).toBe('candidate');
    expect(parsed.deduplicated).toBe(false);
  });

  it('未知 / 缺失字段 / Symbol / 错误 UUID / digest / 时间 / status 一律拒绝', () => {
    const cases: unknown[] = [
      validCandidate({ extra: true }),
      validCandidate({ authorId: 'x' }),
      validCandidate({ candidateId: 'not-a-uuid' }),
      validCandidate({ sourceRunId: 123 }),
      validCandidate({ sourceSnapshotDigest: 'A'.repeat(64) }),
      validCandidate({ contentDigest: 'z'.repeat(64) }),
      validCandidate({ contentDigest: 'a'.repeat(63) }),
      validCandidate({ createdAt: 'not-a-date' }),
      validCandidate({ createdAt: '' }),
      validCandidate({ status: 'adopted' }),
      validCandidate({ deduplicated: 'false' }),
      validCandidate({ provider: '' }),
      validCandidate({ model: '' }),
      { ...validCandidate(), [Symbol('s')]: 1 },
      (() => {
        const rest = validCandidate();
        delete rest['changeSummary'];
        return rest;
      })(),
      null,
      [],
      'candidate',
    ];
    for (const value of cases) {
      expect(() => parseContinuityRevisionCandidate(value), JSON.stringify(value)).toThrow();
    }
  });

  it('sourceRevisions 七类重复 / 缺项 / 非法 revisionNo 拒绝', () => {
    const duplicated = validSourceRevisions();
    duplicated[0] = { ...duplicated[0], artifactType: 'world' };
    const missing = validSourceRevisions().slice(0, 6);
    const eight = [...validSourceRevisions(), validSourceRevisions()[0]];
    const badRevision = validSourceRevisions();
    badRevision[0] = { ...badRevision[0], revisionNo: 0 };
    const floatRevision = validSourceRevisions();
    floatRevision[0] = { ...floatRevision[0], revisionNo: 1.5 };
    const extraKey = validSourceRevisions();
    extraKey[0] = { ...extraKey[0], extra: true };

    const cases: unknown[] = [duplicated, missing, eight, badRevision, floatRevision, extraKey];
    for (const sourceRevisions of cases) {
      expect(
        () => parseContinuityRevisionCandidate(validCandidate({ sourceRevisions })),
        JSON.stringify(sourceRevisions),
      ).toThrow();
    }
  });

  it('content / summary / evidence / wordCount 边界', () => {
    const cases: unknown[] = [
      validCandidate({ content: '' }),
      validCandidate({ content: 'x'.repeat(200_001) }),
      validCandidate({ changeSummary: '' }),
      validCandidate({ changeSummary: 'x'.repeat(1001) }),
      validCandidate({ addressedIssueEvidence: '' }),
      validCandidate({ addressedIssueEvidence: 'x'.repeat(301) }),
      validCandidate({ wordCount: 0 }),
      validCandidate({ wordCount: -1 }),
      validCandidate({ wordCount: 1.5 }),
      validCandidate({ storyBibleVersionNo: 0 }),
    ];
    for (const value of cases) {
      expect(() => parseContinuityRevisionCandidate(value), JSON.stringify(value)).toThrow();
    }
  });
});

describe('fetchContinuityRevisionCandidate', () => {
  it('GET 合法完整 DTO', async () => {
    stubFetch(200, validCandidate());
    const result = await fetchContinuityRevisionCandidate(readArguments());
    expect(result.candidateId).toBe(REVISION_CANDIDATE_ID);
    expect(result.deduplicated).toBe(false);
  });

  it('本地非法 UUID 零请求', async () => {
    const fetchMock = stubFetch(200, validCandidate());
    const cases: Record<string, unknown>[] = [
      { workId: 'not-a-uuid' },
      { chapterId: 'not-a-uuid' },
      { candidateId: 'not-a-uuid' },
      { issueId: 'not-a-uuid' },
      { issueId: null },
      { workId: undefined },
    ];
    for (const overrides of cases) {
      const error = await capture(fetchContinuityRevisionCandidate(readArguments(overrides)));
      expect(error, JSON.stringify(overrides)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(overrides)).toBe('VALIDATION_FAILED');
      expect((error as ApiError).status, JSON.stringify(overrides)).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('GET 的 deduplicated 必须是 false，畸形响应 → INTERNAL_ERROR 且不回显正文', async () => {
    const cases: Array<{ status: number; body: unknown }> = [
      { status: 200, body: validCandidate({ deduplicated: true }) },
      { status: 200, body: validCandidate({ provider: 'x'.repeat(300) }) },
      { status: 200, body: { candidateId: REVISION_CANDIDATE_ID } },
      { status: 200, body: null },
      { status: 200, body: [] },
      { status: 202, body: validCandidate() },
      { status: 204, body: null },
    ];
    for (const item of cases) {
      stubFetch(item.status, item.body);
      const error = await capture(fetchContinuityRevisionCandidate(readArguments()));
      expect(error, JSON.stringify(item)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(item)).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status, JSON.stringify(item)).toBe(item.status);
    }
  });

  it('GET 404 candidate not found 原样保留', async () => {
    stubFetch(404, { error: { code: 'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND' } });
    const error = await capture(fetchContinuityRevisionCandidate(readArguments()));
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('CONTINUITY_REVISION_CANDIDATE_NOT_FOUND');
    expect((error as ApiError).status).toBe(404);
  });

  it('AbortSignal 透传', async () => {
    const fetchMock = stubFetch(200, validCandidate());
    const controller = new AbortController();
    await fetchContinuityRevisionCandidate(readArguments({ signal: controller.signal }));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });
});

describe('createContinuityRevisionCandidate', () => {
  it('POST 201 / 200 合法', async () => {
    stubFetch(201, validCandidate());
    const created = await createContinuityRevisionCandidate(createArguments());
    expect(created.deduplicated).toBe(false);

    stubFetch(200, validCandidate({ deduplicated: true }));
    const deduplicated = await createContinuityRevisionCandidate(createArguments());
    expect(deduplicated.deduplicated).toBe(true);
  });

  it('POST 形状：URL、body 恰好 runId、same-origin、no-store', async () => {
    const fetchMock = stubFetch(201, validCandidate());
    await createContinuityRevisionCandidate(createArguments());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `/api/works/${WORK_ID}/chapters/${CHAPTER_ID}/candidates/${CANDIDATE_ID}/continuity-review/issues/${ISSUE_ID}/revision-candidate`,
    );
    expect(url).not.toContain('?');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    expect(init.body).toBe(JSON.stringify({ runId: RUN_ID }));
    expect(init.signal).toBeUndefined();
    const headers = init.headers as Record<string, string>;
    expect(headers['accept']).toBe('application/json');
    expect(headers['content-type']).toBe('application/json');
  });

  it('本地非法 UUID 零请求', async () => {
    const fetchMock = stubFetch(201, validCandidate());
    const cases: Record<string, unknown>[] = [
      { runId: 'not-a-uuid' },
      { runId: null },
      { runId: 123 },
      { workId: 'not-a-uuid' },
      { candidateId: 'not-a-uuid' },
    ];
    for (const overrides of cases) {
      const error = await capture(createContinuityRevisionCandidate(createArguments(overrides)));
      expect(error, JSON.stringify(overrides)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(overrides)).toBe('VALIDATION_FAILED');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('200 / 201 dedup 一致性严格校验', async () => {
    const cases: Array<{ status: number; body: unknown }> = [
      { status: 201, body: validCandidate({ deduplicated: true }) },
      { status: 200, body: validCandidate({ deduplicated: false }) },
    ];
    for (const item of cases) {
      stubFetch(item.status, item.body);
      const error = await capture(createContinuityRevisionCandidate(createArguments()));
      expect(error, JSON.stringify(item)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(item)).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status, JSON.stringify(item)).toBe(item.status);
    }
  });

  it('400 / 401 / 403 / 404 / 409 稳定错误码原样保留', async () => {
    const cases: Array<{ status: number; code: string }> = [
      { status: 400, code: 'VALIDATION_FAILED' },
      { status: 401, code: 'UNAUTHENTICATED' },
      { status: 403, code: 'FORBIDDEN' },
      { status: 404, code: 'CONTINUITY_ISSUE_NOT_FOUND' },
      { status: 409, code: 'CONTINUITY_REVISION_ISSUE_NOT_OPEN' },
      { status: 409, code: 'CONTINUITY_REVISION_SOURCE_CHANGED' },
    ];
    for (const item of cases) {
      stubFetch(item.status, { error: { code: item.code } });
      const error = await capture(createContinuityRevisionCandidate(createArguments()));
      expect(error, item.code).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, item.code).toBe(item.code);
      expect((error as ApiError).status, item.code).toBe(item.status);
    }
  });

  it('畸形响应 → INTERNAL_ERROR 且不回显正文', async () => {
    const cases: Array<{ status: number; body: unknown }> = [
      { status: 201, body: validCandidate({ prompt: 'TOP-SECRET' }) },
      { status: 201, body: validCandidate({ createdAt: 'not-a-date' }) },
      { status: 201, body: null },
      { status: 201, body: 'TOP-SECRET' },
      { status: 202, body: validCandidate() },
    ];
    for (const item of cases) {
      stubFetch(item.status, item.body);
      const error = await capture(createContinuityRevisionCandidate(createArguments()));
      expect(error, JSON.stringify(item)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(item)).toBe('INTERNAL_ERROR');
      expect((error as ApiError).message).toBe('服务内部错误，请稍后重试');
      expect((error as ApiError).message).not.toContain('TOP-SECRET');
    }
  });
});

describe('无副作用', () => {
  it('不写 URL / localStorage / sessionStorage / 日志', async () => {
    const logSpies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'info'),
    ];
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem });
    vi.stubGlobal('sessionStorage', { getItem: vi.fn(), setItem });

    const fetchMock = stubFetch(201, validCandidate());
    await createContinuityRevisionCandidate(createArguments());
    stubFetch(200, validCandidate());
    await fetchContinuityRevisionCandidate(readArguments());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['runId']);
    for (const forbidden of ['authorId', 'provider', 'model', 'prompt', 'content']) {
      expect(body).not.toHaveProperty(forbidden);
      expect(url).not.toContain(forbidden);
    }
    expect(setItem).not.toHaveBeenCalled();
    for (const spy of logSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
