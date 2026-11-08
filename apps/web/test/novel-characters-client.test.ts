/**
 * C1-B-B2-B：Characters 前端 API 严格解析与错误映射。
 *
 * 覆盖：合法 DTO、未知字段 / 畸形字段 / 非法状态 / 非法 decision /
 * revision 不一致 / schema 与 source agent 固定值 / UUID 与时间戳 /
 * 空与超长字段 / 数组数量越界、404 保留错误码、畸形响应映射 INTERNAL_ERROR。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  decideCharactersArtifact,
  fetchCharactersArtifact,
  parseChapterCharactersArtifact,
  parseChapterCharactersContent,
  parseChapterCharactersDecisionResult,
  type ChapterCharactersContent,
} from '../src/lib/api.js';

const CHARACTER = {
  characterKey: 'shen-yan',
  name: '沈砚',
  role: 'protagonist' as const,
  identity: '长夜灯塔的年轻守灯人。',
  appearance: '左手有一道旧灯油烫伤。',
  personality: ['克制', '固执'],
  coreGoal: '找回被抹去的旧港航路记录。',
  motivation: '不愿再让一个名字因为沉默而消失。',
  innerConflict: '公开真相会让同伴失去容身之处。',
  secret: '他曾亲手抹去自己的姓氏。',
  growthArc: '从独自守灯，到学会把真相交给愿意共同承担的人。',
  relationships: [
    {
      targetKey: 'gu-heng',
      relation: '旧友与谈判对手',
      tension: '两人都需要同一份航海日志。',
    },
  ],
};

function validContent(): ChapterCharactersContent {
  return {
    characters: [
      CHARACTER,
      {
        ...CHARACTER,
        characterKey: 'gu-heng',
        name: '顾衡',
        role: 'antagonist',
        secret: null,
        relationships: [],
      },
    ],
  };
}

function artifactPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 2,
    revisionNo: 2,
    schemaVersion: 'characters@1.0.0',
    content: validContent(),
    sourceAgent: 'novel.characters',
    sourceAgentVersion: '1.0.0',
    worldArtifactId: '33333333-3333-4333-8333-333333333333',
    worldRevisionNo: 1,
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

describe('parseChapterCharactersContent', () => {
  it('解析全部字段并原样保留纯文本', () => {
    expect(parseChapterCharactersContent(validContent())).toEqual(validContent());
  });

  it('拒绝未知字段、空字符串、超长字段与非法角色', () => {
    expect(() => parseChapterCharactersContent({ ...validContent(), provider: 'mock' })).toThrow();
    expect(() =>
      parseChapterCharactersContent({
        characters: [{ ...CHARACTER, name: '   ' }, CHARACTER],
      }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersContent({
        characters: [{ ...CHARACTER, identity: '' }, CHARACTER],
      }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersContent({
        characters: [{ ...CHARACTER, coreGoal: 'x'.repeat(201) }, CHARACTER],
      }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersContent({
        characters: [{ ...CHARACTER, role: 'unknown' }, CHARACTER],
      }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersContent({
        characters: [{ ...CHARACTER, characterKey: 'Shen Yan' }, CHARACTER],
      }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersContent({
        characters: [{ ...CHARACTER, relationships: 'none' }, CHARACTER],
      }),
    ).toThrow();
  });

  it('拒绝数量越界与性格标签越界', () => {
    expect(() => parseChapterCharactersContent({ characters: [] })).toThrow();
    expect(() => parseChapterCharactersContent({ characters: [CHARACTER] })).toThrow();
    expect(() =>
      parseChapterCharactersContent({
        characters: [{ ...CHARACTER, personality: ['只有一条'] }, CHARACTER],
      }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersContent({
        characters: [{ ...CHARACTER, personality: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, CHARACTER],
      }),
    ).toThrow();
  });
});

describe('parseChapterCharactersArtifact', () => {
  it('解析合法 DTO', () => {
    expect(parseChapterCharactersArtifact(artifactPayload())).toEqual(artifactPayload());
  });

  it('拒绝未知字段、revision 不一致与固定 schema / source agent', () => {
    expect(() =>
      parseChapterCharactersArtifact({ ...artifactPayload(), prompt: 'secret' }),
    ).toThrow();
    expect(() => parseChapterCharactersArtifact({ ...artifactPayload(), revisionNo: 1 })).toThrow();
    expect(() =>
      parseChapterCharactersArtifact({ ...artifactPayload(), schemaVersion: 'characters@9.9.9' }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersArtifact({ ...artifactPayload(), sourceAgent: 'novel.world' }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersArtifact({ ...artifactPayload(), worldRevisionNo: 0 }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersArtifact({ ...artifactPayload(), worldArtifactId: 'not-a-uuid' }),
    ).toThrow();
  });

  it('decision 与状态自洽', () => {
    const decidedAt = '2026-01-01T00:00:00.000Z';
    expect(
      parseChapterCharactersArtifact({
        ...artifactPayload(),
        status: 'approved',
        decision: { value: 'approved', decidedAt },
      }).decision,
    ).toEqual({ value: 'approved', decidedAt });
    expect(() =>
      parseChapterCharactersArtifact({ ...artifactPayload(), status: 'approved', decision: null }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersArtifact({
        ...artifactPayload(),
        status: 'rejected',
        decision: { value: 'approved', decidedAt },
      }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersArtifact({
        ...artifactPayload(),
        decision: { value: 'approved', decidedAt },
      }),
    ).toThrow();
    expect(() =>
      parseChapterCharactersArtifact({
        ...artifactPayload(),
        status: 'approved',
        decision: { value: 'approved', decidedAt: 'not-a-date' },
      }),
    ).toThrow();
  });
});

describe('fetchCharactersArtifact', () => {
  it('请求正确路径并解析合法响应', async () => {
    const fetchMock = stubFetch(200, artifactPayload());
    const result = await fetchCharactersArtifact('22222222-2222-4222-8222-222222222222');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/novel-runs/22222222-2222-4222-8222-222222222222/artifacts/characters',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(result.status).toBe('pending_approval');
  });

  it('404 保留 NOVEL_ARTIFACT_NOT_FOUND', async () => {
    stubFetch(404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND', message: '不存在' } });
    const error = await fetchCharactersArtifact('22222222-2222-4222-8222-222222222222').then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('NOVEL_ARTIFACT_NOT_FOUND');
  });

  it('畸形响应映射 INTERNAL_ERROR', async () => {
    stubFetch(200, { ...artifactPayload(), unexpected: true });
    const error = await fetchCharactersArtifact('22222222-2222-4222-8222-222222222222').then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('INTERNAL_ERROR');
    expect((error as ApiError).status).toBe(500);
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

describe('parseChapterCharactersDecisionResult', () => {
  it('解析合法响应并保留服务端顺序无关字段', () => {
    expect(parseChapterCharactersDecisionResult(decisionPayload())).toEqual(decisionPayload());
  });

  it('要求 status === decision 且字段严格合法', () => {
    expect(() =>
      parseChapterCharactersDecisionResult(decisionPayload({ status: 'rejected' })),
    ).toThrow();
    expect(() =>
      parseChapterCharactersDecisionResult(decisionPayload({ artifactId: 'not-a-uuid' })),
    ).toThrow();
    expect(() =>
      parseChapterCharactersDecisionResult(decisionPayload({ runId: 'not-a-uuid' })),
    ).toThrow();
    expect(() =>
      parseChapterCharactersDecisionResult(decisionPayload({ revisionNo: 0 })),
    ).toThrow();
    expect(() =>
      parseChapterCharactersDecisionResult(decisionPayload({ runVersion: -1 })),
    ).toThrow();
    expect(() =>
      parseChapterCharactersDecisionResult(decisionPayload({ decidedAt: 'not-a-date' })),
    ).toThrow();
    expect(() =>
      parseChapterCharactersDecisionResult(decisionPayload({ deduplicated: 'false' })),
    ).toThrow();
    expect(() => parseChapterCharactersDecisionResult(decisionPayload({ extra: true }))).toThrow();
  });
});

describe('decideCharactersArtifact', () => {
  it('只发送 expectedVersion / revisionNo / decision 三个字段', async () => {
    const fetchMock = stubFetch(200, decisionPayload());
    const result = await decideCharactersArtifact(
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
    const error = await decideCharactersArtifact(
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
    const error = await decideCharactersArtifact(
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
