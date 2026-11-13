import { randomUUID } from 'node:crypto';

import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import {
  BINDING_REQUEST_TEXT,
  openE2EDatabase,
  seedBoundPlanningRun,
  seedCompletedPlanningRun,
  seedUnfinishedPlanningRun,
  type BoundPlanningRunFixture,
  type PlanningRunFixture,
} from './novel-binding-fixture.js';
import { ORIGIN, readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-B-D-D-D-D Work 绑定初始化 E2E（`@binding`）。
 *
 * 覆盖：completed + 未绑定选择器、真实初始化成功摘要（artifact 短 id /
 * revision / 时间 / Story Bible 入口）、双击只发一次 POST、预绑定直接显示摘要、
 * 未完成只显示等待且 0 请求、Work 列表空 / 读取失败与重试、binding 读取 500
 * 与重试恢复、初始化 409 固定文案、390×844 不撑破、页面 / URL / storage 无敏感字段。
 *
 * 种子：Work 由作者经正式 `POST /api/works` 创建；七类 approved 链、completed run
 * 与可选的绑定 + Story Bible v1 由 `novel-binding-fixture.ts` 调用正式服务写入。
 * 本 spec 不新增生产测试后门，也不写 Entity / WorkSetting / 正文。
 */

const TITLE_PREFIX = `绑定E2E-${randomUUID().slice(0, 8)}`;

const WAITING_TEXT = '完整规划批准完成后才能绑定作品并初始化故事圣经。';
const READ_ERROR_TEXT = '绑定状态读取失败，请重新读取。';
const WORKS_ERROR_TEXT = '作品列表读取失败，请重新读取。';
const WORKS_EMPTY_TEXT = '还没有作品，请先创建作品后再回来绑定。';
const CONFLICT_TEXT = '绑定发生并发冲突，请刷新后重试';

/** 记录请求用：匹配 pathname（带首尾锚点）。 */
const BINDING_PATHNAME = /^\/api\/novel-runs\/[^/]+\/binding$/;
const BIND_WORK_PATHNAME = /^\/api\/novel-runs\/[^/]+\/bind-work$/;

/** Playwright route 用：对整个 URL 匹配，不能带起始锚点。 */
const BINDING_ROUTE = /\/api\/novel-runs\/[^/]+\/binding$/;
const BIND_WORK_ROUTE = /\/api\/novel-runs\/[^/]+\/bind-work$/;

let authorId = '';
let workTitle1 = '';
let workTitle2 = '';
let workTitle3 = '';
let workTitle6 = '';
let workId1 = '';
let workId2 = '';
let workId3 = '';
let workId6 = '';
let run1: PlanningRunFixture;
let run2: PlanningRunFixture;
let run3: BoundPlanningRunFixture;
let unfinishedRunId = '';
let run5: PlanningRunFixture;
let run6: PlanningRunFixture;
let authorContext: BrowserContext;
let page: Page;

/** 记录本页发出的绑定相关请求，用于“0 次 / 只发一次”断言。 */
const bindingRequests: string[] = [];
const worksRequests: string[] = [];
const bindWorkPosts: string[] = [];
const bindingStatuses: number[] = [];

async function login(target: Page, email: string, password: string): Promise<void> {
  await target.goto('/login');
  await target.getByLabel('邮箱').fill(email);
  await target.getByLabel('密码').fill(password);
  await target.getByRole('button', { name: '登录' }).click();
  await expect(target).not.toHaveURL(/\/login(\?|$)/);
}

/** Work 通过作者会话的正式 API 创建。 */
async function createWork(title: string): Promise<string> {
  const response = await page.request.post('/api/works', {
    headers: { origin: ORIGIN },
    data: {
      title,
      summary: 'Work 绑定初始化 E2E 专用作品。',
      targetChapters: 20,
      targetWordsPerChapter: 4000,
      genreRulePackage: 'xuanhuan',
    },
  });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { work: { id: string } };
  return body.work.id;
}

/** 打开 run 页并等待绑定卡片出现。 */
async function openRun(runId: string): Promise<void> {
  await page.goto(`/novel-runs/${runId}`);
  await expect(page.getByTestId('novel-binding-card')).toBeVisible();
}

/** 断言绑定摘要的四个字段与 Story Bible 入口。 */
async function expectBindingSummary(
  fixture: PlanningRunFixture,
  workId: string,
  workTitle: string,
): Promise<void> {
  await expect(page.getByTestId('novel-binding-summary')).toBeVisible();
  await expect(page.getByTestId('novel-binding-work')).toHaveText(`作品：${workTitle}`);
  await expect(page.getByTestId('novel-binding-artifact')).toHaveText(
    `章节结构候选：${fixture.chapterOutlineArtifactId.slice(0, 8)}…`,
  );
  await expect(page.getByTestId('novel-binding-revision')).toHaveText(
    `章节结构候选版本：v${fixture.chapterOutlineRevisionNo}`,
  );
  await expect(page.getByTestId('novel-binding-bound-at')).toContainText('绑定时间：');
  await expect(page.getByTestId('novel-binding-story-bible')).toHaveAttribute(
    'href',
    `/works/${workId}/story-bible`,
  );
}

test.describe.configure({ mode: 'serial' });

test.describe('@binding Work 绑定与故事圣经初始化', () => {
  test.beforeAll(async ({ browser }) => {
    // 复用 admin / works 流程已创建并改密的共享作者，避免触碰管理员名额上限
    const credentials = readAuthorCredentials();

    authorContext = await browser.newContext({ ignoreHTTPSErrors: true });
    page = await authorContext.newPage();
    await login(page, credentials.email, credentials.password);
    await expect(page).toHaveURL(/\/workspace/);

    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (BINDING_PATHNAME.test(path)) {
        bindingRequests.push(path);
      }
      if (path === '/api/works') {
        worksRequests.push(path);
      }
      if (request.method() === 'POST' && BIND_WORK_PATHNAME.test(path)) {
        bindWorkPosts.push(path);
      }
    });
    page.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (BINDING_PATHNAME.test(path)) {
        bindingStatuses.push(response.status());
      }
    });

    workTitle1 = `${TITLE_PREFIX}-A`;
    workTitle2 = `${TITLE_PREFIX}-B`;
    workTitle3 = `${TITLE_PREFIX}-C`;
    workTitle6 = `${TITLE_PREFIX}-D`;
    workId1 = await createWork(workTitle1);
    workId2 = await createWork(workTitle2);
    workId3 = await createWork(workTitle3);
    workId6 = await createWork(workTitle6);

    const db = await openE2EDatabase();
    try {
      const user = await db.user.findUniqueOrThrow({
        where: { email: credentials.email },
        select: { id: true },
      });
      authorId = user.id;
      run1 = await seedCompletedPlanningRun(db, { authorId });
      run2 = await seedCompletedPlanningRun(db, { authorId });
      run3 = await seedBoundPlanningRun(db, { authorId, workId: workId3 });
      unfinishedRunId = await seedUnfinishedPlanningRun(db, { authorId });
      run5 = await seedCompletedPlanningRun(db, { authorId });
      run6 = await seedCompletedPlanningRun(db, { authorId });
    } finally {
      await db.$disconnect();
    }
  });

  test.afterAll(async () => {
    await authorContext?.close();
  });

  test('1. completed 且未绑定：显示作品选择器，不显示红色 404', async () => {
    const statusesBefore = bindingStatuses.length;
    await openRun(run1.runId);

    await expect(page.getByTestId('novel-binding-unbound')).toBeVisible();
    await expect(page.getByTestId('novel-binding-work-select')).toBeVisible();
    await expect(page.getByTestId('novel-binding-error')).toHaveCount(0);
    await expect(page.getByTestId('novel-binding-waiting')).toHaveCount(0);
    await expect(
      page.getByTestId('novel-binding-work-select').locator(`option[value="${workId1}"]`),
    ).toHaveCount(1);

    const observed = bindingStatuses.slice(statusesBefore);
    expect(observed.length).toBeGreaterThan(0);
    expect(observed.every((status) => status === 404)).toBe(true);
  });

  test('2. 选择 Work 初始化成功：摘要、artifact 短 id、revision、时间与入口', async () => {
    const postsBefore = bindWorkPosts.length;
    await openRun(run1.runId);
    await expect(page.getByTestId('novel-binding-work-select')).toBeVisible();

    await page.getByTestId('novel-binding-work-select').selectOption(workId1);
    await page.getByTestId('novel-binding-initialize').click();

    await expectBindingSummary(run1, workId1, workTitle1);
    await expect(page.getByTestId('novel-binding-work-select')).toHaveCount(0);
    expect(bindWorkPosts.length - postsBefore).toBe(1);

    // 入口真实可打开，故事圣经 v1 已投影。
    await page.getByTestId('novel-binding-story-bible').click();
    await expect(page).toHaveURL(new RegExp(`/works/${workId1}/story-bible$`));
    await expect(page.getByTestId('story-bible-current-version')).toHaveText('v1');
  });

  test('3. 同一 tick 双击初始化：真实 POST 只发生 1 次', async () => {
    const postsBefore = bindWorkPosts.length;
    await openRun(run2.runId);
    await expect(page.getByTestId('novel-binding-work-select')).toBeVisible();
    await page.getByTestId('novel-binding-work-select').selectOption(workId2);

    // 两个 click 在同一任务内派发：React 尚未重渲染，只有 in-flight ref 能挡住第二次。
    await page.evaluate(() => {
      const element = document.querySelector('[data-testid="novel-binding-initialize"]');
      if (!(element instanceof HTMLElement)) {
        throw new Error('初始化按钮不存在');
      }
      element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    await expectBindingSummary(run2, workId2, workTitle2);
    expect(bindWorkPosts.length - postsBefore).toBe(1);
  });

  test('4. 预绑定 run：刷新后直接显示摘要与入口，不显示选择器', async () => {
    await openRun(run3.runId);

    await expectBindingSummary(run3, workId3, workTitle3);
    await expect(page.getByTestId('novel-binding-work-select')).toHaveCount(0);
    await expect(page.getByTestId('novel-binding-unbound')).toHaveCount(0);
    await expect(page.getByTestId('novel-binding-error')).toHaveCount(0);
  });

  test('5. run 未完成：只显示等待文案，binding / Work 请求 0 次', async () => {
    const bindingBefore = bindingRequests.length;
    const worksBefore = worksRequests.length;

    await openRun(unfinishedRunId);
    await expect(page.getByTestId('novel-binding-waiting')).toHaveText(WAITING_TEXT);
    // 覆盖两个轮询周期，确认后续渲染也不会触发绑定请求。
    await page.waitForTimeout(2500);

    await expect(page.getByTestId('novel-binding-work-select')).toHaveCount(0);
    expect(bindingRequests.length - bindingBefore).toBe(0);
    expect(worksRequests.length - worksBefore).toBe(0);
  });

  test('6. Work 列表为空显示创建提示；读取失败显示局部错误并可重试', async () => {
    await page.route('**/api/works', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ works: [] }),
      });
    });
    await openRun(run5.runId);
    await expect(page.getByTestId('novel-binding-works-empty')).toHaveText(WORKS_EMPTY_TEXT);
    await expect(page.getByTestId('novel-binding-work-select')).toHaveCount(0);
    await page.unroute('**/api/works');

    await page.route('**/api/works', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }),
      });
    });
    await openRun(run5.runId);
    await expect(page.getByTestId('novel-binding-works-error')).toHaveText(WORKS_ERROR_TEXT);
    await expect(page.getByTestId('novel-binding-work-select')).toHaveCount(0);
    await page.unroute('**/api/works');

    await page.getByTestId('novel-binding-works-retry').click();
    await expect(page.getByTestId('novel-binding-work-select')).toBeVisible();
    await expect(page.getByTestId('novel-binding-works-error')).toHaveCount(0);
  });

  test('7. binding 读取 500：局部错误、不显示未绑定选择器，重试恢复', async () => {
    await page.route(BINDING_ROUTE, async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }),
      });
    });
    await openRun(run5.runId);

    await expect(page.getByTestId('novel-binding-error')).toHaveText(READ_ERROR_TEXT);
    await expect(page.getByTestId('novel-binding-work-select')).toHaveCount(0);
    await expect(page.getByTestId('novel-binding-unbound')).toHaveCount(0);
    await page.unroute(BINDING_ROUTE);

    await page.getByTestId('novel-binding-retry').click();
    await expect(page.getByTestId('novel-binding-work-select')).toBeVisible();
    await expect(page.getByTestId('novel-binding-error')).toHaveCount(0);
  });

  test('8. 初始化 409：固定错误文案、保留选择、不显示伪成功', async () => {
    const postsBefore = bindWorkPosts.length;
    await page.route(BIND_WORK_ROUTE, async (route) => {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'NOVEL_RUN_WORK_BINDING_CONFLICT' } }),
      });
    });
    await openRun(run6.runId);
    await expect(page.getByTestId('novel-binding-work-select')).toBeVisible();

    await page.getByTestId('novel-binding-work-select').selectOption(workId6);
    await page.getByTestId('novel-binding-initialize').click();

    await expect(page.getByTestId('novel-binding-init-error')).toHaveText(CONFLICT_TEXT);
    await expect(page.getByTestId('novel-binding-work-select')).toHaveValue(workId6);
    await expect(page.getByTestId('novel-binding-initialize')).toBeEnabled();
    await expect(page.getByTestId('novel-binding-summary')).toHaveCount(0);
    expect(bindWorkPosts.length - postsBefore).toBe(1);
    await page.unroute(BIND_WORK_ROUTE);
  });

  test('9. 390×844：选择、初始化、摘要与 Story Bible 入口不撑破视口', async () => {
    const storageState = await authorContext.storageState();
    const mobileContext = await authorContext.browser()!.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
      storageState,
    });
    try {
      const mobilePage = await mobileContext.newPage();
      await mobilePage.goto(`/novel-runs/${run6.runId}`);
      await expect(mobilePage.getByTestId('novel-binding-work-select')).toBeVisible();

      const overflow = async (): Promise<number> =>
        mobilePage.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      expect(await overflow()).toBeLessThanOrEqual(1);

      await mobilePage.getByTestId('novel-binding-work-select').selectOption(workId6);
      await mobilePage.getByTestId('novel-binding-initialize').click();

      await expect(mobilePage.getByTestId('novel-binding-summary')).toBeVisible();
      await expect(mobilePage.getByTestId('novel-binding-artifact')).toContainText(
        '章节结构候选：',
      );
      await expect(mobilePage.getByTestId('novel-binding-revision')).toContainText(
        '章节结构候选版本：',
      );
      await expect(mobilePage.getByTestId('novel-binding-story-bible')).toBeVisible();
      expect(await overflow()).toBeLessThanOrEqual(1);
    } finally {
      await mobileContext.close();
    }
  });

  test('10. 页面 / URL / storage 不出现 prompt、正文或敏感字段', async () => {
    await openRun(run1.runId);
    await expectBindingSummary(run1, workId1, workTitle1);

    // URL 只带 runId，没有查询串。
    expect(new URL(page.url()).search).toBe('');
    expect(new URL(page.url()).pathname).toBe(`/novel-runs/${run1.runId}`);

    const storage = await page.evaluate(() => ({
      local: Object.keys(window.localStorage),
      session: Object.keys(window.sessionStorage),
    }));
    expect(storage.local).toEqual([]);
    expect(storage.session).toEqual([]);

    const html = await page.content();
    expect(html).not.toContain(BINDING_REQUEST_TEXT);
    expect(html).not.toContain(run1.chapterOutlineArtifactId);
    expect(html).not.toContain('requestText');
    expect(html).not.toContain('stateSummary');

    // 绑定只读接口只回 6 字段，不含 prompt / 作者 / 租约。
    const response = await page.request.get(`/api/novel-runs/${run1.runId}/binding`);
    expect(response.status()).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'bindingId',
      'boundAt',
      'chapterOutlineArtifactId',
      'chapterOutlineRevisionNo',
      'runId',
      'workId',
    ]);
  });
});
