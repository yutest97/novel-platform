import { createHash, randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

import { readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-D-D-D-Q-C：Continuity 问题逐条处置 UI 的浏览器 E2E。
 *
 * 本文件**只覆盖非真实成功链的时序与文案**：Continuity GET 与处置 POST 都由
 * `page.route` 提供，因此不依赖模型 / Worker。真实 Worker 成功链（真实 POST +
 * DB + 真实 GET）在 `continuity-review-real-flow.spec.ts` 中，不得在此用 route
 * 伪造。
 *
 * 覆盖：ignored 成功、同 tick 双击只发 1 次 POST、200 幂等、409 冲突、
 * 404 记录变化、500 / 网络局部失败可重试、已有 disposition 无按钮、
 * 切换候选 abort 旧 POST（迟到成功 / 失败都静默）、390×844 不撑破、
 * URL / storage / 请求体安全边界。
 */

const WORK_TITLE = `连续性处置-${randomUUID().slice(0, 8)}`;

/** `.../candidates/:candidateId/continuity-review`（只读 GET）。 */
const CONTINUITY_PATTERN =
  /\/api\/works\/[^/]+\/chapters\/[^/]+\/candidates\/[^/]+\/continuity-review$/;

/** `.../continuity-review/issues/:issueId/disposition`（处置 POST）。 */
const DISPOSITION_PATTERN =
  /\/api\/works\/[^/]+\/chapters\/[^/]+\/candidates\/[^/]+\/continuity-review\/issues\/[^/]+\/disposition$/;

const DECIDED_AT = '2026-11-25T03:00:00.000Z';

/** 候选正文：数据库 CHECK 要求正文与字数都 ≥ 1200。 */
const CANDIDATE_BODY = `风从演武场尽头吹来，吹动了青石上的尘埃。${'他握紧了手中的剑。'.repeat(160)}`;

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

/** 不设 serial：单条失败时后续用例仍要运行，避免一条抖动吞掉整组覆盖。 */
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
/* Continuity / 处置响应桩                                                     */
/* -------------------------------------------------------------------------- */

type Decision = 'handled' | 'ignored';

/** 每个候选固定一套 run / issue 身份，便于断言 POST body 与 GET 回显一致。 */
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

/** 未处置（succeeded + passed=false）的审阅响应。 */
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
        createdAt: '2026-11-25T02:59:00.000Z',
        startedAt: '2026-11-25T02:59:01.000Z',
        finishedAt: '2026-11-25T02:59:30.000Z',
        issues: [issuePayload(stub, null)],
      },
    },
  };
}

/** 已处置的审阅响应（用于 GET 回读）。 */
function decidedReview(stub: CandidateStub, decision: Decision): unknown {
  const body = openReview(stub) as {
    review: { run: { issues: unknown[] } };
  };
  body.review.run.issues = [issuePayload(stub, decision)];
  return body;
}

/** 无审阅记录（信息态）。 */
function notFoundReply(): Reply {
  return jsonReply(
    { error: { code: 'CONTINUITY_REVIEW_NOT_FOUND', message: '该候选还没有连续性审阅结果' } },
    404,
  );
}

function defaultTerminal(): unknown {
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
        createdAt: '2026-11-25T02:59:00.000Z',
        startedAt: '2026-11-25T02:59:01.000Z',
        finishedAt: '2026-11-25T02:59:30.000Z',
        issues: [],
      },
    },
  };
}

/** 处置成功响应（201 = 新建，200 = 同决定幂等）。 */
function dispositionOkBody(
  stub: CandidateStub,
  decision: Decision,
  deduplicated: boolean,
): unknown {
  return {
    issueId: stub.issueId,
    runId: stub.runId,
    decision,
    decidedAt: DECIDED_AT,
    deduplicated,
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

interface GateRequest {
  readonly candidateId: string;
  readonly issueId: string | null;
  readonly method: string;
  readonly url: string;
  readonly search: string;
  readonly postData: string | null;
  readonly at: number;
}

interface HeldRequest {
  readonly candidateId: string;
  readonly method: string;
  release(reply: Reply): Promise<void>;
  isReleased(): boolean;
}

interface ContinuityGate {
  plan(candidateId: string, replies: readonly Reply[]): void;
  planPost(candidateId: string, replies: readonly Reply[]): void;
  requests(): readonly GateRequest[];
  postRequests(): readonly GateRequest[];
  held(): readonly HeldRequest[];
  releaseAll(): Promise<void>;
  reset(): void;
}

async function installGate(target: Page): Promise<ContinuityGate> {
  const getQueues = new Map<string, Reply[]>();
  const postQueues = new Map<string, Reply[]>();
  const heldEntries: HeldRequest[] = [];
  const seen: GateRequest[] = [];

  const parse = (url: URL): { candidateId: string; issueId: string | null } => {
    const segments = url.pathname.split('/');
    const candidatesAt = segments.indexOf('candidates');
    const candidateId = segments[candidatesAt + 1] ?? '';
    const issuesAt = segments.indexOf('issues');
    const issueId = issuesAt === -1 ? null : (segments[issuesAt + 1] ?? null);
    return { candidateId, issueId };
  };

  await target.route(CONTINUITY_PATTERN, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const { candidateId } = parse(url);
    seen.push({
      candidateId,
      issueId: null,
      method: 'GET',
      url: request.url(),
      search: url.search,
      postData: request.postData(),
      at: Date.now(),
    });
    const reply = getQueues.get(candidateId)?.shift() ?? jsonReply(defaultTerminal());
    await fulfill(route, reply, jsonReply(defaultTerminal()));
  });

  await target.route(DISPOSITION_PATTERN, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const { candidateId, issueId } = parse(url);
    seen.push({
      candidateId,
      issueId,
      method: 'POST',
      url: request.url(),
      search: url.search,
      postData: request.postData(),
      at: Date.now(),
    });
    const reply = postQueues.get(candidateId)?.shift() ?? apiErrorReply('INTERNAL_ERROR', 500);
    await fulfill(route, reply, apiErrorReply('INTERNAL_ERROR', 500));
  });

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
    heldEntries.push({
      candidateId: parse(new URL(route.request().url())).candidateId,
      method: route.request().method(),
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

  return {
    plan: (candidateId, replies) => {
      getQueues.set(candidateId, [...replies]);
    },
    planPost: (candidateId, replies) => {
      postQueues.set(candidateId, [...replies]);
    },
    requests: () => seen,
    postRequests: () => seen.filter((entry) => entry.method === 'POST'),
    held: () => heldEntries,
    releaseAll: async () => {
      const pending = heldEntries.filter((entry) => !entry.isReleased());
      await Promise.all(
        pending.map(async (entry) => {
          try {
            await entry.release(
              entry.method === 'POST'
                ? jsonReply(dispositionOkBody(stubA, 'handled', false), 201)
                : jsonReply(defaultTerminal()),
            );
          } catch {
            // 忽略已 abort 的请求。
          }
        }),
      );
    },
    reset: () => {
      getQueues.clear();
      postQueues.clear();
      heldEntries.length = 0;
      seen.length = 0;
    },
  };
}

let gate: ContinuityGate;

/* -------------------------------------------------------------------------- */
/* 真实页面生命周期辅助                                                        */
/* -------------------------------------------------------------------------- */

async function previewCandidate(index: number): Promise<void> {
  await page.getByTestId('candidate-preview').nth(index).click();
  await expect(page.getByTestId('candidate-panel')).toBeVisible();
}

async function expectOpenIssue(stub: CandidateStub): Promise<void> {
  await expect(page.getByTestId('continuity-review-status')).toHaveText('发现 1 个连续性问题');
  await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(stub.evidence);
  await expect(page.getByTestId('continuity-review-issue-handle')).toBeVisible();
  await expect(page.getByTestId('continuity-review-issue-ignore')).toBeVisible();
  await expect(page.getByTestId('continuity-review-issue-disposition-hint')).toHaveText(
    '首次决定不可撤销',
  );
}

async function expectDecided(stub: CandidateStub, badge: string): Promise<void> {
  await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(stub.evidence);
  await expect(page.getByTestId('continuity-review-issue-disposition-badge')).toHaveText(badge);
  await expect(page.getByTestId('continuity-review-issue-disposition-time')).not.toHaveText('');
  await expect(page.locator('[data-testid="continuity-review-panel"] button')).toHaveCount(0);
  await expect(page.getByTestId('continuity-review-issue-handle')).toHaveCount(0);
  await expect(page.getByTestId('continuity-review-issue-ignore')).toHaveCount(0);
}

async function readStorageKeys(): Promise<{ local: string[]; session: string[] }> {
  return page.evaluate(() => ({
    local: Object.keys(window.localStorage).sort(),
    session: Object.keys(window.sessionStorage).sort(),
  }));
}

function postBody(index = 0): Record<string, unknown> {
  const post = gate.postRequests()[index];
  expect(post).toBeDefined();
  expect(post!.postData).not.toBeNull();
  return JSON.parse(post!.postData ?? '') as Record<string, unknown>;
}

/** 等待并返回指定 method 中第一个仍未释放的挂起项。 */
async function waitHeld(method: 'GET' | 'POST'): Promise<HeldRequest> {
  await expect
    .poll(
      () => gate.held().filter((entry) => entry.method === method && !entry.isReleased()).length,
      {
        timeout: 10_000,
      },
    )
    .toBeGreaterThanOrEqual(1);
  const entry = gate.held().find((item) => item.method === method && !item.isReleased());
  expect(entry).toBeDefined();
  return entry!;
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
  const requestId = `e2e-continuity-disposition-${randomUUID()}`;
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
      goal: `${input.label}：连续性处置 UI E2E 候选`,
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
  await page.getByTestId('chapter-create-title').fill('第一章 连续性处置');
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
  // 先结束所有挂起路由，再切到空白页硬停：避免上一条用例的导航 / 请求
  // 在下一个用例点击时还在提交（会表现为 click 等待导航超时）。
  await gate.releaseAll();
  await page.goto('about:blank').catch(() => undefined);
  gate.reset();
});

/* -------------------------------------------------------------------------- */
/* 用例                                                                       */
/* -------------------------------------------------------------------------- */

test.describe('@continuity-review Continuity 问题逐条处置 UI', () => {
  test('1. ignored 成功：真实 POST body 正确，成功后立即 GET 回显且不乐观伪造', async () => {
    gate.plan(candidateAId, [jsonReply(openReview(stubA)), { kind: 'hold' }]);
    gate.planPost(candidateAId, [jsonReply(dispositionOkBody(stubA, 'ignored', false), 201)]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    await page.getByTestId('continuity-review-issue-ignore').click();
    await expect.poll(() => gate.postRequests().length, { timeout: 5_000 }).toBe(1);
    expect(postBody()).toEqual({ runId: stubA.runId, decision: 'ignored' });

    // 成功后立即真实 GET；放行前不得出现任何乐观徽标或按钮以外的状态。
    const held = await waitHeld('GET');
    await expect(page.getByTestId('continuity-review-issue-disposition-badge')).toHaveCount(0);
    await expect(page.getByTestId('continuity-review-issue-handle')).toHaveCount(0);
    await held.release(jsonReply(decidedReview(stubA, 'ignored')));
    await expectDecided(stubA, '已忽略');
    expect(gate.postRequests()).toHaveLength(1);
  });

  test('2. 同 tick 双击只发 1 次 POST，两个按钮同时禁用并显示 aria-busy', async () => {
    gate.plan(candidateAId, [
      jsonReply(openReview(stubA)),
      jsonReply(decidedReview(stubA, 'handled')),
    ]);
    gate.planPost(candidateAId, [{ kind: 'hold' }]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    await page.getByTestId('continuity-review-issue-handle').evaluate((element) => {
      (element as HTMLButtonElement).click();
      (element as HTMLButtonElement).click();
    });
    await expect.poll(() => gate.postRequests().length, { timeout: 5_000 }).toBe(1);

    const handle = page.getByTestId('continuity-review-issue-handle');
    const ignore = page.getByTestId('continuity-review-issue-ignore');
    await expect(handle).toBeDisabled();
    await expect(ignore).toBeDisabled();
    await expect(handle).toHaveAttribute('aria-busy', 'true');
    await expect(ignore).toHaveAttribute('aria-busy', 'true');
    await expect(handle).toHaveText('标记已处理');
    await expect(ignore).toHaveText('忽略');
    await page.waitForTimeout(300);
    expect(gate.postRequests()).toHaveLength(1);

    const held = await waitHeld('POST');
    await held.release(jsonReply(dispositionOkBody(stubA, 'handled', false), 201));
    await expectDecided(stubA, '已处理');
    expect(gate.postRequests()).toHaveLength(1);
  });

  test('3. POST 200 幂等命中：接受 deduplicated=true 并以 GET 为准', async () => {
    gate.plan(candidateAId, [
      jsonReply(openReview(stubA)),
      jsonReply(decidedReview(stubA, 'handled')),
    ]);
    gate.planPost(candidateAId, [jsonReply(dispositionOkBody(stubA, 'handled', true), 200)]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    await page.getByTestId('continuity-review-issue-handle').click();
    await expectDecided(stubA, '已处理');
    expect(postBody()).toEqual({ runId: stubA.runId, decision: 'handled' });
    expect(gate.postRequests()).toHaveLength(1);
    await expect(page.getByTestId('continuity-review-issue-disposition-error')).toHaveCount(0);
  });

  test('4. POST 409 显示固定冲突提示并重新 GET，服务端结果接管', async () => {
    gate.plan(candidateAId, [
      jsonReply(openReview(stubA)),
      jsonReply(decidedReview(stubA, 'ignored')),
    ]);
    gate.planPost(candidateAId, [apiErrorReply('CONTINUITY_ISSUE_DISPOSITION_CONFLICT', 409)]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    await page.getByTestId('continuity-review-issue-handle').click();
    await expect(page.getByTestId('continuity-review-issue-disposition-error')).toHaveText(
      '该问题已做出不同处置，已重新读取',
    );
    await expect(page.getByTestId('continuity-review-issue-disposition-error')).not.toContainText(
      'server-body-secret',
    );
    // 重读后以服务的 ignored 为准：徽标出现、按钮消失。
    await expectDecided(stubA, '已忽略');
    await expect
      .poll(() => gate.requests().filter((entry) => entry.method === 'GET').length, {
        timeout: 5_000,
      })
      .toBeGreaterThanOrEqual(2);
    expect(gate.postRequests()).toHaveLength(1);
  });

  test('5. POST 404 显示记录变化提示并重新 GET；issue 消失时提示留在面板层', async () => {
    // 首次 GET 返回未处置问题；POST 404 后的重新 GET 挂起，由测试显式放行 404，
    // 既证明"确实重新读取"，也避免预置 404 在点击前被意外消费。
    gate.plan(candidateAId, [jsonReply(openReview(stubA)), { kind: 'hold' }]);
    gate.planPost(candidateAId, [apiErrorReply('CONTINUITY_ISSUE_NOT_FOUND', 404)]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    await page.getByTestId('continuity-review-issue-ignore').click();
    const reread = await waitHeld('GET');
    await reread.release(notFoundReply());
    await expect(page.getByTestId('continuity-review-disposition-error')).toHaveText(
      '审阅记录已变化，已重新读取',
    );
    await expect(page.getByTestId('continuity-review-status')).toHaveText('暂无连续性审阅记录');
    await expect(page.getByTestId('continuity-review-issue')).toHaveCount(0);
    expect(gate.postRequests()).toHaveLength(1);
    expect(gate.requests().filter((entry) => entry.method === 'GET').length).toBeGreaterThanOrEqual(
      2,
    );
  });

  test('6. POST 500 / 网络失败只局部提示，原问题与按钮保留并可再次点击成功', async () => {
    gate.plan(candidateAId, [
      jsonReply(openReview(stubA)),
      jsonReply(decidedReview(stubA, 'handled')),
    ]);
    gate.planPost(candidateAId, [
      apiErrorReply('INTERNAL_ERROR', 500),
      { kind: 'abort' },
      jsonReply(dispositionOkBody(stubA, 'handled', false), 201),
    ]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    const handle = page.getByTestId('continuity-review-issue-handle');
    await handle.click();
    await expect(page.getByTestId('continuity-review-issue-disposition-error')).toHaveText(
      '处置失败，请稍后重试。',
    );
    await expect(page.getByTestId('continuity-review-issue-disposition-error')).not.toContainText(
      'server-body-secret',
    );
    await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(stubA.evidence);
    await expect(handle).toBeEnabled();
    await expect(page.getByTestId('continuity-review-issue-ignore')).toBeEnabled();
    expect(gate.postRequests()).toHaveLength(1);

    await handle.click();
    await expect(page.getByTestId('continuity-review-issue-disposition-error')).toHaveText(
      '处置失败，请稍后重试。',
    );
    await expect(handle).toBeEnabled();
    expect(gate.postRequests()).toHaveLength(2);

    await handle.click();
    await expectDecided(stubA, '已处理');
    expect(gate.postRequests()).toHaveLength(3);
  });

  test('7. 已有 disposition 只显示徽标与时间，永不显示操作按钮', async () => {
    gate.plan(candidateAId, [jsonReply(decidedReview(stubA, 'handled'))]);
    gate.plan(candidateBId, [jsonReply(decidedReview(stubB, 'ignored'))]);
    await previewCandidate(0);
    await expectDecided(stubA, '已处理');
    expect(gate.postRequests()).toHaveLength(0);

    await previewCandidate(1);
    await expectDecided(stubB, '已忽略');
    await expect(page.getByTestId('continuity-review-issue-disposition-hint')).toHaveCount(0);
    expect(gate.postRequests()).toHaveLength(0);
  });

  test('8. 切换候选 abort 旧 POST，迟到成功 / 失败都静默且不污染新候选', async () => {
    gate.plan(candidateAId, [jsonReply(openReview(stubA)), jsonReply(openReview(stubA))]);
    gate.plan(candidateBId, [jsonReply(openReview(stubB)), jsonReply(openReview(stubB))]);
    gate.planPost(candidateAId, [{ kind: 'hold' }, { kind: 'hold' }]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    // 迟到成功：切换后不得写 B 的徽标 / 错误，也不得新增 GET。
    await page.getByTestId('continuity-review-issue-handle').click();
    await expect.poll(() => gate.postRequests().length, { timeout: 5_000 }).toBe(1);
    const first = await waitHeld('POST');
    await previewCandidate(1);
    await expectOpenIssue(stubB);
    const getCountAfterSwitch = gate.requests().filter((entry) => entry.method === 'GET').length;
    await first.release(jsonReply(dispositionOkBody(stubA, 'handled', false), 201));
    await page.waitForTimeout(500);
    await expect(page.getByTestId('continuity-review-issue-disposition-badge')).toHaveCount(0);
    await expect(page.getByTestId('continuity-review-issue-disposition-error')).toHaveCount(0);
    await expectOpenIssue(stubB);
    expect(gate.postRequests()).toHaveLength(1);
    expect(gate.requests().filter((entry) => entry.method === 'GET').length).toBe(
      getCountAfterSwitch,
    );

    // 迟到失败：同样完全静默。
    await previewCandidate(0);
    await expectOpenIssue(stubA);
    await page.getByTestId('continuity-review-issue-ignore').click();
    await expect.poll(() => gate.postRequests().length, { timeout: 5_000 }).toBe(2);
    const second = gate.held().filter((entry) => entry.method === 'POST' && !entry.isReleased())[0];
    expect(second).toBeDefined();
    await previewCandidate(1);
    await expectOpenIssue(stubB);
    await second!.release(apiErrorReply('INTERNAL_ERROR', 500));
    await page.waitForTimeout(500);
    await expect(page.getByTestId('continuity-review-issue-disposition-error')).toHaveCount(0);
    await expectOpenIssue(stubB);
    expect(gate.postRequests()).toHaveLength(2);
  });

  test('9. 390×844 下两个操作按钮完整可见且不横向撑破', async () => {
    gate.plan(candidateAId, [jsonReply(openReview(stubA))]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    await page.setViewportSize({ width: 390, height: 844 });
    try {
      const overflow = await page
        .locator('[data-testid="continuity-review-panel"]')
        .evaluate((element) => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);

      for (const id of ['continuity-review-issue-handle', 'continuity-review-issue-ignore']) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThan(0);
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      }
      await expect(page.getByTestId('continuity-review-issue-disposition-hint')).toBeVisible();
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  test('10. 处置不改变 URL / storage，POST 只带 runId 与 decision', async () => {
    gate.plan(candidateAId, [
      jsonReply(openReview(stubA)),
      jsonReply(decidedReview(stubA, 'ignored')),
    ]);
    gate.planPost(candidateAId, [jsonReply(dispositionOkBody(stubA, 'ignored', false), 201)]);
    await previewCandidate(0);
    await expectOpenIssue(stubA);

    const urlBefore = page.url();
    const storageBefore = await readStorageKeys();
    const contentBefore = await page.getByTestId('candidate-content').innerText();

    await page.getByTestId('continuity-review-issue-ignore').click();
    await expectDecided(stubA, '已忽略');

    expect(page.url()).toBe(urlBefore);
    expect(await readStorageKeys()).toEqual(storageBefore);
    expect(await page.getByTestId('candidate-content').innerText()).toBe(contentBefore);

    const post = gate.postRequests()[0];
    expect(post).toBeDefined();
    expect(post!.search).toBe('');
    expect(Object.keys(postBody()).sort()).toEqual(['decision', 'runId']);
    expect(post!.url).not.toMatch(/prompt|token|provider|model|content|author/i);
    const panelText = await page.getByTestId('continuity-review-panel').innerText();
    expect(panelText).not.toMatch(/prompt|token|provider|model|api[_ ]?key/i);
  });
});
