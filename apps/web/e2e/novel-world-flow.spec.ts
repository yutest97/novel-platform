import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

import { readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-B-B1-B2：世界观候选 UI 浏览器 E2E。
 *
 * 运行前置（由 `.tmp/run-e2e-b1b2.ps1` 编排）：
 * - 真实 PostgreSQL + next（BASE_URL）；
 * - Worker 使用 `NOVEL_COORDINATOR_MODE=mock-world`；
 * - admin-flow.spec.ts 已创建并改密 `e2e-author`（写入 `.e2e-author.json`）。
 *
 * 前半段走真实 web + Worker 的生成 / 批准 / 退回闭环；
 * 后半段用请求拦截验证 404、局部重试、XSS、可见性、迟到响应与移动端布局，
 * 但不替换整个页面组件。
 */

const FAKE_RUN_ID = '7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a';
const FAKE_CONCEPT_ID = '8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b';
const FAKE_WORLD_ID = '9c9c9c9c-9c9c-4c9c-8c9c-9c9c9c9c9c9c';

let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.describe('World UI @world', () => {
  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ ignoreHTTPSErrors: true });
    page = await context.newPage();
    await login(page);
  });

  test.afterAll(async () => {
    await context?.close();
  });

  test.afterEach(async () => {
    await page?.unroute('**/api/novel-runs/**');
  });

  async function login(target: Page): Promise<void> {
    const credentials = readAuthorCredentials();
    await target.goto('/login');
    await expect(target.getByRole('heading', { name: '登录' })).toBeVisible();
    await expect(target.getByLabel('邮箱')).toBeFocused();
    await target.getByLabel('邮箱').fill(credentials.email);
    await target.getByLabel('密码').fill(credentials.password);
    await target.getByRole('button', { name: '登录' }).click();
    await expect(target).toHaveURL(/\/workspace/);
    await expect(target.getByRole('heading', { name: '写作台' })).toBeVisible();
  }

  async function startNovelRun(target: Page, goal: string): Promise<string> {
    await target.goto('/workspace');
    await expect(target.getByRole('heading', { name: '写作台' })).toBeVisible();
    await target.getByTestId('novel-goal-input').fill(goal);
    await target.getByTestId('novel-start-submit').click();
    await expect(target).toHaveURL(/\/novel-runs\/[0-9a-f-]{36}/);
    return target.url().split('/').pop() ?? '';
  }

  async function waitForPendingConcept(target: Page): Promise<void> {
    await expect(target.getByTestId('novel-concept-status')).toHaveText('待你确认故事方向', {
      timeout: 30_000,
    });
    await expect(target.getByTestId('novel-concept-approve')).toBeVisible();
  }

  async function approveConcept(target: Page): Promise<void> {
    await target.getByTestId('novel-concept-approve').click();
    await expect(target.getByTestId('novel-notice')).toContainText('已批准故事方向');
  }

  async function waitForPendingWorld(target: Page): Promise<void> {
    await expect(target.getByTestId('novel-world-status')).toHaveText('待你确认世界观规则', {
      timeout: 30_000,
    });
    await expect(target.getByTestId('novel-world-approve')).toBeVisible();
    await expect(target.getByTestId('novel-world-reject')).toBeVisible();
  }

  async function waitForCompleted(target: Page): Promise<void> {
    await expect(target.getByTestId('novel-run-status')).toHaveText('已结束', { timeout: 30_000 });
  }

  interface RunView {
    readonly runId: string;
    readonly status: 'queued' | 'running' | 'waiting_user' | 'waiting_approval' | 'completed';
    readonly version: number;
    readonly currentGoal: string;
    readonly decisionSummary: string;
    readonly question: string | null;
    readonly options: readonly string[];
    readonly stepCount: number;
    readonly createdAt: string;
    readonly updatedAt: string;
  }

  function runView(overrides: Partial<RunView> = {}): RunView {
    return {
      runId: FAKE_RUN_ID,
      status: 'waiting_approval',
      version: 3,
      currentGoal: '确认世界观候选',
      decisionSummary: '',
      question: null,
      options: [],
      stepCount: 3,
      createdAt: '2026-11-07T00:00:00.000Z',
      updatedAt: '2026-11-07T00:00:00.000Z',
      ...overrides,
    };
  }

  function conceptArtifact(): Record<string, unknown> {
    return {
      artifactId: FAKE_CONCEPT_ID,
      runId: FAKE_RUN_ID,
      status: 'approved',
      currentRevision: 1,
      revisionNo: 1,
      schemaVersion: 'concept@1.0.0',
      content: {
        titleSuggestions: ['归墟灯火'],
        logline: '守灯人在雾潮中寻找被抹去的名字。',
        coreConflict: '记忆与秩序的交换。',
        targetAudience: '悬疑奇幻读者',
        tone: '冷峻克制',
        sellingPoints: ['雾潮规则', '守灯人传承', '名字与承诺'],
        themes: ['记忆', '承诺'],
        storyPromise: '每一卷揭开一段被盐雾抹去的旧案。',
        openQuestions: ['旧港为何被放弃？'],
      },
      sourceAgent: 'novel.concept',
      sourceAgentVersion: '1.0.0',
      decision: { value: 'approved', decidedAt: '2026-11-07T10:00:00.000Z' },
    };
  }

  interface WorldContent {
    overview: string;
    coreRules: string[];
    locations: string[];
    factions: string[];
    history: string;
    constraints: string[];
    openQuestions: string[];
  }

  function worldContent(overrides: Partial<WorldContent> = {}): WorldContent {
    return {
      overview: '雾潮每隔十九年漫过归墟海岸，盐雾会抹去人对名字的记忆。',
      coreRules: ['灯火必须由守灯人亲手点燃', '被盐雾抹去的名字不能重写', '航道只在退潮时可通航'],
      locations: ['归墟港', '长夜灯塔', '盐雾旧城'],
      factions: ['守灯人议会', '归墟商盟'],
      history: '十九年前的雾潮吞没了旧港。',
      constraints: ['突破规则必须付出记忆代价', '势力结盟必须有抵押', '通行受潮汐限制'],
      openQuestions: ['守灯人议会隐瞒了哪一段航路？'],
      ...overrides,
    };
  }

  type WorldStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';

  function worldArtifact(
    overrides: {
      status?: WorldStatus;
      revisionNo?: number;
      content?: Partial<WorldContent>;
    } = {},
  ): Record<string, unknown> {
    const status = overrides.status ?? 'pending_approval';
    const revisionNo = overrides.revisionNo ?? 1;
    return {
      artifactId: FAKE_WORLD_ID,
      runId: FAKE_RUN_ID,
      status,
      currentRevision: revisionNo,
      revisionNo,
      schemaVersion: 'world@1.0.0',
      content: worldContent(overrides.content),
      sourceAgent: 'novel.world',
      sourceAgentVersion: '1.0.0',
      conceptArtifactId: FAKE_CONCEPT_ID,
      conceptRevisionNo: 1,
      decision:
        status === 'approved'
          ? { value: 'approved', decidedAt: '2026-11-07T10:00:00.000Z' }
          : status === 'rejected'
            ? { value: 'rejected', decidedAt: '2026-11-07T10:00:00.000Z' }
            : null,
    };
  }

  async function fulfillJson(route: Route, status: number, body: unknown): Promise<void> {
    try {
      await route.fulfill({
        status,
        contentType: 'application/json',
        headers: { 'cache-control': 'no-store' },
        body: JSON.stringify(body),
      });
    } catch {
      // 旧请求已被页面 AbortController 取消；忽略 fulfill 失败。
    }
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  /** 只拦截 run / concept / world / decision，其余请求继续走真实服务。 */
  function novelRoute(
    route: Route,
    handlers: {
      readonly run?: () => Promise<void> | void;
      readonly concept?: () => Promise<void> | void;
      readonly world?: () => Promise<void> | void;
      readonly decision?: () => Promise<void> | void;
    },
  ): void {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.pathname.endsWith('/decision')) {
      void (handlers.decision?.() ?? route.continue());
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith('/artifacts/concept')) {
      void (handlers.concept?.() ?? route.continue());
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith('/artifacts/world')) {
      void (handlers.world?.() ?? route.continue());
      return;
    }
    if (request.method() === 'GET') {
      void (handlers.run?.() ?? route.continue());
      return;
    }
    void route.continue();
  }

  /* ------------------------------------------------ 真实 Worker 闭环 */

  test('新小说 → Concept 批准 → World 候选完整展示 → 批准 → 结束', async () => {
    await startNovelRun(page, '写一个雾潮悬疑故事，主角是被抹去名字的守灯人。');

    await waitForPendingConcept(page);
    await approveConcept(page);

    await waitForPendingWorld(page);
    await expect(page.getByTestId('novel-world-overview')).not.toBeEmpty();
    await expect(page.getByTestId('novel-world-core-rules')).not.toBeEmpty();
    await expect(page.getByTestId('novel-world-locations')).not.toBeEmpty();
    await expect(page.getByTestId('novel-world-factions')).not.toBeEmpty();
    await expect(page.getByTestId('novel-world-history')).not.toBeEmpty();
    await expect(page.getByTestId('novel-world-constraints')).not.toBeEmpty();
    await expect(page.getByTestId('novel-world-open-questions')).not.toBeEmpty();
    await expect(page.getByTestId('novel-world-version')).toHaveText('版本 v1 · revision 1');

    await page.getByTestId('novel-world-approve').click();
    await expect(page.getByTestId('novel-notice')).toContainText('已批准世界观');
    await expect(page.getByTestId('novel-world-status')).toHaveText('世界观已确认');
    await expect(page.getByTestId('novel-world-approve')).toHaveCount(0);
    await waitForCompleted(page);
  });

  test('World 退回 → revision 2 → 再批准 → 结束', async () => {
    await startNovelRun(page, '写一个灯塔守夜人的成长故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await expect(page.getByTestId('novel-world-version')).toHaveText('版本 v1 · revision 1');

    await page.getByTestId('novel-world-reject').click();
    await expect(page.getByTestId('novel-notice')).toContainText('等待重新生成');

    // 新 revision 生成并再次进入确认；版本号必须来自服务端。
    await expect(page.getByTestId('novel-world-version')).toHaveText('版本 v2 · revision 2', {
      timeout: 30_000,
    });
    await waitForPendingWorld(page);
    await page.getByTestId('novel-world-approve').click();
    await waitForCompleted(page);
  });

  test('同一候选双击 / 同时点两个按钮只发一个 decision 请求', async () => {
    await startNovelRun(page, '写一个归墟商盟的权谋故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);

    let decisionPosts = 0;
    await page.route('**/api/novel-runs/**', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === 'POST' && url.pathname.endsWith('/decision')) {
        decisionPosts += 1;
        setTimeout(() => {
          void fulfillJson(route, 409, { error: { code: 'NOVEL_ARTIFACT_VERSION_CONFLICT' } });
        }, 500);
        return;
      }
      void route.continue();
    });

    await page.evaluate(() => {
      const approve = document.querySelector<HTMLButtonElement>(
        '[data-testid="novel-world-approve"]',
      );
      const reject = document.querySelector<HTMLButtonElement>(
        '[data-testid="novel-world-reject"]',
      );
      approve?.click();
      reject?.click();
    });

    await expect.poll(() => decisionPosts, { timeout: 10_000 }).toBe(1);
    await expect(page.getByTestId('novel-world-decision-error')).toBeVisible();

    // 清理：恢复正常路由后重新批准，确保后续用例不残留 pending run。
    await page.unroute('**/api/novel-runs/**');
    await expect(page.getByTestId('novel-world-approve')).toBeEnabled();
    await page.getByTestId('novel-world-approve').click();
    await waitForCompleted(page);
  });

  test('409 冲突后提示并重新读取 run + concept + world，再批准可成功', async () => {
    await startNovelRun(page, '写一个盐雾旧城的复仇故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);

    let decisionPosts = 0;
    let runGets = 0;
    let conceptGets = 0;
    let worldGets = 0;
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => {
          runGets += 1;
          return route.continue();
        },
        concept: () => {
          conceptGets += 1;
          return route.continue();
        },
        world: () => {
          worldGets += 1;
          return route.continue();
        },
        decision: () => {
          decisionPosts += 1;
          if (decisionPosts === 1) {
            return fulfillJson(route, 409, { error: { code: 'NOVEL_ARTIFACT_DECISION_STALE' } });
          }
          return route.continue();
        },
      }),
    );

    const before = { runGets, conceptGets, worldGets };
    await page.getByTestId('novel-world-approve').click();
    await expect(page.getByTestId('novel-world-decision-error')).toContainText('当前版本');
    await expect.poll(() => worldGets, { timeout: 10_000 }).toBeGreaterThan(before.worldGets);
    await expect.poll(() => conceptGets, { timeout: 10_000 }).toBeGreaterThan(before.conceptGets);
    await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThan(before.runGets);

    await expect(page.getByTestId('novel-world-approve')).toBeEnabled();
    await page.getByTestId('novel-world-approve').click();
    await expect.poll(() => decisionPosts, { timeout: 10_000 }).toBe(2);
    await waitForCompleted(page);
  });

  /* ------------------------------------------------ 信息态 / 局部错误 */

  test('没有 World 候选时显示 404 信息态而不是红色错误', async () => {
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'running', version: 4 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' } }),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-world-card')).toBeVisible();
    await expect(page.getByTestId('novel-world-empty')).toHaveText('还没有世界观候选');
    await expect(page.getByTestId('novel-world-error')).toHaveCount(0);
    await expect(page.getByTestId('novel-world-approve')).toHaveCount(0);
  });

  test('读取失败不清空候选：保留内容并显示局部重试', async () => {
    let failing = false;
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => {
          if (failing) {
            return fulfillJson(route, 500, { error: { code: 'INTERNAL_ERROR' } });
          }
          return fulfillJson(route, 200, worldArtifact());
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-world-overview')).not.toBeEmpty();
    const shownOverview = await page.getByTestId('novel-world-overview').textContent();

    failing = true;
    // run 已在 waiting_approval，常规轮询暂停；用可见性事件强制立即重读一次。
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByTestId('novel-world-error')).toBeVisible({ timeout: 15_000 });
    // 已有候选仍然保留。
    await expect(page.getByTestId('novel-world-detail')).toBeVisible();
    await expect(page.getByTestId('novel-world-overview')).toHaveText(shownOverview ?? '');

    failing = false;
    await page.getByTestId('novel-world-retry').click();
    await expect(page.getByTestId('novel-world-error')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId('novel-world-overview')).toHaveText(shownOverview ?? '');
  });

  /* ------------------------------------------------ 安全 / 生命周期 */

  test('World 字段按纯文本渲染：script / img onerror 只显示原文', async () => {
    const scriptText = '<script>window.__xss = 1;</script>';
    const imageText = '<img src=x onerror="window.__xss = 2">';
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () =>
          fulfillJson(
            route,
            200,
            worldArtifact({
              content: {
                overview: imageText,
                coreRules: [scriptText, imageText, '普通规则'],
                openQuestions: [scriptText],
              },
            }),
          ),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-world-overview')).toHaveText(imageText);
    await expect(page.getByTestId('novel-world-core-rules')).toContainText(scriptText);
    await expect(page.getByTestId('novel-world-open-questions')).toContainText(scriptText);

    expect(await page.locator('img[src="x"]').count()).toBe(0);
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
  });

  test('页面隐藏时暂停轮询，恢复可见立即刷新 run、concept 与 world', async () => {
    const hiddenPage = await context.newPage();
    await hiddenPage.addInitScript(() => {
      let current: 'visible' | 'hidden' = 'hidden';
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => current,
      });
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => current === 'hidden',
      });
      Object.defineProperty(window, '__setVisibility', {
        configurable: true,
        value: (next: string) => {
          current = next === 'hidden' ? 'hidden' : 'visible';
          document.dispatchEvent(new Event('visibilitychange'));
        },
      });
    });

    let runGets = 0;
    let conceptGets = 0;
    let worldGets = 0;
    await hiddenPage.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => {
          runGets += 1;
          return fulfillJson(route, 200, runView({ status: 'running', version: 3 }));
        },
        concept: () => {
          conceptGets += 1;
          return fulfillJson(route, 200, conceptArtifact());
        },
        world: () => {
          worldGets += 1;
          return fulfillJson(route, 200, worldArtifact());
        },
      }),
    );

    const setVisibility = async (state: 'visible' | 'hidden'): Promise<void> => {
      await hiddenPage.evaluate((next) => {
        (window as unknown as { __setVisibility: (value: string) => void }).__setVisibility(next);
      }, state);
    };

    try {
      await hiddenPage.goto(`/novel-runs/${FAKE_RUN_ID}`);
      await sleep(1_500);
      expect(runGets).toBe(0);
      expect(conceptGets).toBe(0);
      expect(worldGets).toBe(0);

      await setVisibility('visible');
      await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(() => conceptGets, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(() => worldGets, { timeout: 10_000 }).toBeGreaterThan(0);

      await setVisibility('hidden');
      const before = { runGets, conceptGets, worldGets };
      await sleep(2_200);
      expect(runGets).toBe(before.runGets);
      expect(conceptGets).toBe(before.conceptGets);
      expect(worldGets).toBe(before.worldGets);

      await setVisibility('visible');
      await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThan(before.runGets);
      await expect.poll(() => conceptGets, { timeout: 10_000 }).toBeGreaterThan(before.conceptGets);
      await expect.poll(() => worldGets, { timeout: 10_000 }).toBeGreaterThan(before.worldGets);
    } finally {
      await hiddenPage.close();
    }
  });

  test('旧 run / World 响应晚返回不覆盖新状态', async () => {
    const latePage = await context.newPage();
    await latePage.addInitScript(() => {
      let current: 'visible' | 'hidden' = 'visible';
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => current,
      });
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => current === 'hidden',
      });
      Object.defineProperty(window, '__setVisibility', {
        configurable: true,
        value: (next: string) => {
          current = next === 'hidden' ? 'hidden' : 'visible';
          document.dispatchEvent(new Event('visibilitychange'));
        },
      });
    });

    let runGets = 0;
    let worldGets = 0;
    await latePage.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: async () => {
          runGets += 1;
          if (runGets === 2) {
            // 旧 run 响应：晚于新一轮到达。
            await sleep(1_400);
            return fulfillJson(
              route,
              200,
              runView({ status: 'running', version: 2, currentGoal: '旧目标' }),
            );
          }
          return fulfillJson(
            route,
            200,
            runView({
              status: 'running',
              version: runGets >= 3 ? 4 : 1,
              currentGoal: runGets >= 3 ? '新目标' : '初始目标',
            }),
          );
        },
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: async () => {
          worldGets += 1;
          if (worldGets === 1) {
            // 旧 World 响应：确保晚于新候选（第 2 次读取）到达。
            await sleep(3_000);
            return fulfillJson(route, 200, worldArtifact({ content: { overview: '旧世界观' } }));
          }
          return fulfillJson(
            route,
            200,
            worldArtifact({ revisionNo: 2, content: { overview: '新世界观' } }),
          );
        },
      }),
    );

    const setVisibility = async (state: 'visible' | 'hidden'): Promise<void> => {
      await latePage.evaluate((next) => {
        (window as unknown as { __setVisibility: (value: string) => void }).__setVisibility(next);
      }, state);
    };

    try {
      await latePage.goto(`/novel-runs/${FAKE_RUN_ID}`);
      await expect(latePage.getByTestId('novel-current-goal')).toHaveText('初始目标');
      // 等第 2 次 run 请求在途，再强制恢复可见触发第 3 次。
      await expect.poll(() => runGets, { timeout: 10_000 }).toBe(2);
      await setVisibility('hidden');
      await setVisibility('visible');
      await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);

      await expect(latePage.getByTestId('novel-current-goal')).toHaveText('新目标');
      await expect(latePage.getByTestId('novel-world-overview')).toHaveText('新世界观');

      // 隐藏页面后停止新一轮轮询；若旧 World 未被取消 / 序号未拦截，
      // 迟到的旧响应会在这段时间覆盖新候选。
      await setVisibility('hidden');
      await sleep(3_200);
      await expect(latePage.getByTestId('novel-current-goal')).toHaveText('新目标');
      await expect(latePage.getByTestId('novel-world-overview')).toHaveText('新世界观');
    } finally {
      await latePage.close();
    }
  });

  test('移动端窄屏不产生横向溢出', async () => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () =>
          fulfillJson(
            route,
            200,
            worldArtifact({
              content: {
                overview: 'A'.repeat(600),
                coreRules: ['B'.repeat(200), 'C'.repeat(200), 'D'.repeat(200)],
                locations: ['E'.repeat(120), 'F'.repeat(120), 'G'.repeat(120)],
                factions: ['H'.repeat(120), 'I'.repeat(120)],
                history: 'J'.repeat(600),
                constraints: ['K'.repeat(200), 'L'.repeat(200), 'M'.repeat(200)],
                openQuestions: ['N'.repeat(200)],
              },
            }),
          ),
      }),
    );

    try {
      await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
      await expect(page.getByTestId('novel-world-detail')).toBeVisible();
      const overflow = await page.evaluate(() => {
        const documentElement = document.documentElement;
        return documentElement.scrollWidth - documentElement.clientWidth;
      });
      expect(overflow).toBeLessThanOrEqual(1);
    } finally {
      await page.setViewportSize({ width: 1280, height: 800 });
    }
  });

  /* ------------------------------------------------ 阶段与门禁 */

  test('未批准 Concept 时不读取、不展示可决定的 World', async () => {
    let worldGets = 0;
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 2 })),
        concept: () =>
          fulfillJson(route, 200, {
            ...conceptArtifact(),
            status: 'pending_approval',
            decision: null,
          }),
        world: () => {
          worldGets += 1;
          return fulfillJson(route, 200, worldArtifact());
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-concept-approve')).toBeVisible();
    await expect(page.getByTestId('novel-world-card')).toHaveCount(0);
    await expect(page.getByTestId('novel-world-waiting')).toContainText('故事方向确认后');
    await expect(page.getByTestId('novel-world-approve')).toHaveCount(0);
    await sleep(1_200);
    expect(worldGets).toBe(0);
  });

  test('World 批准 / 退回按钮只在正确 run + artifact 状态出现', async () => {
    let runStatus: RunView['status'] = 'running';
    let worldStatus: WorldStatus = 'pending_approval';
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: runStatus, version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact({ status: worldStatus })),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-world-status')).toHaveText('待你确认世界观规则');
    await expect(page.getByTestId('novel-world-approve')).toHaveCount(0);
    await expect(page.getByTestId('novel-world-reject')).toHaveCount(0);
    await expect(page.getByTestId('novel-world-awaiting-run')).toBeVisible();

    // run 进入确认阶段后才出现按钮。
    runStatus = 'waiting_approval';
    await expect(page.getByTestId('novel-world-approve')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('novel-world-reject')).toBeVisible();

    // 候选不是 pending 时按钮再次消失（run 已到确认点，手动触发一次重读）。
    worldStatus = 'draft';
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByTestId('novel-world-approve')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId('novel-world-reject')).toHaveCount(0);
    await expect(page.getByTestId('novel-world-status')).toHaveText(
      '世界观候选已生成，等待进入确认',
    );
  });
});
