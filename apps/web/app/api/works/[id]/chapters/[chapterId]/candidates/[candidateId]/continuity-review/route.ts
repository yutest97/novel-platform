import { getNovelChapterCandidateContinuityReviewForAuthor } from '@novel/workflow';

import { authErrorResponse, authJson } from '@/auth-http';
import { db } from '@/auth-runtime';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/works/:workId/chapters/:chapterId/candidates/:candidateId/continuity-review
 *
 * 候选最近的 `continuity.review` 任务、run 与 issues（C1-D-D-D-I，**只读**）。
 *
 * - 只读：不触发任务 / Provider、不重试、不取消、不采纳、不写审计；
 * - 候选必须同时属于该作品与该章节，作品必须属于当前作者；
 * - 候选不存在、跨作品 / 跨章节、跨作者、从未入队、畸形 UUID 一律 404
 *   `CONTINUITY_REVIEW_NOT_FOUND`，不通过错误码泄露存在性；
 * - 任务已入队但 run 尚未创建 → 200 且 `run = null`，供前端轮询；
 * - 管理员 403、未登录 401；
 * - 不返回正文全文、prompt、模型原始响应、provider / model、租约、
 *   `inputSnapshot` / digest / `requestId` / attemptToken。
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; chapterId: string; candidateId: string }> },
): Promise<Response> {
  try {
    const author = await requireAuthorSession(request);
    const { id, chapterId, candidateId } = await context.params;

    const review = await getNovelChapterCandidateContinuityReviewForAuthor({
      db: db(),
      authorId: author.id,
      workId: id,
      chapterId,
      candidateId,
    });

    return authJson({ review }, 200);
  } catch (error) {
    return authErrorResponse(error);
  }
}
