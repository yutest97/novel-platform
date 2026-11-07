/**
 * C1-B-A3：故事创意候选的纯展示 / 交互策略。
 *
 * 这些函数不依赖 DOM 或 React：页面只负责请求生命周期与渲染，
 * 状态文案、按钮门禁、版本文案和冲突判定都在这里固定下来便于单测。
 */

import {
  ApiError,
  type ChapterConceptArtifact,
  type ChapterConceptDecisionValue,
  type ChapterConceptStatus,
  type NovelRunStatus,
} from './api';

/** 候选状态标签（与任务卡状态表一致）。 */
export function conceptStatusLabel(status: ChapterConceptStatus): string {
  switch (status) {
    case 'draft':
      return '候选已生成，等待进入确认';
    case 'pending_approval':
      return '待你确认故事方向';
    case 'approved':
      return '故事方向已确认';
    case 'rejected':
      return '已退回重做，等待 Coordinator 重新生成';
  }
}

/** 候选状态说明（只描述流程，不泄漏内部字段）。 */
export function conceptStatusNotice(status: ChapterConceptStatus): string {
  switch (status) {
    case 'draft':
      return 'Coordinator 还在整理这一版候选，确认阶段开始后才能批准或退回。';
    case 'pending_approval':
      return '这一版候选已提交给你；批准后 Coordinator 才会继续，退回则重新生成。';
    case 'approved':
      return '这一版故事方向已记录，本轮后续只会依赖你批准的版本。';
    case 'rejected':
      return '这一版已被退回；Coordinator 重新生成后会再次请你确认。';
  }
}

/**
 * 按钮可见性：只有 run `waiting_approval` 且候选 `pending_approval` 才能操作。
 *
 * 其它任何组合（run 未到确认点、候选仍是 draft / 已批准 / 已退回）都不显示按钮。
 */
export function canDecideConceptArtifact(
  runStatus: NovelRunStatus,
  artifact: ChapterConceptArtifact | null,
): artifact is ChapterConceptArtifact {
  return (
    artifact !== null && runStatus === 'waiting_approval' && artifact.status === 'pending_approval'
  );
}

/** 版本文案：revisionNo 与 currentRevision 都直接来自服务端响应。 */
export function conceptVersionText(
  artifact: Pick<ChapterConceptArtifact, 'revisionNo' | 'currentRevision'>,
): string {
  return `版本 v${artifact.revisionNo} · revision ${artifact.currentRevision}`;
}

/** 决定成功后的提示；拒绝明确提示等待重新生成。 */
export function conceptDecisionNotice(decision: ChapterConceptDecisionValue): string {
  return decision === 'approved'
    ? '已批准故事方向，等待 Coordinator 继续。'
    : '已退回重做，等待重新生成。';
}

/** 404 / 不存在：页面显示"还没有候选"而不是错误。 */
export function isConceptMissingError(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.code === 'NOVEL_ARTIFACT_NOT_FOUND' || error.status === 404)
  );
}

/**
 * 冲突类错误：提示后必须重新读取 run + artifact。
 *
 * 包含 run 版本冲突（决策接口与重读都使用同一乐观版本）。
 */
export function isConceptDecisionConflict(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === 'NOVEL_ARTIFACT_VERSION_CONFLICT' ||
      error.code === 'NOVEL_ARTIFACT_DECISION_STALE' ||
      error.code === 'NOVEL_ARTIFACT_ALREADY_DECIDED' ||
      error.code === 'NOVEL_ARTIFACT_ALREADY_APPROVED' ||
      error.code === 'NOVEL_RUN_VERSION_CONFLICT')
  );
}

/**
 * 旧响应判定：请求序号一旦不是当前序号，就必须整体丢弃。
 *
 * 页面用它同时守护 run 与 artifact 两条独立的单调序号。
 */
export function isStaleResponse(responseSeq: number, currentSeq: number): boolean {
  return responseSeq !== currentSeq;
}
