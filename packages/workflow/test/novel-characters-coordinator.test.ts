/**
 * C1-B-B2-B：Coordinator 1.3 契约 + Characters Mock 确定性。
 *
 * 不联网、不访问数据库。
 *
 * 覆盖：
 * - 1.2 输入 / 输出 / 语义校验冻结，不含 characters.generate；
 * - 1.3 输入 / 输出 / 语义校验接受 characters.generate；
 * - 1.3 仍拒绝 action 与 tool 错配、未注册工具；
 * - 组合 Mock 按 `characters` 模式确定性驱动 concept → world → characters。
 */

import { describe, expect, it } from 'vitest';

import { AgentRunner } from '../src/agent.js';
import { validateJson } from '../src/json-schema.js';
import {
  NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_2,
  NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_3,
  NOVEL_COORDINATOR_AGENT_V1_2,
  NOVEL_COORDINATOR_AGENT_V1_3,
  NOVEL_COORDINATOR_INPUT_SCHEMA,
  NOVEL_COORDINATOR_INPUT_SCHEMA_V1_3,
  NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_2,
  NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_3,
  NOVEL_COORDINATOR_V1_2_TOOL_NAMES,
  NOVEL_COORDINATOR_V1_3_TOOL_NAMES,
  validateNovelCoordinatorActionV1_2,
  validateNovelCoordinatorActionV1_3,
  type NovelCoordinatorActionV1_3,
  type NovelCoordinatorInput,
} from '../src/novel/coordinator-agent.js';
import { createNovelMockProvider } from '../src/novel/novel-mock-provider.js';
import { INITIAL_NOVEL_STATE_SUMMARY } from '../src/novel/types.js';

const BASE_INPUT: NovelCoordinatorInput = {
  requestText: '写一个东方玄幻故事',
  latestAnswer: null,
  stateSummary: INITIAL_NOVEL_STATE_SUMMARY,
  allowedTools: ['ask_user', 'finish'],
  remainingSteps: 20,
};

function charactersAction(): NovelCoordinatorActionV1_3 {
  return {
    action: 'call_tool',
    objective: '生成人物候选',
    tool: 'characters.generate',
    input: {
      question: null,
      options: [],
      finishReason: null,
      focus: null,
      artifactId: null,
      revisionNo: null,
    },
    decisionSummary: '世界观已批准，开始生成人物候选。',
  };
}

describe('C1-B-B2-B Coordinator 1.3 契约', () => {
  it('1.2 输入 / 输出 / 语义校验冻结，不含 characters.generate', () => {
    expect(NOVEL_COORDINATOR_V1_2_TOOL_NAMES).toEqual([
      'ask_user',
      'concept.generate',
      'world.generate',
      'artifact.request_approval',
      'finish',
    ]);
    expect(NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_2.call_tool).toEqual([
      'concept.generate',
      'world.generate',
    ]);
    expect(NOVEL_COORDINATOR_AGENT_V1_2.promptVersion).toBe('1.2.0');
    expect(NOVEL_COORDINATOR_AGENT_V1_2.outputSchema).toBe(NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_2);
    expect(NOVEL_COORDINATOR_AGENT_V1_2.inputSchema).toBe(NOVEL_COORDINATOR_INPUT_SCHEMA);

    const outputEnum = (
      NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_2.properties as Record<
        string,
        { readonly enum?: readonly string[] }
      >
    )['tool']?.enum;
    expect(outputEnum).toEqual([...NOVEL_COORDINATOR_V1_2_TOOL_NAMES]);
    expect(outputEnum).not.toContain('characters.generate');

    const inputEnum = (
      NOVEL_COORDINATOR_INPUT_SCHEMA.properties as Record<
        string,
        { readonly items?: { readonly enum?: readonly string[] } }
      >
    )['allowedTools']?.items?.enum;
    expect(inputEnum).toEqual([...NOVEL_COORDINATOR_V1_2_TOOL_NAMES]);
    expect(inputEnum).not.toContain('characters.generate');

    // Schema 层允许 tool 是字符串，但 1.2 语义校验必须拒绝 characters.generate。
    expect(validateNovelCoordinatorActionV1_2(charactersAction()).ok).toBe(false);
  });

  it('1.3 输入 / 输出 / 语义校验接受 characters.generate', () => {
    expect(NOVEL_COORDINATOR_V1_3_TOOL_NAMES).toContain('characters.generate');
    expect(NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_3.call_tool).toEqual([
      'concept.generate',
      'world.generate',
      'characters.generate',
    ]);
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

    const inputEnum = (
      NOVEL_COORDINATOR_INPUT_SCHEMA_V1_3.properties as Record<
        string,
        { readonly items?: { readonly enum?: readonly string[] } }
      >
    )['allowedTools']?.items?.enum;
    expect(inputEnum).toEqual([...NOVEL_COORDINATOR_V1_3_TOOL_NAMES]);

    expect(validateJson(NOVEL_COORDINATOR_INPUT_SCHEMA_V1_3, BASE_INPUT)).toEqual([]);
    expect(validateJson(NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_3, charactersAction())).toEqual([]);
    expect(validateNovelCoordinatorActionV1_3(charactersAction()).ok).toBe(true);
  });

  it('1.3 仍拒绝 action 与 tool 错配、未注册工具与缺失字段', () => {
    const mismatch = { ...charactersAction(), action: 'ask_user' as const };
    expect(validateNovelCoordinatorActionV1_3(mismatch).ok).toBe(false);

    const unknownTool = { ...charactersAction(), tool: 'plot.generate' };
    expect(validateNovelCoordinatorActionV1_3(unknownTool).ok).toBe(false);

    const missingRevision = {
      ...charactersAction(),
      input: { ...charactersAction().input, revisionNo: 0 },
    };
    expect(validateNovelCoordinatorActionV1_3(missingRevision).ok).toBe(false);
  });

  it('组合 Mock characters 模式确定性驱动 concept → world → characters', async () => {
    const runner = new AgentRunner(createNovelMockProvider({ coordinatorMode: 'characters' }));
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const conceptApproved = {
      ...INITIAL_NOVEL_STATE_SUMMARY,
      conceptArtifact: { artifactId, status: 'approved' as const, revisionNo: 1 },
    };
    const worldApproved = {
      ...conceptApproved,
      worldArtifact: { artifactId, status: 'approved' as const, revisionNo: 1 },
    };

    const first = await runner.run<NovelCoordinatorActionV1_3>(NOVEL_COORDINATOR_AGENT_V1_3, {
      ...BASE_INPUT,
      stateSummary: conceptApproved,
      allowedTools: ['ask_user', 'world.generate', 'finish'],
    });
    expect(first.output.tool).toBe('world.generate');

    const second = await runner.run<NovelCoordinatorActionV1_3>(NOVEL_COORDINATOR_AGENT_V1_3, {
      ...BASE_INPUT,
      stateSummary: worldApproved,
      allowedTools: ['ask_user', 'characters.generate', 'finish'],
    });
    expect(second.output).toMatchObject({
      action: 'call_tool',
      tool: 'characters.generate',
    });

    const third = await runner.run<NovelCoordinatorActionV1_3>(NOVEL_COORDINATOR_AGENT_V1_3, {
      ...BASE_INPUT,
      stateSummary: {
        ...worldApproved,
        charactersArtifact: { artifactId, status: 'draft' as const, revisionNo: 1 },
      },
      allowedTools: ['ask_user', 'artifact.request_approval', 'finish'],
    });
    expect(third.output).toMatchObject({
      action: 'request_approval',
      tool: 'artifact.request_approval',
      input: { artifactId, revisionNo: 1 },
    });

    const fourth = await runner.run<NovelCoordinatorActionV1_3>(NOVEL_COORDINATOR_AGENT_V1_3, {
      ...BASE_INPUT,
      stateSummary: {
        ...worldApproved,
        charactersArtifact: { artifactId, status: 'approved' as const, revisionNo: 1 },
      },
      allowedTools: ['ask_user', 'finish'],
    });
    expect(fourth.output).toMatchObject({
      action: 'finish',
      tool: 'finish',
      input: { finishReason: 'characters_approved' },
    });
  });

  it('Mock characters 在 characters rejected 时只重做 characters', async () => {
    const runner = new AgentRunner(createNovelMockProvider({ coordinatorMode: 'characters' }));
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const rejected = await runner.run<NovelCoordinatorActionV1_3>(NOVEL_COORDINATOR_AGENT_V1_3, {
      ...BASE_INPUT,
      stateSummary: {
        ...INITIAL_NOVEL_STATE_SUMMARY,
        conceptArtifact: { artifactId, status: 'approved' as const, revisionNo: 1 },
        worldArtifact: { artifactId, status: 'approved' as const, revisionNo: 1 },
        charactersArtifact: { artifactId, status: 'rejected' as const, revisionNo: 1 },
      },
      allowedTools: ['ask_user', 'characters.generate', 'finish'],
    });
    expect(rejected.output).toMatchObject({ action: 'call_tool', tool: 'characters.generate' });
  });
});
