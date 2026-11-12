/**
 * C1-B-D-D-C：绑定初始化 web client（严格 parser / fetch 构造 / 错误映射）。
 *
 * 覆盖：首次 201 与幂等 200 的 6 字段结果、URL / method / Content-Type /
 * same-origin / body 仅 `{workId}`、AbortSignal 透传、本地 UUID 校验不发请求、
 * 401 / 403 / 404 / 409 稳定码保留、畸形成功响应收敛为 INTERNAL_ERROR 且
 * 不回显正文、200 / 201 之外的 2xx 不按成功解析。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  initializeNovelRunWork,
  parseNovelRunWorkInitializationResult,
} from '../src/lib/api.js';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const WORK_ID = '22222222-2222-4222-8222-222222222222';
const BINDING_ID = '33333333-3333-4333-8333-333333333333';
const STORY_BIBLE_ID = '44444444-4444-4444-8444-444444444444';

function resultPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    bindingId: BINDING_ID,
    bindingDeduplicated: false,
    storyBibleId: STORY_BIBLE_ID,
    versionNo: 1,
    versionDeduplicated: false,
    nodeCount: 12,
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

describe('parseNovelRunWorkInitializationResult', () => {
  it('接受恰好 6 个字段的合法结果', () => {
    const payload = resultPayload();
    expect(parseNovelRunWorkInitializationResult(payload)).toEqual(payload);
    expect(
      parseNovelRunWorkInitializationResult(
        resultPayload({
          bindingDeduplicated: true,
          versionDeduplicated: true,
          nodeCount: 1,
        }),
      ),
    ).toEqual(
      resultPayload({
        bindingDeduplicated: true,
        versionDeduplicated: true,
        nodeCount: 1,
      }),
    );
  });

  it('拒绝未知字段、缺失字段、数组、null 与非 object', () => {
    expect(() =>
      parseNovelRunWorkInitializationResult(resultPayload({ provider: 'mock' })),
    ).toThrow();
    for (const key of Object.keys(resultPayload())) {
      const missing = resultPayload();
      delete missing[key];
      expect(() => parseNovelRunWorkInitializationResult(missing)).toThrow();
    }
    expect(() => parseNovelRunWorkInitializationResult([])).toThrow();
    expect(() => parseNovelRunWorkInitializationResult(null)).toThrow();
    expect(() => parseNovelRunWorkInitializationResult('ok')).toThrow();
    expect(() => parseNovelRunWorkInitializationResult(undefined)).toThrow();
  });

  it('bindingId / storyBibleId 必须是 UUID', () => {
    expect(() =>
      parseNovelRunWorkInitializationResult(resultPayload({ bindingId: 'binding-1' })),
    ).toThrow();
    expect(() =>
      parseNovelRunWorkInitializationResult(resultPayload({ storyBibleId: 42 })),
    ).toThrow();
    expect(() =>
      parseNovelRunWorkInitializationResult(
        resultPayload({ bindingId: '11111111-1111-1111-1111-11111111111' }),
      ),
    ).toThrow();
  });

  it('两个 dedup 字段必须是 boolean', () => {
    expect(() =>
      parseNovelRunWorkInitializationResult(resultPayload({ bindingDeduplicated: 1 })),
    ).toThrow();
    expect(() =>
      parseNovelRunWorkInitializationResult(resultPayload({ versionDeduplicated: 'true' })),
    ).toThrow();
    expect(() =>
      parseNovelRunWorkInitializationResult(resultPayload({ versionDeduplicated: null })),
    ).toThrow();
  });

  it('versionNo 必须是整数 1', () => {
    for (const versionNo of [0, 2, -1, 1.5, '1', null]) {
      expect(() => parseNovelRunWorkInitializationResult(resultPayload({ versionNo }))).toThrow();
    }
  });

  it('nodeCount 必须是正整数', () => {
    for (const nodeCount of [0, -1, 1.5, '3', null]) {
      expect(() => parseNovelRunWorkInitializationResult(resultPayload({ nodeCount }))).toThrow();
    }
  });
});

describe('initializeNovelRunWork', () => {
  it('首次 201 返回严格 6 字段，且请求形态正确', async () => {
    const fetchMock = stubFetch(201, resultPayload());
    const result = await initializeNovelRunWork(RUN_ID, WORK_ID);

    expect(result).toEqual(resultPayload());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/novel-runs/${RUN_ID}/bind-work`);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    expect(init.signal).toBeUndefined();
    const headers = init.headers as Record<string, string>;
    expect(headers['accept']).toBe('application/json');
    expect(headers['content-type']).toBe('application/json');
    const sent = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(Object.keys(sent)).toEqual(['workId']);
    expect(sent).toEqual({ workId: WORK_ID });
  });

  it('幂等 200 原样返回两个 dedup 字段', async () => {
    stubFetch(200, resultPayload({ bindingDeduplicated: true, versionDeduplicated: true }));
    const both = await initializeNovelRunWork(RUN_ID, WORK_ID);
    expect(both.bindingDeduplicated).toBe(true);
    expect(both.versionDeduplicated).toBe(true);
    expect(both.bindingId).toBe(BINDING_ID);
    expect(both.storyBibleId).toBe(STORY_BIBLE_ID);
    expect(both.versionNo).toBe(1);

    stubFetch(200, resultPayload({ bindingDeduplicated: true, versionDeduplicated: false }));
    const bindingOnly = await initializeNovelRunWork(RUN_ID, WORK_ID);
    expect(bindingOnly.bindingDeduplicated).toBe(true);
    expect(bindingOnly.versionDeduplicated).toBe(false);
  });

  it('AbortSignal 原样透传', async () => {
    const fetchMock = stubFetch(201, resultPayload());
    const controller = new AbortController();
    await initializeNovelRunWork(RUN_ID, WORK_ID, { signal: controller.signal });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });

  it('runId / workId 缺失、畸形或非字符串时本地 400 且不发请求', async () => {
    const fetchMock = stubFetch(201, resultPayload());
    const cases: Array<[unknown, unknown]> = [
      ['not-a-uuid', WORK_ID],
      [RUN_ID, 'not-a-uuid'],
      ['', WORK_ID],
      [RUN_ID, ''],
      [undefined, WORK_ID],
      [RUN_ID, undefined],
      [null, WORK_ID],
      [RUN_ID, null],
      [123, WORK_ID],
      [RUN_ID, 123],
      [RUN_ID, ['x']],
      [`${RUN_ID} `, WORK_ID],
    ];

    for (const [runId, workId] of cases) {
      const error = await capture(initializeNovelRunWork(runId as string, workId as string));
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('VALIDATION_FAILED');
      expect((error as ApiError).status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('401 / 403 稳定码保留', async () => {
    stubFetch(401, { error: { code: 'UNAUTHENTICATED' } });
    const unauthenticated = await capture(initializeNovelRunWork(RUN_ID, WORK_ID));
    expect((unauthenticated as ApiError).code).toBe('UNAUTHENTICATED');
    expect((unauthenticated as ApiError).status).toBe(401);

    stubFetch(403, { error: { code: 'FORBIDDEN' } });
    const forbidden = await capture(initializeNovelRunWork(RUN_ID, WORK_ID));
    expect((forbidden as ApiError).code).toBe('FORBIDDEN');
    expect((forbidden as ApiError).status).toBe(403);
  });

  it('run / Work 404 稳定码保留', async () => {
    stubFetch(404, { error: { code: 'NOVEL_RUN_NOT_FOUND' } });
    const runNotFound = await capture(initializeNovelRunWork(RUN_ID, WORK_ID));
    expect((runNotFound as ApiError).code).toBe('NOVEL_RUN_NOT_FOUND');
    expect((runNotFound as ApiError).status).toBe(404);

    stubFetch(404, { error: { code: 'WORK_NOT_FOUND' } });
    const workNotFound = await capture(initializeNovelRunWork(RUN_ID, WORK_ID));
    expect((workNotFound as ApiError).code).toBe('WORK_NOT_FOUND');
    expect((workNotFound as ApiError).status).toBe(404);
  });

  it('409 稳定码保留（未完成 / 依赖 / 改绑 / Work 复用 / 并发 / 投影来源）', async () => {
    const codes = [
      'NOVEL_RUN_NOT_COMPLETED',
      'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED',
      'NOVEL_RUN_ALREADY_BOUND',
      'WORK_ALREADY_BOUND',
      'NOVEL_RUN_WORK_BINDING_CONFLICT',
      'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID',
    ];

    for (const code of codes) {
      stubFetch(409, { error: { code } });
      const error = await capture(initializeNovelRunWork(RUN_ID, WORK_ID));
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe(code);
      expect((error as ApiError).status).toBe(409);
    }
  });

  it('未知错误码与畸形错误体收敛为 INTERNAL_ERROR', async () => {
    stubFetch(409, { error: { code: 'SOMETHING_NEW' } });
    const unknownCode = await capture(initializeNovelRunWork(RUN_ID, WORK_ID));
    expect((unknownCode as ApiError).code).toBe('INTERNAL_ERROR');
    expect((unknownCode as ApiError).status).toBe(409);

    stubFetch(500, { error: 'boom' });
    const notObject = await capture(initializeNovelRunWork(RUN_ID, WORK_ID));
    expect((notObject as ApiError).code).toBe('INTERNAL_ERROR');
    expect((notObject as ApiError).status).toBe(500);
  });

  it('畸形成功响应收敛为 INTERNAL_ERROR 且不回显正文', async () => {
    const malformed: unknown[] = [
      resultPayload({ provider: 'mock', prompt: 'TOP-SECRET' }),
      resultPayload({ bindingId: 'binding-1', prompt: 'TOP-SECRET' }),
      resultPayload({ versionNo: 2, prompt: 'TOP-SECRET' }),
      resultPayload({ nodeCount: 0, prompt: 'TOP-SECRET' }),
      resultPayload({ bindingDeduplicated: 'false', prompt: 'TOP-SECRET' }),
      (() => {
        const missing = resultPayload();
        delete missing['storyBibleId'];
        return missing;
      })(),
      [],
      null,
    ];

    for (const body of malformed) {
      stubFetch(201, body);
      const error = await capture(initializeNovelRunWork(RUN_ID, WORK_ID));
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status).toBe(201);
      expect((error as ApiError).message).toBe('服务内部错误，请稍后重试');
      expect((error as ApiError).message).not.toContain('TOP-SECRET');
      expect((error as ApiError).message).not.toContain('mock');
    }
  });

  it('200 / 201 之外的 2xx 不按成功解析', async () => {
    for (const status of [202, 204, 206]) {
      stubFetch(status, resultPayload());
      const error = await capture(initializeNovelRunWork(RUN_ID, WORK_ID));
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status).toBe(status);
    }
  });
});
