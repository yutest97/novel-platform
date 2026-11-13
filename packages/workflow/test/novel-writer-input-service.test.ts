/**
 * C1-C-E：Writer DB 输入装配与纯调用（真实 PostgreSQL）。
 *
 * 覆盖：
 * - 合法 task + frozen contract + completed bound run → 正文 / wordCount / DTO；
 * - 无合同、错归属合同、非 chapter.draft、随机 task → 拒绝且 Provider 0 次；
 * - run 未完成 / 无 binding / Story Bible 缺失 / draft source / 非当前 revision
 *   → 拒绝且 Provider 0 次；
 * - 前章摘要只取同 Work、更早、finalized、当前最新正式版本；
 * - Provider 失败 / 输出过短 / 超长 → 稳定错误与零业务写入；
 * - 成功与失败均不写候选 / 正式版本 / Reviewer task / Entity / WorkSetting，
 *   也不改 run / task / chapter 状态。
 */

import { randomUUID } from 'node:crypto';

import { AUDIT_ACTIONS } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AgentOutputInvalidError } from '../src/agent.js';
import { decideArtifact } from '../src/novel/artifact-approval.js';
import {
  createCharactersCandidate,
  requestCharactersApproval,
} from '../src/novel/characters-service.js';
import {
  createChapterOutlineCandidate,
  requestChapterOutlineApproval,
} from '../src/novel/chapter-outline-service.js';
import { createNovelChapterComposerMockProvider } from '../src/novel/chapter-composer-mock.js';
import type { NovelChapterOutlineOutput } from '../src/novel/chapter-outline-agent.js';
import { persistComposedChapterContract } from '../src/novel/chapter-contract-persistence-service.js';
import { createConceptCandidate, requestConceptApproval } from '../src/novel/concept-service.js';
import {
  createMasterOutlineCandidate,
  requestMasterOutlineApproval,
} from '../src/novel/master-outline-service.js';
import { ModelProviderError, type ModelJsonInput, type ModelProvider } from '../src/model-types.js';
import { createNovelMockProvider } from '../src/novel/novel-mock-provider.js';
import { createPlotCandidate, requestPlotApproval } from '../src/novel/plot-service.js';
import { MockProvider } from '../src/providers/mock.js';
import { createGenerationTask } from '../src/queue.js';
import { claimNextTask } from '../src/queue.js';
import { startNovelRun } from '../src/novel/service.js';
import { projectStoryBibleV1 } from '../src/novel/story-bible-service.js';
import {
  createVolumeOutlineCandidate,
  requestVolumeOutlineApproval,
} from '../src/novel/volume-outline-service.js';
import { bindNovelRunToWorkCore } from '../src/novel/work-binding-service.js';
import { createWorldCandidate, requestWorldApproval } from '../src/novel/world-service.js';
import { composeNovelChapterDraft } from '../src/novel/writer-input-service.js';
import { CHAPTER_DRAFT_TASK_TYPE, CHAPTER_REVIEW_TASK_TYPE } from '../src/chapter/types.js';
import type { TaskFence } from '../src/chapter/persistence.js';
import { closeTestDb, createTestUser, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId: string;
let otherAuthorId: string;
const createdRuns: string[] = [];
const createdWorks: string[] = [];

const CLEANUP_TABLES = [
  'story_bible_nodes',
  'story_bible_versions',
  'story_bibles',
  'novel_run_work_bindings',
  'novel_artifact_decisions',
  'novel_artifact_revisions',
  'novel_artifacts',
  'novel_agent_calls',
  'novel_run_steps',
  'novel_runs',
  'chapter_contracts',
  'chapter_summaries',
  'chapter_versions',
  'chapters',
] as const;

const STYLE = { tone: '冷峻', pointOfView: '第三人称限知', pacing: '中速' } as const;
const TARGET_WORDS = 3000;
const WORKER_ID = 'writer-input-worker';
const LONG_TEXT = '雨落在青瓦上，他数着更声。'.repeat(200);

interface Fixture {
  readonly runId: string;
  readonly workId: string;
  readonly storyBibleId: string;
  readonly chapterId: string;
  readonly chapterNo: number;
  readonly taskId: string;
  readonly fence: TaskFence;
  readonly contractId: string;
  readonly contractVersionNo: number;
  readonly outlineArtifactId: string;
  readonly outlineRevisionNo: number;
}

interface WriterInputParsed {
  readonly contract: {
    goal: string;
    mustInclude: string[];
    mustNotInclude: string[];
    characters: string[];
    scenes: unknown[];
    targetWords: number;
  };
  readonly characters: { id: string; name: string; summary: string }[];
  readonly realms: { id: string; name: string; summary: string }[];
  readonly style: { tone: string; pointOfView: string; pacing: string };
  readonly targetWords: number;
}

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
  otherAuthorId = (await createTestUser(db, 'author')).id;
});

afterEach(async () => {
  if (createdRuns.length === 0 && createdWorks.length === 0) {
    return;
  }
  await db.$transaction(
    async (tx) => {
      for (const table of CLEANUP_TABLES) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      const authors = { in: [authorId, otherAuthorId] };
      const workIds = { in: createdWorks };
      await tx.storyBibleNode.deleteMany({
        where: { version: { storyBible: { authorId: authors } } },
      });
      await tx.storyBibleVersion.deleteMany({ where: { storyBible: { authorId: authors } } });
      await tx.storyBible.deleteMany({ where: { authorId: authors } });
      await tx.novelRunWorkBinding.deleteMany({ where: { authorId: authors } });
      await tx.novelArtifactDecision.deleteMany({
        where: { artifact: { runId: { in: createdRuns } } },
      });
      await tx.novelArtifactRevision.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelArtifact.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelAgentCall.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelRunStep.deleteMany({ where: { runId: { in: createdRuns } } });
      await tx.novelRun.deleteMany({ where: { id: { in: createdRuns } } });
      await tx.chapterContract.deleteMany({ where: { workId: workIds } });
      await tx.chapterSummary.deleteMany({ where: { workId: workIds } });
      await tx.chapterVersion.deleteMany({ where: { workId: workIds } });
      await tx.generationTask.deleteMany({ where: { workId: workIds } });
      await tx.chapter.deleteMany({ where: { workId: workIds } });
      await tx.workSetting.deleteMany({ where: { workId: workIds } });
      await tx.work.deleteMany({ where: { authorId: authors } });
      for (const table of CLEANUP_TABLES) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
      }
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
  createdRuns.length = 0;
  createdWorks.length = 0;
});

afterAll(async () => {
  // 审计日志 append-only，删除用户会触发 SET NULL 而被触发器拦住；
  // 测试库每次全量重建，因此账号保留、只断连接。
  await closeTestDb();
});

async function tamperWithDisabledTriggers(
  tables: readonly string[],
  action: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<void> {
  await db.$transaction(
    async (tx) => {
      for (const table of tables) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      await action(tx);
      for (const table of tables) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
      }
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
}

async function holdRun(runId: string): Promise<void> {
  const run = await db.novelRun.findUniqueOrThrow({ where: { id: runId } });
  if (run.status !== 'queued') {
    return;
  }
  await db.novelRun.update({
    where: { id: runId },
    data: {
      status: 'running',
      stateVersion: run.stateVersion + 1,
      lockedBy: 'writer-input-test',
      leaseUntil: new Date(Date.now() + 60 * 60_000),
      heartbeatAt: new Date(),
    },
  });
}

async function markRunCompleted(runId: string): Promise<void> {
  const run = await db.novelRun.findUniqueOrThrow({ where: { id: runId } });
  if (run.status === 'completed') {
    return;
  }
  await db.novelRun.update({
    where: { id: runId },
    data: {
      status: 'completed',
      stateVersion: run.stateVersion + 1,
      completedAt: new Date(),
      lockedBy: null,
      leaseUntil: null,
      heartbeatAt: null,
    },
  });
}

/** 造七类 approved 链，投影 Story Bible 并绑定 Work。 */
async function seedApprovedWork(): Promise<{
  runId: string;
  workId: string;
  storyBibleId: string;
}> {
  const work = await db.work.create({
    data: {
      authorId,
      title: `C1-C-E 作品-${randomUUID().slice(0, 8)}`,
      genreRulePackage: 'xuanhuan',
    },
    select: { id: true },
  });
  createdWorks.push(work.id);

  const run = await startNovelRun(db, {
    authorId,
    requestText: '写一部关于海边小镇的悬疑成长长篇。',
  });
  createdRuns.push(run.runId);
  await holdRun(run.runId);

  const latestRun = async () => db.novelRun.findUniqueOrThrow({ where: { id: run.runId } });
  const approveLatest = async (artifactType: string): Promise<void> => {
    const artifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId: run.runId, artifactType },
    });
    const requestInput = {
      authorId,
      runId: run.runId,
      artifactId: artifact.id,
      revisionNo: artifact.currentRevision,
      expectedRunVersion: (await latestRun()).stateVersion,
    };
    if (artifactType === 'concept') {
      await requestConceptApproval(db, requestInput);
    } else if (artifactType === 'world') {
      await requestWorldApproval(db, requestInput);
    } else if (artifactType === 'characters') {
      await requestCharactersApproval(db, requestInput);
    } else if (artifactType === 'plot') {
      await requestPlotApproval(db, requestInput);
    } else if (artifactType === 'master_outline') {
      await requestMasterOutlineApproval(db, requestInput);
    } else if (artifactType === 'volume_outline') {
      await requestVolumeOutlineApproval(db, requestInput);
    } else if (artifactType === 'chapter_outline') {
      await requestChapterOutlineApproval(db, requestInput);
    }
    await decideArtifact(db, {
      authorId,
      runId: run.runId,
      artifactId: artifact.id,
      expectedRunVersion: (await latestRun()).stateVersion,
      revisionNo: artifact.currentRevision,
      decision: 'approved',
    });
    await holdRun(run.runId);
  };

  await createConceptCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'concept' }),
  });
  await approveLatest('concept');
  await createWorldCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'world' }),
  });
  await approveLatest('world');
  await createCharactersCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'characters' }),
  });
  await approveLatest('characters');
  await createPlotCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider({ coordinatorMode: 'plot' }),
  });
  await approveLatest('plot');
  await createMasterOutlineCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('master_outline');
  await createVolumeOutlineCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('volume_outline');
  await createChapterOutlineCandidate(db, {
    authorId,
    runId: run.runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('chapter_outline');

  await markRunCompleted(run.runId);
  const binding = await bindNovelRunToWorkCore(db, {
    authorId,
    runId: run.runId,
    workId: work.id,
  });
  const storyBible = await projectStoryBibleV1(db, {
    authorId,
    bindingId: binding.bindingId,
  });
  return { runId: run.runId, workId: work.id, storyBibleId: storyBible.storyBibleId };
}

async function createDraftTask(
  workId: string,
  chapterId: string,
  taskType = CHAPTER_DRAFT_TASK_TYPE,
): Promise<{ taskId: string; fence: TaskFence }> {
  const { task } = await createGenerationTask(db, {
    authorId,
    workId,
    chapterId,
    requestId: `c1ce-${randomUUID()}`,
    taskType,
    inputSnapshot: { targetWords: TARGET_WORDS },
    provider: 'mock',
    model: 'mock-model',
    maxAttempts: 3,
  });
  const claimed = await claimNextTask(db, { workerId: WORKER_ID, leaseMs: 60_000 });
  expect(claimed?.id).toBe(task.id);
  return {
    taskId: task.id,
    fence: { taskId: task.id, workId, chapterId, workerId: WORKER_ID, authorId },
  };
}

async function seedWriterFixture(chapterNoOverride?: number): Promise<Fixture> {
  const chain = await seedApprovedWork();
  const artifact = await db.novelArtifact.findFirstOrThrow({
    where: { runId: chain.runId, artifactType: 'chapter_outline' },
    select: { id: true, currentRevision: true },
  });
  const revision = await db.novelArtifactRevision.findFirstOrThrow({
    where: { artifactId: artifact.id, revisionNo: artifact.currentRevision },
    select: { content: true },
  });
  const outline = revision.content as unknown as NovelChapterOutlineOutput;
  const chapterNo = chapterNoOverride ?? outline.volumes[0]?.chapters[0]?.chapterNo;
  if (chapterNo === undefined) {
    throw new Error('approved chapter_outline 缺少章节');
  }
  const chapter = await db.chapter.create({
    data: { workId: chain.workId, chapterNo, title: `第 ${chapterNo} 章` },
    select: { id: true },
  });
  const draft = await createDraftTask(chain.workId, chapter.id);
  const frozen = await persistComposedChapterContract(db, {
    authorId,
    fence: draft.fence,
    runId: chain.runId,
    chapterNo,
    style: STYLE,
    targetWords: TARGET_WORDS,
    provider: createNovelChapterComposerMockProvider(),
  });
  return {
    runId: chain.runId,
    workId: chain.workId,
    storyBibleId: chain.storyBibleId,
    chapterId: chapter.id,
    chapterNo,
    taskId: draft.taskId,
    fence: draft.fence,
    contractId: frozen.contractId,
    contractVersionNo: frozen.contractVersionNo,
    outlineArtifactId: artifact.id,
    outlineRevisionNo: artifact.currentRevision,
  };
}

function parseWriterInput(input: ModelJsonInput): WriterInputParsed {
  const user = [...input.messages].reverse().find((message) => message.role === 'user');
  if (user === undefined) {
    throw new Error('缺少 user 消息');
  }
  return JSON.parse(user.content) as WriterInputParsed;
}

function createWriterProvider(text: string): {
  provider: ModelProvider;
  calls: WriterInputParsed[];
} {
  const calls: WriterInputParsed[] = [];
  const provider = new MockProvider({
    json: (input) => {
      calls.push(parseWriterInput(input));
      return { text };
    },
    model: 'mock-writer',
  });
  return { provider, calls };
}

function createFailingProvider(): ModelProvider {
  const fail = async (): Promise<never> => {
    throw new ModelProviderError('MODEL_TIMEOUT', '模型调用超时', { retryable: true });
  };
  return {
    name: 'mock',
    defaultModel: 'mock-writer',
    generateJson: fail,
    generateText: fail,
  };
}

async function compose(
  fixture: Fixture,
  provider: ModelProvider = createWriterProvider(LONG_TEXT).provider,
  fence: TaskFence = fixture.fence,
) {
  return composeNovelChapterDraft(db, {
    authorId,
    fence,
    style: STYLE,
    provider,
  });
}

async function seedPriorChapter(
  workId: string,
  chapterNo: number,
  summary: string | null,
  options: { finalized?: boolean; staleSummary?: boolean } = {},
): Promise<void> {
  const chapter = await db.chapter.create({
    data: { workId, chapterNo, title: `第${chapterNo}章` },
    select: { id: true },
  });
  const content = `第${chapterNo}章正文：${'雨落在青瓦上，他数着更声。'.repeat(120)}`;
  const first = await db.chapterVersion.create({
    data: {
      workId,
      chapterId: chapter.id,
      versionNo: 1,
      content,
      wordCount: content.length,
      source: 'human',
      createdBy: authorId,
    },
    select: { id: true },
  });
  if (options.finalized !== false) {
    await db.chapter.update({ where: { id: chapter.id }, data: { status: 'finalized' } });
  }
  if (options.staleSummary === true) {
    await db.chapterVersion.create({
      data: {
        workId,
        chapterId: chapter.id,
        versionNo: 2,
        content: `${content}（修订）`,
        wordCount: content.length + 3,
        source: 'human',
        createdBy: authorId,
      },
      select: { id: true },
    });
  }
  if (summary !== null) {
    await db.chapterSummary.create({
      data: {
        workId,
        chapterId: chapter.id,
        sourceVersionId: first.id,
        agentName: 'summarizer.chapter',
        agentVersion: '1.0.0',
        provider: 'mock',
        model: 'mock-model',
        summary,
      },
    });
  }
}

async function expectTaskInvalid(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toMatchObject({ code: 'TASK_INPUT_INVALID' });
    return;
  }
  throw new Error('预期 TASK_INPUT_INVALID，实际成功');
}

async function readContractCharacters(fixture: Fixture): Promise<string[]> {
  const row = await db.chapterContract.findUniqueOrThrow({
    where: { id: fixture.contractId },
    select: { sceneBeats: true },
  });
  return (row.sceneBeats as unknown as { characters?: string[] }).characters ?? [];
}

async function readStoryBibleCharacterTitles(fixture: Fixture): Promise<string[]> {
  const nodes = await db.storyBibleNode.findMany({
    where: { storyBibleId: fixture.storyBibleId, versionNo: 1, nodeType: 'character' },
    select: { title: true, nodeKey: true },
    orderBy: [{ ordinal: 'asc' }, { nodeKey: 'asc' }],
  });
  return nodes
    .filter(
      (node) =>
        node.nodeKey.length >= 1 &&
        node.nodeKey.length <= 64 &&
        node.title.length >= 1 &&
        node.title.length <= 60,
    )
    .map((node) => node.title);
}

/** 合同行不可变：测试临时关闭触发器改写 scene_beats 后立即恢复。 */
async function updateContractCharacters(fixture: Fixture, characters: string[]): Promise<void> {
  await tamperWithDisabledTriggers(['chapter_contracts'], async (tx) => {
    const row = await tx.chapterContract.findUniqueOrThrow({
      where: { id: fixture.contractId },
      select: { sceneBeats: true },
    });
    const beats = row.sceneBeats as Record<string, unknown>;
    await tx.chapterContract.update({
      where: { id: fixture.contractId },
      data: { sceneBeats: { ...beats, characters } as never },
    });
  });
}

/** Story Bible 节点 append-only：测试临时关闭触发器改写当前版本人物标题。 */
async function renameStoryBibleCharacters(
  fixture: Fixture,
  nameOf: (index: number) => string,
): Promise<void> {
  await tamperWithDisabledTriggers(['story_bible_nodes'], async (tx) => {
    const nodes = await tx.storyBibleNode.findMany({
      where: { storyBibleId: fixture.storyBibleId, versionNo: 1, nodeType: 'character' },
      select: { id: true },
      orderBy: [{ ordinal: 'asc' }, { nodeKey: 'asc' }],
    });
    for (const [index, node] of nodes.entries()) {
      await tx.storyBibleNode.update({
        where: { id: node.id },
        data: { title: nameOf(index) },
      });
    }
  });
}

async function sideEffectCounts(workId: string): Promise<Record<string, number>> {
  return {
    candidates: await db.chapterCandidate.count({ where: { workId } }),
    versions: await db.chapterVersion.count({ where: { workId } }),
    summaries: await db.chapterSummary.count({ where: { workId } }),
    entities: await db.entity.count({ where: { workId } }),
    settings: await db.workSetting.count({ where: { workId } }),
    reviewTasks: await db.generationTask.count({
      where: { workId, taskType: CHAPTER_REVIEW_TASK_TYPE },
    }),
    contractAudits: await db.auditLog.count({
      where: { action: AUDIT_ACTIONS.CHAPTER_CONTRACT_FROZEN, targetType: 'chapter' },
    }),
  };
}

describe('composeNovelChapterDraft', () => {
  it('合法 task + frozen contract + completed bound run → 返回正文与 wordCount', async () => {
    const fixture = await seedWriterFixture();
    const capture = createWriterProvider(LONG_TEXT);

    const result = await compose(fixture, capture.provider);

    expect(result.runId).toBe(fixture.runId);
    expect(result.chapterNo).toBe(fixture.chapterNo);
    expect(result.contractId).toBe(fixture.contractId);
    expect(result.contractVersionNo).toBe(fixture.contractVersionNo);
    expect(result.chapterOutlineArtifactId).toBe(fixture.outlineArtifactId);
    expect(result.chapterOutlineRevisionNo).toBe(fixture.outlineRevisionNo);
    expect(result.storyBibleId).toBe(fixture.storyBibleId);
    expect(result.storyBibleVersionNo).toBe(1);
    expect(result.text).toBe(LONG_TEXT.trim());
    expect(result.wordCount).toBe(Array.from(LONG_TEXT.replace(/\s/gu, '')).length);
    expect(result.provider).toBe('mock');
    expect(result.model).toBe('mock-writer');
    expect(result.usage.promptTokens).toBeGreaterThan(0);
    expect(capture.calls).toHaveLength(1);

    const contractCharacters = await readContractCharacters(fixture);
    expect(contractCharacters.length).toBeGreaterThan(0);
    const picked = capture.calls[0]?.characters.map((entity) => entity.name) ?? [];
    expect(picked).toHaveLength(contractCharacters.length);
    expect(new Set(picked)).toEqual(new Set(contractCharacters));
  });

  it('DTO 恰为白名单，且不含 prompt / raw / Key / lease / requestText', async () => {
    const fixture = await seedWriterFixture();
    const result = await compose(fixture);

    expect(Object.keys(result).sort()).toEqual(
      [
        'chapterNo',
        'chapterOutlineArtifactId',
        'chapterOutlineRevisionNo',
        'contractId',
        'contractVersionNo',
        'model',
        'provider',
        'runId',
        'storyBibleId',
        'storyBibleVersionNo',
        'text',
        'usage',
        'wordCount',
      ].sort(),
    );
    const serialized = JSON.stringify(result);
    for (const forbidden of [
      'requestText',
      'authorFocus',
      'raw',
      'apiKey',
      'cookie',
      'lease',
      'lockedBy',
      '正文',
    ]) {
      expect(serialized.includes(forbidden)).toBe(false);
    }
  });

  it('当前 task 没有 frozen 合同 → 拒绝且 Provider 0 次', async () => {
    const fixture = await seedWriterFixture();
    const second = await createDraftTask(fixture.workId, fixture.chapterId);
    const capture = createWriterProvider(LONG_TEXT);

    await expectTaskInvalid(compose(fixture, capture.provider, second.fence));
    expect(capture.calls).toHaveLength(0);
  });

  it('合同属于其他 chapter / fence work 不一致 → 拒绝且 Provider 0 次', async () => {
    const fixture = await seedWriterFixture();
    const otherChapter = await db.chapter.create({
      data: { workId: fixture.workId, chapterNo: fixture.chapterNo + 1, title: '其他章节' },
      select: { id: true },
    });
    const otherWork = await db.work.create({
      data: {
        authorId,
        title: `C1-C-E 其他作品-${randomUUID().slice(0, 8)}`,
        genreRulePackage: 'xuanhuan',
      },
      select: { id: true },
    });
    createdWorks.push(otherWork.id);
    const capture = createWriterProvider(LONG_TEXT);

    // 生产库由 task/chapter/work 复合外键保证合同归属，且合同行本身不可 UPDATE；
    // 测试临时关闭 USER 触发器并移除该复合外键，制造"合同行 chapter 与 task
    // 不一致"的损坏状态，断言后恢复。
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "chapter_contracts" DISABLE TRIGGER USER');
      await tx.$executeRawUnsafe(
        'ALTER TABLE "chapter_contracts" DROP CONSTRAINT "chapter_contracts_task_chapter_work_fkey"',
      );
      await tx.chapterContract.update({
        where: { id: fixture.contractId },
        data: { chapterId: otherChapter.id },
      });
    });
    try {
      await expectTaskInvalid(compose(fixture, capture.provider));
    } finally {
      await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('ALTER TABLE "chapter_contracts" DISABLE TRIGGER USER');
        await tx.chapterContract.update({
          where: { id: fixture.contractId },
          data: { chapterId: fixture.chapterId },
        });
        await tx.$executeRawUnsafe(
          'ALTER TABLE "chapter_contracts" ADD CONSTRAINT "chapter_contracts_task_chapter_work_fkey" ' +
            'FOREIGN KEY ("generation_task_id", "chapter_id", "work_id") ' +
            'REFERENCES "generation_tasks"("id", "chapter_id", "work_id") ON DELETE RESTRICT ON UPDATE CASCADE',
        );
        await tx.$executeRawUnsafe('ALTER TABLE "chapter_contracts" ENABLE TRIGGER USER');
      });
    }

    await expectTaskInvalid(
      compose(fixture, capture.provider, { ...fixture.fence, workId: otherWork.id }),
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('非 chapter.draft task → 拒绝且 Provider 0 次', async () => {
    const fixture = await seedWriterFixture();
    const reviewTask = await createDraftTask(
      fixture.workId,
      fixture.chapterId,
      CHAPTER_REVIEW_TASK_TYPE,
    );
    const capture = createWriterProvider(LONG_TEXT);

    await expectTaskInvalid(compose(fixture, capture.provider, reviewTask.fence));
    expect(capture.calls).toHaveLength(0);
  });

  it('随机 task / 跨作者 task → 统一稳定错误且 Provider 0 次', async () => {
    const fixture = await seedWriterFixture();
    const capture = createWriterProvider(LONG_TEXT);

    await expectTaskInvalid(
      compose(fixture, capture.provider, {
        ...fixture.fence,
        taskId: randomUUID(),
      }),
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('run 未 completed → 拒绝且 Provider 0 次', async () => {
    const fixture = await seedWriterFixture();
    await tamperWithDisabledTriggers(['novel_runs'], async (tx) => {
      await tx.novelRun.update({
        where: { id: fixture.runId },
        data: {
          status: 'running',
          completedAt: null,
          lockedBy: 'writer-input-test',
          leaseUntil: new Date(Date.now() + 60_000),
          heartbeatAt: new Date(),
        },
      });
    });
    const capture = createWriterProvider(LONG_TEXT);

    try {
      await compose(fixture, capture.provider);
      throw new Error('预期 run 状态错误');
    } catch (error) {
      expect(error).toMatchObject({ code: 'NOVEL_RUN_INVALID_STATE' });
    }
    expect(capture.calls).toHaveLength(0);
  });

  it('Work 没有正式 binding → 拒绝且 Provider 0 次', async () => {
    const fixture = await seedWriterFixture();
    await tamperWithDisabledTriggers(
      ['story_bible_nodes', 'story_bible_versions', 'story_bibles', 'novel_run_work_bindings'],
      async (tx) => {
        await tx.storyBibleNode.deleteMany({
          where: { version: { storyBibleId: fixture.storyBibleId } },
        });
        await tx.storyBibleVersion.deleteMany({ where: { storyBibleId: fixture.storyBibleId } });
        await tx.storyBible.delete({ where: { id: fixture.storyBibleId } });
        await tx.novelRunWorkBinding.deleteMany({ where: { workId: fixture.workId } });
      },
    );
    const capture = createWriterProvider(LONG_TEXT);

    try {
      await compose(fixture, capture.provider);
      throw new Error('预期无 binding');
    } catch (error) {
      expect(error).toMatchObject({ code: 'NOVEL_RUN_WORK_BINDING_NOT_FOUND' });
    }
    expect(capture.calls).toHaveLength(0);
  });

  it('Story Bible 缺失 → 拒绝且 Provider 0 次', async () => {
    const fixture = await seedWriterFixture();
    await tamperWithDisabledTriggers(
      ['story_bible_nodes', 'story_bible_versions', 'story_bibles'],
      async (tx) => {
        await tx.storyBibleNode.deleteMany({
          where: { version: { storyBibleId: fixture.storyBibleId } },
        });
        await tx.storyBibleVersion.deleteMany({ where: { storyBibleId: fixture.storyBibleId } });
        await tx.storyBible.delete({ where: { id: fixture.storyBibleId } });
      },
    );
    const capture = createWriterProvider(LONG_TEXT);

    try {
      await compose(fixture, capture.provider);
      throw new Error('预期 Story Bible 缺失');
    } catch (error) {
      expect(error).toMatchObject({ code: 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID' });
    }
    expect(capture.calls).toHaveLength(0);
  });

  it('Story Bible source 为 draft → 拒绝且 Provider 0 次', async () => {
    const fixture = await seedWriterFixture();
    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      const concept = await tx.novelArtifact.findFirstOrThrow({
        where: { runId: fixture.runId, artifactType: 'concept' },
        select: { id: true },
      });
      await tx.novelArtifact.update({ where: { id: concept.id }, data: { status: 'draft' } });
    });
    const capture = createWriterProvider(LONG_TEXT);

    try {
      await compose(fixture, capture.provider);
      throw new Error('预期 draft source 被拒绝');
    } catch (error) {
      expect(error).toMatchObject({ code: 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID' });
    }
    expect(capture.calls).toHaveLength(0);
  });

  it('Story Bible source 不是当前 revision → 拒绝且 Provider 0 次', async () => {
    const fixture = await seedWriterFixture();
    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      const concept = await tx.novelArtifact.findFirstOrThrow({
        where: { runId: fixture.runId, artifactType: 'concept' },
        select: { id: true, currentRevision: true },
      });
      await tx.novelArtifact.update({
        where: { id: concept.id },
        data: { currentRevision: concept.currentRevision + 1 },
      });
    });
    const capture = createWriterProvider(LONG_TEXT);

    try {
      await compose(fixture, capture.provider);
      throw new Error('预期旧 revision 被拒绝');
    } catch (error) {
      expect(error).toMatchObject({ code: 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID' });
    }
    expect(capture.calls).toHaveLength(0);
  });

  it('前章摘要只取同 Work、更早、finalized、当前最新正式版本', async () => {
    const fixture = await seedWriterFixture(4);
    await seedPriorChapter(fixture.workId, 1, '第一章摘要：旧港的雾。');
    await seedPriorChapter(fixture.workId, 2, '第二章摘要：航路失序。');
    await seedPriorChapter(fixture.workId, 3, '第三章摘要：灯链断夜前的抉择。');
    await seedPriorChapter(fixture.workId, 5, '第五章摘要：未来章不应进入。');
    await seedPriorChapter(fixture.workId, 6, '第六章摘要：未定稿不应进入。', {
      finalized: false,
    });
    await seedPriorChapter(fixture.workId, 7, '第七章摘要：旧 revision 不应进入。', {
      staleSummary: true,
    });
    const otherWork = await db.work.create({
      data: {
        authorId,
        title: `C1-C-E 其他作品-${randomUUID().slice(0, 8)}`,
        genreRulePackage: 'xuanhuan',
      },
      select: { id: true },
    });
    createdWorks.push(otherWork.id);
    await seedPriorChapter(otherWork.id, 2, '跨作品摘要不应进入。');

    const capture = createWriterProvider(LONG_TEXT);
    await compose(fixture, capture.provider);

    const priorRealms = capture.calls[0]?.realms.filter((entity) =>
      entity.id.startsWith('prior-summary:'),
    );
    expect(priorRealms).toEqual([
      expect.objectContaining({ name: '前章摘要 1', summary: '第一章摘要：旧港的雾。' }),
      expect.objectContaining({ name: '前章摘要 2', summary: '第二章摘要：航路失序。' }),
      expect.objectContaining({ name: '前章摘要 3', summary: '第三章摘要：灯链断夜前的抉择。' }),
    ]);
  });

  it('合同 goal / scenes / targetWords 原样进入 Writer，不被调用方或模型改写', async () => {
    const fixture = await seedWriterFixture();
    const contract = await db.chapterContract.findUniqueOrThrow({
      where: { id: fixture.contractId },
    });
    const beats = contract.sceneBeats as unknown as {
      characters: string[];
      scenes: unknown[];
    };
    const capture = createWriterProvider(LONG_TEXT);

    await compose(fixture, capture.provider);
    const input = capture.calls[0];
    expect(input?.contract.goal).toBe(contract.goal);
    expect(input?.contract.targetWords).toBe(contract.targetWords);
    expect(input?.contract.characters).toEqual(beats.characters);
    expect(input?.contract.scenes).toEqual(beats.scenes);
    expect(input?.targetWords).toBe(contract.targetWords);
    expect(input?.style).toEqual(STYLE);
  });

  it('Provider 失败 → 稳定传播且零业务写入', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);

    try {
      await compose(fixture, createFailingProvider());
      throw new Error('预期 Provider 失败');
    } catch (error) {
      expect(error).toBeInstanceOf(ModelProviderError);
      expect((error as ModelProviderError).code).toBe('MODEL_TIMEOUT');
    }
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
  });

  it('输出过短 / 超长 → AGENT_OUTPUT_INVALID 且零业务写入', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);

    const short = createWriterProvider('太短了。');
    try {
      await compose(fixture, short.provider);
      throw new Error('预期过短失败');
    } catch (error) {
      expect(error).toMatchObject({ code: 'AGENT_OUTPUT_INVALID' });
    }

    const long = createWriterProvider('雨'.repeat(200_001));
    try {
      await compose(fixture, long.provider);
      throw new Error('预期超长失败');
    } catch (error) {
      expect(error).toBeInstanceOf(AgentOutputInvalidError);
      expect((error as AgentOutputInvalidError).code).toBe('AGENT_OUTPUT_INVALID');
    }

    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
  });

  it('成功与失败均不写候选 / 正式版本 / Reviewer task / Entity / WorkSetting', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);
    const chapterBefore = await db.chapter.findUniqueOrThrow({
      where: { id: fixture.chapterId },
      select: { status: true },
    });
    const runBefore = await db.novelRun.findUniqueOrThrow({
      where: { id: fixture.runId },
      select: { status: true, stateVersion: true },
    });
    const taskBefore = await db.generationTask.findUniqueOrThrow({
      where: { id: fixture.taskId },
      select: { status: true, lockedBy: true },
    });

    await compose(fixture);
    await expect(compose(fixture, createWriterProvider('太短了。').provider)).rejects.toMatchObject(
      { code: 'AGENT_OUTPUT_INVALID' },
    );

    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
    expect(
      await db.chapter.findUniqueOrThrow({
        where: { id: fixture.chapterId },
        select: { status: true },
      }),
    ).toEqual(chapterBefore);
    expect(
      await db.novelRun.findUniqueOrThrow({
        where: { id: fixture.runId },
        select: { status: true, stateVersion: true },
      }),
    ).toEqual(runBefore);
    expect(
      await db.generationTask.findUniqueOrThrow({
        where: { id: fixture.taskId },
        select: { status: true, lockedBy: true },
      }),
    ).toEqual(taskBefore);
  });

  it('workerId 与 task locked_by 不一致 → 拒绝且 Provider 0 次、零写入', async () => {
    const fixture = await seedWriterFixture();
    const capture = createWriterProvider(LONG_TEXT);
    const before = await sideEffectCounts(fixture.workId);

    await expectTaskInvalid(
      compose(fixture, capture.provider, {
        ...fixture.fence,
        workerId: 'forged-writer-worker',
      }),
    );
    expect(capture.calls).toHaveLength(0);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
  });

  it('task 不是 processing → 拒绝且 Provider 0 次、零写入', async () => {
    const fixture = await seedWriterFixture();
    await db.generationTask.update({
      where: { id: fixture.taskId },
      data: { status: 'succeeded', lockedBy: null, leaseUntil: null },
    });
    const capture = createWriterProvider(LONG_TEXT);
    const before = await sideEffectCounts(fixture.workId);

    await expectTaskInvalid(compose(fixture, capture.provider));
    expect(capture.calls).toHaveLength(0);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
  });

  it('cancel_requested_at 非空 → 拒绝且 Provider 0 次、零写入', async () => {
    const fixture = await seedWriterFixture();
    await db.generationTask.update({
      where: { id: fixture.taskId },
      data: { cancelRequestedAt: new Date() },
    });
    const capture = createWriterProvider(LONG_TEXT);
    const before = await sideEffectCounts(fixture.workId);

    await expectTaskInvalid(compose(fixture, capture.provider));
    expect(capture.calls).toHaveLength(0);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
  });

  it('合同人物在 Story Bible 当前版本全部不匹配 → 拒绝且 Provider 0 次、零写入', async () => {
    const fixture = await seedWriterFixture();
    await renameStoryBibleCharacters(fixture, (index) => `合同外人物${index + 1}`);
    const capture = createWriterProvider(LONG_TEXT);
    const before = await sideEffectCounts(fixture.workId);

    await expectTaskInvalid(compose(fixture, capture.provider));
    expect(capture.calls).toHaveLength(0);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
  });

  it('合同人物只有部分匹配 → 拒绝且 Provider 0 次、零写入', async () => {
    const fixture = await seedWriterFixture();
    const titles = await readStoryBibleCharacterTitles(fixture);
    expect(titles.length).toBeGreaterThan(0);
    await updateContractCharacters(fixture, [titles[0] as string, '合同外未收录角色']);
    const capture = createWriterProvider(LONG_TEXT);
    const before = await sideEffectCounts(fixture.workId);

    await expectTaskInvalid(compose(fixture, capture.provider));
    expect(capture.calls).toHaveLength(0);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
  });

  it('合同人物为空 → 回落全部 Story Bible 人物并正常生成', async () => {
    const fixture = await seedWriterFixture();
    await updateContractCharacters(fixture, []);
    const expected = await readStoryBibleCharacterTitles(fixture);
    expect(expected.length).toBeGreaterThan(0);
    const capture = createWriterProvider(LONG_TEXT);

    const result = await compose(fixture, capture.provider);

    expect(result.wordCount).toBeGreaterThan(0);
    expect(capture.calls).toHaveLength(1);
    expect(capture.calls[0]?.contract.characters).toEqual([]);
    expect(capture.calls[0]?.characters.map((entity) => entity.name)).toEqual(expected);
  });
});
