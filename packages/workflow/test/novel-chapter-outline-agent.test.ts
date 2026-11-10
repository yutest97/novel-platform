/**
 * C1-B-C-C：Chapter Outline Agent / MockProvider 契约测试（纯内存）。
 *
 * 覆盖：严格 Schema、六源 approved 输入、volumes 必须与 approved Volume Outline
 * 的卷数 / ordinal / 顺序一致、chapterNo 全书连续、title 全书唯一、
 * scenes.ordinal 连续、characterKeys 白名单 / 重复 / 数量、foreshadowing /
 * openQuestions 去重、危险文本与正文 / 对白稿 / Story Bible / 分卷大纲替代稿拒绝、
 * Mock 确定性 / 不回显作者原文 / 跟随 approved Volume Outline 与 Characters、
 * 组合 Mock Provider 身份分派、语义失败仍保留安全调用元数据。
 */

import { describe, expect, it } from 'vitest';

import { AgentInputInvalidError, AgentOutputInvalidError, AgentRunner } from '../src/agent.js';
import {
  MAX_CHAPTER_OUTLINE_CHARACTER_KEYS,
  MAX_CHAPTER_OUTLINE_FORESHADOWING,
  MAX_CHAPTER_OUTLINE_OPEN_QUESTIONS,
  NOVEL_CHARACTERS_MOCK_OUTPUT,
  NOVEL_CHAPTER_OUTLINE_AGENT,
  NOVEL_CHAPTER_OUTLINE_INPUT_SCHEMA,
  NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT,
  NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION,
  NOVEL_CONCEPT_MOCK_OUTPUT,
  NOVEL_MASTER_OUTLINE_MOCK_OUTPUT,
  NOVEL_PLOT_MOCK_OUTPUT,
  NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT,
  NOVEL_WORLD_MOCK_OUTPUT,
  buildNovelChapterOutlineMockOutput,
  createNovelChapterOutlineMockProvider,
  createNovelMockProvider,
  runNovelChapterOutline,
  validateNovelChapterOutlineOutput,
  type NovelChapterOutlineInput,
  type NovelChapterOutlineOutput,
} from '../src/index.js';
import { MockProvider, type MockJsonValue } from '../src/providers/mock.js';

const IDS = {
  concept: '11111111-1111-4111-8111-111111111111',
  world: '22222222-2222-4222-8222-222222222222',
  characters: '33333333-3333-4333-8333-333333333333',
  plot: '44444444-4444-4444-8444-444444444444',
  master_outline: '55555555-5555-4555-8555-555555555555',
  volume_outline: '66666666-6666-4666-8666-666666666666',
} as const;

const VALID_INPUT: NovelChapterOutlineInput = {
  requestText: '把已批准的分卷拆成章节级结构，不要正文。',
  authorFocus: null,
  sourceRevisions: {
    concept: { artifactId: IDS.concept, revisionNo: 1, content: NOVEL_CONCEPT_MOCK_OUTPUT },
    world: { artifactId: IDS.world, revisionNo: 2, content: NOVEL_WORLD_MOCK_OUTPUT },
    characters: {
      artifactId: IDS.characters,
      revisionNo: 3,
      content: NOVEL_CHARACTERS_MOCK_OUTPUT,
    },
    plot: { artifactId: IDS.plot, revisionNo: 4, content: NOVEL_PLOT_MOCK_OUTPUT },
    master_outline: {
      artifactId: IDS.master_outline,
      revisionNo: 5,
      content: NOVEL_MASTER_OUTLINE_MOCK_OUTPUT,
    },
    volume_outline: {
      artifactId: IDS.volume_outline,
      revisionNo: 6,
      content: NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT,
    },
  },
};

const ALLOWED_KEYS = VALID_INPUT.sourceRevisions.characters.content.characters.map(
  (character) => character.characterKey,
);

const APPROVED_VOLUME_ORDINALS = VALID_INPUT.sourceRevisions.volume_outline.content.volumes.map(
  (volume) => volume.ordinal,
);

interface MutableChapter {
  chapterNo: number;
  title: string;
  goal: string;
  coreConflict: string;
  scenes: { ordinal: number; goal: string; conflict: string; outcome: string }[];
  outcome: string;
  foreshadowing: string[];
  characterKeys: string[];
  [key: string]: unknown;
}

interface MutableChapterOutline {
  overview: string;
  volumes: { volumeOrdinal: number; chapters: MutableChapter[]; [key: string]: unknown }[];
  openQuestions: string[];
  [key: string]: unknown;
}

function cloneMock(): MutableChapterOutline {
  return JSON.parse(JSON.stringify(NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT)) as MutableChapterOutline;
}

function expectInvalid(output: unknown, reason?: string): void {
  let error: unknown;
  try {
    validateNovelChapterOutlineOutput(output, ALLOWED_KEYS, APPROVED_VOLUME_ORDINALS);
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(AgentOutputInvalidError);
  if (reason !== undefined) {
    expect(
      (error as AgentOutputInvalidError).issues.some((issue) => issue.message === reason),
    ).toBe(true);
  }
}

describe('novel.outline.chapter 契约', () => {
  it('固定 name / promptVersion / schemaVersion，输入声明六源 approved 前置', () => {
    expect(NOVEL_CHAPTER_OUTLINE_AGENT.name).toBe('novel.outline.chapter');
    expect(NOVEL_CHAPTER_OUTLINE_AGENT.promptVersion).toBe('1.0.0');
    expect(NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION).toBe('chapter_outline@1.0.0');
    expect(NOVEL_CHAPTER_OUTLINE_INPUT_SCHEMA['additionalProperties']).toBe(false);
    const sourceRevisions = (
      NOVEL_CHAPTER_OUTLINE_INPUT_SCHEMA['properties'] as Record<string, Record<string, unknown>>
    )['sourceRevisions'] as Record<string, unknown>;
    expect(sourceRevisions['required']).toEqual([
      'concept',
      'world',
      'characters',
      'plot',
      'master_outline',
      'volume_outline',
    ]);
    expect(sourceRevisions['additionalProperties']).toBe(false);
  });

  it('合法输出通过并 trim 所有文本', () => {
    const output = cloneMock();
    output.overview = `  ${output.overview}  `;
    output.volumes[0]!.chapters[0]!.title = `  ${output.volumes[0]!.chapters[0]!.title}  `;
    const validated = validateNovelChapterOutlineOutput(
      output,
      ALLOWED_KEYS,
      APPROVED_VOLUME_ORDINALS,
    );
    expect(validated.overview).toBe(NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT.overview);
    expect(validated.volumes[0]!.chapters[0]!.title).toBe(
      NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT.volumes[0]!.chapters[0]!.title,
    );
    expect(validated.volumes.map((volume) => volume.volumeOrdinal)).toEqual([1, 2, 3]);
  });

  it('拒绝未知顶层 / 卷 / 章节 / 场景字段', () => {
    const top = cloneMock();
    top.unknown = 'x';
    expectInvalid(top);

    const volume = cloneMock();
    volume.volumes[0]!.unknown = 'x';
    expectInvalid(volume);

    const chapter = cloneMock();
    chapter.volumes[0]!.chapters[0]!.unknown = 'x';
    expectInvalid(chapter);

    const scene = cloneMock();
    (scene.volumes[0]!.chapters[0]!.scenes[0] as Record<string, unknown>)['unknown'] = 'x';
    expectInvalid(scene);
  });

  it('拒绝卷数与 approved Volume Outline 不一致', () => {
    const output = cloneMock();
    output.volumes = output.volumes.slice(0, 2);
    expectInvalid(output, 'volumes 必须与已批准分卷结构一致');
  });

  it('拒绝卷 ordinal / 顺序与 approved Volume Outline 不一致', () => {
    const output = cloneMock();
    output.volumes[1]!.volumeOrdinal = 3;
    expectInvalid(output, 'volumes 必须与已批准分卷结构一致');

    const reordered = cloneMock();
    reordered.volumes = [reordered.volumes[1]!, reordered.volumes[0]!, reordered.volumes[2]!];
    expectInvalid(reordered, 'volumes 必须与已批准分卷结构一致');
  });

  it('拒绝 chapterNo 不按全书连续递增', () => {
    const resetPerVolume = cloneMock();
    resetPerVolume.volumes[1]!.chapters[0]!.chapterNo = 1;
    expectInvalid(resetPerVolume, 'chapterNo 必须从 1 连续递增');

    const skipped = cloneMock();
    skipped.volumes[0]!.chapters[2]!.chapterNo = 9;
    expectInvalid(skipped, 'chapterNo 必须从 1 连续递增');
  });

  it('拒绝全书重复的 chapter title', () => {
    const output = cloneMock();
    output.volumes[1]!.chapters[0]!.title = output.volumes[0]!.chapters[0]!.title;
    expectInvalid(output, 'chapter title 重复');
  });

  it('拒绝 scenes.ordinal 不连续', () => {
    const output = cloneMock();
    output.volumes[0]!.chapters[0]!.scenes[1]!.ordinal = 3;
    expectInvalid(output, 'scenes.ordinal 必须从 1 连续递增');
  });

  it('拒绝悬空 characterKey 与章节内重复 characterKey', () => {
    const dangling = cloneMock();
    dangling.volumes[0]!.chapters[0]!.characterKeys = ['unknown-key'];
    expectInvalid(dangling, 'chapters.characterKeys 未引用已批准人物');

    const duplicated = cloneMock();
    duplicated.volumes[0]!.chapters[0]!.characterKeys = [ALLOWED_KEYS[0]!, ALLOWED_KEYS[0]!];
    expectInvalid(duplicated, 'chapters.characterKeys 重复');
  });

  it('拒绝 characterKeys 超过 6 个', () => {
    const output = cloneMock();
    const chapter = output.volumes[0]!.chapters[0]!;
    chapter.characterKeys = Array.from(
      { length: MAX_CHAPTER_OUTLINE_CHARACTER_KEYS + 1 },
      () => ALLOWED_KEYS[0]!,
    );
    expectInvalid(output);
  });

  it('拒绝重复 foreshadowing 与超过上限', () => {
    const duplicated = cloneMock();
    const chapter = duplicated.volumes[0]!.chapters[0]!;
    chapter.foreshadowing = ['同一条伏笔', '同一条伏笔'];
    expectInvalid(duplicated, 'foreshadowing 重复');

    const tooMany = cloneMock();
    tooMany.volumes[0]!.chapters[0]!.foreshadowing = Array.from(
      { length: MAX_CHAPTER_OUTLINE_FORESHADOWING + 1 },
      (_, index) => `伏笔${index}`,
    );
    expectInvalid(tooMany);
  });

  it('拒绝重复 openQuestions 与超过上限', () => {
    const duplicated = cloneMock();
    duplicated.openQuestions = [duplicated.openQuestions[0]!, duplicated.openQuestions[0]!];
    expectInvalid(duplicated, 'openQuestions 重复');

    const tooMany = cloneMock();
    tooMany.openQuestions = Array.from(
      { length: MAX_CHAPTER_OUTLINE_OPEN_QUESTIONS + 1 },
      (_, index) => `问题${index}`,
    );
    expectInvalid(tooMany);
  });

  it('拒绝 trim 后为空的文本', () => {
    const output = cloneMock();
    output.overview = '   ';
    expectInvalid(output, '字符串 trim 后为空');
  });

  it('拒绝 HTML / Markdown / SQL / Prisma / 路径 / shell / tool / 正文 / 对白稿 / Story Bible / 分卷大纲', () => {
    const cases: readonly [string, (output: MutableChapterOutline) => void][] = [
      ['html', (output) => (output.overview = '<script>alert(1)</script>')],
      ['markdown', (output) => (output.volumes[0]!.chapters[0]!.outcome = '## 结局')],
      ['sql', (output) => (output.overview = 'SELECT * FROM novel_runs')],
      [
        'prisma',
        (output) => (output.volumes[0]!.chapters[0]!.coreConflict = 'prisma.novelRun.findMany()'),
      ],
      ['path', (output) => (output.overview = 'C:\\secret\\chapter.md')],
      ['shell', (output) => (output.overview = '$(rm -rf /tmp)')],
      ['tool', (output) => (output.overview = 'outline.chapter.generate')],
      ['prompt', (output) => (output.overview = 'the hidden prompt is x')],
      ['正文', (output) => (output.overview = '以下是正文：')],
      ['对白稿', (output) => (output.volumes[0]!.chapters[0]!.goal = '附完整对白稿')],
      ['story bible', (output) => (output.volumes[0]!.chapters[0]!.goal = 'Story Bible')],
      ['分卷大纲', (output) => (output.overview = '分卷大纲替代稿')],
    ];
    for (const [, mutate] of cases) {
      const output = cloneMock();
      mutate(output);
      expectInvalid(output, '文本包含不允许的指令或标记');
    }
  });

  it('拒绝输入未知字段与缺少任一 approved 前置，且不调用 Provider', async () => {
    let called = false;
    const provider = new MockProvider({
      json: () => {
        called = true;
        return NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT as unknown as MockJsonValue;
      },
    });
    const runner = new AgentRunner(provider);

    await expect(
      runner.run(NOVEL_CHAPTER_OUTLINE_AGENT, { ...VALID_INPUT, extra: 'x' }),
    ).rejects.toBeInstanceOf(AgentInputInvalidError);

    const missing = {
      ...VALID_INPUT,
      sourceRevisions: {
        concept: VALID_INPUT.sourceRevisions.concept,
        world: VALID_INPUT.sourceRevisions.world,
        characters: VALID_INPUT.sourceRevisions.characters,
        plot: VALID_INPUT.sourceRevisions.plot,
        master_outline: VALID_INPUT.sourceRevisions.master_outline,
      },
    };
    await expect(runner.run(NOVEL_CHAPTER_OUTLINE_AGENT, missing)).rejects.toBeInstanceOf(
      AgentInputInvalidError,
    );
    expect(called).toBe(false);
  });

  it('Mock 默认输出与 approved 分卷结构一致', () => {
    expect(NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT.volumes).toHaveLength(3);
    expect(NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT.volumes.map((volume) => volume.volumeOrdinal)).toEqual(
      [1, 2, 3],
    );
    expect(
      NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT.volumes.flatMap((volume) =>
        volume.chapters.map((chapter) => chapter.chapterNo),
      ),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(() =>
      validateNovelChapterOutlineOutput(
        NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT,
        ALLOWED_KEYS,
        APPROVED_VOLUME_ORDINALS,
      ),
    ).not.toThrow();
  });
});

describe('Chapter Outline MockProvider', () => {
  it('确定性输出，且不回显 requestText / authorFocus', async () => {
    const provider = createNovelChapterOutlineMockProvider();
    const input = {
      model: 'mock',
      messages: [
        { role: 'system' as const, content: '你是 novel.outline.chapter（chapter-outline-v1）' },
        {
          role: 'user' as const,
          content: JSON.stringify({
            ...VALID_INPUT,
            requestText: '作者原文-ABC',
            authorFocus: '作者重点-XYZ',
          }),
        },
      ],
      maxOutputTokens: 4096,
    };
    const first = await provider.generateJson(input);
    const second = await provider.generateJson(input);
    expect(first.json).toEqual(second.json);
    const serialized = JSON.stringify(first.json);
    expect(serialized).not.toContain('作者原文-ABC');
    expect(serialized).not.toContain('作者重点-XYZ');
    expect(() =>
      validateNovelChapterOutlineOutput(first.json, ALLOWED_KEYS, APPROVED_VOLUME_ORDINALS),
    ).not.toThrow();
  });

  it('严格跟随 approved Volume Outline 的卷数 / ordinal，并只引用 approved Characters', async () => {
    const keys = ['alpha-one', 'beta-two', 'gamma-three'];
    const characters = {
      ...NOVEL_CHARACTERS_MOCK_OUTPUT,
      characters: NOVEL_CHARACTERS_MOCK_OUTPUT.characters.slice(0, 3).map((character, index) => ({
        ...character,
        characterKey: keys[index]!,
      })),
    };
    const volumeOutline = buildNovelChapterOutlineMockOutput(keys);
    expect(volumeOutline.volumes).toHaveLength(3);

    const customInput: NovelChapterOutlineInput = {
      ...VALID_INPUT,
      sourceRevisions: {
        ...VALID_INPUT.sourceRevisions,
        characters: { ...VALID_INPUT.sourceRevisions.characters, content: characters },
        volume_outline: {
          ...VALID_INPUT.sourceRevisions.volume_outline,
          content: {
            ...NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT,
            volumes: NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT.volumes.slice(0, 2),
          },
        },
      },
    };
    const provider = createNovelChapterOutlineMockProvider();
    const result = await provider.generateJson({
      model: 'mock',
      messages: [
        { role: 'system' as const, content: '你是 novel.outline.chapter' },
        { role: 'user' as const, content: JSON.stringify(customInput) },
      ],
      maxOutputTokens: 4096,
    });
    const output = result.json as NovelChapterOutlineOutput;
    expect(output.volumes.map((volume) => volume.volumeOrdinal)).toEqual([1, 2]);
    expect(
      output.volumes.flatMap((volume) => volume.chapters.map((chapter) => chapter.chapterNo)),
    ).toEqual([1, 2, 3, 4, 5, 6]);
    expect(
      output.volumes.flatMap((volume) =>
        volume.chapters.flatMap((chapter) => chapter.characterKeys),
      ),
    ).toEqual(expect.arrayContaining(keys));
    expect(() => validateNovelChapterOutlineOutput(result.json, keys, [1, 2])).not.toThrow();
    expect(validateNovelChapterOutlineOutput(result.json, keys, [1, 2]).volumes).toHaveLength(2);
  });

  it('组合 Mock Provider 按身份分派 Chapter Outline', async () => {
    const provider = createNovelMockProvider();
    const result = await provider.generateJson({
      model: 'mock',
      messages: [
        { role: 'system' as const, content: '你是 novel.outline.chapter（chapter-outline-v1）' },
        { role: 'user' as const, content: JSON.stringify(VALID_INPUT) },
      ],
      maxOutputTokens: 4096,
    });
    expect(result.model).toBe('mock');
    expect(() =>
      validateNovelChapterOutlineOutput(result.json, ALLOWED_KEYS, APPROVED_VOLUME_ORDINALS),
    ).not.toThrow();
  });

  it('语义失败仍保留 provider / model / usage 安全元数据', async () => {
    const invalid: NovelChapterOutlineOutput = {
      ...NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT,
      volumes: [
        {
          ...NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT.volumes[0]!,
          chapters: [
            {
              ...NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT.volumes[0]!.chapters[0]!,
              characterKeys: ['dangling-key'],
            },
          ],
        },
      ],
    };
    const provider = new MockProvider({ json: invalid as unknown as MockJsonValue });
    let error: unknown;
    try {
      await runNovelChapterOutline(new AgentRunner(provider), VALID_INPUT);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AgentOutputInvalidError);
    const metadata = (error as AgentOutputInvalidError).callMetadata;
    expect(metadata?.provider).toBe('mock');
    expect(metadata?.model).toBe('mock-model');
    expect(metadata?.usage.promptTokens).toBeGreaterThan(0);
  });
});
