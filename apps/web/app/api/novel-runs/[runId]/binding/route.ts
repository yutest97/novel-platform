import { AuthError } from '@novel/auth';
import { readWorkBindingByRun, type NovelRunWorkBindingView } from '@novel/workflow';

import { authErrorResponse, authJson } from '@/auth-http';
import { db } from '@/auth-runtime';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 绑定状态只读 DTO：恰好 6 字段。 */
export interface NovelRunWorkBindingResponse {
  readonly bindingId: string;
  readonly runId: string;
  readonly workId: string;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
  readonly boundAt: string;
}

function toResponse(view: NovelRunWorkBindingView): NovelRunWorkBindingResponse {
  return {
    bindingId: view.bindingId,
    runId: view.runId,
    workId: view.workId,
    chapterOutlineArtifactId: view.chapterOutlineArtifactId,
    chapterOutlineRevisionNo: view.chapterOutlineRevisionNo,
    boundAt: view.boundAt.toISOString(),
  };
}

/**
 * GET /api/novel-runs/:runId/binding —— 读取当前作者的绑定状态（C1-B-D-D-D-A）。
 *
 * - 只读：不写 audit / 日志 / Story Bible / Entity / WorkSetting；
 * - 不要求 Origin 拦截，也不接受 query / body 参数；
 * - run 不存在、无 binding、跨作者与畸形 runId 统一 404
 *   `NOVEL_RUN_WORK_BINDING_NOT_FOUND`，避免探测；
 * - 只回显 6 字段，不返回 authorId / deduplicated / prompt / provider /
 *   model / 租约 / 正文。
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ runId: string }> },
): Promise<Response> {
  try {
    const author = await requireAuthorSession(request);
    const { runId } = await context.params;
    // 服务层把畸形 runId 归一为 `NOVEL_RUN_NOT_FOUND`；本接口统一用绑定 404。
    if (!UUID_PATTERN.test(runId)) {
      throw new AuthError('NOVEL_RUN_WORK_BINDING_NOT_FOUND');
    }
    const view = await readWorkBindingByRun(db(), { authorId: author.id, runId });
    return authJson(toResponse(view), 200);
  } catch (error) {
    return authErrorResponse(error);
  }
}
