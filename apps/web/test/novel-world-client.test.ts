/**
 * C1-B-B1-B2：World 前端 API 严格解析与错误映射。
 *
 * 覆盖：合法 DTO、未知字段 / 畸形字段 / 非法状态 / 非法 decision /
 * revision 不一致 / schema 与 source agent 固定值 / UUID 与时间戳 /
 * 空与超长字段 / 数组数量越界、404 保留错误码、
 * 畸形响应映射 INTERNAL_ERROR、decision 请求体白名单与冲突码保留。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  decideWorldArtifact,
  fetchWorldArtifact,
  messageOf,
  parseChapterWorldArtifact,
  parseChapterWorldContent,
  parseChapterWorldDecisionResult,
  type ChapterWorldContent,
} from '../src/lib/api.js';

function content(overrides: Partial<ChapterWorldContent> = {}): ChapterWorldContent {
  return {
    overview: '灵气复苏后的东方大陆，旧秩序正在崩塌。',
    coreRules: ['灵气只能通过契约流转', '死亡不可逆', '天规则不可直视'],
    locations: ['玄门废墟', '归墟海', '云上石城'],
    factions: ['守旧玄门', '新秩序同盟'],
    history: '三百年前的天裂之战改写了大陆规则。',
    constraints: ['越阶突破需要付出记忆代价', '契约一旦签订不可违背', '神器会反噬使用者'],
    openQuestions: ['师父是否还活着？'],
    ...overrides,
  };
}

function artifactPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 2,
    revisionNo: 2,
    schemaVersion: 'world@1.0.0',
    content: content(),
    sourceAgent: 'novel.world',
    sourceAgentVersion: '1.0.0',
    conceptArtifactId: '33333333-3333-4333-8333-333333333333',
    conceptRevisionNo: 1,
    decision: null,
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

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('parseChapterWorldContent', () => {
  it('解析全部字段并原样保留纯文本', () => {
    expect(parseChapterWorldContent(content())).toEqual(content());
  });

  it('拒绝未知字段与非法空字符串', () => {
    expect(() => parseChapterWorldContent({ ...content(), provider: 'mock' })).toThrow();
    expect(() => parseChapterWorldContent({ ...content(), overview: '   ' })).toThrow();
    expect(() => parseChapterWorldContent({ ...content(), history: '' })).toThrow();
    expect(() => parseChapterWorldContent({ ...content(), overview: 'x'.repeat(601) })).toThrow();
    expect(() => parseChapterWorldContent({ ...content(), history: 'x'.repeat(601) })).toThrow();
  });

  it('拒绝数组数量与元素长度越界', () => {
    expect(() => parseChapterWorldContent({ ...content(), coreRules: ['a', 'b'] })).toThrow();
    expect(() =>
      parseChapterWorldContent({ ...content(), coreRules: new Array(9).fill('规则') }),
    ).toThrow();
    expect(() =>
      parseChapterWorldContent({ ...content(), coreRules: ['x'.repeat(201)] }),
    ).toThrow();
    expect(() => parseChapterWorldContent({ ...content(), locations: ['a', 'b'] })).toThrow();
    expect(() =>
      parseChapterWorldContent({ ...content(), locations: new Array(11).fill('地点') }),
    ).toThrow();
    expect(() =>
      parseChapterWorldContent({ ...content(), locations: ['x'.repeat(121)] }),
    ).toThrow();
    expect(() => parseChapterWorldContent({ ...content(), factions: ['只有一个'] })).toThrow();
    expect(() =>
      parseChapterWorldContent({ ...content(), factions: new Array(9).fill('势力') }),
    ).toThrow();
    expect(() => parseChapterWorldContent({ ...content(), factions: ['x'.repeat(121)] })).toThrow();
    expect(() => parseChapterWorldContent({ ...content(), constraints: ['a', 'b'] })).toThrow();
    expect(() =>
      parseChapterWorldContent({ ...content(), constraints: new Array(9).fill('限制') }),
    ).toThrow();
    expect(() =>
      parseChapterWorldContent({ ...content(), constraints: ['x'.repeat(201)] }),
    ).toThrow();
    expect(() =>
      parseChapterWorldContent({ ...content(), openQuestions: new Array(6).fill('问题') }),
    ).toThrow();
    expect(() =>
      parseChapterWorldContent({ ...content(), openQuestions: ['x'.repeat(201)] }),
    ).toThrow();
    // 0 个开放问题是合法的。
    expect(parseChapterWorldContent({ ...content(), openQuestions: [] }).openQuestions).toEqual([]);
  });
});

describe('parseChapterWorldArtifact', () => {
  it('解析合法 DTO，字段与 GET 完全一致', () => {
    const parsed = parseChapterWorldArtifact(artifactPayload());
    expect(parsed).toEqual(artifactPayload());
    expect(Object.keys(parsed).sort()).toEqual([
      'artifactId',
      'conceptArtifactId',
      'conceptRevisionNo',
      'content',
      'currentRevision',
      'decision',
      'revisionNo',
      'runId',
      'schemaVersion',
      'sourceAgent',
      'sourceAgentVersion',
      'status',
    ]);
  });

  it('approved / rejected 必须与 decision 值一致', () => {
    expect(
      parseChapterWorldArtifact(
        artifactPayload({
          status: 'approved',
          decision: { value: 'approved', decidedAt: '2026-11-07T10:00:00.000Z' },
        }),
      ).decision?.value,
    ).toBe('approved');
    expect(
      parseChapterWorldArtifact(
        artifactPayload({
          status: 'rejected',
          decision: { value: 'rejected', decidedAt: '2026-11-07T10:00:00.000Z' },
        }),
      ).decision?.value,
    ).toBe('rejected');

    expect(() =>
      parseChapterWorldArtifact(
        artifactPayload({
          status: 'approved',
          decision: { value: 'rejected', decidedAt: '2026-11-07T10:00:00.000Z' },
        }),
      ),
    ).toThrow();
    expect(() => parseChapterWorldArtifact(artifactPayload({ status: 'approved' }))).toThrow();
    expect(() =>
      parseChapterWorldArtifact(
        artifactPayload({
          status: 'draft',
          decision: { value: 'approved', decidedAt: '2026-11-07T10:00:00.000Z' },
        }),
      ),
    ).toThrow();
  });

  it('拒绝未知字段（不会把 stateSummary / prompt / lease 带到界面）', () => {
    for (const forbidden of ['stateSummary', 'prompt', 'lockedBy', 'leaseUntil', 'provider']) {
      expect(() =>
        parseChapterWorldArtifact(artifactPayload({ [forbidden]: '泄漏字段' })),
      ).toThrow();
    }
  });

  it('拒绝非法 status / revision 与 schema / source agent 漂移', () => {
    for (const status of ['waiting', 'done', '', null, 'APPROVED']) {
      expect(() => parseChapterWorldArtifact(artifactPayload({ status }))).toThrow();
    }
    for (const revision of [0, -1, 1.5, '2', null]) {
      expect(() => parseChapterWorldArtifact(artifactPayload({ revisionNo: revision }))).toThrow();
      expect(() =>
        parseChapterWorldArtifact(artifactPayload({ currentRevision: revision })),
      ).toThrow();
      expect(() =>
        parseChapterWorldArtifact(artifactPayload({ conceptRevisionNo: revision })),
      ).toThrow();
    }
    expect(() =>
      parseChapterWorldArtifact(artifactPayload({ currentRevision: 3, revisionNo: 2 })),
    ).toThrow();
    expect(() =>
      parseChapterWorldArtifact(artifactPayload({ schemaVersion: 'world@1.1.0' })),
    ).toThrow();
    expect(() =>
      parseChapterWorldArtifact(artifactPayload({ sourceAgent: 'novel.concept' })),
    ).toThrow();
  });

  it('拒绝非法 artifact / run / concept UUID', () => {
    for (const key of ['artifactId', 'runId', 'conceptArtifactId']) {
      for (const value of ['not-a-uuid', '', null, 42]) {
        expect(() => parseChapterWorldArtifact(artifactPayload({ [key]: value }))).toThrow();
      }
    }
  });

  it('拒绝非法 decision 与不可解析时间戳', () => {
    for (const decision of [
      { value: 'accept', decidedAt: '2026-11-07T10:00:00.000Z' },
      { value: 'approved' },
      { value: 'approved', decidedAt: '   ' },
      { value: 'approved', decidedAt: 'not-a-date' },
      { value: 'approved', decidedAt: '2026-11-07T10:00:00.000Z', extra: true },
      { value: 'approved', decidedAt: 'x'.repeat(65) },
      'approved',
    ]) {
      expect(() =>
        parseChapterWorldArtifact(artifactPayload({ status: 'approved', decision })),
      ).toThrow();
    }
  });
});

describe('parseChapterWorldDecisionResult', () => {
  const result = {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    revisionNo: 2,
    decision: 'approved',
    status: 'approved',
    decidedAt: '2026-11-07T10:00:00.000Z',
    runVersion: 7,
    deduplicated: false,
  };

  it('解析合法响应；拒绝非法 decision / status / 额外字段', () => {
    expect(parseChapterWorldDecisionResult(result)).toEqual(result);
    expect(() => parseChapterWorldDecisionResult({ ...result, decision: 'accept' })).toThrow();
    expect(() => parseChapterWorldDecisionResult({ ...result, status: 'waiting' })).toThrow();
    // status 与 decision 必须自洽。
    expect(() => parseChapterWorldDecisionResult({ ...result, status: 'rejected' })).toThrow();
    expect(() => parseChapterWorldDecisionResult({ ...result, deduplicated: 'no' })).toThrow();
    expect(() => parseChapterWorldDecisionResult({ ...result, note: 'x' })).toThrow();
  });
});

describe('fetchWorldArtifact', () => {
  it('合法响应直接返回', async () => {
    stubFetch(200, artifactPayload());
    const parsed = await fetchWorldArtifact('run-1');
    expect(parsed.status).toBe('pending_approval');
  });

  it('404 保留 NOVEL_ARTIFACT_NOT_FOUND', async () => {
    stubFetch(404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' } });
    const failure = await rejectionOf(fetchWorldArtifact('run-1'));
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe('NOVEL_ARTIFACT_NOT_FOUND');
    expect((failure as ApiError).status).toBe(404);
  });

  it('畸形响应映射 INTERNAL_ERROR，且不回显原始字段', async () => {
    stubFetch(200, { ...artifactPayload(), stateSummary: 'secret' });
    const failure = await rejectionOf(fetchWorldArtifact('run-1'));
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe('INTERNAL_ERROR');
    expect((failure as Error).message).not.toContain('secret');
  });

  it('网络异常保持原样（由页面映射为网络文案）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    const failure = await rejectionOf(fetchWorldArtifact('run-1'));
    expect(failure).not.toBeInstanceOf(ApiError);
    expect(messageOf(failure)).toBe('网络异常，请稍后重试');
  });
});

describe('decideWorldArtifact', () => {
  it('只发送 expectedVersion / revisionNo / decision 三个字段', async () => {
    const fetchMock = stubFetch(201, {
      artifactId: '11111111-1111-4111-8111-111111111111',
      runId: 'run-1',
      revisionNo: 2,
      decision: 'rejected',
      status: 'rejected',
      decidedAt: '2026-11-07T10:00:00.000Z',
      runVersion: 8,
      deduplicated: false,
    });
    const result = await decideWorldArtifact('run-1', '11111111-1111-4111-8111-111111111111', {
      expectedVersion: 7,
      revisionNo: 2,
      decision: 'rejected',
    });
    expect(result.status).toBe('rejected');

    const call = fetchMock.mock.calls[0] as unknown as [string, { body?: string }];
    expect(call[0]).toBe(
      '/api/novel-runs/run-1/artifacts/11111111-1111-4111-8111-111111111111/decision',
    );
    const body = JSON.parse(call[1].body ?? '{}') as Record<string, unknown>;
    expect(body).toEqual({
      expectedVersion: 7,
      revisionNo: 2,
      decision: 'rejected',
    });
    expect(body['artifactType']).toBeUndefined();
  });

  it('409 冲突码保留，未被折叠成 INTERNAL_ERROR', async () => {
    for (const code of [
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
      'NOVEL_ARTIFACT_DECISION_STALE',
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
      'NOVEL_RUN_VERSION_CONFLICT',
    ]) {
      stubFetch(409, { error: { code } });
      const failure = await rejectionOf(
        decideWorldArtifact('run-1', 'artifact-1', {
          expectedVersion: 1,
          revisionNo: 1,
          decision: 'approved',
        }),
      );
      expect(failure).toBeInstanceOf(ApiError);
      expect((failure as ApiError).code).toBe(code);
      expect((failure as ApiError).message).not.toBe('');
    }
  });

  it('畸形成功响应映射 INTERNAL_ERROR', async () => {
    stubFetch(200, {
      artifactId: 'artifact-1',
      runId: 'run-1',
      revisionNo: 1,
      decision: 'approved',
      status: 'approved',
      decidedAt: '2026-11-07T10:00:00.000Z',
      runVersion: 2,
      deduplicated: false,
      prompt: 'must not leak',
    });
    const failure = await rejectionOf(
      decideWorldArtifact('run-1', 'artifact-1', {
        expectedVersion: 1,
        revisionNo: 1,
        decision: 'approved',
      }),
    );
    expect((failure as ApiError).code).toBe('INTERNAL_ERROR');
  });
});
