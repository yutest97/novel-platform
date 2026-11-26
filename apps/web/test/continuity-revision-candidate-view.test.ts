/**
 * Continuity 修订候选纯逻辑（C1-D-D-D-R-D）。
 *
 * 只测纯 helper（无数据库 / 浏览器 / React）：
 * - 候选读取状态只把明确的 404 码当成 missing；
 * - 生成入口的五个门禁条件；
 * - 按钮文案 / 禁用 / aria-busy；
 * - 稳定错误码 → 固定文案与是否重读；
 * - DTO → 作者展示字段（不泄露 provider / model / digest）。
 */

import { describe, expect, it } from 'vitest';

import type { ContinuityRevisionCandidate } from '../src/lib/api.js';
import {
  CONTINUITY_REVISION_CANDIDATE_NOT_FOUND_CODE,
  CONTINUITY_REVISION_FORBIDDEN_TEXT,
  CONTINUITY_REVISION_GENERATE_LABEL,
  CONTINUITY_REVISION_GENERATE_PENDING_LABEL,
  CONTINUITY_REVISION_ISSUE_NOT_OPEN_TEXT,
  CONTINUITY_REVISION_LOCAL_FAILURE_TEXT,
  CONTINUITY_REVISION_MODEL_NOT_CONFIGURED_TEXT,
  CONTINUITY_REVISION_NOT_FOUND_TEXT,
  CONTINUITY_REVISION_READ_ERROR_TEXT,
  CONTINUITY_REVISION_SOURCE_CHANGED_TEXT,
  CONTINUITY_REVISION_SOURCE_LOCKED_TEXT,
  CONTINUITY_REVISION_SOURCE_PARTIAL_TEXT,
  canGenerateContinuityRevision,
  continuityRevisionCandidateControl,
  continuityRevisionCandidateFailure,
  continuityRevisionCandidateView,
  continuityRevisionReadStateForError,
  type ContinuityRevisionGateInput,
} from '../src/lib/continuity-revision-candidate-view.js';

const CANDIDATE_ID = '11111111-1111-4111-8111-111111111111';
const DIGEST = 'a'.repeat(64);

function gate(overrides: Partial<ContinuityRevisionGateInput> = {}): ContinuityRevisionGateInput {
  return {
    panelState: 'ready',
    runStatus: 'succeeded',
    runPassed: false,
    issueDisposition: null,
    readState: 'missing',
    ...overrides,
  };
}

function candidate(
  overrides: Partial<ContinuityRevisionCandidate> = {},
): ContinuityRevisionCandidate {
  return {
    candidateId: CANDIDATE_ID,
    workId: '22222222-2222-4222-8222-222222222222',
    chapterId: '33333333-3333-4333-8333-333333333333',
    sourceCandidateId: '44444444-4444-4444-8444-444444444444',
    sourceRunId: '55555555-5555-4555-8555-555555555555',
    sourceIssueId: '66666666-6666-4666-8666-666666666666',
    sourceSnapshotDigest: DIGEST,
    contentDigest: DIGEST,
    content: '修订后的完整正文。',
    wordCount: 1388,
    addressedIssueEvidence: '他已是筑基期。',
    changeSummary: '统一境界描述。',
    storyBibleId: '77777777-7777-4777-8777-777777777777',
    storyBibleVersionNo: 1,
    sourceRevisions: [
      { artifactType: 'concept', artifactId: CANDIDATE_ID, revisionNo: 1 },
      { artifactType: 'world', artifactId: CANDIDATE_ID, revisionNo: 1 },
      { artifactType: 'characters', artifactId: CANDIDATE_ID, revisionNo: 1 },
      { artifactType: 'plot', artifactId: CANDIDATE_ID, revisionNo: 1 },
      { artifactType: 'master_outline', artifactId: CANDIDATE_ID, revisionNo: 1 },
      { artifactType: 'volume_outline', artifactId: CANDIDATE_ID, revisionNo: 1 },
      { artifactType: 'chapter_outline', artifactId: CANDIDATE_ID, revisionNo: 1 },
    ],
    status: 'candidate',
    provider: 'mock',
    model: 'mock-model',
    createdAt: '2026-11-26T03:00:00.000Z',
    deduplicated: false,
    ...overrides,
  };
}

describe('读取状态：只有明确 404 才是 missing', () => {
  it('1. 候选不存在码 → missing', () => {
    expect(continuityRevisionReadStateForError(CONTINUITY_REVISION_CANDIDATE_NOT_FOUND_CODE)).toBe(
      'missing',
    );
  });

  it('2. 5xx / 401 / 403 / 网络 / 其它 404 都是 error，不误判为尚无候选', () => {
    for (const code of [
      'INTERNAL_ERROR',
      'UNAUTHENTICATED',
      'FORBIDDEN',
      'NOT_FOUND',
      'CONFLICT',
      null,
    ]) {
      expect(continuityRevisionReadStateForError(code)).toBe('error');
    }
  });
});

describe('生成入口门禁', () => {
  it('3. ready + succeeded + passed=false + 未处置 + missing → 唯一入口', () => {
    expect(canGenerateContinuityRevision(gate())).toBe(true);
  });

  it('4. 已处置（handled / ignored）→ 永不显示生成入口', () => {
    expect(canGenerateContinuityRevision(gate({ issueDisposition: 'handled' }))).toBe(false);
    expect(canGenerateContinuityRevision(gate({ issueDisposition: 'ignored' }))).toBe(false);
  });

  it('5. 读取失败 / 读取中 / 已有候选 / 未读取 → 都不显示生成入口', () => {
    for (const readState of ['error', 'loading', 'present', 'idle'] as const) {
      expect(canGenerateContinuityRevision(gate({ readState }))).toBe(false);
    }
  });

  it('6. 面板非 ready → 不显示生成入口', () => {
    for (const panelState of ['idle', 'loading', 'not_found', 'error'] as const) {
      expect(canGenerateContinuityRevision(gate({ panelState }))).toBe(false);
    }
  });

  it('7. run 非 succeeded 或已通过 → 不显示生成入口', () => {
    expect(canGenerateContinuityRevision(gate({ runStatus: 'running' }))).toBe(false);
    expect(canGenerateContinuityRevision(gate({ runStatus: 'failed' }))).toBe(false);
    expect(canGenerateContinuityRevision(gate({ runStatus: null }))).toBe(false);
    expect(canGenerateContinuityRevision(gate({ runPassed: true }))).toBe(false);
    expect(canGenerateContinuityRevision(gate({ runPassed: null }))).toBe(false);
  });
});

describe('生成按钮状态', () => {
  it('8. 可见时默认文案、可点击；在途时固定「正在生成…」并 disabled / busy', () => {
    expect(continuityRevisionCandidateControl({ canGenerate: true, inFlight: false })).toEqual({
      visible: true,
      disabled: false,
      busy: false,
      label: CONTINUITY_REVISION_GENERATE_LABEL,
    });
    expect(continuityRevisionCandidateControl({ canGenerate: true, inFlight: true })).toEqual({
      visible: true,
      disabled: true,
      busy: true,
      label: CONTINUITY_REVISION_GENERATE_PENDING_LABEL,
    });
  });

  it('9. 门禁不成立时按钮不可见，且不会因在途而误报可用', () => {
    expect(continuityRevisionCandidateControl({ canGenerate: false, inFlight: true })).toEqual({
      visible: false,
      disabled: false,
      busy: false,
      label: CONTINUITY_REVISION_GENERATE_LABEL,
    });
  });
});

describe('生成失败映射', () => {
  it('10. 409 问题已处置 → 固定提示并重读 continuity', () => {
    const failure = continuityRevisionCandidateFailure('CONTINUITY_REVISION_ISSUE_NOT_OPEN');
    expect(failure.kind).toBe('issue-not-open');
    expect(failure.text).toBe(CONTINUITY_REVISION_ISSUE_NOT_OPEN_TEXT);
    expect(failure.reload).toBe(true);
  });

  it('11. 409 来源已变化 → 固定提示，不自动重读', () => {
    const failure = continuityRevisionCandidateFailure('CONTINUITY_REVISION_SOURCE_CHANGED');
    expect(failure.kind).toBe('source-changed');
    expect(failure.text).toBe(CONTINUITY_REVISION_SOURCE_CHANGED_TEXT);
    expect(failure.reload).toBe(false);
  });

  it('12. 404 记录已变化 → 固定提示并重读 continuity', () => {
    const failure = continuityRevisionCandidateFailure('CONTINUITY_ISSUE_NOT_FOUND');
    expect(failure.kind).toBe('not-found');
    expect(failure.text).toBe(CONTINUITY_REVISION_NOT_FOUND_TEXT);
    expect(failure.reload).toBe(true);
  });

  it('13. 502 模型未配置（含 code 被收敛为 INTERNAL_ERROR 的情况）→ 固定提示，不显示成功候选', () => {
    for (const [code, status] of [
      ['MODEL_NOT_CONFIGURED', 502],
      ['INTERNAL_ERROR', 502],
    ] as const) {
      const failure = continuityRevisionCandidateFailure(code, status);
      expect(failure.kind).toBe('model');
      expect(failure.text).toBe(CONTINUITY_REVISION_MODEL_NOT_CONFIGURED_TEXT);
      expect(failure.reload).toBe(false);
    }
  });

  it('14. 5xx / 网络 / 畸形响应 → 局部可重试；401 会话；403 权限', () => {
    for (const code of ['INTERNAL_ERROR', 'BAD_GATEWAY', null]) {
      const failure = continuityRevisionCandidateFailure(code);
      expect(failure.kind).toBe('local');
      expect(failure.text).toBe(CONTINUITY_REVISION_LOCAL_FAILURE_TEXT);
      expect(failure.reload).toBe(false);
    }
    expect(continuityRevisionCandidateFailure('UNAUTHENTICATED')).toEqual({
      kind: 'session',
      text: '',
      reload: false,
    });
    expect(continuityRevisionCandidateFailure('FORBIDDEN')).toEqual({
      kind: 'forbidden',
      text: CONTINUITY_REVISION_FORBIDDEN_TEXT,
      reload: false,
    });
  });
});

describe('候选展示模型', () => {
  it('15. 只展示摘要 / 证据 / 正文 / 字数 / 时间 / 七类来源锁定', () => {
    const view = continuityRevisionCandidateView(candidate());
    expect(view.changeSummary).toBe('统一境界描述。');
    expect(view.addressedIssueEvidence).toBe('他已是筑基期。');
    expect(view.content).toBe('修订后的完整正文。');
    expect(view.wordCountLabel).toBe('1388 字');
    expect(view.createdAt).toBe('2026-11-26T03:00:00.000Z');
    expect(view.sourceLockedLabel).toBe(CONTINUITY_REVISION_SOURCE_LOCKED_TEXT);
  });

  it('16. 来源不足七类时使用保守摘要；展示模型不泄露 provider / model / digest / id', () => {
    const view = continuityRevisionCandidateView(
      candidate({ sourceRevisions: candidate().sourceRevisions.slice(0, 6) }),
    );
    expect(view.sourceLockedLabel).toBe(CONTINUITY_REVISION_SOURCE_PARTIAL_TEXT);
    expect(Object.keys(view).sort()).toEqual([
      'addressedIssueEvidence',
      'changeSummary',
      'content',
      'createdAt',
      'sourceLockedLabel',
      'wordCountLabel',
    ]);
    const serialized = JSON.stringify(view);
    expect(serialized).not.toMatch(/mock-model|provider|digest|prompt|token|api[_ ]?key/i);
  });

  it('17. 固定文案不含响应正文 / 敏感标记', () => {
    const texts = [
      CONTINUITY_REVISION_READ_ERROR_TEXT,
      CONTINUITY_REVISION_ISSUE_NOT_OPEN_TEXT,
      CONTINUITY_REVISION_SOURCE_CHANGED_TEXT,
      CONTINUITY_REVISION_NOT_FOUND_TEXT,
      CONTINUITY_REVISION_MODEL_NOT_CONFIGURED_TEXT,
      CONTINUITY_REVISION_LOCAL_FAILURE_TEXT,
      CONTINUITY_REVISION_FORBIDDEN_TEXT,
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/server-body-secret|prompt|token|provider|model|api[_ ]?key/i);
    }
  });
});
