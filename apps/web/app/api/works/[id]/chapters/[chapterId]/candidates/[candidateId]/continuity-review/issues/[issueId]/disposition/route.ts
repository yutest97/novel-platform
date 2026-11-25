import { assertTrustedOrigin, AuthError } from '@novel/auth';
import {
  decideNovelContinuityIssueDisposition,
  type NovelContinuityIssueDispositionDecision,
} from '@novel/workflow';
import { normalizeUuid } from '@novel/works';

import { authErrorResponse, authJson, readJsonObject } from '@/auth-http';
import { authConfig, db } from '@/auth-runtime';
import { rejectUnknownFields } from '@/settings-http';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** 请求体白名单：只有 `runId` 与 `decision`。 */
const CONTINUITY_ISSUE_DISPOSITION_FIELDS = ['runId', 'decision'] as const;

const CONTINUITY_ISSUE_DECISIONS: readonly string[] = ['handled', 'ignored'];

/**
 * POST /api/works/:workId/chapters/:chapterId/candidates/:candidateId/
 *      continuity-review/issues/:issueId/disposition
 *
 * 作者对一条 Continuity 问题做出**首次且不可变**的处置（C1-D-D-D-Q-B）。
 *
 * - 校验顺序：可信 Origin → 作者会话 → 路径 id UUID → 小请求体 → 顶层
 *   exact keys → `runId` / `decision` → 既有 Q-A 处置服务；
 * - author 只来自会话，请求体不可提交 `authorId` / 正文 / 原因 / provider /
 *   model / requestId；
 * - 首次创建 201 `deduplicated=false`；同 issue + 同 decision 幂等 200
 *   `deduplicated=true`（不刷新时间、不增行）；不同 decision 409
 *   `CONTINUITY_ISSUE_DISPOSITION_CONFLICT`；
 * - issue / run / candidate / Work / Chapter 不匹配、跨作者、旧 run 统一 404
 *   `CONTINUITY_ISSUE_NOT_FOUND`，不泄露存在性；
 * - 未知字段、数组 / null、非法 decision、畸形 UUID → 400 `VALIDATION_FAILED`；
 * - 响应只有 Q-A 的 5 个字段，`Cache-Control: no-store`；
 * - 不调用 Provider、不创建任务、不修改 run / issue / 正文 / 设定；失败零写入。
 */
export async function POST(
  request: Request,
  context: {
    params: Promise<{
      id: string;
      chapterId: string;
      candidateId: string;
      issueId: string;
    }>;
  },
): Promise<Response> {
  try {
    assertTrustedOrigin(request, authConfig());
    const author = await requireAuthorSession(request);
    const { id, chapterId, candidateId, issueId } = await context.params;

    const workId = normalizeUuid(id, '作品 id');
    const normalizedChapterId = normalizeUuid(chapterId, '章节 id');
    const normalizedCandidateId = normalizeUuid(candidateId, '候选 id');
    const normalizedIssueId = normalizeUuid(issueId, '问题 id');

    const body = await readJsonObject(request);
    rejectUnknownFields(body, CONTINUITY_ISSUE_DISPOSITION_FIELDS);
    const runId = normalizeUuid(body['runId'], '审阅运行 id');

    const decision = body['decision'];
    if (typeof decision !== 'string' || !CONTINUITY_ISSUE_DECISIONS.includes(decision)) {
      throw new AuthError('VALIDATION_FAILED', 'decision 必须是 handled 或 ignored');
    }

    const record = await decideNovelContinuityIssueDisposition(db(), {
      authorId: author.id,
      workId,
      chapterId: normalizedChapterId,
      candidateId: normalizedCandidateId,
      issueId: normalizedIssueId,
      runId,
      decision: decision as NovelContinuityIssueDispositionDecision,
    });

    return authJson(
      {
        issueId: record.issueId,
        runId: record.runId,
        decision: record.decision,
        decidedAt: record.decidedAt,
        deduplicated: record.deduplicated,
      },
      record.deduplicated ? 200 : 201,
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
