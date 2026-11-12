/**
 * Work 绑定与 Story Bible 投影编排（C1-B-D-D-A）。
 *
 * 边界：
 * - 只串联现有 `bindNovelRunToWorkCore` → `projectStoryBibleV1`，不复制任何
 *   数据库约束、锁序、approved 校验或 digest 规则；
 * - 不新增表 / 列 / migration，不创建 Work，不写正式 Entity / WorkSetting /
 *   Chapter / 正文，也不改 `novel_artifacts.work_id`；
 * - 两个底层服务各自管理事务：绑定先提交、投影后提交。投影失败时 binding
 *   保留（append-only），错误原样向上传播，不返回半成功 DTO，也不通过删除
 *   binding 伪装回滚；
 * - binding 已存在但上次投影失败时，允许复用同一 binding 重新投影；
 * - `call_kind='tool'` 等遥测继续由底层服务负责，编排层不重复记录。
 */

import type { PrismaClient } from '@novel/db';

import { projectStoryBibleV1 } from './story-bible-service.js';
import { bindNovelRunToWorkCore } from './work-binding-service.js';

export interface InitializeStoryBibleForRunInput {
  readonly authorId: string;
  readonly runId: string;
  readonly workId: string;
}

/** 编排结果：只暴露 binding / projection 白名单字段。 */
export interface InitializeStoryBibleForRunResult {
  readonly bindingId: string;
  /** 同一 run + 同一 Work 重试时为 true；本次没有新增 binding。 */
  readonly bindingDeduplicated: boolean;
  readonly storyBibleId: string;
  readonly versionNo: number;
  /** 同 binding / 同 digest 重试时为 true；本次没有新增 version / node。 */
  readonly versionDeduplicated: boolean;
  readonly nodeCount: number;
}

/**
 * 一次调用完成「规划 run 绑定 Work → 投影 Story Bible v1」。
 *
 * 所有 author / run / work / approved Chapter Outline 校验仍由底层服务完成；
 * 首次调用两个 deduplicated 均为 false，重试分别体现 binding dedup 与投影
 * 同 digest dedup。失败时没有部分成功 DTO：binding 可能已提交，Story Bible
 * 事务整体回滚，调用方可修复依赖后重试。
 */
export async function initializeStoryBibleForRun(
  db: PrismaClient,
  input: InitializeStoryBibleForRunInput,
): Promise<InitializeStoryBibleForRunResult> {
  const binding = await bindNovelRunToWorkCore(db, {
    authorId: input.authorId,
    runId: input.runId,
    workId: input.workId,
  });

  // binding 事务已提交；投影失败只回滚投影事务，binding 保持可重试。
  const projection = await projectStoryBibleV1(db, {
    authorId: input.authorId,
    bindingId: binding.bindingId,
  });

  return {
    bindingId: binding.bindingId,
    bindingDeduplicated: binding.deduplicated,
    storyBibleId: projection.storyBibleId,
    versionNo: projection.versionNo,
    versionDeduplicated: projection.deduplicated,
    nodeCount: projection.nodeCount,
  };
}
