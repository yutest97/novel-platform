/**
 * C1-D-D-D-G：`continuity.review` 的 WorkflowDefinition。
 *
 * 固定一个步骤 `execute_continuity_review`：
 * 1. 入口 task fence：chapterId / workerId 必填，任务行必须是同一 Work +
 *    Chapter、`taskType='continuity.review'`、`status='processing'`、
 *    `locked_by = 当前 Worker` 且无 cancel 请求；
 * 2. authorId 只能由 task → work 关系读出，绝不从 input snapshot 接受；
 * 3. 复用 D-E 适配器 + D-F 采集器执行并写 `llm_call_logs`；
 * 4. 四态映射：succeeded / terminal → 步骤成功；busy → 可重试
 *    `WORKFLOW_STEP_FAILED`；retry_required → 不可重试
 *    `WORKFLOW_STEP_FAILED`；Provider / Agent / lease 错误原样传播；
 * 5. 执行后再次检查取消与 task ownership，丢失时抛 `TaskLeaseLostError`，
 *    不让 Kernel 把任务写成 succeeded。
 *
 * 不注册 Worker / runtime、不写 task_contexts / audit、不改 task / candidate /
 * chapter 状态；不自动 claim / retry。
 */

import type { PrismaClient } from '@novel/db';

import { NonRetryableTaskError, RetryableTaskError, TaskLeaseLostError } from '../errors.js';
import type { WorkflowDefinition, WorkflowStepContext } from '../kernel.js';
import type { ModelProvider } from '../model-types.js';
import { executeAndRecordNovelContinuityReviewTask } from './continuity-review-call-collector.js';
import { CONTINUITY_REVIEW_TASK_TYPE } from './continuity-review-enqueue.js';

const EXECUTE_STEP_NAME = 'execute_continuity_review';

export interface NovelContinuityReviewWorkflowOptions {
  readonly db: PrismaClient;
  readonly provider: ModelProvider;
}

interface ContinuityTaskFence {
  readonly taskId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly workerId: string;
}

/** 入口 / 执行后 fence 需要的任务行（只含身份与 ownership，不含正文）。 */
interface FenceRow {
  readonly taskType: string;
  readonly status: string;
  readonly lockedBy: string | null;
  readonly cancelRequested: boolean;
  readonly workId: string;
  readonly chapterId: string | null;
  readonly authorId: string;
}

function internalError(message: string): NonRetryableTaskError {
  return new NonRetryableTaskError('WORKFLOW_INTERNAL_ERROR', message);
}

/**
 * 读取任务行并校验身份 / ownership，返回 task → work 的 authorId。
 *
 * - 任务不存在 / 跨 Work / 跨 Chapter / 非 processing / owner 不符 / 已请求
 *   取消 → `TaskLeaseLostError`；
 * - taskType 非法 → `WORKFLOW_INTERNAL_ERROR`。
 */
async function assertContinuityTaskFence(
  db: PrismaClient,
  fence: ContinuityTaskFence,
): Promise<string> {
  const rows = await db.$queryRaw<FenceRow[]>`
    SELECT t."task_type" AS "taskType",
           t."status" AS "status",
           t."locked_by" AS "lockedBy",
           (t."cancel_requested_at" IS NOT NULL) AS "cancelRequested",
           t."work_id" AS "workId",
           t."chapter_id" AS "chapterId",
           w."author_id" AS "authorId"
      FROM "generation_tasks" t
      JOIN "works" w ON w."id" = t."work_id"
     WHERE t."id" = ${fence.taskId}
  `;
  const row = rows[0];
  if (
    row === undefined ||
    row.workId !== fence.workId ||
    row.chapterId !== fence.chapterId ||
    row.status !== 'processing' ||
    row.lockedBy !== fence.workerId ||
    row.cancelRequested
  ) {
    throw new TaskLeaseLostError();
  }
  if (row.taskType !== CONTINUITY_REVIEW_TASK_TYPE) {
    throw internalError('任务类型不是 continuity.review');
  }
  return row.authorId;
}

function requireChapterId(context: WorkflowStepContext): string {
  const chapterId = context.task.chapterId;
  if (chapterId === null || chapterId === '') {
    throw new NonRetryableTaskError('TASK_INPUT_INVALID', 'Continuity 审阅任务必须指定 chapterId');
  }
  return chapterId;
}

function requireWorkerId(context: WorkflowStepContext): string {
  const workerId = context.workerId;
  if (workerId === null || workerId === '') {
    throw internalError('工作流缺少 workerId');
  }
  return workerId;
}

/** 创建 `continuity.review` 工作流定义。 */
export function createNovelContinuityReviewWorkflow(
  options: NovelContinuityReviewWorkflowOptions,
): WorkflowDefinition {
  const { db, provider } = options;

  return {
    taskType: CONTINUITY_REVIEW_TASK_TYPE,
    steps: [
      {
        name: EXECUTE_STEP_NAME,
        run: async (context) => {
          const chapterId = requireChapterId(context);
          const workerId = requireWorkerId(context);
          const fence: ContinuityTaskFence = {
            taskId: context.task.taskId,
            workId: context.task.workId,
            chapterId,
            workerId,
          };

          const authorId = await assertContinuityTaskFence(db, fence);

          const result = await executeAndRecordNovelContinuityReviewTask({
            db,
            taskId: context.task.taskId,
            taskInput: context.task.input,
            authorId,
            workId: context.task.workId,
            chapterId,
            writerWorkerId: workerId,
            provider,
            signal: context.signal,
          });

          if (result.status === 'busy') {
            throw new RetryableTaskError('WORKFLOW_STEP_FAILED', 'Continuity 审阅正在执行');
          }
          if (result.status === 'retry_required') {
            throw new NonRetryableTaskError('WORKFLOW_STEP_FAILED', 'Continuity 审阅需要显式重试');
          }

          // succeeded / terminal：返回前再做一次取消与 ownership fence。
          if (await context.isCancelled()) {
            throw new TaskLeaseLostError();
          }
          await assertContinuityTaskFence(db, fence);
        },
      },
    ],
  };
}
