/**
 * C1-B-D-D-D-B：绑定状态严格客户端（parser / fetch 构造 / 错误映射）。
 *
 * 覆盖：合法 200 的严格 6 字段、GET 形态与无 body、AbortSignal 透传、本地
 * runId 校验零请求、401 / 403 / 404 稳定码、未知 / 缺失 / 类型 / UUID /
 * revision / 时间戳畸形一律 INTERNAL_ERROR、非 200 的 2xx 不按成功解析、
 * 畸形响应不回显正文。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, fetchNovelRunWorkBinding, parseNovelRunWorkBinding } from '../src/lib/api.js';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const BINDING_ID = '33333333-3333-4333-8333-333333333333';
const WORK_ID = '22222222-2222-4222-8222-222222222222';
const ARTIFACT_ID = '44444444-4444-4444-8444-444444444444';
const BOUND_AT = '2026-11-13T03:04:05.000Z';

function bindingPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    bindingId: BINDING_ID,
    runId: RUN_ID,
    workId: WORK_ID,
    chapterOutlineArtifactId: ARTIFACT_ID,
    chapterOutlineRevisionNo: 1,
    boundAt: BOUND_AT,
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

describe('parseNovelRunWorkBinding', () => {
  it('接受恰好 6 个字段的合法结果并重新构造白名单', () => {
    expect(parseNovelRunWorkBinding(bindingPayload())).toEqual(bindingPayload());
    expect(parseNovelRunWorkBinding(bindingPayload({ chapterOutlineRevisionNo: 7 }))).toEqual(
      bindingPayload({ chapterOutlineRevisionNo: 7 }),
    );
  });

  it('拒绝未知字段、缺失字段、数组、null 与非 object', () => {
    expect(() => parseNovelRunWorkBinding(bindingPayload({ prompt: 'secret' }))).toThrow();
    for (const key of Object.keys(bindingPayload())) {
      const missing = bindingPayload();
      delete missing[key];
      expect(() => parseNovelRunWorkBinding(missing)).toThrow();
    }
    expect(() => parseNovelRunWorkBinding([])).toThrow();
    expect(() => parseNovelRunWorkBinding(null)).toThrow();
    expect(() => parseNovelRunWorkBinding('ok')).toThrow();
    expect(() => parseNovelRunWorkBinding(undefined)).toThrow();
  });

  it('四个 id 必须是 UUID', () => {
    for (const key of ['bindingId', 'runId', 'workId', 'chapterOutlineArtifactId']) {
      expect(() => parseNovelRunWorkBinding(bindingPayload({ [key]: 'not-a-uuid' }))).toThrow();
      expect(() => parseNovelRunWorkBinding(bindingPayload({ [key]: 42 }))).toThrow();
    }
  });

  it('revision 必须是正整数', () => {
    for (const revision of [0, -1, 1.5, '1', null]) {
      expect(() =>
        parseNovelRunWorkBinding(bindingPayload({ chapterOutlineRevisionNo: revision })),
      ).toThrow();
    }
  });

  it('boundAt 必须是可解析时间戳字符串', () => {
    for (const boundAt of ['not-a-date', '', 123, null, {}]) {
      expect(() => parseNovelRunWorkBinding(bindingPayload({ boundAt }))).toThrow();
    }
  });
});

describe('fetchNovelRunWorkBinding', () => {
  it('合法 200 返回严格 6 字段', async () => {
    stubFetch(200, bindingPayload());
    const result = await fetchNovelRunWorkBinding(RUN_ID);
    expect(result).toEqual(bindingPayload());
    expect(Object.keys(result).sort()).toEqual(Object.keys(bindingPayload()).sort());
  });

  it('请求为 same-origin GET、无 body 与 query、接受 JSON、no-store', async () => {
    const fetchMock = stubFetch(200, bindingPayload());
    await fetchNovelRunWorkBinding(RUN_ID);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/novel-runs/${RUN_ID}/binding`);
    expect(url).not.toContain('?');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    expect(init.body).toBeUndefined();
    expect(init.signal).toBeUndefined();
    const headers = init.headers as Record<string, string>;
    expect(headers['accept']).toBe('application/json');
    expect(headers['content-type']).toBeUndefined();
    expect(Object.keys(headers).sort()).toEqual(['accept']);
  });

  it('AbortSignal 原样透传', async () => {
    const fetchMock = stubFetch(200, bindingPayload());
    const controller = new AbortController();
    await fetchNovelRunWorkBinding(RUN_ID, { signal: controller.signal });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });

  it('runId 缺失、畸形或非字符串时本地 400 且不发请求', async () => {
    const fetchMock = stubFetch(200, bindingPayload());
    const cases: unknown[] = ['not-a-uuid', '', `${RUN_ID}x`, null, undefined, 123, ['x'], {}];

    for (const runId of cases) {
      const error = await capture(fetchNovelRunWorkBinding(runId as string));
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('VALIDATION_FAILED');
      expect((error as ApiError).status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('401 / 403 稳定码保留', async () => {
    stubFetch(401, { error: { code: 'UNAUTHENTICATED' } });
    const unauthenticated = await capture(fetchNovelRunWorkBinding(RUN_ID));
    expect((unauthenticated as ApiError).code).toBe('UNAUTHENTICATED');
    expect((unauthenticated as ApiError).status).toBe(401);

    stubFetch(403, { error: { code: 'FORBIDDEN' } });
    const forbidden = await capture(fetchNovelRunWorkBinding(RUN_ID));
    expect((forbidden as ApiError).code).toBe('FORBIDDEN');
    expect((forbidden as ApiError).status).toBe(403);
  });

  it('404 NOVEL_RUN_WORK_BINDING_NOT_FOUND 保留', async () => {
    stubFetch(404, { error: { code: 'NOVEL_RUN_WORK_BINDING_NOT_FOUND' } });
    const error = await capture(fetchNovelRunWorkBinding(RUN_ID));
    expect((error as ApiError).code).toBe('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
    expect((error as ApiError).status).toBe(404);
  });

  it('未知错误码与畸形错误体收敛 INTERNAL_ERROR', async () => {
    stubFetch(409, { error: { code: 'SOMETHING_NEW' } });
    const unknownCode = await capture(fetchNovelRunWorkBinding(RUN_ID));
    expect((unknownCode as ApiError).code).toBe('INTERNAL_ERROR');
    expect((unknownCode as ApiError).status).toBe(409);

    stubFetch(500, { error: 'boom' });
    const notObject = await capture(fetchNovelRunWorkBinding(RUN_ID));
    expect((notObject as ApiError).code).toBe('INTERNAL_ERROR');
    expect((notObject as ApiError).status).toBe(500);
  });

  it('畸形成功响应收敛 INTERNAL_ERROR 且不回显正文', async () => {
    const malformed: unknown[] = [
      bindingPayload({ provider: 'mock', prompt: 'TOP-SECRET' }),
      bindingPayload({ bindingId: 'binding-1', prompt: 'TOP-SECRET' }),
      bindingPayload({ runId: 'TOP-SECRET' }),
      bindingPayload({ chapterOutlineRevisionNo: 0, prompt: 'TOP-SECRET' }),
      bindingPayload({ boundAt: 'TOP-SECRET' }),
      (() => {
        const missing = bindingPayload();
        delete missing['workId'];
        return missing;
      })(),
      [],
      null,
    ];

    for (const body of malformed) {
      stubFetch(200, body);
      const error = await capture(fetchNovelRunWorkBinding(RUN_ID));
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status).toBe(200);
      expect((error as ApiError).message).toBe('服务内部错误，请稍后重试');
      expect((error as ApiError).message).not.toContain('TOP-SECRET');
      expect((error as ApiError).message).not.toContain('mock');
    }
  });

  it('非 200 的 2xx 不按成功解析', async () => {
    for (const status of [201, 202, 204, 206]) {
      stubFetch(status, bindingPayload());
      const error = await capture(fetchNovelRunWorkBinding(RUN_ID));
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status).toBe(status);
    }
  });
});
