import { describe, expect, it } from 'vitest';

import type { StoryBibleNode, StoryBibleRevisionNodeInput } from '../src/lib/api.js';
import {
  buildStoryBibleStructureDraft,
  isStoryBibleStructureDraftDirty,
  type StoryBibleStructureDraft,
} from '../src/lib/novel-story-bible-structure.js';
import {
  STORY_BIBLE_NODE_TYPE_OPTIONS,
  applyStoryBibleNodeMetadataTextChange,
  applyStoryBibleNodeTypeChange,
  buildStoryBibleMetadataTexts,
  canSubmitStoryBibleStructureEditor,
  formatStoryBibleMetadataText,
  isStoryBibleStructureEditorDirty,
  parseStoryBibleMetadataText,
  storyBibleStructureErrorMessage,
  validateStoryBibleMetadataTexts,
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
