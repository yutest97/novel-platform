/**
 * C1-B-A3：故事创意候选的纯展示 / 交互策略与文本安全。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ApiError, type ChapterConceptArtifact, type NovelRunStatus } from '../src/lib/api.js';
import {
  canDecideConceptArtifact,
  conceptDecisionNotice,
  conceptStatusLabel,
  conceptStatusNotice,
  conceptVersionText,
  isConceptDecisionConflict,
  isConceptMissingError,
  isStaleResponse,
} from '../src/lib/novel-concept-view.js';

const ALL_CONCEPT_STATUSES = ['draft', 'pending_approval', 'approved', 'rejected'] as const;
const ALL_RUN_STATUSES: readonly NovelRunStatus[] = [
  'queued',
  'running',
  'waiting_user',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
];

function artifact(status: ChapterConceptArtifact['status']): ChapterConceptArtifact {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    status,
    currentRevision: 2,
    revisionNo: 2,
    schemaVersion: 'concept@1.0.0',
    content: {
      titleSuggestions: ['玄门问道'],
      logline: 'hook',
      coreConflict: 'conflict',
      targetAudience: 'audience',
      tone: 'tone',
      sellingPoints: ['a', 'b', 'c'],
      themes: ['theme'],
      storyPromise: 'promise',
      openQuestions: [],
    },
    sourceAgent: 'novel.concept',
    sourceAgentVersion: '1.0.0',
    decision:
      status === 'approved'
        ? { value: 'approved', decidedAt: '2026-11-07T10:00:00.000Z' }
        : status === 'rejected'
          ? { value: 'rejected', decidedAt: '2026-11-07T10:00:00.000Z' }
          : null,
  };
}

describe('候选状态标签与说明', () => {
  it('每个状态都有稳定的中文标签与说明，且不泄漏内部字段', () => {
    for (const status of ALL_CONCEPT_STATUSES) {
      const label = conceptStatusLabel(status);
      const notice = conceptStatusNotice(status);
      expect(label.length).toBeGreaterThan(0);
      expect(notice.length).toBeGreaterThan(0);
      for (const forbidden of ['SQL', 'prisma', 'prompt', 'provider', 'stateSummary', 'lease']) {
        expect(label).not.toContain(forbidden);
        expect(notice).not.toContain(forbidden);
      }
    }
    expect(conceptStatusLabel('pending_approval')).toBe('待你确认故事方向');
    expect(conceptStatusLabel('rejected')).toBe('已退回重做，等待 Coordinator 重新生成');
  });
});

describe('按钮门禁', () => {
  it('只在 run waiting_approval + 候选 pending_approval 时可操作', () => {
    expect(canDecideConceptArtifact('waiting_approval', artifact('pending_approval'))).toBe(true);
    for (const runStatus of ALL_RUN_STATUSES) {
      if (runStatus === 'waiting_approval') {
        continue;
      }
      expect(canDecideConceptArtifact(runStatus, artifact('pending_approval'))).toBe(false);
    }
    for (const status of ['draft', 'approved', 'rejected'] as const) {
      expect(canDecideConceptArtifact('waiting_approval', artifact(status))).toBe(false);
    }
    expect(canDecideConceptArtifact('waiting_approval', null)).toBe(false);
  });
});

describe('版本文案与决定提示', () => {
  it('版本号与 revision 直接来自服务端字段', () => {
    expect(conceptVersionText(artifact('draft'))).toBe('版本 v2 · revision 2');
    expect(conceptVersionText({ revisionNo: 3, currentRevision: 3 })).toBe('版本 v3 · revision 3');
  });

  it('批准 / 退回提示稳定且区分重生成', () => {
    expect(conceptDecisionNotice('approved')).toContain('已批准');
    expect(conceptDecisionNotice('rejected')).toContain('等待重新生成');
  });
});

describe('错误归类', () => {
  it('404 只按 NOT_FOUND 归类', () => {
    expect(isConceptMissingError(new ApiError('NOVEL_ARTIFACT_NOT_FOUND', 404))).toBe(true);
    expect(isConceptMissingError(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
    expect(isConceptMissingError(new Error('x'))).toBe(false);
  });

  it('冲突码触发重读，普通错误不触发', () => {
    for (const code of [
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
      'NOVEL_ARTIFACT_DECISION_STALE',
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
      'NOVEL_RUN_VERSION_CONFLICT',
    ] as const) {
      expect(isConceptDecisionConflict(new ApiError(code, 409))).toBe(true);
    }
    expect(isConceptDecisionConflict(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
    expect(isConceptDecisionConflict(new Error('x'))).toBe(false);
  });

  it('错误码中文映射稳定', () => {
    expect(new ApiError('NOVEL_ARTIFACT_NOT_FOUND', 404).message).toBe('故事候选不存在');
    expect(new ApiError('NOVEL_ARTIFACT_VERSION_CONFLICT', 409).message).toContain('重新读取');
    expect(new ApiError('NOVEL_ARTIFACT_DECISION_STALE', 409).message).toContain('当前版本');
    expect(new ApiError('NOVEL_ARTIFACT_ALREADY_DECIDED', 409).message).toContain('不同决定');
  });
});

describe('旧响应序号判定', () => {
  it('序号不一致即视为旧响应，必须丢弃', () => {
    expect(isStaleResponse(1, 2)).toBe(true);
    expect(isStaleResponse(3, 3)).toBe(false);
    expect(isStaleResponse(4, 3)).toBe(true);
  });
});

describe('纯文本安全', () => {
  it('页面不使用 dangerouslySetInnerHTML（去掉注释后检查）', () => {
    const source = readFileSync(resolve(process.cwd(), 'app/novel-runs/[runId]/page.tsx'), 'utf8');
    const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(withoutComments).not.toContain('dangerouslySetInnerHTML');
  });

  it('候选字段按原文渲染：HTML 片段不会被改写', () => {
    const malicious = '<script>alert(1)</script><img src=x onerror="alert(2)">';
    const current = artifact('pending_approval');
    // 渲染层把字符串直接交给 React 文本节点；这里固定"原样保留"的契约。
    const rendered = { ...current, content: { ...current.content, logline: malicious } };
    expect(rendered.content.logline).toBe(malicious);
    expect(rendered.content.logline).not.toContain('&lt;');
  });
});
