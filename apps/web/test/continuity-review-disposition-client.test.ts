/**
 * Continuity 问题处置严格 client（C1-D-D-D-Q-B）。
 *
 * 只测客户端封装（无数据库、无浏览器）：
 * - 本地非法 UUID / decision 零请求；
 * - POST URL / body 恰好 `{ runId, decision }`、same-origin、no-store、signal；
 * - 201 必须 dedup=false，200 必须 dedup=true；
 * - 未知 / 缺失字段、非 UUID、非法 decision、畸形时间戳 → INTERNAL_ERROR；
 * - 400 / 401 / 403 / 404 / 409 稳定错误码原样保留；
 * - 请求体不含 authorId / 正文 / provider / model；
 * - 不写 localStorage / sessionStorage / URL / 日志。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  parseContinuityIssueDispositionResult,
  saveContinuityIssueDisposition,
} from '../src/lib/api.js';

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '22222222-2222-4222-8222-222222222222';
const CANDIDATE_ID = '33333333-3333-4333-8333-333333333333';
const RUN_ID = '44444444-4444-4444-8444-444444444444';
const ISSUE_ID = '55555555-5555-4555-8555-555555555555';
const DECIDED_AT = '2026-11-25T02:00:00.000Z';

function validResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    issueId: ISSUE_ID,
    runId: RUN_ID,
    decision: 'handled',
    decidedAt: DECIDED_AT,
    deduplicated: false,
    ...overrides,
  };
}

function argumentsFor(overrides: Record<string, unknown> = {}) {
  return {
    workId: WORK_ID,
    chapterId: CHAPTER_ID,
    candidateId: CANDIDATE_ID,
    issueId: ISSUE_ID,
    runId: RUN_ID,
    decision: 'handled' as const,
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

describe('parseContinuityIssueDispositionResult', () => {
  it('合法 5 字段原样重建', () => {
    const parsed = parseContinuityIssueDispositionResult(validResult());
    expect(parsed).toEqual({
      issueId: ISSUE_ID,
      runId: RUN_ID,
      decision: 'handled',
      decidedAt: DECIDED_AT,
      deduplicated: false,
    });
    expect(Object.keys(parsed).sort()).toEqual([
      'decidedAt',
      'decision',
      'deduplicated',
      'issueId',
      'runId',
    ]);
  });

  it('未知 / 缺失 / 非 UUID / 非法 decision / 畸形时间戳一律拒绝', () => {
    const cases: unknown[] = [
      validResult({ extra: true }),
      validResult({ authorId: 'x' }),
      validResult({ issueId: 'not-a-uuid' }),
      validResult({ runId: 123 }),
      validResult({ decision: 'accepted' }),
      validResult({ decidedAt: 'not-a-date' }),
      validResult({ decidedAt: '' }),
      validResult({ deduplicated: 'false' }),
      { issueId: ISSUE_ID, runId: RUN_ID, decision: 'handled', decidedAt: DECIDED_AT },
      null,
      [],
      'handled',
    ];
    for (const value of cases) {
      expect(() => parseContinuityIssueDispositionResult(value), JSON.stringify(value)).toThrow();
    }
  });
});

describe('saveContinuityIssueDisposition', () => {
  it('201 + dedup=false → 返回结果', async () => {
    stubFetch(201, validResult());
    const result = await saveContinuityIssueDisposition(argumentsFor());
    expect(result).toEqual({
      issueId: ISSUE_ID,
      runId: RUN_ID,
      decision: 'handled',
      decidedAt: DECIDED_AT,
      deduplicated: false,
    });
  });

  it('200 + dedup=true → 幂等结果', async () => {
    stubFetch(200, validResult({ deduplicated: true }));
    const result = await saveContinuityIssueDisposition(argumentsFor({ decision: 'ignored' }));
    expect(result.deduplicated).toBe(true);
  });

  it('POST 形状：URL、body 恰好 runId/decision、same-origin、no-store', async () => {
    const fetchMock = stubFetch(201, validResult());
    await saveContinuityIssueDisposition(argumentsFor());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `/api/works/${WORK_ID}/chapters/${CHAPTER_ID}/candidates/${CANDIDATE_ID}/continuity-review/issues/${ISSUE_ID}/disposition`,
    );
    expect(url).not.toContain('?');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    expect(init.body).toBe(JSON.stringify({ runId: RUN_ID, decision: 'handled' }));
    expect(init.signal).toBeUndefined();
    const headers = init.headers as Record<string, string>;
    expect(headers['accept']).toBe('application/json');
    expect(headers['content-type']).toBe('application/json');
  });

  it('AbortSignal 原样透传', async () => {
    const fetchMock = stubFetch(200, validResult({ deduplicated: true }));
    const controller = new AbortController();
    await saveContinuityIssueDisposition(argumentsFor({ signal: controller.signal }));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });

  it('本地非法参数零请求', async () => {
    const fetchMock = stubFetch(201, validResult());
    const cases: Record<string, unknown>[] = [
      { workId: 'not-a-uuid' },
      { chapterId: 'not-a-uuid' },
      { candidateId: 'not-a-uuid' },
      { issueId: 'not-a-uuid' },
      { runId: 'not-a-uuid' },
      { workId: null },
      { issueId: undefined },
      { runId: 123 },
      { decision: 'accepted' },
      { decision: '' },
    ];
    for (const overrides of cases) {
      const error = await capture(saveContinuityIssueDisposition(argumentsFor(overrides)));
      expect(error, JSON.stringify(overrides)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(overrides)).toBe('VALIDATION_FAILED');
      expect((error as ApiError).status, JSON.stringify(overrides)).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('200/201 的 dedup 一致性严格校验', async () => {
    const cases: Array<{ status: number; body: unknown }> = [
      { status: 201, body: validResult({ deduplicated: true }) },
      { status: 200, body: validResult({ deduplicated: false }) },
    ];
    for (const item of cases) {
      stubFetch(item.status, item.body);
      const error = await capture(saveContinuityIssueDisposition(argumentsFor()));
      expect(error, JSON.stringify(item)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(item)).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status, JSON.stringify(item)).toBe(item.status);
    }
  });

  it('未知响应字段 / 畸形响应 / 非 200/201 的 2xx → INTERNAL_ERROR 且不回显正文', async () => {
    const cases: Array<{ status: number; body: unknown }> = [
      { status: 201, body: validResult({ provider: 'mock-model' }) },
      { status: 201, body: validResult({ reason: 'TOP-SECRET' }) },
      { status: 201, body: validResult({ decidedAt: 'not-a-date' }) },
      { status: 201, body: validResult({ decision: 'accepted' }) },
      { status: 201, body: validResult({ issueId: 'not-a-uuid' }) },
      { status: 200, body: { issueId: ISSUE_ID } },
      { status: 201, body: null },
      { status: 201, body: [] },
      { status: 202, body: validResult() },
      { status: 204, body: null },
    ];
    for (const item of cases) {
      stubFetch(item.status, item.body);
      const error = await capture(saveContinuityIssueDisposition(argumentsFor()));
      expect(error, JSON.stringify(item)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(item)).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status, JSON.stringify(item)).toBe(item.status);
      expect((error as ApiError).message, JSON.stringify(item)).toBe('服务内部错误，请稍后重试');
      expect((error as ApiError).message).not.toContain('TOP-SECRET');
    }
  });

  it('400 / 401 / 403 / 404 / 409 稳定错误码原样保留', async () => {
    const cases: Array<{ status: number; code: string }> = [
      { status: 400, code: 'VALIDATION_FAILED' },
      { status: 401, code: 'UNAUTHENTICATED' },
      { status: 403, code: 'FORBIDDEN' },
      { status: 404, code: 'CONTINUITY_ISSUE_NOT_FOUND' },
      { status: 409, code: 'CONTINUITY_ISSUE_DISPOSITION_CONFLICT' },
    ];
    for (const item of cases) {
      stubFetch(item.status, { error: { code: item.code } });
      const error = await capture(saveContinuityIssueDisposition(argumentsFor()));
      expect(error, item.code).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, item.code).toBe(item.code);
      expect((error as ApiError).status, item.code).toBe(item.status);
    }
  });

  it('请求体不含 authorId / 正文 / provider / model，且不写 storage / URL / 日志', async () => {
    const logSpies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'info'),
    ];
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem });
    vi.stubGlobal('sessionStorage', { getItem: vi.fn(), setItem });

    const fetchMock = stubFetch(201, validResult());
    await saveContinuityIssueDisposition(argumentsFor());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['decision', 'runId']);
    for (const forbidden of ['authorId', 'content', 'provider', 'model', 'requestId', 'reason']) {
      expect(body).not.toHaveProperty(forbidden);
      expect(url).not.toContain(forbidden);
    }
    expect(setItem).not.toHaveBeenCalled();
    for (const spy of logSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
