import { randomUUID } from 'node:crypto';

import { expect, test, type BrowserContext, type Dialog, type Page } from '@playwright/test';

import {
  FIXTURE_NODES,
  XSS_FIXTURE_TITLE,
  openE2EDatabase,
  seedStoryBibleFixture,
} from './story-bible-fixture.js';
import { ORIGIN, readAuthorCredentials } from './shared-credentials.js';

/**
 * C1-B-D-C-H-C-A Story Bible 结构编辑 E2E（`@story-bible-structure`）。
 *
 * 覆盖：文本 / 类型 / metadata 编辑、保存与版本递增、新增 / 删除节点、
 * 同级上移 / 下移、改父与环节点拒绝、同 parent 拖拽与跨 parent 拒绝、
 * metadata 非法 JSON 的保存门禁、新增表单 leave-dirty、历史版本只读、
 * XSS fixture 纯文本渲染与移动端不撑破。
 *
 * 种子：Work 由作者经正式 `POST /api/works` 创建；七类 approved 链与
 * Story Bible 由 `story-bible-fixture.ts` 调用正式服务写入。本 spec 不新增
 * 任何生产测试后门，也不写 Entity / WorkSetting / 正文。
 */

const WORK_TITLE = `结构编辑-E2E-${randomUUID().slice(0, 8)}`;

const CROSS_GROUP_MESSAGE = '只能在同级节点间拖拽。';
const NODE_HAS_CHILDREN_MESSAGE = '请先处理子节点后再删除。';
const LAST_NODE_MESSAGE = '至少保留一个节点，无法删除。';
const CYCLE_MESSAGE = '该父节点会形成循环。';
const METADATA_SYNTAX_MESSAGE = 'Metadata 不是合法 JSON。';
const LEAVE_CONFIRM_TEXT = '有未保存的修改，确定放弃？';

let authorId = '';
let workId = '';
let authorContext: BrowserContext;
let page: Page;

async function login(target: Page, email: string, password: string): Promise<void> {
  await target.goto('/login');
  await target.getByLabel('邮箱').fill(email);
  await target.getByLabel('密码').fill(password);
  await target.getByRole('button', { name: '登录' }).click();
  await expect(target).not.toHaveURL(/\/login(\?|$)/);
}

/**
 * 严格确认框断言：dialog 必须真实出现，否则 `waitForEvent` 直接超时失败；
 * 文案不匹配同样失败。调用方决定 accept / dismiss。
 */
async function expectNextDialog(
  target: Page,
  action: () => Promise<void>,
  expectedText = LEAVE_CONFIRM_TEXT,
): Promise<Dialog> {
  const dialogPromise = target.waitForEvent('dialog');
  // 不能先 await action：confirm 阻塞时 click 不会 resolve，必须先拿到 dialog
  const actionDone = action();
  actionDone.catch(() => undefined);
  const dialog = await dialogPromise;
  expect(dialog.message()).toBe(expectedText);
  return dialog;
}

async function openStoryBible(
  expectedVersion: 'v2' | 'v3' | 'v4',
  expectedNodeCount: number = FIXTURE_NODES.length,
): Promise<void> {
  await page.goto(`/works/${workId}/story-bible`);
  await expect(page.getByTestId('story-bible-current-version')).toHaveText(expectedVersion);
  await expect(page.getByTestId('story-bible-node')).toHaveCount(expectedNodeCount);
}

function rowFor(nodeKey: string) {
  return page
    .getByTestId('story-bible-node')
    .filter({ has: page.getByTestId(`story-bible-drag-${nodeKey}`) });
}

function ordinalOf(nodeKey: string) {
  return rowFor(nodeKey)
    .locator('dt', { hasText: '排序' })
    .locator('xpath=following-sibling::dd[1]');
}

/** 只读态：按 Key 单元格精确匹配节点卡片（父节点值可能重复出现同名字符串）。 */
function readRowFor(nodeKey: string) {
  return page.getByTestId('story-bible-node').filter({
    has: page.locator('code').filter({ hasText: new RegExp(`^${nodeKey}$`) }),
  });
}

/** 只读态：读取节点卡片中 dt 对应的 dd 文本。 */
function readField(nodeKey: string, label: string) {
  return readRowFor(nodeKey)
    .locator('dt', { hasText: label })
    .locator('xpath=following-sibling::dd[1]');
}

/**
 * HTML5 native drag：Chromium 下鼠标事件不触发 dragstart / drop，
 * 必须显式派发 DataTransfer 事件；React 合成事件照常收到。
 */
async function dragTo(sourceKey: string, targetKey: string): Promise<void> {
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await page
    .getByTestId(`story-bible-drag-${sourceKey}`)
    .dispatchEvent('dragstart', { dataTransfer });
  const target = rowFor(targetKey);
  await target.dispatchEvent('dragover', { dataTransfer });
  await target.dispatchEvent('drop', { dataTransfer });
  await page
    .getByTestId(`story-bible-drag-${sourceKey}`)
    .dispatchEvent('dragend', { dataTransfer });
}

test.describe.configure({ mode: 'serial' });

test.describe('@story-bible-structure Story Bible 结构编辑', () => {
  test.beforeAll(async ({ browser }) => {
    // 复用 admin / works 流程已创建并改密的共享作者，避免触碰管理员名额上限
    const credentials = readAuthorCredentials();

    authorContext = await browser.newContext({ ignoreHTTPSErrors: true });
    page = await authorContext.newPage();
    await login(page, credentials.email, credentials.password);
    await expect(page).toHaveURL(/\/workspace/);

    // 作品走正式 API；Story Bible 种子走正式服务
    const workResponse = await page.request.post('/api/works', {
      headers: { origin: ORIGIN },
      data: {
        title: WORK_TITLE,
        summary: '结构编辑 E2E 专用作品。',
        targetChapters: 20,
        targetWordsPerChapter: 4000,
        genreRulePackage: 'xuanhuan',
      },
    });
    expect(workResponse.status()).toBe(201);
    const workBody = (await workResponse.json()) as { work: { id: string } };
    workId = workBody.work.id;

    const db = await openE2EDatabase();
    try {
      const user = await db.user.findUniqueOrThrow({
        where: { email: credentials.email },
        select: { id: true },
      });
      authorId = user.id;
      await seedStoryBibleFixture(db, { authorId, workId });
    } finally {
      await db.$disconnect();
    }
  });

  test.afterAll(async () => {
    await authorContext?.close();
  });

  test('1. 编辑 title / body / nodeType / metadata 并保存', async () => {
    await openStoryBible('v2');
    await page.getByTestId('story-bible-edit').click();

    await page.getByTestId('story-bible-title-input-char_a').fill('人物甲-改');
    await page.getByTestId('story-bible-body-input-char_a').fill('人物甲正文-改');
    await page.getByTestId('story-bible-node-type-char_a').selectOption('relationship');
    await page.getByTestId('story-bible-metadata-input-char_a').fill('{"rank":2,"tag":"edited"}');

    await expect(page.getByTestId('story-bible-save')).toBeEnabled();
    await page.getByTestId('story-bible-save').click();

    await expect(page.getByTestId('story-bible-current-version')).toHaveText('v3');
    await expect(page.getByTestId('story-bible-edit')).toBeVisible();
  });

  test('2. 新增根节点与子节点出现在草稿列表', async () => {
    await openStoryBible('v3');
    await page.getByTestId('story-bible-edit').click();
    await expect(page.getByRole('heading', { name: '节点（5）' })).toBeVisible();

    await page.getByTestId('story-bible-add-node-type').selectOption('location');
    await page.getByTestId('story-bible-add-node-key').fill('added_root');
    await page.getByTestId('story-bible-add-node-parent').selectOption('');
    await page.getByTestId('story-bible-add-node-title').fill('新增根');
    await page.getByTestId('story-bible-add-node-body').fill('新增根正文');
    await page.getByTestId('story-bible-add-node-submit').click();
    await expect(page.getByTestId('story-bible-title-input-added_root')).toBeVisible();
    await expect(page.getByRole('heading', { name: '节点（6）' })).toBeVisible();

    await page.getByTestId('story-bible-add-node-type').selectOption('character');
    await page.getByTestId('story-bible-add-node-key').fill('added_child');
    await page.getByTestId('story-bible-add-node-parent').selectOption('added_root');
    await page.getByTestId('story-bible-add-node-title').fill('新增子节点');
    await page.getByTestId('story-bible-add-node-body').fill('新增子节点正文');
    await page.getByTestId('story-bible-add-node-submit').click();
    await expect(page.getByTestId('story-bible-title-input-added_child')).toBeVisible();
    await expect(page.getByRole('heading', { name: '节点（7）' })).toBeVisible();
    await expect(page.getByTestId('story-bible-parent-select-added_child')).toHaveValue(
      'added_root',
    );

    const dialog = await expectNextDialog(page, () =>
      page.getByTestId('story-bible-cancel-edit').click(),
    );
    await dialog.accept();
    await expect(page.getByTestId('story-bible-edit')).toBeVisible();
  });

  test('3. 删除叶节点成功；有子节点与最后一个节点被拒绝', async () => {
    await openStoryBible('v3');
    await page.getByTestId('story-bible-edit').click();

    await page.getByTestId('story-bible-delete-node-world_root').click();
    await expect(page.getByTestId('story-bible-delete-error-world_root')).toHaveText(
      NODE_HAS_CHILDREN_MESSAGE,
    );

    for (const key of ['char_a', 'char_b', 'plot_child', 'plot_root']) {
      await page.getByTestId(`story-bible-delete-node-${key}`).click();
      await expect(page.getByTestId(`story-bible-delete-node-${key}`)).toHaveCount(0);
    }
    await expect(page.getByRole('heading', { name: '节点（1）' })).toBeVisible();

    await page.getByTestId('story-bible-delete-node-world_root').click();
    await expect(page.getByTestId('story-bible-delete-error-world_root')).toHaveText(
      LAST_NODE_MESSAGE,
    );

    const dialog = await expectNextDialog(page, () =>
      page.getByTestId('story-bible-cancel-edit').click(),
    );
    await dialog.accept();
    await expect(page.getByTestId('story-bible-edit')).toBeVisible();
  });

  test('4. 同级上移 / 下移与边界按钮禁用', async () => {
    await openStoryBible('v3');
    await page.getByTestId('story-bible-edit').click();

    await expect(page.getByTestId('story-bible-move-up-world_root')).toBeDisabled();
    await expect(page.getByTestId('story-bible-move-down-world_root')).toBeEnabled();
    await expect(ordinalOf('world_root')).toHaveText('0');

    await page.getByTestId('story-bible-move-down-world_root').click();
    await expect(ordinalOf('world_root')).toHaveText('1');
    await expect(ordinalOf('plot_root')).toHaveText('0');
    await expect(page.getByTestId('story-bible-move-up-world_root')).toBeEnabled();
    await expect(page.getByTestId('story-bible-move-down-world_root')).toBeDisabled();

    const dialog = await expectNextDialog(page, () =>
      page.getByTestId('story-bible-cancel-edit').click(),
    );
    await dialog.accept();
    await expect(page.getByTestId('story-bible-edit')).toBeVisible();
  });

  test('5. 改父成功；后代 / 环拒绝显示固定文案', async () => {
    await openStoryBible('v3');
    await page.getByTestId('story-bible-edit').click();

    // char_a 是 world_root 的后代：改父成环必须被 G 拒绝
    await page.getByTestId('story-bible-parent-select-world_root').selectOption('char_a');
    await expect(page.getByTestId('story-bible-reparent-error-world_root')).toHaveText(
      CYCLE_MESSAGE,
    );
    await expect(page.getByTestId('story-bible-parent-select-world_root')).toHaveValue('');

    await page.getByTestId('story-bible-parent-select-char_a').selectOption('plot_root');
    await expect(page.getByTestId('story-bible-parent-select-char_a')).toHaveValue('plot_root');
    await expect(page.getByTestId('story-bible-reparent-error-char_a')).toHaveCount(0);

    const dialog = await expectNextDialog(page, () =>
      page.getByTestId('story-bible-cancel-edit').click(),
    );
    await dialog.accept();
    await expect(page.getByTestId('story-bible-edit')).toBeVisible();
  });

  test('6. 同 parent 拖拽改变 ordinal 且 metadata 不变', async () => {
    await openStoryBible('v3');
    await page.getByTestId('story-bible-edit').click();

    const metadataBefore = await page.getByTestId('story-bible-metadata-input-char_a').inputValue();
    expect(await ordinalOf('char_a').textContent()).toBe('0');
    expect(await ordinalOf('char_b').textContent()).toBe('1');

    await dragTo('char_a', 'char_b');

    await expect(ordinalOf('char_a')).toHaveText('1');
    await expect(ordinalOf('char_b')).toHaveText('0');
    await expect(page.getByTestId('story-bible-metadata-input-char_a')).toHaveValue(metadataBefore);
    await expect(page.getByTestId('story-bible-drag-error-char_b')).toHaveCount(0);

    const dialog = await expectNextDialog(page, () =>
      page.getByTestId('story-bible-cancel-edit').click(),
    );
    await dialog.accept();
    await expect(page.getByTestId('story-bible-edit')).toBeVisible();
  });

  test('7. 跨 parent 拖拽只显示固定错误且草稿不变', async () => {
    await openStoryBible('v3');
    await page.getByTestId('story-bible-edit').click();

    const metadataBefore = await page.getByTestId('story-bible-metadata-input-char_a').inputValue();
    expect(await ordinalOf('char_a').textContent()).toBe('0');

    await dragTo('char_a', 'plot_child');

    await expect(page.getByTestId('story-bible-drag-error-plot_child')).toHaveText(
      CROSS_GROUP_MESSAGE,
    );
    await expect(ordinalOf('char_a')).toHaveText('0');
    await expect(ordinalOf('plot_child')).toHaveText('0');
    await expect(page.getByTestId('story-bible-metadata-input-char_a')).toHaveValue(metadataBefore);

    // 跨组被拒绝后草稿未变（不 dirty），取消不会弹确认
    await page.getByTestId('story-bible-cancel-edit').click();
    await expect(page.getByTestId('story-bible-edit')).toBeVisible();
  });

  test('8. metadata 非法 JSON 禁用保存，取消编辑触发确认', async () => {
    await openStoryBible('v3');
    await page.getByTestId('story-bible-edit').click();

    await page.getByTestId('story-bible-metadata-input-char_b').fill('{invalid');
    await expect(page.getByTestId('story-bible-metadata-error-char_b')).toHaveText(
      METADATA_SYNTAX_MESSAGE,
    );
    await expect(page.getByTestId('story-bible-save')).toBeDisabled();

    const stayDialog = await expectNextDialog(page, () =>
      page.getByTestId('story-bible-cancel-edit').click(),
    );
    await stayDialog.dismiss();
    await expect(page.getByTestId('story-bible-save')).toBeVisible();
    await expect(page.getByTestId('story-bible-metadata-input-char_b')).toHaveValue('{invalid');

    const dialog = await expectNextDialog(page, () =>
      page.getByTestId('story-bible-cancel-edit').click(),
    );
    await dialog.accept();
    await expect(page.getByTestId('story-bible-edit')).toBeVisible();
  });

  test('9. 只填新增表单未提交时取消触发未保存确认', async () => {
    await openStoryBible('v3');
    await page.getByTestId('story-bible-edit').click();

    await page.getByTestId('story-bible-add-node-title').fill('未提交的新节点');
    await expect(page.getByTestId('story-bible-save')).toBeDisabled();

    // 「返回 / 关闭」路径：leaveDirty 时 beforeunload 必须被取消
    const unloadPrevented = await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(unloadPrevented).toBe(true);

    const stayDialog = await expectNextDialog(page, () =>
      page.getByTestId('story-bible-cancel-edit').click(),
    );
    await stayDialog.dismiss();
    await expect(page.getByTestId('story-bible-save')).toBeVisible();
    await expect(page.getByTestId('story-bible-add-node-title')).toHaveValue('未提交的新节点');

    const leaveDialog = await expectNextDialog(page, () =>
      page.getByTestId('story-bible-cancel-edit').click(),
    );
    await leaveDialog.accept();
    await expect(page.getByTestId('story-bible-edit')).toBeVisible();
    await expect(page.getByRole('heading', { name: '节点（5）' })).toBeVisible();
  });

  test('10. 结构变更保存后持久化到 v4', async () => {
    await openStoryBible('v3');
    await page.getByTestId('story-bible-edit').click();

    // 新增根节点与子节点
    await page.getByTestId('story-bible-add-node-type').selectOption('location');
    await page.getByTestId('story-bible-add-node-key').fill('persist_root');
    await page.getByTestId('story-bible-add-node-parent').selectOption('');
    await page.getByTestId('story-bible-add-node-title').fill('持久化根');
    await page.getByTestId('story-bible-add-node-body').fill('持久化根正文');
    await page.getByTestId('story-bible-add-node-submit').click();

    await page.getByTestId('story-bible-add-node-type').selectOption('character');
    await page.getByTestId('story-bible-add-node-key').fill('persist_child');
    await page.getByTestId('story-bible-add-node-parent').selectOption('persist_root');
    await page.getByTestId('story-bible-add-node-title').fill('持久化子');
    await page.getByTestId('story-bible-add-node-body').fill('持久化子正文');
    await page.getByTestId('story-bible-add-node-submit').click();
    await expect(page.getByTestId('story-bible-title-input-persist_child')).toBeVisible();

    // 同父移动：char_a 下移，ordinal 0 → 1
    await page.getByTestId('story-bible-move-down-char_a').click();
    await expect(ordinalOf('char_a')).toHaveText('1');

    // 删除叶节点 char_b
    await page.getByTestId('story-bible-delete-node-char_b').click();
    await expect(page.getByTestId('story-bible-delete-node-char_b')).toHaveCount(0);

    // 改父：plot_child → persist_root
    await page.getByTestId('story-bible-parent-select-plot_child').selectOption('persist_root');
    await expect(page.getByTestId('story-bible-parent-select-plot_child')).toHaveValue(
      'persist_root',
    );

    await page.getByTestId('story-bible-save').click();
    await expect(page.getByTestId('story-bible-current-version')).toHaveText('v4');

    // 重新从页面读取 v4 节点内容，而不是只看版本号
    await expect(readRowFor('persist_root')).toHaveCount(1);
    await expect(readField('persist_root', '标题')).toHaveText('持久化根');
    await expect(readField('persist_root', '正文')).toHaveText('持久化根正文');
    await expect(readRowFor('persist_child')).toHaveCount(1);
    await expect(readField('persist_child', '父节点')).toHaveText('persist_root');
    await expect(readField('persist_child', '标题')).toHaveText('持久化子');
    await expect(readRowFor('char_b')).toHaveCount(0);
    await expect(readField('char_a', '排序')).toHaveText('1');
    await expect(readField('plot_child', '父节点')).toHaveText('persist_root');
    await expect(readField('char_a', '标题')).toHaveText('人物甲-改');
    await expect(readField('char_a', '正文')).toHaveText('人物甲正文-改');
    await expect(readField('char_a', '类型')).toContainText('relationship');
    await expect(readField('char_a', 'Metadata')).toContainText('"tag": "edited"');

    // 历史 v3 保持旧节点集，不被 v4 覆盖
    await page.getByTestId('story-bible-version-select').selectOption('3');
    await expect(page.getByTestId('story-bible-selected-version')).toContainText('v3（历史版本）');
    await expect(readRowFor('char_b')).toHaveCount(1);
    await expect(readRowFor('persist_root')).toHaveCount(0);
    await expect(readField('plot_child', '父节点')).toHaveText('plot_root');
  });

  test('11. 保存后重新读取与草稿一致', async () => {
    await openStoryBible('v4', 6);

    await expect(page.getByText('人物甲-改', { exact: true })).toBeVisible();
    await expect(page.getByText('人物甲正文-改', { exact: true })).toBeVisible();
    await expect(page.getByText('（relationship）', { exact: false })).toBeVisible();
    await expect(page.getByText('"tag": "edited"', { exact: false })).toBeVisible();
  });

  test('12. 历史版本只读，不出现结构编辑控件', async () => {
    await openStoryBible('v4', 6);

    await page.getByTestId('story-bible-version-select').selectOption('1');
    await expect(page.getByTestId('story-bible-selected-version')).toContainText('v1（历史版本）');
    await expect(page.getByTestId('story-bible-readonly')).toContainText('只读查看');
    await expect(page.getByTestId('story-bible-edit')).toHaveCount(0);
    await expect(page.getByTestId('story-bible-add-node-form')).toHaveCount(0);
    await expect(page.getByTestId('story-bible-drag-world_root')).toHaveCount(0);
    await expect(page.getByTestId('story-bible-move-up-world_root')).toHaveCount(0);
    await expect(page.getByTestId('story-bible-parent-select-world_root')).toHaveCount(0);
  });

  test('13. XSS fixture 只按纯文本显示，window.__xss 未赋值', async () => {
    await openStoryBible('v4', 6);
    await page.getByTestId('story-bible-version-select').selectOption('1');

    await expect(page.getByText(XSS_FIXTURE_TITLE, { exact: true })).toBeVisible();
    expect(await page.locator('article img').count()).toBe(0);
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss),
    ).toBeUndefined();
  });

  test('14. 390×844 视口下结构控件不撑破页面', async () => {
    const mobileState = await authorContext.storageState();
    const mobileContext = await authorContext.browser()!.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
      storageState: mobileState,
    });
    try {
      const mobilePage = await mobileContext.newPage();
      await mobilePage.goto(`/works/${workId}/story-bible`);
      await expect(mobilePage.getByTestId('story-bible-current-version')).toHaveText('v4');
      await mobilePage.getByTestId('story-bible-edit').click();

      await expect(mobilePage.getByTestId('story-bible-drag-char_a')).toBeVisible();
      await expect(mobilePage.getByTestId('story-bible-move-up-char_a')).toBeVisible();
      await expect(mobilePage.getByTestId('story-bible-parent-select-char_a')).toBeVisible();

      const overflow = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);

      await mobilePage.getByTestId('story-bible-cancel-edit').click();
    } finally {
      await mobileContext.close();
    }
  });
});
