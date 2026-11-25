/**
 * Continuity review 只读展示卡的纯逻辑（C1-D-D-D-K）。
 *
 * 与 `continuity-review-view.ts`（只做响应解析）分工不同：这里只负责
 * - 四态（idle / loading / ready / not_found / error）的文案与色调；
 * - task / run 状态、step、severity、category 的中文标签；
 * - 把已解析的 `ContinuityReviewView` 转成页面可直接渲染的视图模型；
 * - 请求身份判定（单调序号 + 候选 id），防止旧请求 / 同候选回切覆盖。
 *
 * 不依赖 React、不查库、不发请求、不写存储，可直接单测。
 * 页面只按这里产出的纯文本渲染，绝不注入 HTML。
 */

import type {
  ContinuityReviewCategory,
  ContinuityReviewIssueView,
  ContinuityReviewRunStatus,
  ContinuityReviewSeverity,
  ContinuityReviewTaskStatus,
  ContinuityReviewView,
} from './continuity-review-view';

/** 面板四态（+ loading 过渡）；`not_found` 是信息态，不是红色错误。 */
export type ContinuityReviewPanelState = 'idle' | 'loading' | 'ready' | 'not_found' | 'error';

/** 面板色调（与 `.review--*` 的既有语义对齐）。 */
export type ContinuityReviewPanelTone = 'muted' | 'info' | 'ok' | 'warn' | 'danger';

/** 任务状态中文标签（五种，与 parser 白名单同集合）。 */
export const CONTINUITY_TASK_STATUS_LABELS: Readonly<Record<ContinuityReviewTaskStatus, string>> = {
  queued: '排队中',
  processing: '处理中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

/** run 状态中文标签（三种）。 */
export const CONTINUITY_RUN_STATUS_LABELS: Readonly<Record<ContinuityReviewRunStatus, string>> = {
  running: '进行中',
  succeeded: '已完成',
  failed: '失败',
};

/** 严重度中文标签（三种）。 */
export const CONTINUITY_SEVERITY_LABELS: Readonly<Record<ContinuityReviewSeverity, string>> = {
  low: '低',
  medium: '中',
  high: '高',
};

/** 问题类型中文标签（七种，与 Agent / 数据库白名单一致）。 */
export const CONTINUITY_CATEGORY_LABELS: Readonly<Record<ContinuityReviewCategory, string>> = {
  realm: '境界',
  power: '战力',
  resource: '资源',
  item: '物品',
  knowledge: '认知',
  timeline: '时间线',
  foreshadow: '伏笔',
};

/** 唯一工作流步骤的中文文案。 */
export const CONTINUITY_STEP_LABELS: Readonly<Record<string, string>> = {
  execute_continuity_review: '执行连续性审阅',
};

export const CONTINUITY_TASK_STATUS_FALLBACK = '状态未知';
export const CONTINUITY_RUN_STATUS_FALLBACK = '状态未知';
export const CONTINUITY_SEVERITY_FALLBACK = '未标注严重度';
export const CONTINUITY_CATEGORY_FALLBACK = '其它问题';
export const CONTINUITY_STEP_FALLBACK = '审阅进行中…';

/** `run=null` 时的固定文案：任务已入队但尚未创建运行。 */
export const CONTINUITY_RUN_MISSING_TEXT = '尚未创建审阅运行';

/** `memoryTruncated=true` 时的固定提示。 */
export const CONTINUITY_MEMORY_TRUNCATED_TEXT = '记忆已截断：本次审阅仅基于部分上下文。';

/** 稳定错误码 → 局部失败文案；不回显任何响应正文。 */
const CONTINUITY_ERROR_DETAILS: Readonly<Record<string, string>> = {
  INTERNAL_ERROR: '服务暂时不可用，请稍后重新读取。',
  VALIDATION_FAILED: '请求参数无效，请重新选择候选后再读取。',
  UNAUTHENTICATED: '登录状态已失效，请重新登录。',
  FORBIDDEN: '当前账号没有读取该审阅结果的权限。',
};

export const CONTINUITY_ERROR_DETAIL_FALLBACK = '请稍后重新读取。';

export function continuityTaskStatusLabel(status: string): string {
  return (
    CONTINUITY_TASK_STATUS_LABELS[status as ContinuityReviewTaskStatus] ??
    CONTINUITY_TASK_STATUS_FALLBACK
  );
}

export function continuityRunStatusLabel(status: string): string {
  return (
    CONTINUITY_RUN_STATUS_LABELS[status as ContinuityReviewRunStatus] ??
    CONTINUITY_RUN_STATUS_FALLBACK
  );
}

export function continuitySeverityLabel(severity: string): string {
  return (
    CONTINUITY_SEVERITY_LABELS[severity as ContinuityReviewSeverity] ?? CONTINUITY_SEVERITY_FALLBACK
  );
}

export function continuityCategoryLabel(category: string): string {
  return (
    CONTINUITY_CATEGORY_LABELS[category as ContinuityReviewCategory] ?? CONTINUITY_CATEGORY_FALLBACK
  );
}

/** 步骤文案：`null` 或未知步骤回退到通用文案，不暴露内部步骤名。 */
export function continuityStepLabel(step: string | null): string {
  if (step === null) {
    return CONTINUITY_STEP_FALLBACK;
  }
  return CONTINUITY_STEP_LABELS[step] ?? CONTINUITY_STEP_FALLBACK;
}

/** 严重度徽章色调：高 = 危险、中 = 警告、低 / 未知 = 中性。 */
export function continuitySeverityTone(severity: string): 'danger' | 'warn' | 'muted' {
  if (severity === 'high') {
    return 'danger';
  }
  if (severity === 'medium') {
    return 'warn';
  }
  return 'muted';
}

/** 一条问题的引用摘要：空数组保持为空，由页面决定不渲染空壳标签。 */
export interface ContinuityIssueReferenceSummary {
  readonly factIds: readonly string[];
  readonly nodeKeys: readonly string[];
  readonly chapterLabels: readonly string[];
  /** 三类引用是否至少有一项；false 时页面不渲染引用区。 */
  readonly hasAny: boolean;
}

/** 问题引用摘要：UUID / nodeKey 原样，章节号转成「第 N 章」；顺序保持服务端顺序。 */
export function continuityIssueReferenceSummary(issue: {
  readonly relatedFactIds: readonly string[];
  readonly relatedNodeKeys: readonly string[];
  readonly relatedChapterNos: readonly number[];
}): ContinuityIssueReferenceSummary {
  const factIds = [...issue.relatedFactIds];
  const nodeKeys = [...issue.relatedNodeKeys];
  const chapterLabels = issue.relatedChapterNos.map((no) => `第 ${String(no)} 章`);
  return {
    factIds,
    nodeKeys,
    chapterLabels,
    hasAny: factIds.length > 0 || nodeKeys.length > 0 || chapterLabels.length > 0,
  };
}

/** 请求身份：单调序号 + 候选 id 缺一不可。 */
export interface ContinuityReviewRequestIdentity {
  readonly currentSeq: number;
  readonly responseSeq: number;
  readonly currentCandidateId: string | null;
  readonly responseCandidateId: string | null;
}

/**
 * 响应是否已经过期。
 *
 * - 序号不同 → 旧请求（哪怕候选 id 相同：切换后回到同一候选）；
 * - 候选缺失或不同 → 不属于当前候选；
 * - 两者都相同且候选非空才 fresh。
 */
export function isStaleContinuityReviewRequest(identity: ContinuityReviewRequestIdentity): boolean {
  if (identity.responseSeq !== identity.currentSeq) {
    return true;
  }
  if (identity.currentCandidateId === null || identity.responseCandidateId === null) {
    return true;
  }
  return identity.responseCandidateId !== identity.currentCandidateId;
}

/** 轮询间隔固定序列：1s → 2s → 5s，末尾保持 5s。 */
export const CONTINUITY_POLL_DELAYS = [1_000, 2_000, 5_000] as const;

/** 首次轮询 / 恢复可见后的间隔。 */
export const CONTINUITY_POLL_INITIAL_DELAY = CONTINUITY_POLL_DELAYS[0];

/**
 * 是否需要继续轮询连续性审阅（C1-D-D-D-L）。
 *
 * 只有任务仍在 `queued / processing`，或 run 仍为 `running` 时才轮询；
 * 终态任务（含 `run=null`）、终态 run 与 `data=null` 都不再轮询。
 */
export function shouldPollContinuityReview(data: ContinuityReviewView | null): boolean {
  if (data === null) {
    return false;
  }
  if (data.run !== null && data.run.status === 'running') {
    return true;
  }
  return data.task.status === 'queued' || data.task.status === 'processing';
}

/** 下一次轮询间隔：按固定序列退避（1s → 2s → 5s），末尾保持 5s；非法输入回到 1s。 */
export function nextContinuityReviewPollDelay(previousMs: number): number {
  const previous = Number.isFinite(previousMs) ? Math.max(0, previousMs) : 0;
  for (const delay of CONTINUITY_POLL_DELAYS) {
    if (delay > previous) {
      return delay;
    }
  }
  return CONTINUITY_POLL_DELAYS[CONTINUITY_POLL_DELAYS.length - 1]!;
}

/** 轮询循环在当前时刻应执行的动作。 */
export type ContinuityReviewPollingAction = 'idle' | 'schedule' | 'refresh-now' | 'stop';

export interface ContinuityReviewPollingInput {
  readonly state: ContinuityReviewPanelState;
  readonly data: ContinuityReviewView | null;
  /** `document.visibilityState`；`hidden` 时不发起请求。 */
  readonly visibility: 'visible' | 'hidden';
  /**
   * 是否由 `visibilitychange` / `focus` 恢复触发。
   *
   * `true` 表示立即后台刷新一次；`false` 表示按当前退避间隔调度。
   */
  readonly focused: boolean;
  readonly disposed: boolean;
}

/**
 * 由面板状态、已解析数据、页面可见性与恢复信号统一推导轮询动作。
 *
 * - `disposed` / 页面隐藏 → `stop`（清除 timer，不发起新请求）；
 * - 非 `ready` 状态 → `idle`（不轮询）；
 * - `ready` 但数据缺失 / 已终态 → `stop`；
 * - 仍可轮询：恢复信号 → `refresh-now`，否则 → `schedule`。
 */
export function continuityReviewPollingAction(
  input: ContinuityReviewPollingInput,
): ContinuityReviewPollingAction {
  if (input.disposed || input.visibility === 'hidden') {
    return 'stop';
  }
  if (input.state !== 'ready') {
    return 'idle';
  }
  if (!shouldPollContinuityReview(input.data)) {
    return 'stop';
  }
  return input.focused ? 'refresh-now' : 'schedule';
}

/* -------------------------------------------------------------------------- */
/* 作者显式请求连续性审阅（C1-D-D-D-O）                                         */
/* -------------------------------------------------------------------------- */

/** 入队按钮默认文案。 */
export const CONTINUITY_ENQUEUE_LABEL = '请求连续性审阅';

/** 请求在途时的按钮文案。 */
export const CONTINUITY_ENQUEUE_PENDING_LABEL = '正在请求…';

/** 409 `TASK_REQUEST_CONFLICT` 的固定提示（不回显服务端正文）。 */
export const CONTINUITY_ENQUEUE_CONFLICT_TEXT =
  '已有同一次审阅请求但参数不一致，已重新读取当前审阅状态。';

/** 403 的固定提示。 */
export const CONTINUITY_ENQUEUE_FORBIDDEN_TEXT = '当前账号没有请求该审阅的权限。';

/** 其它失败（含 500 / 502 / 网络）的局部可重试提示。 */
export const CONTINUITY_ENQUEUE_LOCAL_FAILURE_TEXT = '请求连续性审阅失败，请稍后重试。';

/** 门禁输入：候选状态、GET 四态、是否已有数据、是否有入队请求在途。 */
export interface ContinuityReviewEnqueueGateInput {
  /** 当前选中候选的状态；`null` 表示没有选中候选。 */
  readonly candidateStatus: string | null;
  readonly continuityState: ContinuityReviewPanelState;
  /** 是否已有已解析的 continuity 数据（后台失败保留的旧结果也算）。 */
  readonly reviewPresent: boolean;
  readonly inFlight: boolean;
}

/**
 * 是否显示「请求连续性审阅」入口。
 *
 * 四个条件必须同时满足：
 * - 当前候选已加载且仍是 `candidate`（adopted / null 都不行）；
 * - continuity GET 已完成并停在 404 信息态；
 * - 没有任何已解析的审阅数据（后台失败保留的旧结果不能被当成"没有记录"）；
 * - 没有同候选入队请求在途。
 */
export function canRequestContinuityReview(input: ContinuityReviewEnqueueGateInput): boolean {
  return (
    input.candidateStatus === 'candidate' &&
    input.continuityState === 'not_found' &&
    !input.reviewPresent &&
    !input.inFlight
  );
}

/** 入队入口视图模型（页面只按这里的字段渲染）。 */
export interface ContinuityReviewEnqueueControl {
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly label: string;
}

/**
 * 由门禁输入推导按钮可见性、禁用态与文案。
 *
 * 按钮可见时在途即禁用并显示「正在请求…」；不可见时禁用态无意义，
 * 统一返回 `disabled=false`，避免页面误用隐藏按钮的禁用样式。
 */
export function continuityReviewEnqueueControl(
  input: ContinuityReviewEnqueueGateInput,
): ContinuityReviewEnqueueControl {
  const visible =
    input.candidateStatus === 'candidate' &&
    input.continuityState === 'not_found' &&
    !input.reviewPresent;
  return {
    visible,
    disabled: visible && input.inFlight,
    label: input.inFlight ? CONTINUITY_ENQUEUE_PENDING_LABEL : CONTINUITY_ENQUEUE_LABEL,
  };
}

/** 入队失败的处置类别。 */
export type ContinuityReviewEnqueueFailureKind =
  'session' | 'forbidden' | 'not_found' | 'conflict' | 'local';

export interface ContinuityReviewEnqueueFailure {
  readonly kind: ContinuityReviewEnqueueFailureKind;
  /** 页面展示的固定文案；`session` / `not_found` 为空（由页面切换状态）。 */
  readonly text: string;
}

/**
 * 由稳定错误码推导入队失败处置。
 *
 * - 会话类（401 等）交给 `handleSessionError` 跳转，这里只标记类别；
 * - 403 显示固定权限文案；
 * - 404 恢复「暂无连续性审阅记录」信息态；
 * - 409 显示固定冲突文案并重读当前 continuity；
 * - 其它（500 / 502 / 网络 / 畸形响应）显示局部可重试文案。
 *
 * 任何分支都不回显响应正文。
 */
export function continuityReviewEnqueueFailure(
  code: string | null,
): ContinuityReviewEnqueueFailure {
  if (
    code === 'UNAUTHENTICATED' ||
    code === 'ACCOUNT_DISABLED' ||
    code === 'PASSWORD_CHANGE_REQUIRED'
  ) {
    return { kind: 'session', text: '' };
  }
  if (code === 'FORBIDDEN') {
    return { kind: 'forbidden', text: CONTINUITY_ENQUEUE_FORBIDDEN_TEXT };
  }
  if (code === 'NOT_FOUND' || code === 'CHAPTER_CANDIDATE_NOT_FOUND') {
    return { kind: 'not_found', text: '' };
  }
  if (code === 'TASK_REQUEST_CONFLICT') {
    return { kind: 'conflict', text: CONTINUITY_ENQUEUE_CONFLICT_TEXT };
  }
  return { kind: 'local', text: CONTINUITY_ENQUEUE_LOCAL_FAILURE_TEXT };
}

/** 面板展示用 task 视图（只含展示字段）。 */
export interface ContinuityReviewPanelTask {
  readonly statusLabel: string;
  readonly stepLabel: string | null;
  readonly errorCode: string | null;
}

/** 面板展示用 run 视图（只含展示字段）。 */
export interface ContinuityReviewPanelRun {
  readonly statusLabel: string;
  /** 只有 `succeeded` 才有结论：通过 / 未通过；其它状态为 null。 */
  readonly passedLabel: string | null;
  readonly issueCount: number;
  readonly memoryTruncated: boolean;
  readonly attemptNo: number;
  readonly createdAt: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly errorCode: string | null;
}

/* -------------------------------------------------------------------------- */
/* 作者处置单条 Continuity 问题（C1-D-D-D-Q-C）                                 */
/* -------------------------------------------------------------------------- */

export const CONTINUITY_DISPOSITION_HANDLE_LABEL = '标记已处理';
export const CONTINUITY_DISPOSITION_IGNORE_LABEL = '忽略';
export const CONTINUITY_DISPOSITION_HANDLED_BADGE = '已处理';
export const CONTINUITY_DISPOSITION_IGNORED_BADGE = '已忽略';
/** 按钮旁的一次性提示：首次决定不可撤销。 */
export const CONTINUITY_DISPOSITION_HINT = '首次决定不可撤销';
export const CONTINUITY_DISPOSITION_CONFLICT_TEXT = '该问题已做出不同处置，已重新读取';
export const CONTINUITY_DISPOSITION_NOT_FOUND_TEXT = '审阅记录已变化，已重新读取';
export const CONTINUITY_DISPOSITION_FORBIDDEN_TEXT = '当前账号没有处置该问题的权限。';
export const CONTINUITY_DISPOSITION_LOCAL_FAILURE_TEXT = '处置失败，请稍后重试。';

/** 单条问题的处置展示状态（页面只按这里的字段渲染）。 */
export interface ContinuityReviewPanelIssueDisposition {
  /** 是否已处置；已处置永远不显示操作按钮。 */
  readonly decided: boolean;
  readonly decision: 'handled' | 'ignored' | null;
  /** 已处置徽标文案（未处置为空字符串）。 */
  readonly badgeLabel: string;
  /** 已处置时间（ISO 字符串，由页面格式化）；未处置为 null。 */
  readonly decidedAt: string | null;
  /** 只有当前 run 成功且未通过时才可能出现操作按钮。 */
  readonly canDispose: boolean;
}

/** 面板展示用问题视图。 */
export interface ContinuityReviewPanelIssue {
  /** 服务端 issue id（处置目标；同 run 内唯一）。 */
  readonly id: string;
  /** 服务端顺序的 1-based 序号（稳定 React key）。 */
  readonly ordinal: number;
  readonly severityLabel: string;
  readonly severityTone: 'danger' | 'warn' | 'muted';
  readonly categoryLabel: string;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly references: ContinuityIssueReferenceSummary;
  readonly disposition: ContinuityReviewPanelIssueDisposition;
}

/** 处置按钮视图模型。 */
export interface ContinuityIssueDispositionActionState {
  /** 是否渲染两个操作按钮（与徽标互斥）。 */
  readonly visible: boolean;
  readonly disabled: boolean;
  /** 与 disabled 同值，页面直接用于 `aria-busy`。 */
  readonly busy: boolean;
  readonly handleLabel: string;
  readonly ignoreLabel: string;
  readonly hint: string;
}

/**
 * 由面板给出的一次性门禁 + 本 issue 是否在途推导按钮状态。
 *
 * - 已处置 / 面板不可操作 / run 非成功或已通过 → 不渲染按钮；
 * - 在途只锁当前 issue：`inFlight` 由调用方按 issue id 计算，
 *   其它 issue 的按钮保持可用。
 */
export function continuityIssueDispositionActions(input: {
  readonly canDispose: boolean;
  readonly inFlight: boolean;
}): ContinuityIssueDispositionActionState {
  const busy = input.canDispose && input.inFlight;
  return {
    visible: input.canDispose,
    disabled: busy,
    busy,
    handleLabel: CONTINUITY_DISPOSITION_HANDLE_LABEL,
    ignoreLabel: CONTINUITY_DISPOSITION_IGNORE_LABEL,
    hint: CONTINUITY_DISPOSITION_HINT,
  };
}

/** 处置失败的处置类别。 */
export type ContinuityIssueDispositionFailureKind =
  'session' | 'forbidden' | 'conflict' | 'not_found' | 'local';

export interface ContinuityIssueDispositionFailure {
  readonly kind: ContinuityIssueDispositionFailureKind;
  /** 页面展示的固定文案；`session` 由页面跳转处理，文案为空。 */
  readonly text: string;
}

/**
 * 由稳定错误码推导处置失败处置（C1-D-D-D-Q-C）。
 *
 * - 会话类（401 等）交给 `handleSessionError`，这里只标记类别；
 * - 403 固定权限文案；
 * - 409 固定冲突文案并触发 GET；
 * - 404 固定变化文案并触发 GET；
 * - 其它（5xx / 网络 / 畸形响应）局部可重试，保留问题与按钮。
 *
 * 任何分支都不回显响应正文。
 */
export function continuityIssueDispositionFailure(
  code: string | null,
): ContinuityIssueDispositionFailure {
  if (
    code === 'UNAUTHENTICATED' ||
    code === 'ACCOUNT_DISABLED' ||
    code === 'PASSWORD_CHANGE_REQUIRED'
  ) {
    return { kind: 'session', text: '' };
  }
  if (code === 'FORBIDDEN') {
    return { kind: 'forbidden', text: CONTINUITY_DISPOSITION_FORBIDDEN_TEXT };
  }
  if (code === 'CONTINUITY_ISSUE_DISPOSITION_CONFLICT') {
    return { kind: 'conflict', text: CONTINUITY_DISPOSITION_CONFLICT_TEXT };
  }
  if (code === 'CONTINUITY_ISSUE_NOT_FOUND' || code === 'NOT_FOUND') {
    return { kind: 'not_found', text: CONTINUITY_DISPOSITION_NOT_FOUND_TEXT };
  }
  return { kind: 'local', text: CONTINUITY_DISPOSITION_LOCAL_FAILURE_TEXT };
}

/** 提交处置前需要同时成立的本地身份条件。 */
export interface ContinuityIssueDispositionTargetInput {
  /** 同步镜像的当前候选 id（切换候选时最先更新）。 */
  readonly candidateId: string | null;
  /** 已加载候选详情的 id（切换候选、详情尚未返回时与上面不一致）。 */
  readonly reviewCandidateId: string | null;
  readonly state: ContinuityReviewPanelState;
  readonly data: ContinuityReviewView | null;
  readonly issueId: string;
}

export interface ContinuityIssueDispositionTarget {
  readonly candidateId: string;
  readonly runId: string;
  readonly issueId: string;
}

/**
 * 计算一次处置请求的本地目标；任一身份不匹配都返回 null（页面零请求）。
 *
 * - 候选 id 必须非空且与已加载候选一致；
 * - 面板必须 `ready`，run 必须 `succeeded` 且 `passed=false`；
 * - issue 必须属于当前 run 且尚未处置。
 */
export function continuityIssueDispositionTarget(
  input: ContinuityIssueDispositionTargetInput,
): ContinuityIssueDispositionTarget | null {
  if (input.candidateId === null || input.reviewCandidateId === null) {
    return null;
  }
  if (input.candidateId !== input.reviewCandidateId) {
    return null;
  }
  if (input.state !== 'ready' || input.data === null || input.data.run === null) {
    return null;
  }
  const run = input.data.run;
  if (run.status !== 'succeeded' || run.passed !== false) {
    return null;
  }
  const issue = run.issues.find((entry) => entry.id === input.issueId);
  if (issue === undefined || issue.disposition !== null) {
    return null;
  }
  return { candidateId: input.candidateId, runId: run.id, issueId: issue.id };
}

export interface ContinuityReviewPanelView {
  readonly state: ContinuityReviewPanelState;
  /** 主文案（一句话状态）。 */
  readonly text: string;
  /** 补充说明（可为空字符串）。 */
  readonly detail: string;
  readonly tone: ContinuityReviewPanelTone;
  /** 是否展示「重新读取」：本地读取失败 / 异常响应 / 已读到终态失败时提供。 */
  readonly canReload: boolean;
  /** 错误态下的稳定错误码（可能为 null）；不回显响应正文。 */
  readonly errorCode: string | null;
  readonly task: ContinuityReviewPanelTask | null;
  readonly run: ContinuityReviewPanelRun | null;
  /** `ready` 且 `run=null`：任务已入队但尚未创建运行。 */
  readonly runMissing: boolean;
  readonly issues: readonly ContinuityReviewPanelIssue[];
}

function panel(
  state: ContinuityReviewPanelState,
  text: string,
  detail: string,
  tone: ContinuityReviewPanelTone,
  canReload: boolean,
  errorCode: string | null,
  task: ContinuityReviewPanelTask | null,
  run: ContinuityReviewPanelRun | null,
  runMissing: boolean,
  issues: readonly ContinuityReviewPanelIssue[],
): ContinuityReviewPanelView {
  return { state, text, detail, tone, canReload, errorCode, task, run, runMissing, issues };
}

function errorDetail(errorCode: string | null): string {
  if (errorCode === null) {
    return CONTINUITY_ERROR_DETAIL_FALLBACK;
  }
  return CONTINUITY_ERROR_DETAILS[errorCode] ?? CONTINUITY_ERROR_DETAIL_FALLBACK;
}

function toPanelTask(task: ContinuityReviewView['task']): ContinuityReviewPanelTask {
  return {
    statusLabel: continuityTaskStatusLabel(task.status),
    stepLabel: task.currentStep === null ? null : continuityStepLabel(task.currentStep),
    errorCode: task.errorCode,
  };
}

function toPanelRun(run: NonNullable<ContinuityReviewView['run']>): ContinuityReviewPanelRun {
  return {
    statusLabel: continuityRunStatusLabel(run.status),
    passedLabel: run.status === 'succeeded' ? (run.passed ? '通过' : '未通过') : null,
    issueCount: run.issueCount,
    memoryTruncated: run.memoryTruncated,
    attemptNo: run.attemptNo,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    errorCode: run.errorCode,
  };
}

function toPanelIssue(
  issue: ContinuityReviewIssueView,
  index: number,
  runAllowsDisposition: boolean,
): ContinuityReviewPanelIssue {
  const decided = issue.disposition !== null;
  return {
    id: issue.id,
    ordinal: index + 1,
    severityLabel: continuitySeverityLabel(issue.severity),
    severityTone: continuitySeverityTone(issue.severity),
    categoryLabel: continuityCategoryLabel(issue.category),
    evidence: issue.evidence,
    explanation: issue.explanation,
    suggestion: issue.suggestion,
    references: continuityIssueReferenceSummary(issue),
    disposition: {
      decided,
      decision: issue.disposition?.decision ?? null,
      badgeLabel:
        issue.disposition === null
          ? ''
          : issue.disposition.decision === 'handled'
            ? CONTINUITY_DISPOSITION_HANDLED_BADGE
            : CONTINUITY_DISPOSITION_IGNORED_BADGE,
      decidedAt: issue.disposition?.decidedAt ?? null,
      canDispose: !decided && runAllowsDisposition,
    },
  };
}

/** `ready` 但服务端没有 run 时，按任务状态给出不误导的文案。 */
function readyWithoutRunView(task: ContinuityReviewView['task']): ContinuityReviewPanelView {
  const taskView = toPanelTask(task);
  if (task.status === 'queued') {
    return panel('ready', '等待连续性审阅…', '', 'info', false, null, taskView, null, true, []);
  }
  if (task.status === 'processing') {
    return panel(
      'ready',
      continuityStepLabel(task.currentStep),
      '',
      'info',
      false,
      null,
      taskView,
      null,
      true,
      [],
    );
  }
  if (task.status === 'succeeded') {
    // 任务成功却没有 run：数据异常，给可重读的提示，不假装"审阅中"。
    return panel(
      'ready',
      '审阅任务已结束但没有运行结果',
      '结果不完整，请稍后重新读取。',
      'warn',
      true,
      null,
      taskView,
      null,
      true,
      [],
    );
  }
  if (task.status === 'cancelled') {
    return panel(
      'ready',
      '连续性审阅已取消',
      '不影响当前候选预览与采纳。',
      'muted',
      false,
      null,
      taskView,
      null,
      true,
      [],
    );
  }
  // 任务失败已确认终态：给作者显式「重新读取」入口（只 GET 同一 task/run，
  // 不重新入队、不重试），与后台刷新失败的处理方式保持一致。
  return panel(
    'ready',
    '连续性审阅失败',
    task.errorCode === null ? '请稍后重新读取。' : `错误码：${task.errorCode}`,
    'warn',
    true,
    null,
    taskView,
    null,
    true,
    [],
  );
}

/**
 * 后台轮询失败时保留上一份成功结果，只覆盖局部失败文案。
 *
 * 面板仍暴露 task / run / runMissing / issues，页面据此继续渲染上次结论，
 * 同时通过 `canReload` 提供「重新读取」；初次读取失败（`data=null`）仍走
 * 完整错误 / 信息态，不经过这里。
 */
function localFailureView(
  base: ContinuityReviewPanelView,
  state: 'not_found' | 'error',
  text: string,
  detail: string,
  errorCode: string | null,
): ContinuityReviewPanelView {
  return {
    ...base,
    state,
    text,
    detail,
    tone: 'warn',
    canReload: true,
    errorCode,
    // 后台失败 / 记录变化时保留上一份结果，但不得继续操作处置。
    issues: base.issues.map((issue) => ({
      ...issue,
      disposition: { ...issue.disposition, canDispose: false },
    })),
  };
}

/** 由一份成功数据推导 ready 展示模型（失败包装与正常展示共用）。 */
function readyReviewPanelView(data: ContinuityReviewView): ContinuityReviewPanelView {
  const taskView = toPanelTask(data.task);
  if (data.run === null) {
    return readyWithoutRunView(data.task);
  }

  const run = data.run;
  const runView = toPanelRun(run);
  // 只有成功且未通过的 run 才允许作者逐条处置；其余状态一律不可操作。
  const runAllowsDisposition = run.status === 'succeeded' && run.passed === false;
  const issues = run.issues.map((issue, index) => toPanelIssue(issue, index, runAllowsDisposition));

  if (run.status === 'running') {
    return panel(
      'ready',
      '连续性审阅进行中…',
      '',
      'info',
      false,
      null,
      taskView,
      runView,
      false,
      [],
    );
  }
  if (run.status === 'succeeded' && run.passed) {
    return panel(
      'ready',
      '未发现连续性问题',
      '检查结果仅供作者参考，不会自动修改正文。',
      'ok',
      false,
      null,
      taskView,
      runView,
      false,
      issues,
    );
  }
  if (run.status === 'succeeded') {
    return panel(
      'ready',
      `发现 ${String(run.issueCount)} 个连续性问题`,
      '检查结果仅供作者参考，不会自动修改正文。',
      'warn',
      false,
      null,
      taskView,
      runView,
      false,
      issues,
    );
  }
  // run 失败已确认终态：同样提供显式「重新读取」，只重读同一 task/run。
  return panel(
    'ready',
    '连续性审阅失败',
    run.errorCode === null ? '请稍后重新读取。' : `错误码：${run.errorCode}`,
    'warn',
    true,
    null,
    taskView,
    runView,
    false,
    issues,
  );
}

/**
 * 由四态 + 已解析数据 + 稳定错误码推导面板展示模型。
 *
 * `not_found` 是信息态（固定文案、无红色系统错误）；
 * `error` 只展示稳定错误码对应的中文文案，不回显响应正文。
 * `error / not_found` 携带已有数据时表示后台轮询失败：继续展示上一份
 * task / run / issues，只额外给出局部失败提示与「重新读取」。
 */
export function continuityReviewPanelView(
  state: ContinuityReviewPanelState,
  data: ContinuityReviewView | null,
  errorCode: string | null,
): ContinuityReviewPanelView {
  if (state === 'idle') {
    return panel('idle', '尚未读取连续性审阅', '', 'muted', false, null, null, null, false, []);
  }
  if (state === 'loading') {
    return panel('loading', '正在读取连续性审阅…', '', 'info', false, null, null, null, false, []);
  }
  if (state === 'not_found') {
    if (data !== null) {
      return localFailureView(
        readyReviewPanelView(data),
        'not_found',
        '后台刷新未找到审阅记录',
        '已保留上次成功结果；审阅记录可能已被移除。',
        null,
      );
    }
    return panel(
      'not_found',
      '暂无连续性审阅记录',
      '该候选还没有连续性审阅任务，不影响预览与采纳。',
      'muted',
      false,
      null,
      null,
      null,
      false,
      [],
    );
  }
  if (state === 'error') {
    if (data !== null) {
      return localFailureView(
        readyReviewPanelView(data),
        'error',
        '后台刷新失败，显示上次结果',
        `${errorDetail(errorCode)}已保留上次成功结果。`,
        errorCode,
      );
    }
    return panel(
      'error',
      '连续性审阅读取失败',
      errorDetail(errorCode),
      'danger',
      true,
      errorCode,
      null,
      null,
      false,
      [],
    );
  }
  if (data === null) {
    // 理论上不可达（ready 必有数据），保守给出可重读的安全态。
    return panel(
      'ready',
      '连续性审阅读取失败',
      CONTINUITY_ERROR_DETAIL_FALLBACK,
      'danger',
      true,
      null,
      null,
      null,
      false,
      [],
    );
  }

  return readyReviewPanelView(data);
}
