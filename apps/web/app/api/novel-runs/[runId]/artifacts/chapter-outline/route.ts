import { readChapterOutlineArtifactByRun } from '@novel/workflow';

import { authErrorResponse, authJson } from '@/auth-http';
import { db } from '@/auth-runtime';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/novel-runs/:runId/artifacts/chapter-outline —— 读取当前作者的 Chapter Outline 候选。
 *
 * - 只返回 direct reader view 白名单字段（artifactId / runId / status /
 *   currentRevision / revisionNo / schemaVersion / content / sourceAgent /
 *   sourceAgentVersion / decision{value, decidedAt}|null）；
 * - 不返回 stateSummary、prompt、provider/model 日志、租约、step decision 或原始响应；
 * - 他人 run / 错 run / 不存在候选 / 畸形 id 一律 404 `NOVEL_ARTIFACT_NOT_FOUND`；
 * - 管理员普通作品接口 403、未登录 401，由统一鉴权中间层处理。
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ runId: string }> },
): Promise<Response> {
  try {
    const author = await requireAuthorSession(request);
    const { runId } = await context.params;
    const view = await readChapterOutlineArtifactByRun(db(), { authorId: author.id, runId });
    return authJson(view, 200);
  } catch (error) {
    return authErrorResponse(error);
  }
}
