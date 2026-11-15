/**
 * C1-C-D：Composer 合同持久化。
 *
 * 流程：
 * 1. 先用 C1-C-C `composeNovelChapterContract` 完成 DB 门禁与模型调用；
 * 2. 模型返回后，在 Work 写锁事务内重新校验 task fence、Work / Chapter / author、
 *    completed bound run 与 Chapter Outline / Story Bible 引用、七类 approved 当前
 *    revision；
 * 3. 复核通过后只调用现有 `freezeChapterContractInTransaction` 落库；
 * 4. 不另造 fence / 锁序 / 审计 / 版本分配规则，不写正文 / 候选 / 正式版本 /
 *    Entity / WorkSetting。
 */

import type { PrismaClient } from '@novel/db';
import { isUuid, runWorkWrite } from '@novel/works';

import type { TaskFence } from '../chapter/persistence.js';
import { assertTaskFence, freezeChapterContractInTransaction } from '../chapter/persistence.js';
import type { AgentCallTelemetry } from '../chapter/c1-telemetry.js';
import { CHAPTER_DRAFT_TASK_TYPE } from '../chapter/types.js';
import { NonRetryableTaskError } from '../errors.js';
import {
  COMPOSER_SOURCE_KEYS,
  composeNovelChapterContractWithSnapshot,
  loadComposerSources,
  type ComposeNovelChapterContractInput,
} from './chapter-composer-service.js';

export interface PersistComposedChapterContractInput extends ComposeNovelChapterContractInput {
  /** 必须来自现有 `chapter.draft` generation task。 */
  readonly fence: TaskFence;
}

/** 安全白名单 DTO：不返回 prompt / raw response / Key / Cookie / lease / 正文。 */
export interface PersistComposedChapterContractResult {
  readonly contractId: string;
  readonly chapterId: string;
  readonly taskId: string;
  readonly contractVersionNo: number;
  readonly goal: string;
  readonly targetWords: number;
  readonly sceneCount: number;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
}

function invalidTaskInput(message: string): NonRetryableTaskError {
  return new NonRetryableTaskError('TASK_INPUT_INVALID', message);
}

function staleComposerDependency(): NonRetryableTaskError {
  return invalidTaskInput('Composer 依赖已变化，拒绝写入章节合同');
}

/** 七类 source refs 精确快照不匹配（不是「artifact 非 approved」）。 */
function sourceRefsMismatch(): NonRetryableTaskError {
  return invalidTaskInput('Composer source refs 精确不匹配，拒绝写入章节合同');
}

/** fence 必须完整且与调用方 author 一致；不接受客户端自报的归属。 */
function assertFenceShape(fence: TaskFence, authorId: string): void {
  if (
    typeof fence !== 'object' ||
    fence === null ||
    !isUuid(fence.taskId) ||
    !isUuid(fence.workId) ||
    !isUuid(fence.chapterId) ||
    typeof fence.workerId !== 'string' ||
    fence.workerId === '' ||
    !isUuid(fence.authorId)
  ) {
    throw invalidTaskInput('任务 fence 不完整');
  }
  if (fence.authorId !== authorId) {
    throw invalidTaskInput('任务 fence 与作者不一致');
  }
}

/**
 * Provider 调用前的最小归属检查：task 必须是 `chapter.draft`，且 Work / Chapter
 * 都属于当前作者。真正的租约与任务状态仍由写事务里的 `assertTaskFence` 锁定复核。
 */
async function preflightTaskFence(db: PrismaClient, fence: TaskFence): Promise<void> {
  const task = await db.generationTask.findUnique({
    where: { id: fence.taskId },
    select: { taskType: true, workId: true, chapterId: true },
  });
  if (
    task === null ||
    task.taskType !== CHAPTER_DRAFT_TASK_TYPE ||
    task.workId !== fence.workId ||
    task.chapterId !== fence.chapterId
  ) {
    throw invalidTaskInput('任务不是当前 Work / Chapter 的 chapter.draft');
  }

  const work = await db.work.findFirst({
    where: { id: fence.workId, authorId: fence.authorId },
    select: { id: true },
  });
  if (work === null) {
    throw invalidTaskInput('任务所属作品与作者不一致');
  }

  const chapter = await db.chapter.findFirst({
    where: { id: fence.chapterId, workId: fence.workId },
    select: { id: true },
  });
  if (chapter === null) {
    throw invalidTaskInput('任务所属章节与作品不一致');
  }
}

/**
 * 把 C1-C-C 的 Composer 合同安全写入现有 `chapter_contracts`。
 *
 * Provider 失败、fence 丢失、引用变化或写合同失败都会整体回滚：
 * 不写合同、不改章节状态、不写业务表。
 */
export async function persistComposedChapterContract(
  db: PrismaClient,
  input: PersistComposedChapterContractInput,
  telemetry?: AgentCallTelemetry,
): Promise<PersistComposedChapterContractResult> {
  assertFenceShape(input.fence, input.authorId);
  const fence = input.fence;
  await preflightTaskFence(db, fence);

  const { result: composed, sourceRefs: expectedSourceRefs } =
    await composeNovelChapterContractWithSnapshot(db, input, telemetry);

  const frozen = await runWorkWrite(db, fence.workId, async (tx) => {
    await assertTaskFence(tx, fence);

    const task = await tx.generationTask.findUnique({
      where: { id: fence.taskId },
      select: { taskType: true },
    });
    if (task?.taskType !== CHAPTER_DRAFT_TASK_TYPE) {
      throw invalidTaskInput('任务不是 chapter.draft');
    }

    const work = await tx.work.findFirst({
      where: { id: fence.workId, authorId: input.authorId },
      select: { id: true },
    });
    if (work === null) {
      throw invalidTaskInput('任务所属作品与作者不一致');
    }

    const chapter = await tx.chapter.findFirst({
      where: { id: fence.chapterId, workId: fence.workId },
      select: { chapterNo: true },
    });
    if (chapter === null || chapter.chapterNo !== composed.chapterNo) {
      throw invalidTaskInput('目标章节与 Composer 的 chapterNo 不一致');
    }

    // 模型返回后重验：binding / outline / Story Bible / 七类 approved 当前 revision
    // 必须与 Composer 返回引用完全一致；任一变化都拒绝落库。
    const sources = await loadComposerSources(tx, {
      authorId: input.authorId,
      runId: composed.runId,
      chapterNo: composed.chapterNo,
    });

    // 七类 source refs 逐组精确比对：即使 revision 变化后两边都仍是 approved
    // 当前 revision，也必须按 Composer 调用时的 artifactId + revisionNo 拒绝。
    for (const key of COMPOSER_SOURCE_KEYS) {
      const expected = expectedSourceRefs[key];
      const actual = sources.sourceRefs[key];
      if (actual.artifactId !== expected.artifactId || actual.revisionNo !== expected.revisionNo) {
        throw sourceRefsMismatch();
      }
    }

    if (
      sources.workId !== fence.workId ||
      sources.chapterOutlineArtifactId !== composed.chapterOutlineArtifactId ||
      sources.chapterOutlineRevisionNo !== composed.chapterOutlineRevisionNo ||
      sources.storyBibleId !== composed.storyBibleId ||
      sources.storyBibleVersionNo !== composed.storyBibleVersionNo
    ) {
      throw staleComposerDependency();
    }

    return freezeChapterContractInTransaction(tx, fence, composed.contract);
  });

  return {
    contractId: frozen.id,
    chapterId: frozen.chapterId,
    taskId: fence.taskId,
    contractVersionNo: frozen.versionNo,
    goal: frozen.goal,
    targetWords: frozen.targetWords,
    sceneCount: frozen.scenes.length,
    chapterOutlineArtifactId: composed.chapterOutlineArtifactId,
    chapterOutlineRevisionNo: composed.chapterOutlineRevisionNo,
    storyBibleId: composed.storyBibleId,
    storyBibleVersionNo: composed.storyBibleVersionNo,
  };
}
