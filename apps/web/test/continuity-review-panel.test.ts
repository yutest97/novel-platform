/**
 * Continuity review 只读展示卡纯逻辑（C1-D-D-D-K）。
 *
 * 只测纯 helper（无数据库 / 浏览器 / React）：
 * - 状态、severity、category 的中文标签；
 * - idle / loading / not_found / error / ready 的文案与色调；
 * - task / run / issues 视图模型与服务端顺序；
 * - 空 / 多引用摘要与请求身份判定。
 */

import { describe, expect, it } from 'vitest';

import {
  CONTINUITY_ERROR_DETAIL_FALLBACK,
  CONTINUITY_MEMORY_TRUNCATED_TEXT,
  CONTINUITY_RUN_MISSING_TEXT,
  continuityCategoryLabel,
  continuityIssueReferenceSummary,
  continuityReviewPanelView,
  continuityRunStatusLabel,
  continuitySeverityLabel,
  continuitySeverityTone,
  continuityTaskStatusLabel,
  isStaleContinuityReviewRequest,
} from '../src/lib/continuity-review-panel.js';
import type {
  ContinuityReviewIssueView,
  ContinuityReviewRunView,
  ContinuityReviewView,
} from '../src/lib/continuity-review-view.js';

const CREATED_AT = '2026-11-22T01:00:00.000Z';
const STARTED_AT = '2026-11-22T01:00:01.000Z';
const FINISHED_AT = '2026-11-22T01:00:30.000Z';

function issue(overrides: Partial<ContinuityReviewIssueView> = {}): ContinuityReviewIssueView {
  return {
    severity: 'high',
    category: 'realm',
    evidence: '他已是筑基期。',
    explanation: '上一章他仍是炼气期。',
    suggestion: '统一境界描述。',
    relatedFactIds: [],
    relatedNodeKeys: [],
    relatedChapterNos: [],
    ...overrides,
  };
}

function run(overrides: Partial<ContinuityReviewRunView> = {}): ContinuityReviewRunView {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    status: 'succeeded',
    passed: true,
    issueCount: 0,
    memoryTruncated: false,
    errorCode: null,
    attemptNo: 1,
    createdAt: CREATED_AT,
    startedAt: STARTED_AT,
    finishedAt: FINISHED_AT,
    issues: [],
    ...overrides,
  };
}

function view(overrides: Partial<ContinuityReviewView> = {}): ContinuityReviewView {
  return {
    task: { status: 'queued', currentStep: null, errorCode: null },
    run: null,
    ...overrides,
  };
}

describe('中文标签', () => {
  it('task 五种状态与 run 三种状态都有稳定中文标签', () => {
    expect(continuityTaskStatusLabel('queued')).toBe('排队中');
    expect(continuityTaskStatusLabel('processing')).toBe('处理中');
    expect(continuityTaskStatusLabel('succeeded')).toBe('已完成');
    expect(continuityTaskStatusLabel('failed')).toBe('失败');
    expect(continuityTaskStatusLabel('cancelled')).toBe('已取消');

    expect(continuityRunStatusLabel('running')).toBe('进行中');
    expect(continuityRunStatusLabel('succeeded')).toBe('已完成');
    expect(continuityRunStatusLabel('failed')).toBe('失败');
  });

  it('severity 三种标签与色调', () => {
    expect(continuitySeverityLabel('low')).toBe('低');
    expect(continuitySeverityLabel('medium')).toBe('中');
    expect(continuitySeverityLabel('high')).toBe('高');
    expect(continuitySeverityTone('low')).toBe('muted');
    expect(continuitySeverityTone('medium')).toBe('warn');
    expect(continuitySeverityTone('high')).toBe('danger');
  });

  it('category 七种标签', () => {
    expect(continuityCategoryLabel('realm')).toBe('境界');
    expect(continuityCategoryLabel('power')).toBe('战力');
    expect(continuityCategoryLabel('resource')).toBe('资源');
    expect(continuityCategoryLabel('item')).toBe('物品');
    expect(continuityCategoryLabel('knowledge')).toBe('认知');
    expect(continuityCategoryLabel('timeline')).toBe('时间线');
    expect(continuityCategoryLabel('foreshadow')).toBe('伏笔');
  });

  it('未知标签回退到安全文案，不暴露内部枚举', () => {
    expect(continuityTaskStatusLabel('mystery')).toBe('状态未知');
    expect(continuityRunStatusLabel('mystery')).toBe('状态未知');
    expect(continuitySeverityLabel('mystery')).toBe('未标注严重度');
    expect(continuityCategoryLabel('mystery')).toBe('其它问题');
  });
});

describe('面板四态', () => {
  it('idle：尚未读取，无动作入口', () => {
    const panel = continuityReviewPanelView('idle', null, null);
    expect(panel.text).toBe('尚未读取连续性审阅');
    expect(panel.tone).toBe('muted');
    expect(panel.canReload).toBe(false);
    expect(panel.task).toBeNull();
    expect(panel.run).toBeNull();
    expect(panel.issues).toEqual([]);
  });

  it('loading：读取中，无动作入口', () => {
    const panel = continuityReviewPanelView('loading', null, null);
    expect(panel.text).toBe('正在读取连续性审阅…');
    expect(panel.tone).toBe('info');
    expect(panel.canReload).toBe(false);
  });

  it('not_found：固定信息文案，不是红色系统错误', () => {
    const panel = continuityReviewPanelView('not_found', null, null);
    expect(panel.text).toBe('暂无连续性审阅记录');
    expect(panel.detail).toContain('不影响预览与采纳');
    expect(panel.tone).toBe('muted');
    expect(panel.canReload).toBe(false);
    expect(panel.errorCode).toBeNull();
  });

  it('error：稳定错误码映射局部失败与重新读取，不回显响应正文', () => {
    const panel = continuityReviewPanelView('error', null, 'INTERNAL_ERROR');
    expect(panel.text).toBe('连续性审阅读取失败');
    expect(panel.detail).toBe('服务暂时不可用，请稍后重新读取。');
    expect(panel.tone).toBe('danger');
    expect(panel.canReload).toBe(true);
    expect(panel.errorCode).toBe('INTERNAL_ERROR');

    const unknown = continuityReviewPanelView('error', null, 'SOMETHING_ELSE');
    expect(unknown.detail).toBe(CONTINUITY_ERROR_DETAIL_FALLBACK);
    expect(unknown.canReload).toBe(true);
  });
});

describe('ready 视图', () => {
  it('queued + run=null：提示尚未创建审阅运行', () => {
    const panel = continuityReviewPanelView(
      'ready',
      view({ task: { status: 'queued', currentStep: null, errorCode: null }, run: null }),
      null,
    );
    expect(panel.runMissing).toBe(true);
    expect(panel.run).toBeNull();
    expect(panel.task?.statusLabel).toBe('排队中');
    expect(panel.text).toBe('等待连续性审阅…');
    expect(CONTINUITY_RUN_MISSING_TEXT).toBe('尚未创建审阅运行');
  });

  it('running：展示运行状态且没有结论', () => {
    const panel = continuityReviewPanelView(
      'ready',
      view({
        task: { status: 'processing', currentStep: 'execute_continuity_review', errorCode: null },
        run: run({ status: 'running', passed: null, finishedAt: null }),
      }),
      null,
    );
    expect(panel.text).toBe('连续性审阅进行中…');
    expect(panel.tone).toBe('info');
    expect(panel.run?.statusLabel).toBe('进行中');
    expect(panel.run?.passedLabel).toBeNull();
    expect(panel.task?.stepLabel).toBe('执行连续性审阅');
    expect(panel.runMissing).toBe(false);
  });

  it('succeeded + passed=true：通过且无问题', () => {
    const panel = continuityReviewPanelView(
      'ready',
      view({
        task: { status: 'succeeded', currentStep: null, errorCode: null },
        run: run({ status: 'succeeded', passed: true, issueCount: 0, issues: [] }),
      }),
      null,
    );
    expect(panel.text).toBe('未发现连续性问题');
    expect(panel.tone).toBe('ok');
    expect(panel.run?.passedLabel).toBe('通过');
    expect(panel.run?.issueCount).toBe(0);
    expect(panel.issues).toEqual([]);
  });

  it('succeeded + passed=false：问题按服务端顺序展示', () => {
    const panel = continuityReviewPanelView(
      'ready',
      view({
        task: { status: 'succeeded', currentStep: null, errorCode: null },
        run: run({
          status: 'succeeded',
          passed: false,
          issueCount: 2,
          issues: [
            issue({ severity: 'low', category: 'timeline', evidence: '第一条证据。' }),
            issue({ severity: 'high', category: 'realm', evidence: '第二条证据。' }),
          ],
        }),
      }),
      null,
    );
    expect(panel.text).toBe('发现 2 个连续性问题');
    expect(panel.tone).toBe('warn');
    expect(panel.run?.passedLabel).toBe('未通过');
    expect(panel.issues.map((item) => item.ordinal)).toEqual([1, 2]);
    expect(panel.issues.map((item) => item.categoryLabel)).toEqual(['时间线', '境界']);
    expect(panel.issues.map((item) => item.severityLabel)).toEqual(['低', '高']);
    expect(panel.issues.map((item) => item.severityTone)).toEqual(['muted', 'danger']);
    expect(panel.issues.map((item) => item.evidence)).toEqual(['第一条证据。', '第二条证据。']);
  });

  it('failed + 稳定错误码：task 与 run 都保留且不显示结论', () => {
    const panel = continuityReviewPanelView(
      'ready',
      view({
        task: { status: 'failed', currentStep: null, errorCode: 'PROVIDER_ERROR' },
        run: run({
          status: 'failed',
          passed: null,
          issueCount: 0,
          issues: [],
          errorCode: 'LEASE_EXPIRED',
        }),
      }),
      null,
    );
    expect(panel.text).toBe('连续性审阅失败');
    expect(panel.tone).toBe('warn');
    expect(panel.task?.statusLabel).toBe('失败');
    expect(panel.task?.errorCode).toBe('PROVIDER_ERROR');
    expect(panel.run?.statusLabel).toBe('失败');
    expect(panel.run?.errorCode).toBe('LEASE_EXPIRED');
    expect(panel.run?.passedLabel).toBeNull();
    expect(panel.issues).toEqual([]);
  });

  it('memoryTruncated=true：给出记忆截断提示', () => {
    const panel = continuityReviewPanelView(
      'ready',
      view({
        task: { status: 'succeeded', currentStep: null, errorCode: null },
        run: run({ status: 'succeeded', passed: true, memoryTruncated: true }),
      }),
      null,
    );
    expect(panel.run?.memoryTruncated).toBe(true);
    expect(CONTINUITY_MEMORY_TRUNCATED_TEXT).toContain('记忆已截断');
  });
});

describe('引用摘要', () => {
  it('空引用全部为空数组且 hasAny=false', () => {
    const refs = continuityIssueReferenceSummary(issue());
    expect(refs.factIds).toEqual([]);
    expect(refs.nodeKeys).toEqual([]);
    expect(refs.chapterLabels).toEqual([]);
    expect(refs.hasAny).toBe(false);
  });

  it('多引用保持顺序，章节号转成中文标签', () => {
    const refs = continuityIssueReferenceSummary(
      issue({
        relatedFactIds: [
          '55555555-5555-4555-8555-555555555555',
          '66666666-6666-4666-8666-666666666666',
        ],
        relatedNodeKeys: ['realm:protagonist'],
        relatedChapterNos: [3, 12],
      }),
    );
    expect(refs.factIds).toEqual([
      '55555555-5555-4555-8555-555555555555',
      '66666666-6666-4666-8666-666666666666',
    ]);
    expect(refs.nodeKeys).toEqual(['realm:protagonist']);
    expect(refs.chapterLabels).toEqual(['第 3 章', '第 12 章']);
    expect(refs.hasAny).toBe(true);
  });
});

describe('请求身份', () => {
  it('当前 / 响应候选不同 → stale', () => {
    expect(
      isStaleContinuityReviewRequest({
        currentSeq: 1,
        responseSeq: 1,
        currentCandidateId: 'candidate-a',
        responseCandidateId: 'candidate-b',
      }),
    ).toBe(true);
  });

  it('序号不同 → stale；序号与候选都相同才 fresh', () => {
    expect(
      isStaleContinuityReviewRequest({
        currentSeq: 2,
        responseSeq: 1,
        currentCandidateId: 'candidate-a',
        responseCandidateId: 'candidate-a',
      }),
    ).toBe(true);
    expect(
      isStaleContinuityReviewRequest({
        currentSeq: 2,
        responseSeq: 3,
        currentCandidateId: 'candidate-a',
        responseCandidateId: 'candidate-a',
      }),
    ).toBe(true);
    // 同候选回切：候选 id 相同，但旧请求序号已过期。
    expect(
      isStaleContinuityReviewRequest({
        currentSeq: 5,
        responseSeq: 4,
        currentCandidateId: 'candidate-a',
        responseCandidateId: 'candidate-a',
      }),
    ).toBe(true);
    expect(
      isStaleContinuityReviewRequest({
        currentSeq: 5,
        responseSeq: 5,
        currentCandidateId: 'candidate-a',
        responseCandidateId: 'candidate-a',
      }),
    ).toBe(false);
    expect(
      isStaleContinuityReviewRequest({
        currentSeq: 5,
        responseSeq: 5,
        currentCandidateId: null,
        responseCandidateId: null,
      }),
    ).toBe(true);
  });
});
