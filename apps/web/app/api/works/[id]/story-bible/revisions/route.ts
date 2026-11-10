import { AuthError, assertTrustedOrigin } from '@novel/auth';
import {
  createStoryBibleRevision,
  readStoryBibleByWork,
  type StoryBibleRevisionNodeInput,
} from '@novel/workflow';

import { authErrorResponse, authJson, readJsonObject } from '@/auth-http';
import { authConfig, db } from '@/auth-runtime';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** 完整节点集可用 32MB 字符；普通表单接口仍使用 8KB 默认上限。 */
const MAX_REVISION_BODY_LENGTH = 32 * 1024 * 1024;

/** 请求体顶层只允许这两项；归属、storyBibleId、sources 一律由会话与数据库推导。 */
const ALLOWED_BODY_KEYS = new Set(['expectedCurrentVersion', 'nodes']);

/**
 * POST /api/works/:id/story-bible/revisions —— 作者提交完整节点集生成新版本。
 *
 * - 顺序：可信 Origin → 作者会话 → 请求体上限 → 顶层白名单 →
 *   Work 归属解析 → revision 服务；
 * - 新版本 201，同内容只读幂等 200；
 * - stale expected / 并发冲突 / 依赖失效统一 409；
 * - 畸形 Work / 跨作者 / 无 Story Bible 统一 404；
 * - 节点、metadata 与主动内容规则完全复用 `createStoryBibleRevision`。
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    assertTrustedOrigin(request, authConfig());
    const author = await requireAuthorSession(request);
    const { id } = await context.params;

    const contentLength = request.headers.get('content-length');
    if (contentLength !== null && Number(contentLength) > MAX_REVISION_BODY_LENGTH) {
      throw new AuthError('VALIDATION_FAILED', '请求体过大');
    }

    const body = await readJsonObject(request, { maxLength: MAX_REVISION_BODY_LENGTH });
    for (const key of Object.keys(body)) {
      if (!ALLOWED_BODY_KEYS.has(key)) {
        throw new AuthError('VALIDATION_FAILED', `未知字段 ${key}`);
      }
    }

    const current = await readStoryBibleByWork(db(), { authorId: author.id, workId: id });

    const result = await createStoryBibleRevision(db(), {
      authorId: author.id,
      storyBibleId: current.storyBibleId,
      expectedCurrentVersion: body['expectedCurrentVersion'] as number,
      nodes: body['nodes'] as readonly StoryBibleRevisionNodeInput[],
    });

    return authJson(result, result.deduplicated ? 200 : 201);
  } catch (error) {
    return authErrorResponse(error);
  }
}
