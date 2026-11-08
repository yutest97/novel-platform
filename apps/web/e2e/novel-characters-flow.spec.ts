import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

import { readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-B-B2-C：人物候选 UI 浏览器 E2E。
 *
 * 运行前置（由 `.tmp/run-e2e-b2c.ps1` 编排）：
 * - 真实 PostgreSQL + next（BASE_URL）；
 * - Worker 使用 `NOVEL_COORDINATOR_MODE=mock-characters`；
 * - admin-flow.spec.ts 已创建并改密 `e2e-author`（写入 `.e2e-author.json`）。
 *
 * 前半段走真实 web + Worker 的「Concept → World → Characters」生成 / 批准 / 退回闭环；
 * 后半段用请求拦截验证 404、局部重试、XSS、可见性、迟到响应、移动端布局与门禁，
 * 但不替换整个页面组件。
 */

const FAKE_RUN_ID = '7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a';
const FAKE_CONCEPT_ID = '8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b';
const FAKE_WORLD_ID = '9c9c9c9c-9c9c-4c9c-8c9c-9c9c9c9c9c9c';
const FAKE_CHARACTERS_ID = 'adadadad-adad-4dad-8dad-adadadadadad';

let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.describe('Characters UI @characters', () => {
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
  }

  async function approveWorld(target: Page): Promise<void> {
    await target.getByTestId('novel-world-approve').click();
    await expect(target.getByTestId('novel-notice')).toContainText('已批准世界观');
  }

  async function waitForPendingCharacters(target: Page): Promise<void> {
    await expect(target.getByTestId('novel-characters-status')).toHaveText('待你确认人物候选', {
      timeout: 30_000,
    });
    await expect(target.getByTestId('novel-characters-approve')).toBeVisible();
    await expect(target.getByTestId('novel-characters-reject')).toBeVisible();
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
      currentGoal: '确认人物候选',
      decisionSummary: '',
      question: null,
      options: [],
      stepCount: 3,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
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
      decision: { value: 'approved', decidedAt: '2026-11-08T00:00:00.000Z' },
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
  type CharactersStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';

  function worldArtifact(
    overrides: {
      status?: WorldStatus;
      revisionNo?: number;
      content?: Partial<WorldContent>;
    } = {},
  ): Record<string, unknown> {
    const status = overrides.status ?? 'approved';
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
          ? { value: 'approved', decidedAt: '2026-11-08T00:00:00.000Z' }
          : status === 'rejected'
            ? { value: 'rejected', decidedAt: '2026-11-08T00:00:00.000Z' }
            : null,
    };
  }

  interface CharacterContent {
    characterKey: string;
    name: string;
    role: 'protagonist' | 'antagonist' | 'supporting';
    identity: string;
    appearance: string;
    personality: string[];
    coreGoal: string;
    motivation: string;
    innerConflict: string;
    secret: string | null;
    growthArc: string;
    relationships: { targetKey: string; relation: string; tension: string }[];
  }

  function character(overrides: Partial<CharacterContent> = {}): CharacterContent {
    return {
      characterKey: 'shen-yan',
      name: '沈砚',
      role: 'protagonist',
      identity: '长夜灯塔的年轻守灯人。',
      appearance: '左手有一道旧灯油烫伤。',
      personality: ['克制', '固执'],
      coreGoal: '找回被抹去的旧港航路记录。',
      motivation: '不愿再让一个名字因为沉默而消失。',
      innerConflict: '公开真相会让同伴失去容身之处。',
      secret: '他曾亲手抹去自己的姓氏。',
      growthArc: '从独自守灯，到学会共同承担。',
      relationships: [
        { targetKey: 'gu-heng', relation: '旧友与谈判对手', tension: '同一份航海日志。' },
      ],
      ...overrides,
    };
  }

  function charactersContent(): { characters: CharacterContent[] } {
    return {
      characters: [
        character(),
        character({
          characterKey: 'gu-heng',
          name: '顾衡',
          role: 'antagonist',
          secret: '那枚铜戒属于失踪的领航员。',
          relationships: [
            { targetKey: 'shen-yan', relation: '旧友与谈判对手', tension: '必要时牺牲他。' },
          ],
        }),
        character({
          characterKey: 'lan-xi',
          name: '蓝汐',
          role: 'supporting',
          secret: null,
          relationships: [],
        }),
      ],
    };
  }

  function charactersArtifact(
    overrides: {
      status?: CharactersStatus;
      revisionNo?: number;
      content?: { characters: CharacterContent[] };
      worldRevisionNo?: number;
    } = {},
  ): Record<string, unknown> {
    const status = overrides.status ?? 'pending_approval';
    const revisionNo = overrides.revisionNo ?? 1;
    return {
      artifactId: FAKE_CHARACTERS_ID,
      runId: FAKE_RUN_ID,
      status,
      currentRevision: revisionNo,
      revisionNo,
      schemaVersion: 'characters@1.0.0',
      content: overrides.content ?? charactersContent(),
      sourceAgent: 'novel.characters',
      sourceAgentVersion: '1.0.0',
      worldArtifactId: FAKE_WORLD_ID,
      worldRevisionNo: overrides.worldRevisionNo ?? 1,
      decision:
        status === 'approved'
          ? { value: 'approved', decidedAt: '2026-11-08T00:00:00.000Z' }
          : status === 'rejected'
            ? { value: 'rejected', decidedAt: '2026-11-08T00:00:00.000Z' }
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

  /** 只拦截 run / concept / world / characters / decision，其余请求继续走真实服务。 */
  function novelRoute(
    route: Route,
    handlers: {
      readonly run?: () => Promise<void> | void;
      readonly concept?: () => Promise<void> | void;
      readonly world?: () => Promise<void> | void;
      readonly characters?: () => Promise<void> | void;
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
    if (request.method() === 'GET' && url.pathname.endsWith('/artifacts/characters')) {
      void (handlers.characters?.() ?? route.continue());
      return;
    }
    if (request.method() === 'GET') {
      void (handlers.run?.() ?? route.continue());
      return;
    }
    void route.continue();
  }

  /* ------------------------------------------------ 真实 Worker 闭环 */

  test('新小说 → Concept 批准 → World 批准 → Characters 完整展示 → 批准 → 结束', async () => {
    await startNovelRun(page, '写一个雾潮悬疑故事，主角是被抹去名字的守灯人。');

    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await approveWorld(page);

    await waitForPendingCharacters(page);
    await expect(page.getByTestId('novel-characters-world-provenance')).toHaveText(
      '基于世界观版本 v1',
    );
    await expect(page.getByTestId('novel-characters-version')).toHaveText('版本 v1 · revision 1');
    await expect(page.getByTestId('novel-character-card')).toHaveCount(3);
    await expect(page.getByTestId('novel-character-name').nth(0)).toHaveText('沈砚');
    await expect(page.getByTestId('novel-character-role').nth(0)).toHaveText('主角');
    await expect(page.getByTestId('novel-character-role').nth(1)).toHaveText('反派');
    await expect(page.getByTestId('novel-character-role').nth(2)).toHaveText('配角');
    await expect(page.getByTestId('novel-character-identity').nth(0)).not.toBeEmpty();
    await expect(page.getByTestId('novel-character-appearance').nth(0)).not.toBeEmpty();
    await expect(page.getByTestId('novel-character-personality').nth(0)).not.toBeEmpty();
    await expect(page.getByTestId('novel-character-core-goal').nth(0)).not.toBeEmpty();
    await expect(page.getByTestId('novel-character-motivation').nth(0)).not.toBeEmpty();
    await expect(page.getByTestId('novel-character-inner-conflict').nth(0)).not.toBeEmpty();
    await expect(page.getByTestId('novel-character-growth-arc').nth(0)).not.toBeEmpty();
    // 第三个角色没有秘密：显示固定说明而不是空串。
    await expect(page.getByTestId('novel-character-secret').nth(2)).toHaveText('未填写故事内秘密');
    // targetKey 必须解析成同候选内的人物名。
    await expect(page.getByTestId('novel-character-relationship-target').nth(0)).toHaveText('顾衡');

    await page.getByTestId('novel-characters-approve').click();
    await expect(page.getByTestId('novel-notice')).toContainText('已批准人物候选');
    await expect(page.getByTestId('novel-characters-status')).toHaveText('人物候选已确认');
    await expect(page.getByTestId('novel-characters-approve')).toHaveCount(0);
    await waitForCompleted(page);
  });

  test('Characters 退回 → revision 2 → 再批准 → 结束', async () => {
    await startNovelRun(page, '写一个灯塔守夜人的成长故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await approveWorld(page);
    await waitForPendingCharacters(page);
    await expect(page.getByTestId('novel-characters-version')).toHaveText('版本 v1 · revision 1');

    await page.getByTestId('novel-characters-reject').click();
    await expect(page.getByTestId('novel-notice')).toContainText('等待重新生成');

    // 新 revision 生成并再次进入确认；版本号必须来自服务端。
    await expect(page.getByTestId('novel-characters-version')).toHaveText('版本 v2 · revision 2', {
      timeout: 30_000,
    });
    await waitForPendingCharacters(page);
    await page.getByTestId('novel-characters-approve').click();
    await waitForCompleted(page);
  });

  test('同一候选双击 / 同时点两个按钮只发一个 decision 请求', async () => {
    await startNovelRun(page, '写一个归墟商盟的权谋故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await approveWorld(page);
    await waitForPendingCharacters(page);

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
        '[data-testid="novel-characters-approve"]',
      );
      const reject = document.querySelector<HTMLButtonElement>(
        '[data-testid="novel-characters-reject"]',
      );
      approve?.click();
      reject?.click();
    });

    await expect.poll(() => decisionPosts, { timeout: 10_000 }).toBe(1);
    await expect(page.getByTestId('novel-characters-decision-error')).toBeVisible();

    // 清理：恢复正常路由后重新批准，确保后续用例不残留 pending run。
    await page.unroute('**/api/novel-runs/**');
    await expect(page.getByTestId('novel-characters-approve')).toBeEnabled();
    await page.getByTestId('novel-characters-approve').click();
    await waitForCompleted(page);
  });

  test('409 冲突后提示并重新读取 run + concept + world + characters，再批准可成功', async () => {
    await startNovelRun(page, '写一个盐雾旧城的复仇故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await approveWorld(page);
    await waitForPendingCharacters(page);

    let decisionPosts = 0;
    let runGets = 0;
    let conceptGets = 0;
    let worldGets = 0;
    let charactersGets = 0;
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
        characters: () => {
          charactersGets += 1;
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

    const before = { runGets, conceptGets, worldGets, charactersGets };
    await page.getByTestId('novel-characters-approve').click();
    await expect(page.getByTestId('novel-characters-decision-error')).toContainText('当前版本');
    await expect
      .poll(() => charactersGets, { timeout: 10_000 })
      .toBeGreaterThan(before.charactersGets);
    await expect.poll(() => worldGets, { timeout: 10_000 }).toBeGreaterThan(before.worldGets);
    await expect.poll(() => conceptGets, { timeout: 10_000 }).toBeGreaterThan(before.conceptGets);
    await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThan(before.runGets);

    await expect(page.getByTestId('novel-characters-approve')).toBeEnabled();
    await page.getByTestId('novel-characters-approve').click();
    await expect.poll(() => decisionPosts, { timeout: 10_000 }).toBe(2);
    await waitForCompleted(page);
  });

  /* ------------------------------------------------ 信息态 / 局部错误 */

  test('没有 Characters 候选时显示 404 信息态而不是红色错误', async () => {
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'running', version: 4 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => fulfillJson(route, 404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' } }),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-characters-card')).toBeVisible();
    await expect(page.getByTestId('novel-characters-empty')).toHaveText('还没有人物候选');
    await expect(page.getByTestId('novel-characters-error')).toHaveCount(0);
    await expect(page.getByTestId('novel-characters-approve')).toHaveCount(0);
  });

  test('读取失败不清空人物候选：保留内容并显示局部重试', async () => {
    let failing = false;
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => {
          if (failing) {
            return fulfillJson(route, 500, { error: { code: 'INTERNAL_ERROR' } });
          }
          return fulfillJson(route, 200, charactersArtifact());
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-character-name').nth(0)).toHaveText('沈砚');
    const shownName = await page.getByTestId('novel-character-name').nth(0).textContent();

    failing = true;
    // run 已在 waiting_approval，常规轮询暂停；用可见性事件强制立即重读一次。
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByTestId('novel-characters-error')).toBeVisible({ timeout: 15_000 });
    // 已有候选仍然保留。
    await expect(page.getByTestId('novel-characters-detail')).toBeVisible();
    await expect(page.getByTestId('novel-character-name').nth(0)).toHaveText(shownName ?? '');

    failing = false;
    await page.getByTestId('novel-characters-retry').click();
    await expect(page.getByTestId('novel-characters-error')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId('novel-character-name').nth(0)).toHaveText(shownName ?? '');
  });

  /* ------------------------------------------------ 安全 / 生命周期 */

  test('Characters 字段按纯文本渲染：script / img onerror 只显示原文', async () => {
    const scriptText = '<script>window.__xss = 1;</script>';
    const imageText = '<img src=x onerror="window.__xss = 2">';
    const content = {
      characters: [
        character({ name: scriptText, identity: imageText, personality: [scriptText, '冷静'] }),
        character({ characterKey: 'gu-heng', name: '顾衡', role: 'antagonist', secret: null }),
      ],
    };
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => fulfillJson(route, 200, charactersArtifact({ content })),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-character-name').nth(0)).toHaveText(scriptText);
    await expect(page.getByTestId('novel-character-identity').nth(0)).toHaveText(imageText);
    await expect(page.getByTestId('novel-character-personality').nth(0)).toContainText(scriptText);

    expect(await page.locator('img[src="x"]').count()).toBe(0);
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
  });

  test('页面隐藏时暂停轮询，恢复可见立即刷新 run、concept、world 与 characters', async () => {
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
    let charactersGets = 0;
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
        characters: () => {
          charactersGets += 1;
          return fulfillJson(route, 200, charactersArtifact());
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
      expect(charactersGets).toBe(0);

      await setVisibility('visible');
      await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(() => conceptGets, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(() => worldGets, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(() => charactersGets, { timeout: 10_000 }).toBeGreaterThan(0);

      await setVisibility('hidden');
      const before = { runGets, conceptGets, worldGets, charactersGets };
      await sleep(2_200);
      expect(runGets).toBe(before.runGets);
      expect(conceptGets).toBe(before.conceptGets);
      expect(worldGets).toBe(before.worldGets);
      expect(charactersGets).toBe(before.charactersGets);

      await setVisibility('visible');
      await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThan(before.runGets);
      await expect.poll(() => conceptGets, { timeout: 10_000 }).toBeGreaterThan(before.conceptGets);
      await expect.poll(() => worldGets, { timeout: 10_000 }).toBeGreaterThan(before.worldGets);
      await expect
        .poll(() => charactersGets, { timeout: 10_000 })
        .toBeGreaterThan(before.charactersGets);
    } finally {
      await hiddenPage.close();
    }
  });

  test('旧 run / World / Characters 响应晚返回不覆盖新状态', async () => {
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
    let charactersGets = 0;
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
            return fulfillJson(
              route,
              200,
              worldArtifact({ revisionNo: 1, content: { overview: '旧世界观' } }),
            );
          }
          return fulfillJson(
            route,
            200,
            worldArtifact({ revisionNo: 2, content: { overview: '新世界观' } }),
          );
        },
        characters: async () => {
          charactersGets += 1;
          if (charactersGets === 1) {
            // 旧 Characters 响应：携带旧 World revision，且晚于新候选到达。
            await sleep(3_000);
            return fulfillJson(
              route,
              200,
              charactersArtifact({
                content: {
                  characters: [
                    character({ name: '旧人物' }),
                    character({ characterKey: 'gu-heng', name: '顾衡', role: 'antagonist' }),
                  ],
                },
              }),
            );
          }
          return fulfillJson(
            route,
            200,
            charactersArtifact({
              revisionNo: 2,
              worldRevisionNo: 2,
              content: {
                characters: [
                  character({ name: '新人物' }),
                  character({ characterKey: 'gu-heng', name: '顾衡', role: 'antagonist' }),
                ],
              },
            }),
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
      await expect(latePage.getByTestId('novel-character-name').nth(0)).toHaveText('新人物');

      // 隐藏页面后停止新一轮轮询；若旧 Characters 未被取消 / World 依赖未校验，
      // 迟到的旧响应会在这段时间覆盖新候选。
      await setVisibility('hidden');
      await sleep(3_200);
      await expect(latePage.getByTestId('novel-current-goal')).toHaveText('新目标');
      await expect(latePage.getByTestId('novel-world-overview')).toHaveText('新世界观');
      await expect(latePage.getByTestId('novel-character-name').nth(0)).toHaveText('新人物');
    } finally {
      await latePage.close();
    }
  });

  test('移动端窄屏不产生横向溢出', async () => {
    await page.setViewportSize({ width: 375, height: 800 });
    const longContent = {
      characters: [
        character({
          identity: 'A'.repeat(200),
          appearance: 'B'.repeat(200),
          growthArc: 'C'.repeat(200),
        }),
        character({
          characterKey: 'gu-heng',
          name: '顾衡',
          role: 'antagonist',
          innerConflict: 'D'.repeat(200),
          secret: 'E'.repeat(200),
          relationships: [
            { targetKey: 'lan-xi', relation: 'F'.repeat(80), tension: 'G'.repeat(200) },
          ],
        }),
        character({
          characterKey: 'lan-xi',
          name: '蓝汐',
          role: 'supporting',
          personality: ['H'.repeat(40), 'I'.repeat(40)],
        }),
      ],
    };
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => fulfillJson(route, 200, charactersArtifact({ content: longContent })),
      }),
    );

    try {
      await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
      await expect(page.getByTestId('novel-characters-detail')).toBeVisible();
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

  test('World 未批准时不读取、不展示可决定的 Characters', async () => {
    let charactersGets = 0;
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 2 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact({ status: 'pending_approval' })),
        characters: () => {
          charactersGets += 1;
          return fulfillJson(route, 200, charactersArtifact());
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-characters-waiting')).toContainText('世界观确认后');
    await expect(page.getByTestId('novel-characters-card')).toHaveCount(0);
    await expect(page.getByTestId('novel-characters-approve')).toHaveCount(0);
    await sleep(1_200);
    expect(charactersGets).toBe(0);
  });

  test('Characters 批准 / 退回按钮只在正确 run + artifact 状态出现', async () => {
    let runStatus: RunView['status'] = 'running';
    let charactersStatus: CharactersStatus = 'pending_approval';
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: runStatus, version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => fulfillJson(route, 200, charactersArtifact({ status: charactersStatus })),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-characters-status')).toHaveText('待你确认人物候选');
    await expect(page.getByTestId('novel-characters-approve')).toHaveCount(0);
    await expect(page.getByTestId('novel-characters-reject')).toHaveCount(0);
    await expect(page.getByTestId('novel-characters-awaiting-run')).toBeVisible();

    // run 进入确认阶段后才出现按钮。
    runStatus = 'waiting_approval';
    await expect(page.getByTestId('novel-characters-approve')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('novel-characters-reject')).toBeVisible();

    // 候选不是 pending 时按钮再次消失（run 已到确认点，手动触发一次重读）。
    charactersStatus = 'draft';
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByTestId('novel-characters-approve')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId('novel-characters-reject')).toHaveCount(0);
    await expect(page.getByTestId('novel-characters-status')).toHaveText(
      '人物候选已生成，等待进入确认',
    );
  });

  test('relationship targetKey 未知时回退为「未知角色」纯文本', async () => {
    const content = {
      characters: [
        character({
          relationships: [
            { targetKey: 'gu-heng', relation: '旧友', tension: '同一份日志。' },
            { targetKey: 'ghost-key', relation: '陌生人', tension: '来历不明。' },
          ],
        }),
        character({ characterKey: 'gu-heng', name: '顾衡', role: 'antagonist', secret: null }),
      ],
    };
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => fulfillJson(route, 200, charactersArtifact({ content })),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-character-relationship-target').nth(0)).toHaveText('顾衡');
    await expect(page.getByTestId('novel-character-relationship-target').nth(1)).toHaveText(
      '未知角色',
    );
    // 未知 key 不得以原文形式出现在界面上。
    await expect(page.getByTestId('novel-characters-detail')).not.toContainText('ghost-key');
  });

  test('第 13 个角色 / 非法 DTO 被 parser 拒绝并显示安全错误', async () => {
    let mode: 'too-many' | 'invalid' = 'too-many';
    let charactersGets = 0;
    const thirteen = {
      characters: Array.from({ length: 13 }, (_, index) =>
        character({
          characterKey: `actor-${String(index).padStart(2, '0')}`,
          name: `角色${String(index)}`,
          role: index === 0 ? 'protagonist' : 'supporting',
          secret: null,
          relationships: [],
        }),
      ),
    };
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => {
          charactersGets += 1;
          if (mode === 'too-many') {
            return fulfillJson(route, 200, charactersArtifact({ content: thirteen }));
          }
          return fulfillJson(route, 200, {
            ...charactersArtifact(),
            provider: 'mock',
          });
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-characters-error')).toContainText('服务内部错误');
    await expect(page.getByTestId('novel-character-card')).toHaveCount(0);
    await expect(page.getByTestId('novel-characters-detail')).toHaveCount(0);

    mode = 'invalid';
    const before = charactersGets;
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => charactersGets, { timeout: 15_000 }).toBeGreaterThan(before);
    await expect(page.getByTestId('novel-characters-error')).toContainText('服务内部错误');
    await expect(page.getByTestId('novel-character-card')).toHaveCount(0);
  });
});
