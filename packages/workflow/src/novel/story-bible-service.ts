/**
 * Story Bible 投影、revision 与只读核心（C1-B-D-B / C1-B-D-C-A / C1-B-D-C-B）。
 *
 * 边界：
 * - 只读一次性绑定 run 的七类 approved 当前 revision，投影为规范化 nodes；
 * - 只写 `story_bibles` / `story_bible_versions` / `story_bible_nodes`；
 * - revision 只接受作者提交的完整节点集，append-only 写 version + 1；
 * - 只读 reader 支持按 storyBibleId / Work 读取 manifest、版本列表与 nodes；
 * - 不接 Coordinator / HTTP / UI，不写 `work_settings` / `entities` / `entity_attributes`，
 *   不创建 Chapter / 正文；
 * - 不接受调用方传入 content / revision，来源只从数据库读取。
 *
 * 确定性：
 * - 节点 key / 排序 / metadata 全部由结构化候选字段机械生成；
 * - `source_digest` 使用规范 JSON（键排序）计算，同来源重复调用返回同一 v1；
 * - title / body 使用同一 canonical text（CRLF/CR → LF + trim）参与 digest。
 */

import { AuthError } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { lockWork } from '@novel/works';

import { AgentOutputInvalidError } from '../agent.js';
import { contentHashOf, stableStringify } from './artifact-support.js';
import {
  NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION,
  validateNovelChapterOutlineOutput,
  type NovelChapterOutlineOutput,
} from './chapter-outline-agent.js';
import {
  NOVEL_CHARACTERS_SCHEMA_VERSION,
  validateNovelCharactersOutput,
  type NovelCharactersOutput,
} from './characters-agent.js';
import {
  NOVEL_CONCEPT_SCHEMA_VERSION,
  validateNovelConceptOutput,
  type NovelConceptOutput,
} from './concept-agent.js';
import {
  NOVEL_MASTER_OUTLINE_SCHEMA_VERSION,
  validateNovelMasterOutlineOutput,
  type NovelMasterOutlineOutput,
} from './master-outline-agent.js';
import {
  NOVEL_PLOT_SCHEMA_VERSION,
  validateNovelPlotOutput,
  type NovelPlotOutput,
} from './plot-agent.js';
import {
  NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION,
  validateNovelVolumeOutlineOutput,
  type NovelVolumeOutlineOutput,
} from './volume-outline-agent.js';
import {
  NOVEL_WORLD_SCHEMA_VERSION,
  validateNovelWorldOutput,
  type NovelWorldOutput,
} from './world-agent.js';

/** 本卡只产生 v1。 */
export const STORY_BIBLE_INITIAL_VERSION = 1;

/** 稳定节点类型白名单（与 migration CHECK 一致）。 */
export const STORY_BIBLE_NODE_TYPES = [
  'concept',
  'world_overview',
  'world_rule',
  'location',
  'faction',
  'world_history',
  'constraint',
  'character',
  'relationship',
  'plot',
  'master_act',
  'volume',
  'chapter',
  'scene',
  'foreshadowing',
  'question',
] as const;

export type StoryBibleNodeType = (typeof STORY_BIBLE_NODE_TYPES)[number];

const APPROVED_STATUS = 'approved';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SourceIdentity {
  readonly type: string;
  readonly schemaVersion: string;
  readonly sourceAgent: string;
}

const SOURCE_IDENTITIES = {
  concept: {
    type: 'concept',
    schemaVersion: NOVEL_CONCEPT_SCHEMA_VERSION,
    sourceAgent: 'novel.concept',
  },
  world: {
    type: 'world',
    schemaVersion: NOVEL_WORLD_SCHEMA_VERSION,
    sourceAgent: 'novel.world',
  },
  characters: {
    type: 'characters',
    schemaVersion: NOVEL_CHARACTERS_SCHEMA_VERSION,
    sourceAgent: 'novel.characters',
  },
  plot: {
    type: 'plot',
    schemaVersion: NOVEL_PLOT_SCHEMA_VERSION,
    sourceAgent: 'novel.plot',
  },
  master_outline: {
    type: 'master_outline',
    schemaVersion: NOVEL_MASTER_OUTLINE_SCHEMA_VERSION,
    sourceAgent: 'novel.outline.master',
  },
  volume_outline: {
    type: 'volume_outline',
    schemaVersion: NOVEL_VOLUME_OUTLINE_SCHEMA_VERSION,
    sourceAgent: 'novel.outline.volume',
  },
  chapter_outline: {
    type: 'chapter_outline',
    schemaVersion: NOVEL_CHAPTER_OUTLINE_SCHEMA_VERSION,
    sourceAgent: 'novel.outline.chapter',
  },
} as const satisfies Record<string, SourceIdentity>;

export interface ProjectStoryBibleV1Input {
  readonly authorId: string;
  readonly bindingId: string;
}

export interface StoryBibleSourceView {
  readonly artifactId: string;
  readonly revisionNo: number;
}

export interface StoryBibleSourcesView {
  readonly concept: StoryBibleSourceView;
  readonly world: StoryBibleSourceView;
  readonly characters: StoryBibleSourceView;
  readonly plot: StoryBibleSourceView;
  readonly master_outline: StoryBibleSourceView;
  readonly volume_outline: StoryBibleSourceView;
  readonly chapter_outline: StoryBibleSourceView;
}

export interface StoryBibleVersionView {
  readonly storyBibleId: string;
  readonly versionNo: number;
  readonly sourceDigest: string;
  readonly sources: StoryBibleSourcesView;
  readonly createdAt: Date;
}

export interface StoryBibleManifestView {
  readonly storyBibleId: string;
  readonly authorId: string;
  readonly workId: string;
  readonly bindingId: string;
  readonly currentVersion: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: StoryBibleVersionView;
}

export interface StoryBibleNodeView {
  readonly nodeId: string;
  readonly nodeType: StoryBibleNodeType;
  readonly nodeKey: string;
  readonly parentKey: string | null;
  readonly ordinal: number;
  readonly title: string;
  readonly body: string;
  readonly metadata: Prisma.JsonValue;
  readonly createdAt: Date;
}

export interface StoryBibleNodesView {
  readonly storyBibleId: string;
  readonly versionNo: number;
  readonly sourceDigest: string;
  readonly nodes: readonly StoryBibleNodeView[];
}

export interface ProjectStoryBibleV1Result {
  readonly storyBibleId: string;
  readonly authorId: string;
  readonly workId: string;
  readonly bindingId: string;
  readonly versionNo: number;
  readonly sourceDigest: string;
  readonly nodeCount: number;
  /** 同一 binding / 同一 digest 重复调用时为 true；本次没有新增行。 */
  readonly deduplicated: boolean;
}

/** 作者提交的完整节点集中的一个节点；只允许七个字段。 */
export interface StoryBibleRevisionNodeInput {
  readonly nodeType: StoryBibleNodeType;
  readonly nodeKey: string;
  readonly parentKey: string | null;
  readonly ordinal: number;
  readonly title: string;
  readonly body: string;
  readonly metadata?: Record<string, unknown>;
}

export interface CreateStoryBibleRevisionInput {
  readonly authorId: string;
  readonly storyBibleId: string;
  readonly expectedCurrentVersion: number;
  /** 完整节点集（非 patch）；服务负责规范排序并写入 version + 1。 */
  readonly nodes: readonly StoryBibleRevisionNodeInput[];
}

export interface CreateStoryBibleRevisionResult {
  readonly storyBibleId: string;
  readonly versionNo: number;
  readonly sourceDigest: string;
  readonly nodeCount: number;
  /** 输入内容与当前版本一致时为 true；本次没有新增 version / node。 */
  readonly deduplicated: boolean;
}

export interface ListStoryBibleVersionsInput {
  readonly authorId: string;
  readonly storyBibleId: string;
}

export interface ReadStoryBibleInput {
  readonly authorId: string;
  readonly storyBibleId: string;
}

/** 按 Work 解析当前 Story Bible；不接受客户端自报 storyBibleId。 */
export interface ReadStoryBibleByWorkInput {
  readonly authorId: string;
  readonly workId: string;
}

export interface ReadStoryBibleVersionInput extends ReadStoryBibleInput {
  readonly versionNo: number;
}

export interface ReadStoryBibleNodesInput extends ReadStoryBibleInput {
  /** 省略时读取 `current_version`。 */
  readonly versionNo?: number;
}

interface StoryBibleNodeDraft {
  readonly nodeType: StoryBibleNodeType;
  readonly nodeKey: string;
  readonly parentKey: string | null;
  readonly ordinal: number;
  readonly title: string;
  readonly body: string;
  readonly metadata: Record<string, unknown>;
}

interface LoadedSource<T> {
  readonly artifactId: string;
  readonly revisionNo: number;
  readonly content: T;
  readonly dependsOnArtifactId: string | null;
  readonly dependsOnRevisionNo: number | null;
}

interface ApprovedStoryChain {
  readonly concept: LoadedSource<NovelConceptOutput>;
  readonly world: LoadedSource<NovelWorldOutput>;
  readonly characters: LoadedSource<NovelCharactersOutput>;
  readonly plot: LoadedSource<NovelPlotOutput>;
  readonly masterOutline: LoadedSource<NovelMasterOutlineOutput>;
  readonly volumeOutline: LoadedSource<NovelVolumeOutlineOutput>;
  readonly chapterOutline: LoadedSource<NovelChapterOutlineOutput>;
}

const HEADER_SELECT = {
  id: true,
  authorId: true,
  workId: true,
  bindingId: true,
  currentVersion: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.StoryBibleSelect;

const VERSION_SELECT = {
  storyBibleId: true,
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
  sourceDigest: true,
  createdAt: true,
} as const satisfies Prisma.StoryBibleVersionSelect;

const NODE_SELECT = {
  id: true,
  nodeType: true,
  nodeKey: true,
  parentKey: true,
  ordinal: true,
  title: true,
  body: true,
  metadata: true,
  createdAt: true,
} as const satisfies Prisma.StoryBibleNodeSelect;

type HeaderRow = Prisma.StoryBibleGetPayload<{ select: typeof HEADER_SELECT }>;
type VersionRow = Prisma.StoryBibleVersionGetPayload<{ select: typeof VERSION_SELECT }>;
type NodeRow = Prisma.StoryBibleNodeGetPayload<{ select: typeof NODE_SELECT }>;

function normalizeBindingId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new AuthError('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
  }
  return value.toLowerCase();
}

function normalizeStoryBibleId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
  }
  return value.toLowerCase();
}

/** Work 定位失败与"无 Story Bible"返回同一 404，避免探测作品是否存在。 */
function normalizeWorkId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
  }
  return value.toLowerCase();
}

function normalizeVersionNo(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
  }
  return value;
}

function dependencyInvalid(): AuthError {
  return new AuthError('NOVEL_STORY_BIBLE_DEPENDENCY_INVALID');
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'P2002';
}

function isConstraintViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'P2003' || code === 'P2010';
}

function toVersionView(row: VersionRow): StoryBibleVersionView {
  return {
    storyBibleId: row.storyBibleId,
    versionNo: row.versionNo,
    sourceDigest: row.sourceDigest,
    sources: sourcesOfVersion(row),
    createdAt: row.createdAt,
  };
}

/** 七类来源键的稳定顺序；digest 与 guard 都使用它。 */
const SOURCE_KEYS = [
  'concept',
  'world',
  'characters',
  'plot',
  'master_outline',
  'volume_outline',
  'chapter_outline',
] as const;

function sourcesOfVersion(row: VersionRow): StoryBibleSourcesView {
  return {
    concept: { artifactId: row.conceptArtifactId, revisionNo: row.conceptRevisionNo },
    world: { artifactId: row.worldArtifactId, revisionNo: row.worldRevisionNo },
    characters: {
      artifactId: row.charactersArtifactId,
      revisionNo: row.charactersRevisionNo,
    },
    plot: { artifactId: row.plotArtifactId, revisionNo: row.plotRevisionNo },
    master_outline: {
      artifactId: row.masterOutlineArtifactId,
      revisionNo: row.masterOutlineRevisionNo,
    },
    volume_outline: {
      artifactId: row.volumeOutlineArtifactId,
      revisionNo: row.volumeOutlineRevisionNo,
    },
    chapter_outline: {
      artifactId: row.chapterOutlineArtifactId,
      revisionNo: row.chapterOutlineRevisionNo,
    },
  };
}

function toManifestView(header: HeaderRow, version: VersionRow): StoryBibleManifestView {
  return {
    storyBibleId: header.id,
    authorId: header.authorId,
    workId: header.workId,
    bindingId: header.bindingId,
    currentVersion: header.currentVersion,
    createdAt: header.createdAt,
    updatedAt: header.updatedAt,
    version: toVersionView(version),
  };
}

function toNodeView(row: NodeRow): StoryBibleNodeView {
  return {
    nodeId: row.id,
    nodeType: row.nodeType as StoryBibleNodeType,
    nodeKey: row.nodeKey,
    parentKey: row.parentKey,
    ordinal: row.ordinal,
    title: row.title,
    body: row.body,
    metadata: row.metadata,
    createdAt: row.createdAt,
  };
}

function dependencyOf<T>(source: LoadedSource<T>): { artifactId: string; revisionNo: number } {
  if (source.dependsOnArtifactId === null || source.dependsOnRevisionNo === null) {
    throw dependencyInvalid();
  }
  return { artifactId: source.dependsOnArtifactId, revisionNo: source.dependsOnRevisionNo };
}

function assertDependsOn<T>(
  source: LoadedSource<T>,
  expected: { readonly artifactId: string; readonly revisionNo: number },
): void {
  const dependency = dependencyOf(source);
  if (
    dependency.artifactId !== expected.artifactId ||
    dependency.revisionNo !== expected.revisionNo
  ) {
    throw dependencyInvalid();
  }
}

async function loadSource<T>(
  db: Prisma.TransactionClient,
  runId: string,
  authorId: string,
  identity: SourceIdentity,
): Promise<LoadedSource<T>> {
  const artifact = await db.novelArtifact.findFirst({
    where: {
      runId,
      authorId,
      artifactType: identity.type,
      status: APPROVED_STATUS,
    },
    select: { id: true, currentRevision: true },
  });
  if (artifact === null) {
    throw dependencyInvalid();
  }

  const revision = await db.novelArtifactRevision.findUnique({
    where: {
      artifactId_revisionNo: {
        artifactId: artifact.id,
        revisionNo: artifact.currentRevision,
      },
    },
    select: {
      revisionNo: true,
      schemaVersion: true,
      sourceAgent: true,
      content: true,
      dependsOnArtifactId: true,
      dependsOnRevisionNo: true,
    },
  });
  if (
    revision === null ||
    revision.schemaVersion !== identity.schemaVersion ||
    revision.sourceAgent !== identity.sourceAgent
  ) {
    throw dependencyInvalid();
  }

  return {
    artifactId: artifact.id,
    revisionNo: revision.revisionNo,
    content: revision.content as T,
    dependsOnArtifactId: revision.dependsOnArtifactId,
    dependsOnRevisionNo: revision.dependsOnRevisionNo,
  };
}

function validateContent<T>(validate: () => T): T {
  try {
    return validate();
  } catch (error) {
    if (error instanceof AgentOutputInvalidError) {
      throw dependencyInvalid();
    }
    throw error;
  }
}

/**
 * 沿 Chapter Outline 依赖链读取并校验七类 approved 当前 revision。
 *
 * 任何缺失 / 非 approved / schema / source agent 不匹配 / 依赖链断点都统一
 * `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`，不泄露其它作者或其它 run 的资源。
 */
async function loadApprovedStoryChain(
  db: Prisma.TransactionClient,
  runId: string,
  authorId: string,
): Promise<ApprovedStoryChain> {
  const concept = await loadSource<NovelConceptOutput>(
    db,
    runId,
    authorId,
    SOURCE_IDENTITIES.concept,
  );
  const world = await loadSource<NovelWorldOutput>(db, runId, authorId, SOURCE_IDENTITIES.world);
  const characters = await loadSource<NovelCharactersOutput>(
    db,
    runId,
    authorId,
    SOURCE_IDENTITIES.characters,
  );
  const plot = await loadSource<NovelPlotOutput>(db, runId, authorId, SOURCE_IDENTITIES.plot);
  const masterOutline = await loadSource<NovelMasterOutlineOutput>(
    db,
    runId,
    authorId,
    SOURCE_IDENTITIES.master_outline,
  );
  const volumeOutline = await loadSource<NovelVolumeOutlineOutput>(
    db,
    runId,
    authorId,
    SOURCE_IDENTITIES.volume_outline,
  );
  const chapterOutline = await loadSource<NovelChapterOutlineOutput>(
    db,
    runId,
    authorId,
    SOURCE_IDENTITIES.chapter_outline,
  );

  if (concept.dependsOnArtifactId !== null || concept.dependsOnRevisionNo !== null) {
    throw dependencyInvalid();
  }

  const conceptRef = { artifactId: concept.artifactId, revisionNo: concept.revisionNo };
  const worldRef = { artifactId: world.artifactId, revisionNo: world.revisionNo };
  const charactersRef = {
    artifactId: characters.artifactId,
    revisionNo: characters.revisionNo,
  };
  const plotRef = { artifactId: plot.artifactId, revisionNo: plot.revisionNo };
  const masterRef = {
    artifactId: masterOutline.artifactId,
    revisionNo: masterOutline.revisionNo,
  };
  const volumeRef = {
    artifactId: volumeOutline.artifactId,
    revisionNo: volumeOutline.revisionNo,
  };

  assertDependsOn(world, conceptRef);
  assertDependsOn(characters, worldRef);
  assertDependsOn(plot, charactersRef);
  assertDependsOn(masterOutline, plotRef);
  assertDependsOn(volumeOutline, masterRef);
  assertDependsOn(chapterOutline, volumeRef);

  const conceptContent = validateContent(() => validateNovelConceptOutput(concept.content));
  const worldContent = validateContent(() => validateNovelWorldOutput(world.content));
  const charactersContent = validateContent(() =>
    validateNovelCharactersOutput(characters.content),
  );
  const allowedCharacterKeys = charactersContent.characters.map(
    (character) => character.characterKey,
  );
  const plotContent = validateContent(() =>
    validateNovelPlotOutput(plot.content, allowedCharacterKeys),
  );
  const masterContent = validateContent(() =>
    validateNovelMasterOutlineOutput(masterOutline.content, allowedCharacterKeys),
  );
  const volumeContent = validateContent(() =>
    validateNovelVolumeOutlineOutput(volumeOutline.content, allowedCharacterKeys),
  );
  const approvedVolumeOrdinals = volumeContent.volumes.map((volume) => volume.ordinal);
  const chapterContent = validateContent(() =>
    validateNovelChapterOutlineOutput(
      chapterOutline.content,
      allowedCharacterKeys,
      approvedVolumeOrdinals,
    ),
  );

  return {
    concept: { ...concept, content: conceptContent },
    world: { ...world, content: worldContent },
    characters: { ...characters, content: charactersContent },
    plot: { ...plot, content: plotContent },
    masterOutline: { ...masterOutline, content: masterContent },
    volumeOutline: { ...volumeOutline, content: volumeContent },
    chapterOutline: { ...chapterOutline, content: chapterContent },
  };
}

function pushQuestionNodes(
  nodes: StoryBibleNodeDraft[],
  source: string,
  questions: readonly string[],
): void {
  questions.forEach((question, index) => {
    nodes.push({
      nodeType: 'question',
      nodeKey: `question:${source}:${index + 1}`,
      parentKey: null,
      ordinal: index + 1,
      title: `${source} 待决问题 ${index + 1}`,
      body: question,
      metadata: { source, ordinal: index + 1 },
    });
  });
}

function buildConceptNodes(nodes: StoryBibleNodeDraft[], concept: NovelConceptOutput): void {
  nodes.push({
    nodeType: 'concept',
    nodeKey: 'concept:premise',
    parentKey: null,
    ordinal: 0,
    title: '故事前提',
    body: concept.logline,
    metadata: { source: 'concept' },
  });
  nodes.push({
    nodeType: 'concept',
    nodeKey: 'concept:core-conflict',
    parentKey: null,
    ordinal: 0,
    title: '核心冲突',
    body: concept.coreConflict,
    metadata: { source: 'concept' },
  });
  nodes.push({
    nodeType: 'concept',
    nodeKey: 'concept:promise',
    parentKey: null,
    ordinal: 0,
    title: '故事承诺',
    body: concept.storyPromise,
    metadata: { source: 'concept' },
  });
  nodes.push({
    nodeType: 'concept',
    nodeKey: 'concept:audience',
    parentKey: null,
    ordinal: 0,
    title: '目标读者',
    body: concept.targetAudience,
    metadata: { source: 'concept' },
  });
  nodes.push({
    nodeType: 'concept',
    nodeKey: 'concept:tone',
    parentKey: null,
    ordinal: 0,
    title: '叙事基调',
    body: concept.tone,
    metadata: { source: 'concept' },
  });
  concept.themes.forEach((theme, index) => {
    nodes.push({
      nodeType: 'concept',
      nodeKey: `concept:theme:${index + 1}`,
      parentKey: null,
      ordinal: index + 1,
      title: `主题 ${index + 1}`,
      body: theme,
      metadata: { source: 'concept', ordinal: index + 1 },
    });
  });
  concept.sellingPoints.forEach((point, index) => {
    nodes.push({
      nodeType: 'concept',
      nodeKey: `concept:selling-point:${index + 1}`,
      parentKey: null,
      ordinal: index + 1,
      title: `卖点 ${index + 1}`,
      body: point,
      metadata: { source: 'concept', ordinal: index + 1 },
    });
  });
  pushQuestionNodes(nodes, 'concept', concept.openQuestions);
}

function buildWorldNodes(nodes: StoryBibleNodeDraft[], world: NovelWorldOutput): void {
  nodes.push({
    nodeType: 'world_overview',
    nodeKey: 'world:overview',
    parentKey: null,
    ordinal: 0,
    title: '世界总览',
    body: world.overview,
    metadata: { source: 'world' },
  });
  world.coreRules.forEach((rule, index) => {
    nodes.push({
      nodeType: 'world_rule',
      nodeKey: `world:rule:${index + 1}`,
      parentKey: null,
      ordinal: index + 1,
      title: `世界规则 ${index + 1}`,
      body: rule,
      metadata: { source: 'world', ordinal: index + 1 },
    });
  });
  world.locations.forEach((location, index) => {
    nodes.push({
      nodeType: 'location',
      nodeKey: `world:location:${index + 1}`,
      parentKey: null,
      ordinal: index + 1,
      title: `地点 ${index + 1}`,
      body: location,
      metadata: { source: 'world', ordinal: index + 1 },
    });
  });
  world.factions.forEach((faction, index) => {
    nodes.push({
      nodeType: 'faction',
      nodeKey: `world:faction:${index + 1}`,
      parentKey: null,
      ordinal: index + 1,
      title: `势力 ${index + 1}`,
      body: faction,
      metadata: { source: 'world', ordinal: index + 1 },
    });
  });
  nodes.push({
    nodeType: 'world_history',
    nodeKey: 'world:history',
    parentKey: null,
    ordinal: 0,
    title: '世界历史',
    body: world.history,
    metadata: { source: 'world' },
  });
  world.constraints.forEach((constraint, index) => {
    nodes.push({
      nodeType: 'constraint',
      nodeKey: `world:constraint:${index + 1}`,
      parentKey: null,
      ordinal: index + 1,
      title: `创作限制 ${index + 1}`,
      body: constraint,
      metadata: { source: 'world', ordinal: index + 1 },
    });
  });
  pushQuestionNodes(nodes, 'world', world.openQuestions);
}

function buildCharacterNodes(
  nodes: StoryBibleNodeDraft[],
  characters: NovelCharactersOutput,
): void {
  const nameByKey = new Map(
    characters.characters.map((character) => [character.characterKey, character.name]),
  );

  characters.characters.forEach((character, index) => {
    const lines = [
      `身份：${character.identity}`,
      `外形：${character.appearance}`,
      `性格：${character.personality.join('、')}`,
      `核心目标：${character.coreGoal}`,
      `动机：${character.motivation}`,
      `内在矛盾：${character.innerConflict}`,
      `成长弧：${character.growthArc}`,
    ];
    if (character.secret !== null) {
      lines.push(`秘密：${character.secret}`);
    }
    nodes.push({
      nodeType: 'character',
      nodeKey: `character:${character.characterKey}`,
      parentKey: null,
      ordinal: index + 1,
      title: character.name,
      body: lines.join('\n'),
      metadata: { role: character.role, characterKey: character.characterKey },
    });
  });

  characters.characters.forEach((character) => {
    character.relationships.forEach((relationship, index) => {
      nodes.push({
        nodeType: 'relationship',
        nodeKey: `relationship:${character.characterKey}:${relationship.targetKey}`,
        parentKey: `character:${character.characterKey}`,
        ordinal: index + 1,
        title: `${character.name} → ${nameByKey.get(relationship.targetKey) ?? relationship.targetKey}`,
        body: `${relationship.relation}\n张力：${relationship.tension}`,
        metadata: {
          characterKey: character.characterKey,
          targetKey: relationship.targetKey,
          ordinal: index + 1,
        },
      });
    });
  });
}

function buildPlotNodes(nodes: StoryBibleNodeDraft[], plot: NovelPlotOutput): void {
  const mainKey = 'plot:main';
  nodes.push({
    nodeType: 'plot',
    nodeKey: mainKey,
    parentKey: null,
    ordinal: 0,
    title: '主线',
    body: [
      `前提：${plot.premise}`,
      `中央冲突：${plot.centralConflict}`,
      `赌注：${plot.stakes}`,
    ].join('\n'),
    metadata: { source: 'plot' },
  });

  plot.turningPoints.forEach((turningPoint) => {
    nodes.push({
      nodeType: 'plot',
      nodeKey: `plot:turning:${turningPoint.ordinal}`,
      parentKey: mainKey,
      ordinal: turningPoint.ordinal,
      title: `转折 ${turningPoint.ordinal}：${turningPoint.title}`,
      body: [`描述：${turningPoint.description}`, `预期变化：${turningPoint.intendedChange}`].join(
        '\n',
      ),
      metadata: {
        source: 'plot',
        ordinal: turningPoint.ordinal,
        characterKeys: turningPoint.characterKeys,
      },
    });
  });

  plot.subplots.forEach((subplot, index) => {
    nodes.push({
      nodeType: 'plot',
      nodeKey: `plot:subplot:${index + 1}`,
      parentKey: mainKey,
      ordinal: index + 1,
      title: `支线 ${index + 1}：${subplot.title}`,
      body: [`描述：${subplot.description}`, `回收：${subplot.payoff}`].join('\n'),
      metadata: {
        source: 'plot',
        ordinal: index + 1,
        characterKeys: subplot.characterKeys,
      },
    });
  });

  plot.foreshadowing.forEach((item, index) => {
    nodes.push({
      nodeType: 'foreshadowing',
      nodeKey: `plot:foreshadow:${index + 1}`,
      parentKey: mainKey,
      ordinal: index + 1,
      title: `伏笔 ${index + 1}：${item.label}`,
      body: [`铺垫：${item.setupHint}`, `计划回收：${item.plannedPayoff}`].join('\n'),
      metadata: { source: 'plot', ordinal: index + 1 },
    });
  });

  nodes.push({
    nodeType: 'plot',
    nodeKey: 'plot:climax',
    parentKey: mainKey,
    ordinal: 0,
    title: '高潮',
    body: plot.climax,
    metadata: { source: 'plot' },
  });
  nodes.push({
    nodeType: 'plot',
    nodeKey: 'plot:resolution',
    parentKey: mainKey,
    ordinal: 0,
    title: '结局',
    body: plot.resolution,
    metadata: { source: 'plot' },
  });

  pushQuestionNodes(nodes, 'plot', plot.openQuestions);
}

function buildMasterOutlineNodes(
  nodes: StoryBibleNodeDraft[],
  master: NovelMasterOutlineOutput,
): void {
  master.acts.forEach((act) => {
    nodes.push({
      nodeType: 'master_act',
      nodeKey: `master:act:${act.ordinal}`,
      parentKey: null,
      ordinal: act.ordinal,
      title: `第${act.ordinal}幕：${act.title}`,
      body: [
        `目的：${act.purpose}`,
        `冲突：${act.conflict}`,
        `转折：${act.turningPoint}`,
        `结果：${act.outcome}`,
      ].join('\n'),
      metadata: { source: 'master_outline', ordinal: act.ordinal },
    });
  });
  pushQuestionNodes(nodes, 'master_outline', master.openQuestions);
}

function buildVolumeOutlineNodes(
  nodes: StoryBibleNodeDraft[],
  volumeOutline: NovelVolumeOutlineOutput,
): void {
  volumeOutline.volumes.forEach((volume) => {
    nodes.push({
      nodeType: 'volume',
      nodeKey: `volume:${volume.ordinal}`,
      parentKey: null,
      ordinal: volume.ordinal,
      title: `第${volume.ordinal}卷：${volume.title}`,
      body: [
        `目的：${volume.purpose}`,
        `核心冲突：${volume.coreConflict}`,
        `升级：${volume.escalation}`,
        `高潮：${volume.climax}`,
        `结果：${volume.outcome}`,
      ].join('\n'),
      metadata: {
        source: 'volume_outline',
        ordinal: volume.ordinal,
        characterKeys: volume.characterKeys,
      },
    });
  });
  pushQuestionNodes(nodes, 'volume_outline', volumeOutline.openQuestions);
}

function buildChapterOutlineNodes(
  nodes: StoryBibleNodeDraft[],
  chapterOutline: NovelChapterOutlineOutput,
): void {
  chapterOutline.volumes.forEach((volume) => {
    volume.chapters.forEach((chapter) => {
      const chapterKey = `chapter:${chapter.chapterNo}`;
      nodes.push({
        nodeType: 'chapter',
        nodeKey: chapterKey,
        parentKey: `volume:${volume.volumeOrdinal}`,
        ordinal: chapter.chapterNo,
        title: `第${chapter.chapterNo}章：${chapter.title}`,
        body: [
          `目标：${chapter.goal}`,
          `核心冲突：${chapter.coreConflict}`,
          `结果：${chapter.outcome}`,
        ].join('\n'),
        metadata: {
          source: 'chapter_outline',
          volumeOrdinal: volume.volumeOrdinal,
          chapterNo: chapter.chapterNo,
          characterKeys: chapter.characterKeys,
        },
      });

      chapter.scenes.forEach((scene) => {
        nodes.push({
          nodeType: 'scene',
          nodeKey: `scene:${chapter.chapterNo}:${scene.ordinal}`,
          parentKey: chapterKey,
          ordinal: scene.ordinal,
          title: `场景 ${scene.ordinal}`,
          body: [`目标：${scene.goal}`, `冲突：${scene.conflict}`, `结果：${scene.outcome}`].join(
            '\n',
          ),
          metadata: {
            source: 'chapter_outline',
            chapterNo: chapter.chapterNo,
            ordinal: scene.ordinal,
          },
        });
      });

      chapter.foreshadowing.forEach((item, index) => {
        nodes.push({
          nodeType: 'foreshadowing',
          nodeKey: `foreshadow:chapter:${chapter.chapterNo}:${index + 1}`,
          parentKey: chapterKey,
          ordinal: index + 1,
          title: `伏笔 ${index + 1}`,
          body: item,
          metadata: {
            source: 'chapter_outline',
            chapterNo: chapter.chapterNo,
            ordinal: index + 1,
          },
        });
      });
    });
  });
  pushQuestionNodes(nodes, 'chapter_outline', chapterOutline.openQuestions);
}

/** 机械投影：所有标题 / 正文只来自结构化候选的纯文本字段。 */
function buildStoryBibleNodes(chain: ApprovedStoryChain): StoryBibleNodeDraft[] {
  const nodes: StoryBibleNodeDraft[] = [];
  buildConceptNodes(nodes, chain.concept.content);
  buildWorldNodes(nodes, chain.world.content);
  buildCharacterNodes(nodes, chain.characters.content);
  buildPlotNodes(nodes, chain.plot.content);
  buildMasterOutlineNodes(nodes, chain.masterOutline.content);
  buildVolumeOutlineNodes(nodes, chain.volumeOutline.content);
  buildChapterOutlineNodes(nodes, chain.chapterOutline.content);
  return nodes;
}

function sortedForDigest(nodes: readonly StoryBibleNodeDraft[]): StoryBibleNodeDraft[] {
  return [...nodes].sort((left, right) => {
    if (left.nodeType !== right.nodeType) {
      return left.nodeType < right.nodeType ? -1 : 1;
    }
    if (left.ordinal !== right.ordinal) {
      return left.ordinal - right.ordinal;
    }
    return left.nodeKey < right.nodeKey ? -1 : left.nodeKey > right.nodeKey ? 1 : 0;
  });
}

function sourcesOf(chain: ApprovedStoryChain): StoryBibleSourcesView {
  return {
    concept: { artifactId: chain.concept.artifactId, revisionNo: chain.concept.revisionNo },
    world: { artifactId: chain.world.artifactId, revisionNo: chain.world.revisionNo },
    characters: {
      artifactId: chain.characters.artifactId,
      revisionNo: chain.characters.revisionNo,
    },
    plot: { artifactId: chain.plot.artifactId, revisionNo: chain.plot.revisionNo },
    master_outline: {
      artifactId: chain.masterOutline.artifactId,
      revisionNo: chain.masterOutline.revisionNo,
    },
    volume_outline: {
      artifactId: chain.volumeOutline.artifactId,
      revisionNo: chain.volumeOutline.revisionNo,
    },
    chapter_outline: {
      artifactId: chain.chapterOutline.artifactId,
      revisionNo: chain.chapterOutline.revisionNo,
    },
  };
}

function digestOf(chain: ApprovedStoryChain, nodes: readonly StoryBibleNodeDraft[]): string {
  return contentHashOf({
    versionNo: STORY_BIBLE_INITIAL_VERSION,
    sources: sourcesOf(chain),
    nodes: sortedForDigest(nodes).map((node) => ({
      nodeType: node.nodeType,
      nodeKey: node.nodeKey,
      parentKey: node.parentKey,
      ordinal: node.ordinal,
      title: node.title,
      body: node.body,
      metadata: node.metadata,
    })),
  });
}

/* -------------------------------------------------------------------------- */
/* C1-B-D-C-A：revision 输入校验、规范 digest 与 source guard                  */
/* -------------------------------------------------------------------------- */

const REVISION_INPUT_KEYS = new Set([
  'authorId',
  'storyBibleId',
  'expectedCurrentVersion',
  'nodes',
]);

const REVISION_NODE_KEYS = new Set([
  'nodeType',
  'nodeKey',
  'parentKey',
  'ordinal',
  'title',
  'body',
  'metadata',
]);

const MAX_REVISION_NODES = 1000;
const MAX_NODE_KEY_LENGTH = 120;
const MAX_TITLE_LENGTH = 200;
const MAX_BODY_LENGTH = 20_000;
const MAX_ORDINAL = 1_000_000;
const MAX_METADATA_BYTES = 4096;
const MAX_METADATA_DEPTH = 20;

/**
 * metadata 键统一去掉分隔符 / 大小写后再比对，避免 `api_key` / `access-token`
 * 等变体绕过；同时保留 targetKey / characterKeys 等普通创作元数据。
 */
const FORBIDDEN_METADATA_KEY_EXACT = new Set(['proto', 'constructor', 'prototype', 'key']);

/** 语义族子串：出现即拒绝（prompt / provider / model / cookie 等）。 */
const FORBIDDEN_METADATA_KEY_SUBSTRINGS = [
  'prompt',
  'provider',
  'model',
  'rawresponse',
  'cookie',
  'authorization',
  'token',
  'password',
  'secret',
] as const;

/** 以这些后缀结尾同样视为 key 语义族（apiKey / accessKey / privateKey ...）。 */
const FORBIDDEN_METADATA_KEY_SUFFIXES = [
  'apikey',
  'accesskey',
  'privatekey',
  'signingkey',
] as const;

/** 统一的纯文本安全扫描：HTML 标签、slash 分隔属性、注释与伪协议。 */
const UNSAFE_ACTIVE_CONTENT = [
  // HTML 注释
  /<!--/,
  // 标准标签：<script>、</script>、<img src=x onerror=...>、<br/>
  /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?\/?>/i,
  // slash 分隔属性：<svg/onload=...>、<a/href=...>
  /<[a-z][a-z0-9-]*\/[a-z][^>]*>/i,
  // javascript: 伪协议（允许字符间空白）
  /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/i,
];

function validationFailed(message: string): AuthError {
  return new AuthError('VALIDATION_FAILED', message);
}

/** 标题 / 正文共用的 canonical text：CRLF / CR 统一 LF，再 trim。 */
function canonicalText(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}

function isForbiddenMetadataKey(key: string): boolean {
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
    return true;
  }
  const normalized = normalizeMetadataKey(key);
  if (FORBIDDEN_METADATA_KEY_EXACT.has(normalized)) {
    return true;
  }
  if (FORBIDDEN_METADATA_KEY_SUBSTRINGS.some((family) => normalized.includes(family))) {
    return true;
  }
  return FORBIDDEN_METADATA_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

function assertSafeActiveContent(value: string, path: string): void {
  if (UNSAFE_ACTIVE_CONTENT.some((pattern) => pattern.test(value))) {
    // 只给路径与固定原因，不回显作者原文。
    throw validationFailed(`${path} 包含不允许的主动内容`);
  }
}

function normalizeMetadataKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function assertMetadataValue(value: unknown, path: string, depth: number): void {
  if (depth > MAX_METADATA_DEPTH) {
    throw validationFailed(`${path} 嵌套过深`);
  }
  if (value === null) {
    return;
  }
  if (typeof value === 'string') {
    assertSafeActiveContent(value, path);
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw validationFailed(`${path} 必须是有限数字`);
    }
    return;
  }
  if (typeof value === 'boolean') {
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      assertMetadataValue(item, `${path}[${index}]`, depth + 1);
    });
    return;
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isForbiddenMetadataKey(key)) {
        throw validationFailed(`${path} 包含不允许的元数据键`);
      }
      assertMetadataValue(item, `${path}.${key}`, depth + 1);
    }
    return;
  }
  throw validationFailed(`${path} 不是合法 JSON 值`);
}

function normalizeMetadata(raw: unknown, path: string): Record<string, unknown> {
  if (raw === undefined) {
    return {};
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw validationFailed(`${path} 必须是 JSON object`);
  }
  assertMetadataValue(raw, path, 0);

  let canonical: string;
  try {
    canonical = stableStringify(raw);
  } catch {
    throw validationFailed(`${path} 不是可序列化的 JSON`);
  }
  if (Buffer.byteLength(canonical, 'utf8') > MAX_METADATA_BYTES) {
    throw validationFailed(`${path} 超过 ${MAX_METADATA_BYTES} bytes`);
  }
  return raw as Record<string, unknown>;
}

function normalizeNodeKey(raw: unknown, path: string): string {
  if (typeof raw !== 'string') {
    throw validationFailed(`${path} 必须是字符串`);
  }
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_NODE_KEY_LENGTH) {
    throw validationFailed(`${path} 长度必须在 1..${MAX_NODE_KEY_LENGTH} 之间`);
  }
  return trimmed;
}

function normalizeRevisionNode(raw: unknown, index: number): StoryBibleNodeDraft {
  const path = `nodes[${index}]`;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw validationFailed(`${path} 必须是对象`);
  }
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!REVISION_NODE_KEYS.has(key)) {
      throw validationFailed(`${path} 包含未知字段 ${key}`);
    }
  }

  const nodeType = record.nodeType;
  if (
    typeof nodeType !== 'string' ||
    !(STORY_BIBLE_NODE_TYPES as readonly string[]).includes(nodeType)
  ) {
    throw validationFailed(`${path}.nodeType 不在允许范围内`);
  }

  const nodeKey = normalizeNodeKey(record.nodeKey, `${path}.nodeKey`);

  const parentKeyRaw = record.parentKey;
  let parentKey: string | null = null;
  if (parentKeyRaw !== null && parentKeyRaw !== undefined) {
    if (typeof parentKeyRaw !== 'string') {
      throw validationFailed(`${path}.parentKey 必须是字符串或 null`);
    }
    const trimmed = parentKeyRaw.trim();
    if (trimmed === '') {
      throw validationFailed(`${path}.parentKey 不能为空字符串`);
    }
    parentKey = trimmed;
  }

  const ordinal = record.ordinal;
  if (
    typeof ordinal !== 'number' ||
    !Number.isInteger(ordinal) ||
    ordinal < 0 ||
    ordinal > MAX_ORDINAL
  ) {
    throw validationFailed(`${path}.ordinal 必须是 0..${MAX_ORDINAL} 的整数`);
  }

  const titleRaw = record.title;
  if (typeof titleRaw !== 'string') {
    throw validationFailed(`${path}.title 必须是字符串`);
  }
  const title = canonicalText(titleRaw);
  if (title.length < 1 || title.length > MAX_TITLE_LENGTH) {
    throw validationFailed(`${path}.title 长度必须在 1..${MAX_TITLE_LENGTH} 之间`);
  }
  assertSafeActiveContent(title, `${path}.title`);

  const bodyRaw = record.body;
  if (typeof bodyRaw !== 'string') {
    throw validationFailed(`${path}.body 必须是字符串`);
  }
  const body = canonicalText(bodyRaw);
  if (body.length < 1 || body.length > MAX_BODY_LENGTH) {
    throw validationFailed(`${path}.body 长度必须在 1..${MAX_BODY_LENGTH} 之间`);
  }
  assertSafeActiveContent(body, `${path}.body`);

  const metadata = normalizeMetadata(record.metadata, `${path}.metadata`);

  return {
    nodeType: nodeType as StoryBibleNodeType,
    nodeKey,
    parentKey,
    ordinal,
    title,
    body,
    metadata,
  };
}

function normalizeRevisionNodes(raw: unknown): StoryBibleNodeDraft[] {
  if (!Array.isArray(raw)) {
    throw validationFailed('nodes 必须是数组');
  }
  if (raw.length < 1 || raw.length > MAX_REVISION_NODES) {
    throw validationFailed(`nodes 数量必须在 1..${MAX_REVISION_NODES} 之间`);
  }

  const nodes = raw.map((item, index) => normalizeRevisionNode(item, index));
  const byKey = new Map<string, StoryBibleNodeDraft>();
  for (const node of nodes) {
    if (byKey.has(node.nodeKey)) {
      throw validationFailed('nodeKey 在同一提交内必须唯一');
    }
    byKey.set(node.nodeKey, node);
  }
  for (const node of nodes) {
    if (node.parentKey === null) {
      continue;
    }
    if (node.parentKey === node.nodeKey) {
      throw validationFailed('parentKey 不能指向自身');
    }
    if (!byKey.has(node.parentKey)) {
      throw validationFailed('parentKey 必须指向同一提交中的节点');
    }
  }
  for (const node of nodes) {
    const seen = new Set<string>([node.nodeKey]);
    let cursor = node.parentKey;
    while (cursor !== null) {
      if (seen.has(cursor)) {
        throw validationFailed('parentKey 不能形成环');
      }
      seen.add(cursor);
      cursor = byKey.get(cursor)?.parentKey ?? null;
    }
  }
  return nodes;
}

function normalizeRevisionInput(input: CreateStoryBibleRevisionInput): {
  readonly storyBibleId: string;
  readonly expectedCurrentVersion: number;
  readonly nodes: readonly StoryBibleNodeDraft[];
} {
  const record = input as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!REVISION_INPUT_KEYS.has(key)) {
      throw validationFailed(`未知字段 ${key}`);
    }
  }

  const storyBibleId = normalizeStoryBibleId(record.storyBibleId);
  const expected = record.expectedCurrentVersion;
  if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 1) {
    throw validationFailed('expectedCurrentVersion 必须是正整数');
  }

  return {
    storyBibleId,
    expectedCurrentVersion: expected,
    nodes: normalizeRevisionNodes(record.nodes),
  };
}

interface DigestNode {
  readonly nodeType: string;
  readonly nodeKey: string;
  readonly parentKey: string | null;
  readonly ordinal: number;
  readonly title: string;
  readonly body: string;
  readonly metadata: unknown;
}

function digestNodeOfRow(row: NodeRow): DigestNode {
  return {
    nodeType: row.nodeType,
    nodeKey: row.nodeKey.trim(),
    parentKey: row.parentKey === null ? null : row.parentKey.trim(),
    ordinal: row.ordinal,
    title: canonicalText(row.title),
    body: canonicalText(row.body),
    metadata: row.metadata,
  };
}

function sortedDigestNodes(nodes: readonly DigestNode[]): DigestNode[] {
  return [...nodes].sort((left, right) => {
    if (left.nodeType !== right.nodeType) {
      return left.nodeType < right.nodeType ? -1 : 1;
    }
    if (left.ordinal !== right.ordinal) {
      return left.ordinal - right.ordinal;
    }
    return left.nodeKey < right.nodeKey ? -1 : left.nodeKey > right.nodeKey ? 1 : 0;
  });
}

/**
 * revision digest 只覆盖七类 sources + 完整节点集，不含目标 versionNo，
 * 因此相同内容在不同版本号下仍可幂等比较。
 */
function revisionDigestOf(sources: StoryBibleSourcesView, nodes: readonly DigestNode[]): string {
  return contentHashOf({
    sources,
    nodes: sortedDigestNodes(nodes).map((node) => ({
      nodeType: node.nodeType,
      nodeKey: node.nodeKey,
      parentKey: node.parentKey,
      ordinal: node.ordinal,
      title: node.title,
      body: node.body,
      metadata: node.metadata,
    })),
  });
}

/**
 * 父节点必须先于子节点写入：数据库 parent 复合外键是立即检查的。
 * 输入顺序不参与；先按规范顺序稳定排序，再做多轮父优先选取。
 */
function orderNodesForInsert(nodes: readonly StoryBibleNodeDraft[]): StoryBibleNodeDraft[] {
  const pending = sortedForDigest(nodes);
  const inserted = new Set<string>();
  const ordered: StoryBibleNodeDraft[] = [];
  while (pending.length > 0) {
    let progressed = false;
    for (let index = 0; index < pending.length; index += 1) {
      const node = pending[index];
      if (node === undefined) {
        continue;
      }
      if (node.parentKey === null || inserted.has(node.parentKey)) {
        ordered.push(node);
        inserted.add(node.nodeKey);
        pending.splice(index, 1);
        index -= 1;
        progressed = true;
      }
    }
    if (!progressed) {
      throw validationFailed('parentKey 不能形成环');
    }
  }
  return ordered;
}

/**
 * 数据库 INSERT guard 的前置校验：七类来源必须仍属于绑定 run / author、
 * 类型正确、approved 且 revision 仍是当前 revision。失败统一 dependency。
 */
async function assertSourcesStillApproved(
  tx: Prisma.TransactionClient,
  authorId: string,
  bindingId: string,
  workId: string,
  version: VersionRow,
): Promise<void> {
  const binding = await tx.novelRunWorkBinding.findFirst({
    where: { id: bindingId, authorId },
    select: { runId: true, authorId: true, workId: true },
  });
  if (binding === null || binding.authorId !== authorId || binding.workId !== workId) {
    throw dependencyInvalid();
  }

  const sources = sourcesOfVersion(version);
  const artifacts = await tx.novelArtifact.findMany({
    where: { id: { in: SOURCE_KEYS.map((key) => sources[key].artifactId) } },
    select: {
      id: true,
      artifactType: true,
      status: true,
      currentRevision: true,
      runId: true,
      authorId: true,
    },
  });
  const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]));

  for (const key of SOURCE_KEYS) {
    const source = sources[key];
    const artifact = byId.get(source.artifactId);
    if (
      artifact === undefined ||
      artifact.artifactType !== key ||
      artifact.status !== APPROVED_STATUS ||
      artifact.currentRevision !== source.revisionNo ||
      artifact.runId !== binding.runId ||
      artifact.authorId !== authorId
    ) {
      throw dependencyInvalid();
    }
  }
}

/**
 * 把一次性绑定 run 的七类 approved 当前 revision 投影为 Story Bible v1。
 *
 * 锁序：先在事务外读取不可变 binding 得到 workId，再在事务内取 Work advisory
 * 锁后重新读取全部事实。同一 Work / binding 的初始化严格串行；
 * 同 binding / 同 digest 重试幂等返回现有 v1，不新增任何行。
 */
export async function projectStoryBibleV1(
  db: PrismaClient,
  input: ProjectStoryBibleV1Input,
): Promise<ProjectStoryBibleV1Result> {
  const bindingId = normalizeBindingId(input.bindingId);
  const authorId = input.authorId;

  const binding = await db.novelRunWorkBinding.findFirst({
    where: { id: bindingId, authorId },
    select: {
      id: true,
      runId: true,
      authorId: true,
      workId: true,
      chapterOutlineArtifactId: true,
      chapterOutlineRevisionNo: true,
    },
  });
  if (binding === null) {
    throw new AuthError('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
  }

  try {
    return await db.$transaction(
      async (tx) => {
        // 同一作品的投影串行化；之后每次读取都看到最新已提交状态。
        await lockWork(tx, binding.workId);

        const lockedBinding = await tx.novelRunWorkBinding.findFirst({
          where: { id: bindingId, authorId },
          select: {
            runId: true,
            workId: true,
            chapterOutlineArtifactId: true,
            chapterOutlineRevisionNo: true,
          },
        });
        if (lockedBinding === null) {
          throw new AuthError('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
        }

        const chain = await loadApprovedStoryChain(tx, lockedBinding.runId, authorId);

        const chapterRef = {
          artifactId: chain.chapterOutline.artifactId,
          revisionNo: chain.chapterOutline.revisionNo,
        };
        if (
          chapterRef.artifactId !== lockedBinding.chapterOutlineArtifactId ||
          chapterRef.revisionNo !== lockedBinding.chapterOutlineRevisionNo
        ) {
          throw dependencyInvalid();
        }

        const nodes = buildStoryBibleNodes(chain);
        const sourceDigest = digestOf(chain, nodes);

        const existing = await tx.storyBible.findUnique({
          where: { bindingId },
          select: HEADER_SELECT,
        });
        if (existing !== null) {
          const existingVersion = await tx.storyBibleVersion.findUnique({
            where: {
              storyBibleId_versionNo: {
                storyBibleId: existing.id,
                versionNo: existing.currentVersion,
              },
            },
            select: VERSION_SELECT,
          });
          if (existingVersion === null || existingVersion.sourceDigest !== sourceDigest) {
            throw new AuthError('NOVEL_STORY_BIBLE_CONFLICT');
          }
          return {
            storyBibleId: existing.id,
            authorId: existing.authorId,
            workId: existing.workId,
            bindingId: existing.bindingId,
            versionNo: existingVersion.versionNo,
            sourceDigest: existingVersion.sourceDigest,
            nodeCount: await tx.storyBibleNode.count({
              where: { storyBibleId: existing.id, versionNo: existingVersion.versionNo },
            }),
            deduplicated: true,
          };
        }

        const header = await tx.storyBible.create({
          data: {
            authorId,
            workId: lockedBinding.workId,
            bindingId,
            currentVersion: STORY_BIBLE_INITIAL_VERSION,
          },
          select: HEADER_SELECT,
        });

        await tx.storyBibleVersion.create({
          data: {
            storyBibleId: header.id,
            versionNo: STORY_BIBLE_INITIAL_VERSION,
            conceptArtifactId: chain.concept.artifactId,
            conceptRevisionNo: chain.concept.revisionNo,
            worldArtifactId: chain.world.artifactId,
            worldRevisionNo: chain.world.revisionNo,
            charactersArtifactId: chain.characters.artifactId,
            charactersRevisionNo: chain.characters.revisionNo,
            plotArtifactId: chain.plot.artifactId,
            plotRevisionNo: chain.plot.revisionNo,
            masterOutlineArtifactId: chain.masterOutline.artifactId,
            masterOutlineRevisionNo: chain.masterOutline.revisionNo,
            volumeOutlineArtifactId: chain.volumeOutline.artifactId,
            volumeOutlineRevisionNo: chain.volumeOutline.revisionNo,
            chapterOutlineArtifactId: chain.chapterOutline.artifactId,
            chapterOutlineRevisionNo: chain.chapterOutline.revisionNo,
            sourceDigest,
          },
          select: { id: true },
        });

        await tx.storyBibleNode.createMany({
          data: nodes.map((node) => ({
            storyBibleId: header.id,
            versionNo: STORY_BIBLE_INITIAL_VERSION,
            nodeType: node.nodeType,
            nodeKey: node.nodeKey,
            parentKey: node.parentKey,
            ordinal: node.ordinal,
            title: node.title,
            body: node.body,
            metadata: node.metadata as Prisma.InputJsonValue,
          })),
        });

        return {
          storyBibleId: header.id,
          authorId: header.authorId,
          workId: header.workId,
          bindingId: header.bindingId,
          versionNo: STORY_BIBLE_INITIAL_VERSION,
          sourceDigest,
          nodeCount: nodes.length,
          deduplicated: false,
        };
      },
      { maxWait: 15000, timeout: 30000 },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AuthError('NOVEL_STORY_BIBLE_CONFLICT');
    }
    if (isConstraintViolation(error)) {
      throw dependencyInvalid();
    }
    throw error;
  }
}

/**
 * 作者提交完整节点集，追加 version N + 1（append-only）。
 *
 * 锁序与 v1 相同：事务外只读 header 取得 workId → 事务内 `lockWork` →
 * 重读 header / current version / current nodes → fence → digest 幂等 →
 * 写 version + 完整 nodes + 更新 header，全部同事务。
 */
export async function createStoryBibleRevision(
  db: PrismaClient,
  input: CreateStoryBibleRevisionInput,
): Promise<CreateStoryBibleRevisionResult> {
  const normalized = normalizeRevisionInput(input);
  const authorId = input.authorId;

  const header = await db.storyBible.findFirst({
    where: { id: normalized.storyBibleId, authorId },
    select: { id: true, workId: true },
  });
  if (header === null) {
    throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
  }

  try {
    return await db.$transaction(
      async (tx) => {
        await lockWork(tx, header.workId);

        const lockedHeader = await tx.storyBible.findFirst({
          where: { id: normalized.storyBibleId, authorId },
          select: HEADER_SELECT,
        });
        if (lockedHeader === null) {
          throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
        }

        if (lockedHeader.currentVersion !== normalized.expectedCurrentVersion) {
          throw new AuthError('NOVEL_STORY_BIBLE_CONFLICT');
        }

        const currentVersion = await tx.storyBibleVersion.findUnique({
          where: {
            storyBibleId_versionNo: {
              storyBibleId: lockedHeader.id,
              versionNo: lockedHeader.currentVersion,
            },
          },
          select: VERSION_SELECT,
        });
        if (currentVersion === null) {
          throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
        }

        await assertSourcesStillApproved(
          tx,
          authorId,
          lockedHeader.bindingId,
          lockedHeader.workId,
          currentVersion,
        );

        const currentNodes = await tx.storyBibleNode.findMany({
          where: { storyBibleId: lockedHeader.id, versionNo: lockedHeader.currentVersion },
          select: NODE_SELECT,
        });
        const sources = sourcesOfVersion(currentVersion);
        const currentDigest = revisionDigestOf(sources, currentNodes.map(digestNodeOfRow));
        const nextDigest = revisionDigestOf(sources, normalized.nodes);

        if (nextDigest === currentDigest) {
          return {
            storyBibleId: lockedHeader.id,
            versionNo: lockedHeader.currentVersion,
            sourceDigest: currentVersion.sourceDigest,
            nodeCount: currentNodes.length,
            deduplicated: true,
          };
        }

        const nextVersionNo = lockedHeader.currentVersion + 1;

        await tx.storyBibleVersion.create({
          data: {
            storyBibleId: lockedHeader.id,
            versionNo: nextVersionNo,
            conceptArtifactId: sources.concept.artifactId,
            conceptRevisionNo: sources.concept.revisionNo,
            worldArtifactId: sources.world.artifactId,
            worldRevisionNo: sources.world.revisionNo,
            charactersArtifactId: sources.characters.artifactId,
            charactersRevisionNo: sources.characters.revisionNo,
            plotArtifactId: sources.plot.artifactId,
            plotRevisionNo: sources.plot.revisionNo,
            masterOutlineArtifactId: sources.master_outline.artifactId,
            masterOutlineRevisionNo: sources.master_outline.revisionNo,
            volumeOutlineArtifactId: sources.volume_outline.artifactId,
            volumeOutlineRevisionNo: sources.volume_outline.revisionNo,
            chapterOutlineArtifactId: sources.chapter_outline.artifactId,
            chapterOutlineRevisionNo: sources.chapter_outline.revisionNo,
            sourceDigest: nextDigest,
          },
          select: { id: true },
        });

        await tx.storyBibleNode.createMany({
          data: orderNodesForInsert(normalized.nodes).map((node) => ({
            storyBibleId: lockedHeader.id,
            versionNo: nextVersionNo,
            nodeType: node.nodeType,
            nodeKey: node.nodeKey,
            parentKey: node.parentKey,
            ordinal: node.ordinal,
            title: node.title,
            body: node.body,
            metadata: node.metadata as Prisma.InputJsonValue,
          })),
        });

        await tx.storyBible.update({
          where: { id: lockedHeader.id },
          data: { currentVersion: nextVersionNo },
        });

        return {
          storyBibleId: lockedHeader.id,
          versionNo: nextVersionNo,
          sourceDigest: nextDigest,
          nodeCount: normalized.nodes.length,
          deduplicated: false,
        };
      },
      { maxWait: 15000, timeout: 30000 },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AuthError('NOVEL_STORY_BIBLE_CONFLICT');
    }
    if (isConstraintViolation(error)) {
      throw dependencyInvalid();
    }
    throw error;
  }
}

/** 版本历史：只返回 manifest，按 versionNo 倒序；不含 node title / body / prompt。 */
export async function listStoryBibleVersions(
  db: PrismaClient,
  input: ListStoryBibleVersionsInput,
): Promise<readonly StoryBibleVersionView[]> {
  const storyBibleId = normalizeStoryBibleId(input.storyBibleId);

  return db.$transaction(
    async (tx) => {
      const header = await tx.storyBible.findFirst({
        where: { id: storyBibleId, authorId: input.authorId },
        select: { id: true },
      });
      if (header === null) {
        throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
      }
      const versions = await tx.storyBibleVersion.findMany({
        where: { storyBibleId: header.id },
        select: VERSION_SELECT,
        orderBy: { versionNo: 'desc' },
      });
      return versions.map(toVersionView);
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

/** 读取当前版本 manifest；不返回 nodes、prompt 或上游 content。 */
export async function readStoryBible(
  db: PrismaClient,
  input: ReadStoryBibleInput,
): Promise<StoryBibleManifestView> {
  const storyBibleId = normalizeStoryBibleId(input.storyBibleId);

  return db.$transaction(
    async (tx) => {
      const header = await tx.storyBible.findFirst({
        where: { id: storyBibleId, authorId: input.authorId },
        select: HEADER_SELECT,
      });
      if (header === null) {
        throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
      }
      const version = await tx.storyBibleVersion.findUnique({
        where: {
          storyBibleId_versionNo: {
            storyBibleId: header.id,
            versionNo: header.currentVersion,
          },
        },
        select: VERSION_SELECT,
      });
      if (version === null) {
        throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
      }
      return toManifestView(header, version);
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

/**
 * 按 Work 读取当前 manifest（C1-B-D-C-B）。
 *
 * 只接受会话作者 id + 路径 workId；畸形 workId / 其他作者 / 无 Story Bible
 * 统一 `NOVEL_STORY_BIBLE_NOT_FOUND`，不返回 nodes 或上游内容。
 */
export async function readStoryBibleByWork(
  db: PrismaClient,
  input: ReadStoryBibleByWorkInput,
): Promise<StoryBibleManifestView> {
  const workId = normalizeWorkId(input.workId);

  return db.$transaction(
    async (tx) => {
      const header = await tx.storyBible.findFirst({
        where: { workId, authorId: input.authorId },
        select: HEADER_SELECT,
      });
      if (header === null) {
        throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
      }
      const version = await tx.storyBibleVersion.findUnique({
        where: {
          storyBibleId_versionNo: {
            storyBibleId: header.id,
            versionNo: header.currentVersion,
          },
        },
        select: VERSION_SELECT,
      });
      if (version === null) {
        throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
      }
      return toManifestView(header, version);
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

/** 读取指定版本 manifest；跨作者 / 不存在统一 404。 */
export async function readStoryBibleVersion(
  db: PrismaClient,
  input: ReadStoryBibleVersionInput,
): Promise<StoryBibleVersionView> {
  const storyBibleId = normalizeStoryBibleId(input.storyBibleId);
  const versionNo = normalizeVersionNo(input.versionNo);

  return db.$transaction(
    async (tx) => {
      const header = await tx.storyBible.findFirst({
        where: { id: storyBibleId, authorId: input.authorId },
        select: { id: true },
      });
      if (header === null) {
        throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
      }
      const version = await tx.storyBibleVersion.findUnique({
        where: {
          storyBibleId_versionNo: { storyBibleId: header.id, versionNo },
        },
        select: VERSION_SELECT,
      });
      if (version === null) {
        throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
      }
      return toVersionView(version);
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

/** 按 node_type / ordinal / node_key 稳定排序读取节点。 */
export async function readStoryBibleNodes(
  db: PrismaClient,
  input: ReadStoryBibleNodesInput,
): Promise<StoryBibleNodesView> {
  const storyBibleId = normalizeStoryBibleId(input.storyBibleId);
  const requestedVersion =
    input.versionNo === undefined ? null : normalizeVersionNo(input.versionNo);

  return db.$transaction(
    async (tx) => {
      const header = await tx.storyBible.findFirst({
        where: { id: storyBibleId, authorId: input.authorId },
        select: { id: true, currentVersion: true },
      });
      if (header === null) {
        throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
      }

      const versionNo = requestedVersion ?? header.currentVersion;
      const version = await tx.storyBibleVersion.findUnique({
        where: {
          storyBibleId_versionNo: { storyBibleId: header.id, versionNo },
        },
        select: { sourceDigest: true },
      });
      if (version === null) {
        throw new AuthError('NOVEL_STORY_BIBLE_NOT_FOUND');
      }

      const rows = await tx.storyBibleNode.findMany({
        where: { storyBibleId: header.id, versionNo },
        select: NODE_SELECT,
        orderBy: [{ nodeType: 'asc' }, { ordinal: 'asc' }, { nodeKey: 'asc' }],
      });

      return {
        storyBibleId: header.id,
        versionNo,
        sourceDigest: version.sourceDigest,
        nodes: rows.map(toNodeView),
      };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}
