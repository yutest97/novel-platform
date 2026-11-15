/**
 * C1-C-G-REV-02：C1 Agent 调用计量边界。
 *
 * REV-01 把计量放在 `Provider.generateJson` 外层，Provider 一返回原始 JSON 就写
 * `success=true`；而 AgentRunner 的 JSON / Schema / 语义校验、Writer 的
 * `prepareDraftText` 业务校验都在其后，这些失败会让任务以 `AGENT_OUTPUT_INVALID`
 * 结束，日志却已经是成功。
 *
 * 现在的边界是「一次完整 Agent 调用 + 对应服务的 accepted 校验」：
 *
 * - 包装后的 Provider 只**收集**每次实际调用的安全元数据，不写日志；
 * - Composer / Writer 服务在 AgentRunner 与自身校验都通过后调用
 *   `commitSuccess()`，失败调用 `commitFailure(error)`；
 * - 因此每次实际 Provider 调用恰好写一条日志，不会 Provider 层与服务层重复写；
 * - 失败保留 Provider 已返回的 provider / model / usage / latency，否则 usage 0、
 *   latency 用本地测量；errorCode 只用稳定码；
 * - 输入校验在 Provider 之前失败时没有任何收集项，`commitFailure` 不写日志；
 * - 只写 task / stage / provider / model / usage / latency / success / errorCode，
 *   不写 prompt、正文、Key、原始异常。
 */

import type { PrismaClient } from '@novel/db';

import { sanitizeTaskError } from '../errors.js';
import {
  isModelProviderError,
  type ModelJsonInput,
  type ModelProvider,
  type ModelUsage,
} from '../model-types.js';
import { NOVEL_CHAPTER_COMPOSER_AGENT } from '../novel/chapter-composer-agent.js';
import { recordLlmCall } from '../queue.js';
import { WRITER_CHAPTER_AGENT } from './agents.js';

/** 仅用于把系统提示映射为稳定 stage；未知调用也必须留下稳定 stage。 */
const KNOWN_AGENTS = [NOVEL_CHAPTER_COMPOSER_AGENT, WRITER_CHAPTER_AGENT] as const;
const UNCLASSIFIED_STAGE = 'agent:c1.unclassified@1.0.0';

const ZERO_USAGE: ModelUsage = { promptTokens: 0, completionTokens: 0 };

function stageFor(input: ModelJsonInput): string {
  const system = input.messages.find((message) => message.role === 'system')?.content ?? '';
  for (const agent of KNOWN_AGENTS) {
    if (system.includes(agent.name)) {
      return `agent:${agent.name}@${agent.promptVersion}`;
    }
  }
  return UNCLASSIFIED_STAGE;
}

/** 一次实际 Provider 调用的安全快照（不写 prompt / 正文）。 */
interface CollectedCall {
  readonly stage: string;
  readonly accepted: boolean;
  readonly provider: string;
  readonly model: string;
  readonly usage: ModelUsage;
  readonly latencyMs: number;
  /** Provider 抛错时的稳定码；业务校验失败时使用服务错误码。 */
  readonly errorCode: string | null;
}

/**
 * Agent 调用计量器。
 *
 * `provider` 必须传给 Composer / Writer 服务；服务在 accepted 边界调用
 * `commitSuccess` / `commitFailure`，两者都只会各写一次。
 */
export interface AgentCallTelemetry {
  readonly provider: ModelProvider;
  /** AgentRunner 与服务校验都通过：每条收集到的调用写一条 success 日志。 */
  commitSuccess(): Promise<void>;
  /** 服务校验或 Provider 失败：最后一条调用写 failure，之前的调用写 success。 */
  commitFailure(error: unknown): Promise<void>;
}

type TelemetryDb = Pick<PrismaClient, 'llmCallLog'>;

export function createAgentCallTelemetry(options: {
  readonly provider: ModelProvider;
  readonly db: TelemetryDb;
  readonly taskId: string;
}): AgentCallTelemetry {
  const { provider, db, taskId } = options;
  const calls: CollectedCall[] = [];

  const wrapped: ModelProvider = {
    name: provider.name,
    defaultModel: provider.defaultModel,
    async generateJson(input) {
      const stage = stageFor(input);
      const startedAt = Date.now();
      try {
        const result = await provider.generateJson(input);
        calls.push({
          stage,
          accepted: true,
          provider: result.provider,
          model: result.model,
          usage: result.usage,
          latencyMs: result.latencyMs,
          errorCode: null,
        });
        return result;
      } catch (error) {
        const metadata = isModelProviderError(error) ? error.callMetadata : undefined;
        calls.push({
          stage,
          accepted: false,
          provider: metadata?.provider ?? provider.name,
          model: metadata?.model ?? input.model,
          usage: metadata?.usage ?? ZERO_USAGE,
          latencyMs: metadata?.latencyMs ?? Math.max(0, Date.now() - startedAt),
          errorCode: isModelProviderError(error) ? error.code : 'MODEL_PROVIDER_ERROR',
        });
        throw error;
      }
    },
    generateText: (input) => provider.generateText(input),
  };

  async function write(call: CollectedCall, ok: boolean, errorCode: string | null): Promise<void> {
    await recordLlmCall(db, {
      taskId,
      stage: call.stage,
      provider: call.provider,
      model: call.model,
      promptTokens: call.usage.promptTokens,
      completionTokens: call.usage.completionTokens,
      latencyMs: call.latencyMs,
      success: ok,
      ...(ok || errorCode === null ? {} : { errorCode }),
    });
  }

  return {
    provider: wrapped,
    async commitSuccess() {
      const pending = calls.splice(0, calls.length);
      for (const call of pending) {
        if (call.accepted) {
          await write(call, true, null);
        } else {
          await write(call, false, call.errorCode);
        }
      }
    },
    async commitFailure(error) {
      const pending = calls.splice(0, calls.length);
      if (pending.length === 0) {
        return;
      }
      const code = sanitizeTaskError(error).code;
      for (const [index, call] of pending.entries()) {
        const isLast = index === pending.length - 1;
        if (!isLast && call.accepted) {
          await write(call, true, null);
        } else {
          await write(call, false, call.errorCode ?? code);
        }
      }
    },
  };
}
