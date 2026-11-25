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
  CONTINUITY_DISPOSITION_CONFLICT_TEXT,
  CONTINUITY_DISPOSITION_FORBIDDEN_TEXT,
  CONTINUITY_DISPOSITION_HANDLED_BADGE,
  CONTINUITY_DISPOSITION_HANDLE_LABEL,
  CONTINUITY_DISPOSITION_HINT,
  CONTINUITY_DISPOSITION_IGNORED_BADGE,
  CONTINUITY_DISPOSITION_IGNORE_LABEL,
  CONTINUITY_DISPOSITION_LOCAL_FAILURE_TEXT,
  CONTINUITY_DISPOSITION_NOT_FOUND_TEXT,
  CONTINUITY_ENQUEUE_CONFLICT_TEXT,
  CONTINUITY_ENQUEUE_FORBIDDEN_TEXT,
  CONTINUITY_ENQUEUE_LABEL,
  CONTINUITY_ENQUEUE_LOCAL_FAILURE_TEXT,
  CONTINUITY_ENQUEUE_PENDING_LABEL,
  CONTINUITY_ERROR_DETAIL_FALLBACK,
  CONTINUITY_MEMORY_TRUNCATED_TEXT,
  CONTINUITY_POLL_INITIAL_DELAY,
  CONTINUITY_RUN_MISSING_TEXT,
  canRequestContinuityReview,
  continuityCategoryLabel,
  continuityIssueDispositionActions,
  continuityIssueDispositionFailure,
  continuityIssueDispositionTarget,
  continuityIssueReferenceSummary,
  continuityReviewEnqueueControl,
  continuityReviewEnqueueFailure,
  continuityReviewPanelView,
  continuityReviewPollingAction,
  continuityRunStatusLabel,
  continuitySeverityLabel,
  continuitySeverityTone,
  continuityTaskStatusLabel,
  isStaleContinuityReviewRequest,
  nextContinuityReviewPollDelay,
  shouldPollContinuityReview,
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
    id: '77777777-7777-4777-8777-777777777777',
    disposition: null,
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
    // 成功终态没有可重读的必要。
    expect(panel.canReload).toBe(false);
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
    expect(panel.canReload).toBe(false);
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
    // 已从数据读到终态失败：恢复卡面「重新读取」入口（只 GET 同一 task/run）。
    expect(panel.canReload).toBe(true);
    expect(panel.runMissing).toBe(false);
  });

  it('failed task + run=null：说明失败并同样提供重新读取', () => {
    const panel = continuityReviewPanelView(
      'ready',
      view({
        task: { status: 'failed', currentStep: null, errorCode: 'AGENT_INPUT_INVALID' },
        run: null,
      }),
      null,
    );
    expect(panel.text).toBe('连续性审阅失败');
    expect(panel.detail).toBe('错误码：AGENT_INPUT_INVALID');
    expect(panel.task?.statusLabel).toBe('失败');
    expect(panel.run).toBeNull();
    expect(panel.runMissing).toBe(true);
    expect(panel.canReload).toBe(true);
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

describe('轮询判定（C1-D-D-D-L）', () => {
  it('task queued 且 run=null → 继续轮询', () => {
    expect(
      shouldPollContinuityReview(
        view({ task: { status: 'queued', currentStep: null, errorCode: null }, run: null }),
      ),
    ).toBe(true);
  });

  it('task processing 且 run=null → 继续轮询', () => {
    expect(
      shouldPollContinuityReview(
        view({
          task: { status: 'processing', currentStep: 'execute_continuity_review', errorCode: null },
          run: null,
        }),
      ),
    ).toBe(true);
  });

  it('run running → 继续轮询（即使 task 仍是 processing）', () => {
    expect(
      shouldPollContinuityReview(
        view({
          task: { status: 'processing', currentStep: 'execute_continuity_review', errorCode: null },
          run: run({ status: 'running', passed: null, finishedAt: null }),
        }),
      ),
    ).toBe(true);
  });

  it('task 终态且 run=null → 停止轮询', () => {
    for (const status of ['succeeded', 'failed', 'cancelled'] as const) {
      expect(
        shouldPollContinuityReview(
          view({ task: { status, currentStep: null, errorCode: null }, run: null }),
        ),
      ).toBe(false);
    }
  });

  it('task 终态且 run 终态 → 停止轮询', () => {
    for (const status of ['succeeded', 'failed'] as const) {
      expect(
        shouldPollContinuityReview(
          view({
            task: { status: 'succeeded', currentStep: null, errorCode: null },
            run: run({ status, passed: null, finishedAt: FINISHED_AT }),
          }),
        ),
      ).toBe(false);
    }
  });

  it('data=null → 停止轮询；task 仍处理中即使 run 已终结 → 继续轮询', () => {
    expect(shouldPollContinuityReview(null)).toBe(false);
    expect(
      shouldPollContinuityReview(
        view({
          task: { status: 'processing', currentStep: 'execute_continuity_review', errorCode: null },
          run: run({ status: 'succeeded', issueCount: 0, issues: [] }),
        }),
      ),
    ).toBe(true);
  });
});

describe('轮询退避', () => {
  it('1s → 2s → 5s', () => {
    const first = nextContinuityReviewPollDelay(CONTINUITY_POLL_INITIAL_DELAY);
    const second = nextContinuityReviewPollDelay(first);
    expect(CONTINUITY_POLL_INITIAL_DELAY).toBe(1_000);
    expect(first).toBe(2_000);
    expect(second).toBe(5_000);
  });

  it('5s 封顶，保持 5s', () => {
    expect(nextContinuityReviewPollDelay(5_000)).toBe(5_000);
    expect(nextContinuityReviewPollDelay(9_000)).toBe(5_000);
  });

  it('非法 / 负数 / NaN / Infinity → 回到 1s', () => {
    expect(nextContinuityReviewPollDelay(0)).toBe(1_000);
    expect(nextContinuityReviewPollDelay(-1)).toBe(1_000);
    expect(nextContinuityReviewPollDelay(Number.NaN)).toBe(1_000);
    expect(nextContinuityReviewPollDelay(Number.POSITIVE_INFINITY)).toBe(1_000);
  });
});

function pollingInput(
  overrides: Partial<Parameters<typeof continuityReviewPollingAction>[0]> = {},
): Parameters<typeof continuityReviewPollingAction>[0] {
  return {
    state: 'ready',
    data: view({
      task: { status: 'processing', currentStep: 'execute_continuity_review', errorCode: null },
      run: run({ status: 'running', passed: null, finishedAt: null }),
    }),
    visibility: 'visible',
    focused: false,
    disposed: false,
    ...overrides,
  };
}

describe('轮询动作', () => {
  it('页面隐藏 → stop（即使有恢复信号）', () => {
    expect(continuityReviewPollingAction(pollingInput({ visibility: 'hidden' }))).toBe('stop');
    expect(
      continuityReviewPollingAction(pollingInput({ visibility: 'hidden', focused: true })),
    ).toBe('stop');
  });

  it('visible + ready + 可轮询 → 恢复信号立即刷新，随后按 1s 调度', () => {
    expect(continuityReviewPollingAction(pollingInput({ focused: true }))).toBe('refresh-now');
    // 刷新完成后退避重置为 1s：恢复信号走完，下一轮按 1s 调度。
    expect(CONTINUITY_POLL_INITIAL_DELAY).toBe(1_000);
    expect(continuityReviewPollingAction(pollingInput({ focused: false }))).toBe('schedule');
  });

  it('卸载 / 终态 / 数据缺失 → stop；非 ready 状态 → idle', () => {
    expect(continuityReviewPollingAction(pollingInput({ disposed: true }))).toBe('stop');
    expect(
      continuityReviewPollingAction(
        pollingInput({
          data: view({
            task: { status: 'succeeded', currentStep: null, errorCode: null },
            run: run({ status: 'succeeded', issueCount: 0, issues: [] }),
          }),
          focused: true,
        }),
      ),
    ).toBe('stop');
    expect(continuityReviewPollingAction(pollingInput({ data: null, focused: true }))).toBe('stop');
    for (const state of ['idle', 'loading', 'not_found', 'error'] as const) {
      expect(continuityReviewPollingAction(pollingInput({ state, focused: true }))).toBe('idle');
    }
  });
});

describe('后台轮询失败的局部错误', () => {
  it('error + 已有数据：继续暴露原 task / run，并提供局部提示与重新读取', () => {
    const data = view({
      task: { status: 'processing', currentStep: 'execute_continuity_review', errorCode: null },
      run: run({ status: 'running', passed: null, finishedAt: null }),
    });
    const panel = continuityReviewPanelView('error', data, 'INTERNAL_ERROR');
    expect(panel.state).toBe('error');
    expect(panel.task?.statusLabel).toBe('处理中');
    expect(panel.run?.statusLabel).toBe('进行中');
    expect(panel.canReload).toBe(true);
    expect(panel.errorCode).toBe('INTERNAL_ERROR');
    expect(panel.text).toContain('后台刷新失败');
    expect(panel.detail).toContain('已保留上次成功结果');
  });

  it('error + 已有问题明细：结论与 issues 不丢失', () => {
    const data = view({
      task: { status: 'succeeded', currentStep: null, errorCode: null },
      run: run({
        passed: false,
        issueCount: 2,
        issues: [issue(), issue({ category: 'timeline' })],
      }),
    });
    const panel = continuityReviewPanelView('error', data, 'INTERNAL_ERROR');
    expect(panel.task?.statusLabel).toBe('已完成');
    expect(panel.run?.statusLabel).toBe('已完成');
    expect(panel.issues).toHaveLength(2);
    expect(panel.issues[0]?.evidence).toBe('他已是筑基期。');
    expect(panel.issues[1]?.categoryLabel).toBe('时间线');
    expect(panel.canReload).toBe(true);
  });

  it('not_found + 已有数据：保留上次结果，只给局部提示', () => {
    const data = view({
      task: { status: 'queued', currentStep: null, errorCode: null },
      run: null,
    });
    const panel = continuityReviewPanelView('not_found', data, null);
    expect(panel.state).toBe('not_found');
    expect(panel.task?.statusLabel).toBe('排队中');
    expect(panel.run).toBeNull();
    expect(panel.runMissing).toBe(true);
    expect(panel.canReload).toBe(true);
    expect(panel.errorCode).toBeNull();
    expect(panel.detail).toContain('已保留上次成功结果');
  });

  it('失败态即使数据仍可轮询也不会再 schedule', () => {
    const data = view({
      task: { status: 'processing', currentStep: 'execute_continuity_review', errorCode: null },
      run: run({ status: 'running', passed: null, finishedAt: null }),
    });
    expect(
      continuityReviewPollingAction({
        state: 'error',
        data,
        visibility: 'visible',
        focused: false,
        disposed: false,
      }),
    ).toBe('idle');
  });
});

describe('作者显式请求连续性审阅门禁（C1-D-D-D-O）', () => {
  const gate = {
    candidateStatus: 'candidate',
    continuityState: 'not_found' as const,
    reviewPresent: false,
    inFlight: false,
  };

  it('候选可审阅、GET 404、无数据、无在途请求时显示按钮', () => {
    expect(canRequestContinuityReview(gate)).toBe(true);
    expect(continuityReviewEnqueueControl(gate)).toEqual({
      visible: true,
      disabled: false,
      label: CONTINUITY_ENQUEUE_LABEL,
    });
  });

  it('已采纳候选不显示按钮', () => {
    expect(canRequestContinuityReview({ ...gate, candidateStatus: 'adopted' })).toBe(false);
    expect(continuityReviewEnqueueControl({ ...gate, candidateStatus: 'adopted' }).visible).toBe(
      false,
    );
  });

  it('没有选中候选时不显示按钮', () => {
    expect(continuityReviewEnqueueControl({ ...gate, candidateStatus: null }).visible).toBe(false);
  });

  it('continuity 处于 ready / loading / error / idle 时都不显示按钮', () => {
    for (const state of ['idle', 'loading', 'ready', 'error'] as const) {
      expect(canRequestContinuityReview({ ...gate, continuityState: state })).toBe(false);
      expect(continuityReviewEnqueueControl({ ...gate, continuityState: state }).visible).toBe(
        false,
      );
    }
  });

  it('后台刷新失败保留旧数据时，即使 state 是 not_found 也不显示按钮', () => {
    expect(canRequestContinuityReview({ ...gate, reviewPresent: true })).toBe(false);
    expect(continuityReviewEnqueueControl({ ...gate, reviewPresent: true }).visible).toBe(false);
  });

  it('同候选请求在途时按钮可见但禁用并显示请求中文案', () => {
    expect(canRequestContinuityReview({ ...gate, inFlight: true })).toBe(false);
    expect(continuityReviewEnqueueControl({ ...gate, inFlight: true })).toEqual({
      visible: true,
      disabled: true,
      label: CONTINUITY_ENQUEUE_PENDING_LABEL,
    });
  });

  it('401 会话错误归类为 session，由页面跳转处理', () => {
    for (const code of ['UNAUTHENTICATED', 'ACCOUNT_DISABLED', 'PASSWORD_CHANGE_REQUIRED']) {
      expect(continuityReviewEnqueueFailure(code)).toEqual({ kind: 'session', text: '' });
    }
  });

  it('403 显示固定权限文案', () => {
    expect(continuityReviewEnqueueFailure('FORBIDDEN')).toEqual({
      kind: 'forbidden',
      text: CONTINUITY_ENQUEUE_FORBIDDEN_TEXT,
    });
  });

  it('404 恢复信息态且不产生错误文案', () => {
    for (const code of ['NOT_FOUND', 'CHAPTER_CANDIDATE_NOT_FOUND']) {
      expect(continuityReviewEnqueueFailure(code)).toEqual({ kind: 'not_found', text: '' });
    }
  });

  it('409 使用固定冲突文案', () => {
    expect(continuityReviewEnqueueFailure('TASK_REQUEST_CONFLICT')).toEqual({
      kind: 'conflict',
      text: CONTINUITY_ENQUEUE_CONFLICT_TEXT,
    });
  });

  it('500 / 502 / 网络 / 畸形响应都归为局部可重试，不回显正文', () => {
    for (const code of ['INTERNAL_ERROR', 'BAD_GATEWAY', 'NETWORK_ERROR', null]) {
      expect(continuityReviewEnqueueFailure(code)).toEqual({
        kind: 'local',
        text: CONTINUITY_ENQUEUE_LOCAL_FAILURE_TEXT,
      });
    }
  });

  it('固定文案不包含服务端正文或敏感措辞', () => {
    for (const text of [
      CONTINUITY_ENQUEUE_CONFLICT_TEXT,
      CONTINUITY_ENQUEUE_FORBIDDEN_TEXT,
      CONTINUITY_ENQUEUE_LOCAL_FAILURE_TEXT,
    ]) {
      expect(text).not.toMatch(/prompt|token|provider|api[_ ]?key|服务端正文/i);
    }
  });
});

describe('问题逐条处置（C1-D-D-D-Q-C）', () => {
  const DECIDED_AT = '2026-11-25T02:00:00.000Z';

  function issueWithDisposition(
    disposition: ContinuityReviewIssueView['disposition'],
    id = '77777777-7777-4777-8777-777777777777',
  ): ContinuityReviewIssueView {
    return issue({ id, disposition });
  }

  function panelWithIssues(
    issues: readonly ContinuityReviewIssueView[],
    overrides: Partial<ContinuityReviewRunView> = {},
  ) {
    return continuityReviewPanelView(
      'ready',
      view({
        task: { status: 'succeeded', currentStep: 'execute_continuity_review', errorCode: null },
        run: run({
          status: 'succeeded',
          passed: false,
          issueCount: issues.length,
          issues,
          ...overrides,
        }),
      }),
      null,
    );
  }

  it('未处置问题只显示两个操作按钮与一次性提示', () => {
    const panel = panelWithIssues([issue()]);
    const disposition = panel.issues[0]!.disposition;
    expect(disposition).toEqual({
      decided: false,
      decision: null,
      badgeLabel: '',
      decidedAt: null,
      canDispose: true,
    });

    const actions = continuityIssueDispositionActions({
      canDispose: disposition.canDispose,
      inFlight: false,
    });
    expect(actions).toEqual({
      visible: true,
      disabled: false,
      busy: false,
      handleLabel: '标记已处理',
      ignoreLabel: '忽略',
      hint: '首次决定不可撤销',
    });
    expect(actions.handleLabel).toBe(CONTINUITY_DISPOSITION_HANDLE_LABEL);
    expect(actions.ignoreLabel).toBe(CONTINUITY_DISPOSITION_IGNORE_LABEL);
    expect(actions.hint).toBe(CONTINUITY_DISPOSITION_HINT);
  });

  it('已处置问题显示徽标与时间且永不再显示按钮', () => {
    const handled = panelWithIssues([
      issueWithDisposition({ decision: 'handled', decidedAt: DECIDED_AT }),
    ]);
    expect(handled.issues[0]!.disposition).toEqual({
      decided: true,
      decision: 'handled',
      badgeLabel: CONTINUITY_DISPOSITION_HANDLED_BADGE,
      decidedAt: DECIDED_AT,
      canDispose: false,
    });
    expect(
      continuityIssueDispositionActions({
        canDispose: handled.issues[0]!.disposition.canDispose,
        inFlight: false,
      }).visible,
    ).toBe(false);

    const ignored = panelWithIssues([
      issueWithDisposition({ decision: 'ignored', decidedAt: DECIDED_AT }),
    ]);
    expect(ignored.issues[0]!.disposition.badgeLabel).toBe(CONTINUITY_DISPOSITION_IGNORED_BADGE);
    expect(ignored.issues[0]!.disposition.decidedAt).toBe(DECIDED_AT);
    expect(ignored.issues[0]!.disposition.canDispose).toBe(false);
  });

  it('loading / error / stale / not_found / 非成功或已通过的 run 都不显示操作', () => {
    expect(
      continuityReviewPanelView('loading', null, null).issues.every(
        (item) => !item.disposition.canDispose,
      ),
    ).toBe(true);
    expect(
      continuityReviewPanelView('error', null, 'INTERNAL_ERROR').issues.every(
        (item) => !item.disposition.canDispose,
      ),
    ).toBe(true);
    expect(
      continuityReviewPanelView('not_found', null, null).issues.every(
        (item) => !item.disposition.canDispose,
      ),
    ).toBe(true);

    // 后台失败 / 记录变化保留旧数据时，问题仍可见但不可操作。
    for (const state of ['error', 'not_found'] as const) {
      const panel = continuityReviewPanelView(
        state,
        view({
          task: { status: 'succeeded', currentStep: 'execute_continuity_review', errorCode: null },
          run: run({ status: 'succeeded', passed: false, issueCount: 1, issues: [issue()] }),
        }),
        state === 'error' ? 'INTERNAL_ERROR' : null,
      );
      expect(panel.issues).toHaveLength(1);
      expect(panel.issues[0]!.disposition.canDispose).toBe(false);
    }

    for (const status of ['running', 'failed'] as const) {
      const panel = continuityReviewPanelView(
        'ready',
        view({
          task: { status: 'processing', currentStep: 'execute_continuity_review', errorCode: null },
          run: run({
            status,
            passed: null,
            issueCount: 0,
            issues: [],
            finishedAt: status === 'failed' ? FINISHED_AT : null,
          }),
        }),
        null,
      );
      expect(panel.issues).toEqual([]);
    }

    const passed = panelWithIssues([issue()], { passed: true });
    expect(passed.issues[0]!.disposition.canDispose).toBe(false);
  });

  it('单个 issue 在途只锁当前 issue，其它问题仍可操作', () => {
    const firstId = '11111111-1111-4111-8111-111111111111';
    const secondId = '22222222-2222-4222-8222-222222222222';
    const panel = panelWithIssues([
      issueWithDisposition(null, firstId),
      issueWithDisposition(null, secondId),
    ]);
    const first = continuityIssueDispositionActions({
      canDispose: panel.issues[0]!.disposition.canDispose,
      inFlight: true,
    });
    const second = continuityIssueDispositionActions({
      canDispose: panel.issues[1]!.disposition.canDispose,
      inFlight: false,
    });
    expect(first).toMatchObject({ visible: true, disabled: true, busy: true });
    expect(second).toMatchObject({ visible: true, disabled: false, busy: false });
  });

  it('按钮标签、aria-busy 与不可撤销提示稳定且不含敏感措辞', () => {
    const busy = continuityIssueDispositionActions({ canDispose: true, inFlight: true });
    expect(busy.handleLabel).toBe('标记已处理');
    expect(busy.ignoreLabel).toBe('忽略');
    expect(busy.hint).toBe('首次决定不可撤销');
    expect(busy.busy).toBe(true);
    for (const text of [busy.handleLabel, busy.ignoreLabel, busy.hint]) {
      expect(text).not.toMatch(/prompt|token|provider|api[_ ]?key|撤销处理|改判/i);
    }
    // 未处置问题永远没有「撤销 / 改判」入口。
    expect(busy.handleLabel).not.toMatch(/撤销|改判/);
    expect(busy.ignoreLabel).not.toMatch(/撤销|改判/);
  });

  it('候选 / run / issue 身份不匹配时无本地目标（零请求）', () => {
    const panel = panelWithIssues([issue()]);
    const data = view({
      task: { status: 'succeeded', currentStep: 'execute_continuity_review', errorCode: null },
      run: run({ status: 'succeeded', passed: false, issueCount: 1, issues: [issue()] }),
    });
    const base = {
      candidateId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      reviewCandidateId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      state: 'ready' as const,
      data,
      issueId: '77777777-7777-4777-8777-777777777777',
    };

    expect(continuityIssueDispositionTarget(base)).toEqual({
      candidateId: base.candidateId,
      runId: '44444444-4444-4444-8444-444444444444',
      issueId: base.issueId,
    });

    const rejected = [
      { ...base, candidateId: null },
      { ...base, reviewCandidateId: null },
      { ...base, reviewCandidateId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
      { ...base, state: 'loading' as const },
      { ...base, state: 'error' as const },
      { ...base, data: null },
      { ...base, data: { task: data.task, run: null } },
      { ...base, issueId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
    ];
    for (const input of rejected) {
      expect(continuityIssueDispositionTarget(input)).toBeNull();
    }

    expect(panel.issues[0]!.disposition.canDispose).toBe(true);
  });

  it('409 / 404 / 403 / 401 / 5xx 的处置失败文案稳定', () => {
    expect(continuityIssueDispositionFailure('CONTINUITY_ISSUE_DISPOSITION_CONFLICT')).toEqual({
      kind: 'conflict',
      text: CONTINUITY_DISPOSITION_CONFLICT_TEXT,
    });
    for (const code of ['CONTINUITY_ISSUE_NOT_FOUND', 'NOT_FOUND']) {
      expect(continuityIssueDispositionFailure(code)).toEqual({
        kind: 'not_found',
        text: CONTINUITY_DISPOSITION_NOT_FOUND_TEXT,
      });
    }
    expect(continuityIssueDispositionFailure('FORBIDDEN')).toEqual({
      kind: 'forbidden',
      text: CONTINUITY_DISPOSITION_FORBIDDEN_TEXT,
    });
    for (const code of ['UNAUTHENTICATED', 'ACCOUNT_DISABLED', 'PASSWORD_CHANGE_REQUIRED']) {
      expect(continuityIssueDispositionFailure(code)).toEqual({ kind: 'session', text: '' });
    }
    for (const code of ['INTERNAL_ERROR', 'BAD_GATEWAY', 'NETWORK_ERROR', null]) {
      expect(continuityIssueDispositionFailure(code)).toEqual({
        kind: 'local',
        text: CONTINUITY_DISPOSITION_LOCAL_FAILURE_TEXT,
      });
    }
  });
});
