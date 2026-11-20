/**
 * C1-D-D-D-H：Worker runtime 的 continuity mock 分派与 workflow 注册。
 *
 * 不连数据库、不联网：用空对象代替 PrismaClient（构造期不访问数据库）。
 */

import type { PrismaClient } from '@novel/db';
import {
  CHAPTER_REVIEWER_MOCK_OUTPUT,
  MOCK_CHAPTER_DRAFT,
  NOVEL_CONTINUITY_AGENT,
  buildNovelContinuityMockOutput,
  resolveNovelContinuityContext,
  validateNovelContinuityOutput,
  type ModelJsonInput,
  type NovelContinuityInput,
  type NovelContinuityOutput,
} from '@novel/workflow';
import { describe, expect, it } from 'vitest';

import { createWorkerRuntime } from '../src/runtime.js';

const db = {} as PrismaClient;

const CONTINUITY_INPUT: NovelContinuityInput = {
  chapter: {
    id: '11111111-1111-4111-8111-111111111111',
    chapterNo: 1,
    title: '第 1 章',
  },
  draft: '雨落在青瓦上，他数着更声。',
  storyMemory: {
    storyBibleVersionNo: 1,
    storyBibleNodes: [],
    finalizedChapters: [],
    acceptedFacts: [],
    truncated: false,
  },
};

function continuityCall(input: NovelContinuityInput = CONTINUITY_INPUT): ModelJsonInput {
  return {
    model: 'mock-model',
    maxOutputTokens: 4096,
    messages: [
      { role: 'system', content: NOVEL_CONTINUITY_AGENT.rolePrompt },
      { role: 'user', content: JSON.stringify(input) },
    ],
  };
}

function chapterCall(agentName: string, payload: unknown, model = 'mock-model'): ModelJsonInput {
  return {
    model,
    maxOutputTokens: 1024,
    messages: [
      { role: 'system', content: `你是 ${agentName}。` },
      { role: 'user', content: JSON.stringify(payload) },
    ],
  };
}

describe('createWorkerRuntime continuity（C1-D-D-D-H）', () => {
  it('1. generation registry 注册 continuity.review，既有 workflow 不变', () => {
    const runtime = createWorkerRuntime(db, { MODEL_PROVIDER: 'mock' });

    expect(runtime.registry.list()).toEqual([
      'chapter.draft',
      'chapter.review',
      'chapter.summarize',
      'continuity.review',
    ]);
    expect(runtime.provider.name).toBe('mock');
    expect(runtime.provider.defaultModel).toBe('mock-model');
  });

  it('2. mock 按 novel.continuity 身份分派：输出确定且通过 Schema / 语义校验', async () => {
    const runtime = createWorkerRuntime(db, { MODEL_PROVIDER: 'mock' });

    const first = await runtime.provider.generateJson(continuityCall());
    const second = await runtime.provider.generateJson(continuityCall());

    expect(JSON.stringify(first.json)).toBe(JSON.stringify(second.json));
    expect(first.json).toEqual(buildNovelContinuityMockOutput(CONTINUITY_INPUT));

    const output = first.json as NovelContinuityOutput;
    expect(() =>
      validateNovelContinuityOutput(output, resolveNovelContinuityContext(CONTINUITY_INPUT)),
    ).not.toThrow();
    expect(first.provider).toBe('mock');
    expect(first.model).toBe('mock-model');
  });

  it('3. 现有章节 Mock 角色分派不变（writer / planner / reviewer / summarizer）', async () => {
    const runtime = createWorkerRuntime(db, { MODEL_PROVIDER: 'mock' });

    const writer = await runtime.provider.generateJson(
      chapterCall('writer.chapter', { contract: { goal: '推进剧情' } }),
    );
    expect(writer.json).toEqual({ text: MOCK_CHAPTER_DRAFT });

    const planner = await runtime.provider.generateJson(
      chapterCall('planner.chapter', { chapter: { title: '第 1 章', targetWords: 3000 } }),
    );
    expect(planner.json).toMatchObject({ targetWords: 3000 });

    const reviewer = await runtime.provider.generateJson(
      chapterCall('reviewer.chapter', { draft: '正文' }),
    );
    expect(reviewer.json).toEqual(CHAPTER_REVIEWER_MOCK_OUTPUT);

    const summarizer = await runtime.provider.generateJson(
      chapterCall('summarizer.chapter', { chapterText: '正文' }),
    );
    const summary = (summarizer.json as { summary?: unknown }).summary;
    expect(typeof summary).toBe('string');
    expect((summary as string).length).toBeGreaterThan(0);
  });

  it('4. 未知 Agent 身份仍走既有章节默认行为，不串到 continuity', async () => {
    const runtime = createWorkerRuntime(db, { MODEL_PROVIDER: 'mock' });

    const unknown = await runtime.provider.generateJson(chapterCall('agent.unknown', {}));

    expect(unknown.json).toEqual({ text: MOCK_CHAPTER_DRAFT });
  });

  it('5. 文本生成仍由章节 Mock 处理', async () => {
    const runtime = createWorkerRuntime(db, { MODEL_PROVIDER: 'mock' });

    const text = await runtime.provider.generateText({
      model: 'mock-model',
      maxOutputTokens: 1024,
      messages: [{ role: 'user', content: '写一段正文' }],
    });

    expect(text.text).toBe(MOCK_CHAPTER_DRAFT);
  });
});
