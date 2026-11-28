/**
 * Continuity 修订候选提交严格 client（C1-D-D-D-R-E-B）。
 *
 * 只测客户端封装（无数据库、无浏览器）：
 * - 201 / 200 合法与 dedup 一致性；
 * - URL / body 恰 `{ runId, revisionCandidateId }`、same-origin、no-store、signal；
 * - 六个 UUID 全部本地校验，非法零请求；
 * - 未知 / 缺失 / Symbol / 错误类型字段拒绝；
 * - 400 / 401 / 403 / 404 / 409 稳定错误码原样保留；
 * - 畸形成功响应收敛 `INTERNAL_ERROR`，不回显正文；
 * - 不写 URL / localStorage / sessionStorage / 日志；
 * - `versionSourceLabel('revision')`。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  commitContinuityRevisionCandidate,
  parseContinuityRevisionCommitResult,
} from '../src/lib/api.js';
import { versionSourceLabel } from '../src/lib/chapter-workbench.js';

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '22222222-2222-4222-8222-222222222222';
const CANDIDATE_ID = '33333333-3333-4333-8333-333333333333';
const ISSUE_ID = '55555555-5555-4555-8555-555555555555';
const RUN_ID = '44444444-4444-4444-8444-444444444444';
const REVISION_CANDIDATE_ID = '66666666-6666-4666-8666-666666666666';
const VERSION_ID = '88888888-8888-4888-8888-888888888888';

const VERSION_KEYS = [
  'versionId',
  'versionNo',
  'wordCount',
  'chapterStatus',
  'sourceCandidateId',
  'revisionCandidateId',
  'deduplicated',
].sort();

function validVersion(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    versionId: VERSION_ID,
    versionNo: 3,
    wordCount: 1200,
    chapterStatus: 'in_review',
    sourceCandidateId: CANDIDATE_ID,
    revisionCandidateId: REVISION_CANDIDATE_ID,
    deduplicated: false,
    ...overrides,
  };
}

function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { version: validVersion(overrides) };
}

function commitArguments(overrides: Record<string, unknown> = {}) {
  return {
    workId: WORK_ID,
    chapterId: CHAPTER_ID,
    candidateId: CANDIDATE_ID,
    issueId: ISSUE_ID,
    runId: RUN_ID,
    revisionCandidateId: REVISION_CANDIDATE_ID,
    ...overrides,
  };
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

describe('parseContinuityRevisionCommitResult', () => {
  it('合法响应原样重建（顶层只有 version、版本恰 7 字段）', () => {
    const parsed = parseContinuityRevisionCommitResult(validBody());
    expect(Object.keys(parsed)).toEqual(['version']);
    expect(Object.keys(parsed.version).sort()).toEqual(VERSION_KEYS);
    expect(parsed.version).toEqual({
      versionId: VERSION_ID,
      versionNo: 3,
      wordCount: 1200,
      chapterStatus: 'in_review',
      sourceCandidateId: CANDIDATE_ID,
      revisionCandidateId: REVISION_CANDIDATE_ID,
      deduplicated: false,
    });
  });

  it('未知 / 缺失 / Symbol / 错误类型一律拒绝', () => {
    const cases: unknown[] = [
      validBody({ extra: true }),
      validBody({ content: '正文' }),
      validBody({ provider: 'mock' }),
      validBody({ versionId: 'not-a-uuid' }),
      validBody({ versionNo: 0 }),
      validBody({ versionNo: 1.5 }),
      validBody({ wordCount: -1 }),
      validBody({ chapterStatus: '' }),
      validBody({ deduplicated: 'false' }),
      { version: validVersion(), extra: true },
      { version: null },
      { version: [] },
      { version: { ...validVersion(), [Symbol('s')]: 1 } },
      (() => {
        const value = validVersion();
        delete value['deduplicated'];
        return { version: value };
      })(),
      { ...validBody(), [Symbol('top')]: 1 },
      null,
      [],
      'version',
    ];
    for (const value of cases) {
      expect(() => parseContinuityRevisionCommitResult(value), JSON.stringify(value)).toThrow();
    }
  });
});

describe('commitContinuityRevisionCandidate', () => {
  it('1. 201 首发 / 200 重放合法', async () => {
    stubFetch(201, validBody());
    const created = await commitContinuityRevisionCandidate(commitArguments());
    expect(created.deduplicated).toBe(false);
    expect(created.versionId).toBe(VERSION_ID);

    stubFetch(200, validBody({ deduplicated: true }));
    const replayed = await commitContinuityRevisionCandidate(commitArguments());
    expect(replayed.deduplicated).toBe(true);
  });

  it('2. URL / body / credentials / no-store / signal 形状正确', async () => {
    const fetchMock = stubFetch(201, validBody());
    const controller = new AbortController();
    await commitContinuityRevisionCandidate(commitArguments({ signal: controller.signal }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `/api/works/${WORK_ID}/chapters/${CHAPTER_ID}/candidates/${CANDIDATE_ID}/continuity-review/issues/${ISSUE_ID}/revision-candidate/commit`,
    );
    expect(url).not.toContain('?');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    expect(init.body).toBe(
      JSON.stringify({ runId: RUN_ID, revisionCandidateId: REVISION_CANDIDATE_ID }),
    );
    expect(init.signal).toBe(controller.signal);
    const headers = init.headers as Record<string, string>;
    expect(headers['accept']).toBe('application/json');
    expect(headers['content-type']).toBe('application/json');
  });

  it('3. 六个 UUID 任一非法 → 本地 400 零请求', async () => {
    const fetchMock = stubFetch(201, validBody());
    const cases: Record<string, unknown>[] = [
      { workId: 'not-a-uuid' },
      { chapterId: 'not-a-uuid' },
      { candidateId: 'not-a-uuid' },
      { issueId: 'not-a-uuid' },
      { runId: 'not-a-uuid' },
      { revisionCandidateId: 'not-a-uuid' },
      { runId: null },
      { revisionCandidateId: 123 },
      { workId: undefined },
    ];
    for (const overrides of cases) {
      const error = await capture(commitContinuityRevisionCandidate(commitArguments(overrides)));
      expect(error, JSON.stringify(overrides)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(overrides)).toBe('VALIDATION_FAILED');
      expect((error as ApiError).status, JSON.stringify(overrides)).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('4. 200 / 201 dedup 一致性严格校验', async () => {
    const cases: Array<{ status: number; body: unknown }> = [
      { status: 201, body: validBody({ deduplicated: true }) },
      { status: 200, body: validBody({ deduplicated: false }) },
    ];
    for (const item of cases) {
      stubFetch(item.status, item.body);
      const error = await capture(commitContinuityRevisionCandidate(commitArguments()));
      expect(error, JSON.stringify(item)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(item)).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status, JSON.stringify(item)).toBe(item.status);
    }
  });

  it('5. 400 / 401 / 403 / 404 / 409 稳定错误码原样保留', async () => {
    const cases: Array<{ status: number; code: string }> = [
      { status: 400, code: 'VALIDATION_FAILED' },
      { status: 401, code: 'UNAUTHENTICATED' },
      { status: 403, code: 'FORBIDDEN' },
      { status: 404, code: 'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND' },
      { status: 409, code: 'CONTINUITY_REVISION_SOURCE_CHANGED' },
      { status: 409, code: 'CHAPTER_STATE_INVALID_FOR_ADOPTION' },
      { status: 409, code: 'CHAPTER_VERSION_CONFLICT' },
      { status: 409, code: 'CONCURRENT_MODIFICATION' },
      { status: 403, code: 'INVALID_ORIGIN' },
    ];
    for (const item of cases) {
      stubFetch(item.status, { error: { code: item.code } });
      const error = await capture(commitContinuityRevisionCandidate(commitArguments()));
      expect(error, item.code).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, item.code).toBe(item.code);
      expect((error as ApiError).status, item.code).toBe(item.status);
    }
  });

  it('6. 畸形成功响应 → INTERNAL_ERROR 且不回显正文', async () => {
    const cases: Array<{ status: number; body: unknown }> = [
      { status: 201, body: validBody({ prompt: 'TOP-SECRET' }) },
      { status: 201, body: validBody({ content: 'TOP-SECRET' }) },
      { status: 201, body: { version: validVersion(), extra: 'TOP-SECRET' } },
      { status: 201, body: validVersion() },
      { status: 200, body: validBody({ versionNo: 0 }) },
      { status: 201, body: null },
      { status: 201, body: 'TOP-SECRET' },
      { status: 202, body: validBody() },
    ];
    for (const item of cases) {
      stubFetch(item.status, item.body);
      const error = await capture(commitContinuityRevisionCandidate(commitArguments()));
      expect(error, JSON.stringify(item)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(item)).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status, JSON.stringify(item)).toBe(item.status);
      expect((error as ApiError).message).not.toContain('TOP-SECRET');
    }
  });

  it('7. 不写 URL / localStorage / sessionStorage / 日志', async () => {
    const logSpies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'info'),
    ];
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem });
    vi.stubGlobal('sessionStorage', { getItem: vi.fn(), setItem });

    const fetchMock = stubFetch(201, validBody());
    await commitContinuityRevisionCandidate(commitArguments());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['revisionCandidateId', 'runId']);
    const forbidden = ['authorId', 'provider', 'model', 'prompt', 'content', 'apiKey'];
    for (const key of forbidden) {
      expect(body).not.toHaveProperty(key);
      expect(url).not.toContain(key);
    }
    expect(setItem).not.toHaveBeenCalled();
    for (const spy of logSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('8. AbortSignal 透传；无 signal 时不带该字段', async () => {
    let fetchMock = stubFetch(201, validBody());
    await commitContinuityRevisionCandidate(commitArguments());
    const [, plainInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(plainInit.signal).toBeUndefined();

    fetchMock = stubFetch(200, validBody({ deduplicated: true }));
    const controller = new AbortController();
    await commitContinuityRevisionCandidate(commitArguments({ signal: controller.signal }));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });
});

describe('versionSourceLabel（revision）', () => {
  it('revision → 修订，human → 人工，ai / 其他 → AI', () => {
    expect(versionSourceLabel('revision')).toBe('修订');
    expect(versionSourceLabel('human')).toBe('人工');
    expect(versionSourceLabel('ai')).toBe('AI');
    expect(versionSourceLabel('unknown')).toBe('AI');
  });
});
