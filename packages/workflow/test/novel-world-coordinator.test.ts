/**
 * C1-B-B1-B1：Coordinator 1.2 契约与 `mock-world` 确定性。
 */
import { describe, expect, it } from 'vitest';

import {
  NOVEL_COORDINATOR_AGENT_V1_2,
  NOVEL_WORLD_MOCK_OUTPUT,
  createNovelMockProvider,
  validateNovelCoordinatorActionV1_2,
  type NovelCoordinatorInput,
  type NovelRunStateSummary,
  type NovelStateArtifactRef,
} from '../src/index.js';

const COORDINATOR_SYSTEM = '你是小说创作的唯一语义调度中心（Coordinator）。';

function coordinatorInput(
  conceptArtifact: NovelStateArtifactRef | null,
  worldArtifact: NovelStateArtifactRef | null,
  allowedTools: readonly NovelCoordinatorInput['allowedTools'][number][],
): NovelCoordinatorInput {
  const summary: NovelRunStateSummary = {
    knownFacts: [],
    openQuestions: [],
    artifactVersions: {},
    pendingApproval: null,
    conceptArtifact,
    worldArtifact,
    charactersArtifact: null,
    plotArtifact: null,
    masterOutlineArtifact: null,
    volumeOutlineArtifact: null,
    chapterOutlineArtifact: null,
    confirmedArtifacts: [],
    healthWarnings: [],
    nextAllowedTools: [...allowedTools],
    latestAnswer: null,
    lastAnsweredVersion: null,
    lastAnswer: null,
    lastActionSignature: null,
    repeatCount: 0,
    lastStepNo: 0,
  };
  return {
    requestText: '想写一个悬疑向的东方玄幻长篇。',
    latestAnswer: null,
    stateSummary: summary,
    allowedTools,
    remainingSteps: 5,
  };
}

async function worldAction(input: NovelCoordinatorInput) {
  const provider = createNovelMockProvider({ coordinatorMode: 'world' });
  const result = await provider.generateJson({
    model: 'mock-coordinator',
    messages: [
      { role: 'system', content: COORDINATOR_SYSTEM },
      { role: 'user', content: JSON.stringify(input) },
    ],
    maxOutputTokens: 1024,
  });
  return result.json as Record<string, unknown>;
}

const concept = (
  status: NovelStateArtifactRef['status'],
  revisionNo = 1,
): NovelStateArtifactRef => ({
  artifactId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  status,
  revisionNo,
});

const world = (status: NovelStateArtifactRef['status'], revisionNo = 1): NovelStateArtifactRef => ({
  artifactId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  status,
  revisionNo,
});

describe('Coordinator 1.2 契约', () => {
  it('call_tool 可调用 world.generate，并通过 1.2 语义校验', () => {
    const action = {
      action: 'call_tool',
      tool: 'world.generate',
      objective: '生成世界观候选',
      input: {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      decisionSummary: '创意已批准，生成世界观候选。',
    };
    const result = validateNovelCoordinatorActionV1_2(action);
    expect(result.ok).toBe(true);
    expect(NOVEL_COORDINATOR_AGENT_V1_2.promptVersion).toBe('1.2.0');
    expect(NOVEL_COORDINATOR_AGENT_V1_2.outputSchema).toMatchObject({
      properties: { tool: { enum: expect.arrayContaining(['world.generate']) } },
    });
  });

  it('action / tool 必须严格配对，未知字段与任意 tool 被拒', () => {
    for (const action of [
      {
        action: 'ask_user',
        tool: 'world.generate',
        objective: '错误配对',
        input: {
          question: '问题？',
          options: [],
          finishReason: null,
          focus: null,
          artifactId: null,
          revisionNo: null,
        },
        decisionSummary: '错误配对。',
      },
      {
        action: 'call_tool',
        tool: 'artifact.request_approval',
        objective: '错误配对',
        input: {
          question: null,
          options: [],
          finishReason: null,
          focus: null,
          artifactId: null,
          revisionNo: null,
        },
        decisionSummary: '错误配对。',
      },
      {
        action: 'request_approval',
        tool: 'artifact.request_approval',
        objective: '伪造型',
        input: {
          question: null,
          options: [],
          finishReason: null,
          focus: null,
          artifactId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          revisionNo: 1,
          artifactType: 'world',
        },
        decisionSummary: '尝试自报候选类型。',
      },
      {
        action: 'call_tool',
        tool: 'world.generate',
        objective: '越界',
        input: {
          question: null,
          options: [],
          finishReason: null,
          focus: null,
          artifactId: null,
          revisionNo: null,
          tool: 'concept.generate',
        },
        decisionSummary: '尝试在 input 里塞工具名。',
      },
    ]) {
      expect(validateNovelCoordinatorActionV1_2(action).ok).toBe(false);
    }
  });

  it('危险文本仍被拒绝', () => {
    const result = validateNovelCoordinatorActionV1_2({
      action: 'call_tool',
      tool: 'world.generate',
      objective: 'DROP TABLE novel_runs;',
      input: {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      decisionSummary: '危险内容。',
    });
    expect(result.ok).toBe(false);
  });
});

describe('mock-world 确定性', () => {
  it('无 concept → concept.generate', async () => {
    const action = await worldAction(
      coordinatorInput(null, null, ['ask_user', 'concept.generate', 'finish']),
    );
    expect(action).toMatchObject({ action: 'call_tool', tool: 'concept.generate' });
  });

  it('concept draft → 请求 concept 确认', async () => {
    const action = await worldAction(
      coordinatorInput(concept('draft'), null, ['ask_user', 'artifact.request_approval', 'finish']),
    );
    expect(action).toMatchObject({
      action: 'request_approval',
      tool: 'artifact.request_approval',
      input: { artifactId: concept('draft').artifactId, revisionNo: 1 },
    });
  });

  it('concept approved、无 world → world.generate', async () => {
    const action = await worldAction(
      coordinatorInput(concept('approved'), null, ['ask_user', 'world.generate', 'finish']),
    );
    expect(action).toMatchObject({ action: 'call_tool', tool: 'world.generate' });
  });

  it('world draft → 请求 world 确认', async () => {
    const action = await worldAction(
      coordinatorInput(concept('approved'), world('draft'), [
        'ask_user',
        'artifact.request_approval',
        'finish',
      ]),
    );
    expect(action).toMatchObject({
      action: 'request_approval',
      tool: 'artifact.request_approval',
      input: { artifactId: world('draft').artifactId, revisionNo: 1 },
    });
  });

  it('world approved → finish', async () => {
    const action = await worldAction(
      coordinatorInput(concept('approved'), world('approved'), ['ask_user', 'finish']),
    );
    expect(action).toMatchObject({ action: 'finish', tool: 'finish' });
  });

  it('concept rejected 只重做 concept；world rejected 只重做 world', async () => {
    expect(
      await worldAction(
        coordinatorInput(concept('rejected'), null, ['ask_user', 'concept.generate', 'finish']),
      ),
    ).toMatchObject({ action: 'call_tool', tool: 'concept.generate' });

    expect(
      await worldAction(
        coordinatorInput(concept('approved'), world('rejected'), [
          'ask_user',
          'world.generate',
          'finish',
        ]),
      ),
    ).toMatchObject({ action: 'call_tool', tool: 'world.generate' });
  });

  it('Mocks 输出全部通过 1.2 语义校验', async () => {
    const action = await worldAction(
      coordinatorInput(concept('approved'), null, ['ask_user', 'world.generate', 'finish']),
    );
    expect(validateNovelCoordinatorActionV1_2(action).ok).toBe(true);
  });
});

describe('组合 Mock Provider 分派', () => {
  it('按 system prompt 身份分派 Coordinator / Concept / World', async () => {
    const provider = createNovelMockProvider({ coordinatorMode: 'world' });

    const coordinator = await provider.generateJson({
      model: 'mock',
      messages: [
        { role: 'system', content: COORDINATOR_SYSTEM },
        { role: 'user', content: JSON.stringify(coordinatorInput(null, null, ['ask_user'])) },
      ],
      maxOutputTokens: 1024,
    });
    expect(coordinator.json).toMatchObject({ action: 'ask_user' });

    const conceptResult = await provider.generateJson({
      model: 'mock',
      messages: [
        { role: 'system', content: '你是 novel.concept...' },
        {
          role: 'user',
          content: JSON.stringify({
            requestText: '悬疑东方玄幻',
            knownFacts: [],
            authorFocus: null,
          }),
        },
      ],
      maxOutputTokens: 1024,
    });
    expect(conceptResult.json).toMatchObject({ titleSuggestions: expect.any(Array) });

    const worldResult = await provider.generateJson({
      model: 'mock',
      messages: [
        { role: 'system', content: '你是 novel.world...' },
        {
          role: 'user',
          content: JSON.stringify({
            requestText: '悬疑东方玄幻',
            concept: { titles: ['x'], sellingPoints: ['y'], themes: ['z'] },
          }),
        },
      ],
      maxOutputTokens: 1024,
    });
    expect(worldResult.json).toEqual(NOVEL_WORLD_MOCK_OUTPUT);
  });

  it('未知 Agent 直接失败，不回落默认输出', async () => {
    const provider = createNovelMockProvider({ coordinatorMode: 'world' });
    await expect(
      provider.generateJson({
        model: 'mock',
        messages: [
          { role: 'system', content: '你是 novel.unknown' },
          { role: 'user', content: '{}' },
        ],
        maxOutputTokens: 64,
      }),
    ).rejects.toMatchObject({ code: 'MODEL_INVALID_RESPONSE' });
  });
});
