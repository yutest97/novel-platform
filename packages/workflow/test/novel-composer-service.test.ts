/**
 * C1-C-C：Composer DB 输入装配与纯调用（真实 PostgreSQL）。
 *
 * 覆盖：
 * - completed bound run + approved 当前链 + Story Bible → 安全合同与引用；
 * - chapterNo 缺失 / 重复 / 输入非法 → 输入错误且 Provider 0 次；
 * - 未完成 / 未绑定 run、Story Bible 缺失 / source 变化、outline 非 approved /
 *   旧 revision / current version 非最新 → 稳定 404 / 409；
 * - 前章摘要只收同 Work、更早章、finalized 且对应当前最新 formal version；
 * - Provider 失败 / 成功均零业务写入；
 * - 返回 DTO 白名单，不含 prompt / raw response / Key / lease / 正文；
 * - 跨作者 run 统一 404；输入输出引用与 DB 当前 revision 完全一致。
 */

import { AuthError } from '@novel/auth';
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
import { composeNovelChapterContract } from '../src/novel/chapter-composer-service.js';
import { createConceptCandidate, requestConceptApproval } from '../src/novel/concept-service.js';
import {
  createMasterOutlineCandidate,
  requestMasterOutlineApproval,
} from '../src/novel/master-outline-service.js';
import { ModelProviderError, type ModelJsonInput, type ModelProvider } from '../src/model-types.js';
import { createNovelMockProvider } from '../src/novel/novel-mock-provider.js';
import { MockProvider, type MockJsonValue } from '../src/providers/mock.js';
import { createPlotCandidate, requestPlotApproval } from '../src/novel/plot-service.js';
import { startNovelRun } from '../src/novel/service.js';
import type { NovelChapterOutlineOutput } from '../src/novel/chapter-outline-agent.js';
import { projectStoryBibleV1 } from '../src/novel/story-bible-service.js';
import {
  createVolumeOutlineCandidate,
  requestVolumeOutlineApproval,
} from '../src/novel/volume-outline-service.js';
import { bindNovelRunToWorkCore } from '../src/novel/work-binding-service.js';
import { createWorldCandidate, requestWorldApproval } from '../src/novel/world-service.js';
import { cleanupUser, closeTestDb, createTestUser, createTestWork, testDb } from './helpers/db.js';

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
  'chapter_summaries',
  'chapter_versions',
  'chapters',
] as const;

const STYLE = { tone: '冷峻', pointOfView: '第三人称限知', pacing: '中速' } as const;
const TARGET_WORDS = 3000;

interface BoundRun {
  readonly runId: string;
  readonly workId: string;
  readonly bindingId: string;
  readonly storyBibleId: string;
  readonly chapterNo: number;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
}

interface CaptureProvider {
  readonly provider: ModelProvider;
  readonly calls: NovelChapterComposerInput[];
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
      await tx.chapterSummary.deleteMany({ where: { workId: workIds } });
      await tx.chapterVersion.deleteMany({ where: { workId: workIds } });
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
  await cleanupUser(db, otherAuthorId);
  await cleanupUser(db, authorId);
  await closeTestDb();
});

async function expectAuthError(promise: Promise<unknown>, code: string): Promise<AuthError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AuthError);
    const authError = error as AuthError;
    expect(authError.code).toBe(code);
    return authError;
  }
  throw new Error(`预期抛出 ${code}，实际成功`);
}

async function expectInputInvalid(promise: Promise<unknown>): Promise<AgentInputInvalidError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AgentInputInvalidError);
    return error as AgentInputInvalidError;
  }
  throw new Error('预期抛出 AGENT_INPUT_INVALID，实际成功');
}

async function createWork(owner = authorId): Promise<string> {
  const work = await createTestWork(db, owner);
  createdWorks.push(work.id);
  return work.id;
}

/** 测试专用：临时关闭指定表的用户触发器，制造生产不可能出现的持久化状态。 */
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
      lockedBy: 'composer-service-test',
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
        lockedBy: 'composer-service-test',
        leaseUntil: new Date(Date.now() + 60_000),
        heartbeatAt: new Date(),
      },
    });
  }
  if (run.status === 'running' || run.status === 'waiting_approval') {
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
}

/** 用真实服务 + 确定性 mock 造七类 approved 链并绑定 Work。 */
async function seedApprovedChain(): Promise<{ runId: string; workId: string; bindingId: string }> {
  const workId = await createWork();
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
    const current = await latestRun();
    const requestInput = {
      authorId,
      runId: run.runId,
      artifactId: artifact.id,
      revisionNo: artifact.currentRevision,
      expectedRunVersion: current.stateVersion,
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
    workId,
  });
  return { runId: run.runId, workId, bindingId: binding.bindingId };
}

async function readChapterOutline(runId: string): Promise<{
  artifactId: string;
  revisionNo: number;
  content: NovelChapterOutlineOutput;
}> {
  const artifact = await db.novelArtifact.findFirstOrThrow({
    where: { runId, artifactType: 'chapter_outline' },
    select: { id: true, currentRevision: true },
  });
  const revision = await db.novelArtifactRevision.findFirstOrThrow({
    where: { artifactId: artifact.id, revisionNo: artifact.currentRevision },
    select: { content: true },
  });
  return {
    artifactId: artifact.id,
    revisionNo: artifact.currentRevision,
    content: revision.content as unknown as NovelChapterOutlineOutput,
  };
}

async function seedBoundRun(): Promise<BoundRun> {
  const chain = await seedApprovedChain();
  const storyBible = await projectStoryBibleV1(db, {
    authorId,
    bindingId: chain.bindingId,
  });
  const outline = await readChapterOutline(chain.runId);
  const chapterNo = outline.content.volumes[0]?.chapters[0]?.chapterNo;
  if (chapterNo === undefined) {
    throw new Error('approved chapter_outline 缺少章节');
  }
  return {
    runId: chain.runId,
    workId: chain.workId,
    bindingId: chain.bindingId,
    storyBibleId: storyBible.storyBibleId,
    chapterNo,
    chapterOutlineArtifactId: outline.artifactId,
    chapterOutlineRevisionNo: outline.revisionNo,
  };
}

function parseComposerInput(input: ModelJsonInput): NovelChapterComposerInput {
  const user = [...input.messages].reverse().find((message) => message.role === 'user');
  if (user === undefined) {
    throw new Error('缺少 user 消息');
  }
  return JSON.parse(user.content) as NovelChapterComposerInput;
}

/** 记录传给 Provider 的结构化输入；输出仍使用确定性 Composer Mock。 */
function createCaptureProvider(): CaptureProvider {
  const calls: NovelChapterComposerInput[] = [];
  const provider = new MockProvider({
    json: (input) => {
      const parsed = parseComposerInput(input);
      calls.push(parsed);
      return buildNovelChapterComposerMockOutput(parsed) as unknown as MockJsonValue;
    },
    model: 'mock-chapter-composer',
  });
  return { provider, calls };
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

async function businessCounts(): Promise<{
  contracts: number;
  chapters: number;
  versions: number;
  settings: number;
  entities: number;
}> {
  const [contracts, chapters, versions, settings, entities] = await Promise.all([
    db.chapterContract.count(),
    db.chapter.count(),
    db.chapterVersion.count(),
    db.workSetting.count(),
    db.entity.count(),
  ]);
  return { contracts, chapters, versions, settings, entities };
}

describe('composeNovelChapterContract', () => {
  it('completed bound run + 当前 approved 链 + Story Bible → 安全合同与精确引用', async () => {
    const fixture = await seedBoundRun();
    const outline = await readChapterOutline(fixture.runId);
    const artifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId: fixture.runId, artifactType: 'chapter_outline' },
      select: { id: true, currentRevision: true, status: true },
    });
    const storyBible = await db.storyBible.findUniqueOrThrow({
      where: { id: fixture.storyBibleId },
      select: { currentVersion: true },
    });
    const capture = createCaptureProvider();

    const result = await composeNovelChapterContract(db, {
      authorId,
      runId: fixture.runId,
      chapterNo: fixture.chapterNo,
      authorFocus: '保持悬疑张力',
      style: STYLE,
      targetWords: TARGET_WORDS,
      provider: capture.provider,
    });

    expect(result.runId).toBe(fixture.runId);
    expect(result.chapterNo).toBe(fixture.chapterNo);
    expect(result.chapterOutlineArtifactId).toBe(artifact.id);
    expect(result.chapterOutlineRevisionNo).toBe(artifact.currentRevision);
    expect(result.storyBibleId).toBe(fixture.storyBibleId);
    expect(result.storyBibleVersionNo).toBe(storyBible.currentVersion);
    expect(result.provider).toBe('mock');
    expect(result.model).toBe('mock-chapter-composer');
    expect(result.usage.promptTokens).toBeGreaterThan(0);
    expect(result.contract.targetWords).toBe(TARGET_WORDS);
    expect(result.contract.scenes.length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(result).sort()).toEqual(
      [
        'chapterNo',
        'chapterOutlineArtifactId',
        'chapterOutlineRevisionNo',
        'contract',
        'model',
        'provider',
        'runId',
        'storyBibleId',
        'storyBibleVersionNo',
        'usage',
      ].sort(),
    );

    expect(capture.calls).toHaveLength(1);
    const seen = capture.calls[0];
    expect(seen?.chapterOutline.artifactId).toBe(artifact.id);
    expect(seen?.chapterOutline.revisionNo).toBe(fixture.chapterOutlineRevisionNo);
    expect(seen?.storyBible.versionNo).toBe(storyBible.currentVersion);
    expect(seen?.chapterNo).toBe(fixture.chapterNo);
    expect(seen?.targetWords).toBe(TARGET_WORDS);
    expect(seen?.style).toEqual(STYLE);
    expect(seen?.authorFocus).toBe('保持悬疑张力');
    expect(outline.artifactId).toBe(artifact.id);
    expect(outline.revisionNo).toBe(artifact.currentRevision);
    expect(artifact.status).toBe('approved');
  });

  it('可读 location 进入 Composer allowedLocations：合同地点不是「地点 N」', async () => {
    const fixture = await seedBoundRun();
    const worldArtifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId: fixture.runId, artifactType: 'world' },
      select: { id: true, currentRevision: true },
    });
    const worldRevision = await db.novelArtifactRevision.findFirstOrThrow({
      where: { artifactId: worldArtifact.id, revisionNo: worldArtifact.currentRevision },
      select: { content: true },
    });
    const world = worldRevision.content as unknown as { locations: readonly string[] };

    const result = await composeNovelChapterContract(db, {
      authorId,
      runId: fixture.runId,
      chapterNo: fixture.chapterNo,
      style: STYLE,
      targetWords: TARGET_WORDS,
      provider: createNovelChapterComposerMockProvider(),
    });

    const locations = result.contract.scenes.map((scene) => scene.location);
    expect(locations.every((location) => world.locations.includes(location))).toBe(true);
    expect(locations.some((location) => /^地点 \d+$/.test(location))).toBe(false);
  });

  it('目标 chapterNo 不存在 → AGENT_INPUT_INVALID 且 Provider 0 次', async () => {
    const fixture = await seedBoundRun();
    const capture = createCaptureProvider();

    await expectInputInvalid(
      composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: 10,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('目标 chapterNo 在 approved outline 中重复 → AGENT_INPUT_INVALID 且 Provider 0 次', async () => {
    const fixture = await seedBoundRun();
    const outline = await readChapterOutline(fixture.runId);
    await tamperWithDisabledTriggers(['novel_artifact_revisions'], async (tx) => {
      const firstVolume = outline.content.volumes[0];
      const firstChapter = firstVolume?.chapters[0];
      if (firstVolume === undefined || firstChapter === undefined) {
        throw new Error('缺少章节');
      }
      const duplicated: NovelChapterOutlineOutput = {
        ...outline.content,
        volumes: [
          {
            ...firstVolume,
            chapters: [
              ...firstVolume.chapters,
              { ...firstChapter, title: `${firstChapter.title}（重复）` },
            ],
          },
          ...outline.content.volumes.slice(1),
        ],
      };
      await tx.novelArtifactRevision.updateMany({
        where: { artifactId: outline.artifactId, revisionNo: outline.revisionNo },
        data: { content: duplicated as unknown as Prisma.InputJsonValue },
      });
    });
    const capture = createCaptureProvider();

    await expectInputInvalid(
      composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: fixture.chapterNo,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('未完成 run → NOVEL_RUN_INVALID_STATE 且 Provider 0 次', async () => {
    const run = await startNovelRun(db, {
      authorId,
      requestText: '尚未完成的运行。',
    });
    createdRuns.push(run.runId);
    await holdRun(run.runId);
    const capture = createCaptureProvider();
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: run.runId,
        chapterNo: 1,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'NOVEL_RUN_INVALID_STATE',
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('未绑定 run → NOVEL_RUN_WORK_BINDING_NOT_FOUND 且 Provider 0 次', async () => {
    const run = await startNovelRun(db, {
      authorId,
      requestText: '已完成但尚未绑定的运行。',
    });
    createdRuns.push(run.runId);
    await markRunCompleted(run.runId);
    const capture = createCaptureProvider();
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: run.runId,
        chapterNo: 1,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'NOVEL_RUN_WORK_BINDING_NOT_FOUND',
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('Work 没有 Story Bible → NOVEL_STORY_BIBLE_DEPENDENCY_INVALID 且 Provider 0 次', async () => {
    const chain = await seedApprovedChain();
    const capture = createCaptureProvider();
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: chain.runId,
        chapterNo: 1,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID',
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('Story Bible source 不再是 approved 当前 revision → DEPENDENCY_INVALID 且 Provider 0 次', async () => {
    const fixture = await seedBoundRun();
    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      const concept = await tx.novelArtifact.findFirstOrThrow({
        where: { runId: fixture.runId, artifactType: 'concept' },
        select: { id: true },
      });
      await tx.novelArtifact.update({ where: { id: concept.id }, data: { status: 'rejected' } });
    });
    const capture = createCaptureProvider();
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: fixture.chapterNo,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID',
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('Chapter Outline 不再是 approved → NOVEL_ARTIFACT_DECISION_STALE 且 Provider 0 次', async () => {
    const fixture = await seedBoundRun();
    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.update({
        where: { id: fixture.chapterOutlineArtifactId },
        data: { status: 'rejected' },
      });
    });
    const capture = createCaptureProvider();
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: fixture.chapterNo,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'NOVEL_ARTIFACT_DECISION_STALE',
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('绑定引用的 Chapter Outline 已不是当前 revision → DECISION_STALE 且 Provider 0 次', async () => {
    const fixture = await seedBoundRun();
    await tamperWithDisabledTriggers(['novel_artifacts'], async (tx) => {
      await tx.novelArtifact.update({
        where: { id: fixture.chapterOutlineArtifactId },
        data: { currentRevision: fixture.chapterOutlineRevisionNo + 1 },
      });
    });
    const capture = createCaptureProvider();
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: fixture.chapterNo,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'NOVEL_ARTIFACT_DECISION_STALE',
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('Story Bible current version 不是最新版本 → DEPENDENCY_INVALID 且 Provider 0 次', async () => {
    const fixture = await seedBoundRun();
    await tamperWithDisabledTriggers(['story_bible_versions'], async (tx) => {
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
    });
    const capture = createCaptureProvider();
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: fixture.chapterNo,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID',
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('前章摘要只收同 Work、更早、finalized 且对应当前最新正式版本，时间线升序', async () => {
    const fixture = await seedBoundRun();
    const target = 4;
    const outline = await readChapterOutline(fixture.runId);
    const hasTarget = outline.content.volumes.some((volume) =>
      volume.chapters.some((chapter) => chapter.chapterNo === target),
    );
    expect(hasTarget).toBe(true);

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
    const otherWorkId = await createWork();
    await seedPriorChapter(otherWorkId, 2, '跨作品摘要不应进入。');

    const capture = createCaptureProvider();
    await composeNovelChapterContract(db, {
      authorId,
      runId: fixture.runId,
      chapterNo: target,
      style: STYLE,
      targetWords: TARGET_WORDS,
      provider: capture.provider,
    });

    expect(capture.calls[0]?.priorChapterSummaries).toEqual([
      '第一章摘要：旧港的雾。',
      '第二章摘要：航路失序。',
      '第三章摘要：灯链断夜前的抉择。',
    ]);
  });

  it('Provider 失败 / 超时原样传播，且不产生合同或业务写入', async () => {
    const fixture = await seedBoundRun();
    const before = await businessCounts();

    try {
      await composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: fixture.chapterNo,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: createFailingProvider(),
      });
      throw new Error('预期 Provider 失败');
    } catch (error) {
      expect(error).toBeInstanceOf(ModelProviderError);
      expect((error as ModelProviderError).code).toBe('MODEL_TIMEOUT');
    }

    expect(await businessCounts()).toEqual(before);
  });

  it('成功调用不写 ChapterContract / Entity / WorkSetting / Chapter', async () => {
    const fixture = await seedBoundRun();
    const before = await businessCounts();
    const runBefore = await db.novelRun.findUniqueOrThrow({
      where: { id: fixture.runId },
      select: { status: true, stateVersion: true, updatedAt: true },
    });

    await composeNovelChapterContract(db, {
      authorId,
      runId: fixture.runId,
      chapterNo: fixture.chapterNo,
      style: STYLE,
      targetWords: TARGET_WORDS,
      provider: createNovelChapterComposerMockProvider(),
    });

    expect(await businessCounts()).toEqual(before);
    const runAfter = await db.novelRun.findUniqueOrThrow({
      where: { id: fixture.runId },
      select: { status: true, stateVersion: true, updatedAt: true },
    });
    expect(runAfter).toEqual(runBefore);
  });

  it('返回 DTO 不含 raw response / prompt / Key / Cookie / lease / 正文', async () => {
    const fixture = await seedBoundRun();
    const result = await composeNovelChapterContract(db, {
      authorId,
      runId: fixture.runId,
      chapterNo: fixture.chapterNo,
      style: STYLE,
      targetWords: TARGET_WORDS,
      provider: createNovelChapterComposerMockProvider(),
    });
    const serialized = JSON.stringify(result);
    for (const forbidden of [
      'requestText',
      'raw',
      'apiKey',
      'cookie',
      'lease',
      'lockedBy',
      '正文',
    ]) {
      expect(serialized.includes(forbidden)).toBe(false);
    }
    expect(Object.keys(result.usage).sort()).toEqual(['completionTokens', 'promptTokens']);
  });

  it('跨作者 run 统一 404，且不读取 Provider', async () => {
    const otherRun = await startNovelRun(db, {
      authorId: otherAuthorId,
      requestText: '另一个作者的运行。',
    });
    createdRuns.push(otherRun.runId);
    const capture = createCaptureProvider();
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: otherRun.runId,
        chapterNo: 1,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'NOVEL_RUN_NOT_FOUND',
    );
    expect(capture.calls).toHaveLength(0);
  });

  it('畸形 runId / chapterNo / style / targetWords / provider → 稳定输入错误且 Provider 0 次', async () => {
    const fixture = await seedBoundRun();
    const capture = createCaptureProvider();
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: 'not-a-uuid',
        chapterNo: 1,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'NOVEL_RUN_NOT_FOUND',
    );
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: 1.5,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: 1,
        style: { tone: '冷峻', pointOfView: '第三人称限知' },
        targetWords: TARGET_WORDS,
        provider: capture.provider,
      }),
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: 1,
        style: STYLE,
        targetWords: 2499,
        provider: capture.provider,
      }),
      'VALIDATION_FAILED',
    );
    await expectAuthError(
      composeNovelChapterContract(db, {
        authorId,
        runId: fixture.runId,
        chapterNo: 1,
        style: STYLE,
        targetWords: TARGET_WORDS,
        provider: {} as ModelProvider,
      }),
      'VALIDATION_FAILED',
    );
    expect(capture.calls).toHaveLength(0);
  });
});
