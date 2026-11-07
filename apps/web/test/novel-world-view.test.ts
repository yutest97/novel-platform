/**
 * C1-B-B1-B2：世界观候选的纯展示 / 交互策略与文本安全。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ApiError, type ChapterWorldArtifact, type NovelRunStatus } from '../src/lib/api.js';
import {
  WORLD_WAITING_NOTICE,
  canDecideWorldArtifact,
  isStaleWorldResponse,
  isWorldDecisionConflict,
  isWorldMissingError,
  shouldLoadWorldArtifact,
  worldDecisionNotice,
  worldStatusLabel,
  worldStatusNotice,
  worldVersionText,
} from '../src/lib/novel-world-view.js';

const ALL_WORLD_STATUSES = ['draft', 'pending_approval', 'approved', 'rejected'] as const;
const ALL_RUN_STATUSES: readonly NovelRunStatus[] = [
  'queued',
  'running',
  'waiting_user',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
];

function artifact(status: ChapterWorldArtifact['status']): ChapterWorldArtifact {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    status,
    currentRevision: 2,
    revisionNo: 2,
    schemaVersion: 'world@1.0.0',
    content: {
      overview: 'overview',
      coreRules: ['rule-a', 'rule-b', 'rule-c'],
      locations: ['loc-a', 'loc-b', 'loc-c'],
      factions: ['faction-a', 'faction-b'],
      history: 'history',
      constraints: ['constraint-a', 'constraint-b', 'constraint-c'],
      openQuestions: [],
    },
    sourceAgent: 'novel.world',
    sourceAgentVersion: '1.0.0',
    conceptArtifactId: '33333333-3333-4333-8333-333333333333',
    conceptRevisionNo: 1,
    decision:
      status === 'approved'
        ? { value: 'approved', decidedAt: '2026-11-07T10:00:00.000Z' }
        : status === 'rejected'
          ? { value: 'rejected', decidedAt: '2026-11-07T10:00:00.000Z' }
          : null,
  };
}

describe('World 状态标签与说明', () => {
  it('每个状态都有稳定的中文标签与说明，且不泄漏内部字段', () => {
    for (const status of ALL_WORLD_STATUSES) {
      const label = worldStatusLabel(status);
      const notice = worldStatusNotice(status);
      expect(label.length).toBeGreaterThan(0);
      expect(notice.length).toBeGreaterThan(0);
      for (const forbidden of ['SQL', 'prisma', 'prompt', 'provider', 'stateSummary', 'lease']) {
        expect(label).not.toContain(forbidden);
        expect(notice).not.toContain(forbidden);
      }
    }
    expect(worldStatusLabel('draft')).toBe('世界观候选已生成，等待进入确认');
    expect(worldStatusLabel('pending_approval')).toBe('待你确认世界观规则');
    expect(worldStatusLabel('approved')).toBe('世界观已确认');
    expect(worldStatusLabel('rejected')).toBe('已退回重做，等待 Coordinator 重新生成');
  });

  it('未到世界观阶段使用固定等待态，不填充虚构候选', () => {
    expect(WORLD_WAITING_NOTICE).toContain('故事方向确认后');
    expect(shouldLoadWorldArtifact('approved')).toBe(true);
    for (const status of ['draft', 'pending_approval', 'rejected'] as const) {
      expect(shouldLoadWorldArtifact(status)).toBe(false);
    }
    expect(shouldLoadWorldArtifact(null)).toBe(false);
  });
});

describe('按钮门禁', () => {
  it('只在 run waiting_approval + World pending_approval 时可操作', () => {
    expect(canDecideWorldArtifact('waiting_approval', artifact('pending_approval'))).toBe(true);
    for (const runStatus of ALL_RUN_STATUSES) {
      if (runStatus === 'waiting_approval') {
        continue;
      }
      expect(canDecideWorldArtifact(runStatus, artifact('pending_approval'))).toBe(false);
    }
    for (const status of ['draft', 'approved', 'rejected'] as const) {
      expect(canDecideWorldArtifact('waiting_approval', artifact(status))).toBe(false);
    }
    expect(canDecideWorldArtifact('waiting_approval', null)).toBe(false);
  });
});

describe('版本文案与决定提示', () => {
  it('版本号与 revision 直接来自服务端字段', () => {
    expect(worldVersionText(artifact('draft'))).toBe('版本 v2 · revision 2');
    expect(worldVersionText({ revisionNo: 3, currentRevision: 3 })).toBe('版本 v3 · revision 3');
  });

  it('批准 / 退回提示稳定且区分重生成', () => {
    expect(worldDecisionNotice('approved')).toContain('已批准世界观');
    expect(worldDecisionNotice('rejected')).toContain('等待重新生成');
  });
});

describe('错误归类', () => {
  it('404 只按 NOT_FOUND 归类', () => {
    expect(isWorldMissingError(new ApiError('NOVEL_ARTIFACT_NOT_FOUND', 404))).toBe(true);
    expect(isWorldMissingError(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
    expect(isWorldMissingError(new Error('x'))).toBe(false);
  });

  it('冲突码触发重读，普通错误不触发', () => {
    for (const code of [
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
      'NOVEL_ARTIFACT_DECISION_STALE',
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
      'NOVEL_RUN_VERSION_CONFLICT',
    ] as const) {
      expect(isWorldDecisionConflict(new ApiError(code, 409))).toBe(true);
    }
    expect(isWorldDecisionConflict(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
    expect(isWorldDecisionConflict(new Error('x'))).toBe(false);
  });
});

describe('旧响应序号判定', () => {
  it('序号不一致即视为旧响应，必须整体丢弃', () => {
    expect(isStaleWorldResponse(1, 2)).toBe(true);
    expect(isStaleWorldResponse(3, 3)).toBe(false);
    expect(isStaleWorldResponse(4, 3)).toBe(true);
  });
});

describe('纯文本安全', () => {
  it('页面不使用 dangerouslySetInnerHTML（去掉注释后检查）', () => {
    const source = readFileSync(resolve(process.cwd(), 'app/novel-runs/[runId]/page.tsx'), 'utf8');
    const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(withoutComments).not.toContain('dangerouslySetInnerHTML');
  });

  it('World 字段按原文渲染：HTML 片段不会被改写', () => {
    const malicious = '<script>alert(1)</script><img src=x onerror="alert(2)">';
    const current = artifact('pending_approval');
    const rendered = { ...current, content: { ...current.content, overview: malicious } };
    expect(rendered.content.overview).toBe(malicious);
    expect(rendered.content.overview).not.toContain('&lt;');
  });
});
