'use client';

/**
 * C1-B-D-C-E / F / H-A / H-B-A / H-B-B：Work 级 Story Bible 查看、当前版本文本
 * 编辑、nodeType / metadata 编辑、新增 / 删除、同级上下移动、改父与同级拖拽。
 *
 * - 只调用 `fetchStoryBible*` / `saveStoryBibleRevision`，不直接 fetch、不消费
 *   unknown JSON；
 * - manifest / versions / selected manifest / nodes 各自独立单调序号 +
 *   AbortController，旧响应不得覆盖新选择；
 * - 只允许编辑当前版本；新增与删除只改草稿，保存仍提交完整
 *   `expectedCurrentVersion + 7 字段 nodes`；
 * - 新增表单的未提交输入独立判定 dirty，与草稿 dirty 一起参与取消确认与
 *   `beforeunload`；保存按钮仍只看草稿 / 保存锁 / metadata 错误；
 * - 结构变更（增删 / 上下移动 / 改父 / 同级拖拽）全部先走纯 helper，再进草稿；
 * - 不提供跨父拖拽 / 触摸手势 / 恢复 / 撤销 / diff / 自动 revision。
 */

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';

import {
  fetchStoryBible,
  fetchStoryBibleNodes,
  fetchStoryBibleVersion,
  fetchStoryBibleVersions,
  formatDateTime,
  messageOf,
  saveStoryBibleRevision,
  type StoryBibleManifest,
  type StoryBibleNode,
  type StoryBibleNodeType,
  type StoryBibleVersion,
} from '@/lib/api';
import {
  STORY_BIBLE_TEXT_LIMITS,
  buildStoryBibleRevisionRequest,
  buildStoryBibleTextDraft,
  canChangeStoryBibleViewContext,
  canEditStoryBibleCurrentVersion,
  canMutateStoryBibleDraft,
  canRunStoryBibleEditorAction,
  isStaleStoryBibleSaveResponse,
  isStaleStoryBibleSaveSession,
  isStoryBibleEditorLocked,
  shouldClearSubmittedStoryBibleDraft,
  shouldOfferStoryBibleReload,
  shouldResetStoryBibleEditing,
  storyBibleSaveFailureKind,
  storyBibleSaveFailureMessage,
  updateStoryBibleTextDraftNode,
  validateStoryBibleTextDraft,
  type StoryBibleSaveFailureKind,
  type StoryBibleTextDraft,
  type StoryBibleTextFieldError,
} from '@/lib/novel-story-bible-editor';
import {
  STORY_BIBLE_STRUCTURE_LIMITS,
  isStoryBibleStructureDraftDirty,
} from '@/lib/novel-story-bible-structure';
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
  reparentStoryBibleNode,
  validateStoryBibleMetadataTexts,
  type StoryBibleNewNodeFormValue,
  type StoryBibleStructureEditorError,
} from '@/lib/novel-story-bible-structure-editor';
import {
  STORY_BIBLE_READ_ONLY_NOTICE,
  formatStoryBibleMetadata,
  invalidateStoryBibleDownstreamRequests,
  isStaleStoryBibleResponse,
  isStoryBibleMissingError,
  storyBibleDigestPrefix,
  storyBibleNodeTypeLabel,
  storyBibleNodesDisplayState,
  storyBibleNodesInServerOrder,
  storyBibleParentText,
  storyBibleSelectedVersionText,
  storyBibleSourceItems,
  storyBibleVersionDetailState,
  storyBibleVersionOptionText,
  storyBibleVersionText,
  storyBibleVersionsNotice,
  storyBibleVersionsState,
  type StoryBibleDownstreamState,
} from '@/lib/novel-story-bible-view';
import { handleSessionError } from '@/lib/session-errors';
import { logoutAndRedirect, useRequireSession } from '@/lib/use-session';

const BODY_STYLE = { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } as const;

/** 节点列表行：编辑态来自草稿，只读态来自服务端节点。 */
interface StoryBibleNodeRow {
  readonly rowKey: string;
  readonly nodeKey: string;
  readonly parentKey: string | null;
  readonly ordinal: number;
  readonly nodeType: StoryBibleNodeType;
  readonly title: string;
  readonly body: string;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string | null;
}

export default function StoryBiblePage(): React.ReactElement {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const { state, refreshSession } = useRequireSession({ role: 'author' });
  const workId = params.id;

  const [manifest, setManifest] = useState<StoryBibleManifest | null>(null);
  const [manifestLoading, setManifestLoading] = useState(true);
  const [manifestError, setManifestError] = useState('');
  const [missing, setMissing] = useState(false);

  const [versions, setVersions] = useState<readonly StoryBibleVersion[]>([]);

  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [selectedManifest, setSelectedManifest] = useState<StoryBibleVersion | null>(null);

  const [nodes, setNodes] = useState<readonly StoryBibleNode[]>([]);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<StoryBibleTextDraft>([]);
  const [metadataTexts, setMetadataTexts] = useState<ReadonlyMap<string, string>>(new Map());
  const [metadataErrors, setMetadataErrors] = useState<readonly StoryBibleStructureEditorError[]>(
    [],
  );
  const [saving, setSaving] = useState(false);
  const [saveFailure, setSaveFailure] = useState<StoryBibleSaveFailureKind | null>(null);
  const [validationErrors, setValidationErrors] = useState<readonly StoryBibleTextFieldError[]>([]);
  const [newNodeForm, setNewNodeForm] = useState<StoryBibleNewNodeFormValue>(
    STORY_BIBLE_EMPTY_NEW_NODE_FORM,
  );
  const [addNodeErrors, setAddNodeErrors] = useState<readonly StoryBibleStructureEditorError[]>([]);
  const [deleteNodeErrors, setDeleteNodeErrors] = useState<{
    readonly nodeKey: string;
    readonly message: string;
  } | null>(null);
  const [moveNodeErrors, setMoveNodeErrors] = useState<{
    readonly nodeKey: string;
    readonly message: string;
  } | null>(null);
  const [reparentNodeErrors, setReparentNodeErrors] = useState<{
    readonly nodeKey: string;
    readonly message: string;
  } | null>(null);
  const [dragSourceKey, setDragSourceKey] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [dragNodeErrors, setDragNodeErrors] = useState<{
    readonly nodeKey: string;
    readonly message: string;
  } | null>(null);

  const [downstream, setDownstream] = useState<StoryBibleDownstreamState>({
    versionsLoading: true,
    selectedManifestLoading: false,
    nodesLoading: false,
    versionsFailed: false,
    selectedManifestError: '',
    nodesError: '',
  });
  const {
    versionsLoading,
    selectedManifestLoading,
    nodesLoading,
    versionsFailed,
    selectedManifestError,
    nodesError,
  } = downstream;

  const manifestSeqRef = useRef(0);
  const versionsSeqRef = useRef(0);
  const selectedSeqRef = useRef(0);
  const nodesSeqRef = useRef(0);
  const manifestControllerRef = useRef<AbortController | null>(null);
  const versionsControllerRef = useRef<AbortController | null>(null);
  const selectedControllerRef = useRef<AbortController | null>(null);
  const nodesControllerRef = useRef<AbortController | null>(null);
  const saveSeqRef = useRef(0);
  const editSessionRef = useRef(0);
  const savingRef = useRef(false);

  /** 退出编辑并让在途保存失效；切换版本 / 刷新 / 404 与保存成功都复用它。 */
  const resetEditing = useCallback((): void => {
    editSessionRef.current += 1;
    saveSeqRef.current += 1;
    savingRef.current = false;
    setEditing(false);
    setDraft([]);
    setMetadataTexts(new Map());
    setMetadataErrors([]);
    setSaving(false);
    setSaveFailure(null);
    setValidationErrors([]);
    setNewNodeForm(STORY_BIBLE_EMPTY_NEW_NODE_FORM);
    setAddNodeErrors([]);
    setDeleteNodeErrors(null);
    setMoveNodeErrors(null);
    setReparentNodeErrors(null);
    setDragSourceKey(null);
    setDragOverKey(null);
    setDragNodeErrors(null);
  }, []);

  const loadNodes = useCallback(
    async (versionNo: number): Promise<void> => {
      nodesSeqRef.current += 1;
      const seq = nodesSeqRef.current;
      nodesControllerRef.current?.abort();
      const controller = new AbortController();
      nodesControllerRef.current = controller;
      setNodes([]);
      setDownstream((previous) => ({
        ...previous,
        nodesLoading: true,
        nodesError: '',
      }));
      try {
        const result = await fetchStoryBibleNodes(workId, versionNo, {
          signal: controller.signal,
        });
        if (isStaleStoryBibleResponse(seq, nodesSeqRef.current)) {
          return;
        }
        setNodes(storyBibleNodesInServerOrder(result.nodes));
      } catch (caught) {
        if (isStaleStoryBibleResponse(seq, nodesSeqRef.current)) {
          return;
        }
        if (handleSessionError(caught, router)) {
          return;
        }
        setDownstream((previous) => ({
          ...previous,
          nodesError: messageOf(caught),
        }));
      } finally {
        if (!isStaleStoryBibleResponse(seq, nodesSeqRef.current)) {
          setDownstream((previous) => ({ ...previous, nodesLoading: false }));
        }
      }
    },
    [workId, router],
  );

  const loadVersion = useCallback(
    async (versionNo: number): Promise<void> => {
      selectedSeqRef.current += 1;
      const seq = selectedSeqRef.current;
      selectedControllerRef.current?.abort();
      const controller = new AbortController();
      selectedControllerRef.current = controller;
      setSelectedManifest(null);
      setDownstream((previous) => ({
        ...previous,
        selectedManifestLoading: true,
        selectedManifestError: '',
      }));
      try {
        const version = await fetchStoryBibleVersion(workId, versionNo, {
          signal: controller.signal,
        });
        if (isStaleStoryBibleResponse(seq, selectedSeqRef.current)) {
          return;
        }
        setSelectedManifest(version);
      } catch (caught) {
        if (isStaleStoryBibleResponse(seq, selectedSeqRef.current)) {
          return;
        }
        if (handleSessionError(caught, router)) {
          return;
        }
        setDownstream((previous) => ({
          ...previous,
          selectedManifestError: messageOf(caught),
        }));
      } finally {
        if (!isStaleStoryBibleResponse(seq, selectedSeqRef.current)) {
          setDownstream((previous) => ({ ...previous, selectedManifestLoading: false }));
        }
      }
    },
    [workId, router],
  );

  const loadVersions = useCallback(async (): Promise<void> => {
    versionsSeqRef.current += 1;
    const seq = versionsSeqRef.current;
    versionsControllerRef.current?.abort();
    const controller = new AbortController();
    versionsControllerRef.current = controller;
    setDownstream((previous) => ({
      ...previous,
      versionsLoading: true,
      versionsFailed: false,
    }));
    try {
      const list = await fetchStoryBibleVersions(workId, { signal: controller.signal });
      if (isStaleStoryBibleResponse(seq, versionsSeqRef.current)) {
        return;
      }
      setVersions(list);
      setDownstream((previous) => ({ ...previous, versionsFailed: false }));
    } catch (caught) {
      if (isStaleStoryBibleResponse(seq, versionsSeqRef.current)) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      setVersions([]);
      setDownstream((previous) => ({ ...previous, versionsFailed: true }));
    } finally {
      if (!isStaleStoryBibleResponse(seq, versionsSeqRef.current)) {
        setDownstream((previous) => ({ ...previous, versionsLoading: false }));
      }
    }
  }, [workId, router]);

  const loadManifest = useCallback(async (): Promise<void> => {
    manifestSeqRef.current += 1;
    const seq = manifestSeqRef.current;
    manifestControllerRef.current?.abort();
    const controller = new AbortController();
    manifestControllerRef.current = controller;
    // 刷新 manifest 时作废所有下游在途请求，避免旧版本响应晚到后覆盖新选择。
    versionsSeqRef.current += 1;
    versionsControllerRef.current?.abort();
    selectedSeqRef.current += 1;
    selectedControllerRef.current?.abort();
    nodesSeqRef.current += 1;
    nodesControllerRef.current?.abort();
    // abort 不是失败：三路 loading 立即归零并清掉局部错误，避免旧请求 finally 被
    // stale 跳过后留下永久 spinner；已展示的数据保留，仅 404 分支显式清空。
    setDownstream((previous) => invalidateStoryBibleDownstreamRequests(previous));
    // 刷新会重载 manifest 与节点：退出编辑并清掉草稿，避免旧会话继续提交。
    resetEditing();
    setManifestLoading(true);
    setManifestError('');
    try {
      const detail = await fetchStoryBible(workId, { signal: controller.signal });
      if (isStaleStoryBibleResponse(seq, manifestSeqRef.current)) {
        return;
      }
      setManifest(detail);
      setMissing(false);
      setSelectedVersion(detail.currentVersion);
      setSelectedManifest(detail.version);
      setDownstream((previous) => ({
        ...previous,
        selectedManifestLoading: false,
        selectedManifestError: '',
      }));
      void refreshSession();
      void loadVersions();
      void loadNodes(detail.currentVersion);
    } catch (caught) {
      if (isStaleStoryBibleResponse(seq, manifestSeqRef.current)) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      if (isStoryBibleMissingError(caught)) {
        setMissing(true);
        setManifest(null);
        setSelectedVersion(null);
        setSelectedManifest(null);
        setNodes([]);
        setVersions([]);
        setDownstream((previous) => invalidateStoryBibleDownstreamRequests(previous));
        return;
      }
      setManifestError(messageOf(caught));
    } finally {
      if (!isStaleStoryBibleResponse(seq, manifestSeqRef.current)) {
        setManifestLoading(false);
      }
    }
  }, [workId, router, refreshSession, loadVersions, loadNodes, resetEditing]);

  useEffect(() => {
    if (state.status !== 'ready') {
      return;
    }
    void loadManifest();
    return () => {
      manifestSeqRef.current += 1;
      versionsSeqRef.current += 1;
      selectedSeqRef.current += 1;
      nodesSeqRef.current += 1;
      manifestControllerRef.current?.abort();
      versionsControllerRef.current?.abort();
      selectedControllerRef.current?.abort();
      nodesControllerRef.current?.abort();
    };
  }, [state.status, loadManifest]);

  const handleSelectVersion = (value: string): void => {
    if (!canRunStoryBibleEditorAction('select-version', savingRef.current)) {
      return;
    }
    const versionNo = Number(value);
    if (!Number.isSafeInteger(versionNo) || versionNo < 1) {
      return;
    }
    if (versionNo === selectedVersion) {
      return;
    }
    resetEditing();
    setSelectedVersion(versionNo);
    void loadVersion(versionNo);
    void loadNodes(versionNo);
  };

  const handleRefresh = (): void => {
    if (!canRunStoryBibleEditorAction('refresh', savingRef.current)) {
      return;
    }
    void loadManifest();
  };

  // 保存请求在途时，返回作品与退出登录同样被锁；不依赖 disabled / aria-disabled。
  const handleBackClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (!canRunStoryBibleEditorAction('return', savingRef.current)) {
      event.preventDefault();
    }
  };

  const handleLogout = (): void => {
    if (!canRunStoryBibleEditorAction('logout', savingRef.current)) {
      return;
    }
    void logoutAndRedirect(router);
  };

  const versionsState = storyBibleVersionsState(versions.length, versionsFailed, versionsLoading);
  const versionOptions =
    versions.length > 0
      ? versions.map((version) => version.versionNo)
      : manifest === null
        ? []
        : [manifest.currentVersion];

  const activeVersion =
    selectedManifest ??
    (manifest !== null && selectedVersion === manifest.currentVersion ? manifest.version : null);

  // loading 已归零但 activeVersion 仍为空时只能判定为不可用，不能当作仍在读取。
  const versionDetailState = storyBibleVersionDetailState(
    activeVersion !== null,
    selectedManifestLoading,
    selectedManifestError !== '',
  );
  const nodesState = storyBibleNodesDisplayState(nodesLoading, nodesError !== '', nodes.length);

  // 只有当前版本且节点已成功加载时开放文本编辑；历史版本与不可用态严格只读。
  const editable =
    manifest !== null &&
    nodesState === 'ready' &&
    canEditStoryBibleCurrentVersion(selectedVersion, manifest.currentVersion);
  const draftDirty =
    editing &&
    isStoryBibleStructureEditorDirty(isStoryBibleStructureDraftDirty(draft, nodes), metadataErrors);
  // 新增表单是独立输入：未点「新增节点」前草稿不变，但同样不能在离开时静默丢失。
  const newNodeFormDirty = editing && isStoryBibleNewNodeFormDirty(newNodeForm);
  const leaveDirty = draftDirty || newNodeFormDirty;
  // 保存请求在途时，所有编辑与上下文切换入口共用同一把锁。
  const editLocked = isStoryBibleEditorLocked(saving);

  // 编辑态按草稿渲染：新增节点立即出现、删除节点立即消失；只读态仍用服务端顺序。
  const serverByKey = new Map(nodes.map((item) => [item.nodeKey, item]));
  const nodeRows: readonly StoryBibleNodeRow[] = editing
    ? draft.map((node) => ({
        rowKey: serverByKey.get(node.nodeKey)?.nodeId ?? `draft:${node.nodeKey}`,
        nodeKey: node.nodeKey,
        parentKey: node.parentKey,
        ordinal: node.ordinal,
        nodeType: node.nodeType,
        title: node.title,
        body: node.body,
        metadata: node.metadata,
        createdAt: serverByKey.get(node.nodeKey)?.createdAt ?? null,
      }))
    : nodes.map((node) => ({
        rowKey: node.nodeId,
        nodeKey: node.nodeKey,
        parentKey: node.parentKey,
        ordinal: node.ordinal,
        nodeType: node.nodeType,
        title: node.title,
        body: node.body,
        metadata: node.metadata,
        createdAt: node.createdAt,
      }));

  // 历史版本、刷新到节点未就绪或 404 时，编辑态必须退出并丢弃草稿。
  useEffect(() => {
    if (
      shouldResetStoryBibleEditing(editing, {
        missing,
        nodesReady: nodesState === 'ready',
        selectedVersion,
        currentVersion: manifest?.currentVersion ?? null,
      })
    ) {
      resetEditing();
    }
  }, [editing, missing, nodesState, selectedVersion, manifest, resetEditing]);

  const handleStartEdit = (): void => {
    if (!editable || !canRunStoryBibleEditorAction('start-edit', savingRef.current)) {
      return;
    }
    editSessionRef.current += 1;
    saveSeqRef.current += 1;
    const nextDraft = buildStoryBibleTextDraft(nodes);
    setDraft(nextDraft);
    setMetadataTexts(buildStoryBibleMetadataTexts(nextDraft));
    setMetadataErrors([]);
    setEditing(true);
    setSaveFailure(null);
    setValidationErrors([]);
    setNewNodeForm(STORY_BIBLE_EMPTY_NEW_NODE_FORM);
    setAddNodeErrors([]);
    setDeleteNodeErrors(null);
    setMoveNodeErrors(null);
    setReparentNodeErrors(null);
    setDragSourceKey(null);
    setDragOverKey(null);
    setDragNodeErrors(null);
  };

  const handleCancelEdit = (): void => {
    if (!canRunStoryBibleEditorAction('cancel-edit', savingRef.current)) {
      return;
    }
    if (leaveDirty && !window.confirm('有未保存的修改，确定放弃？')) {
      return;
    }
    resetEditing();
  };

  const handleDraftChange = (nodeKey: string, patch: { title?: string; body?: string }): void => {
    if (!canRunStoryBibleEditorAction('draft-change', savingRef.current)) {
      return;
    }
    setDraft((previous) => updateStoryBibleTextDraftNode(previous, nodeKey, patch));
  };

  const handleNodeTypeChange = (nodeKey: string, nodeType: string): void => {
    if (!canRunStoryBibleEditorAction('draft-change', savingRef.current)) {
      return;
    }
    const result = applyStoryBibleNodeTypeChange(draft, nodeKey, nodeType);
    if (result.ok) {
      setDraft(result.draft);
    }
  };

  const handleMetadataTextChange = (nodeKey: string, text: string): void => {
    if (!canRunStoryBibleEditorAction('draft-change', savingRef.current)) {
      return;
    }
    const result = applyStoryBibleNodeMetadataTextChange(draft, nodeKey, text);
    setMetadataTexts((previous) => {
      const next = new Map(previous);
      next.set(nodeKey, text);
      return next;
    });
    setMetadataErrors((previous) => [
      ...previous.filter((error) => error.nodeKey !== nodeKey),
      ...(result.ok ? [] : result.errors),
    ]);
    if (result.ok) {
      setDraft(result.draft);
    }
  };

  const handleNewNodeFormChange = (patch: Partial<StoryBibleNewNodeFormValue>): void => {
    if (!canRunStoryBibleEditorAction('draft-change', savingRef.current)) {
      return;
    }
    setNewNodeForm((previous) => ({ ...previous, ...patch }));
  };

  /**
   * 新增节点：先由 helper 计算目标父组 ordinal，再交给 G 校验；成功后草稿与
   * metadata Map 同步更新并清空表单，失败保留表单与输入，只显示固定文案。
   */
  const handleAddNode = (): void => {
    if (!canRunStoryBibleEditorAction('draft-change', savingRef.current)) {
      return;
    }
    const ordinal = nextStoryBibleSiblingOrdinal(draft, newNodeForm.parentKey);
    if (!ordinal.ok) {
      setAddNodeErrors(ordinal.errors);
      return;
    }
    const input = createStoryBibleNodeInput(newNodeForm, ordinal.ordinal);
    const result = addStoryBibleStructureNodeWithMeta(draft, metadataTexts, input);
    if (!result.ok) {
      setAddNodeErrors(result.errors);
      return;
    }
    setDraft(result.draft);
    setMetadataTexts(result.metadataTexts);
    setAddNodeErrors([]);
    setNewNodeForm(STORY_BIBLE_EMPTY_NEW_NODE_FORM);
  };

  /** 删除叶节点：草稿与 metadata Map 原子同步；失败不改动任何输入。 */
  const handleDeleteNode = (nodeKey: string): void => {
    if (!canRunStoryBibleEditorAction('draft-change', savingRef.current)) {
      return;
    }
    const result = deleteStoryBibleStructureNodeWithMeta(draft, metadataTexts, nodeKey);
    if (!result.ok) {
      setDeleteNodeErrors({ nodeKey, message: result.errors[0]?.message ?? '' });
      return;
    }
    setDraft(result.draft);
    setMetadataTexts(result.metadataTexts);
    setMetadataErrors((previous) => previous.filter((error) => error.nodeKey !== nodeKey));
    setValidationErrors((previous) => previous.filter((error) => error.nodeKey !== nodeKey));
    setDeleteNodeErrors(null);
    if (newNodeForm.parentKey === nodeKey) {
      setNewNodeForm((previous) => ({ ...previous, parentKey: null }));
    }
  };

  /**
   * 同级前移 / 后移：只换兄弟 ordinal，数组顺序、parentKey 与 metadata Map 不变；
   * 边界无操作，失败只显示固定文案。
   */
  const handleMoveNode = (nodeKey: string, direction: 'up' | 'down'): void => {
    if (!canRunStoryBibleEditorAction('draft-change', savingRef.current)) {
      return;
    }
    const result = moveStoryBibleNodeWithDirection(draft, nodeKey, direction);
    if (!result.ok) {
      setMoveNodeErrors({ nodeKey, message: result.errors[0]?.message ?? '' });
      return;
    }
    setDraft(result.draft);
    setMoveNodeErrors(null);
  };

  /**
   * 改父：只调用 G 的 reparent；同父无操作、自身 / 后代 / 环 / 不存在父由 G 拒绝，
   * 失败保留原草稿与 metadata Map，只显示固定文案。
   */
  const handleReparentNode = (nodeKey: string, parentKey: string | null): void => {
    if (!canRunStoryBibleEditorAction('draft-change', savingRef.current)) {
      return;
    }
    const result = reparentStoryBibleNode(draft, nodeKey, parentKey);
    if (!result.ok) {
      setReparentNodeErrors({ nodeKey, message: result.errors[0]?.message ?? '' });
      return;
    }
    setDraft(result.draft);
    setReparentNodeErrors(null);
  };

  /** 拖拽开始：保存中或已有拖拽源时不再接受新的拖拽。 */
  const handleDragStartNode = (nodeKey: string): void => {
    if (!canRunStoryBibleEditorAction('draft-change', savingRef.current)) {
      return;
    }
    if (dragSourceKey !== null && dragSourceKey !== nodeKey) {
      return;
    }
    setDragSourceKey(nodeKey);
    setDragNodeErrors(null);
  };

  const handleDragEndNode = (): void => {
    setDragSourceKey(null);
    setDragOverKey(null);
  };

  /** 拖拽释放：跨父组由 helper 返回固定提示，草稿与 metadata Map 不变。 */
  const handleDropNode = (targetKey: string): void => {
    const sourceKey = dragSourceKey;
    setDragSourceKey(null);
    setDragOverKey(null);
    if (sourceKey === null) {
      return;
    }
    if (!canRunStoryBibleEditorAction('draft-change', savingRef.current)) {
      return;
    }
    const result = moveStoryBibleNodeToSiblingIndex(draft, sourceKey, targetKey);
    if (!result.ok) {
      setDragNodeErrors({ nodeKey: targetKey, message: result.errors[0]?.message ?? '' });
      return;
    }
    setDraft(result.draft);
    setDragNodeErrors(null);
  };

  const handleSave = async (): Promise<void> => {
    if (!editing || manifest === null || !canRunStoryBibleEditorAction('save', savingRef.current)) {
      return;
    }
    const metadataIssues = validateStoryBibleMetadataTexts(draft, metadataTexts);
    if (metadataIssues.length > 0) {
      setSaveFailure('validation');
      setMetadataErrors(metadataIssues);
      return;
    }
    const errors = validateStoryBibleTextDraft(draft);
    if (errors.length > 0) {
      setSaveFailure('validation');
      setValidationErrors(errors);
      return;
    }
    // 提交快照：成功时只清理这份草稿；全锁下请求期间不会产生新输入。
    const submittedDraft = draft;
    savingRef.current = true;
    saveSeqRef.current += 1;
    const seq = saveSeqRef.current;
    const session = editSessionRef.current;
    setSaving(true);
    setSaveFailure(null);
    setValidationErrors([]);
    try {
      await saveStoryBibleRevision(
        workId,
        buildStoryBibleRevisionRequest(manifest.currentVersion, draft),
      );
      if (
        isStaleStoryBibleSaveResponse(seq, saveSeqRef.current) ||
        isStaleStoryBibleSaveSession(session, editSessionRef.current)
      ) {
        return;
      }
      setDraft((current) =>
        shouldClearSubmittedStoryBibleDraft(current, submittedDraft) ? [] : current,
      );
      resetEditing();
      void loadManifest();
    } catch (caught) {
      if (
        isStaleStoryBibleSaveResponse(seq, saveSeqRef.current) ||
        isStaleStoryBibleSaveSession(session, editSessionRef.current)
      ) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      setSaveFailure(storyBibleSaveFailureKind(caught));
      setValidationErrors(validateStoryBibleTextDraft(draft));
    } finally {
      if (
        seq === saveSeqRef.current &&
        !isStaleStoryBibleSaveSession(session, editSessionRef.current)
      ) {
        savingRef.current = false;
        setSaving(false);
      }
    }
  };

  const handleReloadLatest = (): void => {
    if (!window.confirm('载入最新版本会丢弃当前草稿，确定继续？')) {
      return;
    }
    resetEditing();
    void loadManifest();
  };

  // 编辑中的未保存改动（含新增表单输入）需要浏览器级离开确认。
  useEffect(() => {
    if (!leaveDirty) {
      return;
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [leaveDirty]);

  const validationMessageFor = (nodeKey: string, field: 'title' | 'body'): string | undefined =>
    validationErrors.find((error) => error.nodeKey === nodeKey && error.field === field)?.message;

  const metadataMessageFor = (nodeKey: string): string | undefined =>
    metadataErrors.find((error) => error.nodeKey === nodeKey)?.message;

  if (state.status === 'loading') {
    return (
      <main className="page">
        <p className="hint" role="status">
          正在加载…
        </p>
      </main>
    );
  }

  return (
    <main className="page">
      <div className="toolbar">
        <div>
          <Link
            href={`/works/${workId}`}
            className="back-link"
            onClick={handleBackClick}
            aria-disabled={!canChangeStoryBibleViewContext(saving)}
            data-testid="back-to-work"
          >
            ← 返回作品
          </Link>
          <h1>
            Story Bible
            {manifest === null ? '' : ` · 版本 v${manifest.currentVersion}`}
          </h1>
        </div>
        <div>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleRefresh}
            disabled={manifestLoading || !canChangeStoryBibleViewContext(saving)}
            data-testid="story-bible-refresh"
          >
            刷新
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleLogout}
            disabled={!canChangeStoryBibleViewContext(saving)}
            data-testid="logout"
          >
            退出登录
          </button>
        </div>
      </div>

      <p className="hint" data-testid="story-bible-readonly">
        {editable || editing
          ? '当前版本可编辑标题、正文、类型与 Metadata，并可新增节点、删除无子节点的节点；历史版本只读。移动与改父将在后续卡开放。'
          : STORY_BIBLE_READ_ONLY_NOTICE}
      </p>

      {missing ? (
        <div className="card" data-testid="story-bible-missing">
          <h2>尚未生成故事设定集</h2>
          <p className="hint">该作品尚未生成故事设定集。</p>
          <Link href={`/works/${workId}`} className="btn-secondary">
            返回作品
          </Link>
        </div>
      ) : null}

      {manifestError === '' ? null : (
        <div className="card">
          <p className="alert alert--error" role="alert" data-testid="story-bible-error">
            {manifestError}
          </p>
          <p className="hint">请稍后重试，或返回作品页。</p>
        </div>
      )}

      {manifestLoading && manifest === null ? (
        <p className="hint" role="status">
          正在读取故事设定集…
        </p>
      ) : null}

      {manifest === null || missing ? null : (
        <>
          <div className="card">
            <h2>版本信息</h2>
            <dl className="kv">
              <dt>当前版本</dt>
              <dd data-testid="story-bible-current-version">v{manifest.currentVersion}</dd>
              <dt>查看版本</dt>
              <dd data-testid="story-bible-selected-version">
                {selectedVersion === null
                  ? '—'
                  : storyBibleSelectedVersionText(selectedVersion, manifest.currentVersion)}
              </dd>
              <dt>更新时间</dt>
              <dd>{formatDateTime(manifest.updatedAt)}</dd>
              <dt>来源摘要</dt>
              <dd>
                {versionDetailState === 'loading' ? (
                  <span className="hint" role="status">
                    正在读取版本信息…
                  </span>
                ) : versionDetailState === 'unavailable' ? (
                  <span className="hint" data-testid="story-bible-version-unavailable">
                    版本信息暂不可用
                  </span>
                ) : activeVersion === null ? null : (
                  <>
                    <code data-testid="story-bible-digest">
                      {storyBibleDigestPrefix(activeVersion.sourceDigest)}
                    </code>
                    <details>
                      <summary className="hint">查看完整摘要</summary>
                      <code style={{ wordBreak: 'break-all' }}>{activeVersion.sourceDigest}</code>
                    </details>
                  </>
                )}
              </dd>
              <dt>来源</dt>
              <dd>
                {versionDetailState === 'loading' ? (
                  <span className="hint" role="status">
                    正在读取版本信息…
                  </span>
                ) : versionDetailState === 'unavailable' ? (
                  <span className="hint" data-testid="story-bible-sources-unavailable">
                    版本信息暂不可用
                  </span>
                ) : activeVersion === null ? null : (
                  <ul className="kv-list" data-testid="story-bible-sources">
                    {storyBibleSourceItems(activeVersion.sources).map((item) => (
                      <li key={item.key}>
                        <strong>{item.label}</strong>
                        <span className="hint"> {item.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </dl>
            {selectedManifestError === '' ? null : (
              <p
                className="alert alert--error"
                role="alert"
                data-testid="story-bible-version-error"
              >
                {selectedManifestError}
              </p>
            )}
            {versionDetailState === 'unavailable' && selectedVersion !== null ? (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void loadVersion(selectedVersion)}
              >
                重试读取版本
              </button>
            ) : null}
          </div>

          <div className="card">
            <h2>版本历史</h2>
            {versionOptions.length === 0 ? (
              <p className="hint">暂无可用版本。</p>
            ) : (
              <label className="hint">
                选择版本{' '}
                <select
                  value={selectedVersion ?? manifest.currentVersion}
                  onChange={(event) => handleSelectVersion(event.target.value)}
                  disabled={versionsFailed || !canChangeStoryBibleViewContext(saving)}
                  data-testid="story-bible-version-select"
                >
                  {versionOptions.map((versionNo) => (
                    <option key={versionNo} value={versionNo}>
                      {storyBibleVersionOptionText(versionNo, manifest.currentVersion)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {versionsState === 'ready' ? (
              <p className="hint">
                {storyBibleVersionText(manifest.currentVersion, manifest.currentVersion)}
                ；历史版本共 {Math.max(versions.length - 1, 0)} 个。
              </p>
            ) : (
              <p
                className={versionsState === 'unavailable' ? 'alert alert--error' : 'hint'}
                role={versionsState === 'loading' ? 'status' : undefined}
                data-testid="story-bible-versions-notice"
              >
                {storyBibleVersionsNotice(versionsState)}
              </p>
            )}
            {versionsState === 'unavailable' ? (
              <button type="button" className="btn-secondary" onClick={() => void loadVersions()}>
                重试版本列表
              </button>
            ) : null}
          </div>

          <div className="card">
            <h2>节点（{nodeRows.length}）</h2>
            <div className="toolbar" data-testid="story-bible-editor-toolbar">
              {editing ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleSave()}
                    disabled={
                      !canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)
                    }
                    data-testid="story-bible-save"
                  >
                    {saving ? '保存中…' : '保存'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleCancelEdit}
                    disabled={editLocked}
                    data-testid="story-bible-cancel-edit"
                  >
                    取消编辑
                  </button>
                </>
              ) : editable ? (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleStartEdit}
                  data-testid="story-bible-edit"
                >
                  编辑文本
                </button>
              ) : null}
            </div>
            {editing ? (
              <div className="card card--inner" data-testid="story-bible-add-node-form">
                <h3>新增节点</h3>
                <dl className="kv">
                  <dt>类型</dt>
                  <dd>
                    <select
                      value={newNodeForm.nodeType}
                      disabled={!canMutateStoryBibleDraft(saving)}
                      onChange={(event) =>
                        handleNewNodeFormChange({ nodeType: event.target.value })
                      }
                      data-testid="story-bible-add-node-type"
                    >
                      {STORY_BIBLE_NODE_TYPE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </dd>
                  <dt>Key</dt>
                  <dd>
                    <input
                      type="text"
                      value={newNodeForm.nodeKey}
                      maxLength={STORY_BIBLE_STRUCTURE_LIMITS.nodeKey}
                      disabled={!canMutateStoryBibleDraft(saving)}
                      onChange={(event) => handleNewNodeFormChange({ nodeKey: event.target.value })}
                      style={{ width: '100%' }}
                      data-testid="story-bible-add-node-key"
                    />
                  </dd>
                  <dt>父节点</dt>
                  <dd>
                    <select
                      value={newNodeForm.parentKey ?? ''}
                      disabled={!canMutateStoryBibleDraft(saving)}
                      onChange={(event) =>
                        handleNewNodeFormChange({
                          parentKey: event.target.value === '' ? null : event.target.value,
                        })
                      }
                      data-testid="story-bible-add-node-parent"
                    >
                      <option value="">（根节点）</option>
                      {draft.map((node) => (
                        <option key={node.nodeKey} value={node.nodeKey}>
                          {node.nodeKey}
                        </option>
                      ))}
                    </select>
                  </dd>
                  <dt>标题</dt>
                  <dd>
                    <input
                      type="text"
                      value={newNodeForm.title}
                      maxLength={STORY_BIBLE_TEXT_LIMITS.title}
                      disabled={!canMutateStoryBibleDraft(saving)}
                      onChange={(event) => handleNewNodeFormChange({ title: event.target.value })}
                      style={{ width: '100%' }}
                      data-testid="story-bible-add-node-title"
                    />
                  </dd>
                  <dt>正文</dt>
                  <dd>
                    <textarea
                      value={newNodeForm.body}
                      maxLength={STORY_BIBLE_TEXT_LIMITS.body}
                      rows={6}
                      disabled={!canMutateStoryBibleDraft(saving)}
                      onChange={(event) => handleNewNodeFormChange({ body: event.target.value })}
                      style={{ width: '100%', fontFamily: 'inherit' }}
                      data-testid="story-bible-add-node-body"
                    />
                  </dd>
                </dl>
                <button
                  type="button"
                  onClick={handleAddNode}
                  disabled={!canMutateStoryBibleDraft(saving)}
                  data-testid="story-bible-add-node-submit"
                >
                  新增节点
                </button>
                {addNodeErrors.length === 0 ? null : (
                  <div
                    className="alert alert--error"
                    role="alert"
                    data-testid="story-bible-add-node-error"
                  >
                    <ul>
                      {addNodeErrors.map((error) => (
                        <li key={`${error.code}:${error.nodeKey}:${error.field ?? ''}`}>
                          {error.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : null}
            {saveFailure === null ? null : (
              <div className="alert alert--error" role="alert" data-testid="story-bible-save-error">
                <p>{storyBibleSaveFailureMessage(saveFailure)}</p>
                {shouldOfferStoryBibleReload(saveFailure) ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleReloadLatest}
                    data-testid="story-bible-reload-latest"
                  >
                    载入最新版本
                  </button>
                ) : null}
              </div>
            )}
            {nodesState === 'loading' ? (
              <p className="hint" role="status">
                正在读取节点…
              </p>
            ) : null}
            {nodesState === 'unavailable' ? (
              <>
                <p className="hint" data-testid="story-bible-nodes-unavailable">
                  节点暂不可用
                </p>
                {nodesError === '' ? null : (
                  <p
                    className="alert alert--error"
                    role="alert"
                    data-testid="story-bible-nodes-error"
                  >
                    {nodesError}
                  </p>
                )}
                {selectedVersion === null ? null : (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void loadNodes(selectedVersion)}
                  >
                    重试读取节点
                  </button>
                )}
              </>
            ) : null}
            {nodeRows.map((row) => {
              const metadataTextValue =
                metadataTexts.get(row.nodeKey) ?? formatStoryBibleMetadataText(row.metadata);
              return (
                <article
                  key={row.rowKey}
                  className="card card--inner"
                  data-testid="story-bible-node"
                  data-drop-allowed={
                    editing &&
                    dragSourceKey !== null &&
                    canDropStoryBibleNode(draft, dragSourceKey, row.nodeKey)
                      ? 'true'
                      : 'false'
                  }
                  onDragOver={(event) => {
                    if (!editing || dragSourceKey === null) {
                      return;
                    }
                    event.preventDefault();
                    if (dragOverKey !== row.nodeKey) {
                      setDragOverKey(row.nodeKey);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverKey === row.nodeKey) {
                      setDragOverKey(null);
                    }
                  }}
                  onDrop={(event) => {
                    if (!editing || dragSourceKey === null) {
                      return;
                    }
                    event.preventDefault();
                    handleDropNode(row.nodeKey);
                  }}
                  style={
                    dragSourceKey !== null &&
                    dragOverKey === row.nodeKey &&
                    canDropStoryBibleNode(draft, dragSourceKey, row.nodeKey)
                      ? { outline: '2px dashed #8a8a8a' }
                      : undefined
                  }
                >
                  <h3>
                    {storyBibleNodeTypeLabel(row.nodeType)} · {row.title}
                  </h3>
                  {editing ? (
                    <div>
                      <span
                        draggable={canMutateStoryBibleDraft(saving)}
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = 'move';
                          handleDragStartNode(row.nodeKey);
                        }}
                        onDragEnd={handleDragEndNode}
                        className="hint"
                        style={{ cursor: 'grab', userSelect: 'none' }}
                        data-testid={`story-bible-drag-${row.nodeKey}`}
                      >
                        ⠿ 拖拽
                      </span>{' '}
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => handleMoveNode(row.nodeKey, 'up')}
                        disabled={
                          !canMutateStoryBibleDraft(saving) ||
                          !canMoveStoryBibleNodeInDirection(draft, row.nodeKey, 'up')
                        }
                        data-testid={`story-bible-move-up-${row.nodeKey}`}
                      >
                        上移
                      </button>{' '}
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => handleMoveNode(row.nodeKey, 'down')}
                        disabled={
                          !canMutateStoryBibleDraft(saving) ||
                          !canMoveStoryBibleNodeInDirection(draft, row.nodeKey, 'down')
                        }
                        data-testid={`story-bible-move-down-${row.nodeKey}`}
                      >
                        下移
                      </button>{' '}
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => handleDeleteNode(row.nodeKey)}
                        disabled={!canMutateStoryBibleDraft(saving)}
                        data-testid={`story-bible-delete-node-${row.nodeKey}`}
                      >
                        删除节点
                      </button>
                      {moveNodeErrors?.nodeKey === row.nodeKey ? (
                        <p
                          className="alert alert--error"
                          role="alert"
                          data-testid={`story-bible-move-error-${row.nodeKey}`}
                        >
                          {moveNodeErrors.message}
                        </p>
                      ) : null}
                      {deleteNodeErrors?.nodeKey === row.nodeKey ? (
                        <p
                          className="alert alert--error"
                          role="alert"
                          data-testid={`story-bible-delete-error-${row.nodeKey}`}
                        >
                          {deleteNodeErrors.message}
                        </p>
                      ) : null}
                      {dragNodeErrors?.nodeKey === row.nodeKey ? (
                        <p
                          className="alert alert--error"
                          role="alert"
                          data-testid={`story-bible-drag-error-${row.nodeKey}`}
                        >
                          {dragNodeErrors.message}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <dl className="kv">
                    <dt>类型</dt>
                    <dd>
                      {editing ? (
                        <select
                          value={row.nodeType}
                          disabled={!canMutateStoryBibleDraft(saving)}
                          onChange={(event) =>
                            handleNodeTypeChange(row.nodeKey, event.target.value)
                          }
                          data-testid={`story-bible-node-type-${row.nodeKey}`}
                        >
                          {STORY_BIBLE_NODE_TYPE_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <>
                          {storyBibleNodeTypeLabel(row.nodeType)}
                          <span className="hint">（{row.nodeType}）</span>
                        </>
                      )}
                    </dd>
                    <dt>Key</dt>
                    <dd>
                      <code>{row.nodeKey}</code>
                    </dd>
                    <dt>父节点</dt>
                    <dd>
                      {editing ? (
                        <>
                          <select
                            value={row.parentKey ?? ''}
                            disabled={!canMutateStoryBibleDraft(saving)}
                            onChange={(event) =>
                              handleReparentNode(
                                row.nodeKey,
                                event.target.value === '' ? null : event.target.value,
                              )
                            }
                            data-testid={`story-bible-parent-select-${row.nodeKey}`}
                          >
                            <option value="">（根节点）</option>
                            {draft
                              .filter((node) => node.nodeKey.trim() !== row.nodeKey.trim())
                              .map((node) => (
                                <option key={node.nodeKey} value={node.nodeKey}>
                                  {node.nodeKey} · {node.title}
                                </option>
                              ))}
                          </select>
                          {reparentNodeErrors?.nodeKey === row.nodeKey ? (
                            <p
                              className="alert alert--error"
                              role="alert"
                              data-testid={`story-bible-reparent-error-${row.nodeKey}`}
                            >
                              {reparentNodeErrors.message}
                            </p>
                          ) : null}
                        </>
                      ) : (
                        storyBibleParentText(row.parentKey)
                      )}
                    </dd>
                    <dt>排序</dt>
                    <dd>{row.ordinal}</dd>
                    <dt>标题</dt>
                    <dd>
                      {editing ? (
                        <>
                          <input
                            type="text"
                            value={row.title}
                            maxLength={STORY_BIBLE_TEXT_LIMITS.title}
                            disabled={!canMutateStoryBibleDraft(saving)}
                            onChange={(event) =>
                              handleDraftChange(row.nodeKey, { title: event.target.value })
                            }
                            style={{ width: '100%' }}
                            data-testid={`story-bible-title-input-${row.nodeKey}`}
                          />
                          {validationMessageFor(row.nodeKey, 'title') === undefined ? null : (
                            <p className="alert alert--error" role="alert">
                              {validationMessageFor(row.nodeKey, 'title')}
                            </p>
                          )}
                        </>
                      ) : (
                        row.title
                      )}
                    </dd>
                    <dt>正文</dt>
                    <dd>
                      {editing ? (
                        <>
                          <textarea
                            value={row.body}
                            maxLength={STORY_BIBLE_TEXT_LIMITS.body}
                            rows={8}
                            disabled={!canMutateStoryBibleDraft(saving)}
                            onChange={(event) =>
                              handleDraftChange(row.nodeKey, { body: event.target.value })
                            }
                            style={{ width: '100%', fontFamily: 'inherit' }}
                            data-testid={`story-bible-body-input-${row.nodeKey}`}
                          />
                          {validationMessageFor(row.nodeKey, 'body') === undefined ? null : (
                            <p className="alert alert--error" role="alert">
                              {validationMessageFor(row.nodeKey, 'body')}
                            </p>
                          )}
                        </>
                      ) : (
                        <p style={BODY_STYLE}>{row.body}</p>
                      )}
                    </dd>
                    <dt>Metadata</dt>
                    <dd>
                      {editing ? (
                        <>
                          <textarea
                            value={metadataTextValue}
                            rows={6}
                            spellCheck={false}
                            disabled={!canMutateStoryBibleDraft(saving)}
                            onChange={(event) =>
                              handleMetadataTextChange(row.nodeKey, event.target.value)
                            }
                            style={{ width: '100%', fontFamily: 'monospace' }}
                            data-testid={`story-bible-metadata-input-${row.nodeKey}`}
                          />
                          {metadataMessageFor(row.nodeKey) === undefined ? null : (
                            <p
                              className="alert alert--error"
                              role="alert"
                              data-testid={`story-bible-metadata-error-${row.nodeKey}`}
                            >
                              {metadataMessageFor(row.nodeKey)}
                            </p>
                          )}
                        </>
                      ) : (
                        <pre style={{ ...BODY_STYLE, margin: 0 }}>
                          {formatStoryBibleMetadata(row.metadata)}
                        </pre>
                      )}
                    </dd>
                    <dt>创建时间</dt>
                    <dd>{row.createdAt === null ? '—' : formatDateTime(row.createdAt)}</dd>
                  </dl>
                </article>
              );
            })}
          </div>
        </>
      )}
    </main>
  );
}
