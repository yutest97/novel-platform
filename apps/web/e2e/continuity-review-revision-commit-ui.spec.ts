import { createHash, randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

import { readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-D-D-D-R-E-C：把「提交为正式版本」接到已有 Continuity 修订候选卡的浏览器 E2E。
 *
 * 只覆盖 UI 门禁、确认、请求时序、真实刷新与失败隔离：
 * - Continuity GET、修订候选 GET、提交 POST 由 `page.route` 提供；
 * - 章节 / 候选 / 正式版本 GET 透传真实 API，并在提交成功后按提交结果打补丁，
 *   用于断言页面确实以**真实 GET** 刷新 source candidate / versions / chapter；
 * - 不依赖 Worker / 模型；不真实写库。
 *
 * 覆盖：入口门禁、确认取消零 POST、201 / 200 dedup、同 tick 双击、
 * 409 来源变化 / 章节状态 / 版本冲突、404 / 502 / 5xx / 网络局部重试、
 * 切换候选迟到隔离、已处置 issue 仍可提交但不改 disposition、390×844 与
 * URL / storage 安全。
 */

const WORK_TITLE = `修订提交-${randomUUID().slice(0, 8)}`;

const CHAPTER_PATTERN = /\/api\/works\/[^/]+\/chapters\/[^/]+$/;
const VERSIONS_PATTERN = /\/api\/works\/[^/]+\/chapters\/[^/]+\/versions$/;
const VERSION_DETAIL_PATTERN = /\/api\/works\/[^/]+\/chapters\/[^/]+\/versions\/[^/]+$/;
const CANDIDATE_PATTERN = /\/api\/works\/[^/]+\/chapters\/[^/]+\/candidates\/[^/]+$/;
const CONTINUITY_PATTERN =
  /\/api\/works\/[^/]+\/chapters\/[^/]+\/candidates\/[^/]+\/continuity-review$/;
const REVISION_GET_PATTERN = /\/continuity-review\/issues\/[^/]+\/revision-candidate$/;
const COMMIT_PATTERN = /\/continuity-review\/issues\/[^/]+\/revision-candidate\/commit$/;
const DISPOSITION_PATTERN = /\/continuity-review\/issues\/[^/]+\/disposition$/;

const DECIDED_AT = '2026-11-26T02:00:00.000Z';

const CANDIDATE_BODY = `风从演武场尽头吹来，吹动了青石上的尘埃。${'他握紧了手中的剑。'.repeat(160)}`;

/** 提交后应出现在最新正式版本里的正文标记。 */
const REVISION_MARKER = '他仍是炼气期，只是剑意比昨日更沉。';
const REVISION_CONTENT = `${REVISION_MARKER}${'剑光落在青石上，映出一道细长的影。'.repeat(80)}`;

const SOURCE_KEYS = [
  'concept',
  'world',
  'characters',
  'plot',
  'master_outline',
  'volume_outline',
  'chapter_outline',
] as const;

let authorEmail = '';
let authorPassword = '';
let workId = '';
let chapterId = '';
let chapterUrl = '';
let candidateAId = '';
let candidateBId = '';
let context: BrowserContext;
let page: Page;
let db: PrismaClient | null = null;

test.describe.configure({ mode: 'default' });

async function login(target: Page, email: string, password: string): Promise<void> {
  await target.goto('/login');
  await target.getByLabel('邮箱').fill(email);
  await target.getByLabel('密码').fill(password);
  await target.getByRole('button', { name: '登录' }).click();
  await expect(target).not.toHaveURL(/\/login(\?|$)/);
}

async function openE2EDatabase(): Promise<PrismaClient> {
  const raw = process.env['DATABASE_URL'];
  if (raw === undefined || raw.trim() === '') {
    throw new Error('E2E 直连数据库需要 DATABASE_URL（宿主机 127.0.0.1 连接串）');
  }
  const url = new URL(raw);
  const database = url.pathname.replace(/^\//, '');
  if (url.hostname === 'postgres' || database === '' || database === 'novel') {
    throw new Error('DATABASE_URL 必须指向独立的 novel_e2e_ 库，且不能使用容器内主机名');
  }
  const { createPrismaClient } = await import('@novel/db');
  return createPrismaClient({ connectionString: raw });
}

/* -------------------------------------------------------------------------- */
/* Continuity / 修订候选 / 提交响应桩                                           */
/* -------------------------------------------------------------------------- */

type Decision = 'handled' | 'ignored';

interface CandidateStub {
  candidateId: string;
  readonly runId: string;
  readonly issueId: string;
  readonly revisionCandidateId: string;
  readonly evidence: string;
}

const stubA: CandidateStub = {
  candidateId: '',
  runId: randomUUID(),
  issueId: randomUUID(),
  revisionCandidateId: randomUUID(),
  evidence: '候选甲的连续性问题证据。',
};

const stubB: CandidateStub = {
  candidateId: '',
  runId: randomUUID(),
  issueId: randomUUID(),
  revisionCandidateId: randomUUID(),
  evidence: '候选乙的连续性问题证据。',
};

function issuePayload(stub: CandidateStub, decision: Decision | null): unknown {
  return {
    id: stub.issueId,
    disposition: decision === null ? null : { decision, decidedAt: DECIDED_AT },
    severity: 'high',
    category: 'realm',
    evidence: stub.evidence,
    explanation: '与上一章记录不一致。',
    suggestion: '统一描述后再采纳。',
    relatedFactIds: [],
    relatedNodeKeys: [],
    relatedChapterNos: [],
  };
}

function openReview(stub: CandidateStub): unknown {
  return {
    review: {
      task: { status: 'succeeded', currentStep: 'execute_continuity_review', errorCode: null },
      run: {
        id: stub.runId,
        status: 'succeeded',
        passed: false,
        issueCount: 1,
        memoryTruncated: false,
        errorCode: null,
        attemptNo: 1,
        createdAt: '2026-11-26T01:59:00.000Z',
        startedAt: '2026-11-26T01:59:01.000Z',
        finishedAt: '2026-11-26T01:59:30.000Z',
        issues: [issuePayload(stub, null)],
      },
    },
  };
}

function decidedReview(stub: CandidateStub, decision: Decision): unknown {
  const body = openReview(stub) as { review: { run: { issues: unknown[] } } };
  body.review.run.issues = [issuePayload(stub, decision)];
  return body;
}

/** R-C 20 字段 DTO（严格 parser 要求全部字段与类型）。 */
function revisionCandidateBody(stub: CandidateStub): unknown {
  return {
    candidateId: stub.revisionCandidateId,
    workId,
    chapterId,
    sourceCandidateId: stub.candidateId,
    sourceRunId: stub.runId,
    sourceIssueId: stub.issueId,
    sourceSnapshotDigest: 'a'.repeat(64),
    contentDigest: 'b'.repeat(64),
    content: REVISION_CONTENT,
    wordCount: 1388,
    addressedIssueEvidence: stub.evidence,
    changeSummary: '统一境界描述，并重写相关段落。',
    storyBibleId: randomUUID(),
    storyBibleVersionNo: 1,
    sourceRevisions: SOURCE_KEYS.map((artifactType) => ({
      artifactType,
      artifactId: randomUUID(),
      revisionNo: 1,
    })),
    status: 'candidate',
    provider: 'mock',
    model: 'mock-model',
    createdAt: '2026-11-26T03:00:00.000Z',
    deduplicated: false,
  };
}

interface CommittedVersion {
  readonly versionId: string;
  readonly versionNo: number;
  readonly wordCount: number;
}

/** 提交成功响应（恰好 7 字段）。 */
function commitVersionBody(
  stub: CandidateStub,
  input: {
    readonly versionNo: number;
    readonly deduplicated: boolean;
    readonly versionId?: string;
  },
): unknown {
  return {
    version: {
      versionId: input.versionId ?? randomUUID(),
      versionNo: input.versionNo,
      wordCount: 1388,
      chapterStatus: 'in_review',
      sourceCandidateId: stub.candidateId,
      revisionCandidateId: stub.revisionCandidateId,
      deduplicated: input.deduplicated,
    },
  };
}

type Reply =
  | { readonly kind: 'json'; readonly status: number; readonly body: unknown }
  | { readonly kind: 'hold' }
  | { readonly kind: 'abort' };

function jsonReply(body: unknown, status = 200): Reply {
  return { kind: 'json', status, body };
}

function apiErrorReply(code: string, status: number): Reply {
  return jsonReply({ error: { code, message: 'server-body-secret-prompt-token' } }, status);
}

function candidateNotFoundReply(): Reply {
  return apiErrorReply('CONTINUITY_REVISION_CANDIDATE_NOT_FOUND', 404);
}

interface SeenRequest {
  readonly kind:
    | 'chapter'
    | 'versions'
    | 'versionDetail'
    | 'candidate'
    | 'continuity'
    | 'revisionGet'
    | 'commit'
    | 'disposition';
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly postData: string | null;
}

interface HeldRequest {
  readonly kind: SeenRequest['kind'];
  release(reply: Reply): Promise<void>;
  isReleased(): boolean;
}

interface CommitGate {
  planReview(candidateId: string, replies: readonly Reply[]): void;
  planRevisionGet(issueId: string, replies: readonly Reply[]): void;
  planCommit(replies: readonly Reply[]): void;
  requests(): readonly SeenRequest[];
  byKind(kind: SeenRequest['kind']): readonly SeenRequest[];
  held(): readonly HeldRequest[];
  commitState(): CommittedVersion | null;
  releaseAll(): Promise<void>;
  reset(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function installGate(target: Page): Promise<CommitGate> {
  const reviewQueues = new Map<string, Reply[]>();
  const revisionGetQueues = new Map<string, Reply[]>();
  const commitQueues: Reply[] = [];
  const heldEntries: HeldRequest[] = [];
  const seen: SeenRequest[] = [];
  let committed: CommittedVersion | null = null;

  function applyCommit(response: Reply): void {
    if (response.kind !== 'json' || (response.status !== 200 && response.status !== 201)) {
      return;
    }
    const body = response.body;
    if (!isRecord(body) || !isRecord(body['version'])) {
      return;
    }
    const version = body['version'];
    if (
      typeof version['versionId'] !== 'string' ||
      typeof version['versionNo'] !== 'number' ||
      typeof version['wordCount'] !== 'number'
    ) {
      return;
    }
    committed = {
      versionId: version['versionId'],
      versionNo: version['versionNo'],
      wordCount: version['wordCount'],
    };
  }

  async function fulfill(route: Route, reply: Reply, fallback: Reply): Promise<void> {
    if (reply.kind === 'abort') {
      try {
        await route.abort('failed');
      } catch {
        // 请求已 abort / 页面已关闭。
      }
      return;
    }
    if (reply.kind === 'json') {
      applyCommit(reply);
      try {
        await route.fulfill({
          status: reply.status,
          contentType: 'application/json',
          body: JSON.stringify(reply.body),
        });
      } catch {
        // 客户端已 abort（切换候选 / 重新读取）。
      }
      return;
    }

    let decide!: (next: Reply) => void;
    const decision = new Promise<Reply>((resolve) => {
      decide = resolve;
    });
    let done!: () => void;
    const settled = new Promise<void>((resolve) => {
      done = resolve;
    });
    let released = false;
    heldEntries.push({
      kind: 'commit',
      release: (next) => {
        released = true;
        decide(next);
        return settled;
      },
      isReleased: () => released,
    });

    const next = await decision;
    const finalReply = next.kind === 'json' || next.kind === 'abort' ? next : fallback;
    applyCommit(finalReply);
    try {
      if (finalReply.kind === 'abort') {
        await route.abort('failed');
      } else if (finalReply.kind === 'json') {
        await route.fulfill({
          status: finalReply.status,
          contentType: 'application/json',
          body: JSON.stringify(finalReply.body),
        });
      }
    } catch {
      // 请求已被 abort 或页面已关闭。
    } finally {
      done();
    }
  }

  /** 透传真实 API 并按已提交状态打补丁。 */
  async function patchReal(route: Route, patch: (body: unknown) => unknown): Promise<void> {
    try {
      const response = await route.fetch();
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      await route.fulfill({ response, json: patch(body) as never });
    } catch {
      // 页面已关闭 / 请求被 abort。
    }
  }

  function patchChapterDetail(body: unknown): unknown {
    if (committed === null || !isRecord(body)) {
      return body;
    }
    const chapter = body['chapter'];
    if (isRecord(chapter)) {
      chapter['status'] = 'in_review';
    }
    const candidates = body['candidates'];
    if (Array.isArray(candidates)) {
      for (const entry of candidates) {
        if (isRecord(entry) && entry['id'] === candidateAId) {
          entry['status'] = 'adopted';
        }
      }
    }
    return body;
  }

  function patchCandidateDetail(body: unknown): unknown {
    if (committed === null || !isRecord(body)) {
      return body;
    }
    const candidate = body['candidate'];
    if (isRecord(candidate) && candidate['id'] === candidateAId) {
      candidate['status'] = 'adopted';
    }
    return body;
  }

  function versionsAfterCommit(body: unknown): unknown {
    if (committed === null) {
      return body;
    }
    return {
      versions: [
        {
          id: committed.versionId,
          versionNo: committed.versionNo,
          source: 'revision',
          wordCount: committed.wordCount,
          createdAt: '2026-11-27T00:00:00.000Z',
        },
      ],
    };
  }

  await target.route(CHAPTER_PATTERN, async (route) => {
    const url = new URL(route.request().url());
    seen.push({
      kind: 'chapter',
      method: route.request().method(),
      path: url.pathname,
      search: url.search,
      postData: route.request().postData(),
    });
    await patchReal(route, patchChapterDetail);
  });

  await target.route(VERSIONS_PATTERN, async (route) => {
    const url = new URL(route.request().url());
    seen.push({
      kind: 'versions',
      method: route.request().method(),
      path: url.pathname,
      search: url.search,
      postData: route.request().postData(),
    });
    await patchReal(route, versionsAfterCommit);
  });

  await target.route(VERSION_DETAIL_PATTERN, async (route) => {
    const url = new URL(route.request().url());
    const versionId = url.pathname.split('/').pop() ?? '';
    seen.push({
      kind: 'versionDetail',
      method: route.request().method(),
      path: url.pathname,
      search: url.search,
      postData: route.request().postData(),
    });
    if (committed !== null && versionId === committed.versionId) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          version: {
            id: committed.versionId,
            chapterId,
            versionNo: committed.versionNo,
            source: 'revision',
            wordCount: committed.wordCount,
            createdAt: '2026-11-27T00:00:00.000Z',
            content: REVISION_CONTENT,
          },
        }),
      });
      return;
    }
    await patchReal(route, (body) => body);
  });

  await target.route(CANDIDATE_PATTERN, async (route) => {
    const url = new URL(route.request().url());
    seen.push({
      kind: 'candidate',
      method: route.request().method(),
      path: url.pathname,
      search: url.search,
      postData: route.request().postData(),
    });
    await patchReal(route, patchCandidateDetail);
  });

  await target.route(CONTINUITY_PATTERN, async (route) => {
    const url = new URL(route.request().url());
    const segments = url.pathname.split('/');
    const candidateId = segments[segments.indexOf('candidates') + 1] ?? '';
    seen.push({
      kind: 'continuity',
      method: 'GET',
      path: url.pathname,
      search: url.search,
      postData: route.request().postData(),
    });
    const reply = reviewQueues.get(candidateId)?.shift() ?? jsonReply(openReview(stubA));
    await fulfill(route, reply, jsonReply(openReview(stubA)));
  });

  await target.route(REVISION_GET_PATTERN, async (route) => {
    const url = new URL(route.request().url());
    const segments = url.pathname.split('/');
    const issueId = segments[segments.indexOf('issues') + 1] ?? '';
    seen.push({
      kind: 'revisionGet',
      method: 'GET',
      path: url.pathname,
      search: url.search,
      postData: route.request().postData(),
    });
    const reply = revisionGetQueues.get(issueId)?.shift() ?? candidateNotFoundReply();
    await fulfill(route, reply, candidateNotFoundReply());
  });

  await target.route(COMMIT_PATTERN, async (route) => {
    const url = new URL(route.request().url());
    seen.push({
      kind: 'commit',
      method: 'POST',
      path: url.pathname,
      search: url.search,
      postData: route.request().postData(),
    });
    const reply = commitQueues.shift() ?? apiErrorReply('INTERNAL_ERROR', 500);
    await fulfill(route, reply, apiErrorReply('INTERNAL_ERROR', 500));
  });

  await target.route(DISPOSITION_PATTERN, async (route) => {
    const url = new URL(route.request().url());
    seen.push({
      kind: 'disposition',
      method: route.request().method(),
      path: url.pathname,
      search: url.search,
      postData: route.request().postData(),
    });
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'unexpected' } }),
    });
  });

  return {
    planReview: (candidateId, replies) => {
      reviewQueues.set(candidateId, [...replies]);
    },
    planRevisionGet: (issueId, replies) => {
      revisionGetQueues.set(issueId, [...replies]);
    },
    planCommit: (replies) => {
      commitQueues.length = 0;
      commitQueues.push(...replies);
    },
    requests: () => seen,
    byKind: (kind) => seen.filter((entry) => entry.kind === kind),
    held: () => heldEntries,
    commitState: () => committed,
    releaseAll: async () => {
      const pending = heldEntries.filter((entry) => !entry.isReleased());
      await Promise.all(
        pending.map(async (entry) => {
          try {
            await entry.release(
              jsonReply(commitVersionBody(stubA, { versionNo: 1, deduplicated: false }), 201),
            );
          } catch {
            // 忽略已 abort 的请求。
          }
        }),
      );
    },
    reset: () => {
      reviewQueues.clear();
      revisionGetQueues.clear();
      commitQueues.length = 0;
      heldEntries.length = 0;
      seen.length = 0;
      committed = null;
    },
  };
}

let gate: CommitGate;

/* -------------------------------------------------------------------------- */
/* 页面辅助                                                                   */
/* -------------------------------------------------------------------------- */

async function previewCandidate(index: number): Promise<void> {
  await page.getByTestId('candidate-preview').nth(index).click();
  await expect(page.getByTestId('candidate-panel')).toBeVisible();
}

async function expectOpenIssue(stub: CandidateStub): Promise<void> {
  await expect(page.getByTestId('continuity-review-status')).toHaveText('发现 1 个连续性问题');
  await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(stub.evidence);
}

async function expectCommitEntry(): Promise<void> {
  const button = page.getByTestId('continuity-revision-candidate-commit');
  await expect(button).toHaveText('提交为正式版本');
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
}

async function openCommitDialog(): Promise<void> {
  await page.getByTestId('continuity-revision-candidate-commit').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading')).toHaveText('提交为正式版本');
  await expect(dialog).toContainText('仅追加的正式章节版本');
  await expect(dialog).toContainText('原章节候选会进入已采纳');
  await expect(dialog).toContainText('不会自动处理 Continuity 问题');
  await expect(dialog).toContainText('不会修改 Story Bible、Entity 或 WorkSetting');
}

async function confirmCommit(): Promise<void> {
  await page.getByRole('dialog').getByRole('button', { name: '确认提交' }).click();
}

function commitBody(index = 0): Record<string, unknown> {
  const post = gate.byKind('commit')[index];
  expect(post).toBeDefined();
  expect(post!.postData).not.toBeNull();
  return JSON.parse(post!.postData ?? '') as Record<string, unknown>;
}

async function waitHeld(): Promise<HeldRequest> {
  await expect
    .poll(() => gate.held().filter((entry) => !entry.isReleased()).length, { timeout: 10_000 })
    .toBeGreaterThanOrEqual(1);
  const entry = gate.held().find((candidate) => !candidate.isReleased());
  expect(entry).toBeDefined();
  return entry!;
}

async function readStorageKeys(): Promise<{ local: string[]; session: string[] }> {
  return page.evaluate(() => ({
    local: Object.keys(window.localStorage).sort(),
    session: Object.keys(window.sessionStorage).sort(),
  }));
}

/* -------------------------------------------------------------------------- */
/* 准备：真实作品 + 章节 + 两个候选（候选直接种库，不依赖 Worker）              */
/* -------------------------------------------------------------------------- */

async function seedCandidate(input: {
  readonly label: string;
  readonly versionNo: number;
  readonly createdAt: Date;
}): Promise<string> {
  if (db === null) {
    throw new Error('数据库未连接');
  }
  const requestId = `e2e-continuity-revision-commit-${randomUUID()}`;
  const task = await db.generationTask.create({
    data: {
      workId,
      chapterId,
      requestId,
      inputHash: createHash('sha256').update(requestId).digest('hex'),
      taskType: 'chapter.draft',
      status: 'succeeded',
      currentStep: null,
      inputSnapshot: { targetWords: 3000 },
      provider: 'mock',
      model: 'mock-model',
      attemptCount: 1,
      maxAttempts: 3,
      createdAt: input.createdAt,
    },
    select: { id: true },
  });
  const contract = await db.chapterContract.create({
    data: {
      workId,
      chapterId,
      generationTaskId: task.id,
      versionNo: input.versionNo,
      goal: `${input.label}：修订提交 UI E2E 候选`,
      mustInclude: [],
      mustNotInclude: [],
      sceneBeats: { version: input.versionNo, characters: [], scenes: [] },
      targetWords: 3000,
      createdAt: input.createdAt,
    },
    select: { id: true },
  });
  const content = `${input.label}。${CANDIDATE_BODY}`;
  const wordCount = Array.from(content.replace(/\s/gu, '')).length;
  const candidate = await db.chapterCandidate.create({
    data: {
      workId,
      chapterId,
      generationTaskId: task.id,
      contractId: contract.id,
      content,
      wordCount,
      structuredPlan: { goal: `${input.label}`, scenes: [], mustInclude: [] },
      createdAt: input.createdAt,
    },
    select: { id: true },
  });
  return candidate.id;
}

test.beforeAll(async ({ browser }) => {
  const author = readAuthorCredentials();
  authorEmail = author.email;
  authorPassword = author.password;

  context = await browser.newContext({ ignoreHTTPSErrors: true });
  page = await context.newPage();
  await login(page, authorEmail, authorPassword);
  await expect(page).toHaveURL(/\/workspace/);

  await page.getByTestId('work-title-input').fill(WORK_TITLE);
  await page.getByTestId('work-words-input').fill('3000');
  await page.getByTestId('work-create-submit').click();
  await expect(page.getByTestId('work-notice')).toContainText('已创建');

  const card = page.getByTestId('work-card').filter({ hasText: WORK_TITLE });
  await expect(card).toHaveCount(1);
  workId = (await card.getAttribute('href'))?.split('/').pop() ?? '';
  expect(workId).not.toBe('');

  await page.goto(`/works/${workId}/chapters`);
  await page.getByTestId('chapter-create-no').fill('1');
  await page.getByTestId('chapter-create-title').fill('第一章 修订提交');
  await page.getByTestId('chapter-create-submit').click();
  await expect(page.getByTestId('chapter-item')).toHaveCount(1);
  await page.getByTestId('chapter-open').click();
  await page.waitForURL(/\/chapters\/[0-9a-f-]{36}$/);
  chapterId = page.url().split('/').pop() ?? '';
  expect(chapterId).toMatch(/^[0-9a-f-]{36}$/);
  chapterUrl = `/works/${workId}/chapters/${chapterId}`;

  db = await openE2EDatabase();
  candidateAId = await seedCandidate({
    label: '候选甲',
    versionNo: 1,
    createdAt: new Date(Date.now() - 60_000),
  });
  candidateBId = await seedCandidate({
    label: '候选乙',
    versionNo: 2,
    createdAt: new Date(Date.now() - 120_000),
  });
  stubA.candidateId = candidateAId;
  stubB.candidateId = candidateBId;
  gate = await installGate(page);
});

test.afterAll(async () => {
  await db?.$disconnect();
  await context?.close();
});

test.beforeEach(async () => {
  gate.reset();
  await page.goto(chapterUrl);
  await expect(page.getByTestId('candidate-preview')).toHaveCount(2);
});

test.afterEach(async () => {
  await gate.releaseAll();
  await page.goto('about:blank').catch(() => undefined);
  gate.reset();
});

/* -------------------------------------------------------------------------- */
/* 用例                                                                       */
/* -------------------------------------------------------------------------- */

test.describe('@continuity-review Continuity 修订候选提交 UI', () => {
  test('1. 已有候选 + 来源 candidate + 开放章节 → 显示唯一提交入口', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [jsonReply(revisionCandidateBody(stubA))]);
    await previewCandidate(0);

    await expectOpenIssue(stubA);
    await expect(page.getByTestId('continuity-revision-candidate-panel')).toBeVisible();
    await expectCommitEntry();
    await expect(page.getByTestId('continuity-revision-candidate-commit-note')).toHaveText(
      '提交不会自动处理 Continuity 问题；问题仍需作者单独处理。',
    );
    await expect(page.getByTestId('continuity-revision-candidate-generate')).toHaveCount(0);
    expect(gate.byKind('commit')).toHaveLength(0);
    expect(gate.byKind('disposition')).toHaveLength(0);
  });

  test('2. 点击先显示作者确认；取消不发任何 POST', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [jsonReply(revisionCandidateBody(stubA))]);
    await previewCandidate(0);
    await expectCommitEntry();

    await openCommitDialog();
    await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForTimeout(300);

    expect(gate.byKind('commit')).toHaveLength(0);
    await expectCommitEntry();
    await expect(page.getByTestId('continuity-revision-candidate-commit-success')).toHaveCount(0);
  });

  test('3. 确认 201：POST 只带六项身份中的 body 两项，并真实刷新版本 / 章节 / 候选', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [jsonReply(revisionCandidateBody(stubA))]);
    gate.planCommit([
      jsonReply(commitVersionBody(stubA, { versionNo: 1, deduplicated: false }), 201),
    ]);
    await previewCandidate(0);
    await expectCommitEntry();

    await openCommitDialog();
    await confirmCommit();

    await expect(page.getByTestId('continuity-revision-candidate-commit-success')).toHaveText(
      '已提交为正式版本 1。问题仍需作者单独处理。',
    );
    await expect(page.getByTestId('continuity-revision-candidate-commit')).toHaveCount(0);

    // POST 真实路径 + body：只由 client 生成，不携带正文 / provider / model。
    expect(gate.byKind('commit')).toHaveLength(1);
    const post = gate.byKind('commit')[0]!;
    expect(post.path).toMatch(
      new RegExp(
        `/api/works/${workId}/chapters/${chapterId}/candidates/${candidateAId}` +
          `/continuity-review/issues/${stubA.issueId}/revision-candidate/commit$`,
      ),
    );
    expect(post.search).toBe('');
    expect(commitBody()).toEqual({
      runId: stubA.runId,
      revisionCandidateId: stubA.revisionCandidateId,
    });

    // 真实 GET 刷新：最新正式版本来自提交结果；章节与来源候选状态由服务端刷新。
    await expect(page.getByTestId('version-list')).toContainText('版本 1');
    await expect(page.getByTestId('version-list')).toContainText('修订');
    await expect(page.getByTestId('version-content')).toContainText(REVISION_MARKER);
    await expect(page.getByTestId('chapter-status')).toHaveText('待定稿');
    await expect(page.getByTestId('candidate-status')).toHaveText('已采纳');
    // 提交不处置 issue。
    expect(gate.byKind('disposition')).toHaveLength(0);
    await expect(page.getByTestId('continuity-review-issue-handle')).toBeVisible();
  });

  test('4. 200 dedup：同样视为服务端成功并真实刷新', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [jsonReply(revisionCandidateBody(stubA))]);
    gate.planCommit([
      jsonReply(commitVersionBody(stubA, { versionNo: 2, deduplicated: true }), 200),
    ]);
    await previewCandidate(0);
    await expectCommitEntry();

    await openCommitDialog();
    await confirmCommit();

    await expect(page.getByTestId('continuity-revision-candidate-commit-success')).toHaveText(
      '正式版本 2 已存在。问题仍需作者单独处理。',
    );
    await expect(page.getByTestId('version-list')).toContainText('版本 2');
    await expect(page.getByTestId('candidate-status')).toHaveText('已采纳');
    expect(commitBody()).toEqual({
      runId: stubA.runId,
      revisionCandidateId: stubA.revisionCandidateId,
    });
    expect(gate.byKind('disposition')).toHaveLength(0);
  });

  test('5. 同 tick 双击确认只发 1 次 POST，在途按钮 disabled + aria-busy', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [jsonReply(revisionCandidateBody(stubA))]);
    gate.planCommit([{ kind: 'hold' }]);
    await previewCandidate(0);
    await expectCommitEntry();
    await openCommitDialog();

    await page
      .getByRole('dialog')
      .getByRole('button', { name: '确认提交' })
      .evaluate((element) => {
        (element as HTMLButtonElement).click();
        (element as HTMLButtonElement).click();
      });
    await expect.poll(() => gate.byKind('commit').length, { timeout: 5_000 }).toBe(1);
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: '处理中…' })).toBeDisabled();
    await page.waitForTimeout(300);
    expect(gate.byKind('commit')).toHaveLength(1);

    const held = await waitHeld();
    await held.release(
      jsonReply(commitVersionBody(stubA, { versionNo: 1, deduplicated: false }), 201),
    );
    await expect(page.getByTestId('continuity-revision-candidate-commit-success')).toBeVisible();
    expect(gate.byKind('commit')).toHaveLength(1);
  });

  test('6. 409 来源已变化：固定提示并重读当前修订候选 / 章节 / 版本', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [
      jsonReply(revisionCandidateBody(stubA)),
      jsonReply(revisionCandidateBody(stubA)),
    ]);
    gate.planCommit([apiErrorReply('CONTINUITY_REVISION_SOURCE_CHANGED', 409)]);
    await previewCandidate(0);
    await expectCommitEntry();
    const revisionGetsBefore = gate.byKind('revisionGet').length;
    const chapterGetsBefore = gate.byKind('chapter').length;
    const candidateGetsBefore = gate.byKind('candidate').length;

    await openCommitDialog();
    await confirmCommit();

    await expect(page.getByTestId('continuity-revision-candidate-commit-error')).toHaveText(
      '来源候选已变化，已重新读取当前修订候选与正式版本。',
    );
    await expect(page.getByTestId('continuity-revision-candidate-commit-error')).not.toContainText(
      'server-body-secret',
    );
    await expect
      .poll(() => gate.byKind('revisionGet').length, { timeout: 5_000 })
      .toBe(revisionGetsBefore + 1);
    expect(gate.byKind('chapter').length).toBeGreaterThan(chapterGetsBefore);
    expect(gate.byKind('candidate').length).toBeGreaterThan(candidateGetsBefore);
    await expect(page.getByTestId('continuity-revision-candidate-commit-success')).toHaveCount(0);
    await expect(page.getByTestId('version-list')).toHaveCount(0);
    await expectCommitEntry();
    expect(gate.byKind('disposition')).toHaveLength(0);
  });

  test('7. 409 章节状态 / 版本冲突：固定提示，只重读对应范围', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [jsonReply(revisionCandidateBody(stubA))]);
    gate.planCommit([
      apiErrorReply('CHAPTER_STATE_INVALID_FOR_ADOPTION', 409),
      apiErrorReply('CHAPTER_VERSION_CONFLICT', 409),
    ]);
    await previewCandidate(0);
    await expectCommitEntry();

    const revisionGetsBefore = gate.byKind('revisionGet').length;
    const chapterGetsBefore = gate.byKind('chapter').length;
    await openCommitDialog();
    await confirmCommit();
    await expect(page.getByTestId('continuity-revision-candidate-commit-error')).toHaveText(
      '章节已定稿或已废弃，无法提交；已重新读取章节状态。',
    );
    expect(gate.byKind('chapter').length).toBeGreaterThan(chapterGetsBefore);
    expect(gate.byKind('revisionGet')).toHaveLength(revisionGetsBefore);

    const versionsGetsBefore = gate.byKind('versions').length;
    await expectCommitEntry();
    await openCommitDialog();
    await confirmCommit();
    await expect(page.getByTestId('continuity-revision-candidate-commit-error')).toHaveText(
      '提交发生版本或并发冲突，已重新读取正式版本，请确认后重试。',
    );
    expect(gate.byKind('versions').length).toBeGreaterThan(versionsGetsBefore);
    await expect(page.getByTestId('continuity-revision-candidate-commit-success')).toHaveCount(0);
  });

  test('8. 404 / 502 / 5xx / 网络都只局部隔离且可重试', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [
      jsonReply(revisionCandidateBody(stubA)),
      jsonReply(revisionCandidateBody(stubA)),
    ]);
    gate.planCommit([
      candidateNotFoundReply(),
      apiErrorReply('MODEL_NOT_CONFIGURED', 502),
      apiErrorReply('INTERNAL_ERROR', 500),
      { kind: 'abort' },
      jsonReply(commitVersionBody(stubA, { versionNo: 1, deduplicated: false }), 201),
    ]);
    await previewCandidate(0);
    await expectCommitEntry();

    // 404 记录变化：固定提示并重读修订候选。
    await openCommitDialog();
    await confirmCommit();
    await expect(page.getByTestId('continuity-revision-candidate-commit-error')).toHaveText(
      '提交目标已变化，已重新读取当前修订候选与正式版本。',
    );
    await expectCommitEntry();

    // 502 / 5xx / 网络：局部提示，保留可重试入口，不出现成功版本。
    for (const text of [
      '提交为正式版本失败，请稍后重试。',
      '提交为正式版本失败，请稍后重试。',
      '提交为正式版本失败，请稍后重试。',
    ]) {
      await openCommitDialog();
      await confirmCommit();
      await expect(page.getByTestId('continuity-revision-candidate-commit-error')).toHaveText(text);
      await expect(page.getByTestId('version-list')).toHaveCount(0);
      await expectCommitEntry();
    }

    await openCommitDialog();
    await confirmCommit();
    await expect(page.getByTestId('continuity-revision-candidate-commit-success')).toHaveText(
      '已提交为正式版本 1。问题仍需作者单独处理。',
    );
    expect(gate.byKind('commit')).toHaveLength(5);
    expect(gate.byKind('disposition')).toHaveLength(0);
  });

  test('9. 切换候选后迟到的提交成功完全静默，不污染新候选', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [jsonReply(revisionCandidateBody(stubA))]);
    gate.planReview(candidateBId, [jsonReply(openReview(stubB))]);
    gate.planRevisionGet(stubB.issueId, [jsonReply(revisionCandidateBody(stubB))]);
    gate.planCommit([{ kind: 'hold' }]);
    await previewCandidate(0);
    await expectCommitEntry();
    await openCommitDialog();
    await confirmCommit();
    const lateCommit = await waitHeld();

    // 确认弹窗打开时仍在后台切换候选：页面必须 abort 在途提交并关闭弹窗。
    await page.evaluate(() => {
      const buttons = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[data-testid="candidate-preview"]'),
      );
      const target = buttons[1];
      if (target !== undefined) {
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      }
    });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectOpenIssue(stubB);
    await expect.poll(() => gate.byKind('commit').length, { timeout: 5_000 }).toBe(1);

    await lateCommit.release(
      jsonReply(commitVersionBody(stubA, { versionNo: 1, deduplicated: false }), 201),
    );
    await page.waitForTimeout(500);

    await expectOpenIssue(stubB);
    await expect(page.getByTestId('continuity-revision-candidate-commit-success')).toHaveCount(0);
    await expect(page.getByTestId('continuity-revision-candidate-commit-error')).toHaveCount(0);
    await expect(page.getByTestId('version-list')).toHaveCount(0);
    await expectCommitEntry();
    expect(gate.byKind('disposition')).toHaveLength(0);
  });

  test('10. issue 已处置仍可提交，但不会自动改 disposition', async () => {
    gate.planReview(candidateAId, [jsonReply(decidedReview(stubA, 'handled'))]);
    gate.planRevisionGet(stubA.issueId, [jsonReply(revisionCandidateBody(stubA))]);
    gate.planCommit([
      jsonReply(commitVersionBody(stubA, { versionNo: 1, deduplicated: false }), 201),
    ]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);
    await expect(page.getByTestId('continuity-review-issue-disposition-badge')).toHaveText(
      '已处理',
    );

    await expectCommitEntry();
    await openCommitDialog();
    await confirmCommit();

    await expect(page.getByTestId('continuity-revision-candidate-commit-success')).toBeVisible();
    // disposition 完全不变：没有处置 POST，徽标仍是「已处理」。
    expect(gate.byKind('disposition')).toHaveLength(0);
    await expect(page.getByTestId('continuity-review-issue-disposition-badge')).toHaveText(
      '已处理',
    );
    await expect(page.getByTestId('continuity-revision-candidate-commit')).toHaveCount(0);
  });

  test('11. 390×844 不横向溢出，URL / storage 不出现正文或敏感字段', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [jsonReply(revisionCandidateBody(stubA))]);
    gate.planCommit([
      jsonReply(commitVersionBody(stubA, { versionNo: 1, deduplicated: false }), 201),
    ]);
    await previewCandidate(0);
    await expectCommitEntry();
    await openCommitDialog();
    await confirmCommit();
    await expect(page.getByTestId('continuity-revision-candidate-commit-success')).toBeVisible();
    await expect(page.getByTestId('version-content')).toContainText(REVISION_MARKER);

    const urlBefore = page.url();
    const storageBefore = await readStorageKeys();
    const contentBefore = await page.getByTestId('candidate-content').innerText();

    await page.setViewportSize({ width: 390, height: 844 });
    try {
      const overflow = await page
        .locator('[data-testid="continuity-review-panel"]')
        .evaluate((element) => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);

      const box = await page.getByTestId('version-content').boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThan(0);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }

    expect(page.url()).toBe(urlBefore);
    expect(await readStorageKeys()).toEqual(storageBefore);
    expect(await page.getByTestId('candidate-content').innerText()).toBe(contentBefore);
    expect(decodeURIComponent(page.url())).not.toContain(REVISION_MARKER);
    const panelText = await page.locator('[data-testid="continuity-review-panel"]').innerText();
    expect(panelText).not.toMatch(/prompt|token|provider|mock-model|api[_ ]?key/i);
    expect(gate.byKind('disposition')).toHaveLength(0);
  });
});
