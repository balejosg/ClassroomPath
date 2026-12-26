import { expect, test, type Page } from './fixtures/base-test';
import { loginAsAdmin, waitForNetworkIdle } from './fixtures/test-utils';
import { mockTrpcProcedures } from './fixtures/onboarding-policy';

const classrooms = Array.from({ length: 24 }, (_, index) => ({
  id: `tenant-layout-room-${index + 1}`,
  name: `Tenant Layout Room ${String(index + 1).padStart(2, '0')}`,
  displayName: `Tenant Layout Room ${String(index + 1).padStart(2, '0')}`,
  defaultGroupId: 'tenant-layout-group',
  defaultGroupDisplayName: 'Tenant Layout Group',
  activeGroup: null,
  activeGroupId: null,
  currentGroupId: 'tenant-layout-group',
  currentGroupDisplayName: 'Tenant Layout Group',
  currentGroupSource: 'default',
  status: 'operational',
  machineCount: 4,
  onlineMachineCount: 3,
  computerCount: 4,
  machines: Array.from({ length: 4 }, (_, machineIndex) => ({
    id: `tenant-layout-room-${index + 1}-machine-${machineIndex + 1}`,
    hostname: `tenant-layout-${index + 1}-${machineIndex + 1}`,
    lastSeen: '2026-05-21T08:00:00.000Z',
    status: machineIndex < 3 ? 'online' : 'offline',
  })),
}));

const schedules = Array.from({ length: 8 }, (_, index) => ({
  id: `tenant-layout-schedule-${index + 1}`,
  classroomId: 'tenant-layout-room-1',
  dayOfWeek: (index % 5) + 1,
  startTime: `${String(8 + (index % 8)).padStart(2, '0')}:00`,
  endTime: `${String(9 + (index % 8)).padStart(2, '0')}:00`,
  groupId: 'tenant-layout-group',
  groupDisplayName: 'Tenant Layout Group',
  teacherId: 'tenant-layout-teacher',
  teacherName: 'Tenant Layout Teacher',
  recurrence: 'weekly',
  createdAt: '2026-05-21T08:00:00.000Z',
  isMine: true,
  canEdit: true,
}));

const layoutGroup = {
  id: 'tenant-layout-group',
  name: 'tenant-layout-group',
  displayName: 'Tenant Layout Group',
  enabled: true,
};

async function mockClassroomPathClassrooms(page: Page): Promise<void> {
  const patches = {
    'classrooms.list': classrooms,
    'classrooms.listExemptions': [],
    'groups.list': [layoutGroup],
    'schedules.getByClassroom': { schedules, oneOffSchedules: [] },
  };

  await mockTrpcProcedures(page, patches);
  await mockTrpcProcedures(page, patches, { routeGlob: '**/trpc/**', routeMarker: '/trpc/' });
}

async function navigateToClassrooms(page: Page): Promise<void> {
  await page.goto('/classrooms');
  await waitForNetworkIdle(page).catch(() => {});
  await expect(
    page.getByRole('heading', { name: 'Tenant Layout Room 01', level: 2 })
  ).toBeVisible();
}

const desktopClassroomName = 'Tenant Layout Room 01';
const openedClassroom = { id: 'tenant-layout-room-3', name: 'Tenant Layout Room 03' };

const shellContent = (page: Page) => page.getByTestId('classroompath-shell-content');
const sidebar = (page: Page) => page.locator('aside').first();
const menuButton = (page: Page) => page.getByRole('button', { name: /^(Open menu|Abrir menú)$/ });
const classroomsEntry = (page: Page) =>
  sidebar(page).getByRole('button', { name: /^(Classrooms|Aulas|My classrooms|Mis aulas)$/ });
const backBar = (page: Page) =>
  page.getByRole('main').getByRole('button', { name: /^(Classrooms|Aulas)$/ });
const classroomCard = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const tabList = (page: Page) =>
  page.getByRole('tablist', { name: /^(Classroom detail sections|Secciones del aula)$/ });

async function expectListScreen(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/classrooms$/);
  await expect(classroomCard(page, desktopClassroomName)).toBeVisible();
  await expect(tabList(page)).toBeHidden();
  await expect(backBar(page)).toBeHidden();
}

async function expectDetailScreen(page: Page): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`/classrooms/${openedClassroom.id}$`));
  await expect(backBar(page)).toBeVisible();
  await expect(
    page.getByRole('heading', { name: openedClassroom.name, level: 2, exact: true })
  ).toBeVisible();
  await expect(tabList(page)).toBeVisible();
  await expect(classroomCard(page, desktopClassroomName)).toBeHidden();
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  for (const scroller of [page.locator('html'), page.getByTestId('classroompath-shell-main')]) {
    const overflow = await scroller.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
}

/** With the sidebar away, the content takes the whole width and nothing scrolls sideways. */
async function expectContentFillsViewport(page: Page, width: number): Promise<void> {
  await expect(sidebar(page)).toBeHidden();
  await expect
    .poll(async () => {
      const box = await shellContent(page).boundingBox();
      return box && { left: box.x, right: box.x + box.width };
    })
    .toEqual({ left: 0, right: width });
  await expectNoSidewaysScroll(page);
}

/** With the sidebar in place, the content starts where it ends and nothing scrolls sideways. */
async function expectContentClearsSidebar(page: Page, width: number): Promise<void> {
  await expect(sidebar(page)).toBeVisible();
  await expect
    .poll(async () => {
      const aside = await sidebar(page).boundingBox();
      const content = await shellContent(page).boundingBox();
      return (
        aside &&
        content && { gap: content.x - (aside.x + aside.width), right: content.x + content.width }
      );
    })
    .toEqual({ gap: 0, right: width });
  await expectNoSidewaysScroll(page);
}

async function expectTabListScrollsSidewaysOnly(page: Page): Promise<void> {
  const tabs = await tabList(page).evaluate((element) => ({
    overflowX: window.getComputedStyle(element).overflowX,
    overflowY: window.getComputedStyle(element).overflowY,
    hiddenHeight: element.scrollHeight - element.clientHeight,
  }));
  expect(tabs.overflowX).toBe('auto');
  expect(tabs.overflowY).toBe('hidden');
  expect(tabs.hiddenHeight).toBeLessThanOrEqual(2);
}

async function openClassroomFromList(page: Page): Promise<void> {
  await classroomCard(page, openedClassroom.name).click();
  await expectDetailScreen(page);
}

test.describe('ClassroomPath classrooms layout', () => {
  test.beforeEach(async ({ page }) => {
    await mockClassroomPathClassrooms(page);
    await loginAsAdmin(page);
  });

  test.afterEach(async ({ page }) => {
    // Requests still in flight would fail their mock route when the page closes.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('keeps desktop classrooms in the SaaS shell split view @commit-smoke', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await navigateToClassrooms(page);

    const documentScroll = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      clientHeight: document.documentElement.clientHeight,
      bodyScrollHeight: document.body.scrollHeight,
      bodyClientHeight: document.body.clientHeight,
    }));
    expect(documentScroll.scrollHeight).toBeLessThanOrEqual(documentScroll.clientHeight + 2);
    expect(documentScroll.bodyScrollHeight).toBeLessThanOrEqual(
      documentScroll.bodyClientHeight + 2
    );

    const mainScroll = await page.getByTestId('classroompath-shell-main').evaluate((main) => ({
      scrollHeight: main.scrollHeight,
      clientHeight: main.clientHeight,
      overflowY: window.getComputedStyle(main).overflowY,
    }));
    expect(mainScroll.overflowY).toBe('hidden');
    expect(mainScroll.scrollHeight).toBeLessThanOrEqual(mainScroll.clientHeight + 2);

    const listPane = page
      .locator('div.custom-scrollbar')
      .filter({ hasText: 'Tenant Layout Room 01' })
      .first();
    const listMetrics = await listPane.evaluate((list) => ({
      scrollHeight: list.scrollHeight,
      clientHeight: list.clientHeight,
    }));
    expect(listMetrics.scrollHeight).toBeGreaterThan(listMetrics.clientHeight + 100);

    const listBox = await listPane.boundingBox();
    const detailBox = await tabList(page).boundingBox();
    expect(listBox).not.toBeNull();
    expect(detailBox).not.toBeNull();
    expect(listBox!.width).toBeGreaterThan(280);
    expect(listBox!.width).toBeLessThan(380);
    expect(detailBox!.x).toBeGreaterThan(listBox!.x + listBox!.width);
  });

  for (const [width, height] of [
    [390, 844],
    [768, 1024],
    [1024, 768],
  ] as const) {
    const tag = width === 390 ? ' @commit-smoke' : '';

    test(`walks the list and the detail as two screens at ${width}px${tag}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto('/classrooms');
      await expectListScreen(page);

      await openClassroomFromList(page);
      await expectTabListScrollsSidewaysOnly(page);
      await backBar(page).click();
      await expectListScreen(page);
      await page.goForward();
      await expectDetailScreen(page);
      await page.goBack();
      await expectListScreen(page);

      // The entry of a classroom still leads back to the list after a reload.
      await openClassroomFromList(page);
      await page.reload();
      await expectDetailScreen(page);
      await backBar(page).click();
      await expectListScreen(page);
      await page.goForward();
      await expectDetailScreen(page);

      // A direct link gives way to the list, so Back leaves the classrooms. Going through
      // another page first makes it a new entry and not a second load of the current one.
      await page.goto('/');
      await page.goto(`/classrooms/${openedClassroom.id}`);
      await expectDetailScreen(page);
      await backBar(page).click();
      await expectListScreen(page);
      await page.goBack();
      await expect(page).toHaveURL('/');

      await page.goto('/classrooms/tenant-layout-unknown-room');
      await expectListScreen(page);
      await page.goBack();
      await expect(page).toHaveURL('/');
    });
  }

  for (const width of [390, 768, 1023]) {
    test(`keeps the classrooms clear of the sidebar at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/classrooms');
      await expectListScreen(page);
      await expectContentFillsViewport(page, width);

      await openClassroomFromList(page);
      await expectContentFillsViewport(page, width);
    });
  }

  test('keeps the classrooms clear of the sidebar at 1024px', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/classrooms');
    await expectListScreen(page);
    await expectContentClearsSidebar(page, 1024);

    await openClassroomFromList(page);
    await expectContentClearsSidebar(page, 1024);
  });

  test('opens the sidebar as a drawer that hands focus back', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto(`/classrooms/${openedClassroom.id}`);
    await expectDetailScreen(page);
    await expect(sidebar(page)).toBeHidden();

    await menuButton(page).click();
    await expect(sidebar(page)).toBeVisible();
    await expect(classroomsEntry(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(sidebar(page)).toBeHidden();
    await expect(menuButton(page)).toBeFocused();

    await menuButton(page).click();
    await classroomsEntry(page).click();
    await expect(sidebar(page)).toBeHidden();
    await expectListScreen(page);
  });
});
