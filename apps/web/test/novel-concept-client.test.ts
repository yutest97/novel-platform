/**
 * C1-B-A3：Concept 前端 API 严格解析与错误映射。
 *
 * 覆盖：合法 DTO、未知字段 / 畸形字段 / 非法状态 / 非法 decision /
 * revision 不一致 / 空与超长字段 / 数组数量越界、404 保留错误码、
 * 畸形响应映射 INTERNAL_ERROR、decision 请求体白名单与冲突码保留。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  decideConceptArtifact,
  fetchConceptArtifact,
  messageOf,
  parseChapterConceptArtifact,
  parseChapterConceptDecisionResult,
  type ChapterConceptContent,
} from '../src/lib/api.js';

function content(overrides: Partial<ChapterConceptContent> = {}): ChapterConceptContent {
  return {
    titleSuggestions: ['玄门问道', '山海归墟'],
    logline: '少年在崩塌的仙门中寻找失踪的师父。',
    coreConflict: '守护旧秩序还是重建新规则。',
    targetAudience: '男频玄幻读者',
    tone: '冷峻而克制',
    sellingPoints: ['宗门权谋', '境界突破', '师徒羁绊'],
    themes: ['传承', '抉择'],
    storyPromise: '每一卷揭开一层仙门真相。',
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
    schemaVersion: 'concept@1.0.0',
    content: content(),
    sourceAgent: 'novel.concept',
    sourceAgentVersion: '1.0.0',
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

describe('parseChapterConceptArtifact', () => {
  it('解析合法 DTO，字段与 A2 GET 完全一致', () => {
    const parsed = parseChapterConceptArtifact(artifactPayload());
    expect(parsed).toEqual({
      artifactId: '11111111-1111-4111-8111-111111111111',
      runId: '22222222-2222-4222-8222-222222222222',
      status: 'pending_approval',
      currentRevision: 2,
      revisionNo: 2,
      schemaVersion: 'concept@1.0.0',
      content: content(),
      sourceAgent: 'novel.concept',
      sourceAgentVersion: '1.0.0',
      decision: null,
    });
    expect(Object.keys(parsed).sort()).toEqual([
      'artifactId',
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
    const approved = parseChapterConceptArtifact(
      artifactPayload({
        status: 'approved',
        decision: { value: 'approved', decidedAt: '2026-11-07T10:00:00.000Z' },
      }),
    );
    expect(approved.decision?.value).toBe('approved');

    const rejected = parseChapterConceptArtifact(
      artifactPayload({
        status: 'rejected',
        decision: { value: 'rejected', decidedAt: '2026-11-07T10:00:00.000Z' },
      }),
    );
    expect(rejected.decision?.value).toBe('rejected');

    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({
          status: 'approved',
          decision: { value: 'rejected', decidedAt: '2026-11-07T10:00:00.000Z' },
        }),
      ),
    ).toThrow();
    expect(() => parseChapterConceptArtifact(artifactPayload({ status: 'approved' }))).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({
          status: 'draft',
          decision: { value: 'approved', decidedAt: '2026-11-07T10:00:00.000Z' },
        }),
      ),
    ).toThrow();
  });

  it('拒绝未知字段（不会把 stateSummary / prompt / lease 带到界面）', () => {
    for (const forbidden of ['stateSummary', 'prompt', 'lockedBy', 'leaseUntil']) {
      expect(() =>
        parseChapterConceptArtifact(artifactPayload({ [forbidden]: '泄漏字段' })),
      ).toThrow();
    }
    expect(() =>
      parseChapterConceptArtifact(artifactPayload({ content: { ...content(), provider: 'mock' } })),
    ).toThrow();
  });

  it('拒绝非法 status / decision / revision', () => {
    for (const status of ['waiting', 'done', '', null, 'APPROVED']) {
      expect(() => parseChapterConceptArtifact(artifactPayload({ status }))).toThrow();
    }
    for (const decision of [
      { value: 'accept', decidedAt: '2026-11-07T10:00:00.000Z' },
      { value: 'approved' },
      { value: 'approved', decidedAt: '   ' },
      { value: 'approved', decidedAt: '2026-11-07T10:00:00.000Z', extra: true },
      'approved',
    ]) {
      expect(() =>
        parseChapterConceptArtifact(artifactPayload({ status: 'approved', decision })),
      ).toThrow();
    }
    for (const revision of [0, -1, 1.5, '2', null]) {
      expect(() =>
        parseChapterConceptArtifact(artifactPayload({ revisionNo: revision })),
      ).toThrow();
      expect(() =>
        parseChapterConceptArtifact(artifactPayload({ currentRevision: revision })),
      ).toThrow();
    }
    expect(() =>
      parseChapterConceptArtifact(artifactPayload({ currentRevision: 3, revisionNo: 2 })),
    ).toThrow();
  });

  it('拒绝空字段与超长字段', () => {
    expect(() =>
      parseChapterConceptArtifact(artifactPayload({ content: { ...content(), logline: '   ' } })),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({ content: { ...content(), logline: 'x'.repeat(301) } }),
      ),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({ content: { ...content(), coreConflict: 'x'.repeat(301) } }),
      ),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({ content: { ...content(), targetAudience: 'x'.repeat(121) } }),
      ),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({ content: { ...content(), tone: 'x'.repeat(121) } }),
      ),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({ content: { ...content(), storyPromise: 'x'.repeat(301) } }),
      ),
    ).toThrow();
  });

  it('拒绝数组数量与元素长度越界', () => {
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({ content: { ...content(), titleSuggestions: [] } }),
      ),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({
          content: { ...content(), titleSuggestions: ['a', 'b', 'c', 'd'] },
        }),
      ),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({
          content: { ...content(), titleSuggestions: ['x'.repeat(81)] },
        }),
      ),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({
          content: { ...content(), sellingPoints: ['只有两个', '卖点'] },
        }),
      ),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({
          content: { ...content(), sellingPoints: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] },
        }),
      ),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(artifactPayload({ content: { ...content(), themes: [] } })),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({ content: { ...content(), themes: ['a', 'b', 'c', 'd', 'e', 'f'] } }),
      ),
    ).toThrow();
    expect(() =>
      parseChapterConceptArtifact(
        artifactPayload({
          content: { ...content(), openQuestions: ['a', 'b', 'c', 'd', 'e', 'f'] },
        }),
      ),
    ).toThrow();
    // 0 个开放问题是合法的。
    expect(
      parseChapterConceptArtifact(artifactPayload({ content: { ...content(), openQuestions: [] } }))
        .content.openQuestions,
    ).toEqual([]);
  });
});

describe('parseChapterConceptDecisionResult', () => {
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
    expect(parseChapterConceptDecisionResult(result)).toEqual(result);
    expect(() => parseChapterConceptDecisionResult({ ...result, decision: 'accept' })).toThrow();
    expect(() => parseChapterConceptDecisionResult({ ...result, status: 'waiting' })).toThrow();
    expect(() => parseChapterConceptDecisionResult({ ...result, deduplicated: 'no' })).toThrow();
    expect(() => parseChapterConceptDecisionResult({ ...result, note: 'x' })).toThrow();
  });
});

describe('fetchConceptArtifact', () => {
  it('合法响应直接返回', async () => {
    stubFetch(200, artifactPayload());
    const parsed = await fetchConceptArtifact('run-1');
    expect(parsed.status).toBe('pending_approval');
  });

  it('404 保留 NOVEL_ARTIFACT_NOT_FOUND', async () => {
    stubFetch(404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' } });
    const failure = await rejectionOf(fetchConceptArtifact('run-1'));
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe('NOVEL_ARTIFACT_NOT_FOUND');
    expect((failure as ApiError).status).toBe(404);
  });

  it('畸形响应映射 INTERNAL_ERROR，且不回显原始字段', async () => {
    stubFetch(200, { ...artifactPayload(), stateSummary: 'secret' });
    const failure = await rejectionOf(fetchConceptArtifact('run-1'));
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe('INTERNAL_ERROR');
    expect((failure as Error).message).not.toContain('secret');
  });

  it('网络异常保持原样（由页面映射为网络文案）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    const failure = await rejectionOf(fetchConceptArtifact('run-1'));
    expect(failure).not.toBeInstanceOf(ApiError);
    expect(messageOf(failure)).toBe('网络异常，请稍后重试');
  });
});

describe('decideConceptArtifact', () => {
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
    const result = await decideConceptArtifact('run-1', '11111111-1111-4111-8111-111111111111', {
      expectedVersion: 7,
      revisionNo: 2,
      decision: 'rejected',
    });
    expect(result.status).toBe('rejected');

    const call = fetchMock.mock.calls[0] as unknown as [string, { body?: string }];
    expect(call[0]).toBe(
      '/api/novel-runs/run-1/artifacts/11111111-1111-4111-8111-111111111111/decision',
    );
    expect(JSON.parse(call[1].body ?? '{}')).toEqual({
      expectedVersion: 7,
      revisionNo: 2,
      decision: 'rejected',
    });
  });

  it('409 冲突码保留，未被折叠成 INTERNAL_ERROR', async () => {
    for (const code of [
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
      'NOVEL_ARTIFACT_DECISION_STALE',
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
    ]) {
      stubFetch(409, { error: { code } });
      const failure = await rejectionOf(
        decideConceptArtifact('run-1', 'artifact-1', {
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
      decideConceptArtifact('run-1', 'artifact-1', {
        expectedVersion: 1,
        revisionNo: 1,
        decision: 'approved',
      }),
    );
    expect((failure as ApiError).code).toBe('INTERNAL_ERROR');
  });
});
