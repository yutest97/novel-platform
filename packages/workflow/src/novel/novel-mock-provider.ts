/**
 * C1-B-A2：单实例小说 Mock Provider。
 *
 * 同一个 Provider 同时承载 Coordinator 与 Concept 两个 Agent；分派依据是
 * **Agent 的 system prompt 身份标识**（请求内容），而不是调用次数或全局状态：
 * - 含 `novel.concept` → 返回严格 Schema 的 Concept 输出；
 * - 含 Coordinator 身份 → 返回 Coordinator 1.1 action。
 *
 * 两套输出都分别通过各自的严格 Schema / 语义校验；未知 Agent 直接失败，
 * 不会静默回落到某个默认输出。
 */

import type { ModelJsonInput, ModelJsonResult, ModelProvider } from '../model-types.js';
import { ModelProviderError } from '../model-types.js';
import { createNovelConceptMockProvider } from './concept-mock.js';
import { createNovelCoordinatorMockProvider } from './coordinator-mock-provider.js';

function agentKindOf(input: ModelJsonInput): 'coordinator' | 'concept' | null {
  const system = input.messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n');
  if (system.includes('你是 novel.concept')) {
    return 'concept';
  }
  if (system.includes('唯一语义调度中心')) {
    return 'coordinator';
  }
  return null;
}

export interface NovelMockProviderOptions {
  /** 传给 Coordinator Mock 的行为；默认 questions 保持 C1-A 问答流程。 */
  readonly coordinatorMode?: 'questions' | 'concept';
  readonly latencyMs?: number;
}

/** 创建 Coordinator + Concept 的组合 Mock Provider。 */
export function createNovelMockProvider(options: NovelMockProviderOptions = {}): ModelProvider {
  const coordinator = createNovelCoordinatorMockProvider(
    options.latencyMs === undefined
      ? { mode: options.coordinatorMode ?? 'questions' }
      : { mode: options.coordinatorMode ?? 'questions', latencyMs: options.latencyMs },
  );
  const concept = createNovelConceptMockProvider();

  return {
    name: 'mock',
    defaultModel: 'mock-novel',
    async generateJson(input: ModelJsonInput): Promise<ModelJsonResult> {
      const kind = agentKindOf(input);
      if (kind === 'coordinator') {
        return coordinator.generateJson(input);
      }
      if (kind === 'concept') {
        return concept.generateJson(input);
      }
      throw new ModelProviderError('MODEL_INVALID_RESPONSE', 'Mock Provider 无法识别 Agent 请求');
    },
    generateText(): Promise<never> {
      return Promise.reject(
        new ModelProviderError('MODEL_INVALID_RESPONSE', 'Mock Provider 不支持文本输出'),
      );
    },
  };
}
