/**
 * 规划 run → 正式 Work 一次性绑定核心（C1-B-D-A）。
 *
 * 边界：
 * - 只写 `novel_run_work_bindings`，**不创建 Work**、不改
 *   `novel_artifacts.work_id`、不写正文 / Story Bible；
 * - 绑定必须满足：run 属于当前作者且 `completed`；Work 属于同一作者；
 *   同一 run 存在 `approved` 的 `chapter_outline`，且绑定引用其当前 revision；
 * - 一个 run 最多绑定一次，一个 Work 最多由一个规划 run 初始化；
 * - 全部写入在一个事务里完成，锁序固定为 run → work（advisory）→ binding；
 * - 数据库唯一约束、复合外键、INSERT guard 与 append-only 触发器做兜底。
 */

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { lockWork } from '@novel/works';

import { lockArtifact, lockRun } from './artifact-support.js';
import {
  NOVEL_CHAPTER_OUTLINE_AGENT,
  NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION,
} from './chapter-outline-agent.js';
import { NOVEL_ARTIFACT_TYPE_CHAPTER_OUTLINE } from './chapter-outline-service.js';

/** 绑定只允许规划已完成的 run。 */
const COMPLETED_RUN_STATUS = 'completed';
/** 绑定只允许已批准的候选。 */
const APPROVED_ARTIFACT_STATUS = 'approved';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BindNovelRunToWorkInput {
  readonly authorId: string;
  readonly runId: string;
  readonly workId: string;
}

/** 绑定视图：只暴露本卡白名单字段。 */
export interface NovelRunWorkBindingView {
  readonly bindingId: string;
  readonly runId: string;
  readonly authorId: string;
  readonly workId: string;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
  readonly boundAt: Date;
  /** 同一 run + 同一 Work 重复调用时为 true；本次没有新增行。 */
  readonly deduplicated: boolean;
}

export interface ReadNovelRunWorkBindingInput {
  readonly authorId: string;
  readonly bindingId: string;
}

export interface ReadWorkBindingByRunInput {
  readonly authorId: string;
  readonly runId: string;
}

interface BindingRow {
  readonly id: string;
  readonly runId: string;
  readonly authorId: string;
  readonly workId: string;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
  readonly boundAt: Date;
}

const BINDING_SELECT = {
  id: true,
  runId: true,
  authorId: true,
  workId: true,
  chapterOutlineArtifactId: true,
  chapterOutlineRevisionNo: true,
  boundAt: true,
} as const satisfies Prisma.NovelRunWorkBindingSelect;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** 公开入口把畸形 id 与"不存在 / 他人资源"统一成 404，避免探测。 */
function normalizeRunUuid(value: unknown): string {
  if (!isUuid(value)) {
    throw new AuthError('NOVEL_RUN_NOT_FOUND');
  }
  return value.toLowerCase();
}

function normalizeWorkUuid(value: unknown): string {
  if (!isUuid(value)) {
    throw new AuthError('WORK_NOT_FOUND');
  }
  return value.toLowerCase();
}

function normalizeBindingUuid(value: unknown): string {
  if (!isUuid(value)) {
    throw new AuthError('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
  }
  return value.toLowerCase();
}

function toView(row: BindingRow, deduplicated: boolean): NovelRunWorkBindingView {
  return {
    bindingId: row.id,
    runId: row.runId,
    authorId: row.authorId,
    workId: row.workId,
    chapterOutlineArtifactId: row.chapterOutlineArtifactId,
    chapterOutlineRevisionNo: row.chapterOutlineRevisionNo,
    boundAt: row.boundAt,
    deduplicated,
  };
}

function uniqueTargetOf(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return '';
  }
  const target = (error as { meta?: { target?: unknown } }).meta?.target;
  if (Array.isArray(target)) {
    return target.map((item) => String(item)).join(',');
  }
  return typeof target === 'string' ? target : '';
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'P2002';
}

function isConstraintViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'P2002' || code === 'P2003' || code === 'P2010';
}

/**
 * 绑定规划 run 到既有 Work（幂等：同一 run + 同一 Work 重复调用返回既有行）。
 *
 * 锁序：run 行锁 → Work advisory 锁（事务级）→ binding 读取。
 * 事务内所有事实都在取锁之后读取，避免 TOCTOU。
 */
export async function bindNovelRunToWorkCore(
  db: PrismaClient,
  input: BindNovelRunToWorkInput,
): Promise<NovelRunWorkBindingView> {
  const runId = normalizeRunUuid(input.runId);
  const workId = normalizeWorkUuid(input.workId);
  const authorId = input.authorId;

  return db.$transaction(
    async (tx) => {
      const run = await lockRun(tx, runId, authorId);
      if (run === null) {
        throw new AuthError('NOVEL_RUN_NOT_FOUND');
      }

      // Work 级 advisory 锁：同一 Work 的绑定尝试串行化。
      await lockWork(tx, workId);

      const work = await tx.work.findFirst({
        where: { id: workId, authorId },
        select: { id: true },
      });
      if (work === null) {
        throw new AuthError('WORK_NOT_FOUND');
      }

      if (run.status !== COMPLETED_RUN_STATUS) {
        throw new AuthError('NOVEL_RUN_NOT_COMPLETED');
      }

      const artifact = await lockArtifact(tx, runId, NOVEL_ARTIFACT_TYPE_CHAPTER_OUTLINE);
      if (artifact === null || artifact.status !== APPROVED_ARTIFACT_STATUS) {
        throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
      }

      const revision = await tx.novelArtifactRevision.findUnique({
        where: {
          artifactId_revisionNo: {
            artifactId: artifact.id,
            revisionNo: artifact.current_revision,
          },
        },
        select: { schemaVersion: true, sourceAgent: true },
      });
      if (
        revision === null ||
        revision.schemaVersion !== NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION ||
        revision.sourceAgent !== NOVEL_CHAPTER_OUTLINE_AGENT.name
      ) {
        throw new AuthError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED');
      }

      const existingByRun = await tx.novelRunWorkBinding.findUnique({
        where: { runId },
        select: BINDING_SELECT,
      });
      if (existingByRun !== null) {
        if (existingByRun.workId !== workId) {
          throw new AuthError('NOVEL_RUN_ALREADY_BOUND');
        }
        return toView(existingByRun, true);
      }

      const existingByWork = await tx.novelRunWorkBinding.findUnique({
        where: { workId },
        select: BINDING_SELECT,
      });
      if (existingByWork !== null) {
        throw new AuthError('WORK_ALREADY_BOUND');
      }

      let inserted;
      try {
        inserted = await tx.novelRunWorkBinding.create({
          data: {
            runId,
            authorId,
            workId,
            chapterOutlineArtifactId: artifact.id,
            chapterOutlineRevisionNo: artifact.current_revision,
          },
          select: BINDING_SELECT,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          const target = uniqueTargetOf(error);
          if (target.includes('run_id') || target.includes('runId')) {
            throw new AuthError('NOVEL_RUN_ALREADY_BOUND');
          }
          if (target.includes('work_id') || target.includes('workId')) {
            throw new AuthError('WORK_ALREADY_BOUND');
          }
          throw new AuthError('NOVEL_RUN_WORK_BINDING_CONFLICT');
        }
        if (isConstraintViolation(error)) {
          throw new AuthError('NOVEL_RUN_WORK_BINDING_CONFLICT');
        }
        throw error;
      }

      return toView(inserted, false);
    },
    { maxWait: 15000, timeout: 30000 },
  );
}

/** 按 bindingId 读取绑定；不存在 / 跨作者统一 404。 */
export async function readNovelRunWorkBinding(
  db: PrismaClient,
  input: ReadNovelRunWorkBindingInput,
): Promise<NovelRunWorkBindingView> {
  const bindingId = normalizeBindingUuid(input.bindingId);
  const row = await db.novelRunWorkBinding.findFirst({
    where: { id: bindingId, authorId: input.authorId },
    select: BINDING_SELECT,
  });
  if (row === null) {
    throw new AuthError('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
  }
  return toView(row, false);
}

/** 按 runId 读取绑定；不存在 / 跨作者统一 404。 */
export async function readWorkBindingByRun(
  db: PrismaClient,
  input: ReadWorkBindingByRunInput,
): Promise<NovelRunWorkBindingView> {
  const runId = normalizeRunUuid(input.runId);
  const row = await db.novelRunWorkBinding.findFirst({
    where: { runId, authorId: input.authorId },
    select: BINDING_SELECT,
  });
  if (row === null) {
    throw new AuthError('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
  }
  return toView(row, false);
}
