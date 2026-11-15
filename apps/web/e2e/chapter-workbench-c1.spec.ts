import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import type { PrismaClient } from '@novel/db';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import {
  BINDING_REQUEST_TEXT,
  driftStoryBibleCurrentVersion,
  latestDraftTask,
  openE2EDatabase,
  readFirstOutlineChapter,
  requeueTask,
  seedBoundPlanningRun,
  type BoundPlanningRunFixture,
} from './novel-c1-chapter-fixture.js';
import { ORIGIN, readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-C-H 已绑定作品章节写作 E2E（`@c1-writing`）。
 *
 * 用户路径：completed planning run + 正式 binding + Story Bible + approved
 * Chapter Outline → 在 Work 中创建同号 Chapter → 现有章节工作台提交生成 →
 * Worker 把 `chapter.draft` 路由到 C1 → 页面轮询成功 → 候选显示 C1 正文 /
 * 字数 / 结构化计划 → Reviewer 任务自动入队且审阅区可读 → 既有采纳 / 编辑 /
 * 定稿入口保持原样。
 *
 * 前置：
 * - 该段 Worker 以 `CHAPTER_MOCK_MODE=mock-c1-chapters` 运行：Mock 按 Agent
 *   身份分派 `novel.composer` / `writer.chapter`，不看调用次数 / 时间 / 随机值；
 * - Work 由作者经正式 `POST /api/works` 创建，七类 approved 链、binding 与
 *   Story Bible v1 由夹具调用正式服务写入；
 * - 仅失败场景使用测试侧数据漂移 / 同一 task 重新入队，不改生产代码路径。
 */

const screenshotDir = resolve(process.cwd(), '../../docs/screenshots');
const shot = (name: string): string => resolve(screenshotDir, `c1_h-${name}.png`);

let authorId = '';
let authorEmail = '';
let authorPassword = '';

let mockDraftPrefix = '';
let writerFailureTone = '';

let db: PrismaClient;
let context: BrowserContext;
let page: Page;

/** 主链（第 1 条用例建立，后续用例复用同一 Work / Chapter）。 */
let mainWorkId = '';
let mainChapterId = '';
let mainTaskId = '';
let mainContractId = '';
let mainCandidateId = '';
let mainWordCount = 0;
let mainGoal = '';
let mainMustInclude: string[] = [];

test.describe.configure({ mode: 'serial' });

async function login(target: Page, email: string, password: string): Promise<void> {
  await target.goto('/login');
  await target.getByLabel('邮箱').fill(email);
  await target.getByLabel('密码').fill(password);
  await target.getByRole('button', { name: '登录' }).click();
  await expect(target).not.toHaveURL(/\/login(\?|$)/);
}

/** Work 通过作者会话的正式 API 创建（与绑定 E2E 一致）。 */
async function createWork(title: string): Promise<string> {
  const response = await page.request.post('/api/works', {
    headers: { origin: ORIGIN },
    data: {
      title,
      summary: 'C1 绑定作品章节写作 E2E 专用作品。',
      targetChapters: 20,
      targetWordsPerChapter: 3000,
      genreRulePackage: 'xuanhuan',
    },
  });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { work: { id: string } };
  return body.work.id;
}

interface BoundFixture extends BoundPlanningRunFixture {
  readonly chapterNo: number;
  readonly outlineTitle: string;
  readonly foreshadowing: readonly string[];
}

/** 造 completed run + 正式 binding + Story Bible v1，并读取 approved 第一章。 */
async function seedBoundWork(): Promise<{ workId: string; fixture: BoundFixture }> {
  // 本段 Worker 同时消费 novel-runs 队列；夹具的"创建 run → 持锁"窗口内
  // 可能被 Worker 抢到，导致「故事候选已变化」。这里用新 Work 重试一次，
  // 不改变任何生产语义。
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const workId = await createWork(`C1章节E2E-${randomUUID().slice(0, 8)}`);
    try {
      const seeded = await seedBoundPlanningRun(db, { authorId, workId });
      const chapter = await readFirstOutlineChapter(db, seeded.runId);
      return {
        workId,
        fixture: {
          ...seeded,
          chapterNo: chapter.chapterNo,
          outlineTitle: chapter.title,
          foreshadowing: chapter.foreshadowing,
        },
      };
    } catch (error) {
      lastError = error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
    }
  }
  throw lastError;
}

/** 在浏览器里按现有章节表单创建 Chapter 并打开工作台。 */
async function createChapterInBrowser(
  target: Page,
  workId: string,
  chapterNo: number,
  title: string,
): Promise<string> {
  await target.goto(`/works/${workId}/chapters`);
  await expect(target.getByTestId('chapters-empty')).toBeVisible();
  // 列表加载会重置默认章号；等网络静默后再填，避免被迟到的 load() 覆盖。
  await target.waitForLoadState('networkidle');
  await target.getByTestId('chapter-create-title').fill(title);
  const chapterNoInput = target.getByTestId('chapter-create-no');
  await chapterNoInput.fill(String(chapterNo));
  await expect(chapterNoInput).toHaveValue(String(chapterNo));
  await target.getByTestId('chapter-create-submit').click();
  await expect(target.getByTestId('chapter-notice')).toContainText(`已创建第 ${chapterNo} 章`);
  await expect(target.getByTestId('chapter-item')).toHaveCount(1);
  await target.getByTestId('chapter-open').click();
  await expect(target.getByTestId('chapter-heading')).toContainText(
    `第 ${chapterNo} 章 · ${title}`,
  );
  const chapterId = target.url().split('/').pop() ?? '';
  expect(chapterId).not.toBe('');
  return chapterId;
}

/** 提交生成并等待任务进入轮询；返回后页面仍在轮询。 */
async function submitGeneration(target: Page, options: { tone?: string } = {}): Promise<void> {
  if (options.tone !== undefined) {
    await target.getByTestId('generate-tone').fill(options.tone);
  }
  await target.getByTestId('generate-submit').click();
  await expect(target.getByTestId('generate-submit')).toBeDisabled();
  await expect(target.getByTestId('workbench-notice')).not.toContainText('生成完成');
}

/** 等待任务成功（真实 Worker 轮询）。 */
async function expectTaskSucceeded(target: Page): Promise<void> {
  await expect(target.getByTestId('task-progress')).toContainText('已完成', {
    timeout: 90_000,
  });
  await expect(target.getByTestId('workbench-notice')).toContainText('生成完成，候选已保存');
}

/** 失败页不得出现成功绿条；失败时提示区可能整体不渲染。 */
async function expectNoSuccessNotice(target: Page): Promise<void> {
  const notice = target.getByTestId('workbench-notice');
  if ((await notice.count()) > 0) {
    await expect(notice).not.toContainText('生成完成');
  }
}

/** 等待任务失败并返回页面错误文案。 */
async function expectTaskFailed(target: Page): Promise<string> {
  await expect(target.getByTestId('task-error')).toBeVisible({ timeout: 90_000 });
  await expectNoSuccessNotice(target);
  return (await target.getByTestId('task-error').innerText()).trim();
}

async function taskLlmStages(taskId: string): Promise<string[]> {
  const logs = await db.llmCallLog.findMany({
    where: { taskId },
    orderBy: [{ createdAt: 'asc' }, { stage: 'asc' }],
    select: { stage: true, success: true },
  });
  return logs.map((log) => log.stage);
}

test.beforeAll(async ({ browser }) => {
  mkdirSync(screenshotDir, { recursive: true });
  const author = readAuthorCredentials();
  authorEmail = author.email;
  authorPassword = author.password;

  const workflow = await import('@novel/workflow');
  mockDraftPrefix = workflow.MOCK_CHAPTER_DRAFT.slice(0, 20);
  writerFailureTone = workflow.C1_MOCK_WRITER_FAILURE_TONE;

  const dbContext = await openE2EDatabase();
  db = dbContext;
  const user = await db.user.findUniqueOrThrow({
    where: { email: authorEmail },
    select: { id: true },
  });
  authorId = user.id;

  context = await browser.newContext({ ignoreHTTPSErrors: true });
  page = await context.newPage();
  await login(page, authorEmail, authorPassword);
  await expect(page).toHaveURL(/\/workspace/);
});

test.afterAll(async () => {
  await db?.$disconnect();
  await context?.close();
});

test.describe('@c1-writing 已绑定作品章节写作 E2E', () => {
  test('1. 已绑定 Work 通过工作台生成：C1 合同 + 候选，任务成功', async () => {
    const { workId, fixture } = await seedBoundWork();
    mainWorkId = workId;
    mainChapterId = await createChapterInBrowser(
      page,
      workId,
      fixture.chapterNo,
      fixture.outlineTitle,
    );

    await submitGeneration(page);
    await expectTaskSucceeded(page);

    await expect(page.getByTestId('chapter-status')).toHaveText('待定稿');
    await expect(page.getByTestId('candidate-item')).toHaveCount(1);

    const task = await latestDraftTask(db, workId, mainChapterId);
    mainTaskId = task.id;
    expect(task.status).toBe('succeeded');
    expect(task.attemptCount).toBe(1);

    const contract = await db.chapterContract.findUniqueOrThrow({
      where: { generationTaskId: task.id },
    });
    mainContractId = contract.id;
    expect(contract.status).toBe('frozen');
    expect(contract.targetWords).toBe(3000);

    const candidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { generationTaskId: task.id },
    });
    mainCandidateId = candidate.id;
    mainWordCount = candidate.wordCount;
    expect(candidate.content.startsWith(mockDraftPrefix)).toBe(true);
    expect(candidate.wordCount).toBeGreaterThanOrEqual(1200);

    // C1 两条真实模型调用（Composer + Writer），不是 legacy Planner。
    expect(await taskLlmStages(task.id)).toEqual([
      'agent:novel.composer@1.0.0',
      'agent:writer.chapter@1.0.0',
    ]);
    await page.screenshot({ path: shot('success'), fullPage: true });
  });

  test('2. 候选显示 C1 正文、字数与结构化计划', async () => {
    await page.getByTestId('candidate-preview').click();
    await expect(page.getByTestId('candidate-panel')).toBeVisible();
    await expect(page.getByTestId('candidate-status')).toHaveText('待采纳');

    const content = await page.getByTestId('candidate-content').innerText();
    expect(content.startsWith(mockDraftPrefix)).toBe(true);

    await expect(page.getByTestId('candidate-word-count')).toHaveText(String(mainWordCount));

    await expect(page.getByTestId('candidate-plan')).toBeVisible();
    await page.getByTestId('candidate-plan').locator('summary').click();
    const planText = await page.getByTestId('candidate-plan').innerText();
    const contract = await db.chapterContract.findUniqueOrThrow({
      where: { id: mainContractId },
      select: { goal: true, mustInclude: true, sceneBeats: true },
    });
    mainGoal = contract.goal;
    mainMustInclude = contract.mustInclude as string[];
    expect(mainGoal).toContain('按已批准大纲推进');
    expect(planText).toContain(mainGoal);
    for (const item of mainMustInclude) {
      expect(planText).toContain(item);
    }
    const beats = contract.sceneBeats as { scenes?: { location?: string }[] };
    expect(beats.scenes?.length).toBeGreaterThanOrEqual(2);
    for (const scene of beats.scenes ?? []) {
      if (typeof scene.location === 'string' && scene.location !== '') {
        expect(planText).toContain(scene.location);
      }
    }
    await page.screenshot({ path: shot('candidate'), fullPage: true });
  });

  test('3. Reviewer 任务自动入队，审阅区可读取结论', async () => {
    const reviewTask = await db.generationTask.findFirstOrThrow({
      where: {
        workId: mainWorkId,
        chapterId: mainChapterId,
        taskType: 'chapter.review',
      },
      select: { id: true, status: true, inputSnapshot: true },
    });
    expect(reviewTask.inputSnapshot).toEqual({ candidateId: mainCandidateId });
    await expect
      .poll(
        async () =>
          (await db.generationTask.findUniqueOrThrow({ where: { id: reviewTask.id } })).status,
        {
          timeout: 60_000,
        },
      )
      .toBe('succeeded');

    const run = await db.chapterReviewRun.findUniqueOrThrow({
      where: { candidateId: mainCandidateId },
    });
    expect(run.status).toBe('succeeded');
    expect(run.passed).toBe(true);

    await expect(page.getByTestId('review-panel')).toBeVisible();
    await expect(page.getByTestId('review-status')).toHaveText('未发现结构性问题', {
      timeout: 60_000,
    });
    await expect(page.getByTestId('review-hint')).toContainText('不会自动修改正文');
    await page.screenshot({ path: shot('review'), fullPage: true });
  });

  test('4. 同一 task 重新入队：复用合同 / 候选，不重复调用 Provider', async () => {
    const before = await taskLlmStages(mainTaskId);
    await requeueTask(db, mainTaskId);

    await page.reload();
    await expectTaskSucceeded(page);
    await expect(page.getByTestId('candidate-item')).toHaveCount(1);

    const task = await latestDraftTask(db, mainWorkId, mainChapterId);
    expect(task.id).toBe(mainTaskId);
    expect(task.attemptCount).toBe(2);

    expect(await db.chapterContract.count({ where: { generationTaskId: mainTaskId } })).toBe(1);
    const candidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { generationTaskId: mainTaskId },
      select: { id: true, contractId: true },
    });
    expect(candidate.id).toBe(mainCandidateId);
    expect(candidate.contractId).toBe(mainContractId);

    // 已有合同 / 候选：Composer 与 Writer 都是 0 次，日志不新增。
    expect(await taskLlmStages(mainTaskId)).toEqual(before);
    expect(before).toHaveLength(2);
  });

  test('5. C1 Composer 失败：页面稳定失败，不出现 legacy 候选', async () => {
    const { workId } = await seedBoundWork();
    // approved Chapter Outline 没有第 99 章 → Composer 在 Provider 前拒绝。
    const chapterId = await createChapterInBrowser(page, workId, 99, '第99章 不存在的章节');
    await submitGeneration(page);

    const errorText = await expectTaskFailed(page);
    expect(errorText).toContain('AGENT_INPUT_INVALID');
    await expect(page.getByTestId('candidates-empty')).toBeVisible();
    await expect(page.getByTestId('candidate-item')).toHaveCount(0);
    await expect(page.getByTestId('chapter-status')).toHaveText('待生成');

    const task = await latestDraftTask(db, workId, chapterId);
    expect(task.status).toBe('failed');
    expect(task.errorCode).toBe('AGENT_INPUT_INVALID');
    expect(await db.chapterContract.count({ where: { generationTaskId: task.id } })).toBe(0);
    expect(await db.chapterCandidate.count({ where: { chapterId } })).toBe(0);
    expect(await taskLlmStages(task.id)).toEqual([]);
    await page.screenshot({ path: shot('composer-failure'), fullPage: true });
  });

  test('6. C1 Writer 失败：合同保留、无候选，可用新任务重试成功', async () => {
    const { workId, fixture } = await seedBoundWork();
    const chapterId = await createChapterInBrowser(
      page,
      workId,
      fixture.chapterNo,
      fixture.outlineTitle,
    );

    await submitGeneration(page, { tone: writerFailureTone });
    const errorText = await expectTaskFailed(page);
    expect(errorText).toContain('AGENT_OUTPUT_INVALID');
    expect(errorText).toContain('步骤 persist_candidate 执行失败');

    await expect(page.getByTestId('candidates-empty')).toBeVisible();
    const failedTask = await latestDraftTask(db, workId, chapterId);
    expect(failedTask.status).toBe('failed');
    expect(await db.chapterContract.count({ where: { generationTaskId: failedTask.id } })).toBe(1);
    expect(await db.chapterCandidate.count({ where: { chapterId } })).toBe(0);
    const chapter = await db.chapter.findUniqueOrThrow({
      where: { id: chapterId },
      select: { status: true },
    });
    expect(chapter.status).toBe('drafting');
    await page.screenshot({ path: shot('writer-failure'), fullPage: true });

    // 章节仍在可生成状态：清空失败开关后，用现有表单重新提交一个新任务。
    await expect(page.getByTestId('generate-submit')).toBeEnabled();
    await page.getByTestId('generate-tone').fill('');
    await submitGeneration(page);
    await expectTaskSucceeded(page);
    await expect(page.getByTestId('candidate-item')).toHaveCount(1);
    await expect(page.getByTestId('chapter-status')).toHaveText('待定稿');

    const retried = await latestDraftTask(db, workId, chapterId);
    expect(retried.id).not.toBe(failedTask.id);
    expect(retried.status).toBe('succeeded');
    expect(await db.chapterContract.count({ where: { chapterId } })).toBe(2);
    expect(await db.chapterCandidate.count({ where: { chapterId } })).toBe(1);
  });

  test('7. Story Bible 当前版本漂移：C1 失败且无候选', async () => {
    const { workId, fixture } = await seedBoundWork();
    await driftStoryBibleCurrentVersion(db, fixture.storyBibleId);
    const chapterId = await createChapterInBrowser(
      page,
      workId,
      fixture.chapterNo,
      fixture.outlineTitle,
    );
    await submitGeneration(page);

    const errorText = await expectTaskFailed(page);
    expect(errorText).toContain('WORKFLOW_INTERNAL_ERROR');
    expect(errorText).toContain('步骤 assemble_context 执行失败');
    await expect(page.getByTestId('candidates-empty')).toBeVisible();
    await expect(page.getByTestId('candidate-item')).toHaveCount(0);

    const task = await latestDraftTask(db, workId, chapterId);
    expect(task.status).toBe('failed');
    expect(task.errorCode).toBe('WORKFLOW_INTERNAL_ERROR');
    expect(await db.chapterContract.count({ where: { generationTaskId: task.id } })).toBe(0);
    expect(await db.chapterCandidate.count({ where: { chapterId } })).toBe(0);
    expect(await taskLlmStages(task.id)).toEqual([]);
    await page.screenshot({ path: shot('story-bible-drift'), fullPage: true });
  });

  test('8. 未绑定 Work 继续走 A1 legacy 并成功', async () => {
    const workId = await createWork(`C1章节E2E-legacy-${randomUUID().slice(0, 8)}`);
    const chapterId = await createChapterInBrowser(page, workId, 1, '第一章 演武场');

    await submitGeneration(page);
    await expectTaskSucceeded(page);
    await expect(page.getByTestId('candidate-item')).toHaveCount(1);

    const task = await latestDraftTask(db, workId, chapterId);
    expect(task.status).toBe('succeeded');
    const stages = await taskLlmStages(task.id);
    expect(stages).toContain('agent:planner.chapter@1.0.0');
    expect(stages).toContain('agent:writer.chapter@1.0.0');
    expect(stages).not.toContain('agent:novel.composer@1.0.0');

    const candidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { generationTaskId: task.id },
      select: { content: true },
    });
    expect(candidate.content).toContain('风从演武场');
    expect(await db.novelRunWorkBinding.count({ where: { workId } })).toBe(0);
  });

  test('9. 页面 / URL / storage 不含 prompt、绑定请求或正文副本', async () => {
    await page.goto(`/works/${mainWorkId}/chapters/${mainChapterId}`);
    await expect(page.getByTestId('candidate-item')).toHaveCount(1);
    await page.getByTestId('candidate-preview').click();
    await expect(page.getByTestId('candidate-panel')).toBeVisible();

    expect(page.url()).not.toContain(BINDING_REQUEST_TEXT);
    expect(page.url()).not.toMatch(/prompt|api[_-]?key|secret/i);

    const body = await page.locator('body').innerText();
    expect(body).not.toContain(BINDING_REQUEST_TEXT);
    expect(body).not.toContain(authorEmail);
    expect(body).not.toContain(authorPassword);
    expect(body).not.toContain('Bearer ');

    const storage = await page.evaluate(() => {
      const dump = (storage: Storage): Record<string, string> => {
        const result: Record<string, string> = {};
        for (let index = 0; index < storage.length; index += 1) {
          const key = storage.key(index);
          if (key !== null) {
            result[key] = storage.getItem(key) ?? '';
          }
        }
        return result;
      };
      return {
        local: dump(window.localStorage),
        session: dump(window.sessionStorage),
      };
    });
    const storageText = JSON.stringify(storage);
    expect(storageText).not.toContain(BINDING_REQUEST_TEXT);
    expect(storageText).not.toContain(mockDraftPrefix);
    expect(storageText).not.toMatch(/prompt|api[_-]?key|secret/i);

    await page.screenshot({ path: shot('leak-check'), fullPage: true });
  });

  test('10. 390×844 移动端：生成、候选与审阅区不横向撑破', async ({ browser }) => {
    const mobileContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const mobile = await mobileContext.newPage();
    await login(mobile, authorEmail, authorPassword);
    await expect(mobile).toHaveURL(/\/workspace/);

    const { workId, fixture } = await seedBoundWork();
    const chapterId = await createChapterInBrowser(
      mobile,
      workId,
      fixture.chapterNo,
      fixture.outlineTitle,
    );

    await submitGeneration(mobile);
    await expectTaskSucceeded(mobile);
    await expect(mobile.getByTestId('candidate-item')).toHaveCount(1);

    await mobile.getByTestId('candidate-preview').click();
    await expect(mobile.getByTestId('candidate-panel')).toBeVisible();
    await expect(mobile.getByTestId('candidate-content')).toBeVisible();
    const mobileTask = await latestDraftTask(db, workId, chapterId);
    const mobileCandidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { generationTaskId: mobileTask.id },
      select: { wordCount: true },
    });
    await expect(mobile.getByTestId('candidate-word-count')).toHaveText(
      String(mobileCandidate.wordCount),
    );
    // 审阅区真实可读（Reviewer task 自动入队并完成）
    await expect(mobile.getByTestId('review-status')).toHaveText('未发现结构性问题', {
      timeout: 60_000,
    });
    await expect(mobile.getByTestId('review-hint')).toBeVisible();

    const metrics = await mobile.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.viewportWidth + 1);
    await mobile.getByTestId('review-panel').scrollIntoViewIfNeeded();
    await mobile.screenshot({ path: shot('mobile'), fullPage: false });

    await mobileContext.close();
  });
});
