/**
 * C1-B-D-C-E：Story Bible 只读 UI 的纯展示策略。
 */

import { describe, expect, it } from 'vitest';

import {
  ApiError,
  type StoryBibleNode,
  type StoryBibleNodeType,
  type StoryBibleSources,
  type StoryBibleVersion,
} from '../src/lib/api.js';
import {
  STORY_BIBLE_NODE_TYPE_LABELS,
  STORY_BIBLE_READ_ONLY_NOTICE,
  STORY_BIBLE_SOURCE_ORDER,
  canEditStoryBible,
  formatStoryBibleMetadata,
  invalidateStoryBibleDownstreamRequests,
  isStaleStoryBibleResponse,
  isStoryBibleMissingError,
  storyBibleArtifactShortId,
  storyBibleDigestPrefix,
  storyBibleNodeGroupLabel,
  storyBibleNodeTypeLabel,
  storyBibleNodesDisplayState,
  storyBibleNodesInServerOrder,
  storyBibleParentText,
  storyBibleSelectedVersionText,
  storyBibleSourceItems,
  storyBibleSourceText,
  storyBibleVersionDetailState,
  storyBibleVersionKey,
  storyBibleVersionOptionText,
  storyBibleVersionText,
  storyBibleVersionsNotice,
  storyBibleVersionsState,
  type StoryBibleDownstreamState,
} from '../src/lib/novel-story-bible-view.js';

const ALL_NODE_TYPES: readonly StoryBibleNodeType[] = [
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
];

const SOURCES: StoryBibleSources = {
  concept: { artifactId: '11111111-1111-4111-8111-111111111111', revisionNo: 2 },
  world: { artifactId: '22222222-2222-4222-8222-222222222222', revisionNo: 3 },
  characters: { artifactId: '33333333-3333-4333-8333-333333333333', revisionNo: 4 },
  plot: { artifactId: '44444444-4444-4444-8444-444444444444', revisionNo: 5 },
  master_outline: { artifactId: '55555555-5555-4555-8555-555555555555', revisionNo: 6 },
  volume_outline: { artifactId: '66666666-6666-4666-8666-666666666666', revisionNo: 7 },
  chapter_outline: { artifactId: '77777777-7777-4777-8777-777777777777', revisionNo: 8 },
};

function node(overrides: Partial<StoryBibleNode> = {}): StoryBibleNode {
  return {
    nodeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    nodeType: 'concept',
    nodeKey: 'premise',
    parentKey: null,
    ordinal: 0,
    title: '故事前提',
    body: '第一行\n第二行',
    metadata: { tone: 'cold' },
    createdAt: '2026-11-11T08:00:00.000Z',
    ...overrides,
  };
}

describe('节点类型标签', () => {
  it('16 类 nodeType 都有稳定且唯一的中文标签', () => {
    expect(ALL_NODE_TYPES).toHaveLength(16);
    const labels = ALL_NODE_TYPES.map((type) => storyBibleNodeTypeLabel(type));
    expect(new Set(labels).size).toBe(16);
    for (const label of labels) {
      expect(label.length).toBeGreaterThan(0);
    }
    expect(Object.keys(STORY_BIBLE_NODE_TYPE_LABELS)).toHaveLength(16);
  });

  it('节点分组只用于展示，不改变服务端顺序', () => {
    expect(storyBibleNodeGroupLabel('concept')).toBe('核心设定');
    expect(storyBibleNodeGroupLabel('world_rule')).toBe('世界设定');
    expect(storyBibleNodeGroupLabel('character')).toBe('人物关系');
    expect(storyBibleNodeGroupLabel('plot')).toBe('叙事结构');
  });
});

describe('版本文案', () => {
  it('当前版本与历史版本可区分', () => {
    expect(storyBibleVersionText(3, 3)).toBe('版本 v3 · 当前版本');
    expect(storyBibleVersionText(2, 3)).toBe('版本 v2 · 历史版本');
    expect(storyBibleVersionOptionText(3, 3)).toBe('v3（当前版本）');
    expect(storyBibleVersionOptionText(2, 3)).toBe('v2');
    expect(storyBibleSelectedVersionText(2, 3)).toBe('正在查看 v2（历史版本）');
    expect(storyBibleSelectedVersionText(3, 3)).toBe('正在查看 v3（当前版本）');
  });
});

describe('来源短标识', () => {
  it('只展示 artifactId 短标识与 revisionNo', () => {
    expect(storyBibleArtifactShortId(SOURCES.concept.artifactId)).toBe('11111111');
    expect(storyBibleSourceText(SOURCES.concept)).toBe('11111111 · revision 2');
    const text = storyBibleSourceText(SOURCES.world);
    expect(text).not.toContain(SOURCES.world.artifactId);
    expect(text).toContain('revision 3');
  });

  it('七类来源固定顺序且全部覆盖', () => {
    const items = storyBibleSourceItems(SOURCES);
    expect(items.map((item) => item.key)).toEqual([...STORY_BIBLE_SOURCE_ORDER]);
    expect(items).toHaveLength(7);
    for (const item of items) {
      expect(item.label.length).toBeGreaterThan(0);
      expect(item.text.length).toBeGreaterThan(0);
    }
  });
});

describe('404 信息态', () => {
  it('只把 NOVEL_STORY_BIBLE_NOT_FOUND / 404 判定为未生成', () => {
    expect(isStoryBibleMissingError(new ApiError('NOVEL_STORY_BIBLE_NOT_FOUND', 404))).toBe(true);
    expect(isStoryBibleMissingError(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
    expect(isStoryBibleMissingError(new Error('boom'))).toBe(false);
  });
});

describe('节点展示顺序与父节点', () => {
  it('保持服务端顺序，不按 ordinal 或分组重排', () => {
    const input = [node({ ordinal: 9 }), node({ ordinal: 1 }), node({ ordinal: 5 })];
    const ordered = storyBibleNodesInServerOrder(input);
    expect(ordered.map((item) => item.ordinal)).toEqual([9, 1, 5]);
    expect(ordered).not.toBe(input);
  });

  it('parent 缺失或空白时固定显示“无父节点”', () => {
    expect(storyBibleParentText(null)).toBe('无父节点');
    expect(storyBibleParentText('   ')).toBe('无父节点');
    expect(storyBibleParentText('premise')).toBe('premise');
  });
});

describe('metadata 只读格式化', () => {
  it('嵌套对象输出 JSON 文本而不是 [object Object]', () => {
    const text = formatStoryBibleMetadata({ world: { tone: 'cold' }, tags: ['a'] });
    expect(text).toContain('"tone": "cold"');
    expect(text).toContain('"tags"');
    expect(text).not.toContain('[object Object]');
    expect(formatStoryBibleMetadata({})).toBe('（无 metadata）');
  });
});

describe('stale 响应判定', () => {
  it('序号不一致即丢弃旧响应', () => {
    expect(isStaleStoryBibleResponse(1, 2)).toBe(true);
    expect(isStaleStoryBibleResponse(2, 2)).toBe(false);
  });
});

describe('版本列表局部状态', () => {
  it('读取中 / 失败 / 空 / 就绪 各自有固定文案', () => {
    expect(storyBibleVersionsState(0, false, false)).toBe('empty');
    expect(storyBibleVersionsState(2, false, false)).toBe('ready');
    expect(storyBibleVersionsState(2, true, false)).toBe('unavailable');
    expect(storyBibleVersionsState(0, false, true)).toBe('loading');
    expect(storyBibleVersionsNotice('ready')).toBe('');
    expect(storyBibleVersionsNotice('loading')).toBe('正在读取版本列表…');
    expect(storyBibleVersionsNotice('empty')).toBe('暂无历史版本。');
    expect(storyBibleVersionsNotice('unavailable')).toBe('版本历史暂不可用；当前版本仍可查看。');
  });

  it('loading 优先于 empty，unavailable 优先于 empty', () => {
    expect(storyBibleVersionsState(0, false, true)).toBe('loading');
    expect(storyBibleVersionsState(0, true, false)).toBe('unavailable');
    expect(storyBibleVersionsState(0, true, true)).toBe('loading');
    expect(storyBibleVersionsState(3, false, true)).not.toBe('ready');
  });

  it('只有非 loading、非失败且 count > 0 才是 ready', () => {
    expect(storyBibleVersionsState(1, false, false)).toBe('ready');
    expect(storyBibleVersionsState(0, false, false)).not.toBe('ready');
    expect(storyBibleVersionsState(3, true, false)).not.toBe('ready');
    expect(storyBibleVersionsState(3, false, true)).not.toBe('ready');
  });
});

describe('刷新时下游请求失效', () => {
  const dirty: StoryBibleDownstreamState = {
    versionsLoading: true,
    selectedManifestLoading: true,
    nodesLoading: true,
    versionsFailed: true,
    selectedManifestError: '版本读取失败',
    nodesError: '节点读取失败',
  };

  it('三个 loading 立即归零，并清空局部失败与错误文案', () => {
    const next = invalidateStoryBibleDownstreamRequests(dirty);
    expect(next.versionsLoading).toBe(false);
    expect(next.selectedManifestLoading).toBe(false);
    expect(next.nodesLoading).toBe(false);
    expect(next.versionsFailed).toBe(false);
    expect(next.selectedManifestError).toBe('');
    expect(next.nodesError).toBe('');
  });

  it('manifest 刷新失败后下游不会停留在 loading 或失败态', () => {
    const next = invalidateStoryBibleDownstreamRequests(dirty);
    expect(storyBibleVersionsState(0, next.versionsFailed, next.versionsLoading)).toBe('empty');
    expect(next.selectedManifestLoading).toBe(false);
    expect(next.nodesLoading).toBe(false);
  });

  it('是纯函数：返回新对象且不修改传入状态', () => {
    const next = invalidateStoryBibleDownstreamRequests(dirty);
    expect(next).not.toBe(dirty);
    expect(dirty.versionsLoading).toBe(true);
    expect(dirty.versionsFailed).toBe(true);
    expect(dirty.nodesError).toBe('节点读取失败');
  });
});

describe('版本详情与节点展示状态', () => {
  it('版本详情 loading / ready / unavailable 三态', () => {
    expect(storyBibleVersionDetailState(true, true, false)).toBe('loading');
    expect(storyBibleVersionDetailState(true, false, false)).toBe('ready');
    expect(storyBibleVersionDetailState(false, false, false)).toBe('unavailable');
  });

  it('选中版本请求被取消后是 unavailable，不是 loading', () => {
    const state = storyBibleVersionDetailState(false, false, false);
    expect(state).toBe('unavailable');
    expect(state).not.toBe('loading');
  });

  it('节点 loading 优先于失败与空列表', () => {
    expect(storyBibleNodesDisplayState(true, false, 0)).toBe('loading');
    expect(storyBibleNodesDisplayState(true, true, 3)).toBe('loading');
  });

  it('节点失败或 0 节点都是 unavailable', () => {
    expect(storyBibleNodesDisplayState(false, true, 3)).toBe('unavailable');
    expect(storyBibleNodesDisplayState(false, false, 0)).toBe('unavailable');
  });

  it('有节点且非 loading / 非失败才是 ready', () => {
    expect(storyBibleNodesDisplayState(false, false, 1)).toBe('ready');
  });

  it('0 节点永远不会得到 ready 成功态', () => {
    expect(storyBibleNodesDisplayState(false, false, 0)).not.toBe('ready');
    expect(storyBibleNodesDisplayState(false, true, 0)).not.toBe('ready');
  });
});

describe('只读边界', () => {
  it('不提供任何编辑态或保存按钮策略', () => {
    expect(canEditStoryBible()).toBe(false);
    expect(STORY_BIBLE_READ_ONLY_NOTICE).toContain('只读');
    expect(STORY_BIBLE_READ_ONLY_NOTICE).toContain('后续卡');
  });
});

describe('摘要与版本键', () => {
  it('摘要默认显示前缀，完整值由页面另行提供', () => {
    const digest = 'a'.repeat(64);
    expect(storyBibleDigestPrefix(digest)).toBe(`${'a'.repeat(12)}…`);
    expect(storyBibleDigestPrefix('abc')).toBe('abc');
  });

  it('版本展示键基于 versionNo', () => {
    const version: Pick<StoryBibleVersion, 'versionNo'> = { versionNo: 3 };
    expect(storyBibleVersionKey(version)).toBe('v3');
  });
});
