/**
 * C1-B-D-C-F：Story Bible 当前版本文本编辑的纯策略。
 *
 * 只处理 title / body 草稿、dirty 判定、请求体构建与保存失败分类；
 * 不 fetch、不访问 storage、不读写 DOM，也不提供结构编辑能力。
 */

import {
  ApiError,
  type StoryBibleNode,
  type StoryBibleRevisionNodeInput,
  type StoryBibleRevisionRequest,
} from './api';

/** 与服务端 revision 边界一致的文本长度。 */
export const STORY_BIBLE_TEXT_LIMITS = {
  title: 200,
  body: 20_000,
} as const;

/** 草稿是完整节点集：7 个请求字段，保持服务端顺序。 */
export type StoryBibleTextDraft = readonly StoryBibleRevisionNodeInput[];

export type StoryBibleTextField = 'title' | 'body';

export interface StoryBibleTextFieldError {
  readonly nodeKey: string;
  readonly field: StoryBibleTextField;
  readonly message: string;
}

/** 只有当前版本允许编辑；历史版本严格只读。 */
export function canEditStoryBibleCurrentVersion(
  selectedVersion: number | null,
  currentVersion: number | null,
): boolean {
  return selectedVersion !== null && selectedVersion === currentVersion;
}

/** 页面查看态中与编辑准入相关的字段。 */
export interface StoryBibleEditViewState {
  readonly missing: boolean;
  readonly nodesReady: boolean;
  readonly selectedVersion: number | null;
  readonly currentVersion: number | null;
}

/**
 * 编辑会话是否必须退出：切换到历史版本、刷新到节点未就绪、或资源 404。
 *
 * 保存失败（400 / 409 / 404 / 网络）不改变查看态，因此不会触发退出。
 */
export function shouldResetStoryBibleEditing(
  editing: boolean,
  view: StoryBibleEditViewState,
): boolean {
  if (!editing) {
    return false;
  }
  if (view.missing || !view.nodesReady) {
    return true;
  }
  return !canEditStoryBibleCurrentVersion(view.selectedVersion, view.currentVersion);
}

/**
 * 由服务端节点构建完整草稿。
 *
 * 只复制可编辑字段 title / body 的容器，nodeType / nodeKey / parentKey /
 * ordinal / metadata 原样保留；顺序即服务端顺序。
 */
export function buildStoryBibleTextDraft(nodes: readonly StoryBibleNode[]): StoryBibleTextDraft {
  return nodes.map((node) => ({
    nodeType: node.nodeType,
    nodeKey: node.nodeKey,
    parentKey: node.parentKey,
    ordinal: node.ordinal,
    title: node.title,
    body: node.body,
    metadata: node.metadata,
  }));
}

/**
 * 不可变更新单个节点的 title / body。
 *
 * 未命中 nodeKey 或值未变化时返回原 draft，避免无意义的重渲染。
 */
export function updateStoryBibleTextDraftNode(
  draft: StoryBibleTextDraft,
  nodeKey: string,
  patch: { readonly title?: string; readonly body?: string },
): StoryBibleTextDraft {
  let changed = false;
  const next = draft.map((node) => {
    const title = patch.title ?? node.title;
    const body = patch.body ?? node.body;
    if (node.nodeKey !== nodeKey || (title === node.title && body === node.body)) {
      return node;
    }
    changed = true;
    return { ...node, title, body };
  });
  return changed ? next : draft;
}

/**
 * dirty 只比较 title / body，按 nodeKey 对齐，节点顺序不影响结果。
 */
export function isStoryBibleDraftDirty(
  draft: StoryBibleTextDraft,
  currentNodes: readonly StoryBibleNode[],
): boolean {
  if (draft.length !== currentNodes.length) {
    return true;
  }
  const currentByKey = new Map(currentNodes.map((node) => [node.nodeKey, node]));
  return draft.some((node) => {
    const current = currentByKey.get(node.nodeKey);
    return current === undefined || current.title !== node.title || current.body !== node.body;
  });
}

/** 取消编辑前是否需要二次确认。 */
export function shouldConfirmStoryBibleCancel(
  draft: StoryBibleTextDraft,
  currentNodes: readonly StoryBibleNode[],
): boolean {
  return isStoryBibleDraftDirty(draft, currentNodes);
}

/** 校验 title / body 的 trim 长度；返回逐字段错误，供保存前与 400 后复用。 */
export function validateStoryBibleTextDraft(
  draft: StoryBibleTextDraft,
): readonly StoryBibleTextFieldError[] {
  const errors: StoryBibleTextFieldError[] = [];
  for (const node of draft) {
    const title = node.title.trim();
    if (title.length < 1 || title.length > STORY_BIBLE_TEXT_LIMITS.title) {
      errors.push({
        nodeKey: node.nodeKey,
        field: 'title',
        message: `标题需为 1–${STORY_BIBLE_TEXT_LIMITS.title} 个字符。`,
      });
    }
    const body = node.body.trim();
    if (body.length < 1 || body.length > STORY_BIBLE_TEXT_LIMITS.body) {
      errors.push({
        nodeKey: node.nodeKey,
        field: 'body',
        message: `正文需为 1–${STORY_BIBLE_TEXT_LIMITS.body} 个字符。`,
      });
    }
  }
  return errors;
}

/**
 * 构建 revision 请求体：只有 expectedCurrentVersion 与 7 字段节点。
 *
 * nodeId / storyBibleId / sources / versionNo / createdAt 一律不进入请求；
 * title / body 发送前 trim，与服务端 canonical 化一致。
 */
export function buildStoryBibleRevisionRequest(
  currentVersion: number,
  draft: StoryBibleTextDraft,
): StoryBibleRevisionRequest {
  return {
    expectedCurrentVersion: currentVersion,
    nodes: draft.map((node) => ({
      nodeType: node.nodeType,
      nodeKey: node.nodeKey,
      parentKey: node.parentKey,
      ordinal: node.ordinal,
      title: node.title.trim(),
      body: node.body.trim(),
      metadata: node.metadata,
    })),
  };
}

/** 保存失败分类：400 / 409 / 404 / 其它。 */
export type StoryBibleSaveFailureKind = 'validation' | 'conflict' | 'missing' | 'other';

export function storyBibleSaveFailureKind(error: unknown): StoryBibleSaveFailureKind {
  if (error instanceof ApiError) {
    if (error.code === 'NOVEL_STORY_BIBLE_CONFLICT' || error.status === 409) {
      return 'conflict';
    }
    if (error.code === 'VALIDATION_FAILED' || error.status === 400) {
      return 'validation';
    }
    if (error.code === 'NOVEL_STORY_BIBLE_NOT_FOUND' || error.status === 404) {
      return 'missing';
    }
  }
  return 'other';
}

/** 保存失败的固定文案；不拼接服务端原文，避免回显正文。 */
export function storyBibleSaveFailureMessage(kind: StoryBibleSaveFailureKind): string {
  switch (kind) {
    case 'validation':
      return '保存失败：请检查节点标题与正文。';
    case 'conflict':
      return '内容已被其他操作更新';
    case 'missing':
      return '故事设定集暂不可用，请稍后重试。';
    case 'other':
      return '保存失败，请稍后重试。';
  }
}

/** 409 才提供显式“载入最新版本”；其它失败保留草稿等待作者处理。 */
export function shouldOfferStoryBibleReload(kind: StoryBibleSaveFailureKind): boolean {
  return kind === 'conflict';
}

/** 旧保存响应是否已被新的编辑会话 / 保存请求取代。 */
export function isStaleStoryBibleSaveResponse(saveSeq: number, currentSeq: number): boolean {
  return saveSeq !== currentSeq;
}

/** 旧编辑会话的保存响应不得应用到当前会话。 */
export function isStaleStoryBibleSaveSession(
  savedSession: number,
  currentSession: number,
): boolean {
  return savedSession !== currentSession;
}

/**
 * 保存请求在途时的唯一编辑锁。
 *
 * 页面所有输入、版本切换、刷新、返回与退出入口都只依赖这一个判断，不按控件
 * 类型复制多套条件。
 */
export function isStoryBibleEditorLocked(saving: boolean): boolean {
  return saving;
}

/** 保存请求在途时禁止修改草稿。 */
export function canMutateStoryBibleDraft(saving: boolean): boolean {
  return !isStoryBibleEditorLocked(saving);
}

/** 保存请求在途时禁止切换查看上下文（版本 / 刷新 / 返回 / 退出）。 */
export function canChangeStoryBibleViewContext(saving: boolean): boolean {
  return !isStoryBibleEditorLocked(saving);
}

/** 受保存锁统一保护的操作。 */
export type StoryBibleEditorAction =
  | 'start-edit'
  | 'save'
  | 'cancel-edit'
  | 'draft-change'
  | 'select-version'
  | 'refresh'
  | 'return'
  | 'logout';

export const STORY_BIBLE_EDITOR_ACTIONS: readonly StoryBibleEditorAction[] = [
  'start-edit',
  'save',
  'cancel-edit',
  'draft-change',
  'select-version',
  'refresh',
  'return',
  'logout',
];

/** 所有编辑与上下文切换 handler 共用的准入判断。 */
export function canRunStoryBibleEditorAction(
  action: StoryBibleEditorAction,
  saving: boolean,
): boolean {
  void action;
  return !isStoryBibleEditorLocked(saving);
}

/**
 * 保存成功后是否清理草稿：只清理本次提交的同一份草稿引用。
 *
 * 当前卡采用全锁，请求期间不可能产生新草稿；保留引用比较是为了未来放开并行
 * 编辑时不静默丢弃新输入。
 */
export function shouldClearSubmittedStoryBibleDraft(
  current: StoryBibleTextDraft,
  submitted: StoryBibleTextDraft,
): boolean {
  return current === submitted;
}
