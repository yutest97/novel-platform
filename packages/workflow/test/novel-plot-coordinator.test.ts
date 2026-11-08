/**
 * C1-B-B3-B：Coordinator 1.4 契约与 Mock 确定性顺序。
 *
 * 覆盖：
 * - 1.3 输入 / 输出 / 语义工具集合冻结，不因新增 plot.generate 放宽；
 * - 1.4 才出现 plot.generate，且 action ↔ tool 配对、字段互斥与危险文本仍被拒绝；
 * - mock-plot 驱动 concept → world → characters → plot 的确定性全链；
 * - 组合 Mock Provider 按 `novel.plot` 身份分派，未知 Agent 直接失败。
 */

import { describe, expect, it } from 'vitest';

import {
  INITIAL_NOVEL_STATE_SUMMARY,
  NOVEL_COORDINATOR_ACTION_TOOL_SETS,
  NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_3,
  NOVEL_COORDINATOR_AGENT_V1_3,
  NOVEL_COORDINATOR_AGENT_V1_4,
  NOVEL_COORDINATOR_INPUT_SCHEMA_V1_3,
  NOVEL_COORDINATOR_INPUT_SCHEMA_V1_4,
  NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_3,
  NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_4,
  NOVEL_COORDINATOR_V1_3_TOOL_NAMES,
  NOVEL_COORDINATOR_V1_4_TOOL_NAMES,
  NOVEL_PLOT_INPUT_SCHEMA,
  NOVEL_PLOT_OUTPUT_SCHEMA,
  NOVEL_PLOT_SCHEMA_VERSION,
  createNovelMockProvider,
  validateJson,
  validateNovelCoordinatorActionV1_3,
  validateNovelCoordinatorActionV1_4,
  type NovelRunStateSummary,
  type NovelStateArtifactRef,
} from '../src/index.js';
import type { ModelJsonInput } from '../src/model-types.js';

const CONCEPT: NovelStateArtifactRef = {
  artifactId: '11111111-1111-4111-8111-111111111111',
  status: 'approved',
  revisionNo: 1,
};
const WORLD: NovelStateArtifactRef = {
  artifactId: '22222222-2222-4222-8222-222222222222',
  status: 'approved',
  revisionNo: 1,
};
const CHARACTERS: NovelStateArtifactRef = {
  artifactId: '33333333-3333-4333-8333-333333333333',
  status: 'approved',
  revisionNo: 1,
};
const PLOT: NovelStateArtifactRef = {
  artifactId: '44444444-4444-4444-8444-444444444444',
  status: 'draft',
  revisionNo: 1,
};

function summaryOf(patch: Partial<NovelRunStateSummary>): NovelRunStateSummary {
  return { ...INITIAL_NOVEL_STATE_SUMMARY, ...patch };
}

function plotAction() {
  return {
    action: 'call_tool' as const,
    tool: 'plot.generate' as const,
    objective: '生成 Plot 候选',
    input: {
      question: null,
      options: [],
      finishReason: null,
      focus: null,
      artifactId: null,
      revisionNo: null,
    },
    decisionSummary: '人物已批准，开始生成主线 / 支线 / 伏笔候选。',
  };
}

const BASE_INPUT = {
  requestText: '写一个东方玄幻故事',
  latestAnswer: null,
  stateSummary: summaryOf({}),
  allowedTools: ['ask_user', 'plot.generate', 'finish'],
  remainingSteps: 5,
};

describe('C1-B-B3-B：Coordinator 工具集合冻结与 1.4', () => {
  it('1.3 工具集合冻结为现有的 6 项，1.4 才包含 plot.generate', () => {
    expect(NOVEL_COORDINATOR_V1_3_TOOL_NAMES).toEqual([
      'ask_user',
      'concept.generate',
      'world.generate',
      'characters.generate',
      'artifact.request_approval',
      'finish',
    ]);
    expect(NOVEL_COORDINATOR_V1_3_TOOL_NAMES).not.toContain('plot.generate');

    expect(NOVEL_COORDINATOR_V1_4_TOOL_NAMES).toEqual([
      'ask_user',
      'concept.generate',
      'world.generate',
      'characters.generate',
      'plot.generate',
      'artifact.request_approval',
      'finish',
    ]);

    expect(NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_3.call_tool).toEqual([
      'concept.generate',
      'world.generate',
      'characters.generate',
    ]);
    expect(NOVEL_COORDINATOR_ACTION_TOOL_SETS.call_tool).toEqual([
      'concept.generate',
      'world.generate',
      'characters.generate',
      'plot.generate',
    ]);
  });

  it('1.3 输入 / 输出 Schema 与语义校验都不认识 plot.generate', () => {
    expect(NOVEL_COORDINATOR_AGENT_V1_3.promptVersion).toBe('1.3.0');
    expect(NOVEL_COORDINATOR_AGENT_V1_3.inputSchema).toBe(NOVEL_COORDINATOR_INPUT_SCHEMA_V1_3);
    expect(NOVEL_COORDINATOR_AGENT_V1_3.outputSchema).toBe(NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_3);

    const outputEnum = (
      NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_3.properties as Record<
        string,
        { readonly enum?: readonly string[] }
      >
    )['tool']?.enum;
    expect(outputEnum).toEqual([...NOVEL_COORDINATOR_V1_3_TOOL_NAMES]);
    expect(outputEnum).not.toContain('plot.generate');

    const inputEnum = (
      NOVEL_COORDINATOR_INPUT_SCHEMA_V1_3.properties as Record<
        string,
        { readonly items?: { readonly enum?: readonly string[] } }
      >
    )['allowedTools']?.items?.enum;
    expect(inputEnum).toEqual([...NOVEL_COORDINATOR_V1_3_TOOL_NAMES]);

    expect(validateJson(NOVEL_COORDINATOR_INPUT_SCHEMA_V1_3, BASE_INPUT)).not.toEqual([]);
    expect(validateNovelCoordinatorActionV1_3(plotAction()).ok).toBe(false);
  });

  it('1.4 输入 / 输出 Schema 与语义校验接受 plot.generate', () => {
    expect(NOVEL_COORDINATOR_AGENT_V1_4.promptVersion).toBe('1.4.0');
    expect(NOVEL_COORDINATOR_AGENT_V1_4.inputSchema).toBe(NOVEL_COORDINATOR_INPUT_SCHEMA_V1_4);
    expect(NOVEL_COORDINATOR_AGENT_V1_4.outputSchema).toBe(NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_4);

    const outputEnum = (
      NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_4.properties as Record<
        string,
        { readonly enum?: readonly string[] }
      >
    )['tool']?.enum;
    expect(outputEnum).toEqual([...NOVEL_COORDINATOR_V1_4_TOOL_NAMES]);

    const inputEnum = (
      NOVEL_COORDINATOR_INPUT_SCHEMA_V1_4.properties as Record<
        string,
        { readonly items?: { readonly enum?: readonly string[] } }
      >
    )['allowedTools']?.items?.enum;
    expect(inputEnum).toEqual([...NOVEL_COORDINATOR_V1_4_TOOL_NAMES]);

    expect(validateJson(NOVEL_COORDINATOR_INPUT_SCHEMA_V1_4, BASE_INPUT)).toEqual([]);
    expect(validateJson(NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_4, plotAction())).toEqual([]);
    expect(validateNovelCoordinatorActionV1_4(plotAction()).ok).toBe(true);
  });

  it('1.4 仍拒绝 action / tool 错配、未知工具、危险文本与未声明字段', () => {
    expect(validateNovelCoordinatorActionV1_4({ ...plotAction(), action: 'ask_user' }).ok).toBe(
      false,
    );
    expect(
      validateNovelCoordinatorActionV1_4({ ...plotAction(), tool: 'outline.generate' }).ok,
    ).toBe(false);
    expect(
      validateNovelCoordinatorActionV1_4({
        ...plotAction(),
        objective: '<script>alert(1)</script>',
      }).ok,
    ).toBe(false);
    expect(
      validateNovelCoordinatorActionV1_4({
        ...plotAction(),
        input: { ...plotAction().input, artifactType: 'plot' },
      }).ok,
    ).toBe(false);
  });

  it('1.4 Prompt 明确 Characters approved 后才 Plot、Plot 先送审且是终态', () => {
    expect(NOVEL_COORDINATOR_AGENT_V1_4.rolePrompt).toContain('Characters 未 approved 时');
    expect(NOVEL_COORDINATOR_AGENT_V1_4.rolePrompt).toContain(
      '对应候选 draft 时先 request_approval',
    );
    expect(NOVEL_COORDINATOR_AGENT_V1_4.rolePrompt).toContain('不是章节大纲');
  });
});

function coordinatorInput(stateSummary: NovelRunStateSummary, allowedTools: string[]) {
  return {
    requestText: '写一个东方玄幻故事',
    latestAnswer: null,
    stateSummary,
    allowedTools,
    remainingSteps: 10,
  };
}

async function coordinatorJson(stateSummary: NovelRunStateSummary, allowedTools: string[]) {
  const provider = createNovelMockProvider({ coordinatorMode: 'plot' });
  const result = await provider.generateJson({
    model: 'mock-novel',
    maxOutputTokens: 1024,
    messages: [
      { role: 'system', content: '你是唯一语义调度中心。' },
      { role: 'user', content: JSON.stringify(coordinatorInput(stateSummary, allowedTools)) },
    ],
  });
  return result.json as Record<string, unknown>;
}

describe('C1-B-B3-B：mock-plot 确定性顺序', () => {
  it('按 concept → world → characters → plot 依次生成、送审、结束', async () => {
    // 1. 无 concept → concept.generate
    expect(
      await coordinatorJson(summaryOf({ conceptArtifact: null }), [
        'ask_user',
        'concept.generate',
        'finish',
      ]),
    ).toMatchObject({ action: 'call_tool', tool: 'concept.generate' });

    // 2. concept draft → 请求 concept 确认
    expect(
      await coordinatorJson(summaryOf({ conceptArtifact: { ...CONCEPT, status: 'draft' } }), [
        'ask_user',
        'artifact.request_approval',
        'finish',
      ]),
    ).toMatchObject({ action: 'request_approval', input: { artifactId: CONCEPT.artifactId } });

    // 3. concept approved、无 world → world.generate
    expect(
      await coordinatorJson(summaryOf({ conceptArtifact: CONCEPT, worldArtifact: null }), [
        'ask_user',
        'world.generate',
        'finish',
      ]),
    ).toMatchObject({ action: 'call_tool', tool: 'world.generate' });

    // 4. world draft → 请求 world 确认
    expect(
      await coordinatorJson(
        summaryOf({ conceptArtifact: CONCEPT, worldArtifact: { ...WORLD, status: 'draft' } }),
        ['ask_user', 'artifact.request_approval', 'finish'],
      ),
    ).toMatchObject({ action: 'request_approval', input: { artifactId: WORLD.artifactId } });

    // 5. world approved、无 characters → characters.generate
    expect(
      await coordinatorJson(
        summaryOf({ conceptArtifact: CONCEPT, worldArtifact: WORLD, charactersArtifact: null }),
        ['ask_user', 'characters.generate', 'finish'],
      ),
    ).toMatchObject({ action: 'call_tool', tool: 'characters.generate' });

    // 6. characters draft → 请求 characters 确认
    expect(
      await coordinatorJson(
        summaryOf({
          conceptArtifact: CONCEPT,
          worldArtifact: WORLD,
          charactersArtifact: { ...CHARACTERS, status: 'draft' },
        }),
        ['ask_user', 'artifact.request_approval', 'finish'],
      ),
    ).toMatchObject({ action: 'request_approval', input: { artifactId: CHARACTERS.artifactId } });

    // 7. characters approved、无 plot → plot.generate
    expect(
      await coordinatorJson(
        summaryOf({
          conceptArtifact: CONCEPT,
          worldArtifact: WORLD,
          charactersArtifact: CHARACTERS,
          plotArtifact: null,
        }),
        ['ask_user', 'plot.generate', 'finish'],
      ),
    ).toMatchObject({ action: 'call_tool', tool: 'plot.generate' });

    // 8. plot draft → 请求 plot 确认
    expect(
      await coordinatorJson(
        summaryOf({
          conceptArtifact: CONCEPT,
          worldArtifact: WORLD,
          charactersArtifact: CHARACTERS,
          plotArtifact: PLOT,
        }),
        ['ask_user', 'artifact.request_approval', 'finish'],
      ),
    ).toMatchObject({ action: 'request_approval', input: { artifactId: PLOT.artifactId } });

    // 9. plot approved → finish
    expect(
      await coordinatorJson(
        summaryOf({
          conceptArtifact: CONCEPT,
          worldArtifact: WORLD,
          charactersArtifact: CHARACTERS,
          plotArtifact: { ...PLOT, status: 'approved' },
        }),
        ['ask_user', 'finish'],
      ),
    ).toMatchObject({ action: 'finish', tool: 'finish' });
  });

  it('任一 rejected 只重做对应阶段', async () => {
    expect(
      await coordinatorJson(summaryOf({ conceptArtifact: { ...CONCEPT, status: 'rejected' } }), [
        'ask_user',
        'concept.generate',
        'finish',
      ]),
    ).toMatchObject({ action: 'call_tool', tool: 'concept.generate' });

    expect(
      await coordinatorJson(
        summaryOf({ conceptArtifact: CONCEPT, worldArtifact: { ...WORLD, status: 'rejected' } }),
        ['ask_user', 'world.generate', 'finish'],
      ),
    ).toMatchObject({ action: 'call_tool', tool: 'world.generate' });

    expect(
      await coordinatorJson(
        summaryOf({
          conceptArtifact: CONCEPT,
          worldArtifact: WORLD,
          charactersArtifact: { ...CHARACTERS, status: 'rejected' },
        }),
        ['ask_user', 'characters.generate', 'finish'],
      ),
    ).toMatchObject({ action: 'call_tool', tool: 'characters.generate' });

    expect(
      await coordinatorJson(
        summaryOf({
          conceptArtifact: CONCEPT,
          worldArtifact: WORLD,
          charactersArtifact: CHARACTERS,
          plotArtifact: { ...PLOT, status: 'rejected' },
        }),
        ['ask_user', 'plot.generate', 'finish'],
      ),
    ).toMatchObject({ action: 'call_tool', tool: 'plot.generate' });
  });
});

describe('C1-B-B3-B：组合 Mock Provider 身份分派', () => {
  it('`novel.plot` 请求返回通过 Plot Schema 的确定性输出', async () => {
    const provider = createNovelMockProvider({ coordinatorMode: 'plot' });
    const input: ModelJsonInput = {
      model: 'mock-novel',
      maxOutputTokens: 1024,
      messages: [
        { role: 'system', content: '你是 novel.plot（plot-v1），负责产出剧情候选。' },
        {
          role: 'user',
          content: JSON.stringify({
            requestText: '写一个东方玄幻故事',
            knownFacts: [],
            authorFocus: null,
            approvedConcept: {
              titleSuggestions: ['孤星'],
              logline: '少年寻找真相。',
              coreConflict: '复仇与守护。',
              targetAudience: '男频读者',
              tone: '冷峻',
              sellingPoints: ['悬念', '成长', '反转'],
              themes: ['成长'],
              storyPromise: '层层揭开谜团。',
              openQuestions: [],
            },
            approvedWorld: {
              overview: '一个灵气枯竭的大陆。',
              coreRules: ['灵气稀缺', '契约有代价', '宗门林立'],
              locations: ['北境', '王城', '古战场'],
              factions: ['宗门', '皇族'],
              history: '百年前的大战。',
              constraints: ['不能飞行', '契约不可撤回', '禁术反噬'],
              openQuestions: [],
            },
            approvedCharacters: {
              characters: [
                {
                  characterKey: 'shen-yan',
                  name: '沈砚',
                  role: 'protagonist',
                  coreGoal: '查明真相',
                  innerConflict: '复仇与守护',
                },
                {
                  characterKey: 'gu-heng',
                  name: '顾衡',
                  role: 'antagonist',
                  coreGoal: '掌控宗门',
                  innerConflict: '野心与恐惧',
                },
                {
                  characterKey: 'lan-xi',
                  name: '兰溪',
                  role: 'supporting',
                  coreGoal: '保护同伴',
                  innerConflict: '信任与隐瞒',
                },
              ],
            },
          }),
        },
      ],
    };
    const result = await provider.generateJson(input);
    expect(validateJson(NOVEL_PLOT_OUTPUT_SCHEMA, result.json)).toEqual([]);
    expect(result.model).toMatch(/mock/);
  });

  it('未知 Agent 直接失败，不回落到默认输出', async () => {
    const provider = createNovelMockProvider({ coordinatorMode: 'plot' });
    await expect(
      provider.generateJson({
        model: 'mock-novel',
        maxOutputTokens: 1024,
        messages: [
          { role: 'system', content: '你是 novel.outline。' },
          { role: 'user', content: '{}' },
        ],
      }),
    ).rejects.toMatchObject({ code: 'MODEL_INVALID_RESPONSE' });
  });

  it('Plot Agent 身份可用严格 Schema 校验', () => {
    expect(NOVEL_PLOT_SCHEMA_VERSION).toBe('plot@1.0.0');
    expect(
      validateJson(NOVEL_PLOT_INPUT_SCHEMA, {
        requestText: '写一个东方玄幻故事',
        knownFacts: [],
        authorFocus: null,
        approvedConcept: {
          titleSuggestions: ['孤星'],
          logline: '少年寻找真相。',
          coreConflict: '复仇与守护。',
          targetAudience: '男频读者',
          tone: '冷峻',
          sellingPoints: ['悬念', '成长', '反转'],
          themes: ['成长'],
          storyPromise: '层层揭开谜团。',
          openQuestions: [],
        },
        approvedWorld: {
          overview: '一个灵气枯竭的大陆。',
          coreRules: ['灵气稀缺', '契约有代价', '宗门林立'],
          locations: ['北境', '王城', '古战场'],
          factions: ['宗门', '皇族'],
          history: '百年前的大战。',
          constraints: ['不能飞行', '契约不可撤回', '禁术反噬'],
          openQuestions: [],
        },
        approvedCharacters: {
          characters: [
            {
              characterKey: 'shen-yan',
              name: '沈砚',
              role: 'protagonist',
              coreGoal: '查明真相',
              innerConflict: '复仇与守护',
            },
            {
              characterKey: 'gu-heng',
              name: '顾衡',
              role: 'antagonist',
              coreGoal: '掌控宗门',
              innerConflict: '野心与恐惧',
            },
          ],
        },
      }),
    ).toEqual([]);
  });
});
