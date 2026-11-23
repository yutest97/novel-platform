import { assertTrustedOrigin } from '@novel/auth';
import {
  createModelProvider,
  enqueueNovelChapterCandidateContinuityReview,
  getNovelChapterCandidateContinuityReviewForAuthor,
  isModelProviderError,
  readProviderConfig,
} from '@novel/workflow';
import { normalizeUuid } from '@novel/works';

import { authErrorResponse, authJson, readJsonObject } from '@/auth-http';
import { authConfig, db } from '@/auth-runtime';
import { rejectUnknownFields } from '@/settings-http';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * 创建入口的请求体白名单：只有 `requestId`。
 *
 * `provider` / `model` / `authorId` / `maxChapters` / 任务状态一律不可提交，
 * 出现即 400，避免客户端误以为能覆盖服务端配置。
 */
const CONTINUITY_REVIEW_ENQUEUE_FIELDS = ['requestId'] as const;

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

/**
 * POST /api/works/:workId/chapters/:chapterId/candidates/:candidateId/continuity-review
 *
 * 作者**显式**创建一次 `continuity.review` 任务（C1-D-D-D-N）。
 *
 * - 校验顺序：可信 Origin → 作者会话 → 三个路径 id UUID → 小请求体 → Provider
 *   配置 → 既有入队服务；
 * - 请求体只允许 `{ requestId }`；`provider` / `model` / `authorId` /
 *   `maxChapters` / 任务状态不可提交；
 * - provider / model 只来自服务端 `MODEL_PROVIDER` / `MODEL_NAME` 等配置；
 * - 只创建 generation task，不调用 Provider、不写 run / issue / 日志 / 审计；
 * - 首次创建 201，同 requestId 同 fingerprint 200，异 fingerprint 409
 *   `TASK_REQUEST_CONFLICT`；归属失败统一安全 404，不泄漏存在性；
 * - Provider 配置不可用时返回稳定 502 `MODEL_NOT_CONFIGURED`，不创建任务；
 * - 响应只有 `taskId` / `created`，`Cache-Control: no-store`。
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; chapterId: string; candidateId: string }> },
): Promise<Response> {
  try {
    assertTrustedOrigin(request, authConfig());
    const author = await requireAuthorSession(request);
    const { id, chapterId, candidateId } = await context.params;

    const workId = normalizeUuid(id, '作品 id');
    const normalizedChapterId = normalizeUuid(chapterId, '章节 id');
    const normalizedCandidateId = normalizeUuid(candidateId, '候选 id');

    const body = await readJsonObject(request);
    rejectUnknownFields(body, CONTINUITY_REVIEW_ENQUEUE_FIELDS);
    const requestId = normalizeUuid(body['requestId'], 'requestId');

    // 只读配置并构造 Provider（不发起任何网络请求）；
    // 名称与默认模型只来自服务端，客户端无法覆盖。
    let identity: { readonly provider: string; readonly model: string };
    try {
      const provider = createModelProvider(readProviderConfig());
      identity = { provider: provider.name, model: provider.defaultModel };
    } catch (error) {
      if (isModelProviderError(error)) {
        // 稳定配置错误：不回显 Key / Base URL / 环境变量名，不创建任务。
        return authJson(
          { error: { code: 'MODEL_NOT_CONFIGURED', message: '模型服务未配置' } },
          502,
        );
      }
      throw error;
    }

    const { task, created } = await enqueueNovelChapterCandidateContinuityReview(db(), {
      authorId: author.id,
      workId,
      chapterId: normalizedChapterId,
      candidateId: normalizedCandidateId,
      requestId,
      provider: identity.provider,
      model: identity.model,
    });

    return authJson({ taskId: task.id, created }, created ? 201 : 200);
  } catch (error) {
    return authErrorResponse(error);
  }
}
