/**
 * C1-B-D-D-D-C：Work 绑定初始化区的纯展示 / 门禁逻辑。
 *
 * 只做状态判定与固定中文文案，不发起请求、不读 DOM、不回显异常正文。
 */

import { ApiError, formatDateTime, messageOf } from './api';
import type { NovelRunWorkBinding, WorkSummary } from './api';

/** 绑定区域状态。 */
export type NovelBindingAreaState = 'waiting' | 'loading' | 'bound' | 'unbound' | 'unavailable';

export const NOVEL_BINDING_WAITING_NOTICE = '完整规划批准完成后才能绑定作品并初始化故事圣经。';
export const NOVEL_BINDING_READ_ERROR = '绑定状态读取失败，请重新读取。';
export const NOVEL_BINDING_WORKS_ERROR = '作品列表读取失败，请重新读取。';
export const NOVEL_BINDING_WORKS_EMPTY = '还没有作品，请先创建作品后再回来绑定。';
export const NOVEL_BINDING_UNKNOWN_ERROR = '绑定失败，请稍后重试。';

export interface NovelBindingAreaInput {
  readonly runCompleted: boolean;
  readonly loading: boolean;
  readonly bound: boolean;
  readonly failed: boolean;
}

/**
 * 绑定区域状态优先级：未完成 → 读取中 → 已绑定 → 读取失败 → 未绑定。
 *
 * 404 的“未绑定”由调用方映射成 `bound=false, failed=false`，不会变成红错。
 */
export function resolveNovelBindingAreaState(input: NovelBindingAreaInput): NovelBindingAreaState {
  if (!input.runCompleted) {
    return 'waiting';
  }
  if (input.loading) {
    return 'loading';
  }
  if (input.bound) {
    return 'bound';
  }
  if (input.failed) {
    return 'unavailable';
  }
  return 'unbound';
}

/** 只有稳定的 `NOVEL_RUN_WORK_BINDING_NOT_FOUND` 才算“未绑定”。 */
export function isNovelBindingMissingError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'NOVEL_RUN_WORK_BINDING_NOT_FOUND';
}

export interface CanInitializeNovelBindingInput {
  readonly runCompleted: boolean;
  readonly bound: boolean;
  readonly loading: boolean;
  readonly inFlight: boolean;
  readonly selectedWorkId: string;
  readonly works: readonly Pick<WorkSummary, 'id'>[] | null;
}

/** 初始化门禁：完成 + 未绑定 + 列表已加载 + 选中合法 Work + 空闲。 */
export function canInitializeNovelBinding(input: CanInitializeNovelBindingInput): boolean {
  if (!input.runCompleted || input.bound || input.loading || input.inFlight) {
    return false;
  }
  if (input.selectedWorkId === '' || input.works === null) {
    return false;
  }
  return input.works.some((work) => work.id === input.selectedWorkId);
}

/** Work 标题命中返回 title，否则回退安全短 id。 */
export function novelBindingWorkTitle(
  works: readonly Pick<WorkSummary, 'id' | 'title'>[] | null,
  workId: string,
): string {
  const matched = works?.find((work) => work.id === workId);
  if (matched !== undefined && matched.title.trim() !== '') {
    return matched.title;
  }
  return `作品 ${workId.slice(0, 8)}`;
}

/** 绑定摘要的版本文案（固定中文）。 */
export function novelBindingRevisionText(
  binding: Pick<NovelRunWorkBinding, 'chapterOutlineRevisionNo'>,
): string {
  return `章节结构候选版本：v${binding.chapterOutlineRevisionNo}`;
}

/**
 * 绑定摘要的章节结构候选 artifact 文案（固定中文 + 安全短 id）。
 *
 * 只使用 `chapterOutlineArtifactId`，不复用 Work / run id 冒充 artifact。
 */
export function novelBindingArtifactText(
  binding: Pick<NovelRunWorkBinding, 'chapterOutlineArtifactId'>,
): string {
  return `章节结构候选：${binding.chapterOutlineArtifactId.slice(0, 8)}…`;
}

/** 绑定摘要的时间文案（固定中文；畸形时间显示占位）。 */
export function novelBindingBoundAtText(boundAt: string): string {
  return `绑定时间：${formatDateTime(boundAt)}`;
}

/** 初始化失败文案：ApiError 用稳定中文映射，其它一律固定兜底。 */
export function novelBindingErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    return messageOf(error);
  }
  return NOVEL_BINDING_UNKNOWN_ERROR;
}
