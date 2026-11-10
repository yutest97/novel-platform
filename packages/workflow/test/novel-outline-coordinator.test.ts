import { AuthError } from '@novel/auth';
import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type {
  ModelJsonInput,
  ModelJsonResult,
  ModelProvider,
  ModelTextResult,
} from '../src/model-types.js';
import {
  NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_5,
  NOVEL_COORDINATOR_AGENT_V1_5,
  NOVEL_COORDINATOR_INPUT_SCHEMA_V1_4,
  NOVEL_COORDINATOR_INPUT_SCHEMA_V1_5,
  NOVEL_COORDINATOR_V1_4_TOOL_NAMES,
  NOVEL_COORDINATOR_V1_5_TOOL_NAMES,
  validateNovelCoordinatorActionV1_4,
  validateNovelCoordinatorActionV1_5,
} from '../src/novel/coordinator-agent.js';
import { decideArtifact } from '../src/novel/artifact-approval.js';
import {
  createCharactersCandidate,
  requestCharactersApproval,
} from '../src/novel/characters-service.js';
import { createConceptCandidate, requestConceptApproval } from '../src/novel/concept-service.js';
import {
  createChapterOutlineCandidate,
  requestChapterOutlineApproval,
} from '../src/novel/chapter-outline-service.js';
import {
  createMasterOutlineCandidate,
  requestMasterOutlineApproval,
} from '../src/novel/master-outline-service.js';
import { createNovelMockProvider } from '../src/novel/novel-mock-provider.js';
import { createPlotCandidate, requestPlotApproval } from '../src/novel/plot-service.js';
import { NovelCoordinatorWorker } from '../src/novel/runtime.js';
import {
  createVolumeOutlineCandidate,
  requestVolumeOutlineApproval,
} from '../src/novel/volume-outline-service.js';
import { createWorldCandidate, requestWorldApproval } from '../src/novel/world-service.js';
import { startNovelRun } from '../src/novel/service.js';
import { MockProvider } from '../src/providers/mock.js';
import type { MockJsonValue } from '../src/providers/mock.js';
import { cleanupUser, closeTestDb, createTestUser, testDb } from './helpers/db.js';

let db: PrismaClient;
const authorIds: string[] = [];
const runIds: string[] = [];

beforeAll(() => {
  db = testDb();
});

/** 只关闭本文件创建的账号（run 级联删除）。 */
afterAll(async () => {
  for (const authorId of authorIds) {
    await cleanupUser(db, authorId);
  }
  await closeTestDb();
});

const ARTIFACT_TABLES = [
  'novel_artifact_decisions',
  'novel_artifact_revisions',
  'novel_artifacts',
  'novel_agent_calls',
  'novel_run_steps',
  'novel_runs',
] as const;

afterEach(async () => {
  if (runIds.length === 0) {
    return;
  }
  await db.$transaction(
    async (tx) => {
      for (const table of ARTIFACT_TABLES) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      }
      await tx.novelArtifactDecision.deleteMany({
        where: { artifact: { runId: { in: runIds } } },
      });
      await tx.novelArtifactRevision.deleteMany({
        where: { artifact: { runId: { in: runIds } } },
      });
      await tx.novelArtifact.deleteMany({ where: { runId: { in: runIds } } });
      await tx.novelAgentCall.deleteMany({ where: { runId: { in: runIds } } });
      await tx.novelRunStep.deleteMany({ where: { runId: { in: runIds } } });
      await tx.novelRun.deleteMany({ where: { id: { in: runIds } } });
      for (const table of ARTIFACT_TABLES) {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
      }
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
  runIds.length = 0;
});

async function createAuthor(): Promise<string> {
  const user = await createTestUser(db, 'author');
  authorIds.push(user.id);
  return user.id;
}

async function createRun(authorId: string, marker = ''): Promise<string> {
  const run = await startNovelRun(db, {
    authorId,
    requestText: `写一部关于海边小镇的成长小说 ${marker}`.trim(),
  });
  runIds.push(run.runId);
  return run.runId;
}

/**
 * 测试库可能残留其它用例创建的 queued run；Worker 会先领取它们。
 * 这里反复轮询，直到目标 run 被处理（步数增加或离开 queued）。
 */
async function driveUntil(
  workerInstance: NovelCoordinatorWorker,
  runId: string,
  predicate: (run: Awaited<ReturnType<typeof currentRun>>) => boolean,
  maxRounds = 80,
): Promise<void> {
  for (let round = 0; round < maxRounds; round += 1) {
    if (predicate(await currentRun(runId))) {
      return;
    }
    await workerInstance.runOnce();
  }
  throw new Error('目标 run 在预期轮询内未被处理');
}

function coordinatorAction(
  action: 'call_tool' | 'request_approval' | 'ask_user' | 'finish',
  tool: string,
  input: Record<string, unknown>,
  objective = '推进大纲准备',
): MockJsonValue {
  return {
    action,
    objective,
    tool,
    input: {
      question: null,
      options: [],
      finishReason: null,
      focus: null,
      artifactId: null,
      revisionNo: null,
      ...input,
    },
    decisionSummary: '测试用确定性决策。',
  };
}

/**
 * 协调器返回指定 action；其它 Agent 交给确定性 novel mock。
 * 这样无需真实模型，也能验证 prepare 在事务外调用工具 Agent。
 */
function routedProvider(action: MockJsonValue): ModelProvider {
  const coordinator = new MockProvider({ json: action, model: 'mock-coordinator' });
  const delegate = createNovelMockProvider();
  return {
    name: 'mock-routed',
    defaultModel: 'mock-novel',
    generateJson: (input: ModelJsonInput): Promise<ModelJsonResult> => {
      const system = input.messages
        .filter((message) => message.role === 'system')
        .map((message) => message.content)
        .join('\n');
      if (system.includes('唯一语义调度中心')) {
        return coordinator.generateJson(input);
      }
      return delegate.generateJson(input);
    },
    generateText: (input): Promise<ModelTextResult> => delegate.generateText(input),
  };
}

function worker(provider: ModelProvider): NovelCoordinatorWorker {
  return new NovelCoordinatorWorker(db, {
    provider,
    leaseMs: 5_000,
    heartbeatIntervalMs: 1_000,
    sweepIntervalMs: 3_600_000,
    maxAttempts: 1,
    modelCallTimeoutMs: 5_000,
  });
}

async function currentRun(runId: string) {
  const run = await db.novelRun.findUniqueOrThrow({ where: { id: runId } });
  return run;
}

/** 逐层真实创建并批准 concept → world → characters → plot（可选 master / volume）。 */
async function seedApprovedChain(
  authorId: string,
  runId: string,
  upTo: 'plot' | 'master' | 'volume' = 'plot',
): Promise<void> {
  const approveLatest = async (artifactType: string): Promise<void> => {
    const artifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId, artifactType },
    });
    const run = await currentRun(runId);
    if (artifactType === 'concept') {
      await requestConceptApproval(db, {
        authorId,
        runId,
        artifactId: artifact.id,
        revisionNo: artifact.currentRevision,
        expectedRunVersion: run.stateVersion,
      });
    } else if (artifactType === 'world') {
      await requestWorldApproval(db, {
        authorId,
        runId,
        artifactId: artifact.id,
        revisionNo: artifact.currentRevision,
        expectedRunVersion: run.stateVersion,
      });
    } else if (artifactType === 'characters') {
      await requestCharactersApproval(db, {
        authorId,
        runId,
        artifactId: artifact.id,
        revisionNo: artifact.currentRevision,
        expectedRunVersion: run.stateVersion,
      });
    } else if (artifactType === 'plot') {
      await requestPlotApproval(db, {
        authorId,
        runId,
        artifactId: artifact.id,
        revisionNo: artifact.currentRevision,
        expectedRunVersion: run.stateVersion,
      });
    } else if (artifactType === 'master_outline') {
      await requestMasterOutlineApproval(db, {
        authorId,
        runId,
        artifactId: artifact.id,
        revisionNo: artifact.currentRevision,
        expectedRunVersion: run.stateVersion,
      });
    } else if (artifactType === 'volume_outline') {
      await requestVolumeOutlineApproval(db, {
        authorId,
        runId,
        artifactId: artifact.id,
        revisionNo: artifact.currentRevision,
        expectedRunVersion: run.stateVersion,
      });
    } else if (artifactType === 'chapter_outline') {
      await requestChapterOutlineApproval(db, {
        authorId,
        runId,
        artifactId: artifact.id,
        revisionNo: artifact.currentRevision,
        expectedRunVersion: run.stateVersion,
      });
    }
    await decideArtifact(db, {
      authorId,
      runId,
      artifactId: artifact.id,
      expectedRunVersion: (await currentRun(runId)).stateVersion,
      revisionNo: artifact.currentRevision,
      decision: 'approved',
    });
  };

  const concept = await createConceptCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider({ coordinatorMode: 'concept' }),
  });
  expect(concept.status).toBe('draft');
  await approveLatest('concept');

  await createWorldCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider({ coordinatorMode: 'world' }),
  });
  await approveLatest('world');

  await createCharactersCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider({ coordinatorMode: 'characters' }),
  });
  await approveLatest('characters');

  await createPlotCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider({ coordinatorMode: 'plot' }),
  });
  await approveLatest('plot');

  if (upTo === 'plot') {
    return;
  }

  await createMasterOutlineCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('master_outline');

  if (upTo === 'master') {
    return;
  }

  await createVolumeOutlineCandidate(db, {
    authorId,
    runId,
    provider: createNovelMockProvider(),
    focus: null,
  });
  await approveLatest('volume_outline');
}

function inputMessagesAsSummary(input: ModelJsonInput): {
  allowedTools?: string[];
  requestText?: string;
} {
  const user = [...input.messages].reverse().find((message) => message.role === 'user');
  if (user === undefined) {
    return {};
  }
  try {
    return JSON.parse(user.content) as { allowedTools?: string[]; requestText?: string };
  } catch {
    return {};
  }
}

describe('Coordinator 1.5 契约', () => {
  it('1.5 接受三个 outline 工具，1.4 冻结契约不接受', () => {
    const action = coordinatorAction('call_tool', 'outline.master.generate', { focus: '全书结构' });
    expect(validateNovelCoordinatorActionV1_5(action).ok).toBe(true);
    expect(validateNovelCoordinatorActionV1_4(action).ok).toBe(false);
    expect(NOVEL_COORDINATOR_V1_5_TOOL_NAMES).toContain('outline.chapter.generate');
    expect(NOVEL_COORDINATOR_V1_4_TOOL_NAMES).not.toContain('outline.master.generate');
    expect(NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_5.call_tool).toEqual([
      'concept.generate',
      'world.generate',
      'characters.generate',
      'plot.generate',
      'outline.master.generate',
      'outline.volume.generate',
      'outline.chapter.generate',
    ]);
    expect(NOVEL_COORDINATOR_AGENT_V1_5.promptVersion).toBe('1.5.0');
    expect(NOVEL_COORDINATOR_INPUT_SCHEMA_V1_4).not.toEqual(NOVEL_COORDINATOR_INPUT_SCHEMA_V1_5);
  });

  it('1.5 拒绝 action 与 tool 错配、非空 focus 之外的多余字段', () => {
    const mismatch = coordinatorAction('ask_user', 'outline.volume.generate', {
      question: '继续吗？',
    });
    expect(validateNovelCoordinatorActionV1_5(mismatch).ok).toBe(false);
    const extra = coordinatorAction('call_tool', 'outline.chapter.generate', {
      revisionNo: 2,
    });
    expect(validateNovelCoordinatorActionV1_5(extra).ok).toBe(false);
  });
});

describe('Runtime 1.5 动态白名单', () => {
  async function capturedToolsFor(
    build: (authorId: string, runId: string) => Promise<void>,
  ): Promise<string[]> {
    const marker = `gating-${authorIds.length}-${Date.now()}`;
    const authorId = await createAuthor();
    const runId = await createRun(authorId, marker);
    await build(authorId, runId);
    let captured: string[] = [];
    const provider = routedProvider(
      coordinatorAction('ask_user', 'ask_user', { question: '下一步做什么？' }),
    );
    const delegating = provider.generateJson.bind(provider);
    provider.generateJson = (input: ModelJsonInput) => {
      const summary = inputMessagesAsSummary(input);
      if (summary.requestText?.includes(marker) === true) {
        captured = summary.allowedTools ?? [];
      }
      return delegating(input);
    };
    const workerInstance = worker(provider);
    await driveUntil(workerInstance, runId, (run) => run.status !== 'queued');
    return captured;
  }

  it('plot approved + master 缺失时只开放 outline.master.generate', async () => {
    const tools = await capturedToolsFor(async (authorId, runId) => {
      await seedApprovedChain(authorId, runId, 'plot');
    });
    expect(tools).toEqual(['ask_user', 'outline.master.generate', 'finish']);
  });

  it('master draft 只允许送审；pending 只允许安全出口', async () => {
    const draft = await capturedToolsFor(async (authorId, runId) => {
      await seedApprovedChain(authorId, runId, 'plot');
      await createMasterOutlineCandidate(db, {
        authorId,
        runId,
        provider: createNovelMockProvider(),
        focus: null,
      });
    });
    expect(draft).toEqual(['ask_user', 'artifact.request_approval', 'finish']);

    const pending = await capturedToolsFor(async (authorId, runId) => {
      await seedApprovedChain(authorId, runId, 'plot');
      const master = await createMasterOutlineCandidate(db, {
        authorId,
        runId,
        provider: createNovelMockProvider(),
        focus: null,
      });
      await requestMasterOutlineApproval(db, {
        authorId,
        runId,
        artifactId: master.artifactId,
        revisionNo: master.revisionNo,
        expectedRunVersion: (await currentRun(runId)).stateVersion,
      });
    });
    expect(pending).toEqual([]);
  });

  it('volume 缺失且 master approved 时开放 volume；chapter 仅在 volume approved 后开放', async () => {
    const volume = await capturedToolsFor(async (authorId, runId) => {
      await seedApprovedChain(authorId, runId, 'master');
    });
    expect(volume).toEqual(['ask_user', 'outline.volume.generate', 'finish']);

    const chapter = await capturedToolsFor(async (authorId, runId) => {
      await seedApprovedChain(authorId, runId, 'volume');
    });
    expect(chapter).toEqual(['ask_user', 'outline.chapter.generate', 'finish']);
  });

  it('chapter draft 只允许送审；approved 后只允许 ask_user / finish', async () => {
    const draft = await capturedToolsFor(async (authorId, runId) => {
      await seedApprovedChain(authorId, runId, 'volume');
      await createChapterOutlineCandidate(db, {
        authorId,
        runId,
        provider: createNovelMockProvider(),
        focus: null,
      });
    });
    expect(draft).toEqual(['ask_user', 'artifact.request_approval', 'finish']);

    const approved = await capturedToolsFor(async (authorId, runId) => {
      await seedApprovedChain(authorId, runId, 'volume');
      const chapter = await createChapterOutlineCandidate(db, {
        authorId,
        runId,
        provider: createNovelMockProvider(),
        focus: null,
      });
      await requestChapterOutlineApproval(db, {
        authorId,
        runId,
        artifactId: chapter.artifactId,
        revisionNo: chapter.revisionNo,
        expectedRunVersion: (await currentRun(runId)).stateVersion,
      });
      await decideArtifact(db, {
        authorId,
        runId,
        artifactId: chapter.artifactId,
        expectedRunVersion: (await currentRun(runId)).stateVersion,
        revisionNo: chapter.revisionNo,
        decision: 'approved',
      });
    });
    expect(approved).toEqual(['ask_user', 'finish']);
  });
});

describe('outline ToolWorkflow 与通用审批', () => {
  it('Master 生成：artifact / revision / step / run 同事务，summary 与版本同步', async () => {
    const authorId = await createAuthor();
    const runId = await createRun(authorId);
    await seedApprovedChain(authorId, runId, 'plot');

    const action = coordinatorAction('call_tool', 'outline.master.generate', {
      focus: '全书三幕结构',
    });
    const baseline = (await currentRun(runId)).stepCount;
    await driveUntil(worker(routedProvider(action)), runId, (run) => run.stepCount > baseline);
    expect((await currentRun(runId)).status).toBe('queued');

    const artifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId, artifactType: 'master_outline' },
    });
    expect(artifact.status).toBe('draft');
    const revisions = await db.novelArtifactRevision.findMany({
      where: { artifactId: artifact.id },
    });
    expect(revisions).toHaveLength(1);
    expect(revisions[0]?.revisionNo).toBe(1);

    const step = await db.novelRunStep.findFirstOrThrow({
      where: { runId },
      orderBy: { stepNo: 'desc' },
    });
    expect(step.toolName).toBe('outline.master.generate');
    expect(step.status).toBe('succeeded');

    const run = await currentRun(runId);
    const summary = run.stateSummary as Record<string, unknown>;
    expect(summary['masterOutlineArtifact']).toEqual({
      artifactId: artifact.id,
      status: 'draft',
      revisionNo: 1,
    });
    expect((summary['artifactVersions'] as Record<string, string>)['master_outline']).toBe(
      `${artifact.id}:1`,
    );
    expect(step.inputHash).not.toContain('海边小镇');

    const calls = await db.novelAgentCall.findMany({
      where: { runId, callKind: 'tool' },
    });
    expect(calls.length).toBeGreaterThanOrEqual(1);
    for (const call of calls) {
      expect(call.stepId).toBeNull();
      expect(call.success).toBe(true);
    }
  });

  it('Volume / Chapter 生成：缺少上一层的 approved 依赖时拒绝', async () => {
    const authorId = await createAuthor();
    const runId = await createRun(authorId);
    await seedApprovedChain(authorId, runId, 'plot');

    await expect(
      createVolumeOutlineCandidate(db, {
        authorId,
        runId,
        provider: createNovelMockProvider(),
        focus: null,
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED' });
    await expect(
      createChapterOutlineCandidate(db, {
        authorId,
        runId,
        provider: createNovelMockProvider(),
        focus: null,
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED' });

    expect(
      await db.novelArtifact.count({
        where: { runId, artifactType: { in: ['volume_outline', 'chapter_outline'] } },
      }),
    ).toBe(0);
  });

  it('Master / Volume / Chapter 成功生成并可经通用审批决定', async () => {
    const authorId = await createAuthor();
    const runId = await createRun(authorId);
    await seedApprovedChain(authorId, runId, 'volume');

    const chapter = await createChapterOutlineCandidate(db, {
      authorId,
      runId,
      provider: createNovelMockProvider(),
      focus: null,
    });
    const approval = await requestChapterOutlineApproval(db, {
      authorId,
      runId,
      artifactId: chapter.artifactId,
      revisionNo: chapter.revisionNo,
      expectedRunVersion: (await currentRun(runId)).stateVersion,
    });
    expect((await currentRun(runId)).status).toBe('waiting_approval');

    const decision = await decideArtifact(db, {
      authorId,
      runId,
      artifactId: approval.artifactId,
      expectedRunVersion: (await currentRun(runId)).stateVersion,
      revisionNo: approval.revisionNo,
      decision: 'approved',
    });
    expect(decision.status).toBe('approved');
    expect((await currentRun(runId)).status).toBe('queued');

    const artifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId, artifactType: 'chapter_outline' },
    });
    expect(artifact.status).toBe('approved');
  });

  it('同内容幂等返回同一 revision；rejected 后生成 revision 2', async () => {
    const authorId = await createAuthor();
    const runId = await createRun(authorId);
    await seedApprovedChain(authorId, runId, 'plot');

    const first = await createMasterOutlineCandidate(db, {
      authorId,
      runId,
      provider: createNovelMockProvider(),
      focus: null,
    });
    const second = await createMasterOutlineCandidate(db, {
      authorId,
      runId,
      provider: createNovelMockProvider(),
      focus: null,
    });
    expect(second.deduplicated).toBe(true);
    expect(second.revisionNo).toBe(first.revisionNo);

    const approval = await requestMasterOutlineApproval(db, {
      authorId,
      runId,
      artifactId: first.artifactId,
      revisionNo: first.revisionNo,
      expectedRunVersion: (await currentRun(runId)).stateVersion,
    });
    await decideArtifact(db, {
      authorId,
      runId,
      artifactId: approval.artifactId,
      expectedRunVersion: (await currentRun(runId)).stateVersion,
      revisionNo: approval.revisionNo,
      decision: 'rejected',
    });

    const third = await createMasterOutlineCandidate(db, {
      authorId,
      runId,
      provider: createNovelMockProvider(),
      focus: null,
    });
    expect(third.revisionNo).toBe(2);
    expect(third.deduplicated).toBe(false);
    const revisions = await db.novelArtifactRevision.count({
      where: { artifactId: first.artifactId },
    });
    expect(revisions).toBe(2);
  });

  it('approved 后拒绝继续生成，且通用审批校验作者 / run / 版本 / revision', async () => {
    const authorId = await createAuthor();
    const otherAuthor = await createAuthor();
    const runId = await createRun(authorId);
    await seedApprovedChain(authorId, runId, 'plot');

    const master = await createMasterOutlineCandidate(db, {
      authorId,
      runId,
      provider: createNovelMockProvider(),
      focus: null,
    });
    const approval = await requestMasterOutlineApproval(db, {
      authorId,
      runId,
      artifactId: master.artifactId,
      revisionNo: master.revisionNo,
      expectedRunVersion: (await currentRun(runId)).stateVersion,
    });
    const currentVersion = (await currentRun(runId)).stateVersion;

    await expect(
      decideArtifact(db, {
        authorId: otherAuthor,
        runId,
        artifactId: approval.artifactId,
        expectedRunVersion: currentVersion,
        revisionNo: approval.revisionNo,
        decision: 'approved',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_RUN_NOT_FOUND' });
    await expect(
      decideArtifact(db, {
        authorId,
        runId,
        artifactId: approval.artifactId,
        expectedRunVersion: currentVersion,
        revisionNo: approval.revisionNo + 1,
        decision: 'approved',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_ARTIFACT_DECISION_STALE' });
    await expect(
      decideArtifact(db, {
        authorId,
        runId,
        artifactId: approval.artifactId,
        expectedRunVersion: currentVersion - 1,
        revisionNo: approval.revisionNo,
        decision: 'approved',
      }),
    ).rejects.toMatchObject({ code: 'NOVEL_ARTIFACT_VERSION_CONFLICT' });

    await decideArtifact(db, {
      authorId,
      runId,
      artifactId: approval.artifactId,
      expectedRunVersion: currentVersion,
      revisionNo: approval.revisionNo,
      decision: 'approved',
    });
    await expect(
      createMasterOutlineCandidate(db, {
        authorId,
        runId,
        provider: createNovelMockProvider(),
        focus: null,
      }),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it('request_approval 只更新对应 outline 的 state summary', async () => {
    const authorId = await createAuthor();
    const runId = await createRun(authorId);
    await seedApprovedChain(authorId, runId, 'plot');

    const baseline = (await currentRun(runId)).stepCount;
    await driveUntil(
      worker(
        routedProvider(coordinatorAction('call_tool', 'outline.master.generate', { focus: null })),
      ),
      runId,
      (run) => run.stepCount > baseline,
    );
    const artifact = await db.novelArtifact.findFirstOrThrow({
      where: { runId, artifactType: 'master_outline' },
    });

    await driveUntil(
      worker(
        routedProvider(
          coordinatorAction('request_approval', 'artifact.request_approval', {
            artifactId: artifact.id,
            revisionNo: artifact.currentRevision,
          }),
        ),
      ),
      runId,
      (run) => run.status === 'waiting_approval' || run.status === 'failed',
    );
    expect((await currentRun(runId)).status).toBe('waiting_approval');
    const summary = (await currentRun(runId)).stateSummary as Record<string, unknown>;
    expect((summary['masterOutlineArtifact'] as Record<string, unknown>)['status']).toBe(
      'pending_approval',
    );
    expect(summary['volumeOutlineArtifact']).toBeNull();
    expect(summary['chapterOutlineArtifact']).toBeNull();
  });
});

describe('Mock outlines 驱动', () => {
  it('按 concept → … → chapter 顺序推进，chapter approved 后 finish', async () => {
    const provider = createNovelCoordinatorModeProvider();
    const steps: string[] = [];
    let summary: Record<string, unknown> = {
      conceptArtifact: null,
      worldArtifact: null,
      charactersArtifact: null,
      plotArtifact: null,
      masterOutlineArtifact: null,
      volumeOutlineArtifact: null,
      chapterOutlineArtifact: null,
    };
    for (let index = 0; index < 16; index += 1) {
      const tools = outlineToolsFor(summary);
      const response = await provider.generateJson({
        model: 'mock',
        maxOutputTokens: 1024,
        messages: [
          {
            role: 'system',
            content: '你是小说创作的唯一语义调度中心（Coordinator）。',
          },
          {
            role: 'user',
            content: JSON.stringify({
              requestText: '写一部小说',
              latestAnswer: null,
              stateSummary: summary,
              allowedTools: tools,
              remainingSteps: 20,
            }),
          },
        ],
      });
      const action = response.json as {
        action: string;
        tool: string;
        input: {
          artifactId: string | null;
          revisionNo: number | null;
          finishReason: string | null;
        };
      };
      steps.push(action.tool);
      if (action.action === 'finish') {
        expect(action.input.finishReason).toBe('chapter_outline_approved');
        break;
      }
      if (action.action === 'request_approval') {
        const key = findDraftArtifact(summary);
        summary = {
          ...summary,
          [key]: { artifactId: action.input.artifactId, status: 'approved', revisionNo: 1 },
        };
      } else {
        if (action.action === 'ask_user') {
          throw new Error(
            `unexpected ask_user at step ${steps.length}: ${JSON.stringify(summary)} tools=${JSON.stringify(tools)}`,
          );
        }
        const key = toolToSummaryKey(action.tool);
        summary = { ...summary, [key]: { artifactId: 'a', status: 'draft', revisionNo: 1 } };
      }
    }
    expect(steps).toEqual([
      'concept.generate',
      'artifact.request_approval',
      'world.generate',
      'artifact.request_approval',
      'characters.generate',
      'artifact.request_approval',
      'plot.generate',
      'artifact.request_approval',
      'outline.master.generate',
      'artifact.request_approval',
      'outline.volume.generate',
      'artifact.request_approval',
      'outline.chapter.generate',
      'artifact.request_approval',
      'finish',
    ]);
  });
});

function createNovelCoordinatorModeProvider() {
  return createNovelMockProvider({ coordinatorMode: 'outlines' });
}

function outlineToolsFor(summary: Record<string, unknown>): string[] {
  const status = (key: string): string | null => {
    const value = summary[key] as { status?: string } | null;
    return value?.status ?? null;
  };
  const chain = [
    ['conceptArtifact', 'concept.generate'],
    ['worldArtifact', 'world.generate'],
    ['charactersArtifact', 'characters.generate'],
    ['plotArtifact', 'plot.generate'],
    ['masterOutlineArtifact', 'outline.master.generate'],
    ['volumeOutlineArtifact', 'outline.volume.generate'],
    ['chapterOutlineArtifact', 'outline.chapter.generate'],
  ] as const;
  for (const [key, tool] of chain) {
    const value = status(key);
    if (value === null || value === 'rejected') {
      return ['ask_user', tool, 'finish'];
    }
    if (value === 'draft') {
      return ['ask_user', 'artifact.request_approval', 'finish'];
    }
    if (value === 'pending_approval') {
      return ['ask_user', 'finish'];
    }
  }
  return ['ask_user', 'finish'];
}

function toolToSummaryKey(tool: string): string {
  switch (tool) {
    case 'concept.generate':
      return 'conceptArtifact';
    case 'world.generate':
      return 'worldArtifact';
    case 'characters.generate':
      return 'charactersArtifact';
    case 'plot.generate':
      return 'plotArtifact';
    case 'outline.master.generate':
      return 'masterOutlineArtifact';
    case 'outline.volume.generate':
      return 'volumeOutlineArtifact';
    case 'outline.chapter.generate':
      return 'chapterOutlineArtifact';
    default:
      throw new Error(`unknown tool ${tool}`);
  }
}

function findDraftArtifact(summary: Record<string, unknown>): string {
  const entry = Object.entries(summary).find(
    ([, value]) => (value as { status?: string } | null)?.status === 'draft',
  );
  if (entry === undefined) {
    throw new Error('no draft artifact');
  }
  return entry[0];
}
