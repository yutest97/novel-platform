import { readStoryBibleByWork } from '@novel/workflow';

import { authErrorResponse, authJson } from '@/auth-http';
import { db } from '@/auth-runtime';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/works/:id/story-bible —— 当前 Story Bible manifest。
 *
 * - 身份只来自会话；管理员 403，未登录 401；
 * - 跨作者 / 不存在 / 无 Story Bible 统一 404；
 * - DTO 只含 manifest 白名单字段，不返回 nodes 或上游内容。
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const author = await requireAuthorSession(request);
    const { id } = await context.params;

    const storyBible = await readStoryBibleByWork(db(), { authorId: author.id, workId: id });
    return authJson(storyBible, 200);
  } catch (error) {
    return authErrorResponse(error);
  }
}
