/**
 * C1-B-B3-C：Plot 候选展示 / 交互策略单测。
 *
 * 覆盖：状态文案、等待态、版本与人物来源文案、按钮双门禁、
 * 冲突 / 404 / 旧响应判定、转折稳定排序、人物名解析与未知回退、
 * Characters 依赖比较，以及页面无 `dangerouslySetInnerHTML`。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ApiError,
  type ChapterCharacter,
  type ChapterPlotArtifact,
  type ChapterPlotContent,
} from '../src/lib/api.js';
import {
  PLOT_WAITING_NOTICE,
  UNKNOWN_PLOT_CHARACTER_NAME,
  canDecidePlotArtifact,
  isPlotDecisionConflict,
  isPlotMissingError,
  isStalePlotResponse,
  matchesApprovedCharacters,
  plotCharactersProvenanceText,
  plotDecisionNotice,
  plotStatusLabel,
  plotStatusNotice,
  plotVersionText,
  resolvePlotCharacterName,
  shouldLoadPlotArtifact,
  sortPlotTurningPoints,
} from '../src/lib/novel-plot-view.js';

const CHARACTERS: readonly ChapterCharacter[] = [
  {
    characterKey: 'shen-yan',
    name: '沈砚',
    role: 'protagonist',
    identity: '守灯人',
    appearance: '旧伤',
    personality: ['克制', '固执'],
    coreGoal: '找回航路记录',
    motivation: '不愿名字消失',
    innerConflict: '真相与同伴',
    secret: '抹去自己的姓氏',
    growthArc: '学会共同承担',
    relationships: [],
  },
  {
    characterKey: 'gu-heng',
    name: '顾衡',
    role: 'antagonist',
    identity: '谈判者',
    appearance: '沉稳',
    personality: ['冷静', '算计'],
    coreGoal: '拿到日志',
    motivation: '自保',
    innerConflict: '信任',
    secret: null,
    growthArc: '放下控制',
    relationships: [],
  },
];

function content(): ChapterPlotContent {
  return {
    premise: '前提',
    centralConflict: '冲突',
    stakes: '赌注',
    turningPoints: [
      {
        ordinal: 2,
        title: '第二转折',
        description: '描述二',
        characterKeys: ['gu-heng'],
        intendedChange: '改变二',
      },
      {
        ordinal: 1,
        title: '第一转折',
        description: '描述一',
        characterKeys: ['shen-yan'],
        intendedChange: '改变一',
      },
      {
        ordinal: 3,
        title: '第三转折',
        description: '描述三',
        characterKeys: ['shen-yan', 'gu-heng'],
        intendedChange: '改变三',
      },
    ],
    climax: '高潮',
    resolution: '收束',
    subplots: [],
    foreshadowing: [],
    openQuestions: [],
  };
}

function artifact(overrides: Partial<ChapterPlotArtifact> = {}): ChapterPlotArtifact {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 2,
    revisionNo: 2,
    schemaVersion: 'plot@1.0.0',
    content: content(),
    sourceAgent: 'novel.plot',
    sourceAgentVersion: '1.0.0',
    charactersArtifactId: '55555555-5555-4555-8555-555555555555',
    charactersRevisionNo: 1,
    decision: null,
    ...overrides,
  };
}

describe('plotStatusLabel / plotStatusNotice', () => {
  it('四状态各返回稳定中文文案', () => {
    expect(plotStatusLabel('draft')).toContain('已生成');
    expect(plotStatusLabel('pending_approval')).toBe('待你确认 Plot 候选');
    expect(plotStatusLabel('approved')).toBe('Plot 候选已确认');
    expect(plotStatusLabel('rejected')).toContain('退回');

    expect(plotStatusNotice('draft')).toContain('确认阶段');
    expect(plotStatusNotice('pending_approval')).toContain('批准');
    expect(plotStatusNotice('approved')).toContain('已记录');
    expect(plotStatusNotice('rejected')).toContain('重新生成');
  });

  it('等待态不是虚构候选', () => {
    expect(PLOT_WAITING_NOTICE).toContain('人物候选');
    expect(PLOT_WAITING_NOTICE).not.toContain('灯塔');
  });
});

describe('shouldLoadPlotArtifact', () => {
  it('只有人物 approved 才应请求 Plot', () => {
    expect(shouldLoadPlotArtifact('approved')).toBe(true);
    expect(shouldLoadPlotArtifact('draft')).toBe(false);
    expect(shouldLoadPlotArtifact('pending_approval')).toBe(false);
    expect(shouldLoadPlotArtifact('rejected')).toBe(false);
    expect(shouldLoadPlotArtifact(null)).toBe(false);
  });
});

describe('canDecidePlotArtifact', () => {
  it('必须同时满足 run waiting_approval 与候选 pending_approval', () => {
    expect(canDecidePlotArtifact('waiting_approval', artifact())).toBe(true);
    expect(canDecidePlotArtifact('waiting_approval', artifact({ status: 'draft' }))).toBe(false);
    expect(canDecidePlotArtifact('waiting_approval', artifact({ status: 'approved' }))).toBe(false);
    expect(canDecidePlotArtifact('waiting_approval', null)).toBe(false);
    expect(canDecidePlotArtifact('running', artifact())).toBe(false);
    expect(canDecidePlotArtifact('completed', artifact())).toBe(false);
  });
});

describe('版本 / 来源 / 决定提示', () => {
  it('版本文案直接使用服务端 revision', () => {
    expect(plotVersionText(artifact())).toBe('版本 v2 · revision 2');
  });

  it('来源文案只引用已批准人物版本', () => {
    expect(plotCharactersProvenanceText(artifact())).toBe('基于人物候选版本 v1');
  });

  it('决定提示区分批准与退回', () => {
    expect(plotDecisionNotice('approved')).toContain('已批准');
    expect(plotDecisionNotice('rejected')).toContain('已退回');
  });
});

describe('转折排序', () => {
  it('按 ordinal 升序且不修改原数组', () => {
    const input = content().turningPoints;
    const sorted = sortPlotTurningPoints(input);
    expect(sorted.map((point) => point.ordinal)).toEqual([1, 2, 3]);
    expect(input.map((point) => point.ordinal)).toEqual([2, 1, 3]);
  });
});

describe('人物名解析', () => {
  it('candidate 内解析为人物名，未知 key 安全回退', () => {
    expect(resolvePlotCharacterName('shen-yan', CHARACTERS)).toBe('沈砚');
    expect(resolvePlotCharacterName('gu-heng', CHARACTERS)).toBe('顾衡');
    expect(resolvePlotCharacterName('removed-character', CHARACTERS)).toBe('未知角色');
    expect(resolvePlotCharacterName('<script>', CHARACTERS)).toBe('未知角色');
    expect(UNKNOWN_PLOT_CHARACTER_NAME).toBe('未知角色');
  });
});

describe('matchesApprovedCharacters', () => {
  it('必须同时匹配 artifactId 与 revisionNo', () => {
    const characters = {
      artifactId: '55555555-5555-4555-8555-555555555555',
      revisionNo: 1,
    };
    expect(matchesApprovedCharacters(artifact(), characters)).toBe(true);
    // 同一 artifactId 的旧 revision 不能通过。
    expect(matchesApprovedCharacters(artifact({ charactersRevisionNo: 2 }), characters)).toBe(
      false,
    );
    expect(
      matchesApprovedCharacters(
        artifact({ charactersArtifactId: '66666666-6666-4666-8666-666666666666' }),
        characters,
      ),
    ).toBe(false);
  });
});

describe('错误与旧响应判定', () => {
  it('404 / NOT_FOUND 视为还没有候选', () => {
    expect(isPlotMissingError(new ApiError('NOVEL_ARTIFACT_NOT_FOUND', 404))).toBe(true);
    expect(isPlotMissingError(new ApiError('NOT_FOUND', 404))).toBe(true);
    expect(isPlotMissingError(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
    expect(isPlotMissingError(new Error('x'))).toBe(false);
  });

  it('冲突类错误触发重读', () => {
    for (const code of [
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
      'NOVEL_ARTIFACT_DECISION_STALE',
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
      'NOVEL_RUN_VERSION_CONFLICT',
    ] as const) {
      expect(isPlotDecisionConflict(new ApiError(code, 409))).toBe(true);
    }
    expect(isPlotDecisionConflict(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
  });

  it('旧序号响应必须丢弃', () => {
    expect(isStalePlotResponse(1, 2)).toBe(true);
    expect(isStalePlotResponse(2, 2)).toBe(false);
  });
});

describe('页面渲染安全', () => {
  it('页面不使用 dangerouslySetInnerHTML（去掉注释后检查）', () => {
    const source = readFileSync(resolve(process.cwd(), 'app/novel-runs/[runId]/page.tsx'), 'utf8');
    const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(withoutComments).not.toContain('dangerouslySetInnerHTML');
  });
});
