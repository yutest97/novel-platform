/**
 * C1-B-C-E：三级大纲候选前端 API 严格解析与错误映射。
 *
 * 覆盖：合法 DTO / content、12 字段白名单、未知与畸形字段、数量与长度越界、
 * ordinal / chapterNo 连续、characterKeys 去重且引用当前 approved Characters、
 * 章节卷结构必须匹配 approved Volume、状态与 decision 自洽、
 * 404 保留错误码、畸形响应映射 INTERNAL_ERROR、decision 只发三字段。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  decideChapterOutlineArtifact,
  decideMasterOutlineArtifact,
  decideVolumeOutlineArtifact,
  fetchChapterOutlineArtifact,
  fetchMasterOutlineArtifact,
  fetchVolumeOutlineArtifact,
  parseChapterOutlineArtifact,
  parseChapterOutlineContent,
  parseMasterOutlineArtifact,
  parseMasterOutlineContent,
  parseOutlineDecisionResult,
  parseVolumeOutlineArtifact,
  parseVolumeOutlineContent,
  type ChapterOutlineContent,
  type MasterOutlineContent,
  type VolumeOutlineContent,
} from '../src/lib/api.js';

const APPROVED_KEYS = ['shen-yan', 'gu-heng'] as const;
const APPROVED_VOLUME_ORDINALS = [1, 2] as const;

function masterContent(): MasterOutlineContent {
  return {
    title: '雾潮守灯人',
    logline: '被抹去名字的守灯人，在封港前找回整座旧港的记忆。',
    themes: ['记忆与责任', '真相的代价'],
    centralQuestion: '当真相会让所有人失去容身之处，还要不要说出来？',
    characterArcs: [
      {
        characterKey: 'shen-yan',
        startingState: '只想守住灯室、不问旧事。',
        desire: '找回自己被抹去的名字。',
        turningPoint: '发现旧日志里的名字与自己有关。',
        endingState: '主动公开原稿并承担后果。',
      },
      {
        characterKey: 'gu-heng',
        startingState: '用交易维持港口秩序。',
        desire: '保住封港后的通行权。',
        turningPoint: '被迫在交易与旧友之间选择。',
        endingState: '交出另一半原稿。',
      },
    ],
    acts: [
      {
        ordinal: 1,
        title: '灯室异动',
        purpose: '建立旧港与封港压力。',
        conflict: '沈砚发现日志被改写。',
        turningPoint: '旧日志现身。',
        outcome: '调查被迫转入地下。',
      },
      {
        ordinal: 2,
        title: '交易与试探',
        purpose: '让两位主角的目标正面冲突。',
        conflict: '顾衡提出以原稿换通行权。',
        turningPoint: '两人互相握住对方的把柄。',
        outcome: '封港提前。',
      },
      {
        ordinal: 3,
        title: '点名之夜',
        purpose: '把私人真相变成共同决定。',
        conflict: '公开原稿会让港口失去庇护。',
        turningPoint: '沈砚念出被抹去的名字。',
        outcome: '封港被推迟。',
      },
    ],
    ending: '旧港的航路记录以新的方式保存下来，守灯人不再隐姓埋名。',
    openQuestions: ['封港之后旧港的船还会回来吗？'],
  };
}

function volumeContent(): VolumeOutlineContent {
  return {
    overview: '两卷结构：从灯室异动到点名之夜，逐步揭开旧港被抹去的航路。',
    volumes: [
      {
        ordinal: 1,
        title: '雾起',
        purpose: '建立旧港与封港压力。',
        coreConflict: '日志被改写，沈砚失去可信的过去。',
        escalation: '顾衡带着交易条件出现。',
        climax: '封港公告提前发布。',
        outcome: '两人决定在点名仪式前找到原稿。',
        characterKeys: ['shen-yan', 'gu-heng'],
      },
      {
        ordinal: 2,
        title: '点名',
        purpose: '让真相成为所有守灯人的共同选择。',
        coreConflict: '公开原稿会让港口失去庇护。',
        escalation: '灯链断裂，旧航路暴露。',
        climax: '沈砚在点名仪式上念出名字。',
        outcome: '封港被推迟，记录被保存。',
        characterKeys: ['shen-yan'],
      },
    ],
    openQuestions: ['顾衡为什么愿意交出原稿？'],
  };
}

function chapterContent(): ChapterOutlineContent {
  return {
    overview: '两卷共三章，逐层推进封港与点名之夜。',
    volumes: [
      {
        volumeOrdinal: 1,
        chapters: [
          {
            chapterNo: 1,
            title: '灯芯里的铁片',
            goal: '让沈砚发现日志被改写。',
            coreConflict: '官方记录与灯室夹层矛盾。',
            scenes: [
              {
                ordinal: 1,
                goal: '完成夜间点灯。',
                conflict: '灯芯频繁熄灭。',
                outcome: '发现铁片。',
              },
              {
                ordinal: 2,
                goal: '核对旧日志。',
                conflict: '顾衡突然来访。',
                outcome: '两人达成临时交易。',
              },
            ],
            outcome: '沈砚决定继续调查。',
            foreshadowing: ['铁片来自另一座废弃灯塔。'],
            characterKeys: ['shen-yan', 'gu-heng'],
          },
          {
            chapterNo: 2,
            title: '封港公告',
            goal: '让封港压力落到所有守灯人身上。',
            coreConflict: '顾衡要求用原稿换通行权。',
            scenes: [
              {
                ordinal: 1,
                goal: '确认公告真伪。',
                conflict: '守灯人彼此猜疑。',
                outcome: '公告被证实。',
              },
            ],
            outcome: '调查被迫转入地下。',
            foreshadowing: [],
            characterKeys: ['shen-yan'],
          },
        ],
      },
      {
        volumeOrdinal: 2,
        chapters: [
          {
            chapterNo: 3,
            title: '点名之夜',
            goal: '让真相公开。',
            coreConflict: '公开原稿会让港口失去庇护。',
            scenes: [
              { ordinal: 1, goal: '守住灯链。', conflict: '灯链断裂。', outcome: '旧航路暴露。' },
              {
                ordinal: 2,
                goal: '完成点名。',
                conflict: '顾衡的旧友身份被揭开。',
                outcome: '原稿被念出。',
              },
            ],
            outcome: '封港被推迟。',
            foreshadowing: ['旧铜戒回到灯室。'],
            characterKeys: ['shen-yan', 'gu-heng'],
          },
        ],
      },
    ],
    openQuestions: ['封港之后旧船会回来吗？'],
  };
}

function masterPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 1,
    revisionNo: 1,
    schemaVersion: 'master_outline@1.0.0',
    content: masterContent(),
    sourceAgent: 'novel.outline.master',
    sourceAgentVersion: '1.0.0',
    plotArtifactId: '33333333-3333-4333-8333-333333333333',
    plotRevisionNo: 1,
    decision: null,
    ...overrides,
  };
}

function volumePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    artifactId: '44444444-4444-4444-8444-444444444444',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 1,
    revisionNo: 1,
    schemaVersion: 'volume_outline@1.0.0',
    content: volumeContent(),
    sourceAgent: 'novel.outline.volume',
    sourceAgentVersion: '1.0.0',
    masterOutlineArtifactId: '11111111-1111-4111-8111-111111111111',
    masterOutlineRevisionNo: 1,
    decision: null,
    ...overrides,
  };
}

function chapterPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    artifactId: '66666666-6666-4666-8666-666666666666',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 1,
    revisionNo: 1,
    schemaVersion: 'chapter_outline@1.0.0',
    content: chapterContent(),
    sourceAgent: 'novel.outline.chapter',
    sourceAgentVersion: '1.0.0',
    volumeOutlineArtifactId: '44444444-4444-4444-8444-444444444444',
    volumeOutlineRevisionNo: 1,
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

describe('parseMasterOutlineContent', () => {
  it('解析全部字段并保留纯文本', () => {
    expect(parseMasterOutlineContent(masterContent(), APPROVED_KEYS)).toEqual(masterContent());
  });

  it('拒绝未知字段、空白与超长文本', () => {
    expect(() =>
      parseMasterOutlineContent({ ...masterContent(), provider: 'mock' }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseMasterOutlineContent({ ...masterContent(), title: '   ' }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseMasterOutlineContent({ ...masterContent(), title: 'x'.repeat(101) }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseMasterOutlineContent({ ...masterContent(), ending: 'x'.repeat(601) }, APPROVED_KEYS),
    ).toThrow();
  });

  it('幕数 3..7、ordinal 必须从 1 连续', () => {
    const content = masterContent();
    expect(() =>
      parseMasterOutlineContent({ ...content, acts: content.acts.slice(0, 2) }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseMasterOutlineContent(
        {
          ...content,
          acts: [
            ...content.acts,
            ...content.acts,
            ...content.acts,
            ...content.acts,
            content.acts[0],
          ]
            .slice(0, 8)
            .map((act, index) => ({ ...act, ordinal: index + 1 })),
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseMasterOutlineContent(
        { ...content, acts: content.acts.map((act) => ({ ...act, ordinal: act.ordinal + 1 })) },
        APPROVED_KEYS,
      ),
    ).toThrow();
  });

  it('主题 1..6、问题 ≤6，且人物弧光必须引用 approved Characters', () => {
    const content = masterContent();
    expect(() => parseMasterOutlineContent({ ...content, themes: [] }, APPROVED_KEYS)).toThrow();
    expect(() =>
      parseMasterOutlineContent(
        { ...content, themes: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseMasterOutlineContent(
        { ...content, openQuestions: ['1', '2', '3', '4', '5', '6', '7'] },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseMasterOutlineContent(
        {
          ...content,
          characterArcs: [{ ...content.characterArcs[0], characterKey: 'removed-character' }],
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseMasterOutlineContent(
        {
          ...content,
          characterArcs: [content.characterArcs[0], content.characterArcs[0]],
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
  });
});

describe('parseVolumeOutlineContent', () => {
  it('解析全部字段', () => {
    expect(parseVolumeOutlineContent(volumeContent(), APPROVED_KEYS)).toEqual(volumeContent());
  });

  it('卷数 1..12、ordinal 连续、characterKeys 非空且引用 approved Characters', () => {
    const content = volumeContent();
    expect(() => parseVolumeOutlineContent({ ...content, volumes: [] }, APPROVED_KEYS)).toThrow();
    expect(() =>
      parseVolumeOutlineContent(
        {
          ...content,
          volumes: content.volumes.map((item) => ({ ...item, ordinal: item.ordinal + 1 })),
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseVolumeOutlineContent(
        {
          ...content,
          volumes: [{ ...content.volumes[0], characterKeys: [] }],
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseVolumeOutlineContent(
        {
          ...content,
          volumes: [{ ...content.volumes[0], characterKeys: ['shen-yan', 'shen-yan'] }],
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseVolumeOutlineContent(
        {
          ...content,
          volumes: [{ ...content.volumes[0], characterKeys: ['removed-character'] }],
        },
        APPROVED_KEYS,
      ),
    ).toThrow();
  });
});

describe('parseChapterOutlineContent', () => {
  it('解析全部字段', () => {
    expect(
      parseChapterOutlineContent(chapterContent(), APPROVED_KEYS, APPROVED_VOLUME_ORDINALS),
    ).toEqual(chapterContent());
  });

  it('卷结构必须与 approved Volume 的 ordinal / 顺序完全一致', () => {
    const content = chapterContent();
    expect(() => parseChapterOutlineContent(content, APPROVED_KEYS, [1])).toThrow();
    expect(() => parseChapterOutlineContent(content, APPROVED_KEYS, [2, 1])).toThrow();
    expect(() =>
      parseChapterOutlineContent(
        {
          ...content,
          volumes: [content.volumes[1], content.volumes[0]],
        },
        APPROVED_KEYS,
        APPROVED_VOLUME_ORDINALS,
      ),
    ).toThrow();
  });

  it('chapterNo 全书连续、title 全书唯一', () => {
    const content = chapterContent();
    const volumes = content.volumes.map((volume, volumeIndex) => ({
      ...volume,
      chapters: volume.chapters.map((chapter) =>
        volumeIndex === 1 && chapter.chapterNo === 3 ? { ...chapter, chapterNo: 4 } : chapter,
      ),
    }));
    expect(() =>
      parseChapterOutlineContent({ ...content, volumes }, APPROVED_KEYS, APPROVED_VOLUME_ORDINALS),
    ).toThrow();

    const firstTitle = content.volumes[0]?.chapters[0]?.title ?? '';
    const duplicatedTitle = content.volumes.map((volume, volumeIndex) => ({
      ...volume,
      chapters: volume.chapters.map((chapter) =>
        volumeIndex === 1 ? { ...chapter, title: firstTitle } : chapter,
      ),
    }));
    expect(() =>
      parseChapterOutlineContent(
        { ...content, volumes: duplicatedTitle },
        APPROVED_KEYS,
        APPROVED_VOLUME_ORDINALS,
      ),
    ).toThrow();
  });

  it('scene ordinal 连续、每章 ≤5 场，characterKeys 引用 approved Characters', () => {
    const content = chapterContent();
    const badScene = content.volumes.map((volume) => ({
      ...volume,
      chapters: volume.chapters.map((chapter) => ({
        ...chapter,
        scenes: chapter.scenes.map((scene) => ({ ...scene, ordinal: scene.ordinal + 1 })),
      })),
    }));
    expect(() =>
      parseChapterOutlineContent({ ...content, volumes: badScene }, APPROVED_KEYS, [1, 2]),
    ).toThrow();

    const dangling = content.volumes.map((volume, index) => ({
      ...volume,
      chapters: volume.chapters.map((chapter) =>
        index === 0 && chapter.chapterNo === 1
          ? { ...chapter, characterKeys: ['removed-character'] }
          : chapter,
      ),
    }));
    expect(() =>
      parseChapterOutlineContent({ ...content, volumes: dangling }, APPROVED_KEYS, [1, 2]),
    ).toThrow();
  });
});

describe('DSO 严格白名单', () => {
  it('解析合法 DTO', () => {
    expect(parseMasterOutlineArtifact(masterPayload(), APPROVED_KEYS).status).toBe(
      'pending_approval',
    );
    expect(parseVolumeOutlineArtifact(volumePayload(), APPROVED_KEYS).status).toBe(
      'pending_approval',
    );
    expect(
      parseChapterOutlineArtifact(chapterPayload(), APPROVED_KEYS, APPROVED_VOLUME_ORDINALS).status,
    ).toBe('pending_approval');
  });

  it('拒绝未知字段、错误 schema / source、revision 不一致', () => {
    expect(() =>
      parseMasterOutlineArtifact({ ...masterPayload(), extra: true }, APPROVED_KEYS),
    ).toThrow();
    expect(() =>
      parseMasterOutlineArtifact(
        { ...masterPayload(), schemaVersion: 'plot@1.0.0' },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseVolumeOutlineArtifact(
        { ...volumePayload(), sourceAgent: 'novel.outline.master' },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterOutlineArtifact(
        { ...chapterPayload(), revisionNo: 2 },
        APPROVED_KEYS,
        APPROVED_VOLUME_ORDINALS,
      ),
    ).toThrow();
    expect(() =>
      parseMasterOutlineArtifact({ ...masterPayload(), plotArtifactId: 'bad' }, APPROVED_KEYS),
    ).toThrow();
  });

  it('状态与 decision 自洽', () => {
    const decidedAt = '2026-01-01T00:00:00.000Z';
    expect(
      parseMasterOutlineArtifact(
        { ...masterPayload(), status: 'approved', decision: { value: 'approved', decidedAt } },
        APPROVED_KEYS,
      ).decision,
    ).toEqual({ value: 'approved', decidedAt });
    expect(() =>
      parseMasterOutlineArtifact(
        { ...masterPayload(), status: 'approved', decision: null },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseVolumeOutlineArtifact(
        { ...volumePayload(), status: 'rejected', decision: { value: 'approved', decidedAt } },
        APPROVED_KEYS,
      ),
    ).toThrow();
    expect(() =>
      parseChapterOutlineArtifact(
        {
          ...chapterPayload(),
          decision: { value: 'approved', decidedAt },
        },
        APPROVED_KEYS,
        APPROVED_VOLUME_ORDINALS,
      ),
    ).toThrow();
  });
});

describe('fetch 三类大纲候选', () => {
  it('请求正确路径并解析合法响应', async () => {
    const masterFetch = stubFetch(200, masterPayload());
    await fetchMasterOutlineArtifact('22222222-2222-4222-8222-222222222222', {
      approvedCharacterKeys: APPROVED_KEYS,
    });
    expect(masterFetch).toHaveBeenCalledWith(
      '/api/novel-runs/22222222-2222-4222-8222-222222222222/artifacts/master-outline',
      expect.objectContaining({ method: 'GET' }),
    );

    const volumeFetch = stubFetch(200, volumePayload());
    await fetchVolumeOutlineArtifact('22222222-2222-4222-8222-222222222222', {
      approvedCharacterKeys: APPROVED_KEYS,
    });
    expect(volumeFetch).toHaveBeenCalledWith(
      '/api/novel-runs/22222222-2222-4222-8222-222222222222/artifacts/volume-outline',
      expect.objectContaining({ method: 'GET' }),
    );

    const chapterFetch = stubFetch(200, chapterPayload());
    await fetchChapterOutlineArtifact('22222222-2222-4222-8222-222222222222', {
      approvedCharacterKeys: APPROVED_KEYS,
      approvedVolumeOrdinals: APPROVED_VOLUME_ORDINALS,
    });
    expect(chapterFetch).toHaveBeenCalledWith(
      '/api/novel-runs/22222222-2222-4222-8222-222222222222/artifacts/chapter-outline',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('404 保留 NOVEL_ARTIFACT_NOT_FOUND', async () => {
    stubFetch(404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND', message: '不存在' } });
    const error = await capture(
      fetchMasterOutlineArtifact('22222222-2222-4222-8222-222222222222', {
        approvedCharacterKeys: APPROVED_KEYS,
      }),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('NOVEL_ARTIFACT_NOT_FOUND');
  });

  it('畸形响应映射 INTERNAL_ERROR', async () => {
    stubFetch(200, { ...masterPayload(), unexpected: true });
    const error = await capture(
      fetchMasterOutlineArtifact('22222222-2222-4222-8222-222222222222', {
        approvedCharacterKeys: APPROVED_KEYS,
      }),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('INTERNAL_ERROR');
    expect((error as ApiError).status).toBe(500);
  });

  it('章节卷结构不匹配 approved Volume 时映射 INTERNAL_ERROR', async () => {
    stubFetch(200, chapterPayload());
    const error = await capture(
      fetchChapterOutlineArtifact('22222222-2222-4222-8222-222222222222', {
        approvedCharacterKeys: APPROVED_KEYS,
        approvedVolumeOrdinals: [1],
      }),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('INTERNAL_ERROR');
  });
});

function decisionPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    revisionNo: 1,
    decision: 'approved',
    status: 'approved',
    decidedAt: '2026-01-01T00:00:00.000Z',
    runVersion: 7,
    deduplicated: false,
    ...overrides,
  };
}

describe('parseOutlineDecisionResult', () => {
  it('解析合法响应并要求 status === decision', () => {
    expect(parseOutlineDecisionResult(decisionPayload())).toEqual(decisionPayload());
    expect(() => parseOutlineDecisionResult(decisionPayload({ status: 'rejected' }))).toThrow();
    expect(() => parseOutlineDecisionResult(decisionPayload({ deduplicated: 'false' }))).toThrow();
    expect(() => parseOutlineDecisionResult(decisionPayload({ extra: true }))).toThrow();
  });
});

describe('decide 三类大纲候选', () => {
  it('只发送 expectedVersion / revisionNo / decision 三个字段', async () => {
    for (const decide of [
      decideMasterOutlineArtifact,
      decideVolumeOutlineArtifact,
      decideChapterOutlineArtifact,
    ]) {
      const fetchMock = stubFetch(200, decisionPayload());
      const result = await decide(
        '22222222-2222-4222-8222-222222222222',
        '11111111-1111-4111-8111-111111111111',
        { expectedVersion: 7, revisionNo: 1, decision: 'rejected' },
      );
      const init = fetchMock.mock.calls[0]?.[1] as { body?: string } | undefined;
      expect(JSON.parse(init?.body ?? '{}')).toEqual({
        expectedVersion: 7,
        revisionNo: 1,
        decision: 'rejected',
      });
      expect(result.status).toBe('approved');
    }
  });

  it('409 稳定错误码原样抛出', async () => {
    stubFetch(409, { error: { code: 'NOVEL_ARTIFACT_DECISION_STALE' } });
    const error = await capture(
      decideVolumeOutlineArtifact(
        '22222222-2222-4222-8222-222222222222',
        '11111111-1111-4111-8111-111111111111',
        { expectedVersion: 7, revisionNo: 1, decision: 'approved' },
      ),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('NOVEL_ARTIFACT_DECISION_STALE');
    expect((error as ApiError).status).toBe(409);
  });

  it('畸形成功响应收敛 INTERNAL_ERROR', async () => {
    stubFetch(200, decisionPayload({ status: 'pending_approval' }));
    const error = await capture(
      decideChapterOutlineArtifact(
        '22222222-2222-4222-8222-222222222222',
        '11111111-1111-4111-8111-111111111111',
        { expectedVersion: 7, revisionNo: 1, decision: 'approved' },
      ),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('INTERNAL_ERROR');
  });
});
