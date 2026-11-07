/**
 * Worldbuilding Agent 专用 MockProvider（C1-B-B1-A）。
 *
 * 默认输出一份完整、非空、确定性的世界规则候选；不联网、不读 Key、不读系统时钟，
 * 也不复制作者原文或已批准 Concept 到输出。调用方可以注入固定延迟以验证并发 / fence。
 */

import type { ModelProvider } from '../model-types.js';
import { MockProvider } from '../providers/mock.js';
import type { NovelWorldOutput } from './world-agent.js';

/** Worldbuilding Mock 的默认输出。 */
export const NOVEL_WORLD_MOCK_OUTPUT = {
  overview: '雾潮每隔十九年漫过归墟海岸，盐雾会抹去人对名字的记忆；守灯人靠灯火维系港口秩序。',
  coreRules: [
    '灯火必须由守灯人亲手点燃，无法被法术或外力代燃。',
    '被盐雾抹去的名字不能重新书写，只能用旧物唤醒。',
    '归墟的航道只在退潮的短窗内可通航。',
    '任何承诺一旦说出口，就会在海雾中留下可被追索的回声。',
  ],
  locations: ['归墟港', '长夜灯塔', '盐雾旧城', '退潮石阶'],
  factions: ['守灯人议会', '归墟商盟', '雾潮拾荒者'],
  history:
    '十九年前的雾潮吞没了旧港，守灯人议会以一封未公开的航海日志换来商盟的沉默，旧案至今无人敢翻。',
  constraints: [
    '主线冲突必须与记忆、灯火或承诺的代价直接相关。',
    '每一次突破规则都要付出可见的、不可逆的代价。',
    '势力之间不能靠一句台词结盟或翻脸，必须有交换与抵押。',
    '关键地点的通行受潮汐与灯火状态限制。',
  ],
  openQuestions: ['守灯人议会当年隐瞒的是哪一段航路？', '盐雾抹去的名字是否还能被完全找回？'],
} as const satisfies NovelWorldOutput;

export interface NovelWorldMockOptions {
  /** 固定延迟（毫秒），默认 0。 */
  readonly latencyMs?: number;
}

/** 创建 Worldbuilding Agent 专用 Mock Provider。 */
export function createNovelWorldMockProvider(options: NovelWorldMockOptions = {}): ModelProvider {
  return new MockProvider({
    json: NOVEL_WORLD_MOCK_OUTPUT,
    latencyMs: options.latencyMs ?? 0,
  });
}
