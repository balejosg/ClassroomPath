/**
 * Visual Regression Tests for ClassroomPath
 *
 * Uses Playwright's screenshot comparison for visual consistency.
 */

import { test, expect, type Page } from './fixtures/base-test';
import {
  mockOnboardingPolicy,
  mockTrpcProcedures,
  mockWaitingOnboardingFlow,
} from './fixtures/onboarding-policy';
import {
  loginAsAdmin,
  createTestUser,
  registerUser,
  loginAsOnboardingUser,
  openRegisterForm,
  waitForNetworkIdle,
} from './fixtures/test-utils';
async function mockDashboardMobileEmptyState(page: Page): Promise<void> {
  await mockTrpcProcedures(
    page,
    {
      'requests.stats': { total: 0, pending: 0, approved: 0, rejected: 0 },
      'groups.list': [],
      'classrooms.list': [],
      'classrooms.listAppRequests': [],
      'requests.list': [],
      // Keep visuals stable: waiting-room tests may create pending users in parallel.
      'pendingUsers.list': [],
    },
    { routeGlob: '**/trpc/**', routeMarker: '/trpc/' }
  );
}

async function mockDashboardFixedData(page: Page): Promise<void> {
  const now = Date.now();
  const hoursAgo = (hours: number): string => new Date(now - hours * 3_600_000).toISOString();
  const daysAgo = (days: number): string => new Date(now - days * 86_400_000).toISOString();

  await mockTrpcProcedures(
    page,
    {
      'pendingUsers.list': [],
      'requests.list': [],
      'auth.me': {
        user: {
          id: 'fixed-admin',
          email: 'admin@example.org',
          name: 'Admin User',
          roles: [{ role: 'admin', groupIds: [] }],
        },
      },
      'requests.stats': { total: 7, pending: 3, approved: 2, rejected: 2 },
      'groups.list': [
        {
          id: 'fixed-general',
          name: 'General',
          displayName: 'General sites',
          enabled: true,
          status: 'Active',
          whitelistCount: 10,
          blockedSubdomainCount: 1,
          blockedPathCount: 1,
        },
        {
          id: 'fixed-off',
          name: 'FP',
          displayName: 'Vocational training',
          enabled: false,
          status: 'Inactive',
          whitelistCount: 5,
          blockedSubdomainCount: 0,
          blockedPathCount: 0,
        },
      ],
      'classrooms.list': [
        {
          id: 'fixed-library',
          name: 'Biblioteca',
          displayName: 'Biblioteca',
          defaultGroupId: 'fixed-general',
          defaultGroupDisplayName: 'General',
          activeGroup: null,
          activeGroupId: null,
          currentGroupId: 'fixed-general',
          currentGroupDisplayName: 'General',
          currentGroupSource: 'default',
          status: 'operational',
          machineCount: 10,
          onlineMachineCount: 0,
          computerCount: 10,
          machines: [
            {
              id: 'fixed-library-m1',
              hostname: 'PC-01',
              lastSeen: '2020-12-19T12:00:00.000Z',
              status: 'offline',
            },
          ],
        },
        {
          id: 'fixed-it2',
          name: 'Informática 2',
          displayName: 'Informática 2',
          defaultGroupId: null,
          defaultGroupDisplayName: null,
          activeGroup: null,
          activeGroupId: null,
          currentGroupId: null,
          currentGroupDisplayName: null,
          currentGroupSource: 'none',
          status: 'operational',
          machineCount: 2,
          onlineMachineCount: 1,
          computerCount: 2,
          machines: [],
        },
        {
          id: 'fixed-workshop',
          name: 'Taller',
          displayName: 'Taller',
          defaultGroupId: 'fixed-off',
          defaultGroupDisplayName: 'FP',
          activeGroup: null,
          activeGroupId: null,
          currentGroupId: 'fixed-off',
          currentGroupDisplayName: 'FP',
          currentGroupSource: 'schedule',
          status: 'operational',
          machineCount: 4,
          onlineMachineCount: 3,
          computerCount: 4,
          machines: [
            {
              id: 'fixed-workshop-m1',
              hostname: 'PC07',
              lastSeen: daysAgo(10),
              status: 'offline',
            },
            {
              id: 'fixed-workshop-m2',
              hostname: 'PC08',
              lastSeen: hoursAgo(1),
              status: 'online',
            },
            {
              id: 'fixed-workshop-m3',
              hostname: 'PC09',
              lastSeen: hoursAgo(2),
              status: 'online',
            },
            {
              id: 'fixed-workshop-m4',
              hostname: 'PC10',
              lastSeen: hoursAgo(3),
              status: 'online',
            },
          ],
        },
      ],
      'classrooms.listAppRequests': [
        {
          id: 'fixed-app-request',
          classroomId: 'fixed-library',
          publisherName: 'O=School',
          publisherOrganization: 'School Foundation',
          productName: 'Math Lab',
          displayName: 'Math Lab 2026',
          sampleBinary: 'math-lab.exe',
          reason: 'Needed for class',
          clientVersion: '1.0.0',
          status: 'pending',
          requestCount: 1,
          machineHostnames: ['PC-01'],
          createdAt: hoursAgo(2),
          updatedAt: hoursAgo(2),
          resolvedAt: null,
          resolvedBy: null,
          resolutionNote: null,
          interpreterWarning: false,
        },
      ],
    },
    { routeGlob: '**/trpc/**', routeMarker: '/trpc/' }
  );
}

async function mockStableHiddenDirectoryOnboarding(page: Page): Promise<void> {
  // Visual snapshots should follow the launch policy: org directory hidden by default.
  // Keep the onboarding policy stable so parallel specs cannot change the rendered card copy.
  await mockOnboardingPolicy(
    page,
    {
      policy: {
        allowSelfServiceOrgs: true,
        allowOrgDirectory: false,
      },
      organizations: [],
    },
    { routeGlob: '**/trpc/**', routeMarker: '/trpc/' }
  );
}

async function expectHiddenOrganizationDirectory(
  page: import('@playwright/test').Page
): Promise<void> {
  await page.getByTestId('onboarding-choose-teacher').click();
  await expect(page.getByTestId('onboarding-access-policy')).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('onboarding-target-org')).toHaveCount(0);
}

async function mockStableHiddenDirectoryWaitingFlow(
  page: import('@playwright/test').Page
): Promise<void> {
  await mockWaitingOnboardingFlow(
    page,
    {
      policy: {
        allowSelfServiceOrgs: true,
        allowOrgDirectory: false,
      },
      organizations: [],
    },
    { routeGlob: '**/trpc/**', routeMarker: '/trpc/' }
  );
}

async function maskLastVerification(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('main *')) {
      if (element.childElementCount > 0) continue;
      const text = element.textContent?.trim() ?? '';
      if (text.startsWith('Última comprobación:') || text.startsWith('Last check:')) {
        (element as HTMLElement).style.display = 'none';
      }
    }
  });
}

async function waitForVisualStability(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    return !fonts || fonts.status === 'loaded';
  });

  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
}

test.describe('Visual Regression - Landing/Register', () => {
  test('register page desktop @visual @smoke', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openRegisterForm(page);
    await waitForVisualStability(page);

    await expect(page).toHaveScreenshot('register-desktop.png', {
      maxDiffPixelRatio: 0.01,
      animations: 'disabled',
    });
  });

  test('register page mobile @visual @mobile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await openRegisterForm(page);
    await waitForVisualStability(page);

    await expect(page).toHaveScreenshot('register-mobile.png', {
      maxDiffPixelRatio: 0.01,
      animations: 'disabled',
    });
  });

  test('register page tablet @visual @responsive', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await openRegisterForm(page);
    await waitForVisualStability(page);

    await expect(page).toHaveScreenshot('register-tablet.png', {
      maxDiffPixelRatio: 0.01,
      animations: 'disabled',
    });
  });
});

test.describe('Visual Regression - Onboarding', () => {
  test('onboarding page desktop @visual', async ({ page }) => {
    await mockStableHiddenDirectoryOnboarding(page);
    await loginAsOnboardingUser(page, 2);

    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.getByText(/¡Bienvenido|Welcome/i)).toBeVisible({ timeout: 10000 });
    await expectHiddenOrganizationDirectory(page);
    await waitForVisualStability(page);

    await expect(page).toHaveScreenshot('onboarding-desktop.png', {
      maxDiffPixelRatio: 0.02,
      animations: 'disabled',
    });
  });

  test('onboarding page mobile @visual @mobile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });

    await mockStableHiddenDirectoryOnboarding(page);

    await loginAsOnboardingUser(page, 3);

    await expect(page.getByText(/¡Bienvenido|Welcome/i)).toBeVisible({ timeout: 10000 });
    await expectHiddenOrganizationDirectory(page);
    await waitForVisualStability(page);

    await expect(page).toHaveScreenshot('onboarding-mobile.png', {
      maxDiffPixelRatio: 0.02,
      animations: 'disabled',
    });
  });
});

test.describe('Visual Regression - Waiting Room', () => {
  test('waiting page desktop @visual', async ({ page }) => {
    await mockStableHiddenDirectoryWaitingFlow(page);
    const testUser = createTestUser();
    await registerUser(page, testUser);

    await expect(page.getByText(/¡Bienvenido|Welcome/i)).toBeVisible({ timeout: 10000 });
    await expectHiddenOrganizationDirectory(page);
    await page.getByRole('button', { name: /Solicitar Acceso|Request|Esperar/i }).click();

    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(
      page.getByRole('heading', { name: /Esperando invitación|Waiting for invitation/i })
    ).toBeVisible({ timeout: 10000 });
    await waitForVisualStability(page);

    await expect(page).toHaveScreenshot('waiting-desktop.png', {
      maxDiffPixelRatio: 0.02,
      animations: 'disabled',
    });
  });

  test('waiting page mobile @visual @mobile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });

    await mockStableHiddenDirectoryWaitingFlow(page);

    const testUser = createTestUser();
    await registerUser(page, testUser);

    await expect(page.getByText(/¡Bienvenido|Welcome/i)).toBeVisible({ timeout: 10000 });
    await expectHiddenOrganizationDirectory(page);
    await page.getByRole('button', { name: /Solicitar Acceso|Request|Esperar/i }).click();

    await expect(
      page.getByRole('heading', { name: /Esperando invitación|Waiting for invitation/i })
    ).toBeVisible({ timeout: 10000 });
    await waitForVisualStability(page);

    await expect(page).toHaveScreenshot('waiting-mobile.png', {
      maxDiffPixelRatio: 0.02,
      animations: 'disabled',
    });
  });
});

test.describe('Visual Regression - Dashboard', () => {
  // Worker-scoped seeded accounts allow safe parallel execution.
  test.describe.configure({ mode: 'parallel' });

  // No beforeEach login - each test handles login after setting viewport

  test('dashboard desktop @visual', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(() => localStorage.setItem('openpath.locale', 'es'));
    await mockDashboardFixedData(page);
    await loginAsAdmin(page);
    await waitForNetworkIdle(page);
    // OpenPath is state-driven, not URL-routed. Navigate via sidebar.
    await page.getByRole('button', { name: 'Vista general' }).click();
    await waitForNetworkIdle(page);
    await waitForVisualStability(page);
    await maskLastVerification(page);

    await expect(page).toHaveScreenshot('dashboard-desktop.png', {
      maxDiffPixelRatio: 0.01,
      animations: 'disabled',
    });
  });

  test('dashboard mobile @visual @mobile', async ({ page }) => {
    // Set viewport BEFORE login so the app loads in mobile mode
    await page.setViewportSize({ width: 375, height: 667 });

    // Visual baseline expects an empty dashboard; mock dashboard tRPC reads so
    // parallel E2E specs cannot mutate shared org state and break the snapshot.
    await mockDashboardMobileEmptyState(page);
    // The baseline, and the timestamp mask below, are in Spanish.
    await page.addInitScript(() => localStorage.setItem('openpath.locale', 'es'));

    await loginAsAdmin(page);
    await waitForNetworkIdle(page);
    // On mobile, sidebar may be collapsed - app should already show dashboard by default
    const status = page.getByTestId('dashboard-system-status');
    await expect(status).toBeVisible({ timeout: 15000 });
    await expect(status).not.toContainText(/Verificando estado/i, { timeout: 15000 });
    await waitForVisualStability(page);

    // Mask dynamic timestamps that would otherwise cause snapshot drift.
    await maskLastVerification(page);
    // The pointer is still where the sign-in button was: no card may show its hover style.
    await page.mouse.move(0, 0);

    // Tight enough that one more floating button (48x48 px, 0.7% of the screen) fails.
    await expect(page).toHaveScreenshot('dashboard-mobile.png', {
      maxDiffPixelRatio: 0.002,
      animations: 'disabled',
    });
  });
});

test.describe('Visual Regression - Organization', () => {
  // Worker-scoped seeded accounts allow safe parallel execution.
  test.describe.configure({ mode: 'parallel' });

  test('organization page desktop @visual', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await mockTrpcProcedures(page, {
      'pendingUsers.list': [],
      'users.listInvitations': [],
    });
    await loginAsAdmin(page);
    // OpenPath is state-driven, not URL-routed. Navigate via sidebar.
    await waitForNetworkIdle(page);
    await page.getByRole('button', { name: 'Usuarios y roles' }).click();
    await waitForNetworkIdle(page);
    await waitForVisualStability(page);

    await expect(page).toHaveScreenshot('organization-desktop.png', {
      maxDiffPixelRatio: 0.02,
      animations: 'disabled',
    });
  });
});

test.describe('Visual Regression - Error States', () => {
  // Worker-scoped seeded accounts allow safe parallel execution.
  test.describe.configure({ mode: 'parallel' });

  test('network error state @visual', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await loginAsAdmin(page);

    // Force the access gate into an explicit query-error state instead of a loading timeout.
    await page.route('**/cp/trpc/onboarding.status**', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            message: 'upstream down',
            code: 'INTERNAL_SERVER_ERROR',
            data: {
              code: 'INTERNAL_SERVER_ERROR',
              httpStatus: 500,
            },
          },
        }),
      });
    });

    // Force a fresh access-check fetch under failure conditions.
    await page.reload();
    await expect(page.getByText('No se pudo verificar tu acceso')).toBeVisible({ timeout: 10000 });

    await waitForVisualStability(page);

    await expect(page).toHaveScreenshot('error-network.png', {
      maxDiffPixelRatio: 0.05, // More tolerance for error states
      animations: 'disabled',
    });
  });

  test('empty state @visual', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await mockTrpcProcedures(page, { 'pendingUsers.list': [], 'classrooms.list': [] });
    await loginAsAdmin(page);

    // OpenPath is state-driven - navigate via sidebar
    await page.getByRole('button', { name: 'Aulas' }).click();
    await waitForNetworkIdle(page);
    const emptyState = page.getByTestId('classrooms-empty-state');
    await emptyState.scrollIntoViewIfNeeded();
    await expect(emptyState).toBeVisible({ timeout: 10000 });
    await waitForVisualStability(page);

    await expect(emptyState).toHaveScreenshot('empty-groups.png', {
      maxDiffPixelRatio: 0.02,
      animations: 'disabled',
    });
  });
});

test.describe('Visual Regression - Dark Mode', () => {
  test('register dark mode @visual @dark', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1280, height: 720 });
    await openRegisterForm(page);
    await waitForVisualStability(page);

    await expect(page).toHaveScreenshot('register-dark.png', {
      maxDiffPixelRatio: 0.01,
      animations: 'disabled',
    });
  });

  test('dashboard dark mode @visual @dark', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(() => localStorage.setItem('openpath.locale', 'es'));
    await mockDashboardFixedData(page);
    await loginAsAdmin(page);
    // OpenPath is state-driven - navigate via sidebar
    await page.getByRole('button', { name: 'Vista general' }).click();
    await waitForNetworkIdle(page);
    await waitForVisualStability(page);
    await maskLastVerification(page);

    await expect(page).toHaveScreenshot('dashboard-dark.png', {
      maxDiffPixelRatio: 0.01,
      animations: 'disabled',
    });
  });
});
