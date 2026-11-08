/**
 * C1-B-B2-A：Characters 候选服务层（内部服务，不暴露 HTTP）。
 *
 * 状态机与 Concept / World 共用 generic artifact 域：
 *
 *   Characters Agent 输出 → 新 characters artifact revision → 申请作者确认
 *   → 作者批准 / 拒绝 → 批准版本成为后续 Agent 唯一可依赖版本
 *
 * 依赖门禁：
 * - 必须先有**已批准**的 world revision；
 * - world 本身必须依赖同一 run / author 的 approved concept 当前 revision，
 *   Character 对 Concept 的间接依赖由这条 approved world revision 钉住；
 * - characters revision 在数据库层记录 world artifact id / revision，
 *   由自引用复合外键与 revision 触发器共同校验；
 * - 只读 approved world 的当前 revision，不读取 draft / rejected / pending_approval；
 * - characters approved 后终止，不可继续生成；rejected 后可以生成下一 revision。
 *
 * 边界：Agent 只产出严格 Schema 的结构化候选，不碰数据库、不自动采纳、
 * 不写回任何正式 Entity；旧 Worker 晚返回时用 run.state_version +
 * artifact.current_revision 双 fence。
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
  NOVEL_CHARACTERS_AGENT,
  NOVEL_CHARACTERS_SCHEMA_VERSION,
  runNovelCharacters,
  type NovelCharactersApprovedConcept,
  type NovelCharactersApprovedWorld,
  type NovelCharactersInput,
  type NovelCharactersOutput,
} from './characters-agent.js';
import { isNovelTerminalStatus, parseNovelStateSummary } from './types.js';

export const NOVEL_ARTIFACT_TYPE_CHARACTERS = 'characters';

/** typed reader 只允许读取 characters artifact / characters revision。 */
const CHARACTERS_READER_IDENTITY = {
  artifactType: NOVEL_ARTIFACT_TYPE_CHARACTERS,
  schemaVersion: NOVEL_CHARACTERS_SCHEMA_VERSION,
  sourceAgent: NOVEL_CHARACTERS_AGENT.name,
} as const;

/** 未接 Runtime 前的模型调用硬超时（毫秒）。 */
const DEFAULT_CHARACTERS_CALL_TIMEOUT_MS = 60_000;

/** 允许生成 / 申请确认的 run 状态（终态与 waiting_approval 不允许）。 */
const CHARACTERS_ACTIVE_RUN_STATUSES = ['queued', 'running', 'waiting_user'] as const;

export interface NovelCharactersArtifactView {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: ReturnType<typeof statusOf>;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly schemaVersion: string;
  readonly content: NovelCharactersOutput;
  readonly sourceAgent: string;
  readonly sourceAgentVersion: string;
  /** characters revision 依赖的已批准 world artifact / revision。 */
  readonly worldArtifactId: string;
  readonly worldRevisionNo: number;
  readonly decision: {
    readonly value: NovelArtifactDecisionValue;
    readonly decidedAt: string;
  } | null;
}

export interface CreateCharactersCandidateInput {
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
 * 只含安全摘要、内容哈希、调用前观察到的版本号与 approved world / concept 依赖，
 * 不携带 prompt / 原始响应 / Key。
 */
export interface PreparedCharactersCandidate {
  readonly runId: string;
  readonly runStateVersion: number;
  readonly artifactIdSnapshot: string | null;
  readonly artifactStatusSnapshot: string | null;
  readonly artifactRevisionSnapshot: number | null;
  readonly worldArtifactId: string;
  readonly worldRevisionNo: number;
  readonly conceptArtifactId: string;
  readonly conceptRevisionNo: number;
  readonly sourceStepId: string | null;
  readonly content: NovelCharactersOutput;
  readonly contentHash: string;
}

export interface CommitCharactersCandidateInput {
  readonly authorId: string;
  readonly runId: unknown;
  readonly prepared: PreparedCharactersCandidate;
}

export interface CreateCharactersCandidateResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: ReturnType<typeof statusOf>;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly worldArtifactId: string;
  readonly worldRevisionNo: number;
  readonly deduplicated: boolean;
}

export interface RequestCharactersApprovalInput {
  readonly authorId: string;
  readonly runId: unknown;
  readonly artifactId: unknown;
  readonly revisionNo: unknown;
  readonly expectedRunVersion: unknown;
}

export interface CharactersApprovalResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly revisionNo: number;
  readonly status: 'pending_approval';
  readonly runVersion: number;
}

export interface DecideCharactersArtifactInput extends RequestCharactersApprovalInput {
  readonly decision: unknown;
}

export interface CharactersDecisionResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly revisionNo: number;
  readonly decision: NovelArtifactDecisionValue;
  readonly status: ReturnType<typeof statusOf>;
  readonly decidedAt: string;
  readonly runVersion: number;
  readonly deduplicated: boolean;
}

interface ApprovedWorldRow {
  readonly artifactId: string;
  readonly revisionNo: number;
  readonly content: NovelCharactersApprovedWorld;
  readonly conceptArtifactId: string;
  readonly conceptRevisionNo: number;
  readonly conceptContent: NovelCharactersApprovedConcept;
}

function isCharactersActiveRunStatus(status: string): boolean {
  return isActiveRunStatus(status, CHARACTERS_ACTIVE_RUN_STATUSES);
}

/**
 * 只读 approved world 的当前 revision，并验证它依赖的 concept 仍是 approved 当前 revision。
 *
 * 任何缺失 / stale / 间接依赖不成立都统一 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`，
 * 不泄露其它作者或其它 run 的资源是否存在。
 */
async function loadApprovedWorld(
  db: PrismaClient | Prisma.TransactionClient,
  runId: string,
  authorId: string,
): Promise<ApprovedWorldRow> {
  const artifact = await db.novelArtifact.findFirst({
    where: { runId, authorId, artifactType: 'world', status: 'approved' },
    select: { id: true, currentRevision: true },
  });
  if (artifact === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }

  const revision = await db.novelArtifactRevision.findUnique({
    where: {
      artifactId_revisionNo: { artifactId: artifact.id, revisionNo: artifact.currentRevision },
    },
    select: {
      revisionNo: true,
      content: true,
      dependsOnArtifactId: true,
      dependsOnRevisionNo: true,
    },
  });
  if (revision === null) {
    throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
  }
  const conceptArtifactId = revision.dependsOnArtifactId;
  const conceptRevisionNo = revision.dependsOnRevisionNo;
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

  return {
    artifactId: artifact.id,
    revisionNo: revision.revisionNo,
    content: revision.content as unknown as NovelCharactersApprovedWorld,
    conceptArtifactId,
    conceptRevisionNo,
    conceptContent: conceptRevision.content as unknown as NovelCharactersApprovedConcept,
  };
}

/**
 * 调用 Characters Agent 并强制经过 Schema + 语义校验。
 *
 * 硬超时只影响本次 attempt（`MODEL_TIMEOUT`），不会泄漏 prompt / 原始响应。
 */
async function callCharactersAgent(
  provider: ModelProvider,
  input: NovelCharactersInput,
  timeoutMs: number,
): Promise<{
  readonly output: NovelCharactersOutput;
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
      runNovelCharacters(runner, input, { signal: controller.signal, temperature: 0 }),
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
 * 模型调用阶段：只读快照（含 approved world / concept 依赖）+ 实际模型调用 + 立即写脱敏遥测。
 *
 * 不开启长事务；返回的 `PreparedCharactersCandidate` 供 Runtime 在单步事务里提交，
 * 或由 `createCharactersCandidate` 直接复用。
 */
export async function prepareCharactersCandidate(
  db: PrismaClient,
  input: CreateCharactersCandidateInput,
): Promise<PreparedCharactersCandidate> {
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
      : DEFAULT_CHARACTERS_CALL_TIMEOUT_MS;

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
    throw new AuthError('NOVEL_RUN_NOT_FOUND');
  }
  if (isNovelTerminalStatus(run.status) || !isCharactersActiveRunStatus(run.status)) {
    throw new AuthError('NOVEL_RUN_INVALID_STATE');
  }

  const snapshot = await db.novelArtifact.findUnique({
    where: {
      runId_artifactType: { runId, artifactType: NOVEL_ARTIFACT_TYPE_CHARACTERS },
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

  // 2) 依赖门禁：没有 approved world（或它的 concept 链失效）时不调用模型。
  const world = await loadApprovedWorld(db, runId, input.authorId);

  // 3) 实际模型调用 + 立即写入脱敏调用遥测（与业务提交解耦）。
  const summary = parseNovelStateSummary(run.stateSummary);
  const modelInput: NovelCharactersInput = {
    requestText: run.requestText,
    knownFacts: summary.knownFacts,
    authorFocus: focus ?? summary.latestAnswer,
    approvedConcept: world.conceptContent,
    approvedWorld: world.content,
  };

  const callId = randomUUID();
  let metadata: {
    readonly provider: string;
    readonly model: string;
    readonly usage: { readonly promptTokens: number; readonly completionTokens: number };
    readonly latencyMs: number;
  };
  let content: NovelCharactersOutput;
  try {
    const result = await callCharactersAgent(input.provider, modelInput, timeoutMs);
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
      agentName: NOVEL_CHARACTERS_AGENT.name,
      agentVersion: NOVEL_CHARACTERS_AGENT.promptVersion,
      ...metadata,
      success: true,
      errorCode: null,
    });
  } catch (error) {
    if (error instanceof AgentInputInvalidError) {
      // 输入不合法时 Provider 未被调用，不写遥测。
      throw error;
    }
    const failed = failedCallMetadata(error, input.provider, NOVEL_CHARACTERS_AGENT);
    await recordAgentCall(db, {
      id: callId,
      runId,
      stepId: sourceStepId,
      agentName: NOVEL_CHARACTERS_AGENT.name,
      agentVersion: NOVEL_CHARACTERS_AGENT.promptVersion,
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
    worldArtifactId: world.artifactId,
    worldRevisionNo: world.revisionNo,
    conceptArtifactId: world.conceptArtifactId,
    conceptRevisionNo: world.conceptRevisionNo,
    sourceStepId,
    content,
    contentHash: contentHashOf(content),
  };
}

/**
 * 业务提交阶段：run + characters artifact 双锁，重新校验调用前快照与 world 依赖后写 revision。
 *
 * 必须由调用方在**包含 step / run 更新的同一事务**里执行。
 */
export async function commitCharactersCandidate(
  tx: Prisma.TransactionClient,
  input: CommitCharactersCandidateInput,
): Promise<CreateCharactersCandidateResult> {
  const runId = normalizeRunUuid(input.runId);
  const prepared = input.prepared;
  if (prepared.runId !== runId) {
    throw new AuthError('VALIDATION_FAILED', 'prepared 与 runId 不一致');
  }

  const lockedRun = await lockRun(tx, runId, input.authorId);
  if (lockedRun === null) {
    throw new AuthError('NOVEL_RUN_NOT_FOUND');
  }
  if (isNovelTerminalStatus(lockedRun.status) || !isCharactersActiveRunStatus(lockedRun.status)) {
    throw new AuthError('NOVEL_RUN_INVALID_STATE');
  }

  const existing = await lockArtifact(tx, runId, NOVEL_ARTIFACT_TYPE_CHARACTERS);
  if (existing?.status === 'approved') {
    throw new AuthError('NOVEL_ARTIFACT_ALREADY_APPROVED');
  }
  if (existing?.status === 'pending_approval') {
    throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
  }
  if (lockedRun.state_version !== prepared.runStateVersion) {
    throw new AuthError('NOVEL_ARTIFACT_VERSION_CONFLICT');
  }

  // 提交阶段再次确认依赖仍是同一个 approved world 当前 revision；
  // world revision 不可变，其 concept 依赖在 prepare 阶段已校验。
  const world = await tx.novelArtifact.findFirst({
    where: { runId, authorId: input.authorId, artifactType: 'world', status: 'approved' },
    select: { id: true, currentRevision: true },
  });
  if (
    world === null ||
    world.id !== prepared.worldArtifactId ||
    world.currentRevision !== prepared.worldRevisionNo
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
        worldArtifactId: prepared.worldArtifactId,
        worldRevisionNo: prepared.worldRevisionNo,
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
    dependsOnArtifactId: prepared.worldArtifactId,
    dependsOnRevisionNo: prepared.worldRevisionNo,
  };
  if (existing === null) {
    const artifactId = randomUUID();
    await tx.novelArtifact.create({
      data: {
        id: artifactId,
        runId,
        authorId: input.authorId,
        workId: null,
        artifactType: NOVEL_ARTIFACT_TYPE_CHARACTERS,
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
        schemaVersion: NOVEL_CHARACTERS_SCHEMA_VERSION,
        content: jsonContent,
        sourceAgent: NOVEL_CHARACTERS_AGENT.name,
        sourceAgentVersion: NOVEL_CHARACTERS_AGENT.promptVersion,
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
      worldArtifactId: prepared.worldArtifactId,
      worldRevisionNo: prepared.worldRevisionNo,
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
      schemaVersion: NOVEL_CHARACTERS_SCHEMA_VERSION,
      content: jsonContent,
      sourceAgent: NOVEL_CHARACTERS_AGENT.name,
      sourceAgentVersion: NOVEL_CHARACTERS_AGENT.promptVersion,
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
    worldArtifactId: prepared.worldArtifactId,
    worldRevisionNo: prepared.worldRevisionNo,
    deduplicated: false,
  };
}

/**
 * 生成新的 Characters 候选 revision。
 *
 * 幂等：与当前 draft revision 内容一致时不新增 revision，返回 `deduplicated: true`。
 * Fence：模型调用前后各校验一次 run / artifact / world 依赖。
 */
export async function createCharactersCandidate(
  db: PrismaClient,
  input: CreateCharactersCandidateInput,
): Promise<CreateCharactersCandidateResult> {
  const prepared = await prepareCharactersCandidate(db, input);
  return db.$transaction((tx) => commitCharactersCandidate(tx, { ...input, prepared }));
}

/**
 * 申请确认的业务提交：draft → pending_approval。
 *
 * 不在此处更新 run 状态：Runtime 会在包含 step 的同一事务里把 run
 * 置为 `waiting_approval`，避免 Runtime 与 API 出现两套状态迁移。
 */
export async function commitCharactersApproval(
  tx: Prisma.TransactionClient,
  input: RequestCharactersApprovalInput,
): Promise<CharactersApprovalResult> {
  const runId = normalizeRunUuid(input.runId);
  const artifactId = normalizeLookupUuid(input.artifactId);
  const revisionNo = normalizeRevisionNo(input.revisionNo);
  const expectedRunVersion = normalizeExpectedVersion(input.expectedRunVersion);

  const lockedRun = await lockRun(tx, runId, input.authorId);
  if (lockedRun === null) {
    throw new AuthError('NOVEL_RUN_NOT_FOUND');
  }
  if (isNovelTerminalStatus(lockedRun.status) || !isCharactersActiveRunStatus(lockedRun.status)) {
    throw new AuthError('NOVEL_RUN_INVALID_STATE');
  }

  const artifact = await lockArtifact(tx, runId, NOVEL_ARTIFACT_TYPE_CHARACTERS);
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
export async function requestCharactersApproval(
  db: PrismaClient,
  input: RequestCharactersApprovalInput,
): Promise<CharactersApprovalResult> {
  return db.$transaction(async (tx) => {
    const result = await commitCharactersApproval(tx, input);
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
export async function decideCharactersArtifact(
  db: PrismaClient,
  input: DecideCharactersArtifactInput,
): Promise<CharactersDecisionResult> {
  const runId = normalizeLookupUuid(input.runId);
  const artifactId = normalizeLookupUuid(input.artifactId);
  const revisionNo = normalizeRevisionNo(input.revisionNo);
  const expectedRunVersion = normalizeExpectedVersion(input.expectedRunVersion);
  const decision = normalizeDecision(input.decision);

  return db.$transaction((tx) =>
    decideCharactersArtifactInTx(tx, {
      authorId: input.authorId,
      runId,
      artifactId,
      revisionNo,
      expectedRunVersion,
      decision,
    }),
  );
}

/** 已归一化输入的作者决定；供通用 artifact 路由在同一事务内按类型分派。 */
export interface DecideCharactersArtifactTxInput {
  readonly authorId: string;
  readonly runId: string;
  readonly artifactId: string;
  readonly revisionNo: number;
  readonly expectedRunVersion: number;
  readonly decision: NovelArtifactDecisionValue;
}

export async function decideCharactersArtifactInTx(
  tx: Prisma.TransactionClient,
  input: DecideCharactersArtifactTxInput,
): Promise<CharactersDecisionResult> {
  const { runId, artifactId, revisionNo, expectedRunVersion, decision } = input;

  const lockedRun = await lockRun(tx, runId, input.authorId);
  if (lockedRun === null) {
    throw new AuthError('NOVEL_RUN_NOT_FOUND');
  }

  const artifact = await lockArtifact(tx, runId, NOVEL_ARTIFACT_TYPE_CHARACTERS);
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
): Promise<NovelCharactersArtifactView> {
  const artifact = await tx.novelArtifact.findFirst({
    where: {
      id: where.artifactId,
      runId: where.runId,
      authorId: where.authorId,
      artifactType: CHARACTERS_READER_IDENTITY.artifactType,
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
  assertArtifactRevisionIdentity(CHARACTERS_READER_IDENTITY, revision);
  const worldArtifactId = revision.dependsOnArtifactId;
  const worldRevisionNo = revision.dependsOnRevisionNo;
  if (worldArtifactId === null || worldRevisionNo === null) {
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
    content: revision.content as unknown as NovelCharactersOutput,
    sourceAgent: revision.sourceAgent,
    sourceAgentVersion: revision.sourceAgentVersion,
    worldArtifactId,
    worldRevisionNo,
    decision:
      decision === null
        ? null
        : {
            value: decision.decision as NovelArtifactDecisionValue,
            decidedAt: decision.decidedAt.toISOString(),
          },
  };
}

/** 读取当前作者的当前 characters revision；他人 / 不存在统一 404。 */
export async function readCharactersArtifact(
  db: PrismaClient,
  input: { readonly authorId: string; readonly runId: unknown; readonly artifactId: unknown },
): Promise<NovelCharactersArtifactView> {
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

/** 按 run 读取当前作者的 characters 候选；跨作者与不存在统一 404。 */
export async function readCharactersArtifactByRun(
  db: PrismaClient,
  input: { readonly authorId: string; readonly runId: unknown },
): Promise<NovelCharactersArtifactView> {
  const runId = normalizeLookupUuid(input.runId);
  return db.$transaction(
    async (tx) => {
      const artifact = await tx.novelArtifact.findFirst({
        where: {
          runId,
          authorId: input.authorId,
          artifactType: NOVEL_ARTIFACT_TYPE_CHARACTERS,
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
