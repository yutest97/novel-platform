/**
 * C1-B-D-C-D：Story Bible web client 严格解析、fetch 与 revision 请求构造。
 *
 * 覆盖：manifest / version / versions / nodes / revision result 的合法 DTO、
 * 每层未知与缺失字段、七类 sources、digest 与 UUID、版本一致性、列表排序、
 * 节点唯一性与父子环、稳定错误码透传、请求体只含契约字段、本地非法参数不发请求。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  fetchStoryBible,
  fetchStoryBibleNodes,
  fetchStoryBibleVersion,
  fetchStoryBibleVersions,
  parseStoryBibleManifest,
  parseStoryBibleNode,
  parseStoryBibleNodes,
  parseStoryBibleRevisionResult,
  parseStoryBibleSourceRef,
  parseStoryBibleVersion,
  parseStoryBibleVersions,
  saveStoryBibleRevision,
  type StoryBibleRevisionRequest,
} from '../src/lib/api.js';

const STORY_BIBLE_ID = '11111111-1111-4111-8111-111111111111';
const AUTHOR_ID = '22222222-2222-4222-8222-222222222222';
const WORK_ID = '33333333-3333-4333-8333-333333333333';
const BINDING_ID = '44444444-4444-4444-8444-444444444444';
const DIGEST = 'a'.repeat(64);

const ARTIFACT_IDS = {
  concept: '55555555-5555-4555-8555-555555555555',
  world: '66666666-6666-4666-8666-666666666666',
  characters: '77777777-7777-4777-8777-777777777777',
  plot: '88888888-8888-4888-8888-888888888888',
  master_outline: '99999999-9999-4999-8999-999999999999',
  volume_outline: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  chapter_outline: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
} as const;

function sourcesPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    concept: { artifactId: ARTIFACT_IDS.concept, revisionNo: 1 },
    world: { artifactId: ARTIFACT_IDS.world, revisionNo: 2 },
    characters: { artifactId: ARTIFACT_IDS.characters, revisionNo: 3 },
    plot: { artifactId: ARTIFACT_IDS.plot, revisionNo: 4 },
    master_outline: { artifactId: ARTIFACT_IDS.master_outline, revisionNo: 1 },
    volume_outline: { artifactId: ARTIFACT_IDS.volume_outline, revisionNo: 1 },
    chapter_outline: { artifactId: ARTIFACT_IDS.chapter_outline, revisionNo: 2 },
    ...overrides,
  };
}

function versionPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    storyBibleId: STORY_BIBLE_ID,
    versionNo: 2,
    sourceDigest: DIGEST,
    sources: sourcesPayload(),
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function manifestPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    storyBibleId: STORY_BIBLE_ID,
    authorId: AUTHOR_ID,
    workId: WORK_ID,
    bindingId: BINDING_ID,
    currentVersion: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    version: versionPayload(),
    ...overrides,
  };
}

function nodePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    nodeId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    nodeType: 'concept',
    nodeKey: 'premise',
    parentKey: null,
    ordinal: 0,
    title: '故事前提',
    body: '被抹去名字的守灯人。',
    metadata: { source: 'concept' },
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function nodesPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    storyBibleId: STORY_BIBLE_ID,
    versionNo: 2,
    sourceDigest: DIGEST,
    nodes: [
      nodePayload(),
      nodePayload({
        nodeId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        nodeType: 'location',
        nodeKey: 'harbor',
        parentKey: 'premise',
        ordinal: 1,
        title: '旧港',
        body: '封港前的旧港。',
        metadata: { source: 'world' },
      }),
      nodePayload({
        nodeId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        nodeType: 'question',
        nodeKey: 'q1',
        ordinal: 1,
        title: '待决问题 1',
        body: '旧港的船还会回来吗？',
        metadata: { source: 'concept', ordinal: 1 },
      }),
    ],
    ...overrides,
  };
}

function revisionResultPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    storyBibleId: STORY_BIBLE_ID,
    versionNo: 3,
    sourceDigest: DIGEST,
    nodeCount: 3,
    deduplicated: false,
    ...overrides,
  };
}

function revisionRequest(): StoryBibleRevisionRequest {
  return {
    expectedCurrentVersion: 2,
    nodes: [
      {
        nodeType: 'concept',
        nodeKey: 'premise',
        parentKey: null,
        ordinal: 0,
        title: '故事前提',
        body: '被抹去名字的守灯人。',
        metadata: { source: 'concept' },
      },
      {
        nodeType: 'location',
        nodeKey: 'harbor',
        parentKey: 'premise',
        ordinal: 1,
        title: '旧港',
        body: '封港前的旧港。',
        metadata: {},
      },
    ],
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

describe('parseStoryBibleManifest', () => {
  it('解析合法 manifest 并保持 version 与 header 一致', () => {
    const payload = manifestPayload();
    expect(parseStoryBibleManifest(payload)).toEqual(payload);
  });

  it('拒绝未知 / 缺失字段与错误类型', () => {
    expect(() => parseStoryBibleManifest({ ...manifestPayload(), provider: 'mock' })).toThrow();
    const missing = manifestPayload();
    delete missing['bindingId'];
    expect(() => parseStoryBibleManifest(missing)).toThrow();
    expect(() => parseStoryBibleManifest(manifestPayload({ currentVersion: '2' }))).toThrow();
    expect(() => parseStoryBibleManifest(manifestPayload({ workId: 'work-1' }))).toThrow();
  });

  it('currentVersion 与 version.versionNo 不一致时拒绝', () => {
    expect(() =>
      parseStoryBibleManifest(
        manifestPayload({ version: versionPayload({ versionNo: 1 }), currentVersion: 2 }),
      ),
    ).toThrow();
    expect(() =>
      parseStoryBibleManifest(
        manifestPayload({
          version: versionPayload({ storyBibleId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }),
        }),
      ),
    ).toThrow();
  });
});

describe('parseStoryBibleVersion 与 sources', () => {
  it('解析合法版本与七类来源', () => {
    const payload = versionPayload();
    expect(parseStoryBibleVersion(payload)).toEqual(payload);
    expect(parseStoryBibleSourceRef({ artifactId: ARTIFACT_IDS.concept, revisionNo: 1 })).toEqual({
      artifactId: ARTIFACT_IDS.concept,
      revisionNo: 1,
    });
  });

  it('sources 缺失或增加时拒绝', () => {
    const missing = sourcesPayload();
    delete missing['chapter_outline'];
    expect(() => parseStoryBibleVersion(versionPayload({ sources: missing }))).toThrow();
    expect(() =>
      parseStoryBibleVersion(versionPayload({ sources: sourcesPayload({ extra: null }) })),
    ).toThrow();
    expect(() =>
      parseStoryBibleVersion(
        versionPayload({
          sources: sourcesPayload({ concept: { artifactId: 'not-a-uuid', revisionNo: 1 } }),
        }),
      ),
    ).toThrow();
    expect(() =>
      parseStoryBibleVersion(
        versionPayload({
          sources: sourcesPayload({ world: { artifactId: ARTIFACT_IDS.world, revisionNo: 0 } }),
        }),
      ),
    ).toThrow();
  });

  it('digest 必须是 64 位小写 hex', () => {
    expect(() =>
      parseStoryBibleVersion(versionPayload({ sourceDigest: DIGEST.toUpperCase() })),
    ).toThrow();
    expect(() =>
      parseStoryBibleVersion(versionPayload({ sourceDigest: 'a'.repeat(63) })),
    ).toThrow();
    expect(() => parseStoryBibleVersion(versionPayload({ createdAt: 'not-a-date' }))).toThrow();
  });
});

describe('parseStoryBibleVersions', () => {
  it('解析严格降序列表', () => {
    const payload = {
      versions: [
        versionPayload({ versionNo: 3 }),
        versionPayload({ versionNo: 2 }),
        versionPayload({ versionNo: 1 }),
      ],
    };
    expect(parseStoryBibleVersions(payload)).toEqual(payload.versions);
  });

  it('乱序、重复或空列表时拒绝', () => {
    expect(() =>
      parseStoryBibleVersions({
        versions: [versionPayload({ versionNo: 1 }), versionPayload({ versionNo: 2 })],
      }),
    ).toThrow();
    expect(() =>
      parseStoryBibleVersions({
        versions: [versionPayload({ versionNo: 2 }), versionPayload({ versionNo: 2 })],
      }),
    ).toThrow();
    expect(() => parseStoryBibleVersions({ versions: [] })).toThrow();
    expect(() => parseStoryBibleVersions({ versions: [], total: 0 })).toThrow();
  });
});

describe('parseStoryBibleNode 与 parseStoryBibleNodes', () => {
  it('解析合法节点集合并保留 9 个字段', () => {
    const payload = nodesPayload();
    expect(parseStoryBibleNodes(payload)).toEqual(payload);
    expect(parseStoryBibleNode(nodePayload())).toEqual(nodePayload());
  });

  it('拒绝越界 nodeType、重复 nodeKey 与非法父键', () => {
    expect(() => parseStoryBibleNode(nodePayload({ nodeType: 'prompt' }))).toThrow();
    expect(() =>
      parseStoryBibleNodes(
        nodesPayload({
          nodes: [nodePayload(), nodePayload({ nodeId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' })],
        }),
      ),
    ).toThrow();
    expect(() =>
      parseStoryBibleNodes(nodesPayload({ nodes: [nodePayload({ parentKey: 'missing' })] })),
    ).toThrow();
    expect(() =>
      parseStoryBibleNodes(nodesPayload({ nodes: [nodePayload({ parentKey: 'premise' })] })),
    ).toThrow();
  });

  it('拒绝父子环与畸形节点字段', () => {
    expect(() =>
      parseStoryBibleNodes(
        nodesPayload({
          nodes: [
            nodePayload({ nodeKey: 'a', parentKey: 'b' }),
            nodePayload({
              nodeId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              nodeKey: 'b',
              parentKey: 'a',
            }),
          ],
        }),
      ),
    ).toThrow();
    expect(() => parseStoryBibleNode(nodePayload({ title: '   ' }))).toThrow();
    expect(() => parseStoryBibleNode(nodePayload({ body: 'x'.repeat(20_001) }))).toThrow();
    expect(() => parseStoryBibleNode(nodePayload({ metadata: [] }))).toThrow();
    expect(() => parseStoryBibleNode(nodePayload({ ordinal: -1 }))).toThrow();
  });

  it('拒绝 envelope 的 storyBibleId / versionNo / digest 不合法', () => {
    expect(() => parseStoryBibleNodes(nodesPayload({ storyBibleId: 'sb-1' }))).toThrow();
    expect(() => parseStoryBibleNodes(nodesPayload({ versionNo: 0 }))).toThrow();
    expect(() =>
      parseStoryBibleNodes(nodesPayload({ sourceDigest: 'a'.repeat(64) + '0' })),
    ).toThrow();
    expect(() => parseStoryBibleNodes({ ...nodesPayload(), nodes: 'none' })).toThrow();
  });

  it('nodes response 只接受 1..1000 个节点', () => {
    expect(() => parseStoryBibleNodes(nodesPayload({ nodes: [] }))).toThrow();

    const buildNodes = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        nodePayload({
          nodeId: `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`,
          nodeKey: `n-${index + 1}`,
          ordinal: index,
          title: `节点 ${index + 1}`,
          body: `正文 ${index + 1}`,
        }),
      );

    expect(parseStoryBibleNodes(nodesPayload({ nodes: buildNodes(1_000) })).nodes).toHaveLength(
      1_000,
    );
    expect(() => parseStoryBibleNodes(nodesPayload({ nodes: buildNodes(1_001) }))).toThrow();
  });
});

describe('parseStoryBibleRevisionResult', () => {
  it('解析成功响应并拒绝未知 / 缺失字段', () => {
    const payload = revisionResultPayload();
    expect(parseStoryBibleRevisionResult(payload)).toEqual(payload);
    expect(() => parseStoryBibleRevisionResult({ ...payload, runId: AUTHOR_ID })).toThrow();
    expect(() =>
      parseStoryBibleRevisionResult(revisionResultPayload({ deduplicated: 'false' })),
    ).toThrow();
    expect(() => parseStoryBibleRevisionResult(revisionResultPayload({ nodeCount: -1 }))).toThrow();
  });

  it('nodeCount 只接受 1..1000', () => {
    expect(parseStoryBibleRevisionResult(revisionResultPayload({ nodeCount: 1 })).nodeCount).toBe(
      1,
    );
    expect(
      parseStoryBibleRevisionResult(revisionResultPayload({ nodeCount: 1_000 })).nodeCount,
    ).toBe(1_000);
    expect(() => parseStoryBibleRevisionResult(revisionResultPayload({ nodeCount: 0 }))).toThrow();
    expect(() =>
      parseStoryBibleRevisionResult(revisionResultPayload({ nodeCount: 1_001 })),
    ).toThrow();
  });
});

describe('Story Bible fetch', () => {
  it('manifest GET 使用同源凭据并透传 signal', async () => {
    const fetchMock = stubFetch(200, manifestPayload());
    const controller = new AbortController();
    const result = await fetchStoryBible(WORK_ID, { signal: controller.signal });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/works/${WORK_ID}/story-bible`);
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    expect(init.signal).toBe(controller.signal);
    expect(result.storyBibleId).toBe(STORY_BIBLE_ID);
  });

  it('versions / version / nodes 使用正确 URL 与查询参数', async () => {
    const versionsMock = stubFetch(200, {
      versions: [versionPayload({ versionNo: 2 }), versionPayload({ versionNo: 1 })],
    });
    const versions = await fetchStoryBibleVersions(WORK_ID);
    expect(versions.map((item) => item.versionNo)).toEqual([2, 1]);
    expect((versionsMock.mock.calls[0] as [string, RequestInit])[0]).toBe(
      `/api/works/${WORK_ID}/story-bible/versions`,
    );

    const versionMock = stubFetch(200, versionPayload({ versionNo: 2 }));
    await fetchStoryBibleVersion(WORK_ID, 2);
    expect((versionMock.mock.calls[0] as [string, RequestInit])[0]).toBe(
      `/api/works/${WORK_ID}/story-bible/versions/2`,
    );

    const currentNodesMock = stubFetch(200, nodesPayload());
    await fetchStoryBibleNodes(WORK_ID);
    expect((currentNodesMock.mock.calls[0] as [string, RequestInit])[0]).toBe(
      `/api/works/${WORK_ID}/story-bible/nodes`,
    );

    const versionNodesMock = stubFetch(200, nodesPayload({ versionNo: 1 }));
    await fetchStoryBibleNodes(WORK_ID, 1);
    expect((versionNodesMock.mock.calls[0] as [string, RequestInit])[0]).toBe(
      `/api/works/${WORK_ID}/story-bible/nodes?versionNo=1`,
    );
  });

  it('404 / 409 / 400 稳定错误码原样保留', async () => {
    stubFetch(404, { error: { code: 'NOVEL_STORY_BIBLE_NOT_FOUND' } });
    const notFound = await capture(fetchStoryBible(WORK_ID));
    expect(notFound).toBeInstanceOf(ApiError);
    expect((notFound as ApiError).code).toBe('NOVEL_STORY_BIBLE_NOT_FOUND');
    expect((notFound as ApiError).status).toBe(404);

    stubFetch(409, { error: { code: 'NOVEL_STORY_BIBLE_CONFLICT' } });
    const conflict = await capture(saveStoryBibleRevision(WORK_ID, revisionRequest()));
    expect((conflict as ApiError).code).toBe('NOVEL_STORY_BIBLE_CONFLICT');
    expect((conflict as ApiError).status).toBe(409);

    stubFetch(400, { error: { code: 'VALIDATION_FAILED' } });
    const invalid = await capture(fetchStoryBibleVersions(WORK_ID));
    expect((invalid as ApiError).code).toBe('VALIDATION_FAILED');
    expect((invalid as ApiError).status).toBe(400);
  });

  it('每层畸形成功响应都收敛为 INTERNAL_ERROR', async () => {
    const cases: Array<() => Promise<unknown>> = [
      () => {
        stubFetch(200, { ...manifestPayload(), provider: 'mock' });
        return fetchStoryBible(WORK_ID);
      },
      () => {
        stubFetch(200, {
          versions: [versionPayload({ versionNo: 2 }), versionPayload({ versionNo: 2 })],
        });
        return fetchStoryBibleVersions(WORK_ID);
      },
      () => {
        stubFetch(200, { ...versionPayload(), sources: { concept: versionPayload() } });
        return fetchStoryBibleVersion(WORK_ID, 2);
      },
      () => {
        stubFetch(200, nodesPayload({ nodes: [nodePayload({ nodeType: 'prompt' })] }));
        return fetchStoryBibleNodes(WORK_ID);
      },
      () => {
        stubFetch(200, revisionResultPayload({ nodeCount: '3' }));
        return saveStoryBibleRevision(WORK_ID, revisionRequest());
      },
    ];

    for (const run of cases) {
      const error = await capture(run());
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('INTERNAL_ERROR');
      expect((error as ApiError).status).toBe(200);
    }
  });
});

describe('saveStoryBibleRevision 请求构造', () => {
  it('201 只发送 expectedCurrentVersion 与 7 字段 node', async () => {
    const fetchMock = stubFetch(201, revisionResultPayload());
    const controller = new AbortController();
    const result = await saveStoryBibleRevision(WORK_ID, revisionRequest(), {
      signal: controller.signal,
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/works/${WORK_ID}/story-bible/revisions`);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.signal).toBe(controller.signal);
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect(JSON.parse(init.body as string)).toEqual({
      expectedCurrentVersion: 2,
      nodes: [
        {
          nodeType: 'concept',
          nodeKey: 'premise',
          parentKey: null,
          ordinal: 0,
          title: '故事前提',
          body: '被抹去名字的守灯人。',
          metadata: { source: 'concept' },
        },
        {
          nodeType: 'location',
          nodeKey: 'harbor',
          parentKey: 'premise',
          ordinal: 1,
          title: '旧港',
          body: '封港前的旧港。',
          metadata: {},
        },
      ],
    });
    expect(result.versionNo).toBe(3);
  });

  it('200 幂等响应同样接受', async () => {
    stubFetch(200, revisionResultPayload({ versionNo: 2, deduplicated: true }));
    const result = await saveStoryBibleRevision(WORK_ID, revisionRequest());
    expect(result.deduplicated).toBe(true);
    expect(result.versionNo).toBe(2);
  });

  it('nodeKey / parentKey trim 后视为同一节点并发送 canonical key', async () => {
    const fetchMock = stubFetch(201, revisionResultPayload());
    await saveStoryBibleRevision(WORK_ID, {
      expectedCurrentVersion: 2,
      nodes: [
        {
          nodeType: 'concept',
          nodeKey: ' premise ',
          parentKey: null,
          ordinal: 0,
          title: '故事前提',
          body: '被抹去名字的守灯人。',
          metadata: { source: 'concept' },
        },
        {
          nodeType: 'location',
          nodeKey: 'harbor',
          parentKey: 'premise',
          ordinal: 1,
          title: '旧港',
          body: '封港前的旧港。',
          metadata: {},
        },
      ],
    });
    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string,
    ) as { nodes: Array<{ nodeKey: string; parentKey: string | null }> };
    expect(body.nodes[0]?.nodeKey).toBe('premise');
    expect(body.nodes[0]?.parentKey).toBeNull();
    expect(body.nodes[1]?.parentKey).toBe('premise');
  });

  it('trim 后重复 nodeKey 本地拒绝且不发请求', async () => {
    const fetchMock = stubFetch(201, revisionResultPayload());
    const error = await capture(
      saveStoryBibleRevision(WORK_ID, {
        expectedCurrentVersion: 2,
        nodes: [
          {
            nodeType: 'concept',
            nodeKey: 'a',
            parentKey: null,
            ordinal: 0,
            title: '甲',
            body: '甲',
            metadata: {},
          },
          {
            nodeType: 'concept',
            nodeKey: ' a ',
            parentKey: null,
            ordinal: 1,
            title: '乙',
            body: '乙',
            metadata: {},
          },
        ],
      }),
    );
    expect((error as ApiError).code).toBe('VALIDATION_FAILED');
    expect((error as ApiError).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('trim 后悬空 parent / 自指 / 环本地拒绝且不发请求', async () => {
    const cases: StoryBibleRevisionRequest[] = [
      {
        expectedCurrentVersion: 2,
        nodes: [
          {
            nodeType: 'location',
            nodeKey: 'harbor',
            parentKey: ' missing ',
            ordinal: 0,
            title: '旧港',
            body: '旧港',
            metadata: {},
          },
        ],
      },
      {
        expectedCurrentVersion: 2,
        nodes: [
          {
            nodeType: 'concept',
            nodeKey: 'a',
            parentKey: ' a ',
            ordinal: 0,
            title: '甲',
            body: '甲',
            metadata: {},
          },
        ],
      },
      {
        expectedCurrentVersion: 2,
        nodes: [
          {
            nodeType: 'concept',
            nodeKey: 'a',
            parentKey: ' b ',
            ordinal: 0,
            title: '甲',
            body: '甲',
            metadata: {},
          },
          {
            nodeType: 'concept',
            nodeKey: ' b ',
            parentKey: 'a',
            ordinal: 1,
            title: '乙',
            body: '乙',
            metadata: {},
          },
        ],
      },
    ];

    for (const request of cases) {
      const fetchMock = stubFetch(201, revisionResultPayload());
      const error = await capture(saveStoryBibleRevision(WORK_ID, request));
      expect((error as ApiError).code).toBe('VALIDATION_FAILED');
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it('title / body 发送前按 canonical text 统一换行与外层空白', async () => {
    const fetchMock = stubFetch(201, revisionResultPayload());
    await saveStoryBibleRevision(WORK_ID, {
      expectedCurrentVersion: 2,
      nodes: [
        {
          nodeType: 'concept',
          nodeKey: 'premise',
          parentKey: null,
          ordinal: 0,
          title: '  故事\r\n前提  ',
          body: '  第一行\r\n第二行\r第三行  ',
          metadata: {},
        },
      ],
    });
    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string,
    ) as { nodes: Array<{ title: string; body: string }> };
    expect(body.nodes[0]?.title).toBe('故事\n前提');
    expect(body.nodes[0]?.body).toBe('第一行\n第二行\n第三行');
  });

  it('本地非法 workId / versionNo 不发请求', async () => {
    const fetchMock = stubFetch(200, manifestPayload());
    const badWork = await capture(fetchStoryBible('work-1'));
    expect((badWork as ApiError).code).toBe('VALIDATION_FAILED');
    expect((badWork as ApiError).status).toBe(400);

    const badVersion = await capture(fetchStoryBibleVersion(WORK_ID, 0));
    expect((badVersion as ApiError).code).toBe('VALIDATION_FAILED');

    const badNodesVersion = await capture(fetchStoryBibleNodes(WORK_ID, -1));
    expect((badNodesVersion as ApiError).code).toBe('VALIDATION_FAILED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('本地非法 request 不发请求', async () => {
    const fetchMock = stubFetch(201, revisionResultPayload());
    const base = revisionRequest();

    const extraTopLevel = await capture(
      saveStoryBibleRevision(WORK_ID, {
        ...base,
        authorId: AUTHOR_ID,
      } as StoryBibleRevisionRequest),
    );
    expect((extraTopLevel as ApiError).code).toBe('VALIDATION_FAILED');

    const extraNodeField = await capture(
      saveStoryBibleRevision(WORK_ID, {
        expectedCurrentVersion: 2,
        nodes: [{ ...base.nodes[0], storyBibleId: STORY_BIBLE_ID }],
      } as unknown as StoryBibleRevisionRequest),
    );
    expect((extraNodeField as ApiError).code).toBe('VALIDATION_FAILED');

    const emptyNodes = await capture(
      saveStoryBibleRevision(WORK_ID, { expectedCurrentVersion: 2, nodes: [] }),
    );
    expect((emptyNodes as ApiError).code).toBe('VALIDATION_FAILED');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
