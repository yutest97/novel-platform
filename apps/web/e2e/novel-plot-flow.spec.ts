import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

import { readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-B-B3-C：Plot 候选 UI 浏览器 E2E。
 *
 * 运行前置（由 `.tmp/run-e2e-b3c.ps1` 编排）：
 * - 真实 PostgreSQL + next（BASE_URL）；
 * - Worker 使用 `NOVEL_COORDINATOR_MODE=mock-plot`；
 * - admin-flow.spec.ts 已创建并改密 `e2e-author`（写入 `.e2e-author.json`）。
 *
 * 前半段走真实 web + Worker 的「Concept → World → Characters → Plot」闭环；
 * 后半段请求拦截验证 404、局部重试、XSS、可见性、迟到响应、移动端与门禁。
 */

const FAKE_RUN_ID = '7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a';
const FAKE_CONCEPT_ID = '8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b';
const FAKE_WORLD_ID = '9c9c9c9c-9c9c-4c9c-8c9c-9c9c9c9c9c9c';
const FAKE_CHARACTERS_ID = 'adadadad-adad-4dad-8dad-adadadadadad';
const FAKE_PLOT_ID = 'bebebebe-bebe-4ebe-8ebe-bebebebebebe';

let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.describe('Plot UI @plot', () => {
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
  }

  async function approveCharacters(target: Page): Promise<void> {
    await target.getByTestId('novel-characters-approve').click();
    await expect(target.getByTestId('novel-notice')).toContainText('已批准人物候选');
  }

  async function waitForPendingPlot(target: Page): Promise<void> {
    await expect(target.getByTestId('novel-plot-status')).toHaveText('待你确认 Plot 候选', {
      timeout: 30_000,
    });
    await expect(target.getByTestId('novel-plot-approve')).toBeVisible();
    await expect(target.getByTestId('novel-plot-reject')).toBeVisible();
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
      currentGoal: '确认 Plot 候选',
      decisionSummary: '',
      question: null,
      options: [],
      stepCount: 4,
      createdAt: '2026-11-09T00:00:00.000Z',
      updatedAt: '2026-11-09T00:00:00.000Z',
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
      decision: { value: 'approved', decidedAt: '2026-11-09T00:00:00.000Z' },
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

  type ArtifactStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';

  function worldArtifact(
    overrides: {
      status?: ArtifactStatus;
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
          ? { value: 'approved', decidedAt: '2026-11-09T00:00:00.000Z' }
          : status === 'rejected'
            ? { value: 'rejected', decidedAt: '2026-11-09T00:00:00.000Z' }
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
      status?: ArtifactStatus;
      revisionNo?: number;
      content?: { characters: CharacterContent[] };
      worldRevisionNo?: number;
    } = {},
  ): Record<string, unknown> {
    const status = overrides.status ?? 'approved';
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
          ? { value: 'approved', decidedAt: '2026-11-09T00:00:00.000Z' }
          : status === 'rejected'
            ? { value: 'rejected', decidedAt: '2026-11-09T00:00:00.000Z' }
            : null,
    };
  }

  interface PlotContent {
    premise: string;
    centralConflict: string;
    stakes: string;
    turningPoints: {
      ordinal: number;
      title: string;
      description: string;
      characterKeys: string[];
      intendedChange: string;
    }[];
    climax: string;
    resolution: string;
    subplots: {
      title: string;
      description: string;
      characterKeys: string[];
      payoff: string;
    }[];
    foreshadowing: { label: string; setupHint: string; plannedPayoff: string }[];
    openQuestions: string[];
  }

  function plotContent(overrides: Partial<PlotContent> = {}): PlotContent {
    return {
      premise: '守灯人必须在雾潮回归前，决定记忆与秩序的取舍。',
      centralConflict: '公开旧航路真相，还是继续用沉默维持港口仅存的秩序。',
      stakes: '一旦选错，旧港最后一条安全航路与相关者的名字都会消失。',
      turningPoints: [
        {
          ordinal: 1,
          title: '雾潮提前',
          description: '守灯人发现雾潮比记载提前了整整一个季节。',
          characterKeys: ['shen-yan'],
          intendedChange: '故事从日常守灯转为与时间赛跑。',
        },
        {
          ordinal: 2,
          title: '旧日志现身',
          description: '一份被判定销毁的航海日志重新出现。',
          characterKeys: ['shen-yan', 'gu-heng'],
          intendedChange: '冲突升级为真相与利益的正面碰撞。',
        },
        {
          ordinal: 3,
          title: '灯链断裂',
          description: '维系港口记忆的灯链在关键时刻断裂。',
          characterKeys: ['shen-yan', 'lan-xi'],
          intendedChange: '主角失去中立位置，必须承担取舍。',
        },
      ],
      climax: '雾潮抵达前夜，主角在灯塔顶层同时面对真相与同伴的性命。',
      resolution: '主角公开部分真相并保留一条可控航路。',
      subplots: [
        {
          title: '拾荒者的名字',
          description: '一名没有正式来历的拾荒者试图换回身份记录。',
          characterKeys: ['lan-xi'],
          payoff: '她的选择为主线提供最后一份证据。',
        },
      ],
      foreshadowing: [
        {
          label: '从不取下的旧铜戒',
          setupHint: '商盟少东家右手始终戴着同一枚旧铜戒。',
          plannedPayoff: '铜戒在结局成为指认旧案的关键物证。',
        },
      ],
      openQuestions: ['旧港被放弃的真正原因是否需要留到最后才揭晓？'],
      ...overrides,
    };
  }

  function plotArtifact(
    overrides: {
      status?: ArtifactStatus;
      revisionNo?: number;
      content?: Partial<PlotContent>;
      charactersRevisionNo?: number;
    } = {},
  ): Record<string, unknown> {
    const status = overrides.status ?? 'pending_approval';
    const revisionNo = overrides.revisionNo ?? 1;
    return {
      artifactId: FAKE_PLOT_ID,
      runId: FAKE_RUN_ID,
      status,
      currentRevision: revisionNo,
      revisionNo,
      schemaVersion: 'plot@1.0.0',
      content: plotContent(overrides.content),
      sourceAgent: 'novel.plot',
      sourceAgentVersion: '1.0.0',
      charactersArtifactId: FAKE_CHARACTERS_ID,
      charactersRevisionNo: overrides.charactersRevisionNo ?? 1,
      decision:
        status === 'approved'
          ? { value: 'approved', decidedAt: '2026-11-09T00:00:00.000Z' }
          : status === 'rejected'
            ? { value: 'rejected', decidedAt: '2026-11-09T00:00:00.000Z' }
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

  /** 只拦截 run / concept / world / characters / plot / decision，其余继续走真实服务。 */
  function novelRoute(
    route: Route,
    handlers: {
      readonly run?: () => Promise<void> | void;
      readonly concept?: () => Promise<void> | void;
      readonly world?: () => Promise<void> | void;
      readonly characters?: () => Promise<void> | void;
      readonly plot?: () => Promise<void> | void;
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
    if (request.method() === 'GET' && url.pathname.endsWith('/artifacts/plot')) {
      void (handlers.plot?.() ?? route.continue());
      return;
    }
    if (request.method() === 'GET') {
      void (handlers.run?.() ?? route.continue());
      return;
    }
    void route.continue();
  }

  /** fake 页面通用的审批链：concept / world / characters 全部 approved。 */
  function fakeApprovedChain(
    route: Route,
    plot: () => Promise<void> | void,
    counts?: {
      run?: number;
      concept?: number;
      world?: number;
      characters?: number;
    },
    runStatus: RunView['status'] = 'waiting_approval',
  ): void {
    novelRoute(route, {
      run: () => {
        if (counts !== undefined) {
          counts.run = (counts.run ?? 0) + 1;
        }
        return fulfillJson(route, 200, runView({ status: runStatus, version: 3 }));
      },
      concept: () => {
        if (counts !== undefined) {
          counts.concept = (counts.concept ?? 0) + 1;
        }
        return fulfillJson(route, 200, conceptArtifact());
      },
      world: () => {
        if (counts !== undefined) {
          counts.world = (counts.world ?? 0) + 1;
        }
        return fulfillJson(route, 200, worldArtifact());
      },
      characters: () => {
        if (counts !== undefined) {
          counts.characters = (counts.characters ?? 0) + 1;
        }
        return fulfillJson(route, 200, charactersArtifact());
      },
      plot,
    });
  }

  /* ------------------------------------------------ 真实 Worker 闭环 */

  test('Concept → World → Characters → Plot 完整展示 → 批准 → 结束', async () => {
    await startNovelRun(page, '写一个雾潮悬疑故事，主角是被抹去名字的守灯人。');

    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await approveWorld(page);
    await waitForPendingCharacters(page);
    await approveCharacters(page);

    await waitForPendingPlot(page);
    await expect(page.getByTestId('novel-plot-characters-provenance')).toHaveText(
      '基于人物候选版本 v1',
    );
    await expect(page.getByTestId('novel-plot-version')).toHaveText('版本 v1 · revision 1');
    await expect(page.getByTestId('novel-plot-premise')).not.toBeEmpty();
    await expect(page.getByTestId('novel-plot-central-conflict')).not.toBeEmpty();
    await expect(page.getByTestId('novel-plot-stakes')).not.toBeEmpty();
    await expect(page.getByTestId('novel-plot-turning-point')).toHaveCount(3);
    await expect(page.getByTestId('novel-plot-turning-ordinal').nth(0)).toContainText(
      '第 1 个转折',
    );
    await expect(page.getByTestId('novel-plot-turning-title').nth(0)).toHaveText('雾潮提前');
    await expect(page.getByTestId('novel-plot-turning-title').nth(1)).toHaveText('旧日志现身');
    await expect(page.getByTestId('novel-plot-turning-title').nth(2)).toHaveText('灯链断裂');
    await expect(page.getByTestId('novel-plot-turning-description').nth(0)).not.toBeEmpty();
    await expect(page.getByTestId('novel-plot-turning-change').nth(0)).not.toBeEmpty();
    await expect(page.getByTestId('novel-plot-turning-characters').nth(1)).toContainText('沈砚');
    await expect(page.getByTestId('novel-plot-turning-characters').nth(1)).toContainText('顾衡');
    await expect(page.getByTestId('novel-plot-climax')).not.toBeEmpty();
    await expect(page.getByTestId('novel-plot-resolution')).not.toBeEmpty();
    await expect(page.getByTestId('novel-plot-subplot')).toHaveCount(1);
    await expect(page.getByTestId('novel-plot-subplot-title')).toHaveText('拾荒者的名字');
    await expect(page.getByTestId('novel-plot-subplot-payoff')).not.toBeEmpty();
    await expect(page.getByTestId('novel-plot-subplot-characters')).toContainText('蓝汐');
    await expect(page.getByTestId('novel-plot-foreshadowing-item')).toHaveCount(1);
    await expect(page.getByTestId('novel-plot-foreshadowing-label')).toHaveText('从不取下的旧铜戒');
    await expect(page.getByTestId('novel-plot-foreshadowing-setup')).not.toBeEmpty();
    await expect(page.getByTestId('novel-plot-foreshadowing-payoff')).not.toBeEmpty();
    await expect(page.getByTestId('novel-plot-open-question')).toHaveCount(1);

    await page.getByTestId('novel-plot-approve').click();
    await expect(page.getByTestId('novel-notice')).toContainText('已批准 Plot 候选');
    await expect(page.getByTestId('novel-plot-status')).toHaveText('Plot 候选已确认');
    await expect(page.getByTestId('novel-plot-approve')).toHaveCount(0);
    await waitForCompleted(page);
  });

  test('Plot 退回 → revision 2 → 再批准 → 结束', async () => {
    await startNovelRun(page, '写一个灯塔守夜人与旧航路的故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await approveWorld(page);
    await waitForPendingCharacters(page);
    await approveCharacters(page);
    await waitForPendingPlot(page);
    await expect(page.getByTestId('novel-plot-version')).toHaveText('版本 v1 · revision 1');

    await page.getByTestId('novel-plot-reject').click();
    await expect(page.getByTestId('novel-notice')).toContainText('等待重新生成');

    // 新 revision 生成并再次进入确认；版本号必须来自服务端。
    await expect(page.getByTestId('novel-plot-version')).toHaveText('版本 v2 · revision 2', {
      timeout: 30_000,
    });
    await waitForPendingPlot(page);
    await page.getByTestId('novel-plot-approve').click();
    await waitForCompleted(page);
  });

  test('同一 Plot 候选双击 / 同时点两个按钮只发一个 decision 请求', async () => {
    await startNovelRun(page, '写一个归墟商盟的权谋故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await approveWorld(page);
    await waitForPendingCharacters(page);
    await approveCharacters(page);
    await waitForPendingPlot(page);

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
        '[data-testid="novel-plot-approve"]',
      );
      const reject = document.querySelector<HTMLButtonElement>('[data-testid="novel-plot-reject"]');
      approve?.click();
      reject?.click();
    });

    await expect.poll(() => decisionPosts, { timeout: 10_000 }).toBe(1);
    await expect(page.getByTestId('novel-plot-decision-error')).toBeVisible();

    // 清理：恢复正常路由后重新批准，确保后续用例不残留 pending run。
    await page.unroute('**/api/novel-runs/**');
    await expect(page.getByTestId('novel-plot-approve')).toBeEnabled();
    await page.getByTestId('novel-plot-approve').click();
    await waitForCompleted(page);
  });

  test('409 / stale 后重读五路，再批准成功', async () => {
    await startNovelRun(page, '写一个盐雾旧城的复仇故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await approveWorld(page);
    await waitForPendingCharacters(page);
    await approveCharacters(page);
    await waitForPendingPlot(page);

    let decisionPosts = 0;
    let runGets = 0;
    let conceptGets = 0;
    let worldGets = 0;
    let charactersGets = 0;
    let plotGets = 0;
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
        plot: () => {
          plotGets += 1;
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

    const before = { runGets, conceptGets, worldGets, charactersGets, plotGets };
    await page.getByTestId('novel-plot-approve').click();
    await expect(page.getByTestId('novel-plot-decision-error')).toContainText('当前版本');
    await expect.poll(() => plotGets, { timeout: 10_000 }).toBeGreaterThan(before.plotGets);
    await expect
      .poll(() => charactersGets, { timeout: 10_000 })
      .toBeGreaterThan(before.charactersGets);
    await expect.poll(() => worldGets, { timeout: 10_000 }).toBeGreaterThan(before.worldGets);
    await expect.poll(() => conceptGets, { timeout: 10_000 }).toBeGreaterThan(before.conceptGets);
    await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThan(before.runGets);

    await expect(page.getByTestId('novel-plot-approve')).toBeEnabled();
    await page.getByTestId('novel-plot-approve').click();
    await expect.poll(() => decisionPosts, { timeout: 10_000 }).toBe(2);
    await waitForCompleted(page);
  });

  /* ------------------------------------------------ 信息态 / 局部错误 */

  test('没有 Plot 候选时显示 404 信息态而不是红色错误', async () => {
    await page.route('**/api/novel-runs/**', (route) =>
      fakeApprovedChain(
        route,
        () => fulfillJson(route, 404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' } }),
        undefined,
        'running',
      ),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-plot-card')).toBeVisible();
    await expect(page.getByTestId('novel-plot-empty')).toHaveText('还没有 Plot 候选');
    await expect(page.getByTestId('novel-plot-error')).toHaveCount(0);
    await expect(page.getByTestId('novel-plot-approve')).toHaveCount(0);
  });

  test('读取失败不清空 Plot 候选：保留内容并显示局部重试', async () => {
    let failing = false;
    await page.route('**/api/novel-runs/**', (route) =>
      fakeApprovedChain(route, () => {
        if (failing) {
          return fulfillJson(route, 500, { error: { code: 'INTERNAL_ERROR' } });
        }
        return fulfillJson(route, 200, plotArtifact());
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-plot-premise')).not.toBeEmpty();
    const shownPremise = await page.getByTestId('novel-plot-premise').textContent();

    failing = true;
    // run 已在 waiting_approval，常规轮询暂停；用可见性事件强制立即重读一次。
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByTestId('novel-plot-error')).toBeVisible({ timeout: 15_000 });
    // 已有候选仍然保留。
    await expect(page.getByTestId('novel-plot-detail')).toBeVisible();
    await expect(page.getByTestId('novel-plot-premise')).toHaveText(shownPremise ?? '');

    failing = false;
    await page.getByTestId('novel-plot-retry').click();
    await expect(page.getByTestId('novel-plot-error')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId('novel-plot-premise')).toHaveText(shownPremise ?? '');
  });

  /* ------------------------------------------------ 安全 / 生命周期 */

  test('Plot 字段按纯文本渲染：script / img onerror 只显示原文', async () => {
    const scriptText = '<script>window.__xss = 1;</script>';
    const imageText = '<img src=x onerror="window.__xss = 2">';
    await page.route('**/api/novel-runs/**', (route) =>
      fakeApprovedChain(route, () =>
        fulfillJson(
          route,
          200,
          plotArtifact({
            content: {
              premise: scriptText,
              centralConflict: imageText,
              turningPoints: [
                {
                  ordinal: 1,
                  title: imageText,
                  description: scriptText,
                  characterKeys: ['shen-yan'],
                  intendedChange: scriptText,
                },
                {
                  ordinal: 2,
                  title: '第二转折',
                  description: '描述二',
                  characterKeys: ['gu-heng'],
                  intendedChange: '改变二',
                },
                {
                  ordinal: 3,
                  title: '第三转折',
                  description: '描述三',
                  characterKeys: ['lan-xi'],
                  intendedChange: '改变三',
                },
              ],
              subplots: [
                {
                  title: scriptText,
                  description: imageText,
                  characterKeys: ['lan-xi'],
                  payoff: scriptText,
                },
              ],
              foreshadowing: [
                { label: imageText, setupHint: scriptText, plannedPayoff: imageText },
              ],
            },
          }),
        ),
      ),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-plot-premise')).toHaveText(scriptText);
    await expect(page.getByTestId('novel-plot-central-conflict')).toHaveText(imageText);
    await expect(page.getByTestId('novel-plot-turning-title').nth(0)).toHaveText(imageText);
    await expect(page.getByTestId('novel-plot-turning-description').nth(0)).toHaveText(scriptText);
    await expect(page.getByTestId('novel-plot-subplot-title')).toHaveText(scriptText);
    await expect(page.getByTestId('novel-plot-foreshadowing-label')).toHaveText(imageText);

    expect(await page.locator('img[src="x"]').count()).toBe(0);
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
  });

  test('页面隐藏时暂停五路，恢复可见立即刷新 run / concept / world / characters / plot', async () => {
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

    const counts = { run: 0, concept: 0, world: 0, characters: 0, plot: 0 };
    await hiddenPage.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => {
          counts.run += 1;
          return fulfillJson(route, 200, runView({ status: 'running', version: 3 }));
        },
        concept: () => {
          counts.concept += 1;
          return fulfillJson(route, 200, conceptArtifact());
        },
        world: () => {
          counts.world += 1;
          return fulfillJson(route, 200, worldArtifact());
        },
        characters: () => {
          counts.characters += 1;
          return fulfillJson(route, 200, charactersArtifact());
        },
        plot: () => {
          counts.plot += 1;
          return fulfillJson(route, 200, plotArtifact());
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
      expect(counts.run).toBe(0);
      expect(counts.concept).toBe(0);
      expect(counts.world).toBe(0);
      expect(counts.characters).toBe(0);
      expect(counts.plot).toBe(0);

      await setVisibility('visible');
      await expect.poll(() => counts.run, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(() => counts.concept, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(() => counts.world, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(() => counts.characters, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(() => counts.plot, { timeout: 10_000 }).toBeGreaterThan(0);

      await setVisibility('hidden');
      const before = { ...counts };
      await sleep(2_200);
      expect(counts.run).toBe(before.run);
      expect(counts.concept).toBe(before.concept);
      expect(counts.world).toBe(before.world);
      expect(counts.characters).toBe(before.characters);
      expect(counts.plot).toBe(before.plot);

      await setVisibility('visible');
      await expect.poll(() => counts.run, { timeout: 10_000 }).toBeGreaterThan(before.run);
      await expect.poll(() => counts.concept, { timeout: 10_000 }).toBeGreaterThan(before.concept);
      await expect.poll(() => counts.world, { timeout: 10_000 }).toBeGreaterThan(before.world);
      await expect
        .poll(() => counts.characters, { timeout: 10_000 })
        .toBeGreaterThan(before.characters);
      await expect.poll(() => counts.plot, { timeout: 10_000 }).toBeGreaterThan(before.plot);
    } finally {
      await hiddenPage.close();
    }
  });

  test('迟到旧 Plot / run 响应晚返回不覆盖新状态', async () => {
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
    let plotGets = 0;
    await latePage.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: async () => {
          runGets += 1;
          // 第一次停在确认阶段：页面不自动轮询，便于让首次 Plot 请求保持在途。
          if (runGets === 1) {
            return fulfillJson(
              route,
              200,
              runView({ status: 'waiting_approval', version: 1, currentGoal: '初始目标' }),
            );
          }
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
            runView({ status: 'running', version: 4, currentGoal: '新目标' }),
          );
        },
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => fulfillJson(route, 200, charactersArtifact()),
        plot: async () => {
          plotGets += 1;
          if (plotGets === 1) {
            // 旧 Plot 响应：携带旧内容，晚于新候选到达。
            await sleep(3_000);
            return fulfillJson(route, 200, plotArtifact({ content: { premise: '旧版剧情前提' } }));
          }
          return fulfillJson(
            route,
            200,
            plotArtifact({ revisionNo: 2, content: { premise: '新版剧情前提' } }),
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
      // 首次 Plot 请求仍在途（延迟 3s）。恢复可见触发新一轮：应 abort 旧 Plot，
      // 用新响应渲染；旧响应晚到后必须被序号校验丢弃。
      await expect.poll(() => plotGets, { timeout: 10_000 }).toBe(1);
      await setVisibility('hidden');
      await setVisibility('visible');
      await expect.poll(() => plotGets, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
      await expect(latePage.getByTestId('novel-plot-premise')).toHaveText('新版剧情前提');
      // 第 2 次 run 请求是延迟 1.4s 的旧响应；再触发一次，让新 run 响应先到。
      await expect.poll(() => runGets, { timeout: 10_000 }).toBe(2);
      await setVisibility('hidden');
      await setVisibility('visible');
      await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
      await expect(latePage.getByTestId('novel-current-goal')).toHaveText('新目标');

      // 隐藏页面后停止新一轮轮询；若旧响应未被取消 / 序号未生效，会在这段时间覆盖新状态。
      await setVisibility('hidden');
      await sleep(3_400);
      await expect(latePage.getByTestId('novel-current-goal')).toHaveText('新目标');
      await expect(latePage.getByTestId('novel-plot-premise')).toHaveText('新版剧情前提');
    } finally {
      await latePage.close();
    }
  });

  test('移动端窄屏不产生横向溢出', async () => {
    await page.setViewportSize({ width: 375, height: 800 });
    const longContent: Partial<PlotContent> = {
      premise: 'A'.repeat(300),
      centralConflict: 'B'.repeat(300),
      stakes: 'C'.repeat(300),
      turningPoints: [
        {
          ordinal: 1,
          title: 'D'.repeat(80),
          description: 'E'.repeat(400),
          characterKeys: ['shen-yan'],
          intendedChange: 'F'.repeat(300),
        },
        {
          ordinal: 2,
          title: 'G'.repeat(80),
          description: 'H'.repeat(400),
          characterKeys: ['gu-heng'],
          intendedChange: 'I'.repeat(300),
        },
        {
          ordinal: 3,
          title: 'J'.repeat(80),
          description: 'K'.repeat(400),
          characterKeys: ['lan-xi'],
          intendedChange: 'L'.repeat(300),
        },
      ],
      subplots: [
        {
          title: 'M'.repeat(80),
          description: 'N'.repeat(300),
          characterKeys: ['lan-xi'],
          payoff: 'O'.repeat(300),
        },
      ],
      foreshadowing: [
        { label: 'P'.repeat(60), setupHint: 'Q'.repeat(300), plannedPayoff: 'R'.repeat(300) },
      ],
      openQuestions: ['S'.repeat(300)],
    };
    await page.route('**/api/novel-runs/**', (route) =>
      fakeApprovedChain(route, () =>
        fulfillJson(route, 200, plotArtifact({ content: longContent })),
      ),
    );

    try {
      await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
      await expect(page.getByTestId('novel-plot-detail')).toBeVisible();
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

  test('Characters 未批准时不请求、不展示 Plot', async () => {
    let plotGets = 0;
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_approval', version: 2 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () =>
          fulfillJson(route, 200, charactersArtifact({ status: 'pending_approval' })),
        plot: () => {
          plotGets += 1;
          return fulfillJson(route, 200, plotArtifact());
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-plot-waiting')).toContainText('人物候选确认后');
    await expect(page.getByTestId('novel-plot-card')).toHaveCount(0);
    await expect(page.getByTestId('novel-plot-approve')).toHaveCount(0);
    await sleep(1_200);
    expect(plotGets).toBe(0);
  });

  test('Plot 批准 / 退回按钮只在正确 run + artifact 状态出现', async () => {
    let runStatus: RunView['status'] = 'running';
    let plotStatus: ArtifactStatus = 'pending_approval';
    await page.route('**/api/novel-runs/**', (route) =>
      novelRoute(route, {
        run: () => fulfillJson(route, 200, runView({ status: runStatus, version: 3 })),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => fulfillJson(route, 200, charactersArtifact()),
        plot: () => fulfillJson(route, 200, plotArtifact({ status: plotStatus })),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-plot-status')).toHaveText('待你确认 Plot 候选');
    await expect(page.getByTestId('novel-plot-approve')).toHaveCount(0);
    await expect(page.getByTestId('novel-plot-reject')).toHaveCount(0);
    await expect(page.getByTestId('novel-plot-awaiting-run')).toBeVisible();

    // run 进入确认阶段后才出现按钮。
    runStatus = 'waiting_approval';
    await expect(page.getByTestId('novel-plot-approve')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('novel-plot-reject')).toBeVisible();

    // 候选不是 pending 时按钮再次消失（run 已到确认点，手动触发一次重读）。
    plotStatus = 'draft';
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByTestId('novel-plot-approve')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId('novel-plot-reject')).toHaveCount(0);
    await expect(page.getByTestId('novel-plot-status')).toHaveText('Plot 候选已生成，等待进入确认');
  });

  test('characterKey 正确解析人物名且界面不回显原始 key', async () => {
    await page.route('**/api/novel-runs/**', (route) =>
      fakeApprovedChain(route, () => fulfillJson(route, 200, plotArtifact())),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-plot-turning-characters').nth(0)).toHaveText('沈砚');
    await expect(page.getByTestId('novel-plot-turning-characters').nth(1)).toHaveText('沈砚、顾衡');
    await expect(page.getByTestId('novel-plot-turning-characters').nth(2)).toHaveText('沈砚、蓝汐');
    await expect(page.getByTestId('novel-plot-subplot-characters')).toHaveText('蓝汐');
    // 未知 key 的「未知角色」回退由 novel-plot-view 单测覆盖；这里确认原始 key 不回显。
    await expect(page.getByTestId('novel-plot-detail')).not.toContainText('shen-yan');
    await expect(page.getByTestId('novel-plot-detail')).not.toContainText('gu-heng');
    await expect(page.getByTestId('novel-plot-detail')).not.toContainText('lan-xi');
  });

  test('ordinal 非连续、第 11 转折或悬空 characterKey 被 parser 拒绝', async () => {
    let mode: 'ordinal' | 'too-many' | 'dangling' = 'ordinal';
    let plotGets = 0;
    await page.route('**/api/novel-runs/**', (route) =>
      fakeApprovedChain(route, () => {
        plotGets += 1;
        if (mode === 'ordinal') {
          return fulfillJson(
            route,
            200,
            plotArtifact({
              content: {
                turningPoints: [
                  {
                    ordinal: 2,
                    title: '第一转折',
                    description: '描述一',
                    characterKeys: ['shen-yan'],
                    intendedChange: '改变一',
                  },
                  {
                    ordinal: 3,
                    title: '第二转折',
                    description: '描述二',
                    characterKeys: ['gu-heng'],
                    intendedChange: '改变二',
                  },
                  {
                    ordinal: 4,
                    title: '第三转折',
                    description: '描述三',
                    characterKeys: ['lan-xi'],
                    intendedChange: '改变三',
                  },
                ],
              },
            }),
          );
        }
        if (mode === 'too-many') {
          return fulfillJson(
            route,
            200,
            plotArtifact({
              content: {
                turningPoints: Array.from({ length: 11 }, (_, index) => ({
                  ordinal: index + 1,
                  title: `转折 ${String(index + 1)}`,
                  description: '描述',
                  characterKeys: ['shen-yan'],
                  intendedChange: '改变',
                })),
              },
            }),
          );
        }
        return fulfillJson(
          route,
          200,
          plotArtifact({
            content: {
              turningPoints: [
                {
                  ordinal: 1,
                  title: '第一转折',
                  description: '描述一',
                  characterKeys: ['ghost-key'],
                  intendedChange: '改变一',
                },
                {
                  ordinal: 2,
                  title: '第二转折',
                  description: '描述二',
                  characterKeys: ['gu-heng'],
                  intendedChange: '改变二',
                },
                {
                  ordinal: 3,
                  title: '第三转折',
                  description: '描述三',
                  characterKeys: ['lan-xi'],
                  intendedChange: '改变三',
                },
              ],
            },
          }),
        );
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-plot-error')).toContainText('服务内部错误');
    await expect(page.getByTestId('novel-plot-detail')).toHaveCount(0);

    mode = 'too-many';
    const beforeTooMany = plotGets;
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => plotGets, { timeout: 15_000 }).toBeGreaterThan(beforeTooMany);
    await expect(page.getByTestId('novel-plot-error')).toContainText('服务内部错误');
    await expect(page.getByTestId('novel-plot-detail')).toHaveCount(0);

    mode = 'dangling';
    const beforeDangling = plotGets;
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => plotGets, { timeout: 15_000 }).toBeGreaterThan(beforeDangling);
    await expect(page.getByTestId('novel-plot-error')).toContainText('服务内部错误');
    await expect(page.getByTestId('novel-plot-detail')).toHaveCount(0);
    await expect(page.getByTestId('novel-plot-card')).not.toContainText('ghost-key');
  });
});
