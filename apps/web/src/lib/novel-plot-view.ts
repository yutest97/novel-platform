/**
 * C1-B-B3-C：Plot 候选的纯展示 / 交互策略。
 *
 * 这些函数不依赖 DOM 或 React：页面只负责请求生命周期与渲染，
 * 状态文案、按钮门禁、版本 / 依赖文案、转折排序与人物名解析都在这里固定下来。
 */

import {
  ApiError,
  type ChapterCharacter,
  type ChapterCharactersArtifact,
  type ChapterCharactersStatus,
  type ChapterPlotArtifact,
  type ChapterPlotDecisionValue,
  type ChapterPlotStatus,
  type ChapterPlotTurningPoint,
  type NovelRunStatus,
} from './api';

/** 尚未进入 Plot 阶段时的固定等待态（不得用虚构候选填充）。 */
export const PLOT_WAITING_NOTICE = '人物候选确认后，Coordinator 会开始生成 Plot 候选。';

/** 未知 characterKey 的安全回退文案。 */
export const UNKNOWN_PLOT_CHARACTER_NAME = '未知角色';

/** 候选状态标签（与任务卡状态表一致）。 */
export function plotStatusLabel(status: ChapterPlotStatus): string {
  switch (status) {
    case 'draft':
      return 'Plot 候选已生成，等待进入确认';
    case 'pending_approval':
      return '待你确认 Plot 候选';
    case 'approved':
      return 'Plot 候选已确认';
    case 'rejected':
      return '已退回重做，等待 Coordinator 重新生成';
  }
}

/** 候选状态说明（只描述流程，不泄漏内部字段）。 */
export function plotStatusNotice(status: ChapterPlotStatus): string {
  switch (status) {
    case 'draft':
      return 'Coordinator 还在整理这一版剧情结构，确认阶段开始后才能批准或退回。';
    case 'pending_approval':
      return '这一版 Plot 已提交给你；批准后 Coordinator 才会结束本轮，退回则重新生成。';
    case 'approved':
      return '这一版 Plot 已记录，本轮准备只会依赖你批准的版本。';
    case 'rejected':
      return '这一版已被退回；Coordinator 重新生成后会再次请你确认。';
  }
}

/** 只有已批准的人物候选才应触发 Plot 读取。 */
export function shouldLoadPlotArtifact(charactersStatus: ChapterCharactersStatus | null): boolean {
  return charactersStatus === 'approved';
}

/**
 * 按钮可见性：只有 run `waiting_approval` 且 Plot `pending_approval` 才能操作。
 */
export function canDecidePlotArtifact(
  runStatus: NovelRunStatus,
  artifact: ChapterPlotArtifact | null,
): artifact is ChapterPlotArtifact {
  return (
    artifact !== null && runStatus === 'waiting_approval' && artifact.status === 'pending_approval'
  );
}

/** 版本文案：revisionNo 与 currentRevision 都直接来自服务端响应。 */
export function plotVersionText(
  artifact: Pick<ChapterPlotArtifact, 'revisionNo' | 'currentRevision'>,
): string {
  return `版本 v${artifact.revisionNo} · revision ${artifact.currentRevision}`;
}

/** 来源文案：Plot 只依赖已批准的人物候选版本。 */
export function plotCharactersProvenanceText(
  artifact: Pick<ChapterPlotArtifact, 'charactersRevisionNo'>,
): string {
  return `基于人物候选版本 v${artifact.charactersRevisionNo}`;
}

/** 决定成功后的提示；拒绝明确提示等待重新生成。 */
export function plotDecisionNotice(decision: ChapterPlotDecisionValue): string {
  return decision === 'approved'
    ? '已批准 Plot 候选，等待 Coordinator 结束本轮。'
    : '已退回重做，等待重新生成。';
}

/** 404 / 不存在：页面显示"还没有 Plot 候选"而不是错误。 */
export function isPlotMissingError(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.code === 'NOVEL_ARTIFACT_NOT_FOUND' || error.status === 404)
  );
}

/**
 * 冲突类错误：提示后必须重新读取 run + Concept + World + Characters + Plot。
 */
export function isPlotDecisionConflict(error: unknown): boolean {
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
export function isStalePlotResponse(responseSeq: number, currentSeq: number): boolean {
  return responseSeq !== currentSeq;
}

/**
 * turningPoints 稳定排序为 ordinal 升序。
 *
 * 同一 ordinal 不改变原始顺序（Array.prototype.sort 在现代运行时稳定）。
 */
export function sortPlotTurningPoints(
  points: readonly ChapterPlotTurningPoint[],
): readonly ChapterPlotTurningPoint[] {
  return [...points].sort((left, right) => left.ordinal - right.ordinal);
}

/** characterKey 到当前 Characters 候选中的真实人物名；未知 key 返回固定安全文案。 */
export function resolvePlotCharacterName(
  characterKey: string,
  characters: readonly ChapterCharacter[],
): string {
  const found = characters.find((character) => character.characterKey === characterKey);
  return found === undefined ? UNKNOWN_PLOT_CHARACTER_NAME : found.name;
}

/**
 * Plot 的 characters 依赖必须与当前展示的 approved Characters 完全一致。
 *
 * 同一 artifactId 的旧 revision 不能通过。
 */
export function matchesApprovedCharacters(
  plot: Pick<ChapterPlotArtifact, 'charactersArtifactId' | 'charactersRevisionNo'>,
  characters: Pick<ChapterCharactersArtifact, 'artifactId' | 'revisionNo'>,
): boolean {
  return (
    plot.charactersArtifactId === characters.artifactId &&
    plot.charactersRevisionNo === characters.revisionNo
  );
}
