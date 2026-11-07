/**
 * Characters Agent 专用 MockProvider（C1-B-B2-A）。
 *
 * 默认输出一份完整、非空、确定性的人物候选；不联网、不读 Key、不读系统时钟，
 * 也不复制作者原文或上游已批准候选。调用方可以注入固定延迟以验证并发 / fence。
 */

import type { ModelProvider } from '../model-types.js';
import { MockProvider } from '../providers/mock.js';
import type { NovelCharactersOutput } from './characters-agent.js';

/** Characters Mock 的默认输出。 */
export const NOVEL_CHARACTERS_MOCK_OUTPUT = {
  characters: [
    {
      characterKey: 'shen-yan',
      name: '沈砚',
      role: 'protagonist',
      identity: '长夜灯塔的年轻守灯人，出身旧港没落船家。',
      appearance: '常年被盐雾吹得嘴唇干裂，左手有一道旧灯油烫伤。',
      personality: ['克制', '固执', '对承诺近乎偏执', '在亲近的人面前笨拙'],
      coreGoal: '在下一场雾潮前找回被抹去的旧港航路记录。',
      motivation: '他不愿再让一个名字因为沉默而彻底消失。',
      innerConflict: '公开真相会让唯一信任他的同伴失去容身之处。',
      secret: '他曾亲手抹去自己的姓氏，以换取进入灯塔的资格。',
      growthArc: '从独自守灯，到学会把真相交给愿意共同承担的人。',
      relationships: [
        {
          targetKey: 'gu-heng',
          relation: '旧友与谈判对手',
          tension: '两人都需要同一份航海日志，却都不能先开口。',
        },
        {
          targetKey: 'lan-xi',
          relation: '互相试探的同行者',
          tension: '沈砚隐瞒的秘密正是蓝汐一直在找的答案。',
        },
      ],
    },
    {
      characterKey: 'gu-heng',
      name: '顾衡',
      role: 'antagonist',
      identity: '归墟商盟少东家，掌握港口大半的航运与抵押。',
      appearance: '衣着整洁，右手总戴着一枚从不取下的旧铜戒。',
      personality: ['精明', '耐心', '讲究交换', '不肯承认软弱'],
      coreGoal: '保住商盟在雾潮后的航运垄断。',
      motivation: '他相信秩序只能靠可控的交换维持，而不是真相。',
      innerConflict: '他知道旧案另有隐情，却发现公开会先毁掉自己的家业。',
      secret: '那枚铜戒原本属于十九年前失踪的旧港领航员。',
      growthArc: '从把一切当作交易，到被迫承认有些代价无法结算。',
      relationships: [
        {
          targetKey: 'shen-yan',
          relation: '旧友与谈判对手',
          tension: '顾衡邀请沈砚合作，同时准备好在必要时牺牲他。',
        },
        {
          targetKey: 'lan-xi',
          relation: '雇主与拾荒者',
          tension: '顾衡需要蓝汐的旧物，却不愿让她接触商盟账册。',
        },
      ],
    },
    {
      characterKey: 'lan-xi',
      name: '蓝汐',
      role: 'supporting',
      identity: '雾潮拾荒者，靠打捞旧港遗物换取通行许可。',
      appearance: '总背着一只缝补多次的旧网袋，袖口沾着盐渍。',
      personality: ['直接', '护短', '记性极好', '不轻易相信承诺'],
      coreGoal: '找到能证明母亲身份的旧物，换回一个正式名字。',
      motivation: '她不想再做没有来历的人。',
      innerConflict: '她要找的证物会同时伤害沈砚和顾衡。',
      secret: null,
      growthArc: '从只为自己找回名字，到愿意为别人保存记忆。',
      relationships: [
        {
          targetKey: 'shen-yan',
          relation: '互相试探的同行者',
          tension: '她越接近真相，越发现沈砚的沉默并非冷漠。',
        },
        {
          targetKey: 'gu-heng',
          relation: '雇主与拾荒者',
          tension: '她手里的旧物正是顾衡最不愿被人看到的东西。',
        },
      ],
    },
  ],
} as const satisfies NovelCharactersOutput;

export interface NovelCharactersMockOptions {
  /** 固定延迟（毫秒），默认 0。 */
  readonly latencyMs?: number;
}

/** 创建 Characters Agent 专用 Mock Provider。 */
export function createNovelCharactersMockProvider(
  options: NovelCharactersMockOptions = {},
): ModelProvider {
  return new MockProvider({
    json: NOVEL_CHARACTERS_MOCK_OUTPUT,
    latencyMs: options.latencyMs ?? 0,
  });
}
