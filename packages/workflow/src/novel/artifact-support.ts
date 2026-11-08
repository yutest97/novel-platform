/**
 * C1-B-B1-A：故事候选域的通用辅助函数。
 *
 * 这里只放与具体 artifact 类型无关的机械逻辑：
 * - 公开 id / 版本校验与统一 404 归一化；
 * - 规范 JSON 哈希（jsonb 会重排对象键，幂等比较必须与键顺序无关）；
 * - run / artifact 行锁；
 * - 调用失败的安全元数据提取与脱敏遥测写入。
 *
 * 不包含任何语义调度、候选内容校验或 Agent 输出字段。
 */

import { createHash } from 'node:crypto';

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { isUuid } from '@novel/works';

import { AgentOutputInvalidError, AgentRunner, type AgentDefinition } from '../agent.js';
import { WorkflowError } from '../errors.js';
import { ModelProviderError, type ModelCallMetadata, type ModelProvider } from '../model-types.js';
import { NOVEL_ARTIFACT_STATUSES, type NovelArtifactStatus } from './types.js';

export type NovelArtifactDecisionValue = 'approved' | 'rejected';

export interface LockedRunRow {
  readonly id: string;
  readonly status: string;
  readonly state_version: number;
  readonly request_text: string;
  readonly state_summary: unknown;
}

export interface LockedArtifactRow {
  readonly id: string;
  readonly status: string;
  readonly current_revision: number;
}

export interface LockedArtifactTypeRow extends LockedArtifactRow {
  readonly artifact_type: string;
}

/**
 * 公开读取 / 决策接口把畸形 id 与"不存在 / 他人资源"统一成 404，
 * 避免通过错误码探测资源是否存在。
 */
export function normalizeLookupUuid(value: unknown): string {
  if (!isUuid(value)) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }
  return value.toLowerCase();
}

export function normalizeRunUuid(value: unknown): string {
  if (!isUuid(value)) {
    throw new AuthError('VALIDATION_FAILED', 'runId 必须是 UUID');
  }
  return value.toLowerCase();
}

export function normalizeRevisionNo(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new AuthError('VALIDATION_FAILED', 'revisionNo 必须是正整数');
  }
  return value;
}

export function normalizeExpectedVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new AuthError('VALIDATION_FAILED', 'expectedRunVersion 必须是非负整数');
  }
  return value;
}

export function normalizeDecision(value: unknown): NovelArtifactDecisionValue {
  if (value !== 'approved' && value !== 'rejected') {
    throw new AuthError('VALIDATION_FAILED', 'decision 必须是 approved 或 rejected');
  }
  return value;
}

/**
 * typed reader 的固定身份：artifact 类型必须与 reader 一致，
 * revision 的 schema_version / source_agent 也必须一致。
 */
export interface NovelArtifactReadIdentity {
  readonly artifactType: string;
  readonly schemaVersion: string;
  readonly sourceAgent: string;
}

/**
 * 类型 / schema / source agent 任一不一致都按不存在处理，
 * 避免把别的 artifact 类型 cast 成当前 reader 的内容类型。
 */
export function assertArtifactRevisionIdentity(
  identity: NovelArtifactReadIdentity,
  revision: { readonly schemaVersion: string; readonly sourceAgent: string },
): void {
  if (
    revision.schemaVersion !== identity.schemaVersion ||
    revision.sourceAgent !== identity.sourceAgent
  ) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }
}

export function statusOf(value: string): NovelArtifactStatus {
  if (!(NOVEL_ARTIFACT_STATUSES as readonly string[]).includes(value)) {
    throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
  }
  return value as NovelArtifactStatus;
}

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function contentHashOf(content: unknown): string {
  return createHash('sha256').update(stableStringify(content)).digest('hex');
}

export async function lockRun(
  tx: Prisma.TransactionClient,
  runId: string,
  authorId: string,
): Promise<LockedRunRow | null> {
  const rows = await tx.$queryRaw<LockedRunRow[]>`
    SELECT "id", "status", "state_version", "request_text", "state_summary"
    FROM "novel_runs"
    WHERE "id" = ${runId}::uuid
      AND "author_id" = ${authorId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export async function lockArtifact(
  tx: Prisma.TransactionClient,
  runId: string,
  artifactType: string,
): Promise<LockedArtifactRow | null> {
  const rows = await tx.$queryRaw<LockedArtifactRow[]>`
    SELECT "id", "status", "current_revision"
    FROM "novel_artifacts"
    WHERE "run_id" = ${runId}::uuid
      AND "artifact_type" = ${artifactType}
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

/**
 * 按 artifactId 锁定真实候选，并回读数据库里的 `artifact_type`。
 *
 * 只用于类型无关的通用审批 / 决策路由：类型永远来自数据库，
 * 不接受模型输出或请求体自报。
 */
export async function lockArtifactById(
  tx: Prisma.TransactionClient,
  runId: string,
  artifactId: string,
  authorId: string,
): Promise<LockedArtifactTypeRow | null> {
  const rows = await tx.$queryRaw<LockedArtifactTypeRow[]>`
    SELECT "id", "artifact_type", "status", "current_revision"
    FROM "novel_artifacts"
    WHERE "id" = ${artifactId}::uuid
      AND "run_id" = ${runId}::uuid
      AND "author_id" = ${authorId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export function callMetadataOf(error: unknown): ModelCallMetadata | null {
  if (error instanceof AgentOutputInvalidError) {
    return error.callMetadata ?? null;
  }
  if (error instanceof ModelProviderError) {
    return error.callMetadata ?? null;
  }
  return null;
}

export function errorCodeOf(error: unknown): string {
  if (error instanceof WorkflowError) {
    return error.code;
  }
  return 'AGENT_CALL_FAILED';
}

export function isActiveRunStatus(status: string, allowed: readonly string[]): boolean {
  return allowed.includes(status);
}

export interface RecordAgentCallInput {
  readonly id: string;
  readonly runId: string;
  readonly stepId: string | null;
  readonly agentName: string;
  readonly agentVersion: string;
  readonly provider: string;
  readonly model: string;
  readonly usage: { readonly promptTokens: number; readonly completionTokens: number };
  readonly latencyMs: number;
  readonly success: boolean;
  readonly errorCode: string | null;
}

/** 写一条 `call_kind='tool'` 脱敏遥测：只有用量与稳定错误码，不含 prompt / 原始输出。 */
export async function recordAgentCall(
  db: PrismaClient,
  input: RecordAgentCallInput,
): Promise<void> {
  await db.novelAgentCall.create({
    data: {
      id: input.id,
      runId: input.runId,
      stepId: input.stepId,
      callKind: 'tool',
      agentName: input.agentName,
      agentVersion: input.agentVersion,
      provider: input.provider,
      model: input.model,
      promptTokens: input.usage.promptTokens,
      completionTokens: input.usage.completionTokens,
      latencyMs: input.latencyMs,
      success: input.success,
      errorCode: input.errorCode,
    },
  });
}

/** 失败调用只记录 Provider 已返回的安全元数据；只有确实没有 usage 时才记 0。 */
export function failedCallMetadata(
  error: unknown,
  provider: ModelProvider,
  agent: AgentDefinition,
): {
  provider: string;
  model: string;
  usage: { promptTokens: number; completionTokens: number };
  latencyMs: number;
} {
  const metadata = callMetadataOf(error);
  return {
    provider: metadata?.provider ?? provider.name,
    model: metadata?.model ?? new AgentRunner(provider).resolveModel(agent),
    usage: metadata?.usage ?? { promptTokens: 0, completionTokens: 0 },
    latencyMs: metadata?.latencyMs ?? 0,
  };
}
