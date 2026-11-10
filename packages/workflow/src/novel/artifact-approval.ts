/**
 * C1-B-B1-B1 / C1-B-B2-B / C1-B-B3-B / C1-B-C-D：类型无关的通用 artifact 审批 / 决策路由。
 *
 * 边界：
 * - 候选类型永远来自数据库里的 `artifact_type`，不接受模型输出或请求体自报；
 * - 先锁 run 再按 id 锁 artifact，与各单类型服务自身加锁顺序一致；
 * - 支持 concept / world / characters / plot / master_outline / volume_outline /
 *   chapter_outline 七类；
 * - 跨作者、随机 artifactId、错 run 统一 `NOVEL_ARTIFACT_NOT_FOUND`（404）；
 * - 既有 Concept / World / Characters / Plot 行为、状态码与响应字段保持不变。
 */

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';

import {
  NOVEL_ARTIFACT_TYPE_CHARACTERS,
  commitCharactersApproval,
  decideCharactersArtifactInTx,
  type CharactersDecisionResult,
} from './characters-service.js';
import {
  NOVEL_ARTIFACT_TYPE_CONCEPT,
  commitConceptApproval,
  decideConceptArtifactInTx,
  type ConceptApprovalResult,
  type ConceptDecisionResult,
  type DecideConceptArtifactInput,
} from './concept-service.js';
import {
  NOVEL_ARTIFACT_TYPE_PLOT,
  commitPlotApproval,
  decidePlotArtifactInTx,
  type PlotDecisionResult,
} from './plot-service.js';
import {
  NOVEL_ARTIFACT_TYPE_WORLD,
  commitWorldApproval,
  decideWorldArtifactInTx,
  type WorldDecisionResult,
} from './world-service.js';
import {
  NOVEL_ARTIFACT_TYPE_MASTER_OUTLINE,
  commitMasterOutlineApproval,
  decideMasterOutlineArtifactInTx,
  type MasterOutlineDecisionResult,
} from './master-outline-service.js';
import {
  NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE,
  commitVolumeOutlineApproval,
  decideVolumeOutlineArtifactInTx,
  type VolumeOutlineDecisionResult,
} from './volume-outline-service.js';
import {
  NOVEL_ARTIFACT_TYPE_CHAPTER_OUTLINE,
  commitChapterOutlineApproval,
  decideChapterOutlineArtifactInTx,
  type ChapterOutlineDecisionResult,
} from './chapter-outline-service.js';
import {
  lockArtifactById,
  lockRun,
  normalizeDecision,
  normalizeExpectedVersion,
  normalizeLookupUuid,
  normalizeRevisionNo,
  normalizeRunUuid,
} from './artifact-support.js';

/** 通用审批输入：与 concept / world 的申请确认输入形状一致。 */
export interface CommitArtifactApprovalInput {
  readonly authorId: string;
  readonly runId: unknown;
  readonly artifactId: unknown;
  readonly revisionNo: unknown;
  readonly expectedRunVersion: unknown;
}

/** 送审结果附带的候选类型，供 Runtime 更新正确的状态摘要字段。 */
export interface ArtifactApprovalResult extends ConceptApprovalResult {
  readonly artifactType:
    | typeof NOVEL_ARTIFACT_TYPE_CONCEPT
    | typeof NOVEL_ARTIFACT_TYPE_WORLD
    | typeof NOVEL_ARTIFACT_TYPE_CHARACTERS
    | typeof NOVEL_ARTIFACT_TYPE_PLOT
    | typeof NOVEL_ARTIFACT_TYPE_MASTER_OUTLINE
    | typeof NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE
    | typeof NOVEL_ARTIFACT_TYPE_CHAPTER_OUTLINE;
}

/**
 * draft → pending_approval；由 Runtime 在单步事务内调用。
 *
 * 类型只从数据库读取，模型给的 artifactId / revisionNo 必须与真实 draft 一致。
 */
export async function commitArtifactApprovalInTx(
  tx: Prisma.TransactionClient,
  input: CommitArtifactApprovalInput,
): Promise<ArtifactApprovalResult> {
  const runId = normalizeRunUuid(input.runId);
  const artifactId = normalizeLookupUuid(input.artifactId);

  const lockedRun = await lockRun(tx, runId, input.authorId);
  if (lockedRun === null) {
    throw new AuthError('NOVEL_RUN_NOT_FOUND');
  }

  const artifact = await lockArtifactById(tx, runId, artifactId, input.authorId);
  if (artifact === null) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }

  if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_CONCEPT) {
    const result = await commitConceptApproval(tx, input);
    return { ...result, artifactType: NOVEL_ARTIFACT_TYPE_CONCEPT };
  }
  if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_WORLD) {
    const result = await commitWorldApproval(tx, input);
    return { ...result, artifactType: NOVEL_ARTIFACT_TYPE_WORLD };
  }
  if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_CHARACTERS) {
    const result = await commitCharactersApproval(tx, input);
    return { ...result, artifactType: NOVEL_ARTIFACT_TYPE_CHARACTERS };
  }
  if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_PLOT) {
    const result = await commitPlotApproval(tx, input);
    return { ...result, artifactType: NOVEL_ARTIFACT_TYPE_PLOT };
  }
  if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_MASTER_OUTLINE) {
    const result = await commitMasterOutlineApproval(tx, input);
    return { ...result, artifactType: NOVEL_ARTIFACT_TYPE_MASTER_OUTLINE };
  }
  if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE) {
    const result = await commitVolumeOutlineApproval(tx, input);
    return { ...result, artifactType: NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE };
  }
  if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_CHAPTER_OUTLINE) {
    const result = await commitChapterOutlineApproval(tx, input);
    return { ...result, artifactType: NOVEL_ARTIFACT_TYPE_CHAPTER_OUTLINE };
  }
  // 数据库里出现本模块未支持的类型时按不存在处理，不回显内部值。
  throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
}

/**
 * 作者决定：服务端按数据库类型分派 concept / world / characters / plot 决策。
 *
 * 返回字段与单类型决策一致，因此既有 Concept 响应保持原样。
 */
export async function decideArtifact(
  db: PrismaClient,
  input: DecideConceptArtifactInput,
): Promise<
  | ConceptDecisionResult
  | WorldDecisionResult
  | CharactersDecisionResult
  | PlotDecisionResult
  | MasterOutlineDecisionResult
  | VolumeOutlineDecisionResult
  | ChapterOutlineDecisionResult
> {
  const runId = normalizeLookupUuid(input.runId);
  const artifactId = normalizeLookupUuid(input.artifactId);
  const revisionNo = normalizeRevisionNo(input.revisionNo);
  const expectedRunVersion = normalizeExpectedVersion(input.expectedRunVersion);
  const decision = normalizeDecision(input.decision);

  return db.$transaction(async (tx) => {
    const lockedRun = await lockRun(tx, runId, input.authorId);
    if (lockedRun === null) {
      throw new AuthError('NOVEL_RUN_NOT_FOUND');
    }

    const artifact = await lockArtifactById(tx, runId, artifactId, input.authorId);
    if (artifact === null) {
      throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
    }

    const normalized = {
      authorId: input.authorId,
      runId,
      artifactId,
      revisionNo,
      expectedRunVersion,
      decision,
    } as const;

    if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_CONCEPT) {
      return decideConceptArtifactInTx(tx, normalized);
    }
    if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_WORLD) {
      return decideWorldArtifactInTx(tx, normalized);
    }
    if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_CHARACTERS) {
      return decideCharactersArtifactInTx(tx, normalized);
    }
    if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_PLOT) {
      return decidePlotArtifactInTx(tx, normalized);
    }
    if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_MASTER_OUTLINE) {
      return decideMasterOutlineArtifactInTx(tx, normalized);
    }
    if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_VOLUME_OUTLINE) {
      return decideVolumeOutlineArtifactInTx(tx, normalized);
    }
    if (artifact.artifact_type === NOVEL_ARTIFACT_TYPE_CHAPTER_OUTLINE) {
      return decideChapterOutlineArtifactInTx(tx, normalized);
    }

    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  });
}
