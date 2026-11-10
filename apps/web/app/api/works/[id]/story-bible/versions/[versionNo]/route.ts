import { AuthError } from '@novel/auth';
import { readStoryBibleByWork, readStoryBibleVersion } from '@novel/workflow';

import { authErrorResponse, authJson } from '@/auth-http';
import { db } from '@/auth-runtime';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const POSITIVE_INTEGER = /^[1-9][0-9]*$/;

function parseVersionNo(raw: string): number {
  if (!POSITIVE_INTEGER.test(raw)) {
    throw new AuthError('VALIDATION_FAILED', 'versionNo 必须是正整数');
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new AuthError('VALIDATION_FAILED', 'versionNo 必须是正整数');
  }
  return value;
}

/**
 * GET /api/works/:id/story-bible/versions/:versionNo —— 指定版本 manifest。
 *
 * 先用 Work + 会话作者定位 Story Bible；畸形 versionNo 返回 400，
 * 不存在的历史版本与跨作者 / 无 Story Bible 一样返回 404。
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; versionNo: string }> },
): Promise<Response> {
  try {
    const author = await requireAuthorSession(request);
    const { id, versionNo } = await context.params;

    const current = await readStoryBibleByWork(db(), { authorId: author.id, workId: id });
    const version = await readStoryBibleVersion(db(), {
      authorId: author.id,
      storyBibleId: current.storyBibleId,
      versionNo: parseVersionNo(versionNo),
    });
    return authJson(version, 200);
  } catch (error) {
    return authErrorResponse(error);
  }
}
