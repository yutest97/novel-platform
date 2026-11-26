/**
 * C1-D-D-D-R-A：Continuity 修订 Agent 专用 MockProvider。
 *
 * 行为完全确定：
 * - 不联网、不读 Key、不读系统时钟 / 随机数；
 * - 同一输入重复运行 byte-equivalent（JSON 序列化完全一致）；
 * - 生成一份**合成**的完整替换正文（不复制候选正文全文、Story Memory、
 *   请求 JSON 或上游 suggestion），并满足 ≥ 1200 非空白字符与 200000 字符上限；
 * - addressedIssueEvidence 精确复制输入 issue.evidence；
 * - changeSummary 固定、简短，不含 prompt / provider / model / 数据库字段；
 * - 只是测试替身，不进入生产 Provider 身份分派，也不新增 Worker 环境变量。
 */

import type { ModelJsonInput, ModelProvider } from '../model-types.js';
import { MockProvider, type MockJsonValue } from '../providers/mock.js';
import type {
  NovelContinuityRevisionInput,
  NovelContinuityRevisionOutput,
} from './continuity-revision-agent.js';

/** 单个合成段落的非空白字符数（约 47）。 */
const MOCK_PARAGRAPH =
  '潮声压低了旧港的喧哗，众人依照冻结合同推进既定场景，只把有争议的一处改成与前文一致的说法。';

/** 重复次数：确保总非空白字符数稳定超过 1200。 */
const MOCK_PARAGRAPH_REPEATS = 30;

/** 固定的变更摘要（不含 prompt / provider / model / 数据库字段）。 */
export const NOVEL_CONTINUITY_REVISION_MOCK_SUMMARY =
  '按冻结合同修复指定连续性问题，其余场景与人物保持不变。';

/**
 * 构造确定性修订正文。
 *
 * 正文以章节标题与问题引文开头（说明只解决该问题），其后是固定段落重复；
 * 不复制来源 draft 全文，也不包含 Story Memory 或请求 JSON。
 */
export function buildNovelContinuityRevisionMockContent(
  chapterNo: number,
  title: string,
  evidence: string,
): string {
  const paragraphs: string[] = [];
  for (let index = 0; index < MOCK_PARAGRAPH_REPEATS; index += 1) {
    paragraphs.push(MOCK_PARAGRAPH);
  }
  return [
    `第 ${chapterNo} 章《${title}》修订稿。`,
    `本次只修复指定连续性问题：${evidence}`,
    paragraphs.join('\n'),
  ].join('\n');
}

/** 构造一份确定性输出；只读取本次输入。 */
export function buildNovelContinuityRevisionMockOutput(
  input: NovelContinuityRevisionInput,
): NovelContinuityRevisionOutput {
  const evidence = input.issue.evidence;
  return {
    revisedContent: buildNovelContinuityRevisionMockContent(
      input.chapter.chapterNo,
      input.chapter.title,
      evidence,
    ),
    addressedIssueEvidence: evidence,
    changeSummary: NOVEL_CONTINUITY_REVISION_MOCK_SUMMARY,
  };
}

/** 从 AgentRunner 的 user message 中解析输入；失败时返回 null。 */
function parseRevisionInput(input: ModelJsonInput): NovelContinuityRevisionInput | null {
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
  return parsed as NovelContinuityRevisionInput;
}

/** 解析失败时的最小合法兜底输入（保证 Mock 输出仍可通过输出 Schema）。 */
function fallbackInput(): NovelContinuityRevisionInput {
  return {
    chapter: { chapterNo: 1, title: 'continuity-revision-mock' },
    draft: 'continuity-revision-mock',
    issue: {
      severity: 'medium',
      category: 'timeline',
      evidence: 'continuity-revision-mock',
      explanation: 'continuity-revision-mock',
      suggestion: 'continuity-revision-mock',
      relatedFactIds: [],
      relatedNodeKeys: [],
      relatedChapterNos: [],
    },
    contract: {
      goal: 'continuity-revision-mock',
      mustInclude: [],
      mustNotInclude: [],
      characters: [],
      scenes: [
        {
          purpose: 'continuity-revision-mock',
          location: 'continuity-revision-mock',
          conflict: 'continuity-revision-mock',
          outcome: 'continuity-revision-mock',
        },
      ],
      targetWords: 3000,
    },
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

export interface NovelContinuityRevisionMockOptions {
  /** 固定延迟（毫秒），默认 0。 */
  readonly latencyMs?: number;
}

/** 创建 Continuity 修订 Agent 专用 Mock Provider。 */
export function createNovelContinuityRevisionMockProvider(
  options: NovelContinuityRevisionMockOptions = {},
): ModelProvider {
  return new MockProvider({
    json: (input) => {
      const parsed = parseRevisionInput(input);
      return buildNovelContinuityRevisionMockOutput(
        parsed ?? fallbackInput(),
      ) as unknown as MockJsonValue;
    },
    model: 'mock-novel-continuity-revision',
    latencyMs: options.latencyMs ?? 0,
  });
}
