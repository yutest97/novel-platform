import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

import { readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-B-A3：故事创意候选 UI 浏览器 E2E。
 *
 * 运行前置（由 `.tmp/run-e2e-a3.ps1` 编排）：
 * - 真实 PostgreSQL + next（BASE_URL）；
 * - Worker 使用 `NOVEL_COORDINATOR_MODE=mock-concept`；
 * - admin-flow.spec.ts 已创建并改密 `e2e-author`（写入 `.e2e-author.json`）。
 *
 * 前半段走真实 web + Worker 的生成 / 批准 / 退回闭环；
 * 后半段用请求拦截验证 404、局部重试、XSS、可见性、迟到响应与移动端布局，
 * 但不替换整个页面组件。
 */

const FAKE_RUN_ID = '7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a';

let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.describe('Concept UI @concept', () => {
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
    await expect(target.getByTestId('novel-concept-reject')).toBeVisible();
  }

  async function waitForCompleted(target: Page): Promise<void> {
    await expect(target.getByTestId('novel-run-status')).toHaveText('已结束', { timeout: 30_000 });
    await expect(target.getByTestId('novel-terminal-card')).toContainText('已结束');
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
      status: 'queued',
      version: 1,
      currentGoal: '理解作者的故事方向',
      decisionSummary: '',
      question: null,
      options: [],
      stepCount: 1,
      createdAt: '2026-11-07T00:00:00.000Z',
      updatedAt: '2026-11-07T00:00:00.000Z',
      ...overrides,
    };
  }

  interface ConceptContent {
    titleSuggestions: string[];
    logline: string;
    coreConflict: string;
    targetAudience: string;
    tone: string;
    sellingPoints: string[];
    themes: string[];
    storyPromise: string;
    openQuestions: string[];
  }

  function conceptContent(overrides: Partial<ConceptContent> = {}): ConceptContent {
    return {
      titleSuggestions: ['玄门问道', '山海归墟'],
      logline: '少年在崩塌的仙门中寻找失踪的师父。',
      coreConflict: '守护旧秩序还是重建新规则。',
      targetAudience: '男频玄幻读者',
      tone: '冷峻而克制',
      sellingPoints: ['宗门权谋', '境界突破', '师徒羁绊'],
      themes: ['传承', '抉择'],
      storyPromise: '每一卷揭开一层仙门真相。',
      openQuestions: ['师父是否还活着？'],
      ...overrides,
    };
  }

  type ConceptStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';

  function conceptArtifact(
    overrides: {
      status?: ConceptStatus;
      revisionNo?: number;
      content?: Partial<ConceptContent>;
    } = {},
  ): Record<string, unknown> {
    const status = overrides.status ?? 'pending_approval';
    const revisionNo = overrides.revisionNo ?? 1;
    return {
      artifactId: '8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b',
      runId: FAKE_RUN_ID,
      status,
      currentRevision: revisionNo,
      revisionNo,
      schemaVersion: 'concept@1.0.0',
      content: conceptContent(overrides.content),
      sourceAgent: 'novel.concept',
      sourceAgentVersion: '1.0.0',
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

  /** 只拦截 run / artifact，其余请求（登录态等）继续走真实服务。 */
  function novelRoute(
    route: Route,
    handlers: {
      readonly run?: () => Promise<void> | void;
      readonly artifact?: () => Promise<void> | void;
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
      void (handlers.artifact?.() ?? route.continue());
      return;
    }
    if (request.method() === 'GET') {
      void (handlers.run?.() ?? route.continue());
      return;
    }
    void route.continue();
  }

  /* ------------------------------------------------ 真实 Worker 闭环 */

  test('新小说 → Coordinator 生成 Concept → 候选卡显示并批准 → 结束', async () => {
    await startNovelRun(page, '写一个东方玄幻故事，主角背负宗门秘密。');

    await expect(page.getByTestId('novel-concept-card')).toBeVisible();
    await waitForPendingConcept(page);
    await expect(page.getByTestId('novel-concept-titles')).not.toBeEmpty();
    await expect(page.getByTestId('novel-concept-logline')).not.toBeEmpty();
    await expect(page.getByTestId('novel-concept-selling-points')).not.toBeEmpty();
    await expect(page.getByTestId('novel-concept-themes')).not.toBeEmpty();
    await expect(page.getByTestId('novel-concept-version')).toHaveText('版本 v1 · revision 1');

    await page.getByTestId('novel-concept-approve').click();
    await expect(page.getByTestId('novel-notice')).toContainText('已批准故事方向');
    await expect(page.getByTestId('novel-concept-approve')).toHaveCount(0);
    await expect(page.getByTestId('novel-concept-status')).toHaveText('故事方向已确认');
    await waitForCompleted(page);
  });

  test('退回重做 → 新 revision → 再批准 → 结束', async () => {
    await startNovelRun(page, '写一个悬疑推理故事，主角调查连环失踪案。');
    await waitForPendingConcept(page);
    await expect(page.getByTestId('novel-concept-version')).toHaveText('版本 v1 · revision 1');

    await page.getByTestId('novel-concept-reject').click();
    // 拒绝后 Coordinator 会很快生成 v2，rejected 只是瞬态；以决定提示为准确认已退回，
    // 再用 v2 + pending 证明重新生成成功，避免与轮询重读产生竞态。
    await expect(page.getByTestId('novel-notice')).toContainText('等待重新生成');

    // 新 revision 生成并再次进入确认；版本号必须来自服务端。
    await expect(page.getByTestId('novel-concept-version')).toHaveText('版本 v2 · revision 2', {
      timeout: 30_000,
    });
    await waitForPendingConcept(page);
    await page.getByTestId('novel-concept-approve').click();
    await waitForCompleted(page);
  });

  test('同一候选双击 / 同时点两个按钮只发一个 decision 请求', async () => {
    await startNovelRun(page, '写一个都市异能故事。');
    await waitForPendingConcept(page);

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
        '[data-testid="novel-concept-approve"]',
      );
      const reject = document.querySelector<HTMLButtonElement>(
        '[data-testid="novel-concept-reject"]',
      );
      approve?.click();
      reject?.click();
    });

    await expect.poll(() => decisionPosts, { timeout: 10_000 }).toBe(1);
    await expect(page.getByTestId('novel-concept-decision-error')).toBeVisible();

    // 清理：恢复正常路由后重新批准，确保后续用例不残留 pending run。
    await page.unroute('**/api/novel-runs/**');
    await expect(page.getByTestId('novel-concept-approve')).toBeEnabled();
    await page.getByTestId('novel-concept-approve').click();
    await waitForCompleted(page);
  });

  test('409 冲突后提示并重新读取 run + artifact，再批准可成功', async () => {
    await startNovelRun(page, '写一个东方玄幻故事。');
    await waitForPendingConcept(page);

    let decisionPosts = 0;
    let artifactGets = 0;
    await page.route('**/api/novel-runs/**', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === 'POST' && url.pathname.endsWith('/decision')) {
        decisionPosts += 1;
        if (decisionPosts === 1) {
          void fulfillJson(route, 409, { error: { code: 'NOVEL_ARTIFACT_DECISION_STALE' } });
          return;
        }
        void route.continue();
        return;
      }
      if (request.method() === 'GET' && url.pathname.endsWith('/artifacts/concept')) {
        artifactGets += 1;
        void route.continue();
        return;
      }
      void route.continue();
    });

    const beforeArtifactGets = artifactGets;
    await page.getByTestId('novel-concept-approve').click();
    await expect(page.getByTestId('novel-concept-decision-error')).toContainText('当前版本');
    await expect.poll(() => artifactGets, { timeout: 10_000 }).toBeGreaterThan(beforeArtifactGets);

    await expect(page.getByTestId('novel-concept-approve')).toBeEnabled();
    await page.getByTestId('novel-concept-approve').click();
    await expect.poll(() => decisionPosts, { timeout: 10_000 }).toBe(2);
    await waitForCompleted(page);
  });

  /* ------------------------------------------------ 信息态 / 局部错误 */

  test('没有候选时显示 404 信息态而不是错误', async () => {
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'running', version: 2 })),
        artifact: () => fulfillJson(route, 404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' } }),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-concept-card')).toBeVisible();
    await expect(page.getByTestId('novel-concept-empty')).toHaveText('还没有故事创意候选');
    await expect(page.getByTestId('novel-concept-error')).toHaveCount(0);
  });

  test('读取失败不清空候选：保留内容并显示局部重试', async () => {
    let failing = false;
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'queued', version: 1 })),
        artifact: () => {
          if (failing) {
            return fulfillJson(route, 500, { error: { code: 'INTERNAL_ERROR' } });
          }
          return fulfillJson(route, 200, conceptArtifact());
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-concept-logline')).not.toBeEmpty();
    const shownLogline = await page.getByTestId('novel-concept-logline').textContent();

    failing = true;
    await expect(page.getByTestId('novel-concept-error')).toBeVisible({ timeout: 15_000 });
    // 已有候选仍然保留。
    await expect(page.getByTestId('novel-concept-detail')).toBeVisible();
    await expect(page.getByTestId('novel-concept-logline')).toHaveText(shownLogline ?? '');

    failing = false;
    await page.getByTestId('novel-concept-retry').click();
    await expect(page.getByTestId('novel-concept-error')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId('novel-concept-logline')).toHaveText(shownLogline ?? '');
  });

  /* ------------------------------------------------ 安全 / 生命周期 */

  test('候选字段按纯文本渲染：script / img onerror 只显示原文', async () => {
    const scriptText = '<script>window.__xss = 1;</script>';
    const imageText = '<img src=x onerror="window.__xss = 2">';
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 3 })),
        artifact: () =>
          fulfillJson(
            route,
            200,
            conceptArtifact({
              content: {
                titleSuggestions: [scriptText, imageText],
                logline: imageText,
                openQuestions: [scriptText],
              },
            }),
          ),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-concept-logline')).toHaveText(imageText);
    await expect(page.getByTestId('novel-concept-titles')).toContainText(scriptText);
    await expect(page.getByTestId('novel-concept-open-questions')).toContainText(scriptText);

    expect(await page.locator('img[src="x"]').count()).toBe(0);
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
  });

  test('页面隐藏时暂停轮询，恢复可见立即刷新 run 与 artifact', async () => {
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
    let artifactGets = 0;
    await hiddenPage.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => {
          runGets += 1;
          return fulfillJson(route, 200, runView({ status: 'queued', version: 1 }));
        },
        artifact: () => {
          artifactGets += 1;
          return fulfillJson(route, 200, conceptArtifact({ status: 'draft' }));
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
      expect(artifactGets).toBe(0);

      await setVisibility('visible');
      await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(() => artifactGets, { timeout: 10_000 }).toBeGreaterThan(0);

      await setVisibility('hidden');
      const runBeforeHidden = runGets;
      const artifactBeforeHidden = artifactGets;
      await sleep(2_200);
      expect(runGets).toBe(runBeforeHidden);
      expect(artifactGets).toBe(artifactBeforeHidden);

      await setVisibility('visible');
      await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThan(runBeforeHidden);
      await expect
        .poll(() => artifactGets, { timeout: 10_000 })
        .toBeGreaterThan(artifactBeforeHidden);
    } finally {
      await hiddenPage.close();
    }
  });

  test('旧 run / artifact 响应晚返回不覆盖新状态', async () => {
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
    let artifactGets = 0;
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
              runView({ status: 'queued', version: 2, currentGoal: '旧目标' }),
            );
          }
          return fulfillJson(
            route,
            200,
            runView({
              status: 'queued',
              version: runGets >= 3 ? 4 : 1,
              currentGoal: runGets >= 3 ? '新目标' : '初始目标',
            }),
          );
        },
        artifact: async () => {
          artifactGets += 1;
          if (artifactGets === 1) {
            // 旧 artifact 响应：晚于新 revision 到达。
            await sleep(1_400);
            return fulfillJson(
              route,
              200,
              conceptArtifact({ status: 'draft', content: { logline: '旧候选' } }),
            );
          }
          return fulfillJson(
            route,
            200,
            conceptArtifact({ status: 'draft', revisionNo: 2, content: { logline: '新候选' } }),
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
      await expect(latePage.getByTestId('novel-concept-logline')).toHaveText('新候选');
      await sleep(1_800);
      await expect(latePage.getByTestId('novel-current-goal')).toHaveText('新目标');
      await expect(latePage.getByTestId('novel-concept-logline')).toHaveText('新候选');
    } finally {
      await latePage.close();
    }
  });

  test('移动端窄屏不产生横向溢出', async () => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 3 })),
        artifact: () =>
          fulfillJson(
            route,
            200,
            conceptArtifact({
              content: {
                logline: 'A'.repeat(300),
                coreConflict: 'B'.repeat(300),
                targetAudience: 'C'.repeat(120),
                tone: 'D'.repeat(120),
                sellingPoints: ['E'.repeat(120), 'F'.repeat(120), 'G'.repeat(120)],
                themes: ['H'.repeat(60)],
                storyPromise: 'I'.repeat(300),
              },
            }),
          ),
      }),
    );

    try {
      await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
      await expect(page.getByTestId('novel-concept-detail')).toBeVisible();
      const overflow = await page.evaluate(() => {
        const documentElement = document.documentElement;
        return documentElement.scrollWidth - documentElement.clientWidth;
      });
      expect(overflow).toBeLessThanOrEqual(1);
    } finally {
      await page.setViewportSize({ width: 1280, height: 800 });
    }
  });
});
