/**
 * Volume Outline Agent 专用 MockProvider（C1-B-C-B）。
 *
 * 默认输出一份完整、非空、确定性的分卷级高层结构候选；
 * - 不联网、不读 Key、不读系统时钟；
 * - 不复制作者原文、focus 或任一 approved 前置内容；
 * - 只从输入里读取 approved Characters 的 characterKey（引用白名单），
 *   保证 `volumes.characterKeys` 全部指向真实已批准人物；
 * - 只输出分卷级结构，不输出章节、场景或逐章计划；
 * - 调用方可以注入固定延迟以验证并发 / fence。
 */

import type { ModelJsonInput, ModelProvider } from '../model-types.js';
import { MockProvider, type MockJsonValue } from '../providers/mock.js';
import type { NovelVolumeOutlineOutput } from './volume-outline-agent.js';

/** 未提供 approved Characters 时的默认引用 key（与 characters Mock 一致）。 */
export const NOVEL_VOLUME_OUTLINE_MOCK_CHARACTER_KEYS = ['shen-yan', 'gu-heng', 'lan-xi'] as const;

const CHARACTER_KEY_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

/** 分卷模板：只保留文本，characterKeys 由调用方按引用白名单填入。 */
const MOCK_VOLUME_TEMPLATES: readonly Omit<
  NovelVolumeOutlineOutput['volumes'][number],
  'ordinal' | 'characterKeys'
>[] = [
  {
    title: '雾潮初起',
    purpose: '建立旧港秩序与守灯人的日常，并让雾潮提前成为现实压力。',
    coreConflict: '旧航路失效的速度超出预期，规程与经验开始互相矛盾。',
    escalation: '雾潮逐日逼近，旧港各方对航路失效的解释冲突不断升级。',
    climax: '守灯人确认雾潮提前了整整一个季节。',
    outcome: '旧港进入紧急状态，主角第一次主动偏离规程。',
  },
  {
    title: '旧日志',
    purpose: '让旧航路真相浮出水面，并把各方利益拉进同一场冲突。',
    coreConflict: '日志指向十九年前的失踪领航队，商盟与守灯人给出相反解释。',
    escalation: '铜戒与日志互相印证，沉默的代价第一次被公开说出。',
    climax: '主角失去中立位置，必须在公开与隐瞒之间做出选择。',
    outcome: '旧港内部出现分裂，主角开始主动调查旧案。',
  },
  {
    title: '灯链断夜',
    purpose: '把高层冲突压缩为一次不可逆的取舍。',
    coreConflict: '雾潮抵达前夜，灯链断裂，只能保存一段记忆。',
    escalation: '各方在同一夜被迫表态，旧盟约彻底失效。',
    climax: '主角在灯塔顶层同时面对航路真相与同伴性命。',
    outcome: '主角公开部分真相、保留一条可控航路，并付出失去一个名字的代价。',
  },
];

/**
 * 构造确定性 Volume Outline Mock 输出。
 *
 * 只使用 characterKeys 作为引用，不复制任何上游正文；
 * 每一卷至少引用一个 approved Characters 的真实 key。
 */
export function buildNovelVolumeOutlineMockOutput(
  characterKeys: readonly string[],
): NovelVolumeOutlineOutput {
  const uniqueKeys = [...new Set(characterKeys)];
  const keys = uniqueKeys.length > 0 ? uniqueKeys : [...NOVEL_VOLUME_OUTLINE_MOCK_CHARACTER_KEYS];

  const volumes = MOCK_VOLUME_TEMPLATES.map((template, index) => ({
    ordinal: index + 1,
    ...template,
    characterKeys: [keys[Math.min(index, keys.length - 1)] as string],
  }));

  return {
    overview:
      '全书分三卷推进：从秩序守成到真相逼近，最后在不可逆的取舍中完成升级。每卷都抬高一次代价，并把主角推向更公开的立场。',
    volumes,
    openQuestions: [
      '旧港被放弃的真正原因是否需要保留到最后一卷才揭晓？',
      '第二个名字的恢复是否应留到续作处理？',
    ],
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
  const sourceRevisions = (parsed as Record<string, unknown>)['sourceRevisions'];
  if (typeof sourceRevisions !== 'object' || sourceRevisions === null) {
    return [];
  }
  const characters = (sourceRevisions as Record<string, unknown>)['characters'];
  if (typeof characters !== 'object' || characters === null) {
    return [];
  }
  const content = (characters as Record<string, unknown>)['content'];
  if (typeof content !== 'object' || content === null) {
    return [];
  }
  const list = (content as Record<string, unknown>)['characters'];
  if (!Array.isArray(list)) {
    return [];
  }
  const keys: string[] = [];
  for (const character of list) {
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
    if (keys.length >= MOCK_VOLUME_TEMPLATES.length) {
      break;
    }
  }
  return keys;
}

/** 默认输出（引用 characters Mock 的 key），供直接断言 / 测试使用。 */
export const NOVEL_VOLUME_OUTLINE_MOCK_OUTPUT: NovelVolumeOutlineOutput =
  buildNovelVolumeOutlineMockOutput([...NOVEL_VOLUME_OUTLINE_MOCK_CHARACTER_KEYS]);

export interface NovelVolumeOutlineMockOptions {
  /** 固定延迟（毫秒），默认 0。 */
  readonly latencyMs?: number;
}

/** 创建 Volume Outline Agent 专用 Mock Provider。 */
export function createNovelVolumeOutlineMockProvider(
  options: NovelVolumeOutlineMockOptions = {},
): ModelProvider {
  return new MockProvider({
    json: (input) =>
      buildNovelVolumeOutlineMockOutput(
        readApprovedCharacterKeys(input),
      ) as unknown as MockJsonValue,
    model: 'mock-volume-outline',
    latencyMs: options.latencyMs ?? 0,
  });
}
