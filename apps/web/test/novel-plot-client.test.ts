/**
 * C1-B-B3-C：Plot 前端 API 严格解析与错误映射。
 *
 * 覆盖：合法 DTO / content、未知字段与畸形字段、数量与长度越界、
 * ordinal 必须从 1 连续、characterKeys 去重且引用当前 approved Characters、
 * 状态与 decision 自洽、UUID / 时间戳 / revision 固定值、
 * 404 保留错误码、畸形响应映射 INTERNAL_ERROR、decision 只发三字段。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  decidePlotArtifact,
  fetchPlotArtifact,
  parseChapterPlotArtifact,
  parseChapterPlotContent,
  parseChapterPlotDecisionResult,
  type ChapterPlotContent,
} from '../src/lib/api.js';

const APPROVED_KEYS = ['shen-yan', 'gu-heng'] as const;

function validContent(): ChapterPlotContent {
  return {
    premise: '旧港的灯塔记录被人为改写，守灯人必须在封港前找回原稿。',
    centralConflict: '公开真相会让同伴失去容身之处，沉默则会让整座港口的名字消失。',
    stakes: '一旦封港完成，所有被抹去的航路与船员名单都不会再被承认。',
    turningPoints: [
      {
        ordinal: 1,
        title: '发现被改写的航海日志',
        description: '沈砚在灯室夹层找到一本与官方记录矛盾的旧日志。',
        characterKeys: ['shen-yan'],
        intendedChange: '从被动守灯转为主动调查。',
      },
      {
        ordinal: 2,
        title: '与顾衡的第一次交易',
        description: '顾衡提出用原稿换取封港后的安全通行权。',
        characterKeys: ['shen-yan', 'gu-heng'],
        intendedChange: '两人的关系从旧友变成互相试探的交易对手。',
      },
      {
        ordinal: 3,
        title: '封港前夜的选择',
        description: '沈砚必须在灯塔点名仪式上公开原稿，或让它随潮水消失。',
        characterKeys: ['shen-yan', 'gu-heng'],
        intendedChange: '把私人真相变成所有守灯人共同承担的决定。',
      },
    ],
    climax: '点名仪式上，沈砚念出被抹去的名字，顾衡当场交出另一半原稿。',
    resolution: '封港被推迟，旧港的航路记录以新的方式被保存下来。',
    subplots: [
      {
        title: '旧灯油的记忆',
        description: '沈砚手上的烫伤与十年前的一场灯室事故有关。',
        characterKeys: ['shen-yan'],
        payoff: '事故记录成为证明原稿真实性的关键旁证。',
      },
    ],
    foreshadowing: [
      {
        label: '灯芯里的一截铁片',
        setupHint: '第一章的灯芯维护场景里，沈砚发现一截不属于灯塔的铁片。',
        plannedPayoff: '铁片最终证明旧日志来自另一座已废弃的灯塔。',
      },
    ],
    openQuestions: ['顾衡为什么愿意交出原稿？', '封港之后旧港的船还会回来吗？'],
  };
}

function artifactPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 2,
    revisionNo: 2,
    schemaVersion: 'plot@1.0.0',
    content: validContent(),
    sourceAgent: 'novel.plot',
    sourceAgentVersion: '1.0.0',
    charactersArtifactId: '55555555-5555-4555-8555-555555555555',
    charactersRevisionNo: 1,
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('parseChapterPlotContent', () => {
  it('解析全部字段并保留纯文本', () => {
    expect(parseChapterPlotContent(validContent(), APPROVED_KEYS)).toEqual(validContent());
  });

  it('拒绝未知字段、空白与超长文本', () => {
    expect(() =>
      parseChapterPlotContent({ ...validContent(), provider: 'mock' }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent({ ...validContent(), premise: '   ' }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent(
        { ...validContent(), centralConflict: 'x'.repeat(301) },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent(
        {
          ...validContent(),
          turningPoints: [{ ...validContent().turningPoints[0], title: 'x'.repeat(81) }],
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
  });

  it('拒绝数量越界：转折 3..10、支线 ≤6、伏笔 ≤10、问题 ≤6', () => {
    expect(() =>
      parseChapterPlotContent(
        { ...validContent(), turningPoints: validContent().turningPoints.slice(0, 2) },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent(
        {
          ...validContent(),
          turningPoints: Array.from({ length: 11 }, (_, index) => ({
            ...validContent().turningPoints[0],
            ordinal: index + 1,
          })),
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent(
        {
          ...validContent(),
          subplots: Array.from({ length: 7 }, () => validContent().subplots[0]),
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent(
        {
          ...validContent(),
          foreshadowing: Array.from({ length: 11 }, () => validContent().foreshadowing[0]),
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent(
        {
          ...validContent(),
          openQuestions: Array.from({ length: 7 }, (_, index) => `问题 ${index}`),
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
  });

  it('ordinal 必须从 1 连续递增', () => {
    const [first, second, third] = validContent().turningPoints;
    expect(() =>
      parseChapterPlotContent(
        {
          ...validContent(),
          turningPoints: [{ ...first, ordinal: 2 }, second, third],
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent(
        {
          ...validContent(),
          turningPoints: [first, { ...second, ordinal: 3 }, third],
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
  });

  it('characterKeys 必须 1..6、去重且引用当前 approved Characters', () => {
    const [first] = validContent().turningPoints;
    expect(() =>
      parseChapterPlotContent(
        { ...validContent(), turningPoints: [{ ...first, characterKeys: [] }] },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent(
        {
          ...validContent(),
          turningPoints: [
            { ...first, characterKeys: ['shen-yan', 'shen-yan'] },
            validContent().turningPoints[1],
            validContent().turningPoints[2],
          ],
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent(
        {
          ...validContent(),
          turningPoints: [
            { ...first, characterKeys: ['not-in-characters'] },
            validContent().turningPoints[1],
            validContent().turningPoints[2],
          ],
        },
        ['other-key'],
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotContent(
        { ...validContent(), subplots: [{ ...validContent().subplots[0], characterKeys: [] }] },
        APPROVED_KEYS,
      ),
    ).toThrow();
  });
});

describe('parseChapterPlotArtifact', () => {
  it('解析合法 DTO', () => {
    expect(parseChapterPlotArtifact(artifactPayload(), APPROVED_KEYS)).toEqual(artifactPayload());
  });

  it('拒绝未知字段、revision 不一致与固定 schema / source agent', () => {
    expect(() =>
      parseChapterPlotArtifact({ ...artifactPayload(), prompt: 'secret' }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseChapterPlotArtifact({ ...artifactPayload(), revisionNo: 1 }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseChapterPlotArtifact(
        { ...artifactPayload(), schemaVersion: 'plot@9.9.9' },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotArtifact({ ...artifactPayload(), sourceAgent: 'novel.characters' }, [
        'shen-yan',
        'gu-heng',
      ]),
    ).toThrow();
    expect(() =>
      parseChapterPlotArtifact({ ...artifactPayload(), charactersRevisionNo: 0 }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseChapterPlotArtifact(
        { ...artifactPayload(), charactersArtifactId: 'not-a-uuid' },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotArtifact({ ...artifactPayload(), artifactId: 'not-a-uuid' }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseChapterPlotArtifact({ ...artifactPayload(), runId: 'not-a-uuid' }, APPROVED_KEYS),
    ).toThrow();
  });

  it('悬空 characterKey 在 DTO 层直接拒绝', () => {
    const payload = artifactPayload();
    const content = validContent();
    const turningPoints = content.turningPoints.map((point, index) =>
      index === 0 ? { ...point, characterKeys: ['removed-character'] } : point,
    );
    expect(() =>
      parseChapterPlotArtifact(
        { ...payload, content: { ...content, turningPoints } },
        APPROVED_KEYS,
      ),
    ).toThrow();
  });

  it('decision 与状态自洽', () => {
    const decidedAt = '2026-01-01T00:00:00.000Z';
    expect(
      parseChapterPlotArtifact(
        {
          ...artifactPayload(),
          status: 'approved',
          decision: { value: 'approved', decidedAt },
        },
        APPROVED_KEYS,
      ).decision,
    ).toEqual({ value: 'approved', decidedAt });
    expect(() =>
      parseChapterPlotArtifact(
        { ...artifactPayload(), status: 'approved', decision: null },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotArtifact(
        {
          ...artifactPayload(),
          status: 'rejected',
          decision: { value: 'approved', decidedAt },
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotArtifact(
        {
          ...artifactPayload(),
          decision: { value: 'approved', decidedAt },
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterPlotArtifact(
        {
          ...artifactPayload(),
          status: 'approved',
          decision: { value: 'approved', decidedAt: 'not-a-date' },
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
  });
});

describe('fetchPlotArtifact', () => {
  it('请求正确路径并解析合法响应', async () => {
    const fetchMock = stubFetch(200, artifactPayload());
    const result = await fetchPlotArtifact('22222222-2222-4222-8222-222222222222', {
      approvedCharacterKeys: APPROVED_KEYS,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/novel-runs/22222222-2222-4222-8222-222222222222/artifacts/plot',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(result.status).toBe('pending_approval');
  });

  it('404 保留 NOVEL_ARTIFACT_NOT_FOUND', async () => {
    stubFetch(404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND', message: '不存在' } });
    const error = await fetchPlotArtifact('22222222-2222-4222-8222-222222222222', {
      approvedCharacterKeys: APPROVED_KEYS,
    }).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('NOVEL_ARTIFACT_NOT_FOUND');
  });

  it('畸形响应或悬空 characterKey 映射 INTERNAL_ERROR', async () => {
    stubFetch(200, { ...artifactPayload(), unexpected: true });
    const error = await fetchPlotArtifact('22222222-2222-4222-8222-222222222222', {
      approvedCharacterKeys: APPROVED_KEYS,
    }).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('INTERNAL_ERROR');
    expect((error as ApiError).status).toBe(500);

    const content = validContent();
    stubFetch(200, {
      ...artifactPayload(),
      content: {
        ...content,
        turningPoints: [
          { ...content.turningPoints[0], characterKeys: ['removed-character'] },
          content.turningPoints[1],
          content.turningPoints[2],
        ],
      },
    });
    const dangling = await fetchPlotArtifact('22222222-2222-4222-8222-222222222222', {
      approvedCharacterKeys: APPROVED_KEYS,
    }).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(dangling).toBeInstanceOf(ApiError);
    expect((dangling as ApiError).code).toBe('INTERNAL_ERROR');
  });
});

function decisionPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    revisionNo: 2,
    decision: 'approved',
    status: 'approved',
    decidedAt: '2026-01-01T00:00:00.000Z',
    runVersion: 7,
    deduplicated: false,
    ...overrides,
  };
}

describe('parseChapterPlotDecisionResult', () => {
  it('解析合法响应', () => {
    expect(parseChapterPlotDecisionResult(decisionPayload())).toEqual(decisionPayload());
  });

  it('要求 status === decision 且字段严格合法', () => {
    expect(() => parseChapterPlotDecisionResult(decisionPayload({ status: 'rejected' }))).toThrow();
    expect(() =>
      parseChapterPlotDecisionResult(decisionPayload({ artifactId: 'not-a-uuid' })),
    ).toThrow();
    expect(() =>
      parseChapterPlotDecisionResult(decisionPayload({ runId: 'not-a-uuid' })),
    ).toThrow();
    expect(() => parseChapterPlotDecisionResult(decisionPayload({ revisionNo: 0 }))).toThrow();
    expect(() => parseChapterPlotDecisionResult(decisionPayload({ runVersion: -1 }))).toThrow();
    expect(() =>
      parseChapterPlotDecisionResult(decisionPayload({ decidedAt: 'not-a-date' })),
    ).toThrow();
    expect(() =>
      parseChapterPlotDecisionResult(decisionPayload({ deduplicated: 'false' })),
    ).toThrow();
    expect(() => parseChapterPlotDecisionResult(decisionPayload({ extra: true }))).toThrow();
  });
});

describe('decidePlotArtifact', () => {
  it('只发送 expectedVersion / revisionNo / decision 三个字段', async () => {
    const fetchMock = stubFetch(200, decisionPayload());
    const result = await decidePlotArtifact(
      '22222222-2222-4222-8222-222222222222',
      '11111111-1111-4111-8111-111111111111',
      { expectedVersion: 7, revisionNo: 2, decision: 'rejected' },
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/novel-runs/22222222-2222-4222-8222-222222222222/artifacts/11111111-1111-4111-8111-111111111111/decision',
      expect.objectContaining({ method: 'POST' }),
    );
    const init = fetchMock.mock.calls[0]?.[1] as { body?: string } | undefined;
    expect(JSON.parse(init?.body ?? '{}')).toEqual({
      expectedVersion: 7,
      revisionNo: 2,
      decision: 'rejected',
    });
    expect(result.status).toBe('approved');
  });

  it('409 稳定错误码原样抛出', async () => {
    stubFetch(409, { error: { code: 'NOVEL_ARTIFACT_DECISION_STALE' } });
    const error = await decidePlotArtifact(
      '22222222-2222-4222-8222-222222222222',
      '11111111-1111-4111-8111-111111111111',
      { expectedVersion: 7, revisionNo: 2, decision: 'approved' },
    ).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('NOVEL_ARTIFACT_DECISION_STALE');
    expect((error as ApiError).status).toBe(409);
  });

  it('畸形成功响应收敛 INTERNAL_ERROR', async () => {
    stubFetch(200, decisionPayload({ status: 'pending_approval' }));
    const error = await decidePlotArtifact(
      '22222222-2222-4222-8222-222222222222',
      '11111111-1111-4111-8111-111111111111',
      { expectedVersion: 7, revisionNo: 2, decision: 'approved' },
    ).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('INTERNAL_ERROR');
    expect((error as ApiError).status).toBe(500);
  });
});
