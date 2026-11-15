/**
 * 章节流水线专用 MockProvider（A1-4A）。
 *
 * 通用 `MockProvider` 的默认输出（`{ok:true}` / `mock response`）无法通过
 * Planner / Writer 的 Schema，因此 `MODEL_PROVIDER=mock` 时：
 * - 单测仍可直接使用通用 MockProvider 自行注入输出；
 * - **Worker 常驻进程**使用本模块：根据 Planner 的结构化输入生成合法合同，
 *   Writer 返回 ≥1200 字的确定性正文。
 *
 * 身份仍是 `name=mock / defaultModel=mock-model`，与 web 创建任务时记录的一致。
 */

import type { ModelJsonInput, ModelProvider } from '../model-types.js';
import {
  C1_CONTRACT_GOAL_MARKER,
  buildNovelChapterComposerMockOutput,
} from '../novel/chapter-composer-mock.js';
import type { NovelChapterComposerInput } from '../novel/chapter-composer-agent.js';
import { MockProvider, type MockJsonValue } from '../providers/mock.js';
import { CHAPTER_REVIEWER_MOCK_OUTPUT } from './reviewer-mock.js';
import { CHAPTER_SUMMARIZER_MOCK_OUTPUT } from './summarizer-mock.js';

const DEFAULT_TARGET_WORDS = 3_000;

/** 确定性正文：20 个非空白字符 × 80 = 1600 字，满足候选下限。 */
const DRAFT = '风从演武场尽头吹来，吹动了青石上的尘埃。'.repeat(80);

/** 供测试断言使用的正文常量。 */
export const MOCK_CHAPTER_DRAFT = DRAFT;

/**
 * 章节 Mock 模式（C1-C-H）。
 *
 * - `a1-legacy`（默认）：A1 Planner / Writer / Reviewer / Summarizer 行为不变；
 * - `mock-c1-chapters`：额外按 Agent 身份响应 `novel.composer`（正式 Composer
 *   Mock 输出）与 C1 `writer.chapter` 正文，用于已绑定 Work 的浏览器 E2E。
 *
 * 分派只看 Agent 系统提示身份与本次输入，不看调用次数、时间或随机值。
 */
export type ChapterMockMode = 'a1-legacy' | 'mock-c1-chapters';

export const DEFAULT_CHAPTER_MOCK_MODE: ChapterMockMode = 'a1-legacy';

/**
 * C1 Writer 失败开关（仅 `mock-c1-chapters` 生效）。
 *
 * E2E 通过现有生成表单的 `style.tone` 精确提交该值，Mock 返回过短正文，
 * 触发正式的 `prepareDraftText` 业务校验失败；生产 Provider 不受影响。
 */
export const C1_MOCK_WRITER_FAILURE_TONE = 'e2e-writer-failure';

/** Writer 失败开关返回的过短正文（远低于 1200 字下限）。 */
const C1_SHORT_DRAFT = '过短的正文。';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 取最后一条 user 消息并解析为对象；失败返回 null。 */
function readUserPayload(input: ModelJsonInput): Record<string, unknown> | null {
  const userMessages = input.messages.filter((message) => message.role === 'user');
  const content = userMessages[userMessages.length - 1]?.content;
  if (content === undefined) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(content);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 从 Planner 输入生成合法合同（人物来自上下文，目标字数原样保留）。 */
function buildPlannerOutput(input: ModelJsonInput): MockJsonValue {
  const payload = readUserPayload(input);
  const chapter = isRecord(payload?.['chapter']) ? payload['chapter'] : {};
  const targetWords =
    typeof chapter['targetWords'] === 'number' ? chapter['targetWords'] : DEFAULT_TARGET_WORDS;
  const title = typeof chapter['title'] === 'string' ? chapter['title'] : '本章';

  const characters: string[] = [];
  const rawCharacters = payload?.['characters'];
  if (Array.isArray(rawCharacters)) {
    for (const entry of rawCharacters) {
      if (isRecord(entry) && typeof entry['name'] === 'string' && entry['name'] !== '') {
        characters.push(entry['name']);
      }
      if (characters.length >= 3) {
        break;
      }
    }
  }

  return {
    goal: `完成《${title}》的章节目标`,
    mustInclude: ['演武场', '正面交锋'],
    mustNotInclude: ['现代科技'],
    characters,
    scenes: [
      {
        purpose: '建立冲突',
        location: '演武场',
        conflict: '同门当众挑衅',
        outcome: '以巧劲化解并赢下比试',
      },
    ],
    targetWords,
  };
}

/** 读本次请求的 `style.tone`（仅用于 C1 Writer 失败开关）。 */
function readStyleTone(input: ModelJsonInput): string | null {
  const style = readUserPayload(input)?.['style'];
  if (!isRecord(style)) {
    return null;
  }
  const tone = style['tone'];
  return typeof tone === 'string' ? tone : null;
}

/** 读本次 Writer 合同的 goal；只有 C1 合同才带固定标记。 */
function readContractGoal(input: ModelJsonInput): string {
  const contract = readUserPayload(input)?.['contract'];
  if (!isRecord(contract)) {
    return '';
  }
  const goal = contract['goal'];
  return typeof goal === 'string' ? goal : '';
}

/** 读 Composer 输入（失败时交给正式 Mock 的防御性兜底）。 */
function readComposerInput(input: ModelJsonInput): NovelChapterComposerInput | null {
  const parsed = readUserPayload(input);
  return parsed === null ? null : (parsed as unknown as NovelChapterComposerInput);
}

function chapterJsonResponder(input: ModelJsonInput, mode: ChapterMockMode): MockJsonValue {
  const system = input.messages[0]?.content ?? '';
  if (system.includes('planner.chapter')) {
    return buildPlannerOutput(input);
  }
  if (system.includes('reviewer.chapter')) {
    // A2-C-B：审阅默认无问题；需要注入问题的测试直接用
    // `createChapterReviewerMockProvider({ issues })`。
    return CHAPTER_REVIEWER_MOCK_OUTPUT;
  }
  if (system.includes('summarizer.chapter')) {
    // A2-D-B：摘要默认返回确定性、合法、非空的摘要。
    return CHAPTER_SUMMARIZER_MOCK_OUTPUT;
  }
  if (system.includes('writer.chapter')) {
    // 失败开关只作用于 C1 Composer 合同；legacy Planner 合同不受影响。
    if (
      mode === 'mock-c1-chapters' &&
      readContractGoal(input).includes(C1_CONTRACT_GOAL_MARKER) &&
      readStyleTone(input) === C1_MOCK_WRITER_FAILURE_TONE
    ) {
      return { text: C1_SHORT_DRAFT };
    }
    return { text: DRAFT };
  }
  if (mode === 'mock-c1-chapters' && system.includes('novel.composer')) {
    // C1：复用正式 Composer Mock，不复制合同构造与语义规则。
    const payload = readComposerInput(input);
    if (payload !== null) {
      return buildNovelChapterComposerMockOutput(payload) as unknown as MockJsonValue;
    }
  }
  return { text: DRAFT };
}

export interface ChapterMockProviderOptions {
  /** 默认 `a1-legacy`：不改变既有 A1 行为。 */
  readonly mode?: ChapterMockMode;
}

/**
 * 创建章节流水线 MockProvider。
 *
 * 不联网、输出确定；JSON 与文本都返回可直接通过 Schema 的结果。
 * 身份分派只看 Agent 系统提示与本次输入，不看调用次数 / 时间 / 随机值。
 */
export function createChapterMockProvider(options: ChapterMockProviderOptions = {}): ModelProvider {
  const mode = options.mode ?? DEFAULT_CHAPTER_MOCK_MODE;
  return new MockProvider({
    json: (input) => chapterJsonResponder(input, mode),
    text: () => DRAFT,
  });
}
