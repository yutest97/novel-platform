import { createHash, randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

import { readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-D-D-D-M：Continuity review 自动轮询 / 可见性刷新的浏览器生命周期 E2E。
 *
 * 前置：
 * - `admin-flow.spec.ts` 已创建并改密 `e2e-author`，并写入共享凭据；
 * - 需要**宿主机** `DATABASE_URL`（`127.0.0.1:5433/novel_e2e_*`）直连种入
 *   两个真实候选（generation_task + chapter_contract + chapter_candidate）；
 * - Continuity review 响应全部由 `page.route` 提供，因此不依赖真实模型、
 *   不依赖 continuity Worker，也不启动任何可领取任务的遗留 Worker。
 *
 * 覆盖：queued → running → succeeded 自动更新、1s → 2s → 5s 退避与 5s 封顶、
 * hidden 暂停、visible 立即刷新并重置退避、focus 立即刷新且防并发、
 * 候选切换停止旧循环并隔离迟到响应、手动重新读取作废旧在途请求、
 * 终态停止、后台失败保留上次结果并可重试、只读 / 存储 / 纯文本 / 移动端安全边界。
 */

const WORK_TITLE = `连续性轮询-${randomUUID().slice(0, 8)}`;

/** `.../candidates/:candidateId/continuity-review`（只读 GET）。 */
const CONTINUITY_PATTERN =
  /\/api\/works\/[^/]+\/chapters\/[^/]+\/candidates\/[^/]+\/continuity-review$/;

const XSS_KEY = '__continuityReviewXss';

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

test.describe.configure({ mode: 'serial' });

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
/* Continuity review 响应桩                                                    */
/* -------------------------------------------------------------------------- */

type TaskStatus = 'queued' | 'processing' | 'succeeded' | 'failed' | 'cancelled';
type RunStatus = 'running' | 'succeeded' | 'failed';
type Severity = 'low' | 'medium' | 'high';
type Category = 'realm' | 'power' | 'resource' | 'item' | 'knowledge' | 'timeline' | 'foreshadow';

interface IssueStub {
  readonly severity: Severity;
  readonly category: Category;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly relatedFactIds?: readonly string[];
  readonly relatedNodeKeys?: readonly string[];
  readonly relatedChapterNos?: readonly number[];
}

interface RunStub {
  readonly status: RunStatus;
  readonly passed?: boolean;
  readonly issues?: readonly IssueStub[];
  readonly errorCode?: string;
  readonly memoryTruncated?: boolean;
  readonly attemptNo?: number;
}

interface ContinuityStub {
  readonly taskStatus?: TaskStatus;
  readonly step?: 'execute_continuity_review' | null;
  readonly taskError?: string;
  readonly run?: RunStub | null;
}

/**
 * 构造严格契约的 `{ review: { task, run } }`。
 *
 * 字段集合必须与 `continuity-review-view.ts` 完全一致：响应里不携带候选 id，
 * 因为 parser 会拒绝任何未知字段。
 */
function continuityBody(stub: ContinuityStub): unknown {
  const run = stub.run === undefined ? null : stub.run;
  return {
    review: {
      task: {
        status: stub.taskStatus ?? 'succeeded',
        currentStep: stub.step ?? null,
        errorCode: stub.taskError ?? null,
      },
      run:
        run === null
          ? null
          : {
              id: randomUUID(),
              status: run.status,
              passed: run.status === 'succeeded' ? (run.passed ?? true) : null,
              issueCount: run.issues?.length ?? 0,
              memoryTruncated: run.memoryTruncated ?? false,
              errorCode: run.errorCode ?? null,
              attemptNo: run.attemptNo ?? 1,
              createdAt: '2026-11-23T01:00:00.000Z',
              startedAt: '2026-11-23T01:00:01.000Z',
              finishedAt: run.status === 'running' ? null : '2026-11-23T01:00:30.000Z',
              issues: (run.issues ?? []).map((issue) => ({
                id: randomUUID(),
                disposition: null,
                severity: issue.severity,
                category: issue.category,
                evidence: issue.evidence,
                explanation: issue.explanation,
                suggestion: issue.suggestion,
                relatedFactIds: issue.relatedFactIds ?? [],
                relatedNodeKeys: issue.relatedNodeKeys ?? [],
                relatedChapterNos: issue.relatedChapterNos ?? [],
              })),
            },
    },
  };
}

/** 一条回复：直接返回，或挂起等待测试释放（用于"在途 / 迟到响应"）。 */
type Reply =
  | { readonly kind: 'json'; readonly status: number; readonly body: unknown }
  | { readonly kind: 'hold' };

function jsonReply(body: unknown, status = 200): Reply {
  return { kind: 'json', status, body };
}

function runningReply(): Reply {
  return jsonReply(continuityBody({ taskStatus: 'processing', run: { status: 'running' } }));
}

/** GET 的 404 信息态：该候选还没有任何连续性审阅记录。 */
function notFoundReply(): Reply {
  return jsonReply(
    { error: { code: 'CONTINUITY_REVIEW_NOT_FOUND', message: '该候选还没有连续性审阅结果' } },
    404,
  );
}

/** 标准 API 错误响应；`message` 故意放敏感标记，用于断言页面不回显正文。 */
function apiErrorReply(code: string, status: number): Reply {
  return jsonReply({ error: { code, message: 'server-body-secret-prompt-token' } }, status);
}

/** 显式入队成功响应：201 = 新建，200 = 幂等命中既有任务。 */
function enqueueOkReply(status: 200 | 201, created: boolean): Reply {
  return jsonReply({ taskId: randomUUID(), created }, status);
}

/** 默认终止态：队列意外耗尽时立即停在 succeeded，避免无限轮询。 */
function terminalReply(): Reply {
  return jsonReply(continuityBody({ taskStatus: 'succeeded', run: { status: 'succeeded' } }));
}

const TERMINAL_PASSED: ContinuityStub = {
  taskStatus: 'succeeded',
  step: 'execute_continuity_review',
  run: { status: 'succeeded', passed: true },
};

/** 一条完整的连续性问题（供 succeeded + passed=false 使用）。 */
function oneIssue(evidence: string, category: Category = 'realm'): ContinuityStub {
  return {
    taskStatus: 'succeeded',
    step: 'execute_continuity_review',
    run: {
      status: 'succeeded',
      passed: false,
      issues: [
        {
          severity: 'high',
          category,
          evidence,
          explanation: '与上一章记录不一致。',
          suggestion: '统一描述后再采纳。',
          relatedFactIds: [randomUUID()],
          relatedNodeKeys: ['character:lin-yun'],
          relatedChapterNos: [1],
        },
      ],
    },
  };
}

interface GateRequest {
  readonly candidateId: string;
  /** 请求抵达 Node 侧路由桩的时间（毫秒），用于退避时序断言。 */
  readonly at: number;
  readonly url: string;
  readonly search: string;
  readonly method: string;
  readonly postData: string | null;
}

interface HeldRequest {
  readonly candidateId: string;
  readonly method: string;
  release(reply: Reply): Promise<void>;
  isReleased(): boolean;
}

interface ContinuityGate {
  /** 为某个候选排队 GET 回复；按请求顺序消费，耗尽后回到默认终止态。 */
  plan(candidateId: string, replies: readonly Reply[]): void;
  /** 为某个候选排队 POST 入队回复；耗尽后默认返回 201 created=true。 */
  planPost(candidateId: string, replies: readonly Reply[]): void;
  requests(): readonly GateRequest[];
  /** 只保留显式入队 POST，便于断言"恰好一次"。 */
  postRequests(): readonly GateRequest[];
  held(): readonly HeldRequest[];
  /** 释放所有仍挂起的请求（清理用），用各自方法的默认成功态结束它们。 */
  releaseAll(): Promise<void>;
  reset(): void;
}

async function installContinuityGate(target: Page): Promise<ContinuityGate> {
  const queues = new Map<string, Reply[]>();
  const postQueues = new Map<string, Reply[]>();
  const heldEntries: HeldRequest[] = [];
  const seen: GateRequest[] = [];

  await target.route(CONTINUITY_PATTERN, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const segments = url.pathname.split('/');
    const candidateId = segments[segments.indexOf('candidates') + 1] ?? '';
    const method = request.method();
    seen.push({
      candidateId,
      at: Date.now(),
      url: request.url(),
      search: url.search,
      method,
      postData: request.postData(),
    });

    const isPost = method === 'POST';
    const reply =
      (isPost ? postQueues : queues).get(candidateId)?.shift() ??
      (isPost ? enqueueOkReply(201, true) : terminalReply());

    if (reply.kind === 'json') {
      try {
        await route.fulfill({
          status: reply.status,
          contentType: 'application/json',
          body: JSON.stringify(reply.body),
        });
      } catch {
        // 客户端已 abort（切换候选 / 手动重读）：忽略即可。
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
      candidateId,
      method,
      release: (next) => {
        released = true;
        decide(next);
        return settled;
      },
      isReleased: () => released,
    });

    const next = await decision;
    const fallbackBody = method === 'POST' ? enqueueOkBody() : terminalReplyBody();
    try {
      await route.fulfill({
        status: next.kind === 'json' ? next.status : method === 'POST' ? 201 : 200,
        contentType: 'application/json',
        body: JSON.stringify(next.kind === 'json' ? next.body : fallbackBody),
      });
    } catch {
      // 请求已被 abort 或页面已关闭。
    } finally {
      done();
    }
  });

  return {
    plan: (candidateId, replies) => {
      queues.set(candidateId, [...replies]);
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
              entry.method === 'POST' ? enqueueOkReply(201, true) : terminalReply(),
            );
          } catch {
            // 忽略已 abort 的请求。
          }
        }),
      );
    },
    reset: () => {
      queues.clear();
      postQueues.clear();
      heldEntries.length = 0;
      seen.length = 0;
    },
  };
}

function terminalReplyBody(): unknown {
  return continuityBody({ taskStatus: 'succeeded', run: { status: 'succeeded' } });
}

function enqueueOkBody(): unknown {
  return { taskId: randomUUID(), created: true };
}

let gate: ContinuityGate;

/* -------------------------------------------------------------------------- */
/* 真实页面生命周期辅助                                                        */
/* -------------------------------------------------------------------------- */

/** 打开第 `index` 个候选的预览（0 = 列表第一个，按 createdAt 倒序）。 */
async function previewCandidate(index: number): Promise<void> {
  await page.getByTestId('candidate-preview').nth(index).click();
  await expect(page.getByTestId('candidate-panel')).toBeVisible();
}

/** 覆盖 `document.visibilityState` 并派发 `visibilitychange`（真实页面监听器会执行）。 */
async function setVisibility(state: 'visible' | 'hidden'): Promise<void> {
  await page.evaluate((next) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => next,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

async function dispatchFocus(): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
  });
}

/** URL 与 URL 之间的时间差（毫秒）；索引非法时直接失败，避免静默通过。 */
function gap(requests: readonly GateRequest[], index: number): number {
  const later = requests[index];
  const earlier = requests[index - 1];
  if (later === undefined || earlier === undefined) {
    throw new Error(`缺少第 ${String(index)} / ${String(index - 1)} 个连续性请求`);
  }
  return later.at - earlier.at;
}

async function readStorageKeys(): Promise<{ local: string[]; session: string[] }> {
  return page.evaluate(() => ({
    local: Object.keys(window.localStorage).sort(),
    session: Object.keys(window.sessionStorage).sort(),
  }));
}

/* -------------------------------------------------------------------------- */
/* 准备：真实作品 + 章节 + 两个候选（候选直接种库，避免依赖任何 Worker）        */
/* -------------------------------------------------------------------------- */

/**
 * 种入一个真实候选。
 *
 * 候选表不可 UPDATE / DELETE，只能 INSERT；`content` / `word_count` 满足数据库
 * CHECK，`created_at` 显式写入以保证两个候选的列表顺序稳定（新 → 旧）。
 */
async function seedCandidate(input: {
  readonly label: string;
  readonly versionNo: number;
  readonly createdAt: Date;
}): Promise<string> {
  if (db === null) {
    throw new Error('数据库未连接');
  }
  const requestId = `e2e-continuity-${randomUUID()}`;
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
      goal: `${input.label}：连续性轮询 E2E 候选`,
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
  await page.getByTestId('chapter-create-title').fill('第一章 连续性轮询');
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

  gate = await installContinuityGate(page);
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
  // 先结束所有挂起路由，再离开章节页：导航会卸载章节组件，清除全部轮询 timer，
  // 避免上一个用例的退避 timer 把下一个用例的请求时序污染。
  await gate.releaseAll();
  await page.goto('/workspace').catch(() => undefined);
  gate.reset();
});

/* -------------------------------------------------------------------------- */
/* 用例                                                                       */
/* -------------------------------------------------------------------------- */

test.describe('@continuity-review 连续性审阅轮询浏览器生命周期', () => {
  test('1. queued → running → succeeded 自动更新，后台刷新不切回整块 loading', async () => {
    gate.plan(candidateAId, [
      jsonReply(continuityBody({ taskStatus: 'queued' })),
      { kind: 'hold' },
      jsonReply(
        continuityBody({
          taskStatus: 'succeeded',
          run: {
            status: 'succeeded',
            passed: false,
            issues: [
              {
                severity: 'high',
                category: 'realm',
                evidence: '他已是筑基期。',
                explanation: '上一章他仍是炼气期。',
                suggestion: '统一境界描述。',
              },
            ],
          },
        }),
      ),
    ]);

    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('等待连续性审阅…');
    await expect(page.getByTestId('continuity-review-task-status')).toHaveText('排队中');

    // 第二次请求（1s 后的轮询）挂起：此时面板仍要保留已有内容，不能切回整块 loading。
    await expect
      .poll(() => gate.held().filter((entry) => !entry.isReleased()).length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('等待连续性审阅…');
    await expect(page.getByTestId('continuity-review-status')).not.toHaveText(
      '正在读取连续性审阅…',
    );

    const held = gate.held()[0];
    expect(held).toBeDefined();
    await held!.release(
      jsonReply(continuityBody({ taskStatus: 'processing', run: { status: 'running' } })),
    );
    await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅进行中…');
    await expect(page.getByTestId('continuity-review-task-status')).toHaveText('处理中');
    await expect(page.getByTestId('continuity-review-run-status')).toHaveText('进行中');

    // 无需点击「重新读取」，下一次轮询自动收敛到终态。
    await expect(page.getByTestId('continuity-review-status')).toHaveText('发现 1 个连续性问题', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('continuity-review-issue')).toHaveCount(1);
    await expect(page.getByTestId('continuity-review-issue-severity')).toHaveText('高');
    await expect(page.getByTestId('continuity-review-issue-category')).toHaveText('境界');
    await expect(page.getByTestId('continuity-review-issue-evidence')).toContainText(
      '他已是筑基期',
    );
    await expect(page.getByTestId('continuity-review-reload')).toHaveCount(0);
  });

  test('2. 轮询按 1s → 2s → 5s 退避，并在 5s 封顶', async () => {
    gate.plan(candidateAId, [
      runningReply(),
      runningReply(),
      runningReply(),
      runningReply(),
      jsonReply(continuityBody(TERMINAL_PASSED)),
    ]);

    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅进行中…');
    await expect.poll(() => gate.requests().length, { timeout: 25_000 }).toBeGreaterThanOrEqual(5);

    const requests = gate.requests();
    expect(gap(requests, 1)).toBeGreaterThanOrEqual(700);
    expect(gap(requests, 1)).toBeLessThanOrEqual(1_800);
    expect(gap(requests, 2)).toBeGreaterThanOrEqual(1_500);
    expect(gap(requests, 2)).toBeLessThanOrEqual(3_000);
    expect(gap(requests, 3)).toBeGreaterThanOrEqual(4_300);
    expect(gap(requests, 3)).toBeLessThanOrEqual(6_500);
    // 5s 后保持 5s，不能继续增长。
    expect(gap(requests, 4)).toBeGreaterThanOrEqual(4_300);
    expect(gap(requests, 4)).toBeLessThanOrEqual(6_500);
  });

  test('3. 页面 hidden 清除 timer，隐藏期间不再产生 continuity GET', async () => {
    gate.plan(candidateAId, [runningReply(), runningReply(), runningReply()]);

    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅进行中…');

    // 此时 1s 轮询 timer 已排好；隐藏后必须清除它。
    await setVisibility('hidden');
    const hiddenCount = gate.requests().length;
    await page.waitForTimeout(2_500);
    expect(gate.requests().length).toBe(hiddenCount);

    // 恢复可见应重新生效（也保证清理阶段不再停留在 hidden）。
    await setVisibility('visible');
    await expect
      .poll(() => gate.requests().length, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(hiddenCount + 1);
  });

  test('4. 恢复 visible 立即刷新一次，并把退避重置为 1s', async () => {
    gate.plan(candidateAId, [
      runningReply(),
      runningReply(),
      runningReply(),
      runningReply(),
      jsonReply(continuityBody(TERMINAL_PASSED)),
    ]);

    await previewCandidate(0);
    // 三次轮询后下一次间隔已是 5s。
    await expect.poll(() => gate.requests().length, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
    await setVisibility('hidden');
    const hiddenCount = gate.requests().length;
    // 此时下一次退避是 5s；隐藏若没清 timer，会在 5s 后多出一次请求。
    await page.waitForTimeout(5_800);
    expect(gate.requests().length).toBe(hiddenCount);

    const shownAt = Date.now();
    await setVisibility('visible');
    await expect
      .poll(() => gate.requests().length, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(hiddenCount + 1);
    const refreshRequest = gate.requests()[hiddenCount];
    expect(refreshRequest).toBeDefined();
    expect(refreshRequest!.at - shownAt).toBeLessThanOrEqual(1_200);

    // 刷新后的下一次间隔必须回到 1s，而不是继承隐藏前的 5s。
    await expect
      .poll(() => gate.requests().length, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(hiddenCount + 2);
    const nextRequest = gate.requests()[hiddenCount + 1];
    expect(nextRequest).toBeDefined();
    const resetGap = nextRequest!.at - refreshRequest!.at;
    expect(resetGap).toBeGreaterThanOrEqual(700);
    expect(resetGap).toBeLessThanOrEqual(2_000);
  });

  test('5. window focus 立即刷新，且不与在途请求并发', async () => {
    gate.plan(candidateAId, [
      runningReply(),
      { kind: 'hold' },
      jsonReply(continuityBody(TERMINAL_PASSED)),
    ]);

    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅进行中…');
    await expect
      .poll(() => gate.held().filter((entry) => !entry.isReleased()).length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);

    // 已有请求在途：focus 不能并发第二个请求。
    const heldCount = gate.requests().length;
    await dispatchFocus();
    await page.waitForTimeout(700);
    expect(gate.requests().length).toBe(heldCount);

    const held = gate.held()[0];
    expect(held).toBeDefined();
    await held!.release(jsonReply(continuityBody({ taskStatus: 'processing', run: null })));
    await expect(page.getByTestId('continuity-review-status')).toHaveText('审阅进行中…');

    // 请求结束后 focus：恰好一次立即刷新。
    const focusedAt = Date.now();
    await dispatchFocus();
    await expect
      .poll(() => gate.requests().length, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(heldCount + 1);
    const focusRequest = gate.requests()[heldCount];
    expect(focusRequest).toBeDefined();
    expect(focusRequest!.at - focusedAt).toBeLessThanOrEqual(1_200);

    await page.waitForTimeout(700);
    expect(gate.requests().length).toBe(heldCount + 1);
  });

  test('6. 切换候选停止旧循环并隔离迟到响应，B 从 1s 退避开始', async () => {
    gate.plan(candidateAId, [runningReply(), { kind: 'hold' }]);
    gate.plan(candidateBId, [runningReply(), { kind: 'hold' }]);

    await previewCandidate(0);
    await expect
      .poll(() => gate.held().filter((entry) => !entry.isReleased()).length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);
    const aHeld = gate.held()[0];
    expect(aHeld).toBeDefined();
    expect(aHeld!.candidateId).toBe(candidateAId);
    const afterA = gate.requests().length;

    await previewCandidate(1);
    await expect
      .poll(() => gate.requests().length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(afterA + 1);
    const bFirst = gate.requests()[afterA];
    expect(bFirst).toBeDefined();
    expect(bFirst!.candidateId).toBe(candidateBId);

    // B 的第一次轮询间隔应为 1s（不能继承 A 的 2s / 5s）。
    await expect
      .poll(() => gate.requests().length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(afterA + 2);
    const bSecond = gate.requests()[afterA + 1];
    expect(bSecond).toBeDefined();
    expect(bSecond!.candidateId).toBe(candidateBId);
    const bGap = bSecond!.at - bFirst!.at;
    expect(bGap).toBeGreaterThanOrEqual(700);
    expect(bGap).toBeLessThanOrEqual(2_000);

    // A 的迟到响应（即使成功返回）不得覆盖 B。
    await aHeld!
      .release(
        jsonReply(
          continuityBody({
            taskStatus: 'succeeded',
            run: {
              status: 'succeeded',
              passed: false,
              issues: [
                {
                  severity: 'high',
                  category: 'timeline',
                  evidence: '旧候选的迟到问题不应出现。',
                  explanation: '旧候选已切换。',
                  suggestion: '忽略。',
                },
              ],
            },
          }),
        ),
      )
      .catch(() => undefined);
    await page.waitForTimeout(500);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅进行中…');
    await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveCount(0);

    const bHeld = gate.held().filter((entry) => entry.candidateId === candidateBId)[0];
    expect(bHeld).toBeDefined();
    await bHeld!.release(jsonReply(continuityBody(oneIssue('候选乙的连续性问题。', 'timeline'))));
    await expect(page.getByTestId('continuity-review-status')).toHaveText('发现 1 个连续性问题');
    await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(
      '候选乙的连续性问题。',
    );

    // A 的旧 timer 与 B 的终态都不再产生请求。
    const settled = gate.requests().length;
    await page.waitForTimeout(1_500);
    expect(gate.requests().length).toBe(settled);
  });

  test('7. 手动重新读取作废旧在途请求，旧响应迟到完全静默且不再复活轮询', async () => {
    // 「任务成功但没有运行结果」：无轮询，面板给出「重新读取」。
    gate.plan(candidateAId, [jsonReply(continuityBody({ taskStatus: 'succeeded', run: null }))]);
    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-status')).toHaveText(
      '审阅任务已结束但没有运行结果',
    );
    await expect(page.getByTestId('continuity-review-reload')).toBeVisible();

    // 重新读取挂起；再次读取同一候选（重新预览）来取代这次在途请求。
    gate.plan(candidateAId, [
      { kind: 'hold' },
      jsonReply(continuityBody(oneIssue('重新读取后的新问题。'))),
    ]);
    await page.getByTestId('continuity-review-reload').click();
    await expect
      .poll(() => gate.held().filter((entry) => !entry.isReleased()).length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);
    const stale = gate.held()[0];
    expect(stale).toBeDefined();

    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(
      '重新读取后的新问题。',
    );

    // 旧请求这时才返回完全相反的结果：必须完全静默。
    await stale!.release(jsonReply(continuityBody(TERMINAL_PASSED))).catch(() => undefined);
    await page.waitForTimeout(800);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('发现 1 个连续性问题');
    await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(
      '重新读取后的新问题。',
    );

    // 重新读取后也不应恢复旧轮询。
    const settled = gate.requests().length;
    await page.waitForTimeout(1_500);
    expect(gate.requests().length).toBe(settled);
  });

  test('8. 终态停止：succeeded / failed / cancelled 都不再调度', async () => {
    gate.plan(candidateAId, [jsonReply(continuityBody(oneIssue('终态问题。')))]);
    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('发现 1 个连续性问题');
    const succeededCount = gate.requests().length;
    // 覆盖 1s + 2s 两个窗口。
    await page.waitForTimeout(4_000);
    expect(gate.requests().length).toBe(succeededCount);

    gate.plan(candidateAId, [
      jsonReply(
        continuityBody({
          taskStatus: 'failed',
          taskError: 'PROVIDER_ERROR',
          run: { status: 'failed', errorCode: 'PROVIDER_ERROR' },
        }),
      ),
    ]);
    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅失败');
    const failedCount = gate.requests().length;
    await page.waitForTimeout(3_500);
    expect(gate.requests().length).toBe(failedCount);

    gate.plan(candidateAId, [jsonReply(continuityBody({ taskStatus: 'cancelled', run: null }))]);
    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅已取消');
    const cancelledCount = gate.requests().length;
    await page.waitForTimeout(3_500);
    expect(gate.requests().length).toBe(cancelledCount);
  });

  test('9. 后台刷新失败保留上次结果、停止调度，并可重新读取恢复', async () => {
    gate.plan(candidateAId, [
      runningReply(),
      jsonReply({ error: { code: 'INTERNAL_ERROR', message: '服务内部错误' } }, 500),
      jsonReply(continuityBody(oneIssue('候选乙的连续性问题。', 'timeline'))),
    ]);

    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅进行中…');
    await expect(page.getByTestId('continuity-review-task-status')).toHaveText('处理中');
    await expect(page.getByTestId('continuity-review-run-status')).toHaveText('进行中');

    await expect(page.getByTestId('continuity-review-status')).toHaveText(
      '后台刷新失败，显示上次结果',
      { timeout: 10_000 },
    );
    await expect(page.getByTestId('continuity-review-detail')).toContainText('已保留上次成功结果');
    await expect(page.getByTestId('continuity-review-reload')).toBeVisible();
    // 上一份 task / run 仍然可见。
    await expect(page.getByTestId('continuity-review-task-status')).toHaveText('处理中');
    await expect(page.getByTestId('continuity-review-run-status')).toHaveText('进行中');

    // 失败后不再自动调度（等待超过 2s 的下一个窗口）。
    const failedCount = gate.requests().length;
    await page.waitForTimeout(3_000);
    expect(gate.requests().length).toBe(failedCount);

    await page.getByTestId('continuity-review-reload').click();
    await expect(page.getByTestId('continuity-review-status')).toHaveText('发现 1 个连续性问题');
    await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(
      '候选乙的连续性问题。',
    );
    await expect(page.getByTestId('continuity-review-reload')).toHaveCount(0);

    const recovered = gate.requests().length;
    await page.waitForTimeout(2_000);
    expect(gate.requests().length).toBe(recovered);
  });

  test('10. 只读与安全边界：无处置入口、存储 / URL 不变、纯文本、移动端不溢出', async () => {
    const longToken = 'X'.repeat(240);
    gate.plan(candidateAId, [
      runningReply(),
      jsonReply(
        continuityBody({
          taskStatus: 'succeeded',
          run: {
            status: 'succeeded',
            passed: false,
            issues: [
              {
                severity: 'high',
                category: 'knowledge',
                evidence: `<script>window.${XSS_KEY} = 1;</script>`,
                explanation: '<img src=x onerror="window.__continuityReviewXss = 2">',
                suggestion: `<b>请删除</b>${longToken}`,
              },
            ],
          },
        }),
      ),
    ]);

    await previewCandidate(0);
    const contentBefore = await page.getByTestId('candidate-content').innerText();
    const urlBefore = page.url();
    const storageBefore = await readStorageKeys();

    await expect(page.getByTestId('continuity-review-status')).toHaveText('发现 1 个连续性问题', {
      timeout: 15_000,
    });

    // 纯文本：<script> / <img> 只作为文字出现，且不执行。
    const evidence = page.getByTestId('continuity-review-issue-evidence').first();
    await expect(evidence).toContainText('<script>');
    await expect(page.locator('[data-testid="continuity-review-panel"] script')).toHaveCount(0);
    await expect(page.locator('[data-testid="continuity-review-panel"] img')).toHaveCount(0);
    const executed = await page.evaluate(
      (key) => (window as unknown as Record<string, unknown>)[key],
      XSS_KEY,
    );
    expect(executed).toBeUndefined();

    // 无处置以外的动作入口：两个处置按钮 + 未处置 issue 的修订候选生成入口。
    await expect(page.getByTestId('continuity-revision-candidate-generate')).toHaveText(
      '生成修订候选',
    );
    await expect(page.locator('[data-testid="continuity-review-panel"] button')).toHaveCount(3);
    await expect(page.getByTestId('continuity-review-issue-handle')).toHaveText('标记已处理');
    await expect(page.getByTestId('continuity-review-issue-ignore')).toHaveText('忽略');
    await expect(page.getByTestId('continuity-review-issue-disposition-hint')).toHaveText(
      '首次决定不可撤销',
    );
    await expect(page.locator('[data-testid="continuity-review-panel"] a')).toHaveCount(0);
    await expect(page.locator('[data-testid="continuity-review-panel"] input')).toHaveCount(0);
    const panelText = await page.getByTestId('continuity-review-panel').innerText();
    // 允许「首次决定不可撤销」提示，但不得出现撤销处置 / 改判 / 写回 / 入队入口。
    expect(panelText).not.toMatch(/撤销处理|改判|重试任务|写回|入队/);

    // 轮询不改变 URL、storage、候选正文。
    expect(page.url()).toBe(urlBefore);
    expect(await readStorageKeys()).toEqual(storageBefore);
    expect(await page.getByTestId('candidate-content').innerText()).toBe(contentBefore);

    // 请求只带候选路径：没有 query、没有 body，也不出现 prompt / token / provider / model。
    for (const request of gate.requests()) {
      expect(request.method).toBe('GET');
      expect(request.search).toBe('');
      expect(request.postData).toBeNull();
      expect(request.url).not.toMatch(/prompt|token|provider|model/i);
    }

    // 移动端 390×844 不横向撑破。
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      const panelOverflow = await page
        .locator('[data-testid="continuity-review-panel"]')
        .evaluate((element) => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }));
      expect(panelOverflow.scrollWidth).toBeLessThanOrEqual(panelOverflow.clientWidth + 1);

      const issueOverflow = await page
        .locator('[data-testid="continuity-review-issue"]')
        .first()
        .evaluate((element) => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }));
      expect(issueOverflow.scrollWidth).toBeLessThanOrEqual(issueOverflow.clientWidth + 1);
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });
});

/* -------------------------------------------------------------------------- */
/* C1-D-D-D-O：404 信息态的作者显式「请求连续性审阅」                          */
/* -------------------------------------------------------------------------- */

const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** 只保留本用例产生的 POST，避免与 beforeEach 清零前的请求混淆。 */
function postCount(): number {
  return gate.postRequests().length;
}

test.describe('@continuity-review 作者显式请求连续性审阅', () => {
  test('11. GET 404 信息态显示唯一入队按钮，没有其它动作入口', async () => {
    gate.plan(candidateAId, [notFoundReply()]);
    await previewCandidate(0);

    const panel = page.getByTestId('continuity-review-panel');
    await expect(page.getByTestId('continuity-review-status')).toHaveText('暂无连续性审阅记录');
    const enqueue = page.getByTestId('continuity-review-enqueue');
    await expect(enqueue).toBeVisible();
    await expect(enqueue).toBeEnabled();
    await expect(enqueue).toHaveText('请求连续性审阅');

    // 信息态只有这一个按钮：没有重新读取、没有任务 / 问题 / 处置入口。
    await expect(panel.locator('button')).toHaveCount(1);
    await expect(page.getByTestId('continuity-review-reload')).toHaveCount(0);
    await expect(page.getByTestId('continuity-review-task')).toHaveCount(0);
    await expect(page.getByTestId('continuity-review-issue')).toHaveCount(0);
    await expect(panel.locator('a, input, textarea, select')).toHaveCount(0);
    expect(postCount()).toBe(0);
  });

  test('12. 点击恰好发一次 POST，body 只有 requestId；成功后 GET 排队并由轮询收敛', async () => {
    gate.plan(candidateAId, [
      notFoundReply(),
      jsonReply(continuityBody({ taskStatus: 'queued' })),
      runningReply(),
      jsonReply(continuityBody(TERMINAL_PASSED)),
    ]);
    gate.planPost(candidateAId, [enqueueOkReply(201, true)]);
    await previewCandidate(0);

    await page.getByTestId('continuity-review-enqueue').click();
    await expect.poll(postCount, { timeout: 5_000 }).toBe(1);

    const post = gate.postRequests()[0];
    expect(post).toBeDefined();
    expect(post!.candidateId).toBe(candidateAId);
    expect(post!.search).toBe('');
    expect(post!.postData).not.toBeNull();
    const payload = JSON.parse(post!.postData ?? '') as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['requestId']);
    expect(payload['requestId']).toMatch(REQUEST_ID_PATTERN);
    expect(post!.url).not.toMatch(/prompt|token|provider|model/i);

    // 不点「重新读取」：POST 成功后立即 GET，并由既有轮询继续推进。
    await expect(page.getByTestId('continuity-review-status')).toHaveText('等待连续性审阅…');
    await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅进行中…', {
      timeout: 10_000,
    });
    await expect(page.getByTestId('continuity-review-status')).toHaveText('未发现连续性问题', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('continuity-review-enqueue')).toHaveCount(0);
    expect(postCount()).toBe(1);
  });

  test('13. 双击 / 同 tick 多次点击只发一次 POST，在途按钮禁用并显示请求中', async () => {
    gate.plan(candidateAId, [
      notFoundReply(),
      jsonReply(continuityBody({ taskStatus: 'queued' })),
      { kind: 'hold' },
    ]);
    gate.planPost(candidateAId, [{ kind: 'hold' }]);
    await previewCandidate(0);

    const enqueue = page.getByTestId('continuity-review-enqueue');
    await enqueue.evaluate((element) => {
      (element as HTMLButtonElement).click();
      (element as HTMLButtonElement).click();
    });
    await expect.poll(postCount, { timeout: 5_000 }).toBe(1);
    await expect(enqueue).toBeDisabled();
    await expect(enqueue).toHaveText('正在请求…');
    await page.waitForTimeout(300);
    expect(postCount()).toBe(1);

    const held = gate.held().find((entry) => entry.method === 'POST');
    expect(held).toBeDefined();
    await held!.release(enqueueOkReply(201, true));
    await expect(page.getByTestId('continuity-review-status')).toHaveText('等待连续性审阅…');
    expect(postCount()).toBe(1);
  });

  test('14. POST 200 幂等命中既有任务：重读 GET 展示 queued / running', async () => {
    gate.plan(candidateAId, [notFoundReply(), runningReply(), { kind: 'hold' }]);
    gate.planPost(candidateAId, [enqueueOkReply(200, false)]);
    await previewCandidate(0);

    await page.getByTestId('continuity-review-enqueue').click();
    await expect.poll(postCount, { timeout: 5_000 }).toBe(1);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅进行中…');
    await expect(page.getByTestId('continuity-review-task-status')).toHaveText('处理中');
    await expect(page.getByTestId('continuity-review-run-status')).toHaveText('进行中');
    await expect(page.getByTestId('continuity-review-enqueue')).toHaveCount(0);
    expect(postCount()).toBe(1);
  });

  test('15. POST 409 显示固定冲突提示并重读 continuity，不伪造任务成功', async () => {
    gate.plan(candidateAId, [notFoundReply(), notFoundReply()]);
    gate.planPost(candidateAId, [apiErrorReply('TASK_REQUEST_CONFLICT', 409)]);
    await previewCandidate(0);

    await page.getByTestId('continuity-review-enqueue').click();
    const error = page.getByTestId('continuity-review-enqueue-error');
    await expect(error).toHaveText('已有同一次审阅请求但参数不一致，已重新读取当前审阅状态。');
    // 服务端正文的敏感标记绝不出现在页面上。
    await expect(error).not.toContainText('server-body-secret');
    await expect(page.getByTestId('continuity-review-status')).toHaveText('暂无连续性审阅记录');
    await expect(page.getByTestId('continuity-review-task')).toHaveCount(0);

    // 已重读：GET 至少 2 次（首次 404 + 冲突后重读）。
    await expect
      .poll(() => gate.requests().filter((entry) => entry.method === 'GET').length, {
        timeout: 5_000,
      })
      .toBeGreaterThanOrEqual(2);
    expect(postCount()).toBe(1);
    // 冲突后仍停在信息态，可再次由作者显式请求。
    await expect(page.getByTestId('continuity-review-enqueue')).toBeVisible();
  });

  test('16. POST 404 恢复信息态，不显示错误也不伪造任务', async () => {
    gate.plan(candidateAId, [notFoundReply()]);
    gate.planPost(candidateAId, [apiErrorReply('NOT_FOUND', 404)]);
    await previewCandidate(0);

    await page.getByTestId('continuity-review-enqueue').click();
    await expect.poll(postCount, { timeout: 5_000 }).toBe(1);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('暂无连续性审阅记录');
    await expect(page.getByTestId('continuity-review-enqueue-error')).toHaveCount(0);
    await expect(page.getByTestId('continuity-review-task')).toHaveCount(0);
    // 信息态仍允许作者再次显式请求。
    await expect(page.getByTestId('continuity-review-enqueue')).toBeEnabled();
  });

  test('17. POST 502 / 500 显示局部失败并可重试，第二次成功后才进入排队', async () => {
    gate.plan(candidateAId, [
      notFoundReply(),
      jsonReply(continuityBody({ taskStatus: 'queued' })),
      { kind: 'hold' },
    ]);
    gate.planPost(candidateAId, [
      apiErrorReply('BAD_GATEWAY', 502),
      apiErrorReply('INTERNAL_ERROR', 500),
      enqueueOkReply(201, true),
    ]);
    await previewCandidate(0);

    const enqueue = page.getByTestId('continuity-review-enqueue');
    await enqueue.click();
    const error = page.getByTestId('continuity-review-enqueue-error');
    await expect(error).toHaveText('请求连续性审阅失败，请稍后重试。');
    await expect(error).not.toContainText('server-body-secret');
    // 失败不改变 continuity 信息态，也不进入任务展示。
    await expect(page.getByTestId('continuity-review-status')).toHaveText('暂无连续性审阅记录');
    await expect(page.getByTestId('continuity-review-task')).toHaveCount(0);
    await expect(enqueue).toBeEnabled();

    await enqueue.click();
    await expect(error).toHaveText('请求连续性审阅失败，请稍后重试。');
    await expect(enqueue).toBeEnabled();

    await enqueue.click();
    await expect.poll(postCount, { timeout: 5_000 }).toBe(3);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('等待连续性审阅…');
    await expect(page.getByTestId('continuity-review-enqueue-error')).toHaveCount(0);
    await expect(page.getByTestId('continuity-review-enqueue')).toHaveCount(0);
  });

  test('18. 已存在 continuity 任务（任意非 404 状态）时不显示入队按钮', async () => {
    gate.plan(candidateAId, [
      jsonReply(continuityBody({ taskStatus: 'queued' })),
      { kind: 'hold' },
    ]);
    await previewCandidate(0);

    await expect(page.getByTestId('continuity-review-status')).toHaveText('等待连续性审阅…');
    await expect(page.getByTestId('continuity-review-enqueue')).toHaveCount(0);
    await expect(page.locator('[data-testid="continuity-review-panel"] button')).toHaveCount(0);
    expect(postCount()).toBe(0);
  });

  test('19. 切换候选后旧 POST 被中止并静默，新候选不受影响', async () => {
    gate.plan(candidateAId, [notFoundReply()]);
    gate.plan(candidateBId, [notFoundReply()]);
    gate.planPost(candidateAId, [{ kind: 'hold' }]);
    await previewCandidate(0);

    await page.getByTestId('continuity-review-enqueue').click();
    await expect.poll(postCount, { timeout: 5_000 }).toBe(1);
    await expect(page.getByTestId('continuity-review-enqueue')).toBeDisabled();

    await previewCandidate(1);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('暂无连续性审阅记录');
    await expect(page.getByTestId('continuity-review-enqueue')).toBeEnabled();
    await expect(page.getByTestId('continuity-review-enqueue-error')).toHaveCount(0);

    // A 的迟到成功响应：不得把 B 面板改成排队，也不得新增 POST。
    const held = gate.held().find((entry) => entry.method === 'POST');
    expect(held).toBeDefined();
    await held!.release(enqueueOkReply(201, true)).catch(() => undefined);
    await page.waitForTimeout(500);
    await expect(page.getByTestId('continuity-review-status')).toHaveText('暂无连续性审阅记录');
    await expect(page.getByTestId('continuity-review-enqueue')).toBeEnabled();
    expect(postCount()).toBe(1);

    // 旧请求已 abort，B 的 GET 仍然只属于自己的候选。
    const getRequests = gate.requests().filter((entry) => entry.method === 'GET');
    expect(getRequests.at(-1)?.candidateId).toBe(candidateBId);
  });

  test('20. 显式请求不改变 URL / storage / 正文，POST 只带 requestId', async () => {
    gate.plan(candidateAId, [
      notFoundReply(),
      jsonReply(continuityBody({ taskStatus: 'queued' })),
      { kind: 'hold' },
    ]);
    gate.planPost(candidateAId, [enqueueOkReply(201, true)]);
    await previewCandidate(0);

    const contentBefore = await page.getByTestId('candidate-content').innerText();
    const urlBefore = page.url();
    const storageBefore = await readStorageKeys();

    await page.getByTestId('continuity-review-enqueue').click();
    await expect(page.getByTestId('continuity-review-status')).toHaveText('等待连续性审阅…');
    await expect.poll(postCount, { timeout: 5_000 }).toBe(1);

    expect(page.url()).toBe(urlBefore);
    expect(await readStorageKeys()).toEqual(storageBefore);
    expect(await page.getByTestId('candidate-content').innerText()).toBe(contentBefore);

    const post = gate.postRequests()[0];
    expect(post).toBeDefined();
    expect(post!.method).toBe('POST');
    expect(post!.search).toBe('');
    const payload = JSON.parse(post!.postData ?? '') as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['requestId']);
    expect(payload['requestId']).toMatch(REQUEST_ID_PATTERN);
    expect(post!.url).not.toMatch(/prompt|token|provider|model|content/i);
  });

  test('21. 入队按钮在 390×844 下不横向撑破面板', async () => {
    gate.plan(candidateAId, [notFoundReply()]);
    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-enqueue')).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    try {
      const overflow = await page
        .locator('[data-testid="continuity-review-panel"]')
        .evaluate((element) => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);

      const buttonBox = await page.getByTestId('continuity-review-enqueue').boundingBox();
      expect(buttonBox).not.toBeNull();
      expect(buttonBox!.x).toBeGreaterThanOrEqual(0);
      expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(390);
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  test('22. 已采纳候选即使 GET 404 也不显示入队按钮', async () => {
    gate.plan(candidateAId, [notFoundReply()]);
    await previewCandidate(0);
    await expect(page.getByTestId('continuity-review-enqueue')).toBeVisible();

    await page.getByTestId('candidate-adopt').click();
    await page.getByRole('button', { name: '确认采纳' }).click();
    await expect(page.getByTestId('workbench-notice')).toContainText('已生成正式版本 1');
    await expect(page.getByTestId('candidate-status')).toHaveText('已采纳');
    await expect(page.getByTestId('continuity-review-status')).toHaveText('暂无连续性审阅记录');
    await expect(page.getByTestId('continuity-review-enqueue')).toHaveCount(0);
    expect(postCount()).toBe(0);
  });
});
