/**
 * C1-B-B2-C：人物候选的纯展示 / 交互策略。
 *
 * 这些函数不依赖 DOM 或 React：页面只负责请求生命周期与渲染，
 * 状态文案、按钮门禁、版本文案、角色 / 关系解析和冲突判定都在这里固定下来便于单测。
 */

import {
  ApiError,
  type ChapterCharacter,
  type ChapterCharactersArtifact,
  type ChapterCharactersDecisionValue,
  type ChapterCharactersStatus,
  type ChapterCharacterRole,
  type ChapterWorldArtifact,
  type ChapterWorldStatus,
  type NovelRunStatus,
} from './api';

/** 未知关系目标的安全回退：只渲染纯文本，不构造任何 HTML。 */
export const UNKNOWN_CHARACTER_NAME = '未知角色';

/** 世界观尚未批准时的固定等待态（不得用虚构人物填充）。 */
export const CHARACTERS_WAITING_NOTICE = '世界观确认后，Coordinator 会开始生成人物候选。';

/** 人物候选状态标签（与任务卡状态表一致）。 */
export function charactersStatusLabel(status: ChapterCharactersStatus): string {
  switch (status) {
    case 'draft':
      return '人物候选已生成，等待进入确认';
    case 'pending_approval':
      return '待你确认人物候选';
    case 'approved':
      return '人物候选已确认';
    case 'rejected':
      return '已退回重做，等待 Coordinator 重新生成';
  }
}

/** 人物候选状态说明（只描述流程，不泄漏内部字段）。 */
export function charactersStatusNotice(status: ChapterCharactersStatus): string {
  switch (status) {
    case 'draft':
      return 'Coordinator 还在整理这一版人物，确认阶段开始后才能批准或退回。';
    case 'pending_approval':
      return '这一版人物候选已提交给你；批准后 Coordinator 才会结束本轮，退回则重新生成。';
    case 'approved':
      return '这一版人物候选已记录，本轮准备只会依赖你批准的版本。';
    case 'rejected':
      return '这一版已被退回；Coordinator 重新生成后会再次请你确认。';
  }
}

/** 角色类型中文标签。 */
export function characterRoleLabel(role: ChapterCharacterRole): string {
  switch (role) {
    case 'protagonist':
      return '主角';
    case 'antagonist':
      return '反派';
    case 'supporting':
      return '配角';
  }
}

/** secret 缺失时的固定说明，不用空串或虚构内容填充。 */
export function characterSecretText(secret: string | null): string {
  return secret === null ? '未填写故事内秘密' : secret;
}

/**
 * 关系目标解析：`targetKey` 只在同一候选内解析成人物名。
 *
 * 未知 key 必须显示安全回退，不能把 key 当成 HTML 或拼进链接。
 */
export function resolveRelationshipTargetName(
  targetKey: string,
  characters: readonly ChapterCharacter[],
): string {
  const matched = characters.find((character) => character.characterKey === targetKey);
  return matched === undefined ? UNKNOWN_CHARACTER_NAME : matched.name;
}

/** 只有世界观已批准才应触发 Characters 读取。 */
export function shouldLoadCharactersArtifact(worldStatus: ChapterWorldStatus | null): boolean {
  return worldStatus === 'approved';
}

/**
 * 按钮可见性：只有 run `waiting_approval` 且 Characters `pending_approval` 才能操作。
 *
 * 其它任何组合（run 未到确认点、候选仍是 draft / 已批准 / 已退回）都不显示按钮。
 */
export function canDecideCharactersArtifact(
  runStatus: NovelRunStatus,
  artifact: ChapterCharactersArtifact | null,
): artifact is ChapterCharactersArtifact {
  return (
    artifact !== null && runStatus === 'waiting_approval' && artifact.status === 'pending_approval'
  );
}

/** 版本文案：revisionNo 与 currentRevision 都直接来自服务端响应。 */
export function charactersVersionText(
  artifact: Pick<ChapterCharactersArtifact, 'revisionNo' | 'currentRevision'>,
): string {
  return `版本 v${artifact.revisionNo} · revision ${artifact.currentRevision}`;
}

/** 版本来源：人物候选只依赖已批准的 World revision。 */
export function charactersWorldProvenanceText(
  artifact: Pick<ChapterCharactersArtifact, 'worldRevisionNo'>,
): string {
  return `基于世界观版本 v${artifact.worldRevisionNo}`;
}

/**
 * 人物候选必须依赖当前展示的已批准 World 版本。
 *
 * 只比较 artifactId + revisionNo；同一候选重新读取不能只靠 artifactId 判新旧。
 */
export function matchesApprovedWorld(
  artifact: Pick<ChapterCharactersArtifact, 'worldArtifactId' | 'worldRevisionNo'>,
  world: Pick<ChapterWorldArtifact, 'artifactId' | 'revisionNo'>,
): boolean {
  return (
    artifact.worldArtifactId === world.artifactId && artifact.worldRevisionNo === world.revisionNo
  );
}

/** 决定成功后的提示；拒绝明确提示等待重新生成。 */
export function charactersDecisionNotice(decision: ChapterCharactersDecisionValue): string {
  return decision === 'approved'
    ? '已批准人物候选，等待 Coordinator 结束本轮。'
    : '已退回重做，等待重新生成。';
}

/** 404 / 不存在：页面显示"还没有人物候选"而不是错误。 */
export function isCharactersMissingError(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.code === 'NOVEL_ARTIFACT_NOT_FOUND' || error.status === 404)
  );
}

/**
 * 冲突类错误：提示后必须重新读取 run + Concept + World + Characters。
 *
 * 包含 run 版本冲突（决策接口与重读都使用同一乐观版本）。
 */
export function isCharactersDecisionConflict(error: unknown): boolean {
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
export function isStaleCharactersResponse(responseSeq: number, currentSeq: number): boolean {
  return responseSeq !== currentSeq;
}
