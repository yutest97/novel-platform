/**
 * Continuity review 显式入队严格 client（C1-D-D-D-N）。
 *
 * 只测客户端封装（无数据库、无浏览器）：
 * - 本地非法参数零请求；
 * - POST 形状、body 恰好 `{ requestId }`、same-origin、no-store、signal 透传；
 * - 200 / 201 严格解析与 `created` 一致性；
 * - 2xx 畸形、未知字段、taskId 非 UUID、created 不匹配 → INTERNAL_ERROR；
 * - 401 / 403 / 404 / 409 稳定码原样保留。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, requestContinuityReview } from '../src/lib/api.js';

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '22222222-2222-4222-8222-222222222222';
const CANDIDATE_ID = '33333333-3333-4333-8333-333333333333';
const REQUEST_ID = '44444444-4444-4444-8444-444444444444';
const TASK_ID = '55555555-5555-4555-8555-555555555555';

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

describe('requestContinuityReview', () => {
  it('201 + created=true → 返回 taskId / created', async () => {
    stubFetch(201, { taskId: TASK_ID, created: true });
    const result = await requestContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID, REQUEST_ID);
    expect(result).toEqual({ taskId: TASK_ID, created: true });
    expect(Object.keys(result).sort()).toEqual(['created', 'taskId']);
  });

  it('200 + created=false → 幂等结果', async () => {
    stubFetch(200, { taskId: TASK_ID, created: false });
    const result = await requestContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID, REQUEST_ID);
    expect(result).toEqual({ taskId: TASK_ID, created: false });
  });

  it('POST 形状：同源、body 只有 requestId、no-store', async () => {
    const fetchMock = stubFetch(201, { taskId: TASK_ID, created: true });
    await requestContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID, REQUEST_ID);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `/api/works/${WORK_ID}/chapters/${CHAPTER_ID}/candidates/${CANDIDATE_ID}/continuity-review`,
    );
    expect(url).not.toContain('?');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    expect(init.body).toBe(JSON.stringify({ requestId: REQUEST_ID }));
    expect(init.signal).toBeUndefined();
    const headers = init.headers as Record<string, string>;
    expect(headers['accept']).toBe('application/json');
    expect(headers['content-type']).toBe('application/json');
  });

  it('AbortSignal 原样透传', async () => {
    const fetchMock = stubFetch(200, { taskId: TASK_ID, created: false });
    const controller = new AbortController();
    await requestContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID, REQUEST_ID, {
      signal: controller.signal,
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });

  it('本地非法参数直接 400 且不发请求', async () => {
    const fetchMock = stubFetch(201, { taskId: TASK_ID, created: true });
    const cases: Array<[unknown, unknown, unknown, unknown]> = [
      ['not-a-uuid', CHAPTER_ID, CANDIDATE_ID, REQUEST_ID],
      [WORK_ID, 'not-a-uuid', CANDIDATE_ID, REQUEST_ID],
      [WORK_ID, CHAPTER_ID, 'not-a-uuid', REQUEST_ID],
      [WORK_ID, CHAPTER_ID, CANDIDATE_ID, 'not-a-uuid'],
      [null, CHAPTER_ID, CANDIDATE_ID, REQUEST_ID],
      [WORK_ID, undefined, CANDIDATE_ID, REQUEST_ID],
      [WORK_ID, CHAPTER_ID, 123, REQUEST_ID],
      [WORK_ID, CHAPTER_ID, CANDIDATE_ID, ''],
    ];
    for (const [workId, chapterId, candidateId, requestId] of cases) {
      const error = await capture(
        requestContinuityReview(
          workId as string,
          chapterId as string,
          candidateId as string,
          requestId as string,
        ),
      );
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('VALIDATION_FAILED');
      expect((error as ApiError).status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('2xx 畸形 / 未知字段 / taskId 非 UUID / created 不匹配 → INTERNAL_ERROR', async () => {
    const cases: Array<{ status: number; body: unknown }> = [
      { status: 201, body: { taskId: TASK_ID, created: false } },
      { status: 200, body: { taskId: TASK_ID, created: true } },
      { status: 200, body: { taskId: TASK_ID, created: 'false' } },
      { status: 201, body: { taskId: 'not-a-uuid', created: true } },
      { status: 201, body: { taskId: TASK_ID } },
      { status: 201, body: { created: true } },
      { status: 201, body: { taskId: TASK_ID, created: true, provider: 'mock' } },
      { status: 201, body: { taskId: TASK_ID, created: true, requestId: REQUEST_ID } },
      { status: 201, body: null },
      { status: 201, body: [] },
      { status: 202, body: { taskId: TASK_ID, created: true } },
      { status: 204, body: null },
    ];

    for (const item of cases) {
      stubFetch(item.status, item.body);
      const error = await capture(
        requestContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID, REQUEST_ID),
      );
      expect(error, JSON.stringify(item)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, JSON.stringify(item)).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status, JSON.stringify(item)).toBe(item.status);
    }
  });

  it('401 / 403 / 404 / 409 稳定码原样保留', async () => {
    const cases: Array<{ status: number; code: string }> = [
      { status: 401, code: 'UNAUTHENTICATED' },
      { status: 403, code: 'FORBIDDEN' },
      { status: 404, code: 'CHAPTER_CANDIDATE_NOT_FOUND' },
      { status: 409, code: 'TASK_REQUEST_CONFLICT' },
    ];

    for (const item of cases) {
      stubFetch(item.status, { error: { code: item.code } });
      const error = await capture(
        requestContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID, REQUEST_ID),
      );
      expect(error, item.code).toBeInstanceOf(ApiError);
      expect((error as ApiError).code, item.code).toBe(item.code);
      expect((error as ApiError).status, item.code).toBe(item.status);
    }
  });

  it('未知错误码与畸形错误体收敛 INTERNAL_ERROR', async () => {
    stubFetch(404, { error: { code: 'SOMETHING_NEW' } });
    const unknown = await capture(
      requestContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID, REQUEST_ID),
    );
    expect((unknown as ApiError).code).toBe('INTERNAL_ERROR');
    expect((unknown as ApiError).status).toBe(404);

    stubFetch(500, { error: 'boom' });
    const malformed = await capture(
      requestContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID, REQUEST_ID),
    );
    expect((malformed as ApiError).code).toBe('INTERNAL_ERROR');
    expect((malformed as ApiError).status).toBe(500);
  });
});
