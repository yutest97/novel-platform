import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';

import {
  BINDING_REQUEST_TEXT,
  openE2EDatabase,
  seedBoundPlanningRun,
  type BoundPlanningRunFixture,
} from './novel-binding-fixture.js';

/**
 * C1-C-H 已绑定作品章节写作 E2E 的测试夹具。
 *
 * - Work 仍由作者经正式 `POST /api/works` 创建；
 * - 七类 approved 链、completed run、正式 binding 与 Story Bible v1 全部复用
 *   `novel-binding-fixture.ts` 的正式服务调用，不复制业务规则；
 * - 本文件只做四件测试侧动作：
 *   1. 从 approved Chapter Outline 读取章节号 / 标题，供浏览器创建同号 Chapter；
 *   2. 把**已成功**的同一 task 重新置为 queued，模拟既有重试入口（不新增任务）；
 *   3. 显式关闭 append-only 触发器，构造 Story Bible 当前版本漂移的失败场景；
 *   4. 插入一条标题超限的 Story Bible 节点，触发 AgentInputInvalidError 失败；
 * - 不新增生产测试后门，不写正文 / Entity / WorkSetting。
 */

export { BINDING_REQUEST_TEXT, openE2EDatabase, seedBoundPlanningRun };
export type { BoundPlanningRunFixture };

/** 与 approved Chapter Outline 对应的最小章节信息。 */
export interface OutlineChapterInfo {
  readonly chapterNo: number;
  readonly title: string;
  readonly foreshadowing: readonly string[];
}

interface OutlineRevisionContent {
  readonly volumes?: readonly {
    readonly chapters?: readonly {
      readonly chapterNo?: unknown;
      readonly title?: unknown;
      readonly foreshadowing?: unknown;
    }[];
  }[];
}

/**
 * 读取 approved Chapter Outline 当前 revision 的第一章信息。
 *
 * 只读数据库；章节创建仍在浏览器里按用户路径完成。
 */
export async function readFirstOutlineChapter(
  db: PrismaClient,
  runId: string,
): Promise<OutlineChapterInfo> {
  const artifact = await db.novelArtifact.findFirstOrThrow({
    where: { runId, artifactType: 'chapter_outline' },
    select: { id: true, currentRevision: true },
  });
  const revision = await db.novelArtifactRevision.findFirstOrThrow({
    where: { artifactId: artifact.id, revisionNo: artifact.currentRevision },
    select: { content: true },
  });
  const content = revision.content as unknown as OutlineRevisionContent;
  const chapter = content.volumes?.[0]?.chapters?.[0];
  if (
    chapter === undefined ||
    typeof chapter.chapterNo !== 'number' ||
    typeof chapter.title !== 'string'
  ) {
    throw new Error('approved chapter_outline 缺少可用的第一章');
  }
  const foreshadowing = Array.isArray(chapter.foreshadowing)
    ? chapter.foreshadowing.filter((item): item is string => typeof item === 'string')
    : [];
  return { chapterNo: chapter.chapterNo, title: chapter.title, foreshadowing };
}

/** 读取该章节最新的 `chapter.draft` 任务（页面轮询结束后用于精确断言）。 */
export async function latestDraftTask(db: PrismaClient, workId: string, chapterId: string) {
  const { CHAPTER_DRAFT_TASK_TYPE } = await import('@novel/workflow');
  return db.generationTask.findFirstOrThrow({
    where: { workId, chapterId, taskType: CHAPTER_DRAFT_TASK_TYPE },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      status: true,
      attemptCount: true,
      errorCode: true,
      currentStep: true,
    },
  });
}

/**
 * 把同一 task 重新置为 queued，模拟既有重试入口。
 *
 * 终态行默认被 `generation_tasks_status_transition` 触发器锁死（生产约束），
 * 这里显式关闭 USER 触发器，复现"Worker 在候选已提交后租约丢失、任务被重新
 * 领取"的真实幂等重试路径；只改调度字段，不改请求键 / input_snapshot /
 * provider / model / attempt 计数，也不新增任务。
 */
export async function requeueTask(db: PrismaClient, taskId: string): Promise<void> {
  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "generation_tasks" DISABLE TRIGGER USER');
      try {
        await tx.generationTask.update({
          where: { id: taskId },
          data: {
            status: 'queued',
            currentStep: null,
            lockedBy: null,
            leaseUntil: null,
            heartbeatAt: null,
            errorCode: null,
            errorMessageSanitized: null,
          },
        });
      } finally {
        await tx.$executeRawUnsafe('ALTER TABLE "generation_tasks" ENABLE TRIGGER USER');
      }
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
}

/**
 * 构造 Story Bible 当前版本漂移（仅测试库）。
 *
 * append-only 触发器会拒绝 UPDATE，因此显式关闭 USER 触发器后把 header 的
 * `current_version` 指向不存在的版本；只影响本用例自己的 Work。
 */
export async function driftStoryBibleCurrentVersion(
  db: PrismaClient,
  storyBibleId: string,
): Promise<void> {
  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "story_bibles" DISABLE TRIGGER USER');
      try {
        await tx.storyBible.update({
          where: { id: storyBibleId },
          data: { currentVersion: 999 },
        });
      } finally {
        await tx.$executeRawUnsafe('ALTER TABLE "story_bibles" ENABLE TRIGGER USER');
      }
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
}

/**
 * 构造一条标题超限的 Story Bible 节点（仅测试库），用于 Worker 侧失败隔离。
 *
 * continuity prepare 只校验 Story Bible / candidate / 来源存在，不校验节点
 * 标题长度；`novel.continuity` 的输入 schema 限制 title ≤ 200。因此 201 字
 * 的节点标题会让任务稳定停在 `AgentInputInvalidError` 边界：
 * `WorkflowError`、不可重试、Provider 0 次、`attemptCount = 1`。
 *
 * 节点表只对 UPDATE / DELETE 加 append-only 触发器，直接 INSERT 一条节点
 * 仍属于测试侧事实构造，不新增生产测试后门，也不改任何业务代码。
 */
export async function seedOversizedStoryBibleNodeTitle(
  db: PrismaClient,
  storyBibleId: string,
): Promise<void> {
  await db.$executeRawUnsafe(
    `INSERT INTO "story_bible_nodes"
       ("id", "story_bible_id", "version_no", "node_type", "node_key",
        "parent_key", "ordinal", "title", "body", "metadata")
     VALUES ($1::uuid, $2::uuid, 1, 'concept', $3, NULL, 999999, $4, $5, '{}'::jsonb)`,
    randomUUID(),
    storyBibleId,
    `fixture:oversized-title:${randomUUID()}`,
    't'.repeat(201),
    'continuity agent input boundary fixture',
  );
}
