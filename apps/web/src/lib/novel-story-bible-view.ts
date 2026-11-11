/**
 * C1-B-D-C-E：Story Bible 只读查看的纯展示策略。
 *
 * 只做标签 / 文案 / 顺序与状态判定；不 fetch、不访问浏览器 storage、
 * 不读写 DOM，也不提供任何编辑或保存能力。
 */

import {
  ApiError,
  type StoryBibleNode,
  type StoryBibleNodeType,
  type StoryBibleSourceRef,
  type StoryBibleSources,
  type StoryBibleVersion,
} from './api';

/** 16 类节点类型的中文标签，与服务端白名单一一对应。 */
export const STORY_BIBLE_NODE_TYPE_LABELS: Record<StoryBibleNodeType, string> = {
  concept: '核心概念',
  world_overview: '世界总览',
  world_rule: '世界规则',
  location: '地点',
  faction: '势力',
  world_history: '世界历史',
  constraint: '约束条件',
  character: '人物',
  relationship: '关系',
  plot: '情节',
  master_act: '总幕',
  volume: '卷',
  chapter: '章',
  scene: '场景',
  foreshadowing: '伏笔',
  question: '疑问',
};

/** 只读提示，页面必须原样展示。 */
export const STORY_BIBLE_READ_ONLY_NOTICE = '当前为只读查看；编辑与保存将在后续卡开放。';

/** 七类来源的固定展示顺序与中文标签。 */
export const STORY_BIBLE_SOURCE_ORDER = [
  'concept',
  'world',
  'characters',
  'plot',
  'master_outline',
  'volume_outline',
  'chapter_outline',
] as const satisfies readonly (keyof StoryBibleSources)[];

export const STORY_BIBLE_SOURCE_LABELS: Record<keyof StoryBibleSources, string> = {
  concept: '概念',
  world: '世界观',
  characters: '人物',
  plot: '情节',
  master_outline: '总纲',
  volume_outline: '卷纲',
  chapter_outline: '章纲',
};

export function storyBibleNodeTypeLabel(nodeType: StoryBibleNodeType): string {
  return STORY_BIBLE_NODE_TYPE_LABELS[nodeType];
}

/** 只用于展示分组，不参与节点排序。 */
export type StoryBibleNodeGroup = 'core' | 'world' | 'cast' | 'story';

const STORY_BIBLE_NODE_GROUPS: Record<StoryBibleNodeType, StoryBibleNodeGroup> = {
  concept: 'core',
  world_overview: 'world',
  world_rule: 'world',
  location: 'world',
  faction: 'world',
  world_history: 'world',
  constraint: 'world',
  character: 'cast',
  relationship: 'cast',
  plot: 'story',
  master_act: 'story',
  volume: 'story',
  chapter: 'story',
  scene: 'story',
  foreshadowing: 'story',
  question: 'story',
};

const STORY_BIBLE_NODE_GROUP_LABELS: Record<StoryBibleNodeGroup, string> = {
  core: '核心设定',
  world: '世界设定',
  cast: '人物关系',
  story: '叙事结构',
};

export function storyBibleNodeGroupLabel(nodeType: StoryBibleNodeType): string {
  return STORY_BIBLE_NODE_GROUP_LABELS[STORY_BIBLE_NODE_GROUPS[nodeType]];
}

/** 版本列表为空 / 读取中 / 读取失败时的局部状态。 */
export type StoryBibleVersionsState = 'loading' | 'ready' | 'empty' | 'unavailable';

export function storyBibleVersionsState(
  count: number,
  failed: boolean,
  loading: boolean,
): StoryBibleVersionsState {
  if (loading) {
    return 'loading';
  }
  if (failed) {
    return 'unavailable';
  }
  return count === 0 ? 'empty' : 'ready';
}

export function storyBibleVersionsNotice(state: StoryBibleVersionsState): string {
  switch (state) {
    case 'loading':
      return '正在读取版本列表…';
    case 'ready':
      return '';
    case 'empty':
      return '暂无历史版本。';
    case 'unavailable':
      return '版本历史暂不可用；当前版本仍可查看。';
  }
}

/** 下游请求（版本列表 / 选中版本 / 节点）的 loading 与局部失败状态。 */
export interface StoryBibleDownstreamState {
  readonly versionsLoading: boolean;
  readonly selectedManifestLoading: boolean;
  readonly nodesLoading: boolean;
  readonly versionsFailed: boolean;
  readonly selectedManifestError: string;
  readonly nodesError: string;
}

/**
 * 刷新 manifest 前作废下游请求：三个 loading 立即归零、局部错误清空。
 *
 * abort 不是失败，因此不能保留 `versionsFailed` / error 文案；已展示的
 * manifest / nodes 数据由页面决定是否清除（404 分支才清空）。
 */
export function invalidateStoryBibleDownstreamRequests(
  state: StoryBibleDownstreamState,
): StoryBibleDownstreamState {
  return {
    ...state,
    versionsLoading: false,
    selectedManifestLoading: false,
    nodesLoading: false,
    versionsFailed: false,
    selectedManifestError: '',
    nodesError: '',
  };
}

/** 版本详情与节点的三态展示：loading / ready / unavailable。 */
export type StoryBibleContentState = 'loading' | 'ready' | 'unavailable';

/**
 * 版本详情（来源摘要 / 来源列表）的展示状态。
 *
 * 不能用 `activeVersion === null` 直接推断 loading：刷新 abort 下游后
 * loading 已归零，此时没有版本对象只能说明详情不可用。
 */
export function storyBibleVersionDetailState(
  hasVersion: boolean,
  loading: boolean,
  hasError: boolean,
): StoryBibleContentState {
  if (loading) {
    return 'loading';
  }
  if (hasVersion) {
    return 'ready';
  }
  void hasError;
  return 'unavailable';
}

/**
 * 节点列表的展示状态。
 *
 * 客户端契约规定合法响应的 nodes 恒为 1..1000，因此 0 节点不可能是
 * ready 空态；失败或 0 节点一律视为 unavailable。
 */
export function storyBibleNodesDisplayState(
  loading: boolean,
  hasError: boolean,
  count: number,
): StoryBibleContentState {
  if (loading) {
    return 'loading';
  }
  return hasError || count === 0 ? 'unavailable' : 'ready';
}

/** 版本标签：当前版本必须与历史版本可区分。 */
export function storyBibleVersionText(versionNo: number, currentVersion: number): string {
  return versionNo === currentVersion
    ? `版本 v${versionNo} · 当前版本`
    : `版本 v${versionNo} · 历史版本`;
}

/** 版本下拉选项文案。 */
export function storyBibleVersionOptionText(versionNo: number, currentVersion: number): string {
  return versionNo === currentVersion ? `v${versionNo}（当前版本）` : `v${versionNo}`;
}

/** 正在查看的版本文案。 */
export function storyBibleSelectedVersionText(
  selectedVersion: number,
  currentVersion: number,
): string {
  return selectedVersion === currentVersion
    ? `正在查看 v${selectedVersion}（当前版本）`
    : `正在查看 v${selectedVersion}（历史版本）`;
}

/** artifactId 短标识：只取前 8 位，避免展示完整主键。 */
export function storyBibleArtifactShortId(artifactId: string): string {
  return artifactId.slice(0, 8);
}

export function storyBibleSourceText(ref: StoryBibleSourceRef): string {
  return `${storyBibleArtifactShortId(ref.artifactId)} · revision ${ref.revisionNo}`;
}

export interface StoryBibleSourceItem {
  readonly key: keyof StoryBibleSources;
  readonly label: string;
  readonly text: string;
}

/** 七类来源固定顺序，只含短标识与 revisionNo。 */
export function storyBibleSourceItems(sources: StoryBibleSources): readonly StoryBibleSourceItem[] {
  return STORY_BIBLE_SOURCE_ORDER.map((key) => ({
    key,
    label: STORY_BIBLE_SOURCE_LABELS[key],
    text: storyBibleSourceText(sources[key]),
  }));
}

/** sourceDigest 前缀；完整值由页面额外提供，不在这里截断数据。 */
export function storyBibleDigestPrefix(digest: string): string {
  return digest.length <= 12 ? digest : `${digest.slice(0, 12)}…`;
}

/** 父节点展示文案；缺失时固定文案，不抛错。 */
export function storyBibleParentText(parentKey: string | null): string {
  if (parentKey === null || parentKey.trim() === '') {
    return '无父节点';
  }
  return parentKey;
}

/**
 * 节点展示顺序：服务端顺序即稳定顺序，这里只做只读拷贝，
 * 绝不按 ordinal / 分组重排。
 */
export function storyBibleNodesInServerOrder(
  nodes: readonly StoryBibleNode[],
): readonly StoryBibleNode[] {
  return [...nodes];
}

/**
 * metadata 只读格式化：使用 JSON 文本，避免对象被渲染成 `[object Object]`。
 */
export function formatStoryBibleMetadata(metadata: Record<string, unknown>): string {
  if (Object.keys(metadata).length === 0) {
    return '（无 metadata）';
  }
  try {
    return JSON.stringify(metadata, null, 2);
  } catch {
    return '（metadata 无法展示）';
  }
}

/** 404 信息态：仅 Story Bible 不存在时成立，不当成 500。 */
export function isStoryBibleMissingError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === 'NOVEL_STORY_BIBLE_NOT_FOUND' || error.status === 404)
  );
}

/** 旧响应是否已被更新的请求序号取代。 */
export function isStaleStoryBibleResponse(responseSeq: number, currentSeq: number): boolean {
  return responseSeq !== currentSeq;
}

/** 本卡不支持任何编辑态；页面不得因此渲染保存 / 撤销按钮。 */
export function canEditStoryBible(): false {
  return false;
}

/** 版本切换时用版本号本身作为展示键，避免把旧版本对象补进新选择。 */
export function storyBibleVersionKey(version: Pick<StoryBibleVersion, 'versionNo'>): string {
  return `v${version.versionNo}`;
}
