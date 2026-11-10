/**
 * Chapter Outline Agent 专用 MockProvider（C1-B-C-C）。
 *
 * 默认输出一份完整、非空、确定性的章节级结构候选；
 * - 不联网、不读 Key、不读系统时钟；
 * - 不复制作者原文、focus 或任一 approved 前置内容；
 * - 严格跟随输入里 approved Volume Outline 的卷数 / ordinal，每卷固定 3 章；
 * - chapterNo 全书连续，scene ordinal 连续，chapter title 全书唯一；
 * - 只从输入里读取 approved Characters 的 characterKey（引用白名单），
 *   保证 `chapters.characterKeys` 全部指向真实已批准人物；
 * - 只输出章节级结构，不输出正文、对白稿或 Story Bible；
 * - 调用方可以注入固定延迟以验证并发 / fence。
 */

import type { ModelJsonInput, ModelProvider } from '../model-types.js';
import { MockProvider, type MockJsonValue } from '../providers/mock.js';
import type { NovelChapterOutlineOutput } from './chapter-outline-agent.js';

/** 未提供 approved Characters 时的默认引用 key（与 characters Mock 一致）。 */
export const NOVEL_CHAPTER_OUTLINE_MOCK_CHARACTER_KEYS = ['shen-yan', 'gu-heng', 'lan-xi'] as const;

/** 未提供 approved Volume Outline 时的默认分卷 ordinal。 */
export const NOVEL_CHAPTER_OUTLINE_MOCK_VOLUME_ORDINALS = [1, 2, 3] as const;

const CHARACTER_KEY_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

type ChapterTemplate = Omit<
  NovelChapterOutlineOutput['volumes'][number]['chapters'][number],
  'chapterNo' | 'title' | 'characterKeys'
> & { readonly title: string };

/** 每卷固定 3 章的章节模板；标题由调用方拼接全书 chapterNo 保证唯一。 */
const MOCK_CHAPTER_TEMPLATES: readonly ChapterTemplate[] = [
  {
    title: '雾灯下的约定',
    goal: '在旧港日常中确立主角与守灯人的临时同盟。',
    coreConflict: '规程要求立即上报雾潮异常，经验却要求先完成一次夜间观测。',
    scenes: [
      {
        ordinal: 1,
        goal: '在例行巡灯中确认雾潮异常',
        conflict: '上报时限与观测窗口互相冲突',
        outcome: '主角留下一条未上报的观测记录',
      },
      {
        ordinal: 2,
        goal: '与守灯人交换情报',
        conflict: '同盟意味着共同承担失职风险',
        outcome: '双方约定在灯链断夜前互相通报',
      },
    ],
    outcome: '主角第一次主动偏离规程，并保住同盟。',
    foreshadowing: ['雾潮记录缺失的一页', '守灯人左手旧伤'],
  },
  {
    title: '被改写的航路',
    goal: '让旧航路失效从传闻变成可验证的事实。',
    coreConflict: '商盟与守灯人对同一条航路给出相反解释。',
    scenes: [
      {
        ordinal: 1,
        goal: '复测旧航路的灯塔方位',
        conflict: '复测结果与官方海图不符',
        outcome: '主角确认航路被系统性改写',
      },
      {
        ordinal: 2,
        goal: '向商盟索要原始海图',
        conflict: '商盟要求以沉默换取海图',
        outcome: '主角拿到海图但欠下一次人情',
      },
      {
        ordinal: 3,
        goal: '把证据交给守灯人',
        conflict: '守灯人拒绝公开这份证据',
        outcome: '两人第一次出现立场分歧',
      },
    ],
    outcome: '旧航路真相被确认，但暂时无法公开。',
    foreshadowing: ['原始海图上的第二枚印章'],
  },
  {
    title: '灯链断夜',
    goal: '把高层冲突压缩为一次不可逆的取舍。',
    coreConflict: '雾潮抵达前夜只能保存一段记忆与一条航路。',
    scenes: [
      {
        ordinal: 1,
        goal: '在雾潮抵达前修复灯链',
        conflict: '修复材料只够维持一夜',
        outcome: '灯链短暂恢复，但范围有限',
      },
      {
        ordinal: 2,
        goal: '决定保存哪一段记忆',
        conflict: '保存真相会暴露同盟，保存航路会失去证据',
        outcome: '主角选择保存航路并公开部分真相',
      },
    ],
    outcome: '主角付出失去一个名字的代价，保住可控航路。',
    foreshadowing: ['被放弃的那段记忆'],
  },
];

/**
 * 构造确定性 Chapter Outline Mock 输出。
 *
 * - 严格使用传入的 approved 分卷 ordinal 与顺序；
 * - 每卷固定 3 章，chapterNo 全书连续；
 * - 只引用 approved characterKey，不复制任何上游正文。
 */
export function buildNovelChapterOutlineMockOutput(
  characterKeys: readonly string[],
  volumeOrdinals: readonly number[] = [...NOVEL_CHAPTER_OUTLINE_MOCK_VOLUME_ORDINALS],
): NovelChapterOutlineOutput {
  const uniqueKeys = [...new Set(characterKeys)];
  const keys = uniqueKeys.length > 0 ? uniqueKeys : [...NOVEL_CHAPTER_OUTLINE_MOCK_CHARACTER_KEYS];
  const ordinals =
    volumeOrdinals.length > 0 ? volumeOrdinals : [...NOVEL_CHAPTER_OUTLINE_MOCK_VOLUME_ORDINALS];

  let chapterNo = 1;
  const volumes = ordinals.map((volumeOrdinal) => {
    const chapters = MOCK_CHAPTER_TEMPLATES.map((template) => {
      const currentChapterNo = chapterNo;
      chapterNo += 1;
      return {
        chapterNo: currentChapterNo,
        title: `第${currentChapterNo}章 ${template.title}`,
        goal: template.goal,
        coreConflict: template.coreConflict,
        scenes: template.scenes.map((scene) => ({ ...scene })),
        outcome: template.outcome,
        foreshadowing: [...template.foreshadowing],
        characterKeys: [keys[(currentChapterNo - 1) % keys.length] as string],
      };
    });
    return { volumeOrdinal, chapters };
  });

  return {
    overview:
      '章节拆分跟随已批准分卷结构：每卷三章，先落下日常与同盟，再推进真相，最后在不可逆的取舍中收束。chapterNo 全书连续，场景只写高层目标。',
    volumes,
    openQuestions: [
      '灯链断夜的取舍是否需要保留到下一卷再收束？',
      '被放弃的记忆是否应在后续章节以间接方式回收？',
    ],
  };
}

function readUserPayload(input: ModelJsonInput): Record<string, unknown> | null {
  const userMessage = [...input.messages].reverse().find((message) => message.role === 'user');
  if (userMessage === undefined) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(userMessage.content);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

function readSourceRevisions(input: ModelJsonInput): Record<string, unknown> | null {
  const payload = readUserPayload(input);
  if (payload === null) {
    return null;
  }
  const sourceRevisions = payload['sourceRevisions'];
  if (typeof sourceRevisions !== 'object' || sourceRevisions === null) {
    return null;
  }
  return sourceRevisions as Record<string, unknown>;
}

function readApprovedCharacterKeys(input: ModelJsonInput): readonly string[] {
  const sourceRevisions = readSourceRevisions(input);
  if (sourceRevisions === null) {
    return [];
  }
  const characters = sourceRevisions['characters'];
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
    if (keys.length >= 6) {
      break;
    }
  }
  return keys;
}

function readApprovedVolumeOrdinals(input: ModelJsonInput): readonly number[] {
  const sourceRevisions = readSourceRevisions(input);
  if (sourceRevisions === null) {
    return [];
  }
  const volumeOutline = sourceRevisions['volume_outline'];
  if (typeof volumeOutline !== 'object' || volumeOutline === null) {
    return [];
  }
  const content = (volumeOutline as Record<string, unknown>)['content'];
  if (typeof content !== 'object' || content === null) {
    return [];
  }
  const list = (content as Record<string, unknown>)['volumes'];
  if (!Array.isArray(list)) {
    return [];
  }
  const ordinals: number[] = [];
  for (const volume of list) {
    if (typeof volume !== 'object' || volume === null) {
      continue;
    }
    const ordinal = (volume as Record<string, unknown>)['ordinal'];
    if (typeof ordinal !== 'number' || !Number.isInteger(ordinal) || ordinal < 1 || ordinal > 12) {
      continue;
    }
    if (ordinals.includes(ordinal)) {
      continue;
    }
    ordinals.push(ordinal);
    if (ordinals.length >= 12) {
      break;
    }
  }
  return ordinals;
}

/** 默认输出（引用 characters Mock 的 key 与 3 个默认分卷），供直接断言 / 测试使用。 */
export const NOVEL_CHAPTER_OUTLINE_MOCK_OUTPUT: NovelChapterOutlineOutput =
  buildNovelChapterOutlineMockOutput([...NOVEL_CHAPTER_OUTLINE_MOCK_CHARACTER_KEYS]);

export interface NovelChapterOutlineMockOptions {
  /** 固定延迟（毫秒），默认 0。 */
  readonly latencyMs?: number;
}

/** 创建 Chapter Outline Agent 专用 Mock Provider。 */
export function createNovelChapterOutlineMockProvider(
  options: NovelChapterOutlineMockOptions = {},
): ModelProvider {
  return new MockProvider({
    json: (input) =>
      buildNovelChapterOutlineMockOutput(
        readApprovedCharacterKeys(input),
        readApprovedVolumeOrdinals(input),
      ) as unknown as MockJsonValue,
    model: 'mock-chapter-outline',
    latencyMs: options.latencyMs ?? 0,
  });
}
