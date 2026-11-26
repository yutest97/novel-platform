import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@novel/db';
import { expect, test, type BrowserContext, type Page, type Response } from '@playwright/test';

import {
  latestDraftTask,
  openE2EDatabase,
  readFirstOutlineChapter,
  seedBoundPlanningRun,
  seedOversizedStoryBibleNodeTitle,
  type BoundPlanningRunFixture,
} from './novel-c1-chapter-fixture.js';
import { ORIGIN, readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-D-D-D-P：候选连续性审阅真实 Worker 接线 E2E（`@c1-writing`）。
 *
 * 与 C1-D-D-D-M 不同，本文件**不使用** `page.route` 伪造 Continuity GET / POST：
 *
 * - Work 由作者经正式 `POST /api/works` 创建；七类 approved 链、binding 与
 *   Story Bible v1 复用 `novel-c1-chapter-fixture.ts` 的正式服务夹具；
 * - Chapter 与候选正文都走真实页面 + `chapter.draft` Worker
 *   （本段 Worker 以 `CHAPTER_MOCK_MODE=mock-c1-chapters` 运行）；
 * - 「请求连续性审阅」按钮触发真实 POST，落一条 `continuity.review`
 *   generation task；Worker 从真实 `generation_tasks` 领取任务，经真实
 *   `novel.continuity` Mock 身份执行并写入 run / issues；
 * - 页面用真实 GET 轮询回显 task → run → issues，全程不手工刷新。
 *
 * 覆盖：真实成功链、已有审阅时入口消失且刷新后读取同一 task / run（幂等，
 * 不新增任务 / Provider 调用）、Worker 侧非重试失败隔离（AgentInputInvalidError
 * 边界：attemptCount=1、终态 failed、Provider 0 次、不新建任务、不改候选 /
 * Reviewer / 章节 / 采纳入口），以及终态失败下「重新读取」只发真实 GET 重读
 * 同一 task / run。
 *
 * 处置边界：本卡只写入问题 disposition；不自动入队、不重试、不采纳、不写回，也不改
 * 已验收的 route / client / enqueue 契约与 DB / migration。
 */

const CONTINUITY_TASK_TYPE = 'continuity.review';
const CONTINUITY_ENDPOINT =
  /\/api\/works\/[^/]+\/chapters\/[^/]+\/candidates\/[^/]+\/continuity-review$/;

/** `.../continuity-review/issues/:issueId/disposition`（真实处置 POST）。 */
const DISPOSITION_ENDPOINT =
  /\/api\/works\/[^/]+\/chapters\/[^/]+\/candidates\/[^/]+\/continuity-review\/issues\/[^/]+\/disposition$/;

/** 与 `continuity-review-panel.ts` 同集合的展示文案（只用于断言 UI 与 DB 一致）。 */
const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  realm: '境界',
  power: '战力',
  resource: '资源',
  item: '物品',
  knowledge: '认知',
  timeline: '时间线',
  foreshadow: '伏笔',
};

const SEVERITY_LABELS: Readonly<Record<string, string>> = {
  low: '低',
  medium: '中',
  high: '高',
};

interface ContinuityHttpEntry {
  readonly method: string;
  readonly status: number;
}

interface ContinuityRunRow {
  readonly id: string;
  readonly status: string;
  readonly passed: boolean | null;
  readonly issueCount: number;
  readonly attemptNo: number;
  readonly storyBibleVersionNo: number;
  readonly errorCode: string | null;
}

interface ContinuityIssueRow {
  readonly id: string;
  readonly severity: string;
  readonly category: string;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
}

interface ContinuityDispositionRow {
  readonly issueId: string;
  readonly runId: string;
  readonly decision: string;
  readonly decidedAt: Date;
}

let authorId = '';
let authorEmail = '';
let authorPassword = '';

let db: PrismaClient;
let context: BrowserContext;
let page: Page;

/** 主链（第 1 条用例建立，第 2 条复用同一 Work / Chapter / Candidate）。 */
let mainWorkId = '';
let mainChapterId = '';
let mainChapterNo = 1;
let mainCandidateId = '';
let mainCandidateContent = '';
let mainCandidateWordCount = 0;
let mainEvidence = '';
let mainContinuityTaskId = '';
let mainRunId = '';
let mainIssueId = '';

test.describe.configure({ mode: 'serial' });

async function login(target: Page, email: string, password: string): Promise<void> {
  await target.goto('/login');
  await target.getByLabel('邮箱').fill(email);
  await target.getByLabel('密码').fill(password);
  await target.getByRole('button', { name: '登录' }).click();
  await expect(target).not.toHaveURL(/\/login(\?|$)/);
}

/** Work 通过作者会话的正式 API 创建（与既有 C1 E2E 一致）。 */
async function createWork(title: string): Promise<string> {
  const response = await page.request.post('/api/works', {
    headers: { origin: ORIGIN },
    data: {
      title,
      summary: 'C1 连续性审阅真实 Worker E2E 专用作品。',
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
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const workId = await createWork(`C1连续性E2E-${randomUUID().slice(0, 8)}`);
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

/** 提交生成并等待真实 Worker 成功。 */
async function generateCandidate(target: Page): Promise<void> {
  await target.getByTestId('generate-submit').click();
  await expect(target.getByTestId('generate-submit')).toBeDisabled();
  await expect(target.getByTestId('task-progress')).toContainText('已完成', {
    timeout: 90_000,
  });
  await expect(target.getByTestId('workbench-notice')).toContainText('生成完成，候选已保存');
  await expect(target.getByTestId('chapter-status')).toHaveText('待定稿');
  await expect(target.getByTestId('candidate-item')).toHaveCount(1);
}

/** 记录页面真实发出的 Continuity 请求（只旁听响应，不做任何拦截 / 伪造）。 */
function trackContinuityRequests(target: Page): {
  readonly entries: ContinuityHttpEntry[];
  readonly stop: () => void;
} {
  const entries: ContinuityHttpEntry[] = [];
  const handler = (response: Response): void => {
    let pathname = '';
    try {
      pathname = new URL(response.url()).pathname;
    } catch {
      return;
    }
    if (!CONTINUITY_ENDPOINT.test(pathname) && !DISPOSITION_ENDPOINT.test(pathname)) {
      return;
    }
    entries.push({ method: response.request().method(), status: response.status() });
  };
  target.on('response', handler);
  return {
    entries,
    stop: () => {
      target.off('response', handler);
    },
  };
}

/** 真实 POST 的响应体。 */
interface ContinuityEnqueueBody {
  readonly taskId: string;
  readonly created: boolean;
}

/** 等待并校验一次真实入队 POST（201 / created=true）。 */
async function clickEnqueueAndCapturePost(): Promise<ContinuityEnqueueBody> {
  const postResponse = page.waitForResponse(
    (response) =>
      CONTINUITY_ENDPOINT.test(new URL(response.url()).pathname) &&
      response.request().method() === 'POST',
  );
  await page.getByTestId('continuity-review-enqueue').click();
  const response = await postResponse;
  expect(response.status()).toBe(201);
  const body = (await response.json()) as ContinuityEnqueueBody;
  expect(body.created).toBe(true);
  return body;
}

async function continuityTaskCount(workId: string, chapterId: string): Promise<number> {
  return db.generationTask.count({
    where: { workId, chapterId, taskType: CONTINUITY_TASK_TYPE },
  });
}

async function readContinuityRuns(candidateId: string): Promise<ContinuityRunRow[]> {
  return db.$queryRawUnsafe<ContinuityRunRow[]>(
    `SELECT "id", "status", "passed",
            "issue_count" AS "issueCount",
            "attempt_no" AS "attemptNo",
            "story_bible_version_no" AS "storyBibleVersionNo",
            "error_code" AS "errorCode"
       FROM "novel_continuity_review_runs"
      WHERE "candidate_id" = $1::uuid
      ORDER BY "created_at" ASC, "id" ASC`,
    candidateId,
  );
}

async function readContinuityIssues(runId: string): Promise<ContinuityIssueRow[]> {
  return db.$queryRawUnsafe<ContinuityIssueRow[]>(
    `SELECT "id", "severity", "category", "evidence", "explanation", "suggestion"
       FROM "novel_continuity_review_issues"
      WHERE "run_id" = $1::uuid
      ORDER BY "ordinal" ASC`,
    runId,
  );
}

async function readDispositions(issueId: string): Promise<ContinuityDispositionRow[]> {
  return db.$queryRawUnsafe<ContinuityDispositionRow[]>(
    `SELECT "issue_id" AS "issueId", "run_id" AS "runId", "decision", "decided_at" AS "decidedAt"
       FROM "novel_continuity_issue_dispositions"
      WHERE "issue_id" = $1::uuid`,
    issueId,
  );
}

/** 与 Continuity Mock 一致：取正文第一段非空白连续文本，截到 120 字。 */
function expectedEvidence(content: string): string {
  const match = /\S+/.exec(content);
  expect(match).not.toBeNull();
  return match === null ? '' : match[0].slice(0, 120);
}

test.beforeAll(async ({ browser }) => {
  const author = readAuthorCredentials();
  authorEmail = author.email;
  authorPassword = author.password;

  db = await openE2EDatabase();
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

test.describe('@c1-writing 候选连续性审阅真实 Worker 接线 E2E', () => {
  test('1. 真实候选 → 显式按钮 → 真实 POST → Worker 任务 / run / issues → 页面轮询回显', async () => {
    const { workId, fixture } = await seedBoundWork();
    mainWorkId = workId;
    mainChapterNo = fixture.chapterNo;
    mainChapterId = await createChapterInBrowser(
      page,
      workId,
      fixture.chapterNo,
      fixture.outlineTitle,
    );

    await generateCandidate(page);

    const draftTask = await latestDraftTask(db, workId, mainChapterId);
    expect(draftTask.status).toBe('succeeded');
    const candidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { generationTaskId: draftTask.id },
    });
    mainCandidateId = candidate.id;
    mainCandidateContent = candidate.content;
    mainCandidateWordCount = candidate.wordCount;
    mainEvidence = expectedEvidence(candidate.content);

    // 真实候选在作者点击前不应存在任何连续性任务（不自动入队）。
    expect(await continuityTaskCount(workId, mainChapterId)).toBe(0);

    await page.getByTestId('candidate-preview').first().click();
    await expect(page.getByTestId('candidate-panel')).toBeVisible();
    await expect(page.getByTestId('continuity-review-status')).toHaveText('暂无连续性审阅记录');
    await expect(page.getByTestId('continuity-review-enqueue')).toHaveText('请求连续性审阅');

    const http = trackContinuityRequests(page);
    let enqueued!: ContinuityEnqueueBody;
    try {
      enqueued = await clickEnqueueAndCapturePost();
      mainContinuityTaskId = enqueued.taskId;

      // 任务只携带安全 snapshot `{ candidateId }`，类型固定。
      const task = await db.generationTask.findUniqueOrThrow({
        where: { id: enqueued.taskId },
      });
      expect(task.taskType).toBe(CONTINUITY_TASK_TYPE);
      expect(task.chapterId).toBe(mainChapterId);
      expect(task.inputSnapshot).toEqual({ candidateId: mainCandidateId });

      // 页面由真实 GET 轮询推进到终态，无需手工刷新。
      await expect(page.getByTestId('continuity-review-status')).toHaveText('发现 1 个连续性问题', {
        timeout: 45_000,
      });
    } finally {
      http.stop();
    }

    // 真实 POST 恰一次，真实 GET 至少一次 200（不是 page.route 伪造）。
    expect(http.entries.filter((entry) => entry.method === 'POST')).toHaveLength(1);
    expect(
      http.entries.filter((entry) => entry.method === 'GET' && entry.status === 200).length,
    ).toBeGreaterThan(0);

    await expect(page.getByTestId('continuity-review-task-status')).toHaveText('已完成');
    await expect(page.getByTestId('continuity-review-run-status')).toHaveText('已完成');
    await expect(page.getByTestId('continuity-review-run-passed')).toHaveText('未通过');
    await expect(page.getByTestId('continuity-review-issue-count')).toHaveText('1');
    await expect(page.getByTestId('continuity-review-attempt-no')).toHaveText('1');
    await expect(page.getByTestId('continuity-review-issue')).toHaveCount(1);
    await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(mainEvidence);
    await expect(page.getByTestId('continuity-review-reload')).toHaveCount(0);
    await expect(page.getByTestId('continuity-review-enqueue')).toHaveCount(0);

    // 只读结果已回显；处置按钮与修订候选生成入口此时才出现（真实 run 成功 + 未通过）。
    await expect(page.getByTestId('continuity-revision-candidate-generate')).toHaveText(
      '生成修订候选',
    );
    await expect(page.locator('[data-testid="continuity-review-panel"] button')).toHaveCount(3);
    await expect(page.getByTestId('continuity-review-issue-handle')).toHaveText('标记已处理');
    await expect(page.getByTestId('continuity-review-issue-ignore')).toHaveText('忽略');
    await expect(page.getByTestId('continuity-review-issue-disposition-hint')).toHaveText(
      '首次决定不可撤销',
    );

    const task = await db.generationTask.findUniqueOrThrow({
      where: { id: mainContinuityTaskId },
    });
    expect(task.status).toBe('succeeded');
    expect(task.attemptCount).toBe(1);

    const runs = await readContinuityRuns(mainCandidateId);
    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    expect(run.status).toBe('succeeded');
    expect(run.passed).toBe(false);
    expect(run.issueCount).toBe(1);
    expect(run.attemptNo).toBe(1);
    expect(run.storyBibleVersionNo).toBe(1);

    const issues = await readContinuityIssues(run.id);
    expect(issues).toHaveLength(1);
    const issue = issues[0]!;
    mainRunId = run.id;
    mainIssueId = issue.id;
    expect(issue.evidence).toBe(mainEvidence);
    await expect(page.getByTestId('continuity-review-issue-category')).toHaveText(
      CATEGORY_LABELS[issue.category] ?? '其它问题',
    );
    await expect(page.getByTestId('continuity-review-issue-severity')).toHaveText(
      SEVERITY_LABELS[issue.severity] ?? '未标注严重度',
    );

    // 处置前：数据库没有任何处置记录，页面只有两个操作按钮。
    expect(await readDispositions(mainIssueId)).toEqual([]);

    // 点击「标记已处理」→ 真实 POST → DB 行 → 立即真实 GET 回显。
    const dispositionHttp = trackContinuityRequests(page);
    const dispositionPost = page.waitForResponse(
      (response) =>
        DISPOSITION_ENDPOINT.test(new URL(response.url()).pathname) &&
        response.request().method() === 'POST',
    );
    await page.getByTestId('continuity-review-issue-handle').click();
    const postResponse = await dispositionPost;
    expect(postResponse.status()).toBe(201);
    const postBody = (await postResponse.json()) as Record<string, unknown>;
    expect(Object.keys(postBody).sort()).toEqual([
      'decidedAt',
      'decision',
      'deduplicated',
      'issueId',
      'runId',
    ]);
    expect(postBody['issueId']).toBe(mainIssueId);
    expect(postBody['runId']).toBe(mainRunId);
    expect(postBody['decision']).toBe('handled');
    expect(postBody['deduplicated']).toBe(false);

    const dispositions = await readDispositions(mainIssueId);
    expect(dispositions).toHaveLength(1);
    expect(dispositions[0]!.decision).toBe('handled');
    expect(dispositions[0]!.runId).toBe(mainRunId);

    // 不乐观伪造：成功后按钮消失，徽标与时间来自真实 GET。
    await expect(page.getByTestId('continuity-review-issue-disposition-badge')).toHaveText(
      '已处理',
    );
    await expect(page.getByTestId('continuity-review-issue-disposition-time')).not.toHaveText('');
    await expect(page.locator('[data-testid="continuity-review-panel"] button')).toHaveCount(0);
    await expect(page.getByTestId('continuity-review-issue-handle')).toHaveCount(0);
    await expect(page.getByTestId('continuity-review-issue-ignore')).toHaveCount(0);
    expect(dispositionHttp.entries.filter((entry) => entry.method === 'POST')).toHaveLength(1);
    expect(
      dispositionHttp.entries.filter((entry) => entry.method === 'GET' && entry.status === 200)
        .length,
    ).toBeGreaterThan(0);
    // 回显确认后再停止监听（GET 由 POST 成功后异步触发）。
    dispositionHttp.stop();

    // 处置只新增一行 disposition：issue / run / 候选 / 章节 / 正式版本 / 采纳入口不变。
    const issuesAfter = await readContinuityIssues(mainRunId);
    expect(issuesAfter.map((entry) => entry.id)).toEqual([mainIssueId]);
    expect(issuesAfter[0]!.evidence).toBe(mainEvidence);
    const runsAfter = await readContinuityRuns(mainCandidateId);
    expect(runsAfter.map((entry) => entry.id)).toEqual([mainRunId]);
    expect(await continuityTaskCount(mainWorkId, mainChapterId)).toBe(1);
    expect(await db.chapterVersion.count({ where: { chapterId: mainChapterId } })).toBe(0);
    await expect(page.getByTestId('chapter-status')).toHaveText('待定稿');
    await expect(page.getByTestId('candidate-adopt')).toBeVisible();

    // 真实 Provider 调用只有 continuity Agent 一次。
    const logs = await db.llmCallLog.findMany({
      where: { taskId: mainContinuityTaskId },
      select: { stage: true, success: true },
    });
    expect(logs).toEqual([{ stage: 'agent:novel.continuity@1.0.0', success: true }]);

    // 审阅不采纳、不改正文、不写正式版本。
    const afterCandidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { id: mainCandidateId },
    });
    expect(afterCandidate.content).toBe(mainCandidateContent);
    expect(afterCandidate.wordCount).toBe(mainCandidateWordCount);
    expect(afterCandidate.status).toBe('candidate');
    expect(await db.chapterVersion.count({ where: { chapterId: mainChapterId } })).toBe(0);

    await expect(page.getByTestId('candidate-status')).toHaveText('待采纳');
    await expect(page.getByTestId('candidate-word-count')).toHaveText(
      String(mainCandidateWordCount),
    );
    const shown = await page.getByTestId('candidate-content').innerText();
    expect(shown.startsWith(mainCandidateContent.slice(0, 20))).toBe(true);
    await expect(page.getByTestId('candidate-adopt')).toBeVisible();
    await expect(page.getByTestId('chapter-status')).toHaveText('待定稿');
  });

  test('2. 已有审阅时入口消失：刷新读取同一 task / run，不新增任务或 Provider 调用', async () => {
    const taskCountBefore = await continuityTaskCount(mainWorkId, mainChapterId);
    expect(taskCountBefore).toBe(1);
    const runsBefore = await readContinuityRuns(mainCandidateId);
    const logsBefore = await db.llmCallLog.count({ where: { taskId: mainContinuityTaskId } });

    await page.goto(`/works/${mainWorkId}/chapters/${mainChapterId}`);
    await expect(page.getByTestId('chapter-heading')).toContainText(`第 ${mainChapterNo} 章`);

    const http = trackContinuityRequests(page);
    try {
      await page.getByTestId('candidate-preview').first().click();
      await expect(page.getByTestId('candidate-panel')).toBeVisible();
      // 重新打开页面后由真实 GET 读回同一条已终态审阅。
      await expect(page.getByTestId('continuity-review-status')).toHaveText('发现 1 个连续性问题', {
        timeout: 30_000,
      });
      await expect(page.getByTestId('continuity-review-enqueue')).toHaveCount(0);
      await expect(page.getByTestId('continuity-review-reload')).toHaveCount(0);
      // 终态不再轮询：给一段静默窗口验证没有后台请求 / 入队。
      await page.waitForTimeout(2_500);
    } finally {
      http.stop();
    }

    expect(http.entries.filter((entry) => entry.method === 'POST')).toHaveLength(0);
    expect(
      http.entries.filter((entry) => entry.method === 'GET' && entry.status === 200).length,
    ).toBeGreaterThan(0);

    expect(await continuityTaskCount(mainWorkId, mainChapterId)).toBe(taskCountBefore);
    const runsAfter = await readContinuityRuns(mainCandidateId);
    expect(runsAfter.map((run) => run.id)).toEqual(runsBefore.map((run) => run.id));
    expect(await db.llmCallLog.count({ where: { taskId: mainContinuityTaskId } })).toBe(logsBefore);

    await expect(page.getByTestId('continuity-review-issue-evidence')).toHaveText(mainEvidence);
    await expect(page.getByTestId('continuity-review-attempt-no')).toHaveText('1');
    // 已处置状态由服务端回显：徽标 + 时间，且永远不再出现操作按钮。
    await expect(page.getByTestId('continuity-review-issue-disposition-badge')).toHaveText(
      '已处理',
    );
    await expect(page.getByTestId('continuity-review-issue-disposition-time')).not.toHaveText('');
    await expect(page.locator('[data-testid="continuity-review-panel"] button')).toHaveCount(0);
    expect(await readDispositions(mainIssueId)).toHaveLength(1);
    await expect(page.getByTestId('continuity-review-task-status')).toHaveText('已完成');
    await expect(page.getByTestId('chapter-status')).toHaveText('待定稿');
  });

  test('3. Worker 非重试失败隔离：attemptCount=1、Provider 0 次、「重新读取」只重读同一失败任务', async () => {
    const { workId, fixture } = await seedBoundWork();
    const chapterId = await createChapterInBrowser(
      page,
      workId,
      fixture.chapterNo,
      fixture.outlineTitle,
    );
    await generateCandidate(page);

    // Reviewer 是既有自动任务；先让本轮员跑完，作为"不被连续性失败影响"的基线。
    await page.getByTestId('candidate-preview').first().click();
    await expect(page.getByTestId('candidate-panel')).toBeVisible();
    await expect(page.getByTestId('review-status')).toHaveText('未发现结构性问题', {
      timeout: 60_000,
    });
    const reviewTextBefore = await page.getByTestId('review-status').innerText();

    const draftTask = await latestDraftTask(db, workId, chapterId);
    const candidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { generationTaskId: draftTask.id },
    });
    const contentBefore = candidate.content;
    const wordCountBefore = candidate.wordCount;
    const storyBibleVersionsBefore = await db.storyBibleVersion.count({
      where: { storyBibleId: fixture.storyBibleId },
    });

    // 真实 Worker 侧非重试失败：插入一条标题超 200 字的 Story Bible 节点。
    // prepare 只校验来源存在，Agent 输入 schema 校验失败 → AgentInputInvalidError
    // （WorkflowError、不可重试）：attemptCount=1、Provider 0 次。
    await seedOversizedStoryBibleNodeTitle(db, fixture.storyBibleId);

    await expect(page.getByTestId('continuity-review-enqueue')).toBeVisible();

    const http = trackContinuityRequests(page);
    let enqueued!: ContinuityEnqueueBody;
    try {
      enqueued = await clickEnqueueAndCapturePost();
      await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅失败', {
        timeout: 45_000,
      });
      await expect(page.getByTestId('continuity-review-task-status')).toHaveText('失败');
      await expect(page.getByTestId('continuity-review-task-error-code')).toHaveText(
        'AGENT_INPUT_INVALID',
      );
      // 输入校验失败发生在 run 创建之后：保留一条失败 run，但没有结论 / 问题。
      await expect(page.getByTestId('continuity-review-run-status')).toHaveText('失败');
      await expect(page.getByTestId('continuity-review-run-error-code')).toHaveText(
        'AGENT_INPUT_INVALID',
      );
      await expect(page.getByTestId('continuity-review-run-passed')).toHaveCount(0);
      await expect(page.getByTestId('continuity-review-issue-count')).toHaveText('0');
      await expect(page.getByTestId('continuity-review-issue')).toHaveCount(0);
      await expect(page.getByTestId('continuity-review-enqueue')).toHaveCount(0);
      // 已读到终态失败：出现「重新读取」，且不自动重试。
      await expect(page.getByTestId('continuity-review-reload')).toBeVisible();
      await page.waitForTimeout(3_000);
    } finally {
      http.stop();
    }

    expect(http.entries.filter((entry) => entry.method === 'POST')).toHaveLength(1);

    const task = await db.generationTask.findUniqueOrThrow({ where: { id: enqueued.taskId } });
    expect(task.taskType).toBe(CONTINUITY_TASK_TYPE);
    expect(task.status).toBe('failed');
    expect(task.errorCode).toBe('AGENT_INPUT_INVALID');
    // 非重试失败：只尝试一次，不再进入既有队列重试。
    expect(task.attemptCount).toBe(1);
    const failedRuns = await readContinuityRuns(candidate.id);
    expect(failedRuns).toHaveLength(1);
    const failedRun = failedRuns[0]!;
    expect(failedRun.status).toBe('failed');
    expect(failedRun.errorCode).toBe('AGENT_INPUT_INVALID');
    expect(failedRun.issueCount).toBe(0);
    expect(await readContinuityIssues(failedRun.id)).toHaveLength(0);
    expect(await db.llmCallLog.count({ where: { taskId: enqueued.taskId } })).toBe(0);
    expect(await continuityTaskCount(workId, chapterId)).toBe(1);

    // 终态后不再产生新的尝试 / 运行 / Provider 调用。
    await page.waitForTimeout(1_500);
    const settled = await db.generationTask.findUniqueOrThrow({
      where: { id: enqueued.taskId },
      select: { status: true, attemptCount: true },
    });
    expect(settled.status).toBe('failed');
    expect(settled.attemptCount).toBe(1);
    expect((await readContinuityRuns(candidate.id)).map((run) => run.id)).toEqual([failedRun.id]);
    expect(await db.llmCallLog.count({ where: { taskId: enqueued.taskId } })).toBe(0);
    expect(await continuityTaskCount(workId, chapterId)).toBe(1);

    // 失败只影响本卡：候选正文 / Reviewer / 章节 / 采纳入口都不变。
    const candidateAfter = await db.chapterCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(candidateAfter.content).toBe(contentBefore);
    expect(candidateAfter.wordCount).toBe(wordCountBefore);
    expect(candidateAfter.status).toBe('candidate');
    expect(await db.chapterVersion.count({ where: { chapterId } })).toBe(0);
    expect(
      await db.storyBibleVersion.count({ where: { storyBibleId: fixture.storyBibleId } }),
    ).toBe(storyBibleVersionsBefore);

    await expect(page.getByTestId('review-status')).toHaveText(reviewTextBefore);
    await expect(page.getByTestId('chapter-status')).toHaveText('待定稿');
    await expect(page.getByTestId('candidate-status')).toHaveText('待采纳');
    await expect(page.getByTestId('candidate-word-count')).toHaveText(String(wordCountBefore));
    await expect(page.getByTestId('candidate-adopt')).toBeVisible();

    // 作者显式点击「重新读取」：只发真实 GET，读回同一失败 task / run，
    // 不新建 POST / task / run，也不产生 Provider 调用。
    const reloadHttp = trackContinuityRequests(page);
    try {
      await page.getByTestId('continuity-review-reload').click();
      await expect(page.getByTestId('continuity-review-status')).toHaveText('连续性审阅失败');
      await expect(page.getByTestId('continuity-review-task-status')).toHaveText('失败');
      await page.waitForTimeout(500);
    } finally {
      reloadHttp.stop();
    }
    expect(reloadHttp.entries.filter((entry) => entry.method === 'POST')).toHaveLength(0);
    expect(
      reloadHttp.entries.filter((entry) => entry.method === 'GET' && entry.status === 200).length,
    ).toBeGreaterThan(0);
    const reloadedTask = await db.generationTask.findUniqueOrThrow({
      where: { id: enqueued.taskId },
      select: { status: true, attemptCount: true },
    });
    expect(reloadedTask.status).toBe('failed');
    expect(reloadedTask.attemptCount).toBe(1);
    expect((await readContinuityRuns(candidate.id)).map((run) => run.id)).toEqual([failedRun.id]);
    expect(await db.llmCallLog.count({ where: { taskId: enqueued.taskId } })).toBe(0);
    expect(await continuityTaskCount(workId, chapterId)).toBe(1);
  });
});
