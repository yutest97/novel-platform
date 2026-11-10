/**
 * C1-B-A2：Coordinator 受控工具工作流。
 *
 * 每个工具声明：
 * - 允许进入的 run 状态、输入 Schema、成功迁移、副作用等级与超时；
 * - `prepare`：在**事务外**完成必要模型调用（只有 concept.generate）；
 * - `commit`：在 Runtime 打开的**单步事务**里写 artifact / 版本，并与 step / run
 *   状态更新一起提交。
 *
 * 边界：
 * - 工具不决定下一步，只执行 Coordinator 已选择、Runtime 已校验的动作；
 * - 工具提交必须经过 Runtime 的 run 行锁、数据库时钟租约 fence 与版本校验；
 * - approved 是终态，Concept 不允许继续生成；rejected 允许新 revision；
 * - 任何路径都不创建 Work、章节或正文。
 */

import type { Prisma, PrismaClient } from '@novel/db';

import { WorkflowError } from '../errors.js';
import type { JsonSchema } from '../json-schema.js';
import type { ModelProvider } from '../model-types.js';
import type { NovelCoordinatorActionV1_4 } from './coordinator-agent.js';
import { commitArtifactApprovalInTx } from './artifact-approval.js';
import {
  commitCharactersCandidate,
  prepareCharactersCandidate,
  type PreparedCharactersCandidate,
} from './characters-service.js';
import {
  commitConceptCandidate,
  prepareConceptCandidate,
  type PreparedConceptCandidate,
} from './concept-service.js';
import {
  commitPlotCandidate,
  preparePlotCandidate,
  type PreparedPlotCandidate,
} from './plot-service.js';
import {
  commitMasterOutlineCandidate,
  prepareMasterOutlineCandidate,
  type PreparedMasterOutlineCandidate,
} from './master-outline-service.js';
import {
  commitVolumeOutlineCandidate,
  prepareVolumeOutlineCandidate,
  type PreparedVolumeOutlineCandidate,
} from './volume-outline-service.js';
import {
  commitChapterOutlineCandidate,
  prepareChapterOutlineCandidate,
  type PreparedChapterOutlineCandidate,
} from './chapter-outline-service.js';
import {
  commitWorldCandidate,
  prepareWorldCandidate,
  type PreparedWorldCandidate,
} from './world-service.js';
import type {
  NovelRunStateSummary,
  NovelRunStatus,
  NovelStateArtifactRef,
  NovelToolName,
} from './types.js';

/** 工具副作用等级。 */
export type NovelToolSideEffect = 'read_only' | 'create_candidate' | 'external_cost';

/** 工具执行上下文：已校验的 action + 运行时摘要 + 受控依赖。 */
export interface NovelToolContext {
  readonly action: NovelCoordinatorActionV1_4;
  readonly summary: NovelRunStateSummary;
  readonly stepNo: number;
  readonly signature: string;
  readonly repeatCount: number;
  readonly runId: string;
  readonly authorId: string;
  readonly runStateVersion: number;
  readonly db: PrismaClient;
  readonly provider: ModelProvider;
  readonly modelCallTimeoutMs: number;
}

/** 事务外准备结果：安全输出摘要 + 提交所需的不透明数据。 */
export interface NovelToolPrepared {
  readonly outputSummary: Record<string, unknown>;
  readonly data: unknown;
}

/** 事务内提交上下文。 */
export interface NovelToolCommitContext extends NovelToolContext {
  readonly tx: Prisma.TransactionClient;
  readonly prepared: NovelToolPrepared | null;
}

/** 工具提交结果：下一状态、安全输出摘要与下一轮调度摘要。 */
export interface NovelToolCommitResult {
  readonly status: NovelRunStatus;
  readonly outputSummary: Record<string, unknown>;
  readonly stateSummary: NovelRunStateSummary;
}

/** 工具工作流定义。 */
export interface NovelToolWorkflow {
  readonly name: NovelToolName;
  readonly allowedFromStatus: readonly NovelRunStatus[];
  readonly inputSchema: JsonSchema;
  readonly successTransition: NovelRunStatus;
  readonly sideEffect: NovelToolSideEffect;
  readonly maxAttempts: number;
  readonly timeoutMs: number;
  readonly prepare?: (context: NovelToolContext) => Promise<NovelToolPrepared>;
  readonly commit: (
    context: NovelToolCommitContext,
  ) => Promise<NovelToolCommitResult> | NovelToolCommitResult;
}

const MAX_KNOWN_FACTS = 6;

function nextSummary(
  context: NovelToolContext,
  patch: Partial<NovelRunStateSummary> = {},
): NovelRunStateSummary {
  return {
    ...context.summary,
    openQuestions: [],
    nextAllowedTools: [],
    latestAnswer: null,
    lastActionSignature: context.signature,
    repeatCount: context.repeatCount,
    lastStepNo: context.stepNo,
    ...patch,
  };
}

/**
 * `ask_user`：只写待答问题，不写任何人物 / 世界观 / 大纲资料。
 */
const ASK_USER_WORKFLOW: NovelToolWorkflow = {
  name: 'ask_user',
  allowedFromStatus: ['running'],
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'string', minLength: 1, maxLength: 600 },
      options: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 60 },
        maxItems: 6,
      },
      finishReason: { type: 'null' },
    },
    required: ['question', 'options', 'finishReason'],
    additionalProperties: false,
  },
  successTransition: 'waiting_user',
  sideEffect: 'read_only',
  maxAttempts: 1,
  timeoutMs: 60_000,
  commit: (context) => {
    const question = context.action.input.question ?? '';
    const knownFacts =
      context.summary.latestAnswer === null
        ? context.summary.knownFacts
        : [...context.summary.knownFacts, context.summary.latestAnswer].slice(-MAX_KNOWN_FACTS);
    return {
      status: 'waiting_user',
      outputSummary: {
        kind: 'question',
        question,
        options: [...context.action.input.options],
      },
      stateSummary: nextSummary(context, {
        knownFacts,
        openQuestions: question === '' ? [] : [question],
      }),
    };
  },
};

/** `finish`：结束本轮问答；不写创作资料，也不产生作者确认门禁。 */
const FINISH_WORKFLOW: NovelToolWorkflow = {
  name: 'finish',
  allowedFromStatus: ['running'],
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'null' },
      options: { type: 'array', items: { type: 'string' }, maxItems: 0 },
      finishReason: { type: 'string', minLength: 1, maxLength: 120 },
    },
    required: ['question', 'options', 'finishReason'],
    additionalProperties: false,
  },
  successTransition: 'completed',
  sideEffect: 'read_only',
  maxAttempts: 1,
  timeoutMs: 60_000,
  commit: (context) => ({
    status: 'completed',
    outputSummary: {
      kind: 'finish',
      finishReason: context.action.input.finishReason ?? '',
    },
    stateSummary: nextSummary(context),
  }),
};

function conceptArtifactRef(
  artifactId: string,
  status: NovelStateArtifactRef['status'],
  revisionNo: number,
): NovelStateArtifactRef {
  return { artifactId, status, revisionNo };
}

function isPreparedConcept(data: unknown): data is PreparedConceptCandidate {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as PreparedConceptCandidate).runId === 'string' &&
    typeof (data as PreparedConceptCandidate).contentHash === 'string'
  );
}

function isPreparedWorld(data: unknown): data is PreparedWorldCandidate {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as PreparedWorldCandidate).runId === 'string' &&
    typeof (data as PreparedWorldCandidate).contentHash === 'string' &&
    typeof (data as PreparedWorldCandidate).conceptArtifactId === 'string'
  );
}

function isPreparedCharacters(data: unknown): data is PreparedCharactersCandidate {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as PreparedCharactersCandidate).runId === 'string' &&
    typeof (data as PreparedCharactersCandidate).contentHash === 'string' &&
    typeof (data as PreparedCharactersCandidate).worldArtifactId === 'string'
  );
}

function isPreparedPlot(data: unknown): data is PreparedPlotCandidate {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as PreparedPlotCandidate).runId === 'string' &&
    typeof (data as PreparedPlotCandidate).contentHash === 'string' &&
    typeof (data as PreparedPlotCandidate).charactersArtifactId === 'string'
  );
}

function isPreparedMasterOutline(data: unknown): data is PreparedMasterOutlineCandidate {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as PreparedMasterOutlineCandidate).runId === 'string' &&
    typeof (data as PreparedMasterOutlineCandidate).contentHash === 'string' &&
    typeof (data as PreparedMasterOutlineCandidate).plotArtifactId === 'string'
  );
}

function isPreparedVolumeOutline(data: unknown): data is PreparedVolumeOutlineCandidate {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as PreparedVolumeOutlineCandidate).runId === 'string' &&
    typeof (data as PreparedVolumeOutlineCandidate).contentHash === 'string' &&
    typeof (data as PreparedVolumeOutlineCandidate).masterOutlineArtifactId === 'string'
  );
}

function isPreparedChapterOutline(data: unknown): data is PreparedChapterOutlineCandidate {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as PreparedChapterOutlineCandidate).runId === 'string' &&
    typeof (data as PreparedChapterOutlineCandidate).contentHash === 'string' &&
    typeof (data as PreparedChapterOutlineCandidate).volumeOutlineArtifactId === 'string'
  );
}

/**
 * `concept.generate`：事务外调用 Concept Agent，事务内写 artifact / revision。
 *
 * 模型调用失败时不产生任何 artifact 或 revision；同一内容重复提交时幂等返回当前 revision。
 */
const CONCEPT_GENERATE_WORKFLOW: NovelToolWorkflow = {
  name: 'concept.generate',
  allowedFromStatus: ['running'],
  inputSchema: {
    type: 'object',
    properties: {
      focus: { type: ['string', 'null'], minLength: 1, maxLength: 2000 },
    },
    required: ['focus'],
    additionalProperties: false,
  },
  successTransition: 'queued',
  sideEffect: 'create_candidate',
  maxAttempts: 1,
  timeoutMs: 60_000,
  prepare: async (context) => {
    const prepared = await prepareConceptCandidate(context.db, {
      authorId: context.authorId,
      runId: context.runId,
      provider: context.provider,
      focus: context.action.input.focus,
      modelCallTimeoutMs: context.modelCallTimeoutMs,
    });
    return {
      outputSummary: {
        kind: 'concept_candidate',
        artifactId: prepared.artifactIdSnapshot,
        revisionNo: prepared.artifactRevisionSnapshot,
      },
      data: prepared,
    };
  },
  commit: async (context) => {
    if (!isPreparedConcept(context.prepared?.data)) {
      throw new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Concept 候选缺少已准备好的内容');
    }
    const result = await commitConceptCandidate(context.tx, {
      authorId: context.authorId,
      runId: context.runId,
      prepared: context.prepared.data,
    });
    const artifact = conceptArtifactRef(result.artifactId, result.status, result.revisionNo);
    return {
      status: 'queued',
      outputSummary: {
        kind: 'concept_candidate',
        artifactId: result.artifactId,
        status: result.status,
        revisionNo: result.revisionNo,
        deduplicated: result.deduplicated,
      },
      stateSummary: nextSummary(context, {
        conceptArtifact: artifact,
        artifactVersions: {
          ...context.summary.artifactVersions,
          concept: `${result.artifactId}:${result.revisionNo}`,
        },
      }),
    };
  },
};

/**
 * `world.generate`：事务外调用 World Agent，事务内写 world artifact / revision。
 *
 * 依赖由 `prepareWorldCandidate` / `commitWorldCandidate` 双重校验：
 * 没有 approved concept 或 concept 已变时返回 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
 * 同内容幂等、rejected 后可生成新 revision、approved 后拒绝。
 */
const WORLD_GENERATE_WORKFLOW: NovelToolWorkflow = {
  name: 'world.generate',
  allowedFromStatus: ['running'],
  inputSchema: {
    type: 'object',
    properties: {
      focus: { type: ['string', 'null'], minLength: 1, maxLength: 2000 },
    },
    required: ['focus'],
    additionalProperties: false,
  },
  successTransition: 'queued',
  sideEffect: 'create_candidate',
  maxAttempts: 1,
  timeoutMs: 60_000,
  prepare: async (context) => {
    const prepared = await prepareWorldCandidate(context.db, {
      authorId: context.authorId,
      runId: context.runId,
      provider: context.provider,
      focus: context.action.input.focus,
      modelCallTimeoutMs: context.modelCallTimeoutMs,
    });
    return {
      outputSummary: {
        kind: 'world_candidate',
        artifactId: prepared.artifactIdSnapshot,
        revisionNo: prepared.artifactRevisionSnapshot,
      },
      data: prepared,
    };
  },
  commit: async (context) => {
    if (!isPreparedWorld(context.prepared?.data)) {
      throw new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'World 候选缺少已准备好的内容');
    }
    const result = await commitWorldCandidate(context.tx, {
      authorId: context.authorId,
      runId: context.runId,
      prepared: context.prepared.data,
    });
    const artifact = conceptArtifactRef(result.artifactId, result.status, result.revisionNo);
    return {
      status: 'queued',
      outputSummary: {
        kind: 'world_candidate',
        artifactId: result.artifactId,
        status: result.status,
        revisionNo: result.revisionNo,
        deduplicated: result.deduplicated,
      },
      stateSummary: nextSummary(context, {
        worldArtifact: artifact,
        artifactVersions: {
          ...context.summary.artifactVersions,
          world: `${result.artifactId}:${result.revisionNo}`,
        },
      }),
    };
  },
};

/**
 * `characters.generate`：事务外调用 Characters Agent，事务内写 characters artifact / revision。
 *
 * 依赖由 `prepareCharactersCandidate` / `commitCharactersCandidate` 双重校验：
 * 没有 approved world（或 world 已变）时返回 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
 * 同内容幂等、rejected 后可生成新 revision、approved 后拒绝。
 */
const CHARACTERS_GENERATE_WORKFLOW: NovelToolWorkflow = {
  name: 'characters.generate',
  allowedFromStatus: ['running'],
  inputSchema: {
    type: 'object',
    properties: {
      focus: { type: ['string', 'null'], minLength: 1, maxLength: 2000 },
    },
    required: ['focus'],
    additionalProperties: false,
  },
  successTransition: 'queued',
  sideEffect: 'create_candidate',
  maxAttempts: 1,
  timeoutMs: 60_000,
  prepare: async (context) => {
    const prepared = await prepareCharactersCandidate(context.db, {
      authorId: context.authorId,
      runId: context.runId,
      provider: context.provider,
      focus: context.action.input.focus,
      modelCallTimeoutMs: context.modelCallTimeoutMs,
    });
    return {
      outputSummary: {
        kind: 'characters_candidate',
        artifactId: prepared.artifactIdSnapshot,
        revisionNo: prepared.artifactRevisionSnapshot,
      },
      data: prepared,
    };
  },
  commit: async (context) => {
    if (!isPreparedCharacters(context.prepared?.data)) {
      throw new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Characters 候选缺少已准备好的内容');
    }
    const result = await commitCharactersCandidate(context.tx, {
      authorId: context.authorId,
      runId: context.runId,
      prepared: context.prepared.data,
    });
    const artifact = conceptArtifactRef(result.artifactId, result.status, result.revisionNo);
    return {
      status: 'queued',
      outputSummary: {
        kind: 'characters_candidate',
        artifactId: result.artifactId,
        status: result.status,
        revisionNo: result.revisionNo,
        deduplicated: result.deduplicated,
      },
      stateSummary: nextSummary(context, {
        charactersArtifact: artifact,
        artifactVersions: {
          ...context.summary.artifactVersions,
          characters: `${result.artifactId}:${result.revisionNo}`,
        },
      }),
    };
  },
};

/**
 * `plot.generate`：事务外调用 Plot Agent，事务内写 plot artifact / revision。
 *
 * 依赖由 `preparePlotCandidate` / `commitPlotCandidate` 双重校验：
 * 没有 approved characters（或 characters / world / concept 已变）时返回
 * `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；同内容幂等、rejected 后可生成新 revision、
 * approved 后拒绝。输出只是主线 / 支线 / 伏笔候选，不创建 Work 或章节正文。
 */
const PLOT_GENERATE_WORKFLOW: NovelToolWorkflow = {
  name: 'plot.generate',
  allowedFromStatus: ['running'],
  inputSchema: {
    type: 'object',
    properties: {
      focus: { type: ['string', 'null'], minLength: 1, maxLength: 2000 },
    },
    required: ['focus'],
    additionalProperties: false,
  },
  successTransition: 'queued',
  sideEffect: 'create_candidate',
  maxAttempts: 1,
  timeoutMs: 60_000,
  prepare: async (context) => {
    const prepared = await preparePlotCandidate(context.db, {
      authorId: context.authorId,
      runId: context.runId,
      provider: context.provider,
      focus: context.action.input.focus,
      modelCallTimeoutMs: context.modelCallTimeoutMs,
    });
    return {
      outputSummary: {
        kind: 'plot_candidate',
        artifactId: prepared.artifactIdSnapshot,
        revisionNo: prepared.artifactRevisionSnapshot,
      },
      data: prepared,
    };
  },
  commit: async (context) => {
    if (!isPreparedPlot(context.prepared?.data)) {
      throw new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Plot 候选缺少已准备好的内容');
    }
    const result = await commitPlotCandidate(context.tx, {
      authorId: context.authorId,
      runId: context.runId,
      prepared: context.prepared.data,
    });
    const artifact = conceptArtifactRef(result.artifactId, result.status, result.revisionNo);
    return {
      status: 'queued',
      outputSummary: {
        kind: 'plot_candidate',
        artifactId: result.artifactId,
        status: result.status,
        revisionNo: result.revisionNo,
        deduplicated: result.deduplicated,
      },
      stateSummary: nextSummary(context, {
        plotArtifact: artifact,
        artifactVersions: {
          ...context.summary.artifactVersions,
          plot: `${result.artifactId}:${result.revisionNo}`,
        },
      }),
    };
  },
};

/**
 * `outline.master.generate`：事务外调用 Master Outline Agent，事务内写 artifact / revision。
 *
 * 依赖由 prepare / commit 双重校验：没有 approved plot 当前 revision 时返回
 * `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；同内容幂等、rejected 后可生成新 revision、
 * approved 后拒绝。输出只是全书结构候选，不创建 Work / Volume / Chapter 或正文。
 */
const MASTER_OUTLINE_GENERATE_WORKFLOW: NovelToolWorkflow = {
  name: 'outline.master.generate',
  allowedFromStatus: ['running'],
  inputSchema: {
    type: 'object',
    properties: {
      focus: { type: ['string', 'null'], minLength: 1, maxLength: 2000 },
    },
    required: ['focus'],
    additionalProperties: false,
  },
  successTransition: 'queued',
  sideEffect: 'create_candidate',
  maxAttempts: 1,
  timeoutMs: 60_000,
  prepare: async (context) => {
    const prepared = await prepareMasterOutlineCandidate(context.db, {
      authorId: context.authorId,
      runId: context.runId,
      provider: context.provider,
      focus: context.action.input.focus,
      modelCallTimeoutMs: context.modelCallTimeoutMs,
    });
    return {
      outputSummary: {
        kind: 'master_outline_candidate',
        artifactId: prepared.artifactIdSnapshot,
        revisionNo: prepared.artifactRevisionSnapshot,
      },
      data: prepared,
    };
  },
  commit: async (context) => {
    if (!isPreparedMasterOutline(context.prepared?.data)) {
      throw new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Master Outline 候选缺少已准备好的内容');
    }
    const result = await commitMasterOutlineCandidate(context.tx, {
      authorId: context.authorId,
      runId: context.runId,
      prepared: context.prepared.data,
    });
    const artifact = conceptArtifactRef(result.artifactId, result.status, result.revisionNo);
    return {
      status: 'queued',
      outputSummary: {
        kind: 'master_outline_candidate',
        artifactId: result.artifactId,
        status: result.status,
        revisionNo: result.revisionNo,
        deduplicated: result.deduplicated,
      },
      stateSummary: nextSummary(context, {
        masterOutlineArtifact: artifact,
        artifactVersions: {
          ...context.summary.artifactVersions,
          master_outline: `${result.artifactId}:${result.revisionNo}`,
        },
      }),
    };
  },
};

/**
 * `outline.volume.generate`：事务外调用 Volume Outline Agent，事务内写 artifact / revision。
 *
 * 依赖由 prepare / commit 双重校验：没有 approved master_outline 当前 revision 时返回
 * `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；同内容幂等、rejected 后可生成新 revision、
 * approved 后拒绝。
 */
const VOLUME_OUTLINE_GENERATE_WORKFLOW: NovelToolWorkflow = {
  name: 'outline.volume.generate',
  allowedFromStatus: ['running'],
  inputSchema: {
    type: 'object',
    properties: {
      focus: { type: ['string', 'null'], minLength: 1, maxLength: 2000 },
    },
    required: ['focus'],
    additionalProperties: false,
  },
  successTransition: 'queued',
  sideEffect: 'create_candidate',
  maxAttempts: 1,
  timeoutMs: 60_000,
  prepare: async (context) => {
    const prepared = await prepareVolumeOutlineCandidate(context.db, {
      authorId: context.authorId,
      runId: context.runId,
      provider: context.provider,
      focus: context.action.input.focus,
      modelCallTimeoutMs: context.modelCallTimeoutMs,
    });
    return {
      outputSummary: {
        kind: 'volume_outline_candidate',
        artifactId: prepared.artifactIdSnapshot,
        revisionNo: prepared.artifactRevisionSnapshot,
      },
      data: prepared,
    };
  },
  commit: async (context) => {
    if (!isPreparedVolumeOutline(context.prepared?.data)) {
      throw new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Volume Outline 候选缺少已准备好的内容');
    }
    const result = await commitVolumeOutlineCandidate(context.tx, {
      authorId: context.authorId,
      runId: context.runId,
      prepared: context.prepared.data,
    });
    const artifact = conceptArtifactRef(result.artifactId, result.status, result.revisionNo);
    return {
      status: 'queued',
      outputSummary: {
        kind: 'volume_outline_candidate',
        artifactId: result.artifactId,
        status: result.status,
        revisionNo: result.revisionNo,
        deduplicated: result.deduplicated,
      },
      stateSummary: nextSummary(context, {
        volumeOutlineArtifact: artifact,
        artifactVersions: {
          ...context.summary.artifactVersions,
          volume_outline: `${result.artifactId}:${result.revisionNo}`,
        },
      }),
    };
  },
};

/**
 * `outline.chapter.generate`：事务外调用 Chapter Outline Agent，事务内写 artifact / revision。
 *
 * 依赖由 prepare / commit 双重校验：没有 approved volume_outline 当前 revision 时返回
 * `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；同内容幂等、rejected 后可生成新 revision、
 * approved 后拒绝。输出只是章节结构候选，不创建正文。
 */
const CHAPTER_OUTLINE_GENERATE_WORKFLOW: NovelToolWorkflow = {
  name: 'outline.chapter.generate',
  allowedFromStatus: ['running'],
  inputSchema: {
    type: 'object',
    properties: {
      focus: { type: ['string', 'null'], minLength: 1, maxLength: 2000 },
    },
    required: ['focus'],
    additionalProperties: false,
  },
  successTransition: 'queued',
  sideEffect: 'create_candidate',
  maxAttempts: 1,
  timeoutMs: 60_000,
  prepare: async (context) => {
    const prepared = await prepareChapterOutlineCandidate(context.db, {
      authorId: context.authorId,
      runId: context.runId,
      provider: context.provider,
      focus: context.action.input.focus,
      modelCallTimeoutMs: context.modelCallTimeoutMs,
    });
    return {
      outputSummary: {
        kind: 'chapter_outline_candidate',
        artifactId: prepared.artifactIdSnapshot,
        revisionNo: prepared.artifactRevisionSnapshot,
      },
      data: prepared,
    };
  },
  commit: async (context) => {
    if (!isPreparedChapterOutline(context.prepared?.data)) {
      throw new WorkflowError('WORKFLOW_INTERNAL_ERROR', 'Chapter Outline 候选缺少已准备好的内容');
    }
    const result = await commitChapterOutlineCandidate(context.tx, {
      authorId: context.authorId,
      runId: context.runId,
      prepared: context.prepared.data,
    });
    const artifact = conceptArtifactRef(result.artifactId, result.status, result.revisionNo);
    return {
      status: 'queued',
      outputSummary: {
        kind: 'chapter_outline_candidate',
        artifactId: result.artifactId,
        status: result.status,
        revisionNo: result.revisionNo,
        deduplicated: result.deduplicated,
      },
      stateSummary: nextSummary(context, {
        chapterOutlineArtifact: artifact,
        artifactVersions: {
          ...context.summary.artifactVersions,
          chapter_outline: `${result.artifactId}:${result.revisionNo}`,
        },
      }),
    };
  },
};

/**
 * `artifact.request_approval`：把当前 draft revision 送入作者确认。
 *
 * 类型无关：真实类型从数据库读取，模型只提供 artifactId / revisionNo；
 * 不调用模型；run 状态由 Runtime 在同一事务中改为 waiting_approval。
 */
const REQUEST_APPROVAL_WORKFLOW: NovelToolWorkflow = {
  name: 'artifact.request_approval',
  allowedFromStatus: ['running'],
  inputSchema: {
    type: 'object',
    properties: {
      artifactId: { type: 'string', minLength: 1, maxLength: 64 },
      revisionNo: { type: 'integer', minimum: 1, maximum: 100000 },
    },
    required: ['artifactId', 'revisionNo'],
    additionalProperties: false,
  },
  successTransition: 'waiting_approval',
  sideEffect: 'read_only',
  maxAttempts: 1,
  timeoutMs: 60_000,
  commit: async (context) => {
    const artifactId = context.action.input.artifactId;
    const revisionNo = context.action.input.revisionNo;
    if (artifactId === null || revisionNo === null) {
      throw new WorkflowError('WORKFLOW_INTERNAL_ERROR', '审批请求缺少 artifactId / revisionNo');
    }
    const result = await commitArtifactApprovalInTx(context.tx, {
      authorId: context.authorId,
      runId: context.runId,
      artifactId,
      revisionNo,
      expectedRunVersion: context.runStateVersion,
    });
    const artifact = conceptArtifactRef(result.artifactId, 'pending_approval', result.revisionNo);
    return {
      status: 'waiting_approval',
      outputSummary: {
        kind: 'approval_requested',
        artifactId: result.artifactId,
        artifactType: result.artifactType,
        revisionNo: result.revisionNo,
      },
      stateSummary: nextSummary(context, {
        ...(result.artifactType === 'concept'
          ? { conceptArtifact: artifact }
          : result.artifactType === 'world'
            ? { worldArtifact: artifact }
            : result.artifactType === 'characters'
              ? { charactersArtifact: artifact }
              : result.artifactType === 'plot'
                ? { plotArtifact: artifact }
                : result.artifactType === 'master_outline'
                  ? { masterOutlineArtifact: artifact }
                  : result.artifactType === 'volume_outline'
                    ? { volumeOutlineArtifact: artifact }
                    : { chapterOutlineArtifact: artifact }),
      }),
    };
  },
};

/** C1-B-A2 / C1-B-B1-B1 / C1-B-B2-B / C1-B-B3-B / C1-B-C-D 工具白名单（顺序稳定）。 */
export const NOVEL_TOOL_WORKFLOWS: Readonly<Record<NovelToolName, NovelToolWorkflow>> = {
  ask_user: ASK_USER_WORKFLOW,
  'concept.generate': CONCEPT_GENERATE_WORKFLOW,
  'world.generate': WORLD_GENERATE_WORKFLOW,
  'characters.generate': CHARACTERS_GENERATE_WORKFLOW,
  'plot.generate': PLOT_GENERATE_WORKFLOW,
  'outline.master.generate': MASTER_OUTLINE_GENERATE_WORKFLOW,
  'outline.volume.generate': VOLUME_OUTLINE_GENERATE_WORKFLOW,
  'outline.chapter.generate': CHAPTER_OUTLINE_GENERATE_WORKFLOW,
  'artifact.request_approval': REQUEST_APPROVAL_WORKFLOW,
  finish: FINISH_WORKFLOW,
};

/** 按名称取工具工作流；未知名称返回 null（Runtime 用稳定错误码失败）。 */
export function getNovelToolWorkflow(name: string): NovelToolWorkflow | null {
  return Object.prototype.hasOwnProperty.call(NOVEL_TOOL_WORKFLOWS, name)
    ? NOVEL_TOOL_WORKFLOWS[name as NovelToolName]
    : null;
}
