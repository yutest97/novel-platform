import { createHash, randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

import { readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-D-D-D-R-D：Continuity 修订候选 UI 的浏览器 E2E。
 *
 * 本文件只覆盖 UI 门禁、请求时序、幂等与失败隔离：Continuity GET、修订候选
 * GET / POST 都由 `page.route` 提供，不依赖模型 / Worker。页面只在
 * continuity run `succeeded + passed=false`、issue 未处置、且候选 GET 明确
 * `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` 时显示「生成修订候选」。
 *
 * 覆盖：404 唯一入口、201 真实 POST / 展示、200 dedup、同 tick 双击、
 * 读取 500 不显示入口、409 问题已处置 / 来源变化、404 / 502 / 网络局部失败、
 * 切换候选迟到隔离、已处置只读候选 + 390×844 + URL / storage 安全。
 */

const WORK_TITLE = `修订候选-${randomUUID().slice(0, 8)}`;

const CONTINUITY_PATTERN =
  /\/api\/works\/[^/]+\/chapters\/[^/]+\/candidates\/[^/]+\/continuity-review$/;

const REVISION_CANDIDATE_PATTERN =
  /\/api\/works\/[^/]+\/chapters\/[^/]+\/candidates\/[^/]+\/continuity-review\/issues\/[^/]+\/revision-candidate$/;

const DECIDED_AT = '2026-11-26T02:00:00.000Z';

const CANDIDATE_BODY = `风从演武场尽头吹来，吹动了青石上的尘埃。${'他握紧了手中的剑。'.repeat(160)}`;

/** 修订正文：足够长，用于 390×844 自然换行断言。 */
const REVISION_CONTENT = `他仍是炼气期，只是剑意比昨日更沉。${'剑光落在青石上，映出一道细长的影。'.repeat(80)}`;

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
/* Continuity / 修订候选响应桩                                                 */
/* -------------------------------------------------------------------------- */

type Decision = 'handled' | 'ignored';

interface CandidateStub {
  candidateId: string;
  readonly runId: string;
  readonly issueId: string;
  readonly evidence: string;
}

const stubA: CandidateStub = {
  candidateId: '',
  runId: randomUUID(),
  issueId: randomUUID(),
  evidence: '候选甲的连续性问题证据。',
};

const stubB: CandidateStub = {
  candidateId: '',
  runId: randomUUID(),
  issueId: randomUUID(),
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

/** 无问题的终态审阅（未 stub 的候选默认值）。 */
function terminalReview(): unknown {
  return {
    review: {
      task: { status: 'succeeded', currentStep: 'execute_continuity_review', errorCode: null },
      run: {
        id: randomUUID(),
        status: 'succeeded',
        passed: true,
        issueCount: 0,
        memoryTruncated: false,
        errorCode: null,
        attemptNo: 1,
        createdAt: '2026-11-26T01:59:00.000Z',
        startedAt: '2026-11-26T01:59:01.000Z',
        finishedAt: '2026-11-26T01:59:30.000Z',
        issues: [],
      },
    },
  };
}

/** R-C 20 字段 DTO（严格 parser 要求全部字段与类型）。 */
function revisionCandidateBody(
  stub: CandidateStub,
  input: { readonly deduplicated: boolean; readonly content?: string },
): unknown {
  return {
    candidateId: randomUUID(),
    workId,
    chapterId,
    sourceCandidateId: stub.candidateId,
    sourceRunId: stub.runId,
    sourceIssueId: stub.issueId,
    sourceSnapshotDigest: 'a'.repeat(64),
    contentDigest: 'b'.repeat(64),
    content: input.content ?? REVISION_CONTENT,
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
    deduplicated: input.deduplicated,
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

interface GateRequest {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly issueId: string | null;
  readonly search: string;
  readonly postData: string | null;
  readonly isRevision: boolean;
}

interface HeldRequest {
  readonly method: 'GET' | 'POST';
  readonly isRevision: boolean;
  release(reply: Reply): Promise<void>;
  isReleased(): boolean;
}

interface RevisionGate {
  planReview(candidateId: string, replies: readonly Reply[]): void;
  planRevisionGet(issueId: string, replies: readonly Reply[]): void;
  planRevisionPost(issueId: string, replies: readonly Reply[]): void;
  requests(): readonly GateRequest[];
  revisionGets(): readonly GateRequest[];
  revisionPosts(): readonly GateRequest[];
  reviewGets(): readonly GateRequest[];
  held(): readonly HeldRequest[];
  releaseAll(): Promise<void>;
  reset(): void;
}

async function installGate(target: Page): Promise<RevisionGate> {
  const reviewQueues = new Map<string, Reply[]>();
  const revisionGetQueues = new Map<string, Reply[]>();
  const revisionPostQueues = new Map<string, Reply[]>();
  const heldEntries: HeldRequest[] = [];
  const seen: GateRequest[] = [];

  const parse = (
    url: URL,
  ): { candidateId: string; issueId: string | null; isRevision: boolean } => {
    const segments = url.pathname.split('/');
    const candidatesAt = segments.indexOf('candidates');
    const candidateId = segments[candidatesAt + 1] ?? '';
    const issuesAt = segments.indexOf('issues');
    const issueId = issuesAt === -1 ? null : (segments[issuesAt + 1] ?? null);
    return { candidateId, issueId, isRevision: url.pathname.endsWith('/revision-candidate') };
  };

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
    const request = route.request();
    heldEntries.push({
      method: request.method() === 'POST' ? 'POST' : 'GET',
      isRevision: parse(new URL(request.url())).isRevision,
      release: (next) => {
        released = true;
        decide(next);
        return settled;
      },
      isReleased: () => released,
    });

    const next = await decision;
    const finalReply = next.kind === 'json' || next.kind === 'abort' ? next : fallback;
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

  await target.route(CONTINUITY_PATTERN, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const { candidateId } = parse(url);
    seen.push({
      method: 'GET',
      path: url.pathname,
      issueId: null,
      search: url.search,
      postData: request.postData(),
      isRevision: false,
    });
    const reply = reviewQueues.get(candidateId)?.shift() ?? jsonReply(terminalReview());
    await fulfill(route, reply, jsonReply(terminalReview()));
  });

  await target.route(REVISION_CANDIDATE_PATTERN, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const { issueId } = parse(url);
    const method = request.method() === 'POST' ? 'POST' : 'GET';
    seen.push({
      method,
      path: url.pathname,
      issueId,
      search: url.search,
      postData: request.postData(),
      isRevision: true,
    });
    const key = issueId ?? '';
    const reply =
      method === 'POST'
        ? (revisionPostQueues.get(key)?.shift() ?? apiErrorReply('INTERNAL_ERROR', 500))
        : (revisionGetQueues.get(key)?.shift() ?? candidateNotFoundReply());
    await fulfill(
      route,
      reply,
      method === 'POST' ? apiErrorReply('INTERNAL_ERROR', 500) : candidateNotFoundReply(),
    );
  });

  return {
    planReview: (candidateId, replies) => {
      reviewQueues.set(candidateId, [...replies]);
    },
    planRevisionGet: (issueId, replies) => {
      revisionGetQueues.set(issueId, [...replies]);
    },
    planRevisionPost: (issueId, replies) => {
      revisionPostQueues.set(issueId, [...replies]);
    },
    requests: () => seen,
    revisionGets: () => seen.filter((entry) => entry.isRevision && entry.method === 'GET'),
    revisionPosts: () => seen.filter((entry) => entry.isRevision && entry.method === 'POST'),
    reviewGets: () => seen.filter((entry) => !entry.isRevision && entry.method === 'GET'),
    held: () => heldEntries,
    releaseAll: async () => {
      const pending = heldEntries.filter((entry) => !entry.isReleased());
      await Promise.all(
        pending.map(async (entry) => {
          try {
            await entry.release(
              entry.method === 'POST'
                ? jsonReply(revisionCandidateBody(stubA, { deduplicated: false }), 201)
                : jsonReply(terminalReview()),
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
      revisionPostQueues.clear();
      heldEntries.length = 0;
      seen.length = 0;
    },
  };
}

let gate: RevisionGate;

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

async function expectGenerateEntry(): Promise<void> {
  const button = page.getByTestId('continuity-revision-candidate-generate');
  await expect(button).toHaveText('生成修订候选');
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
}

function postBody(index = 0): Record<string, unknown> {
  const post = gate.revisionPosts()[index];
  expect(post).toBeDefined();
  expect(post!.postData).not.toBeNull();
  return JSON.parse(post!.postData ?? '') as Record<string, unknown>;
}

/** 等待并返回指定 method / revision 类别中第一个仍未释放的挂起项。 */
async function waitHeld(method: 'GET' | 'POST', isRevision: boolean): Promise<HeldRequest> {
  await expect
    .poll(
      () =>
        gate
          .held()
          .filter(
            (entry) =>
              entry.method === method && entry.isRevision === isRevision && !entry.isReleased(),
          ).length,
      { timeout: 10_000 },
    )
    .toBeGreaterThanOrEqual(1);
  const entry = gate
    .held()
    .find(
      (entry) => entry.method === method && entry.isRevision === isRevision && !entry.isReleased(),
    );
  expect(entry).toBeDefined();
  return entry!;
}

async function readStorageKeys(): Promise<{ local: string[]; session: string[] }> {
  return page.evaluate(() => ({
    local: Object.keys(window.localStorage).sort(),
    session: Object.keys(window.sessionStorage).sort(),
  }));
}

/**
 * 强制切换页面可见性并派发真实 DOM 事件。
 *
 * 无头浏览器在部分平台不会因多标签派发 visibilitychange；直接覆盖
 * `document.visibilityState` / `document.hidden` 后派发同一事件，页面代码
 * 读取到的仍是标准 DOM API，可确定性验证 hidden 不发请求、恢复补读一次。
 */
async function forcePageVisibility(
  state: 'hidden' | 'visible',
  options: { readonly focus?: boolean } = {},
): Promise<void> {
  await page.evaluate(
    ({ nextState, withFocus }) => {
      const doc = document as Document & { __rdVisibilityState?: string };
      doc.__rdVisibilityState = nextState;
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => doc.__rdVisibilityState ?? 'visible',
      });
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => (doc.__rdVisibilityState ?? 'visible') !== 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      if (withFocus) {
        window.dispatchEvent(new Event('focus'));
      }
    },
    { nextState: state, withFocus: options.focus ?? false },
  );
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
  const requestId = `e2e-continuity-revision-${randomUUID()}`;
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
      goal: `${input.label}：修订候选 UI E2E 候选`,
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
  await page.getByTestId('chapter-create-title').fill('第一章 修订候选');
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

test.describe('@continuity-review Continuity 修订候选 UI', () => {
  test('1. 候选 GET 明确 404 → 未处置 issue 显示唯一「生成修订候选」入口', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    await expect
      .poll(() => gate.revisionGets().length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);
    expect(gate.revisionGets()[0]!.issueId).toBe(stubA.issueId);
    expect(gate.revisionGets()[0]!.search).toBe('');
    await expectGenerateEntry();
    await expect(page.getByTestId('continuity-revision-candidate-read-error')).toHaveCount(0);
    expect(gate.revisionPosts()).toHaveLength(0);
  });

  test('2. 显式生成 201：真实 POST body 只含 runId，且以真实响应展示候选', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionPost(stubA.issueId, [
      jsonReply(revisionCandidateBody(stubA, { deduplicated: false }), 201),
    ]);
    await previewCandidate(0);
    await expectGenerateEntry();

    await page.getByTestId('continuity-revision-candidate-generate').click();
    await expect(page.getByTestId('continuity-revision-candidate-panel')).toBeVisible();
    expect(gate.revisionPosts()).toHaveLength(1);
    expect(postBody()).toEqual({ runId: stubA.runId });
    expect(gate.revisionPosts()[0]!.search).toBe('');
    expect(gate.revisionPosts()[0]!.path).toMatch(/\/revision-candidate$/);

    await expect(page.getByTestId('continuity-revision-candidate-source-locked')).toHaveText(
      '七类来源已锁定',
    );
    await expect(page.getByTestId('continuity-revision-candidate-change-summary')).toContainText(
      '统一境界描述，并重写相关段落。',
    );
    await expect(page.getByTestId('continuity-revision-candidate-evidence')).toContainText(
      stubA.evidence,
    );
    await expect(page.getByTestId('continuity-revision-candidate-word-count')).toHaveText(
      '1388 字',
    );
    await expect(page.getByTestId('continuity-revision-candidate-created-at')).not.toHaveText('');
    await expect(page.getByTestId('continuity-revision-candidate-content')).toContainText(
      '他仍是炼气期',
    );
    await expect(page.getByTestId('continuity-revision-candidate-generate')).toHaveCount(0);
    await expect(page.getByTestId('continuity-review-issue-handle')).toBeVisible();
  });

  test('3. POST 200 幂等命中：接受 deduplicated=true 并同样只读展示', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionPost(stubA.issueId, [
      jsonReply(revisionCandidateBody(stubA, { deduplicated: true }), 200),
    ]);
    await previewCandidate(0);
    await expectGenerateEntry();

    await page.getByTestId('continuity-revision-candidate-generate').click();
    await expect(page.getByTestId('continuity-revision-candidate-content')).toContainText(
      '他仍是炼气期',
    );
    await expect(page.getByTestId('continuity-revision-candidate-generate')).toHaveCount(0);
    await expect(page.getByTestId('continuity-revision-candidate-error')).toHaveCount(0);
    expect(postBody()).toEqual({ runId: stubA.runId });
    expect(gate.revisionPosts()).toHaveLength(1);
  });

  test('4. 同 tick 双击只发 1 次 POST，在途按钮 disabled + aria-busy', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionPost(stubA.issueId, [{ kind: 'hold' }]);
    await previewCandidate(0);
    await expectGenerateEntry();

    await page.getByTestId('continuity-revision-candidate-generate').evaluate((element) => {
      (element as HTMLButtonElement).click();
      (element as HTMLButtonElement).click();
    });
    await expect.poll(() => gate.revisionPosts().length, { timeout: 5_000 }).toBe(1);

    const button = page.getByTestId('continuity-revision-candidate-generate');
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-busy', 'true');
    await expect(button).toHaveText('正在生成…');
    await page.waitForTimeout(300);
    expect(gate.revisionPosts()).toHaveLength(1);

    const held = await waitHeld('POST', true);
    await held.release(jsonReply(revisionCandidateBody(stubA, { deduplicated: false }), 201));
    await expect(page.getByTestId('continuity-revision-candidate-content')).toContainText(
      '他仍是炼气期',
    );
    expect(gate.revisionPosts()).toHaveLength(1);
  });

  test('5. 候选 GET 500 不显示生成入口，只显示局部错误并允许重新读取', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionGet(stubA.issueId, [
      apiErrorReply('INTERNAL_ERROR', 500),
      candidateNotFoundReply(),
    ]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    await expect(page.getByTestId('continuity-revision-candidate-read-error')).toHaveText(
      '修订候选读取失败，请重新读取。',
    );
    await expect(page.getByTestId('continuity-revision-candidate-read-error')).not.toContainText(
      'server-body-secret',
    );
    await expect(page.getByTestId('continuity-revision-candidate-generate')).toHaveCount(0);

    await page.getByTestId('continuity-revision-candidate-reload').click();
    await expectGenerateEntry();
    await expect(page.getByTestId('continuity-revision-candidate-read-error')).toHaveCount(0);
    expect(gate.revisionGets().length).toBeGreaterThanOrEqual(2);
    expect(gate.revisionPosts()).toHaveLength(0);
  });

  test('6. POST 409 问题已处置：固定提示并重读 continuity，服务端结果接管', async () => {
    gate.planReview(candidateAId, [
      jsonReply(openReview(stubA)),
      jsonReply(decidedReview(stubA, 'handled')),
    ]);
    gate.planRevisionPost(stubA.issueId, [
      apiErrorReply('CONTINUITY_REVISION_ISSUE_NOT_OPEN', 409),
    ]);
    await previewCandidate(0);
    await expectGenerateEntry();

    await page.getByTestId('continuity-revision-candidate-generate').click();
    await expect(page.getByTestId('continuity-revision-candidate-error')).toHaveText(
      '该问题已处置，已重新读取连续性审阅。',
    );
    await expect(page.getByTestId('continuity-revision-candidate-error')).not.toContainText(
      'server-body-secret',
    );
    await expect(page.getByTestId('continuity-review-issue-disposition-badge')).toHaveText(
      '已处理',
    );
    await expect(page.getByTestId('continuity-revision-candidate-generate')).toHaveCount(0);
    await expect.poll(() => gate.reviewGets().length, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
    expect(gate.revisionPosts()).toHaveLength(1);
  });

  test('7. POST 409 来源已变化：固定提示，保留问题与生成入口，不自动重读', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    gate.planRevisionPost(stubA.issueId, [
      apiErrorReply('CONTINUITY_REVISION_SOURCE_CHANGED', 409),
    ]);
    await previewCandidate(0);
    await expectGenerateEntry();
    const reviewGetsBefore = gate.reviewGets().length;

    await page.getByTestId('continuity-revision-candidate-generate').click();
    await expect(page.getByTestId('continuity-revision-candidate-error')).toHaveText(
      '来源已变化，请重新读取该问题后再试。',
    );
    await expect(page.getByTestId('continuity-revision-candidate-panel')).toHaveCount(0);
    await expectGenerateEntry();
    await expect(page.getByTestId('continuity-revision-candidate-error-reload')).toBeVisible();
    await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(stubA.evidence);
    await page.waitForTimeout(300);
    expect(gate.reviewGets()).toHaveLength(reviewGetsBefore);
    expect(gate.revisionPosts()).toHaveLength(1);
  });

  test('8. 404 / 502 / 网络失败都只局部隔离并可重试，未生成成功候选', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA)), jsonReply(openReview(stubA))]);
    gate.planRevisionPost(stubA.issueId, [
      apiErrorReply('CONTINUITY_ISSUE_NOT_FOUND', 404),
      apiErrorReply('MODEL_NOT_CONFIGURED', 502),
      { kind: 'abort' },
      jsonReply(revisionCandidateBody(stubA, { deduplicated: false }), 201),
    ]);
    await previewCandidate(0);
    await expectGenerateEntry();

    // 404 记录变化：固定提示并重读 continuity。
    await page.getByTestId('continuity-revision-candidate-generate').click();
    await expect(page.getByTestId('continuity-revision-candidate-error')).toHaveText(
      '审阅记录已变化，已重新读取连续性审阅。',
    );
    await expect.poll(() => gate.reviewGets().length, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
    await expectGenerateEntry();

    // 502 模型未配置：固定提示，不出现成功候选。
    await page.getByTestId('continuity-revision-candidate-generate').click();
    await expect(page.getByTestId('continuity-revision-candidate-error')).toHaveText(
      '模型服务未配置，未生成修订候选。',
    );
    await expect(page.getByTestId('continuity-revision-candidate-panel')).toHaveCount(0);
    await expectGenerateEntry();

    // 网络失败：局部提示，按钮保留可重试。
    await page.getByTestId('continuity-revision-candidate-generate').click();
    await expect(page.getByTestId('continuity-revision-candidate-error')).toHaveText(
      '生成修订候选失败，请稍后重试。',
    );
    await expectGenerateEntry();

    await page.getByTestId('continuity-revision-candidate-generate').click();
    await expect(page.getByTestId('continuity-revision-candidate-content')).toContainText(
      '他仍是炼气期',
    );
    expect(gate.revisionPosts()).toHaveLength(4);
    await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(stubA.evidence);
  });

  test('9. 切换候选后旧 GET / POST 迟到完全静默，不污染新候选', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA)), jsonReply(openReview(stubA))]);
    gate.planReview(candidateBId, [jsonReply(openReview(stubB)), jsonReply(openReview(stubB))]);
    gate.planRevisionPost(stubA.issueId, [{ kind: 'hold' }]);
    await previewCandidate(0);
    await expectGenerateEntry();

    // 旧 POST：切换后迟到成功不得写 B 的候选 / 错误。
    await page.getByTestId('continuity-revision-candidate-generate').click();
    const latePost = await waitHeld('POST', true);
    await previewCandidate(1);
    await expectOpenIssue(stubB);
    await expect.poll(() => gate.revisionPosts().length, { timeout: 5_000 }).toBe(1);
    await latePost.release(jsonReply(revisionCandidateBody(stubA, { deduplicated: false }), 201));
    await page.waitForTimeout(400);
    await expect(page.getByTestId('continuity-revision-candidate-panel')).toHaveCount(0);
    await expect(page.getByTestId('continuity-revision-candidate-error')).toHaveCount(0);
    await expectOpenIssue(stubB);

    // 旧 GET：A 的候选读取挂起后切到 B，迟到响应不得落到 B 上。
    gate.planRevisionGet(stubA.issueId, [{ kind: 'hold' }]);
    await previewCandidate(0);
    const lateGet = await waitHeld('GET', true);
    await previewCandidate(1);
    await expectOpenIssue(stubB);
    await lateGet.release(jsonReply(revisionCandidateBody(stubA, { deduplicated: false }), 200));
    await page.waitForTimeout(400);
    await expect(page.getByTestId('continuity-revision-candidate-panel')).toHaveCount(0);
    await expect(page.getByTestId('continuity-revision-candidate-generate')).toBeVisible();
  });

  test('10. 已处置 issue 只读已有候选，无生成入口；390×844 不溢出且 URL / storage 无正文', async () => {
    gate.planReview(candidateAId, [jsonReply(decidedReview(stubA, 'handled'))]);
    gate.planRevisionGet(stubA.issueId, [
      jsonReply(revisionCandidateBody(stubA, { deduplicated: false })),
    ]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    await expect(page.getByTestId('continuity-review-issue-disposition-badge')).toHaveText(
      '已处理',
    );
    await expect(page.getByTestId('continuity-revision-candidate-content')).toContainText(
      '他仍是炼气期',
    );
    await expect(page.getByTestId('continuity-revision-candidate-generate')).toHaveCount(0);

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

      const box = await page.getByTestId('continuity-revision-candidate-content').boundingBox();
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
    expect(decodeURIComponent(page.url())).not.toContain('他仍是炼气期');

    const panelText = await page.locator('[data-testid="continuity-review-panel"]').innerText();
    expect(panelText).not.toMatch(/prompt|token|provider|mock-model|api[_ ]?key/i);
    expect(gate.revisionPosts()).toHaveLength(0);
  });

  test('11. 隐藏时 preview 不读候选；恢复 visible + focus 后仅读一次并出现生成入口', async () => {
    gate.planReview(candidateAId, [jsonReply(openReview(stubA))]);
    await forcePageVisibility('hidden');
    const reviewGetsBefore = gate.reviewGets().length;

    // 页面隐藏期间加载 continuity：允许读 continuity，但不得读修订候选。
    await previewCandidate(0);
    await expectOpenIssue(stubA);
    expect(gate.reviewGets().length).toBe(reviewGetsBefore + 1);
    await page.waitForTimeout(700);
    expect(gate.revisionGets()).toHaveLength(0);
    await expect(page.getByTestId('continuity-revision-candidate-generate')).toHaveCount(0);

    // 恢复可见并同 tick 派发 focus：只能补读一次，随后出现生成入口。
    await forcePageVisibility('visible', { focus: true });
    await expect.poll(() => gate.revisionGets().length, { timeout: 10_000 }).toBe(1);
    await expectGenerateEntry();
    expect(gate.revisionGets()[0]!.issueId).toBe(stubA.issueId);
    expect(gate.revisionGets()[0]!.search).toBe('');

    // 已有明确 404（missing）后再次 visible + focus 不重复读取。
    await forcePageVisibility('visible', { focus: true });
    await page.waitForTimeout(400);
    expect(gate.revisionGets()).toHaveLength(1);
    expect(gate.revisionPosts()).toHaveLength(0);
  });
});
