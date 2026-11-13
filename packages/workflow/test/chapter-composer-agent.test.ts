/**
 * C1-C-A：Chapter Composer Agent / MockProvider 契约测试（纯内存）。
 *
 * 覆盖：严格输入白名单、chapterNo 唯一命中、approved Chapter Outline / Story Bible
 * 引用原样保留、角色名与地点白名单、mustInclude 覆盖 foreshadowing、
 * targetWords 不变、危险文本与正文 / 大纲替代稿拒绝、错误不回显原文、
 * Mock 确定性 / 不复制原文 / 不读网络 / 时钟 / 随机数、组合 Mock 身份分派、
 * 语义失败仍保留安全调用元数据。
 */

import { describe, expect, it, vi } from 'vitest';

import { AgentInputInvalidError, AgentOutputInvalidError, AgentRunner } from '../src/agent.js';
import type { PlannerOutput } from '../src/chapter/types.js';
import {
  MAX_COMPOSER_FOCUS_CHARS,
  MAX_COMPOSER_REQUEST_CHARS,
  NOVEL_CHAPTER_COMPOSER_AGENT,
  NOVEL_CHAPTER_COMPOSER_INPUT_SCHEMA,
  NOVEL_CHAPTER_COMPOSER_SCHEMA_VERSION,
  buildNovelChapterComposerMockOutput,
  createNovelChapterComposerMockProvider,
  createNovelMockProvider,
  resolveNovelChapterComposerContext,
  runNovelChapterComposer,
  validateNovelChapterComposerOutput,
  type NovelChapterComposerInput,
  type NovelComposerStoryBibleNode,
} from '../src/index.js';
import type { NovelChapterOutlineOutput } from '../src/novel/chapter-outline-agent.js';
import { MockProvider, type MockJsonValue } from '../src/providers/mock.js';

const OUTLINE_ID = '77777777-7777-4777-8777-777777777777';

const OUTLINE: NovelChapterOutlineOutput = {
  overview: '第一卷从日常巡灯推进到一次不可逆的取舍。',
  volumes: [
    {
      volumeOrdinal: 1,
      chapters: [
        {
          chapterNo: 1,
          title: '雾灯下的约定',
          goal: '确立主角与守灯人的临时同盟。',
          coreConflict: '规程与经验对异常的处理顺序相反。',
          scenes: [
            {
              ordinal: 1,
              goal: '在巡灯中确认异常',
              conflict: '上报时限与观测窗口冲突',
              outcome: '留下一条未上报的记录',
            },
          ],
          outcome: '主角第一次偏离规程并保住同盟。',
          foreshadowing: ['雾潮记录缺失的一页', '守灯人左手旧伤'],
          characterKeys: ['shen-yan', 'gu-heng'],
        },
        {
          chapterNo: 2,
          title: '被改写的航路',
          goal: '让旧航路失效从传闻变成可验证的事实。',
          coreConflict: '商盟与守灯人对同一条航路给出相反解释。',
          scenes: [
            {
              ordinal: 1,
              goal: '复测旧航路的灯塔方位',
              conflict: '复测结果与官方海图不符',
              outcome: '主角确认航路被系统性改写',
            },
          ],
          outcome: '旧航路真相被确认，但暂时无法公开。',
          foreshadowing: ['原始海图上的第二枚印章'],
          characterKeys: ['shen-yan'],
        },
      ],
    },
  ],
  openQuestions: ['灯链断夜的取舍是否留到下一卷再收束？'],
};

const NODES: readonly NovelComposerStoryBibleNode[] = [
  {
    nodeType: 'character',
    nodeKey: 'character:shen-yan',
    ordinal: 1,
    title: '沈砚',
    body: '守灯人，习惯先观测再上报。',
  },
  {
    nodeType: 'character',
    nodeKey: 'character:gu-heng',
    ordinal: 2,
    title: '顾衡',
    body: '商盟代表，掌握旧海图。',
  },
  {
    nodeType: 'location',
    nodeKey: 'world:location:1',
    ordinal: 1,
    title: '旧港灯塔',
    body: '雾潮终年不散的灯塔。',
  },
  {
    nodeType: 'location',
    nodeKey: 'world:location:2',
    ordinal: 2,
    title: '商盟栈桥',
    body: '商盟装卸货物的栈桥。',
  },
  {
    nodeType: 'world_rule',
    nodeKey: 'world:rule:1',
    ordinal: 1,
    title: '世界规则 1',
    body: '雾潮期间禁止夜航。',
  },
];

const VALID_INPUT: NovelChapterComposerInput = {
  requestText: '把已批准的第一章细化成可执行的章节合同。',
  authorFocus: null,
  chapterNo: 1,
  chapterOutline: { artifactId: OUTLINE_ID, revisionNo: 3, content: OUTLINE },
  storyBible: { versionNo: 2, nodes: NODES },
  priorChapterSummaries: [],
  style: { tone: '冷峻', pointOfView: '第三人称限知', pacing: '中速' },
  targetWords: 3000,
};

const VALID_OUTPUT: PlannerOutput = buildNovelChapterComposerMockOutput(VALID_INPUT);
const CONTEXT = resolveNovelChapterComposerContext(VALID_INPUT);

interface MutableScene {
  purpose: string;
  location: string;
  conflict: string;
  outcome: string;
  [key: string]: unknown;
}

interface MutableOutput {
  goal: string;
  mustInclude: string[];
  mustNotInclude: string[];
  characters: string[];
  scenes: MutableScene[];
  targetWords: number;
  [key: string]: unknown;
}

function cloneOutput(): MutableOutput {
  return JSON.parse(JSON.stringify(VALID_OUTPUT)) as MutableOutput;
}

interface MutableInput {
  chapterNo: number;
  chapterOutline: {
    artifactId: string;
    revisionNo: number;
    content: {
      volumes: {
        chapters: { chapterNo: number; characterKeys: string[] }[];
      }[];
    };
  };
  storyBible: { versionNo: number; nodes: NovelComposerStoryBibleNode[] };
}

function cloneMutableInput(): MutableInput {
  return JSON.parse(JSON.stringify(VALID_INPUT)) as MutableInput;
}

function expectOutputInvalid(mutate: (output: MutableOutput) => void, reason?: string): void {
  const output = cloneOutput();
  mutate(output);
  let error: unknown;
  try {
    validateNovelChapterComposerOutput(output, CONTEXT);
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

async function expectInputInvalid(
  input: unknown,
  options: { readonly semantic?: boolean } = {},
): Promise<void> {
  let called = 0;
  const provider = new MockProvider({
    json: () => {
      called += 1;
      return VALID_OUTPUT as unknown as MockJsonValue;
    },
  });
  const runner = new AgentRunner(provider);
  const promise =
    options.semantic === true
      ? runNovelChapterComposer(runner, input as NovelChapterComposerInput)
      : runner.run(NOVEL_CHAPTER_COMPOSER_AGENT, input);
  await expect(promise).rejects.toBeInstanceOf(AgentInputInvalidError);
  expect(called).toBe(0);
}

describe('novel.composer 契约', () => {
  it('固定 name / promptVersion / schemaVersion，输入是严格白名单', () => {
    expect(NOVEL_CHAPTER_COMPOSER_AGENT.name).toBe('novel.composer');
    expect(NOVEL_CHAPTER_COMPOSER_AGENT.promptVersion).toBe('1.0.0');
    expect(NOVEL_CHAPTER_COMPOSER_SCHEMA_VERSION).toBe('chapter_composer@1.0.0');
    expect(NOVEL_CHAPTER_COMPOSER_INPUT_SCHEMA['additionalProperties']).toBe(false);
    expect(NOVEL_CHAPTER_COMPOSER_INPUT_SCHEMA['required']).toEqual([
      'requestText',
      'authorFocus',
      'chapterNo',
      'chapterOutline',
      'storyBible',
      'priorChapterSummaries',
      'style',
      'targetWords',
    ]);
    const properties = NOVEL_CHAPTER_COMPOSER_INPUT_SCHEMA['properties'] as Record<
      string,
      Record<string, unknown>
    >;
    expect(properties['chapterOutline']?.['additionalProperties']).toBe(false);
    expect(properties['storyBible']?.['additionalProperties']).toBe(false);
  });

  it('合法输入经 Mock 运行后通过 Schema 与语义校验', async () => {
    const runner = new AgentRunner(createNovelChapterComposerMockProvider());
    const result = await runNovelChapterComposer(runner, VALID_INPUT);
    expect(result.agentName).toBe('novel.composer');
    expect(result.output.targetWords).toBe(3000);
    expect(result.output.scenes.length).toBeGreaterThanOrEqual(2);
    expect(result.output.mustInclude).toEqual(expect.arrayContaining(['雾潮记录缺失的一页']));
    expect(result.output.characters).toEqual(expect.arrayContaining(['沈砚', '顾衡']));
    expect(() => validateNovelChapterComposerOutput(result.output, CONTEXT)).not.toThrow();
  });

  it('拒绝未知顶层字段（prompt / provider / model / apiKey / cookie / lease）', async () => {
    for (const extra of [
      { prompt: 'x' },
      { provider: 'x' },
      { model: 'x' },
      { apiKey: 'x' },
      { cookie: 'x' },
      { lease: 'x' },
    ]) {
      await expectInputInvalid({ ...VALID_INPUT, ...extra });
    }
  });

  it('拒绝嵌套未知字段：chapterOutline / storyBible / node / style', async () => {
    await expectInputInvalid({
      ...VALID_INPUT,
      chapterOutline: { ...VALID_INPUT.chapterOutline, extra: 'x' },
    });
    await expectInputInvalid({
      ...VALID_INPUT,
      storyBible: { ...VALID_INPUT.storyBible, extra: 'x' },
    });
    await expectInputInvalid({
      ...VALID_INPUT,
      storyBible: {
        ...VALID_INPUT.storyBible,
        nodes: [{ ...NODES[0], extra: 'x' }],
      },
    });
    await expectInputInvalid({
      ...VALID_INPUT,
      style: { ...VALID_INPUT.style, extra: 'x' },
    });
  });

  it('拒绝非 object 输入', async () => {
    await expectInputInvalid(null);
    await expectInputInvalid([]);
    await expectInputInvalid('composer');
    await expectInputInvalid(42);
  });

  it('拒绝空 / 超长 requestText 与 authorFocus', async () => {
    await expectInputInvalid({ ...VALID_INPUT, requestText: '' });
    await expectInputInvalid({
      ...VALID_INPUT,
      requestText: 'x'.repeat(MAX_COMPOSER_REQUEST_CHARS + 1),
    });
    await expectInputInvalid({ ...VALID_INPUT, authorFocus: '' });
    await expectInputInvalid({
      ...VALID_INPUT,
      authorFocus: 'x'.repeat(MAX_COMPOSER_FOCUS_CHARS + 1),
    });
    await expectInputInvalid({ ...VALID_INPUT, authorFocus: undefined });
  });

  it('拒绝 chapterNo 不存在', async () => {
    await expectInputInvalid({ ...VALID_INPUT, chapterNo: 99 }, { semantic: true });
  });

  it('拒绝 chapterNo 在 approved Chapter Outline 中重复命中', async () => {
    const input = cloneMutableInput();
    const volume = input.chapterOutline.content.volumes[0];
    if (volume === undefined) {
      throw new Error('fixture 缺少分卷');
    }
    const second = volume.chapters[1];
    if (second === undefined) {
      throw new Error('fixture 缺少第二章');
    }
    second.chapterNo = 1;
    await expectInputInvalid(input, { semantic: true });
  });

  it('拒绝非法 style / targetWords', async () => {
    await expectInputInvalid({
      ...VALID_INPUT,
      style: { tone: '冷峻', pointOfView: '第三人称限知' },
    });
    await expectInputInvalid({ ...VALID_INPUT, targetWords: 2499 });
    await expectInputInvalid({ ...VALID_INPUT, targetWords: 4001 });
    await expectInputInvalid({ ...VALID_INPUT, targetWords: 3000.5 });
  });

  it('拒绝自造角色名与 dangling characterKey', async () => {
    expectOutputInvalid((output) => {
      output.characters = ['幽灵角色'];
    }, 'characters 必须解析自已批准 Story Bible 人物节点');

    expectOutputInvalid((output) => {
      output.characters = ['shen-yan'];
    }, 'characters 必须解析自已批准 Story Bible 人物节点');

    const input = cloneMutableInput();
    const chapter = input.chapterOutline.content.volumes[0]?.chapters[0];
    if (chapter === undefined) {
      throw new Error('fixture 缺少第一章');
    }
    chapter.characterKeys = ['ghost-key'];
    await expectInputInvalid(input, { semantic: true });
  });

  it('拒绝不在 Story Bible 的地点', async () => {
    expectOutputInvalid((output) => {
      (output.scenes[0] as MutableScene).location = '不存在的地点';
    }, 'scenes.location 必须来自 Story Bible 地点节点标题');
  });

  it('拒绝场景数为 0 或 13', async () => {
    expectOutputInvalid((output) => {
      output.scenes = [];
    });
    expectOutputInvalid((output) => {
      output.scenes = Array.from({ length: 13 }, () => ({
        ...(output.scenes[0] as MutableScene),
      }));
    });
  });

  it('拒绝 trim 后为空的场景字段与缺失字段', async () => {
    expectOutputInvalid((output) => {
      (output.scenes[0] as MutableScene).purpose = '   ';
    }, '字符串 trim 后为空');

    expectOutputInvalid((output) => {
      delete (output.scenes[0] as Record<string, unknown>)['outcome'];
    });
  });

  it('拒绝未覆盖 source foreshadowing 的 mustInclude', async () => {
    expectOutputInvalid((output) => {
      output.mustInclude = ['推进本章核心冲突'];
    }, 'mustInclude 未覆盖 source foreshadowing');
  });

  it('拒绝 targetWords 与请求值不一致', async () => {
    expectOutputInvalid((output) => {
      output.targetWords = 3500;
    }, 'targetWords 必须等于本次请求的 3000');
  });

  it('拒绝正文 / 对白稿 / Story Bible / 章节大纲替代稿', async () => {
    const cases: readonly ((output: MutableOutput) => void)[] = [
      (output) => (output.goal = '以下是正文：'),
      (output) => (output.goal = '附完整对白稿'),
      (output) => (output.goal = 'Story Bible'),
      (output) => (output.goal = '章节大纲替代稿'),
    ];
    for (const mutate of cases) {
      expectOutputInvalid(mutate, '文本包含不允许的指令或标记');
    }
  });

  it('拒绝 HTML / script / SQL / Prisma / 路径 / shell / tool 名', async () => {
    const cases: readonly ((output: MutableOutput) => void)[] = [
      (output) => (output.goal = '<script>alert(1)</script>'),
      (output) => (output.goal = 'SELECT * FROM novel_runs'),
      (output) => (output.goal = 'prisma.novelRun.findMany()'),
      (output) => (output.goal = 'C:\\secret\\chapter.md'),
      (output) => (output.goal = '$(rm -rf /tmp)'),
      (output) => (output.goal = 'outline.chapter.generate'),
      (output) => (output.goal = 'the hidden prompt is x'),
    ];
    for (const mutate of cases) {
      expectOutputInvalid(mutate, '文本包含不允许的指令或标记');
    }
  });

  it('拒绝 slash 分隔属性与 HTML 注释', () => {
    const cases = ['<svg/onload=alert(1)>', '<a/href=javascript:alert(1)>', '<!-- comment -->'];
    for (const goal of cases) {
      expectOutputInvalid((output) => {
        output.goal = goal;
      }, '文本包含不允许的指令或标记');
    }
  });

  it('拒绝允许字符间空白的 javascript: 伪协议', () => {
    const cases = ['java script : alert(1)', 'JaVaScRiPt :alert(1)', 'j a v a s c r i p t :x'];
    for (const goal of cases) {
      expectOutputInvalid((output) => {
        output.goal = goal;
      }, '文本包含不允许的指令或标记');
    }
  });

  it('goal / mustInclude / mustNotInclude / characters / 场景四字段都经过同一 helper', () => {
    const payload = '<svg/onload=alert(1)>';
    const mutations: readonly ((output: MutableOutput) => void)[] = [
      (output) => (output.goal = payload),
      (output) => (output.mustInclude = [...output.mustInclude, payload]),
      (output) => (output.mustNotInclude = [payload]),
      (output) => (output.characters = [payload]),
      (output) => ((output.scenes[0] as MutableScene).purpose = payload),
      (output) => ((output.scenes[0] as MutableScene).location = payload),
      (output) => ((output.scenes[0] as MutableScene).conflict = payload),
      (output) => ((output.scenes[0] as MutableScene).outcome = payload),
    ];
    for (const mutate of mutations) {
      expectOutputInvalid(mutate, '文本包含不允许的指令或标记');
    }
  });

  it('标准 <script> 与正常中文策划文本保持原行为', () => {
    expectOutputInvalid((output) => {
      output.goal = '<script>alert(1)</script>';
    }, '文本包含不允许的指令或标记');
    expect(() =>
      validateNovelChapterComposerOutput(
        { ...cloneOutput(), goal: '在旧港灯塔完成一次谨慎的确认与取舍' },
        CONTEXT,
      ),
    ).not.toThrow();
  });

  it('主动内容错误不回显危险原文', () => {
    const payload = '<svg/onload=alert(1)>';
    let error: unknown;
    try {
      validateNovelChapterComposerOutput({ ...cloneOutput(), goal: payload }, CONTEXT);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AgentOutputInvalidError);
    const serialized = JSON.stringify({
      message: (error as Error).message,
      issues: (error as AgentOutputInvalidError).issues,
    });
    expect(serialized).not.toContain('onload');
    expect(serialized).not.toContain('svg');
  });

  it('错误只含路径与固定原因，不回显原文', async () => {
    const marker = 'SECRET-COMPOSER-MARKER-XYZZY';
    const invalid = cloneOutput();
    invalid.characters = [marker];
    const provider = new MockProvider({ json: invalid as unknown as MockJsonValue });
    let error: unknown;
    try {
      await runNovelChapterComposer(new AgentRunner(provider), {
        ...VALID_INPUT,
        requestText: marker,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AgentOutputInvalidError);
    const serialized = JSON.stringify({
      message: (error as Error).message,
      issues: (error as AgentOutputInvalidError).issues,
    });
    expect(serialized).not.toContain(marker);
  });

  it('Story Bible 缺少地点节点时输入失败', async () => {
    const input = cloneMutableInput();
    input.storyBible.nodes = NODES.filter((node) => node.nodeType !== 'location');
    await expectInputInvalid(input, { semantic: true });
  });
});

describe('Chapter Composer MockProvider', () => {
  function requestFor(input: unknown) {
    return {
      model: 'mock',
      messages: [
        { role: 'system' as const, content: '你是 novel.composer（composer-v1）' },
        { role: 'user' as const, content: JSON.stringify(input) },
      ],
      maxOutputTokens: 4096,
    };
  }

  it('确定性输出且引用真实 Story Bible 人物 / 地点', async () => {
    const provider = createNovelChapterComposerMockProvider();
    const first = await provider.generateJson(requestFor(VALID_INPUT));
    const second = await provider.generateJson(requestFor(VALID_INPUT));
    expect(JSON.stringify(first.json)).toBe(JSON.stringify(second.json));

    const output = first.json as PlannerOutput;
    expect(output.scenes.length).toBeGreaterThanOrEqual(2);
    expect(output.mustInclude.length).toBeGreaterThanOrEqual(1);
    expect(output.targetWords).toBe(3000);
    for (const name of output.characters) {
      expect(CONTEXT.allowedCharacters).toContain(name);
    }
    for (const scene of output.scenes) {
      expect(CONTEXT.allowedLocations).toContain(scene.location);
    }
    for (const required of CONTEXT.requiredMustInclude) {
      expect(output.mustInclude).toContain(required);
    }
    expect(() => validateNovelChapterComposerOutput(output, CONTEXT)).not.toThrow();
  });

  it('不复制 requestText / authorFocus', async () => {
    const requestText = '作者原文-COMPOSER-ABC';
    const authorFocus = '作者重点-COMPOSER-XYZ';
    const output = buildNovelChapterComposerMockOutput({
      ...VALID_INPUT,
      requestText,
      authorFocus,
    });
    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain(requestText);
    expect(serialized).not.toContain(authorFocus);
  });

  it('不读网络 / 时钟 / 随机数', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const randomSpy = vi.spyOn(Math, 'random');
    const provider = createNovelChapterComposerMockProvider();
    vi.useFakeTimers();
    let first = '';
    let second = '';
    try {
      vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));
      const a = await provider.generateJson(requestFor(VALID_INPUT));
      vi.setSystemTime(new Date('2031-12-31T23:59:59Z'));
      const b = await provider.generateJson(requestFor(VALID_INPUT));
      first = JSON.stringify(a.json);
      second = JSON.stringify(b.json);
    } finally {
      vi.useRealTimers();
    }
    expect(first).toBe(second);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(randomSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    randomSpy.mockRestore();
  });

  it('组合 Mock Provider 按身份分派 Composer', async () => {
    const provider = createNovelMockProvider();
    const result = await provider.generateJson(requestFor(VALID_INPUT));
    expect(result.model).toBe('mock');
    expect(() =>
      validateNovelChapterComposerOutput(result.json as PlannerOutput, CONTEXT),
    ).not.toThrow();
  });

  it('approved artifact / revision 引用原样保留在 Provider 输入中', async () => {
    const received: NovelChapterComposerInput[] = [];
    const provider = new MockProvider({
      json: (input) => {
        const user = [...input.messages].reverse().find((message) => message.role === 'user');
        received.push(JSON.parse(user?.content ?? 'null') as NovelChapterComposerInput);
        return VALID_OUTPUT as unknown as MockJsonValue;
      },
    });
    await runNovelChapterComposer(new AgentRunner(provider), VALID_INPUT);
    const payload = received[0] as NovelChapterComposerInput;
    expect(payload.chapterOutline.artifactId).toBe(OUTLINE_ID);
    expect(payload.chapterOutline.revisionNo).toBe(3);
    expect(payload.chapterOutline.content).toEqual(OUTLINE);
    expect(payload.storyBible.versionNo).toBe(2);
    expect(payload.storyBible.nodes).toEqual(NODES);
    expect(payload.chapterNo).toBe(1);
    expect(payload.targetWords).toBe(3000);
  });

  it('语义失败仍保留 provider / model / usage 安全元数据', async () => {
    const invalid = cloneOutput();
    invalid.characters = ['幽灵角色'];
    const provider = new MockProvider({ json: invalid as unknown as MockJsonValue });
    let error: unknown;
    try {
      await runNovelChapterComposer(new AgentRunner(provider), VALID_INPUT);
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
