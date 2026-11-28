'use client';

/**
 * 章节工作台（A1-4A / A1-4B-B / A1-4B-C）。
 *
 * 作者在这里完成：提交生成 → 查看进度/取消 → 预览候选 → 采纳 → 阅读正式正文
 * → 手工编辑 Markdown 并保存为新的 human 版本 → 对比版本差异 / 恢复历史版本 → 定稿。
 *
 * 边界：
 * - 只读正文用 `pre-wrap` 纯文本渲染，Markdown 编辑器是 textarea，
 *   全程不使用 `dangerouslySetInnerHTML`，不渲染任何用户输入的 HTML；
 * - 候选正文只在点击某个候选后才请求，避免一次加载所有长文；
 * - requestId 只存在组件内存（useRef），同一内容重复点击复用同一个 id；
 *   任务进入终态或**取消成功**后立即作废，下一次生成必定换新 id；
 * - 编辑草稿只存在组件内存：不写 URL / localStorage / sessionStorage，
 *   有未保存修改时取消需二次确认，离开页面有 beforeunload 提示；
 * - 只允许编辑**最新**正式版本：旧版本只读，不能把旧版本 id 当作 baseVersionId；
 * - 版本对比只读、按需展开；历史版本恢复只新增版本，不修改 / 删除旧版本；
 * - 定稿只锁定当前最新正式版本；定稿后生成 / 采纳 / 恢复被拒绝，
 *   人工保存 revision 会回到待定稿，需要重新定稿；
 * - 仍不提供撤销定稿与版本删除。
 */

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ConfirmDialog } from '@/components/confirm-dialog';
import {
  ApiError,
  adoptChapterCandidate,
  cancelGenerationTask,
  commitContinuityRevisionCandidate,
  decideChapterFactFromApi,
  extractChapterFactsFromApi,
  fetchChapter,
  fetchChapterCandidate,
  fetchChapterFacts,
  fetchChapterReview,
  fetchChapterVersion,
  fetchChapterVersionDiff,
  fetchChapterVersionSummary,
  fetchChapterVersions,
  createContinuityRevisionCandidate,
  fetchContinuityReview,
  fetchContinuityRevisionCandidate,
  fetchGenerationTask,
  fetchWork,
  finalizeChapter,
  formatDateTime,
  messageOf,
  requestContinuityReview,
  restoreChapterVersion,
  saveContinuityIssueDisposition,
  saveHumanChapterVersion,
  startChapterGeneration,
  type ChapterCandidateDetail,
  type ChapterDetail,
  type ChapterFactDecisionValue,
  type ChapterFactListPage,
  type ChapterReviewView,
  type ChapterSummaryRecord,
  type ChapterVersionDetail,
  type ChapterVersionDiff,
  type ChapterVersionListItem,
  type ContinuityReviewView,
  type WorkDetail,
} from '@/lib/api';
import {
  defaultDiffSelection,
  diffLineClass,
  diffLineLabel,
  diffStatsLabel,
  diffVersionLabel,
  isIdenticalDiff,
  lineNoPlaceholder,
  restoreConfirmMessage,
  restoredNotice,
} from '@/lib/chapter-diff-view';
import {
  FACT_DECISION_NOT_FINALIZED_HINT,
  FACT_DECISION_RECORDED_NOTE,
  FACT_DECISION_RECORDING_LABEL,
  factDecisionBadgeClass,
  factDecisionErrorText,
  factDecisionTimeLabel,
  factDecisionView,
} from '@/lib/chapter-fact-decision';
import {
  MAX_CHAPTER_TARGET_WORDS,
  MIN_CHAPTER_TARGET_WORDS,
  canGenerateChapter,
  chapterStatusLabel,
  clampChapterTargetWords,
  displayPlan,
  generationNotice,
  isTerminalTaskStatus,
  nextPollDelay,
  shouldPollTask,
  taskProgressLabel,
  taskStatusLabel,
  taskStepLabelForStatus,
  versionSourceLabel,
  type WorkbenchNotice,
} from '@/lib/chapter-workbench';
import {
  MAX_HUMAN_CONTENT_CHARS,
  canEditSelectedVersion,
  draftMetrics,
  editorErrorNotice,
  editorMetricsLabel,
  editorTarget,
  SENTINEL_STATE_KEY,
  backStepsToLeave,
  hasEarlierEntry,
  isDraftDirty,
  leaveConfirmLabel,
  leaveConfirmMessage,
  needsReloadConfirmation,
  pendingLeaveFor,
  sentinelTransition,
  type EditorErrorNotice,
  type LeaveKind,
  type PendingLeave,
} from '@/lib/chapter-editor';
import {
  FACT_FILTER_ALL,
  FACT_FILTER_OPTIONS,
  canExtractFacts,
  factExtractErrorText,
  factExtractNotice,
  factFilterQuery,
  factRefLabels,
  factTypeLabel,
  factsEmptyView,
  factsExtractHint,
  factsTotalLabel,
  factsTruncatedNotice,
  isCurrentFactRequest,
  type FactsLoadState,
} from '@/lib/chapter-facts-panel';
import {
  isCurrentSummaryRequest,
  summaryBodyText,
  summaryMetaLabel,
  summaryPanelView,
  type SummaryLoadState,
} from '@/lib/chapter-summary-panel';
import {
  nextReviewPollDelay,
  reviewCountsLabel,
  reviewPanelView,
  reviewSeverityLabel,
  reviewSeverityTone,
  reviewTypeLabel,
  shouldPollReview,
  type ReviewLoadState,
} from '@/lib/chapter-review-panel';
import {
  CONTINUITY_MEMORY_TRUNCATED_TEXT,
  CONTINUITY_POLL_INITIAL_DELAY,
  CONTINUITY_RUN_MISSING_TEXT,
  canRequestContinuityReview,
  continuityIssueDispositionActions,
  continuityIssueDispositionFailure,
  continuityIssueDispositionTarget,
  continuityReviewEnqueueControl,
  continuityReviewEnqueueFailure,
  continuityReviewPanelView,
  continuityReviewPollingAction,
  isStaleContinuityReviewRequest,
  nextContinuityReviewPollDelay,
  shouldPollContinuityReview,
  type ContinuityIssueDispositionFailureKind,
  type ContinuityReviewPanelState,
} from '@/lib/continuity-review-panel';
import {
  CONTINUITY_REVISION_COMMIT_CONFIRM_LABEL,
  CONTINUITY_REVISION_COMMIT_DIALOG_TITLE,
  CONTINUITY_REVISION_COMMIT_MESSAGE,
  CONTINUITY_REVISION_COMMIT_NOTE,
  CONTINUITY_REVISION_IDLE_ENTRY,
  CONTINUITY_REVISION_READ_ERROR_TEXT,
  CONTINUITY_REVISION_RELOAD_LABEL,
  canCommitContinuityRevision,
  canGenerateContinuityRevision,
  continuityRevisionCandidateControl,
  continuityRevisionCandidateFailure,
  continuityRevisionCandidateView,
  continuityRevisionCommitControl,
  continuityRevisionCommitFailure,
  continuityRevisionCommitSuccessText,
  continuityRevisionReadStateForError,
  type ContinuityRevisionReadEntry,
} from '@/lib/continuity-revision-candidate-view';
import { handleSessionError } from '@/lib/session-errors';
import { logoutAndRedirect, useRequireSession } from '@/lib/use-session';

export default function ChapterWorkbenchPage(): React.ReactElement {
  const router = useRouter();
  const params = useParams<{ id: string; chapterId: string }>();
  const { state, refreshSession } = useRequireSession({ role: 'author' });
  const workId = params.id;
  const chapterId = params.chapterId;

  const [work, setWork] = useState<WorkDetail | null>(null);
  const [detail, setDetail] = useState<ChapterDetail | null>(null);
  const [versions, setVersions] = useState<readonly ChapterVersionListItem[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<ChapterVersionDetail | null>(null);
  const [versionLoading, setVersionLoading] = useState(false);

  // 版本摘要（A2-D-E）：只读、按 versionId 读取；状态全在组件内存。
  const [versionSummary, setVersionSummary] = useState<ChapterSummaryRecord | null>(null);
  const [summaryState, setSummaryState] = useState<SummaryLoadState>('idle');
  const [summaryError, setSummaryError] = useState('');
  /**
   * 摘要请求的单调序号（请求身份）。
   *
   * 版本 id 不足以区分"同一版本重新读取"与"v2 → v1 → v2 切回"：
   * 两种情况都会得到相同 versionId，旧请求晚返回就会覆盖新状态。
   * 每次加载 / 切换 / 手动重试都自增，只有最新序号可以写 summary / error / loading。
   */
  const summarySeqRef = useRef(0);
  const summaryAbortRef = useRef<AbortController | null>(null);

  // 连续性事实（A2-E）：只读候选列表 + 显式提取；状态全在组件内存，不写存储。
  const [factFilter, setFactFilter] = useState<string>(FACT_FILTER_ALL);
  const [factPage, setFactPage] = useState<ChapterFactListPage | null>(null);
  const [factsState, setFactsState] = useState<FactsLoadState>('idle');
  const [factsError, setFactsError] = useState('');
  /** 「全部」过滤下的总数：用于区分"没有任何候选"与"当前筛选为空"。 */
  const [factsAllTotal, setFactsAllTotal] = useState<number | null>(null);
  /**
   * 事实列表请求的单调序号（请求身份）。
   *
   * 过滤值不足以区分新旧请求：「人物状态 → 全部 → 人物状态」首尾参数相同，
   * 只有序号能识别谁才是当前请求。旧响应完全静默，不写列表 / 错误 / loading。
   */
  const factSeqRef = useRef(0);
  const [extractingFacts, setExtractingFacts] = useState(false);
  const [factExtractError, setFactExtractError] = useState('');
  const [factExtractNoticeText, setFactExtractNoticeText] = useState('');

  /**
   * 事实候选决策（A2-F-C）：只记录作者的决定，不写回任何实体 / 物品事件。
   *
   * - 每条候选**独立** in-flight：一条在提交不影响其它候选；
   * - in-flight 用 **ref** 判定（不是 state）：state 更新是异步的，
   *   同一个 tick 内的两次点击会在 state 生效前再发一次请求。
   */
  const factDecisionInFlightRef = useRef<Set<string>>(new Set());
  /** 提交中的候选 id → 正在提交的决定（用于禁用按钮与「记录中…」文案）。 */
  const [factDecisionPending, setFactDecisionPending] = useState<
    Readonly<Record<string, ChapterFactDecisionValue>>
  >({});
  /** 每条候选各自的失败提示：只影响当前候选，不清空列表、不覆盖提取提示。 */
  const [factDecisionErrors, setFactDecisionErrors] = useState<Readonly<Record<string, string>>>(
    {},
  );
  /**
   * 事实列表的**版本身份**：每次发起列表读取自增。
   *
   * 决定请求发出时记下当时的版本；响应回来时若版本已变（期间切换了筛选
   * 或重新读取过列表），这次响应就**完全静默**——不写决定、不写错误，
   * 避免旧响应覆盖新列表。当前列表来自服务端，本身就是权威。
   */
  const factListVersionRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [targetWords, setTargetWords] = useState('3000');
  const [tone, setTone] = useState('');
  const [pointOfView, setPointOfView] = useState('');
  const [pacing, setPacing] = useState('');
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');

  const [selectedCandidate, setSelectedCandidate] = useState<ChapterCandidateDetail | null>(null);
  const [candidateLoadingId, setCandidateLoadingId] = useState<string | null>(null);
  const [candidateError, setCandidateError] = useState('');

  // Reviewer 结果（A2-C-E）：只读、按候选加载；状态全在组件内存，不写存储。
  const [review, setReview] = useState<ChapterReviewView | null>(null);
  const [reviewState, setReviewState] = useState<ReviewLoadState>('idle');
  const [reviewError, setReviewError] = useState('');
  /**
   * 审阅请求的单调序号（请求身份）。
   *
   * 候选 id 不足以区分"同一候选的旧请求"：切换候选后再切回会得到相同的 id，
   * 旧请求晚返回就会覆盖新状态。每次加载 / 切换 / 重新读取都自增，
   * 只有拿到最新序号的那次请求可以写 review / error / loading。
   */
  const reviewSeqRef = useRef(0);
  /** 审阅轮询的下一次间隔（1s → 2s → 5s）；换候选 / 重新读取时归零。 */
  const reviewDelayRef = useRef(1_000);

  // 连续性审阅结果（C1-D-D-D-K）：只读、按候选加载；状态全在组件内存，不写存储。
  const [continuityReview, setContinuityReview] = useState<ContinuityReviewView | null>(null);
  const [continuityState, setContinuityState] = useState<ContinuityReviewPanelState>('idle');
  const [continuityErrorCode, setContinuityErrorCode] = useState<string | null>(null);
  /**
   * 连续性审阅请求的单调序号（请求身份）。
   *
   * 候选 id 不足以区分"同一候选的旧请求"：切换候选后再切回会得到相同 id。
   * 每次加载 / 切换 / 手动重读都自增；abort 旧请求，旧序号响应完全静默。
   */
  const continuitySeqRef = useRef(0);
  const continuityAbortRef = useRef<AbortController | null>(null);
  /** 连续性审阅轮询的下一次间隔（1s → 2s → 5s）；换候选 / 手动重读 / 恢复可见时归零。 */
  const continuityDelayRef = useRef<number>(CONTINUITY_POLL_INITIAL_DELAY);
  /** 当前候选 id 的同步镜像：迟到响应靠它判断是否仍属于当前候选。 */
  const selectedCandidateIdRef = useRef<string | null>(null);

  // 显式入队（C1-D-D-D-O）：只发作者点击触发的 POST，绝不自动入队。
  const [continuityEnqueueing, setContinuityEnqueueing] = useState(false);
  const [continuityEnqueueError, setContinuityEnqueueError] = useState('');
  /**
   * 入队请求身份：单调序号 + 候选 id。
   *
   * 切换候选 / 手动重读 / 卸载都会自增序号并 abort；旧请求哪怕迟到返回，
   * 也因序号或候选不符而完全静默（不写状态、不写错误、不触发 GET）。
   */
  const continuityEnqueueSeqRef = useRef(0);
  const continuityEnqueueAbortRef = useRef<AbortController | null>(null);
  /** in-flight 用 ref 判定：同一 tick 的多次点击必须在 state 生效前就被挡住。 */
  const continuityEnqueueInFlightRef = useRef(false);

  // 逐条问题处置（C1-D-D-D-Q-C）：同 issue 在途只锁该 issue；错误按 issue 局部。
  const [continuityDispositionIssueIds, setContinuityDispositionIssueIds] = useState<
    readonly string[]
  >([]);
  const [continuityDispositionErrors, setContinuityDispositionErrors] = useState<
    Readonly<
      Record<
        string,
        { readonly kind: ContinuityIssueDispositionFailureKind; readonly text: string }
      >
    >
  >({});
  /**
   * 处置请求身份：单调 epoch + 候选 id。
   *
   * 切换候选 / 重新读取 / 卸载都会自增 epoch 并 abort 全部在途请求；迟到的
   * 成功或失败响应都静默，不得写状态、不得让按钮重新出现，也不得覆盖新候选。
   */
  const continuityDispositionEpochRef = useRef(0);
  const continuityDispositionAbortRef = useRef<Set<AbortController>>(new Set());
  const continuityDispositionInFlightRef = useRef<Set<string>>(new Set());

  // 逐条修订候选（C1-D-D-D-R-D）：只读读取 + 作者显式生成；状态按 issue 独立。
  const [revisionCandidateEntries, setRevisionCandidateEntries] = useState<
    Readonly<Record<string, ContinuityRevisionReadEntry>>
  >({});
  const [revisionCandidateErrors, setRevisionCandidateErrors] = useState<
    Readonly<Record<string, string>>
  >({});
  const [revisionCandidateIssueIds, setRevisionCandidateIssueIds] = useState<readonly string[]>([]);
  /**
   * 修订候选请求身份：单调 epoch + 候选镜像 id。
   *
   * 切换候选 / 重新读取 continuity / 卸载都会自增 epoch 并 abort 全部在途
   * GET / POST；迟到成功或失败完全静默，不污染新的候选或新的 run。
   */
  const revisionCandidateEpochRef = useRef(0);
  const revisionCandidateAbortRef = useRef<Map<string, AbortController>>(new Map());
  /** 同 issue 同 tick 双击必须在 state 生效前挡住：用 ref 集合判定。 */
  const revisionCandidateInFlightRef = useRef<Set<string>>(new Set());
  /** 已读取候选所属的 run id：run 变化时清空全部本地状态并重新读取。 */
  const revisionCandidateRunIdRef = useRef<string | null>(null);
  /**
   * 读取状态的同步镜像。
   *
   * visibilitychange / focus 监听可能在同一渲染帧内连续触发，而 React state
   * 尚未提交；用 ref 判定「idle / 可重试」才能保证同 tick 不重复发起 GET。
   */
  const revisionCandidateEntriesRef = useRef<Readonly<Record<string, ContinuityRevisionReadEntry>>>(
    {},
  );

  // 提交为正式版本（C1-D-D-D-R-E-C）：只由作者确认触发；同 issue 在途只锁该 issue。
  /** 已打开确认弹窗的 issue id；非空时显示确认弹窗。 */
  const [revisionCommitTarget, setRevisionCommitTarget] = useState<string | null>(null);
  const [revisionCommitIssueIds, setRevisionCommitIssueIds] = useState<readonly string[]>([]);
  const [revisionCommitErrors, setRevisionCommitErrors] = useState<
    Readonly<Record<string, string>>
  >({});
  /** 成功提示同时作为「本页已提交」标记：不再显示提交按钮。 */
  const [revisionCommitNotices, setRevisionCommitNotices] = useState<
    Readonly<Record<string, string>>
  >({});
  /**
   * 提交 POST 的请求身份：与 R-D 候选 GET 的 epoch 完全隔离。
   *
   * 切换 source candidate / 重新读取 continuity / 提交成功刷新 / 卸载都会
   * 自增 epoch 并 abort 全部在途提交；迟到成功或失败完全静默。
   */
  const revisionCommitEpochRef = useRef(0);
  const revisionCommitAbortRef = useRef<Map<string, AbortController>>(new Map());
  /** 同 issue 同 tick 双击必须在 state 生效前挡住：用 ref 集合判定。 */
  const revisionCommitInFlightRef = useRef<Set<string>>(new Set());

  const [adoptTargetId, setAdoptTargetId] = useState<string | null>(null);
  const [adopting, setAdopting] = useState(false);
  const [adoptError, setAdoptError] = useState('');

  // 人工编辑器（A1-4B-B）：草稿只存在组件内存，不写 URL / localStorage / sessionStorage。
  const [editor, setEditor] = useState<{
    readonly baseVersionId: string | null;
    readonly baseline: string;
    readonly versionNo: number | null;
  } | null>(null);
  const [draft, setDraft] = useState('');
  const [savingVersion, setSavingVersion] = useState(false);
  const [editorError, setEditorError] = useState<EditorErrorNotice | null>(null);
  const [closingEditor, setClosingEditor] = useState(false);
  const [reloadingLatest, setReloadingLatest] = useState(false);
  // 应用内离开保护：Link / 浏览器后退 / 退出登录都不会触发 beforeunload。
  const [pendingLeave, setPendingLeave] = useState<PendingLeave | null>(null);
  const [reloadConfirm, setReloadConfirm] = useState(false);
  /** 当前是否压着后退哨兵（0 / 1）。释放必须抵消这次 pushState。 */
  const sentinelRef = useRef(0);
  /** 压哨兵**之前**的历史条目数：用来判断前面还有没有真实页面可退。 */
  const baseHistoryLengthRef = useRef(0);
  /** 当前的 popstate 监听（释放哨兵时先摘掉，避免自己拦自己）。 */
  const guardListenerRef = useRef<(() => void) | null>(null);
  /** 已确认的离开正在执行：期间任何 popstate 都不再弹窗。 */
  const leavingRef = useRef(false);

  // 版本对比（A1-4B-C-B）：默认折叠，展开后才请求 diff；只读，不改选中版本 / 编辑器。
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareFromId, setCompareFromId] = useState('');
  const [compareToId, setCompareToId] = useState('');
  const [compareDiff, setCompareDiff] = useState<ChapterVersionDiff | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<ApiError | null>(null);
  /**
   * diff 请求的单调序号（请求身份）。
   *
   * 选择器组合**不是**请求身份：收起后再展开会产生完全相同的 from/to，
   * 仅靠它无法区分"相同选择器的旧请求"和"当前请求"。
   * 每次展开 / 切换 / 收起都自增，只有拿到最新序号的那次请求可以落盘；
   * 旧请求（哪怕先发后到）必须完全静默，也不能提前关闭 loading。
   */
  const compareRequestSeqRef = useRef(0);
  // 历史版本恢复（A1-4B-C-B）
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<ApiError | null>(null);
  // 章节定稿（A1-4B-C-C）
  const [finalizeConfirmOpen, setFinalizeConfirmOpen] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeError, setFinalizeError] = useState<ApiError | null>(null);

  const targetInitialized = useRef(false);
  const selectedVersionIdRef = useRef<string | null>(null);
  const requestIdRef = useRef<{ readonly key: string; readonly id: string } | null>(null);
  const pollDelayRef = useRef(1_000);

  /**
   * 读取所选版本的摘要（A2-D-E）。
   *
   * 失败只影响摘要卡片：不关闭编辑器、不清空草稿、不改所选版本与正文。
   * 旧请求（序号已过期）完全静默，并中止在途 fetch。
   */
  const loadVersionSummary = useCallback(
    async (versionId: string): Promise<void> => {
      const seq = ++summarySeqRef.current;
      summaryAbortRef.current?.abort();
      const controller = new AbortController();
      summaryAbortRef.current = controller;
      setVersionSummary(null);
      setSummaryState('loading');
      setSummaryError('');
      try {
        const next = await fetchChapterVersionSummary(workId, chapterId, versionId, {
          signal: controller.signal,
        });
        if (!isCurrentSummaryRequest(seq, summarySeqRef.current)) {
          return;
        }
        setVersionSummary(next);
        setSummaryState('ready');
      } catch (caught) {
        if (!isCurrentSummaryRequest(seq, summarySeqRef.current)) {
          return;
        }
        if (handleSessionError(caught, router)) {
          return;
        }
        if (caught instanceof ApiError && caught.code === 'SUMMARY_NOT_FOUND') {
          // 信息态：可能还在生成 / 生成失败 / 定稿时模型未配置。
          setVersionSummary(null);
          setSummaryError('');
          setSummaryState('notfound');
          return;
        }
        setVersionSummary(null);
        setSummaryError(messageOf(caught));
        setSummaryState('error');
      }
    },
    [workId, chapterId, router],
  );

  const openVersion = useCallback(
    async (versionId: string): Promise<void> => {
      setVersionLoading(true);
      try {
        const version = await fetchChapterVersion(workId, chapterId, versionId);
        setSelectedVersion(version);
        selectedVersionIdRef.current = version.id;
        // 换版本后，上一条恢复 / 定稿错误不再对应当前选择。
        setRestoreError(null);
        setFinalizeError(null);
        // 摘要按版本读取：与正文并行，不阻塞正文展示。
        void loadVersionSummary(version.id);
      } catch (caught) {
        if (handleSessionError(caught, router)) {
          return;
        }
        setLoadError(messageOf(caught));
      } finally {
        setVersionLoading(false);
      }
    },
    [workId, chapterId, router, loadVersionSummary],
  );

  /** 现在是否允许提取（章节已定稿 + 选中的是最新正式版本 + 没有在读取 / 提取中）。 */
  const canExtractFactsNow = canExtractFacts({
    chapterStatus: detail?.chapter.status ?? null,
    selectedVersionId: selectedVersion?.id ?? null,
    latestVersionId: versions[0]?.id ?? null,
    versionLoading,
    extracting: extractingFacts,
  });

  /**
   * 读取事实候选列表（A2-E）。
   *
   * - `filter` 是 `all` 或六类之一；过滤只在**服务端**做，客户端不裁剪结果；
   * - 序号过期的响应完全静默：不写列表、不写错误、不改 loading；
   * - 读取失败只影响事实区，不覆盖正文 / 版本 / 摘要 / Reviewer / 编辑器。
   */
  const loadFacts = useCallback(
    async (filter: string): Promise<void> => {
      const seq = ++factSeqRef.current;
      // 列表版本自增：此后到达的决定响应会因版本不符而被丢弃。
      factListVersionRef.current += 1;
      setFactPage(null);
      setFactsState('loading');
      setFactsError('');
      try {
        const factType = factFilterQuery(filter);
        const page = await fetchChapterFacts(
          workId,
          chapterId,
          factType === undefined ? {} : { factType },
        );
        if (!isCurrentFactRequest(seq, factSeqRef.current)) {
          return;
        }
        setFactPage(page);
        setFactsState('ready');
        if (filter === FACT_FILTER_ALL) {
          setFactsAllTotal(page.total);
        }
      } catch (caught) {
        if (!isCurrentFactRequest(seq, factSeqRef.current)) {
          return;
        }
        if (handleSessionError(caught, router)) {
          return;
        }
        setFactPage(null);
        setFactsError(messageOf(caught));
        setFactsState('error');
      }
    },
    [workId, chapterId, router],
  );

  /** 切换过滤：先改选中态，再按新值请求（不等待上一次响应）。 */
  const applyFactFilter = useCallback(
    (next: string): void => {
      setFactFilter(next);
      void loadFacts(next);
    },
    [loadFacts],
  );

  /**
   * 显式触发当前定稿最新版本的事实提取（A2-E）。
   *
   * - 只产生候选，不写回人物 / 物品 / 势力 / 关系 / 境界；
   * - 成功后刷新候选列表（保持当前筛选），不自动采纳任何候选；
   * - 失败只影响事实区，错误码转成稳定中文，不回显原始异常。
   */
  const requestExtractFacts = useCallback(async (): Promise<void> => {
    if (!canExtractFactsNow || selectedVersion === null) {
      return;
    }
    setExtractingFacts(true);
    setFactExtractError('');
    setFactExtractNoticeText('');
    try {
      const result = await extractChapterFactsFromApi(workId, chapterId, selectedVersion.id);
      setFactExtractNoticeText(factExtractNotice(result.created, result.factCount));
      await loadFacts(factFilter);
    } catch (caught) {
      if (handleSessionError(caught, router)) {
        return;
      }
      setFactExtractError(factExtractErrorText(caught instanceof ApiError ? caught.code : null));
    } finally {
      setExtractingFacts(false);
    }
  }, [canExtractFactsNow, selectedVersion, workId, chapterId, factFilter, loadFacts, router]);

  /**
   * 记录作者对一条事实候选的决定（A2-F-C）。
   *
   * - **只记录**：不写回人物 / 物品 / 势力 / 关系 / 境界；
   * - 成功（含同决定幂等）只更新**这一条**候选的 decision，不重载整个列表；
   * - 失败只影响当前候选：不清空列表、不覆盖提取提示；
   * - 双击 / 同时点接受与拒绝只发一个请求（in-flight 用 ref 判定）；
   * - 期间列表被换过（切筛选 / 重新读取）则响应**完全静默**，
   *   不覆盖新列表（当前列表来自服务端，本身就是权威）。
   */
  const submitFactDecision = useCallback(
    async (candidateId: string, decision: ChapterFactDecisionValue): Promise<void> => {
      if (factDecisionInFlightRef.current.has(candidateId)) {
        return;
      }
      const listVersion = factListVersionRef.current;
      factDecisionInFlightRef.current.add(candidateId);
      setFactDecisionPending((prev) => ({ ...prev, [candidateId]: decision }));
      setFactDecisionErrors((prev) => {
        const next = { ...prev };
        delete next[candidateId];
        return next;
      });
      try {
        const result = await decideChapterFactFromApi(workId, chapterId, candidateId, decision);
        if (factListVersionRef.current !== listVersion) {
          return;
        }
        // 同决定幂等（deduplicated=true）同样展示已决状态。
        setFactPage((prev) =>
          prev === null
            ? prev
            : {
                ...prev,
                facts: prev.facts.map((fact) =>
                  fact.id === candidateId
                    ? { ...fact, decision: { value: result.decision, decidedAt: result.decidedAt } }
                    : fact,
                ),
              },
        );
      } catch (caught) {
        if (factListVersionRef.current !== listVersion) {
          return;
        }
        if (handleSessionError(caught, router)) {
          return;
        }
        const text = factDecisionErrorText(caught instanceof ApiError ? caught.code : null);
        setFactDecisionErrors((prev) => ({ ...prev, [candidateId]: text }));
      } finally {
        factDecisionInFlightRef.current.delete(candidateId);
        setFactDecisionPending((prev) => {
          const next = { ...prev };
          delete next[candidateId];
          return next;
        });
      }
    },
    [workId, chapterId, router],
  );

  /** 刷新章节详情与版本列表；`selectLatest` 用于采纳后自动选中最大版本。 */
  const refreshDetailAndVersions = useCallback(
    async (options: { selectLatest?: boolean } = {}): Promise<void> => {
      const [nextDetail, nextVersions] = await Promise.all([
        fetchChapter(workId, chapterId),
        fetchChapterVersions(workId, chapterId),
      ]);
      setDetail(nextDetail);
      setVersions(nextVersions);

      const preferred =
        options.selectLatest === true
          ? nextVersions[0]
          : (nextVersions.find((version) => version.id === selectedVersionIdRef.current) ??
            nextVersions[0]);
      if (preferred === undefined) {
        setSelectedVersion(null);
        selectedVersionIdRef.current = null;
        // 没有正式版本：摘要卡片回到初始态，旧请求作废。
        summarySeqRef.current += 1;
        summaryAbortRef.current?.abort();
        setVersionSummary(null);
        setSummaryState('idle');
        setSummaryError('');
      } else {
        await openVersion(preferred.id);
      }
    },
    [workId, chapterId, openVersion],
  );

  /**
   * 开始一次新的 diff 请求：自增序号，使所有在途请求立即失效。
   *
   * 返回的 token 是这次请求的**唯一身份**，只有它能在响应 / 异常 / finally 中落地。
   */
  const beginCompareRequest = useCallback((): number => {
    compareRequestSeqRef.current += 1;
    return compareRequestSeqRef.current;
  }, []);

  /**
   * 请求一次 diff（`token` 由 `beginCompareRequest` 分配）。
   *
   * - 请求前立即清空旧结果：切换选择器时绝不显示上一次的过期 diff；
   * - 响应 / 错误 / finally 都先比对 token：不是当前请求就**完全静默**
   *   —— 不写 diff、不写 error、不关闭 loading、不改选择器；
   * - 会话错误只在当前请求上处理；旧请求的 401 不触发跳转。
   */
  const loadDiff = useCallback(
    async (token: number, fromId: string, toId: string): Promise<void> => {
      if (fromId === '' || toId === '') {
        return;
      }
      if (token !== compareRequestSeqRef.current) {
        return;
      }
      setCompareLoading(true);
      setCompareError(null);
      setCompareDiff(null);
      try {
        const diff = await fetchChapterVersionDiff(workId, chapterId, fromId, toId);
        if (token !== compareRequestSeqRef.current) {
          return;
        }
        setCompareDiff(diff);
      } catch (caught) {
        if (token !== compareRequestSeqRef.current) {
          return;
        }
        if (handleSessionError(caught, router)) {
          return;
        }
        setCompareError(caught instanceof ApiError ? caught : new ApiError('INTERNAL_ERROR', 500));
      } finally {
        // 只有当前请求可以关闭 loading：旧请求的 finally 不能提前结束新请求的加载态。
        if (token === compareRequestSeqRef.current) {
          setCompareLoading(false);
        }
      }
    },
    [workId, chapterId, router],
  );

  /** 展开对比面板：此时才发第一次请求（页面加载不预取 diff）。 */
  const openCompare = useCallback((): void => {
    const selection = defaultDiffSelection(versions);
    if (selection === null) {
      return;
    }
    const token = beginCompareRequest();
    setCompareOpen(true);
    setCompareFromId(selection.fromVersionId);
    setCompareToId(selection.toVersionId);
    void loadDiff(token, selection.fromVersionId, selection.toVersionId);
  }, [versions, beginCompareRequest, loadDiff]);

  const closeCompare = useCallback((): void => {
    // 收起同样使在途请求失效：迟到的响应不能把面板重新点亮。
    beginCompareRequest();
    setCompareOpen(false);
    setCompareDiff(null);
    setCompareError(null);
    setCompareLoading(false);
  }, [beginCompareRequest]);

  const changeCompareFrom = useCallback(
    (value: string): void => {
      const token = beginCompareRequest();
      setCompareFromId(value);
      void loadDiff(token, value, compareToId);
    },
    [compareToId, beginCompareRequest, loadDiff],
  );

  const changeCompareTo = useCallback(
    (value: string): void => {
      const token = beginCompareRequest();
      setCompareToId(value);
      void loadDiff(token, compareFromId, value);
    },
    [compareFromId, beginCompareRequest, loadDiff],
  );

  /** 打开恢复确认（只在选中历史版本时可用）。 */
  const requestRestore = useCallback((): void => {
    if (selectedVersion === null || versions.length < 2) {
      return;
    }
    setRestoreError(null);
    setRestoreConfirmOpen(true);
  }, [selectedVersion, versions.length]);

  /**
   * 确认恢复：基于**当前最大版本**创建新版本。
   *
   * - 成功后关闭对比状态、提示「已从版本 N 恢复为版本 M」、刷新并选中最新版本；
   * - 冲突保留原状态（页面不动），提示 + 「载入最新版本」；
   * - 已是当前最新 → 直接刷新列表，让恢复按钮自然消失。
   */
  const confirmRestore = useCallback(async (): Promise<void> => {
    const source = selectedVersion;
    const latest = versions[0];
    if (source === null || latest === undefined) {
      setRestoreConfirmOpen(false);
      return;
    }
    setRestoring(true);
    setRestoreError(null);
    try {
      const restored = await restoreChapterVersion(workId, chapterId, source.id, {
        baseVersionId: latest.id,
      });
      setRestoreConfirmOpen(false);
      closeCompare();
      setActionNotice(restoredNotice(source.versionNo, restored.versionNo));
      await refreshDetailAndVersions({ selectLatest: true });
    } catch (caught) {
      setRestoreConfirmOpen(false);
      if (handleSessionError(caught, router)) {
        return;
      }
      const apiError = caught instanceof ApiError ? caught : new ApiError('INTERNAL_ERROR', 500);
      setRestoreError(apiError);
      if (apiError.code === 'CHAPTER_VERSION_ALREADY_LATEST') {
        // 页面上的"最新版本"已经变了：刷新列表，恢复入口对最新版本本来就不显示。
        await refreshDetailAndVersions();
      }
    } finally {
      setRestoring(false);
    }
  }, [workId, chapterId, selectedVersion, versions, closeCompare, refreshDetailAndVersions]);

  /** 冲突后「载入最新版本」：刷新列表并选中最新（不覆盖任何历史版本）。 */
  const reloadLatestAfterRestoreConflict = useCallback(async (): Promise<void> => {
    setRestoreError(null);
    await refreshDetailAndVersions({ selectLatest: true });
  }, [refreshDetailAndVersions]);

  /**
   * 打开定稿确认。
   *
   * 定稿只锁定**数据库中的当前最新正式版本**，不包含编辑器里的未保存草稿，
   * 因此以下任一情况都必须拒绝（UI 也会隐藏入口）：
   * - 编辑器打开（无论是否有未保存修改）；
   * - 正在读取其它版本（`versionLoading`）——此时 `selectedVersion` 还是旧值；
   * - 正在恢复历史版本 / 正在保存 / 正在定稿；
   * - 选中的不是最新版本，或章节详情尚未加载完成。
   */
  const requestFinalize = useCallback((): void => {
    const latest = versions[0];
    if (
      detail === null ||
      detail.chapter.status !== 'in_review' ||
      editor !== null ||
      versionLoading ||
      restoring ||
      savingVersion ||
      finalizing ||
      selectedVersion === null ||
      latest === undefined ||
      latest.id !== selectedVersion.id
    ) {
      return;
    }
    setFinalizeError(null);
    setFinalizeConfirmOpen(true);
  }, [
    detail,
    editor,
    versionLoading,
    restoring,
    savingVersion,
    finalizing,
    selectedVersion,
    versions,
  ]);

  /**
   * 确认定稿：锁定当前最新版本。
   *
   * - 成功：提示「章节已定稿，版本 N」、刷新章节与版本、保持选中最新；
   * - 版本冲突：保留页面状态 + 「载入最新版本」；
   * - 状态不允许：稳定提示并刷新章节状态（可能已被其它操作改变）。
   */
  const confirmFinalize = useCallback(async (): Promise<void> => {
    const latest = versions[0];
    if (latest === undefined) {
      setFinalizeConfirmOpen(false);
      return;
    }
    setFinalizing(true);
    setFinalizeError(null);
    try {
      const result = await finalizeChapter(workId, chapterId, latest.id);
      setFinalizeConfirmOpen(false);
      setActionNotice(`章节已定稿，版本 ${result.versionNo}`);
      await refreshDetailAndVersions({ selectLatest: true });
    } catch (caught) {
      setFinalizeConfirmOpen(false);
      if (handleSessionError(caught, router)) {
        return;
      }
      const apiError = caught instanceof ApiError ? caught : new ApiError('INTERNAL_ERROR', 500);
      setFinalizeError(apiError);
      if (apiError.code === 'CHAPTER_STATE_INVALID_FOR_FINALIZE') {
        // 状态已被其它操作改变：把最新的章节状态拉回来，按钮按新状态显示。
        await refreshDetailAndVersions();
      }
    } finally {
      setFinalizing(false);
    }
  }, [workId, chapterId, versions, refreshDetailAndVersions]);

  /** 定稿冲突后「载入最新版本」：刷新列表并选中最新（不覆盖任何版本）。 */
  const reloadLatestAfterFinalizeConflict = useCallback(async (): Promise<void> => {
    setFinalizeError(null);
    await refreshDetailAndVersions({ selectLatest: true });
  }, [refreshDetailAndVersions]);

  const load = useCallback(async (): Promise<void> => {
    try {
      const [nextWork, nextDetail, nextVersions] = await Promise.all([
        fetchWork(workId),
        fetchChapter(workId, chapterId),
        fetchChapterVersions(workId, chapterId),
      ]);
      setWork(nextWork);
      setDetail(nextDetail);
      setVersions(nextVersions);
      if (!targetInitialized.current) {
        // 作品的目标字数可能超出生成表单允许的区间（例如 1200 或 6000），
        // 表单默认值必须先收敛到合法范围，页面上仍展示作品的原始目标。
        setTargetWords(String(clampChapterTargetWords(nextWork.targetWordsPerChapter)));
        targetInitialized.current = true;
      }
      setLoadError('');
      void refreshSession();
      if (nextVersions[0] !== undefined) {
        await openVersion(nextVersions[0].id);
      }
      // 事实候选是按章节读取的：进入页面就按「全部」读一次；提取成功后另行刷新。
      setFactFilter(FACT_FILTER_ALL);
      setFactExtractError('');
      setFactExtractNoticeText('');
      await loadFacts(FACT_FILTER_ALL);
    } catch (caught) {
      if (handleSessionError(caught, router)) {
        return;
      }
      setLoadError(
        caught instanceof ApiError && caught.code === 'NOT_FOUND'
          ? '章节不存在，或不属于当前账号。'
          : messageOf(caught),
      );
    } finally {
      setLoading(false);
    }
  }, [workId, chapterId, openVersion, loadFacts, refreshSession, router]);

  useEffect(() => {
    if (state.status === 'ready') {
      void load();
    }
  }, [state.status, load]);

  // 卸载时中止在途摘要请求（序号已不会再变，避免无意义的响应落地）。
  useEffect(
    () => () => {
      summaryAbortRef.current?.abort();
    },
    [],
  );

  /* ----------------------------- 轮询 ----------------------------- */
  const latestTask = detail?.latestTask ?? null;
  // 采纳提示优先于生成提示；生成提示完全由任务状态推导，不保留提交时的旧文案。
  const notice: WorkbenchNotice | null =
    actionNotice === '' ? generationNotice(latestTask) : { text: actionNotice, tone: 'ok' };

  useEffect(() => {
    if (latestTask === null || !shouldPollTask(latestTask.status)) {
      return;
    }
    let disposed = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = (): void => {
      if (disposed || document.visibilityState === 'hidden') {
        return;
      }
      timer = setTimeout(() => {
        void poll();
      }, pollDelayRef.current);
    };

    const poll = async (): Promise<void> => {
      if (disposed || inFlight) {
        return;
      }
      inFlight = true;
      try {
        const latest = await fetchGenerationTask(workId, latestTask.id);
        if (disposed) {
          return;
        }
        setDetail((previous) =>
          previous === null ? previous : { ...previous, latestTask: latest },
        );
        if (isTerminalTaskStatus(latest.status)) {
          // 终态后允许下一次生成使用新的 requestId
          requestIdRef.current = null;
          try {
            await refreshDetailAndVersions();
          } catch (caught) {
            if (!disposed) {
              handleSessionError(caught, router);
            }
          }
          return;
        }
        pollDelayRef.current = nextPollDelay(pollDelayRef.current);
        schedule();
      } catch (caught) {
        if (disposed) {
          return;
        }
        if (handleSessionError(caught, router)) {
          return;
        }
        // 网络抖动：继续轮询，但退避到最大 5 秒
        pollDelayRef.current = nextPollDelay(pollDelayRef.current);
        schedule();
      } finally {
        inFlight = false;
      }
    };

    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      void poll();
    };

    schedule();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
      }
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [latestTask?.id, latestTask?.status, workId, router, refreshDetailAndVersions]);

  /**
   * 审阅结果轮询（A2-C-E）。
   *
   * - 只在 `queued / processing` 或 run `running` 时轮询，终态立即停止；
   * - 退避 1s → 2s → 5s（`nextReviewPollDelay`），间隔存在 ref 里：
   *   effect 会因 `review` 变化重跑，退避不能被重置回 1s；
   * - 序号变化（切换候选 / 重新读取）或组件卸载时旧循环立即退出。
   */
  useEffect(() => {
    if (reviewState !== 'ready' || review === null || !shouldPollReview(review)) {
      return;
    }
    const candidateId = review.candidateId;
    const seq = reviewSeqRef.current;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = (): void => {
      if (disposed || document.visibilityState === 'hidden') {
        return;
      }
      timer = setTimeout(() => {
        void tick();
      }, reviewDelayRef.current);
    };

    const failWith = (caught: unknown): void => {
      if (handleSessionError(caught, router)) {
        return;
      }
      setReview(null);
      if (caught instanceof ApiError && caught.code === 'REVIEW_NOT_FOUND') {
        setReviewError('');
        setReviewState('notfound');
        return;
      }
      setReviewError(messageOf(caught));
      setReviewState('error');
    };

    const tick = async (): Promise<void> => {
      if (disposed) {
        return;
      }
      try {
        const next = await fetchChapterReview(workId, chapterId, candidateId);
        if (disposed || reviewSeqRef.current !== seq) {
          return;
        }
        setReview(next);
        if (shouldPollReview(next)) {
          reviewDelayRef.current = nextReviewPollDelay(reviewDelayRef.current);
          schedule();
        }
      } catch (caught) {
        if (disposed || reviewSeqRef.current !== seq) {
          return;
        }
        failWith(caught);
      }
    };

    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      void tick();
    };

    schedule();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
      }
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [reviewState, review, workId, chapterId, router]);

  /**
   * 连续性审阅轮询（C1-D-D-D-L）。
   *
   * - 只在 `ready` 且 task `queued / processing` 或 run `running` 时轮询，
   *   终态、`run=null` 的终态任务、非 ready 状态与卸载都不调度；
   * - 页面 `hidden` 时清除 timer 且不发起新请求；恢复 `visible` 或窗口
   *   `focus` 时立即后台刷新一次，再把退避重置为 1s 继续；
   * - 每次请求都使用当前 candidate id、AbortController 与调用前的单调序号；
   *   手动重读 / 切换候选 / 卸载会让旧响应 stale，完全静默；
   * - 后台轮询不切 `loading`、不清空已有数据：成功原子替换，失败保留最近
   *   成功数据、显示局部错误并停止后续调度。
   */
  useEffect(() => {
    if (continuityState !== 'ready' || continuityReview === null) {
      return;
    }
    if (!shouldPollContinuityReview(continuityReview)) {
      return;
    }
    const candidateId = selectedCandidateIdRef.current;
    if (candidateId === null) {
      return;
    }
    let disposed = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const tick = async (advanceDelay: boolean): Promise<void> => {
      if (disposed || inFlight) {
        return;
      }
      // 候选已切换：立即结束旧循环，不再用旧候选发请求。
      if (selectedCandidateIdRef.current !== candidateId) {
        clearTimer();
        return;
      }
      if (document.visibilityState === 'hidden') {
        clearTimer();
        return;
      }
      // 已有手动读取 / 在途请求：不并发；请求结束后由 effect 重跑再调度。
      if (continuityAbortRef.current !== null) {
        return;
      }
      const seq = continuitySeqRef.current;
      const controller = new AbortController();
      continuityAbortRef.current = controller;
      inFlight = true;
      try {
        const next = await fetchContinuityReview(workId, chapterId, candidateId, {
          signal: controller.signal,
        });
        if (
          controller.signal.aborted ||
          isStaleContinuityReviewRequest({
            currentSeq: continuitySeqRef.current,
            responseSeq: seq,
            currentCandidateId: selectedCandidateIdRef.current,
            responseCandidateId: candidateId,
          })
        ) {
          return;
        }
        setContinuityReview(next);
        setContinuityState('ready');
        setContinuityErrorCode(null);
        // 数据对象变化会重跑本 effect；仍可轮询时由新循环按 ref 间隔继续调度。
        if (advanceDelay && shouldPollContinuityReview(next)) {
          continuityDelayRef.current = nextContinuityReviewPollDelay(continuityDelayRef.current);
        }
      } catch (caught) {
        if (
          controller.signal.aborted ||
          isStaleContinuityReviewRequest({
            currentSeq: continuitySeqRef.current,
            responseSeq: seq,
            currentCandidateId: selectedCandidateIdRef.current,
            responseCandidateId: candidateId,
          })
        ) {
          return;
        }
        if (handleSessionError(caught, router)) {
          return;
        }
        // 后台轮询失败：不清空最近成功数据，只切局部错误并停止调度。
        if (caught instanceof ApiError && caught.code === 'CONTINUITY_REVIEW_NOT_FOUND') {
          setContinuityErrorCode(null);
          setContinuityState('not_found');
          return;
        }
        setContinuityErrorCode(caught instanceof ApiError ? caught.code : 'INTERNAL_ERROR');
        setContinuityState('error');
      } finally {
        inFlight = false;
        if (continuityAbortRef.current === controller) {
          continuityAbortRef.current = null;
        }
      }
    };

    const schedule = (): void => {
      if (disposed || inFlight) {
        return;
      }
      const action = continuityReviewPollingAction({
        state: continuityState,
        data: continuityReview,
        visibility: document.visibilityState,
        focused: false,
        disposed,
      });
      if (action !== 'schedule') {
        return;
      }
      clearTimer();
      timer = setTimeout(() => {
        void tick(true);
      }, continuityDelayRef.current);
    };

    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') {
        clearTimer();
        return;
      }
      const action = continuityReviewPollingAction({
        state: continuityState,
        data: continuityReview,
        visibility: 'visible',
        focused: true,
        disposed,
      });
      if (action !== 'refresh-now' || inFlight) {
        return;
      }
      clearTimer();
      continuityDelayRef.current = CONTINUITY_POLL_INITIAL_DELAY;
      // 恢复可见 / 聚焦的立即刷新不算退避步进：完成后仍从 1s 继续。
      void tick(false);
    };

    schedule();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      disposed = true;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [continuityState, continuityReview, workId, chapterId, router]);

  /**
   * 卸载时中止在途的连续性审阅读取与入队请求。
   *
   * 序号同时自增：即使 abort 竞态导致响应先返回，迟到的响应也会被判定为
   * stale，不会在卸载后写数据 / 错误 / loading。
   */
  useEffect(() => {
    return () => {
      continuitySeqRef.current += 1;
      continuityAbortRef.current?.abort();
      continuityAbortRef.current = null;
      continuityEnqueueSeqRef.current += 1;
      continuityEnqueueAbortRef.current?.abort();
      continuityEnqueueAbortRef.current = null;
      continuityDispositionEpochRef.current += 1;
      for (const controller of continuityDispositionAbortRef.current) {
        controller.abort();
      }
      continuityDispositionAbortRef.current.clear();
      revisionCandidateEpochRef.current += 1;
      for (const controller of revisionCandidateAbortRef.current.values()) {
        controller.abort();
      }
      revisionCandidateAbortRef.current.clear();
      revisionCandidateInFlightRef.current.clear();
      revisionCommitEpochRef.current += 1;
      for (const controller of revisionCommitAbortRef.current.values()) {
        controller.abort();
      }
      revisionCommitAbortRef.current.clear();
      revisionCommitInFlightRef.current.clear();
    };
  }, []);

  /* ----------------------------- 人工编辑 ----------------------------- */
  const draftDirty = editor !== null && isDraftDirty(draft, editor.baseline);

  // 有未保存修改时离开页面要提示；草稿本身不落任何存储，刷新即丢失。
  useEffect(() => {
    if (!draftDirty) {
      return;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      // 现代浏览器忽略自定义文案，但仍需要 returnValue 才会弹确认。
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [draftDirty]);

  /** 摘掉后退监听（释放哨兵前必须先摘，否则自己压的 back 会被自己拦住）。 */
  function detachGuard(): void {
    if (guardListenerRef.current !== null) {
      window.removeEventListener('popstate', guardListenerRef.current);
      guardListenerRef.current = null;
    }
  }

  /**
   * 后退哨兵：`beforeunload` 对同文档导航不生效，只能压一条历史记录来拦后退。
   *
   * 生命周期由 `sentinelTransition` 统一定义：
   * - dirty 且未压 → `arm`（pushState）；
   * - dirty 且已压 → `keep`；
   * - **不 dirty 且已压 → `release`**：撤销回原文、载入最新版本后 dirty 归零都在这里兜住。
   *
   * 只移除监听而不释放哨兵，第一次后退会停在同 URL（看起来没反应），
   * 确认离开后还会把哨兵留在历史里，形成重复的章节 URL。
   */
  useEffect(() => {
    const action = sentinelTransition(sentinelRef.current > 0, draftDirty);
    if (action === 'release') {
      releaseSentinel();
    } else if (action === 'arm') {
      // 记录压栈前的条目数：1 表示这是标签页里的第一条，前面没有真实页面。
      baseHistoryLengthRef.current = window.history.length;
      window.history.pushState({ ...window.history.state, [SENTINEL_STATE_KEY]: true }, '');
      sentinelRef.current = 1;
    }
    if (!draftDirty) {
      return;
    }
    const onPopState = (): void => {
      if (leavingRef.current) {
        return;
      }
      // 后退已经发生：先把哨兵补回去，避免直接离开页面
      window.history.pushState({ ...window.history.state, [SENTINEL_STATE_KEY]: true }, '');
      sentinelRef.current = 1;
      setPendingLeave({ kind: 'back', href: null });
    };
    guardListenerRef.current = onPopState;
    window.addEventListener('popstate', onPopState);
    return () => {
      detachGuard();
    };
  }, [draftDirty]);

  /**
   * 消费哨兵：摘掉监听后 back 一次，抵消 arm 时的 pushState。
   *
   * 不猜测"多久之后应该正常"——这里只负责把历史恢复到只有真实页面的状态；
   * 需要"先释放再导航"的场景（确认离开）由 `performLeave` 等 popstate 回调再继续。
   */
  function releaseSentinel(): void {
    if (sentinelRef.current === 0) {
      return;
    }
    sentinelRef.current = 0;
    detachGuard();
    window.history.back();
  }

  /** 执行已经确认过的离开动作（必要时先消费哨兵，再离开）。 */
  function performLeave(pending: PendingLeave): void {
    if (leavingRef.current) {
      return;
    }
    leavingRef.current = true;

    const baseLength = baseHistoryLengthRef.current;
    const go = (armed: boolean): void => {
      if (pending.kind === 'logout') {
        void logoutAndRedirect(router);
        return;
      }
      if (pending.kind === 'navigate') {
        if (pending.href !== null) {
          router.push(pending.href);
        }
        return;
      }
      // 后退：没有更早的真实页面（直接打开链接）就回落章节列表，
      // 否则跨过哨兵（若有）+ 当前页，回到真正的上一页。
      if (!hasEarlierEntry(baseLength)) {
        router.push(`/works/${workId}/chapters`);
        return;
      }
      window.history.go(-backStepsToLeave(armed));
    };

    if (sentinelRef.current === 0) {
      go(false);
      return;
    }

    // 已压哨兵：先 back 一次把它消费掉，等 popstate 确认后再执行真正的离开。
    // 这样 router.push 之后历史里不会再躺着一条同 URL 的哨兵。
    sentinelRef.current = 0;
    baseHistoryLengthRef.current = 0;
    detachGuard();
    let settled = false;
    const afterRelease = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      window.removeEventListener('popstate', afterRelease);
      go(false);
    };
    window.addEventListener('popstate', afterRelease);
    window.history.back();
    // 兜底：历史被外部替换时不产生 popstate，直接离开而不是卡住。
    window.setTimeout(afterRelease, 300);
  }

  /** 所有应用内离开入口的唯一入口：脏则确认，否则直接离开。 */
  function requestLeave(kind: LeaveKind, href: string | null = null): void {
    const pending = pendingLeaveFor(kind, draftDirty, href);
    if (pending === null) {
      performLeave({ kind, href: kind === 'navigate' ? href : null });
      return;
    }
    setPendingLeave(pending);
  }

  const openEditor = useCallback(async (): Promise<void> => {
    const target = editorTarget(versions);
    setEditorError(null);
    if (target.mode === 'first') {
      setEditor({ baseVersionId: null, baseline: '', versionNo: null });
      setDraft('');
      return;
    }
    const latestId = target.baseVersionId;
    if (latestId === null) {
      return;
    }
    try {
      // 已经打开过最新版本时直接复用，避免重复拉长文。
      const version =
        selectedVersion?.id === latestId
          ? selectedVersion
          : await fetchChapterVersion(workId, chapterId, latestId);
      setSelectedVersion(version);
      selectedVersionIdRef.current = version.id;
      setEditor({
        baseVersionId: latestId,
        baseline: version.content,
        versionNo: version.versionNo,
      });
      setDraft(version.content);
    } catch (caught) {
      if (handleSessionError(caught, router)) {
        return;
      }
      setLoadError(messageOf(caught));
    }
  }, [versions, selectedVersion, workId, chapterId, router]);

  function requestCloseEditor(): void {
    if (savingVersion) {
      return;
    }
    if (editor !== null && isDraftDirty(draft, editor.baseline)) {
      setClosingEditor(true);
      return;
    }
    setEditor(null);
    setDraft('');
    setEditorError(null);
    releaseSentinel();
  }

  async function handleSaveDraft(): Promise<void> {
    if (editor === null || savingVersion) {
      return;
    }
    // 客户端只做预览校验；字数与正文合法性以服务端为准。
    if (!draftMetrics(draft).canSave) {
      setEditorError({ text: '章节正文不合法，请检查字数和内容', reloadable: false });
      return;
    }
    setSavingVersion(true);
    setEditorError(null);
    try {
      const saved = await saveHumanChapterVersion(workId, chapterId, {
        content: draft,
        baseVersionId: editor.baseVersionId,
      });
      setEditor(null);
      setDraft('');
      setClosingEditor(false);
      // 编辑器已关闭且没有离开页面：清掉后退哨兵
      releaseSentinel();
      setActionNotice(`已保存正式版本 ${saved.versionNo}`);
      await refreshDetailAndVersions({ selectLatest: true });
      void refreshSession();
    } catch (caught) {
      if (handleSessionError(caught, router)) {
        return;
      }
      // 失败保留草稿：作者写下的内容不能因为一次冲突就丢掉。
      const code = caught instanceof ApiError ? caught.code : '';
      setEditorError(editorErrorNotice(code, messageOf(caught)));
    } finally {
      setSavingVersion(false);
    }
  }

  /** 基线冲突后重新载入最新版本（草稿被替换，需作者确认后手动再改）。 */
  async function handleReloadLatest(): Promise<void> {
    if (reloadingLatest || savingVersion) {
      return;
    }
    setReloadingLatest(true);
    try {
      const nextVersions = await fetchChapterVersions(workId, chapterId);
      setVersions(nextVersions);
      const target = editorTarget(nextVersions);
      if (target.mode === 'first' || target.baseVersionId === null) {
        setEditor({ baseVersionId: null, baseline: '', versionNo: null });
        setDraft('');
        setEditorError(null);
        return;
      }
      const version = await fetchChapterVersion(workId, chapterId, target.baseVersionId);
      setSelectedVersion(version);
      selectedVersionIdRef.current = version.id;
      setEditor({
        baseVersionId: version.id,
        baseline: version.content,
        versionNo: version.versionNo,
      });
      setDraft(version.content);
      setEditorError(null);
    } catch (caught) {
      if (handleSessionError(caught, router)) {
        return;
      }
      setEditorError({ text: messageOf(caught), reloadable: true });
    } finally {
      setReloadingLatest(false);
    }
  }

  /* ----------------------------- 生成 ----------------------------- */
  async function handleGenerate(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (generating || (latestTask !== null && shouldPollTask(latestTask.status))) {
      return;
    }
    const words = Number(targetWords);
    if (
      !Number.isInteger(words) ||
      words < MIN_CHAPTER_TARGET_WORDS ||
      words > MAX_CHAPTER_TARGET_WORDS
    ) {
      setGenerateError(
        `目标字数必须是 ${MIN_CHAPTER_TARGET_WORDS}..${MAX_CHAPTER_TARGET_WORDS} 的整数`,
      );
      return;
    }

    const style: { tone?: string; pointOfView?: string; pacing?: string } = {};
    if (tone.trim() !== '') {
      style.tone = tone.trim();
    }
    if (pointOfView.trim() !== '') {
      style.pointOfView = pointOfView.trim();
    }
    if (pacing.trim() !== '') {
      style.pacing = pacing.trim();
    }
    const formKey = JSON.stringify({ words, style });
    if (requestIdRef.current === null || requestIdRef.current.key !== formKey) {
      requestIdRef.current = { key: formKey, id: crypto.randomUUID() };
    }

    setGenerating(true);
    setGenerateError('');
    setCancelError('');
    setActionNotice('');
    try {
      const task = await startChapterGeneration(workId, chapterId, {
        requestId: requestIdRef.current.id,
        targetWords: words,
        ...(Object.keys(style).length === 0 ? {} : { style }),
      });
      setDetail((previous) => (previous === null ? previous : { ...previous, latestTask: task }));
      pollDelayRef.current = 1_000;
      void refreshSession();
    } catch (caught) {
      if (handleSessionError(caught, router)) {
        return;
      }
      if (caught instanceof ApiError && caught.code === 'TASK_REQUEST_CONFLICT') {
        // 同键异内容：换一个新的 requestId，下一次点击重新提交
        requestIdRef.current = null;
      }
      setGenerateError(messageOf(caught));
    } finally {
      setGenerating(false);
    }
  }

  async function handleCancel(): Promise<void> {
    if (latestTask === null || cancelling) {
      return;
    }
    setCancelling(true);
    setCancelError('');
    try {
      const task = await cancelGenerationTask(workId, latestTask.id);
      // 取消成功后立刻作废幂等键：即使服务端仍返回 processing + cancelRequestedAt，
      // 下一次生成也必须使用新的 requestId，否则会命中旧任务而永远看到 cancelled。
      requestIdRef.current = null;
      pollDelayRef.current = 1_000;
      setDetail((previous) => (previous === null ? previous : { ...previous, latestTask: task }));
      await refreshDetailAndVersions();
      void refreshSession();
    } catch (caught) {
      if (handleSessionError(caught, router)) {
        return;
      }
      setCancelError(messageOf(caught));
    } finally {
      setCancelling(false);
    }
  }

  /* ----------------------------- 候选 ----------------------------- */
  /**
   * 读取候选的审阅结果（A2-C-E）。
   *
   * 请求身份是**单调序号**而不是候选 id：同一候选「重新读取」、切换后再切回，
   * 都会得到相同 id，只有序号能区分新旧请求。旧请求一律静默：
   * 不写 review / error，也不改变 loading。
   */
  async function loadReview(candidateId: string): Promise<void> {
    const seq = ++reviewSeqRef.current;
    reviewDelayRef.current = 1_000;
    setReview(null);
    setReviewState('loading');
    setReviewError('');
    try {
      const next = await fetchChapterReview(workId, chapterId, candidateId);
      if (reviewSeqRef.current !== seq) {
        return;
      }
      setReview(next);
      setReviewState('ready');
    } catch (caught) {
      if (reviewSeqRef.current !== seq) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      if (caught instanceof ApiError && caught.code === 'REVIEW_NOT_FOUND') {
        // 历史候选没有审阅任务：信息态，不是红色错误，也不影响采纳。
        setReview(null);
        setReviewError('');
        setReviewState('notfound');
        return;
      }
      setReview(null);
      setReviewError(messageOf(caught));
      setReviewState('error');
    }
  }

  /**
   * 读取候选的连续性审阅结果（C1-D-D-D-K）。
   *
   * - 只在候选详情成功加载后调用；
   * - 每次加载 / 手动重读都自增序号并 abort 上一次请求；
   * - 旧序号或不属于当前候选的响应完全静默：不写数据、错误或 loading；
   * - 404 是信息态；其它失败只影响本卡，不回显响应正文。
   */
  async function loadContinuityReview(candidateId: string): Promise<void> {
    const seq = ++continuitySeqRef.current;
    continuityAbortRef.current?.abort();
    // 新的读取身份出现：作废在途处置，迟到响应不得落到新结果上。
    cancelContinuityDisposition();
    // 新的读取身份同样作废在途修订候选 GET / POST。
    cancelRevisionCandidates();
    const controller = new AbortController();
    continuityAbortRef.current = controller;
    // 手动读取 / 切换候选后重新从 1s 起轮询。
    continuityDelayRef.current = CONTINUITY_POLL_INITIAL_DELAY;
    setContinuityReview(null);
    setContinuityState('loading');
    setContinuityErrorCode(null);
    try {
      const next = await fetchContinuityReview(workId, chapterId, candidateId, {
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        isStaleContinuityReviewRequest({
          currentSeq: continuitySeqRef.current,
          responseSeq: seq,
          currentCandidateId: selectedCandidateIdRef.current,
          responseCandidateId: candidateId,
        })
      ) {
        return;
      }
      setContinuityReview(next);
      setContinuityState('ready');
    } catch (caught) {
      if (
        controller.signal.aborted ||
        isStaleContinuityReviewRequest({
          currentSeq: continuitySeqRef.current,
          responseSeq: seq,
          currentCandidateId: selectedCandidateIdRef.current,
          responseCandidateId: candidateId,
        })
      ) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      if (caught instanceof ApiError && caught.code === 'CONTINUITY_REVIEW_NOT_FOUND') {
        // 没有连续性审阅任务：信息态，不是红色错误，也不影响采纳。
        setContinuityReview(null);
        setContinuityErrorCode(null);
        setContinuityState('not_found');
        return;
      }
      setContinuityReview(null);
      setContinuityErrorCode(caught instanceof ApiError ? caught.code : 'INTERNAL_ERROR');
      setContinuityState('error');
    } finally {
      if (continuityAbortRef.current === controller) {
        continuityAbortRef.current = null;
      }
    }
  }

  /**
   * 中止在途的入队请求并让迟到响应静默（切换候选 / 手动重读）。
   *
   * 序号自增是关键：即使 abort 未及时生效，响应也会因序号不符被丢弃。
   */
  function cancelContinuityEnqueue(): void {
    continuityEnqueueSeqRef.current += 1;
    continuityEnqueueAbortRef.current?.abort();
    continuityEnqueueAbortRef.current = null;
    continuityEnqueueInFlightRef.current = false;
    setContinuityEnqueueing(false);
    setContinuityEnqueueError('');
  }

  /**
   * 中止全部在途的问题处置请求并让迟到响应静默（切换候选 / 重新读取 / 卸载）。
   *
   * epoch 自增是关键：即使 abort 未及时生效，响应也会因 epoch 不符被丢弃；
   * 同时清空局部错误与 in-flight 集合，避免按钮永久禁用。
   */
  function cancelContinuityDisposition(): void {
    continuityDispositionEpochRef.current += 1;
    for (const controller of continuityDispositionAbortRef.current) {
      controller.abort();
    }
    continuityDispositionAbortRef.current.clear();
    continuityDispositionInFlightRef.current.clear();
    setContinuityDispositionIssueIds([]);
    setContinuityDispositionErrors({});
  }

  /** 单个 issue 的处置结束：只清理自己的 in-flight 标记。 */
  function finishContinuityDisposition(issueId: string, controller: AbortController): void {
    continuityDispositionInFlightRef.current.delete(issueId);
    continuityDispositionAbortRef.current.delete(controller);
    setContinuityDispositionIssueIds((previous) =>
      previous.includes(issueId) ? previous.filter((id) => id !== issueId) : previous,
    );
  }

  /* ------------------------------------------------------------------------ */
  /* 修订候选读取与显式生成（C1-D-D-D-R-D）                                    */
  /* ------------------------------------------------------------------------ */

  /**
   * 中止全部在途的修订候选读取 / 生成并清空本地状态。
   *
   * epoch 自增是关键：即使 abort 未及时生效，迟到响应也会因 epoch 或
   * 候选镜像 id 不符被丢弃；切换候选 / 重新读取 / 卸载后不得污染新状态。
   */
  function cancelRevisionCandidates(): void {
    revisionCandidateEpochRef.current += 1;
    for (const controller of revisionCandidateAbortRef.current.values()) {
      controller.abort();
    }
    revisionCandidateAbortRef.current.clear();
    revisionCandidateInFlightRef.current.clear();
    revisionCandidateRunIdRef.current = null;
    revisionCandidateEntriesRef.current = {};
    setRevisionCandidateEntries({});
    setRevisionCandidateErrors({});
    setRevisionCandidateIssueIds([]);
    // 新的候选 / run 身份出现：在途与已完成的提交提示都不得跨候选保留。
    cancelRevisionCommits();
  }

  /**
   * 中止全部在途的提交请求并清空提交本地状态（切换候选 / 重读 / 卸载）。
   *
   * epoch 与 R-D 候选 GET 分离：提交序号自增不会误伤候选读取；反之亦然。
   */
  function cancelRevisionCommits(): void {
    revisionCommitEpochRef.current += 1;
    for (const controller of revisionCommitAbortRef.current.values()) {
      controller.abort();
    }
    revisionCommitAbortRef.current.clear();
    revisionCommitInFlightRef.current.clear();
    setRevisionCommitTarget(null);
    setRevisionCommitIssueIds([]);
    setRevisionCommitErrors({});
    setRevisionCommitNotices({});
  }

  /** 单个 issue 的生成结束：只清理自己的 in-flight 标记。 */
  function finishRevisionCandidate(issueId: string): void {
    revisionCandidateInFlightRef.current.delete(issueId);
    revisionCandidateAbortRef.current.delete(issueId);
    setRevisionCandidateIssueIds((previous) =>
      previous.includes(issueId) ? previous.filter((id) => id !== issueId) : previous,
    );
  }

  function setRevisionCandidateEntry(issueId: string, entry: ContinuityRevisionReadEntry): void {
    // 先同步镜像，再交给 React：同 tick 的 visibilitychange / focus 监听
    // 读取 ref 时立刻能看到 loading，不会重复发 GET。
    const next = { ...revisionCandidateEntriesRef.current, [issueId]: entry };
    revisionCandidateEntriesRef.current = next;
    setRevisionCandidateEntries(next);
  }

  /** 作者主动重新读取时清掉上一次生成失败的局部提示。 */
  function clearRevisionCandidateError(issueId: string): void {
    setRevisionCandidateErrors((previous) => {
      if (!(issueId in previous)) {
        return previous;
      }
      const next = { ...previous };
      delete next[issueId];
      return next;
    });
  }

  /**
   * 读取单条 issue 的修订候选（只读，只调 R-C GET）。
   *
   * - 页面隐藏时不发起新请求；
   * - 同一 issue 的读取 / 生成在途时不并发；
   * - 只有明确的 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` 记为 missing，
   *   其它失败（401 / 403 / 5xx / 网络 / 畸形响应）记为 error；
   * - 迟到响应按 epoch + 候选镜像 id 完全静默。
   */
  async function readRevisionCandidate(issueId: string): Promise<void> {
    if (document.visibilityState === 'hidden') {
      return;
    }
    if (
      revisionCandidateInFlightRef.current.has(issueId) ||
      revisionCandidateAbortRef.current.has(issueId)
    ) {
      return;
    }
    const candidateId = selectedCandidateIdRef.current;
    if (candidateId === null) {
      return;
    }
    const epoch = revisionCandidateEpochRef.current;
    const controller = new AbortController();
    revisionCandidateAbortRef.current.set(issueId, controller);
    setRevisionCandidateEntry(issueId, { state: 'loading', candidate: null, errorCode: null });

    const isStale = (): boolean =>
      controller.signal.aborted ||
      epoch !== revisionCandidateEpochRef.current ||
      selectedCandidateIdRef.current !== candidateId;

    try {
      const candidate = await fetchContinuityRevisionCandidate({
        workId,
        chapterId,
        candidateId,
        issueId,
        signal: controller.signal,
      });
      if (isStale()) {
        return;
      }
      setRevisionCandidateEntry(issueId, { state: 'present', candidate, errorCode: null });
    } catch (caught) {
      if (isStale()) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      const code = caught instanceof ApiError ? caught.code : null;
      const state = continuityRevisionReadStateForError(code);
      setRevisionCandidateEntry(issueId, { state, candidate: null, errorCode: code });
    } finally {
      if (revisionCandidateAbortRef.current.get(issueId) === controller) {
        revisionCandidateAbortRef.current.delete(issueId);
      }
    }
  }

  /**
   * continuity 数据就绪 / run 变化后，为每条 issue 读取一次修订候选。
   *
   * - run 变化（attempt / 新 run）时先清空全部旧状态；
   * - 只读取还没有本地状态的 issue，不做任何轮询；
   * - 页面隐藏时不启动新请求（保持 idle，因此不会出现生成入口），但仍注册
   *   `visibilitychange` + `window focus`：终态成功的 continuity 不会再有轮询，
   *   必须在页面恢复可见时补读，否则候选区会永久空白；
   * - 恢复时只补读仍为 idle / 上次读取失败（可重试）且无在途请求的 issue；
   *   切回的前台事件可能同 tick 触发 visibilitychange 与 focus，ref 镜像是
   *   loading 或 abort 集合已占用时直接跳过，保证每次恢复最多 1 次 GET。
   */
  useEffect(() => {
    if (continuityState !== 'ready' || continuityReview === null) {
      return;
    }
    const run = continuityReview.run;
    if (run === null || run.status !== 'succeeded') {
      return;
    }
    if (
      revisionCandidateRunIdRef.current !== null &&
      revisionCandidateRunIdRef.current !== run.id
    ) {
      cancelRevisionCandidates();
    }
    revisionCandidateRunIdRef.current = run.id;

    const readInitialIssues = (): void => {
      if (revisionCandidateRunIdRef.current !== run.id) {
        return;
      }
      if (document.visibilityState === 'hidden') {
        return;
      }
      if (selectedCandidateIdRef.current === null) {
        return;
      }
      for (const issue of run.issues) {
        if (revisionCandidateEntriesRef.current[issue.id] !== undefined) {
          continue;
        }
        void readRevisionCandidate(issue.id);
      }
    };

    const readResumableIssues = (): void => {
      if (revisionCandidateRunIdRef.current !== run.id) {
        return;
      }
      if (document.visibilityState === 'hidden') {
        return;
      }
      if (selectedCandidateIdRef.current === null) {
        return;
      }
      for (const issue of run.issues) {
        const entry = revisionCandidateEntriesRef.current[issue.id];
        // 只补读从未读取（idle）或上次失败（可重试）的 issue；
        // loading / missing / present 都不重复请求。
        if (entry !== undefined && entry.state !== 'idle' && entry.state !== 'error') {
          continue;
        }
        void readRevisionCandidate(issue.id);
      }
    };

    document.addEventListener('visibilitychange', readResumableIssues);
    window.addEventListener('focus', readResumableIssues);
    readInitialIssues();

    return () => {
      document.removeEventListener('visibilitychange', readResumableIssues);
      window.removeEventListener('focus', readResumableIssues);
    };
  }, [continuityState, continuityReview, workId, chapterId]);
  /**
   * 作者显式生成一条修订候选（C1-D-D-D-R-D）。
   *
   * - 只调 R-C POST，body 只通过客户端传 `runId`；
   * - 门禁由 `canGenerateContinuityRevision` 统一判断（面板 ready、run
   *   succeeded + passed=false、issue 未处置、候选明确 404）；
   * - 同 issue 同 tick 双击只发 1 次 POST（ref 集合先于 state 生效）；
   * - 201 / 200 dedup 都用真实响应替换当前 issue 候选，不做乐观伪造；
   * - 409 / 404 / 502 / 5xx / 网络都只影响当前 issue，不自动重试、不处置、
   *   不采纳、不写正文；切换候选 / 重新读取 / 卸载后迟到响应完全静默。
   */
  async function submitContinuityRevisionCandidate(issueId: string): Promise<void> {
    if (revisionCandidateInFlightRef.current.has(issueId)) {
      return;
    }
    const candidate = selectedCandidate;
    if (candidate === null || revisionCandidateIssueIds.includes(issueId)) {
      return;
    }
    const run = continuityReview?.run ?? null;
    const issue = run?.issues.find((entry) => entry.id === issueId) ?? null;
    const canGenerate = canGenerateContinuityRevision({
      panelState: continuityState,
      runStatus: run?.status ?? null,
      runPassed: run?.passed ?? null,
      issueDisposition: issue?.disposition?.decision ?? null,
      readState: revisionCandidateEntries[issueId]?.state ?? 'idle',
    });
    if (!canGenerate || run === null) {
      return;
    }
    const candidateId = candidate.id;
    const epoch = revisionCandidateEpochRef.current;
    const controller = new AbortController();
    revisionCandidateInFlightRef.current.add(issueId);
    revisionCandidateAbortRef.current.set(issueId, controller);
    setRevisionCandidateIssueIds((previous) =>
      previous.includes(issueId) ? previous : [...previous, issueId],
    );
    setRevisionCandidateErrors((previous) => {
      if (!(issueId in previous)) {
        return previous;
      }
      const next = { ...previous };
      delete next[issueId];
      return next;
    });

    const isStale = (): boolean =>
      controller.signal.aborted ||
      epoch !== revisionCandidateEpochRef.current ||
      selectedCandidateIdRef.current !== candidateId;

    try {
      const created = await createContinuityRevisionCandidate({
        workId,
        chapterId,
        candidateId,
        issueId,
        runId: run.id,
        signal: controller.signal,
      });
      if (isStale()) {
        return;
      }
      // 201 首次 / 200 幂等都用服务端真实 DTO 替换本地候选状态。
      setRevisionCandidateEntry(issueId, {
        state: 'present',
        candidate: created,
        errorCode: null,
      });
    } catch (caught) {
      if (isStale()) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      const failure = continuityRevisionCandidateFailure(
        caught instanceof ApiError ? caught.code : null,
        caught instanceof ApiError ? caught.status : 0,
      );
      if (failure.reload) {
        // 先重读，再显示固定提示：重读会清理候选状态，提示必须在之后落地。
        await loadContinuityReview(candidateId);
        if (selectedCandidateIdRef.current !== candidateId) {
          return;
        }
      }
      setRevisionCandidateErrors((previous) => ({ ...previous, [issueId]: failure.text }));
      if (failure.kind === 'issue-not-open' || failure.kind === 'not-found') {
        // 服务端结果接管：候选读取状态由新的 continuity 数据重新驱动。
        return;
      }
    } finally {
      if (epoch === revisionCandidateEpochRef.current) {
        finishRevisionCandidate(issueId);
      }
    }
  }

  /**
   * 重新读取当前 source chapter candidate（提交成功 / 来源变化后）。
   *
   * 只更新仍属于当前候选的详情；失败完全静默，绝不覆盖提交成功提示。
   */
  async function refreshSourceCandidateQuietly(candidateId: string): Promise<void> {
    try {
      const latest = await fetchChapterCandidate(workId, chapterId, candidateId);
      if (selectedCandidateIdRef.current === candidateId) {
        setSelectedCandidate(latest);
      }
    } catch {
      // 详情刷新失败不改变提交结果；下一次读取会纠正。
    }
  }

  /**
   * 提交成功 / 冲突后按服务端结果重读章节、版本与来源候选。
   *
   * 先刷新章节与正式版本（成功时选中最新版本），再重读来源候选；
   * 任一读取失败都不伪造成功版本，也不覆盖局部提示。
   */
  async function refreshAfterRevisionCommit(
    candidateId: string,
    options: { readonly selectLatest?: boolean } = {},
  ): Promise<void> {
    try {
      await refreshDetailAndVersions(options.selectLatest === true ? { selectLatest: true } : {});
    } catch {
      // 读取失败保持现有内容；不写任何乐观版本。
    }
    await refreshSourceCandidateQuietly(candidateId);
  }

  /**
   * 作者确认后把已保存的修订候选提交为新的正式章节版本（C1-D-D-D-R-E-C）。
   *
   * - 只调 R-E-B `commitContinuityRevisionCandidate`，六项身份全部来自当前
   *   run / issue / 来源候选 / 修订候选，不推断 expected 字段；
   * - 201 / 200 dedup 都视为服务端成功：关闭弹窗、显示固定成功提示、
   *   **真实重读** source candidate / 正式版本 / 章节状态，不乐观伪造版本；
   * - 成功不处置 issue、不写 Story Bible / Entity / WorkSetting、不切换候选；
   * - 404 / 来源变化 / 章节状态 / 版本冲突都固定提示并按范围重读；
   * - 403 / 502 / 5xx / 网络只做局部可重试提示，保留确认前内容；
   * - 同 issue 同 tick 双击只发 1 次 POST；切换 / 重读 / 卸载后迟到响应静默。
   */
  async function confirmRevisionCommit(): Promise<void> {
    const issueId = revisionCommitTarget;
    if (issueId === null) {
      return;
    }
    if (revisionCommitInFlightRef.current.has(issueId)) {
      return;
    }
    const candidate = selectedCandidate;
    if (candidate === null) {
      return;
    }
    const run = continuityReview?.run ?? null;
    const issue = run?.issues.find((entry) => entry.id === issueId) ?? null;
    const entry = revisionCandidateEntries[issueId] ?? null;
    const revisionCandidate = entry?.candidate ?? null;
    const canCommit = canCommitContinuityRevision({
      revisionState: entry?.state ?? 'idle',
      revisionCandidateId: revisionCandidate?.candidateId ?? null,
      revisionRunId: revisionCandidate?.sourceRunId ?? null,
      currentRunId: run?.id ?? null,
      revisionSourceCandidateId: revisionCandidate?.sourceCandidateId ?? null,
      currentSourceCandidateId: candidate.id,
      sourceCandidateStatus: candidate.status,
      chapterStatus: detail?.chapter.status ?? null,
      committed: revisionCommitNotices[issueId] !== undefined,
    });
    if (!canCommit || run === null || issue === null || revisionCandidate === null) {
      return;
    }
    const candidateId = candidate.id;
    const epoch = revisionCommitEpochRef.current;
    const controller = new AbortController();
    revisionCommitInFlightRef.current.add(issueId);
    revisionCommitAbortRef.current.set(issueId, controller);
    setRevisionCommitIssueIds((previous) =>
      previous.includes(issueId) ? previous : [...previous, issueId],
    );
    setRevisionCommitErrors((previous) => {
      if (!(issueId in previous)) {
        return previous;
      }
      const next = { ...previous };
      delete next[issueId];
      return next;
    });

    const isStale = (): boolean =>
      controller.signal.aborted ||
      epoch !== revisionCommitEpochRef.current ||
      selectedCandidateIdRef.current !== candidateId;

    try {
      const committed = await commitContinuityRevisionCandidate({
        workId,
        chapterId,
        candidateId,
        issueId,
        runId: run.id,
        revisionCandidateId: revisionCandidate.candidateId,
        signal: controller.signal,
      });
      if (isStale()) {
        return;
      }
      // 服务端结果接管：作废其它在途提交与旧提示，再展示本次真实成功。
      cancelRevisionCommits();
      setRevisionCommitNotices({
        [issueId]: continuityRevisionCommitSuccessText(committed.versionNo, committed.deduplicated),
      });
      await refreshAfterRevisionCommit(candidateId, { selectLatest: true });
      void refreshSession();
    } catch (caught) {
      if (isStale()) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      const failure = continuityRevisionCommitFailure(
        caught instanceof ApiError ? caught.code : null,
      );
      if (failure.reload !== 'none') {
        await refreshAfterRevisionCommit(candidateId);
        if (failure.reload === 'revision') {
          await readRevisionCandidate(issueId);
        }
        if (selectedCandidateIdRef.current !== candidateId) {
          return;
        }
        if (epoch !== revisionCommitEpochRef.current) {
          return;
        }
      }
      // 失败后关闭确认弹窗，固定提示落在入口旁，作者可确认后重试。
      setRevisionCommitTarget((current) => (current === issueId ? null : current));
      setRevisionCommitErrors((previous) => ({ ...previous, [issueId]: failure.text }));
    } finally {
      if (epoch === revisionCommitEpochRef.current) {
        revisionCommitInFlightRef.current.delete(issueId);
        revisionCommitAbortRef.current.delete(issueId);
        setRevisionCommitIssueIds((previous) =>
          previous.includes(issueId) ? previous.filter((id) => id !== issueId) : previous,
        );
      }
    }
  }

  /**
   * 作者处置一条 Continuity 问题（C1-D-D-D-Q-C）。
   *
   * - decision 只由所点按钮固定；请求参数只取当前 run / issue 的 id；
   * - 同 issue 同 tick 双击只发 **1** 次 POST（ref 集合判定，先于 state 生效）；
   *   在途只锁当前 issue，其它 issue 仍可操作；
   * - 成功不乐观伪造状态：立即真实 GET，由现有面板 / 轮询接管；
   * - 409 / 404 固定文案并重新 GET；403 固定权限文案；401 走会话处理；
   *   其它失败只显示本 issue 局部提示，问题内容与按钮保留可重试；
   * - 切换候选 / 重新读取 / 卸载后旧响应完全静默。
   */
  async function submitContinuityIssueDisposition(
    issueId: string,
    decision: 'handled' | 'ignored',
  ): Promise<void> {
    if (continuityDispositionInFlightRef.current.has(issueId)) {
      return;
    }
    const candidate = selectedCandidate;
    if (candidate === null) {
      return;
    }
    const target = continuityIssueDispositionTarget({
      candidateId: selectedCandidateIdRef.current,
      reviewCandidateId: candidate.id,
      state: continuityState,
      data: continuityReview,
      issueId,
    });
    if (target === null) {
      return;
    }
    const candidateId = candidate.id;
    const epoch = continuityDispositionEpochRef.current;
    const controller = new AbortController();
    continuityDispositionInFlightRef.current.add(issueId);
    continuityDispositionAbortRef.current.add(controller);
    setContinuityDispositionIssueIds((previous) =>
      previous.includes(issueId) ? previous : [...previous, issueId],
    );
    setContinuityDispositionErrors((previous) => {
      if (!(issueId in previous)) {
        return previous;
      }
      const next = { ...previous };
      delete next[issueId];
      return next;
    });

    const isStale = (): boolean =>
      controller.signal.aborted ||
      epoch !== continuityDispositionEpochRef.current ||
      selectedCandidateIdRef.current !== candidateId;

    try {
      await saveContinuityIssueDisposition({
        workId,
        chapterId,
        candidateId,
        issueId: target.issueId,
        runId: target.runId,
        decision,
        signal: controller.signal,
      });
      if (isStale()) {
        return;
      }
      // 成功：先清理本地在途态，再立即真实 GET（不写乐观结果）。
      finishContinuityDisposition(issueId, controller);
      await loadContinuityReview(candidateId);
    } catch (caught) {
      if (isStale()) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      const failure = continuityIssueDispositionFailure(
        caught instanceof ApiError ? caught.code : null,
      );
      if (failure.kind === 'conflict' || failure.kind === 'not_found') {
        // 先重读，再显示固定提示：重读会清理旧错误，提示必须在之后落地。
        await loadContinuityReview(candidateId);
        if (selectedCandidateIdRef.current !== candidateId) {
          return;
        }
      }
      setContinuityDispositionErrors((previous) => ({
        ...previous,
        [issueId]: { kind: failure.kind, text: failure.text },
      }));
    } finally {
      if (epoch === continuityDispositionEpochRef.current) {
        finishContinuityDisposition(issueId, controller);
      }
    }
  }

  /**
   * 作者显式请求一次连续性审阅（C1-D-D-D-O）。
   *
   * - 只由按钮点击触发，绝不自动入队；
   * - in-flight 用 ref 判定：双击 / 同 tick 多次点击只发 **1** 次 POST；
   * - `requestId` 只在组件内存生成，不写 URL / storage / 日志；
   * - 成功（201 / 200）后立即重读 continuity GET，由既有轮询接管；
   * - 401 / 403 走会话 / 权限文案；404 恢复信息态；409 固定冲突文案并重读；
   *   其它错误显示局部可重试文案，不回显响应正文；
   * - 切换候选 / 重读 / 卸载后旧响应完全静默。
   */
  async function requestContinuityReviewNow(): Promise<void> {
    const candidate = selectedCandidate;
    if (candidate === null) {
      return;
    }
    if (
      !canRequestContinuityReview({
        candidateStatus: candidate.status,
        continuityState,
        reviewPresent: continuityReview !== null,
        inFlight: continuityEnqueueInFlightRef.current,
      })
    ) {
      return;
    }
    const candidateId = candidate.id;
    const seq = ++continuityEnqueueSeqRef.current;
    const controller = new AbortController();
    continuityEnqueueInFlightRef.current = true;
    continuityEnqueueAbortRef.current = controller;
    setContinuityEnqueueing(true);
    setContinuityEnqueueError('');
    try {
      await requestContinuityReview(workId, chapterId, candidateId, crypto.randomUUID(), {
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        seq !== continuityEnqueueSeqRef.current ||
        selectedCandidateIdRef.current !== candidateId
      ) {
        return;
      }
      // 入队成功：只以 GET 结果作为后续事实来源，由既有轮询接管。
      await loadContinuityReview(candidateId);
    } catch (caught) {
      if (
        controller.signal.aborted ||
        seq !== continuityEnqueueSeqRef.current ||
        selectedCandidateIdRef.current !== candidateId
      ) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      const failure = continuityReviewEnqueueFailure(
        caught instanceof ApiError ? caught.code : null,
      );
      if (failure.kind === 'not_found') {
        setContinuityReview(null);
        setContinuityErrorCode(null);
        setContinuityState('not_found');
        setContinuityEnqueueError('');
        return;
      }
      if (failure.kind === 'conflict') {
        setContinuityEnqueueError(failure.text);
        await loadContinuityReview(candidateId);
        return;
      }
      setContinuityEnqueueError(failure.text);
    } finally {
      if (seq === continuityEnqueueSeqRef.current) {
        continuityEnqueueInFlightRef.current = false;
        if (continuityEnqueueAbortRef.current === controller) {
          continuityEnqueueAbortRef.current = null;
        }
        setContinuityEnqueueing(false);
      }
    }
  }

  async function openCandidate(candidateId: string): Promise<void> {
    if (candidateLoadingId !== null) {
      return;
    }
    // 切换候选：作废旧候选的入队请求，迟到响应不得落到新候选上。
    cancelContinuityEnqueue();
    // 切换候选的第一时间更新身份：旧候选的在途轮询 / 读取立即变 stale，
    // 旧轮询循环在下次 tick 时自行退出，不再用旧候选发请求。
    const previousCandidateId = selectedCandidateIdRef.current;
    selectedCandidateIdRef.current = candidateId;
    setCandidateLoadingId(candidateId);
    setCandidateError('');
    try {
      const candidate = await fetchChapterCandidate(workId, chapterId, candidateId);
      selectedCandidateIdRef.current = candidate.id;
      setSelectedCandidate(candidate);
      void refreshSession();
      void loadReview(candidate.id);
      void loadContinuityReview(candidate.id);
    } catch (caught) {
      selectedCandidateIdRef.current = previousCandidateId;
      if (handleSessionError(caught, router)) {
        return;
      }
      setCandidateError(messageOf(caught));
    } finally {
      setCandidateLoadingId(null);
    }
  }

  async function confirmAdopt(): Promise<void> {
    if (adoptTargetId === null || adopting) {
      return;
    }
    setAdopting(true);
    setAdoptError('');
    try {
      const adopted = await adoptChapterCandidate(workId, chapterId, adoptTargetId);
      setAdoptTargetId(null);
      setActionNotice(
        adopted.deduplicated
          ? `正式版本 ${adopted.versionNo} 已存在`
          : `已生成正式版本 ${adopted.versionNo}`,
      );
      await refreshDetailAndVersions({ selectLatest: true });
      // 候选状态可能已变为 adopted：重新读取当前预览
      if (selectedCandidate?.id === adoptTargetId) {
        try {
          setSelectedCandidate(await fetchChapterCandidate(workId, chapterId, adoptTargetId));
        } catch {
          // 状态刷新失败不覆盖采纳成功提示
        }
      }
      void refreshSession();
    } catch (caught) {
      if (handleSessionError(caught, router)) {
        return;
      }
      setAdoptError(messageOf(caught));
    } finally {
      setAdopting(false);
    }
  }

  if (state.status === 'loading') {
    return (
      <main className="page">
        <p className="hint" role="status">
          正在加载…
        </p>
      </main>
    );
  }

  const generatable = detail === null ? false : canGenerateChapter(detail.chapter.status);
  const taskActive = latestTask !== null && shouldPollTask(latestTask.status);
  const plan = selectedCandidate === null ? null : displayPlan(selectedCandidate.structuredPlan);
  const reviewPanel = reviewPanelView({
    state: reviewState,
    review,
    errorText: reviewError,
  });
  const continuityPanel = continuityReviewPanelView(
    continuityState,
    continuityReview,
    continuityErrorCode,
  );
  // 显式入队入口（C1-D-D-D-O）：门禁全部收敛到这个纯函数视图模型。
  const enqueueControl = continuityReviewEnqueueControl({
    candidateStatus: selectedCandidate?.status ?? null,
    continuityState,
    reviewPresent: continuityReview !== null,
    inFlight: continuityEnqueueing,
  });
  // issue 因 404 / 新 run 消失时，处置提示移到面板层，避免静默丢失。
  const orphanDispositionError =
    continuityPanel.issues.length === 0
      ? (Object.values(continuityDispositionErrors)[0] ?? null)
      : (Object.entries(continuityDispositionErrors).find(
          ([issueId]) => !continuityPanel.issues.some((issue) => issue.id === issueId),
        )?.[1] ?? null);
  const summaryPanel = summaryPanelView({ state: summaryState, errorText: summaryError });
  // 事实区（A2-E）：提取入口的"为什么不能提取"与两种空态文案都由纯函数推导。
  const factsHint = factsExtractHint({
    chapterStatus: detail?.chapter.status ?? null,
    selectedVersionId: selectedVersion?.id ?? null,
    latestVersionId: versions[0]?.id ?? null,
    versionLoading,
  });
  const factsEmpty = factsEmptyView({ filter: factFilter, allTotal: factsAllTotal });
  // 事实区（A2-F-C）：章节未定稿时整个决定入口不出现。
  const factsDecisionHint =
    detail !== null && detail.chapter.status !== 'finalized'
      ? FACT_DECISION_NOT_FINALIZED_HINT
      : '';
  const reviewIssues = review?.run?.issues ?? [];
  const adoptCandidate =
    detail?.candidates.find((candidate) => candidate.id === adoptTargetId) ?? null;
  const latestVersion = versions[0] ?? null;
  const editorMetrics = draftMetrics(draft);
  const canEditCurrentVersion = canEditSelectedVersion(selectedVersion?.id ?? null, versions);
  const editingVersionNo = editor?.versionNo ?? null;

  return (
    <main className="page">
      <div className="toolbar">
        <div>
          <Link
            href={`/works/${workId}/chapters`}
            className="back-link"
            onClick={(event) => {
              // 客户端导航不触发 beforeunload：有未保存草稿时先拦下来确认。
              // 没有修改时交给 Link 自己导航，避免多压一条历史记录。
              if (!draftDirty) {
                return;
              }
              event.preventDefault();
              requestLeave('navigate', `/works/${workId}/chapters`);
            }}
            data-testid="back-to-chapters"
          >
            ← 返回章节列表
          </Link>
          <h1 data-testid="chapter-heading">
            {detail === null
              ? '章节'
              : `第 ${detail.chapter.chapterNo} 章 · ${detail.chapter.title}`}
          </h1>
          <p className="subtitle" data-testid="workbench-work-title">
            {work === null ? '' : `《${work.title}》`}
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => requestLeave('logout')}
          data-testid="logout"
        >
          退出登录
        </button>
      </div>

      {loadError === '' ? null : (
        <div className="card">
          <p className="alert alert--error" role="alert" data-testid="chapter-load-error">
            {loadError}
          </p>
          <Link
            href={`/works/${workId}/chapters`}
            className="btn-secondary"
            onClick={(event) => {
              if (!draftDirty) {
                return;
              }
              event.preventDefault();
              requestLeave('navigate', `/works/${workId}/chapters`);
            }}
          >
            返回章节列表
          </Link>
        </div>
      )}

      {loading ? (
        <p className="hint" role="status">
          正在加载章节…
        </p>
      ) : null}

      {notice === null ? null : (
        <p
          className={notice.tone === 'ok' ? 'alert alert--ok' : 'alert alert--warn'}
          role="status"
          data-testid="workbench-notice"
        >
          {notice.text}
        </p>
      )}

      {detail === null || loadError !== '' ? null : (
        <>
          <div className="card">
            <div className="status-row">
              <h2>章节状态</h2>
              <span className="badge" data-testid="chapter-status">
                {chapterStatusLabel(detail.chapter.status)}
              </span>
            </div>
            <dl className="kv">
              <dt>章号</dt>
              <dd>{detail.chapter.chapterNo}</dd>
              <dt>标题</dt>
              <dd>{detail.chapter.title}</dd>
              <dt>单章目标字数</dt>
              <dd data-testid="chapter-target-words">{work?.targetWordsPerChapter ?? '—'}</dd>
            </dl>
          </div>

          <div className="card">
            <h2>生成</h2>
            <p className="hint" data-testid="task-progress">
              {taskProgressLabel(latestTask)}
            </p>
            {latestTask === null ? null : (
              <p className="hint">
                任务状态：{taskStatusLabel(latestTask.status)} · 尝试 {latestTask.attemptCount}/
                {latestTask.maxAttempts}
                {latestTask.currentStep === null
                  ? ''
                  : ` · ${
                      taskStepLabelForStatus(latestTask.currentStep, latestTask.status) ??
                      latestTask.currentStep
                    }`}
              </p>
            )}

            {latestTask?.status === 'failed' ? (
              <p className="alert alert--error" role="alert" data-testid="task-error">
                {latestTask.errorCode ?? 'TASK_FAILED'}
                {latestTask.errorMessage === null ? '' : `：${latestTask.errorMessage}`}
              </p>
            ) : null}

            {taskActive ? (
              <div className="row-actions">
                <button
                  type="button"
                  className="btn-danger btn-small"
                  onClick={() => void handleCancel()}
                  disabled={cancelling}
                  aria-busy={cancelling}
                  data-testid="task-cancel"
                >
                  {cancelling ? '取消中…' : '取消生成'}
                </button>
              </div>
            ) : null}
            {cancelError === '' ? null : (
              <p className="alert alert--error" role="alert" data-testid="cancel-error">
                {cancelError}
              </p>
            )}

            {generatable ? (
              <form onSubmit={(event) => void handleGenerate(event)}>
                <div className="field">
                  <label htmlFor="generate-target-words">目标字数（2500–4000）</label>
                  <input
                    id="generate-target-words"
                    type="number"
                    min={MIN_CHAPTER_TARGET_WORDS}
                    max={MAX_CHAPTER_TARGET_WORDS}
                    step={100}
                    value={targetWords}
                    onChange={(event) => setTargetWords(event.target.value)}
                    data-testid="generate-target-words"
                  />
                </div>
                <div className="chapter-form">
                  <div className="field">
                    <label htmlFor="generate-tone">语气（可选）</label>
                    <input
                      id="generate-tone"
                      type="text"
                      maxLength={100}
                      value={tone}
                      onChange={(event) => setTone(event.target.value)}
                      placeholder="例如：克制"
                      data-testid="generate-tone"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="generate-pov">视角（可选）</label>
                    <input
                      id="generate-pov"
                      type="text"
                      maxLength={100}
                      value={pointOfView}
                      onChange={(event) => setPointOfView(event.target.value)}
                      placeholder="例如：第三人称限知"
                      data-testid="generate-poi"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="generate-pacing">节奏（可选）</label>
                    <input
                      id="generate-pacing"
                      type="text"
                      maxLength={100}
                      value={pacing}
                      onChange={(event) => setPacing(event.target.value)}
                      placeholder="例如：中速"
                      data-testid="generate-pacing"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={generating || taskActive}
                  aria-busy={generating}
                  data-testid="generate-submit"
                >
                  {generating ? '提交中…' : taskActive ? '生成中…' : '提交生成'}
                </button>
              </form>
            ) : (
              <p className="alert alert--error" data-testid="chapter-closed-hint">
                章节已定稿或已废弃，不能继续生成候选。
              </p>
            )}

            {generateError === '' ? null : (
              <p className="alert alert--error" role="alert" data-testid="generate-error">
                {generateError}
              </p>
            )}
          </div>

          <div className="card">
            <h2>候选</h2>
            {detail.candidates.length === 0 ? (
              <p className="hint" data-testid="candidates-empty">
                还没有候选。提交生成后，Worker 完成时会出现在这里。
              </p>
            ) : (
              <ul className="chapter-list" data-testid="candidate-list">
                {detail.candidates.map((candidate) => (
                  <li className="chapter-item" key={candidate.id} data-testid="candidate-item">
                    <div className="chapter-item__main">
                      <h3>
                        {candidate.status === 'adopted' ? '已采纳' : '待采纳'} ·{' '}
                        {candidate.wordCount} 字
                      </h3>
                      <p className="hint">生成时间：{formatDateTime(candidate.createdAt)}</p>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary btn-small"
                      onClick={() => void openCandidate(candidate.id)}
                      disabled={candidateLoadingId !== null}
                      data-testid="candidate-preview"
                    >
                      {candidateLoadingId === candidate.id ? '读取中…' : '预览'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {candidateError === '' ? null : (
              <p className="alert alert--error" role="alert" data-testid="candidate-error">
                {candidateError}
              </p>
            )}
          </div>

          {selectedCandidate === null ? null : (
            <div className="card" data-testid="candidate-panel">
              <div className="status-row">
                <h2>候选正文</h2>
                <span className="badge" data-testid="candidate-status">
                  {selectedCandidate.status === 'adopted' ? '已采纳' : '待采纳'}
                </span>
              </div>
              <dl className="kv">
                <dt>字数</dt>
                <dd data-testid="candidate-word-count">{selectedCandidate.wordCount}</dd>
                <dt>生成时间</dt>
                <dd data-testid="candidate-created-at">
                  {formatDateTime(selectedCandidate.createdAt)}
                </dd>
              </dl>

              {plan === null ? (
                <p className="hint">结构化计划不可用。</p>
              ) : (
                <details className="plan" data-testid="candidate-plan">
                  <summary>结构化计划</summary>
                  <p>
                    <strong>目标：</strong>
                    {plan.goal}
                  </p>
                  <p>
                    <strong>必须包含：</strong>
                    {plan.mustInclude.length === 0 ? '（未指定）' : plan.mustInclude.join('、')}
                  </p>
                  {plan.scenes.length === 0 ? null : (
                    <ol>
                      {plan.scenes.map((scene, index) => (
                        <li key={`${String(index)}:${scene.purpose}`}>
                          {scene.purpose}｜{scene.location}｜{scene.conflict}｜{scene.outcome}
                        </li>
                      ))}
                    </ol>
                  )}
                </details>
              )}

              <pre className="chapter-text" data-testid="candidate-content">
                {selectedCandidate.content}
              </pre>

              <section
                className={`review review--${reviewPanel.tone}`}
                data-testid="review-panel"
                aria-live="polite"
              >
                <div className="review__head">
                  <h3>审阅结果</h3>
                  {reviewPanel.counts === null ? null : (
                    <span className="hint" data-testid="review-counts">
                      {reviewCountsLabel(reviewPanel.counts)}
                    </span>
                  )}
                </div>
                <p
                  className={`review__status review__status--${reviewPanel.tone}`}
                  data-testid="review-status"
                >
                  {reviewPanel.text}
                </p>
                {reviewPanel.detail === '' ? null : (
                  <p className="hint" data-testid="review-detail">
                    {reviewPanel.detail}
                  </p>
                )}
                {reviewPanel.canRetry ? (
                  <button
                    type="button"
                    className="btn-secondary btn-small"
                    onClick={() => {
                      void loadReview(selectedCandidate.id);
                    }}
                    data-testid="review-retry"
                  >
                    重新读取
                  </button>
                ) : null}
                {reviewIssues.length === 0 ? null : (
                  <ol className="review__issues" data-testid="review-issues">
                    {reviewIssues.map((issue) => (
                      <li className="review__issue" key={issue.id} data-testid="review-issue">
                        <p className="review__issue-meta">
                          <span
                            className={`badge badge--${reviewSeverityTone(issue.severity)}`}
                            data-testid="review-issue-severity"
                          >
                            {reviewSeverityLabel(issue.severity)}
                          </span>
                          <span className="badge" data-testid="review-issue-type">
                            {reviewTypeLabel(issue.type)}
                          </span>
                        </p>
                        {/* 纯文本渲染：evidence 是正文原句，可能包含 <、> 或 HTML 片段 */}
                        <p className="review__issue-text" data-testid="review-issue-evidence">
                          {issue.evidence}
                        </p>
                        <p
                          className="review__issue-text review__issue-suggestion"
                          data-testid="review-issue-suggestion"
                        >
                          建议：{issue.suggestion}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
                {reviewPanel.tone === 'ok' || reviewPanel.tone === 'warn' ? (
                  <p className="hint" data-testid="review-hint">
                    检查结果仅供作者参考，不会自动修改正文，也不阻止采纳。
                  </p>
                ) : null}
              </section>

              {/* 连续性审阅（C1-D-D-D-K/Q-C）：只读结果与逐条一次性处置；无采纳 / 写回 / 修订入口 */}
              <section
                className={`review review--${continuityPanel.tone}`}
                data-testid="continuity-review-panel"
                aria-live="polite"
              >
                <div className="review__head">
                  <h3>连续性审阅</h3>
                </div>
                <p
                  className={`review__status review__status--${continuityPanel.tone}`}
                  data-testid="continuity-review-status"
                >
                  {continuityPanel.text}
                </p>
                {continuityPanel.detail === '' ? null : (
                  <p className="hint" data-testid="continuity-review-detail">
                    {continuityPanel.detail}
                  </p>
                )}
                {continuityPanel.canReload ? (
                  <button
                    type="button"
                    className="btn-secondary btn-small"
                    onClick={() => {
                      cancelContinuityEnqueue();
                      void loadContinuityReview(selectedCandidate.id);
                    }}
                    data-testid="continuity-review-reload"
                  >
                    重新读取
                  </button>
                ) : null}

                {enqueueControl.visible ? (
                  <button
                    type="button"
                    className="btn-secondary btn-small"
                    onClick={() => {
                      void requestContinuityReviewNow();
                    }}
                    disabled={enqueueControl.disabled}
                    aria-busy={enqueueControl.disabled}
                    data-testid="continuity-review-enqueue"
                  >
                    {enqueueControl.label}
                  </button>
                ) : null}

                {continuityEnqueueError === '' ? null : (
                  <p
                    className="alert alert--warn"
                    role="alert"
                    data-testid="continuity-review-enqueue-error"
                  >
                    {continuityEnqueueError}
                  </p>
                )}

                {continuityPanel.task === null ? null : (
                  <dl className="kv" data-testid="continuity-review-task">
                    <dt>任务状态</dt>
                    <dd data-testid="continuity-review-task-status">
                      {continuityPanel.task.statusLabel}
                    </dd>
                    {continuityPanel.task.stepLabel === null ? null : (
                      <>
                        <dt>当前步骤</dt>
                        <dd data-testid="continuity-review-task-step">
                          {continuityPanel.task.stepLabel}
                        </dd>
                      </>
                    )}
                    {continuityPanel.task.errorCode === null ? null : (
                      <>
                        <dt>任务错误码</dt>
                        <dd data-testid="continuity-review-task-error-code">
                          {continuityPanel.task.errorCode}
                        </dd>
                      </>
                    )}
                  </dl>
                )}

                {continuityPanel.runMissing ? (
                  <p className="hint" data-testid="continuity-review-run-missing">
                    {CONTINUITY_RUN_MISSING_TEXT}
                  </p>
                ) : null}

                {continuityPanel.run === null ? null : (
                  <dl className="kv" data-testid="continuity-review-run">
                    <dt>运行状态</dt>
                    <dd data-testid="continuity-review-run-status">
                      {continuityPanel.run.statusLabel}
                    </dd>
                    {continuityPanel.run.passedLabel === null ? null : (
                      <>
                        <dt>结论</dt>
                        <dd data-testid="continuity-review-run-passed">
                          {continuityPanel.run.passedLabel}
                        </dd>
                      </>
                    )}
                    <dt>问题数</dt>
                    <dd data-testid="continuity-review-issue-count">
                      {continuityPanel.run.issueCount}
                    </dd>
                    <dt>尝试次数</dt>
                    <dd data-testid="continuity-review-attempt-no">
                      {continuityPanel.run.attemptNo}
                    </dd>
                    <dt>创建时间</dt>
                    <dd>{formatDateTime(continuityPanel.run.createdAt)}</dd>
                    <dt>开始时间</dt>
                    <dd>{formatDateTime(continuityPanel.run.startedAt)}</dd>
                    {continuityPanel.run.finishedAt === null ? null : (
                      <>
                        <dt>结束时间</dt>
                        <dd>{formatDateTime(continuityPanel.run.finishedAt)}</dd>
                      </>
                    )}
                    {continuityPanel.run.errorCode === null ? null : (
                      <>
                        <dt>运行错误码</dt>
                        <dd data-testid="continuity-review-run-error-code">
                          {continuityPanel.run.errorCode}
                        </dd>
                      </>
                    )}
                  </dl>
                )}

                {continuityPanel.run?.memoryTruncated === true ? (
                  <p className="alert alert--warn" data-testid="continuity-review-truncated">
                    {CONTINUITY_MEMORY_TRUNCATED_TEXT}
                  </p>
                ) : null}

                {continuityPanel.issues.length === 0 ? null : (
                  <ol className="review__issues" data-testid="continuity-review-issues">
                    {continuityPanel.issues.map((issue) => {
                      const dispositionActions = continuityIssueDispositionActions({
                        canDispose: issue.disposition.canDispose,
                        inFlight: continuityDispositionIssueIds.includes(issue.id),
                      });
                      const dispositionError = continuityDispositionErrors[issue.id] ?? null;
                      const revisionEntry =
                        revisionCandidateEntries[issue.id] ?? CONTINUITY_REVISION_IDLE_ENTRY;
                      const revisionError = revisionCandidateErrors[issue.id] ?? '';
                      const revisionControl = continuityRevisionCandidateControl({
                        canGenerate: canGenerateContinuityRevision({
                          panelState: continuityPanel.state,
                          runStatus: continuityReview?.run?.status ?? null,
                          runPassed: continuityReview?.run?.passed ?? null,
                          issueDisposition: issue.disposition.decision,
                          readState: revisionEntry.state,
                        }),
                        inFlight: revisionCandidateIssueIds.includes(issue.id),
                      });
                      const revisionView =
                        revisionEntry.state === 'present' && revisionEntry.candidate !== null
                          ? continuityRevisionCandidateView(revisionEntry.candidate)
                          : null;
                      const revisionCommitControl = continuityRevisionCommitControl({
                        canCommit: canCommitContinuityRevision({
                          revisionState: revisionEntry.state,
                          revisionCandidateId: revisionEntry.candidate?.candidateId ?? null,
                          revisionRunId: revisionEntry.candidate?.sourceRunId ?? null,
                          currentRunId: continuityReview?.run?.id ?? null,
                          revisionSourceCandidateId:
                            revisionEntry.candidate?.sourceCandidateId ?? null,
                          currentSourceCandidateId: selectedCandidate.id,
                          sourceCandidateStatus: selectedCandidate.status,
                          chapterStatus: detail?.chapter.status ?? null,
                          committed: revisionCommitNotices[issue.id] !== undefined,
                        }),
                        inFlight: revisionCommitIssueIds.includes(issue.id),
                      });
                      const revisionCommitError = revisionCommitErrors[issue.id] ?? '';
                      const revisionCommitNotice = revisionCommitNotices[issue.id] ?? '';
                      return (
                        <li
                          className="review__issue"
                          key={issue.id}
                          data-testid="continuity-review-issue"
                        >
                          <p className="review__issue-meta">
                            <span
                              className={`badge badge--${issue.severityTone}`}
                              data-testid="continuity-review-issue-severity"
                            >
                              {issue.severityLabel}
                            </span>
                            <span className="badge" data-testid="continuity-review-issue-category">
                              {issue.categoryLabel}
                            </span>
                          </p>
                          {/* 纯文本渲染：证据来自正文原句，可能包含 <、> 或 HTML 片段 */}
                          <p
                            className="review__issue-text"
                            data-testid="continuity-review-issue-evidence"
                          >
                            {issue.evidence}
                          </p>
                          <p
                            className="review__issue-text"
                            data-testid="continuity-review-issue-explanation"
                          >
                            说明：{issue.explanation}
                          </p>
                          <p
                            className="review__issue-text review__issue-suggestion"
                            data-testid="continuity-review-issue-suggestion"
                          >
                            建议：{issue.suggestion}
                          </p>
                          {issue.references.hasAny ? (
                            <div className="hint" data-testid="continuity-review-issue-refs">
                              {issue.references.factIds.length === 0 ? null : (
                                <p data-testid="continuity-review-issue-ref-facts">
                                  相关事实：{issue.references.factIds.join('、')}
                                </p>
                              )}
                              {issue.references.nodeKeys.length === 0 ? null : (
                                <p data-testid="continuity-review-issue-ref-nodes">
                                  相关设定：{issue.references.nodeKeys.join('、')}
                                </p>
                              )}
                              {issue.references.chapterLabels.length === 0 ? null : (
                                <p data-testid="continuity-review-issue-ref-chapters">
                                  相关章节：{issue.references.chapterLabels.join('、')}
                                </p>
                              )}
                            </div>
                          ) : null}
                          {issue.disposition.decided ? (
                            <p
                              className="review__issue-disposition"
                              data-testid="continuity-review-issue-disposition"
                            >
                              <span
                                className="badge"
                                data-testid="continuity-review-issue-disposition-badge"
                              >
                                {issue.disposition.badgeLabel}
                              </span>
                              {issue.disposition.decidedAt === null ? null : (
                                <span
                                  className="hint"
                                  data-testid="continuity-review-issue-disposition-time"
                                >
                                  {formatDateTime(issue.disposition.decidedAt)}
                                </span>
                              )}
                            </p>
                          ) : dispositionActions.visible ? (
                            <div
                              className="review__issue-actions"
                              data-testid="continuity-review-issue-actions"
                            >
                              <button
                                type="button"
                                className="btn-secondary btn-small"
                                onClick={() => {
                                  void submitContinuityIssueDisposition(issue.id, 'handled');
                                }}
                                disabled={dispositionActions.disabled}
                                aria-busy={dispositionActions.busy}
                                data-testid="continuity-review-issue-handle"
                              >
                                {dispositionActions.handleLabel}
                              </button>
                              <button
                                type="button"
                                className="btn-secondary btn-small"
                                onClick={() => {
                                  void submitContinuityIssueDisposition(issue.id, 'ignored');
                                }}
                                disabled={dispositionActions.disabled}
                                aria-busy={dispositionActions.busy}
                                data-testid="continuity-review-issue-ignore"
                              >
                                {dispositionActions.ignoreLabel}
                              </button>
                              <span
                                className="hint"
                                data-testid="continuity-review-issue-disposition-hint"
                              >
                                {dispositionActions.hint}
                              </span>
                            </div>
                          ) : null}
                          {dispositionError === null ? null : (
                            <p
                              className="alert alert--warn"
                              role="alert"
                              data-testid="continuity-review-issue-disposition-error"
                            >
                              {dispositionError.text}
                            </p>
                          )}
                          {/* 修订候选（C1-D-D-D-R-D）：已有候选只读展示；仅未处置 + 明确 404 才显示生成入口 */}
                          {revisionView === null ? null : (
                            <div
                              className="summary-card summary-card--info"
                              data-testid="continuity-revision-candidate-panel"
                            >
                              <p
                                className="hint"
                                data-testid="continuity-revision-candidate-source-locked"
                              >
                                {revisionView.sourceLockedLabel}
                              </p>
                              <dl className="kv">
                                <dt>字数</dt>
                                <dd data-testid="continuity-revision-candidate-word-count">
                                  {revisionView.wordCountLabel}
                                </dd>
                                <dt>生成时间</dt>
                                <dd data-testid="continuity-revision-candidate-created-at">
                                  {formatDateTime(revisionView.createdAt)}
                                </dd>
                              </dl>
                              <p
                                className="review__issue-text"
                                data-testid="continuity-revision-candidate-change-summary"
                              >
                                修改摘要：{revisionView.changeSummary}
                              </p>
                              <p
                                className="review__issue-text review__issue-suggestion"
                                data-testid="continuity-revision-candidate-evidence"
                              >
                                处理的问题证据：{revisionView.addressedIssueEvidence}
                              </p>
                              <p
                                className="review__issue-text"
                                data-testid="continuity-revision-candidate-content"
                              >
                                {revisionView.content}
                              </p>
                              <p className="hint" data-testid="continuity-revision-candidate-note">
                                修订候选仅供作者查看，不会自动采纳、替换正文或标记问题。
                              </p>
                              {revisionCommitControl.visible ? (
                                <p
                                  className="hint"
                                  data-testid="continuity-revision-candidate-commit-note"
                                >
                                  {CONTINUITY_REVISION_COMMIT_NOTE}
                                </p>
                              ) : null}
                              {revisionCommitControl.visible ? (
                                <button
                                  type="button"
                                  className="btn-secondary btn-small"
                                  onClick={() => {
                                    setRevisionCommitTarget(issue.id);
                                  }}
                                  disabled={revisionCommitControl.disabled}
                                  aria-busy={revisionCommitControl.busy}
                                  data-testid="continuity-revision-candidate-commit"
                                >
                                  {revisionCommitControl.label}
                                </button>
                              ) : null}
                              {revisionCommitNotice === '' ? null : (
                                <p
                                  className="alert alert--ok"
                                  role="status"
                                  data-testid="continuity-revision-candidate-commit-success"
                                >
                                  {revisionCommitNotice}
                                </p>
                              )}
                              {revisionCommitError === '' ? null : (
                                <p
                                  className="alert alert--warn"
                                  role="alert"
                                  data-testid="continuity-revision-candidate-commit-error"
                                >
                                  {revisionCommitError}
                                </p>
                              )}
                            </div>
                          )}
                          {revisionEntry.state === 'error' ? (
                            <>
                              <p
                                className="alert alert--warn"
                                role="alert"
                                data-testid="continuity-revision-candidate-read-error"
                              >
                                {CONTINUITY_REVISION_READ_ERROR_TEXT}
                              </p>
                              <button
                                type="button"
                                className="btn-secondary btn-small"
                                onClick={() => {
                                  clearRevisionCandidateError(issue.id);
                                  void readRevisionCandidate(issue.id);
                                }}
                                data-testid="continuity-revision-candidate-reload"
                              >
                                {CONTINUITY_REVISION_RELOAD_LABEL}
                              </button>
                            </>
                          ) : null}
                          {revisionEntry.state === 'loading' &&
                          revisionView === null &&
                          revisionError === '' ? (
                            <p className="hint" data-testid="continuity-revision-candidate-loading">
                              正在读取修订候选…
                            </p>
                          ) : null}
                          {revisionControl.visible ? (
                            <button
                              type="button"
                              className="btn-secondary btn-small"
                              onClick={() => {
                                void submitContinuityRevisionCandidate(issue.id);
                              }}
                              disabled={revisionControl.disabled}
                              aria-busy={revisionControl.busy}
                              data-testid="continuity-revision-candidate-generate"
                            >
                              {revisionControl.label}
                            </button>
                          ) : null}
                          {revisionError === '' ? null : (
                            <>
                              <p
                                className="alert alert--warn"
                                role="alert"
                                data-testid="continuity-revision-candidate-error"
                              >
                                {revisionError}
                              </p>
                              {revisionEntry.state === 'missing' &&
                              issue.disposition.decision === null ? (
                                <button
                                  type="button"
                                  className="btn-secondary btn-small"
                                  onClick={() => {
                                    clearRevisionCandidateError(issue.id);
                                    void readRevisionCandidate(issue.id);
                                  }}
                                  data-testid="continuity-revision-candidate-error-reload"
                                >
                                  {CONTINUITY_REVISION_RELOAD_LABEL}
                                </button>
                              ) : null}
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}

                {/* 404 / 新 run 会让原 issue 消失，记录变化提示需留在面板层。 */}
                {orphanDispositionError === null ? null : (
                  <p
                    className="alert alert--warn"
                    role="alert"
                    data-testid="continuity-review-disposition-error"
                  >
                    {orphanDispositionError.text}
                  </p>
                )}

                {continuityPanel.tone === 'ok' || continuityPanel.tone === 'warn' ? (
                  <p className="hint" data-testid="continuity-review-hint">
                    检查结果仅供作者参考，不会自动修改正文，也不阻止采纳。
                  </p>
                ) : null}
              </section>

              {selectedCandidate.status === 'candidate' ? (
                generatable ? (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      setAdoptError('');
                      setAdoptTargetId(selectedCandidate.id);
                    }}
                    data-testid="candidate-adopt"
                  >
                    采纳为正式版本
                  </button>
                ) : (
                  <p className="alert alert--error" data-testid="candidate-adopt-closed">
                    章节已定稿或已废弃，不能采纳候选。
                  </p>
                )
              ) : null}
              {adoptError === '' ? null : (
                <p className="alert alert--error" role="alert" data-testid="adopt-error">
                  {adoptError}
                </p>
              )}
            </div>
          )}

          <div className="card">
            <div className="status-row">
              <h2>正式版本</h2>
              {editor !== null ? null : versions.length === 0 ? (
                <button
                  type="button"
                  className="btn-secondary btn-small"
                  onClick={() => void openEditor()}
                  data-testid="editor-open"
                >
                  手动创建第一版
                </button>
              ) : canEditCurrentVersion ? (
                <button
                  type="button"
                  className="btn-secondary btn-small"
                  onClick={() => void openEditor()}
                  data-testid="editor-open"
                >
                  编辑最新版本（版本 {latestVersion?.versionNo ?? ''}）
                </button>
              ) : null}
            </div>
            {versions.length === 0 ? (
              <p className="hint" data-testid="versions-empty">
                还没有正式版本。采纳候选后会生成版本 1，也可以手动创建第一版。
              </p>
            ) : (
              <ul className="version-list" data-testid="version-list">
                {versions.map((version) => (
                  <li key={version.id}>
                    <button
                      type="button"
                      className={
                        selectedVersion?.id === version.id
                          ? 'version-item version-item--active'
                          : 'version-item'
                      }
                      onClick={() => void openVersion(version.id)}
                      disabled={editor !== null}
                      data-testid="version-item"
                    >
                      <span>版本 {version.versionNo}</span>
                      <span className="hint">
                        {versionSourceLabel(version.source)} · {version.wordCount} 字 ·{' '}
                        {formatDateTime(version.createdAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {detail !== null && detail.chapter.status === 'in_review' ? (
              editor !== null ? (
                // 定稿只锁数据库里的最新正式版本，编辑器草稿不在其中：
                // 编辑器打开时既不给按钮，也明确告诉作者该怎么做。
                <p className="hint" data-testid="finalize-editor-hint">
                  请先保存当前正文或关闭编辑器，再定稿。
                </p>
              ) : selectedVersion === null ? null : selectedVersion.id === versions[0]?.id ? (
                // 读取版本期间 `selectedVersion` 还是上一个值：直接不渲染入口，
                // 避免用旧版本信息发起定稿；提交中也不显示（确认弹窗里有进度）。
                versionLoading || finalizing ? null : (
                  <div className="row-actions">
                    <button
                      type="button"
                      className="btn-primary btn-small"
                      onClick={requestFinalize}
                      disabled={restoring || savingVersion}
                      data-testid="finalize-open"
                    >
                      定稿最新版本（版本 {selectedVersion.versionNo}）
                    </button>
                  </div>
                )
              ) : versionLoading ? null : (
                <p className="hint" data-testid="finalize-history-hint">
                  定稿仅支持最新版本，请先选择最新版本。
                </p>
              )
            ) : null}

            {finalizeError === null ? null : (
              <div className="alert alert--error" role="alert" data-testid="finalize-error">
                <p>{finalizeError.message}</p>
                {finalizeError.code === 'CHAPTER_VERSION_CONFLICT' ? (
                  <button
                    type="button"
                    className="btn-secondary btn-small"
                    onClick={() => void reloadLatestAfterFinalizeConflict()}
                    data-testid="finalize-reload-latest"
                  >
                    载入最新版本
                  </button>
                ) : null}
              </div>
            )}

            {versions.length > 0 &&
            !canEditCurrentVersion &&
            editor === null &&
            detail?.chapter.status !== 'finalized' ? (
              <>
                <p className="hint" data-testid="version-readonly-hint">
                  历史版本只读，请先选择最新版本再编辑。
                  <button
                    type="button"
                    className="btn-secondary btn-small"
                    onClick={() => {
                      const latest = versions[0];
                      if (latest !== undefined) {
                        void openVersion(latest.id);
                      }
                    }}
                    data-testid="version-select-latest"
                  >
                    选择最新版本
                  </button>
                </p>
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn-secondary btn-small"
                    onClick={requestRestore}
                    disabled={restoring}
                    data-testid="version-restore"
                  >
                    {restoring ? '恢复中…' : '恢复此版本为新版本'}
                  </button>
                </div>
              </>
            ) : null}

            {restoreError === null ? null : (
              <div className="alert alert--error" role="alert" data-testid="restore-error">
                <p>{restoreError.message}</p>
                {restoreError.code === 'CHAPTER_VERSION_CONFLICT' ? (
                  <button
                    type="button"
                    className="btn-secondary btn-small"
                    onClick={() => void reloadLatestAfterRestoreConflict()}
                    data-testid="restore-reload-latest"
                  >
                    载入最新版本
                  </button>
                ) : null}
              </div>
            )}

            {versions.length > 0 && editor === null ? (
              <div className="row-actions">
                <button
                  type="button"
                  className="btn-secondary btn-small"
                  onClick={compareOpen ? closeCompare : openCompare}
                  aria-expanded={compareOpen}
                  data-testid="compare-toggle"
                >
                  {compareOpen ? '收起版本对比' : '版本对比'}
                </button>
              </div>
            ) : null}

            {!compareOpen || versions.length === 0 ? null : (
              <section className="compare-panel" aria-label="版本对比" data-testid="compare-panel">
                <div className="compare-selectors">
                  <label className="compare-field">
                    <span>起始版本</span>
                    <select
                      value={compareFromId}
                      onChange={(event) => changeCompareFrom(event.target.value)}
                      disabled={compareLoading}
                      data-testid="compare-from"
                    >
                      {versions.map((version) => (
                        <option key={version.id} value={version.id}>
                          版本 {version.versionNo}（{versionSourceLabel(version.source)}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="compare-field">
                    <span>目标版本</span>
                    <select
                      value={compareToId}
                      onChange={(event) => changeCompareTo(event.target.value)}
                      disabled={compareLoading}
                      data-testid="compare-to"
                    >
                      {versions.map((version) => (
                        <option key={version.id} value={version.id}>
                          版本 {version.versionNo}（{versionSourceLabel(version.source)}）
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {compareLoading ? (
                  <p className="hint" role="status" data-testid="compare-loading">
                    正在对比…
                  </p>
                ) : null}

                {compareError === null ? null : (
                  <p className="alert alert--error" role="alert" data-testid="compare-error">
                    {compareError.message}
                  </p>
                )}

                {compareDiff === null || compareLoading ? null : (
                  <div data-testid="compare-result">
                    <div className="compare-meta">
                      <span data-testid="compare-from-meta">
                        {diffVersionLabel(compareDiff.fromVersion, versionSourceLabel)}
                      </span>
                      <span aria-hidden="true">→</span>
                      <span data-testid="compare-to-meta">
                        {diffVersionLabel(compareDiff.toVersion, versionSourceLabel)}
                      </span>
                    </div>
                    <p className="hint" data-testid="compare-stats">
                      {diffStatsLabel(compareDiff.stats)}
                    </p>
                    {isIdenticalDiff(compareDiff.stats) ? (
                      <p className="alert alert--ok" data-testid="compare-identical">
                        两个版本内容一致。
                      </p>
                    ) : null}
                    <ol className="diff-view" data-testid="diff-lines">
                      {compareDiff.lines.map((line, index) => (
                        <li
                          key={`${line.kind}-${line.oldLineNo ?? 'x'}-${line.newLineNo ?? 'x'}-${index}`}
                          className={diffLineClass(line.kind)}
                          data-kind={line.kind}
                          data-testid="diff-line"
                        >
                          <span className="diff-line__no" aria-hidden="true">
                            {lineNoPlaceholder(line.oldLineNo)}
                          </span>
                          <span className="diff-line__no" aria-hidden="true">
                            {lineNoPlaceholder(line.newLineNo)}
                          </span>
                          <span className="diff-line__label">{diffLineLabel(line.kind)}</span>
                          <span className="diff-line__text">{line.text}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </section>
            )}

            {selectedVersion === null ? null : (
              <div data-testid="version-reader">
                <div className="status-row">
                  <h3>版本 {selectedVersion.versionNo}</h3>
                  <span className="badge badge--ok" data-testid="version-source">
                    {versionSourceLabel(selectedVersion.source)}
                  </span>
                </div>
                <p className="hint" data-testid="version-meta">
                  {selectedVersion.wordCount} 字 · 创建于{' '}
                  {formatDateTime(selectedVersion.createdAt)}
                </p>
                {versionLoading ? (
                  <p className="hint" role="status">
                    正在读取正文…
                  </p>
                ) : (
                  <pre className="chapter-text" data-testid="version-content">
                    {selectedVersion.content}
                  </pre>
                )}

                <section
                  className={`summary-card summary-card--${summaryPanel.tone}`}
                  data-testid="version-summary"
                  aria-live="polite"
                >
                  <div className="summary-card__head">
                    <h4 data-testid="version-summary-title">{summaryPanel.text}</h4>
                    {versionSummary === null ? null : (
                      <span className="hint" data-testid="version-summary-meta">
                        {summaryMetaLabel(
                          versionSummary.versionNo,
                          formatDateTime(versionSummary.createdAt),
                        )}
                      </span>
                    )}
                  </div>
                  {summaryPanel.detail === '' ? null : (
                    <p className="hint" data-testid="version-summary-detail">
                      {summaryPanel.detail}
                    </p>
                  )}
                  {summaryPanel.canRetry ? (
                    <button
                      type="button"
                      className="btn-secondary btn-small"
                      onClick={() => {
                        void loadVersionSummary(selectedVersion.id);
                      }}
                      data-testid="version-summary-retry"
                    >
                      重新读取
                    </button>
                  ) : null}
                  {/* 纯文本渲染：摘要可能包含 <、> 或 HTML 片段，绝不当作 HTML */}
                  {versionSummary === null ? null : (
                    <p className="summary-card__text" data-testid="version-summary-text">
                      {summaryBodyText(versionSummary.summary)}
                    </p>
                  )}
                </section>
              </div>
            )}
          </div>

          {detail === null || versions.length === 0 ? null : (
            <div className="card" data-testid="facts-panel">
              <div className="status-row">
                <h2>连续性事实</h2>
                {canExtractFactsNow || extractingFacts ? (
                  <button
                    type="button"
                    className="btn-primary btn-small"
                    onClick={() => void requestExtractFacts()}
                    disabled={extractingFacts}
                    data-testid="facts-extract"
                  >
                    {extractingFacts ? '提取中…' : '提取事实'}
                  </button>
                ) : null}
              </div>
              <p className="hint" data-testid="facts-intro">
                从当前定稿版本提取候选供人工审阅。只产生候选，不会自动修改人物、物品、势力、关系或境界。
              </p>
              {factsHint === '' ? null : (
                <p className="hint" data-testid="facts-extract-hint">
                  {factsHint}
                </p>
              )}
              {factsDecisionHint === '' ? null : (
                <p className="hint" data-testid="facts-decision-hint">
                  {factsDecisionHint}
                </p>
              )}
              {factExtractError === '' ? null : (
                <p className="alert alert--error" role="alert" data-testid="facts-extract-error">
                  {factExtractError}
                </p>
              )}
              {factExtractNoticeText === '' ? null : (
                <p className="alert alert--ok" data-testid="facts-extract-notice">
                  {factExtractNoticeText}
                </p>
              )}

              <div
                className="facts-filters"
                role="group"
                aria-label="按事实类型筛选"
                data-testid="facts-filters"
              >
                {FACT_FILTER_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={
                      option.value === factFilter
                        ? 'facts-filter facts-filter--active'
                        : 'facts-filter'
                    }
                    aria-pressed={option.value === factFilter}
                    onClick={() => {
                      applyFactFilter(option.value);
                    }}
                    data-testid="facts-filter"
                    data-fact-filter={option.value}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              {factsState === 'ready' && factPage !== null ? (
                <>
                  <p className="hint" data-testid="facts-total">
                    {factsTotalLabel(factPage.total, factFilter)}
                  </p>
                  {factPage.truncated ? (
                    <p className="alert alert--warn" role="status" data-testid="facts-truncated">
                      {factsTruncatedNotice(factPage.total)}
                    </p>
                  ) : null}
                </>
              ) : null}

              {factsState === 'loading' ? (
                <p className="hint" role="status" data-testid="facts-loading">
                  正在读取事实候选…
                </p>
              ) : null}

              {factsState === 'error' ? (
                <div className="alert alert--error" role="alert" data-testid="facts-error">
                  <p>{factsError === '' ? '事实候选读取失败，请稍后重试。' : factsError}</p>
                  <button
                    type="button"
                    className="btn-secondary btn-small"
                    onClick={() => {
                      applyFactFilter(factFilter);
                    }}
                    data-testid="facts-retry"
                  >
                    重新读取
                  </button>
                </div>
              ) : null}

              {factsState === 'ready' && factPage !== null && factPage.facts.length === 0 ? (
                <div className="facts-empty" data-testid="facts-empty">
                  <p data-testid="facts-empty-title">{factsEmpty.title}</p>
                  <p className="hint" data-testid="facts-empty-detail">
                    {factsEmpty.detail}
                  </p>
                </div>
              ) : null}

              {factsState === 'ready' && factPage !== null && factPage.facts.length > 0 ? (
                <ul className="facts-list" data-testid="facts-list">
                  {factPage.facts.map((fact) => {
                    const refs = factRefLabels(fact);
                    const decisionView = factDecisionView({
                      chapterStatus: detail?.chapter.status ?? null,
                      candidateSourceVersionId: fact.sourceVersionId,
                      latestVersionId: versions[0]?.id ?? null,
                      decision: fact.decision,
                      submitting: factDecisionPending[fact.id] !== undefined,
                    });
                    const decisionBadge = decisionView.badge;
                    const decisionError = factDecisionErrors[fact.id] ?? '';
                    return (
                      <li
                        className="facts-item"
                        key={fact.id}
                        data-testid="facts-item"
                        data-fact-id={fact.id}
                      >
                        <div className="facts-item__meta">
                          {/* 全部为 React 文本节点：summary / reason 里的 HTML 只会显示成文字 */}
                          <span className="badge" data-testid="facts-item-type">
                            {factTypeLabel(fact.factType)}
                          </span>
                          <span className="hint" data-testid="facts-item-version">
                            版本 v{fact.sourceVersionNo}
                          </span>
                          <span className="hint" data-testid="facts-item-created">
                            {formatDateTime(fact.createdAt)}
                          </span>
                        </div>
                        <p className="facts-item__summary" data-testid="facts-item-summary">
                          {fact.summary}
                        </p>
                        {fact.reason === '' ? null : (
                          <p className="facts-item__reason" data-testid="facts-item-reason">
                            {fact.reason}
                          </p>
                        )}
                        {refs.length === 0 ? null : (
                          <p className="facts-item__refs" data-testid="facts-item-refs">
                            {refs.map((label) => (
                              <span key={label}>{label}</span>
                            ))}
                          </p>
                        )}

                        {/* 已决：徽章 + 决定时间 + 声明；不再显示接受 / 拒绝按钮 */}
                        {decisionBadge !== null ? (
                          <div className="facts-item__decision" data-testid="facts-item-decision">
                            <span
                              className={factDecisionBadgeClass(decisionBadge.tone)}
                              data-testid="facts-item-decision-badge"
                            >
                              {decisionBadge.label}
                            </span>
                            <span className="hint" data-testid="facts-item-decision-time">
                              {factDecisionTimeLabel(
                                formatDateTime(fact.decision?.decidedAt ?? ''),
                              )}
                            </span>
                            <span className="hint" data-testid="facts-item-decision-note">
                              {FACT_DECISION_RECORDED_NOTE}
                            </span>
                          </div>
                        ) : null}

                        {/* 旧版本候选：说明为什么不能决定 */}
                        {decisionView.hint === '' ? null : (
                          <p
                            className="facts-item__decision-hint"
                            data-testid="facts-item-decision-hint"
                          >
                            {decisionView.hint}
                          </p>
                        )}

                        {/* 未决且可决定：接受 / 拒绝（提交中两按钮都禁用） */}
                        {decisionView.showButtons ? (
                          <div className="facts-item__actions" data-testid="facts-item-actions">
                            <button
                              type="button"
                              className="btn-secondary btn-small"
                              onClick={() => {
                                void submitFactDecision(fact.id, 'accepted');
                              }}
                              disabled={!decisionView.canSubmit}
                              aria-busy={decisionView.state === 'submitting'}
                              data-testid="facts-item-accept"
                            >
                              {decisionView.state === 'submitting'
                                ? FACT_DECISION_RECORDING_LABEL
                                : '接受'}
                            </button>
                            <button
                              type="button"
                              className="btn-secondary btn-small"
                              onClick={() => {
                                void submitFactDecision(fact.id, 'rejected');
                              }}
                              disabled={!decisionView.canSubmit}
                              aria-busy={decisionView.state === 'submitting'}
                              data-testid="facts-item-reject"
                            >
                              {decisionView.state === 'submitting'
                                ? FACT_DECISION_RECORDING_LABEL
                                : '拒绝'}
                            </button>
                          </div>
                        ) : null}

                        {/* 失败只影响当前候选 */}
                        {decisionError === '' ? null : (
                          <p
                            className="alert alert--error"
                            role="alert"
                            data-testid="facts-item-decision-error"
                          >
                            {decisionError}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          )}

          {editor === null ? null : (
            <div className="card" data-testid="chapter-editor">
              <div className="status-row">
                <h2>
                  {editingVersionNo === null
                    ? '手动创建第一版'
                    : `编辑版本 ${editingVersionNo}（将保存为新版本）`}
                </h2>
                <span className="badge" data-testid="editor-dirty">
                  {draftDirty ? '有未保存修改' : '无修改'}
                </span>
              </div>
              <p className="hint" data-testid="editor-metrics">
                {editorMetricsLabel(editorMetrics)}
              </p>
              <textarea
                className="editor-textarea"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                    event.preventDefault();
                    void handleSaveDraft();
                  }
                }}
                disabled={savingVersion}
                maxLength={MAX_HUMAN_CONTENT_CHARS + 1}
                spellCheck={false}
                aria-label="章节正文（Markdown 纯文本）"
                data-testid="editor-textarea"
              />
              <p className="hint">
                纯文本 Markdown：换行与符号按原样保存，不会渲染 HTML。草稿只存在于本页内存，
                刷新或取消后丢失。
              </p>
              <div className="row-actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void handleSaveDraft()}
                  disabled={savingVersion}
                  aria-busy={savingVersion}
                  data-testid="editor-save"
                >
                  {savingVersion ? '保存中…' : '保存为新的正式版本'}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={requestCloseEditor}
                  disabled={savingVersion}
                  data-testid="editor-cancel"
                >
                  取消
                </button>
                {editorError?.reloadable === true ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      // 载入会用最新正文覆盖草稿：有未保存修改时先确认。
                      if (needsReloadConfirmation(draftDirty)) {
                        setReloadConfirm(true);
                        return;
                      }
                      void handleReloadLatest();
                    }}
                    disabled={savingVersion || reloadingLatest}
                    data-testid="editor-reload"
                  >
                    {reloadingLatest ? '载入中…' : '载入最新版本'}
                  </button>
                ) : null}
              </div>
              {editorError === null ? null : (
                <p className="alert alert--error" role="alert" data-testid="editor-error">
                  {editorError.text}
                </p>
              )}
            </div>
          )}
        </>
      )}

      {adoptTargetId === null ? null : (
        <ConfirmDialog
          title="采纳候选"
          message={`确认把该候选（${adoptCandidate?.wordCount ?? 0} 字）采纳为正式版本？采纳后章节会进入待定稿状态。`}
          confirmLabel={adopting ? '采纳中…' : '确认采纳'}
          busy={adopting}
          onConfirm={() => void confirmAdopt()}
          onCancel={() => {
            if (!adopting) {
              setAdoptTargetId(null);
            }
          }}
        />
      )}

      {revisionCommitTarget === null ? null : (
        <ConfirmDialog
          title={CONTINUITY_REVISION_COMMIT_DIALOG_TITLE}
          message={CONTINUITY_REVISION_COMMIT_MESSAGE}
          confirmLabel={CONTINUITY_REVISION_COMMIT_CONFIRM_LABEL}
          busy={revisionCommitIssueIds.includes(revisionCommitTarget)}
          onConfirm={() => void confirmRevisionCommit()}
          onCancel={() => {
            if (!revisionCommitIssueIds.includes(revisionCommitTarget)) {
              setRevisionCommitTarget(null);
            }
          }}
        />
      )}

      {restoreConfirmOpen && selectedVersion !== null ? (
        <ConfirmDialog
          title="恢复历史版本"
          message={restoreConfirmMessage(selectedVersion.versionNo)}
          confirmLabel={restoring ? '恢复中…' : '确认恢复'}
          busy={restoring}
          onConfirm={() => void confirmRestore()}
          onCancel={() => {
            if (!restoring) {
              setRestoreConfirmOpen(false);
            }
          }}
        />
      ) : null}

      {finalizeConfirmOpen && selectedVersion !== null ? (
        <ConfirmDialog
          title="定稿章节"
          message={`定稿版本 ${selectedVersion.versionNo} 会锁定当前正文；之后人工修订会重新进入待定稿。`}
          confirmLabel={finalizing ? '定稿中…' : '确认定稿'}
          busy={finalizing}
          onConfirm={() => void confirmFinalize()}
          onCancel={() => {
            if (!finalizing) {
              setFinalizeConfirmOpen(false);
            }
          }}
        />
      ) : null}

      {closingEditor && editor !== null ? (
        <ConfirmDialog
          title="放弃未保存的修改"
          message="当前正文还没有保存，取消后草稿会丢失。确认放弃？"
          confirmLabel="放弃修改"
          danger
          busy={savingVersion}
          onConfirm={() => {
            setClosingEditor(false);
            setEditor(null);
            setDraft('');
            setEditorError(null);
            releaseSentinel();
          }}
          onCancel={() => setClosingEditor(false)}
        />
      ) : null}

      {pendingLeave === null ? null : (
        <ConfirmDialog
          title="放弃未保存的修改"
          message={leaveConfirmMessage(pendingLeave)}
          confirmLabel={leaveConfirmLabel(pendingLeave)}
          danger
          onConfirm={() => {
            const pending = pendingLeave;
            setPendingLeave(null);
            performLeave(pending);
          }}
          onCancel={() => setPendingLeave(null)}
        />
      )}

      {reloadConfirm ? (
        <ConfirmDialog
          title="载入最新版本"
          message="载入将替换当前未保存草稿，确认继续？"
          confirmLabel={reloadingLatest ? '载入中…' : '载入最新版本'}
          danger
          busy={reloadingLatest}
          onConfirm={() => {
            setReloadConfirm(false);
            void handleReloadLatest();
          }}
          onCancel={() => {
            if (!reloadingLatest) {
              setReloadConfirm(false);
            }
          }}
        />
      ) : null}
    </main>
  );
}
