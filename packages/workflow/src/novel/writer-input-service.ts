/**
 * C1-C-E：Writer DB 输入装配与纯调用。
 *
 * 边界：
 * - 只读：chapter.draft task、frozen ChapterContract、Chapter、completed bound run、
 *   Story Bible 当前版本 / 七类 approved 当前 revision、前章摘要；
 * - 合同中的 goal / mustInclude / mustNotInclude / characters / scenes /
 *   targetWords 是正文主约束，不由模型或调用方改写；
 * - Story Bible 节点 + 前章摘要只做确定性白名单映射，补足角色、地点、关系与
 *   连续性上下文；
 * - 事务外只调用现有 `WRITER_CHAPTER_AGENT`，用现有 `prepareDraftText` 校验正文；
 * - 不写 ChapterCandidate / ChapterVersion / Chapter / Entity / WorkSetting，
 *   不建 Reviewer task，不改 run / task / chapter 状态，无 migration。
 */

import type { Prisma, PrismaClient } from '@novel/db';
import { isUuid } from '@novel/works';

import { AgentRunner } from '../agent.js';
import type { AgentCallTelemetry } from '../chapter/c1-telemetry.js';
import { prepareDraftText, WRITER_CHAPTER_AGENT } from '../chapter/agents.js';
import type { TaskFence } from '../chapter/persistence.js';
import {
  CHAPTER_DRAFT_TASK_TYPE,
  MAX_CONTRACT_TARGET_WORDS,
  MIN_CONTRACT_TARGET_WORDS,
  type ChapterStyle,
  type PlannerScene,
  type ValidatedDraft,
} from '../chapter/types.js';
import { AuthError } from '@novel/auth';
import { NonRetryableTaskError } from '../errors.js';
import type { ModelProvider, ModelUsage } from '../model-types.js';
import {
  loadComposerSources,
  normalizeChapterStyle,
  type ComposerSources,
  type ComposerSourceRefs,
} from './chapter-composer-service.js';

/** Writer 启动允许的章节状态：至少 outlined，关闭态与 planned 均拒绝。 */
const WRITER_CHAPTER_STATUSES = ['outlined', 'drafting', 'in_review'] as const;

const MAX_ENTITY_SUMMARY_CHARS = 500;
const MAX_WRITER_ENTITIES = 30;

export interface ComposeNovelChapterDraftInput {
  readonly authorId: string;
  /** 必须来自已冻结 Composer 合同的现有 `chapter.draft` task。 */
  readonly fence: TaskFence;
  readonly style: unknown;
  readonly provider: ModelProvider;
}

/** 安全白名单 DTO：不返回 prompt / raw / Key / Cookie / lease / requestText / authorFocus。 */
export interface ComposeNovelChapterDraftResult {
  readonly runId: string;
  readonly chapterNo: number;
  readonly contractId: string;
  readonly contractVersionNo: number;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
  readonly text: string;
  readonly wordCount: number;
  readonly provider: string;
  readonly model: string;
  readonly usage: ModelUsage;
}

export interface WriterEntitySummary {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
}

export interface WriterContract {
  readonly goal: string;
  readonly mustInclude: string[];
  readonly mustNotInclude: string[];
  readonly characters: string[];
  readonly scenes: PlannerScene[];
  readonly targetWords: number;
}

interface WriterAgentInput {
  readonly contract: WriterContract;
  readonly characters: WriterEntitySummary[];
  readonly realms: WriterEntitySummary[];
  readonly style: ChapterStyle;
  readonly targetWords: number;
}

interface WriterSources {
  readonly runId: string;
  readonly chapterNo: number;
  readonly contract: WriterContract;
  readonly contractId: string;
  readonly contractVersionNo: number;
  readonly composer: ComposerSources;
  /** 已按 Story Bible 稳定顺序映射的人物节点。 */
  readonly characters: WriterEntitySummary[];
  readonly realms: WriterEntitySummary[];
}

function invalidTaskInput(message: string): NonRetryableTaskError {
  return new NonRetryableTaskError('TASK_INPUT_INVALID', message);
}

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

function assertProvider(provider: ModelProvider): void {
  if (typeof provider?.name !== 'string' || typeof provider?.generateJson !== 'function') {
    throw invalidTaskInput('provider 不合法');
  }
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw invalidTaskInput(`frozen 合同 ${field} 不合法`);
  }
  return value as string[];
}

function sceneArray(value: unknown): PlannerScene[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalidTaskInput('frozen 合同 scenes 不合法');
  }
  return value as PlannerScene[];
}

/** 只从 frozen 合同读取，调用方与模型都不能改写。 */
function toWriterContract(row: {
  goal: string;
  mustInclude: unknown;
  mustNotInclude: unknown;
  sceneBeats: unknown;
  targetWords: number;
}): WriterContract {
  const beats = row.sceneBeats as { scenes?: unknown } | null;
  if (
    !Number.isInteger(row.targetWords) ||
    row.targetWords < MIN_CONTRACT_TARGET_WORDS ||
    row.targetWords > MAX_CONTRACT_TARGET_WORDS
  ) {
    throw invalidTaskInput('frozen 合同 targetWords 不合法');
  }
  return {
    goal: row.goal,
    mustInclude: stringArray(row.mustInclude, 'mustInclude'),
    mustNotInclude: stringArray(row.mustNotInclude, 'mustNotInclude'),
    characters: stringArray(
      (row.sceneBeats as { characters?: unknown } | null)?.characters ?? [],
      'characters',
    ),
    scenes: sceneArray(beats?.scenes),
    targetWords: row.targetWords,
  };
}

function toEntitySummary(node: {
  nodeKey: string;
  title: string;
  body: string;
}): WriterEntitySummary | null {
  if (
    node.nodeKey.length < 1 ||
    node.nodeKey.length > 64 ||
    node.title.length < 1 ||
    node.title.length > 60
  ) {
    return null;
  }
  return {
    id: node.nodeKey,
    name: node.title,
    summary: node.body.slice(0, MAX_ENTITY_SUMMARY_CHARS),
  };
}

/** 确定性映射：character 节点 → characters；其余节点 → realms 上下文。 */
export function buildWriterEntities(sources: ComposerSources): {
  characters: WriterEntitySummary[];
  realms: WriterEntitySummary[];
} {
  const characters: WriterEntitySummary[] = [];
  const realms: WriterEntitySummary[] = [];
  const seenCharacters = new Set<string>();
  const seenRealms = new Set<string>();
  for (const node of sources.nodes) {
    const entity = toEntitySummary(node);
    if (entity === null) {
      continue;
    }
    if (node.nodeType === 'character') {
      if (!seenCharacters.has(entity.id) && characters.length < MAX_WRITER_ENTITIES) {
        seenCharacters.add(entity.id);
        characters.push(entity);
      }
    } else if (!seenRealms.has(entity.id) && realms.length < MAX_WRITER_ENTITIES) {
      seenRealms.add(entity.id);
      realms.push(entity);
    }
  }
  return { characters, realms };
}

/**
 * 前章摘要进入 Writer 的 continuity 上下文通道（realms 的保留前缀），
 * 仍在 entitySummary Schema 范围内；之后再用 Story Bible 节点补足，合计 ≤30。
 */
function buildWriterRealms(
  sources: ComposerSources,
  nodes: WriterEntitySummary[],
): WriterEntitySummary[] {
  const summaries: WriterEntitySummary[] = sources.priorChapterSummaries.map((summary, index) => ({
    id: `prior-summary:${index + 1}`,
    name: `前章摘要 ${index + 1}`,
    summary: summary.slice(0, MAX_ENTITY_SUMMARY_CHARS),
  }));
  return [...summaries, ...nodes].slice(0, MAX_WRITER_ENTITIES);
}

/**
 * 合同点名人物必须逐个命中 Story Bible 当前版本的 character 节点标题。
 *
 * 只有合同人物为空时才允许回落到全部人物；任一点名缺失都在 Provider 前拒绝，
 * 避免模型或调用方用"匹配为空就放宽"绕过 frozen 合同。
 */
export function assertContractCharactersResolved(
  contract: { readonly characters: readonly string[] },
  characters: readonly WriterEntitySummary[],
): void {
  if (contract.characters.length === 0) {
    return;
  }
  const available = new Set(characters.map((entity) => entity.name));
  for (const name of contract.characters) {
    if (!available.has(name)) {
      throw invalidTaskInput('合同点名人物在 approved Story Bible 当前版本中不存在');
    }
  }
}

/** 合同人物非空时只取命中的节点（保持 Story Bible 稳定顺序），否则回落全部。 */
function pickWriterCharacters(
  contract: WriterContract,
  characters: readonly WriterEntitySummary[],
): WriterEntitySummary[] {
  if (contract.characters.length === 0) {
    return [...characters];
  }
  const wanted = new Set(contract.characters);
  return characters.filter((entity) => wanted.has(entity.name));
}

function buildWriterInput(sources: WriterSources, style: ChapterStyle): WriterAgentInput {
  return {
    contract: sources.contract,
    characters: pickWriterCharacters(sources.contract, sources.characters),
    realms: buildWriterRealms(sources.composer, sources.realms),
    style,
    targetWords: sources.contract.targetWords,
  };
}

async function loadWriterSources(
  tx: Prisma.TransactionClient,
  params: {
    readonly authorId: string;
    readonly fence: TaskFence;
  },
): Promise<WriterSources> {
  const { authorId, fence } = params;

  const task = await tx.generationTask.findUnique({
    where: { id: fence.taskId },
    select: {
      taskType: true,
      workId: true,
      chapterId: true,
      status: true,
      lockedBy: true,
      cancelRequestedAt: true,
    },
  });
  if (
    task === null ||
    task.taskType !== CHAPTER_DRAFT_TASK_TYPE ||
    task.workId !== fence.workId ||
    task.chapterId !== fence.chapterId
  ) {
    throw invalidTaskInput('任务不是当前 Work / Chapter 的 chapter.draft');
  }
  // 只读等价 fencing：不取 FOR UPDATE，但必须在 Provider 前确认任务仍归当前 Worker。
  if (task.status !== 'processing') {
    throw invalidTaskInput('任务不是 processing，Writer 不能启动');
  }
  if (task.lockedBy !== fence.workerId) {
    throw invalidTaskInput('任务未由当前 Worker 持有');
  }
  if (task.cancelRequestedAt !== null) {
    throw invalidTaskInput('任务已请求取消，停止调用 Writer');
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
  if (!(WRITER_CHAPTER_STATUSES as readonly string[]).includes(chapter.status)) {
    throw invalidTaskInput('章节状态不允许 Writer 启动');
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

  const binding = await tx.novelRunWorkBinding.findUnique({
    where: { workId: fence.workId },
    select: { runId: true, authorId: true },
  });
  if (binding === null || binding.authorId !== authorId) {
    throw new AuthError('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
  }

  const composer = await loadComposerSources(tx, {
    authorId,
    runId: binding.runId,
    chapterNo: chapter.chapterNo,
  });

  const contract = toWriterContract(contractRow);
  const entities = buildWriterEntities(composer);
  assertContractCharactersResolved(contract, entities.characters);

  return {
    runId: binding.runId,
    chapterNo: chapter.chapterNo,
    contract,
    contractId: contractRow.id,
    contractVersionNo: contractRow.versionNo,
    composer,
    characters: entities.characters,
    realms: entities.realms,
  };
}

/**
 * 内部结果：公开 DTO + Provider 调用时的合同 / 七类 source refs 精确快照。
 *
 * C1-C-F 候选持久化服务用它做 Provider 返回后的逐项比对；其他调用方仍使用
 * `composeNovelChapterDraft`。
 */
export interface ComposeNovelChapterDraftWithSnapshotResult {
  readonly result: ComposeNovelChapterDraftResult;
  readonly contract: WriterContract;
  readonly sourceRefs: ComposerSourceRefs;
  readonly runId: string;
  readonly chapterNo: number;
}

/**
 * 装配 Writer 输入并调用现有 `writer.chapter`，同时返回调用时的引用快照。
 *
 * 所有 DB 门禁在 RepeatableRead 只读事务内完成；Provider 在事务外调用。
 * 成功与失败都不写候选、正式版本、章节状态、Reviewer 任务或业务表。
 */
export async function composeNovelChapterDraftWithSnapshot(
  db: PrismaClient,
  input: ComposeNovelChapterDraftInput,
  telemetry?: AgentCallTelemetry,
): Promise<ComposeNovelChapterDraftWithSnapshotResult> {
  assertFenceShape(input.fence, input.authorId);
  assertProvider(input.provider);
  const style = normalizeChapterStyle(input.style);

  const sources = await db.$transaction(
    (tx) =>
      loadWriterSources(tx, {
        authorId: input.authorId,
        fence: input.fence,
      }),
    { isolationLevel: 'RepeatableRead' },
  );

  // 计量边界：AgentRunner Schema 校验与 `prepareDraftText` 业务校验都通过后才
  // 写 success；Provider 抛错、Schema / 正文长度失败都写 failure。
  const result = await new AgentRunner(input.provider)
    .run<{ text: string }>(WRITER_CHAPTER_AGENT, buildWriterInput(sources, style), {
      temperature: 0,
    })
    .catch(async (error: unknown) => {
      await telemetry?.commitFailure(error);
      throw error;
    });

  let draft: ValidatedDraft;
  try {
    draft = prepareDraftText(result.output.text);
  } catch (error) {
    await telemetry?.commitFailure(error);
    throw error;
  }
  await telemetry?.commitSuccess();

  return {
    result: {
      runId: sources.runId,
      chapterNo: sources.chapterNo,
      contractId: sources.contractId,
      contractVersionNo: sources.contractVersionNo,
      chapterOutlineArtifactId: sources.composer.chapterOutlineArtifactId,
      chapterOutlineRevisionNo: sources.composer.chapterOutlineRevisionNo,
      storyBibleId: sources.composer.storyBibleId,
      storyBibleVersionNo: sources.composer.storyBibleVersionNo,
      text: draft.text,
      wordCount: draft.wordCount,
      provider: result.provider,
      model: result.model,
      usage: result.usage,
    },
    contract: sources.contract,
    sourceRefs: sources.composer.sourceRefs,
    runId: sources.runId,
    chapterNo: sources.chapterNo,
  };
}

/**
 * 装配 Writer 输入并纯调用现有 `writer.chapter`，返回安全正文与引用。
 *
 * 所有 DB 门禁在 RepeatableRead 只读事务内完成；Provider 在事务外调用。
 * 成功与失败都不写候选、正式版本、章节状态、Reviewer 任务或业务表。
 */
export async function composeNovelChapterDraft(
  db: PrismaClient,
  input: ComposeNovelChapterDraftInput,
): Promise<ComposeNovelChapterDraftResult> {
  return (await composeNovelChapterDraftWithSnapshot(db, input)).result;
}
