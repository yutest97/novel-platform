/**
 * C1-D-B：Continuity Agent 专用 MockProvider。
 *
 * 行为完全确定：
 * - 不联网、不读 Key、不读系统时钟 / 随机数；
 * - 同一输入重复运行 byte-equivalent（JSON 序列化完全一致）；
 * - evidence 取 draft 第一段非空白连续文本（最多 120 字）；
 * - 按 `chapterNo % 7` 在七类中确定选择一类，输出一条问题；
 * - 引用只取本次 Story Memory 投影的第一项，没有则为空数组；
 * - memoryTruncated 原样跟随输入；
 * - 输出必须通过同一个 Schema 与语义校验（由 `runNovelContinuity` 保证）；
 * - 只是测试替身，不进入生产 Provider 身份分派，也不新增 Worker 环境变量。
 */

import type { ModelJsonInput, ModelProvider } from '../model-types.js';
import { MockProvider, type MockJsonValue } from '../providers/mock.js';
import {
  NOVEL_CONTINUITY_CATEGORIES,
  NOVEL_CONTINUITY_SEVERITIES,
  type NovelContinuityCategory,
  type NovelContinuityInput,
  type NovelContinuityIssue,
  type NovelContinuityOutput,
} from './continuity-agent.js';

/** evidence 最大长度。 */
export const NOVEL_CONTINUITY_MOCK_MAX_EVIDENCE_CHARS = 120;

const DEFAULT_UUID = '00000000-0000-4000-8000-000000000000';

/** 七类问题的固定说明与建议（不含危险文本）。 */
const CATEGORY_TEXTS: Readonly<
  Record<NovelContinuityCategory, { readonly explanation: string; readonly suggestion: string }>
> = {
  realm: {
    explanation: '正文中的境界变化缺少依据，与当前境界记录不一致。',
    suggestion: '补充突破或跌境的依据，并核对境界记录后改写相关段落。',
  },
  power: {
    explanation: '战力表现超出当前境界允许的范围。',
    suggestion: '降低战力表现，或补写明确的越阶依据。',
  },
  resource: {
    explanation: '资源消耗与现有余额或来源不一致。',
    suggestion: '补充资源来源，或调整消耗数量使收支一致。',
  },
  item: {
    explanation: '物品的归属或使用状态与前文记录矛盾。',
    suggestion: '补写物品的获得过程，或调整使用顺序。',
  },
  knowledge: {
    explanation: '人物使用了其尚未获知的信息。',
    suggestion: '补写人物获知该信息的场景，或改为未知状态。',
  },
  timeline: {
    explanation: '事件顺序与既有时间线矛盾。',
    suggestion: '调整事件先后顺序，或在文中补写时间提示。',
  },
  foreshadow: {
    explanation: '伏笔状态与计划回收进度不一致。',
    suggestion: '按伏笔计划调整回收进度，或在文中补写状态变化。',
  },
};

/** 取第一段非空白连续文本，截到 120 字；没有则返回空串。 */
export function pickContinuityMockEvidence(draft: string): string {
  const match = /\S+/.exec(draft);
  if (match === null) {
    return '';
  }
  return match[0].slice(0, NOVEL_CONTINUITY_MOCK_MAX_EVIDENCE_CHARS);
}

/** 按 `chapterNo % 7` 选择类别（1..7 覆盖全部七类）。 */
export function pickContinuityMockCategory(chapterNo: number): NovelContinuityCategory {
  const index = Math.abs(chapterNo) % NOVEL_CONTINUITY_CATEGORIES.length;
  return NOVEL_CONTINUITY_CATEGORIES[index] as NovelContinuityCategory;
}

/** 构造一份确定性输出；只读取本次输入。 */
export function buildNovelContinuityMockOutput(input: NovelContinuityInput): NovelContinuityOutput {
  const evidence = pickContinuityMockEvidence(input.draft);
  const memoryTruncated = input.storyMemory.truncated;
  if (evidence === '') {
    // 没有任何可引用的连续文本时不报问题，保持输出合法且确定。
    return { passed: true, memoryTruncated, issues: [] };
  }

  const category = pickContinuityMockCategory(input.chapter.chapterNo);
  const categoryIndex = NOVEL_CONTINUITY_CATEGORIES.indexOf(category);
  const severity = NOVEL_CONTINUITY_SEVERITIES[
    categoryIndex % NOVEL_CONTINUITY_SEVERITIES.length
  ] as (typeof NOVEL_CONTINUITY_SEVERITIES)[number];
  const texts = CATEGORY_TEXTS[category];

  const firstFact = input.storyMemory.acceptedFacts[0];
  const firstNode = input.storyMemory.storyBibleNodes[0];
  const firstChapter = input.storyMemory.finalizedChapters[0];

  const issue: NovelContinuityIssue = {
    severity,
    category,
    evidence,
    explanation: texts.explanation,
    suggestion: texts.suggestion,
    relatedFactIds: firstFact === undefined ? [] : [firstFact.candidateId],
    relatedNodeKeys: firstNode === undefined ? [] : [firstNode.nodeKey],
    relatedChapterNos: firstChapter === undefined ? [] : [firstChapter.chapterNo],
  };

  return { passed: false, memoryTruncated, issues: [issue] };
}

/** 从 AgentRunner 的 user message 中解析输入；失败时返回 null。 */
function parseContinuityInput(input: ModelJsonInput): NovelContinuityInput | null {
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
  return parsed as NovelContinuityInput;
}

/** 解析失败时的最小合法兜底输入（保证 Mock 输出仍可通过校验）。 */
function fallbackInput(): NovelContinuityInput {
  return {
    chapter: { id: DEFAULT_UUID, chapterNo: 1, title: 'continuity-mock' },
    draft: 'continuity-mock',
    storyMemory: {
      storyBibleVersionNo: 1,
      storyBibleNodes: [
        {
          nodeType: 'concept',
          nodeKey: 'concept:mock',
          parentKey: null,
          ordinal: 0,
          title: 'mock',
          body: 'mock',
          metadata: {},
        },
      ],
      finalizedChapters: [],
      acceptedFacts: [],
      truncated: false,
    },
  };
}

export interface NovelContinuityMockOptions {
  /** 固定延迟（毫秒），默认 0。 */
  readonly latencyMs?: number;
}

/** 创建 Continuity Agent 专用 Mock Provider。 */
export function createNovelContinuityMockProvider(
  options: NovelContinuityMockOptions = {},
): ModelProvider {
  return new MockProvider({
    json: (input) => {
      const parsed = parseContinuityInput(input);
      return buildNovelContinuityMockOutput(parsed ?? fallbackInput()) as unknown as MockJsonValue;
    },
    model: 'mock-novel-continuity',
    latencyMs: options.latencyMs ?? 0,
  });
}
