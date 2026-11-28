/**
 * Continuity 修订候选的纯展示 / 门禁逻辑（C1-D-D-D-R-D / R-E-C）。
 *
 * 与 `continuity-review-panel.ts` 同一定位：这里**不依赖 React**、不查库、
 * 不发请求、不写存储，只负责：
 * - 每条 issue 的候选读取四态（idle / loading / missing / present / error）；
 * - 「生成修订候选」的唯一条目门禁与按钮文案；
 * - 稳定错误码 → 固定失败文案与是否需要重新读取 continuity；
 * - R-C 20 字段 DTO → 作者可见的展示字段（只暴露允许的内容）；
 * - R-E-C「提交为正式版本」门禁、确认文案、成功 / 失败映射（no-auto 边界）。
 *
 * 门禁严格性：
 * - 只有 continuity 面板 `ready`、当前 run `succeeded + passed=false`、
 *   issue 未处置，且该 issue 的候选 GET **明确**返回
 *   `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` 时才允许显示生成入口；
 * - 5xx / 401 / 403 / 畸形响应等一律视为读取失败，绝不误判成"尚无候选"。
 *
 * 本模块只产纯文本视图模型，页面绝不注入 HTML。
 */

import type { ContinuityRevisionCandidate } from './api';
import type { ContinuityReviewPanelState } from './continuity-review-panel';

/** 候选读取状态；`missing` 只由服务端明确的 404 候选不存在码产生。 */
export type ContinuityRevisionReadState = 'idle' | 'loading' | 'missing' | 'present' | 'error';

/** 无候选的稳定错误码（R-C GET 404）。 */
export const CONTINUITY_REVISION_CANDIDATE_NOT_FOUND_CODE =
  'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND';

/** 生成按钮固定文案。 */
export const CONTINUITY_REVISION_GENERATE_LABEL = '生成修订候选';

/** 生成请求在途时的按钮文案（按钮仍是同一个）。 */
export const CONTINUITY_REVISION_GENERATE_PENDING_LABEL = '正在生成…';

/** 候选读取失败时的局部重试按钮文案。 */
export const CONTINUITY_REVISION_RELOAD_LABEL = '重新读取';

/** 候选正文上方的来源锁定摘要（不展开任何数据库字段）。 */
export const CONTINUITY_REVISION_SOURCE_LOCKED_TEXT = '七类来源已锁定';

/** 来源数量不足七类时的保守摘要。 */
export const CONTINUITY_REVISION_SOURCE_PARTIAL_TEXT = '来源已锁定';

/** 候选读取失败（非 404）的局部提示。 */
export const CONTINUITY_REVISION_READ_ERROR_TEXT = '修订候选读取失败，请重新读取。';

/** 409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN` 的固定提示。 */
export const CONTINUITY_REVISION_ISSUE_NOT_OPEN_TEXT = '该问题已处置，已重新读取连续性审阅。';

/** 409 `CONTINUITY_REVISION_SOURCE_CHANGED` 的固定提示。 */
export const CONTINUITY_REVISION_SOURCE_CHANGED_TEXT = '来源已变化，请重新读取该问题后再试。';

/** 404 `CONTINUITY_ISSUE_NOT_FOUND` 的固定提示。 */
export const CONTINUITY_REVISION_NOT_FOUND_TEXT = '审阅记录已变化，已重新读取连续性审阅。';

/** 502 `MODEL_NOT_CONFIGURED` 的固定提示。 */
export const CONTINUITY_REVISION_MODEL_NOT_CONFIGURED_TEXT = '模型服务未配置，未生成修订候选。';

/** 403 的固定提示。 */
export const CONTINUITY_REVISION_FORBIDDEN_TEXT = '当前账号没有生成该修订候选的权限。';

/** 其它失败（500 / 502 / 网络 / 畸形响应）的局部可重试提示。 */
export const CONTINUITY_REVISION_LOCAL_FAILURE_TEXT = '生成修订候选失败，请稍后重试。';

/** 候选读取的本地状态（页面按 issue id 独立保存）。 */
export interface ContinuityRevisionReadEntry {
  readonly state: ContinuityRevisionReadState;
  readonly candidate: ContinuityRevisionCandidate | null;
  readonly errorCode: string | null;
}

/** 空读取状态：页面初始值；不显示生成入口。 */
export const CONTINUITY_REVISION_IDLE_ENTRY: ContinuityRevisionReadEntry = Object.freeze({
  state: 'idle',
  candidate: null,
  errorCode: null,
});

/**
 * 由稳定错误码推导读取状态。
 *
 * 只有明确的 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` 才能进入 `missing`；
 * 401 / 403 / 5xx / 网络 / 畸形响应（`null`）都必须是 `error`。
 */
export function continuityRevisionReadStateForError(code: string | null): 'missing' | 'error' {
  return code === CONTINUITY_REVISION_CANDIDATE_NOT_FOUND_CODE ? 'missing' : 'error';
}

/** 生成入口门禁输入。 */
export interface ContinuityRevisionGateInput {
  readonly panelState: ContinuityReviewPanelState;
  readonly runStatus: string | null;
  readonly runPassed: boolean | null;
  readonly issueDisposition: 'handled' | 'ignored' | null;
  readonly readState: ContinuityRevisionReadState;
}

/**
 * 是否允许显示「生成修订候选」。
 *
 * 五个条件必须同时成立：
 * - continuity 面板 `ready`；
 * - 当前 run `succeeded` 且 `passed=false`；
 * - issue `disposition=null`；
 * - 该 issue 候选读取完成且明确为 `missing`（服务端 404 候选不存在）。
 */
export function canGenerateContinuityRevision(input: ContinuityRevisionGateInput): boolean {
  return (
    input.panelState === 'ready' &&
    input.runStatus === 'succeeded' &&
    input.runPassed === false &&
    input.issueDisposition === null &&
    input.readState === 'missing'
  );
}

/** 生成按钮视图模型。 */
export interface ContinuityRevisionCandidateControl {
  readonly visible: boolean;
  readonly disabled: boolean;
  /** 与 disabled 同值，页面直接用于 `aria-busy`。 */
  readonly busy: boolean;
  readonly label: string;
}

/**
 * 由门禁结果 + 本 issue 是否在途推导按钮状态。
 *
 * 在途只锁当前 issue：`inFlight` 由调用方按 issue id 计算，其它 issue 不受影响。
 */
export function continuityRevisionCandidateControl(input: {
  readonly canGenerate: boolean;
  readonly inFlight: boolean;
}): ContinuityRevisionCandidateControl {
  const busy = input.canGenerate && input.inFlight;
  return {
    visible: input.canGenerate,
    disabled: busy,
    busy,
    label: busy ? CONTINUITY_REVISION_GENERATE_PENDING_LABEL : CONTINUITY_REVISION_GENERATE_LABEL,
  };
}

/** 生成失败的处置类别。 */
export type ContinuityRevisionFailureKind =
  'session' | 'forbidden' | 'issue-not-open' | 'source-changed' | 'not-found' | 'model' | 'local';

export interface ContinuityRevisionFailure {
  readonly kind: ContinuityRevisionFailureKind;
  /** 页面展示的固定文案；`session` 由页面跳转处理，文案为空。 */
  readonly text: string;
  /** 是否应重新读取 continuity（服务端结果接管）。 */
  readonly reload: boolean;
}

/**
 * 由稳定错误码推导生成失败处置。
 *
 * - 会话类（401 等）交给 `handleSessionError`，这里只标记类别；
 * - 403 固定权限文案；
 * - 409 问题已处置 → 固定文案并重读 continuity；
 * - 409 来源变化 → 固定文案，保留当前 issue，可单独重新读取候选；
 * - 404 记录变化 → 固定文案并重读 continuity；
 * - 502 模型未配置 → 固定文案，不显示成功候选；
 * - 其它（5xx / 网络 / 畸形响应）→ 局部可重试。
 *
 * 任何分支都不回显响应正文。
 */
export function continuityRevisionCandidateFailure(
  code: string | null,
  status = 0,
): ContinuityRevisionFailure {
  if (
    code === 'UNAUTHENTICATED' ||
    code === 'ACCOUNT_DISABLED' ||
    code === 'PASSWORD_CHANGE_REQUIRED'
  ) {
    return { kind: 'session', text: '', reload: false };
  }
  if (code === 'FORBIDDEN') {
    return { kind: 'forbidden', text: CONTINUITY_REVISION_FORBIDDEN_TEXT, reload: false };
  }
  if (code === 'CONTINUITY_REVISION_ISSUE_NOT_OPEN') {
    return { kind: 'issue-not-open', text: CONTINUITY_REVISION_ISSUE_NOT_OPEN_TEXT, reload: true };
  }
  if (code === 'CONTINUITY_REVISION_SOURCE_CHANGED') {
    return {
      kind: 'source-changed',
      text: CONTINUITY_REVISION_SOURCE_CHANGED_TEXT,
      reload: false,
    };
  }
  if (code === 'CONTINUITY_ISSUE_NOT_FOUND' || code === 'NOT_FOUND') {
    return { kind: 'not-found', text: CONTINUITY_REVISION_NOT_FOUND_TEXT, reload: true };
  }
  if (code === 'MODEL_NOT_CONFIGURED' || status === 502) {
    return {
      kind: 'model',
      text: CONTINUITY_REVISION_MODEL_NOT_CONFIGURED_TEXT,
      reload: false,
    };
  }
  return { kind: 'local', text: CONTINUITY_REVISION_LOCAL_FAILURE_TEXT, reload: false };
}

/** 作者可见的候选展示模型（只含允许展示的字段）。 */
export interface ContinuityRevisionCandidateView {
  readonly changeSummary: string;
  readonly addressedIssueEvidence: string;
  readonly content: string;
  readonly wordCountLabel: string;
  readonly createdAt: string;
  readonly sourceLockedLabel: string;
}

/**
 * 把 R-C 20 字段 DTO 收敛为作者展示字段。
 *
 * - 只输出 `changeSummary` / `addressedIssueEvidence` / `content` /
 *   `wordCount` / `createdAt` 与七类来源摘要；
 * - 不输出 provider / model / digest / 内部 id / prompt / raw response。
 */
export function continuityRevisionCandidateView(
  candidate: ContinuityRevisionCandidate,
): ContinuityRevisionCandidateView {
  return {
    changeSummary: candidate.changeSummary,
    addressedIssueEvidence: candidate.addressedIssueEvidence,
    content: candidate.content,
    wordCountLabel: `${String(candidate.wordCount)} 字`,
    createdAt: candidate.createdAt,
    sourceLockedLabel:
      candidate.sourceRevisions.length === 7
        ? CONTINUITY_REVISION_SOURCE_LOCKED_TEXT
        : CONTINUITY_REVISION_SOURCE_PARTIAL_TEXT,
  };
}

/* -------------------------------------------------------------------------- */
/* 提交为正式版本（C1-D-D-D-R-E-C）                                             */
/* -------------------------------------------------------------------------- */

/** 提交按钮固定文案。 */
export const CONTINUITY_REVISION_COMMIT_LABEL = '提交为正式版本';

/** 提交在途时的按钮文案（按钮仍是同一个）。 */
export const CONTINUITY_REVISION_COMMIT_PENDING_LABEL = '正在提交…';

/** 确认弹窗标题。 */
export const CONTINUITY_REVISION_COMMIT_DIALOG_TITLE = '提交为正式版本';

/** 确认弹窗确认按钮文案（弹窗内 busy 时由现有组件显示「处理中…」）。 */
export const CONTINUITY_REVISION_COMMIT_CONFIRM_LABEL = '确认提交';

/**
 * 确认弹窗固定文案。
 *
 * 必须同时说明四件事：新增 append-only 正式版本、原章节候选进入已采纳、
 * 不自动处理 Continuity 问题、不修改 Story Bible / Entity / WorkSetting。
 */
export const CONTINUITY_REVISION_COMMIT_MESSAGE =
  '确认把该修订候选提交为新的正式章节版本？提交会新增一个仅追加的正式章节版本，' +
  '原章节候选会进入已采纳。提交不会自动处理 Continuity 问题，问题仍需作者单独处理；' +
  '也不会修改 Story Bible、Entity 或 WorkSetting。';

/** 提交按钮旁的 no-auto 说明。 */
export const CONTINUITY_REVISION_COMMIT_NOTE =
  '提交不会自动处理 Continuity 问题；问题仍需作者单独处理。';

/** 提交成功后固定提示主体；`versionNo` 来自服务端真实响应。 */
export function continuityRevisionCommitSuccessText(
  versionNo: number,
  deduplicated: boolean,
): string {
  const headline = deduplicated
    ? `正式版本 ${String(versionNo)} 已存在`
    : `已提交为正式版本 ${String(versionNo)}`;
  return `${headline}。问题仍需作者单独处理。`;
}

/** 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` 的固定提示。 */
export const CONTINUITY_REVISION_COMMIT_NOT_FOUND_TEXT =
  '提交目标已变化，已重新读取当前修订候选与正式版本。';

/** 409 `CONTINUITY_REVISION_SOURCE_CHANGED` 的固定提示。 */
export const CONTINUITY_REVISION_COMMIT_SOURCE_CHANGED_TEXT =
  '来源候选已变化，已重新读取当前修订候选与正式版本。';

/** 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION` 的固定提示。 */
export const CONTINUITY_REVISION_COMMIT_CHAPTER_STATE_TEXT =
  '章节已定稿或已废弃，无法提交；已重新读取章节状态。';

/** 409 `CHAPTER_VERSION_CONFLICT` / `CONCURRENT_MODIFICATION` 的固定提示。 */
export const CONTINUITY_REVISION_COMMIT_CONFLICT_TEXT =
  '提交发生版本或并发冲突，已重新读取正式版本，请确认后重试。';

/** 403 的固定提示。 */
export const CONTINUITY_REVISION_COMMIT_FORBIDDEN_TEXT = '当前账号没有提交该修订候选的权限。';

/** 502 / 5xx / 网络 / 畸形响应的局部可重试提示。 */
export const CONTINUITY_REVISION_COMMIT_LOCAL_FAILURE_TEXT = '提交为正式版本失败，请稍后重试。';

/** 提交入口门禁输入。 */
export interface ContinuityRevisionCommitGateInput {
  readonly revisionState: ContinuityRevisionReadState;
  readonly revisionCandidateId: string | null;
  readonly revisionRunId: string | null;
  readonly currentRunId: string | null;
  readonly revisionSourceCandidateId: string | null;
  readonly currentSourceCandidateId: string | null;
  readonly sourceCandidateStatus: string | null;
  readonly chapterStatus: string | null;
  /** 本 issue 已经在当前页面成功提交过：不再显示入口。 */
  readonly committed: boolean;
}

/**
 * 是否允许显示「提交为正式版本」。
 *
 * 同时满足：
 * - 当前 revision candidate state=`present` 且带候选 id；
 * - 候选属于当前 continuity run 与当前 source candidate（页面身份仍一致）；
 * - source chapter candidate `status='candidate'`；
 * - chapter 不是 `finalized / abandoned`（且已加载）；
 * - 本页尚未成功提交过该 issue。
 *
 * issue disposition **不是**门禁：已 handled / ignored 仍可提交已保存候选。
 */
export function canCommitContinuityRevision(input: ContinuityRevisionCommitGateInput): boolean {
  return (
    input.revisionState === 'present' &&
    input.revisionCandidateId !== null &&
    input.revisionRunId !== null &&
    input.currentRunId !== null &&
    input.revisionRunId === input.currentRunId &&
    input.revisionSourceCandidateId !== null &&
    input.currentSourceCandidateId !== null &&
    input.revisionSourceCandidateId === input.currentSourceCandidateId &&
    input.sourceCandidateStatus === 'candidate' &&
    input.chapterStatus !== null &&
    input.chapterStatus !== 'finalized' &&
    input.chapterStatus !== 'abandoned' &&
    !input.committed
  );
}

/** 提交按钮视图模型。 */
export interface ContinuityRevisionCommitControl {
  readonly visible: boolean;
  readonly disabled: boolean;
  /** 与 disabled 同值，页面直接用于 `aria-busy`。 */
  readonly busy: boolean;
  readonly label: string;
}

/**
 * 由门禁结果 + 本 issue 是否在途推导提交按钮状态。
 *
 * 在途只锁当前 issue：`inFlight` 由调用方按 issue id 计算，其它 issue 不受影响。
 */
export function continuityRevisionCommitControl(input: {
  readonly canCommit: boolean;
  readonly inFlight: boolean;
}): ContinuityRevisionCommitControl {
  const busy = input.canCommit && input.inFlight;
  return {
    visible: input.canCommit,
    disabled: busy,
    busy,
    label: busy ? CONTINUITY_REVISION_COMMIT_PENDING_LABEL : CONTINUITY_REVISION_COMMIT_LABEL,
  };
}

/** 失败后需要重新读取的范围；`none` 表示只显示局部提示并可重试。 */
export type ContinuityRevisionCommitReload = 'none' | 'revision' | 'chapter' | 'versions';

/** 提交失败的处置类别。 */
export type ContinuityRevisionCommitFailureKind =
  'session' | 'forbidden' | 'not-found' | 'source-changed' | 'chapter-state' | 'conflict' | 'local';

export interface ContinuityRevisionCommitFailure {
  readonly kind: ContinuityRevisionCommitFailureKind;
  /** 页面展示的固定文案；`session` 由页面跳转处理，文案为空。 */
  readonly text: string;
  readonly reload: ContinuityRevisionCommitReload;
}

/**
 * 由稳定错误码推导提交失败处置。
 *
 * - 404 记录变化 → 固定文案并重读当前修订候选 / 版本；
 * - 409 来源变化 → 固定文案并重读当前修订候选 / 版本；
 * - 409 章节已定稿 / 废弃 → 固定文案并重读章节；
 * - 409 版本 / 并发冲突 → 固定文案并重读正式版本；
 * - 401 交给会话处理；403 固定权限文案；
 * - 502 / 5xx / 网络 / 畸形响应 → 局部可重试，保留确认前内容。
 *
 * 任何分支都不回显响应正文，也不产生成功状态。
 */
export function continuityRevisionCommitFailure(
  code: string | null,
): ContinuityRevisionCommitFailure {
  if (
    code === 'UNAUTHENTICATED' ||
    code === 'ACCOUNT_DISABLED' ||
    code === 'PASSWORD_CHANGE_REQUIRED'
  ) {
    return { kind: 'session', text: '', reload: 'none' };
  }
  if (code === 'FORBIDDEN') {
    return { kind: 'forbidden', text: CONTINUITY_REVISION_COMMIT_FORBIDDEN_TEXT, reload: 'none' };
  }
  if (code === CONTINUITY_REVISION_CANDIDATE_NOT_FOUND_CODE || code === 'NOT_FOUND') {
    return {
      kind: 'not-found',
      text: CONTINUITY_REVISION_COMMIT_NOT_FOUND_TEXT,
      reload: 'revision',
    };
  }
  if (code === 'CONTINUITY_REVISION_SOURCE_CHANGED') {
    return {
      kind: 'source-changed',
      text: CONTINUITY_REVISION_COMMIT_SOURCE_CHANGED_TEXT,
      reload: 'revision',
    };
  }
  if (code === 'CHAPTER_STATE_INVALID_FOR_ADOPTION') {
    return {
      kind: 'chapter-state',
      text: CONTINUITY_REVISION_COMMIT_CHAPTER_STATE_TEXT,
      reload: 'chapter',
    };
  }
  if (code === 'CHAPTER_VERSION_CONFLICT' || code === 'CONCURRENT_MODIFICATION') {
    return {
      kind: 'conflict',
      text: CONTINUITY_REVISION_COMMIT_CONFLICT_TEXT,
      reload: 'versions',
    };
  }
  return { kind: 'local', text: CONTINUITY_REVISION_COMMIT_LOCAL_FAILURE_TEXT, reload: 'none' };
}
