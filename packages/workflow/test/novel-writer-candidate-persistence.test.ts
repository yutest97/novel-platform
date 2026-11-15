/**
 * C1-C-F：Writer 候选持久化与 Reviewer 入队（真实 PostgreSQL）。
 *
 * 覆盖：
 * - 合法 task / frozen contract / Writer → candidate + `in_review` + 审计 +
 *   `chapter.review` task，DTO 与落库逐字段一致；
 * - 同 task 重试复用候选（Provider 0 次）、缺 Reviewer task 同事务补齐；
 * - 不同 task 同 chapter 各自独立；
 * - Provider 前 fence 错误 → 拒绝且 Provider 0 次；
 * - Provider 返回后 worker / cancel / Story Bible 版本 / 七类 source refs /
 *   合同人物 / 章节状态变化 → 拒绝且零写入；
 * - Provider 失败保留 `drafting`，写入失败整体回滚；
 * - 不写 ChapterVersion / Entity / WorkSetting / Story Bible，DTO 不含敏感字段。
 */

import { randomUUID } from 'node:crypto';

import { AUDIT_ACTIONS } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { decideArtifact } from '../src/novel/artifact-approval.js';
import { persistNovelChapterCandidate } from '../src/novel/chapter-candidate-persistence-service.js';
import { createNovelChapterComposerMockProvider } from '../src/novel/chapter-composer-mock.js';
import type { NovelChapterOutlineOutput } from '../src/novel/chapter-outline-agent.js';
import { persistComposedChapterContract } from '../src/novel/chapter-contract-persistence-service.js';
import {
  createChapterOutlineCandidate,
  requestChapterOutlineApproval,
} from '../src/novel/chapter-outline-service.js';
import {
  createCharactersCandidate,
  requestCharactersApproval,
} from '../src/novel/characters-service.js';
import { createConceptCandidate, requestConceptApproval } from '../src/novel/concept-service.js';
import {
  createMasterOutlineCandidate,
  requestMasterOutlineApproval,
} from '../src/novel/master-outline-service.js';
import { ModelProviderError, type ModelProvider } from '../src/model-types.js';
import { createNovelMockProvider } from '../src/novel/novel-mock-provider.js';
import { createPlotCandidate, requestPlotApproval } from '../src/novel/plot-service.js';
import { claimNextTask, createGenerationTask } from '../src/queue.js';
import { startNovelRun } from '../src/novel/service.js';
import { projectStoryBibleV1 } from '../src/novel/story-bible-service.js';
import {
  createVolumeOutlineCandidate,
  requestVolumeOutlineApproval,
} from '../src/novel/volume-outline-service.js';
import { bindNovelRunToWorkCore } from '../src/novel/work-binding-service.js';
import { createWorldCandidate, requestWorldApproval } from '../src/novel/world-service.js';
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
  'chapter_candidates',
  'chapter_contracts',
  'chapter_summaries',
  'chapter_versions',
  'chapters',
] as const;

const STYLE = { tone: '冷峻', pointOfView: '第三人称限知', pacing: '中速' } as const;
const TARGET_WORDS = 3000;
const WORKER_ID = 'candidate-persistence-worker';
const LONG_TEXT = '雨落在青瓦上，他数着更声。'.repeat(200);
const REVIEW_TASK_SPEC = { provider: 'mock', model: 'mock-review' } as const;

interface Fixture {
  readonly runId: string;
  readonly workId: string;
  readonly bindingId: string;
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
      await tx.chapterCandidate.deleteMany({ where: { workId: workIds } });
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
      lockedBy: 'candidate-persistence-test',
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
  bindingId: string;
  storyBibleId: string;
}> {
  const work = await db.work.create({
    data: {
      authorId,
      title: `C1-C-F 作品-${randomUUID().slice(0, 8)}`,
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
  return {
    runId: run.runId,
    workId: work.id,
    bindingId: binding.bindingId,
    storyBibleId: storyBible.storyBibleId,
  };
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
    requestId: `c1cf-${randomUUID()}`,
    taskType,
    inputSnapshot: { targetWords: TARGET_WORDS },
    provider: 'mock',
    model: 'mock-model',
    maxAttempts: 3,
  });
  const claimed = await claimNextTask(db, { workerId: WORKER_ID, leaseMs: 60_000 });
  expect(claimed).not.toBeNull();
  let current = claimed;
  // 同一 Work 可能已有排队的 Reviewer task，按 FIFO 继续领取直到拿到本任务。
  for (let i = 0; i < 20 && current !== null && current.id !== task.id; i += 1) {
    current = await claimNextTask(db, { workerId: WORKER_ID, leaseMs: 60_000 });
  }
  expect(current?.id).toBe(task.id);
  return {
    taskId: task.id,
    fence: { taskId: task.id, workId, chapterId, workerId: WORKER_ID, authorId },
  };
}

async function seedWriterFixture(): Promise<Fixture> {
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
  const chapterNo = outline.volumes[0]?.chapters[0]?.chapterNo;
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
    bindingId: chain.bindingId,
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

/** 记录调用次数的 Provider；可在 Provider 返回前执行一次"外部状态变化"。 */
function createWriterProvider(options: {
  readonly onCall?: () => Promise<void>;
  readonly text?: string;
}): { provider: ModelProvider; calls: () => number } {
  let count = 0;
  const text = options.text ?? LONG_TEXT;
  const provider: ModelProvider = {
    name: 'mock',
    defaultModel: 'mock-writer',
    async generateJson() {
      count += 1;
      if (options.onCall !== undefined) {
        await options.onCall();
      }
      return {
        json: { text },
        provider: 'mock',
        model: 'mock-writer',
        usage: { promptTokens: 10, completionTokens: 10 },
        latencyMs: 0,
      };
    },
    generateText: async () => {
      throw new Error('不应调用 generateText');
    },
  };
  return { provider, calls: () => count };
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

async function persistCandidate(
  fixture: Fixture,
  provider: ModelProvider = createWriterProvider({}).provider,
  overrides: { readonly fence?: TaskFence; readonly reviewTaskSpec?: unknown } = {},
) {
  return persistNovelChapterCandidate(db, {
    authorId,
    fence: overrides.fence ?? fixture.fence,
    style: STYLE,
    provider,
    reviewTaskSpec: (overrides.reviewTaskSpec ?? REVIEW_TASK_SPEC) as {
      provider: string;
      model: string;
    },
  });
}

async function auditCount(chapterId: string): Promise<number> {
  return db.auditLog.count({
    where: {
      action: AUDIT_ACTIONS.CHAPTER_CANDIDATE_CREATED,
      targetType: 'chapter',
      targetId: chapterId,
    },
  });
}

async function reviewTaskCount(workId: string): Promise<number> {
  return db.generationTask.count({ where: { workId, taskType: CHAPTER_REVIEW_TASK_TYPE } });
}

interface SideEffectCounts {
  readonly candidates: number;
  readonly versions: number;
  readonly entities: number;
  readonly settings: number;
  readonly storyBibles: number;
}

async function sideEffectCounts(workId: string): Promise<SideEffectCounts> {
  return {
    candidates: await db.chapterCandidate.count({ where: { workId } }),
    versions: await db.chapterVersion.count({ where: { workId } }),
    entities: await db.entity.count({ where: { workId } }),
    settings: await db.workSetting.count({ where: { workId } }),
    storyBibles: await db.storyBible.count({ where: { workId } }),
  };
}

async function chapterStatus(chapterId: string): Promise<string> {
  const chapter = await db.chapter.findUniqueOrThrow({
    where: { id: chapterId },
    select: { status: true },
  });
  return chapter.status;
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

/** Story Bible 当前版本新增 v2（节点与引用保持不变），模拟 Provider 后版本漂移。 */
async function addStoryBibleVersion(fixture: Fixture): Promise<void> {
  await tamperWithDisabledTriggers(
    ['story_bible_versions', 'story_bible_nodes', 'story_bibles'],
    async (tx) => {
      const header = await tx.storyBible.findUniqueOrThrow({
        where: { id: fixture.storyBibleId },
        select: { currentVersion: true },
      });
      const current = await tx.storyBibleVersion.findUniqueOrThrow({
        where: {
          storyBibleId_versionNo: {
            storyBibleId: fixture.storyBibleId,
            versionNo: header.currentVersion,
          },
        },
      });
      const nextVersionNo = header.currentVersion + 1;
      await tx.storyBibleVersion.create({
        data: {
          storyBibleId: fixture.storyBibleId,
          versionNo: nextVersionNo,
          conceptArtifactId: current.conceptArtifactId,
          conceptRevisionNo: current.conceptRevisionNo,
          worldArtifactId: current.worldArtifactId,
          worldRevisionNo: current.worldRevisionNo,
          charactersArtifactId: current.charactersArtifactId,
          charactersRevisionNo: current.charactersRevisionNo,
          plotArtifactId: current.plotArtifactId,
          plotRevisionNo: current.plotRevisionNo,
          masterOutlineArtifactId: current.masterOutlineArtifactId,
          masterOutlineRevisionNo: current.masterOutlineRevisionNo,
          volumeOutlineArtifactId: current.volumeOutlineArtifactId,
          volumeOutlineRevisionNo: current.volumeOutlineRevisionNo,
          chapterOutlineArtifactId: current.chapterOutlineArtifactId,
          chapterOutlineRevisionNo: current.chapterOutlineRevisionNo,
          sourceDigest: current.sourceDigest,
        },
      });
      const nodes = await tx.storyBibleNode.findMany({
        where: { storyBibleId: fixture.storyBibleId, versionNo: header.currentVersion },
      });
      await tx.storyBibleNode.createMany({
        data: nodes.map((node) => ({
          storyBibleId: node.storyBibleId,
          versionNo: nextVersionNo,
          nodeType: node.nodeType,
          nodeKey: node.nodeKey,
          parentKey: node.parentKey,
          ordinal: node.ordinal,
          title: node.title,
          body: node.body,
          metadata: node.metadata as Prisma.InputJsonValue,
        })),
      });
      await tx.storyBible.update({
        where: { id: fixture.storyBibleId },
        data: { currentVersion: nextVersionNo },
      });
    },
  );
}

/** 七类 source refs 漂移：Story Bible 当前版本 concept revision 指向 2。 */
async function bumpConceptSourceRevision(fixture: Fixture): Promise<void> {
  await tamperWithDisabledTriggers(
    ['story_bible_versions', 'novel_artifacts', 'novel_artifact_revisions'],
    async (tx) => {
      const version = await tx.storyBibleVersion.findFirstOrThrow({
        where: { storyBibleId: fixture.storyBibleId },
        orderBy: { versionNo: 'desc' },
      });
      const current = await tx.novelArtifactRevision.findUniqueOrThrow({
        where: {
          artifactId_revisionNo: {
            artifactId: version.conceptArtifactId,
            revisionNo: version.conceptRevisionNo,
          },
        },
      });
      const nextRevisionNo = version.conceptRevisionNo + 1;
      // 复合外键要求 revision 行存在；复制当前 revision 内容后把 artifact 与
      // Story Bible 版本同时指向它，构造"仍是 approved 当前 revision 但已漂移"。
      await tx.novelArtifactRevision.create({
        data: {
          artifactId: current.artifactId,
          runId: current.runId,
          authorId: current.authorId,
          revisionNo: nextRevisionNo,
          schemaVersion: current.schemaVersion,
          content: current.content as Prisma.InputJsonValue,
          sourceAgent: current.sourceAgent,
          sourceAgentVersion: current.sourceAgentVersion,
          sourceStepId: current.sourceStepId,
          dependsOnArtifactId: current.dependsOnArtifactId,
          dependsOnRevisionNo: current.dependsOnRevisionNo,
        },
      });
      await tx.novelArtifact.update({
        where: { id: version.conceptArtifactId },
        data: { currentRevision: nextRevisionNo },
      });
      await tx.storyBibleVersion.update({
        where: { id: version.id },
        data: { conceptRevisionNo: nextRevisionNo },
      });
    },
  );
}

/** Story Bible 当前版本 character 标题全部改写，模拟合同人物白名单失效。 */
async function renameStoryBibleCharacters(fixture: Fixture): Promise<void> {
  await tamperWithDisabledTriggers(['story_bible_nodes'], async (tx) => {
    const header = await tx.storyBible.findUniqueOrThrow({
      where: { id: fixture.storyBibleId },
      select: { currentVersion: true },
    });
    const nodes = await tx.storyBibleNode.findMany({
      where: {
        storyBibleId: fixture.storyBibleId,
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

describe('persistNovelChapterCandidate', () => {
  it('合法 task / contract / Writer → candidate、chapter in_review、审计、review task', async () => {
    const fixture = await seedWriterFixture();
    const capture = createWriterProvider({});

    const result = await persistCandidate(fixture, capture.provider);

    expect(capture.calls()).toBe(1);
    const candidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { id: result.candidateId },
    });
    expect(candidate.workId).toBe(fixture.workId);
    expect(candidate.chapterId).toBe(fixture.chapterId);
    expect(candidate.generationTaskId).toBe(fixture.taskId);
    expect(candidate.contractId).toBe(fixture.contractId);
    expect(candidate.content).toBe(LONG_TEXT.trim());
    expect(candidate.wordCount).toBe(Array.from(LONG_TEXT.replace(/\s/gu, '')).length);
    expect(candidate.status).toBe('candidate');

    expect(await chapterStatus(fixture.chapterId)).toBe('in_review');
    expect(await auditCount(fixture.chapterId)).toBe(1);
    expect(await reviewTaskCount(fixture.workId)).toBe(1);

    const reviewTask = await db.generationTask.findUniqueOrThrow({
      where: { id: result.reviewTaskId },
    });
    expect(reviewTask.taskType).toBe(CHAPTER_REVIEW_TASK_TYPE);
    expect(reviewTask.chapterId).toBe(fixture.chapterId);
    expect(reviewTask.workId).toBe(fixture.workId);
  });

  it('DTO 与 candidate / review task 逐字段一致，且不含敏感字段', async () => {
    const fixture = await seedWriterFixture();
    const result = await persistCandidate(fixture);

    expect(Object.keys(result).sort()).toEqual(
      [
        'candidateId',
        'chapterId',
        'chapterOutlineArtifactId',
        'chapterOutlineRevisionNo',
        'contractId',
        'contractVersionNo',
        'reviewTaskId',
        'storyBibleId',
        'storyBibleVersionNo',
        'taskId',
        'wordCount',
      ].sort(),
    );
    expect(result.chapterId).toBe(fixture.chapterId);
    expect(result.taskId).toBe(fixture.taskId);
    expect(result.contractId).toBe(fixture.contractId);
    expect(result.contractVersionNo).toBe(fixture.contractVersionNo);
    expect(result.chapterOutlineArtifactId).toBe(fixture.outlineArtifactId);
    expect(result.chapterOutlineRevisionNo).toBe(fixture.outlineRevisionNo);
    expect(result.storyBibleId).toBe(fixture.storyBibleId);
    expect(result.storyBibleVersionNo).toBe(1);

    const candidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { id: result.candidateId },
      select: { wordCount: true, generationTaskId: true, contractId: true },
    });
    expect(result.wordCount).toBe(candidate.wordCount);
    expect(candidate.generationTaskId).toBe(result.taskId);
    expect(candidate.contractId).toBe(result.contractId);

    const reviewTask = await db.generationTask.findUniqueOrThrow({
      where: { id: result.reviewTaskId },
      select: {
        taskType: true,
        chapterId: true,
        workId: true,
        inputSnapshot: true,
        provider: true,
        model: true,
      },
    });
    expect(reviewTask.taskType).toBe(CHAPTER_REVIEW_TASK_TYPE);
    expect(reviewTask.chapterId).toBe(result.chapterId);
    expect(reviewTask.workId).toBe(fixture.workId);
    expect(reviewTask.inputSnapshot).toEqual({ candidateId: result.candidateId });
    expect(reviewTask.provider).toBe(REVIEW_TASK_SPEC.provider);
    expect(reviewTask.model).toBe(REVIEW_TASK_SPEC.model);

    const serialized = JSON.stringify(result);
    for (const forbidden of [
      'prompt',
      'raw',
      'apiKey',
      'cookie',
      'lease',
      'lockedBy',
      'requestText',
      'authorFocus',
      '正文',
    ]) {
      expect(serialized.includes(forbidden)).toBe(false);
    }
  });

  it('同 task 重试复用 candidate：不新增行 / 审计 / review task，Provider 0 次', async () => {
    const fixture = await seedWriterFixture();
    const first = await persistCandidate(fixture);

    const retry = createWriterProvider({});
    const second = await persistCandidate(fixture, retry.provider);

    expect(retry.calls()).toBe(0);
    expect(second.candidateId).toBe(first.candidateId);
    expect(second.reviewTaskId).toBe(first.reviewTaskId);
    expect(await db.chapterCandidate.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
    expect(await auditCount(fixture.chapterId)).toBe(1);
    expect(await reviewTaskCount(fixture.workId)).toBe(1);
  });

  it('既有 candidate 缺 review task → 同事务补齐', async () => {
    const fixture = await seedWriterFixture();
    const first = await persistCandidate(fixture);
    await db.generationTask.delete({ where: { id: first.reviewTaskId } });
    expect(await reviewTaskCount(fixture.workId)).toBe(0);

    const retry = createWriterProvider({});
    const second = await persistCandidate(fixture, retry.provider);

    expect(retry.calls()).toBe(0);
    expect(second.candidateId).toBe(first.candidateId);
    expect(second.reviewTaskId).not.toBe(first.reviewTaskId);
    expect(await reviewTaskCount(fixture.workId)).toBe(1);
    expect(await auditCount(fixture.chapterId)).toBe(1);
    expect(await db.chapterCandidate.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
  });

  it('不同 task 同 chapter → 两条 candidate，互不覆盖', async () => {
    const fixture = await seedWriterFixture();
    const first = await persistCandidate(fixture);

    const secondTask = await createDraftTask(fixture.workId, fixture.chapterId);
    await persistComposedChapterContract(db, {
      authorId,
      fence: secondTask.fence,
      runId: fixture.runId,
      chapterNo: fixture.chapterNo,
      style: STYLE,
      targetWords: TARGET_WORDS,
      provider: createNovelChapterComposerMockProvider(),
    });

    const second = await persistCandidate(fixture, createWriterProvider({}).provider, {
      fence: secondTask.fence,
    });

    expect(second.candidateId).not.toBe(first.candidateId);
    expect(await db.chapterCandidate.count({ where: { chapterId: fixture.chapterId } })).toBe(2);
    expect(await auditCount(fixture.chapterId)).toBe(2);
    expect(await reviewTaskCount(fixture.workId)).toBe(2);
    const original = await db.chapterCandidate.findUniqueOrThrow({
      where: { id: first.candidateId },
      select: { content: true, wordCount: true },
    });
    expect(original.content).toBe(LONG_TEXT.trim());
    expect(original.wordCount).toBe(first.wordCount);
  });

  it('Provider 前 task fence 错误 → 拒绝且 Provider 0 次、零写入', async () => {
    const fixture = await seedWriterFixture();
    const capture = createWriterProvider({});
    const before = await sideEffectCounts(fixture.workId);

    try {
      await persistCandidate(fixture, capture.provider, {
        fence: { ...fixture.fence, workerId: 'forged-candidate-worker' },
      });
      throw new Error('预期 fence 错误');
    } catch (error) {
      expect(error).toMatchObject({ name: 'TaskLeaseLostError' });
    }

    expect(capture.calls()).toBe(0);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
    // 合同冻结已把章节推进到 outlined；fence 失败不得再推进到 drafting。
    expect(await chapterStatus(fixture.chapterId)).toBe('outlined');
    expect(await auditCount(fixture.chapterId)).toBe(0);
    expect(await reviewTaskCount(fixture.workId)).toBe(0);
  });

  it('Provider 返回后 worker 变化 → 拒绝且零写入', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);
    const capture = createWriterProvider({
      onCall: async () => {
        await db.generationTask.update({
          where: { id: fixture.taskId },
          data: { lockedBy: 'other-worker' },
        });
      },
    });

    try {
      await persistCandidate(fixture, capture.provider);
      throw new Error('预期 stale worker 被拒绝');
    } catch (error) {
      expect(error).toMatchObject({ name: 'TaskLeaseLostError' });
    }

    expect(capture.calls()).toBe(1);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
    expect(await chapterStatus(fixture.chapterId)).toBe('drafting');
    expect(await auditCount(fixture.chapterId)).toBe(0);
    expect(await reviewTaskCount(fixture.workId)).toBe(0);
  });

  it('Provider 返回后 cancel_requested_at 非空 → 拒绝且零写入', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);
    const capture = createWriterProvider({
      onCall: async () => {
        await db.generationTask.update({
          where: { id: fixture.taskId },
          data: { cancelRequestedAt: new Date() },
        });
      },
    });

    try {
      await persistCandidate(fixture, capture.provider);
      throw new Error('预期取消被拒绝');
    } catch (error) {
      expect(error).toMatchObject({ code: 'TASK_VALIDATION_FAILED' });
    }

    expect(capture.calls()).toBe(1);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
    expect(await chapterStatus(fixture.chapterId)).toBe('drafting');
    expect(await auditCount(fixture.chapterId)).toBe(0);
    expect(await reviewTaskCount(fixture.workId)).toBe(0);
  });

  it('Provider 返回后 Story Bible 当前版本变化 → 拒绝且零写入', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);
    const capture = createWriterProvider({
      onCall: async () => {
        await addStoryBibleVersion(fixture);
      },
    });

    await expectTaskInvalid(persistCandidate(fixture, capture.provider));

    expect(capture.calls()).toBe(1);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
    expect(await chapterStatus(fixture.chapterId)).toBe('drafting');
    expect(await auditCount(fixture.chapterId)).toBe(0);
    expect(await reviewTaskCount(fixture.workId)).toBe(0);
  });

  it('Provider 返回后七类 source refs 变化 → 拒绝且零写入', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);
    const capture = createWriterProvider({
      onCall: async () => {
        await bumpConceptSourceRevision(fixture);
      },
    });

    await expectTaskInvalid(persistCandidate(fixture, capture.provider));

    expect(capture.calls()).toBe(1);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
    expect(await chapterStatus(fixture.chapterId)).toBe('drafting');
    expect(await auditCount(fixture.chapterId)).toBe(0);
    expect(await reviewTaskCount(fixture.workId)).toBe(0);
  });

  it('Provider 返回后合同人物白名单失效 → 拒绝且零写入', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);
    const capture = createWriterProvider({
      onCall: async () => {
        await renameStoryBibleCharacters(fixture);
      },
    });

    await expectTaskInvalid(persistCandidate(fixture, capture.provider));

    expect(capture.calls()).toBe(1);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
    expect(await chapterStatus(fixture.chapterId)).toBe('drafting');
    expect(await auditCount(fixture.chapterId)).toBe(0);
    expect(await reviewTaskCount(fixture.workId)).toBe(0);
  });

  it('Provider 返回后章节 finalized / abandoned → 拒绝且不写 candidate', async () => {
    for (const status of ['finalized', 'abandoned'] as const) {
      const fixture = await seedWriterFixture();
      const before = await sideEffectCounts(fixture.workId);
      const capture = createWriterProvider({
        onCall: async () => {
          await db.chapter.update({ where: { id: fixture.chapterId }, data: { status } });
        },
      });

      await expectTaskInvalid(persistCandidate(fixture, capture.provider));

      expect(capture.calls()).toBe(1);
      expect(await sideEffectCounts(fixture.workId)).toEqual(before);
      expect(await chapterStatus(fixture.chapterId)).toBe(status);
      expect(await auditCount(fixture.chapterId)).toBe(0);
      expect(await reviewTaskCount(fixture.workId)).toBe(0);
    }
  });

  it('Provider 失败 → 无 candidate / review task / in_review，章节保留 drafting', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);

    try {
      await persistCandidate(fixture, createFailingProvider());
      throw new Error('预期 Provider 失败');
    } catch (error) {
      expect(error).toBeInstanceOf(ModelProviderError);
      expect((error as ModelProviderError).code).toBe('MODEL_TIMEOUT');
    }

    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
    expect(await chapterStatus(fixture.chapterId)).toBe('drafting');
    expect(await auditCount(fixture.chapterId)).toBe(0);
    expect(await reviewTaskCount(fixture.workId)).toBe(0);
  });

  it('review task 写入失败 → candidate、章节状态、审计整体回滚', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);

    // 仅在测试库内临时注入失败：review 任务 INSERT 抛错，事务必须整体回滚。
    await db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION "c1cf_fail_review_task"() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'c1cf forced review task failure';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await db.$executeRawUnsafe(`
      CREATE TRIGGER "c1cf_fail_review_task_trigger"
        BEFORE INSERT ON "generation_tasks"
        FOR EACH ROW
        WHEN (NEW."task_type" = '${CHAPTER_REVIEW_TASK_TYPE}')
        EXECUTE FUNCTION "c1cf_fail_review_task"();
    `);

    try {
      await persistCandidate(fixture, createWriterProvider({}).provider);
      throw new Error('预期 review task 写入失败');
    } catch (error) {
      expect(String(error)).toContain('c1cf forced review task failure');
    } finally {
      await db.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS "c1cf_fail_review_task_trigger" ON "generation_tasks"',
      );
      await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS "c1cf_fail_review_task"()');
    }

    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
    expect(await chapterStatus(fixture.chapterId)).toBe('drafting');
    expect(await auditCount(fixture.chapterId)).toBe(0);
    expect(await reviewTaskCount(fixture.workId)).toBe(0);
  });

  it('不写 ChapterVersion / Entity / WorkSetting / Story Bible，且不改 run / task', async () => {
    const fixture = await seedWriterFixture();
    const before = await sideEffectCounts(fixture.workId);
    const runBefore = await db.novelRun.findUniqueOrThrow({
      where: { id: fixture.runId },
      select: { status: true, stateVersion: true },
    });
    const taskBefore = await db.generationTask.findUniqueOrThrow({
      where: { id: fixture.taskId },
      select: { status: true, lockedBy: true, provider: true, model: true },
    });
    const storyBibleBefore = await db.storyBible.findUniqueOrThrow({
      where: { id: fixture.storyBibleId },
      select: { currentVersion: true },
    });

    await persistCandidate(fixture);

    const after = await sideEffectCounts(fixture.workId);
    expect(after.candidates).toBe(before.candidates + 1);
    expect(after.versions).toBe(before.versions);
    expect(after.entities).toBe(before.entities);
    expect(after.settings).toBe(before.settings);
    expect(after.storyBibles).toBe(before.storyBibles);
    expect(
      await db.novelRun.findUniqueOrThrow({
        where: { id: fixture.runId },
        select: { status: true, stateVersion: true },
      }),
    ).toEqual(runBefore);
    expect(
      await db.generationTask.findUniqueOrThrow({
        where: { id: fixture.taskId },
        select: { status: true, lockedBy: true, provider: true, model: true },
      }),
    ).toEqual(taskBefore);
    expect(
      await db.storyBible.findUniqueOrThrow({
        where: { id: fixture.storyBibleId },
        select: { currentVersion: true },
      }),
    ).toEqual(storyBibleBefore);
  });

  it('reviewTaskSpec 只接受服务端 provider / model：客户端 prompt 被拒绝', async () => {
    const fixture = await seedWriterFixture();
    const capture = createWriterProvider({});
    const before = await sideEffectCounts(fixture.workId);

    await expectTaskInvalid(
      persistCandidate(fixture, capture.provider, {
        reviewTaskSpec: { provider: 'mock', model: 'mock-review', prompt: '请审阅' },
      }),
    );

    expect(capture.calls()).toBe(0);
    expect(await sideEffectCounts(fixture.workId)).toEqual(before);
    expect(await chapterStatus(fixture.chapterId)).toBe('outlined');
    expect(await auditCount(fixture.chapterId)).toBe(0);
    expect(await reviewTaskCount(fixture.workId)).toBe(0);
  });
});
