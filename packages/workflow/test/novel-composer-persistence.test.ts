/**
 * C1-C-D：Composer 合同持久化（真实 PostgreSQL）。
 *
 * 覆盖：
 * - 合法 chapter.draft task + completed bound run → 合同 / 章节 outlined / 审计；
 * - DTO 与 DB 合同逐字段一致；同 task 重试复用；不同 task 同 chapter 版本 +1；
 * - fence work / chapter / author / chapterNo 不一致、非 chapter.draft → 拒绝且零写入；
 * - Composer 后 Story Bible current version / source refs 变化 → 拒绝且零写入；
 * - Provider 失败、合同写入失败整体回滚；
 * - 不写正文 / 候选 / 正式版本 / Entity / WorkSetting；
 * - 响应不含 prompt / raw / Key / lease / 正文。
 */

import { randomUUID } from 'node:crypto';

import { AUDIT_ACTIONS } from '@novel/auth';
import type { Prisma, PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AgentInputInvalidError } from '../src/agent.js';
import { decideArtifact } from '../src/novel/artifact-approval.js';
import {
  createCharactersCandidate,
  requestCharactersApproval,
} from '../src/novel/characters-service.js';
import {
  createChapterOutlineCandidate,
  requestChapterOutlineApproval,
} from '../src/novel/chapter-outline-service.js';
import {
  buildNovelChapterComposerMockOutput,
  createNovelChapterComposerMockProvider,
} from '../src/novel/chapter-composer-mock.js';
import type { NovelChapterComposerInput } from '../src/novel/chapter-composer-agent.js';
import { persistComposedChapterContract } from '../src/novel/chapter-contract-persistence-service.js';
import type { NovelChapterOutlineOutput } from '../src/novel/chapter-outline-agent.js';
import { createConceptCandidate, requestConceptApproval } from '../src/novel/concept-service.js';
import {
  createMasterOutlineCandidate,
  requestMasterOutlineApproval,
} from '../src/novel/master-outline-service.js';
import { ModelProviderError, type ModelJsonInput, type ModelProvider } from '../src/model-types.js';
import { createNovelMockProvider } from '../src/novel/novel-mock-provider.js';
import { createPlotCandidate, requestPlotApproval } from '../src/novel/plot-service.js';
import { MockProvider, type MockJsonValue } from '../src/providers/mock.js';
import { createGenerationTask } from '../src/queue.js';
import { claimNextTask } from '../src/queue.js';
import { CHAPTER_DRAFT_TASK_TYPE } from '../src/chapter/types.js';
import { startNovelRun } from '../src/novel/service.js';
import { projectStoryBibleV1 } from '../src/novel/story-bible-service.js';
import {
  createVolumeOutlineCandidate,
  requestVolumeOutlineApproval,
} from '../src/novel/volume-outline-service.js';
import { bindNovelRunToWorkCore } from '../src/novel/work-binding-service.js';
import { createWorldCandidate, requestWorldApproval } from '../src/novel/world-service.js';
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
const WORKER_ID = 'composer-persist-worker';

interface Fixture {
  readonly runId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly chapterNo: number;
  readonly storyBibleId: string;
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
  // 用户与审计日志 append-only：删除用户会触发 SET NULL，被 audit_logs 的
  // 禁止 UPDATE 触发器拦住；测试库每次全量重建，因此账号保留、只断连接。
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
      lockedBy: 'composer-persist-test',
      leaseUntil: new Date(Date.now() + 60 * 60_000),
      heartbeatAt: new Date(),
    },
  });
}

async function markRunCompleted(runId: string): Promise<void> {
  let run = await db.novelRun.findUniqueOrThrow({ where: { id: runId } });
  if (run.status === 'completed') {
    return;
  }
  if (run.status === 'queued') {
    run = await db.novelRun.update({
      where: { id: runId },
      data: {
        status: 'running',
        stateVersion: run.stateVersion + 1,
        lockedBy: 'composer-persist-test',
        leaseUntil: new Date(Date.now() + 60_000),
        heartbeatAt: new Date(),
      },
    });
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

/** 用真实服务 + 确定性 mock 造七类 approved 链，投影 Story Bible 并绑定 Work。 */
async function seedFixture(): Promise<Fixture> {
  const work = await db.work.create({
    data: {
      authorId,
      title: `C1-C-D 作品-${randomUUID().slice(0, 8)}`,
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
  const artifact = await db.novelArtifact.findFirstOrThrow({
    where: { runId: run.runId, artifactType: 'chapter_outline' },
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
    data: { workId: work.id, chapterNo, title: `第 ${chapterNo} 章` },
    select: { id: true },
  });

  return {
    runId: run.runId,
    workId: work.id,
    chapterId: chapter.id,
    chapterNo,
    storyBibleId: storyBible.storyBibleId,
    outlineArtifactId: artifact.id,
    outlineRevisionNo: artifact.currentRevision,
  };
}

async function createDraftTask(
  fixture: Fixture,
  options: {
    readonly taskType?: string;
    readonly chapterId?: string;
    readonly requestId?: string;
    readonly workerId?: string;
  } = {},
): Promise<{ taskId: string; fence: TaskFence }> {
  const chapterId = options.chapterId ?? fixture.chapterId;
  const workerId = options.workerId ?? WORKER_ID;
  const { task } = await createGenerationTask(db, {
    authorId,
    workId: fixture.workId,
    chapterId,
    requestId: options.requestId ?? `c1cd-${randomUUID()}`,
    taskType: options.taskType ?? CHAPTER_DRAFT_TASK_TYPE,
    inputSnapshot: { targetWords: TARGET_WORDS },
    provider: 'mock',
    model: 'mock-model',
    maxAttempts: 3,
  });
  const claimed = await claimNextTask(db, { workerId, leaseMs: 60_000 });
  expect(claimed?.id).toBe(task.id);
  return {
    taskId: task.id,
    fence: {
      taskId: task.id,
      workId: fixture.workId,
      chapterId,
      workerId,
      authorId,
    },
  };
}

async function persist(
  fixture: Fixture,
  fence: TaskFence,
  provider: ModelProvider = createNovelChapterComposerMockProvider(),
  chapterNo = fixture.chapterNo,
) {
  return persistComposedChapterContract(db, {
    authorId,
    fence,
    runId: fixture.runId,
    chapterNo,
    style: STYLE,
    targetWords: TARGET_WORDS,
    provider,
  });
}

function parseComposerInput(input: ModelJsonInput): NovelChapterComposerInput {
  const user = [...input.messages].reverse().find((message) => message.role === 'user');
  if (user === undefined) {
    throw new Error('缺少 user 消息');
  }
  return JSON.parse(user.content) as NovelChapterComposerInput;
}

/** Composer 返回前执行副作用，用于模拟模型调用期间依赖被并发修改。 */
function createMutatingProvider(mutate: () => Promise<void>): {
  provider: ModelProvider;
  calls: number;
} {
  const state = { calls: 0 };
  const inner = new MockProvider({
    json: (input) => {
      const parsed = parseComposerInput(input);
      return buildNovelChapterComposerMockOutput(parsed) as unknown as MockJsonValue;
    },
    model: 'mock-chapter-composer',
  });
  const provider: ModelProvider = {
    name: 'mock',
    defaultModel: 'mock-chapter-composer',
    async generateJson(input) {
      state.calls += 1;
      await mutate();
      return inner.generateJson(input);
    },
    generateText: (input) => inner.generateText(input),
  };
  return {
    provider,
    get calls() {
      return state.calls;
    },
  };
}

function createFailingProvider(): ModelProvider {
  const fail = async (): Promise<never> => {
    throw new ModelProviderError('MODEL_TIMEOUT', '模型调用超时', { retryable: true });
  };
  return {
    name: 'mock',
    defaultModel: 'mock-chapter-composer',
    generateJson: fail,
    generateText: fail,
  };
}

async function contractRows(workId: string) {
  return db.chapterContract.findMany({ where: { workId }, orderBy: { versionNo: 'asc' } });
}

async function contractAudits(chapterId: string) {
  return db.auditLog.findMany({
    where: { action: AUDIT_ACTIONS.CHAPTER_CONTRACT_FROZEN, targetId: chapterId },
  });
}

async function chapterStatus(chapterId: string): Promise<string> {
  return (await db.chapter.findUniqueOrThrow({ where: { id: chapterId } })).status;
}

const SOURCE_FIELDS = {
  concept: ['conceptArtifactId', 'conceptRevisionNo'],
  world: ['worldArtifactId', 'worldRevisionNo'],
  characters: ['charactersArtifactId', 'charactersRevisionNo'],
  plot: ['plotArtifactId', 'plotRevisionNo'],
  master_outline: ['masterOutlineArtifactId', 'masterOutlineRevisionNo'],
  volume_outline: ['volumeOutlineArtifactId', 'volumeOutlineRevisionNo'],
  chapter_outline: ['chapterOutlineArtifactId', 'chapterOutlineRevisionNo'],
} as const;

type SwappableSource = 'concept' | 'world' | 'characters' | 'plot';

/**
 * 模拟复审失败实验：某类 artifact 当前 revision 1 → 2，Story Bible 同步指向 2，
 * 两边都仍是 approved 当前 revision，且 Story Bible 版本号不变。
 */
async function swapSourceRevision(fixture: Fixture, key: SwappableSource): Promise<void> {
  const [artifactIdField, revisionField] = SOURCE_FIELDS[key];
  await tamperWithDisabledTriggers(
    ['novel_artifacts', 'novel_artifact_revisions', 'story_bible_versions'],
    async (tx) => {
      const header = await tx.storyBible.findUniqueOrThrow({
        where: { id: fixture.storyBibleId },
        select: { currentVersion: true },
      });
      const version = await tx.storyBibleVersion.findUniqueOrThrow({
        where: {
          storyBibleId_versionNo: {
            storyBibleId: fixture.storyBibleId,
            versionNo: header.currentVersion,
          },
        },
        select: {
          conceptArtifactId: true,
          conceptRevisionNo: true,
          worldArtifactId: true,
          worldRevisionNo: true,
          charactersArtifactId: true,
          charactersRevisionNo: true,
          plotArtifactId: true,
          plotRevisionNo: true,
          masterOutlineArtifactId: true,
          masterOutlineRevisionNo: true,
          volumeOutlineArtifactId: true,
          volumeOutlineRevisionNo: true,
          chapterOutlineArtifactId: true,
          chapterOutlineRevisionNo: true,
        },
      });
      const artifactId = version[artifactIdField];
      const oldRevisionNo = version[revisionField];
      const artifact = await tx.novelArtifact.findUniqueOrThrow({
        where: { id: artifactId },
        select: { status: true, currentRevision: true },
      });
      expect(artifact.status).toBe('approved');
      expect(artifact.currentRevision).toBe(oldRevisionNo);
      const newRevisionNo = oldRevisionNo + 1;
      const revision = await tx.novelArtifactRevision.findUniqueOrThrow({
        where: { artifactId_revisionNo: { artifactId, revisionNo: oldRevisionNo } },
      });
      await tx.novelArtifactRevision.create({
        data: {
          artifactId,
          runId: revision.runId,
          authorId: revision.authorId,
          revisionNo: newRevisionNo,
          schemaVersion: revision.schemaVersion,
          content: revision.content as Prisma.InputJsonValue,
          sourceAgent: revision.sourceAgent,
          sourceAgentVersion: revision.sourceAgentVersion,
          sourceStepId: revision.sourceStepId,
          dependsOnArtifactId: revision.dependsOnArtifactId,
          dependsOnRevisionNo: revision.dependsOnRevisionNo,
        },
      });
      await tx.novelArtifact.update({
        where: { id: artifactId },
        data: { currentRevision: newRevisionNo },
      });
      await tx.storyBibleVersion.update({
        where: {
          storyBibleId_versionNo: {
            storyBibleId: fixture.storyBibleId,
            versionNo: header.currentVersion,
          },
        },
        data: { [revisionField]: newRevisionNo },
      });
    },
  );
}

async function expectSourceRefsMismatch(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toMatchObject({ code: 'TASK_INPUT_INVALID' });
    expect((error as Error).message).toContain('source refs 精确不匹配');
    return;
  }
  throw new Error('预期 source refs 精确不匹配，实际成功');
}

describe('persistComposedChapterContract', () => {
  it('合法 task + completed bound run → 合同行、章节 outlined、审计成立', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);

    const result = await persist(fixture, fence);

    const rows = await contractRows(fixture.workId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(result.contractId);
    expect(rows[0]?.versionNo).toBe(1);
    expect(rows[0]?.status).toBe('frozen');
    expect(rows[0]?.generationTaskId).toBe(fence.taskId);
    expect(rows[0]?.chapterId).toBe(fixture.chapterId);
    expect(await chapterStatus(fixture.chapterId)).toBe('outlined');
    const audits = await contractAudits(fixture.chapterId);
    expect(audits).toHaveLength(1);
    expect(audits[0]?.actorId).toBe(authorId);
    expect(result.contractVersionNo).toBe(1);
    expect(result.taskId).toBe(fence.taskId);
  });

  it('返回 DTO 与 DB 合同逐字段一致', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);

    const result = await persist(fixture, fence);
    const row = await db.chapterContract.findUniqueOrThrow({ where: { id: result.contractId } });
    const beats = row.sceneBeats as unknown as {
      characters?: unknown[];
      scenes?: unknown[];
    };

    expect(result.chapterId).toBe(row.chapterId);
    expect(result.goal).toBe(row.goal);
    expect(result.targetWords).toBe(row.targetWords);
    expect(result.sceneCount).toBe(beats.scenes?.length);
    expect(result.contractVersionNo).toBe(row.versionNo);
    expect(result.chapterOutlineArtifactId).toBe(fixture.outlineArtifactId);
    expect(result.chapterOutlineRevisionNo).toBe(fixture.outlineRevisionNo);
    expect(result.storyBibleId).toBe(fixture.storyBibleId);
    expect(result.storyBibleVersionNo).toBe(1);
  });

  it('同 task 重试复用合同，不新增第二行或第二条审计', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);

    const first = await persist(fixture, fence);
    const second = await persist(fixture, fence);

    expect(second.contractId).toBe(first.contractId);
    expect(second.contractVersionNo).toBe(first.contractVersionNo);
    expect(await contractRows(fixture.workId)).toHaveLength(1);
    expect(await contractAudits(fixture.chapterId)).toHaveLength(1);
  });

  it('不同 task 同 chapter → versionNo +1', async () => {
    const fixture = await seedFixture();
    const firstTask = await createDraftTask(fixture);
    const first = await persist(fixture, firstTask.fence);

    const secondTask = await createDraftTask(fixture);
    const second = await persist(fixture, secondTask.fence);

    expect(second.contractVersionNo).toBe(first.contractVersionNo + 1);
    expect(second.contractVersionNo).toBe(2);
    const rows = await contractRows(fixture.workId);
    expect(rows.map((row) => row.versionNo)).toEqual([1, 2]);
    expect(rows[1]?.generationTaskId).toBe(secondTask.taskId);
    expect(await contractAudits(fixture.chapterId)).toHaveLength(2);
  });

  it('fence work / chapter / author 不一致 → 拒绝且零写入', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);
    const otherWork = await db.work.create({
      data: {
        authorId,
        title: `C1-C-D 其他作品-${randomUUID().slice(0, 8)}`,
        genreRulePackage: 'xuanhuan',
      },
      select: { id: true },
    });
    createdWorks.push(otherWork.id);
    const otherChapter = await db.chapter.create({
      data: { workId: fixture.workId, chapterNo: fixture.chapterNo + 1, title: '其他章节' },
      select: { id: true },
    });

    await expect(persist(fixture, { ...fence, workId: otherWork.id })).rejects.toMatchObject({
      code: 'TASK_INPUT_INVALID',
    });
    await expect(persist(fixture, { ...fence, chapterId: otherChapter.id })).rejects.toMatchObject({
      code: 'TASK_INPUT_INVALID',
    });
    await expect(persist(fixture, { ...fence, authorId: otherAuthorId })).rejects.toMatchObject({
      code: 'TASK_INPUT_INVALID',
    });

    expect(await contractRows(fixture.workId)).toHaveLength(0);
    expect(await contractRows(otherWork.id)).toHaveLength(0);
    expect(await contractAudits(fixture.chapterId)).toHaveLength(0);
    expect(await chapterStatus(fixture.chapterId)).toBe('planned');
    expect(await chapterStatus(otherChapter.id)).toBe('planned');
  });

  it('非 chapter.draft task → 拒绝且 Provider 0 次、零写入', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture, { taskType: 'chapter.review' });
    const state = createMutatingProvider(async () => undefined);

    await expect(persist(fixture, fence, state.provider)).rejects.toMatchObject({
      code: 'TASK_INPUT_INVALID',
    });
    expect(state.calls).toBe(0);
    expect(await contractRows(fixture.workId)).toHaveLength(0);
    expect(await chapterStatus(fixture.chapterId)).toBe('planned');
  });

  it('task 的 chapter 与 Composer chapterNo 不一致 → 拒绝且零写入', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);

    await expect(persist(fixture, fence, undefined, fixture.chapterNo + 1)).rejects.toMatchObject({
      code: 'TASK_INPUT_INVALID',
    });
    expect(await contractRows(fixture.workId)).toHaveLength(0);
    expect(await contractAudits(fixture.chapterId)).toHaveLength(0);
    expect(await chapterStatus(fixture.chapterId)).toBe('planned');
  });

  it('Composer 后 Story Bible current version 变化 → 拒绝且零写入', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);
    const state = createMutatingProvider(async () => {
      await tamperWithDisabledTriggers(['story_bible_versions', 'story_bibles'], async (tx) => {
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
        await tx.storyBibleVersion.create({
          data: {
            storyBibleId: fixture.storyBibleId,
            versionNo: header.currentVersion + 1,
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
        await tx.storyBible.update({
          where: { id: fixture.storyBibleId },
          data: { currentVersion: header.currentVersion + 1 },
        });
      });
    });

    await expect(persist(fixture, fence, state.provider)).rejects.toThrow();
    expect(state.calls).toBe(1);
    expect(await contractRows(fixture.workId)).toHaveLength(0);
    expect(await chapterStatus(fixture.chapterId)).toBe('planned');
  });

  it('Composer 后 source refs 变化 → 拒绝且零写入', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);
    const state = createMutatingProvider(async () => {
      await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
        const concept = await tx.novelArtifact.findFirstOrThrow({
          where: { runId: fixture.runId, artifactType: 'concept' },
          select: { id: true },
        });
        await tx.novelArtifact.update({ where: { id: concept.id }, data: { status: 'rejected' } });
      });
    });

    await expect(persist(fixture, fence, state.provider)).rejects.toThrow();
    expect(state.calls).toBe(1);
    expect(await contractRows(fixture.workId)).toHaveLength(0);
    expect(await chapterStatus(fixture.chapterId)).toBe('planned');
  });

  it('Provider 失败 → 无合同、无章节状态变化', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);

    await expect(persist(fixture, fence, createFailingProvider())).rejects.toMatchObject({
      code: 'MODEL_TIMEOUT',
    });
    expect(await contractRows(fixture.workId)).toHaveLength(0);
    expect(await contractAudits(fixture.chapterId)).toHaveLength(0);
    expect(await chapterStatus(fixture.chapterId)).toBe('planned');
  });

  it('合同写入失败整体回滚（章节被并发定稿）', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);
    const state = createMutatingProvider(async () => {
      await db.chapter.update({
        where: { id: fixture.chapterId },
        data: { status: 'finalized' },
      });
    });

    await expect(persist(fixture, fence, state.provider)).rejects.toMatchObject({
      code: 'TASK_INPUT_INVALID',
    });
    expect(await contractRows(fixture.workId)).toHaveLength(0);
    expect(await contractAudits(fixture.chapterId)).toHaveLength(0);
    expect(await chapterStatus(fixture.chapterId)).toBe('finalized');
  });

  it('成功持久化不写正文 / 候选 / 正式版本 / Entity / WorkSetting', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);
    const before = {
      candidates: await db.chapterCandidate.count({ where: { workId: fixture.workId } }),
      versions: await db.chapterVersion.count({ where: { workId: fixture.workId } }),
      entities: await db.entity.count({ where: { workId: fixture.workId } }),
      settings: await db.workSetting.count({ where: { workId: fixture.workId } }),
      summaries: await db.chapterSummary.count({ where: { workId: fixture.workId } }),
    };

    await persist(fixture, fence);

    expect(await db.chapterCandidate.count({ where: { workId: fixture.workId } })).toBe(
      before.candidates,
    );
    expect(await db.chapterVersion.count({ where: { workId: fixture.workId } })).toBe(
      before.versions,
    );
    expect(await db.entity.count({ where: { workId: fixture.workId } })).toBe(before.entities);
    expect(await db.workSetting.count({ where: { workId: fixture.workId } })).toBe(before.settings);
    expect(await db.chapterSummary.count({ where: { workId: fixture.workId } })).toBe(
      before.summaries,
    );
    expect(await contractRows(fixture.workId)).toHaveLength(1);
    expect(await chapterStatus(fixture.chapterId)).toBe('outlined');
  });

  it('返回 DTO 不含 prompt / raw / Key / lease / 正文', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);

    const result = await persist(fixture, fence);
    const serialized = JSON.stringify(result);
    for (const forbidden of [
      'requestText',
      'prompt',
      'raw',
      'apiKey',
      'cookie',
      'lease',
      'lockedBy',
      '正文',
    ]) {
      expect(serialized.includes(forbidden)).toBe(false);
    }
    expect(Object.keys(result).sort()).toEqual(
      [
        'chapterId',
        'chapterOutlineArtifactId',
        'chapterOutlineRevisionNo',
        'contractId',
        'contractVersionNo',
        'goal',
        'sceneCount',
        'storyBibleId',
        'storyBibleVersionNo',
        'targetWords',
        'taskId',
      ].sort(),
    );
  });

  it('chapterNo 不存在于 approved outline → AGENT_INPUT_INVALID 且零写入', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);

    await expect(persist(fixture, fence, undefined, 200)).rejects.toBeInstanceOf(
      AgentInputInvalidError,
    );
    expect(await contractRows(fixture.workId)).toHaveLength(0);
    expect(await chapterStatus(fixture.chapterId)).toBe('planned');
  });

  it('Composer 后 Concept revision 1→2 且两边仍 approved current → refs 精确不匹配、零写入', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);
    const state = createMutatingProvider(() => swapSourceRevision(fixture, 'concept'));

    await expectSourceRefsMismatch(persist(fixture, fence, state.provider));

    expect(state.calls).toBe(1);
    expect(await contractRows(fixture.workId)).toHaveLength(0);
    expect(await contractAudits(fixture.chapterId)).toHaveLength(0);
    expect(await chapterStatus(fixture.chapterId)).toBe('planned');
  });

  it.each(['world', 'characters', 'plot'] as const)(
    'Composer 后 %s revision 变化且两边仍 approved current → refs 精确不匹配、零写入',
    async (key) => {
      const fixture = await seedFixture();
      const { fence } = await createDraftTask(fixture);
      const state = createMutatingProvider(() => swapSourceRevision(fixture, key));

      await expectSourceRefsMismatch(persist(fixture, fence, state.provider));

      expect(state.calls).toBe(1);
      expect(await contractRows(fixture.workId)).toHaveLength(0);
      expect(await contractAudits(fixture.chapterId)).toHaveLength(0);
      expect(await chapterStatus(fixture.chapterId)).toBe('planned');
    },
  );

  it('七个 source refs 均未变化 → 成功持久化且引用等于当前 revision', async () => {
    const fixture = await seedFixture();
    const { fence } = await createDraftTask(fixture);

    const result = await persist(fixture, fence);
    const header = await db.storyBible.findUniqueOrThrow({
      where: { id: fixture.storyBibleId },
      select: { currentVersion: true },
    });
    const version = await db.storyBibleVersion.findUniqueOrThrow({
      where: {
        storyBibleId_versionNo: {
          storyBibleId: fixture.storyBibleId,
          versionNo: header.currentVersion,
        },
      },
      select: {
        conceptArtifactId: true,
        conceptRevisionNo: true,
        worldArtifactId: true,
        worldRevisionNo: true,
        charactersArtifactId: true,
        charactersRevisionNo: true,
        plotArtifactId: true,
        plotRevisionNo: true,
        masterOutlineArtifactId: true,
        masterOutlineRevisionNo: true,
        volumeOutlineArtifactId: true,
        volumeOutlineRevisionNo: true,
        chapterOutlineArtifactId: true,
        chapterOutlineRevisionNo: true,
      },
    });
    const artifacts = await db.novelArtifact.findMany({
      where: { runId: fixture.runId },
      select: { id: true, currentRevision: true, status: true },
    });
    const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
    const refs: [string, number][] = [
      [version.conceptArtifactId, version.conceptRevisionNo],
      [version.worldArtifactId, version.worldRevisionNo],
      [version.charactersArtifactId, version.charactersRevisionNo],
      [version.plotArtifactId, version.plotRevisionNo],
      [version.masterOutlineArtifactId, version.masterOutlineRevisionNo],
      [version.volumeOutlineArtifactId, version.volumeOutlineRevisionNo],
      [version.chapterOutlineArtifactId, version.chapterOutlineRevisionNo],
    ];
    for (const [artifactId, revisionNo] of refs) {
      const artifact = byId.get(artifactId);
      expect(artifact?.status).toBe('approved');
      expect(artifact?.currentRevision).toBe(revisionNo);
    }
    expect(result.storyBibleVersionNo).toBe(header.currentVersion);
    expect(result.contractVersionNo).toBe(1);
    expect(await contractRows(fixture.workId)).toHaveLength(1);
  });
});
