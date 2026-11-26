/**
 * C1-B-A2 / C1-B-B1-B1 / C1-B-B2-B / C1-B-B3-B / C1-B-C-A / C1-B-C-B / C1-B-C-C / C1-C-A：
 * 单实例小说 Mock Provider。
 *
 * 同一个 Provider 同时承载 Coordinator / Concept / World / Characters / Plot /
 * Master Outline / Volume Outline / Chapter Outline / Chapter Composer /
 * Continuity Revision 十个 Agent；
 * 分派依据是 **Agent 的 system prompt 身份标识**（请求内容），而不是调用次数或全局状态：
 * - 含 `novel.concept` → 返回严格 Schema 的 Concept 输出；
 * - 含 `novel.world` → 返回严格 Schema 的 World 输出；
 * - 含 `novel.characters` → 返回严格 Schema 的 Characters 输出；
 * - 含 `novel.plot` → 返回严格 Schema 的 Plot 输出；
 * - 含 `novel.outline.master` → 返回严格 Schema 的 Master Outline 输出；
 * - 含 `novel.outline.volume` → 返回严格 Schema 的 Volume Outline 输出；
 * - 含 `novel.outline.chapter` → 返回严格 Schema 的 Chapter Outline 输出；
 * - 含 `novel.composer` → 返回严格 Schema 的 Chapter Composer 输出；
 * - 含 `novel.continuity.revision` → 返回完整替换正文的修订草稿；
 * - 含 Coordinator 身份 → 返回 Coordinator 1.5 action。
 *
 * 十套输出都分别通过各自的严格 Schema / 语义校验；未知 Agent 直接失败，
 * 不会静默回落到某个默认输出。
 */

import type { ModelJsonInput, ModelJsonResult, ModelProvider } from '../model-types.js';
import { ModelProviderError } from '../model-types.js';
import { createNovelChapterComposerMockProvider } from './chapter-composer-mock.js';
import { createNovelChapterOutlineMockProvider } from './chapter-outline-mock.js';
import { createNovelCharactersMockProvider } from './characters-mock.js';
import { createNovelConceptMockProvider } from './concept-mock.js';
import { createNovelContinuityRevisionMockProvider } from './continuity-revision-mock.js';
import { createNovelCoordinatorMockProvider } from './coordinator-mock-provider.js';
import { createNovelMasterOutlineMockProvider } from './master-outline-mock.js';
import { createNovelPlotMockProvider } from './plot-mock.js';
import { createNovelVolumeOutlineMockProvider } from './volume-outline-mock.js';
import { createNovelWorldMockProvider } from './world-mock.js';

function agentKindOf(
  input: ModelJsonInput,
):
  | 'coordinator'
  | 'concept'
  | 'world'
  | 'characters'
  | 'plot'
  | 'master_outline'
  | 'volume_outline'
  | 'chapter_outline'
  | 'composer'
  | 'continuity_revision'
  | null {
  const system = input.messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n');
  if (system.includes('你是 novel.concept')) {
    return 'concept';
  }
  if (system.includes('你是 novel.world')) {
    return 'world';
  }
  if (system.includes('你是 novel.characters')) {
    return 'characters';
  }
  if (system.includes('你是 novel.plot')) {
    return 'plot';
  }
  if (system.includes('你是 novel.outline.master')) {
    return 'master_outline';
  }
  if (system.includes('你是 novel.outline.volume')) {
    return 'volume_outline';
  }
  if (system.includes('你是 novel.outline.chapter')) {
    return 'chapter_outline';
  }
  if (system.includes('你是 novel.composer')) {
    return 'composer';
  }
  if (system.includes('你是 novel.continuity.revision')) {
    return 'continuity_revision';
  }
  if (system.includes('唯一语义调度中心')) {
    return 'coordinator';
  }
  return null;
}

export interface NovelMockProviderOptions {
  /** 传给 Coordinator Mock 的行为；默认 questions 保持 C1-A 问答流程。 */
  readonly coordinatorMode?: 'questions' | 'concept' | 'world' | 'characters' | 'plot' | 'outlines';
  readonly latencyMs?: number;
}

/** 创建 Coordinator + Concept + World + Characters + Plot + Master Outline + Volume Outline 的组合 Mock Provider。 */
export function createNovelMockProvider(options: NovelMockProviderOptions = {}): ModelProvider {
  const coordinator = createNovelCoordinatorMockProvider(
    options.latencyMs === undefined
      ? { mode: options.coordinatorMode ?? 'questions' }
      : { mode: options.coordinatorMode ?? 'questions', latencyMs: options.latencyMs },
  );
  const concept = createNovelConceptMockProvider();
  const world = createNovelWorldMockProvider();
  const characters = createNovelCharactersMockProvider();
  const plot = createNovelPlotMockProvider();
  const masterOutline = createNovelMasterOutlineMockProvider();
  const volumeOutline = createNovelVolumeOutlineMockProvider();
  const chapterOutline = createNovelChapterOutlineMockProvider();
  const composer = createNovelChapterComposerMockProvider();
  const continuityRevision = createNovelContinuityRevisionMockProvider();

  return {
    name: 'mock',
    defaultModel: 'mock-novel',
    async generateJson(input: ModelJsonInput): Promise<ModelJsonResult> {
      const kind = agentKindOf(input);
      if (kind === 'coordinator') {
        return coordinator.generateJson(input);
      }
      if (kind === 'concept') {
        return concept.generateJson(input);
      }
      if (kind === 'world') {
        return world.generateJson(input);
      }
      if (kind === 'characters') {
        return characters.generateJson(input);
      }
      if (kind === 'plot') {
        return plot.generateJson(input);
      }
      if (kind === 'master_outline') {
        return masterOutline.generateJson(input);
      }
      if (kind === 'volume_outline') {
        return volumeOutline.generateJson(input);
      }
      if (kind === 'chapter_outline') {
        return chapterOutline.generateJson(input);
      }
      if (kind === 'composer') {
        return composer.generateJson(input);
      }
      if (kind === 'continuity_revision') {
        return continuityRevision.generateJson(input);
      }
      throw new ModelProviderError('MODEL_INVALID_RESPONSE', 'Mock Provider 无法识别 Agent 请求');
    },
    generateText(): Promise<never> {
      return Promise.reject(
        new ModelProviderError('MODEL_INVALID_RESPONSE', 'Mock Provider 不支持文本输出'),
      );
    },
  };
}
