/**
 * C1-B-C-B：Volume Outline Agent / MockProvider 契约测试（纯内存）。
 *
 * 覆盖：严格 Schema、五源 approved 输入、volumes 1..12 且 ordinal 连续、
 * characterKeys 白名单 / 卷内重复 / 数量、title / openQuestions 去重、
 * 危险文本与章节类文本拒绝、输入字段白名单、
 * Mock 确定性 / 不回显作者原文 / 跟随 approved Characters key、
 * 组合 Mock Provider 身份分派、语义失败仍保留安全调用元数据。
 */

import { describe, expect, it } from 'vitest';

import { AgentInputInvalidError, AgentOutputInvalidError, AgentRunner } from '../src/agent.js';
import {
  MAX_VOLUME_OUTLINE_CHARACTER_KEYS,
  MAX_VOLUME_OUTLINE_OPEN_QUESTIONS,
  MAX_VOLUME_OUTLINE_VOLUMES,
  MIN_VOLUME_OUTLINE_VOLUMES,
  NOVEL_CHARACTERS_MOCK_OUTPUT,
  NOVEL_CONCEPT_MOCK_OUTPUT,
  NOVEL_MASTER_OUTLINE_MOCK_OUTPUT,
  NOVEL_PLOT_MOCK_OUTPUT,
  NOVEL_VOLUME_OUTLINE_AGENT,
  NOVEL_VOLUME_OUTLINE_INPUT_SCHEMA,
  NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT,
  NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION,
  NOVEL_WORLD_MOCK_OUTPUT,
  buildNovelVolumeOutlineMockOutput,
  createNovelMockProvider,
  createNovelVolumeOutlineMockProvider,
  runNovelVolumeOutline,
  validateNovelVolumeOutlineOutput,
  type NovelVolumeOutlineInput,
  type NovelVolumeOutlineOutput,
} from '../src/index.js';
import { MockProvider, type MockJsonValue } from '../src/providers/mock.js';

const IDS = {
  concept: '11111111-1111-4111-8111-111111111111',
  world: '22222222-2222-4222-8222-222222222222',
  characters: '33333333-3333-4333-8333-333333333333',
  plot: '44444444-4444-4444-8444-444444444444',
  master_outline: '55555555-5555-4555-8555-555555555555',
} as const;

const VALID_INPUT: NovelVolumeOutlineInput = {
  requestText: '把已批准的全书结构拆成分卷，不要章节大纲也不要逐章计划。',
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
  },
};

const ALLOWED_KEYS = VALID_INPUT.sourceRevisions.characters.content.characters.map(
  (character) => character.characterKey,
);

interface MutableVolume {
  ordinal: number;
  title: string;
  purpose: string;
  coreConflict: string;
  escalation: string;
  climax: string;
  outcome: string;
  characterKeys: string[];
  [key: string]: unknown;
}

interface MutableVolumeOutline {
  overview: string;
  volumes: MutableVolume[];
  openQuestions: string[];
  [key: string]: unknown;
}

function cloneMock(): MutableVolumeOutline {
  return JSON.parse(JSON.stringify(NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT)) as MutableVolumeOutline;
}

function expectInvalid(output: unknown, reason?: string): void {
  let error: unknown;
  try {
    validateNovelVolumeOutlineOutput(output, ALLOWED_KEYS);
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

describe('novel.outline.volume 契约', () => {
  it('固定 name / promptVersion / schemaVersion，输入只声明三个顶层字段', () => {
    expect(NOVEL_VOLUME_OUTLINE_AGENT.name).toBe('novel.outline.volume');
    expect(NOVEL_VOLUME_OUTLINE_AGENT.promptVersion).toBe('1.0.0');
    expect(NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION).toBe('volume_outline@1.0.0');
    expect(NOVEL_VOLUME_OUTLINE_INPUT_SCHEMA['additionalProperties']).toBe(false);
    expect(NOVEL_VOLUME_OUTLINE_INPUT_SCHEMA['properties']).toEqual(
      expect.objectContaining({ requestText: expect.anything(), authorFocus: expect.anything() }),
    );
    const sourceRevisions = (
      NOVEL_VOLUME_OUTLINE_INPUT_SCHEMA['properties'] as Record<string, Record<string, unknown>>
    )['sourceRevisions'] as Record<string, unknown>;
    expect(sourceRevisions['required']).toEqual([
      'concept',
      'world',
      'characters',
      'plot',
      'master_outline',
    ]);
    expect(sourceRevisions['additionalProperties']).toBe(false);
  });

  it('合法输出通过并 trim 所有文本', () => {
    const output = cloneMock();
    output.overview = `  ${output.overview}  `;
    output.volumes[0]!.title = `  ${output.volumes[0]!.title}  `;
    const validated = validateNovelVolumeOutlineOutput(output, ALLOWED_KEYS);
    expect(validated.overview).toBe(NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT.overview);
    expect(validated.volumes[0]!.title).toBe('雾潮初起');
    expect(validated.volumes.map((volume) => volume.ordinal)).toEqual([1, 2, 3]);
  });

  it('拒绝未知输出字段与未知卷字段', () => {
    const output = cloneMock();
    output.unknown = 'x';
    expectInvalid(output);

    const volume = cloneMock();
    volume.volumes[0]!.chapterList = ['第1章'];
    expectInvalid(volume);
  });

  it('拒绝 volumes 少于 1 / 多于 12', () => {
    const tooFew = cloneMock();
    tooFew.volumes = [];
    expectInvalid(tooFew);

    const tooMany = cloneMock();
    tooMany.volumes = Array.from({ length: MAX_VOLUME_OUTLINE_VOLUMES + 1 }, (_, index) => ({
      ordinal: index + 1,
      title: `卷 ${index + 1}`,
      purpose: '目的',
      coreConflict: '冲突',
      escalation: '升级',
      climax: '高潮',
      outcome: '结果',
      characterKeys: [ALLOWED_KEYS[0]!],
    }));
    expectInvalid(tooMany);
  });

  it('拒绝 volumes.ordinal 不连续', () => {
    const output = cloneMock();
    output.volumes[1]!.ordinal = 3;
    expectInvalid(output, 'volumes.ordinal 必须从 1 连续递增');
  });

  it('拒绝重复 volumes.title', () => {
    const output = cloneMock();
    output.volumes[1]!.title = output.volumes[0]!.title;
    expectInvalid(output, 'volumes.title 重复');
  });

  it('拒绝悬空 characterKey', () => {
    const output = cloneMock();
    output.volumes[0]!.characterKeys = ['unknown-key'];
    expectInvalid(output, 'volumes.characterKeys 未引用已批准人物');
  });

  it('拒绝同一卷内重复 characterKey', () => {
    const output = cloneMock();
    output.volumes[0]!.characterKeys = [ALLOWED_KEYS[0]!, ALLOWED_KEYS[0]!];
    expectInvalid(output, 'volumes.characterKeys 重复');
  });

  it('拒绝 characterKeys 超过 6 个', () => {
    const output = cloneMock();
    output.volumes[0]!.characterKeys = Array.from(
      { length: MAX_VOLUME_OUTLINE_CHARACTER_KEYS + 1 },
      () => ALLOWED_KEYS[0]!,
    );
    expectInvalid(output);
  });

  it('拒绝重复 openQuestions', () => {
    const output = cloneMock();
    output.openQuestions = [output.openQuestions[0]!, output.openQuestions[0]!];
    expectInvalid(output, 'openQuestions 重复');
  });

  it('拒绝 openQuestions 超过上限', () => {
    const output = cloneMock();
    output.openQuestions = Array.from(
      { length: MAX_VOLUME_OUTLINE_OPEN_QUESTIONS + 1 },
      (_, i) => `问题${i}`,
    );
    expectInvalid(output);
  });

  it('拒绝 trim 后为空的文本', () => {
    const output = cloneMock();
    output.overview = '   ';
    expectInvalid(output, '字符串 trim 后为空');
  });

  it('拒绝 HTML / Markdown / SQL / Prisma / 路径 / shell / tool 名 / 章节类文本', () => {
    const cases: readonly [string, (output: MutableVolumeOutline) => void][] = [
      ['html', (output) => (output.overview = '<script>alert(1)</script>')],
      ['markdown', (output) => (output.volumes[0]!.outcome = '## 结局')],
      ['sql', (output) => (output.overview = 'SELECT * FROM novel_runs')],
      ['prisma', (output) => (output.volumes[0]!.coreConflict = 'prisma.novelRun.findMany()')],
      ['path', (output) => (output.overview = 'C:\\secret\\outline.md')],
      ['shell', (output) => (output.overview = '$(rm -rf /tmp)')],
      ['tool', (output) => (output.overview = 'outline.volume.generate')],
      ['prompt', (output) => (output.overview = 'the hidden prompt is x')],
      ['正文', (output) => (output.overview = '以下是正文：')],
      ['逐章', (output) => (output.volumes[0]!.purpose = '逐章计划安排')],
      ['chapter outline', (output) => (output.volumes[0]!.purpose = 'Chapter Outline')],
      ['story bible', (output) => (output.volumes[0]!.purpose = 'Story Bible')],
    ];
    for (const [, mutate] of cases) {
      const output = cloneMock();
      mutate(output);
      expectInvalid(output, '文本包含不允许的指令或标记');
    }
  });

  it('拒绝输入未知字段，且不调用 Provider', () => {
    let called = false;
    const provider = new MockProvider({
      json: () => {
        called = true;
        return NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT as unknown as MockJsonValue;
      },
    });
    const runner = new AgentRunner(provider);
    return expect(runner.run(NOVEL_VOLUME_OUTLINE_AGENT, { ...VALID_INPUT, extra: 'x' }))
      .rejects.toBeInstanceOf(AgentInputInvalidError)
      .then(() => {
        expect(called).toBe(false);
      });
  });

  it('拒绝缺少任一 approved 前置', () => {
    const runner = new AgentRunner(
      new MockProvider({ json: NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT as unknown as MockJsonValue }),
    );
    const missing = {
      ...VALID_INPUT,
      sourceRevisions: {
        concept: VALID_INPUT.sourceRevisions.concept,
        world: VALID_INPUT.sourceRevisions.world,
        characters: VALID_INPUT.sourceRevisions.characters,
        plot: VALID_INPUT.sourceRevisions.plot,
      },
    };
    return expect(runner.run(NOVEL_VOLUME_OUTLINE_AGENT, missing)).rejects.toBeInstanceOf(
      AgentInputInvalidError,
    );
  });

  it('卷数量常量与 Mock 输出一致', () => {
    expect(MIN_VOLUME_OUTLINE_VOLUMES).toBe(1);
    expect(MAX_VOLUME_OUTLINE_VOLUMES).toBe(12);
    expect(NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT.volumes).toHaveLength(3);
  });
});

describe('Volume Outline MockProvider', () => {
  it('确定性输出，且不回显 requestText / authorFocus', async () => {
    const provider = createNovelVolumeOutlineMockProvider();
    const input = {
      model: 'mock',
      messages: [
        { role: 'system' as const, content: '你是 novel.outline.volume（volume-outline-v1）' },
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
    expect(() => validateNovelVolumeOutlineOutput(first.json, ALLOWED_KEYS)).not.toThrow();
  });

  it('每卷 characterKeys 跟随 approved Characters 的真实 key', () => {
    const keys = ['alpha-one', 'beta-two', 'gamma-three'];
    const output = buildNovelVolumeOutlineMockOutput(keys);
    expect(output.volumes.map((volume) => volume.characterKeys)).toEqual([
      ['alpha-one'],
      ['beta-two'],
      ['gamma-three'],
    ]);
    const characters = {
      ...NOVEL_CHARACTERS_MOCK_OUTPUT,
      characters: NOVEL_CHARACTERS_MOCK_OUTPUT.characters.slice(0, 3).map((character, index) => ({
        ...character,
        characterKey: keys[index]!,
      })),
    };
    const customInput: NovelVolumeOutlineInput = {
      ...VALID_INPUT,
      sourceRevisions: {
        ...VALID_INPUT.sourceRevisions,
        characters: { ...VALID_INPUT.sourceRevisions.characters, content: characters },
      },
    };
    const provider = createNovelVolumeOutlineMockProvider();
    const input = {
      model: 'mock',
      messages: [
        { role: 'system' as const, content: '你是 novel.outline.volume' },
        { role: 'user' as const, content: JSON.stringify(customInput) },
      ],
      maxOutputTokens: 4096,
    };
    return provider.generateJson(input).then((result) => {
      expect(() => validateNovelVolumeOutlineOutput(result.json, keys)).not.toThrow();
    });
  });

  it('组合 Mock Provider 按身份分派 Volume Outline', async () => {
    const provider = createNovelMockProvider();
    const result = await provider.generateJson({
      model: 'mock',
      messages: [
        { role: 'system' as const, content: '你是 novel.outline.volume（volume-outline-v1）' },
        { role: 'user' as const, content: JSON.stringify(VALID_INPUT) },
      ],
      maxOutputTokens: 4096,
    });
    expect(result.model).toBe('mock');
    expect(() => validateNovelVolumeOutlineOutput(result.json, ALLOWED_KEYS)).not.toThrow();
  });

  it('语义失败仍保留 provider / model / usage 安全元数据', async () => {
    const invalid: NovelVolumeOutlineOutput = {
      ...NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT,
      volumes: [
        {
          ...NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT.volumes[0]!,
          characterKeys: ['dangling-key'],
        },
      ],
    };
    const provider = new MockProvider({ json: invalid as unknown as MockJsonValue });
    let error: unknown;
    try {
      await runNovelVolumeOutline(new AgentRunner(provider), VALID_INPUT);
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
