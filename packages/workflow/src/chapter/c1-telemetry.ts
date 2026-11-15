/**
 * C1-C-G-REV-01：C1 服务模型调用的 `llm_call_logs` 计量包装。
 *
 * 背景：`persistComposedChapterContract` / `persistNovelChapterCandidate` 直接
 * 调用 AgentRunner，不经过 chapter workflow 的 `callAgent`，因此必须由 Worker
 * 在把 Provider 交给服务前套一层透明包装：
 *
 * - 每次**实际发生**的 `generateJson` 调用写一条日志（成功 / 失败都记）；
 * - 失败保留 Provider 已返回的 `callMetadata`（usage / latency），否则记 0；
 * - 只写 task / stage / provider / model / usage / latency / success / errorCode，
 *   不写 prompt、正文、原始异常；
 * - 不改变调用语义、不复制 Composer / Writer 校验流程；
 * - 跳过 Provider 的幂等路径不会产生日志（包装只在真正调用时触发）。
 */

import type { PrismaClient } from '@novel/db';

import { isModelProviderError, type ModelJsonInput, type ModelProvider } from '../model-types.js';
import { NOVEL_CHAPTER_COMPOSER_AGENT } from '../novel/chapter-composer-agent.js';
import { recordLlmCall } from '../queue.js';
import { WRITER_CHAPTER_AGENT } from './agents.js';

/** 仅用于把系统提示映射为稳定 stage；未知调用也必须留下稳定 stage。 */
const KNOWN_AGENTS = [NOVEL_CHAPTER_COMPOSER_AGENT, WRITER_CHAPTER_AGENT] as const;
const UNCLASSIFIED_STAGE = 'agent:c1.unclassified@1.0.0';

function stageFor(input: ModelJsonInput): string {
  const system = input.messages.find((message) => message.role === 'system')?.content ?? '';
  for (const agent of KNOWN_AGENTS) {
    if (system.includes(agent.name)) {
      return `agent:${agent.name}@${agent.promptVersion}`;
    }
  }
  return UNCLASSIFIED_STAGE;
}

/** 包装 Provider：每次实际调用写一条安全计量日志，然后原样返回 / 抛错。 */
export function withLlmCallTelemetry(
  provider: ModelProvider,
  options: {
    readonly db: Pick<PrismaClient, 'llmCallLog'>;
    readonly taskId: string;
  },
): ModelProvider {
  return {
    name: provider.name,
    defaultModel: provider.defaultModel,
    async generateJson(input) {
      const stage = stageFor(input);
      const startedAt = Date.now();
      try {
        const result = await provider.generateJson(input);
        await recordLlmCall(options.db, {
          taskId: options.taskId,
          stage,
          provider: result.provider,
          model: result.model,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          latencyMs: result.latencyMs,
          success: true,
        });
        return result;
      } catch (error) {
        const metadata = isModelProviderError(error) ? error.callMetadata : undefined;
        await recordLlmCall(options.db, {
          taskId: options.taskId,
          stage,
          provider: metadata?.provider ?? provider.name,
          model: metadata?.model ?? input.model,
          promptTokens: metadata?.usage.promptTokens ?? 0,
          completionTokens: metadata?.usage.completionTokens ?? 0,
          latencyMs: metadata?.latencyMs ?? Math.max(0, Date.now() - startedAt),
          success: false,
          errorCode: isModelProviderError(error) ? error.code : 'MODEL_PROVIDER_ERROR',
        });
        throw error;
      }
    },
    generateText: (input) => provider.generateText(input),
  };
}
