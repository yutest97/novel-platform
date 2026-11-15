/**
 * C1-C-G：`chapter.draft` 接入 C1 合同与候选链（真实 PostgreSQL + Worker）。
 *
 * 覆盖：
 * - 已绑定 Work → C1 Composer 合同 + Writer candidate，legacy Planner 0 次；
 * - 未绑定 Work → 原 A1 Planner / Writer 路径不变；
 * - C1 合同 / Writer / 引用漂移 / 迟到 Worker 的失败语义与零半成品；
 * - 已绑定 Work 的 C1 失败不得回退 legacy；
 * - 幂等：已有合同 / 候选不再调用 Provider，缺 Reviewer task 同事务补齐；
 * - reviewTaskSpec 只来自服务端，成功不写 ChapterVersion / Entity / WorkSetting。
 */

import { randomUUID } from 'node:crypto';

import { AUDIT_ACTIONS } from '@novel/auth';
import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { countWords } from '../src/chapter/agents.js';
import {
  CHAPTER_DRAFT_TASK_TYPE,
  CHAPTER_REVIEW_TASK_TYPE,
  MAX_DRAFT_CHARS,
} from '../src/chapter/types.js';
import { createChapterDraftWorkflow } from '../src/chapter/workflow.js';
import { WorkflowKernel, WorkflowRegistry } from '../src/kernel.js';
import { ModelProviderError, type ModelJsonInput, type ModelProvider } from '../src/model-types.js';
import { buildNovelChapterComposerMockOutput } from '../src/novel/chapter-composer-mock.js';
import type { NovelChapterComposerInput } from '../src/novel/chapter-composer-agent.js';
import { COMPOSER_SOURCE_KEYS } from '../src/novel/chapter-composer-service.js';
import { createGenerationTask } from '../src/queue.js';
import { WorkerRunner } from '../src/worker.js';
import {
  addCharacters,
  createChapterFixture,
  createChapterProvider,
  defaultPlannerOutput,
  longDraft,
  type ChapterFixture,
} from './helpers/chapter.js';
import {
  cleanupC1,
  createC1DraftTask,
  C1_LONG_TEXT,
  C1_TARGET_WORDS,
  C1_WORKER_ID,
  seedC1Chapter,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from './helpers/c1-work.js';
import { cleanupWork, closeTestDb, createTestUser, silentLogger, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId: string;
let chains: C1WorkChain[] = [];
let legacyFixtures: ChapterFixture[] = [];

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
});

afterEach(async () => {
  for (const fixture of legacyFixtures) {
    await cleanupWork(db, fixture.workId);
  }
  await cleanupC1(db, {
    runIds: chains.map((chain) => chain.runId),
    workIds: chains.map((chain) => chain.workId),
  });
  chains = [];
  legacyFixtures = [];
});

afterAll(async () => {
  await closeTestDb();
});

function runnerFor(provider: ModelProvider): WorkerRunner {
  const registry = new WorkflowRegistry();
  registry.register(createChapterDraftWorkflow({ db, provider }));
  return new WorkerRunner(db, new WorkflowKernel(registry), {
    provider,
    workerId: C1_WORKER_ID,
    leaseMs: 5_000,
    heartbeatIntervalMs: 1_000,
    pollIntervalMs: 10,
    sweepIntervalMs: 10,
    logger: silentLogger,
  });
}

async function newChain(): Promise<C1WorkChain> {
  const chain = await seedC1Work(db, authorId);
  chains.push(chain);
  return chain;
}

async function newLegacyFixture(): Promise<ChapterFixture> {
  const fixture = await createChapterFixture(db, {});
  legacyFixtures.push(fixture);
  return fixture;
}

interface C1Calls {
  readonly planner: ModelJsonInput[];
  readonly composer: ModelJsonInput[];
  readonly writer: ModelJsonInput[];
}

/** 按 Agent 系统提示路由的 Provider；用于精确断言 C1 / legacy 的调用边界。 */
function createC1Provider(options: {
  readonly onComposer?: () => Promise<void>;
  readonly onWriter?: () => Promise<void>;
  readonly composerError?: ModelProviderError;
  readonly composerOutput?: (input: ModelJsonInput) => unknown;
  readonly writerError?: ModelProviderError;
  readonly text?: string;
}): { provider: ModelProvider; calls: C1Calls } {
  const calls: C1Calls = { planner: [], composer: [], writer: [] };
  const result = (json: unknown, model: string) => ({
    json,
    provider: 'mock',
    model,
    usage: { promptTokens: 10, completionTokens: 10 },
    latencyMs: 0,
  });
  const provider: ModelProvider = {
    name: 'mock',
    defaultModel: 'mock-model',
    async generateJson(input) {
      const system = input.messages[0]?.content ?? '';
      if (system.includes('novel.composer')) {
        calls.composer.push(input);
        if (options.composerError !== undefined) {
          throw options.composerError;
        }
        await options.onComposer?.();
        if (options.composerOutput !== undefined) {
          return result(options.composerOutput(input), input.model);
        }
        return result(buildNovelChapterComposerMockOutput(parseComposerInput(input)), input.model);
      }
      if (system.includes('writer.chapter')) {
        calls.writer.push(input);
        if (options.writerError !== undefined) {
          throw options.writerError;
        }
        await options.onWriter?.();
        return result({ text: options.text ?? C1_LONG_TEXT }, input.model);
      }
      calls.planner.push(input);
      throw new Error('C1 路径不应调用 legacy Planner');
    },
    generateText: async () => {
      throw new Error('不应调用 generateText');
    },
  };
  return { provider, calls };
}

function parseComposerInput(input: ModelJsonInput): NovelChapterComposerInput {
  const user = [...input.messages].reverse().find((message) => message.role === 'user');
  return JSON.parse(user?.content ?? '{}') as NovelChapterComposerInput;
}

async function taskRow(taskId: string): Promise<{
  status: string;
  currentStep: string | null;
  attemptCount: number;
  lockedBy: string | null;
  errorCode: string | null;
}> {
  return db.generationTask.findUniqueOrThrow({
    where: { id: taskId },
    select: {
      status: true,
      currentStep: true,
      attemptCount: true,
      lockedBy: true,
      errorCode: true,
    },
  });
}

async function chapterStatus(chapterId: string): Promise<string> {
  const chapter = await db.chapter.findUniqueOrThrow({
    where: { id: chapterId },
    select: { status: true },
  });
  return chapter.status;
}

async function reviewTasks(workId: string) {
  return db.generationTask.findMany({
    where: { workId, taskType: CHAPTER_REVIEW_TASK_TYPE },
  });
}

async function createLegacyTask(fixture: ChapterFixture, maxAttempts = 3) {
  const { task } = await createGenerationTask(db, {
    authorId: fixture.authorId,
    workId: fixture.workId,
    chapterId: fixture.chapterId,
    requestId: `c1g-legacy-${randomUUID()}`,
    taskType: CHAPTER_DRAFT_TASK_TYPE,
    inputSnapshot: { targetWords: 3000 },
    provider: 'mock',
    model: 'mock-model',
    maxAttempts,
  });
  return task;
}

/** 直接落一份 frozen 合同（模拟上一次执行已冻结、随后崩溃）。 */
async function seedFrozenContract(taskId: string, chapterId: string, workId: string) {
  return db.chapterContract.create({
    data: {
      workId,
      chapterId,
      generationTaskId: taskId,
      versionNo: 1,
      goal: '复用上一次已冻结的章节合同',
      mustInclude: [],
      mustNotInclude: [],
      sceneBeats: {
        version: 1,
        characters: [],
        scenes: [
          {
            purpose: '推进冲突',
            location: '旧港灯塔',
            conflict: '两个目标只能保住一个',
            outcome: '角色做出代价明确的选择',
          },
        ],
      },
      targetWords: C1_TARGET_WORDS,
      status: 'frozen',
    },
  });
}

async function seedCandidate(
  taskId: string,
  chapterId: string,
  workId: string,
  contractId: string,
) {
  return db.chapterCandidate.create({
    data: {
      workId,
      chapterId,
      generationTaskId: taskId,
      contractId,
      content: C1_LONG_TEXT,
      wordCount: countWords(C1_LONG_TEXT),
      structuredPlan: { version: 1, contractId },
      status: 'candidate',
    },
  });
}

/** 读取任务的全部模型调用日志（按时间 / stage 稳定排序）。 */
async function llmLogs(taskId: string) {
  return db.llmCallLog.findMany({
    where: { taskId },
    orderBy: [{ createdAt: 'asc' }, { stage: 'asc' }],
    select: {
      stage: true,
      provider: true,
      model: true,
      promptTokens: true,
      completionTokens: true,
      latencyMs: true,
      success: true,
      errorCode: true,
    },
  });
}

/** 读取任务的上下文来源（按 rank 升序）。 */
async function taskContextRows(taskId: string) {
  return db.taskContext.findMany({
    where: { taskId },
    orderBy: [{ rank: 'asc' }, { contextType: 'asc' }],
    select: { contextType: true, refId: true, snippet: true, rank: true },
  });
}

/** 造一条 finalized 前章 + 正式版本 + 对应当前版本的摘要。 */
async function seedPriorFinalizedChapter(
  chain: C1WorkChain,
  chapterNo: number,
): Promise<{ chapterId: string; summaryId: string }> {
  const chapter = await db.chapter.create({
    data: { workId: chain.workId, chapterNo, title: `第 ${chapterNo} 章` },
    select: { id: true },
  });
  const content = longDraft(`前章-${chapterNo}`);
  const version = await db.chapterVersion.create({
    data: {
      workId: chain.workId,
      chapterId: chapter.id,
      versionNo: 1,
      content,
      wordCount: countWords(content),
      source: 'human',
      createdBy: authorId,
    },
    select: { id: true },
  });
  await db.chapter.update({ where: { id: chapter.id }, data: { status: 'finalized' } });
  const summary = await db.chapterSummary.create({
    data: {
      workId: chain.workId,
      chapterId: chapter.id,
      sourceVersionId: version.id,
      agentName: 'summarizer.chapter',
      agentVersion: '1.0.0',
      provider: 'mock',
      model: 'mock-model',
      summary: `第${chapterNo}章摘要：主角在旧港灯塔确认了线索。`,
    },
    select: { id: true },
  });
  return { chapterId: chapter.id, summaryId: summary.id };
}

async function renameStoryBibleCharacters(chain: C1WorkChain): Promise<void> {
  await tamperWithDisabledTriggers(db, ['story_bible_nodes'], async (tx) => {
    const header = await tx.storyBible.findUniqueOrThrow({
      where: { id: chain.storyBibleId },
      select: { currentVersion: true },
    });
    const nodes = await tx.storyBibleNode.findMany({
      where: {
        storyBibleId: chain.storyBibleId,
        versionNo: header.currentVersion,
        nodeType: 'character',
      },
      select: { id: true },
      orderBy: [{ ordinal: 'asc' }, { nodeKey: 'asc' }],
    });
    for (const [index, node] of nodes.entries()) {
      await tx.storyBibleNode.update({
        where: { id: node.id },
        data: { title: `合同外人物${index + 1}` },
      });
    }
  });
}

async function breakStoryBibleVersion(chain: C1WorkChain): Promise<void> {
  await tamperWithDisabledTriggers(db, ['story_bibles'], async (tx) => {
    await tx.storyBible.update({
      where: { id: chain.storyBibleId },
      data: { currentVersion: 999 },
    });
  });
}

describe('C1 / legacy 路由', () => {
  it('已绑定 Work → C1 合同 + candidate 成功，legacy Planner 0 次', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    const { provider, calls } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    expect(calls.planner).toHaveLength(0);
    expect(calls.composer).toHaveLength(1);
    expect(calls.writer).toHaveLength(1);
    const contract = await db.chapterContract.findUniqueOrThrow({
      where: { generationTaskId: taskId },
    });
    expect(contract).toMatchObject({
      workId: chain.workId,
      chapterId: chapter.chapterId,
      status: 'frozen',
      targetWords: C1_TARGET_WORDS,
    });
    const candidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { generationTaskId: taskId },
    });
    expect(candidate.contractId).toBe(contract.id);
    expect(candidate.content).toBe(C1_LONG_TEXT);
    expect(await chapterStatus(chapter.chapterId)).toBe('in_review');
    expect(await reviewTasks(chain.workId)).toHaveLength(1);
    expect(await taskRow(taskId)).toMatchObject({
      status: 'succeeded',
      currentStep: 'persist_candidate',
      attemptCount: 1,
      lockedBy: null,
      errorCode: null,
    });
  });

  it('未绑定 Work → legacy A1 Planner / Writer 路径不变', async () => {
    const fixture = await newLegacyFixture();
    const { provider, calls } = createChapterProvider(
      {},
      { plan: defaultPlannerOutput(fixture), text: longDraft() },
    );
    const task = await createLegacyTask(fixture);

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    expect(calls.planner).toHaveLength(1);
    expect(calls.writer).toHaveLength(1);
    expect(await db.chapterContract.count({ where: { generationTaskId: task.id } })).toBe(1);
    expect(await db.chapterCandidate.count({ where: { generationTaskId: task.id } })).toBe(1);
    expect(await chapterStatus(fixture.chapterId)).toBe('in_review');
  });

  it('路由按 Work 隔离：同一作者下已绑定作品走 C1，未绑定作品走 legacy', async () => {
    const fixture = await newLegacyFixture();
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    const { provider: c1Provider, calls: c1Calls } = createC1Provider({});

    await expect(runnerFor(c1Provider).runOnce()).resolves.toBe('succeeded');
    expect(c1Calls.planner).toHaveLength(0);
    expect(c1Calls.composer).toHaveLength(1);

    // 先清掉 C1 成功入队的 Reviewer task，确认下一轮只处理 legacy 作品。
    await db.generationTask.deleteMany({
      where: { workId: chain.workId, taskType: CHAPTER_REVIEW_TASK_TYPE },
    });
    const legacyProvider = createChapterProvider(
      {},
      { plan: defaultPlannerOutput(fixture), text: longDraft() },
    );
    await createLegacyTask(fixture);

    await expect(runnerFor(legacyProvider.provider).runOnce()).resolves.toBe('succeeded');
    expect(legacyProvider.calls.planner).toHaveLength(1);
    expect(legacyProvider.calls.writer).toHaveLength(1);
    expect(await db.novelRunWorkBinding.count({ where: { workId: fixture.workId } })).toBe(0);
    expect(await db.chapterContract.count({ where: { workId: fixture.workId } })).toBe(1);
  });
});

describe('C1 失败语义（不得回退 legacy）', () => {
  it('合同成功、Writer 失败 → 合同保留，无 candidate / review，章节 drafting', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider, calls } = createC1Provider({
      writerError: new ModelProviderError('MODEL_TIMEOUT', '模型服务超时', { retryable: true }),
    });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    expect(calls.planner).toHaveLength(0);
    expect(calls.composer).toHaveLength(1);
    expect(calls.writer).toHaveLength(1);
    expect(await db.chapterContract.count({ where: { generationTaskId: taskId } })).toBe(1);
    expect(await db.chapterCandidate.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await reviewTasks(chain.workId)).toHaveLength(0);
    expect(await chapterStatus(chapter.chapterId)).toBe('drafting');
  });

  it('Composer 失败 → 无合同 / candidate，task 按现有失败语义落 failed', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider, calls } = createC1Provider({
      composerError: new ModelProviderError('MODEL_TIMEOUT', '模型服务超时', { retryable: true }),
    });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    expect(calls.planner).toHaveLength(0);
    expect(await db.chapterContract.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.chapterCandidate.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await chapterStatus(chapter.chapterId)).toBe('planned');
    const row = await taskRow(taskId);
    expect(row.status).toBe('failed');
    expect(row.errorCode).toBe('MODEL_TIMEOUT');
    expect(row.lockedBy).toBeNull();
  });

  it('Story Bible 链损坏 → C1 稳定失败，Planner / Writer 0 次', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    await breakStoryBibleVersion(chain);
    await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider, calls } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    expect(calls.planner).toHaveLength(0);
    expect(calls.composer).toHaveLength(0);
    expect(calls.writer).toHaveLength(0);
    expect(await db.chapterContract.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.chapterCandidate.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await chapterStatus(chapter.chapterId)).toBe('planned');
  });

  it('Provider 返回后 Story Bible 人物漂移 → 失败且零候选', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider } = createC1Provider({
      onWriter: async () => {
        await renameStoryBibleCharacters(chain);
      },
    });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    expect(await db.chapterContract.count({ where: { generationTaskId: taskId } })).toBe(1);
    expect(await db.chapterCandidate.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await reviewTasks(chain.workId)).toHaveLength(0);
    expect(await chapterStatus(chapter.chapterId)).toBe('drafting');
  });

  it('迟到旧 Worker → lease-lost，不覆盖合同 / candidate / 章节', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    const { provider } = createC1Provider({
      onComposer: async () => {
        await db.generationTask.update({
          where: { id: taskId },
          data: { lockedBy: 'intruder-worker' },
        });
      },
    });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('lease-lost');

    expect(await db.chapterContract.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await db.chapterCandidate.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await chapterStatus(chapter.chapterId)).toBe('planned');
    expect((await taskRow(taskId)).status).toBe('processing');
  });

  it('未绑定 Work 的 legacy 失败行为不变', async () => {
    const fixture = await newLegacyFixture();
    const { provider } = createChapterProvider(
      {
        planner: () => {
          throw new ModelProviderError('MODEL_TIMEOUT', '模型服务超时', { retryable: false });
        },
      },
      { plan: defaultPlannerOutput(fixture), text: longDraft() },
    );
    const task = await createLegacyTask(fixture, 1);

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    const row = await taskRow(task.id);
    expect(row.status).toBe('failed');
    expect(row.errorCode).toBe('MODEL_TIMEOUT');
    expect(await db.chapterContract.count({ where: { workId: fixture.workId } })).toBe(0);
    expect(await db.chapterCandidate.count({ where: { workId: fixture.workId } })).toBe(0);
    expect(await chapterStatus(fixture.chapterId)).toBe('planned');
  });
});

describe('幂等与 Reviewer 入队', () => {
  it('已有合同 + candidate + review → 两个 Provider 均 0 次', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    const contract = await seedFrozenContract(taskId, chapter.chapterId, chain.workId);
    const candidate = await seedCandidate(taskId, chapter.chapterId, chain.workId, contract.id);
    const { task: review } = await createGenerationTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      requestId: `review:${candidate.id}`,
      taskType: CHAPTER_REVIEW_TASK_TYPE,
      inputSnapshot: { candidateId: candidate.id },
      provider: 'mock',
      model: 'mock-model',
      maxAttempts: 1,
    });
    const { provider, calls } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    expect(calls.planner).toHaveLength(0);
    expect(calls.composer).toHaveLength(0);
    expect(calls.writer).toHaveLength(0);
    expect(await db.chapterCandidate.count({ where: { generationTaskId: taskId } })).toBe(1);
    expect(await reviewTasks(chain.workId)).toHaveLength(1);
    expect((await db.generationTask.findUniqueOrThrow({ where: { id: review.id } })).status).toBe(
      'queued',
    );
    expect(await chapterStatus(chapter.chapterId)).toBe('in_review');
  });

  it('已有 candidate 缺 review task → 同事务补齐', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    const contract = await seedFrozenContract(taskId, chapter.chapterId, chain.workId);
    await seedCandidate(taskId, chapter.chapterId, chain.workId, contract.id);
    expect(await reviewTasks(chain.workId)).toHaveLength(0);
    const { provider, calls } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    expect(calls.composer).toHaveLength(0);
    expect(calls.writer).toHaveLength(0);
    expect(await reviewTasks(chain.workId)).toHaveLength(1);
    expect(await db.chapterCandidate.count({ where: { generationTaskId: taskId } })).toBe(1);
    expect(
      await db.auditLog.count({
        where: {
          action: AUDIT_ACTIONS.CHAPTER_CANDIDATE_CREATED,
          targetType: 'chapter',
          targetId: chapter.chapterId,
        },
      }),
    ).toBe(0);
  });

  it('Writer 超时重试：合同 / 候选只落一份，Composer 只调用一次', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    let writerAttempts = 0;
    const { provider, calls } = createC1Provider({
      onWriter: async () => {
        writerAttempts += 1;
        if (writerAttempts === 1) {
          throw new ModelProviderError('MODEL_TIMEOUT', '模型服务超时', { retryable: true });
        }
      },
    });
    const runner = runnerFor(provider);

    await expect(runner.runOnce()).resolves.toBe('retried');
    expect(calls.composer).toHaveLength(1);
    expect(calls.writer).toHaveLength(1);
    expect(await db.chapterContract.count({ where: { generationTaskId: taskId } })).toBe(1);
    expect(await db.chapterCandidate.count({ where: { workId: chain.workId } })).toBe(0);

    await expect(runner.runOnce()).resolves.toBe('succeeded');
    expect(calls.composer).toHaveLength(1);
    expect(calls.writer).toHaveLength(2);
    expect(await db.chapterContract.count({ where: { generationTaskId: taskId } })).toBe(1);
    expect(await db.chapterCandidate.count({ where: { generationTaskId: taskId } })).toBe(1);
    expect(await reviewTasks(chain.workId)).toHaveLength(1);
    expect(await chapterStatus(chapter.chapterId)).toBe('in_review');
  });

  it('reviewTask 只使用服务端 provider / model 与服务端 candidateId', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    const { provider } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    const review = (await reviewTasks(chain.workId))[0];
    expect(review).toBeDefined();
    expect(review?.provider).toBe('mock');
    expect(review?.model).toBe('mock-model');
    const candidate = await db.chapterCandidate.findFirstOrThrow({
      where: { chapterId: chapter.chapterId },
      select: { id: true },
    });
    // 只允许服务端 candidateId，不接受客户端 prompt / 其他字段。
    expect(review?.inputSnapshot).toEqual({ candidateId: candidate.id });
  });
});

describe('零副作用与终态', () => {
  it('成功不写 ChapterVersion / Entity / WorkSetting / Story Bible', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    const storyBibleBefore = await db.storyBible.findUniqueOrThrow({
      where: { id: chain.storyBibleId },
      select: { currentVersion: true },
    });
    const before = {
      versions: await db.chapterVersion.count({ where: { workId: chain.workId } }),
      entities: await db.entity.count({ where: { workId: chain.workId } }),
      settings: await db.workSetting.count({ where: { workId: chain.workId } }),
    };
    const { provider } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    expect(await db.chapterVersion.count({ where: { workId: chain.workId } })).toBe(
      before.versions,
    );
    expect(await db.entity.count({ where: { workId: chain.workId } })).toBe(before.entities);
    expect(await db.workSetting.count({ where: { workId: chain.workId } })).toBe(before.settings);
    expect(
      await db.storyBible.findUniqueOrThrow({
        where: { id: chain.storyBibleId },
        select: { currentVersion: true },
      }),
    ).toEqual(storyBibleBefore);
  });

  it('成功与失败的任务终态与现有 Worker 语义一致', async () => {
    const successChain = await newChain();
    const successChapter = await seedC1Chapter(db, successChain);
    const success = await createC1DraftTask(db, {
      authorId,
      workId: successChain.workId,
      chapterId: successChapter.chapterId,
    });
    const successRun = createC1Provider({});
    await expect(runnerFor(successRun.provider).runOnce()).resolves.toBe('succeeded');
    expect(await taskRow(success.taskId)).toMatchObject({
      status: 'succeeded',
      currentStep: 'persist_candidate',
      attemptCount: 1,
      lockedBy: null,
      errorCode: null,
    });
    // 清掉成功链入队的 Reviewer task，避免下一次 runOnce 领到它。
    await db.generationTask.deleteMany({
      where: { workId: successChain.workId, taskType: CHAPTER_REVIEW_TASK_TYPE },
    });

    const failChain = await newChain();
    const failChapter = await seedC1Chapter(db, failChain);
    const fail = await createC1DraftTask(db, {
      authorId,
      workId: failChain.workId,
      chapterId: failChapter.chapterId,
      maxAttempts: 1,
    });
    const failRun = createC1Provider({
      composerError: new ModelProviderError('MODEL_TIMEOUT', '模型服务超时', { retryable: false }),
    });
    await expect(runnerFor(failRun.provider).runOnce()).resolves.toBe('failed');
    expect(await taskRow(fail.taskId)).toMatchObject({
      status: 'failed',
      lockedBy: null,
      errorCode: 'MODEL_TIMEOUT',
    });
  });
});

describe('C1 模型调用计量（llm_call_logs）', () => {
  it('成功：Composer / Writer 各一条日志且 usage 非零', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    const { provider, calls } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    expect(calls.composer).toHaveLength(1);
    expect(calls.writer).toHaveLength(1);
    const logs = await llmLogs(taskId);
    expect(logs.map((log) => log.stage)).toEqual([
      'agent:novel.composer@1.0.0',
      'agent:writer.chapter@1.0.0',
    ]);
    for (const log of logs) {
      expect(log.success).toBe(true);
      expect(log.errorCode).toBeNull();
      expect(log.provider).toBe('mock');
      expect(log.model).toBe('mock-model');
      expect(log.promptTokens + log.completionTokens).toBeGreaterThan(0);
    }
  });

  it('Composer 失败：一条失败日志，保留 Provider 已返回的 usage', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider } = createC1Provider({
      composerError: new ModelProviderError('MODEL_TIMEOUT', '模型服务超时', {
        retryable: false,
        callMetadata: {
          provider: 'mock',
          model: 'mock-model',
          usage: { promptTokens: 13, completionTokens: 0 },
          latencyMs: 7,
        },
      }),
    });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    const logs = await llmLogs(taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      stage: 'agent:novel.composer@1.0.0',
      provider: 'mock',
      model: 'mock-model',
      promptTokens: 13,
      completionTokens: 0,
      latencyMs: 7,
      success: false,
      errorCode: 'MODEL_TIMEOUT',
    });
    expect(await db.chapterContract.count({ where: { workId: chain.workId } })).toBe(0);
  });

  it('Writer 失败：两条日志，合同保留且无候选', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider } = createC1Provider({
      writerError: new ModelProviderError('MODEL_HTTP_ERROR', '模型服务返回 HTTP 502', {
        retryable: false,
        status: 502,
      }),
    });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    const logs = await llmLogs(taskId);
    expect(logs.map((log) => log.stage)).toEqual([
      'agent:novel.composer@1.0.0',
      'agent:writer.chapter@1.0.0',
    ]);
    expect(logs[0]?.success).toBe(true);
    expect(logs[1]).toMatchObject({
      success: false,
      errorCode: 'MODEL_HTTP_ERROR',
      promptTokens: 0,
      completionTokens: 0,
    });
    expect(await db.chapterContract.count({ where: { generationTaskId: taskId } })).toBe(1);
    expect(await db.chapterCandidate.count({ where: { workId: chain.workId } })).toBe(0);
  });

  it('Writer 超时重试：Composer 1 条 + Writer 2 条（含一次失败）', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    let writerAttempts = 0;
    const { provider } = createC1Provider({
      onWriter: async () => {
        writerAttempts += 1;
        if (writerAttempts === 1) {
          throw new ModelProviderError('MODEL_TIMEOUT', '模型服务超时', { retryable: true });
        }
      },
    });
    const runner = runnerFor(provider);

    await expect(runner.runOnce()).resolves.toBe('retried');
    const firstAttempt = await llmLogs(taskId);
    expect(firstAttempt.map((log) => [log.stage, log.success])).toEqual([
      ['agent:novel.composer@1.0.0', true],
      ['agent:writer.chapter@1.0.0', false],
    ]);

    await expect(runner.runOnce()).resolves.toBe('succeeded');
    const all = await llmLogs(taskId);
    const composerLogs = all.filter((log) => log.stage === 'agent:novel.composer@1.0.0');
    const writerLogs = all.filter((log) => log.stage === 'agent:writer.chapter@1.0.0');
    expect(composerLogs).toHaveLength(1);
    expect(writerLogs).toHaveLength(2);
    expect(writerLogs.filter((log) => log.success)).toHaveLength(1);
    expect(writerLogs.filter((log) => !log.success)).toHaveLength(1);
    expect(await db.chapterCandidate.count({ where: { generationTaskId: taskId } })).toBe(1);
  });

  it('已有合同与候选 → Provider 0 次，不新增任何日志', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    const contract = await seedFrozenContract(taskId, chapter.chapterId, chain.workId);
    const candidate = await seedCandidate(taskId, chapter.chapterId, chain.workId, contract.id);
    await createGenerationTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      requestId: `review:${candidate.id}`,
      taskType: CHAPTER_REVIEW_TASK_TYPE,
      inputSnapshot: { candidateId: candidate.id },
      provider: 'mock',
      model: 'mock-model',
      maxAttempts: 1,
    });
    const { provider, calls } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    expect(calls.composer).toHaveLength(0);
    expect(calls.writer).toHaveLength(0);
    expect(await llmLogs(taskId)).toHaveLength(0);
  });
});

describe('Agent 校验边界的计量（REV-02）', () => {
  it('Composer 返回非法 JSON → 1 条 failure，不写 success', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider, calls } = createC1Provider({
      composerOutput: () => ({ invalid: true }),
    });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    expect(calls.composer).toHaveLength(1);
    expect((await taskRow(taskId)).errorCode).toBe('AGENT_OUTPUT_INVALID');
    const logs = await llmLogs(taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      stage: 'agent:novel.composer@1.0.0',
      success: false,
      errorCode: 'AGENT_OUTPUT_INVALID',
    });
    // Provider 已返回结果，metadata 必须保留（不是 0）。
    expect(logs[0]?.promptTokens).toBe(10);
    expect(await db.chapterContract.count({ where: { workId: chain.workId } })).toBe(0);
  });

  it('Composer Schema 通过但语义校验失败 → 1 条 failure', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider } = createC1Provider({
      composerOutput: (input) => ({
        ...buildNovelChapterComposerMockOutput(parseComposerInput(input)),
        targetWords: C1_TARGET_WORDS + 1,
      }),
    });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    expect((await taskRow(taskId)).errorCode).toBe('AGENT_OUTPUT_INVALID');
    const logs = await llmLogs(taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      stage: 'agent:novel.composer@1.0.0',
      success: false,
      errorCode: 'AGENT_OUTPUT_INVALID',
    });
    expect(await db.chapterContract.count({ where: { workId: chain.workId } })).toBe(0);
  });

  it('Writer 正文过短 → Composer success + Writer failure，无候选 / review', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider } = createC1Provider({ text: '太短了' });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    expect((await taskRow(taskId)).errorCode).toBe('AGENT_OUTPUT_INVALID');
    const logs = await llmLogs(taskId);
    expect(logs.map((log) => [log.stage, log.success, log.errorCode])).toEqual([
      ['agent:novel.composer@1.0.0', true, null],
      ['agent:writer.chapter@1.0.0', false, 'AGENT_OUTPUT_INVALID'],
    ]);
    expect(await db.chapterCandidate.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await reviewTasks(chain.workId)).toHaveLength(0);
  });

  it('Writer 正文超长 → Composer success + Writer failure，无候选 / review', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider } = createC1Provider({ text: 'a'.repeat(MAX_DRAFT_CHARS + 1) });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    expect((await taskRow(taskId)).errorCode).toBe('AGENT_OUTPUT_INVALID');
    const logs = await llmLogs(taskId);
    expect(logs.map((log) => [log.stage, log.success, log.errorCode])).toEqual([
      ['agent:novel.composer@1.0.0', true, null],
      ['agent:writer.chapter@1.0.0', false, 'AGENT_OUTPUT_INVALID'],
    ]);
    expect(await db.chapterCandidate.count({ where: { workId: chain.workId } })).toBe(0);
    expect(await reviewTasks(chain.workId)).toHaveLength(0);
  });

  it('Agent 输入在 Provider 前失败 → 0 次调用且 0 条日志', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    await breakStoryBibleVersion(chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider, calls } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    expect(calls.composer).toHaveLength(0);
    expect(calls.writer).toHaveLength(0);
    expect(await llmLogs(taskId)).toHaveLength(0);
  });

  it('Writer Provider 超时 → 1 条 failure 并保留 callMetadata', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
      maxAttempts: 1,
    });
    const { provider } = createC1Provider({
      writerError: new ModelProviderError('MODEL_TIMEOUT', '模型服务超时', {
        retryable: false,
        callMetadata: {
          provider: 'mock',
          model: 'mock-model',
          usage: { promptTokens: 21, completionTokens: 5 },
          latencyMs: 9,
        },
      }),
    });

    await expect(runnerFor(provider).runOnce()).resolves.toBe('failed');

    const logs = await llmLogs(taskId);
    expect(logs.map((log) => [log.stage, log.success])).toEqual([
      ['agent:novel.composer@1.0.0', true],
      ['agent:writer.chapter@1.0.0', false],
    ]);
    expect(logs[1]).toMatchObject({
      provider: 'mock',
      model: 'mock-model',
      promptTokens: 21,
      completionTokens: 5,
      latencyMs: 9,
      errorCode: 'MODEL_TIMEOUT',
    });
    expect(await db.chapterContract.count({ where: { workId: chain.workId } })).toBe(1);
    expect(await db.chapterCandidate.count({ where: { workId: chain.workId } })).toBe(0);
  });
});

describe('C1 task_contexts 记录实际来源', () => {
  it('C1 上下文含 chapter / Story Bible / Outline / 七类 refs / 前章摘要', async () => {
    const chain = await newChain();
    const prior = await seedPriorFinalizedChapter(chain, 1);
    const chapter = await db.chapter.create({
      data: { workId: chain.workId, chapterNo: 2, title: '第 2 章' },
      select: { id: true, chapterNo: true },
    });
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.id,
    });
    const { provider } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    const rows = await taskContextRows(taskId);
    const types = rows.map((row) => row.contextType);
    expect(types).toContain('chapter');
    expect(rows[0]).toMatchObject({ contextType: 'chapter', refId: chapter.id });

    const storyBible = await db.storyBible.findUniqueOrThrow({
      where: { id: chain.storyBibleId },
      select: { currentVersion: true },
    });
    const bibleRow = rows.find((row) => row.contextType === 'story_bible');
    expect(bibleRow?.refId).toBe(chain.storyBibleId);
    expect(bibleRow?.snippet).toContain(`Story Bible v${storyBible.currentVersion}`);

    const outline = await db.novelArtifact.findFirstOrThrow({
      where: { runId: chain.runId, artifactType: 'chapter_outline' },
      select: { id: true, currentRevision: true },
    });
    const outlineRow = rows.find((row) => row.contextType === 'chapter_outline');
    expect(outlineRow).toMatchObject({ refId: outline.id });
    expect(outlineRow?.snippet).toContain(`revision ${outline.currentRevision}`);

    for (const key of COMPOSER_SOURCE_KEYS) {
      const artifact = await db.novelArtifact.findFirstOrThrow({
        where: { runId: chain.runId, artifactType: key },
        select: { id: true, currentRevision: true },
      });
      const row = rows.find((item) => item.contextType === `source_ref:${key}`);
      expect(row, `缺少 source_ref:${key}`).toBeDefined();
      expect(row?.refId).toBe(artifact.id);
      expect(row?.snippet).toContain(`revision ${artifact.currentRevision}`);
    }

    const summaryRow = rows.find((row) => row.contextType === 'prior_chapter_summary');
    expect(summaryRow).toBeDefined();
    expect(summaryRow?.snippet).toBe('前章摘要 1');
    // 前章摘要正文不落 task_contexts。
    expect(summaryRow?.snippet).not.toContain('摘要：');

    // 只记安全引用：snippet ≤ 500，且不含正文 / prompt。
    for (const row of rows) {
      const snippet = row.snippet ?? '';
      expect(snippet.length).toBeLessThanOrEqual(500);
      expect(snippet).not.toContain(C1_LONG_TEXT);
      expect(snippet).not.toContain('"messages"');
    }
    expect(prior.summaryId).toBeDefined();
  });

  it('C1 上下文不含 legacy Entity / work_direction 来源', async () => {
    const chain = await newChain();
    const chapter = await seedC1Chapter(db, chain);
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    const { provider } = createC1Provider({});

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    const types = (await taskContextRows(taskId)).map((row) => row.contextType);
    for (const legacyType of [
      'character',
      'realm_level',
      'faction',
      'work_direction',
      'context.truncated',
    ]) {
      expect(types).not.toContain(legacyType);
    }
    expect(types.filter((type) => type.startsWith('source_ref:'))).toHaveLength(
      COMPOSER_SOURCE_KEYS.length,
    );
  });

  it('legacy 未绑定 Work 的 task_contexts 与旧行为一致', async () => {
    const fixture = await newLegacyFixture();
    const { provider } = createChapterProvider(
      {},
      { plan: defaultPlannerOutput(fixture), text: longDraft() },
    );
    const task = await createLegacyTask(fixture);

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    const rows = await taskContextRows(task.id);
    const types = rows.map((row) => row.contextType);
    expect(types).toEqual([
      'chapter',
      'character',
      'character',
      'realm_level',
      'realm_level',
      'faction',
      'work_direction',
    ]);
    expect(rows[0]?.refId).toBe(fixture.chapterId);
    expect(rows.filter((row) => row.contextType === 'character').map((row) => row.refId)).toEqual(
      fixture.characters.map((entity) => entity.id),
    );
    for (const legacyType of ['story_bible', 'chapter_outline', 'prior_chapter_summary']) {
      expect(types).not.toContain(legacyType);
    }
    expect(types.some((type) => type.startsWith('source_ref:'))).toBe(false);
  });
});

describe('legacy 全量回归（C1 不介入）', () => {
  it('未绑定 Work 的多人物 legacy 流程仍成功且 C1 Provider 不被调用', async () => {
    const fixture = await newLegacyFixture();
    await addCharacters(db, fixture, 3);
    const { provider, calls } = createChapterProvider(
      {},
      { plan: defaultPlannerOutput(fixture), text: longDraft() },
    );
    const task = await createLegacyTask(fixture);

    await expect(runnerFor(provider).runOnce()).resolves.toBe('succeeded');

    expect(calls.planner).toHaveLength(1);
    expect(calls.writer).toHaveLength(1);
    expect(await db.chapterCandidate.count({ where: { generationTaskId: task.id } })).toBe(1);
    expect(await db.novelRunWorkBinding.count({ where: { workId: fixture.workId } })).toBe(0);
  });
});
