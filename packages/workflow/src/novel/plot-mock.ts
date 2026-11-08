/**
 * Plot Agent 专用 MockProvider（C1-B-B3-A）。
 *
 * 默认输出一份完整、非空、确定性的主线 / 支线 / 伏笔候选；
 * - 不联网、不读 Key、不读系统时钟；
 * - 不复制作者原文、knownFacts、focus 或任一 approved 前置内容；
 * - 只从输入里读取 approvedCharacters 的 characterKey（引用白名单），
 *   保证 `characterKeys` 全部指向真实已批准人物；
 * - 调用方可以注入固定延迟以验证并发 / fence。
 */

import type { ModelJsonInput, ModelProvider } from '../model-types.js';
import { MockProvider, type MockJsonValue } from '../providers/mock.js';
import type { NovelPlotOutput } from './plot-agent.js';

/** 未提供 approvedCharacters 时的默认引用 key（与 characters Mock 一致）。 */
export const NOVEL_PLOT_MOCK_CHARACTER_KEYS = ['shen-yan', 'gu-heng', 'lan-xi'] as const;

const CHARACTER_KEY_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

/**
 * 构造确定性 Plot Mock 输出。
 *
 * 只使用 characterKeys 作为引用，不复制任何上游正文；
 * 当 key 列表不足 3 个时循环复用，仍保证每个条目至少 1 个合法引用。
 */
export function buildNovelPlotMockOutput(characterKeys: readonly string[]): NovelPlotOutput {
  const keys = characterKeys.length > 0 ? characterKeys : [...NOVEL_PLOT_MOCK_CHARACTER_KEYS];
  const keyAt = (index: number): string => keys[index % keys.length] as string;

  return {
    premise: '一支守着旧航路的守灯人，必须在雾潮回归前决定记忆与秩序的取舍。',
    centralConflict: '公开被抹去的旧航路真相，还是继续用沉默维持港口仅存的秩序。',
    stakes: '一旦选错，旧港的最后一条安全航路与所有相关者的名字都会一并消失。',
    turningPoints: [
      {
        ordinal: 1,
        title: '雾潮提前',
        description: '守灯人发现雾潮比记载提前了整整一个季节，旧航路开始失效。',
        characterKeys: [keyAt(0)],
        intendedChange: '故事从日常守灯转为与时间赛跑，所有人被迫提前表态。',
      },
      {
        ordinal: 2,
        title: '旧日志现身',
        description: '一份被判定销毁的航海日志重新出现，指向十九年前的失踪领航队。',
        characterKeys: [keyAt(0), keyAt(1)],
        intendedChange: '冲突从生存危机升级为真相与利益的正面碰撞。',
      },
      {
        ordinal: 3,
        title: '灯链断裂',
        description: '维系港口记忆的灯链在关键时刻断裂，守灯人必须亲手选择保存哪一段。',
        characterKeys: [keyAt(0), keyAt(2)],
        intendedChange: '主角失去中立位置，必须承担一次不可逆的取舍。',
      },
    ],
    climax: '雾潮抵达前夜，主角在灯塔顶层同时面对航路真相与同伴的性命。',
    resolution: '主角公开部分真相并保留一条可控航路，代价是永久失去一个旧名字。',
    subplots: [
      {
        title: '拾荒者的名字',
        description: '一名没有正式来历的拾荒者试图用旧物换回自己的身份记录。',
        characterKeys: [keyAt(2)],
        payoff: '她的选择为主线的真相公开提供了最后一份证据。',
      },
    ],
    foreshadowing: [
      {
        label: '从不取下的旧铜戒',
        setupHint: '商盟少东家右手始终戴着同一枚旧铜戒，从不解释来历。',
        plannedPayoff: '铜戒在结局成为指认十九年前旧案的关键物证。',
      },
    ],
    openQuestions: ['旧港被放弃的真正原因是否需要保留到最后才揭晓？'],
  };
}

function readApprovedCharacterKeys(input: ModelJsonInput): readonly string[] {
  const userMessage = [...input.messages].reverse().find((message) => message.role === 'user');
  if (userMessage === undefined) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(userMessage.content);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return [];
  }
  const approvedCharacters = (parsed as Record<string, unknown>)['approvedCharacters'];
  if (typeof approvedCharacters !== 'object' || approvedCharacters === null) {
    return [];
  }
  const characters = (approvedCharacters as Record<string, unknown>)['characters'];
  if (!Array.isArray(characters)) {
    return [];
  }
  const keys: string[] = [];
  for (const character of characters) {
    if (typeof character !== 'object' || character === null) {
      continue;
    }
    const key = (character as Record<string, unknown>)['characterKey'];
    if (typeof key !== 'string' || !CHARACTER_KEY_PATTERN.test(key)) {
      continue;
    }
    if (keys.includes(key)) {
      continue;
    }
    keys.push(key);
    if (keys.length >= NOVEL_PLOT_MOCK_CHARACTER_KEYS.length) {
      break;
    }
  }
  return keys;
}

/** 默认输出（引用 characters Mock 的 key），供直接断言 / 测试使用。 */
export const NOVEL_PLOT_MOCK_OUTPUT: NovelPlotOutput = buildNovelPlotMockOutput([
  ...NOVEL_PLOT_MOCK_CHARACTER_KEYS,
]);

export interface NovelPlotMockOptions {
  /** 固定延迟（毫秒），默认 0。 */
  readonly latencyMs?: number;
}

/** 创建 Plot Agent 专用 Mock Provider。 */
export function createNovelPlotMockProvider(options: NovelPlotMockOptions = {}): ModelProvider {
  return new MockProvider({
    json: (input) =>
      buildNovelPlotMockOutput(readApprovedCharacterKeys(input)) as unknown as MockJsonValue,
    model: 'mock-plot',
    latencyMs: options.latencyMs ?? 0,
  });
}
