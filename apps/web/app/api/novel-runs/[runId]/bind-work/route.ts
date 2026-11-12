import { AuthError, assertTrustedOrigin } from '@novel/auth';
import { initializeStoryBibleForRun } from '@novel/workflow';

import { authErrorResponse, authJson, readJsonObject } from '@/auth-http';
import { authConfig, db } from '@/auth-runtime';
import { rejectUnknownFields } from '@/settings-http';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** 请求体只允许 workId；作者身份与 runId 分别来自会话与路径。 */
const BIND_WORK_FIELDS = ['workId'] as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 路径与请求体中的 UUID 形态错误在路由层统一 400，不下降到服务层 404。 */
function requireUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new AuthError('VALIDATION_FAILED', `${field} 必须是 UUID`);
  }
  return value;
}

/**
 * POST /api/novel-runs/:runId/bind-work —— 一次性绑定 Work 并初始化 Story Bible v1
 *（C1-B-D-D-B）。
 *
 * - 顺序：可信 Origin → 作者会话 → runId 形态 → 请求体 JSON → 顶层白名单 →
 *   workId 形态 → `initializeStoryBibleForRun`；
 * - 首次 binding + 首次 version 201（含 200 的幂等语义见下）；
 * - binding 已存在或投影同 digest 200；dedup 信息在 body 显式返回，不藏在 header；
 * - run / Work 不存在或跨作者统一 404；未完成 / 依赖缺失 / 改绑 / Work 复用 /
 *   投影依赖非法统一 409；
 * - 只回显编排服务 6 字段 DTO，不返回 prompt / provider / model / 租约 /
 *   stateSummary / artifact 内容 / 正文。
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ runId: string }> },
): Promise<Response> {
  try {
    assertTrustedOrigin(request, authConfig());
    const author = await requireAuthorSession(request);
    const { runId } = await context.params;
    requireUuid(runId, 'runId');

    const body = await readJsonObject(request);
    rejectUnknownFields(body, BIND_WORK_FIELDS);
    const workId = requireUuid(body['workId'], 'workId');

    const result = await initializeStoryBibleForRun(db(), {
      authorId: author.id,
      runId,
      workId,
    });

    // binding 或投影任一命中既有结果都说明本次不是全新建档。
    const status = result.bindingDeduplicated || result.versionDeduplicated ? 200 : 201;
    return authJson(result, status);
  } catch (error) {
    return authErrorResponse(error);
  }
}
