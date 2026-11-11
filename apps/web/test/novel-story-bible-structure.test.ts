import { describe, expect, it } from 'vitest';

import type { StoryBibleNode, StoryBibleRevisionNodeInput } from '../src/lib/api.js';
import { buildStoryBibleRevisionRequest } from '../src/lib/novel-story-bible-editor.js';
import {
  STORY_BIBLE_STRUCTURE_LIMITS,
  addStoryBibleStructureNode,
  buildStoryBibleStructureDraft,
  changeStoryBibleStructureNodeType,
  deleteStoryBibleStructureNode,
  isStoryBibleStructureDraftDirty,
  moveStoryBibleStructureNode,
  reparentStoryBibleStructureNode,
  updateStoryBibleStructureNodeMetadata,
  validateStoryBibleStructureDraft,
  type StoryBibleStructureDraft,
  type StoryBibleStructureError,
  type StoryBibleStructureErrorCode,
  type StoryBibleStructureResult,
} from '../src/lib/novel-story-bible-structure.js';

function node(
  overrides: Partial<StoryBibleRevisionNodeInput> & { nodeKey: string },
): StoryBibleRevisionNodeInput {
  return {
    nodeType: 'concept',
    parentKey: null,
    ordinal: 0,
    title: `标题-${overrides.nodeKey}`,
    body: `正文-${overrides.nodeKey}`,
    metadata: {},
    ...overrides,
  };
}

function serverNode(input: StoryBibleRevisionNodeInput): StoryBibleNode {
  return {
    nodeId: `id-${input.nodeKey}`,
    nodeType: input.nodeType,
    nodeKey: input.nodeKey,
    parentKey: input.parentKey,
    ordinal: input.ordinal,
    title: input.title,
    body: input.body,
    metadata: input.metadata,
    createdAt: '2026-11-11T00:00:00.000Z',
  };
}

/** 根组：root(0) / other(1)；root 下 a(0) / b(1) / c(2)。 */
function baseDraft(): StoryBibleStructureDraft {
  return [
    node({ nodeKey: 'root', ordinal: 0 }),
    node({ nodeKey: 'a', parentKey: 'root', ordinal: 0 }),
    node({ nodeKey: 'b', parentKey: 'root', ordinal: 1 }),
    node({ nodeKey: 'c', parentKey: 'root', ordinal: 2 }),
    node({ nodeKey: 'other', ordinal: 1 }),
  ];
}

function byKey(draft: StoryBibleStructureDraft, nodeKey: string): StoryBibleRevisionNodeInput {
  const found = draft.find((item) => item.nodeKey === nodeKey);
  if (found === undefined) {
    throw new Error(`缺少节点 ${nodeKey}`);
  }
  return found;
}

function codes(errors: readonly StoryBibleStructureError[]): StoryBibleStructureErrorCode[] {
  return errors.map((error) => error.code);
}

function expectOk(result: StoryBibleStructureResult): StoryBibleStructureDraft {
  if (!result.ok) {
    throw new Error(`预期成功，实际失败：${codes(result.errors).join(',')}`);
  }
  return result.draft;
}

function expectFail(result: StoryBibleStructureResult): readonly StoryBibleStructureError[] {
  if (result.ok) {
    throw new Error('预期失败，实际成功');
  }
  return result.errors;
}

function snapshotOf(draft: StoryBibleStructureDraft): unknown {
  return JSON.parse(JSON.stringify(draft)) as unknown;
}

describe('新增节点', () => {
  it('新增根节点原样保存 7 字段且不修改输入', () => {
    const draft = baseDraft();
    const snapshot = snapshotOf(draft);
    const next = expectOk(
      addStoryBibleStructureNode(
        draft,
        node({
          nodeKey: 'new-root',
          ordinal: 9,
          title: '新根',
          body: '新根正文',
          metadata: { tag: 'x' },
        }),
      ),
    );
    expect(next).toHaveLength(draft.length + 1);
    expect(byKey(next, 'new-root')).toEqual({
      nodeType: 'concept',
      nodeKey: 'new-root',
      parentKey: null,
      ordinal: 9,
      title: '新根',
      body: '新根正文',
      metadata: { tag: 'x' },
    });
    expect(draft).toHaveLength(5);
    expect(snapshotOf(draft)).toEqual(snapshot);
  });

  it('新增子节点保留显式 parentKey 与 ordinal，并追加在数组末尾', () => {
    const next = expectOk(
      addStoryBibleStructureNode(
        baseDraft(),
        node({ nodeKey: 'd', parentKey: 'root', ordinal: 7 }),
      ),
    );
    const added = byKey(next, 'd');
    expect(added.parentKey).toBe('root');
    expect(added.ordinal).toBe(7);
    expect(next.map((item) => item.nodeKey)).toEqual(['root', 'a', 'b', 'c', 'other', 'd']);
  });

  it('重复 key 拒绝且保持原草稿不变', () => {
    const draft = baseDraft();
    const errors = expectFail(
      addStoryBibleStructureNode(draft, node({ nodeKey: ' a ', parentKey: 'root' })),
    );
    expect(codes(errors)).toEqual(['NODE_KEY_DUPLICATE']);
    expect(errors[0]?.nodeKey).toBe('a');
    expect(draft).toHaveLength(5);
  });

  it('空 key 与超长 key 拒绝', () => {
    expect(
      codes(expectFail(addStoryBibleStructureNode(baseDraft(), node({ nodeKey: '   ' })))),
    ).toEqual(['NODE_KEY']);
    expect(
      codes(
        expectFail(
          addStoryBibleStructureNode(
            baseDraft(),
            node({ nodeKey: 'k'.repeat(STORY_BIBLE_STRUCTURE_LIMITS.nodeKey + 1) }),
          ),
        ),
      ),
    ).toEqual(['NODE_KEY']);
  });

  it('parent 不存在时拒绝新增', () => {
    const errors = expectFail(
      addStoryBibleStructureNode(baseDraft(), node({ nodeKey: 'orphan', parentKey: 'ghost' })),
    );
    expect(codes(errors)).toEqual(['PARENT_KEY']);
    expect(errors[0]?.field).toBe('parentKey');
  });
});

describe('删除节点', () => {
  it('有子节点的节点不能删除', () => {
    const errors = expectFail(deleteStoryBibleStructureNode(baseDraft(), 'root'));
    expect(codes(errors)).toEqual(['NODE_HAS_CHILDREN']);
    expect(errors[0]?.nodeKey).toBe('root');
  });

  it('删除叶节点后没有悬空 parent，草稿仍可校验通过', () => {
    const next = expectOk(deleteStoryBibleStructureNode(baseDraft(), ' c '));
    expect(next.map((item) => item.nodeKey)).toEqual(['root', 'a', 'b', 'other']);
    expect(next.some((item) => item.parentKey === 'c')).toBe(false);
    const keys = new Set(next.map((item) => item.nodeKey));
    for (const item of next) {
      if (item.parentKey !== null) {
        expect(keys.has(item.parentKey)).toBe(true);
      }
    }
    expect(validateStoryBibleStructureDraft(next)).toEqual([]);
  });
});

describe('同级移动', () => {
  it('后移交换相邻节点并连续规范化 ordinal', () => {
    const draft = baseDraft();
    const snapshot = snapshotOf(draft);
    const next = expectOk(moveStoryBibleStructureNode(draft, 'b', 'down'));
    expect(byKey(next, 'a').ordinal).toBe(0);
    expect(byKey(next, 'c').ordinal).toBe(1);
    expect(byKey(next, 'b').ordinal).toBe(2);
    expect(byKey(next, 'b').parentKey).toBe('root');
    expect(byKey(next, 'root').ordinal).toBe(0);
    expect(byKey(next, 'other').ordinal).toBe(1);
    expect(next.map((item) => item.nodeKey)).toEqual(['root', 'a', 'b', 'c', 'other']);
    expect(snapshotOf(draft)).toEqual(snapshot);
  });

  it('前移交换相邻节点', () => {
    const next = expectOk(moveStoryBibleStructureNode(baseDraft(), 'c', 'up'));
    expect(byKey(next, 'a').ordinal).toBe(0);
    expect(byKey(next, 'c').ordinal).toBe(1);
    expect(byKey(next, 'b').ordinal).toBe(2);
  });

  it('首尾移动边界是无操作且返回原草稿引用', () => {
    const draft = baseDraft();
    expect(expectOk(moveStoryBibleStructureNode(draft, 'a', 'up'))).toBe(draft);
    expect(expectOk(moveStoryBibleStructureNode(draft, 'c', 'down'))).toBe(draft);
  });

  it('move 不改变 parent，也不重排其它父组', () => {
    const next = expectOk(moveStoryBibleStructureNode(baseDraft(), 'a', 'down'));
    expect(byKey(next, 'a').parentKey).toBe('root');
    expect(byKey(next, 'b').parentKey).toBe('root');
    expect(byKey(next, 'root').ordinal).toBe(0);
    expect(byKey(next, 'other').ordinal).toBe(1);
    expect(next.filter((item) => item.parentKey === null).map((item) => item.nodeKey)).toEqual([
      'root',
      'other',
    ]);
  });
});

describe('改父', () => {
  it('reparent 更新原组与新组 ordinal，并追加到新组末尾', () => {
    const draft = [...baseDraft(), node({ nodeKey: 'e', parentKey: 'other', ordinal: 0 })];
    const snapshot = snapshotOf(draft);
    const next = expectOk(reparentStoryBibleStructureNode(draft, 'a', 'other'));
    const moved = byKey(next, 'a');
    expect(moved.parentKey).toBe('other');
    expect(moved.ordinal).toBe(1);
    expect(byKey(next, 'e').ordinal).toBe(0);
    expect(byKey(next, 'b').ordinal).toBe(0);
    expect(byKey(next, 'c').ordinal).toBe(1);
    expect(byKey(next, 'root').ordinal).toBe(0);
    expect(byKey(next, 'other').ordinal).toBe(1);
    expect(next.map((item) => item.nodeKey)).toEqual(['root', 'a', 'b', 'c', 'other', 'e']);
    expect(validateStoryBibleStructureDraft(next)).toEqual([]);
    expect(snapshotOf(draft)).toEqual(snapshot);
  });

  it('reparent 到自身拒绝', () => {
    const errors = expectFail(reparentStoryBibleStructureNode(baseDraft(), 'root', 'root'));
    expect(codes(errors)).toEqual(['PARENT_IS_SELF']);
    expect(errors[0]?.field).toBe('parentKey');
  });

  it('reparent 到后代或既有环拒绝', () => {
    expect(codes(expectFail(reparentStoryBibleStructureNode(baseDraft(), 'root', 'a')))).toEqual([
      'PARENT_WOULD_CYCLE',
    ]);

    const cyclic: StoryBibleStructureDraft = [
      node({ nodeKey: 'x', parentKey: 'y' }),
      node({ nodeKey: 'y', parentKey: 'x' }),
      node({ nodeKey: 'z', ordinal: 1 }),
    ];
    expect(codes(expectFail(reparentStoryBibleStructureNode(cyclic, 'z', 'x')))).toEqual([
      'PARENT_WOULD_CYCLE',
    ]);
  });

  it('reparent 到不存在的新父拒绝，相同父为无操作', () => {
    expect(codes(expectFail(reparentStoryBibleStructureNode(baseDraft(), 'a', 'ghost')))).toEqual([
      'PARENT_KEY',
    ]);
    const draft = baseDraft();
    expect(expectOk(reparentStoryBibleStructureNode(draft, 'a', 'root'))).toBe(draft);
  });
});

describe('nodeType 与 metadata', () => {
  it('改 nodeType 只修改类型，其它字段不变', () => {
    const next = expectOk(changeStoryBibleStructureNodeType(baseDraft(), 'a', 'character'));
    expect(byKey(next, 'a')).toEqual({
      nodeType: 'character',
      nodeKey: 'a',
      parentKey: 'root',
      ordinal: 0,
      title: '标题-a',
      body: '正文-a',
      metadata: {},
    });
  });

  it('越界 nodeType 拒绝', () => {
    const errors = expectFail(changeStoryBibleStructureNodeType(baseDraft(), 'a', 'not-a-type'));
    expect(codes(errors)).toEqual(['NODE_TYPE']);
    expect(errors[0]?.field).toBe('nodeType');
  });

  it('metadata 非 object 拒绝', () => {
    const invalid: unknown[] = [[], 'x', null, 3];
    for (const metadata of invalid) {
      const errors = expectFail(updateStoryBibleStructureNodeMetadata(baseDraft(), 'a', metadata));
      expect(codes(errors)).toEqual(['METADATA']);
    }
  });

  it('metadata 规范 JSON 超过 4096 bytes 拒绝', () => {
    const errors = expectFail(
      updateStoryBibleStructureNodeMetadata(baseDraft(), 'a', {
        note: 'x'.repeat(STORY_BIBLE_STRUCTURE_LIMITS.metadataBytes),
      }),
    );
    expect(codes(errors)).toEqual(['METADATA_BYTES']);
  });

  it('metadata 递归拒绝敏感键族', () => {
    const sensitive: Record<string, unknown>[] = [
      { api_key: 'x' },
      { nested: { accessToken: 'x' } },
      { list: [{ providerName: 'x' }] },
      JSON.parse('{"__proto__":{"x":1}}') as Record<string, unknown>,
    ];
    for (const metadata of sensitive) {
      const errors = expectFail(updateStoryBibleStructureNodeMetadata(baseDraft(), 'a', metadata));
      expect(codes(errors)).toEqual(['METADATA_KEY']);
      expect(errors[0]?.field).toBe('metadata');
    }
  });

  it('metadata 更新成功且不修改原草稿', () => {
    const draft = baseDraft();
    const snapshot = snapshotOf(draft);
    const next = expectOk(
      updateStoryBibleStructureNodeMetadata(draft, 'a', { tag: 'new', count: 2 }),
    );
    expect(byKey(next, 'a').metadata).toEqual({ tag: 'new', count: 2 });
    expect(byKey(draft, 'a').metadata).toEqual({});
    expect(snapshotOf(draft)).toEqual(snapshot);
  });
});

describe('统一校验', () => {
  it('title / body / metadata 中的主动内容被拒绝', () => {
    const withTitle = validateStoryBibleStructureDraft([
      node({ nodeKey: 'x', title: '<script>alert(1)</script>' }),
    ]);
    expect(codes(withTitle)).toEqual(['ACTIVE_CONTENT']);
    expect(withTitle[0]?.field).toBe('title');

    const withBody = validateStoryBibleStructureDraft([
      node({ nodeKey: 'x', body: 'javascript:alert(1)' }),
    ]);
    expect(codes(withBody)).toEqual(['ACTIVE_CONTENT']);
    expect(withBody[0]?.field).toBe('body');

    const withMetadata = validateStoryBibleStructureDraft([
      node({ nodeKey: 'x', metadata: { note: '<a/href=javascript:alert(1)>' } }),
    ]);
    expect(codes(withMetadata)).toEqual(['ACTIVE_CONTENT']);
    expect(withMetadata[0]?.field).toBe('metadata');
  });

  it('报告重复 key、悬空 / 自指 parent、环、ordinal、文本与未知字段', () => {
    expect(
      codes(
        validateStoryBibleStructureDraft([
          node({ nodeKey: 'dup' }),
          node({ nodeKey: 'dup', ordinal: 1 }),
        ]),
      ),
    ).toEqual(['NODE_KEY_DUPLICATE']);

    expect(
      codes(validateStoryBibleStructureDraft([node({ nodeKey: 'x', parentKey: 'ghost' })])),
    ).toEqual(['PARENT_KEY']);

    expect(
      codes(validateStoryBibleStructureDraft([node({ nodeKey: 'x', parentKey: 'x' })])),
    ).toEqual(['PARENT_KEY']);

    expect(
      codes(
        validateStoryBibleStructureDraft([
          node({ nodeKey: 'x', parentKey: 'y' }),
          node({ nodeKey: 'y', parentKey: 'x' }),
        ]),
      ),
    ).toEqual(['PARENT_CYCLE', 'PARENT_CYCLE']);

    expect(codes(validateStoryBibleStructureDraft([node({ nodeKey: 'x', ordinal: 1.5 })]))).toEqual(
      ['ORDINAL'],
    );
    expect(codes(validateStoryBibleStructureDraft([node({ nodeKey: 'x', title: '   ' })]))).toEqual(
      ['TITLE'],
    );
    expect(codes(validateStoryBibleStructureDraft([node({ nodeKey: 'x', body: '' })]))).toEqual([
      'BODY',
    ]);

    const withUnknownField = [{ ...node({ nodeKey: 'x' }), nodeId: 'id-x' }];
    expect(codes(validateStoryBibleStructureDraft(withUnknownField))).toEqual(['NODE_SHAPE']);
  });

  it('节点数 1 / 1000 接受，0 / 1001 拒绝', () => {
    const make = (count: number): StoryBibleRevisionNodeInput[] =>
      Array.from({ length: count }, (_, index) => node({ nodeKey: `n${index}`, ordinal: index }));
    expect(validateStoryBibleStructureDraft(make(1))).toEqual([]);
    expect(validateStoryBibleStructureDraft(make(1000))).toEqual([]);
    expect(codes(validateStoryBibleStructureDraft([]))).toEqual(['DRAFT_NODE_COUNT']);
    expect(codes(validateStoryBibleStructureDraft(make(1001)))).toEqual(['DRAFT_NODE_COUNT']);
  });

  it('完整草稿可交给 buildStoryBibleRevisionRequest 且仍只有 7 字段', () => {
    const draft = baseDraft();
    expect(validateStoryBibleStructureDraft(draft)).toEqual([]);
    const request = buildStoryBibleRevisionRequest(4, draft);
    expect(request.expectedCurrentVersion).toBe(4);
    expect(request.nodes).toHaveLength(draft.length);
    for (const item of request.nodes) {
      expect(Object.keys(item).sort()).toEqual(
        ['body', 'metadata', 'nodeKey', 'nodeType', 'ordinal', 'parentKey', 'title'].sort(),
      );
    }
  });

  it('错误结果不回显 title / body / metadata 原文', () => {
    const serialized = JSON.stringify(
      validateStoryBibleStructureDraft([
        node({
          nodeKey: 'x',
          title: '<script>alert(1)</script>',
          body: '机密正文片段-abc',
          metadata: { password: 'hunter2-secret' },
        }),
      ]),
    );
    expect(serialized).not.toContain('<script>');
    expect(serialized).not.toContain('机密正文片段');
    expect(serialized).not.toContain('hunter2-secret');
    expect(serialized).toContain('ACTIVE_CONTENT');
    expect(serialized).toContain('METADATA_KEY');
  });
});

describe('dirty', () => {
  it('结构 / 类型 / parent / ordinal / metadata / 文本变化都判定 dirty', () => {
    const currentNodes = baseDraft().map(serverNode);
    const draft = buildStoryBibleStructureDraft(currentNodes);
    expect(isStoryBibleStructureDraftDirty(draft, currentNodes)).toBe(false);

    const changedOrdinal = draft.map((item) =>
      item.nodeKey === 'a' ? { ...item, ordinal: 3 } : item,
    );
    expect(isStoryBibleStructureDraftDirty(changedOrdinal, currentNodes)).toBe(true);

    const removed = draft.filter((item) => item.nodeKey !== 'c');
    expect(isStoryBibleStructureDraftDirty(removed, currentNodes)).toBe(true);

    expect(
      isStoryBibleStructureDraftDirty(
        expectOk(changeStoryBibleStructureNodeType(draft, 'a', 'character')),
        currentNodes,
      ),
    ).toBe(true);
    expect(
      isStoryBibleStructureDraftDirty(
        expectOk(reparentStoryBibleStructureNode(draft, 'c', 'other')),
        currentNodes,
      ),
    ).toBe(true);
    expect(
      isStoryBibleStructureDraftDirty(
        expectOk(updateStoryBibleStructureNodeMetadata(draft, 'a', { tag: 'x' })),
        currentNodes,
      ),
    ).toBe(true);

    const changedText = draft.map((item) =>
      item.nodeKey === 'a' ? { ...item, body: '新正文' } : item,
    );
    expect(isStoryBibleStructureDraftDirty(changedText, currentNodes)).toBe(true);
  });

  it('仅数组乱序但逻辑树相同时不 dirty', () => {
    const currentNodes = baseDraft().map(serverNode);
    const draft = buildStoryBibleStructureDraft(currentNodes);
    const reversedDraft = [...draft].reverse();
    const reversedCurrent = [...currentNodes].reverse();
    expect(isStoryBibleStructureDraftDirty(reversedDraft, currentNodes)).toBe(false);
    expect(isStoryBibleStructureDraftDirty(draft, reversedCurrent)).toBe(false);
    expect(isStoryBibleStructureDraftDirty(reversedDraft, reversedCurrent)).toBe(false);
  });
});
