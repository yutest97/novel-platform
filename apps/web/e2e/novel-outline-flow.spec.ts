import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

import { readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-B-C-E：全书 / 分卷 / 章节大纲候选 UI 浏览器 E2E。
 *
 * 运行前置（由六段编排脚本负责）：
 * - 真实 PostgreSQL + next（BASE_URL）；
 * - Worker 使用 `NOVEL_COORDINATOR_MODE=mock-outlines`；
 * - admin-flow.spec.ts 已创建并改密 `e2e-author`（写入 `.e2e-author.json`）。
 *
 * 前半段走真实 web + Worker 的 Concept → World → Characters → Plot →
 * Master → Volume → Chapter 闭环；后半段请求拦截验证 404、局部重试、XSS、
 * 八路可见性、迟到响应、依赖 id + revision、解析拒绝、移动端与按钮门禁。
 */

const FAKE_RUN_ID = '7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a';
const FAKE_CONCEPT_ID = '8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b';
const FAKE_WORLD_ID = '9c9c9c9c-9c9c-4c9c-8c9c-9c9c9c9c9c9c';
const FAKE_CHARACTERS_ID = 'adadadad-adad-4dad-8dad-adadadadadad';
const FAKE_PLOT_ID = 'bebebebe-bebe-4ebe-8ebe-bebebebebebe';
const FAKE_MASTER_ID = 'cfcfcfcf-cfcf-4fcf-8fcf-cfcfcfcfcfcf';
const FAKE_VOLUME_ID = 'd0d0d0d0-d0d0-40d0-80d0-d0d0d0d0d0d0';
const FAKE_CHAPTER_ID = 'e1e1e1e1-e1e1-41e1-81e1-e1e1e1e1e1e1';

type ArtifactStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';

let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.describe('Outline UI @outlines', () => {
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
  }

  async function approvePlot(target: Page): Promise<void> {
    await target.getByTestId('novel-plot-approve').click();
    await expect(target.getByTestId('novel-notice')).toContainText('已批准 Plot 候选');
  }

  async function waitForPendingMaster(target: Page): Promise<void> {
    await expect(target.getByTestId('novel-master-outline-status')).toHaveText(
      '待你确认全书结构候选',
      { timeout: 30_000 },
    );
    await expect(target.getByTestId('novel-master-outline-approve')).toBeVisible();
  }

  async function waitForPendingVolume(target: Page): Promise<void> {
    await expect(target.getByTestId('novel-volume-outline-status')).toHaveText(
      '待你确认分卷结构候选',
      { timeout: 30_000 },
    );
    await expect(target.getByTestId('novel-volume-outline-approve')).toBeVisible();
  }

  async function waitForPendingChapter(target: Page): Promise<void> {
    await expect(target.getByTestId('novel-chapter-outline-status')).toHaveText(
      '待你确认章节结构候选',
      { timeout: 30_000 },
    );
    await expect(target.getByTestId('novel-chapter-outline-approve')).toBeVisible();
  }

  async function waitForCompleted(target: Page): Promise<void> {
    await expect(target.getByTestId('novel-run-status')).toHaveText('已结束', { timeout: 30_000 });
  }

  /** 完成 Concept → Plot 并停在 Master 候选确认。 */
  async function reachPendingMaster(target: Page): Promise<void> {
    await startNovelRun(target, '写一个雾潮悬疑故事，主角是被抹去名字的守灯人。');
    await waitForPendingConcept(target);
    await approveConcept(target);
    await waitForPendingWorld(target);
    await approveWorld(target);
    await waitForPendingCharacters(target);
    await approveCharacters(target);
    await waitForPendingPlot(target);
    await approvePlot(target);
    await waitForPendingMaster(target);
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
      currentGoal: '确认章节结构候选',
      decisionSummary: '',
      question: null,
      options: [],
      stepCount: 7,
      createdAt: '2026-11-10T00:00:00.000Z',
      updatedAt: '2026-11-10T00:00:00.000Z',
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
      decision: { value: 'approved', decidedAt: '2026-11-10T00:00:00.000Z' },
    };
  }

  function worldArtifact(): Record<string, unknown> {
    return {
      artifactId: FAKE_WORLD_ID,
      runId: FAKE_RUN_ID,
      status: 'approved',
      currentRevision: 1,
      revisionNo: 1,
      schemaVersion: 'world@1.0.0',
      content: {
        overview: '雾潮每隔十九年漫过归墟海岸，盐雾会抹去人对名字的记忆。',
        coreRules: ['灯火必须由守灯人亲手点燃', '被盐雾抹去的名字不能重写', '航道只在退潮时可通航'],
        locations: ['归墟港', '长夜灯塔', '盐雾旧城'],
        factions: ['守灯人议会', '归墟商盟'],
        history: '十九年前的雾潮吞没了旧港。',
        constraints: ['突破规则必须付出记忆代价', '势力结盟必须有抵押', '通行受潮汐限制'],
        openQuestions: ['守灯人议会隐瞒了哪一段航路？'],
      },
      sourceAgent: 'novel.world',
      sourceAgentVersion: '1.0.0',
      conceptArtifactId: FAKE_CONCEPT_ID,
      conceptRevisionNo: 1,
      decision: { value: 'approved', decidedAt: '2026-11-10T00:00:00.000Z' },
    };
  }

  function charactersArtifact(): Record<string, unknown> {
    const character = (key: string, name: string, role: string): Record<string, unknown> => ({
      characterKey: key,
      name,
      role,
      identity: `${name}的身份。`,
      appearance: `${name}的外貌。`,
      personality: ['克制', '固执'],
      coreGoal: `${name}的目标。`,
      motivation: `${name}的动机。`,
      innerConflict: `${name}的内在冲突。`,
      secret: null,
      growthArc: `${name}的成长。`,
      relationships: [],
    });
    return {
      artifactId: FAKE_CHARACTERS_ID,
      runId: FAKE_RUN_ID,
      status: 'approved',
      currentRevision: 1,
      revisionNo: 1,
      schemaVersion: 'characters@1.0.0',
      content: {
        characters: [
          character('shen-yan', '沈砚', 'protagonist'),
          character('gu-heng', '顾衡', 'antagonist'),
        ],
      },
      sourceAgent: 'novel.characters',
      sourceAgentVersion: '1.0.0',
      worldArtifactId: FAKE_WORLD_ID,
      worldRevisionNo: 1,
      decision: { value: 'approved', decidedAt: '2026-11-10T00:00:00.000Z' },
    };
  }

  function plotContent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
          characterKeys: ['shen-yan'],
          intendedChange: '主角失去中立位置，必须承担取舍。',
        },
      ],
      climax: '雾潮抵达前夜，主角在灯塔顶层同时面对真相与同伴的性命。',
      resolution: '主角公开部分真相并保留一条可控航路。',
      subplots: [],
      foreshadowing: [],
      openQuestions: ['旧港被放弃的真正原因是否需要留到最后才揭晓？'],
      ...overrides,
    };
  }

  function plotArtifact(
    overrides: {
      status?: ArtifactStatus;
      revisionNo?: number;
      content?: Record<string, unknown>;
    } = {},
  ): Record<string, unknown> {
    const status = overrides.status ?? 'approved';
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
      charactersRevisionNo: 1,
      decision:
        status === 'approved'
          ? { value: 'approved', decidedAt: '2026-11-10T00:00:00.000Z' }
          : status === 'rejected'
            ? { value: 'rejected', decidedAt: '2026-11-10T00:00:00.000Z' }
            : null,
    };
  }

  function decisionOf(status: ArtifactStatus): Record<string, unknown> | null {
    if (status === 'approved') {
      return { value: 'approved', decidedAt: '2026-11-10T00:00:00.000Z' };
    }
    if (status === 'rejected') {
      return { value: 'rejected', decidedAt: '2026-11-10T00:00:00.000Z' };
    }
    return null;
  }

  function masterContent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      title: '雾潮守灯人',
      logline: '一名守灯人必须在雾潮回归前决定：公开被抹去的旧航路，还是继续用沉默维持秩序。',
      themes: ['记忆与遗忘', '秩序与真相'],
      centralQuestion: '当真相会摧毁仅存的秩序时，谁有资格决定遗忘？',
      characterArcs: [
        {
          characterKey: 'shen-yan',
          startingState: '只相信灯链与规程。',
          desire: '守住旧港最后一条安全航路。',
          turningPoint: '发现旧日志与失踪领航队的真相。',
          endingState: '公开部分真相并承担代价。',
        },
        {
          characterKey: 'gu-heng',
          startingState: '以利益与秩序为先。',
          desire: '保住商盟与港口的稳定。',
          turningPoint: '铜戒物证出现，被迫站队。',
          endingState: '成为新航路秩序的共同担保人。',
        },
      ],
      acts: [
        {
          ordinal: 1,
          title: '雾潮提前',
          purpose: '建立守灯人的日常与雾潮迫近的压力。',
          conflict: '旧航路失效的速度超出预期。',
          turningPoint: '守灯人确认雾潮提前了一个季节。',
          outcome: '旧港进入紧急状态。',
        },
        {
          ordinal: 2,
          title: '旧日志现身',
          purpose: '让旧航路真相浮出水面。',
          conflict: '日志指向十九年前的失踪领航队。',
          turningPoint: '铜戒与日志互相印证。',
          outcome: '主角失去中立位置。',
        },
        {
          ordinal: 3,
          title: '灯链断裂',
          purpose: '把高层冲突压缩为一次不可逆的取舍。',
          conflict: '雾潮抵达前夜只能保存一段记忆。',
          turningPoint: '主角同时面对真相与同伴性命。',
          outcome: '主角公开部分真相并保留一条航路。',
        },
      ],
      ending: '旧港以不完整但可运行的航路继续存在。',
      openQuestions: ['旧港被放弃的真正原因是否需要保留到最后？'],
      ...overrides,
    };
  }

  function masterOutlineArtifact(
    overrides: {
      status?: ArtifactStatus;
      revisionNo?: number;
      content?: Record<string, unknown>;
      plotRevisionNo?: number;
    } = {},
  ): Record<string, unknown> {
    const status = overrides.status ?? 'pending_approval';
    const revisionNo = overrides.revisionNo ?? 1;
    return {
      artifactId: FAKE_MASTER_ID,
      runId: FAKE_RUN_ID,
      status,
      currentRevision: revisionNo,
      revisionNo,
      schemaVersion: 'master_outline@1.0.0',
      content: masterContent(overrides.content),
      sourceAgent: 'novel.outline.master',
      sourceAgentVersion: '1.0.0',
      plotArtifactId: FAKE_PLOT_ID,
      plotRevisionNo: overrides.plotRevisionNo ?? 1,
      decision: decisionOf(status),
    };
  }

  function volumeContent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      overview: '全书分两卷推进：从秩序守成到不可逆的取舍。',
      volumes: [
        {
          ordinal: 1,
          title: '雾潮初起',
          purpose: '建立旧港秩序与守灯人的日常。',
          coreConflict: '旧航路失效的速度超出预期。',
          escalation: '各方对航路失效的解释冲突升级。',
          climax: '守灯人确认雾潮提前了一个季节。',
          outcome: '旧港进入紧急状态。',
          characterKeys: ['shen-yan', 'gu-heng'],
        },
        {
          ordinal: 2,
          title: '灯链断夜',
          purpose: '把高层冲突压缩为一次不可逆的取舍。',
          coreConflict: '雾潮抵达前夜只能保存一段记忆。',
          escalation: '各方在同一夜被迫表态。',
          climax: '主角同时面对航路真相与同伴性命。',
          outcome: '主角公开部分真相并保留一条航路。',
          characterKeys: ['shen-yan'],
        },
      ],
      openQuestions: ['被放弃的记忆是否应在后续以间接方式回收？'],
      ...overrides,
    };
  }

  function volumeOutlineArtifact(
    overrides: {
      status?: ArtifactStatus;
      revisionNo?: number;
      content?: Record<string, unknown>;
      masterRevisionNo?: number;
    } = {},
  ): Record<string, unknown> {
    const status = overrides.status ?? 'pending_approval';
    const revisionNo = overrides.revisionNo ?? 1;
    return {
      artifactId: FAKE_VOLUME_ID,
      runId: FAKE_RUN_ID,
      status,
      currentRevision: revisionNo,
      revisionNo,
      schemaVersion: 'volume_outline@1.0.0',
      content: volumeContent(overrides.content),
      sourceAgent: 'novel.outline.volume',
      sourceAgentVersion: '1.0.0',
      masterOutlineArtifactId: FAKE_MASTER_ID,
      masterOutlineRevisionNo: overrides.masterRevisionNo ?? 1,
      decision: decisionOf(status),
    };
  }

  function chapterContent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      overview: '两卷共三章，逐层推进封港与点名之夜。',
      volumes: [
        {
          volumeOrdinal: 1,
          chapters: [
            {
              chapterNo: 1,
              title: '第1章 雾灯下的约定',
              goal: '在旧港日常中确立临时同盟。',
              coreConflict: '规程要求上报，经验要求先完成观测。',
              scenes: [
                {
                  ordinal: 1,
                  goal: '在例行巡灯中确认雾潮异常。',
                  conflict: '上报时限与观测窗口冲突。',
                  outcome: '主角留下一条未上报的记录。',
                },
                {
                  ordinal: 2,
                  goal: '与守灯人交换情报。',
                  conflict: '同盟意味着共同承担失职风险。',
                  outcome: '双方约定互相通报。',
                },
              ],
              outcome: '主角第一次主动偏离规程。',
              foreshadowing: ['雾潮记录缺失的一页'],
              characterKeys: ['shen-yan', 'gu-heng'],
            },
            {
              chapterNo: 2,
              title: '第2章 被改写的航路',
              goal: '让旧航路失效成为可验证的事实。',
              coreConflict: '商盟与守灯人给出相反解释。',
              scenes: [
                {
                  ordinal: 1,
                  goal: '复测旧航路方位。',
                  conflict: '复测结果与官方海图不符。',
                  outcome: '主角确认航路被改写。',
                },
              ],
              outcome: '旧航路真相被确认但暂时无法公开。',
              foreshadowing: [],
              characterKeys: ['shen-yan'],
            },
          ],
        },
        {
          volumeOrdinal: 2,
          chapters: [
            {
              chapterNo: 3,
              title: '第3章 灯链断夜',
              goal: '把高层冲突压缩为一次取舍。',
              coreConflict: '只能保存一段记忆与一条航路。',
              scenes: [
                {
                  ordinal: 1,
                  goal: '在雾潮抵达前修复灯链。',
                  conflict: '修复材料只够维持一夜。',
                  outcome: '灯链短暂恢复。',
                },
              ],
              outcome: '主角付出失去一个名字的代价。',
              foreshadowing: ['被放弃的那段记忆'],
              characterKeys: ['shen-yan', 'gu-heng'],
            },
          ],
        },
      ],
      openQuestions: ['灯链断夜的取舍是否需要保留到下一卷？'],
      ...overrides,
    };
  }

  function chapterOutlineArtifact(
    overrides: {
      status?: ArtifactStatus;
      revisionNo?: number;
      content?: Record<string, unknown>;
      volumeRevisionNo?: number;
    } = {},
  ): Record<string, unknown> {
    const status = overrides.status ?? 'pending_approval';
    const revisionNo = overrides.revisionNo ?? 1;
    return {
      artifactId: FAKE_CHAPTER_ID,
      runId: FAKE_RUN_ID,
      status,
      currentRevision: revisionNo,
      revisionNo,
      schemaVersion: 'chapter_outline@1.0.0',
      content: chapterContent(overrides.content),
      sourceAgent: 'novel.outline.chapter',
      sourceAgentVersion: '1.0.0',
      volumeOutlineArtifactId: FAKE_VOLUME_ID,
      volumeOutlineRevisionNo: overrides.volumeRevisionNo ?? 1,
      decision: decisionOf(status),
    };
  }

  function decisionResult(artifactId: string, decision: 'approved' | 'rejected'): unknown {
    return {
      artifactId,
      runId: FAKE_RUN_ID,
      revisionNo: 1,
      decision,
      status: decision,
      decidedAt: '2026-11-10T00:00:00.000Z',
      runVersion: 4,
      deduplicated: false,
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

  /** 只拦截 run / concept / world / characters / plot / master / volume / chapter / decision。 */
  function outlineRoute(
    route: Route,
    handlers: {
      readonly run?: () => Promise<void> | void;
      readonly concept?: () => Promise<void> | void;
      readonly world?: () => Promise<void> | void;
      readonly characters?: () => Promise<void> | void;
      readonly plot?: () => Promise<void> | void;
      readonly master?: () => Promise<void> | void;
      readonly volume?: () => Promise<void> | void;
      readonly chapter?: () => Promise<void> | void;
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
    if (request.method() === 'GET' && url.pathname.endsWith('/artifacts/master-outline')) {
      void (handlers.master?.() ?? route.continue());
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith('/artifacts/volume-outline')) {
      void (handlers.volume?.() ?? route.continue());
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith('/artifacts/chapter-outline')) {
      void (handlers.chapter?.() ?? route.continue());
      return;
    }
    if (request.method() === 'GET') {
      void (handlers.run?.() ?? route.continue());
      return;
    }
    void route.continue();
  }

  /** fake 页面通用链：Concept / World / Characters / Plot 已批准，三级大纲默认 pending。 */
  function fakeOutlineChain(
    route: Route,
    handlers: {
      readonly master?: () => Promise<void> | void;
      readonly volume?: () => Promise<void> | void;
      readonly chapter?: () => Promise<void> | void;
      readonly decision?: () => Promise<void> | void;
      readonly run?: () => Promise<void> | void;
      readonly counts?: Record<string, number>;
    } = {},
  ): void {
    const counts = handlers.counts;
    const bump = (key: string): void => {
      if (counts !== undefined) {
        counts[key] = (counts[key] ?? 0) + 1;
      }
    };
    outlineRoute(route, {
      run: () => {
        bump('run');
        return handlers.run?.() ?? fulfillJson(route, 200, runView());
      },
      concept: () => {
        bump('concept');
        return fulfillJson(route, 200, conceptArtifact());
      },
      world: () => {
        bump('world');
        return fulfillJson(route, 200, worldArtifact());
      },
      characters: () => {
        bump('characters');
        return fulfillJson(route, 200, charactersArtifact());
      },
      plot: () => {
        bump('plot');
        return fulfillJson(route, 200, plotArtifact());
      },
      master: () => {
        bump('master');
        return handlers.master?.() ?? fulfillJson(route, 200, masterOutlineArtifact());
      },
      volume: () => {
        bump('volume');
        return handlers.volume?.() ?? fulfillJson(route, 200, volumeOutlineArtifact());
      },
      chapter: () => {
        bump('chapter');
        return handlers.chapter?.() ?? fulfillJson(route, 200, chapterOutlineArtifact());
      },
      decision: () => {
        bump('decision');
        return handlers.decision?.() ?? defaultDecision(route);
      },
    });
  }

  function defaultDecision(route: Route): Promise<void> | void {
    const url = new URL(route.request().url());
    const segments = url.pathname.split('/');
    const artifactId = segments[segments.length - 2] ?? FAKE_MASTER_ID;
    const body = JSON.parse(route.request().postData() ?? '{}') as { decision?: string };
    const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
    return fulfillJson(route, 200, decisionResult(artifactId, decision));
  }

  /* ------------------------------------------------ 真实 Worker 闭环 */

  test('Master → Volume → Chapter 完整展示 → 逐层批准 → 结束', async () => {
    await reachPendingMaster(page);

    await expect(page.getByTestId('novel-master-outline-title')).toHaveText('雾潮守灯人');
    await expect(page.getByTestId('novel-master-outline-provenance')).toHaveText('基于剧情版本 v1');
    await expect(page.getByTestId('novel-master-outline-version')).toHaveText(
      '版本 v1 · revision 1',
    );
    await expect(page.getByTestId('novel-master-outline-theme')).toHaveCount(3);
    await expect(page.getByTestId('novel-master-outline-act')).toHaveCount(3);
    await expect(page.getByTestId('novel-master-outline-character-arc')).toHaveCount(3);
    await expect(page.getByTestId('novel-master-outline-act-title').nth(0)).toHaveText('雾潮提前');

    await page.getByTestId('novel-master-outline-approve').click();
    await expect(page.getByTestId('novel-notice')).toContainText('已批准全书结构候选');
    await waitForPendingVolume(page);

    await expect(page.getByTestId('novel-volume-outline-provenance')).toHaveText(
      '基于全书结构版本 v1',
    );
    await expect(page.getByTestId('novel-volume-outline-volume')).toHaveCount(3);
    await expect(page.getByTestId('novel-volume-outline-volume-title').nth(0)).toHaveText(
      '雾潮初起',
    );

    await page.getByTestId('novel-volume-outline-approve').click();
    await expect(page.getByTestId('novel-notice')).toContainText('已批准分卷结构候选');
    await waitForPendingChapter(page);

    await expect(page.getByTestId('novel-chapter-outline-provenance')).toHaveText(
      '基于分卷结构版本 v1',
    );
    await expect(page.getByTestId('novel-chapter-outline-volume')).toHaveCount(3);
    await expect(page.getByTestId('novel-chapter-outline-chapter')).toHaveCount(9);
    await expect(page.getByTestId('novel-chapter-outline-chapter-title').nth(0)).toHaveText(
      '第1章 雾灯下的约定',
    );
    await expect(page.getByTestId('novel-chapter-outline-chapter-no').nth(8)).toHaveText('第 9 章');

    await page.getByTestId('novel-chapter-outline-approve').click();
    await expect(page.getByTestId('novel-notice')).toContainText('已批准章节结构候选');
    await waitForCompleted(page);
  });

  test('退回 Master → revision 2 → Volume 依赖 v2', async () => {
    await reachPendingMaster(page);

    await page.getByTestId('novel-master-outline-reject').click();
    await expect(page.getByTestId('novel-notice')).toContainText('等待重新生成');
    await expect(page.getByTestId('novel-master-outline-version')).toHaveText(
      '版本 v2 · revision 2',
      { timeout: 30_000 },
    );
    await waitForPendingMaster(page);

    await page.getByTestId('novel-master-outline-approve').click();
    await waitForPendingVolume(page);
    await expect(page.getByTestId('novel-volume-outline-provenance')).toHaveText(
      '基于全书结构版本 v2',
    );

    await page.getByTestId('novel-volume-outline-approve').click();
    await waitForPendingChapter(page);
    await page.getByTestId('novel-chapter-outline-approve').click();
    await waitForCompleted(page);
  });

  test('退回 Volume → revision 2 → Chapter 依赖 v2', async () => {
    await startNovelRun(page, '写一个旧港航路被改写的悬疑故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await approveWorld(page);
    await waitForPendingCharacters(page);
    await approveCharacters(page);
    await waitForPendingPlot(page);
    await approvePlot(page);
    await waitForPendingMaster(page);
    await page.getByTestId('novel-master-outline-approve').click();
    await waitForPendingVolume(page);

    await page.getByTestId('novel-volume-outline-reject').click();
    await expect(page.getByTestId('novel-notice')).toContainText('等待重新生成');
    await expect(page.getByTestId('novel-volume-outline-version')).toHaveText(
      '版本 v2 · revision 2',
      { timeout: 30_000 },
    );
    await waitForPendingVolume(page);
    await page.getByTestId('novel-volume-outline-approve').click();
    await waitForPendingChapter(page);
    await expect(page.getByTestId('novel-chapter-outline-provenance')).toHaveText(
      '基于分卷结构版本 v2',
    );

    await page.getByTestId('novel-chapter-outline-approve').click();
    await waitForCompleted(page);
  });

  test('退回 Chapter → revision 2 → 再批准 → 结束', async () => {
    await startNovelRun(page, '写一个灯塔守夜人与旧航路的悬疑故事。');
    await waitForPendingConcept(page);
    await approveConcept(page);
    await waitForPendingWorld(page);
    await approveWorld(page);
    await waitForPendingCharacters(page);
    await approveCharacters(page);
    await waitForPendingPlot(page);
    await approvePlot(page);
    await waitForPendingMaster(page);
    await page.getByTestId('novel-master-outline-approve').click();
    await waitForPendingVolume(page);
    await page.getByTestId('novel-volume-outline-approve').click();
    await waitForPendingChapter(page);

    await page.getByTestId('novel-chapter-outline-reject').click();
    await expect(page.getByTestId('novel-notice')).toContainText('等待重新生成');
    await expect(page.getByTestId('novel-chapter-outline-version')).toHaveText(
      '版本 v2 · revision 2',
      { timeout: 30_000 },
    );
    await waitForPendingChapter(page);
    await page.getByTestId('novel-chapter-outline-approve').click();
    await waitForCompleted(page);
  });

  /* ------------------------------------------------ 决策并发 / 冲突 */

  test('同一大纲候选双击 / 同时点两个按钮只发一个 decision 请求', async () => {
    let decisionPosts = 0;
    await page.route('**/api/novel-runs/**', (route) =>
      outlineRoute(route, {
        run: () => fulfillJson(route, 200, runView()),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => fulfillJson(route, 200, charactersArtifact()),
        plot: () => fulfillJson(route, 200, plotArtifact()),
        master: () => fulfillJson(route, 200, masterOutlineArtifact()),
        volume: () => fulfillJson(route, 200, volumeOutlineArtifact()),
        chapter: () => fulfillJson(route, 200, chapterOutlineArtifact()),
        decision: () => {
          decisionPosts += 1;
          setTimeout(() => {
            void fulfillJson(route, 409, { error: { code: 'NOVEL_ARTIFACT_VERSION_CONFLICT' } });
          }, 500);
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await waitForPendingMaster(page);

    await page.evaluate(() => {
      const approve = document.querySelector<HTMLButtonElement>(
        '[data-testid="novel-master-outline-approve"]',
      );
      const reject = document.querySelector<HTMLButtonElement>(
        '[data-testid="novel-master-outline-reject"]',
      );
      approve?.click();
      reject?.click();
    });

    await expect.poll(() => decisionPosts, { timeout: 10_000 }).toBe(1);
    await expect(page.getByTestId('novel-master-outline-decision-error')).toBeVisible();
  });

  test('409 / stale 后重读八路，再批准成功', async () => {
    const counts: Record<string, number> = {};
    let decisionPosts = 0;
    await page.route('**/api/novel-runs/**', (route) =>
      fakeOutlineChain(route, {
        counts,
        master: () => fulfillJson(route, 200, masterOutlineArtifact({ status: 'approved' })),
        volume: () => fulfillJson(route, 200, volumeOutlineArtifact({ status: 'approved' })),
        decision: () => {
          decisionPosts += 1;
          if (decisionPosts === 1) {
            return fulfillJson(route, 409, { error: { code: 'NOVEL_ARTIFACT_DECISION_STALE' } });
          }
          return defaultDecision(route);
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await waitForPendingChapter(page);
    const before = { ...counts };

    await page.getByTestId('novel-chapter-outline-approve').click();
    await expect(page.getByTestId('novel-chapter-outline-decision-error')).toContainText(
      '当前版本',
    );
    for (const key of [
      'run',
      'concept',
      'world',
      'characters',
      'plot',
      'master',
      'volume',
      'chapter',
    ]) {
      await expect
        .poll(() => counts[key] ?? 0, { timeout: 10_000 })
        .toBeGreaterThan(before[key] ?? 0);
    }

    await expect(page.getByTestId('novel-chapter-outline-approve')).toBeEnabled();
    await page.getByTestId('novel-chapter-outline-approve').click();
    await expect.poll(() => decisionPosts, { timeout: 10_000 }).toBe(2);
    await expect(page.getByTestId('novel-chapter-outline-decision-error')).toHaveCount(0);
  });

  /* ------------------------------------------------ 信息态 / 局部错误 */

  test('没有 Master 候选时显示 404 信息态且不请求下游', async () => {
    const counts: Record<string, number> = {};
    await page.route('**/api/novel-runs/**', (route) =>
      fakeOutlineChain(route, {
        counts,
        master: () => fulfillJson(route, 404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' } }),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-master-outline-empty')).toHaveText('还没有全书结构候选');
    await expect(page.getByTestId('novel-master-outline-error')).toHaveCount(0);
    await expect(page.getByTestId('novel-master-outline-approve')).toHaveCount(0);
    await expect(page.getByTestId('novel-volume-outline-card')).toHaveCount(0);
    await expect(page.getByTestId('novel-chapter-outline-card')).toHaveCount(0);
    expect(counts.volume ?? 0).toBe(0);
    expect(counts.chapter ?? 0).toBe(0);
  });

  test('读取失败不清空大纲候选：保留内容并显示局部重试', async () => {
    let failing = false;
    await page.route('**/api/novel-runs/**', (route) =>
      fakeOutlineChain(route, {
        master: () => {
          if (failing) {
            return fulfillJson(route, 500, { error: { code: 'INTERNAL_ERROR' } });
          }
          return fulfillJson(route, 200, masterOutlineArtifact());
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-master-outline-title')).not.toBeEmpty();
    const shownTitle = await page.getByTestId('novel-master-outline-title').textContent();

    failing = true;
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByTestId('novel-master-outline-error')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('novel-master-outline-detail')).toBeVisible();
    await expect(page.getByTestId('novel-master-outline-title')).toHaveText(shownTitle ?? '');

    failing = false;
    await page.getByTestId('novel-master-outline-retry').click();
    await expect(page.getByTestId('novel-master-outline-error')).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(page.getByTestId('novel-master-outline-title')).toHaveText(shownTitle ?? '');
  });

  /* ------------------------------------------------ 安全 / 生命周期 */

  test('大纲字段按纯文本渲染：script / img onerror 只显示原文', async () => {
    const scriptText = '<script>window.__xss = 1;</script>';
    const imageText = '<img src=x onerror="window.__xss = 2">';
    await page.route('**/api/novel-runs/**', (route) =>
      fakeOutlineChain(route, {
        master: () =>
          fulfillJson(
            route,
            200,
            masterOutlineArtifact({
              content: {
                title: scriptText,
                logline: imageText,
                themes: [scriptText],
                centralQuestion: imageText,
                acts: [
                  {
                    ordinal: 1,
                    title: imageText,
                    purpose: scriptText,
                    conflict: imageText,
                    turningPoint: scriptText,
                    outcome: imageText,
                  },
                  {
                    ordinal: 2,
                    title: '第二幕',
                    purpose: '目的二',
                    conflict: '冲突二',
                    turningPoint: '转折二',
                    outcome: '结果二',
                  },
                  {
                    ordinal: 3,
                    title: '第三幕',
                    purpose: '目的三',
                    conflict: '冲突三',
                    turningPoint: '转折三',
                    outcome: '结果三',
                  },
                ],
              },
            }),
          ),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-master-outline-title')).toHaveText(scriptText);
    await expect(page.getByTestId('novel-master-outline-logline')).toHaveText(imageText);
    await expect(page.getByTestId('novel-master-outline-theme').nth(0)).toHaveText(scriptText);
    await expect(page.getByTestId('novel-master-outline-act-title').nth(0)).toHaveText(imageText);

    expect(await page.locator('img[src="x"]').count()).toBe(0);
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
  });

  test('页面隐藏时暂停八路，恢复可见立即刷新', async () => {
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

    const counts: Record<string, number> = {};
    await hiddenPage.route('**/api/novel-runs/**', (route) =>
      fakeOutlineChain(route, {
        counts,
        run: () => fulfillJson(route, 200, runView({ status: 'running' })),
        master: () => fulfillJson(route, 200, masterOutlineArtifact({ status: 'approved' })),
        volume: () => fulfillJson(route, 200, volumeOutlineArtifact({ status: 'approved' })),
        chapter: () => fulfillJson(route, 200, chapterOutlineArtifact({ status: 'approved' })),
      }),
    );

    const setVisibility = async (state: 'visible' | 'hidden'): Promise<void> => {
      await hiddenPage.evaluate((next) => {
        (window as unknown as { __setVisibility: (value: string) => void }).__setVisibility(next);
      }, state);
    };

    const keys = [
      'run',
      'concept',
      'world',
      'characters',
      'plot',
      'master',
      'volume',
      'chapter',
    ] as const;

    try {
      await hiddenPage.goto(`/novel-runs/${FAKE_RUN_ID}`);
      await sleep(1_500);
      for (const key of keys) {
        expect(counts[key] ?? 0).toBe(0);
      }

      await setVisibility('visible');
      for (const key of keys) {
        await expect.poll(() => counts[key] ?? 0, { timeout: 10_000 }).toBeGreaterThan(0);
      }

      await setVisibility('hidden');
      const before = { ...counts };
      await sleep(2_200);
      for (const key of keys) {
        expect(counts[key] ?? 0).toBe(before[key] ?? 0);
      }

      await setVisibility('visible');
      for (const key of keys) {
        await expect
          .poll(() => counts[key] ?? 0, { timeout: 10_000 })
          .toBeGreaterThan(before[key] ?? 0);
      }
    } finally {
      await hiddenPage.close();
    }
  });

  test('迟到旧 Master / run 响应晚返回不覆盖新状态', async () => {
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
    let masterGets = 0;
    await latePage.route('**/api/novel-runs/**', (route) =>
      outlineRoute(route, {
        run: async () => {
          runGets += 1;
          if (runGets === 1) {
            return fulfillJson(
              route,
              200,
              runView({ status: 'waiting_approval', version: 1, currentGoal: '初始目标' }),
            );
          }
          if (runGets === 2) {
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
        plot: () => fulfillJson(route, 200, plotArtifact()),
        master: async () => {
          masterGets += 1;
          if (masterGets === 1) {
            await sleep(3_000);
            return fulfillJson(
              route,
              200,
              masterOutlineArtifact({ content: { title: '旧版全书结构' } }),
            );
          }
          if (masterGets === 2) {
            return fulfillJson(
              route,
              200,
              masterOutlineArtifact({ revisionNo: 2, content: { title: '新版全书结构' } }),
            );
          }
          return fulfillJson(
            route,
            200,
            masterOutlineArtifact({ revisionNo: 2, content: { title: '新版全书结构' } }),
          );
        },
        volume: () => fulfillJson(route, 404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' } }),
        chapter: () => fulfillJson(route, 404, { error: { code: 'NOVEL_ARTIFACT_NOT_FOUND' } }),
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
      await expect.poll(() => masterGets, { timeout: 10_000 }).toBe(1);
      await setVisibility('hidden');
      await setVisibility('visible');
      await expect.poll(() => masterGets, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
      await expect(latePage.getByTestId('novel-master-outline-title')).toHaveText('新版全书结构');
      await expect.poll(() => runGets, { timeout: 10_000 }).toBe(2);
      await setVisibility('hidden');
      await setVisibility('visible');
      await expect.poll(() => runGets, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
      await expect(latePage.getByTestId('novel-current-goal')).toHaveText('新目标');

      await setVisibility('hidden');
      await sleep(3_400);
      await expect(latePage.getByTestId('novel-master-outline-title')).toHaveText('新版全书结构');
      await expect(latePage.getByTestId('novel-current-goal')).toHaveText('新目标');
    } finally {
      await latePage.close();
    }
  });

  test('Plot 未批准时不请求、不展示 Master', async () => {
    const counts: Record<string, number> = {};
    await page.route('**/api/novel-runs/**', (route) =>
      outlineRoute(route, {
        run: () => fulfillJson(route, 200, runView()),
        concept: () => fulfillJson(route, 200, conceptArtifact()),
        world: () => fulfillJson(route, 200, worldArtifact()),
        characters: () => fulfillJson(route, 200, charactersArtifact()),
        plot: () => {
          counts.plot = (counts.plot ?? 0) + 1;
          return fulfillJson(route, 200, plotArtifact({ status: 'pending_approval' }));
        },
        master: () => {
          counts.master = (counts.master ?? 0) + 1;
          return fulfillJson(route, 200, masterOutlineArtifact());
        },
        volume: () => {
          counts.volume = (counts.volume ?? 0) + 1;
          return fulfillJson(route, 200, volumeOutlineArtifact());
        },
        chapter: () => {
          counts.chapter = (counts.chapter ?? 0) + 1;
          return fulfillJson(route, 200, chapterOutlineArtifact());
        },
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-plot-status')).toHaveText('待你确认 Plot 候选');
    await sleep(1_500);
    expect(counts.master ?? 0).toBe(0);
    expect(counts.volume ?? 0).toBe(0);
    expect(counts.chapter ?? 0).toBe(0);
    await expect(page.getByTestId('novel-master-outline-card')).toHaveCount(0);
    await expect(page.getByTestId('novel-volume-outline-card')).toHaveCount(0);
    await expect(page.getByTestId('novel-chapter-outline-card')).toHaveCount(0);
  });

  test('大纲批准 / 退回按钮只在正确 run + artifact 状态出现', async () => {
    await page.route('**/api/novel-runs/**', (route) =>
      fakeOutlineChain(route, {
        run: () => fulfillJson(route, 200, runView({ status: 'waiting_user' })),
        master: () => fulfillJson(route, 200, masterOutlineArtifact({ status: 'approved' })),
        volume: () =>
          fulfillJson(route, 200, volumeOutlineArtifact({ status: 'pending_approval' })),
        chapter: () =>
          fulfillJson(route, 200, chapterOutlineArtifact({ status: 'pending_approval' })),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-master-outline-status')).toHaveText('全书结构候选已确认');
    // Master 已批准：Volume 卡出现，但 run 不在 waiting_approval。
    await expect(page.getByTestId('novel-volume-outline-awaiting-run')).toBeVisible();
    await expect(page.getByTestId('novel-volume-outline-approve')).toHaveCount(0);
    await expect(page.getByTestId('novel-volume-outline-reject')).toHaveCount(0);
    await expect(page.getByTestId('novel-chapter-outline-approve')).toHaveCount(0);
  });

  test('依赖 id + revision 不匹配时不展示候选', async () => {
    await page.route('**/api/novel-runs/**', (route) =>
      fakeOutlineChain(route, {
        master: () => fulfillJson(route, 200, masterOutlineArtifact({ plotRevisionNo: 2 })),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-master-outline-empty')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('novel-master-outline-detail')).toHaveCount(0);
    await expect(page.getByTestId('novel-volume-outline-card')).toHaveCount(0);
    await expect(page.getByTestId('novel-chapter-outline-card')).toHaveCount(0);
  });

  test('非法 scene ordinal / 未知字段被 parser 拒绝，不渲染详情', async () => {
    const content = chapterContent();
    const volumes = content['volumes'] as {
      volumeOrdinal: number;
      chapters: { scenes: { ordinal: number }[] }[];
    }[];
    const firstChapter = volumes[0]?.chapters[0];
    if (firstChapter !== undefined) {
      firstChapter.scenes = firstChapter.scenes.map((scene, index) => ({
        ...scene,
        ordinal: index + 2,
      }));
    }
    await page.route('**/api/novel-runs/**', (route) =>
      fakeOutlineChain(route, {
        master: () => fulfillJson(route, 200, masterOutlineArtifact({ status: 'approved' })),
        volume: () => fulfillJson(route, 200, volumeOutlineArtifact({ status: 'approved' })),
        chapter: () =>
          fulfillJson(route, 200, { ...chapterOutlineArtifact(), content, extra: true }),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-chapter-outline-error')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('novel-chapter-outline-detail')).toHaveCount(0);
    await expect(page.getByTestId('novel-chapter-outline-approve')).toHaveCount(0);
  });

  test('移动端窄屏不产生横向溢出', async () => {
    const mobilePage = await context.newPage();
    await mobilePage.setViewportSize({ width: 390, height: 844 });
    await mobilePage.route('**/api/novel-runs/**', (route) =>
      fakeOutlineChain(route, {
        master: () => fulfillJson(route, 200, masterOutlineArtifact({ status: 'approved' })),
        volume: () => fulfillJson(route, 200, volumeOutlineArtifact({ status: 'approved' })),
        chapter: () =>
          fulfillJson(route, 200, chapterOutlineArtifact({ status: 'pending_approval' })),
      }),
    );

    try {
      await mobilePage.goto(`/novel-runs/${FAKE_RUN_ID}`);
      await expect(mobilePage.getByTestId('novel-chapter-outline-detail')).toBeVisible();
      const metrics = await mobilePage.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
    } finally {
      await mobilePage.close();
    }
  });

  test('页面不泄漏口令 / 邮箱 / Cookie / token / prompt / provider', async () => {
    const credentials = readAuthorCredentials();
    await page.route('**/api/novel-runs/**', (route) =>
      fakeOutlineChain(route, {
        master: () => fulfillJson(route, 200, masterOutlineArtifact({ status: 'approved' })),
        volume: () => fulfillJson(route, 200, volumeOutlineArtifact({ status: 'approved' })),
        chapter: () =>
          fulfillJson(route, 200, chapterOutlineArtifact({ status: 'pending_approval' })),
      }),
    );

    await page.goto(`/novel-runs/${FAKE_RUN_ID}`);
    await expect(page.getByTestId('novel-chapter-outline-detail')).toBeVisible();
    const text = await page.locator('body').innerText();
    expect(text).not.toContain(credentials.password);
    expect(text).not.toContain(credentials.email);
    expect(text).not.toMatch(/mock-(outlines|master|volume|chapter)/);
    expect(text).not.toMatch(/Bearer\s/i);
    expect(text).not.toMatch(/api[-_]?key/i);
  });
});
