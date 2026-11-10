import { AuthError } from '@novel/auth';
import { readStoryBibleByWork, readStoryBibleNodes } from '@novel/workflow';

import { authErrorResponse, authJson } from '@/auth-http';
import { db } from '@/auth-runtime';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const POSITIVE_INTEGER = /^[1-9][0-9]*$/;
const ALLOWED_QUERY_KEYS = new Set(['versionNo']);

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
 * GET /api/works/:id/story-bible/nodes?versionNo=N —— 指定版本的完整 nodes。
 *
 * - 省略 versionNo 时读当前版本；
 * - query 只接受 versionNo，其它 key 一律 400；
 * - 节点按 node_type / ordinal / node_key 稳定排序，DTO 只含白名单字段。
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const author = await requireAuthorSession(request);
    const { id } = await context.params;

    const url = new URL(request.url);
    for (const key of url.searchParams.keys()) {
      if (!ALLOWED_QUERY_KEYS.has(key)) {
        throw new AuthError('VALIDATION_FAILED', `不支持的查询参数 ${key}`);
      }
    }
    const versionNoValues = url.searchParams.getAll('versionNo');
    if (versionNoValues.length > 1) {
      throw new AuthError('VALIDATION_FAILED', 'versionNo 不能重复');
    }
    const rawVersionNo = versionNoValues[0] ?? null;

    const current = await readStoryBibleByWork(db(), { authorId: author.id, workId: id });
    const nodes = await readStoryBibleNodes(db(), {
      authorId: author.id,
      storyBibleId: current.storyBibleId,
      ...(rawVersionNo === null ? {} : { versionNo: parseVersionNo(rawVersionNo) }),
    });
    return authJson(nodes, 200);
  } catch (error) {
    return authErrorResponse(error);
  }
}
