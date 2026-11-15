/**
 * C1-D-B：Continuity Agent（`novel.continuity@1.0.0`）纯内存契约与语义校验。
 *
 * 定位：
 * - 只把「待检查章节 + 候选正文 + Story Memory 安全投影」变成结构化一致性问题；
 * - 不访问数据库、不读时钟 / 网络 / 密钥、不改写正文、不新增事实、不决定下一步；
 * - 不注册 Worker / Coordinator / Runtime / ToolWorkflow，也不暴露任何工具；
 * - `continuity.review` 只是未来工具名常量，不进入任何 `allowedTools`；
 * - Schema 负责类型 / 枚举 / 长度 / 数量 / 未知字段，代码负责引文真实性、
 *   危险文本、重复问题、引用越界与截断状态等语义边界；
 * - `draft` 只存在于本次请求与返回校验上下文，不写日志或数据库。
 */

import type { AgentDefinition, AgentRunOptions, AgentRunResult, AgentRunner } from '../agent.js';
import { AgentOutputInvalidError } from '../agent.js';
import { MAX_SUMMARY_CHARS } from '../chapter/summarizer.js';
import type { JsonIssue, JsonSchema } from '../json-schema.js';
import { validateJson } from '../json-schema.js';
import { containsUnsafePlainText } from './active-content.js';
import { STORY_BIBLE_NODE_TYPES } from './story-bible-service.js';
import type {
  StoryMemorySnapshotChapter,
  StoryMemorySnapshotFact,
  StoryMemorySnapshotNode,
} from './story-memory-snapshot.js';

/** 稳定 Agent 身份。 */
export const NOVEL_CONTINUITY_AGENT_NAME = 'novel.continuity';
export const NOVEL_CONTINUITY_PROMPT_VERSION = '1.0.0';

/**
 * 未来工具名：只作常量预留。
 *
 * 本卡不注册该工具、不加入任何 `allowedTools`，也不在 Agent 定义中出现。
 */
export const NOVEL_CONTINUITY_FUTURE_TOOL_NAME = 'continuity.review';

/** 问题严重级别（稳定白名单）。 */
export const NOVEL_CONTINUITY_SEVERITIES = ['high', 'medium', 'low'] as const;
export type NovelContinuitySeverity = (typeof NOVEL_CONTINUITY_SEVERITIES)[number];

/** 七类连续性问题（稳定白名单）。 */
export const NOVEL_CONTINUITY_CATEGORIES = [
  'realm',
  'power',
  'resource',
  'item',
  'knowledge',
  'timeline',
  'foreshadow',
] as const;
export type NovelContinuityCategory = (typeof NOVEL_CONTINUITY_CATEGORIES)[number];

export const MAX_CONTINUITY_DRAFT_CHARS = 200_000;
export const MAX_CONTINUITY_STORY_BIBLE_NODES = 10_000;
export const MAX_CONTINUITY_FINALIZED_CHAPTERS = 100;
export const MAX_CONTINUITY_ACCEPTED_FACTS = 500;
export const MAX_CONTINUITY_ISSUES = 20;
export const MAX_CONTINUITY_EVIDENCE_CHARS = 300;
export const MAX_CONTINUITY_EXPLANATION_CHARS = 500;
export const MAX_CONTINUITY_SUGGESTION_CHARS = 500;
export const MAX_CONTINUITY_REFS = 20;
export const MAX_CONTINUITY_NODE_BODY_CHARS = 20_000;
const MAX_CHAPTER_NO = 100_000;

/**
 * Continuity 的结构化输入。
 *
 * `storyMemory` 直接复用 Story Memory 快照 DTO（安全投影）；`draft` 是本轮
 * 待检查的候选正文，只用于本次模型请求与返回校验。
 */
export interface NovelContinuityInput {
  readonly chapter: {
    readonly id: string;
    readonly chapterNo: number;
    readonly title: string;
  };
  readonly draft: string;
  readonly storyMemory: {
    readonly storyBibleVersionNo: number;
    readonly storyBibleNodes: readonly StoryMemorySnapshotNode[];
    readonly finalizedChapters: readonly StoryMemorySnapshotChapter[];
    readonly acceptedFacts: readonly StoryMemorySnapshotFact[];
    readonly truncated: boolean;
  };
}

/** 一条通过 Schema 与语义校验的连续性问题。 */
export interface NovelContinuityIssue {
  readonly severity: NovelContinuitySeverity;
  readonly category: NovelContinuityCategory;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly relatedFactIds: readonly string[];
  readonly relatedNodeKeys: readonly string[];
  readonly relatedChapterNos: readonly number[];
}

/** Continuity 的严格输出。 */
export interface NovelContinuityOutput {
  readonly passed: boolean;
  readonly memoryTruncated: boolean;
  readonly issues: readonly NovelContinuityIssue[];
}

/** 语义校验上下文：全部来自本次输入投影。 */
export interface NovelContinuityValidationContext {
  readonly draft: string;
  readonly factIds: ReadonlySet<string>;
  readonly nodeKeys: ReadonlySet<string>;
  readonly chapterNos: ReadonlySet<number>;
  readonly memoryTruncated: boolean;
}

const UUID_PATTERN =
  '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

const boundedString = (minLength: number, maxLength: number): JsonSchema => ({
  type: 'string',
  minLength,
  maxLength,
});

const uuidSchema: JsonSchema = {
  type: 'string',
  minLength: 36,
  maxLength: 36,
  pattern: UUID_PATTERN,
};

const nullableBoundedString = (maxLength: number): JsonSchema => ({
  type: ['string', 'null'],
  minLength: 1,
  maxLength,
});

const storyMemoryNodeSchema: JsonSchema = {
  type: 'object',
  properties: {
    nodeType: { type: 'string', enum: STORY_BIBLE_NODE_TYPES },
    nodeKey: boundedString(1, 200),
    parentKey: nullableBoundedString(200),
    ordinal: { type: 'integer', minimum: 0, maximum: 1_000_000 },
    title: boundedString(1, 200),
    body: boundedString(1, MAX_CONTINUITY_NODE_BODY_CHARS),
    // metadata 是 Story Bible 既有不透明对象；只要求是对象，不解释其内容。
    metadata: { type: 'object', additionalProperties: true },
  },
  required: ['nodeType', 'nodeKey', 'parentKey', 'ordinal', 'title', 'body', 'metadata'],
  additionalProperties: false,
};

const storyMemoryChapterSchema: JsonSchema = {
  type: 'object',
  properties: {
    chapterId: uuidSchema,
    chapterNo: { type: 'integer', minimum: 1, maximum: MAX_CHAPTER_NO },
    title: boundedString(1, 200),
    versionId: uuidSchema,
    versionNo: { type: 'integer', minimum: 1, maximum: 1_000_000 },
    summaryId: uuidSchema,
    summary: boundedString(1, MAX_SUMMARY_CHARS),
    summaryCreatedAt: boundedString(1, 40),
  },
  required: [
    'chapterId',
    'chapterNo',
    'title',
    'versionId',
    'versionNo',
    'summaryId',
    'summary',
    'summaryCreatedAt',
  ],
  additionalProperties: false,
};

const storyMemoryFactSchema: JsonSchema = {
  type: 'object',
  properties: {
    candidateId: uuidSchema,
    chapterId: uuidSchema,
    chapterNo: { type: 'integer', minimum: 1, maximum: MAX_CHAPTER_NO },
    factType: boundedString(1, 64),
    summary: boundedString(0, 500),
    reason: boundedString(0, 500),
    subjectId: nullableBoundedString(200),
    objectId: nullableBoundedString(200),
    name: nullableBoundedString(200),
    threadStatus: nullableBoundedString(40),
    sourceVersionId: uuidSchema,
    sourceVersionNo: { type: 'integer', minimum: 1, maximum: 1_000_000 },
    createdAt: boundedString(1, 40),
  },
  required: [
    'candidateId',
    'chapterId',
    'chapterNo',
    'factType',
    'summary',
    'reason',
    'subjectId',
    'objectId',
    'name',
    'threadStatus',
    'sourceVersionId',
    'sourceVersionNo',
    'createdAt',
  ],
  additionalProperties: false,
};

const continuityInputSchema: JsonSchema = {
  type: 'object',
  properties: {
    chapter: {
      type: 'object',
      properties: {
        id: uuidSchema,
        chapterNo: { type: 'integer', minimum: 1, maximum: MAX_CHAPTER_NO },
        title: boundedString(1, 200),
      },
      required: ['id', 'chapterNo', 'title'],
      additionalProperties: false,
    },
    draft: boundedString(1, MAX_CONTINUITY_DRAFT_CHARS),
    storyMemory: {
      type: 'object',
      properties: {
        storyBibleVersionNo: { type: 'integer', minimum: 1, maximum: 1_000_000 },
        storyBibleNodes: {
          type: 'array',
          items: storyMemoryNodeSchema,
          minItems: 1,
          maxItems: MAX_CONTINUITY_STORY_BIBLE_NODES,
        },
        finalizedChapters: {
          type: 'array',
          items: storyMemoryChapterSchema,
          maxItems: MAX_CONTINUITY_FINALIZED_CHAPTERS,
        },
        acceptedFacts: {
          type: 'array',
          items: storyMemoryFactSchema,
          maxItems: MAX_CONTINUITY_ACCEPTED_FACTS,
        },
        truncated: { type: 'boolean' },
      },
      required: [
        'storyBibleVersionNo',
        'storyBibleNodes',
        'finalizedChapters',
        'acceptedFacts',
        'truncated',
      ],
      additionalProperties: false,
    },
  },
  required: ['chapter', 'draft', 'storyMemory'],
  additionalProperties: false,
};

const continuityIssueSchema: JsonSchema = {
  type: 'object',
  properties: {
    severity: { type: 'string', enum: NOVEL_CONTINUITY_SEVERITIES },
    category: { type: 'string', enum: NOVEL_CONTINUITY_CATEGORIES },
    evidence: boundedString(1, MAX_CONTINUITY_EVIDENCE_CHARS),
    explanation: boundedString(1, MAX_CONTINUITY_EXPLANATION_CHARS),
    suggestion: boundedString(1, MAX_CONTINUITY_SUGGESTION_CHARS),
    relatedFactIds: { type: 'array', items: uuidSchema, maxItems: MAX_CONTINUITY_REFS },
    relatedNodeKeys: {
      type: 'array',
      items: boundedString(1, 200),
      maxItems: MAX_CONTINUITY_REFS,
    },
    relatedChapterNos: {
      type: 'array',
      items: { type: 'integer', minimum: 1, maximum: MAX_CHAPTER_NO },
      maxItems: MAX_CONTINUITY_REFS,
    },
  },
  required: [
    'severity',
    'category',
    'evidence',
    'explanation',
    'suggestion',
    'relatedFactIds',
    'relatedNodeKeys',
    'relatedChapterNos',
  ],
  additionalProperties: false,
};

/** 输出 Schema：恰好 `passed` / `memoryTruncated` / `issues` 三个字段。 */
export const NOVEL_CONTINUITY_OUTPUT_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    passed: { type: 'boolean' },
    memoryTruncated: { type: 'boolean' },
    issues: {
      type: 'array',
      items: continuityIssueSchema,
      maxItems: MAX_CONTINUITY_ISSUES,
    },
  },
  required: ['passed', 'memoryTruncated', 'issues'],
  additionalProperties: false,
};

/** `novel.continuity@1.0.0`。 */
export const NOVEL_CONTINUITY_AGENT: AgentDefinition = {
  name: NOVEL_CONTINUITY_AGENT_NAME,
  promptVersion: NOVEL_CONTINUITY_PROMPT_VERSION,
  // 由 Provider 决定模型（不把 mock 模型写进业务 Agent）。
  model: '',
  inputSchema: continuityInputSchema,
  outputSchema: NOVEL_CONTINUITY_OUTPUT_SCHEMA,
  maxOutputTokens: 4096,
  rolePrompt: [
    '你是 novel.continuity（continuity-v1），负责检查章节候选正文与 Story Memory 安全投影之间的一致性。',
    '只输出结构化问题：severity 为 high / medium / low；category 为 realm / power / resource /',
    'item / knowledge / timeline / foreshadow。',
    'evidence 必须逐字复制 draft 中真实存在的连续片段，不得改写或拼接；',
    'explanation 说明矛盾本身，suggestion 只给修改方向。',
    '引用只能来自本次输入：relatedFactIds 取 acceptedFacts.candidateId，',
    'relatedNodeKeys 取 storyBibleNodes.nodeKey，relatedChapterNos 取 finalizedChapters.chapterNo；',
    '没有对应引用时使用空数组，不得猜测或编造。',
    '没有问题时输出 {"passed":true,"memoryTruncated":<输入值>,"issues":[]}；',
    '存在任何问题时 passed 必须为 false；memoryTruncated 必须与输入 truncated 完全一致。',
    '同一 category + evidence 不得重复。',
    '不改写正文、不新增事实、不决定下一步、不请求工具。',
    '不要输出 Markdown、代码块、解释或输入中未声明的字段。',
  ].join(''),
};

/** 从本次输入投影解析语义校验上下文。 */
export function resolveNovelContinuityContext(
  input: NovelContinuityInput,
): NovelContinuityValidationContext {
  return {
    draft: input.draft,
    factIds: new Set(input.storyMemory.acceptedFacts.map((fact) => fact.candidateId)),
    nodeKeys: new Set(input.storyMemory.storyBibleNodes.map((node) => node.nodeKey)),
    chapterNos: new Set(input.storyMemory.finalizedChapters.map((chapter) => chapter.chapterNo)),
    memoryTruncated: input.storyMemory.truncated,
  };
}

/**
 * 校验并规范化 Continuity 输出。
 *
 * Schema 通过后再做代码侧语义校验：
 * - evidence trim 后非空，且仍是本次 draft 的真实连续子串；
 * - explanation / suggestion trim 后非空，且不含危险文本；
 * - `passed` 必须严格等于“issues 为空”；
 * - `memoryTruncated` 必须与本次输入一致；
 * - 相同 `category + evidence.trim()` 不得重复；
 * - 三类引用必须逐个命中本次投影，且各自去重；重复引用直接拒绝。
 *
 * 错误只包含路径与固定原因，不回显正文、引文、建议或事实内容。
 */
export function validateNovelContinuityOutput(
  raw: unknown,
  context: NovelContinuityValidationContext,
): NovelContinuityOutput {
  const schemaIssues = validateJson(NOVEL_CONTINUITY_OUTPUT_SCHEMA, raw);
  if (schemaIssues.length > 0) {
    throw new AgentOutputInvalidError(NOVEL_CONTINUITY_AGENT, schemaIssues);
  }

  const output = raw as NovelContinuityOutput;
  const issues: JsonIssue[] = [];
  const normalized: NovelContinuityIssue[] = [];
  const seen = new Set<string>();

  output.issues.forEach((issue, index) => {
    const path = `$.issues[${index}]`;
    const severity = issue.severity as string;
    const category = issue.category as string;

    if (!(NOVEL_CONTINUITY_SEVERITIES as readonly string[]).includes(severity)) {
      issues.push({ path: `${path}.severity`, message: '未知严重级别' });
    }
    if (!(NOVEL_CONTINUITY_CATEGORIES as readonly string[]).includes(category)) {
      issues.push({ path: `${path}.category`, message: '未知问题类型' });
    }

    const evidence = issue.evidence.trim();
    if (evidence === '') {
      issues.push({ path: `${path}.evidence`, message: 'evidence 不能为空白' });
    } else if (!context.draft.includes(evidence)) {
      issues.push({ path: `${path}.evidence`, message: 'evidence 必须是 draft 的连续子串' });
    }

    const explanation = issue.explanation.trim();
    if (explanation === '') {
      issues.push({ path: `${path}.explanation`, message: 'explanation 不能为空白' });
    } else if (containsUnsafePlainText(explanation)) {
      issues.push({
        path: `${path}.explanation`,
        message: 'explanation 包含不允许的指令或稿件文本',
      });
    }

    const suggestion = issue.suggestion.trim();
    if (suggestion === '') {
      issues.push({ path: `${path}.suggestion`, message: 'suggestion 不能为空白' });
    } else if (containsUnsafePlainText(suggestion)) {
      issues.push({ path: `${path}.suggestion`, message: 'suggestion 包含不允许的指令或稿件文本' });
    }

    const marker = `${category}\u0000${evidence}`;
    if (seen.has(marker)) {
      issues.push({ path, message: '重复的 category + evidence 问题' });
    } else {
      seen.add(marker);
    }

    const relatedFactIds = normalizeUniqueValues(
      issue.relatedFactIds,
      `${path}.relatedFactIds`,
      issues,
    );
    for (const factId of relatedFactIds.values) {
      if (!context.factIds.has(factId)) {
        issues.push({
          path: `${path}.relatedFactIds`,
          message: 'relatedFactIds 必须命中本次 acceptedFacts.candidateId',
        });
        break;
      }
    }

    const relatedNodeKeys = normalizeUniqueValues(
      issue.relatedNodeKeys,
      `${path}.relatedNodeKeys`,
      issues,
    );
    for (const nodeKey of relatedNodeKeys.values) {
      if (!context.nodeKeys.has(nodeKey)) {
        issues.push({
          path: `${path}.relatedNodeKeys`,
          message: 'relatedNodeKeys 必须命中本次 storyBibleNodes.nodeKey',
        });
        break;
      }
    }

    const relatedChapterNos = normalizeUniqueValues(
      issue.relatedChapterNos,
      `${path}.relatedChapterNos`,
      issues,
    );
    for (const chapterNo of relatedChapterNos.values) {
      if (!context.chapterNos.has(chapterNo)) {
        issues.push({
          path: `${path}.relatedChapterNos`,
          message: 'relatedChapterNos 必须命中本次 finalizedChapters.chapterNo',
        });
        break;
      }
    }

    normalized.push({
      severity: issue.severity,
      category: issue.category,
      evidence,
      explanation,
      suggestion,
      relatedFactIds: relatedFactIds.values,
      relatedNodeKeys: relatedNodeKeys.values,
      relatedChapterNos: relatedChapterNos.values,
    });
  });

  if (output.passed !== (output.issues.length === 0)) {
    issues.push({
      path: '$.passed',
      message: 'passed 必须与 issues 是否为空保持一致',
    });
  }

  if (output.memoryTruncated !== context.memoryTruncated) {
    issues.push({
      path: '$.memoryTruncated',
      message: 'memoryTruncated 必须与本次 Story Memory 的 truncated 一致',
    });
  }

  if (issues.length > 0) {
    throw new AgentOutputInvalidError(NOVEL_CONTINUITY_AGENT, issues);
  }

  return { passed: output.passed, memoryTruncated: output.memoryTruncated, issues: normalized };
}

interface UniqueValues<T> {
  readonly values: readonly T[];
}

/** 引用数组内部去重；重复引用是模型越界，直接记错而不是静默去重。 */
function normalizeUniqueValues<T>(
  values: readonly T[],
  path: string,
  issues: JsonIssue[],
): UniqueValues<T> {
  const unique: T[] = [];
  const seen = new Set<T>();
  for (const value of values) {
    if (seen.has(value)) {
      issues.push({ path, message: '引用不得重复（越界引用直接拒绝）' });
      continue;
    }
    seen.add(value);
    unique.push(value);
  }
  return { values: unique };
}

/**
 * 运行 Continuity 并强制经过专用语义校验。
 *
 * 顺序固定：先 `runner.run`（输入 Schema 失败由 AgentRunner 原生抛
 * `AGENT_INPUT_INVALID`，Provider 0 次），只有输入通过且输出符合 Schema 后
 * 才构造语义上下文并校验，避免畸形输入在 Schema 之前抛 TypeError。
 * 纯内存调用：不记录日志、不写数据库、不决定下一步；语义失败仍保留本次真实
 * 调用的安全元数据（provider / model / usage / latency）。
 */
export async function runNovelContinuity(
  runner: AgentRunner,
  input: NovelContinuityInput,
  options: AgentRunOptions = {},
): Promise<AgentRunResult<NovelContinuityOutput>> {
  const result = await runner.run<NovelContinuityOutput>(NOVEL_CONTINUITY_AGENT, input, options);
  try {
    const context = resolveNovelContinuityContext(input);
    return {
      ...result,
      output: validateNovelContinuityOutput(result.output, context),
    };
  } catch (error) {
    if (error instanceof AgentOutputInvalidError) {
      throw new AgentOutputInvalidError(NOVEL_CONTINUITY_AGENT, error.issues, {
        provider: result.provider,
        model: result.model,
        usage: result.usage,
        latencyMs: result.latencyMs,
      });
    }
    throw error;
  }
}
