/**
 * 确定性 Coordinator Mock Provider。
 *
 * 用途：无网络环境下的 Runtime / Worker / API / 页面联调与测试。
 *
 * 行为：
 * - 只读取结构化 input（requestText / latestAnswer / stateSummary / allowedTools）；
 * - 默认 `questions` 模式：没有回答时先问题材，随后按已补充数量追问，
 *   作者明确说"结束"等固定口令时返回 finish；
 * - 可选 `concept` 模式：无候选 → concept.generate；draft → request_approval；
 *   approved → finish；rejected → 重新生成；
 * - 可选 `world` 模式：在 concept 已批准后按 world 候选状态生成 / 送审 / 结束；
 * - 不读系统时钟、不访问数据库、不发网络请求，也不回显作者原文。
 */

import type { ModelJsonInput } from '../model-types.js';
import { MockProvider, type MockJsonValue } from '../providers/mock.js';
import type { NovelCoordinatorActionV1_2, NovelCoordinatorInput } from './coordinator-agent.js';

const FINISH_COMMANDS = new Set([
  '结束',
  '先到这里',
  '就到这里',
  '结束吧',
  '停止',
  '不用了',
  '到此为止',
  '没有了',
  '先到这里结束',
  '结束问答',
]);

const QUESTION_BY_COUNT = [
  {
    question: '你想写哪一种题材的小说？',
    options: ['东方玄幻', '都市异能', '悬疑推理', '自定义'],
    objective: '确定小说题材',
  },
  {
    question: '主角最核心的目标或困境是什么？',
    options: ['复仇成长', '守护他人', '查明真相', '自定义'],
    objective: '明确主角的核心目标',
  },
  {
    question: '主角最鲜明的性格或身份设定是什么？',
    options: ['冷静克制', '热血直接', '隐忍腹黑', '自定义'],
    objective: '明确主角设定',
  },
  {
    question: '你希望故事主要面向哪类目标读者？',
    options: ['男频读者', '女频读者', '泛读者', '自定义'],
    objective: '明确目标读者',
  },
  {
    question: '还需要补充关键设定吗？也可以直接结束问答。',
    options: ['想再补充一点', '先到这里结束'],
    objective: '确认是否继续补充设定',
  },
  {
    question: '你更偏好哪种叙事节奏？',
    options: ['快节奏强冲突', '稳健铺陈', '慢热氛围', '自定义'],
    objective: '明确叙事节奏',
  },
] as const;

export interface NovelCoordinatorMockOptions {
  /** 固定延迟（毫秒），默认 0。 */
  readonly latencyMs?: number;
  /** `questions`（默认）保持 C1-A 问答流程；`concept` 驱动 C1-B-A2 创意闭环；
   * `world` 在创意批准后驱动世界观候选闭环；`characters` 驱动 concept → world →
   * characters 全链闭环；`plot` 继续推进到 Plot 候选闭环；`outlines` 继续推进到
   * Master / Volume / Chapter 大纲候选闭环。 */
  readonly mode?: 'questions' | 'concept' | 'world' | 'characters' | 'plot' | 'outlines';
}

function normalizeCommand(text: string): string {
  return text.replace(/[\s，。！？!?、,.：:；;]/g, '');
}

function parseInput(input: ModelJsonInput): NovelCoordinatorInput | null {
  const user = input.messages.filter((message) => message.role === 'user').at(-1);
  if (user === undefined) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(user.content);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    return parsed as NovelCoordinatorInput;
  } catch {
    return null;
  }
}

function withInput(
  action: NovelCoordinatorActionV1_2['action'],
  tool: NovelCoordinatorActionV1_2['tool'],
  objective: string,
  input: NovelCoordinatorActionV1_2['input'],
  decisionSummary: string,
): NovelCoordinatorActionV1_2 {
  return { action, tool, objective, input, decisionSummary };
}

function askUser(action: {
  readonly question: string;
  readonly options: readonly string[];
  readonly objective: string;
  readonly decisionSummary: string;
}): NovelCoordinatorActionV1_2 {
  return withInput(
    'ask_user',
    'ask_user',
    action.objective,
    {
      question: action.question,
      options: [...action.options],
      finishReason: null,
      focus: null,
      artifactId: null,
      revisionNo: null,
    },
    action.decisionSummary,
  );
}

function questionsActionFor(input: NovelCoordinatorInput | null): NovelCoordinatorActionV1_2 {
  const latestAnswer =
    input !== null && typeof input.latestAnswer === 'string' && input.latestAnswer.trim() !== ''
      ? input.latestAnswer
      : null;
  const knownFacts =
    input !== null && Array.isArray(input.stateSummary?.knownFacts)
      ? input.stateSummary.knownFacts
      : [];

  if (latestAnswer !== null && FINISH_COMMANDS.has(normalizeCommand(latestAnswer))) {
    return withInput(
      'finish',
      'finish',
      '结束本轮创作问答',
      {
        question: null,
        options: [],
        finishReason: 'author_requested_finish',
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      // 只使用固定安全文案与结构化计数，绝不回显作者原文。
      knownFacts.length === 0
        ? '作者明确要求结束问答。'
        : `作者明确要求结束问答。已有 ${knownFacts.length} 条补充事实。`,
    );
  }

  const answeredCount = knownFacts.length + (latestAnswer === null ? 0 : 1);
  const selected =
    QUESTION_BY_COUNT[Math.min(answeredCount, QUESTION_BY_COUNT.length - 1)] ??
    QUESTION_BY_COUNT[0];

  return askUser({
    ...selected,
    decisionSummary:
      latestAnswer === null
        ? '作者刚描述创作目标，先确认题材方向。'
        : `已收到 ${answeredCount} 条作者补充，继续确认下一步关键信息。`,
  });
}

function conceptActionFor(input: NovelCoordinatorInput | null): NovelCoordinatorActionV1_2 {
  const artifact = input?.stateSummary?.conceptArtifact ?? null;
  const allowedTools = input?.allowedTools ?? [];

  if (artifact === null) {
    if (allowedTools.includes('concept.generate')) {
      return withInput(
        'call_tool',
        'concept.generate',
        '生成故事创意候选',
        {
          question: null,
          options: [],
          finishReason: null,
          focus: null,
          artifactId: null,
          revisionNo: null,
        },
        '基础创作信息已足够，先生成创意候选。',
      );
    }
    return askUser({
      question: '你希望先补充哪一类创作信息？',
      options: ['主角目标', '世界观规则', '目标读者', '先到这里结束'],
      objective: '补充基础创作信息',
      decisionSummary: '当前还不能生成候选，先确认创作重点。',
    });
  }

  if (artifact.status === 'draft' && allowedTools.includes('artifact.request_approval')) {
    return withInput(
      'request_approval',
      'artifact.request_approval',
      '确认故事创意候选',
      {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: artifact.artifactId,
        revisionNo: artifact.revisionNo,
      },
      '创意候选已生成，进入作者确认。',
    );
  }

  if (artifact.status === 'approved') {
    return withInput(
      'finish',
      'finish',
      '结束创意准备',
      {
        question: null,
        options: [],
        finishReason: 'concept_approved',
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      '作者已确认创意候选，本轮创意准备完成。',
    );
  }

  if (allowedTools.includes('concept.generate')) {
    return withInput(
      'call_tool',
      'concept.generate',
      '重做故事创意候选',
      {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      '作者未采纳上一版候选，重新生成一版。',
    );
  }

  return askUser({
    question: '当前候选还需要调整哪一部分？',
    options: ['核心冲突', '人物目标', '故事卖点', '先到这里结束'],
    objective: '确认候选调整方向',
    decisionSummary: '候选已记录，等待作者进一步说明。',
  });
}

/**
 * `world` 模式：确定性顺序。
 *
 * 1. 无 concept → concept.generate；
 * 2. concept draft → 请求 concept 确认；
 * 3. concept approved、无 world → world.generate；
 * 4. world draft → 请求 world 确认；
 * 5. world approved → finish；
 * 6. concept / world rejected → 只重做对应类型。
 */
function worldActionFor(input: NovelCoordinatorInput | null): NovelCoordinatorActionV1_2 {
  const concept = input?.stateSummary?.conceptArtifact ?? null;
  const world = input?.stateSummary?.worldArtifact ?? null;
  const allowedTools = input?.allowedTools ?? [];

  const requestApproval = (
    artifact: { readonly artifactId: string; readonly revisionNo: number },
    objective: string,
    decisionSummary: string,
  ): NovelCoordinatorActionV1_2 =>
    withInput(
      'request_approval',
      'artifact.request_approval',
      objective,
      {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: artifact.artifactId,
        revisionNo: artifact.revisionNo,
      },
      decisionSummary,
    );

  const generate = (
    tool: 'concept.generate' | 'world.generate',
    objective: string,
    decisionSummary: string,
  ): NovelCoordinatorActionV1_2 =>
    withInput(
      'call_tool',
      tool,
      objective,
      {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      decisionSummary,
    );

  const finish = (reason: string, decisionSummary: string): NovelCoordinatorActionV1_2 =>
    withInput(
      'finish',
      'finish',
      '结束本轮创作准备',
      {
        question: null,
        options: [],
        finishReason: reason,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      decisionSummary,
    );

  if (concept === null) {
    return allowedTools.includes('concept.generate')
      ? generate('concept.generate', '生成故事创意候选', '基础创作信息已足够，先生成创意候选。')
      : askUser({
          question: '你希望先补充哪一类创作信息？',
          options: ['主角目标', '世界观规则', '目标读者', '先到这里结束'],
          objective: '补充基础创作信息',
          decisionSummary: '当前还不能生成候选，先确认创作重点。',
        });
  }

  if (concept.status === 'draft' && allowedTools.includes('artifact.request_approval')) {
    return requestApproval(concept, '确认故事创意候选', '创意候选已生成，进入作者确认。');
  }

  if (concept.status === 'rejected' && allowedTools.includes('concept.generate')) {
    return generate('concept.generate', '重做故事创意候选', '作者未采纳上一版创意，重新生成一版。');
  }

  if (concept.status === 'approved') {
    if (world === null) {
      return allowedTools.includes('world.generate')
        ? generate('world.generate', '生成世界观候选', '创意已批准，开始生成世界观规则候选。')
        : askUser({
            question: '你希望世界观优先补充哪一部分？',
            options: ['世界规则', '势力格局', '力量体系', '先到这里结束'],
            objective: '补充世界观重点',
            decisionSummary: '创意已批准，先确认世界观重点。',
          });
    }
    if (world.status === 'draft' && allowedTools.includes('artifact.request_approval')) {
      return requestApproval(world, '确认世界观候选', '世界观候选已生成，进入作者确认。');
    }
    if (world.status === 'rejected' && allowedTools.includes('world.generate')) {
      return generate('world.generate', '重做世界观候选', '作者未采纳上一版世界观，重新生成一版。');
    }
    if (world.status === 'approved') {
      return finish('world_approved', '世界创意均已由作者确认，本轮准备完成。');
    }
  }

  return askUser({
    question: '当前候选还需要调整哪一部分？',
    options: ['核心冲突', '世界规则', '力量体系', '先到这里结束'],
    objective: '确认候选调整方向',
    decisionSummary: '候选已记录，等待作者进一步说明。',
  });
}

/**
 * `characters` 模式：确定性驱动 concept → world → characters 全链。
 *
 * 1. 无 concept → concept.generate；
 * 2. concept draft → 请求 concept 确认；
 * 3. concept approved、无 world → world.generate；
 * 4. world draft → 请求 world 确认；
 * 5. world approved、无 characters → characters.generate；
 * 6. characters draft → 请求 characters 确认；
 * 7. characters approved → finish；
 * 8. 任一类型 rejected → 只重做对应类型。
 */
function charactersActionFor(input: NovelCoordinatorInput | null): NovelCoordinatorActionV1_2 {
  const concept = input?.stateSummary?.conceptArtifact ?? null;
  const world = input?.stateSummary?.worldArtifact ?? null;
  const characters = input?.stateSummary?.charactersArtifact ?? null;
  const allowedTools = input?.allowedTools ?? [];

  const requestApproval = (
    artifact: { readonly artifactId: string; readonly revisionNo: number },
    objective: string,
    decisionSummary: string,
  ): NovelCoordinatorActionV1_2 =>
    withInput(
      'request_approval',
      'artifact.request_approval',
      objective,
      {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: artifact.artifactId,
        revisionNo: artifact.revisionNo,
      },
      decisionSummary,
    );

  const generate = (
    tool: 'concept.generate' | 'world.generate' | 'characters.generate',
    objective: string,
    decisionSummary: string,
  ): NovelCoordinatorActionV1_2 =>
    withInput(
      'call_tool',
      tool,
      objective,
      {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      decisionSummary,
    );

  const finish = (reason: string, decisionSummary: string): NovelCoordinatorActionV1_2 =>
    withInput(
      'finish',
      'finish',
      '结束本轮创作准备',
      {
        question: null,
        options: [],
        finishReason: reason,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      decisionSummary,
    );

  if (concept === null) {
    return allowedTools.includes('concept.generate')
      ? generate('concept.generate', '生成故事创意候选', '基础创作信息已足够，先生成创意候选。')
      : askUser({
          question: '你希望先补充哪一类创作信息？',
          options: ['主角目标', '世界观规则', '目标读者', '先到这里结束'],
          objective: '补充基础创作信息',
          decisionSummary: '当前还不能生成候选，先确认创作重点。',
        });
  }

  if (concept.status === 'draft' && allowedTools.includes('artifact.request_approval')) {
    return requestApproval(concept, '确认故事创意候选', '创意候选已生成，进入作者确认。');
  }

  if (concept.status === 'rejected' && allowedTools.includes('concept.generate')) {
    return generate('concept.generate', '重做故事创意候选', '作者未采纳上一版创意，重新生成一版。');
  }

  if (concept.status === 'approved') {
    if (world === null) {
      return allowedTools.includes('world.generate')
        ? generate('world.generate', '生成世界观候选', '创意已批准，开始生成世界观规则候选。')
        : askUser({
            question: '你希望世界观优先补充哪一部分？',
            options: ['世界规则', '势力格局', '力量体系', '先到这里结束'],
            objective: '补充世界观重点',
            decisionSummary: '创意已批准，先确认世界观重点。',
          });
    }
    if (world.status === 'draft' && allowedTools.includes('artifact.request_approval')) {
      return requestApproval(world, '确认世界观候选', '世界观候选已生成，进入作者确认。');
    }
    if (world.status === 'rejected' && allowedTools.includes('world.generate')) {
      return generate('world.generate', '重做世界观候选', '作者未采纳上一版世界观，重新生成一版。');
    }
    if (world.status === 'approved') {
      if (characters === null) {
        return allowedTools.includes('characters.generate')
          ? generate('characters.generate', '生成人物候选', '世界观已批准，开始生成人物候选。')
          : askUser({
              question: '你希望人物设定优先补充哪一部分？',
              options: ['主角阵容', '关系网络', '成长弧线', '先到这里结束'],
              objective: '补充人物设定重点',
              decisionSummary: '世界观已批准，先确认人物设定重点。',
            });
      }
      if (characters.status === 'draft' && allowedTools.includes('artifact.request_approval')) {
        return requestApproval(characters, '确认人物候选', '人物候选已生成，进入作者确认。');
      }
      if (characters.status === 'rejected' && allowedTools.includes('characters.generate')) {
        return generate(
          'characters.generate',
          '重做人物候选',
          '作者未采纳上一版人物，重新生成一版。',
        );
      }
      if (characters.status === 'approved') {
        return finish('characters_approved', '创意、世界观与人物均已由作者确认，本轮准备完成。');
      }
    }
  }

  return askUser({
    question: '当前候选还需要调整哪一部分？',
    options: ['核心冲突', '世界规则', '人物设定', '先到这里结束'],
    objective: '确认候选调整方向',
    decisionSummary: '候选已记录，等待作者进一步说明。',
  });
}

/**
 * `plot` 模式：确定性驱动 concept → world → characters → plot 全链。
 *
 * 1. 前置链（concept / world / characters）沿用 characters 模式顺序；
 * 2. characters approved、无 plot → plot.generate；
 * 3. plot draft → 请求 plot 确认；
 * 4. plot rejected → 只重做 plot；
 * 5. plot approved → finish；
 * 6. 任一前置类型 rejected → 只重做对应类型（由 characters 模式处理）。
 */
function plotActionFor(input: NovelCoordinatorInput | null): NovelCoordinatorActionV1_2 {
  const concept = input?.stateSummary?.conceptArtifact ?? null;
  const world = input?.stateSummary?.worldArtifact ?? null;
  const characters = input?.stateSummary?.charactersArtifact ?? null;
  const plot = input?.stateSummary?.plotArtifact ?? null;
  const allowedTools = input?.allowedTools ?? [];

  const upstreamReady =
    concept?.status === 'approved' &&
    world?.status === 'approved' &&
    characters?.status === 'approved';
  if (!upstreamReady) {
    return charactersActionFor(input);
  }

  const generate = (objective: string, decisionSummary: string): NovelCoordinatorActionV1_2 =>
    withInput(
      'call_tool',
      'plot.generate',
      objective,
      {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      decisionSummary,
    );

  const requestApproval = (
    artifact: { readonly artifactId: string; readonly revisionNo: number },
    objective: string,
    decisionSummary: string,
  ): NovelCoordinatorActionV1_2 =>
    withInput(
      'request_approval',
      'artifact.request_approval',
      objective,
      {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: artifact.artifactId,
        revisionNo: artifact.revisionNo,
      },
      decisionSummary,
    );

  const finish = (reason: string, decisionSummary: string): NovelCoordinatorActionV1_2 =>
    withInput(
      'finish',
      'finish',
      '结束本轮创作准备',
      {
        question: null,
        options: [],
        finishReason: reason,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      decisionSummary,
    );

  if (plot === null) {
    return allowedTools.includes('plot.generate')
      ? generate('生成 Plot 候选', '人物已批准，开始生成主线 / 支线 / 伏笔候选。')
      : askUser({
          question: '你希望剧情结构优先补充哪一部分？',
          options: ['主线冲突', '支线关系', '伏笔回收', '先到这里结束'],
          objective: '补充剧情结构重点',
          decisionSummary: '人物已批准，先确认剧情结构重点。',
        });
  }
  if (plot.status === 'draft' && allowedTools.includes('artifact.request_approval')) {
    return requestApproval(plot, '确认 Plot 候选', 'Plot 候选已生成，进入作者确认。');
  }
  if (plot.status === 'rejected' && allowedTools.includes('plot.generate')) {
    return generate('重做 Plot 候选', '作者未采纳上一版 Plot，重新生成一版。');
  }
  if (plot.status === 'approved') {
    return finish('plot_approved', '创意、世界观、人物与 Plot 均已由作者确认，本轮准备完成。');
  }

  return askUser({
    question: '当前剧情候选还需要调整哪一部分？',
    options: ['主线冲突', '支线关系', '伏笔回收', '先到这里结束'],
    objective: '确认剧情候选调整方向',
    decisionSummary: '剧情候选已记录，等待作者进一步说明。',
  });
}

/**
 * `outlines` 模式：确定性驱动 concept → world → characters → plot →
 * master_outline → volume_outline → chapter_outline 全链。
 *
 * 1. 前置链（concept / world / characters / plot）沿用 plot 模式顺序；
 * 2. plot approved、无 master → outline.master.generate；
 * 3. master draft → 请求确认；approved 后进入 volume；
 * 4. volume draft → 请求确认；approved 后进入 chapter；
 * 5. chapter draft → 请求确认；chapter approved → finish；
 * 6. 任一层 rejected → 只重做该层。
 */
function outlinesActionFor(input: NovelCoordinatorInput | null): NovelCoordinatorActionV1_2 {
  const concept = input?.stateSummary?.conceptArtifact ?? null;
  const world = input?.stateSummary?.worldArtifact ?? null;
  const characters = input?.stateSummary?.charactersArtifact ?? null;
  const plot = input?.stateSummary?.plotArtifact ?? null;
  const master = input?.stateSummary?.masterOutlineArtifact ?? null;
  const volume = input?.stateSummary?.volumeOutlineArtifact ?? null;
  const chapter = input?.stateSummary?.chapterOutlineArtifact ?? null;
  const allowedTools = input?.allowedTools ?? [];

  const upstreamReady =
    concept?.status === 'approved' &&
    world?.status === 'approved' &&
    characters?.status === 'approved' &&
    plot?.status === 'approved';
  if (!upstreamReady) {
    return plotActionFor(input);
  }

  const generate = (
    tool: 'outline.master.generate' | 'outline.volume.generate' | 'outline.chapter.generate',
    objective: string,
    decisionSummary: string,
  ): NovelCoordinatorActionV1_2 =>
    withInput(
      'call_tool',
      tool,
      objective,
      {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      decisionSummary,
    );

  const requestApproval = (
    artifact: { readonly artifactId: string; readonly revisionNo: number },
    objective: string,
    decisionSummary: string,
  ): NovelCoordinatorActionV1_2 =>
    withInput(
      'request_approval',
      'artifact.request_approval',
      objective,
      {
        question: null,
        options: [],
        finishReason: null,
        focus: null,
        artifactId: artifact.artifactId,
        revisionNo: artifact.revisionNo,
      },
      decisionSummary,
    );

  const finish = (reason: string, decisionSummary: string): NovelCoordinatorActionV1_2 =>
    withInput(
      'finish',
      'finish',
      '结束本轮创作准备',
      {
        question: null,
        options: [],
        finishReason: reason,
        focus: null,
        artifactId: null,
        revisionNo: null,
      },
      decisionSummary,
    );

  if (master === null) {
    return allowedTools.includes('outline.master.generate')
      ? generate(
          'outline.master.generate',
          '生成全书大纲候选',
          'Plot 已批准，开始生成全书大纲候选。',
        )
      : askUser({
          question: '你希望全书大纲优先补充哪一部分？',
          options: ['整体结构', '主线推进', '卷章节奏', '先到这里结束'],
          objective: '补充全书结构重点',
          decisionSummary: 'Plot 已批准，先确认全书结构重点。',
        });
  }
  if (master.status === 'draft' && allowedTools.includes('artifact.request_approval')) {
    return requestApproval(master, '确认全书大纲候选', '全书大纲候选已生成，进入作者确认。');
  }
  if (master.status === 'rejected' && allowedTools.includes('outline.master.generate')) {
    return generate(
      'outline.master.generate',
      '重做全书大纲候选',
      '作者未采纳上一版全书大纲，重新生成一版。',
    );
  }
  if (master.status === 'approved') {
    if (volume === null) {
      return allowedTools.includes('outline.volume.generate')
        ? generate(
            'outline.volume.generate',
            '生成分卷大纲候选',
            '全书大纲已批准，开始生成分卷大纲候选。',
          )
        : askUser({
            question: '你希望分卷大纲优先补充哪一部分？',
            options: ['卷目标', '卷冲突', '卷末钩子', '先到这里结束'],
            objective: '补充分卷结构重点',
            decisionSummary: '全书大纲已批准，先确认分卷结构重点。',
          });
    }
    if (volume.status === 'draft' && allowedTools.includes('artifact.request_approval')) {
      return requestApproval(volume, '确认分卷大纲候选', '分卷大纲候选已生成，进入作者确认。');
    }
    if (volume.status === 'rejected' && allowedTools.includes('outline.volume.generate')) {
      return generate(
        'outline.volume.generate',
        '重做分卷大纲候选',
        '作者未采纳上一版分卷大纲，重新生成一版。',
      );
    }
    if (volume.status === 'approved') {
      if (chapter === null) {
        return allowedTools.includes('outline.chapter.generate')
          ? generate(
              'outline.chapter.generate',
              '生成章节大纲候选',
              '分卷大纲已批准，开始生成章节大纲候选。',
            )
          : askUser({
              question: '你希望章节大纲优先补充哪一部分？',
              options: ['章节目标', '场景节奏', '章末悬念', '先到这里结束'],
              objective: '补充章节结构重点',
              decisionSummary: '分卷大纲已批准，先确认章节结构重点。',
            });
      }
      if (chapter.status === 'draft' && allowedTools.includes('artifact.request_approval')) {
        return requestApproval(chapter, '确认章节大纲候选', '章节大纲候选已生成，进入作者确认。');
      }
      if (chapter.status === 'rejected' && allowedTools.includes('outline.chapter.generate')) {
        return generate(
          'outline.chapter.generate',
          '重做章节大纲候选',
          '作者未采纳上一版章节大纲，重新生成一版。',
        );
      }
      if (chapter.status === 'approved') {
        return finish(
          'chapter_outline_approved',
          '全书、分卷与章节大纲均已由作者确认，本轮准备完成。',
        );
      }
    }
  }

  return askUser({
    question: '当前大纲候选还需要调整哪一部分？',
    options: ['全书结构', '分卷节奏', '章节悬念', '先到这里结束'],
    objective: '确认大纲候选调整方向',
    decisionSummary: '大纲候选已记录，等待作者进一步说明。',
  });
}

/** 创建完全确定性的 Coordinator Mock Provider。 */
export function createNovelCoordinatorMockProvider(
  options: NovelCoordinatorMockOptions = {},
): MockProvider {
  const respond =
    options.mode === 'concept'
      ? conceptActionFor
      : options.mode === 'world'
        ? worldActionFor
        : options.mode === 'characters'
          ? charactersActionFor
          : options.mode === 'plot'
            ? plotActionFor
            : options.mode === 'outlines'
              ? outlinesActionFor
              : questionsActionFor;
  return new MockProvider({
    model: 'mock-coordinator',
    latencyMs: options.latencyMs ?? 0,
    json: (input) => respond(parseInput(input)) as unknown as MockJsonValue,
  });
}
