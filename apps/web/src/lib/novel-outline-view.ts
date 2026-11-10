/**
 * C1-B-C-E：全书 / 分卷 / 章节三级大纲候选的纯展示 / 交互策略。
 *
 * 不依赖 DOM 或 React：状态文案、按钮双门禁、依赖 id + revision 校验、
 * 排序与人物名解析都在这里固定，页面只负责请求生命周期与渲染。
 */

import {
  ApiError,
  type ChapterCharacter,
  type ChapterOutlineArtifact,
  type ChapterOutlineScene,
  type ChapterOutlineVolume,
  type ChapterPlotArtifact,
  type ChapterPlotStatus,
  type MasterOutlineAct,
  type MasterOutlineArtifact,
  type NovelRunStatus,
  type OutlineArtifactStatus,
  type OutlineDecisionValue,
  type VolumeOutlineArtifact,
  type VolumeOutlineVolume,
} from './api';

/** 上游未批准时的固定等待态（不得用虚构候选填充）。 */
export const MASTER_OUTLINE_WAITING_NOTICE =
  'Plot 候选确认后，Coordinator 会开始生成全书结构候选。';
export const VOLUME_OUTLINE_WAITING_NOTICE = '全书结构确认后，Coordinator 会开始生成分卷结构候选。';
export const CHAPTER_OUTLINE_WAITING_NOTICE =
  '分卷结构确认后，Coordinator 会开始生成章节结构候选。';

/** 未知 characterKey 的安全回退文案。 */
export const UNKNOWN_OUTLINE_CHARACTER_NAME = '未知角色';

/** 全书结构候选状态标签。 */
export function masterOutlineStatusLabel(status: OutlineArtifactStatus): string {
  switch (status) {
    case 'draft':
      return '全书结构候选已生成，等待进入确认';
    case 'pending_approval':
      return '待你确认全书结构候选';
    case 'approved':
      return '全书结构候选已确认';
    case 'rejected':
      return '已退回重做，等待 Coordinator 重新生成';
  }
}

/** 全书结构候选状态说明。 */
export function masterOutlineStatusNotice(status: OutlineArtifactStatus): string {
  switch (status) {
    case 'draft':
      return 'Coordinator 还在整理这一版全书结构，确认阶段开始后才能批准或退回。';
    case 'pending_approval':
      return '这一版全书结构已提交给你；批准后才会生成分卷结构，退回则重新生成。';
    case 'approved':
      return '这一版全书结构已记录，分卷结构只会依赖你批准的版本。';
    case 'rejected':
      return '这一版已被退回；Coordinator 重新生成后会再次请你确认。';
  }
}

/** 分卷结构候选状态标签。 */
export function volumeOutlineStatusLabel(status: OutlineArtifactStatus): string {
  switch (status) {
    case 'draft':
      return '分卷结构候选已生成，等待进入确认';
    case 'pending_approval':
      return '待你确认分卷结构候选';
    case 'approved':
      return '分卷结构候选已确认';
    case 'rejected':
      return '已退回重做，等待 Coordinator 重新生成';
  }
}

/** 分卷结构候选状态说明。 */
export function volumeOutlineStatusNotice(status: OutlineArtifactStatus): string {
  switch (status) {
    case 'draft':
      return 'Coordinator 还在整理这一版分卷结构，确认阶段开始后才能批准或退回。';
    case 'pending_approval':
      return '这一版分卷结构已提交给你；批准后才会生成章节结构，退回则重新生成。';
    case 'approved':
      return '这一版分卷结构已记录，章节结构只会依赖你批准的版本。';
    case 'rejected':
      return '这一版已被退回；Coordinator 重新生成后会再次请你确认。';
  }
}

/** 章节结构候选状态标签。 */
export function chapterOutlineStatusLabel(status: OutlineArtifactStatus): string {
  switch (status) {
    case 'draft':
      return '章节结构候选已生成，等待进入确认';
    case 'pending_approval':
      return '待你确认章节结构候选';
    case 'approved':
      return '章节结构候选已确认';
    case 'rejected':
      return '已退回重做，等待 Coordinator 重新生成';
  }
}

/** 章节结构候选状态说明。 */
export function chapterOutlineStatusNotice(status: OutlineArtifactStatus): string {
  switch (status) {
    case 'draft':
      return 'Coordinator 还在整理这一版章节结构，确认阶段开始后才能批准或退回。';
    case 'pending_approval':
      return '这一版章节结构已提交给你；批准后 Coordinator 才会结束本轮，退回则重新生成。';
    case 'approved':
      return '这一版章节结构已记录，本轮准备只会依赖你批准的版本。';
    case 'rejected':
      return '这一版已被退回；Coordinator 重新生成后会再次请你确认。';
  }
}

/** 只有已批准的 Plot 才应触发全书结构读取。 */
export function shouldLoadMasterOutline(plotStatus: ChapterPlotStatus | null): boolean {
  return plotStatus === 'approved';
}

/** 只有已批准的全书结构才应触发分卷结构读取。 */
export function shouldLoadVolumeOutline(masterStatus: OutlineArtifactStatus | null): boolean {
  return masterStatus === 'approved';
}

/** 只有已批准的分卷结构才应触发章节结构读取。 */
export function shouldLoadChapterOutline(volumeStatus: OutlineArtifactStatus | null): boolean {
  return volumeStatus === 'approved';
}

/** 按钮双门禁：run `waiting_approval` 且候选 `pending_approval`。 */
export function canDecideOutlineArtifact<T extends { readonly status: OutlineArtifactStatus }>(
  runStatus: NovelRunStatus,
  artifact: T | null,
): artifact is T {
  return (
    artifact !== null && runStatus === 'waiting_approval' && artifact.status === 'pending_approval'
  );
}

/** 版本文案：revisionNo 与 currentRevision 都直接来自服务端响应。 */
export function outlineVersionText(
  artifact: Pick<MasterOutlineArtifact, 'revisionNo' | 'currentRevision'>,
): string {
  return `版本 v${artifact.revisionNo} · revision ${artifact.currentRevision}`;
}

/** 全书结构来源：依赖已批准的 Plot 版本。 */
export function masterOutlineProvenanceText(
  artifact: Pick<MasterOutlineArtifact, 'plotRevisionNo'>,
): string {
  return `基于剧情版本 v${artifact.plotRevisionNo}`;
}

/** 分卷结构来源：依赖已批准的全书结构版本。 */
export function volumeOutlineProvenanceText(
  artifact: Pick<VolumeOutlineArtifact, 'masterOutlineRevisionNo'>,
): string {
  return `基于全书结构版本 v${artifact.masterOutlineRevisionNo}`;
}

/** 章节结构来源：依赖已批准的分卷结构版本。 */
export function chapterOutlineProvenanceText(
  artifact: Pick<ChapterOutlineArtifact, 'volumeOutlineRevisionNo'>,
): string {
  return `基于分卷结构版本 v${artifact.volumeOutlineRevisionNo}`;
}

/** 决定成功后的提示；拒绝明确提示等待重新生成。 */
export function masterOutlineDecisionNotice(decision: OutlineDecisionValue): string {
  return decision === 'approved'
    ? '已批准全书结构候选，等待 Coordinator 生成分卷结构。'
    : '已退回重做，等待重新生成。';
}

export function volumeOutlineDecisionNotice(decision: OutlineDecisionValue): string {
  return decision === 'approved'
    ? '已批准分卷结构候选，等待 Coordinator 生成章节结构。'
    : '已退回重做，等待重新生成。';
}

export function chapterOutlineDecisionNotice(decision: OutlineDecisionValue): string {
  return decision === 'approved'
    ? '已批准章节结构候选，等待 Coordinator 结束本轮。'
    : '已退回重做，等待重新生成。';
}

/** 404 / 不存在：显示"还没有候选"信息态而不是红色错误。 */
export function isOutlineMissingError(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.code === 'NOVEL_ARTIFACT_NOT_FOUND' || error.status === 404)
  );
}

/** 冲突类错误：提示后必须重新读取 run + 上游 + 当前候选。 */
export function isOutlineDecisionConflict(error: unknown): boolean {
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
export function isStaleOutlineResponse(responseSeq: number, currentSeq: number): boolean {
  return responseSeq !== currentSeq;
}

/** acts 稳定排序为 ordinal 升序。 */
export function sortMasterOutlineActs(
  acts: readonly MasterOutlineAct[],
): readonly MasterOutlineAct[] {
  return [...acts].sort((left, right) => left.ordinal - right.ordinal);
}

/** volumes 稳定排序为 ordinal 升序。 */
export function sortVolumeOutlineVolumes(
  volumes: readonly VolumeOutlineVolume[],
): readonly VolumeOutlineVolume[] {
  return [...volumes].sort((left, right) => left.ordinal - right.ordinal);
}

/** 章节结构按卷 ordinal 排序；卷内章节按 chapterNo 排序。 */
export function sortChapterOutlineVolumes(
  volumes: readonly ChapterOutlineVolume[],
): readonly ChapterOutlineVolume[] {
  return [...volumes]
    .sort((left, right) => left.volumeOrdinal - right.volumeOrdinal)
    .map((volume) => ({
      volumeOrdinal: volume.volumeOrdinal,
      chapters: [...volume.chapters].sort((left, right) => left.chapterNo - right.chapterNo),
    }));
}

/** 场景稳定排序为 ordinal 升序。 */
export function sortChapterOutlineScenes(
  scenes: readonly ChapterOutlineScene[],
): readonly ChapterOutlineScene[] {
  return [...scenes].sort((left, right) => left.ordinal - right.ordinal);
}

/** characterKey 到当前 Characters 候选中的真实人物名；未知 key 返回固定安全文案。 */
export function resolveOutlineCharacterName(
  characterKey: string,
  characters: readonly ChapterCharacter[],
): string {
  const found = characters.find((character) => character.characterKey === characterKey);
  return found === undefined ? UNKNOWN_OUTLINE_CHARACTER_NAME : found.name;
}

/**
 * 全书结构必须依赖当前展示的 approved Plot（artifactId + revisionNo 同时一致）。
 */
export function matchesApprovedPlot(
  master: Pick<MasterOutlineArtifact, 'plotArtifactId' | 'plotRevisionNo'>,
  plot: Pick<ChapterPlotArtifact, 'artifactId' | 'revisionNo'>,
): boolean {
  return master.plotArtifactId === plot.artifactId && master.plotRevisionNo === plot.revisionNo;
}

/**
 * 分卷结构必须依赖当前展示的 approved 全书结构。
 */
export function matchesApprovedMaster(
  volume: Pick<VolumeOutlineArtifact, 'masterOutlineArtifactId' | 'masterOutlineRevisionNo'>,
  master: Pick<MasterOutlineArtifact, 'artifactId' | 'revisionNo'>,
): boolean {
  return (
    volume.masterOutlineArtifactId === master.artifactId &&
    volume.masterOutlineRevisionNo === master.revisionNo
  );
}

/**
 * 章节结构必须依赖当前展示的 approved 分卷结构。
 */
export function matchesApprovedVolume(
  chapter: Pick<ChapterOutlineArtifact, 'volumeOutlineArtifactId' | 'volumeOutlineRevisionNo'>,
  volume: Pick<VolumeOutlineArtifact, 'artifactId' | 'revisionNo'>,
): boolean {
  return (
    chapter.volumeOutlineArtifactId === volume.artifactId &&
    chapter.volumeOutlineRevisionNo === volume.revisionNo
  );
}
