/**
 * 章节专用 MockProvider（A1-4A）。
 *
 * 目标：`MODEL_PROVIDER=mock` 的 Worker 也能跑完整 chapter.draft，
 * 输出必须通过真实的 Schema + 语义校验。
 */

import { describe, expect, it } from 'vitest';

import {
  C1_MOCK_WRITER_FAILURE_TONE,
  MOCK_CHAPTER_DRAFT,
  createChapterMockProvider,
} from '../src/chapter/mock.js';
import { normalizePlannerOutput, prepareDraftText } from '../src/chapter/agents.js';
import type { PlannerOutput } from '../src/chapter/types.js';
import {
  resolveNovelChapterComposerContext,
  validateNovelChapterComposerOutput,
  type NovelChapterComposerInput,
} from '../src/novel/chapter-composer-agent.js';

function plannerInput(characters: string[], targetWords = 3000) {
  return {
    model: 'mock-model',
    messages: [
      { role: 'system' as const, content: 'agent:planner.chapter@1.0.0 planner.chapter' },
      {
        role: 'user' as const,
        content: JSON.stringify({
          chapter: { chapterNo: 1, title: '初入青云', targetWords },
          style: { tone: '克制', pointOfView: '第三人称限知', pacing: '中速' },
          workDirection: {},
          characters: characters.map((name, index) => ({
            id: `char-${String(index)}`,
            name,
            summary: '外门弟子',
          })),
          realms: [],
          factions: [],
        }),
      },
    ],
    maxOutputTokens: 2000,
  };
}

describe('createChapterMockProvider', () => {
  it('身份保持 mock / mock-model（与任务记录一致）', () => {
    const provider = createChapterMockProvider();
    expect(provider.name).toBe('mock');
    expect(provider.defaultModel).toBe('mock-model');
  });

  it('Planner 输出通过 normalizePlannerOutput（人物来自上下文、字数不变）', async () => {
    const provider = createChapterMockProvider();
    const result = await provider.generateJson(plannerInput(['沈砚', '赵四'], 3200));
    const plan = normalizePlannerOutput(result.json as PlannerOutput, {
      allowedCharacters: ['沈砚', '赵四'],
      targetWords: 3200,
    });

    expect(plan.goal).toContain('初入青云');
    expect(plan.characters).toEqual(['沈砚', '赵四']);
    expect(plan.targetWords).toBe(3200);
    expect(plan.scenes).toHaveLength(1);
    expect(plan.scenes[0]?.location).toBe('演武场');
  });

  it('Planner 在无人物上下文时输出空人物列表（仍合法）', async () => {
    const provider = createChapterMockProvider();
    const result = await provider.generateJson(plannerInput([]));
    const plan = normalizePlannerOutput(result.json as PlannerOutput, {
      allowedCharacters: [],
      targetWords: 3000,
    });
    expect(plan.characters).toEqual([]);
  });

  it('Writer 输出 ≥1200 字且通过 prepareDraftText', async () => {
    const provider = createChapterMockProvider();
    const result = await provider.generateJson({
      model: 'mock-model',
      messages: [
        { role: 'system', content: 'agent:writer.chapter@1.0.0' },
        { role: 'user', content: '{"contract":{"targetWords":3000}}' },
      ],
      maxOutputTokens: 4000,
    });
    expect(result.json).toEqual({ text: MOCK_CHAPTER_DRAFT });
    const draft = prepareDraftText((result.json as { text: string }).text);
    expect(draft.wordCount).toBeGreaterThanOrEqual(1200);
  });
});

/** C1-C-H：`mock-c1-chapters` 模式的最小合法 Composer 输入。 */
const C1_COMPOSER_INPUT: NovelChapterComposerInput = {
  requestText: '写一章海边小镇的悬疑成长故事。',
  authorFocus: null,
  chapterNo: 1,
  chapterOutline: {
    artifactId: '00000000-0000-4000-8000-000000000001',
    revisionNo: 1,
    content: {
      overview: '章节结构',
      volumes: [
        {
          volumeOrdinal: 1,
          chapters: [
            {
              chapterNo: 1,
              title: '第1章 雾灯下的约定',
              goal: '确立临时同盟。',
              coreConflict: '规程与经验冲突。',
              scenes: [
                {
                  ordinal: 1,
                  goal: '确认雾潮异常',
                  conflict: '上报时限冲突',
                  outcome: '留下观测记录',
                },
              ],
              outcome: '主角主动偏离规程。',
              foreshadowing: ['雾潮记录缺失的一页'],
              characterKeys: ['shen-yan'],
            },
          ],
        },
      ],
      openQuestions: [],
    },
  },
  storyBible: {
    versionNo: 1,
    nodes: [
      {
        nodeType: 'character',
        nodeKey: 'character:shen-yan',
        ordinal: 0,
        title: '沈砚',
        body: '守灯人的学徒。',
      },
      {
        nodeType: 'location',
        nodeKey: 'world:location:1',
        ordinal: 0,
        title: '旧港灯塔',
        body: '雾潮观测点。',
      },
    ],
  },
  priorChapterSummaries: [],
  style: { tone: '克制', pointOfView: '第三人称限知', pacing: '中速' },
  targetWords: 3000,
};

function c1ComposerMessage(input: NovelChapterComposerInput) {
  return {
    model: 'mock-model',
    messages: [
      { role: 'system' as const, content: 'agent:novel.composer@1.0.0 novel.composer' },
      { role: 'user' as const, content: JSON.stringify(input) },
    ],
    maxOutputTokens: 4096,
  };
}

describe('createChapterMockProvider({ mode: mock-c1-chapters })', () => {
  it('novel.composer 输出通过正式 Composer 语义校验（角色 / 地点 / 伏笔 / 字数）', async () => {
    const provider = createChapterMockProvider({ mode: 'mock-c1-chapters' });
    const result = await provider.generateJson(c1ComposerMessage(C1_COMPOSER_INPUT));
    const context = resolveNovelChapterComposerContext(C1_COMPOSER_INPUT);
    const plan = validateNovelChapterComposerOutput(result.json, context);
    expect(plan.characters).toEqual(['沈砚']);
    expect(plan.mustInclude).toContain('雾潮记录缺失的一页');
    expect(plan.scenes.map((scene) => scene.location)).toEqual(['旧港灯塔', '旧港灯塔']);
    expect(plan.targetWords).toBe(3000);
  });

  it('writer.chapter 返回合法正文；失败开关 tone 返回过短正文', async () => {
    const provider = createChapterMockProvider({ mode: 'mock-c1-chapters' });
    const c1Contract = { goal: '第1章按已批准大纲推进：先落实日常压力。', targetWords: 3000 };
    const ok = await provider.generateJson({
      model: 'mock-model',
      messages: [
        { role: 'system', content: 'agent:writer.chapter@1.0.0' },
        {
          role: 'user',
          content: JSON.stringify({ contract: c1Contract, style: { tone: '克制' } }),
        },
      ],
      maxOutputTokens: 4000,
    });
    expect(ok.json).toEqual({ text: MOCK_CHAPTER_DRAFT });

    const fail = await provider.generateJson({
      model: 'mock-model',
      messages: [
        { role: 'system', content: 'agent:writer.chapter@1.0.0' },
        {
          role: 'user',
          content: JSON.stringify({
            contract: c1Contract,
            style: { tone: C1_MOCK_WRITER_FAILURE_TONE },
          }),
        },
      ],
      maxOutputTokens: 4000,
    });
    expect(() => prepareDraftText((fail.json as { text: string }).text)).toThrowError(
      /正文不足 1200 字/,
    );

    // 同一 sentinel 作用于 legacy 合同时不触发失败开关。
    const legacyGoal = await provider.generateJson({
      model: 'mock-model',
      messages: [
        { role: 'system', content: 'agent:writer.chapter@1.0.0' },
        {
          role: 'user',
          content: JSON.stringify({
            contract: { goal: '完成《第一章 演武场》的章节目标', targetWords: 3000 },
            style: { tone: C1_MOCK_WRITER_FAILURE_TONE },
          }),
        },
      ],
      maxOutputTokens: 4000,
    });
    expect(legacyGoal.json).toEqual({ text: MOCK_CHAPTER_DRAFT });
  });

  it('默认 a1-legacy 模式不响应 novel.composer，legacy 正文保持不变', async () => {
    const provider = createChapterMockProvider();
    const composer = await provider.generateJson(c1ComposerMessage(C1_COMPOSER_INPUT));
    expect(composer.json).toEqual({ text: MOCK_CHAPTER_DRAFT });

    const writer = await provider.generateJson({
      model: 'mock-model',
      messages: [
        { role: 'system', content: 'agent:writer.chapter@1.0.0' },
        { role: 'user', content: '{"style":{"tone":"e2e-writer-failure"}}' },
      ],
      maxOutputTokens: 4000,
    });
    expect(writer.json).toEqual({ text: MOCK_CHAPTER_DRAFT });
  });
});
