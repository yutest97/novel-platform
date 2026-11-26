import { assertTrustedOrigin } from '@novel/auth';
import {
  createModelProvider,
  createNovelContinuityRevisionCandidate,
  createNovelMockProvider,
  isModelProviderError,
  readLatestNovelContinuityRevisionCandidate,
  readProviderConfig,
  type ModelProvider,
} from '@novel/workflow';
import { normalizeUuid } from '@novel/works';

import { authErrorResponse, authJson, readJsonObject } from '@/auth-http';
import { authConfig, db } from '@/auth-runtime';
import { rejectUnknownFields } from '@/settings-http';
import { requireAuthorSession } from '@/work-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** 创建入口的请求体白名单：只有 `runId`。 */
const CONTINUITY_REVISION_CANDIDATE_FIELDS = ['runId'] as const;

/**
 * 解析服务端 Provider。
 *
 * - provider / model 只来自服务端配置，请求体不可提交；
 * - `mock` 时使用小说侧组合 Mock，按 Agent 的 system prompt 身份分派到
 *   `novel.continuity.revision` 的确定性输出（通用 MockProvider 的默认值无法
 *   通过修订输出 Schema）；
 * - 其它配置走真实 Provider；只读配置并构造实例，实际调用由 R-B 服务发起。
 */
function resolveRevisionProvider(): ModelProvider {
  const config = readProviderConfig();
  return config.kind === 'mock' ? createNovelMockProvider() : createModelProvider(config);
}

/**
 * GET /api/works/:workId/chapters/:chapterId/candidates/:candidateId/
 *     continuity-review/issues/:issueId/revision-candidate
 *
 * 读取该 issue 下**最新一条**修订候选（C1-D-D-D-R-C，只读）。
 *
 * - 只读：不调用 Provider、不写任何表、不处置 issue；
 * - author 只来自会话；Work / Chapter / candidate / issue 必须同链；
 * - 没有候选、跨作者、错链、畸形 UUID（404 前的归属检查）统一 404
 *   `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`，不泄露存在性；
 * - 即使 issue 后来被 handled / ignored，仍可读取既有候选；
 * - 返回 R-B 的同一 20 字段 DTO，`deduplicated` 固定为 `false`；
 * - 未登录 401、管理员 403、`Cache-Control: no-store`。
 */
export async function GET(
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
    const author = await requireAuthorSession(request);
    const { id, chapterId, candidateId, issueId } = await context.params;

    const record = await readLatestNovelContinuityRevisionCandidate(db(), {
      authorId: author.id,
      workId: id,
      chapterId,
      sourceCandidateId: candidateId,
      issueId,
    });

    return authJson(record, 200);
  } catch (error) {
    return authErrorResponse(error);
  }
}

/**
 * POST /api/works/:workId/chapters/:chapterId/candidates/:candidateId/
 *      continuity-review/issues/:issueId/revision-candidate
 *
 * 作者**显式**把当前问题的修订 preview 持久化为修订候选（C1-D-D-D-R-C）。
 *
 * - 校验顺序：可信 Origin → 作者会话 → 四个路径 id UUID → 小请求体 →
 *   exact keys → `runId` → 服务端 Provider 配置 → 既有 R-B 核心；
 * - 请求体只允许 `{ runId }`；`authorId` / `provider` / `model` / `prompt` /
 *   `requestId` / 正文不可提交；
 * - provider / model 只来自服务端配置；模型调用只走 R-B
 *   `createNovelContinuityRevisionCandidate`，route 不重写 Provider / source
 *   digest / 幂等逻辑；
 * - 首次创建 201 `deduplicated=false`；同 issue + 同来源快照幂等 200
 *   `deduplicated=true`（不新增行、不刷新时间）；
 * - issue 已处置 → 409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN`；
 * - 生成期间来源变化 → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`，零写入；
 * - issue / run / candidate / Work / Chapter 不匹配、跨作者、旧 run → 404
 *   `CONTINUITY_ISSUE_NOT_FOUND`，不泄露存在性；
 * - 未知字段、数组 / null、畸形 UUID → 400 `VALIDATION_FAILED`；
 * - 响应恰为 R-B DTO 的 20 个字段，`Cache-Control: no-store`；
 * - Provider 配置不可用时返回稳定 502 `MODEL_NOT_CONFIGURED`，不写任何行。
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
    rejectUnknownFields(body, CONTINUITY_REVISION_CANDIDATE_FIELDS);
    const runId = normalizeUuid(body['runId'], '审阅运行 id');

    let provider: ModelProvider;
    try {
      provider = resolveRevisionProvider();
    } catch (error) {
      if (isModelProviderError(error)) {
        // 稳定配置错误：不回显 Key / Base URL / 环境变量名，不写任何行。
        return authJson(
          { error: { code: 'MODEL_NOT_CONFIGURED', message: '模型服务未配置' } },
          502,
        );
      }
      throw error;
    }

    const record = await createNovelContinuityRevisionCandidate(db(), {
      authorId: author.id,
      workId,
      chapterId: normalizedChapterId,
      sourceCandidateId: normalizedCandidateId,
      runId,
      issueId: normalizedIssueId,
      provider,
    });

    return authJson(record, record.deduplicated ? 200 : 201);
  } catch (error) {
    return authErrorResponse(error);
  }
}
