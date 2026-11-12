import { describe, expect, it } from 'vitest';

import type { StoryBibleNode, StoryBibleRevisionNodeInput } from '../src/lib/api.js';
import {
  buildStoryBibleStructureDraft,
  isStoryBibleStructureDraftDirty,
  type StoryBibleStructureDraft,
} from '../src/lib/novel-story-bible-structure.js';
import {
  STORY_BIBLE_EMPTY_NEW_NODE_FORM,
  STORY_BIBLE_NODE_TYPE_OPTIONS,
  addStoryBibleStructureNodeWithMeta,
  applyStoryBibleNodeMetadataTextChange,
  applyStoryBibleNodeTypeChange,
  buildStoryBibleMetadataTexts,
  canDropStoryBibleNode,
  canMoveStoryBibleNodeInDirection,
  canSubmitStoryBibleStructureEditor,
  createStoryBibleNodeInput,
  deleteStoryBibleStructureNodeWithMeta,
  formatStoryBibleMetadataText,
  isStoryBibleNewNodeFormDirty,
  isStoryBibleStructureEditorDirty,
  moveStoryBibleNodeToSiblingIndex,
  moveStoryBibleNodeWithDirection,
  nextStoryBibleSiblingOrdinal,
  parseStoryBibleMetadataText,
  reparentStoryBibleNode,
  storyBibleStructureErrorMessage,
  validateStoryBibleMetadataTexts,
  type StoryBibleNewNodeFormValue,
  type StoryBibleStructureEditorResult,
} from '../src/lib/novel-story-bible-structure-editor.js';
import { STORY_BIBLE_NODE_TYPE_LABELS } from '../src/lib/novel-story-bible-view.js';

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

function baseDraft(): StoryBibleStructureDraft {
  return [
    node({ nodeKey: 'root', ordinal: 0 }),
    node({ nodeKey: 'child', parentKey: 'root', ordinal: 0, metadata: { tag: 'origin' } }),
  ];
}

function byKey(draft: StoryBibleStructureDraft, nodeKey: string): StoryBibleRevisionNodeInput {
  const found = draft.find((item) => item.nodeKey === nodeKey);
  if (found === undefined) {
    throw new Error(`缺少节点 ${nodeKey}`);
  }
  return found;
}

function expectOk(result: StoryBibleStructureEditorResult): StoryBibleStructureDraft {
  if (!result.ok) {
    throw new Error(`预期成功，实际失败：${result.errors.map((error) => error.code).join(',')}`);
  }
  return result.draft;
}

function expectFail(result: StoryBibleStructureEditorResult): readonly {
  readonly code: string;
  readonly nodeKey: string;
  readonly field?: string;
  readonly message: string;
}[] {
  if (result.ok) {
    throw new Error('预期失败，实际成功');
  }
  return result.errors;
}

function snapshotOf(draft: StoryBibleStructureDraft): unknown {
  return JSON.parse(JSON.stringify(draft)) as unknown;
}

describe('nodeType 选项', () => {
  it('16 类 value / label 一一对应且顺序稳定', () => {
    const expected: [string, string][] = [
      ['concept', '核心概念'],
      ['world_overview', '世界总览'],
      ['world_rule', '世界规则'],
      ['location', '地点'],
      ['faction', '势力'],
      ['world_history', '世界历史'],
      ['constraint', '约束条件'],
      ['character', '人物'],
      ['relationship', '关系'],
      ['plot', '情节'],
      ['master_act', '总幕'],
      ['volume', '卷'],
      ['chapter', '章'],
      ['scene', '场景'],
      ['foreshadowing', '伏笔'],
      ['question', '疑问'],
    ];
    expect(STORY_BIBLE_NODE_TYPE_OPTIONS.map((option) => [option.value, option.label])).toEqual(
      expected,
    );
    expect(new Set(STORY_BIBLE_NODE_TYPE_OPTIONS.map((option) => option.value)).size).toBe(16);
    for (const option of STORY_BIBLE_NODE_TYPE_OPTIONS) {
      expect(option.label).toBe(STORY_BIBLE_NODE_TYPE_LABELS[option.value]);
    }
  });
});

describe('metadata 文本格式化', () => {
  it('空 object、嵌套 object 与 array 值可格式化并 round-trip', () => {
    const cases: Record<string, unknown>[] = [
      {},
      { nested: { list: [1, true, null, '文本'] }, count: 2 },
      { tags: ['a', 'b'], flag: false },
    ];
    for (const metadata of cases) {
      const text = formatStoryBibleMetadataText(metadata);
      const parsed = parseStoryBibleMetadataText(text);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value).toEqual(metadata);
      }
    }
    expect(formatStoryBibleMetadataText({})).toBe('{}');
  });

  it('buildStoryBibleMetadataTexts 返回 Map，每个节点都能取到可解析文本', () => {
    const draft = baseDraft();
    const texts = buildStoryBibleMetadataTexts(draft);
    expect(texts).toBeInstanceOf(Map);
    expect([...texts.keys()].sort()).toEqual(['child', 'root']);
    for (const nodeKey of ['root', 'child']) {
      const text = texts.get(nodeKey);
      expect(typeof text).toBe('string');
      const parsed = parseStoryBibleMetadataText(text ?? '');
      expect(parsed.ok).toBe(true);
    }
  });
});

describe('metadata 文本解析', () => {
  it('空文本与纯空白显式拒绝，不静默当作 {}', () => {
    for (const text of ['', '   ', '\n\t']) {
      const parsed = parseStoryBibleMetadataText(text);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.code).toBe('METADATA_TEXT_EMPTY');
        expect(parsed.message).toBe('Metadata 不能为空，请填写 JSON 对象。');
      }
    }
  });

  it('JSON 语法错误拒绝', () => {
    for (const text of ['{bad', '{"a":1} trailing', '[', '"unterminated']) {
      const parsed = parseStoryBibleMetadataText(text);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.code).toBe('METADATA_TEXT_SYNTAX');
        expect(parsed.message).toBe('Metadata 不是合法 JSON。');
      }
    }
  });

  it('array / null / number / string / boolean 拒绝', () => {
    for (const text of ['[]', 'null', '3', '"文本"', 'true']) {
      const parsed = parseStoryBibleMetadataText(text);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.code).toBe('METADATA_TEXT_NOT_OBJECT');
        expect(parsed.message).toBe('Metadata 必须是 JSON 对象。');
      }
    }
  });

  it('单个 JSON object 解析成功且保留语义', () => {
    const parsed = parseStoryBibleMetadataText('{"tag":"x","nested":{"count":2}}');
    expect(parsed).toEqual({
      ok: true,
      value: { tag: 'x', nested: { count: 2 } },
    });
  });
});

describe('nodeType 草稿更新', () => {
  it('合法类型只更新目标节点，其它字段与输入草稿不变', () => {
    const draft = baseDraft();
    const snapshot = snapshotOf(draft);
    const next = expectOk(applyStoryBibleNodeTypeChange(draft, 'child', 'character'));
    expect(next).not.toBe(draft);
    expect(byKey(next, 'child')).toEqual({
      nodeType: 'character',
      nodeKey: 'child',
      parentKey: 'root',
      ordinal: 0,
      title: '标题-child',
      body: '正文-child',
      metadata: { tag: 'origin' },
    });
    expect(byKey(next, 'root')).toBe(draft[0]);
    expect(snapshotOf(draft)).toEqual(snapshot);
  });

  it('越界类型拒绝并返回原草稿引用', () => {
    const draft = baseDraft();
    const result = applyStoryBibleNodeTypeChange(draft, 'child', 'not-a-type');
    const errors = expectFail(result);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('NODE_TYPE');
    expect(errors[0]?.nodeKey).toBe('child');
    expect(errors[0]?.field).toBe('nodeType');
    expect(errors[0]?.message).toBe('节点类型无效。');
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.draft).toBe(draft);
  });
});

describe('metadata 草稿更新', () => {
  it('合法文本更新目标节点且不修改输入草稿', () => {
    const draft = baseDraft();
    const snapshot = snapshotOf(draft);
    const next = expectOk(
      applyStoryBibleNodeMetadataTextChange(draft, 'child', '{"tag":"new","list":[1,2]}'),
    );
    expect(next).not.toBe(draft);
    expect(byKey(next, 'child').metadata).toEqual({ tag: 'new', list: [1, 2] });
    expect(byKey(draft, 'child').metadata).toEqual({ tag: 'origin' });
    expect(snapshotOf(draft)).toEqual(snapshot);
  });

  it('空文本与语法错误保留原草稿引用并返回 metadataText 错误', () => {
    for (const [text, code, message] of [
      ['', 'METADATA_TEXT_EMPTY', 'Metadata 不能为空，请填写 JSON 对象。'],
      ['{oops', 'METADATA_TEXT_SYNTAX', 'Metadata 不是合法 JSON。'],
      ['[]', 'METADATA_TEXT_NOT_OBJECT', 'Metadata 必须是 JSON 对象。'],
    ] as const) {
      const draft = baseDraft();
      const result = applyStoryBibleNodeMetadataTextChange(draft, 'child', text);
      const errors = expectFail(result);
      expect(errors[0]?.code).toBe(code);
      expect(errors[0]?.nodeKey).toBe('child');
      expect(errors[0]?.field).toBe('metadataText');
      expect(errors[0]?.message).toBe(message);
      if (result.ok) {
        throw new Error('预期失败');
      }
      expect(result.draft).toBe(draft);
    }
  });

  it('超过 4096 bytes 的 metadata 由 G 拒绝', () => {
    const draft = baseDraft();
    const text = JSON.stringify({ note: 'x'.repeat(4_096) });
    const result = applyStoryBibleNodeMetadataTextChange(draft, 'child', text);
    const errors = expectFail(result);
    expect(errors[0]?.code).toBe('METADATA_BYTES');
    expect(errors[0]?.field).toBe('metadata');
    expect(errors[0]?.message).toBe('Metadata 超过 4096 bytes。');
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.draft).toBe(draft);
  });

  it('敏感键与主动内容由 G 拒绝', () => {
    const sensitive = applyStoryBibleNodeMetadataTextChange(
      baseDraft(),
      'child',
      '{"api_key":"x"}',
    );
    expect(expectFail(sensitive)[0]?.code).toBe('METADATA_KEY');

    const active = applyStoryBibleNodeMetadataTextChange(
      baseDraft(),
      'child',
      '{"note":"<script>alert(1)</script>"}',
    );
    expect(expectFail(active)[0]?.code).toBe('ACTIVE_CONTENT');
  });
});

describe('保存前 metadata 文本复检', () => {
  it('全部合法时为空，空文本 / 敏感键阻止提交', () => {
    const nodes = baseDraft().map(serverNode);
    const draft = buildStoryBibleStructureDraft(nodes);
    const texts = buildStoryBibleMetadataTexts(draft);
    expect(validateStoryBibleMetadataTexts(draft, texts)).toEqual([]);

    const emptyTexts = new Map(texts);
    emptyTexts.set('child', '   ');
    const empty = validateStoryBibleMetadataTexts(draft, emptyTexts);
    expect(empty.map((error) => error.code)).toEqual(['METADATA_TEXT_EMPTY']);
    expect(empty[0]?.nodeKey).toBe('child');

    const sensitiveTexts = new Map(texts);
    sensitiveTexts.set('child', '{"password":"hunter2"}');
    const sensitive = validateStoryBibleMetadataTexts(draft, sensitiveTexts);
    expect(sensitive.map((error) => error.code)).toEqual(['METADATA_KEY']);
  });
});

describe('metadata 文本 Map 原型安全', () => {
  it('__proto__ / constructor / toString / hasOwnProperty 均可 build、更新与复检', () => {
    const keys = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'];
    const draft = keys.map((nodeKey, index) => node({ nodeKey, ordinal: index }));
    const texts = buildStoryBibleMetadataTexts(draft);
    expect(texts).toBeInstanceOf(Map);
    for (const nodeKey of keys) {
      expect(typeof texts.get(nodeKey)).toBe('string');
    }

    const updated = expectOk(
      applyStoryBibleNodeMetadataTextChange(draft, '__proto__', '{"safe":"value"}'),
    );
    expect(byKey(updated, '__proto__').metadata).toEqual({ safe: 'value' });

    const updatedTexts = buildStoryBibleMetadataTexts(updated);
    expect([...updatedTexts.keys()]).toEqual(keys);
    expect(updatedTexts.get('__proto__')).toBe(formatStoryBibleMetadataText({ safe: 'value' }));
    expect(validateStoryBibleMetadataTexts(updated, updatedTexts)).toEqual([]);

    const edited = new Map(updatedTexts);
    edited.set('constructor', '{"x":1}');
    expect(validateStoryBibleMetadataTexts(updated, edited)).toEqual([]);
  });
});

describe('merged dirty', () => {
  it('合法 metadata 改成空文本：结构不 dirty，editor merged dirty 为 true', () => {
    const currentNodes = baseDraft().map(serverNode);
    const draft = buildStoryBibleStructureDraft(currentNodes);
    const texts = new Map(buildStoryBibleMetadataTexts(draft));
    texts.set('child', '');
    const metadataErrors = validateStoryBibleMetadataTexts(draft, texts);
    const structureDirty = isStoryBibleStructureDraftDirty(draft, currentNodes);
    expect(structureDirty).toBe(false);
    expect(isStoryBibleStructureEditorDirty(structureDirty, metadataErrors)).toBe(true);
    expect(isStoryBibleStructureEditorDirty(true, [])).toBe(true);
  });

  it('语法错误与 G 拒绝的 metadata 同样 merged dirty', () => {
    const currentNodes = baseDraft().map(serverNode);
    const draft = buildStoryBibleStructureDraft(currentNodes);
    const texts = new Map(buildStoryBibleMetadataTexts(draft));
    texts.set('child', '{bad');
    const syntaxErrors = validateStoryBibleMetadataTexts(draft, texts);
    expect(syntaxErrors.map((error) => error.code)).toEqual(['METADATA_TEXT_SYNTAX']);
    expect(
      isStoryBibleStructureEditorDirty(
        isStoryBibleStructureDraftDirty(draft, currentNodes),
        syntaxErrors,
      ),
    ).toBe(true);

    const rejectedTexts = new Map(buildStoryBibleMetadataTexts(draft));
    rejectedTexts.set('child', '{"token":"x"}');
    const rejectedErrors = validateStoryBibleMetadataTexts(draft, rejectedTexts);
    expect(rejectedErrors.map((error) => error.code)).toEqual(['METADATA_KEY']);
    expect(isStoryBibleStructureEditorDirty(false, rejectedErrors)).toBe(true);
  });

  it('仅 JSON 空白变化且对象相同、无错误时 merged dirty 仍为 false', () => {
    const currentNodes = baseDraft().map(serverNode);
    const draft = buildStoryBibleStructureDraft(currentNodes);
    const texts = new Map(buildStoryBibleMetadataTexts(draft));
    texts.set('child', `\n${JSON.stringify({ tag: 'origin' }, null, 4)}\n`);
    const metadataErrors = validateStoryBibleMetadataTexts(draft, texts);
    expect(metadataErrors).toEqual([]);
    expect(
      isStoryBibleStructureEditorDirty(
        isStoryBibleStructureDraftDirty(draft, currentNodes),
        metadataErrors,
      ),
    ).toBe(false);
  });
});

describe('metadata 文本缺项', () => {
  it('map 缺少 draft 节点时返回 METADATA_TEXT_MISSING，不静默跳过', () => {
    const draft = baseDraft();
    const texts = new Map(buildStoryBibleMetadataTexts(draft));
    texts.delete('child');
    const errors = validateStoryBibleMetadataTexts(draft, texts);
    expect(errors).toEqual([
      {
        code: 'METADATA_TEXT_MISSING',
        nodeKey: 'child',
        field: 'metadataText',
        message: '缺少 Metadata 文本，请重新进入编辑。',
      },
    ]);

    const allMissing = validateStoryBibleMetadataTexts(draft, new Map());
    expect(allMissing.map((error) => error.code)).toEqual([
      'METADATA_TEXT_MISSING',
      'METADATA_TEXT_MISSING',
    ]);
    expect(allMissing.map((error) => error.nodeKey)).toEqual(['root', 'child']);
  });
});

describe('dirty', () => {
  it('nodeType 与 metadata 改变都判定 dirty', () => {
    const currentNodes = baseDraft().map(serverNode);
    const draft = buildStoryBibleStructureDraft(currentNodes);
    expect(isStoryBibleStructureDraftDirty(draft, currentNodes)).toBe(false);

    const typeChanged = expectOk(applyStoryBibleNodeTypeChange(draft, 'child', 'character'));
    expect(isStoryBibleStructureDraftDirty(typeChanged, currentNodes)).toBe(true);

    const metadataChanged = expectOk(
      applyStoryBibleNodeMetadataTextChange(draft, 'child', '{"tag":"new"}'),
    );
    expect(isStoryBibleStructureDraftDirty(metadataChanged, currentNodes)).toBe(true);
  });

  it('仅 JSON 文本空白变化但对象相同不 dirty', () => {
    const currentNodes = baseDraft().map(serverNode);
    const draft = buildStoryBibleStructureDraft(currentNodes);
    const reformatted = `\n${JSON.stringify({ tag: 'origin' }, null, 4)}\n`;
    const next = expectOk(applyStoryBibleNodeMetadataTextChange(draft, 'child', reformatted));
    expect(byKey(next, 'child').metadata).toEqual({ tag: 'origin' });
    expect(isStoryBibleStructureDraftDirty(next, currentNodes)).toBe(false);
  });
});

describe('错误文案', () => {
  it('错误映射固定且不回显 title / body / metadata 原文', () => {
    const draft = [
      node({
        nodeKey: 'secret-node',
        title: '机密标题-abc',
        body: '机密正文-def',
        metadata: { ok: true },
      }),
    ];
    const result = applyStoryBibleNodeMetadataTextChange(
      draft,
      'secret-node',
      '{"token":"hunter2-secret"}',
    );
    const errors = expectFail(result);
    expect(errors[0]?.message).toBe(storyBibleStructureErrorMessage('METADATA_KEY'));
    expect(errors[0]?.message).toBe('Metadata 包含不允许的字段。');
    const serialized = JSON.stringify(errors);
    expect(serialized).not.toContain('hunter2-secret');
    expect(serialized).not.toContain('机密标题-abc');
    expect(serialized).not.toContain('机密正文-def');
  });

  it('同一错误码不因不同原文改变文案', () => {
    const first = expectFail(
      applyStoryBibleNodeMetadataTextChange(baseDraft(), 'child', '{"password":"alpha"}'),
    );
    const second = expectFail(
      applyStoryBibleNodeMetadataTextChange(baseDraft(), 'child', '{"token":"beta"}'),
    );
    expect(first[0]?.message).toBe(second[0]?.message);
    expect(first[0]?.message).not.toContain('alpha');
    expect(second[0]?.message).not.toContain('beta');
  });
});

describe('保存按钮准入', () => {
  it('clean draft 不可提交', () => {
    expect(canSubmitStoryBibleStructureEditor(false, false, [])).toBe(false);
  });

  it('dirty、无 metadata 错误、未锁时可提交', () => {
    expect(canSubmitStoryBibleStructureEditor(true, false, [])).toBe(true);
  });

  it('dirty 但存在空文本 / 语法错误 / G 拒绝时不可提交', () => {
    const draft = baseDraft();
    const texts = new Map(buildStoryBibleMetadataTexts(draft));
    for (const text of ['', '{bad', '{"token":"x"}']) {
      const nodeTexts = new Map(texts);
      nodeTexts.set('child', text);
      const errors = validateStoryBibleMetadataTexts(draft, nodeTexts);
      expect(errors.length).toBeGreaterThan(0);
      expect(canSubmitStoryBibleStructureEditor(true, false, errors)).toBe(false);
    }
  });

  it('editLocked 时即使 dirty 且无错误也不可提交', () => {
    expect(canSubmitStoryBibleStructureEditor(true, true, [])).toBe(false);
    expect(canSubmitStoryBibleStructureEditor(false, true, [])).toBe(false);
  });
});

describe('同级 ordinal 计算', () => {
  it('根组取最大 ordinal + 1，不依赖数组顺序', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 7 }),
      node({ nodeKey: 'a', ordinal: 2 }),
      node({ nodeKey: 'b', parentKey: 'root', ordinal: 5 }),
    ];
    expect(nextStoryBibleSiblingOrdinal(draft, null)).toEqual({ ok: true, ordinal: 8 });
  });

  it('子组取最大 ordinal + 1，不影响其它组', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'c1', parentKey: 'root', ordinal: 3 }),
      node({ nodeKey: 'c2', parentKey: 'root', ordinal: 1 }),
    ];
    expect(nextStoryBibleSiblingOrdinal(draft, 'root')).toEqual({ ok: true, ordinal: 4 });
    expect(nextStoryBibleSiblingOrdinal(draft, null)).toEqual({ ok: true, ordinal: 1 });
    expect(draft.map((item) => item.ordinal)).toEqual([0, 3, 1]);
  });

  it('空组追加 0', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 3 }),
      node({ nodeKey: 'child', parentKey: 'root', ordinal: 0 }),
    ];
    expect(nextStoryBibleSiblingOrdinal(draft, 'child')).toEqual({ ok: true, ordinal: 0 });
  });

  it('ordinal 上限拒绝并返回固定错误', () => {
    const draft = [node({ nodeKey: 'max', ordinal: 1_000_000 })];
    const result = nextStoryBibleSiblingOrdinal(draft, null);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.errors).toEqual([
      {
        code: 'ORDINAL_EXHAUSTED',
        nodeKey: '',
        field: 'ordinal',
        message: '该父节点下的排序值已达上限，无法新增。',
      },
    ]);
  });
});

function newNodeForm(
  overrides: Partial<StoryBibleNewNodeFormValue> = {},
): StoryBibleNewNodeFormValue {
  return {
    nodeType: 'concept',
    nodeKey: 'new-node',
    parentKey: null,
    title: '新标题',
    body: '新正文',
    ...overrides,
  };
}

describe('新增节点', () => {
  it('新节点默认 metadata {}，父 / 类型 / 标题 / body 原样', () => {
    const input = createStoryBibleNodeInput(
      newNodeForm({ nodeType: 'character', parentKey: 'root', title: '标题-x', body: '正文-y' }),
      3,
    );
    expect(input).toEqual({
      nodeType: 'character',
      nodeKey: 'new-node',
      parentKey: 'root',
      ordinal: 3,
      title: '标题-x',
      body: '正文-y',
      metadata: {},
    });
    expect(input.metadata).toEqual({});
  });

  it('新增成功 dirty，且 metadata Map 同步有 key', () => {
    const currentNodes = baseDraft().map(serverNode);
    const draft = buildStoryBibleStructureDraft(currentNodes);
    const texts = buildStoryBibleMetadataTexts(draft);
    const input = createStoryBibleNodeInput(newNodeForm({ parentKey: 'root' }), 1);
    const result = addStoryBibleStructureNodeWithMeta(draft, texts, input);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(result.draft).toHaveLength(3);
    expect(byKey(result.draft, 'new-node')).toEqual(input);
    expect(result.metadataTexts).not.toBe(texts);
    expect(result.metadataTexts.get('new-node')).toBe('{}');
    expect(validateStoryBibleMetadataTexts(result.draft, result.metadataTexts)).toEqual([]);
    expect(isStoryBibleStructureDraftDirty(result.draft, currentNodes)).toBe(true);
  });

  it('重复 key 由 G 拒绝，草稿与 Map 不变', () => {
    const draft = baseDraft();
    const texts = buildStoryBibleMetadataTexts(draft);
    const result = addStoryBibleStructureNodeWithMeta(
      draft,
      texts,
      createStoryBibleNodeInput(newNodeForm({ nodeKey: 'child' }), 2),
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.errors[0]?.code).toBe('NODE_KEY_DUPLICATE');
    expect(result.draft).toBe(draft);
    expect(result.metadataTexts).toBe(texts);
  });

  it('悬空 parent 由 G 拒绝，草稿与 Map 不变', () => {
    const draft = baseDraft();
    const texts = buildStoryBibleMetadataTexts(draft);
    const result = addStoryBibleStructureNodeWithMeta(
      draft,
      texts,
      createStoryBibleNodeInput(newNodeForm({ parentKey: 'ghost' }), 1),
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.errors[0]?.code).toBe('PARENT_KEY');
    expect(result.draft).toBe(draft);
    expect(result.metadataTexts).toBe(texts);
  });

  it('空白标题与非法类型由 G 拒绝，草稿与 Map 不变', () => {
    const draft = baseDraft();
    const texts = buildStoryBibleMetadataTexts(draft);
    for (const [form, code] of [
      [newNodeForm({ title: '   ' }), 'TITLE'],
      [newNodeForm({ nodeKey: 'bad-type', nodeType: 'not-a-type' }), 'NODE_TYPE'],
    ] as const) {
      const result = addStoryBibleStructureNodeWithMeta(
        draft,
        texts,
        createStoryBibleNodeInput(form, 1),
      );
      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('预期失败');
      }
      expect(result.errors[0]?.code).toBe(code);
      expect(result.draft).toBe(draft);
      expect(result.metadataTexts).toBe(texts);
    }
  });
});

describe('删除节点', () => {
  it('有子节点拒绝，Map 与草稿不变', () => {
    const draft = baseDraft();
    const texts = buildStoryBibleMetadataTexts(draft);
    const result = deleteStoryBibleStructureNodeWithMeta(draft, texts, 'root');
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.errors[0]?.code).toBe('NODE_HAS_CHILDREN');
    expect(result.errors[0]?.message).toBe('请先处理子节点后再删除。');
    expect(result.draft).toBe(draft);
    expect(result.metadataTexts).toBe(texts);
  });

  it('删除唯一节点拒绝', () => {
    const draft = [node({ nodeKey: 'only' })];
    const texts = buildStoryBibleMetadataTexts(draft);
    const result = deleteStoryBibleStructureNodeWithMeta(draft, texts, 'only');
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.errors).toEqual([
      { code: 'DRAFT_LAST_NODE', nodeKey: 'only', message: '至少保留一个节点，无法删除。' },
    ]);
    expect(result.draft).toBe(draft);
    expect(result.metadataTexts).toBe(texts);
  });

  it('删除叶节点后 key 与 Map 同步移除，草稿仍可校验且 dirty', () => {
    const currentNodes = baseDraft().map(serverNode);
    const draft = buildStoryBibleStructureDraft(currentNodes);
    const texts = buildStoryBibleMetadataTexts(draft);
    const result = deleteStoryBibleStructureNodeWithMeta(draft, texts, 'child');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(result.draft.map((item) => item.nodeKey)).toEqual(['root']);
    expect(result.metadataTexts.has('child')).toBe(false);
    expect(result.metadataTexts.get('root')).toBe(texts.get('root'));
    expect(validateStoryBibleMetadataTexts(result.draft, result.metadataTexts)).toEqual([]);
    expect(isStoryBibleStructureDraftDirty(result.draft, currentNodes)).toBe(true);
    expect(byKey(result.draft, 'root').ordinal).toBe(0);
  });
});

describe('原型同名 nodeKey 的新增 / 删除同步', () => {
  it('__proto__ / constructor / toString 可新增、删除并保持 Map 同步', () => {
    const draft = [
      node({ nodeKey: '__proto__', ordinal: 0 }),
      node({ nodeKey: 'constructor', parentKey: '__proto__', ordinal: 0 }),
    ];
    const texts = buildStoryBibleMetadataTexts(draft);
    const added = addStoryBibleStructureNodeWithMeta(
      draft,
      texts,
      createStoryBibleNodeInput(newNodeForm({ nodeKey: 'toString', parentKey: '__proto__' }), 1),
    );
    expect(added.ok).toBe(true);
    if (!added.ok) {
      throw new Error('预期成功');
    }
    expect(added.metadataTexts.get('toString')).toBe('{}');
    expect(added.draft.map((item) => item.nodeKey)).toEqual([
      '__proto__',
      'constructor',
      'toString',
    ]);
    expect(validateStoryBibleMetadataTexts(added.draft, added.metadataTexts)).toEqual([]);

    const removed = deleteStoryBibleStructureNodeWithMeta(
      added.draft,
      added.metadataTexts,
      'constructor',
    );
    expect(removed.ok).toBe(true);
    if (!removed.ok) {
      throw new Error('预期成功');
    }
    expect(removed.metadataTexts.has('constructor')).toBe(false);
    expect(removed.metadataTexts.has('__proto__')).toBe(true);
    expect(validateStoryBibleMetadataTexts(removed.draft, removed.metadataTexts)).toEqual([]);
  });
});

describe('增删错误文案', () => {
  it('错误固定且不回显标题 / 正文 / metadata 原文', () => {
    const secret = '机密原文-abc';
    const draft = [
      node({
        nodeKey: 'secret-node',
        title: secret,
        body: secret,
        metadata: { note: secret },
      }),
    ];
    const texts = buildStoryBibleMetadataTexts(draft);
    const deleted = deleteStoryBibleStructureNodeWithMeta(draft, texts, 'secret-node');
    expect(deleted.ok).toBe(false);
    if (deleted.ok) {
      throw new Error('预期失败');
    }

    const added = addStoryBibleStructureNodeWithMeta(
      draft,
      texts,
      createStoryBibleNodeInput(
        newNodeForm({ nodeKey: 'secret-node', title: secret, body: secret }),
        1,
      ),
    );
    expect(added.ok).toBe(false);
    if (added.ok) {
      throw new Error('预期失败');
    }

    const serialized = JSON.stringify([...deleted.errors, ...added.errors]);
    expect(serialized).not.toContain(secret);
    expect(deleted.errors[0]?.message).toBe('至少保留一个节点，无法删除。');
    expect(added.errors[0]?.message).toBe('节点 Key 重复。');
  });
});

describe('新增表单 dirty', () => {
  it('baseline 表单不 dirty', () => {
    expect(isStoryBibleNewNodeFormDirty(STORY_BIBLE_EMPTY_NEW_NODE_FORM)).toBe(false);
    expect(isStoryBibleNewNodeFormDirty({ ...STORY_BIBLE_EMPTY_NEW_NODE_FORM })).toBe(false);
  });

  it('五个字段逐项变化都 dirty', () => {
    const changes: readonly Partial<StoryBibleNewNodeFormValue>[] = [
      { nodeType: 'character' },
      { nodeKey: 'node-1' },
      { parentKey: 'root' },
      { title: '标题' },
      { body: '正文' },
    ];
    for (const change of changes) {
      expect(isStoryBibleNewNodeFormDirty({ ...STORY_BIBLE_EMPTY_NEW_NODE_FORM, ...change })).toBe(
        true,
      );
    }
  });

  it('改值后恢复 baseline 不 dirty', () => {
    const dirtyForm = { ...STORY_BIBLE_EMPTY_NEW_NODE_FORM, title: '临时标题' };
    expect(isStoryBibleNewNodeFormDirty(dirtyForm)).toBe(true);
    expect(isStoryBibleNewNodeFormDirty({ ...dirtyForm, title: '' })).toBe(false);
  });

  it('纯空白输入仍 dirty', () => {
    const changes: readonly Partial<StoryBibleNewNodeFormValue>[] = [
      { nodeKey: '   ' },
      { title: '\n\t' },
      { body: '  ' },
    ];
    for (const change of changes) {
      expect(isStoryBibleNewNodeFormDirty({ ...STORY_BIBLE_EMPTY_NEW_NODE_FORM, ...change })).toBe(
        true,
      );
    }
  });

  it('表单 dirty 但草稿 clean：leaveDirty=true，submit gate 仍 false', () => {
    const draftDirty = false;
    const formDirty = isStoryBibleNewNodeFormDirty({
      ...STORY_BIBLE_EMPTY_NEW_NODE_FORM,
      nodeKey: 'draft-only',
    });
    expect(draftDirty || formDirty).toBe(true);
    expect(canSubmitStoryBibleStructureEditor(draftDirty, false, [])).toBe(false);
  });

  it('草稿 dirty 时 leaveDirty=true', () => {
    const draftDirty = true;
    const formDirty = isStoryBibleNewNodeFormDirty(STORY_BIBLE_EMPTY_NEW_NODE_FORM);
    expect(draftDirty || formDirty).toBe(true);
  });

  it('两者都 clean 时 leaveDirty=false', () => {
    const draftDirty = false;
    const formDirty = isStoryBibleNewNodeFormDirty(STORY_BIBLE_EMPTY_NEW_NODE_FORM);
    expect(draftDirty || formDirty).toBe(false);
  });
});

describe('同级前移 / 后移', () => {
  it('中间节点上移只交换兄弟 ordinal', () => {
    const draft = [
      node({ nodeKey: 'a', ordinal: 0 }),
      node({ nodeKey: 'b', ordinal: 1 }),
      node({ nodeKey: 'c', ordinal: 2 }),
    ];
    const result = moveStoryBibleNodeWithDirection(draft, 'b', 'up');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(result.draft).not.toBe(draft);
    expect(result.draft.map((item) => item.nodeKey)).toEqual(['a', 'b', 'c']);
    expect(result.draft.map((item) => item.ordinal)).toEqual([1, 0, 2]);
    expect(canMoveStoryBibleNodeInDirection(draft, 'b', 'up')).toBe(true);
  });

  it('中间节点下移只交换兄弟 ordinal', () => {
    const draft = [
      node({ nodeKey: 'a', ordinal: 0 }),
      node({ nodeKey: 'b', ordinal: 1 }),
      node({ nodeKey: 'c', ordinal: 2 }),
    ];
    const result = moveStoryBibleNodeWithDirection(draft, 'b', 'down');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(result.draft.map((item) => item.ordinal)).toEqual([0, 2, 1]);
    expect(canMoveStoryBibleNodeInDirection(draft, 'b', 'down')).toBe(true);
  });

  it('首节点上移无操作且按钮禁用', () => {
    const draft = [node({ nodeKey: 'a', ordinal: 0 }), node({ nodeKey: 'b', ordinal: 1 })];
    const result = moveStoryBibleNodeWithDirection(draft, 'a', 'up');
    expect(result).toEqual({ ok: true, draft });
    expect(canMoveStoryBibleNodeInDirection(draft, 'a', 'up')).toBe(false);
  });

  it('末节点下移无操作且按钮禁用', () => {
    const draft = [node({ nodeKey: 'a', ordinal: 0 }), node({ nodeKey: 'b', ordinal: 1 })];
    const result = moveStoryBibleNodeWithDirection(draft, 'b', 'down');
    expect(result).toEqual({ ok: true, draft });
    expect(canMoveStoryBibleNodeInDirection(draft, 'b', 'down')).toBe(false);
  });

  it('不同 parent 组互不影响，边界不跨组', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'first', ordinal: 1 }),
      node({ nodeKey: 'childA', parentKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'childB', parentKey: 'root', ordinal: 1 }),
    ];
    // childA 是子组首节点，即使数组前一项属于根组也不能上移
    expect(canMoveStoryBibleNodeInDirection(draft, 'childA', 'up')).toBe(false);
    const result = moveStoryBibleNodeWithDirection(draft, 'childA', 'down');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(result.draft.map((item) => item.parentKey)).toEqual([null, null, 'root', 'root']);
    expect(result.draft.map((item) => item.ordinal)).toEqual([0, 1, 1, 0]);
    expect(canMoveStoryBibleNodeInDirection(result.draft, 'childB', 'up')).toBe(false);
    expect(canMoveStoryBibleNodeInDirection(result.draft, 'first', 'down')).toBe(false);
  });

  it('移动成功立即使草稿 dirty', () => {
    const currentNodes = [
      serverNode(node({ nodeKey: 'a', ordinal: 0 })),
      serverNode(node({ nodeKey: 'b', ordinal: 1 })),
    ];
    const draft = buildStoryBibleStructureDraft(currentNodes);
    expect(isStoryBibleStructureDraftDirty(draft, currentNodes)).toBe(false);
    const result = moveStoryBibleNodeWithDirection(draft, 'a', 'down');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(isStoryBibleStructureDraftDirty(result.draft, currentNodes)).toBe(true);
  });

  it('nodeKey 不存在返回固定错误与原草稿', () => {
    const draft = [node({ nodeKey: 'a', ordinal: 0 })];
    const result = moveStoryBibleNodeWithDirection(draft, 'ghost', 'up');
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.draft).toBe(draft);
    expect(result.errors).toEqual([
      { code: 'NODE_NOT_FOUND', nodeKey: 'ghost', message: '节点不存在。' },
    ]);
    expect(canMoveStoryBibleNodeInDirection(draft, 'ghost', 'up')).toBe(false);
  });

  it('移动不改变 metadata Map、parentKey 与其它字段', () => {
    const draft = [
      node({
        nodeKey: 'root',
        ordinal: 0,
        title: '根',
        body: '根正文',
        metadata: { level: 1 },
      }),
      node({
        nodeKey: 'c1',
        parentKey: 'root',
        ordinal: 0,
        title: '一',
        body: '正文一',
        metadata: { tag: 'origin' },
      }),
      node({ nodeKey: 'c2', parentKey: 'root', ordinal: 1, title: '二', body: '正文二' }),
    ];
    const texts = buildStoryBibleMetadataTexts(draft);
    const result = moveStoryBibleNodeWithDirection(draft, 'c2', 'up');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    for (const key of ['root', 'c1', 'c2']) {
      const before = byKey(draft, key);
      const after = byKey(result.draft, key);
      expect(after.title).toBe(before.title);
      expect(after.body).toBe(before.body);
      expect(after.nodeType).toBe(before.nodeType);
      expect(after.parentKey).toBe(before.parentKey);
      expect(after.metadata).toEqual(before.metadata);
    }
    expect(texts).toEqual(buildStoryBibleMetadataTexts(result.draft));
    expect(validateStoryBibleMetadataTexts(result.draft, texts)).toEqual([]);
  });

  it('原型同名 nodeKey 的移动安全', () => {
    const draft = [
      node({ nodeKey: '__proto__', ordinal: 0 }),
      node({ nodeKey: 'constructor', ordinal: 1 }),
      node({ nodeKey: 'toString', ordinal: 2 }),
    ];
    const result = moveStoryBibleNodeWithDirection(draft, 'constructor', 'up');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(result.draft.map((item) => item.nodeKey)).toEqual([
      '__proto__',
      'constructor',
      'toString',
    ]);
    expect(byKey(result.draft, 'constructor').ordinal).toBe(0);
    expect(byKey(result.draft, '__proto__').ordinal).toBe(1);
    expect(canMoveStoryBibleNodeInDirection(result.draft, 'constructor', 'up')).toBe(false);
  });
});

describe('改父', () => {
  it('改到新父成功并追加到新组末尾', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'a', ordinal: 1 }),
      node({ nodeKey: 'b', ordinal: 2 }),
    ];
    const result = reparentStoryBibleNode(draft, 'b', 'a');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(result.draft).not.toBe(draft);
    expect(result.draft.map((item) => item.nodeKey)).toEqual(['root', 'a', 'b']);
    expect(byKey(result.draft, 'b').parentKey).toBe('a');
    expect(byKey(result.draft, 'b').ordinal).toBe(0);
    expect(byKey(result.draft, 'root').ordinal).toBe(0);
    expect(byKey(result.draft, 'a').ordinal).toBe(1);
  });

  it('改到根成功并追加到根组末尾', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'c1', parentKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'c2', parentKey: 'root', ordinal: 1 }),
    ];
    const result = reparentStoryBibleNode(draft, 'c2', null);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(byKey(result.draft, 'c2').parentKey).toBeNull();
    expect(byKey(result.draft, 'c2').ordinal).toBe(1);
    expect(byKey(result.draft, 'root').ordinal).toBe(0);
    expect(byKey(result.draft, 'c1').ordinal).toBe(0);
  });

  it('同父无操作返回原引用', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'child', parentKey: 'root', ordinal: 0 }),
    ];
    expect(reparentStoryBibleNode(draft, 'root', null)).toEqual({ ok: true, draft });
    expect(reparentStoryBibleNode(draft, 'child', 'root')).toEqual({ ok: true, draft });
  });

  it('自身作父拒绝', () => {
    const draft = [node({ nodeKey: 'root', ordinal: 0 })];
    const result = reparentStoryBibleNode(draft, 'root', 'root');
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.draft).toBe(draft);
    expect(result.errors[0]?.code).toBe('PARENT_IS_SELF');
    expect(result.errors[0]?.message).toBe('节点不能以自身为父节点。');
  });

  it('后代作父拒绝', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'a', parentKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'b', parentKey: 'a', ordinal: 0 }),
    ];
    const result = reparentStoryBibleNode(draft, 'root', 'b');
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.draft).toBe(draft);
    expect(result.errors[0]?.code).toBe('PARENT_WOULD_CYCLE');
    expect(result.errors[0]?.message).toBe('该父节点会形成循环。');
  });

  it('既有环拒绝且原草稿不变', () => {
    const draft = [
      node({ nodeKey: 'a', parentKey: 'b', ordinal: 0 }),
      node({ nodeKey: 'b', parentKey: 'a', ordinal: 0 }),
      node({ nodeKey: 'c', ordinal: 0 }),
    ];
    const result = reparentStoryBibleNode(draft, 'c', 'a');
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.draft).toBe(draft);
    expect(result.errors[0]?.code).toBe('PARENT_WOULD_CYCLE');
  });

  it('不存在父拒绝', () => {
    const draft = [node({ nodeKey: 'root', ordinal: 0 })];
    const result = reparentStoryBibleNode(draft, 'root', 'ghost');
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(result.draft).toBe(draft);
    expect(result.errors[0]?.code).toBe('PARENT_KEY');
    expect(result.errors[0]?.message).toBe('父节点无效。');
  });

  it('原组 / 新组 ordinal 正确且其它组不变', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'a', ordinal: 1 }),
      node({ nodeKey: 'b', ordinal: 2 }),
      node({ nodeKey: 'c', parentKey: 'a', ordinal: 0 }),
      node({ nodeKey: 'd', parentKey: 'a', ordinal: 1 }),
      node({ nodeKey: 'e', parentKey: 'c', ordinal: 0 }),
    ];
    const result = reparentStoryBibleNode(draft, 'b', 'a');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(result.draft.map((item) => item.nodeKey)).toEqual(['root', 'a', 'b', 'c', 'd', 'e']);
    expect(result.draft.map((item) => item.ordinal)).toEqual([0, 1, 2, 0, 1, 0]);
    expect(byKey(result.draft, 'b').ordinal).toBe(2);
    expect(byKey(result.draft, 'e').ordinal).toBe(0);
  });

  it('改父不改变 metadata Map 与其它字段', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 0, title: '根', body: '根正文', metadata: { level: 1 } }),
      node({ nodeKey: 'c1', parentKey: 'root', ordinal: 0, title: '一', body: '正文一' }),
      node({ nodeKey: 'c2', parentKey: 'root', ordinal: 1, title: '二', body: '正文二' }),
    ];
    const texts = buildStoryBibleMetadataTexts(draft);
    const result = reparentStoryBibleNode(draft, 'c2', 'c1');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    for (const key of ['root', 'c1', 'c2']) {
      const before = byKey(draft, key);
      const after = byKey(result.draft, key);
      expect(after.title).toBe(before.title);
      expect(after.body).toBe(before.body);
      expect(after.nodeType).toBe(before.nodeType);
      expect(after.metadata).toEqual(before.metadata);
    }
    expect(texts).toEqual(buildStoryBibleMetadataTexts(result.draft));
    expect(validateStoryBibleMetadataTexts(result.draft, texts)).toEqual([]);
  });

  it('改父成功立即 dirty', () => {
    const currentNodes = [
      serverNode(node({ nodeKey: 'root', ordinal: 0 })),
      serverNode(node({ nodeKey: 'c1', parentKey: 'root', ordinal: 0 })),
      serverNode(node({ nodeKey: 'c2', parentKey: 'root', ordinal: 1 })),
    ];
    const draft = buildStoryBibleStructureDraft(currentNodes);
    expect(isStoryBibleStructureDraftDirty(draft, currentNodes)).toBe(false);
    const result = reparentStoryBibleNode(draft, 'c2', null);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(isStoryBibleStructureDraftDirty(result.draft, currentNodes)).toBe(true);
  });

  it('原型同名 nodeKey 的改父安全', () => {
    const draft = [
      node({ nodeKey: '__proto__', ordinal: 0 }),
      node({ nodeKey: 'constructor', parentKey: '__proto__', ordinal: 0 }),
      node({ nodeKey: 'toString', ordinal: 1 }),
    ];
    const result = reparentStoryBibleNode(draft, 'toString', '__proto__');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(byKey(result.draft, 'toString').parentKey).toBe('__proto__');
    expect(byKey(result.draft, 'toString').ordinal).toBe(1);
    expect(byKey(result.draft, 'constructor').ordinal).toBe(0);

    const cycle = reparentStoryBibleNode(draft, '__proto__', 'constructor');
    expect(cycle.ok).toBe(false);
    if (cycle.ok) {
      throw new Error('预期失败');
    }
    expect(cycle.errors[0]?.code).toBe('PARENT_WOULD_CYCLE');
  });
});

function siblingDraft(): StoryBibleStructureDraft {
  return [
    node({ nodeKey: 'a', ordinal: 0 }),
    node({ nodeKey: 'b', ordinal: 1 }),
    node({ nodeKey: 'c', ordinal: 2 }),
    node({ nodeKey: 'd', ordinal: 3 }),
  ];
}

describe('同级拖拽重排', () => {
  it('中间节点拖到前面', () => {
    const draft = siblingDraft();
    const result = moveStoryBibleNodeToSiblingIndex(draft, 'c', 'a');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(result.draft.map((item) => item.nodeKey)).toEqual(['a', 'b', 'c', 'd']);
    expect(result.draft.map((item) => item.ordinal)).toEqual([1, 2, 0, 3]);
    expect(canDropStoryBibleNode(draft, 'c', 'a')).toBe(true);
  });

  it('中间节点拖到后面', () => {
    const draft = siblingDraft();
    const result = moveStoryBibleNodeToSiblingIndex(draft, 'b', 'd');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(result.draft.map((item) => item.ordinal)).toEqual([0, 3, 1, 2]);
    expect(byKey(result.draft, 'b').ordinal).toBe(3);
  });

  it('拖到首 / 尾位置', () => {
    const draft = siblingDraft();
    const toHead = moveStoryBibleNodeToSiblingIndex(draft, 'd', 'a');
    expect(toHead.ok).toBe(true);
    if (!toHead.ok) {
      throw new Error('预期成功');
    }
    expect(toHead.draft.map((item) => item.ordinal)).toEqual([1, 2, 3, 0]);

    const toTail = moveStoryBibleNodeToSiblingIndex(draft, 'a', 'd');
    expect(toTail.ok).toBe(true);
    if (!toTail.ok) {
      throw new Error('预期成功');
    }
    expect(toTail.draft.map((item) => item.ordinal)).toEqual([3, 0, 1, 2]);
  });

  it('同一节点拖到自身无操作', () => {
    const draft = siblingDraft();
    expect(moveStoryBibleNodeToSiblingIndex(draft, 'b', 'b')).toEqual({ ok: true, draft });
    expect(canDropStoryBibleNode(draft, 'b', 'b')).toBe(false);
  });

  it('不同 parent 组拒绝且草稿不变', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'a', ordinal: 1 }),
      node({ nodeKey: 'child', parentKey: 'root', ordinal: 0 }),
    ];
    for (const [source, target] of [
      ['child', 'a'],
      ['a', 'child'],
    ] as const) {
      const result = moveStoryBibleNodeToSiblingIndex(draft, source, target);
      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('预期失败');
      }
      expect(result.draft).toBe(draft);
      expect(result.errors[0]?.code).toBe('MOVE_CROSS_GROUP');
      expect(result.errors[0]?.message).toBe('只能在同级节点间拖拽。');
      expect(canDropStoryBibleNode(draft, source, target)).toBe(false);
    }
  });

  it('source / target 不存在拒绝', () => {
    const draft = siblingDraft();
    for (const [source, target] of [
      ['ghost', 'a'],
      ['a', 'ghost'],
    ] as const) {
      const result = moveStoryBibleNodeToSiblingIndex(draft, source, target);
      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('预期失败');
      }
      expect(result.draft).toBe(draft);
      expect(result.errors[0]?.code).toBe('NODE_NOT_FOUND');
      expect(result.errors[0]?.message).toBe('节点不存在。');
      expect(canDropStoryBibleNode(draft, source, target)).toBe(false);
    }
  });

  it('拖拽后其它组 ordinal 不变', () => {
    const draft = [
      node({ nodeKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'a', ordinal: 1 }),
      node({ nodeKey: 'childA', parentKey: 'a', ordinal: 0 }),
      node({ nodeKey: 'childB', parentKey: 'a', ordinal: 1 }),
      node({ nodeKey: 'childC', parentKey: 'a', ordinal: 2 }),
    ];
    const result = moveStoryBibleNodeToSiblingIndex(draft, 'childC', 'childA');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(byKey(result.draft, 'root').ordinal).toBe(0);
    expect(byKey(result.draft, 'a').ordinal).toBe(1);
    expect(byKey(result.draft, 'childA').ordinal).toBe(1);
    expect(byKey(result.draft, 'childB').ordinal).toBe(2);
    expect(byKey(result.draft, 'childC').ordinal).toBe(0);
  });

  it('parentKey / 文本 / 类型 / metadata Map 不变', () => {
    const draft = [
      node({ nodeKey: 'a', ordinal: 0, title: '甲', body: '甲正文', metadata: { rank: 1 } }),
      node({ nodeKey: 'b', ordinal: 1, title: '乙', body: '乙正文' }),
      node({ nodeKey: 'c', ordinal: 2, title: '丙', body: '丙正文' }),
    ];
    const texts = buildStoryBibleMetadataTexts(draft);
    const result = moveStoryBibleNodeToSiblingIndex(draft, 'a', 'c');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    for (const key of ['a', 'b', 'c']) {
      const before = byKey(draft, key);
      const after = byKey(result.draft, key);
      expect(after.parentKey).toBe(before.parentKey);
      expect(after.title).toBe(before.title);
      expect(after.body).toBe(before.body);
      expect(after.nodeType).toBe(before.nodeType);
      expect(after.metadata).toEqual(before.metadata);
    }
    expect(texts).toEqual(buildStoryBibleMetadataTexts(result.draft));
    expect(validateStoryBibleMetadataTexts(result.draft, texts)).toEqual([]);
  });

  it('拖拽成功立即 dirty', () => {
    const currentNodes = [
      serverNode(node({ nodeKey: 'a', ordinal: 0 })),
      serverNode(node({ nodeKey: 'b', ordinal: 1 })),
      serverNode(node({ nodeKey: 'c', ordinal: 2 })),
    ];
    const draft = buildStoryBibleStructureDraft(currentNodes);
    expect(isStoryBibleStructureDraftDirty(draft, currentNodes)).toBe(false);
    const result = moveStoryBibleNodeToSiblingIndex(draft, 'a', 'c');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(isStoryBibleStructureDraftDirty(result.draft, currentNodes)).toBe(true);
  });

  it('原型同名 nodeKey 的拖拽安全', () => {
    const draft = [
      node({ nodeKey: '__proto__', ordinal: 0 }),
      node({ nodeKey: 'constructor', ordinal: 1 }),
      node({ nodeKey: 'toString', ordinal: 2 }),
    ];
    const result = moveStoryBibleNodeToSiblingIndex(draft, 'toString', '__proto__');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('预期成功');
    }
    expect(byKey(result.draft, 'toString').ordinal).toBe(0);
    expect(byKey(result.draft, '__proto__').ordinal).toBe(1);
    expect(byKey(result.draft, 'constructor').ordinal).toBe(2);
    expect(canDropStoryBibleNode(draft, 'toString', '__proto__')).toBe(true);
    expect(canDropStoryBibleNode(draft, '__proto__', 'toString')).toBe(true);
  });

  it('错误对象不含标题 / 正文 / metadata 原文', () => {
    const secret = '机密原文-拖拽';
    const draft = [
      node({ nodeKey: 'root', ordinal: 0 }),
      node({ nodeKey: 'secret-node', title: secret, body: secret, metadata: { note: secret } }),
      node({ nodeKey: 'child', parentKey: 'root', ordinal: 0 }),
    ];
    const result = moveStoryBibleNodeToSiblingIndex(draft, 'child', 'secret-node');
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('预期失败');
    }
    expect(JSON.stringify(result.errors)).not.toContain(secret);
    expect(result.errors[0]?.message).toBe('只能在同级节点间拖拽。');
  });
});
