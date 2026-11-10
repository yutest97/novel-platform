/**
 * C1-B-C-E：三级大纲候选展示策略。
 *
 * 覆盖：四状态中文标签 / 说明、上游 approved 才加载、按钮双门禁、
 * 版本文案与来源文案、decision 提示、404 与冲突判定、旧序号判定、
 * 排序、人物名解析、依赖 id + revision 比较，以及页面无 `dangerouslySetInnerHTML`。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ApiError,
  type ChapterCharacter,
  type ChapterOutlineArtifact,
  type MasterOutlineArtifact,
  type VolumeOutlineArtifact,
} from '../src/lib/api.js';
import {
  chapterOutlineDecisionNotice,
  chapterOutlineProvenanceText,
  chapterOutlineStatusLabel,
  chapterOutlineStatusNotice,
  isOutlineDecisionConflict,
  isOutlineMissingError,
  isStaleOutlineResponse,
  masterOutlineDecisionNotice,
  masterOutlineProvenanceText,
  masterOutlineStatusLabel,
  masterOutlineStatusNotice,
  matchesApprovedMaster,
  matchesApprovedPlot,
  matchesApprovedVolume,
  outlineVersionText,
  resolveOutlineCharacterName,
  shouldLoadChapterOutline,
  shouldLoadMasterOutline,
  shouldLoadVolumeOutline,
  sortChapterOutlineScenes,
  sortChapterOutlineVolumes,
  sortMasterOutlineActs,
  sortVolumeOutlineVolumes,
  volumeOutlineDecisionNotice,
  volumeOutlineProvenanceText,
  volumeOutlineStatusLabel,
  volumeOutlineStatusNotice,
  UNKNOWN_OUTLINE_CHARACTER_NAME,
  canDecideOutlineArtifact,
} from '../src/lib/novel-outline-view.js';

const STATUSES = ['draft', 'pending_approval', 'approved', 'rejected'] as const;

function master(overrides: Partial<MasterOutlineArtifact> = {}): MasterOutlineArtifact {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 1,
    revisionNo: 1,
    schemaVersion: 'master_outline@1.0.0',
    content: {
      title: '雾潮守灯人',
      logline: '一句话',
      themes: ['记忆'],
      centralQuestion: '问题',
      characterArcs: [],
      acts: [],
      ending: '结局',
      openQuestions: [],
    },
    sourceAgent: 'novel.outline.master',
    sourceAgentVersion: '1.0.0',
    plotArtifactId: '33333333-3333-4333-8333-333333333333',
    plotRevisionNo: 1,
    decision: null,
    ...overrides,
  };
}

function volume(overrides: Partial<VolumeOutlineArtifact> = {}): VolumeOutlineArtifact {
  return {
    artifactId: '44444444-4444-4444-8444-444444444444',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 1,
    revisionNo: 1,
    schemaVersion: 'volume_outline@1.0.0',
    content: { overview: '概览', volumes: [], openQuestions: [] },
    sourceAgent: 'novel.outline.volume',
    sourceAgentVersion: '1.0.0',
    masterOutlineArtifactId: '11111111-1111-4111-8111-111111111111',
    masterOutlineRevisionNo: 1,
    decision: null,
    ...overrides,
  };
}

function chapter(overrides: Partial<ChapterOutlineArtifact> = {}): ChapterOutlineArtifact {
  return {
    artifactId: '66666666-6666-4666-8666-666666666666',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 1,
    revisionNo: 1,
    schemaVersion: 'chapter_outline@1.0.0',
    content: { overview: '概览', volumes: [], openQuestions: [] },
    sourceAgent: 'novel.outline.chapter',
    sourceAgentVersion: '1.0.0',
    volumeOutlineArtifactId: '44444444-4444-4444-8444-444444444444',
    volumeOutlineRevisionNo: 1,
    decision: null,
    ...overrides,
  };
}

describe('状态标签与说明', () => {
  it('三类候选四状态都有中文标签 / 说明', () => {
    for (const status of STATUSES) {
      expect(masterOutlineStatusLabel(status).length).toBeGreaterThan(0);
      expect(masterOutlineStatusNotice(status).length).toBeGreaterThan(0);
      expect(volumeOutlineStatusLabel(status).length).toBeGreaterThan(0);
      expect(volumeOutlineStatusNotice(status).length).toBeGreaterThan(0);
      expect(chapterOutlineStatusLabel(status).length).toBeGreaterThan(0);
      expect(chapterOutlineStatusNotice(status).length).toBeGreaterThan(0);
    }
  });

  it('pending_approval 提示等待作者确认', () => {
    expect(masterOutlineStatusLabel('pending_approval')).toContain('待你确认');
    expect(volumeOutlineStatusLabel('pending_approval')).toContain('待你确认');
    expect(chapterOutlineStatusLabel('pending_approval')).toContain('待你确认');
  });
});

describe('依赖链加载与按钮双门禁', () => {
  it('只有上游 approved 才加载下一层', () => {
    expect(shouldLoadMasterOutline('approved')).toBe(true);
    expect(shouldLoadMasterOutline('pending_approval')).toBe(false);
    expect(shouldLoadMasterOutline(null)).toBe(false);
    expect(shouldLoadVolumeOutline('approved')).toBe(true);
    expect(shouldLoadVolumeOutline('pending_approval')).toBe(false);
    expect(shouldLoadVolumeOutline(null)).toBe(false);
    expect(shouldLoadChapterOutline('approved')).toBe(true);
    expect(shouldLoadChapterOutline('rejected')).toBe(false);
    expect(shouldLoadChapterOutline(null)).toBe(false);
  });

  it('按钮只在 run waiting_approval + 候选 pending_approval 时出现', () => {
    expect(canDecideOutlineArtifact('waiting_approval', master())).toBe(true);
    expect(canDecideOutlineArtifact('waiting_approval', volume())).toBe(true);
    expect(canDecideOutlineArtifact('waiting_approval', chapter())).toBe(true);
    expect(canDecideOutlineArtifact('waiting_user', master())).toBe(false);
    expect(canDecideOutlineArtifact('running', master())).toBe(false);
    expect(canDecideOutlineArtifact('completed', master())).toBe(false);
    expect(canDecideOutlineArtifact('waiting_approval', master({ status: 'approved' }))).toBe(
      false,
    );
    expect(canDecideOutlineArtifact('waiting_approval', null)).toBe(false);
  });
});

describe('版本 / 来源 / 决策文案', () => {
  it('版本文案直接使用服务端 revision', () => {
    expect(outlineVersionText({ revisionNo: 2, currentRevision: 2 })).toBe('版本 v2 · revision 2');
  });

  it('来源文案分别指向直接上游版本', () => {
    expect(masterOutlineProvenanceText({ plotRevisionNo: 3 })).toBe('基于剧情版本 v3');
    expect(volumeOutlineProvenanceText({ masterOutlineRevisionNo: 4 })).toBe('基于全书结构版本 v4');
    expect(chapterOutlineProvenanceText({ volumeOutlineRevisionNo: 5 })).toBe(
      '基于分卷结构版本 v5',
    );
  });

  it('批准与退回提示不同', () => {
    expect(masterOutlineDecisionNotice('approved')).toContain('等待 Coordinator 生成分卷结构');
    expect(masterOutlineDecisionNotice('rejected')).toContain('等待重新生成');
    expect(volumeOutlineDecisionNotice('approved')).toContain('等待 Coordinator 生成章节结构');
    expect(volumeOutlineDecisionNotice('rejected')).toContain('等待重新生成');
    expect(chapterOutlineDecisionNotice('approved')).toContain('等待 Coordinator 结束本轮');
    expect(chapterOutlineDecisionNotice('rejected')).toContain('等待重新生成');
  });
});

describe('错误与旧响应判定', () => {
  it('404 / NOT_FOUND 视为还没有候选', () => {
    expect(isOutlineMissingError(new ApiError('NOVEL_ARTIFACT_NOT_FOUND', 404))).toBe(true);
    expect(isOutlineMissingError(new ApiError('NOT_FOUND', 404))).toBe(true);
    expect(isOutlineMissingError(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
    expect(isOutlineMissingError(new Error('x'))).toBe(false);
  });

  it('冲突类错误触发重读', () => {
    for (const code of [
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
      'NOVEL_ARTIFACT_DECISION_STALE',
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
      'NOVEL_RUN_VERSION_CONFLICT',
    ] as const) {
      expect(isOutlineDecisionConflict(new ApiError(code, 409))).toBe(true);
    }
    expect(isOutlineDecisionConflict(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
  });

  it('旧序号响应必须丢弃', () => {
    expect(isStaleOutlineResponse(1, 2)).toBe(true);
    expect(isStaleOutlineResponse(2, 2)).toBe(false);
  });
});

describe('依赖 id + revision 比较', () => {
  it('全书结构必须匹配当前 approved Plot', () => {
    const plot = { artifactId: '33333333-3333-4333-8333-333333333333', revisionNo: 1 };
    expect(matchesApprovedPlot(master(), plot)).toBe(true);
    expect(matchesApprovedPlot(master({ plotRevisionNo: 2 }), plot)).toBe(false);
    expect(
      matchesApprovedPlot(master({ plotArtifactId: '77777777-7777-4777-8777-777777777777' }), plot),
    ).toBe(false);
  });

  it('分卷结构必须匹配当前 approved 全书结构', () => {
    expect(matchesApprovedMaster(volume(), master())).toBe(true);
    expect(matchesApprovedMaster(volume({ masterOutlineRevisionNo: 2 }), master())).toBe(false);
    expect(
      matchesApprovedMaster(
        volume({ masterOutlineArtifactId: '77777777-7777-4777-8777-777777777777' }),
        master(),
      ),
    ).toBe(false);
  });

  it('章节结构必须匹配当前 approved 分卷结构', () => {
    expect(matchesApprovedVolume(chapter(), volume())).toBe(true);
    expect(matchesApprovedVolume(chapter({ volumeOutlineRevisionNo: 2 }), volume())).toBe(false);
    expect(
      matchesApprovedVolume(
        chapter({ volumeOutlineArtifactId: '77777777-7777-4777-8777-777777777777' }),
        volume(),
      ),
    ).toBe(false);
  });
});

describe('排序与人物名解析', () => {
  it('acts / volumes / chapters / scenes 按 ordinal 稳定排序', () => {
    const acts = [
      { ordinal: 3, title: 'c', purpose: 'p', conflict: 'c', turningPoint: 't', outcome: 'o' },
      { ordinal: 1, title: 'a', purpose: 'p', conflict: 'c', turningPoint: 't', outcome: 'o' },
      { ordinal: 2, title: 'b', purpose: 'p', conflict: 'c', turningPoint: 't', outcome: 'o' },
    ];
    expect(sortMasterOutlineActs(acts).map((act) => act.ordinal)).toEqual([1, 2, 3]);

    const volumes = [
      {
        ordinal: 2,
        title: 'b',
        purpose: 'p',
        coreConflict: 'c',
        escalation: 'e',
        climax: 'c',
        outcome: 'o',
        characterKeys: ['shen-yan'],
      },
      {
        ordinal: 1,
        title: 'a',
        purpose: 'p',
        coreConflict: 'c',
        escalation: 'e',
        climax: 'c',
        outcome: 'o',
        characterKeys: ['shen-yan'],
      },
    ];
    expect(sortVolumeOutlineVolumes(volumes).map((item) => item.ordinal)).toEqual([1, 2]);

    const chapters = [
      {
        volumeOrdinal: 2,
        chapters: [
          {
            chapterNo: 4,
            title: 'd',
            goal: 'g',
            coreConflict: 'c',
            scenes: [],
            outcome: 'o',
            foreshadowing: [],
            characterKeys: ['shen-yan'],
          },
          {
            chapterNo: 3,
            title: 'c',
            goal: 'g',
            coreConflict: 'c',
            scenes: [],
            outcome: 'o',
            foreshadowing: [],
            characterKeys: ['shen-yan'],
          },
        ],
      },
      { volumeOrdinal: 1, chapters: [] },
    ];
    const sorted = sortChapterOutlineVolumes(chapters);
    expect(sorted.map((item) => item.volumeOrdinal)).toEqual([1, 2]);
    expect(sorted[1]?.chapters.map((item) => item.chapterNo)).toEqual([3, 4]);

    expect(
      sortChapterOutlineScenes([
        { ordinal: 2, goal: 'g', conflict: 'c', outcome: 'o' },
        { ordinal: 1, goal: 'g', conflict: 'c', outcome: 'o' },
      ]).map((scene) => scene.ordinal),
    ).toEqual([1, 2]);
  });

  it('人物名解析命中当前 Characters，未知 key 使用固定回退', () => {
    const characters = [
      { characterKey: 'shen-yan', name: '沈砚' },
      { characterKey: 'gu-heng', name: '顾衡' },
    ] as unknown as readonly ChapterCharacter[];
    expect(resolveOutlineCharacterName('shen-yan', characters)).toBe('沈砚');
    expect(resolveOutlineCharacterName('removed-character', characters)).toBe(
      UNKNOWN_OUTLINE_CHARACTER_NAME,
    );
  });
});

describe('页面渲染安全', () => {
  it('页面不使用 dangerouslySetInnerHTML（去掉注释后检查）', () => {
    const source = readFileSync(resolve(process.cwd(), 'app/novel-runs/[runId]/page.tsx'), 'utf8');
    const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(withoutComments).not.toContain('dangerouslySetInnerHTML');
  });
});
