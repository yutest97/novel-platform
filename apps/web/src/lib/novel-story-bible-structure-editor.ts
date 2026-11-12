/**
 * C1-B-D-C-H-A / C1-B-D-C-H-B-A：Story Bible 结构编辑 UI 的纯策略。
 *
 * 只做 16 类类型选项、metadata 的 JSON 文本格式化与解析、页面草稿更新、
 * 新增 / 删除节点时的草稿与 metadata Map 同步，以及固定错误文案；
 * 不 fetch、不读写 DOM，也不复制 G 的树、key、ordinal、敏感键、4096 bytes
 * 或主动内容规则——所有语义校验都交给 `novel-story-bible-structure`。
 */

import type { StoryBibleNodeType, StoryBibleRevisionNodeInput } from './api';
import {
  STORY_BIBLE_STRUCTURE_LIMITS,
  addStoryBibleStructureNode,
  changeStoryBibleStructureNodeType,
  deleteStoryBibleStructureNode,
  moveStoryBibleStructureNode,
  reparentStoryBibleStructureNode,
  updateStoryBibleStructureNodeMetadata,
  type StoryBibleStructureDraft,
  type StoryBibleStructureError,
  type StoryBibleStructureErrorCode,
  type StoryBibleStructureField,
  type StoryBibleStructureMoveDirection,
} from './novel-story-bible-structure';
import { storyBibleNodeTypeLabel } from './novel-story-bible-view';

/** 16 类节点类型的稳定展示顺序；与 G 的白名单顺序一致。 */
const STORY_BIBLE_NODE_TYPE_ORDER = [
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
] as const satisfies readonly StoryBibleNodeType[];

export interface StoryBibleNodeTypeOption {
  readonly value: StoryBibleNodeType;
  readonly label: string;
}

/** 页面选择器直接消费的稳定选项；label 复用只读 UI 的同一套中文标签。 */
export const STORY_BIBLE_NODE_TYPE_OPTIONS: readonly StoryBibleNodeTypeOption[] =
  STORY_BIBLE_NODE_TYPE_ORDER.map((value) => ({
    value,
    label: storyBibleNodeTypeLabel(value),
  }));

/** metadata 文本自身的解析失败原因；与 G 的结构化错误码区分。 */
export type StoryBibleMetadataTextErrorCode =
  | 'METADATA_TEXT_EMPTY'
  | 'METADATA_TEXT_SYNTAX'
  | 'METADATA_TEXT_NOT_OBJECT'
  | 'METADATA_TEXT_MISSING';

/** 只属于页面的增删 / 拖拽前置门禁；树 / key / ordinal 语义仍由 G 判定。 */
export type StoryBibleStructureEditorOnlyErrorCode =
  'DRAFT_LAST_NODE' | 'ORDINAL_EXHAUSTED' | 'MOVE_CROSS_GROUP';

export type StoryBibleStructureEditorErrorCode =
  | StoryBibleStructureErrorCode
  | StoryBibleMetadataTextErrorCode
  | StoryBibleStructureEditorOnlyErrorCode;

/** 固定中文文案：只按错误码映射，不拼接 title / body / metadata 原文。 */
const STORY_BIBLE_STRUCTURE_EDITOR_MESSAGES = {
  DRAFT_NODE_COUNT: '节点数量超出允许范围。',
  NODE_SHAPE: '节点字段不完整或包含未知字段。',
  NODE_TYPE: '节点类型无效。',
  NODE_KEY: '节点 Key 无效。',
  NODE_KEY_DUPLICATE: '节点 Key 重复。',
  PARENT_KEY: '父节点无效。',
  PARENT_CYCLE: '节点层级存在循环。',
  ORDINAL: '节点排序值无效。',
  TITLE: '标题长度不符合要求。',
  BODY: '正文长度不符合要求。',
  ACTIVE_CONTENT: '内容包含不允许的主动内容。',
  METADATA: 'Metadata 必须是 JSON 对象。',
  METADATA_KEY: 'Metadata 包含不允许的字段。',
  METADATA_BYTES: `Metadata 超过 ${STORY_BIBLE_STRUCTURE_LIMITS.metadataBytes} bytes。`,
  METADATA_DEPTH: 'Metadata 嵌套层级过深。',
  NODE_NOT_FOUND: '节点不存在。',
  NODE_HAS_CHILDREN: '请先处理子节点后再删除。',
  DRAFT_LAST_NODE: '至少保留一个节点，无法删除。',
  ORDINAL_EXHAUSTED: '该父节点下的排序值已达上限，无法新增。',
  MOVE_CROSS_GROUP: '只能在同级节点间拖拽。',
  PARENT_IS_SELF: '节点不能以自身为父节点。',
  PARENT_WOULD_CYCLE: '该父节点会形成循环。',
  METADATA_TEXT_EMPTY: 'Metadata 不能为空，请填写 JSON 对象。',
  METADATA_TEXT_SYNTAX: 'Metadata 不是合法 JSON。',
  METADATA_TEXT_NOT_OBJECT: 'Metadata 必须是 JSON 对象。',
  METADATA_TEXT_MISSING: '缺少 Metadata 文本，请重新进入编辑。',
} as const satisfies Record<StoryBibleStructureEditorErrorCode, string>;

/** 错误码 → 固定中文提示；同码同文案，不含任何原文。 */
export function storyBibleStructureErrorMessage(code: StoryBibleStructureEditorErrorCode): string {
  return STORY_BIBLE_STRUCTURE_EDITOR_MESSAGES[code];
}

/** metadata object → 可编辑的 2 空格缩进 JSON 文本。 */
export function formatStoryBibleMetadataText(metadata: Record<string, unknown>): string {
  return JSON.stringify(metadata, null, 2);
}

export type StoryBibleMetadataParseResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly code: StoryBibleMetadataTextErrorCode;
      readonly message: string;
    };

function metadataParseFailure(
  code: StoryBibleMetadataTextErrorCode,
): StoryBibleMetadataParseResult {
  return { ok: false, code, message: storyBibleStructureErrorMessage(code) };
}

/**
 * metadata 文本只接受单个 JSON object。
 *
 * 空文本 / 纯空白必须显式失败，不能静默当作 `{}`；数组、null、数字、字符串
 * 与语法错误各自返回稳定原因。成功值仍须交给 G 的 metadata 更新再校验。
 */
export function parseStoryBibleMetadataText(text: string): StoryBibleMetadataParseResult {
  if (text.trim() === '') {
    return metadataParseFailure('METADATA_TEXT_EMPTY');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return metadataParseFailure('METADATA_TEXT_SYNTAX');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return metadataParseFailure('METADATA_TEXT_NOT_OBJECT');
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

/**
 * 页面展示所需的 nodeKey → metadata 文本映射。
 *
 * 用 `Map` 承载动态 nodeKey：`__proto__` / `constructor` 等原型同名 key
 * 既不会读取继承值，也不会在写入时触发原型 setter。
 */
export function buildStoryBibleMetadataTexts(
  draft: StoryBibleStructureDraft,
): ReadonlyMap<string, string> {
  const texts = new Map<string, string>();
  for (const node of draft) {
    texts.set(node.nodeKey, formatStoryBibleMetadataText(node.metadata));
  }
  return texts;
}

export interface StoryBibleStructureEditorError {
  readonly code: StoryBibleStructureEditorErrorCode;
  readonly nodeKey: string;
  readonly field?: StoryBibleStructureField | 'metadataText';
  readonly message: string;
}

/**
 * 页面最终 dirty：结构 semantic dirty 或任一 metadata 文本错误。
 *
 * G 的 `isStoryBibleStructureDraftDirty` 看不到“作者已输入但无法进入 draft”的
 * 非法 metadata 文本；这里把逐节点错误并入，取消确认、离页提示与保存按钮
 * 才能覆盖这类输入。仅重新格式化 JSON 且对象相同、无错误时仍不 dirty。
 */
export function isStoryBibleStructureEditorDirty(
  structureDirty: boolean,
  metadataErrors: readonly StoryBibleStructureEditorError[],
): boolean {
  return structureDirty || metadataErrors.length > 0;
}

/**
 * 保存按钮的唯一准入判断：有修改、未锁定、且没有 metadata 文本错误。
 *
 * 非法 metadata 文本会让 merged dirty 为 true，但不等于可提交；这里把
 * “有修改”和“存在待修复错误”分开，保存按钮只消费本 helper。
 */
export function canSubmitStoryBibleStructureEditor(
  draftDirty: boolean,
  editLocked: boolean,
  metadataErrors: readonly StoryBibleStructureEditorError[],
): boolean {
  return draftDirty && !editLocked && metadataErrors.length === 0;
}

/** 成功返回新草稿；失败返回原草稿引用与稳定原因。 */
export type StoryBibleStructureEditorResult =
  | { readonly ok: true; readonly draft: StoryBibleStructureDraft }
  | {
      readonly ok: false;
      readonly draft: StoryBibleStructureDraft;
      readonly errors: readonly StoryBibleStructureEditorError[];
    };

function toEditorErrors(
  errors: readonly StoryBibleStructureError[],
  fallbackNodeKey: string,
): readonly StoryBibleStructureEditorError[] {
  return errors.map((error) => ({
    code: error.code,
    nodeKey: error.nodeKey ?? fallbackNodeKey,
    ...(error.field === undefined ? {} : { field: error.field }),
    message: storyBibleStructureErrorMessage(error.code),
  }));
}

/** 同级前移 / 后移方向：`up` 靠前，`down` 靠后。 */
export type StoryBibleNodeMoveDirection = StoryBibleStructureMoveDirection;

/**
 * 是否能在该方向移动：直接问 G，边界（G 返回原草稿引用）与节点不存在都 false。
 *
 * 不复制兄弟排序规则；按钮禁用与 handler 共用本判断。
 */
export function canMoveStoryBibleNodeInDirection(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
  direction: StoryBibleNodeMoveDirection,
): boolean {
  const result = moveStoryBibleStructureNode(draft, nodeKey, direction);
  return result.ok && result.draft !== draft;
}

/**
 * 改父入口：只调用 G 的 `reparentStoryBibleStructureNode`。
 *
 * 自身 / 后代 / 环 / 不存在父都由 G 判定；同父返回原草稿引用，
 * 失败返回原草稿与固定文案，不触碰 metadata Map。
 */
export function reparentStoryBibleNode(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
  parentKey: string | null,
): StoryBibleStructureEditorResult {
  const result = reparentStoryBibleStructureNode(draft, nodeKey, parentKey);
  if (result.ok) {
    return result;
  }
  return { ok: false, draft, errors: toEditorErrors(result.errors, nodeKey.trim()) };
}

function findStoryBibleDraftNode(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
): StoryBibleStructureDraft[number] | undefined {
  const target = nodeKey.trim();
  return draft.find((node) => node.nodeKey.trim() === target);
}

function storyBibleParentGroup(node: StoryBibleStructureDraft[number]): string | null {
  return node.parentKey === null ? null : node.parentKey.trim();
}

/**
 * 拖拽释放是否可能生效：源 / 目标都存在、属同一父组、且不是同一节点。
 *
 * 只用于拖拽手势与可放置提示；最终改动仍由
 * `moveStoryBibleNodeToSiblingIndex` 走 G 完成。
 */
export function canDropStoryBibleNode(
  draft: StoryBibleStructureDraft,
  sourceKey: string,
  targetKey: string,
): boolean {
  const source = findStoryBibleDraftNode(draft, sourceKey);
  const target = findStoryBibleDraftNode(draft, targetKey);
  if (source === undefined || target === undefined) {
    return false;
  }
  if (source.nodeKey === target.nodeKey) {
    return false;
  }
  return storyBibleParentGroup(source) === storyBibleParentGroup(target);
}

/**
 * 把源节点拖到目标节点所在的兄弟位置。
 *
 * 目标位置由 G 维护的 ordinal 排序解释（不依赖数组相邻），然后逐步调用
 * `moveStoryBibleStructureNode` 前进 / 后退；不重写任何 sibling 排序规则。
 * 自身拖放无操作返回原草稿；跨组 / 不存在返回原草稿与固定错误。
 */
export function moveStoryBibleNodeToSiblingIndex(
  draft: StoryBibleStructureDraft,
  sourceKey: string,
  targetKey: string,
): StoryBibleStructureEditorResult {
  const source = findStoryBibleDraftNode(draft, sourceKey);
  if (source === undefined) {
    return {
      ok: false,
      draft,
      errors: [
        {
          code: 'NODE_NOT_FOUND',
          nodeKey: sourceKey.trim(),
          message: storyBibleStructureErrorMessage('NODE_NOT_FOUND'),
        },
      ],
    };
  }
  const target = findStoryBibleDraftNode(draft, targetKey);
  if (target === undefined) {
    return {
      ok: false,
      draft,
      errors: [
        {
          code: 'NODE_NOT_FOUND',
          nodeKey: targetKey.trim(),
          message: storyBibleStructureErrorMessage('NODE_NOT_FOUND'),
        },
      ],
    };
  }
  if (source.nodeKey === target.nodeKey) {
    return { ok: true, draft };
  }
  const group = storyBibleParentGroup(source);
  if (group !== storyBibleParentGroup(target)) {
    return {
      ok: false,
      draft,
      errors: [
        {
          code: 'MOVE_CROSS_GROUP',
          nodeKey: source.nodeKey,
          field: 'parentKey',
          message: storyBibleStructureErrorMessage('MOVE_CROSS_GROUP'),
        },
      ],
    };
  }
  const siblings = draft
    .filter((node) => storyBibleParentGroup(node) === group)
    .slice()
    .sort((left, right) => left.ordinal - right.ordinal);
  const sourceIndex = siblings.findIndex((node) => node.nodeKey === source.nodeKey);
  const targetIndex = siblings.findIndex((node) => node.nodeKey === target.nodeKey);
  const steps = targetIndex - sourceIndex;
  if (steps === 0) {
    return { ok: true, draft };
  }
  const direction: StoryBibleNodeMoveDirection = steps > 0 ? 'down' : 'up';
  let current = draft;
  for (let step = 0; step < Math.abs(steps); step += 1) {
    const result = moveStoryBibleStructureNode(current, source.nodeKey, direction);
    if (!result.ok) {
      return { ok: false, draft, errors: toEditorErrors(result.errors, source.nodeKey) };
    }
    if (result.draft === current) {
      break;
    }
    current = result.draft;
  }
  return { ok: true, draft: current };
}

/** 同级移动入口：只交换兄弟 ordinal，失败返回原草稿与固定错误。 */
export function moveStoryBibleNodeWithDirection(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
  direction: StoryBibleNodeMoveDirection,
): StoryBibleStructureEditorResult {
  const result = moveStoryBibleStructureNode(draft, nodeKey, direction);
  if (result.ok) {
    return result;
  }
  return { ok: false, draft, errors: toEditorErrors(result.errors, nodeKey) };
}

/** nodeType 选择器入口：只把类型交给 G，失败保留原草稿引用。 */
export function applyStoryBibleNodeTypeChange(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
  nodeType: string,
): StoryBibleStructureEditorResult {
  const result = changeStoryBibleStructureNodeType(draft, nodeKey, nodeType);
  if (result.ok) {
    return result;
  }
  return { ok: false, draft, errors: toEditorErrors(result.errors, nodeKey) };
}

/**
 * metadata 文本入口：先解析为单个 JSON object，再交给 G 校验敏感键 / 大小 /
 * 主动内容；任一步失败都返回原草稿引用，作者输入由页面保留。
 */
export function applyStoryBibleNodeMetadataTextChange(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
  text: string,
): StoryBibleStructureEditorResult {
  const parsed = parseStoryBibleMetadataText(text);
  if (!parsed.ok) {
    return {
      ok: false,
      draft,
      errors: [
        {
          code: parsed.code,
          nodeKey,
          field: 'metadataText',
          message: parsed.message,
        },
      ],
    };
  }
  const result = updateStoryBibleStructureNodeMetadata(draft, nodeKey, parsed.value);
  if (result.ok) {
    return result;
  }
  return { ok: false, draft, errors: toEditorErrors(result.errors, nodeKey) };
}

/**
 * 保存前统一复检所有 metadata 文本；空返回表示可提交。
 *
 * 页面在输入时用它展示逐节点错误，保存前再跑一次，避免状态不同步时提交非法值。
 * draft 中任一节点在 map 里缺项都返回 `METADATA_TEXT_MISSING`，不静默跳过。
 */
export function validateStoryBibleMetadataTexts(
  draft: StoryBibleStructureDraft,
  texts: ReadonlyMap<string, string>,
): readonly StoryBibleStructureEditorError[] {
  const errors: StoryBibleStructureEditorError[] = [];
  for (const node of draft) {
    const text = texts.get(node.nodeKey);
    if (text === undefined) {
      errors.push({
        code: 'METADATA_TEXT_MISSING',
        nodeKey: node.nodeKey,
        field: 'metadataText',
        message: storyBibleStructureErrorMessage('METADATA_TEXT_MISSING'),
      });
      continue;
    }
    const parsed = parseStoryBibleMetadataText(text);
    if (!parsed.ok) {
      errors.push({
        code: parsed.code,
        nodeKey: node.nodeKey,
        field: 'metadataText',
        message: parsed.message,
      });
      continue;
    }
    const result = updateStoryBibleStructureNodeMetadata(draft, node.nodeKey, parsed.value);
    if (!result.ok) {
      errors.push(...toEditorErrors(result.errors, node.nodeKey));
    }
  }
  return errors;
}

/** 同级 ordinal 计算结果；超限返回固定错误，不返回可提交的 ordinal。 */
export type StoryBibleSiblingOrdinalResult =
  | { readonly ok: true; readonly ordinal: number }
  | { readonly ok: false; readonly errors: readonly StoryBibleStructureEditorError[] };

/**
 * 目标父组追加位置：该组现有最大 ordinal + 1，空组为 0。
 *
 * 扫描整个草稿取最大值，不依赖数组偶然顺序；只看同一 parentKey 组，
 * 不读取 / 改写其它组。超过 G 的 ordinal 上限时返回固定错误，
 * 由页面阻止提交，不在这里裁剪或复用已有值。
 */
export function nextStoryBibleSiblingOrdinal(
  draft: StoryBibleStructureDraft,
  parentKey: string | null,
): StoryBibleSiblingOrdinalResult {
  const target = parentKey === null ? null : parentKey.trim();
  let max = -1;
  for (const node of draft) {
    const group = node.parentKey === null ? null : node.parentKey.trim();
    if (group !== target) {
      continue;
    }
    if (Number.isInteger(node.ordinal) && node.ordinal > max) {
      max = node.ordinal;
    }
  }
  const next = max + 1;
  if (next > STORY_BIBLE_STRUCTURE_LIMITS.ordinal) {
    return {
      ok: false,
      errors: [
        {
          code: 'ORDINAL_EXHAUSTED',
          nodeKey: target ?? '',
          field: 'ordinal',
          message: storyBibleStructureErrorMessage('ORDINAL_EXHAUSTED'),
        },
      ],
    };
  }
  return { ok: true, ordinal: next };
}

/** 新增节点表单的原始输入；不做 key / 文本 / parent 语义校验。 */
export interface StoryBibleNewNodeFormValue {
  readonly nodeType: string;
  readonly nodeKey: string;
  readonly parentKey: string | null;
  readonly title: string;
  readonly body: string;
}

/** 新增表单基线：五个字段的原值，任一偏离即视为有未提交输入。 */
export const STORY_BIBLE_EMPTY_NEW_NODE_FORM: StoryBibleNewNodeFormValue = {
  nodeType: 'concept',
  nodeKey: '',
  parentKey: null,
  title: '',
  body: '',
};

/**
 * 新增表单是否有未提交输入：逐字段与基线比较，纯空白也算作者输入。
 *
 * 只回答「表单有没有内容」，不代表可以保存；保存按钮继续只看
 * `canSubmitStoryBibleStructureEditor`，避免保存尚未加入草稿的表单。
 */
export function isStoryBibleNewNodeFormDirty(form: StoryBibleNewNodeFormValue): boolean {
  return (
    form.nodeType !== STORY_BIBLE_EMPTY_NEW_NODE_FORM.nodeType ||
    form.nodeKey !== STORY_BIBLE_EMPTY_NEW_NODE_FORM.nodeKey ||
    form.parentKey !== STORY_BIBLE_EMPTY_NEW_NODE_FORM.parentKey ||
    form.title !== STORY_BIBLE_EMPTY_NEW_NODE_FORM.title ||
    form.body !== STORY_BIBLE_EMPTY_NEW_NODE_FORM.body
  );
}

/**
 * 把表单转成完整 7 字段节点：metadata 固定 `{}`，其余字段原样。
 *
 * key trim、唯一性、parent 命中、文本长度与 metadata 安全仍由 G 的
 * `addStoryBibleStructureNode` 判定；这里只组装输入。
 */
export function createStoryBibleNodeInput(
  form: StoryBibleNewNodeFormValue,
  ordinal: number,
): StoryBibleRevisionNodeInput {
  return {
    nodeType: form.nodeType as StoryBibleNodeType,
    nodeKey: form.nodeKey,
    parentKey: form.parentKey,
    ordinal,
    title: form.title,
    body: form.body,
    metadata: {},
  };
}

/** 结构 + metadata 文本的原子结果；失败时两个引用都与输入相同。 */
export type StoryBibleStructureEditorMetaResult =
  | {
      readonly ok: true;
      readonly draft: StoryBibleStructureDraft;
      readonly metadataTexts: ReadonlyMap<string, string>;
    }
  | {
      readonly ok: false;
      readonly draft: StoryBibleStructureDraft;
      readonly metadataTexts: ReadonlyMap<string, string>;
      readonly errors: readonly StoryBibleStructureEditorError[];
    };

/**
 * 新增节点并同步 metadata 文本：成功后草稿与 Map 一起更新，失败两者都不变。
 *
 * 新增节点的 metadata 文本取规范化后的 `{}`，避免保存前复检报缺项。
 */
export function addStoryBibleStructureNodeWithMeta(
  draft: StoryBibleStructureDraft,
  metadataTexts: ReadonlyMap<string, string>,
  node: StoryBibleRevisionNodeInput,
): StoryBibleStructureEditorMetaResult {
  const result = addStoryBibleStructureNode(draft, node);
  if (!result.ok) {
    return {
      ok: false,
      draft,
      metadataTexts,
      errors: toEditorErrors(result.errors, node.nodeKey.trim()),
    };
  }
  const nextTexts = new Map(metadataTexts);
  nextTexts.set(node.nodeKey.trim(), formatStoryBibleMetadataText(node.metadata));
  return { ok: true, draft: result.draft, metadataTexts: nextTexts };
}

/**
 * 删除叶节点并同步 metadata 文本：至少保留一个节点。
 *
 * 有子节点 / 不存在由 G 拒绝；成功后只移除被删 key，不重排其它兄弟、
 * 不改动其它节点的文本。失败时草稿与 Map 都返回原引用。
 */
export function deleteStoryBibleStructureNodeWithMeta(
  draft: StoryBibleStructureDraft,
  metadataTexts: ReadonlyMap<string, string>,
  nodeKey: string,
): StoryBibleStructureEditorMetaResult {
  if (draft.length <= 1) {
    return {
      ok: false,
      draft,
      metadataTexts,
      errors: [
        {
          code: 'DRAFT_LAST_NODE',
          nodeKey: nodeKey.trim(),
          message: storyBibleStructureErrorMessage('DRAFT_LAST_NODE'),
        },
      ],
    };
  }
  const result = deleteStoryBibleStructureNode(draft, nodeKey);
  if (!result.ok) {
    return {
      ok: false,
      draft,
      metadataTexts,
      errors: toEditorErrors(result.errors, nodeKey.trim()),
    };
  }
  const nextTexts = new Map(metadataTexts);
  nextTexts.delete(nodeKey);
  nextTexts.delete(nodeKey.trim());
  return { ok: true, draft: result.draft, metadataTexts: nextTexts };
}
