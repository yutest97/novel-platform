/**
 * C1-C-F：Writer 候选持久化与 Reviewer 入队。
 *
 * 流程：
 * 1. Provider 前复用现有 `markChapterDrafting`，把章节从 `planned / outlined`
 *    推进到 `drafting`（A1 既有语义：Writer 启动后失败也保留该里程碑）；
 * 2. 调用 C1-C-E `composeNovelChapterDraft`，模型调用在长事务之外；
 * 3. Provider 返回后重新进入 Work 写锁事务，**不复用 Provider 前的只读快照**：
 *    重新执行 `assertTaskFence`、frozen 合同归属、章节开放状态、completed
 *    bound run、Story Bible 当前版本、七类 approved 当前 revision、合同人物
 *    白名单，并把 Provider 调用时的合同 / outline / Story Bible / source refs
 *    与事务内重读逐项比对；
 * 4. 复核通过后只调用现有 `persistChapterCandidateInTransaction`：候选、章节
 *    `in_review`、`chapter.candidate_created` 审计、`chapter.review` 任务同事务；
 * 5. 不复制版本分配 / fence / 章节状态 / Reviewer task 规则，不写 ChapterVersion /
 *    Entity / WorkSetting / Story Bible，无 migration。
 */

import type { Prisma, PrismaClient } from '@novel/db';
import { isUuid, runWorkWrite } from '@novel/works';

import {
  asScenes,
  asStringArray,
  assertTaskFence,
  markChapterDrafting,
  persistChapterCandidateInTransaction,
  type ReviewTaskSpec,
  type TaskFence,
} from '../chapter/persistence.js';
import {
  CHAPTER_DRAFT_TASK_TYPE,
  isChapterOpenForGeneration,
  type FrozenContract,
  type PlannerOutput,
  type ValidatedDraft,
} from '../chapter/types.js';
import type { AgentCallTelemetry } from '../chapter/c1-telemetry.js';
import { NonRetryableTaskError } from '../errors.js';
import type { ModelProvider } from '../model-types.js';
import { canonicalJsonStringify } from '../request-hash.js';
import {
  COMPOSER_SOURCE_KEYS,
  loadComposerSources,
  type ComposerSourceRefs,
} from './chapter-composer-service.js';
import {
  assertContractCharactersResolved,
  buildWriterEntities,
  composeNovelChapterDraftWithSnapshot,
  type ComposeNovelChapterDraftResult,
  type WriterContract,
} from './writer-input-service.js';

export interface PersistNovelChapterCandidateInput {
  readonly authorId: string;
  /** 必须来自已冻结 Composer 合同的现有 `chapter.draft` task。 */
  readonly fence: TaskFence;
  readonly style: unknown;
  readonly provider: ModelProvider;
  /** 服务端配置，只接受 `{ provider, model }`；不接受客户端 prompt。 */
  readonly reviewTaskSpec: ReviewTaskSpec;
}

/** 安全白名单 DTO：不返回 prompt / raw response / Key / Cookie / lease / 正文。 */
export interface PersistNovelChapterCandidateResult {
  readonly candidateId: string;
  readonly chapterId: string;
  readonly taskId: string;
  readonly contractId: string;
  readonly contractVersionNo: number;
  readonly wordCount: number;
  readonly reviewTaskId: string;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
}

function invalidTaskInput(message: string): NonRetryableTaskError {
  return new NonRetryableTaskError('TASK_INPUT_INVALID', message);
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

/** Reviewer task 只能来自服务端配置：只允许 provider / model 两个字段。 */
function assertReviewTaskSpec(spec: ReviewTaskSpec): void {
  if (typeof spec !== 'object' || spec === null) {
    throw invalidTaskInput('reviewTaskSpec 不合法');
  }
  for (const key of Object.keys(spec)) {
    if (key !== 'provider' && key !== 'model') {
      throw invalidTaskInput('reviewTaskSpec 只接受服务端 provider / model');
    }
  }
  if (
    typeof spec.provider !== 'string' ||
    spec.provider.trim() === '' ||
    typeof spec.model !== 'string' ||
    spec.model.trim() === ''
  ) {
    throw invalidTaskInput('reviewTaskSpec 不合法');
  }
}

interface ContractRow {
  readonly id: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly generationTaskId: string;
  readonly versionNo: number;
  readonly goal: string;
  readonly mustInclude: unknown;
  readonly mustNotInclude: unknown;
  readonly sceneBeats: unknown;
  readonly targetWords: number;
  readonly status: string;
}

function toFrozenContract(row: ContractRow): FrozenContract {
  const beats =
    typeof row.sceneBeats === 'object' && row.sceneBeats !== null
      ? (row.sceneBeats as Record<string, unknown>)
      : {};
  const contract: FrozenContract = {
    id: row.id,
    workId: row.workId,
    chapterId: row.chapterId,
    generationTaskId: row.generationTaskId,
    versionNo: row.versionNo,
    goal: row.goal,
    mustInclude: asStringArray(row.mustInclude),
    mustNotInclude: asStringArray(row.mustNotInclude),
    characters: asStringArray(beats['characters']),
    scenes: asScenes(beats['scenes']),
    targetWords: row.targetWords,
    status: 'frozen',
  };
  if (contract.goal === '' || contract.scenes.length === 0) {
    throw new NonRetryableTaskError('WORKFLOW_INTERNAL_ERROR', '章节合同数据不完整');
  }
  return contract;
}

function toPlan(contract: FrozenContract): PlannerOutput {
  return {
    goal: contract.goal,
    mustInclude: [...contract.mustInclude],
    mustNotInclude: [...contract.mustNotInclude],
    characters: [...contract.characters],
    scenes: [...contract.scenes],
    targetWords: contract.targetWords,
  };
}

/** Provider 调用时的合同快照与事务内重读逐项一致。 */
function sameContract(snapshot: WriterContract, current: FrozenContract): boolean {
  return (
    snapshot.goal === current.goal &&
    snapshot.targetWords === current.targetWords &&
    canonicalJsonStringify(snapshot.mustInclude) === canonicalJsonStringify(current.mustInclude) &&
    canonicalJsonStringify(snapshot.mustNotInclude) ===
      canonicalJsonStringify(current.mustNotInclude) &&
    canonicalJsonStringify(snapshot.characters) === canonicalJsonStringify(current.characters) &&
    canonicalJsonStringify(snapshot.scenes) === canonicalJsonStringify(current.scenes)
  );
}

interface RevalidatedSources {
  readonly contract: FrozenContract;
  readonly plan: PlannerOutput;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
}

/**
 * 在 Work 写锁事务内重新校验全部写入门禁。
 *
 * `composed` / `snapshot` 只在真的调用了 Provider 时提供；提供时必须与事务内
 * 重读逐项一致，否则整体回滚。
 */
async function revalidateInWriteLock(
  tx: Prisma.TransactionClient,
  params: {
    readonly authorId: string;
    readonly fence: TaskFence;
    readonly composed: ComposeNovelChapterDraftResult | null;
    readonly snapshot: {
      readonly contract: WriterContract;
      readonly sourceRefs: ComposerSourceRefs;
    } | null;
  },
): Promise<RevalidatedSources> {
  const { authorId, fence, composed, snapshot } = params;

  await assertTaskFence(tx, fence);

  const task = await tx.generationTask.findUnique({
    where: { id: fence.taskId },
    select: { taskType: true },
  });
  if (task?.taskType !== CHAPTER_DRAFT_TASK_TYPE) {
    throw invalidTaskInput('任务不是 chapter.draft');
  }

  const work = await tx.work.findFirst({
    where: { id: fence.workId, authorId },
    select: { id: true },
  });
  if (work === null) {
    throw invalidTaskInput('任务所属作品与作者不一致');
  }

  const chapter = await tx.chapter.findFirst({
    where: { id: fence.chapterId, workId: fence.workId },
    select: { chapterNo: true, status: true },
  });
  if (chapter === null) {
    throw invalidTaskInput('任务所属章节与作品不一致');
  }
  if (!isChapterOpenForGeneration(chapter.status)) {
    throw invalidTaskInput('章节已定稿或已废弃，不能写入候选');
  }

  const contractRow = await tx.chapterContract.findUnique({
    where: { generationTaskId: fence.taskId },
    select: {
      id: true,
      workId: true,
      chapterId: true,
      generationTaskId: true,
      versionNo: true,
      goal: true,
      mustInclude: true,
      mustNotInclude: true,
      sceneBeats: true,
      targetWords: true,
      status: true,
    },
  });
  if (
    contractRow === null ||
    contractRow.status !== 'frozen' ||
    contractRow.workId !== fence.workId ||
    contractRow.chapterId !== fence.chapterId ||
    contractRow.generationTaskId !== fence.taskId
  ) {
    throw invalidTaskInput('当前任务没有归属一致的 frozen 章节合同');
  }
  const contract = toFrozenContract(contractRow);

  const binding = await tx.novelRunWorkBinding.findUnique({
    where: { workId: fence.workId },
    select: { runId: true, authorId: true },
  });
  if (binding === null || binding.authorId !== authorId) {
    throw invalidTaskInput('任务所属作品没有正式 binding');
  }
  if (composed !== null && binding.runId !== composed.runId) {
    throw invalidTaskInput('completed bound run 已变化');
  }

  // completed bound run、Story Bible 当前版本、七类 approved 当前 revision
  // 全部在写锁内重新读取；不复用 Provider 前的只读快照。
  const sources = await loadComposerSources(tx, {
    authorId,
    runId: binding.runId,
    chapterNo: chapter.chapterNo,
  });
  if (sources.workId !== fence.workId) {
    throw invalidTaskInput('bound run 与 Work 归属不一致');
  }

  // 合同点名人物仍必须全部命中当前 Story Bible character 节点。
  const entities = buildWriterEntities(sources);
  assertContractCharactersResolved(contract, entities.characters);

  if (composed !== null && snapshot !== null) {
    for (const key of COMPOSER_SOURCE_KEYS) {
      const expected = snapshot.sourceRefs[key];
      const actual = sources.sourceRefs[key];
      if (actual.artifactId !== expected.artifactId || actual.revisionNo !== expected.revisionNo) {
        throw invalidTaskInput('Composer source refs 精确不匹配，拒绝写入候选');
      }
    }
    if (
      composed.contractId !== contract.id ||
      composed.contractVersionNo !== contract.versionNo ||
      composed.chapterOutlineArtifactId !== sources.chapterOutlineArtifactId ||
      composed.chapterOutlineRevisionNo !== sources.chapterOutlineRevisionNo ||
      composed.storyBibleId !== sources.storyBibleId ||
      composed.storyBibleVersionNo !== sources.storyBibleVersionNo ||
      !sameContract(snapshot.contract, contract)
    ) {
      throw invalidTaskInput('Writer 返回引用与当前冻结合同 / Story Bible 不一致');
    }
  }

  return {
    contract,
    plan: toPlan(contract),
    chapterOutlineArtifactId: sources.chapterOutlineArtifactId,
    chapterOutlineRevisionNo: sources.chapterOutlineRevisionNo,
    storyBibleId: sources.storyBibleId,
    storyBibleVersionNo: sources.storyBibleVersionNo,
  };
}

/**
 * 把 `composeNovelChapterDraft` 的结果安全落为 `chapter_candidates`，同事务推进
 * 章节 `in_review`、写审计并幂等创建 Reviewer task。
 *
 * - 同 task 已有候选 → 复用且不重复审计，Provider 不再调用；缺 Reviewer task
 *   时同事务补齐；
 * - 不同 task 同 chapter → 各自独立候选，不覆盖旧候选；
 * - Provider 失败 / 复核失败 / 写入失败 → 候选、章节状态、审计整体回滚；
 *   Provider 失败时章节保留 `drafting`（A1 语义），不推进 `in_review`。
 */
export async function persistNovelChapterCandidate(
  db: PrismaClient,
  input: PersistNovelChapterCandidateInput,
  telemetry?: AgentCallTelemetry,
): Promise<PersistNovelChapterCandidateResult> {
  const { authorId, fence } = input;
  assertFenceShape(fence, authorId);
  assertReviewTaskSpec(input.reviewTaskSpec);

  // 幂等重试：已有候选时不再调用 Writer（Provider 0 次），直接进入写锁复核。
  const existing = await db.chapterCandidate.findUnique({
    where: { generationTaskId: fence.taskId },
    select: { content: true, wordCount: true },
  });

  // Provider 前复用现有状态迁移：planned / outlined → drafting。
  await markChapterDrafting({ db, fence });

  let composed: ComposeNovelChapterDraftResult | null = null;
  let snapshot: { contract: WriterContract; sourceRefs: ComposerSourceRefs } | null = null;
  let draft: ValidatedDraft;
  if (existing === null) {
    const composedWithSnapshot = await composeNovelChapterDraftWithSnapshot(
      db,
      {
        authorId,
        fence,
        style: input.style,
        provider: input.provider,
      },
      telemetry,
    );
    composed = composedWithSnapshot.result;
    snapshot = {
      contract: composedWithSnapshot.contract,
      sourceRefs: composedWithSnapshot.sourceRefs,
    };
    draft = { text: composed.text, wordCount: composed.wordCount };
  } else {
    draft = { text: existing.content, wordCount: existing.wordCount };
  }

  const persisted = await runWorkWrite(db, fence.workId, async (tx) => {
    const revalidated = await revalidateInWriteLock(tx, {
      authorId,
      fence,
      composed,
      snapshot,
    });
    const candidate = await persistChapterCandidateInTransaction(tx, {
      fence,
      contract: revalidated.contract,
      draft,
      plan: revalidated.plan,
      review: input.reviewTaskSpec,
    });
    return { revalidated, candidate };
  });

  return {
    candidateId: persisted.candidate.id,
    chapterId: fence.chapterId,
    taskId: fence.taskId,
    contractId: persisted.revalidated.contract.id,
    contractVersionNo: persisted.revalidated.contract.versionNo,
    wordCount: persisted.candidate.wordCount,
    reviewTaskId: persisted.candidate.reviewTaskId,
    chapterOutlineArtifactId: persisted.revalidated.chapterOutlineArtifactId,
    chapterOutlineRevisionNo: persisted.revalidated.chapterOutlineRevisionNo,
    storyBibleId: persisted.revalidated.storyBibleId,
    storyBibleVersionNo: persisted.revalidated.storyBibleVersionNo,
  };
}
