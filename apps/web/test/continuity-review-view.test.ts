/**
 * Continuity review 严格只读 client（C1-D-D-D-J）。
 *
 * 只测纯逻辑 + 客户端封装（无数据库、无浏览器）：
 * - 合法：queued + run=null、failed 稳定码、running、succeeded(true/false)；
 * - 严格：每层 exact-key、Symbol 键、白名单、UUID / 安全整数 / 时间戳；
 * - 不变量：passed / finishedAt / issueCount / issues 必须自洽；
 * - fetch：GET 形态、可选 signal、本地 UUID 校验零请求、200 才解析、
 *   404 `CONTINUITY_REVIEW_NOT_FOUND` 保留、401 / 403 / 未知码稳定。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, fetchContinuityReview } from '../src/lib/api.js';
import {
  ContinuityReviewPayloadError,
  parseContinuityReview,
  type ContinuityReviewView,
} from '../src/lib/continuity-review-view.js';

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '22222222-2222-4222-8222-222222222222';
const CANDIDATE_ID = '33333333-3333-4333-8333-333333333333';
const RUN_ID = '44444444-4444-4444-8444-444444444444';
const FACT_ID = '55555555-5555-4555-8555-555555555555';
const ISSUE_ID = '77777777-7777-4777-8777-777777777777';
const ISSUE_ID_2 = '88888888-8888-4888-8888-888888888888';

const CREATED_AT = '2026-11-22T01:00:00.000Z';
const STARTED_AT = '2026-11-22T01:00:01.000Z';
const FINISHED_AT = '2026-11-22T01:00:30.000Z';
const DECIDED_AT = '2026-11-22T01:05:00.000Z';

function issuePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ISSUE_ID,
    disposition: null,
    severity: 'high',
    category: 'realm',
    evidence: '他已是筑基期。',
    explanation: '上一章他仍是炼气期。',
    suggestion: '统一境界描述。',
    relatedFactIds: [FACT_ID],
    relatedNodeKeys: ['realm:protagonist'],
    relatedChapterNos: [3],
    ...overrides,
  };
}

function taskPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'queued',
    currentStep: null,
    errorCode: null,
    ...overrides,
  };
}

function runPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: RUN_ID,
    status: 'succeeded',
    passed: false,
    issueCount: 1,
    memoryTruncated: false,
    errorCode: null,
    attemptNo: 1,
    createdAt: CREATED_AT,
    startedAt: STARTED_AT,
    finishedAt: FINISHED_AT,
    issues: [issuePayload()],
    ...overrides,
  };
}

function payload(
  task: Record<string, unknown>,
  run: Record<string, unknown> | null,
): Record<string, unknown> {
  return { review: { task, run } };
}

const QUEUED: ContinuityReviewView = {
  task: { status: 'queued', currentStep: null, errorCode: null },
  run: null,
};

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

describe('parseContinuityReview', () => {
  it('queued + run=null 合法解析，且只重建白名单字段', () => {
    const result = parseContinuityReview(payload(taskPayload(), null));
    expect(result).toEqual(QUEUED);
    expect(Object.keys(result).sort()).toEqual(['run', 'task']);
    expect(Object.keys(result.task).sort()).toEqual(['currentStep', 'errorCode', 'status']);
    expect(result.run).toBeNull();
  });

  it('failed + PROVIDER_ERROR：task / run 都保留稳定码与失败不变量', () => {
    const result = parseContinuityReview(
      payload(
        taskPayload({
          status: 'failed',
          currentStep: 'execute_continuity_review',
          errorCode: 'PROVIDER_ERROR',
        }),
        runPayload({
          status: 'failed',
          passed: null,
          issueCount: 0,
          errorCode: 'PROVIDER_ERROR',
          attemptNo: 2,
          issues: [],
        }),
      ),
    );
    expect(result.task.status).toBe('failed');
    expect(result.task.errorCode).toBe('PROVIDER_ERROR');
    expect(result.run).toEqual({
      id: RUN_ID,
      status: 'failed',
      passed: null,
      issueCount: 0,
      memoryTruncated: false,
      errorCode: 'PROVIDER_ERROR',
      attemptNo: 2,
      createdAt: CREATED_AT,
      startedAt: STARTED_AT,
      finishedAt: FINISHED_AT,
      issues: [],
    });
  });

  it('failed + LEASE_EXHAUSTED / LEASE_EXPIRED 合法解析', () => {
    const exhausted = parseContinuityReview(
      payload(
        taskPayload({ status: 'failed', errorCode: 'LEASE_EXHAUSTED' }),
        runPayload({
          status: 'failed',
          passed: null,
          issueCount: 0,
          errorCode: 'LEASE_EXPIRED',
          issues: [],
        }),
      ),
    );
    expect(exhausted.task.errorCode).toBe('LEASE_EXHAUSTED');
    expect(exhausted.run?.errorCode).toBe('LEASE_EXPIRED');
  });

  it('running 合法解析：无结论、无 finishedAt、无问题', () => {
    const result = parseContinuityReview(
      payload(
        taskPayload({ status: 'processing', currentStep: 'execute_continuity_review' }),
        runPayload({
          status: 'running',
          passed: null,
          issueCount: 0,
          attemptNo: 3,
          finishedAt: null,
          issues: [],
        }),
      ),
    );
    expect(result.run?.status).toBe('running');
    expect(result.run?.passed).toBeNull();
    expect(result.run?.finishedAt).toBeNull();
    expect(result.run?.issueCount).toBe(0);
    expect(result.run?.issues).toEqual([]);
    expect(result.run?.attemptNo).toBe(3);
  });

  it('succeeded + passed=true + issues=[] 合法解析', () => {
    const result = parseContinuityReview(
      payload(
        taskPayload({ status: 'succeeded', currentStep: 'execute_continuity_review' }),
        runPayload({ passed: true, issueCount: 0, memoryTruncated: true, issues: [] }),
      ),
    );
    expect(result.run?.passed).toBe(true);
    expect(result.run?.issueCount).toBe(0);
    expect(result.run?.issues).toEqual([]);
    expect(result.run?.memoryTruncated).toBe(true);
    expect(result.run?.finishedAt).toBe(FINISHED_AT);
  });

  it('succeeded + passed=false：类别、严重度、引用与顺序原样返回', () => {
    const issues = [
      issuePayload({ severity: 'low', category: 'foreshadow', evidence: '伏笔未回收。' }),
      issuePayload({
        id: ISSUE_ID_2,
        severity: 'medium',
        category: 'timeline',
        evidence: '时间线倒退。',
        relatedFactIds: [FACT_ID, '66666666-6666-4666-8666-666666666666'],
        relatedNodeKeys: ['timeline:day-3', 'event:gate'],
        relatedChapterNos: [5, 7],
      }),
    ];
    const result = parseContinuityReview(
      payload(
        taskPayload({ status: 'succeeded' }),
        runPayload({ passed: false, issueCount: 2, issues }),
      ),
    );
    expect(result.run?.issueCount).toBe(2);
    expect(result.run?.issues).toEqual(issues);
    expect(result.run?.issues.map((item) => item.category)).toEqual(['foreshadow', 'timeline']);
    expect(result.run?.issues[1]?.relatedChapterNos).toEqual([5, 7]);
  });

  it('issue id 与 disposition：null 或 exact { decision, decidedAt } 原样重建', () => {
    const result = parseContinuityReview(
      payload(
        taskPayload({ status: 'succeeded' }),
        runPayload({
          issueCount: 2,
          issues: [
            issuePayload(),
            issuePayload({
              id: ISSUE_ID_2,
              disposition: { decision: 'handled', decidedAt: DECIDED_AT },
            }),
          ],
        }),
      ),
    );

    expect(result.run?.issues[0]).toMatchObject({ id: ISSUE_ID, disposition: null });
    expect(result.run?.issues[1]?.disposition).toEqual({
      decision: 'handled',
      decidedAt: DECIDED_AT,
    });
    expect(Object.keys(result.run?.issues[1]?.disposition ?? {}).sort()).toEqual([
      'decidedAt',
      'decision',
    ]);
  });

  it('issue id / disposition 畸形整份拒绝（未知字段、非法 decision、非时间戳、重复 id）', () => {
    const cases: unknown[] = [
      issuePayload({ id: 'not-a-uuid' }),
      issuePayload({ id: 123 }),
      issuePayload({ disposition: { decision: 'handled' } }),
      issuePayload({ disposition: { decision: 'handled', decidedAt: DECIDED_AT, extra: 1 } }),
      issuePayload({ disposition: { decision: 'accepted', decidedAt: DECIDED_AT } }),
      issuePayload({ disposition: { decision: 'handled', decidedAt: 'not-a-date' } }),
      issuePayload({ disposition: { decision: 'handled', decidedAt: '' } }),
      issuePayload({ disposition: 'handled' }),
      issuePayload({ disposition: [] }),
    ];
    for (const issue of cases) {
      expect(() =>
        parseContinuityReview(
          payload(taskPayload(), runPayload({ issueCount: 1, issues: [issue as never] })),
        ),
      ).toThrow(ContinuityReviewPayloadError);
    }

    // 同一 run 内 issue id 必须唯一
    expect(() =>
      parseContinuityReview(
        payload(
          taskPayload(),
          runPayload({ issueCount: 2, issues: [issuePayload(), issuePayload()] }),
        ),
      ),
    ).toThrow(ContinuityReviewPayloadError);
  });

  it('最外层 / review / task / run / issue 缺字段整份拒绝', () => {
    expect(() => parseContinuityReview({})).toThrow(ContinuityReviewPayloadError);
    expect(() => parseContinuityReview({ review: { task: taskPayload() } })).toThrow(
      ContinuityReviewPayloadError,
    );
    expect(() => parseContinuityReview({ review: { run: null } })).toThrow(
      ContinuityReviewPayloadError,
    );

    for (const key of Object.keys(taskPayload())) {
      const task = taskPayload();
      delete task[key];
      expect(() => parseContinuityReview(payload(task, null))).toThrow(
        ContinuityReviewPayloadError,
      );
    }
    for (const key of Object.keys(runPayload())) {
      const run = runPayload();
      delete run[key];
      expect(() => parseContinuityReview(payload(taskPayload(), run))).toThrow(
        ContinuityReviewPayloadError,
      );
    }
    for (const key of Object.keys(issuePayload())) {
      const issue = issuePayload();
      delete issue[key];
      expect(() =>
        parseContinuityReview(
          payload(taskPayload(), runPayload({ issueCount: 1, issues: [issue] })),
        ),
      ).toThrow(ContinuityReviewPayloadError);
    }
  });

  it('最外层 / review / task / run / issue 类型错误整份拒绝', () => {
    expect(() => parseContinuityReview(null)).toThrow(ContinuityReviewPayloadError);
    expect(() => parseContinuityReview([])).toThrow(ContinuityReviewPayloadError);
    expect(() => parseContinuityReview({ review: [] })).toThrow(ContinuityReviewPayloadError);
    expect(() => parseContinuityReview({ review: { task: [], run: null } })).toThrow(
      ContinuityReviewPayloadError,
    );
    expect(() => parseContinuityReview(payload(taskPayload({ status: 1 }), null))).toThrow(
      ContinuityReviewPayloadError,
    );
    expect(() =>
      parseContinuityReview(payload(taskPayload(), runPayload({ status: true }))),
    ).toThrow(ContinuityReviewPayloadError);
    expect(() => parseContinuityReview(payload(taskPayload(), runPayload({ issues: {} })))).toThrow(
      ContinuityReviewPayloadError,
    );
    expect(() =>
      parseContinuityReview(
        payload(taskPayload(), runPayload({ issues: [issuePayload({ evidence: 42 })] })),
      ),
    ).toThrow(ContinuityReviewPayloadError);
  });

  it('未知 task status / step、run status、severity、category 整份拒绝', () => {
    for (const status of ['pending', '', 'SUCCEEDED']) {
      expect(() => parseContinuityReview(payload(taskPayload({ status }), null))).toThrow(
        ContinuityReviewPayloadError,
      );
    }
    for (const currentStep of ['persist', '', 1]) {
      expect(() => parseContinuityReview(payload(taskPayload({ currentStep }), null))).toThrow(
        ContinuityReviewPayloadError,
      );
    }
    expect(() =>
      parseContinuityReview(payload(taskPayload(), runPayload({ status: 'queued' }))),
    ).toThrow(ContinuityReviewPayloadError);
    expect(() =>
      parseContinuityReview(
        payload(taskPayload(), runPayload({ issues: [issuePayload({ severity: 'critical' })] })),
      ),
    ).toThrow(ContinuityReviewPayloadError);
    expect(() =>
      parseContinuityReview(
        payload(taskPayload(), runPayload({ issues: [issuePayload({ category: 'magic' })] })),
      ),
    ).toThrow(ContinuityReviewPayloadError);
  });

  it('额外字段（provider / model / prompt / inputSnapshot / lease / attemptToken）整份拒绝', () => {
    const bodies: unknown[] = [
      { review: { task: taskPayload(), run: null }, provider: 'mock' },
      { review: { task: taskPayload({ prompt: 'SECRET' }), run: null } },
      {
        review: {
          task: taskPayload(),
          run: runPayload({ inputSnapshot: { candidateId: CANDIDATE_ID } }),
        },
      },
      { review: { task: taskPayload(), run: runPayload({ lease: { owner: 'w1' } }) } },
      { review: { task: taskPayload(), run: runPayload({ attemptToken: 'token' }) } },
      {
        review: {
          task: taskPayload(),
          run: runPayload({ issues: [issuePayload({ model: 'mock-model' })] }),
        },
      },
    ];
    for (const body of bodies) {
      expect(() => parseContinuityReview(body)).toThrow(ContinuityReviewPayloadError);
    }
  });

  it('Symbol 键整份拒绝', () => {
    const outer = payload(taskPayload(), null);
    Object.defineProperty(outer, Symbol('secret'), { value: 'x', enumerable: true });
    expect(() => parseContinuityReview(outer)).toThrow(ContinuityReviewPayloadError);

    const withSymbolTask = payload(taskPayload(), null);
    Object.defineProperty(
      (withSymbolTask['review'] as Record<string, unknown>)['task'],
      Symbol('s'),
      { value: 1 },
    );
    expect(() => parseContinuityReview(withSymbolTask)).toThrow(ContinuityReviewPayloadError);
  });

  it('不变量：issueCount 不一致、非 succeeded 带 passed / finishedAt / issues、failed 无 finishedAt', () => {
    expect(() =>
      parseContinuityReview(
        payload(taskPayload({ status: 'succeeded' }), runPayload({ issueCount: 2 })),
      ),
    ).toThrow(ContinuityReviewPayloadError);
    expect(() =>
      parseContinuityReview(
        payload(taskPayload({ status: 'succeeded' }), runPayload({ passed: null })),
      ),
    ).toThrow(ContinuityReviewPayloadError);
    expect(() =>
      parseContinuityReview(
        payload(taskPayload({ status: 'succeeded' }), runPayload({ finishedAt: null })),
      ),
    ).toThrow(ContinuityReviewPayloadError);
    expect(() =>
      parseContinuityReview(
        payload(
          taskPayload(),
          runPayload({
            status: 'running',
            passed: true,
            issueCount: 0,
            finishedAt: null,
            issues: [],
          }),
        ),
      ),
    ).toThrow(ContinuityReviewPayloadError);
    expect(() =>
      parseContinuityReview(
        payload(
          taskPayload(),
          runPayload({
            status: 'running',
            passed: null,
            issueCount: 0,
            finishedAt: FINISHED_AT,
            issues: [],
          }),
        ),
      ),
    ).toThrow(ContinuityReviewPayloadError);
    expect(() =>
      parseContinuityReview(
        payload(
          taskPayload(),
          runPayload({
            status: 'running',
            passed: null,
            issueCount: 1,
            finishedAt: null,
            issues: [issuePayload()],
          }),
        ),
      ),
    ).toThrow(ContinuityReviewPayloadError);
    expect(() =>
      parseContinuityReview(
        payload(
          taskPayload(),
          runPayload({
            status: 'failed',
            passed: null,
            issueCount: 0,
            finishedAt: null,
            issues: [],
          }),
        ),
      ),
    ).toThrow(ContinuityReviewPayloadError);
    expect(() =>
      parseContinuityReview(
        payload(
          taskPayload(),
          runPayload({ status: 'failed', passed: null, issueCount: 1, issues: [issuePayload()] }),
        ),
      ),
    ).toThrow(ContinuityReviewPayloadError);
  });

  it('UUID、正安全整数、非负安全整数、时间戳与引用数组边界', () => {
    for (const id of ['not-a-uuid', '', `${RUN_ID}x`, 1, null]) {
      expect(() => parseContinuityReview(payload(taskPayload(), runPayload({ id })))).toThrow(
        ContinuityReviewPayloadError,
      );
    }
    for (const attemptNo of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
      expect(() =>
        parseContinuityReview(payload(taskPayload(), runPayload({ attemptNo }))),
      ).toThrow(ContinuityReviewPayloadError);
    }
    for (const issueCount of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
      expect(() =>
        parseContinuityReview(payload(taskPayload(), runPayload({ issueCount }))),
      ).toThrow(ContinuityReviewPayloadError);
    }
    for (const key of ['createdAt', 'startedAt']) {
      for (const value of ['not-a-date', '', 1, null]) {
        expect(() =>
          parseContinuityReview(payload(taskPayload(), runPayload({ [key]: value }))),
        ).toThrow(ContinuityReviewPayloadError);
      }
    }
    for (const relatedChapterNos of [[0], [-1], [1.5], ['1'], [Number.MAX_SAFE_INTEGER + 1]]) {
      expect(() =>
        parseContinuityReview(
          payload(taskPayload(), runPayload({ issues: [issuePayload({ relatedChapterNos })] })),
        ),
      ).toThrow(ContinuityReviewPayloadError);
    }
    for (const key of ['relatedFactIds', 'relatedNodeKeys']) {
      for (const value of [[1], [''], ['ok', 2], 'ok']) {
        expect(() =>
          parseContinuityReview(
            payload(taskPayload(), runPayload({ issues: [issuePayload({ [key]: value })] })),
          ),
        ).toThrow(ContinuityReviewPayloadError);
      }
    }
  });
});

describe('fetchContinuityReview', () => {
  it('合法 200 严格解析并返回白名单结构', async () => {
    stubFetch(200, payload(taskPayload(), runPayload()));
    const result = await fetchContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID);
    expect(result.task).toEqual(QUEUED.task);
    expect(result.run?.issues).toHaveLength(1);
    expect(Object.keys(result).sort()).toEqual(['run', 'task']);
  });

  it('请求为 same-origin GET、无 body 与 query、no-store', async () => {
    const fetchMock = stubFetch(200, payload(taskPayload(), null));
    await fetchContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `/api/works/${WORK_ID}/chapters/${CHAPTER_ID}/candidates/${CANDIDATE_ID}/continuity-review`,
    );
    expect(url).not.toContain('?');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    expect(init.body).toBeUndefined();
    expect(init.signal).toBeUndefined();
    const headers = init.headers as Record<string, string>;
    expect(headers['accept']).toBe('application/json');
    expect(headers['content-type']).toBeUndefined();
  });

  it('AbortSignal 原样透传', async () => {
    const fetchMock = stubFetch(200, payload(taskPayload(), null));
    const controller = new AbortController();
    await fetchContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID, { signal: controller.signal });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });

  it('本地非法 id 直接 400 且不发请求', async () => {
    const fetchMock = stubFetch(200, payload(taskPayload(), null));
    const cases: Array<[unknown, unknown, unknown]> = [
      ['not-a-uuid', CHAPTER_ID, CANDIDATE_ID],
      [WORK_ID, 'not-a-uuid', CANDIDATE_ID],
      [WORK_ID, CHAPTER_ID, 'not-a-uuid'],
      [null, CHAPTER_ID, CANDIDATE_ID],
      [WORK_ID, undefined, CANDIDATE_ID],
      [WORK_ID, CHAPTER_ID, 123],
    ];
    for (const [workId, chapterId, candidateId] of cases) {
      const error = await capture(
        fetchContinuityReview(workId as string, chapterId as string, candidateId as string),
      );
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('VALIDATION_FAILED');
      expect((error as ApiError).status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('404 CONTINUITY_REVIEW_NOT_FOUND 原样保留', async () => {
    stubFetch(404, { error: { code: 'CONTINUITY_REVIEW_NOT_FOUND' } });
    const error = await capture(fetchContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID));
    expect((error as ApiError).code).toBe('CONTINUITY_REVIEW_NOT_FOUND');
    expect((error as ApiError).status).toBe(404);
  });

  it('401 / 403 沿用既有稳定码', async () => {
    stubFetch(401, { error: { code: 'UNAUTHENTICATED' } });
    const unauthenticated = await capture(fetchContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID));
    expect((unauthenticated as ApiError).code).toBe('UNAUTHENTICATED');
    expect((unauthenticated as ApiError).status).toBe(401);

    stubFetch(403, { error: { code: 'FORBIDDEN' } });
    const forbidden = await capture(fetchContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID));
    expect((forbidden as ApiError).code).toBe('FORBIDDEN');
    expect((forbidden as ApiError).status).toBe(403);
  });

  it('未知 404 码与畸形错误体收敛 INTERNAL_ERROR', async () => {
    stubFetch(404, { error: { code: 'SOMETHING_NEW' } });
    const unknownCode = await capture(fetchContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID));
    expect((unknownCode as ApiError).code).toBe('INTERNAL_ERROR');
    expect((unknownCode as ApiError).status).toBe(404);

    stubFetch(500, { error: 'boom' });
    const notObject = await capture(fetchContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID));
    expect((notObject as ApiError).code).toBe('INTERNAL_ERROR');
    expect((notObject as ApiError).status).toBe(500);
  });

  it('畸形 200 收敛 INTERNAL_ERROR 且不回显正文', async () => {
    const malformed: unknown[] = [
      payload(taskPayload(), runPayload({ issueCount: 2 })),
      { review: { task: taskPayload(), run: null }, provider: 'mock' },
      payload(taskPayload({ status: 'pending' }), null),
      payload(taskPayload(), runPayload({ id: 'not-a-uuid' })),
      payload(taskPayload(), runPayload({ issues: [issuePayload({ prompt: 'TOP-SECRET' })] })),
      [],
      null,
    ];

    for (const body of malformed) {
      stubFetch(200, body);
      const error = await capture(fetchContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID));
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status).toBe(200);
      expect((error as ApiError).message).toBe('服务内部错误，请稍后重试');
      expect((error as ApiError).message).not.toContain('TOP-SECRET');
    }
  });

  it('非 200 的 2xx 不按成功解析', async () => {
    for (const status of [201, 202, 204, 206]) {
      stubFetch(status, payload(taskPayload(), null));
      const error = await capture(fetchContinuityReview(WORK_ID, CHAPTER_ID, CANDIDATE_ID));
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status).toBe(status);
    }
  });
});
