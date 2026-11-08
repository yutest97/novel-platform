/**
 * C1-B-B2-C：人物候选展示 / 交互策略单测。
 *
 * 覆盖：状态与角色标签、版本与世界观来源文案、按钮双门禁、
 * 关系目标解析与未知回退、secret 回退、World 依赖比较、
 * 冲突 / 404 判定、旧响应判定，以及页面无 `dangerouslySetInnerHTML`。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { ApiError, type ChapterCharacter, type ChapterCharactersArtifact } from '../src/lib/api.js';
import {
  CHARACTERS_WAITING_NOTICE,
  UNKNOWN_CHARACTER_NAME,
  canDecideCharactersArtifact,
  characterRoleLabel,
  characterSecretText,
  charactersDecisionNotice,
  charactersStatusLabel,
  charactersStatusNotice,
  charactersVersionText,
  charactersWorldProvenanceText,
  isCharactersDecisionConflict,
  isCharactersMissingError,
  isStaleCharactersResponse,
  matchesApprovedWorld,
  resolveRelationshipTargetName,
  shouldLoadCharactersArtifact,
} from '../src/lib/novel-characters-view.js';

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
    relationships: [
      { targetKey: 'gu-heng', relation: '旧友', tension: '同一份日志' },
      { targetKey: 'not-in-list', relation: '陌生人', tension: '未知' },
    ],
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

function artifact(overrides: Partial<ChapterCharactersArtifact> = {}): ChapterCharactersArtifact {
  return {
    artifactId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    status: 'pending_approval',
    currentRevision: 2,
    revisionNo: 2,
    schemaVersion: 'characters@1.0.0',
    content: { characters: CHARACTERS },
    sourceAgent: 'novel.characters',
    sourceAgentVersion: '1.0.0',
    worldArtifactId: '33333333-3333-4333-8333-333333333333',
    worldRevisionNo: 1,
    decision: null,
    ...overrides,
  };
}

describe('charactersStatusLabel / charactersStatusNotice', () => {
  it('四状态各返回稳定中文文案', () => {
    expect(charactersStatusLabel('draft')).toContain('已生成');
    expect(charactersStatusLabel('pending_approval')).toBe('待你确认人物候选');
    expect(charactersStatusLabel('approved')).toBe('人物候选已确认');
    expect(charactersStatusLabel('rejected')).toContain('退回');

    expect(charactersStatusNotice('draft')).toContain('确认阶段');
    expect(charactersStatusNotice('pending_approval')).toContain('批准');
    expect(charactersStatusNotice('approved')).toContain('已记录');
    expect(charactersStatusNotice('rejected')).toContain('重新生成');
  });

  it('等待态不是虚构候选', () => {
    expect(CHARACTERS_WAITING_NOTICE).toContain('世界观');
    expect(CHARACTERS_WAITING_NOTICE).not.toContain('沈砚');
  });
});

describe('characterRoleLabel / secret 回退', () => {
  it('三种角色映射为中文', () => {
    expect(characterRoleLabel('protagonist')).toBe('主角');
    expect(characterRoleLabel('antagonist')).toBe('反派');
    expect(characterRoleLabel('supporting')).toBe('配角');
  });

  it('secret 缺失显示固定说明，存在则原样保留', () => {
    expect(characterSecretText(null)).toBe('未填写故事内秘密');
    expect(characterSecretText('秘密')).toBe('秘密');
  });
});

describe('关系目标解析', () => {
  it('同候选内解析为人物名', () => {
    expect(resolveRelationshipTargetName('gu-heng', CHARACTERS)).toBe('顾衡');
    expect(UNKNOWN_CHARACTER_NAME).toBe('未知角色');
  });

  it('未知 targetKey 回退为纯文本安全提示', () => {
    expect(resolveRelationshipTargetName('not-in-list', CHARACTERS)).toBe('未知角色');
    expect(resolveRelationshipTargetName('<script>', CHARACTERS)).toBe('未知角色');
  });
});

describe('shouldLoadCharactersArtifact', () => {
  it('只有世界观 approved 才应请求', () => {
    expect(shouldLoadCharactersArtifact('approved')).toBe(true);
    expect(shouldLoadCharactersArtifact('draft')).toBe(false);
    expect(shouldLoadCharactersArtifact('pending_approval')).toBe(false);
    expect(shouldLoadCharactersArtifact('rejected')).toBe(false);
    expect(shouldLoadCharactersArtifact(null)).toBe(false);
  });
});

describe('canDecideCharactersArtifact', () => {
  it('必须同时满足 run waiting_approval 与候选 pending_approval', () => {
    expect(canDecideCharactersArtifact('waiting_approval', artifact())).toBe(true);
    expect(canDecideCharactersArtifact('waiting_approval', artifact({ status: 'draft' }))).toBe(
      false,
    );
    expect(canDecideCharactersArtifact('waiting_approval', artifact({ status: 'approved' }))).toBe(
      false,
    );
    expect(canDecideCharactersArtifact('waiting_approval', null)).toBe(false);
    expect(canDecideCharactersArtifact('running', artifact())).toBe(false);
    expect(canDecideCharactersArtifact('completed', artifact())).toBe(false);
  });
});

describe('版本 / 来源 / 决定提示', () => {
  it('版本文案直接使用服务端 revision', () => {
    expect(charactersVersionText(artifact())).toBe('版本 v2 · revision 2');
  });

  it('来源文案只引用已批准世界观版本', () => {
    expect(charactersWorldProvenanceText(artifact())).toBe('基于世界观版本 v1');
  });

  it('决定提示区分批准与退回', () => {
    expect(charactersDecisionNotice('approved')).toContain('已批准');
    expect(charactersDecisionNotice('rejected')).toContain('已退回');
  });
});

describe('matchesApprovedWorld', () => {
  it('必须同时匹配 artifactId 与 revisionNo', () => {
    const world = {
      artifactId: '33333333-3333-4333-8333-333333333333',
      revisionNo: 1,
    };
    expect(matchesApprovedWorld(artifact(), world)).toBe(true);
    // 同一 artifactId 的旧 revision 不能通过。
    expect(matchesApprovedWorld(artifact({ worldRevisionNo: 2 }), world)).toBe(false);
    expect(
      matchesApprovedWorld(
        artifact({ worldArtifactId: '44444444-4444-4444-8444-444444444444' }),
        world,
      ),
    ).toBe(false);
  });
});

describe('错误与旧响应判定', () => {
  it('404 / NOT_FOUND 视为还没有候选', () => {
    expect(isCharactersMissingError(new ApiError('NOVEL_ARTIFACT_NOT_FOUND', 404))).toBe(true);
    expect(isCharactersMissingError(new ApiError('NOT_FOUND', 404))).toBe(true);
    expect(isCharactersMissingError(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
    expect(isCharactersMissingError(new Error('x'))).toBe(false);
  });

  it('冲突类错误触发重读', () => {
    for (const code of [
      'NOVEL_ARTIFACT_VERSION_CONFLICT',
      'NOVEL_ARTIFACT_DECISION_STALE',
      'NOVEL_ARTIFACT_ALREADY_DECIDED',
      'NOVEL_ARTIFACT_ALREADY_APPROVED',
      'NOVEL_RUN_VERSION_CONFLICT',
    ] as const) {
      expect(isCharactersDecisionConflict(new ApiError(code, 409))).toBe(true);
    }
    expect(isCharactersDecisionConflict(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
  });

  it('旧序号响应必须丢弃', () => {
    expect(isStaleCharactersResponse(1, 2)).toBe(true);
    expect(isStaleCharactersResponse(2, 2)).toBe(false);
  });
});

describe('页面渲染安全', () => {
  it('页面不使用 dangerouslySetInnerHTML（去掉注释后检查）', () => {
    const source = readFileSync(resolve(process.cwd(), 'app/novel-runs/[runId]/page.tsx'), 'utf8');
    const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(withoutComments).not.toContain('dangerouslySetInnerHTML');
  });
});
