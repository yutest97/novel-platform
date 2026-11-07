import { assertTrustedOrigin } from '@novel/auth';
import { decideArtifact } from '@novel/workflow';

import { authErrorResponse, authJson, readJsonObject } from '@/auth-http';
import { authConfig, db } from '@/auth-runtime';
import { rejectUnknownFields } from '@/settings-http';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** 作者决策只接受这三个字段，任何额外字段一律拒绝。 */
const NOVEL_DECISION_FIELDS = ['expectedVersion', 'revisionNo', 'decision'] as const;

/**
 * POST /api/novel-runs/:runId/artifacts/:artifactId/decision —— 作者确认 / 拒绝。
 *
 * - 候选类型由服务端按数据库里的 artifact_type 识别，请求体不接受 artifactType；
 * - 只允许 run `waiting_approval`、候选 `pending_approval` 且当前 revision；
 * - 同一决定重复提交幂等 200，不同决定 409 `NOVEL_ARTIFACT_ALREADY_DECIDED`；
 * - run version / revision 过期 409 `NOVEL_ARTIFACT_VERSION_CONFLICT`；
 * - 作者隔离与不存在统一 404 `NOVEL_ARTIFACT_NOT_FOUND`；
 * - 管理员 403、未登录 401、写接口校验 Origin；
 * - decision、artifact 状态与 run 回到 queued 在同一事务提交。
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ runId: string; artifactId: string }> },
): Promise<Response> {
  try {
    assertTrustedOrigin(request, authConfig());
    const author = await requireAuthorSession(request);
    const { runId, artifactId } = await context.params;

    const body = await readJsonObject(request);
    rejectUnknownFields(body, NOVEL_DECISION_FIELDS);

    const result = await decideArtifact(db(), {
      authorId: author.id,
      runId,
      artifactId,
      expectedRunVersion: body['expectedVersion'],
      revisionNo: body['revisionNo'],
      decision: body['decision'],
    });

    return authJson(result, result.deduplicated ? 200 : 201);
  } catch (error) {
    return authErrorResponse(error);
  }
}
