/**
 * Continuity 修订候选提交 UI（C1-D-D-D-R-E-C）。
 *
 * 纯 helper + 页面静态断言，无数据库 / 无浏览器：
 * - 提交入口门禁只认 present + 来源 candidate + 开放章节 + run / id 身份一致；
 * - issue disposition 不是门禁；
 * - 确认文案包含四条固定说明；取消不发请求由页面接线保证；
 * - 201 / 200 dedup 成功文案一致可用；
 * - 404 / 来源变化 / 章节状态 / 版本冲突 / 并发 / 403 / 502 / 5xx / 网络固定映射；
 * - 页面复用 R-E-B client 六项身份、独立 epoch / abort、真实刷新与 no-auto 边界。
 */

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  CONTINUITY_REVISION_COMMIT_CHAPTER_STATE_TEXT,
  CONTINUITY_REVISION_COMMIT_CONFLICT_TEXT,
  CONTINUITY_REVISION_COMMIT_CONFIRM_LABEL,
  CONTINUITY_REVISION_COMMIT_DIALOG_TITLE,
  CONTINUITY_REVISION_COMMIT_FORBIDDEN_TEXT,
  CONTINUITY_REVISION_COMMIT_LABEL,
  CONTINUITY_REVISION_COMMIT_LOCAL_FAILURE_TEXT,
  CONTINUITY_REVISION_COMMIT_MESSAGE,
  CONTINUITY_REVISION_COMMIT_NOTE,
  CONTINUITY_REVISION_COMMIT_NOT_FOUND_TEXT,
  CONTINUITY_REVISION_COMMIT_PENDING_LABEL,
  CONTINUITY_REVISION_COMMIT_SOURCE_CHANGED_TEXT,
  canCommitContinuityRevision,
  continuityRevisionCommitControl,
  continuityRevisionCommitFailure,
  continuityRevisionCommitSuccessText,
  type ContinuityRevisionCommitGateInput,
} from '../src/lib/continuity-revision-candidate-view.js';

const RUN_ID = '44444444-4444-4444-8444-444444444444';
const CANDIDATE_ID = '33333333-3333-4333-8333-333333333333';
const REVISION_CANDIDATE_ID = '66666666-6666-4666-8666-666666666666';

const PAGE_SOURCE = readFileSync(
  new URL('../app/works/[id]/chapters/[chapterId]/page.tsx', import.meta.url),
  'utf8',
);

function gate(
  overrides: Partial<ContinuityRevisionCommitGateInput> = {},
): ContinuityRevisionCommitGateInput {
  return {
    revisionState: 'present',
    revisionCandidateId: REVISION_CANDIDATE_ID,
    revisionRunId: RUN_ID,
    currentRunId: RUN_ID,
    revisionSourceCandidateId: CANDIDATE_ID,
    currentSourceCandidateId: CANDIDATE_ID,
    sourceCandidateStatus: 'candidate',
    chapterStatus: 'in_review',
    committed: false,
    ...overrides,
  };
}

/** 提交路径的源码片段：从确认函数到处置函数之前。 */
function commitBlock(): string {
  const start = PAGE_SOURCE.indexOf('async function confirmRevisionCommit');
  const end = PAGE_SOURCE.indexOf('async function submitContinuityIssueDisposition');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return PAGE_SOURCE.slice(start, end);
}

describe('提交入口门禁', () => {
  it('1. present + 来源 candidate + 开放章节 + run / id 一致 → 显示提交入口', () => {
    expect(canCommitContinuityRevision(gate())).toBe(true);
    for (const chapterStatus of ['planned', 'outlined', 'drafting', 'in_review']) {
      expect(canCommitContinuityRevision(gate({ chapterStatus }))).toBe(true);
    }
  });

  it('2. source candidate 已 adopted / 其它状态 → 不显示入口', () => {
    expect(canCommitContinuityRevision(gate({ sourceCandidateStatus: 'adopted' }))).toBe(false);
    expect(canCommitContinuityRevision(gate({ sourceCandidateStatus: 'deleted' }))).toBe(false);
    expect(canCommitContinuityRevision(gate({ sourceCandidateStatus: null }))).toBe(false);
  });

  it('3. finalized / abandoned / 未加载章节 → 不显示入口', () => {
    expect(canCommitContinuityRevision(gate({ chapterStatus: 'finalized' }))).toBe(false);
    expect(canCommitContinuityRevision(gate({ chapterStatus: 'abandoned' }))).toBe(false);
    expect(canCommitContinuityRevision(gate({ chapterStatus: null }))).toBe(false);
  });

  it('4. issue 已 handled / ignored 不是门禁（额外字段被忽略，仍允许提交）', () => {
    for (const decision of ['handled', 'ignored']) {
      const withDisposition = {
        ...gate(),
        issueDisposition: decision,
      } as unknown as ContinuityRevisionCommitGateInput;
      expect(canCommitContinuityRevision(withDisposition)).toBe(true);
    }
  });

  it('5. 候选非 present / 缺少修订候选 id / run 或来源不一致 → 不显示入口', () => {
    for (const revisionState of ['idle', 'loading', 'missing', 'error'] as const) {
      expect(canCommitContinuityRevision(gate({ revisionState }))).toBe(false);
    }
    expect(canCommitContinuityRevision(gate({ revisionCandidateId: null }))).toBe(false);
    expect(canCommitContinuityRevision(gate({ revisionRunId: 'other-run' }))).toBe(false);
    expect(canCommitContinuityRevision(gate({ currentRunId: null }))).toBe(false);
    expect(canCommitContinuityRevision(gate({ revisionSourceCandidateId: 'other' }))).toBe(false);
    expect(canCommitContinuityRevision(gate({ currentSourceCandidateId: null }))).toBe(false);
  });

  it('6. 本页已成功提交过 → 入口永久隐藏（即使来源刷新失败）', () => {
    expect(canCommitContinuityRevision(gate({ committed: true }))).toBe(false);
  });
});

describe('提交按钮状态', () => {
  it('7. 可见时可点击；在途只锁当前 issue（disabled + aria-busy + 固定文案）', () => {
    expect(continuityRevisionCommitControl({ canCommit: true, inFlight: false })).toEqual({
      visible: true,
      disabled: false,
      busy: false,
      label: CONTINUITY_REVISION_COMMIT_LABEL,
    });
    expect(continuityRevisionCommitControl({ canCommit: true, inFlight: true })).toEqual({
      visible: true,
      disabled: true,
      busy: true,
      label: CONTINUITY_REVISION_COMMIT_PENDING_LABEL,
    });
  });

  it('8. 门禁不成立时不可见，也不会因在途误报可用', () => {
    expect(continuityRevisionCommitControl({ canCommit: false, inFlight: true })).toEqual({
      visible: false,
      disabled: false,
      busy: false,
      label: CONTINUITY_REVISION_COMMIT_LABEL,
    });
  });
});

describe('确认与成功文案', () => {
  it('9. 确认弹窗固定说明 append-only 版本、来源候选已采纳、不处置问题、不写设定', () => {
    expect(CONTINUITY_REVISION_COMMIT_DIALOG_TITLE).toBe('提交为正式版本');
    expect(CONTINUITY_REVISION_COMMIT_CONFIRM_LABEL).toBe('确认提交');
    expect(CONTINUITY_REVISION_COMMIT_MESSAGE).toContain('仅追加的正式章节版本');
    expect(CONTINUITY_REVISION_COMMIT_MESSAGE).toContain('原章节候选会进入已采纳');
    expect(CONTINUITY_REVISION_COMMIT_MESSAGE).toContain('不会自动处理 Continuity 问题');
    expect(CONTINUITY_REVISION_COMMIT_MESSAGE).toContain(
      '不会修改 Story Bible、Entity 或 WorkSetting',
    );
    expect(CONTINUITY_REVISION_COMMIT_NOTE).toContain('问题仍需作者单独处理');
  });

  it('10. 201 新建 / 200 dedup 成功文案都稳定且不泄露内部字段', () => {
    const created = continuityRevisionCommitSuccessText(4, false);
    const dedup = continuityRevisionCommitSuccessText(4, true);
    expect(created).toContain('已提交为正式版本 4');
    expect(dedup).toContain('正式版本 4 已存在');
    expect(created).toContain('问题仍需作者单独处理');
    expect(dedup).toContain('问题仍需作者单独处理');
    for (const text of [created, dedup]) {
      expect(text).not.toMatch(/prompt|token|provider|model|digest|api[_ ]?key/i);
    }
  });
});

describe('提交失败映射', () => {
  it('11. 404 记录变化 → 固定提示并重读当前修订候选 / 版本', () => {
    for (const code of ['CONTINUITY_REVISION_CANDIDATE_NOT_FOUND', 'NOT_FOUND']) {
      const failure = continuityRevisionCommitFailure(code);
      expect(failure.kind).toBe('not-found');
      expect(failure.text).toBe(CONTINUITY_REVISION_COMMIT_NOT_FOUND_TEXT);
      expect(failure.reload).toBe('revision');
    }
  });

  it('12. 409 来源变化 → 固定提示并重读；章节定稿 / 废弃 → 固定提示并重读章节', () => {
    const source = continuityRevisionCommitFailure('CONTINUITY_REVISION_SOURCE_CHANGED');
    expect(source.kind).toBe('source-changed');
    expect(source.text).toBe(CONTINUITY_REVISION_COMMIT_SOURCE_CHANGED_TEXT);
    expect(source.reload).toBe('revision');

    const state = continuityRevisionCommitFailure('CHAPTER_STATE_INVALID_FOR_ADOPTION');
    expect(state.kind).toBe('chapter-state');
    expect(state.text).toBe(CONTINUITY_REVISION_COMMIT_CHAPTER_STATE_TEXT);
    expect(state.reload).toBe('chapter');
  });

  it('13. 409 版本冲突 / 并发冲突 → 固定提示并重读正式版本', () => {
    for (const code of ['CHAPTER_VERSION_CONFLICT', 'CONCURRENT_MODIFICATION']) {
      const failure = continuityRevisionCommitFailure(code);
      expect(failure.kind).toBe('conflict');
      expect(failure.text).toBe(CONTINUITY_REVISION_COMMIT_CONFLICT_TEXT);
      expect(failure.reload).toBe('versions');
    }
  });

  it('14. 403 / 502 / 5xx / 网络 → 局部提示、不重读、保留可重试；401 交给会话', () => {
    expect(continuityRevisionCommitFailure('FORBIDDEN')).toEqual({
      kind: 'forbidden',
      text: CONTINUITY_REVISION_COMMIT_FORBIDDEN_TEXT,
      reload: 'none',
    });
    for (const code of ['MODEL_NOT_CONFIGURED', 'INTERNAL_ERROR', 'BAD_GATEWAY', null]) {
      const failure = continuityRevisionCommitFailure(code);
      expect(failure.kind).toBe('local');
      expect(failure.text).toBe(CONTINUITY_REVISION_COMMIT_LOCAL_FAILURE_TEXT);
      expect(failure.reload).toBe('none');
    }
    for (const code of ['UNAUTHENTICATED', 'ACCOUNT_DISABLED', 'PASSWORD_CHANGE_REQUIRED']) {
      expect(continuityRevisionCommitFailure(code)).toEqual({
        kind: 'session',
        text: '',
        reload: 'none',
      });
    }
  });

  it('15. 所有失败文案都不回显响应正文 / 敏感标记', () => {
    const texts = [
      CONTINUITY_REVISION_COMMIT_NOT_FOUND_TEXT,
      CONTINUITY_REVISION_COMMIT_SOURCE_CHANGED_TEXT,
      CONTINUITY_REVISION_COMMIT_CHAPTER_STATE_TEXT,
      CONTINUITY_REVISION_COMMIT_CONFLICT_TEXT,
      CONTINUITY_REVISION_COMMIT_FORBIDDEN_TEXT,
      CONTINUITY_REVISION_COMMIT_LOCAL_FAILURE_TEXT,
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/server-body-secret|prompt|token|provider|model|api[_ ]?key/i);
    }
  });
});

describe('页面接线静态约束', () => {
  it('16. 只调 R-E-B client，六项身份全部来自当前 run / issue / 候选', () => {
    const block = commitBlock();
    expect(block).toContain('commitContinuityRevisionCandidate({');
    expect(block).toContain('workId,');
    expect(block).toContain('chapterId,');
    expect(block).toContain('candidateId,');
    expect(block).toContain('issueId,');
    expect(block).toContain('runId: run.id,');
    expect(block).toContain('revisionCandidateId: revisionCandidate.candidateId,');
    expect(block).toContain('signal: controller.signal,');
  });

  it('17. 独立 epoch / abort / in-flight，且切换、重读、卸载都会作废在途提交', () => {
    expect(PAGE_SOURCE).toContain('revisionCommitEpochRef');
    expect(PAGE_SOURCE).toContain('revisionCommitAbortRef');
    expect(PAGE_SOURCE).toContain('revisionCommitInFlightRef');
    expect(PAGE_SOURCE).toMatch(/function cancelRevisionCommits\(\): void/);
    expect(PAGE_SOURCE).toMatch(
      /function cancelRevisionCandidates\(\): void[\s\S]{0,600}cancelRevisionCommits\(\)/,
    );
    expect(PAGE_SOURCE).toMatch(
      /revisionCommitEpochRef\.current \+= 1;[\s\S]{0,300}revisionCommitAbortRef/,
    );
    expect(commitBlock()).toContain('revisionCommitInFlightRef.current.has(issueId)');
  });

  it('18. 成功用服务端结果并真实重读来源候选 / 正式版本 / 章节状态', () => {
    const block = commitBlock();
    expect(block).toContain('cancelRevisionCommits();');
    expect(block).toContain('continuityRevisionCommitSuccessText(');
    expect(block).toContain(
      'await refreshAfterRevisionCommit(candidateId, { selectLatest: true });',
    );
    const refreshStart = PAGE_SOURCE.indexOf('async function refreshAfterRevisionCommit');
    const refreshEnd = PAGE_SOURCE.indexOf('async function confirmRevisionCommit');
    const refresh = PAGE_SOURCE.slice(refreshStart, refreshEnd);
    expect(refresh).toContain('refreshDetailAndVersions(');
    expect(refresh).toContain('refreshSourceCandidateQuietly(candidateId)');
    expect(
      PAGE_SOURCE.slice(
        PAGE_SOURCE.indexOf('async function refreshSourceCandidateQuietly'),
        refreshStart,
      ),
    ).toContain('fetchChapterCandidate(workId, chapterId, candidateId)');
  });

  it('19. 提交流程不处置 issue、不采纳候选、不写回实体；无 HTML 注入 / 存储 / 日志', () => {
    const block = commitBlock();
    for (const forbidden of [
      'saveContinuityIssueDisposition',
      'adoptChapterCandidate',
      'decideChapterFactFromApi',
      'extractChapterFactsFromApi',
      'finalizeChapter',
      'saveHumanChapterVersion',
      'dangerouslySetInnerHTML',
      'localStorage',
      'sessionStorage',
      'console.log',
    ]) {
      expect(block).not.toContain(forbidden);
    }
    expect(PAGE_SOURCE).not.toContain('dangerouslySetInnerHTML=');
  });

  it('20. 取消确认不发请求：只有确认弹窗 onConfirm 调用提交函数', () => {
    expect(PAGE_SOURCE).toContain('message={CONTINUITY_REVISION_COMMIT_MESSAGE}');
    expect(PAGE_SOURCE).toContain('onConfirm={() => void confirmRevisionCommit()}');
    const commitCallSites = PAGE_SOURCE.split('confirmRevisionCommit()').length - 1;
    // 一处函数声明 + 一处确认弹窗接线；入口按钮只打开弹窗，不发请求。
    expect(commitCallSites).toBeGreaterThanOrEqual(2);
    expect(PAGE_SOURCE).toMatch(
      /onClick=\{\(\) => \{\s*setRevisionCommitTarget\(issue\.id\);\s*\}\}/,
    );
  });
});
