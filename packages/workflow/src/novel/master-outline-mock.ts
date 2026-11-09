/**
 * Master Outline Agent 专用 MockProvider（C1-B-C-A）。
 *
 * 默认输出一份完整、非空、确定性的全书高层结构候选；
 * - 不联网、不读 Key、不读系统时钟；
 * - 不复制作者原文、focus 或任一 approved 前置内容；
 * - 只从输入里读取 approved Characters 的 characterKey（引用白名单），
 *   保证 `characterArcs.characterKey` 全部指向真实已批准人物；
 * - 调用方可以注入固定延迟以验证并发 / fence。
 */

import type { ModelJsonInput, ModelProvider } from '../model-types.js';
import { MockProvider, type MockJsonValue } from '../providers/mock.js';
import type { NovelMasterOutlineOutput } from './master-outline-agent.js';

/** 未提供 approved Characters 时的默认引用 key（与 characters Mock 一致）。 */
export const NOVEL_MASTER_OUTLINE_MOCK_CHARACTER_KEYS = ['shen-yan', 'gu-heng', 'lan-xi'] as const;

const CHARACTER_KEY_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

/** 人物弧模板：只保留文本，characterKey 由调用方按引用白名单填入。 */
const MOCK_CHARACTER_ARC_TEMPLATES: readonly Omit<
  NovelMasterOutlineOutput['characterArcs'][number],
  'characterKey'
>[] = [
  {
    startingState: '只相信灯链与规程，把沉默当作职业本能。',
    desire: '守住旧港最后一条安全航路，也守住自己不再失去任何人的可能。',
    turningPoint: '发现旧日志与失踪领航队的真相后，第一次主动违抗规程。',
    endingState: '公开部分真相，接受一个旧名字被永久抹去的代价。',
  },
  {
    startingState: '以利益与秩序为先，认为真相只是可交易的筹码。',
    desire: '保住商盟与港口的稳定，同时证明自己不是旧案的帮凶。',
    turningPoint: '铜戒物证出现，迫使其在家族利益与公开真相之间站队。',
    endingState: '放弃部分利益，成为新航路秩序的共同担保人。',
  },
  {
    startingState: '没有正式身份，靠旧物与拾荒维生。',
    desire: '找回被删去的名字与来历。',
    turningPoint: '用最后一份旧物证据换来进入灯塔的机会。',
    endingState: '名字被恢复，但选择留在旧港而非离开。',
  },
];

/**
 * 构造确定性 Master Outline Mock 输出。
 *
 * 只使用 characterKeys 作为引用，不复制任何上游正文；
 * 按白名单顺序为每个人物生成一条弧（去重、最多 3 条），
 * 不在不同人物弧之间复用同一个 key，避免输出被语义校验判为重复引用。
 */
export function buildNovelMasterOutlineMockOutput(
  characterKeys: readonly string[],
): NovelMasterOutlineOutput {
  const uniqueKeys = [...new Set(characterKeys)];
  const keys = uniqueKeys.length > 0 ? uniqueKeys : [...NOVEL_MASTER_OUTLINE_MOCK_CHARACTER_KEYS];
  const characterArcs = MOCK_CHARACTER_ARC_TEMPLATES.slice(
    0,
    Math.min(keys.length, MOCK_CHARACTER_ARC_TEMPLATES.length),
  ).map((template, index) => ({
    characterKey: keys[index] as string,
    ...template,
  }));

  return {
    title: '雾潮守灯人',
    logline: '一名守灯人必须在雾潮回归前决定：公开被抹去的旧航路，还是继续用沉默维持秩序。',
    themes: ['记忆与遗忘', '秩序与真相', '个人选择与共同代价'],
    centralQuestion: '当真相会摧毁仅存的秩序时，谁有资格决定遗忘？',
    characterArcs,
    acts: [
      {
        ordinal: 1,
        title: '雾潮提前',
        purpose: '建立守灯人的日常、旧港秩序与雾潮迫近的生存压力。',
        conflict: '旧航路失效的速度超出所有人的预期，规程与经验开始互相矛盾。',
        turningPoint: '守灯人确认雾潮提前了整整一个季节。',
        outcome: '旧港进入紧急状态，主角被迫第一次偏离规程。',
      },
      {
        ordinal: 2,
        title: '旧日志现身',
        purpose: '让旧航路真相浮出水面，并把各方利益拉进同一场冲突。',
        conflict: '日志指向十九年前的失踪领航队，商盟与守灯人给出相反解释。',
        turningPoint: '铜戒与日志互相印证，沉默的代价第一次被公开说出。',
        outcome: '主角失去中立位置，必须选择公开还是继续隐瞒。',
      },
      {
        ordinal: 3,
        title: '灯链断裂',
        purpose: '把高层冲突压缩为一次不可逆的取舍。',
        conflict: '雾潮抵达前夜，灯链断裂，只能保存一段记忆。',
        turningPoint: '主角在灯塔顶层同时面对航路真相与同伴性命。',
        outcome: '主角公开部分真相、保留一条可控航路，并付出永久失去一个名字的代价。',
      },
    ],
    ending: '旧港以不完整但可运行的航路继续存在；被抹去的名字没有全部回来，但沉默不再是唯一选项。',
    openQuestions: [
      '旧港被放弃的真正原因是否需要保留到最后才揭晓？',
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
    if (keys.length >= NOVEL_MASTER_OUTLINE_MOCK_CHARACTER_KEYS.length) {
      break;
    }
  }
  return keys;
}

/** 默认输出（引用 characters Mock 的 key），供直接断言 / 测试使用。 */
export const NOVEL_MASTER_OUTLINE_MOCK_OUTPUT: NovelMasterOutlineOutput =
  buildNovelMasterOutlineMockOutput([...NOVEL_MASTER_OUTLINE_MOCK_CHARACTER_KEYS]);

export interface NovelMasterOutlineMockOptions {
  /** 固定延迟（毫秒），默认 0。 */
  readonly latencyMs?: number;
}

/** 创建 Master Outline Agent 专用 Mock Provider。 */
export function createNovelMasterOutlineMockProvider(
  options: NovelMasterOutlineMockOptions = {},
): ModelProvider {
  return new MockProvider({
    json: (input) =>
      buildNovelMasterOutlineMockOutput(
        readApprovedCharacterKeys(input),
      ) as unknown as MockJsonValue,
    model: 'mock-master-outline',
    latencyMs: options.latencyMs ?? 0,
  });
}
