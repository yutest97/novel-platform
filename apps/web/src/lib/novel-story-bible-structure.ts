/**
 * C1-B-D-C-G：Story Bible 结构编辑的草稿模型与纯策略。
 *
 * 只处理 7 字段节点集的新增 / 删除 / 同级移动 / 改父 / 改类型 / 改 metadata，
 * 以及统一校验与 dirty 判定；不 fetch、不读写 DOM、不生成 nodeId / versionNo /
 * digest / 期望版本。
 *
 * 服务端 `packages/workflow/src/novel/story-bible-service.ts` 仍是最终门禁；
 * 这里逐字镜像同一套边界（长度、ordinal、metadata 敏感键族与主动内容正则），
 * 用于保存前拦截，并返回稳定的结构化原因。
 */

import type { StoryBibleNode, StoryBibleNodeType, StoryBibleRevisionNodeInput } from './api';
import { STORY_BIBLE_TEXT_LIMITS, buildStoryBibleTextDraft } from './novel-story-bible-editor';

/** 与服务端 revision 边界一致；文本长度复用编辑器 helper。 */
export const STORY_BIBLE_STRUCTURE_LIMITS = {
  nodes: 1_000,
  nodeKey: 120,
  ordinal: 1_000_000,
  metadataBytes: 4_096,
  metadataDepth: 20,
} as const;

/** 结构草稿是完整节点集：只含 revision POST 允许的 7 个字段。 */
export type StoryBibleStructureDraft = readonly StoryBibleRevisionNodeInput[];

export type StoryBibleStructureField =
  'nodeType' | 'nodeKey' | 'parentKey' | 'ordinal' | 'title' | 'body' | 'metadata';

/** 稳定错误码；错误对象只带码、定位 key 与字段，不回显任何原文。 */
export type StoryBibleStructureErrorCode =
  | 'DRAFT_NODE_COUNT'
  | 'NODE_SHAPE'
  | 'NODE_TYPE'
  | 'NODE_KEY'
  | 'NODE_KEY_DUPLICATE'
  | 'PARENT_KEY'
  | 'PARENT_CYCLE'
  | 'ORDINAL'
  | 'TITLE'
  | 'BODY'
  | 'ACTIVE_CONTENT'
  | 'METADATA'
  | 'METADATA_KEY'
  | 'METADATA_BYTES'
  | 'METADATA_DEPTH'
  | 'NODE_NOT_FOUND'
  | 'NODE_HAS_CHILDREN'
  | 'PARENT_IS_SELF'
  | 'PARENT_WOULD_CYCLE';

export interface StoryBibleStructureError {
  readonly code: StoryBibleStructureErrorCode;
  readonly nodeKey?: string;
  readonly field?: StoryBibleStructureField;
}

/** 结构操作的结果：成功返回新草稿，失败返回稳定原因。 */
export type StoryBibleStructureResult =
  | { readonly ok: true; readonly draft: StoryBibleStructureDraft }
  | { readonly ok: false; readonly errors: readonly StoryBibleStructureError[] };

const STRUCTURE_NODE_KEYS = [
  'nodeType',
  'nodeKey',
  'parentKey',
  'ordinal',
  'title',
  'body',
  'metadata',
] as const;

/** 16 类节点白名单；用 Record 保证编译期覆盖全部 `StoryBibleNodeType`。 */
const ALLOWED_NODE_TYPES: Record<StoryBibleNodeType, true> = {
  concept: true,
  world_overview: true,
  world_rule: true,
  location: true,
  faction: true,
  world_history: true,
  constraint: true,
  character: true,
  relationship: true,
  plot: true,
  master_act: true,
  volume: true,
  chapter: true,
  scene: true,
  foreshadowing: true,
  question: true,
};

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

/** 与服务端逐字相同：HTML 标签、slash 分隔属性、注释与伪协议。 */
const UNSAFE_ACTIVE_CONTENT = [
  /<!--/,
  /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?\/?>/i,
  /<[a-z][a-z0-9-]*\/[a-z][^>]*>/i,
  /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/i,
];

type MetadataErrorCode =
  'METADATA' | 'METADATA_KEY' | 'METADATA_BYTES' | 'METADATA_DEPTH' | 'ACTIVE_CONTENT';

type MetadataParseResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly code: MetadataErrorCode };

interface ParsedStructureNode {
  readonly errors: readonly StoryBibleStructureError[];
  readonly node: StoryBibleRevisionNodeInput | null;
}

function structureError(
  code: StoryBibleStructureErrorCode,
  nodeKey?: string,
  field?: StoryBibleStructureField,
): StoryBibleStructureError {
  return {
    code,
    ...(nodeKey === undefined ? {} : { nodeKey }),
    ...(field === undefined ? {} : { field }),
  };
}

function failure(
  code: StoryBibleStructureErrorCode,
  nodeKey?: string,
  field?: StoryBibleStructureField,
): StoryBibleStructureResult {
  return { ok: false, errors: [structureError(code, nodeKey, field)] };
}

/** 与服务端 `canonicalText` 一致：CRLF / CR → LF，再 trim。 */
function canonicalText(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}

function isStoryBibleNodeTypeValue(value: unknown): value is StoryBibleNodeType {
  return typeof value === 'string' && Object.hasOwn(ALLOWED_NODE_TYPES, value);
}

function hasUnsafeActiveContent(value: string): boolean {
  return UNSAFE_ACTIVE_CONTENT.some((pattern) => pattern.test(value));
}

function isForbiddenMetadataKey(key: string): boolean {
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
    return true;
  }
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (FORBIDDEN_METADATA_KEY_EXACT.has(normalized)) {
    return true;
  }
  if (FORBIDDEN_METADATA_KEY_SUBSTRINGS.some((family) => normalized.includes(family))) {
    return true;
  }
  return FORBIDDEN_METADATA_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

/** 与服务端 `stableStringify` 一致：对象键排序后序列化。 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function metadataValueError(
  value: unknown,
  depth: number,
  seen: Set<object>,
): MetadataErrorCode | null {
  if (depth > STORY_BIBLE_STRUCTURE_LIMITS.metadataDepth) {
    return 'METADATA_DEPTH';
  }
  if (value === null) {
    return null;
  }
  if (typeof value === 'string') {
    return hasUnsafeActiveContent(value) ? 'ACTIVE_CONTENT' : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? null : 'METADATA';
  }
  if (typeof value === 'boolean') {
    return null;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return 'METADATA';
    }
    seen.add(value);
    for (const item of value) {
      const error = metadataValueError(item, depth + 1, seen);
      if (error !== null) {
        return error;
      }
    }
    seen.delete(value);
    return null;
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      return 'METADATA';
    }
    seen.add(value);
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isForbiddenMetadataKey(key)) {
        return 'METADATA_KEY';
      }
      const error = metadataValueError(item, depth + 1, seen);
      if (error !== null) {
        return error;
      }
    }
    seen.delete(value);
    return null;
  }
  return 'METADATA';
}

/** metadata 必须是 JSON object，且规范 JSON ≤4096 bytes、无敏感键。 */
function parseStructureMetadata(raw: unknown): MetadataParseResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, code: 'METADATA' };
  }
  const error = metadataValueError(raw, 0, new Set());
  if (error !== null) {
    return { ok: false, code: error };
  }
  const canonical = stableStringify(raw);
  if (new TextEncoder().encode(canonical).length > STORY_BIBLE_STRUCTURE_LIMITS.metadataBytes) {
    return { ok: false, code: 'METADATA_BYTES' };
  }
  return { ok: true, value: raw as Record<string, unknown> };
}

function normalizeNodeKey(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > STORY_BIBLE_STRUCTURE_LIMITS.nodeKey) {
    return null;
  }
  return trimmed;
}

/** 解析单个节点：形状 / 类型 / key / parent 形状 / ordinal / 文本 / metadata。 */
function parseStructureNode(raw: unknown): ParsedStructureNode {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { errors: [structureError('NODE_SHAPE')], node: null };
  }
  const record = raw as Record<string, unknown>;
  const hasEveryField = STRUCTURE_NODE_KEYS.every((key) => Object.hasOwn(record, key));
  const hasOnlyKnownFields = Object.keys(record).every((key) =>
    (STRUCTURE_NODE_KEYS as readonly string[]).includes(key),
  );
  if (!hasEveryField || !hasOnlyKnownFields) {
    return { errors: [structureError('NODE_SHAPE')], node: null };
  }

  const errors: StoryBibleStructureError[] = [];

  const nodeTypeRaw = record['nodeType'];
  const nodeType = isStoryBibleNodeTypeValue(nodeTypeRaw) ? nodeTypeRaw : null;

  const nodeKey = normalizeNodeKey(record['nodeKey']);
  const nodeKeyForError = nodeKey ?? undefined;

  if (nodeType === null) {
    errors.push(structureError('NODE_TYPE', nodeKeyForError, 'nodeType'));
  }
  if (nodeKey === null) {
    errors.push(structureError('NODE_KEY', undefined, 'nodeKey'));
  }

  const parentRaw = record['parentKey'];
  let parentKey: string | null = null;
  let parentKeyValid = parentRaw === null;
  if (typeof parentRaw === 'string') {
    const trimmed = parentRaw.trim();
    parentKeyValid = trimmed.length >= 1 && trimmed.length <= STORY_BIBLE_STRUCTURE_LIMITS.nodeKey;
    parentKey = parentKeyValid ? trimmed : null;
  }
  if (!parentKeyValid) {
    errors.push(structureError('PARENT_KEY', nodeKeyForError, 'parentKey'));
  }

  const ordinalRaw = record['ordinal'];
  const ordinal =
    typeof ordinalRaw === 'number' &&
    Number.isInteger(ordinalRaw) &&
    ordinalRaw >= 0 &&
    ordinalRaw <= STORY_BIBLE_STRUCTURE_LIMITS.ordinal
      ? ordinalRaw
      : null;
  if (ordinal === null) {
    errors.push(structureError('ORDINAL', nodeKeyForError, 'ordinal'));
  }

  const titleRaw = record['title'];
  let title: string | null = null;
  if (typeof titleRaw !== 'string') {
    errors.push(structureError('TITLE', nodeKeyForError, 'title'));
  } else {
    const canonical = canonicalText(titleRaw);
    if (canonical.length < 1 || canonical.length > STORY_BIBLE_TEXT_LIMITS.title) {
      errors.push(structureError('TITLE', nodeKeyForError, 'title'));
    } else if (hasUnsafeActiveContent(canonical)) {
      errors.push(structureError('ACTIVE_CONTENT', nodeKeyForError, 'title'));
    } else {
      title = titleRaw;
    }
  }

  const bodyRaw = record['body'];
  let body: string | null = null;
  if (typeof bodyRaw !== 'string') {
    errors.push(structureError('BODY', nodeKeyForError, 'body'));
  } else {
    const canonical = canonicalText(bodyRaw);
    if (canonical.length < 1 || canonical.length > STORY_BIBLE_TEXT_LIMITS.body) {
      errors.push(structureError('BODY', nodeKeyForError, 'body'));
    } else if (hasUnsafeActiveContent(canonical)) {
      errors.push(structureError('ACTIVE_CONTENT', nodeKeyForError, 'body'));
    } else {
      body = bodyRaw;
    }
  }

  let metadata: Record<string, unknown> | null = null;
  const metadataResult = parseStructureMetadata(record['metadata']);
  if (metadataResult.ok) {
    metadata = metadataResult.value;
  } else {
    errors.push(structureError(metadataResult.code, nodeKeyForError, 'metadata'));
  }

  if (
    errors.length > 0 ||
    nodeType === null ||
    nodeKey === null ||
    ordinal === null ||
    title === null ||
    body === null ||
    metadata === null
  ) {
    return { errors, node: null };
  }
  return {
    errors,
    node: { nodeType, nodeKey, parentKey, ordinal, title, body, metadata },
  };
}

/** 由服务端节点构建结构草稿：只保留 7 个可提交字段，顺序即服务端顺序。 */
export function buildStoryBibleStructureDraft(
  nodes: readonly StoryBibleNode[],
): StoryBibleStructureDraft {
  return buildStoryBibleTextDraft(nodes);
}

/**
 * 统一草稿校验：节点数、7 字段、类型、key 唯一、parent 命中 / 无环、
 * ordinal、文本与 metadata。
 *
 * 返回全部可稳定断言的原因；错误只带码、nodeKey 与字段，不回显原文。
 */
export function validateStoryBibleStructureDraft(
  draft: readonly unknown[],
): readonly StoryBibleStructureError[] {
  if (
    !Array.isArray(draft) ||
    draft.length < 1 ||
    draft.length > STORY_BIBLE_STRUCTURE_LIMITS.nodes
  ) {
    return [structureError('DRAFT_NODE_COUNT')];
  }

  const parsed = draft.map((raw) => parseStructureNode(raw));
  const errors: StoryBibleStructureError[] = [];
  for (const item of parsed) {
    errors.push(...item.errors);
  }

  const byKey = new Map<string, StoryBibleRevisionNodeInput>();
  for (const item of parsed) {
    const node = item.node;
    if (node === null) {
      continue;
    }
    if (byKey.has(node.nodeKey)) {
      errors.push(structureError('NODE_KEY_DUPLICATE', node.nodeKey, 'nodeKey'));
      continue;
    }
    byKey.set(node.nodeKey, node);
  }

  for (const item of parsed) {
    const node = item.node;
    if (node === null || node.parentKey === null) {
      continue;
    }
    if (node.parentKey === node.nodeKey) {
      errors.push(structureError('PARENT_KEY', node.nodeKey, 'parentKey'));
      continue;
    }
    if (!byKey.has(node.parentKey)) {
      errors.push(structureError('PARENT_KEY', node.nodeKey, 'parentKey'));
      continue;
    }
    if (hasAncestorCycle(node, byKey)) {
      errors.push(structureError('PARENT_CYCLE', node.nodeKey, 'parentKey'));
    }
  }

  return errors;
}

/** 从 parentKey 向上走；遇到自身或已访问节点即判定成环。 */
function hasAncestorCycle(
  node: StoryBibleRevisionNodeInput,
  byKey: ReadonlyMap<string, StoryBibleRevisionNodeInput>,
): boolean {
  const seen = new Set<string>([node.nodeKey]);
  let cursor = node.parentKey;
  while (cursor !== null) {
    if (seen.has(cursor)) {
      return true;
    }
    seen.add(cursor);
    cursor = byKey.get(cursor)?.parentKey ?? null;
  }
  return false;
}

interface SiblingEntry {
  readonly index: number;
  readonly node: StoryBibleRevisionNodeInput;
}

/** 同一父组内按 (ordinal, 草稿下标) 稳定排序；不依赖 Map 插入序。 */
function sortedSiblings(
  draft: StoryBibleStructureDraft,
  parentKey: string | null,
): readonly SiblingEntry[] {
  const entries: SiblingEntry[] = [];
  draft.forEach((node, index) => {
    if (node.parentKey === parentKey) {
      entries.push({ index, node });
    }
  });
  return entries.sort(
    (left, right) => left.node.ordinal - right.node.ordinal || left.index - right.index,
  );
}

/** 只给传入的父组重新编号为 0..n-1，其它节点保持原 ordinal。 */
function withSiblingOrdinals(
  draft: StoryBibleStructureDraft,
  groups: readonly (readonly SiblingEntry[])[],
): StoryBibleStructureDraft {
  const assigned = new Map<number, number>();
  for (const group of groups) {
    group.forEach((entry, position) => {
      assigned.set(entry.index, position);
    });
  }
  return draft.map((node, index) => {
    const ordinal = assigned.get(index);
    return ordinal === undefined || ordinal === node.ordinal ? node : { ...node, ordinal };
  });
}

function indexOfNode(draft: StoryBibleStructureDraft, nodeKey: string): number {
  const target = nodeKey.trim();
  return draft.findIndex((node) => node.nodeKey.trim() === target);
}

/**
 * 新增节点：调用方提供完整 7 字段；key 先 trim 且必须唯一，parent 必须命中。
 *
 * 不自动覆盖已有节点，也不改写调用方给的 ordinal / 文本。
 */
export function addStoryBibleStructureNode(
  draft: StoryBibleStructureDraft,
  node: StoryBibleRevisionNodeInput,
): StoryBibleStructureResult {
  if (draft.length + 1 > STORY_BIBLE_STRUCTURE_LIMITS.nodes) {
    return failure('DRAFT_NODE_COUNT');
  }
  const parsed = parseStructureNode(node);
  if (parsed.node === null) {
    return { ok: false, errors: parsed.errors };
  }
  const added = parsed.node;
  if (draft.some((item) => item.nodeKey.trim() === added.nodeKey)) {
    return failure('NODE_KEY_DUPLICATE', added.nodeKey, 'nodeKey');
  }
  if (added.parentKey !== null && !draft.some((item) => item.nodeKey.trim() === added.parentKey)) {
    return failure('PARENT_KEY', added.nodeKey, 'parentKey');
  }
  return { ok: true, draft: [...draft, added] };
}

/**
 * 删除叶节点：有子节点时拒绝，避免留下悬空 parent。
 *
 * 删除本身不重排兄弟 ordinal；只有 UI 显式移动才规范化父组。
 */
export function deleteStoryBibleStructureNode(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
): StoryBibleStructureResult {
  const index = indexOfNode(draft, nodeKey);
  if (index < 0) {
    return failure('NODE_NOT_FOUND', nodeKey.trim());
  }
  const key = draft[index]?.nodeKey.trim() ?? nodeKey.trim();
  const hasChildren = draft.some(
    (node) => node.parentKey !== null && node.parentKey.trim() === key,
  );
  if (hasChildren) {
    return failure('NODE_HAS_CHILDREN', key);
  }
  return { ok: true, draft: draft.filter((_, position) => position !== index) };
}

export type StoryBibleStructureMoveDirection = 'up' | 'down';

/**
 * 同级前移 / 后移：只在同一 parentKey 的兄弟间交换。
 *
 * 首尾边界是无操作（返回原草稿引用）；移动后只规范化该父组 ordinal，
 * 不重排其它父组，也不改变数组顺序。
 */
export function moveStoryBibleStructureNode(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
  direction: StoryBibleStructureMoveDirection,
): StoryBibleStructureResult {
  const index = indexOfNode(draft, nodeKey);
  if (index < 0) {
    return failure('NODE_NOT_FOUND', nodeKey.trim());
  }
  const target = draft[index];
  if (target === undefined) {
    return failure('NODE_NOT_FOUND', nodeKey.trim());
  }
  const siblings = [...sortedSiblings(draft, target.parentKey)];
  const position = siblings.findIndex((entry) => entry.index === index);
  const swapWith = direction === 'up' ? position - 1 : position + 1;
  const current = siblings[position];
  const other = siblings[swapWith];
  if (current === undefined || other === undefined) {
    return { ok: true, draft };
  }
  siblings[position] = other;
  siblings[swapWith] = current;
  return { ok: true, draft: withSiblingOrdinals(draft, [siblings]) };
}

/** 新父是否就是目标自身或目标的后代（含既有环时一律拒绝）。 */
function wouldCreateParentCycle(
  draft: StoryBibleStructureDraft,
  nodeIndex: number,
  parentIndex: number,
): boolean {
  const ancestorKey = draft[nodeIndex]?.nodeKey.trim();
  if (ancestorKey === undefined) {
    return false;
  }
  const byKey = new Map<string, StoryBibleRevisionNodeInput>();
  for (const node of draft) {
    byKey.set(node.nodeKey.trim(), node);
  }
  const seen = new Set<string>();
  let cursor = draft[parentIndex]?.parentKey ?? null;
  while (cursor !== null) {
    const key = cursor.trim();
    if (key === ancestorKey) {
      return true;
    }
    if (seen.has(key)) {
      return true;
    }
    seen.add(key);
    cursor = byKey.get(key)?.parentKey ?? null;
  }
  return false;
}

/**
 * 改父：新 parent 可空或命中已有节点；禁止自身 / 后代 / 环。
 *
 * 新父组把节点追加到末尾，原父组与目标父组都连续规范化；数组顺序不变。
 */
export function reparentStoryBibleStructureNode(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
  parentKey: string | null,
): StoryBibleStructureResult {
  const index = indexOfNode(draft, nodeKey);
  if (index < 0) {
    return failure('NODE_NOT_FOUND', nodeKey.trim());
  }
  const target = draft[index];
  if (target === undefined) {
    return failure('NODE_NOT_FOUND', nodeKey.trim());
  }

  let nextParent: string | null = null;
  if (parentKey !== null) {
    nextParent = parentKey.trim();
    if (nextParent.length < 1 || nextParent.length > STORY_BIBLE_STRUCTURE_LIMITS.nodeKey) {
      return failure('PARENT_KEY', target.nodeKey, 'parentKey');
    }
    if (nextParent === target.nodeKey.trim()) {
      return failure('PARENT_IS_SELF', target.nodeKey, 'parentKey');
    }
    const parentIndex = indexOfNode(draft, nextParent);
    if (parentIndex < 0) {
      return failure('PARENT_KEY', target.nodeKey, 'parentKey');
    }
    if (wouldCreateParentCycle(draft, index, parentIndex)) {
      return failure('PARENT_WOULD_CYCLE', target.nodeKey, 'parentKey');
    }
  }

  if (target.parentKey === nextParent) {
    return { ok: true, draft };
  }

  const oldGroup = sortedSiblings(draft, target.parentKey).filter((entry) => entry.index !== index);
  const newGroup = [
    ...sortedSiblings(draft, nextParent).filter((entry) => entry.index !== index),
    { index, node: target },
  ];
  const detached = draft.map((node, position) =>
    position === index ? { ...node, parentKey: nextParent } : node,
  );
  return { ok: true, draft: withSiblingOrdinals(detached, [oldGroup, newGroup]) };
}

/** 改 nodeType：只接受 16 类白名单，不隐式修改其它字段。 */
export function changeStoryBibleStructureNodeType(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
  nodeType: string,
): StoryBibleStructureResult {
  const index = indexOfNode(draft, nodeKey);
  if (index < 0) {
    return failure('NODE_NOT_FOUND', nodeKey.trim());
  }
  const target = draft[index];
  if (target === undefined) {
    return failure('NODE_NOT_FOUND', nodeKey.trim());
  }
  if (!isStoryBibleNodeTypeValue(nodeType)) {
    return failure('NODE_TYPE', target.nodeKey, 'nodeType');
  }
  if (target.nodeType === nodeType) {
    return { ok: true, draft };
  }
  return {
    ok: true,
    draft: draft.map((node, position) => (position === index ? { ...node, nodeType } : node)),
  };
}

/** 改 metadata：与校验器共用同一套 object / 敏感键 / 大小限制。 */
export function updateStoryBibleStructureNodeMetadata(
  draft: StoryBibleStructureDraft,
  nodeKey: string,
  metadata: unknown,
): StoryBibleStructureResult {
  const index = indexOfNode(draft, nodeKey);
  if (index < 0) {
    return failure('NODE_NOT_FOUND', nodeKey.trim());
  }
  const target = draft[index];
  if (target === undefined) {
    return failure('NODE_NOT_FOUND', nodeKey.trim());
  }
  const parsed = parseStructureMetadata(metadata);
  if (!parsed.ok) {
    return failure(parsed.code, target.nodeKey, 'metadata');
  }
  return {
    ok: true,
    draft: draft.map((node, position) =>
      position === index ? { ...node, metadata: parsed.value } : node,
    ),
  };
}

function normalizedParentKey(parentKey: string | null): string | null {
  return parentKey === null ? null : parentKey.trim();
}

/**
 * dirty：任一结构 / 类型 / parent / ordinal / metadata / 文本变化都判定为真。
 *
 * 按 nodeKey 对齐而非数组顺序；metadata 与文本使用与服务端同一 canonical 规则，
 * 因此仅数组乱序、或仅 CRLF / 首尾空白差异不会产生伪 dirty。
 */
export function isStoryBibleStructureDraftDirty(
  draft: StoryBibleStructureDraft,
  currentNodes: readonly StoryBibleNode[],
): boolean {
  if (draft.length !== currentNodes.length) {
    return true;
  }
  const currentByKey = new Map<string, StoryBibleNode>();
  for (const node of currentNodes) {
    const key = node.nodeKey.trim();
    if (currentByKey.has(key)) {
      return true;
    }
    currentByKey.set(key, node);
  }

  const draftKeys = new Set<string>();
  for (const node of draft) {
    const key = node.nodeKey.trim();
    if (draftKeys.has(key)) {
      return true;
    }
    draftKeys.add(key);
    const current = currentByKey.get(key);
    if (current === undefined) {
      return true;
    }
    if (node.nodeType !== current.nodeType) {
      return true;
    }
    if (normalizedParentKey(node.parentKey) !== normalizedParentKey(current.parentKey)) {
      return true;
    }
    if (node.ordinal !== current.ordinal) {
      return true;
    }
    if (canonicalText(node.title) !== canonicalText(current.title)) {
      return true;
    }
    if (canonicalText(node.body) !== canonicalText(current.body)) {
      return true;
    }
    if (stableStringify(node.metadata) !== stableStringify(current.metadata)) {
      return true;
    }
  }
  return false;
}
