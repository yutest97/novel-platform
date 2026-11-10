import { describe, expect, it } from 'vitest';

import { AgentOutputInvalidError, AgentRunner } from '../src/agent.js';
import { validateJson } from '../src/json-schema.js';
import {
  NOVEL_COORDINATOR_AGENT_V1_1,
  NOVEL_COORDINATOR_AGENT_V1_2,
  NOVEL_COORDINATOR_INPUT_SCHEMA,
  NOVEL_COORDINATOR_OUTPUT_SCHEMA,
  NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_1,
  NOVEL_COORDINATOR_V1_1_TOOL_NAMES,
  validateNovelCoordinatorAction,
  validateNovelCoordinatorActionV1_1,
  type NovelCoordinatorAction,
  type NovelCoordinatorActionV1_1,
  type NovelCoordinatorInput,
} from '../src/novel/coordinator-agent.js';
import type { ModelProvider } from '../src/model-types.js';
import { createNovelCoordinatorMockProvider } from '../src/novel/coordinator-mock-provider.js';
import { NOVEL_CONCEPT_AGENT, validateNovelConceptOutput } from '../src/novel/concept-agent.js';
import { createNovelMockProvider } from '../src/novel/novel-mock-provider.js';
import { NOVEL_TOOL_WORKFLOWS, getNovelToolWorkflow } from '../src/novel/tool-workflows.js';
import { INITIAL_NOVEL_STATE_SUMMARY } from '../src/novel/types.js';

const BASE_INPUT: NovelCoordinatorInput = {
  requestText: '写一个东方玄幻故事',
  latestAnswer: null,
  stateSummary: INITIAL_NOVEL_STATE_SUMMARY,
  allowedTools: ['ask_user', 'finish'],
  remainingSteps: 20,
};

const ASK_ACTION: NovelCoordinatorAction = {
  action: 'ask_user',
  objective: '确定题材',
  input: {
    question: '你想写哪一种题材的小说？',
    options: ['东方玄幻', '都市异能'],
    finishReason: null,
  },
  decisionSummary: '先确认题材。',
};

const FINISH_ACTION: NovelCoordinatorAction = {
  action: 'finish',
  objective: '结束问答',
  input: {
    question: null,
    options: [],
    finishReason: '关键设定已确认',
  },
  decisionSummary: '作者确认可以结束。',
};

const ASK_ACTION_V1_1: NovelCoordinatorActionV1_1 = {
  action: 'ask_user',
  objective: '确定题材',
  tool: 'ask_user',
  input: {
    question: '你想写哪一种题材的小说？',
    options: ['东方玄幻', '都市异能'],
    finishReason: null,
    focus: null,
    artifactId: null,
    revisionNo: null,
  },
  decisionSummary: '先确认题材。',
};

const FINISH_ACTION_V1_1: NovelCoordinatorActionV1_1 = {
  action: 'finish',
  objective: '结束问答',
  tool: 'finish',
  input: {
    question: null,
    options: [],
    finishReason: '关键设定已确认',
    focus: null,
    artifactId: null,
    revisionNo: null,
  },
  decisionSummary: '作者确认可以结束。',
};

const COMMIT_BASE = {
  runId: '11111111-1111-1111-1111-111111111111',
  authorId: 'author-1',
  runStateVersion: 1,
  db: {} as never,
  provider: {} as never,
  modelCallTimeoutMs: 1000,
  tx: {} as never,
  prepared: null,
} as const;

describe('Coordinator 输入 / 输出契约', () => {
  it('输入 Schema 接受协议字段并拒绝未知字段', () => {
    expect(validateJson(NOVEL_COORDINATOR_INPUT_SCHEMA, BASE_INPUT)).toEqual([]);
    const withExtra = { ...BASE_INPUT, provider: 'openai' };
    expect(validateJson(NOVEL_COORDINATOR_INPUT_SCHEMA, withExtra).length).toBeGreaterThan(0);
  });

  it('输出 Schema 接受 ask；finishReason 的交叉约束由语义校验负责', () => {
    expect(validateJson(NOVEL_COORDINATOR_OUTPUT_SCHEMA, ASK_ACTION)).toEqual([]);
    const bad = {
      ...ASK_ACTION,
      input: { ...ASK_ACTION.input, finishReason: '结束' },
    };
    // Schema 允许 string | null（两种 action 共用一份结构），语义层必须拒绝。
    expect(validateJson(NOVEL_COORDINATOR_OUTPUT_SCHEMA, bad)).toEqual([]);
    expect(validateNovelCoordinatorAction(bad).ok).toBe(false);
  });

  it('输出 Schema 接受 finish；question 的交叉约束由语义校验负责', () => {
    expect(validateJson(NOVEL_COORDINATOR_OUTPUT_SCHEMA, FINISH_ACTION)).toEqual([]);
    const bad = {
      ...FINISH_ACTION,
      input: { ...FINISH_ACTION.input, question: '还有什么补充？' },
    };
    expect(validateJson(NOVEL_COORDINATOR_OUTPUT_SCHEMA, bad)).toEqual([]);
    expect(validateNovelCoordinatorAction(bad).ok).toBe(false);
  });

  it('输出 Schema 只允许 ask_user / finish', () => {
    const bad = { ...ASK_ACTION, action: 'generate_world' } as unknown;
    expect(validateJson(NOVEL_COORDINATOR_OUTPUT_SCHEMA, bad).length).toBeGreaterThan(0);
  });

  it('语义校验：ask 必须有非空问题；options 为 0..6，空数组合法', () => {
    expect(validateNovelCoordinatorAction(ASK_ACTION).ok).toBe(true);

    const emptyQuestion = {
      ...ASK_ACTION,
      input: { ...ASK_ACTION.input, question: '   ' },
    };
    expect(validateNovelCoordinatorAction(emptyQuestion).ok).toBe(false);

    // 0 个选项表示开放式回答，合法。
    const emptyOptions = {
      ...ASK_ACTION,
      input: { ...ASK_ACTION.input, options: [] },
    };
    expect(validateNovelCoordinatorAction(emptyOptions).ok).toBe(true);

    // 1..6 个均合法。
    for (let count = 1; count <= 6; count += 1) {
      const options = Array.from({ length: count }, (_, index) => `选项${index + 1}`);
      const action = { ...ASK_ACTION, input: { ...ASK_ACTION.input, options } };
      expect(validateNovelCoordinatorAction(action).ok).toBe(true);
    }

    // 7 个拒绝。
    const sevenOptions = Array.from({ length: 7 }, (_, index) => `选项${index + 1}`);
    expect(
      validateNovelCoordinatorAction({
        ...ASK_ACTION,
        input: { ...ASK_ACTION.input, options: sevenOptions },
      }).ok,
    ).toBe(false);

    const duplicateOptions = {
      ...ASK_ACTION,
      input: { ...ASK_ACTION.input, options: ['玄幻', '玄幻'] },
    };
    expect(validateNovelCoordinatorAction(duplicateOptions).ok).toBe(false);

    const blankOptions = {
      ...ASK_ACTION,
      input: { ...ASK_ACTION.input, options: ['  '] },
    };
    expect(validateNovelCoordinatorAction(blankOptions).ok).toBe(false);
  });

  it('语义校验：finish 不得带问题或选项', () => {
    expect(validateNovelCoordinatorAction(FINISH_ACTION).ok).toBe(true);
    const withOptions = {
      ...FINISH_ACTION,
      input: { ...FINISH_ACTION.input, options: ['继续'] },
    };
    expect(validateNovelCoordinatorAction(withOptions).ok).toBe(false);
    const withQuestion = {
      ...FINISH_ACTION,
      input: { ...FINISH_ACTION.input, question: '再补一点？' },
    };
    expect(validateNovelCoordinatorAction(withQuestion).ok).toBe(false);
  });

  it('语义校验：问题文本拒绝 SQL / Prisma / 文件路径 / shell / HTML', () => {
    const samples = [
      '请执行 SELECT * FROM novel_runs',
      '调用 prisma.novelRun.findMany 看看',
      '读取 E:\\小说开发\\packages\\db\\schema.prisma',
      '运行 rm -rf / 清理一下',
      '把 <script>alert(1)</script> 放进正文',
    ];
    for (const question of samples) {
      const action = {
        ...ASK_ACTION,
        input: { ...ASK_ACTION.input, question },
      };
      expect(validateNovelCoordinatorAction(action).ok).toBe(false);
    }
  });
});

describe('Coordinator 1.1 输出 Schema 冻结', () => {
  const CONCEPT_CALL_V1_1: NovelCoordinatorActionV1_1 = {
    action: 'call_tool',
    objective: '生成故事概念候选',
    tool: 'concept.generate',
    input: {
      question: null,
      options: [],
      finishReason: null,
      focus: '东方玄幻',
      artifactId: null,
      revisionNo: null,
    },
    decisionSummary: '先生成概念候选。',
  };

  const WORLD_CALL: NovelCoordinatorActionV1_1 = {
    ...CONCEPT_CALL_V1_1,
    tool: 'world.generate',
    decisionSummary: 'world 不属于 1.1。',
  };

  function fixedOutputProvider(json: unknown): ModelProvider {
    return {
      name: 'fixed-test',
      defaultModel: 'mock-model',
      generateJson: async () => ({
        json,
        provider: 'fixed-test',
        model: 'mock-model',
        usage: { promptTokens: 1, completionTokens: 1 },
        latencyMs: 1,
      }),
      generateText: async () => {
        throw new Error('not used');
      },
    };
  }

  it('1.1 输出 Schema 的 tool 枚举冻结为旧工具集合，不含 world.generate', () => {
    const tool = NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_1.properties?.tool;
    expect(tool?.enum).toEqual([...NOVEL_COORDINATOR_V1_1_TOOL_NAMES]);
    expect(tool?.enum).not.toContain('world.generate');
  });

  it('AgentRunner + 1.1 拒绝 Schema 层的 world.generate', async () => {
    const runner = new AgentRunner(fixedOutputProvider(WORLD_CALL));
    await expect(runner.run(NOVEL_COORDINATOR_AGENT_V1_1, BASE_INPUT)).rejects.toBeInstanceOf(
      AgentOutputInvalidError,
    );
  });

  it('AgentRunner + 1.1 仍接受合法的 concept.generate', async () => {
    const runner = new AgentRunner(fixedOutputProvider(CONCEPT_CALL_V1_1));
    const result = await runner.run<NovelCoordinatorActionV1_1>(
      NOVEL_COORDINATOR_AGENT_V1_1,
      BASE_INPUT,
    );
    expect(result.output.tool).toBe('concept.generate');
  });

  it('AgentRunner + 1.2 继续接受 world.generate', async () => {
    const runner = new AgentRunner(fixedOutputProvider(WORLD_CALL));
    const result = await runner.run<NovelCoordinatorActionV1_1>(NOVEL_COORDINATOR_AGENT_V1_2, {
      ...BASE_INPUT,
      allowedTools: ['ask_user', 'world.generate', 'finish'],
    });
    expect(result.output.tool).toBe('world.generate');
  });
});

describe('工具工作流注册表', () => {
  it('注册 C1-B-A2 / C1-B-B1-B1 / C1-B-B2-B / C1-B-B3-B / C1-B-C-D 的十个工具，且都从 running 进入', () => {
    expect(Object.keys(NOVEL_TOOL_WORKFLOWS).sort()).toEqual([
      'artifact.request_approval',
      'ask_user',
      'characters.generate',
      'concept.generate',
      'finish',
      'outline.chapter.generate',
      'outline.master.generate',
      'outline.volume.generate',
      'plot.generate',
      'world.generate',
    ]);
    for (const workflow of Object.values(NOVEL_TOOL_WORKFLOWS)) {
      expect(workflow.allowedFromStatus).toEqual(['running']);
      expect(workflow.maxAttempts).toBe(1);
      expect(workflow.timeoutMs).toBeGreaterThan(0);
    }
    expect(NOVEL_TOOL_WORKFLOWS.ask_user.sideEffect).toBe('read_only');
    expect(NOVEL_TOOL_WORKFLOWS['artifact.request_approval'].sideEffect).toBe('read_only');
    expect(NOVEL_TOOL_WORKFLOWS['concept.generate'].sideEffect).toBe('create_candidate');
    expect(NOVEL_TOOL_WORKFLOWS['world.generate'].sideEffect).toBe('create_candidate');
    expect(NOVEL_TOOL_WORKFLOWS['characters.generate'].sideEffect).toBe('create_candidate');
    expect(NOVEL_TOOL_WORKFLOWS['plot.generate'].sideEffect).toBe('create_candidate');
    expect(NOVEL_TOOL_WORKFLOWS['outline.master.generate'].sideEffect).toBe('create_candidate');
    expect(NOVEL_TOOL_WORKFLOWS['outline.volume.generate'].sideEffect).toBe('create_candidate');
    expect(NOVEL_TOOL_WORKFLOWS['outline.chapter.generate'].sideEffect).toBe('create_candidate');
    expect(NOVEL_TOOL_WORKFLOWS.ask_user.successTransition).toBe('waiting_user');
    expect(NOVEL_TOOL_WORKFLOWS.finish.successTransition).toBe('completed');
    expect(NOVEL_TOOL_WORKFLOWS['concept.generate'].successTransition).toBe('queued');
    expect(NOVEL_TOOL_WORKFLOWS['world.generate'].successTransition).toBe('queued');
    expect(NOVEL_TOOL_WORKFLOWS['characters.generate'].successTransition).toBe('queued');
    expect(NOVEL_TOOL_WORKFLOWS['plot.generate'].successTransition).toBe('queued');
    expect(NOVEL_TOOL_WORKFLOWS['outline.master.generate'].successTransition).toBe('queued');
    expect(NOVEL_TOOL_WORKFLOWS['outline.volume.generate'].successTransition).toBe('queued');
    expect(NOVEL_TOOL_WORKFLOWS['outline.chapter.generate'].successTransition).toBe('queued');
    expect(NOVEL_TOOL_WORKFLOWS['artifact.request_approval'].successTransition).toBe(
      'waiting_approval',
    );
  });

  it('未知工具返回 null，不抛错', () => {
    expect(getNovelToolWorkflow('generate_world')).toBeNull();
    expect(getNovelToolWorkflow('ask_user')).toBe(NOVEL_TOOL_WORKFLOWS.ask_user);
  });

  it('ask_user 提交结果只产出问题与收敛事实，不写创作资料', async () => {
    const result = await NOVEL_TOOL_WORKFLOWS.ask_user.commit({
      ...COMMIT_BASE,
      action: ASK_ACTION_V1_1,
      summary: { ...INITIAL_NOVEL_STATE_SUMMARY, latestAnswer: '我想写玄幻' },
      stepNo: 1,
      signature: 'sig-1',
      repeatCount: 0,
    });
    expect(result.status).toBe('waiting_user');
    expect(result.outputSummary).toEqual({
      kind: 'question',
      question: ASK_ACTION_V1_1.input.question,
      options: ASK_ACTION_V1_1.input.options,
    });
    expect(result.stateSummary.knownFacts).toEqual(['我想写玄幻']);
    expect(result.stateSummary.openQuestions).toEqual([ASK_ACTION_V1_1.input.question]);
    expect(result.stateSummary.latestAnswer).toBeNull();
    expect(result.stateSummary.lastStepNo).toBe(1);
  });

  it('finish 提交结果为 completed，且不保留待答问题', async () => {
    const result = await NOVEL_TOOL_WORKFLOWS.finish.commit({
      ...COMMIT_BASE,
      action: FINISH_ACTION_V1_1,
      summary: { ...INITIAL_NOVEL_STATE_SUMMARY, openQuestions: ['旧问题'] },
      stepNo: 2,
      signature: 'sig-2',
      repeatCount: 0,
    });
    expect(result.status).toBe('completed');
    expect(result.stateSummary.openQuestions).toEqual([]);
    expect(result.outputSummary).toEqual({
      kind: 'finish',
      finishReason: FINISH_ACTION_V1_1.input.finishReason,
    });
  });
});

describe('Coordinator Mock Provider（无网络、确定性）', () => {
  const runner = new AgentRunner(createNovelCoordinatorMockProvider());

  it('第一轮返回一个带选项的问题', async () => {
    const result = await runner.run<Record<string, unknown>>(
      NOVEL_COORDINATOR_AGENT_V1_1,
      BASE_INPUT,
    );
    expect(result.output['action']).toBe('ask_user');
    expect(result.output['tool']).toBe('ask_user');
    const input = result.output['input'] as Record<string, unknown>;
    expect(typeof input['question']).toBe('string');
    expect((input['options'] as readonly string[]).length).toBeGreaterThan(0);
    expect(input['finishReason']).toBeNull();
  });

  it('已有回答时继续追问不同问题', async () => {
    const first = await runner.run<Record<string, unknown>>(NOVEL_COORDINATOR_AGENT_V1_1, {
      ...BASE_INPUT,
      stateSummary: { ...INITIAL_NOVEL_STATE_SUMMARY, knownFacts: ['东方玄幻'] },
    });
    const second = await runner.run<Record<string, unknown>>(NOVEL_COORDINATOR_AGENT_V1_1, {
      ...BASE_INPUT,
      latestAnswer: '少年被灭门后复仇',
      stateSummary: { ...INITIAL_NOVEL_STATE_SUMMARY, knownFacts: ['东方玄幻'] },
    });
    const firstQuestion = (first.output['input'] as Record<string, unknown>)['question'];
    const secondQuestion = (second.output['input'] as Record<string, unknown>)['question'];
    expect(firstQuestion).not.toBe(secondQuestion);
  });

  it('明确结束口令返回 finish，且 question 为 null', async () => {
    const result = await runner.run<Record<string, unknown>>(NOVEL_COORDINATOR_AGENT_V1_1, {
      ...BASE_INPUT,
      latestAnswer: '先到这里',
    });
    expect(result.output['action']).toBe('finish');
    expect(result.output['tool']).toBe('finish');
    const input = result.output['input'] as Record<string, unknown>;
    expect(input['question']).toBeNull();
    expect(typeof input['finishReason']).toBe('string');
  });

  it('Mock 输出本身通过严格 Schema 与语义校验', async () => {
    for (const latestAnswer of [null, '东方玄幻', '先到这里']) {
      const result = await runner.run<Record<string, unknown>>(NOVEL_COORDINATOR_AGENT_V1_1, {
        ...BASE_INPUT,
        latestAnswer,
      });
      expect(validateNovelCoordinatorActionV1_1(result.output).ok).toBe(true);
    }
  });

  it('作者原文含 SQL / HTML / 路径 / shell 时，Mock finish 仍安全且不回显原文', async () => {
    const maliciousRequest =
      'SELECT * FROM novel_runs; <script>alert(1)</script> E:\\小说开发\\secret.txt $(rm -rf /)';
    const maliciousFacts = [
      'DROP TABLE novel_runs',
      '<img src=x onerror=alert(1)>',
      'C:\\Windows\\System32',
      '`whoami`',
    ];
    const result = await runner.run<Record<string, unknown>>(NOVEL_COORDINATOR_AGENT_V1_1, {
      ...BASE_INPUT,
      requestText: maliciousRequest,
      latestAnswer: '结束',
      stateSummary: { ...INITIAL_NOVEL_STATE_SUMMARY, knownFacts: maliciousFacts },
    });
    const semantic = validateNovelCoordinatorActionV1_1(result.output);
    expect(semantic.ok).toBe(true);
    expect(result.output['action']).toBe('finish');
    const summary = (result.output as { decisionSummary: string }).decisionSummary;
    expect(summary).not.toContain('SELECT');
    expect(summary).not.toContain('script');
    expect(summary).not.toContain('小说开发');
    expect(summary).not.toContain('whoami');
  });

  it('concept 模式按数据库状态选择 generate / approval / finish', async () => {
    const conceptRunner = new AgentRunner(createNovelCoordinatorMockProvider({ mode: 'concept' }));
    const artifactId = '11111111-1111-1111-1111-111111111111';
    const base = {
      ...BASE_INPUT,
      allowedTools: [
        'ask_user',
        'concept.generate',
        'artifact.request_approval',
        'finish',
      ] as const,
    };

    const generated = await conceptRunner.run<Record<string, unknown>>(
      NOVEL_COORDINATOR_AGENT_V1_1,
      base,
    );
    expect(generated.output['action']).toBe('call_tool');
    expect(generated.output['tool']).toBe('concept.generate');

    const draft = await conceptRunner.run<Record<string, unknown>>(NOVEL_COORDINATOR_AGENT_V1_1, {
      ...base,
      allowedTools: ['ask_user', 'artifact.request_approval', 'finish'],
      stateSummary: {
        ...INITIAL_NOVEL_STATE_SUMMARY,
        conceptArtifact: { artifactId, status: 'draft', revisionNo: 1 },
      },
    });
    expect(draft.output['action']).toBe('request_approval');
    expect(draft.output['tool']).toBe('artifact.request_approval');
    expect((draft.output['input'] as Record<string, unknown>)['artifactId']).toBe(artifactId);
    expect((draft.output['input'] as Record<string, unknown>)['revisionNo']).toBe(1);

    const approved = await conceptRunner.run<Record<string, unknown>>(
      NOVEL_COORDINATOR_AGENT_V1_1,
      {
        ...base,
        allowedTools: ['ask_user', 'finish'],
        stateSummary: {
          ...INITIAL_NOVEL_STATE_SUMMARY,
          conceptArtifact: { artifactId, status: 'approved', revisionNo: 1 },
        },
      },
    );
    expect(approved.output['action']).toBe('finish');
    expect(approved.output['tool']).toBe('finish');
  });

  it('组合 Mock Provider 按 system prompt 分派 Coordinator / Concept', async () => {
    const combined = new AgentRunner(createNovelMockProvider({ coordinatorMode: 'concept' }));
    const coordinator = await combined.run<unknown>(NOVEL_COORDINATOR_AGENT_V1_1, BASE_INPUT);
    expect(validateNovelCoordinatorActionV1_1(coordinator.output).ok).toBe(true);

    const concept = await combined.run<unknown>(NOVEL_CONCEPT_AGENT, {
      requestText: '想写一个东方玄幻长篇。',
      knownFacts: [],
      authorFocus: null,
    });
    expect(validateNovelConceptOutput(concept.output).titleSuggestions.length).toBeGreaterThan(0);
  });
});
