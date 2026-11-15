/**
 * Chapter Composer 专用 MockProvider（C1-C-A）。
 *
 * 默认输出一份完整、非空、确定性的章节合同；
 * - 不联网、不读 Key、不读系统时钟 / 随机数；
 * - 不复制作者 requestText / authorFocus / 上游正文；
 * - 场景 ≥ 2、mustInclude ≥ 1；
 * - 角色名只取自输入 Story Bible `character` 节点标题（按目标章节 characterKey 解析）；
 * - 场景地点只取自输入 Story Bible `location` 节点标题；
 * - mustInclude 逐条覆盖目标章节的 source foreshadowing；
 * - targetWords 原样使用输入请求值；
 * - 同一输入重复运行 byte-equivalent（JSON 序列化完全一致）。
 */

import type { PlannerOutput } from '../chapter/types.js';
import type { ModelJsonInput, ModelProvider } from '../model-types.js';
import { MockProvider, type MockJsonValue } from '../providers/mock.js';
import type { NovelChapterComposerInput } from './chapter-composer-agent.js';

/** 输入缺少 Story Bible 人物节点时的兜底角色名（仅用于防御性构造）。 */
export const NOVEL_CHAPTER_COMPOSER_MOCK_CHARACTERS = ['沈砚', '顾衡'] as const;

/** 输入缺少 Story Bible 地点节点时的兜底地点（仅用于防御性构造）。 */
export const NOVEL_CHAPTER_COMPOSER_MOCK_LOCATIONS = ['旧港灯塔', '商盟栈桥'] as const;

/** C1 Composer 合同目标里的固定短语；Chapter Mock 用它识别 C1 合同。 */
export const C1_CONTRACT_GOAL_MARKER = '按已批准大纲推进';

const CHARACTER_NODE_PREFIX = 'character:';

/** 构造一份确定性章节合同；只读取输入中的 approved 引用与结构化内容。 */
export function buildNovelChapterComposerMockOutput(
  input: NovelChapterComposerInput,
): PlannerOutput {
  const chapters = input.chapterOutline.content.volumes.flatMap((volume) => volume.chapters);
  const chapter = chapters.find((item) => item.chapterNo === input.chapterNo) ?? chapters[0];

  const foreshadowing: string[] = [];
  for (const item of chapter?.foreshadowing ?? []) {
    const trimmed = item.trim();
    if (trimmed !== '' && !foreshadowing.includes(trimmed)) {
      foreshadowing.push(trimmed);
    }
  }

  const nameByKey = new Map<string, string>();
  const characterNames: string[] = [];
  const locationTitles: string[] = [];
  for (const node of input.storyBible.nodes) {
    if (node.nodeType === 'character' && node.nodeKey.startsWith(CHARACTER_NODE_PREFIX)) {
      const key = node.nodeKey.slice(CHARACTER_NODE_PREFIX.length);
      const name = node.title.trim();
      if (key === '' || name === '') {
        continue;
      }
      if (!nameByKey.has(key)) {
        nameByKey.set(key, name);
      }
      if (!characterNames.includes(name)) {
        characterNames.push(name);
      }
    } else if (node.nodeType === 'location') {
      const title = node.title.trim();
      if (title !== '' && !locationTitles.includes(title)) {
        locationTitles.push(title);
      }
    }
  }

  const cast: string[] = [];
  for (const key of chapter?.characterKeys ?? []) {
    const name = nameByKey.get(key);
    if (name !== undefined && !cast.includes(name)) {
      cast.push(name);
    }
  }
  const characters =
    cast.length > 0
      ? cast
      : characterNames.length > 0
        ? characterNames.slice(0, 3)
        : [...NOVEL_CHAPTER_COMPOSER_MOCK_CHARACTERS];
  const locations =
    locationTitles.length > 0 ? locationTitles : [...NOVEL_CHAPTER_COMPOSER_MOCK_LOCATIONS];

  const chapterNo = chapter?.chapterNo ?? input.chapterNo;
  return {
    goal: `第${chapterNo}章${C1_CONTRACT_GOAL_MARKER}：先落实日常压力，再在关键抉择上收束，不提前揭示后续真相。`,
    mustInclude: foreshadowing.length > 0 ? foreshadowing : ['推进本章核心冲突'],
    mustNotInclude: ['提前揭示后续章节的真相', '把计划写成完整叙事或台词片段'],
    characters,
    scenes: [
      {
        purpose: '在既定地点确认本章的主要压力来源',
        location: locations[0] as string,
        conflict: '日常秩序与异常线索同时出现，角色必须选择先处理哪一边',
        outcome: '角色留下一条可验证的记录，冲突被推向下一步',
      },
      {
        purpose: '把压力转成一次不可回避的抉择',
        location: locations[1 % locations.length] as string,
        conflict: '两个目标只能保住一个',
        outcome: '角色做出代价明确的选择，本章目标落地',
      },
    ],
    targetWords: input.targetWords,
  };
}

function parseComposerInput(input: ModelJsonInput): NovelChapterComposerInput | null {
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
  return parsed as NovelChapterComposerInput;
}

export interface NovelChapterComposerMockOptions {
  /** 固定延迟（毫秒），默认 0。 */
  readonly latencyMs?: number;
}

/** 创建 Chapter Composer Agent 专用 Mock Provider。 */
export function createNovelChapterComposerMockProvider(
  options: NovelChapterComposerMockOptions = {},
): ModelProvider {
  return new MockProvider({
    json: (input) => {
      const parsed = parseComposerInput(input);
      const payload: NovelChapterComposerInput = parsed ?? {
        requestText: 'composer-mock',
        authorFocus: null,
        chapterNo: 1,
        chapterOutline: {
          artifactId: '00000000-0000-4000-8000-000000000000',
          revisionNo: 1,
          content: { overview: 'mock', volumes: [], openQuestions: [] },
        },
        storyBible: { versionNo: 1, nodes: [] },
        priorChapterSummaries: [],
        style: { tone: 'mock', pointOfView: 'mock', pacing: 'mock' },
        targetWords: 3000,
      };
      return buildNovelChapterComposerMockOutput(payload) as unknown as MockJsonValue;
    },
    model: 'mock-chapter-composer',
    latencyMs: options.latencyMs ?? 0,
  });
}
