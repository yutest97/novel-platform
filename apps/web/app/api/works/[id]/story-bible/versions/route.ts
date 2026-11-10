import { listStoryBibleVersions, readStoryBibleByWork } from '@novel/workflow';

import { authErrorResponse, authJson } from '@/auth-http';
import { db } from '@/auth-runtime';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/works/:id/story-bible/versions —— 版本 manifest 列表。
 *
 * 先按 Work 解析当前 Story Bible（归属 / 存在性统一 404），
 * 再按 versionNo DESC 返回只含白名单字段的 manifest 列表。
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const author = await requireAuthorSession(request);
    const { id } = await context.params;

    const current = await readStoryBibleByWork(db(), { authorId: author.id, workId: id });
    const versions = await listStoryBibleVersions(db(), {
      authorId: author.id,
      storyBibleId: current.storyBibleId,
    });
    return authJson({ versions }, 200);
  } catch (error) {
    return authErrorResponse(error);
  }
}
