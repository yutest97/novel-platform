/**
 * C1-B-C-B：Volume Outline 候选服务层（内部服务，不暴露 HTTP）。
 *
 * 状态机与其他故事候选共用 generic artifact 域：
 *
 *   Volume Outline Agent 输出 → 新 volume_outline artifact revision → 申请作者确认
 *   → 作者批准 / 拒绝 → 批准版本成为后续阶段的唯一可依赖版本
 *
 * 依赖门禁：
 * - 必须先有**已批准**的 master_outline 当前 revision；
 * - master_outline revision 自身依赖同一 run / author 的 approved plot 当前 revision，
 *   plot → characters → world → concept 的链在 prepare 阶段沿 approved revision 校验一次；
 * - volume_outline revision 在数据库层只记录 master_outline artifact id / revision，不复制整条依赖链；
 * - 只读 approved current revision，不读取 draft / rejected / pending_approval；
 * - volume_outline approved 后终止，不可继续生成；rejected 后可以生成下一 revision。
 *
 * 边界：Agent 只产出严格 Schema 的结构化候选，不碰数据库、不自动采纳、
 * 不创建 Work / 章节大纲 / Story Bible / 正式 Entity；旧 Worker 晚返回时用
 * run.state_version + artifact.current_revision 双 fence，只保留脱敏遥测。
 */

import { randomUUID } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';

import { AgentInputInvalidError, AgentRunner } from '../agent.js';
import { ModelProviderError, type ModelProvider } from '../model-types.js';
import {
  assertArtifactRevisionIdentity,
  contentHashOf,
  errorCodeOf,
  failedCallMetadata,
  isActiveRunStatus,
  lockArtifact,
  lockRun,
  normalizeDecision,
  normalizeExpectedVersion,
  normalizeLookupUuid,
  normalizeRevisionNo,
  normalizeRunUuid,
  recordAgentCall,
  statusOf,
  type NovelArtifactDecisionValue,
} from './artifact-support.js';
import {
  NOVEL_VOLUME_OUTLINE_AGENT,
  NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION,
  runNovelVolumeOutline,
  type NovelVolumeOutlineInput,
  type NovelVolumeOutlineOutput,
} from './volume-outline-agent.js';
import { type NovelConceptOutput, validateNovelConceptOutput } from './concept-agent.js';
import { type NovelCharactersOutput, validateNovelCharactersOutput } from './characters-agent.js';
import {
  type NovelMasterOutlineOutput,
  validateNovelMasterOutlineOutput,
} from './master-outline-agent.js';
import { type NovelPlotOutput, validateNovelPlotOutput } from './plot-agent.js';
import { isNovelTerminalStatus, parseNovelStateSummary } from './types.js';
import { type NovelWorldOutput, validateNovelWorldOutput } from './world-agent.js';

export const NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE = 'volume_outline';

/** typed reader 只允许读取 volume_outline artifact / revision。 */
const VOLUME_OUTLINE_READER_IDENTITY = {
  artifactType: NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE,
  schemaVersion: NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION,
  sourceAgent: NOVEL_VOLUME_OUTLINE_AGENT.name,
} as const;

/** 未接 Runtime 前的模型调用硬超时（毫秒）。 */
const DEFAULT_VOLUME_OUTLINE_CALL_TIMEOUT_MS = 60_000;

/** 允许生成 / 申请确认的 run 状态（终态与 waiting_approval 不允许）。 */
const VOLUME_OUTLINE_ACTIVE_RUN_STATUSES = ['queued', 'running', 'waiting_user'] as const;

export interface NovelVolumeOutlineArtifactView {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: ReturnType<typeof statusOf>;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly schemaVersion: string;
  readonly content: NovelVolumeOutlineOutput;
  readonly sourceAgent: string;
  readonly sourceAgentVersion: string;
  /** volume_outline revision 依赖的已批准 master_outline artifact / revision。 */
  readonly masterOutlineArtifactId: string;
  readonly masterOutlineRevisionNo: number;
  readonly decision: {
    readonly value: NovelArtifactDecisionValue;
    readonly decidedAt: string;
  } | null;
}

export interface CreateVolumeOutlineCandidateInput {
  readonly authorId: string;
  readonly runId: unknown;
  readonly sourceStepId?: unknown;
  readonly provider: ModelProvider;
  /** 可选的本轮作者重点；缺省沿用最近一次回答。 */
  readonly focus?: string | null;
  /** 仅测试注入；生产默认 60 秒硬超时。 */
  readonly modelCallTimeoutMs?: number;
}

/**
 * 模型调用前快照 + 已通过校验的候选内容。
 *
 * 只含安全摘要、内容哈希、调用前观察到的版本号与 approved master_outline 依赖，
 * 不携带 prompt / 原始响应 / Key。
 */
export interface PreparedVolumeOutlineCandidate {
  readonly runId: string;
  readonly runStateVersion: number;
  readonly artifactIdSnapshot: string | null;
  readonly artifactStatusSnapshot: string | null;
  readonly artifactRevisionSnapshot: number | null;
  readonly masterOutlineArtifactId: string;
  readonly masterOutlineRevisionNo: number;
  readonly sourceStepId: string | null;
  readonly content: NovelVolumeOutlineOutput;
  readonly contentHash: string;
}

export interface CommitVolumeOutlineCandidateInput {
  readonly authorId: string;
  readonly runId: unknown;
  readonly prepared: PreparedVolumeOutlineCandidate;
}

export interface CreateVolumeOutlineCandidateResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: ReturnType<typeof statusOf>;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly masterOutlineArtifactId: string;
  readonly masterOutlineRevisionNo: number;
  readonly deduplicated: boolean;
}

export interface RequestVolumeOutlineApprovalInput {
  readonly authorId: string;
  readonly runId: unknown;
  readonly artifactId: unknown;
  readonly revisionNo: unknown;
  readonly expectedRunVersion: unknown;
}

export interface VolumeOutlineApprovalResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly revisionNo: number;
  readonly status: 'pending_approval';
  readonly runVersion: number;
}

export interface DecideVolumeOutlineArtifactInput extends RequestVolumeOutlineApprovalInput {
  readonly decision: unknown;
}

export interface VolumeOutlineDecisionResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly revisionNo: number;
  readonly decision: NovelArtifactDecisionValue;
  readonly status: ReturnType<typeof statusOf>;
  readonly decidedAt: string;
  readonly runVersion: number;
  readonly deduplicated: boolean;
}

interface ApprovedVolumeChain {
  readonly masterOutlineArtifactId: string;
  readonly masterOutlineRevisionNo: number;
  readonly masterOutlineContent: NovelMasterOutlineOutput;
  readonly plotArtifactId: string;
  readonly plotRevisionNo: number;
  readonly plotContent: NovelPlotOutput;
  readonly charactersArtifactId: string;
  readonly charactersRevisionNo: number;
  readonly charactersContent: NovelCharactersOutput;
  readonly worldArtifactId: string;
  readonly worldRevisionNo: number;
  readonly worldContent: NovelWorldOutput;
  readonly conceptArtifactId: string;
  readonly conceptRevisionNo: number;
  readonly conceptContent: NovelConceptOutput;
}

function isVolumeOutlineActiveRunStatus(status: string): boolean {
  return isActiveRunStatus(status, VOLUME_OUTLINE_ACTIVE_RUN_STATUSES);
}

/**
 * 只读 approved master_outline 当前 revision，并沿它的依赖链验证
 * plot → characters → world → concept。
 *
 * 任何缺失 / stale / 间接依赖不成立都统一 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`，
 * 不泄露其它作者或其它 run 的资源是否存在。
 */
async function loadApprovedChain(
  db: PrismaClient | Prisma.TransactionClient,
  runId: string,
  authorId: string,
): Promise<ApprovedVolumeChain> {
  const masterArtifact = await db.novelArtifact.findFirst({
    where: {
      runId,
      authorId,
      artifactType: 'master_outline',
      status: 'approved',
    },
    select: { id: true, currentRevision: true },
  });
  if (masterArtifact === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  const masterRevision = await db.novelArtifactRevision.findUnique({
    where: {
      artifactId_revisionNo: {
        artifactId: masterArtifact.id,
        revisionNo: masterArtifact.currentRevision,
      },
    },
    select: {
      revisionNo: true,
      content: true,
      dependsOnArtifactId: true,
      dependsOnRevisionNo: true,
    },
  });
  if (masterRevision === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }
  const plotArtifactId = masterRevision.dependsOnArtifactId;
  const plotRevisionNo = masterRevision.dependsOnRevisionNo;
  if (plotArtifactId === null || plotRevisionNo === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  // master_outline 自身必须仍依赖同一 run / author 的 approved plot 当前 revision。
  const plotArtifact = await db.novelArtifact.findFirst({
    where: {
      id: plotArtifactId,
      runId,
      authorId,
      artifactType: 'plot',
      status: 'approved',
    },
    select: { currentRevision: true },
  });
  if (plotArtifact === null || plotArtifact.currentRevision !== plotRevisionNo) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  const plotRevision = await db.novelArtifactRevision.findUnique({
    where: {
      artifactId_revisionNo: { artifactId: plotArtifactId, revisionNo: plotRevisionNo },
    },
    select: {
      content: true,
      dependsOnArtifactId: true,
      dependsOnRevisionNo: true,
    },
  });
  if (plotRevision === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }
  const charactersArtifactId = plotRevision.dependsOnArtifactId;
  const charactersRevisionNo = plotRevision.dependsOnRevisionNo;
  if (charactersArtifactId === null || charactersRevisionNo === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  // plot 自身必须仍依赖同一 run / author 的 approved characters 当前 revision。
  const charactersArtifact = await db.novelArtifact.findFirst({
    where: {
      id: charactersArtifactId,
      runId,
      authorId,
      artifactType: 'characters',
      status: 'approved',
    },
    select: { currentRevision: true },
  });
  if (charactersArtifact === null || charactersArtifact.currentRevision !== charactersRevisionNo) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  const charactersRevision = await db.novelArtifactRevision.findUnique({
    where: {
      artifactId_revisionNo: {
        artifactId: charactersArtifactId,
        revisionNo: charactersRevisionNo,
      },
    },
    select: {
      content: true,
      dependsOnArtifactId: true,
      dependsOnRevisionNo: true,
    },
  });
  if (charactersRevision === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }
  const worldArtifactId = charactersRevision.dependsOnArtifactId;
  const worldRevisionNo = charactersRevision.dependsOnRevisionNo;
  if (worldArtifactId === null || worldRevisionNo === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  // characters 自身必须仍依赖同一 run / author 的 approved world 当前 revision。
  const worldArtifact = await db.novelArtifact.findFirst({
    where: {
      id: worldArtifactId,
      runId,
      authorId,
      artifactType: 'world',
      status: 'approved',
    },
    select: { currentRevision: true },
  });
  if (worldArtifact === null || worldArtifact.currentRevision !== worldRevisionNo) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  const worldRevision = await db.novelArtifactRevision.findUnique({
    where: {
      artifactId_revisionNo: { artifactId: worldArtifactId, revisionNo: worldRevisionNo },
    },
    select: {
      content: true,
      dependsOnArtifactId: true,
      dependsOnRevisionNo: true,
    },
  });
  if (worldRevision === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }
  const conceptArtifactId = worldRevision.dependsOnArtifactId;
  const conceptRevisionNo = worldRevision.dependsOnRevisionNo;
  if (conceptArtifactId === null || conceptRevisionNo === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  // world 自身必须仍依赖同一 run / author 的 approved concept 当前 revision。
  const conceptArtifact = await db.novelArtifact.findFirst({
    where: {
      id: conceptArtifactId,
      runId,
      authorId,
      artifactType: 'concept',
      status: 'approved',
    },
    select: { currentRevision: true },
  });
  if (conceptArtifact === null || conceptArtifact.currentRevision !== conceptRevisionNo) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  const conceptRevision = await db.novelArtifactRevision.findUnique({
    where: {
      artifactId_revisionNo: {
        artifactId: conceptArtifactId,
        revisionNo: conceptRevisionNo,
      },
    },
    select: { content: true },
  });
  if (conceptRevision === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  // 只读 approved 内容，并通过既有语义校验重建强类型对象：
  // 数据库里任何额外字段（例如历史 secret）都不会进入模型输入。
  const conceptContent = validateNovelConceptOutput(conceptRevision.content);
  const worldContent = validateNovelWorldOutput(worldRevision.content);
  const charactersContent = validateNovelCharactersOutput(charactersRevision.content);
  const allowedCharacterKeys = charactersContent.characters.map(
    (character) => character.characterKey,
  );
  const plotContent = validateNovelPlotOutput(plotRevision.content, allowedCharacterKeys);
  const masterOutlineContent = validateNovelMasterOutlineOutput(
    masterRevision.content,
    allowedCharacterKeys,
  );

  return {
    masterOutlineArtifactId: masterArtifact.id,
    masterOutlineRevisionNo: masterRevision.revisionNo,
    masterOutlineContent,
    plotArtifactId,
    plotRevisionNo,
    plotContent,
    charactersArtifactId,
    charactersRevisionNo,
    charactersContent,
    worldArtifactId,
    worldRevisionNo,
    worldContent,
    conceptArtifactId,
    conceptRevisionNo,
    conceptContent,
  };
}

/**
 * 调用 Volume Outline Agent 并强制经过 Schema + 语义校验。
 *
 * 硬超时只影响本次 attempt（`MODEL_TIMEOUT`），不会泄漏 prompt / 原始响应。
 */
async function callVolumeOutlineAgent(
  provider: ModelProvider,
  input: NovelVolumeOutlineInput,
  timeoutMs: number,
): Promise<{
  readonly output: NovelVolumeOutlineOutput;
  readonly provider: string;
  readonly model: string;
  readonly usage: { readonly promptTokens: number; readonly completionTokens: number };
  readonly latencyMs: number;
}> {
  const runner = new AgentRunner(provider);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ModelProviderError('MODEL_TIMEOUT', '模型调用超时', { retryable: true }));
    }, timeoutMs);
  });
  try {
    const result = await Promise.race([
      runNovelVolumeOutline(runner, input, { signal: controller.signal, temperature: 0 }),
      timeout,
    ]);
    return {
      output: result.output,
      provider: result.provider,
      model: result.model,
      usage: result.usage,
      latencyMs: result.latencyMs,
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * 模型调用阶段：只读快照（含 approved master_outline 依赖链）+ 实际模型调用 +
 * 立即写脱敏遥测。
 *
 * 不开启长事务；返回的 `PreparedVolumeOutlineCandidate` 供 Runtime 在单步事务里提交，
 * 或由 `createVolumeOutlineCandidate` 直接复用。
 */
export async function prepareVolumeOutlineCandidate(
  db: PrismaClient,
  input: CreateVolumeOutlineCandidateInput,
): Promise<PreparedVolumeOutlineCandidate> {
  const runId = normalizeRunUuid(input.runId);
  const sourceStepId =
    input.sourceStepId === undefined || input.sourceStepId === null
      ? null
      : normalizeRunUuid(input.sourceStepId);

  if (
    typeof input.provider?.name !== 'string' ||
    typeof input.provider?.generateJson !== 'function'
  ) {
    throw new AuthError('VALIDATION_FAILED', 'provider 不合法');
  }
  const timeoutMs =
    typeof input.modelCallTimeoutMs === 'number' &&
    Number.isInteger(input.modelCallTimeoutMs) &&
    input.modelCallTimeoutMs > 0
      ? input.modelCallTimeoutMs
      : DEFAULT_VOLUME_OUTLINE_CALL_TIMEOUT_MS;

  const focus =
    typeof input.focus === 'string' && input.focus.trim() !== '' ? input.focus.trim() : null;
  if (focus !== null && focus.length > 2000) {
    throw new AuthError('VALIDATION_FAILED', 'focus 最多 2000 字');
  }

  // 1) 调用前快照：只读，不持有长事务。
  const run = await db.novelRun.findFirst({
    where: { id: runId, authorId: input.authorId },
    select: {
      id: true,
      status: true,
      stateVersion: true,
      requestText: true,
      stateSummary: true,
    },
  });
  if (run === null) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }
  if (isNovelTerminalStatus(run.status) || !isVolumeOutlineActiveRunStatus(run.status)) {
    throw new AuthError('NOVEL_RUN_INVALID_STATE');
  }

  const snapshot = await db.novelArtifact.findUnique({
    where: {
      runId_artifactType: { runId, artifactType: NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE },
    },
    select: { id: true, status: true, currentRevision: true },
  });
  if (snapshot?.status === 'approved') {
    throw new AuthError('NOVEL_ARTIFACT_ALREADY_APPROVED');
  }
  if (snapshot?.status === 'pending_approval') {
    throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
  }

  if (sourceStepId !== null) {
    const step = await db.novelRunStep.findFirst({
      where: { id: sourceStepId, runId },
      select: { id: true },
    });
    if (step === null) {
      throw new AuthError('VALIDATION_FAILED', 'sourceStepId 不属于该运行');
    }
  }

  // 2) 依赖门禁：没有 approved master_outline（或它的上游链路失效时）不调用模型。
  const chain = await loadApprovedChain(db, runId, input.authorId);

  // 3) 实际模型调用 + 立即写入脱敏调用遥测（与业务提交解耦）。
  const summary = parseNovelStateSummary(run.stateSummary);
  const modelInput: NovelVolumeOutlineInput = {
    requestText: run.requestText,
    authorFocus: focus ?? summary.latestAnswer,
    sourceRevisions: {
      concept: {
        artifactId: chain.conceptArtifactId,
        revisionNo: chain.conceptRevisionNo,
        content: chain.conceptContent,
      },
      world: {
        artifactId: chain.worldArtifactId,
        revisionNo: chain.worldRevisionNo,
        content: chain.worldContent,
      },
      characters: {
        artifactId: chain.charactersArtifactId,
        revisionNo: chain.charactersRevisionNo,
        content: chain.charactersContent,
      },
      plot: {
        artifactId: chain.plotArtifactId,
        revisionNo: chain.plotRevisionNo,
        content: chain.plotContent,
      },
      master_outline: {
        artifactId: chain.masterOutlineArtifactId,
        revisionNo: chain.masterOutlineRevisionNo,
        content: chain.masterOutlineContent,
      },
    },
  };

  const callId = randomUUID();
  let metadata: {
    readonly provider: string;
    readonly model: string;
    readonly usage: { readonly promptTokens: number; readonly completionTokens: number };
    readonly latencyMs: number;
  };
  let content: NovelVolumeOutlineOutput;
  try {
    const result = await callVolumeOutlineAgent(input.provider, modelInput, timeoutMs);
    metadata = {
      provider: result.provider,
      model: result.model,
      usage: result.usage,
      latencyMs: result.latencyMs,
    };
    content = result.output;
    await recordAgentCall(db, {
      id: callId,
      runId,
      stepId: sourceStepId,
      agentName: NOVEL_VOLUME_OUTLINE_AGENT.name,
      agentVersion: NOVEL_VOLUME_OUTLINE_AGENT.promptVersion,
      ...metadata,
      success: true,
      errorCode: null,
    });
  } catch (error) {
    if (error instanceof AgentInputInvalidError) {
      // 输入不合法时 Provider 未被调用，不写遥测。
      throw error;
    }
    const failed = failedCallMetadata(error, input.provider, NOVEL_VOLUME_OUTLINE_AGENT);
    await recordAgentCall(db, {
      id: callId,
      runId,
      stepId: sourceStepId,
      agentName: NOVEL_VOLUME_OUTLINE_AGENT.name,
      agentVersion: NOVEL_VOLUME_OUTLINE_AGENT.promptVersion,
      provider: failed.provider,
      model: failed.model,
      usage: failed.usage,
      latencyMs: failed.latencyMs,
      success: false,
      errorCode: errorCodeOf(error),
    });
    throw error;
  }

  return {
    runId,
    runStateVersion: run.stateVersion,
    artifactIdSnapshot: snapshot?.id ?? null,
    artifactStatusSnapshot: snapshot?.status ?? null,
    artifactRevisionSnapshot: snapshot?.currentRevision ?? null,
    masterOutlineArtifactId: chain.masterOutlineArtifactId,
    masterOutlineRevisionNo: chain.masterOutlineRevisionNo,
    sourceStepId,
    content,
    contentHash: contentHashOf(content),
  };
}

/**
 * 业务提交阶段：run + volume_outline artifact 双锁，重新校验调用前快照与
 * master_outline 依赖后写 revision。
 *
 * 必须由调用方在**包含 step / run 更新的同一事务**里执行。
 */
export async function commitVolumeOutlineCandidate(
  tx: Prisma.TransactionClient,
  input: CommitVolumeOutlineCandidateInput,
): Promise<CreateVolumeOutlineCandidateResult> {
  const runId = normalizeRunUuid(input.runId);
  const prepared = input.prepared;
  if (prepared.runId !== runId) {
    throw new AuthError('VALIDATION_FAILED', 'prepared 与 runId 不一致');
  }

  const lockedRun = await lockRun(tx, runId, input.authorId);
  if (lockedRun === null) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }
  if (
    isNovelTerminalStatus(lockedRun.status) ||
    !isVolumeOutlineActiveRunStatus(lockedRun.status)
  ) {
    throw new AuthError('NOVEL_RUN_INVALID_STATE');
  }

  const existing = await lockArtifact(tx, runId, NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE);
  if (existing?.status === 'approved') {
    throw new AuthError('NOVEL_ARTIFACT_ALREADY_APPROVED');
  }
  if (existing?.status === 'pending_approval') {
    throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
  }
  if (lockedRun.state_version !== prepared.runStateVersion) {
    throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
  }

  // 提交阶段再次确认依赖仍是同一个 approved master_outline 当前 revision；
  // 上游 revision 均不可变，其更早依赖链在 prepare 阶段已校验。
  const masterOutline = await tx.novelArtifact.findFirst({
    where: {
      runId,
      authorId: input.authorId,
      artifactType: 'master_outline',
      status: 'approved',
    },
    select: { id: true, currentRevision: true },
  });
  if (
    masterOutline === null ||
    masterOutline.id !== prepared.masterOutlineArtifactId ||
    masterOutline.currentRevision !== prepared.masterOutlineRevisionNo
  ) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  if (existing !== null) {
    const currentRevision = await tx.novelArtifactRevision.findUnique({
      where: {
        artifactId_revisionNo: {
          artifactId: existing.id,
          revisionNo: existing.current_revision,
        },
      },
      select: { content: true },
    });

    // 同内容幂等：旧 Worker 晚返回相同内容时返回现有 revision，不覆盖状态。
    if (
      existing.status === 'draft' &&
      currentRevision !== null &&
      contentHashOf(currentRevision.content) === prepared.contentHash
    ) {
      return {
        artifactId: existing.id,
        runId,
        status: statusOf(existing.status),
        currentRevision: existing.current_revision,
        revisionNo: existing.current_revision,
        masterOutlineArtifactId: prepared.masterOutlineArtifactId,
        masterOutlineRevisionNo: prepared.masterOutlineRevisionNo,
        deduplicated: true,
      };
    }

    if (
      prepared.artifactIdSnapshot === null ||
      prepared.artifactIdSnapshot !== existing.id ||
      prepared.artifactStatusSnapshot !== existing.status ||
      prepared.artifactRevisionSnapshot !== existing.current_revision
    ) {
      throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
    }
  } else if (prepared.artifactIdSnapshot !== null) {
    throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
  }

  const jsonContent = prepared.content as unknown as Prisma.InputJsonValue;
  const dependency = {
    dependsOnArtifactId: prepared.masterOutlineArtifactId,
    dependsOnRevisionNo: prepared.masterOutlineRevisionNo,
  };
  if (existing === null) {
    const artifactId = randomUUID();
    await tx.novelArtifact.create({
      data: {
        id: artifactId,
        runId,
        authorId: input.authorId,
        workId: null,
        artifactType: NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE,
        status: 'draft',
        currentRevision: 1,
      },
    });
    await tx.novelArtifactRevision.create({
      data: {
        artifactId,
        runId,
        authorId: input.authorId,
        revisionNo: 1,
        schemaVersion: NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION,
        content: jsonContent,
        sourceAgent: NOVEL_VOLUME_OUTLINE_AGENT.name,
        sourceAgentVersion: NOVEL_VOLUME_OUTLINE_AGENT.promptVersion,
        sourceStepId: prepared.sourceStepId,
        ...dependency,
      },
    });
    return {
      artifactId,
      runId,
      status: 'draft' as const,
      currentRevision: 1,
      revisionNo: 1,
      masterOutlineArtifactId: prepared.masterOutlineArtifactId,
      masterOutlineRevisionNo: prepared.masterOutlineRevisionNo,
      deduplicated: false,
    };
  }

  const nextRevision = existing.current_revision + 1;
  await tx.novelArtifactRevision.create({
    data: {
      artifactId: existing.id,
      runId,
      authorId: input.authorId,
      revisionNo: nextRevision,
      schemaVersion: NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION,
      content: jsonContent,
      sourceAgent: NOVEL_VOLUME_OUTLINE_AGENT.name,
      sourceAgentVersion: NOVEL_VOLUME_OUTLINE_AGENT.promptVersion,
      sourceStepId: prepared.sourceStepId,
      ...dependency,
    },
  });
  await tx.novelArtifact.update({
    where: { id: existing.id },
    data: { currentRevision: nextRevision, status: 'draft' },
  });
  return {
    artifactId: existing.id,
    runId,
    status: 'draft' as const,
    currentRevision: nextRevision,
    revisionNo: nextRevision,
    masterOutlineArtifactId: prepared.masterOutlineArtifactId,
    masterOutlineRevisionNo: prepared.masterOutlineRevisionNo,
    deduplicated: false,
  };
}

/**
 * 生成新的 Volume Outline 候选 revision。
 *
 * 幂等：与当前 draft revision 内容一致时不新增 revision，返回 `deduplicated: true`。
 * Fence：模型调用前后各校验一次 run / artifact / master_outline 依赖。
 */
export async function createVolumeOutlineCandidate(
  db: PrismaClient,
  input: CreateVolumeOutlineCandidateInput,
): Promise<CreateVolumeOutlineCandidateResult> {
  const prepared = await prepareVolumeOutlineCandidate(db, input);
  return db.$transaction((tx) => commitVolumeOutlineCandidate(tx, { ...input, prepared }));
}

/**
 * 申请确认的业务提交：draft → pending_approval。
 *
 * 不在此处更新 run 状态：Runtime 会在包含 step 的同一事务里把 run
 * 置为 `waiting_approval`，避免 Runtime 与 API 出现两套状态迁移。
 */
export async function commitVolumeOutlineApproval(
  tx: Prisma.TransactionClient,
  input: RequestVolumeOutlineApprovalInput,
): Promise<VolumeOutlineApprovalResult> {
  const runId = normalizeLookupUuid(input.runId);
  const artifactId = normalizeLookupUuid(input.artifactId);
  const revisionNo = normalizeRevisionNo(input.revisionNo);
  const expectedRunVersion = normalizeExpectedVersion(input.expectedRunVersion);

  const lockedRun = await lockRun(tx, runId, input.authorId);
  if (lockedRun === null) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }
  if (
    isNovelTerminalStatus(lockedRun.status) ||
    !isVolumeOutlineActiveRunStatus(lockedRun.status)
  ) {
    throw new AuthError('NOVEL_RUN_INVALID_STATE');
  }

  const artifact = await lockArtifact(tx, runId, NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE);
  if (artifact === null || artifact.id !== artifactId) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }
  if (artifact.status === 'approved') {
    throw new AuthError('NOVEL_ARTIFACT_ALREADY_APPROVED');
  }
  if (artifact.status !== 'draft') {
    throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
  }
  if (artifact.current_revision !== revisionNo) {
    throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
  }
  if (lockedRun.state_version !== expectedRunVersion) {
    throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
  }

  const revision = await tx.novelArtifactRevision.findUnique({
    where: {
      artifactId_revisionNo: { artifactId, revisionNo },
    },
    select: { id: true },
  });
  if (revision === null) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }

  await tx.novelArtifact.update({
    where: { id: artifactId },
    data: { status: 'pending_approval' },
  });
  return {
    artifactId,
    runId,
    revisionNo,
    status: 'pending_approval' as const,
    runVersion: lockedRun.state_version + 1,
  };
}

/** 申请作者确认：draft → pending_approval，run → waiting_approval。 */
export async function requestVolumeOutlineApproval(
  db: PrismaClient,
  input: RequestVolumeOutlineApprovalInput,
): Promise<VolumeOutlineApprovalResult> {
  return db.$transaction(async (tx) => {
    const result = await commitVolumeOutlineApproval(tx, input);
    await tx.novelRun.update({
      where: { id: result.runId },
      data: {
        status: 'waiting_approval',
        stateVersion: result.runVersion,
        lockedBy: null,
        leaseUntil: null,
        heartbeatAt: null,
      },
    });
    return result;
  });
}

/**
 * 作者决定：pending_approval → approved / rejected，run → queued。
 *
 * - 同一 revision 同一决定幂等；
 * - 同一 revision 不同决定 → `NOVEL_ARTIFACT_ALREADY_DECIDED`；
 * - stale revision / run 版本冲突 → 稳定错误码。
 */
export async function decideVolumeOutlineArtifact(
  db: PrismaClient,
  input: DecideVolumeOutlineArtifactInput,
): Promise<VolumeOutlineDecisionResult> {
  const runId = normalizeLookupUuid(input.runId);
  const artifactId = normalizeLookupUuid(input.artifactId);
  const revisionNo = normalizeRevisionNo(input.revisionNo);
  const expectedRunVersion = normalizeExpectedVersion(input.expectedRunVersion);
  const decision = normalizeDecision(input.decision);

  return db.$transaction((tx) =>
    decideVolumeOutlineArtifactInTx(tx, {
      authorId: input.authorId,
      runId,
      artifactId,
      revisionNo,
      expectedRunVersion,
      decision,
    }),
  );
}

/** 已归一化输入的作者决定；供后续 Runtime 在同一事务内按类型分派。 */
export interface DecideVolumeOutlineArtifactTxInput {
  readonly authorId: string;
  readonly runId: string;
  readonly artifactId: string;
  readonly revisionNo: number;
  readonly expectedRunVersion: number;
  readonly decision: NovelArtifactDecisionValue;
}

export async function decideVolumeOutlineArtifactInTx(
  tx: Prisma.TransactionClient,
  input: DecideVolumeOutlineArtifactTxInput,
): Promise<VolumeOutlineDecisionResult> {
  const { runId, artifactId, revisionNo, expectedRunVersion, decision } = input;

  const lockedRun = await lockRun(tx, runId, input.authorId);
  if (lockedRun === null) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }

  const artifact = await lockArtifact(tx, runId, NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE);
  if (artifact === null || artifact.id !== artifactId) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }

  const existingDecision = await tx.novelArtifactDecision.findUnique({
    where: {
      artifactId_revisionNo: { artifactId, revisionNo },
    },
    select: { decision: true, decidedAt: true },
  });
  if (existingDecision !== null) {
    if (existingDecision.decision !== decision) {
      throw new AuthError('NOVEL_ARTIFACT_ALREADY_DECIDED');
    }
    return {
      artifactId,
      runId,
      revisionNo,
      decision,
      status: statusOf(artifact.status),
      decidedAt: existingDecision.decidedAt.toISOString(),
      runVersion: lockedRun.state_version,
      deduplicated: true,
    };
  }

  if (artifact.status !== 'pending_approval' || artifact.current_revision !== revisionNo) {
    throw new AuthError('NOVEL_ARTIFACT_DECISION_STALE');
  }
  if (lockedRun.status !== 'waiting_approval') {
    throw new AuthError('NOVEL_ARTIFACT_DECISION_STALE');
  }
  if (lockedRun.state_version !== expectedRunVersion) {
    throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
  }

  const revision = await tx.novelArtifactRevision.findUnique({
    where: {
      artifactId_revisionNo: { artifactId, revisionNo },
    },
    select: { id: true },
  });
  if (revision === null) {
    throw new AuthError('NOVEL_ARTIFACT_DECISION_STALE');
  }

  const decided = await tx.novelArtifactDecision.create({
    data: { artifactId, revisionNo, authorId: input.authorId, decision },
    select: { decidedAt: true },
  });
  await tx.novelArtifact.update({
    where: { id: artifactId },
    data: { status: decision },
  });
  const runVersion = lockedRun.state_version + 1;
  await tx.novelRun.update({
    where: { id: runId },
    data: {
      status: 'queued',
      stateVersion: runVersion,
      lockedBy: null,
      leaseUntil: null,
      heartbeatAt: null,
    },
  });

  return {
    artifactId,
    runId,
    revisionNo,
    decision,
    status: decision,
    decidedAt: decided.decidedAt.toISOString(),
    runVersion,
    deduplicated: false,
  };
}

async function readArtifact(
  tx: Prisma.TransactionClient,
  where: { readonly artifactId: string; readonly runId: string; readonly authorId: string },
): Promise<NovelVolumeOutlineArtifactView> {
  const artifact = await tx.novelArtifact.findFirst({
    where: {
      id: where.artifactId,
      runId: where.runId,
      authorId: where.authorId,
      artifactType: VOLUME_OUTLINE_READER_IDENTITY.artifactType,
    },
    select: {
      id: true,
      runId: true,
      status: true,
      currentRevision: true,
    },
  });
  if (artifact === null) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }

  const revision = await tx.novelArtifactRevision.findUnique({
    where: {
      artifactId_revisionNo: {
        artifactId: artifact.id,
        revisionNo: artifact.currentRevision,
      },
    },
    select: {
      revisionNo: true,
      schemaVersion: true,
      content: true,
      sourceAgent: true,
      sourceAgentVersion: true,
      dependsOnArtifactId: true,
      dependsOnRevisionNo: true,
    },
  });
  if (revision === null) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }
  assertArtifactRevisionIdentity(VOLUME_OUTLINE_READER_IDENTITY, revision);
  const masterOutlineArtifactId = revision.dependsOnArtifactId;
  const masterOutlineRevisionNo = revision.dependsOnRevisionNo;
  if (masterOutlineArtifactId === null || masterOutlineRevisionNo === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  const decision = await tx.novelArtifactDecision.findUnique({
    where: {
      artifactId_revisionNo: {
        artifactId: artifact.id,
        revisionNo: artifact.currentRevision,
      },
    },
    select: { decision: true, decidedAt: true },
  });

  return {
    artifactId: artifact.id,
    runId: artifact.runId,
    status: statusOf(artifact.status),
    currentRevision: artifact.currentRevision,
    revisionNo: revision.revisionNo,
    schemaVersion: revision.schemaVersion,
    content: revision.content as unknown as NovelVolumeOutlineOutput,
    sourceAgent: revision.sourceAgent,
    sourceAgentVersion: revision.sourceAgentVersion,
    masterOutlineArtifactId,
    masterOutlineRevisionNo,
    decision:
      decision === null
        ? null
        : {
            value: decision.decision as NovelArtifactDecisionValue,
            decidedAt: decision.decidedAt.toISOString(),
          },
  };
}

/** 读取当前作者的当前 volume outline revision；他人 / 不存在统一 404。 */
export async function readVolumeOutlineArtifact(
  db: PrismaClient,
  input: { readonly authorId: string; readonly runId: unknown; readonly artifactId: unknown },
): Promise<NovelVolumeOutlineArtifactView> {
  return db.$transaction(
    (tx) =>
      readArtifact(tx, {
        authorId: input.authorId,
        runId: normalizeRunUuid(input.runId),
        artifactId: normalizeLookupUuid(input.artifactId),
      }),
    { isolationLevel: 'RepeatableRead' },
  );
}

/** 按 run 读取当前作者的 volume outline 候选；跨作者与不存在统一 404。 */
export async function readVolumeOutlineArtifactByRun(
  db: PrismaClient,
  input: { readonly authorId: string; readonly runId: unknown },
): Promise<NovelVolumeOutlineArtifactView> {
  const runId = normalizeLookupUuid(input.runId);
  return db.$transaction(
    async (tx) => {
      const artifact = await tx.novelArtifact.findFirst({
        where: {
          runId,
          authorId: input.authorId,
          artifactType: NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE,
        },
        select: { id: true },
      });
      if (artifact === null) {
        throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
      }
      return readArtifact(tx, { authorId: input.authorId, runId, artifactId: artifact.id });
    },
    { isolationLevel: 'RepeatableRead' },
  );
}
