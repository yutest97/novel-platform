import { describe, expect, it } from 'vitest';

import { ApiError, type StoryBibleNode, type StoryBibleRevisionNodeInput } from '../src/lib/api.js';
import {
  STORY_BIBLE_TEXT_LIMITS,
  STORY_BIBLE_EDITOR_ACTIONS,
  buildStoryBibleRevisionRequest,
  buildStoryBibleTextDraft,
  canChangeStoryBibleViewContext,
  canEditStoryBibleCurrentVersion,
  canMutateStoryBibleDraft,
  canRunStoryBibleEditorAction,
  isStaleStoryBibleSaveResponse,
  isStaleStoryBibleSaveSession,
  isStoryBibleDraftDirty,
  isStoryBibleEditorLocked,
  shouldClearSubmittedStoryBibleDraft,
  shouldConfirmStoryBibleCancel,
  shouldOfferStoryBibleReload,
  shouldResetStoryBibleEditing,
  storyBibleSaveFailureKind,
  storyBibleSaveFailureMessage,
  updateStoryBibleTextDraftNode,
  validateStoryBibleTextDraft,
  type StoryBibleTextDraft,
} from '../src/lib/novel-story-bible-editor.js';

function node(
  overrides: Partial<StoryBibleNode> & { nodeKey: string; title: string; body: string },
): StoryBibleNode {
  const base: StoryBibleNode = {
    nodeId: `node-${overrides.nodeKey}`,
    nodeType: 'concept',
    nodeKey: overrides.nodeKey,
    parentKey: null,
    ordinal: 1,
    title: overrides.title,
    body: overrides.body,
    metadata: { tag: 'origin' },
    createdAt: '2026-11-11T00:00:00.000Z',
  };
  return { ...base, ...overrides };
}

const nodes = [
  node({ nodeKey: 'premise', title: '前提', body: '世界前提' }),
  node({
    nodeKey: 'hero',
    title: '主角',
    body: '主角设定',
    nodeType: 'character',
    parentKey: 'premise',
    ordinal: 2,
  }),
];

describe('编辑门禁', () => {
  it('只有当前版本可编辑，历史版本与未选择不可编辑', () => {
    expect(canEditStoryBibleCurrentVersion(3, 3)).toBe(true);
    expect(canEditStoryBibleCurrentVersion(2, 3)).toBe(false);
    expect(canEditStoryBibleCurrentVersion(null, 3)).toBe(false);
  });

  it('历史版本、刷新未就绪与 404 会退出编辑，保存失败不触发', () => {
    const current = {
      missing: false,
      nodesReady: true,
      selectedVersion: 3,
      currentVersion: 3,
    };
    expect(shouldResetStoryBibleEditing(false, current)).toBe(false);
    expect(shouldResetStoryBibleEditing(true, current)).toBe(false);
    expect(shouldResetStoryBibleEditing(true, { ...current, selectedVersion: 2 })).toBe(true);
    expect(shouldResetStoryBibleEditing(true, { ...current, nodesReady: false })).toBe(true);
    expect(shouldResetStoryBibleEditing(true, { ...current, missing: true })).toBe(true);
  });
});

function draftByKey(draft: StoryBibleTextDraft, nodeKey: string): StoryBibleRevisionNodeInput {
  const found = draft.find((item) => item.nodeKey === nodeKey);
  if (found === undefined) {
    throw new Error(`缺少节点 ${nodeKey}`);
  }
  return found;
}

describe('草稿构建与更新', () => {
  it('构建完整 7 字段草稿并保持服务端顺序', () => {
    const draft = buildStoryBibleTextDraft(nodes);
    expect(draft.map((item) => item.nodeKey)).toEqual(['premise', 'hero']);
    const premise = draftByKey(draft, 'premise');
    const hero = draftByKey(draft, 'hero');
    expect(Object.keys(premise).sort()).toEqual(
      ['body', 'metadata', 'nodeKey', 'nodeType', 'ordinal', 'parentKey', 'title'].sort(),
    );
    expect(hero.nodeType).toBe('character');
    expect(hero.parentKey).toBe('premise');
    expect(premise.metadata).toEqual({ tag: 'origin' });
  });

  it('更新 title / body 是不可变的，且不修改其它节点与字段', () => {
    const draft = buildStoryBibleTextDraft(nodes);
    const next = updateStoryBibleTextDraftNode(draft, 'hero', {
      title: '新主角',
      body: '新设定',
    });
    const hero = draftByKey(next, 'hero');
    const premise = draftByKey(next, 'premise');
    expect(next).not.toBe(draft);
    expect(draftByKey(draft, 'hero').title).toBe('主角');
    expect(premise).toBe(draftByKey(draft, 'premise'));
    expect(hero.title).toBe('新主角');
    expect(hero.body).toBe('新设定');
    expect(hero.nodeType).toBe('character');
    expect(hero.nodeKey).toBe('hero');
    expect(hero.parentKey).toBe('premise');
    expect(hero.ordinal).toBe(2);
    expect(hero.metadata).toBe(draftByKey(draft, 'hero').metadata);
  });

  it('未命中 nodeKey 或值不变时返回原草稿引用', () => {
    const draft = buildStoryBibleTextDraft(nodes);
    expect(updateStoryBibleTextDraftNode(draft, 'missing', { title: 'x' })).toBe(draft);
    expect(updateStoryBibleTextDraftNode(draft, 'hero', { title: '主角' })).toBe(draft);
  });
});

describe('dirty 与取消确认', () => {
  it('无修改不 dirty，title / body 修改后 dirty', () => {
    const draft = buildStoryBibleTextDraft(nodes);
    expect(isStoryBibleDraftDirty(draft, nodes)).toBe(false);
    expect(
      isStoryBibleDraftDirty(updateStoryBibleTextDraftNode(draft, 'hero', { title: '新' }), nodes),
    ).toBe(true);
    expect(
      isStoryBibleDraftDirty(updateStoryBibleTextDraftNode(draft, 'hero', { body: '新' }), nodes),
    ).toBe(true);
  });

  it('节点顺序变化不参与 dirty', () => {
    const draft = buildStoryBibleTextDraft(nodes);
    const reorderedDraft = [...draft].reverse();
    const reorderedNodes = [...nodes].reverse();
    expect(isStoryBibleDraftDirty(reorderedDraft, nodes)).toBe(false);
    expect(isStoryBibleDraftDirty(draft, reorderedNodes)).toBe(false);
  });

  it('取消 dirty 草稿需要二次确认，干净草稿不需要', () => {
    const draft = buildStoryBibleTextDraft(nodes);
    expect(shouldConfirmStoryBibleCancel(draft, nodes)).toBe(false);
    expect(
      shouldConfirmStoryBibleCancel(
        updateStoryBibleTextDraftNode(draft, 'premise', { body: '改' }),
        nodes,
      ),
    ).toBe(true);
  });
});

describe('文本校验', () => {
  it('空值、纯空白与超长 title / body 被拒绝，恰好上限通过', () => {
    const draft = buildStoryBibleTextDraft(nodes);
    const empty = updateStoryBibleTextDraftNode(draft, 'premise', { title: '   ', body: '' });
    const tooLong = updateStoryBibleTextDraftNode(draft, 'hero', {
      title: 'x'.repeat(STORY_BIBLE_TEXT_LIMITS.title + 1),
      body: 'y'.repeat(STORY_BIBLE_TEXT_LIMITS.body + 1),
    });
    expect(validateStoryBibleTextDraft(empty).map((error) => error.field)).toEqual([
      'title',
      'body',
    ]);
    expect(validateStoryBibleTextDraft(tooLong).map((error) => error.field)).toEqual([
      'title',
      'body',
    ]);
    const boundary = updateStoryBibleTextDraftNode(draft, 'hero', {
      title: 'x'.repeat(STORY_BIBLE_TEXT_LIMITS.title),
      body: 'y'.repeat(STORY_BIBLE_TEXT_LIMITS.body),
    });
    expect(validateStoryBibleTextDraft(boundary)).toEqual([]);
  });
});

describe('revision 请求体', () => {
  it('expectedCurrentVersion 使用传入的当前版本', () => {
    const draft = buildStoryBibleTextDraft(nodes);
    expect(buildStoryBibleRevisionRequest(7, draft).expectedCurrentVersion).toBe(7);
  });

  it('只发送完整节点集的 7 字段，title / body 先 trim', () => {
    const draft = updateStoryBibleTextDraftNode(buildStoryBibleTextDraft(nodes), 'hero', {
      title: '  新主角  ',
      body: '  新设定  ',
    });
    const request = buildStoryBibleRevisionRequest(3, draft);
    expect(request.nodes).toHaveLength(2);
    const target = request.nodes.find((item) => item.nodeKey === 'hero');
    if (target === undefined) {
      throw new Error('缺少 hero 节点');
    }
    expect(target.title).toBe('新主角');
    expect(target.body).toBe('新设定');
    expect(Object.keys(target).sort()).toEqual(
      ['body', 'metadata', 'nodeKey', 'nodeType', 'ordinal', 'parentKey', 'title'].sort(),
    );
    const serialized = JSON.stringify(request);
    expect(serialized).not.toContain('nodeId');
    expect(serialized).not.toContain('storyBibleId');
    expect(serialized).not.toContain('sources');
    expect(serialized).not.toContain('createdAt');
  });
});

describe('保存失败策略', () => {
  it('400 / 409 / 404 与其它失败各自分类', () => {
    expect(storyBibleSaveFailureKind(new ApiError('VALIDATION_FAILED', 400))).toBe('validation');
    expect(storyBibleSaveFailureKind(new ApiError('NOVEL_STORY_BIBLE_CONFLICT', 409))).toBe(
      'conflict',
    );
    expect(storyBibleSaveFailureKind(new ApiError('NOVEL_STORY_BIBLE_NOT_FOUND', 404))).toBe(
      'missing',
    );
    expect(storyBibleSaveFailureKind(new ApiError('INTERNAL_ERROR', 500))).toBe('other');
    expect(storyBibleSaveFailureKind(new Error('network'))).toBe('other');
  });

  it('409 显示固定冲突文案并提供显式载入，其它失败不提供', () => {
    expect(storyBibleSaveFailureMessage('conflict')).toBe('内容已被其他操作更新');
    expect(shouldOfferStoryBibleReload('conflict')).toBe(true);
    expect(shouldOfferStoryBibleReload('validation')).toBe(false);
    expect(shouldOfferStoryBibleReload('missing')).toBe(false);
    expect(shouldOfferStoryBibleReload('other')).toBe(false);
  });

  it('旧保存响应不再应用到新编辑会话', () => {
    expect(isStaleStoryBibleSaveResponse(2, 3)).toBe(true);
    expect(isStaleStoryBibleSaveResponse(3, 3)).toBe(false);
  });
});

describe('保存中编辑锁', () => {
  it('saving=false 时锁关闭，saving=true 时编辑与上下文全部禁止', () => {
    expect(isStoryBibleEditorLocked(false)).toBe(false);
    expect(isStoryBibleEditorLocked(true)).toBe(true);
    expect(canMutateStoryBibleDraft(false)).toBe(true);
    expect(canMutateStoryBibleDraft(true)).toBe(false);
    expect(canChangeStoryBibleViewContext(false)).toBe(true);
    expect(canChangeStoryBibleViewContext(true)).toBe(false);
  });

  it('start / save / cancel / draft / select / refresh / 返回 / 退出共用同一把锁', () => {
    for (const action of STORY_BIBLE_EDITOR_ACTIONS) {
      expect(canRunStoryBibleEditorAction(action, false)).toBe(true);
      expect(canRunStoryBibleEditorAction(action, true)).toBe(false);
    }
  });

  it('旧保存序号或旧编辑会话都判定 stale', () => {
    expect(isStaleStoryBibleSaveResponse(2, 3)).toBe(true);
    expect(isStaleStoryBibleSaveResponse(3, 3)).toBe(false);
    expect(isStaleStoryBibleSaveSession(4, 5)).toBe(true);
    expect(isStaleStoryBibleSaveSession(5, 5)).toBe(false);
  });

  it('保存成功只清理提交时的草稿引用，新草稿保留', () => {
    const submitted = buildStoryBibleTextDraft(nodes);
    expect(shouldClearSubmittedStoryBibleDraft(submitted, submitted)).toBe(true);
    const newer = updateStoryBibleTextDraftNode(submitted, 'hero', { body: '新设定' });
    expect(shouldClearSubmittedStoryBibleDraft(newer, submitted)).toBe(false);
  });
});
