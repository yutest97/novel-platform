/**
 * C1-B-B1-B2：世界观候选的纯展示 / 交互策略。
 *
 * 这些函数不依赖 DOM 或 React：页面只负责请求生命周期与渲染，
 * 状态文案、按钮门禁、版本文案和冲突判定都在这里固定下来便于单测。
 */

import {
  ApiError,
  type ChapterConceptStatus,
  type ChapterWorldArtifact,
  type ChapterWorldDecisionValue,
  type ChapterWorldStatus,
  type NovelRunStatus,
} from './api';

/** 尚未进入世界观阶段时的固定等待态（不得用虚构候选填充）。 */
export const WORLD_WAITING_NOTICE = '故事方向确认后，Coordinator 会开始生成世界观候选。';

/** 候选状态标签（与任务卡状态表一致）。 */
export function worldStatusLabel(status: ChapterWorldStatus): string {
  switch (status) {
    case 'draft':
      return '世界观候选已生成，等待进入确认';
    case 'pending_approval':
      return '待你确认世界观规则';
    case 'approved':
      return '世界观已确认';
    case 'rejected':
      return '已退回重做，等待 Coordinator 重新生成';
  }
}

/** 候选状态说明（只描述流程，不泄漏内部字段）。 */
export function worldStatusNotice(status: ChapterWorldStatus): string {
  switch (status) {
    case 'draft':
      return 'Coordinator 还在整理这一版世界观，确认阶段开始后才能批准或退回。';
    case 'pending_approval':
      return '这一版世界观已提交给你；批准后 Coordinator 才会结束本轮，退回则重新生成。';
    case 'approved':
      return '这一版世界观已记录，本轮准备只会依赖你批准的版本。';
    case 'rejected':
      return '这一版已被退回；Coordinator 重新生成后会再次请你确认。';
  }
}

/** 只有已批准的故事创意才应触发 World 读取。 */
export function shouldLoadWorldArtifact(conceptStatus: ChapterConceptStatus | null): boolean {
  return conceptStatus === 'approved';
}

/**
 * 按钮可见性：只有 run `waiting_approval` 且 World `pending_approval` 才能操作。
 *
 * 其它任何组合（run 未到确认点、候选仍是 draft / 已批准 / 已退回）都不显示按钮。
 */
export function canDecideWorldArtifact(
  runStatus: NovelRunStatus,
  artifact: ChapterWorldArtifact | null,
): artifact is ChapterWorldArtifact {
  return (
    artifact !== null && runStatus === 'waiting_approval' && artifact.status === 'pending_approval'
  );
}

/** 版本文案：revisionNo 与 currentRevision 都直接来自服务端响应。 */
export function worldVersionText(
  artifact: Pick<ChapterWorldArtifact, 'revisionNo' | 'currentRevision'>,
): string {
  return `版本 v${artifact.revisionNo} · revision ${artifact.currentRevision}`;
}

/** 决定成功后的提示；拒绝明确提示等待重新生成。 */
export function worldDecisionNotice(decision: ChapterWorldDecisionValue): string {
  return decision === 'approved'
    ? '已批准世界观，等待 Coordinator 结束本轮。'
    : '已退回重做，等待重新生成。';
}

/** 404 / 不存在：页面显示"还没有世界观候选"而不是错误。 */
export function isWorldMissingError(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.code === 'NOVEL_ARTIFACT_NOT_FOUND' || error.status === 404)
  );
}

/**
 * 冲突类错误：提示后必须重新读取 run + concept + world。
 *
 * 包含 run 版本冲突（决策接口与重读都使用同一乐观版本）。
 */
export function isWorldDecisionConflict(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === 'NOVEL_ARTIFACT_VERSION_CONFLICT' ||
      error.code === 'NOVEL_ARTIFACT_DECISION_STALE' ||
      error.code === 'NOVEL_ARTIFACT_ALREADY_DECIDED' ||
      error.code === 'NOVEL_ARTIFACT_ALREADY_APPROVED' ||
      error.code === 'NOVEL_RUN_VERSION_CONFLICT')
  );
}

/** 旧响应判定：请求序号一旦不是当前序号，就必须整体丢弃。 */
export function isStaleWorldResponse(responseSeq: number, currentSeq: number): boolean {
  return responseSeq !== currentSeq;
}
