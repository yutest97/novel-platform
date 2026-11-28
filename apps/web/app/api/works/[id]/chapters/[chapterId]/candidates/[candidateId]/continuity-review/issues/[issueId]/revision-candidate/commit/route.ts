import { assertTrustedOrigin } from '@novel/auth';
import { commitNovelContinuityRevisionAsChapterVersion } from '@novel/workflow';
import { normalizeUuid } from '@novel/works';

import { authErrorResponse, authJson, readJsonObject } from '@/auth-http';
import { authConfig, db } from '@/auth-runtime';
import { rejectUnknownFields } from '@/settings-http';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** 提交入口的请求体白名单：只有 `runId` 与 `revisionCandidateId`。 */
const CONTINUITY_REVISION_COMMIT_FIELDS = ['runId', 'revisionCandidateId'] as const;

/**
 * POST /api/works/:workId/chapters/:chapterId/candidates/:candidateId/
 *      continuity-review/issues/:issueId/revision-candidate/commit
 *
 * 作者**显式**把一条已保存的 Continuity 修订候选提交为新的正式章节版本
 * （C1-D-D-D-R-E-B）。
 *
 * - 校验顺序：可信 Origin → 作者会话 → 四个路径 id UUID → 小请求体 →
 *   exact keys → `runId` / `revisionCandidateId` → 既有 R-E-A 提交服务；
 * - 请求体恰好 `{ runId, revisionCandidateId }`；author 只来自会话，
 *   provider / model / prompt / content / authorId / requestId 不可提交；
 * - route 不写任何版本逻辑：锁、原子归属、版本号、来源迁移、章节状态与审计
 *   全部由 `commitNovelContinuityRevisionAsChapterVersion` 在同一个作品锁事务
 *   内完成；
 * - 路径 candidateId / 路径 issueId 与 body runId 作为**期望归属**传入服务，
 *   在锁定修订候选的同一查询里精确匹配；修订候选 / run / issue / source
 *   candidate 任一错链统一 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`；
 * - 首次提交 201 `deduplicated=false`；同修订候选重放 200
 *   `deduplicated=true`（不新增版本、不重复写审计）；
 * - 来源候选已被其它操作采纳 → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`；
 *   章节 finalized / abandoned → 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`；
 *   版本 / 来源唯一冲突 → 409 `CHAPTER_VERSION_CONFLICT`；死锁 / 序列化失败 →
 *   409 `CONCURRENT_MODIFICATION`；
 * - 不重新检查 issue disposition（已按 R-B 未处置快照生成的候选仍可提交）；
 * - 响应恰为 `{ version: { versionId, versionNo, wordCount, chapterStatus,
 *   sourceCandidateId, revisionCandidateId, deduplicated } }`，
 *   `Cache-Control: no-store`，不含正文 / prompt / provider / model。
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
    rejectUnknownFields(body, CONTINUITY_REVISION_COMMIT_FIELDS);
    const runId = normalizeUuid(body['runId'], '审阅运行 id');
    const revisionCandidateId = normalizeUuid(body['revisionCandidateId'], '修订候选 id');

    const result = await commitNovelContinuityRevisionAsChapterVersion({
      db: db(),
      authorId: author.id,
      workId,
      chapterId: normalizedChapterId,
      revisionCandidateId,
      expectedSourceCandidateId: normalizedCandidateId,
      expectedRunId: runId,
      expectedIssueId: normalizedIssueId,
    });

    return authJson(
      {
        version: {
          versionId: result.versionId,
          versionNo: result.versionNo,
          wordCount: result.wordCount,
          chapterStatus: result.chapterStatus,
          sourceCandidateId: result.sourceCandidateId,
          revisionCandidateId: result.revisionCandidateId,
          deduplicated: result.deduplicated,
        },
      },
      result.deduplicated ? 200 : 201,
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
