/**
 * C1-C-C：Composer 的数据库输入装配与纯模型调用。
 *
 * 边界：
 * - 只读：completed bound run、正式一次性 Work 绑定、绑定引用的 approved 当前
 *   Chapter Outline revision、匹配的 Story Bible 当前版本 / nodes、同 Work 前章摘要；
 * - 所有 DB 读取与输入语义检查都在 Provider 调用前完成；
 * - 只调用现有 `runNovelChapterComposer` / 正式 Provider；
 * - 不写 ChapterContract / Chapter / ChapterVersion / Entity / WorkSetting，
 *   不改 run，不决定下一步，不持久化合同；
 * - 返回严格白名单 DTO，不含 prompt / raw response / Key / Cookie / lease / 正文 /
 *   DB 内部字段。
 */

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { isUuid } from '@novel/works';

import { AgentRunner } from '../agent.js';
import {
  MAX_CONTRACT_TARGET_WORDS,
  MIN_CONTRACT_TARGET_WORDS,
  type ChapterStyle,
  type PlannerOutput,
} from '../chapter/types.js';
import { validateJson } from '../json-schema.js';
import type { ModelProvider, ModelUsage } from '../model-types.js';
import {
  MAX_COMPOSER_FOCUS_CHARS,
  MAX_COMPOSER_PRIOR_SUMMARIES,
  runNovelChapterComposer,
  type NovelChapterComposerInput,
  type NovelComposerStoryBibleNode,
} from './chapter-composer-agent.js';
import {
  MAX_CHAPTER_OUTLINE_CHAPTER_NO,
  NOVEL_CHAPTER_OUTLINE_AGENT,
  NOVEL_CHAPTER_OUTLINE_OUTPUT_SCHEMA,
  NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION,
  type NovelChapterOutlineOutput,
} from './chapter-outline-agent.js';
import { STORY_BIBLE_NODE_TYPES, type StoryBibleNodeType } from './story-bible-service.js';

const COMPLETED_RUN_STATUS = 'completed';
const APPROVED_STATUS = 'approved';
const CHAPTER_OUTLINE_ARTIFACT_TYPE = 'chapter_outline';

const SOURCE_KEYS = [
  'concept',
  'world',
  'characters',
  'plot',
  'master_outline',
  'volume_outline',
  'chapter_outline',
] as const;

type SourceKey = (typeof SOURCE_KEYS)[number];

const NODE_TYPES = new Set<string>(STORY_BIBLE_NODE_TYPES);

export interface ComposeNovelChapterContractInput {
  readonly authorId: string;
  readonly runId: unknown;
  readonly chapterNo: unknown;
  readonly authorFocus?: unknown;
  readonly style: unknown;
  readonly targetWords: unknown;
  readonly provider: ModelProvider;
}

/** 安全白名单 DTO：不返回 prompt / raw response / Key / lease / 正文。 */
export interface ComposeNovelChapterContractResult {
  readonly contract: PlannerOutput;
  readonly runId: string;
  readonly chapterNo: number;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
  readonly provider: string;
  readonly model: string;
  readonly usage: ModelUsage;
}

interface PriorSummaryRow {
  readonly chapter_no: number;
  readonly summary: string;
}

interface AssembledInput {
  readonly input: NovelChapterComposerInput;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
}

function dependencyInvalid(): AuthError {
  return new AuthError('NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');
}

function validationFailed(message: string): AuthError {
  return new AuthError('VALIDATION_FAILED', message);
}

/** 畸形 / 他人 run 统一 404，避免探测。 */
function normalizeRunId(value: unknown): string {
  if (!isUuid(value)) {
    throw new AuthError('NOVEL_RUN_NOT_FOUND');
  }
  return value.toLowerCase();
}

function normalizeChapterNo(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_CHAPTER_OUTLINE_CHAPTER_NO
  ) {
    throw validationFailed(`chapterNo 必须是 1..${MAX_CHAPTER_OUTLINE_CHAPTER_NO} 的整数`);
  }
  return value;
}

function normalizeAuthorFocus(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw validationFailed('authorFocus 必须是字符串或 null');
  }
  const focus = value.trim();
  if (focus === '' || focus.length > MAX_COMPOSER_FOCUS_CHARS) {
    throw validationFailed(`authorFocus 长度必须在 1..${MAX_COMPOSER_FOCUS_CHARS} 之间`);
  }
  return focus;
}

function normalizeStyle(value: unknown): ChapterStyle {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw validationFailed('style 必须是对象');
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'tone' && key !== 'pointOfView' && key !== 'pacing') {
      throw validationFailed(`不支持的 style 字段 ${key}`);
    }
  }
  const normalized: { tone: string; pointOfView: string; pacing: string } = {
    tone: '',
    pointOfView: '',
    pacing: '',
  };
  for (const key of ['tone', 'pointOfView', 'pacing'] as const) {
    const raw = record[key];
    if (typeof raw !== 'string') {
      throw validationFailed(`style.${key} 必须是字符串`);
    }
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.length > 100) {
      throw validationFailed(`style.${key} 长度必须在 1..100 之间`);
    }
    normalized[key] = trimmed;
  }
  return normalized;
}

function normalizeTargetWords(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_CONTRACT_TARGET_WORDS ||
    value > MAX_CONTRACT_TARGET_WORDS
  ) {
    throw validationFailed(
      `targetWords 必须是 ${MIN_CONTRACT_TARGET_WORDS}..${MAX_CONTRACT_TARGET_WORDS} 的整数`,
    );
  }
  return value;
}

function assertProvider(value: ModelProvider): void {
  if (typeof value?.name !== 'string' || typeof value?.generateJson !== 'function') {
    throw validationFailed('provider 不合法');
  }
}

function assertNodeType(value: string): StoryBibleNodeType {
  if (!NODE_TYPES.has(value)) {
    throw dependencyInvalid();
  }
  return value as StoryBibleNodeType;
}

/**
 * 读取同一 Work、更早章节、finalized 且摘要对应当前最新 formal version 的摘要。
 *
 * 与 `chapter/review.ts` 的 `loadPriorSummaries` 完全同规则：先按 chapter_no
 * 倒序取最多 20 条，再反转为时间线升序；未来章 / 旧 revision / 跨 Work 摘要
 * 不会被选中。
 */
async function loadPriorSummaries(
  tx: Prisma.TransactionClient,
  workId: string,
  chapterNo: number,
): Promise<string[]> {
  const rows = await tx.$queryRaw<PriorSummaryRow[]>`
    SELECT c."chapter_no" AS chapter_no,
           s."summary" AS summary
      FROM "chapters" c
      JOIN "chapter_summaries" s
        ON s."chapter_id" = c."id"
       AND s."work_id" = c."work_id"
     WHERE c."work_id" = ${workId}::uuid
       AND c."chapter_no" < ${chapterNo}
       AND c."status" = 'finalized'
       AND s."source_version_id" = (
             SELECT v."id"
               FROM "chapter_versions" v
              WHERE v."chapter_id" = c."id"
                AND v."work_id" = c."work_id"
              ORDER BY v."version_no" DESC
              LIMIT 1
           )
     ORDER BY c."chapter_no" DESC
     LIMIT ${MAX_COMPOSER_PRIOR_SUMMARIES}
  `;
  return rows.map((row) => row.summary).reverse();
}

/**
 * 在 RepeatableRead 快照内完成全部 DB 门禁与输入装配。
 *
 * 任何失败都在 Provider 调用前抛出稳定 404 / 409；事务只读，不产生半成品。
 */
async function assembleComposerInput(
  db: PrismaClient,
  params: {
    readonly authorId: string;
    readonly runId: string;
    readonly chapterNo: number;
    readonly authorFocus: string | null;
    readonly style: ChapterStyle;
    readonly targetWords: number;
  },
): Promise<AssembledInput> {
  const { authorId, runId, chapterNo, authorFocus, style, targetWords } = params;

  return db.$transaction(
    async (tx) => {
      const run = await tx.novelRun.findFirst({
        where: { id: runId, authorId },
        select: { id: true, status: true, requestText: true },
      });
      if (run === null) {
        throw new AuthError('NOVEL_RUN_NOT_FOUND');
      }
      if (run.status !== COMPLETED_RUN_STATUS) {
        throw new AuthError('NOVEL_RUN_INVALID_STATE');
      }

      const binding = await tx.novelRunWorkBinding.findUnique({
        where: { runId },
        select: {
          id: true,
          runId: true,
          authorId: true,
          workId: true,
          chapterOutlineArtifactId: true,
          chapterOutlineRevisionNo: true,
        },
      });
      if (binding === null || binding.authorId !== authorId) {
        throw new AuthError('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
      }

      // 绑定引用的 Chapter Outline 必须仍是 approved 当前 revision。
      const outlineArtifact = await tx.novelArtifact.findFirst({
        where: {
          id: binding.chapterOutlineArtifactId,
          runId,
          authorId,
          artifactType: CHAPTER_OUTLINE_ARTIFACT_TYPE,
        },
        select: { id: true, status: true, currentRevision: true },
      });
      if (outlineArtifact === null) {
        throw new AuthError('NOVEL_ARTIFACT_NOT_FOUND');
      }
      if (
        outlineArtifact.status !== APPROVED_STATUS ||
        outlineArtifact.currentRevision !== binding.chapterOutlineRevisionNo
      ) {
        throw new AuthError('NOVEL_ARTIFACT_DECISION_STALE');
      }

      const outlineRevision = await tx.novelArtifactRevision.findUnique({
        where: {
          artifactId_revisionNo: {
            artifactId: outlineArtifact.id,
            revisionNo: binding.chapterOutlineRevisionNo,
          },
        },
        select: { revisionNo: true, schemaVersion: true, sourceAgent: true, content: true },
      });
      if (
        outlineRevision === null ||
        outlineRevision.schemaVersion !== NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION ||
        outlineRevision.sourceAgent !== NOVEL_CHAPTER_OUTLINE_AGENT.name
      ) {
        throw new AuthError('NOVEL_ARTIFACT_DECISION_STALE');
      }
      if (validateJson(NOVEL_CHAPTER_OUTLINE_OUTPUT_SCHEMA, outlineRevision.content).length > 0) {
        throw new AuthError('NOVEL_ARTIFACT_DECISION_STALE');
      }
      const outlineContent = outlineRevision.content as unknown as NovelChapterOutlineOutput;

      // Work 必须有 Story Bible，且 header 的 work / binding / author 与 run 一致。
      const header = await tx.storyBible.findUnique({
        where: { workId: binding.workId },
        select: {
          id: true,
          authorId: true,
          workId: true,
          bindingId: true,
          currentVersion: true,
        },
      });
      if (
        header === null ||
        header.authorId !== authorId ||
        header.workId !== binding.workId ||
        header.bindingId !== binding.id
      ) {
        throw dependencyInvalid();
      }

      const version = await tx.storyBibleVersion.findUnique({
        where: {
          storyBibleId_versionNo: {
            storyBibleId: header.id,
            versionNo: header.currentVersion,
          },
        },
        select: {
          versionNo: true,
          conceptArtifactId: true,
          conceptRevisionNo: true,
          worldArtifactId: true,
          worldRevisionNo: true,
          charactersArtifactId: true,
          charactersRevisionNo: true,
          plotArtifactId: true,
          plotRevisionNo: true,
          masterOutlineArtifactId: true,
          masterOutlineRevisionNo: true,
          volumeOutlineArtifactId: true,
          volumeOutlineRevisionNo: true,
          chapterOutlineArtifactId: true,
          chapterOutlineRevisionNo: true,
        },
      });
      if (version === null) {
        throw dependencyInvalid();
      }

      // current_version 必须是该 Story Bible 的最新版本；不回退旧版本装配。
      const latest = await tx.storyBibleVersion.aggregate({
        where: { storyBibleId: header.id },
        _max: { versionNo: true },
      });
      if (latest._max.versionNo === null || latest._max.versionNo !== header.currentVersion) {
        throw dependencyInvalid();
      }

      const sourceRefs: Record<SourceKey, { artifactId: string; revisionNo: number }> = {
        concept: { artifactId: version.conceptArtifactId, revisionNo: version.conceptRevisionNo },
        world: { artifactId: version.worldArtifactId, revisionNo: version.worldRevisionNo },
        characters: {
          artifactId: version.charactersArtifactId,
          revisionNo: version.charactersRevisionNo,
        },
        plot: { artifactId: version.plotArtifactId, revisionNo: version.plotRevisionNo },
        master_outline: {
          artifactId: version.masterOutlineArtifactId,
          revisionNo: version.masterOutlineRevisionNo,
        },
        volume_outline: {
          artifactId: version.volumeOutlineArtifactId,
          revisionNo: version.volumeOutlineRevisionNo,
        },
        chapter_outline: {
          artifactId: version.chapterOutlineArtifactId,
          revisionNo: version.chapterOutlineRevisionNo,
        },
      };

      // 七类 source refs 必须仍指向同一 run / author 的 approved 当前 revision。
      const artifacts = await tx.novelArtifact.findMany({
        where: { id: { in: SOURCE_KEYS.map((key) => sourceRefs[key].artifactId) } },
        select: {
          id: true,
          runId: true,
          authorId: true,
          artifactType: true,
          status: true,
          currentRevision: true,
        },
      });
      const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
      for (const key of SOURCE_KEYS) {
        const ref = sourceRefs[key];
        const artifact = byId.get(ref.artifactId);
        if (
          artifact === undefined ||
          artifact.runId !== runId ||
          artifact.authorId !== authorId ||
          artifact.artifactType !== key ||
          artifact.status !== APPROVED_STATUS ||
          artifact.currentRevision !== ref.revisionNo
        ) {
          throw dependencyInvalid();
        }
      }

      // 装配的 outline 必须与 Story Bible 记录的 outline 完全一致。
      const storyOutline = sourceRefs.chapter_outline;
      if (
        storyOutline.artifactId !== outlineArtifact.id ||
        storyOutline.revisionNo !== outlineRevision.revisionNo
      ) {
        throw dependencyInvalid();
      }

      const nodeRows = await tx.storyBibleNode.findMany({
        where: { storyBibleId: header.id, versionNo: header.currentVersion },
        select: { nodeType: true, nodeKey: true, ordinal: true, title: true, body: true },
        orderBy: [{ nodeType: 'asc' }, { ordinal: 'asc' }, { nodeKey: 'asc' }],
      });
      if (nodeRows.length === 0) {
        throw dependencyInvalid();
      }
      const nodes: NovelComposerStoryBibleNode[] = nodeRows.map((row) => ({
        nodeType: assertNodeType(row.nodeType),
        nodeKey: row.nodeKey,
        ordinal: row.ordinal,
        title: row.title,
        body: row.body,
      }));

      const priorChapterSummaries = await loadPriorSummaries(tx, binding.workId, chapterNo);

      return {
        input: {
          requestText: run.requestText,
          authorFocus,
          chapterNo,
          chapterOutline: {
            artifactId: outlineArtifact.id,
            revisionNo: outlineRevision.revisionNo,
            content: outlineContent,
          },
          storyBible: { versionNo: version.versionNo, nodes },
          priorChapterSummaries,
          style,
          targetWords,
        },
        chapterOutlineArtifactId: outlineArtifact.id,
        chapterOutlineRevisionNo: outlineRevision.revisionNo,
        storyBibleId: header.id,
        storyBibleVersionNo: version.versionNo,
      };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

/**
 * 装配 Composer 的数据库输入，调用现有 Composer，返回安全合同与引用。
 *
 * Provider 调用在只读事务之后进行；模型失败 / 超时原样传播，不写任何行。
 */
export async function composeNovelChapterContract(
  db: PrismaClient,
  input: ComposeNovelChapterContractInput,
): Promise<ComposeNovelChapterContractResult> {
  const runId = normalizeRunId(input.runId);
  const chapterNo = normalizeChapterNo(input.chapterNo);
  const authorFocus = normalizeAuthorFocus(input.authorFocus);
  const style = normalizeStyle(input.style);
  const targetWords = normalizeTargetWords(input.targetWords);
  assertProvider(input.provider);

  const assembled = await assembleComposerInput(db, {
    authorId: input.authorId,
    runId,
    chapterNo,
    authorFocus,
    style,
    targetWords,
  });

  const result = await runNovelChapterComposer(new AgentRunner(input.provider), assembled.input, {
    temperature: 0,
  });

  return {
    contract: result.output,
    runId,
    chapterNo,
    chapterOutlineArtifactId: assembled.chapterOutlineArtifactId,
    chapterOutlineRevisionNo: assembled.chapterOutlineRevisionNo,
    storyBibleId: assembled.storyBibleId,
    storyBibleVersionNo: assembled.storyBibleVersionNo,
    provider: result.provider,
    model: result.model,
    usage: result.usage,
  };
}
