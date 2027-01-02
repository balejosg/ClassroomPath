/**
 * Measures the wrapper's own screens, and the main ones it embeds, at phone,
 * tablet and desktop widths, in English and in Spanish, as an administrator, as a
 * teacher and before belonging to a school.
 *
 * Failures are soft and name the width, the screen and the element, so one run
 * lists everything that is wrong. RESPONSIVE_SCREENSHOTS=<dir> also saves one
 * screenshot per width and screen.
 */

import { expect, test, type Locator, type Page } from '@playwright/test';

import { translateClassroomPathText } from '../../react-spa/src/i18n/classroompath-i18n-catalog';
import { translateProductText } from '../../upstream/openpath/react-spa/src/public/i18n';
import {
  LONG_CLASSROOM_NAME,
  LONG_HOSTNAME,
  PENDING_DOMAIN,
  RULES_GROUP_NAME,
  RULE_ROOTS,
  TEACHER_NOW,
  TEACHER_USER,
  teacherReads,
} from '../../upstream/openpath/react-spa/e2e/fixtures/responsive-data';
import { startWalk } from '../../upstream/openpath/react-spa/e2e/fixtures/responsive-walk';
import { ADMIN_ACCOUNT } from './fixtures/accounts';
import {
  EVERYDAY_PENDING_EMAIL,
  INVITED_EMAIL,
  LONG_EMAIL,
  LONG_PERSON_NAME,
  LONG_SCHOOL_NAME,
  MEMBER_EMAIL,
  mockWrapperData,
  PENDING_REQUEST_ID,
  PENDING_USER_EMAIL,
  PIN,
  STATUS,
  TEMPLATE_NAME,
} from './fixtures/responsive-data';

const SCREENS = [
  { width: 360, height: 740, touch: true },
  { width: 390, height: 844, touch: true },
  { width: 768, height: 1024, touch: true },
  { width: 1024, height: 768, touch: true },
  { width: 1280, height: 800, touch: false },
];

type Language = 'en' | 'es';

const WALKS: { screen: (typeof SCREENS)[number]; language: Language }[] = [
  ...SCREENS.map((screen) => ({ screen, language: 'en' as const })),
  ...SCREENS.filter(({ width }) => width === 360 || width === 1024).map((screen) => ({
    screen,
    language: 'es' as const,
  })),
];

/** A landmark of the screen is showing: without it an empty screen passes every check. */
const loaded = (content: Locator): Promise<void> =>
  expect(content.filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 });

/** Matches the names that start as this text does: what follows it is data. */
const startingWith = (text: string): RegExp =>
  new RegExp(`^${text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

/** The public pages show each section only once it has been scrolled to. */
async function revealSections(page: Page): Promise<void> {
  for (const section of await page.locator('section').all()) {
    await section.scrollIntoViewIfNeeded();
  }
  await expect(page.locator('section.opacity-0')).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
}

/** The text of an element as it is drawn, one string per line. */
function drawnLines(element: Locator): Promise<string[]> {
  return element.evaluate((root) => {
    const lines: string[] = [];
    let lineTop = -Infinity;
    const range = document.createRange();
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const text = node.textContent ?? '';
      for (let index = 0; index < text.length; index += 1) {
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const { top, height } = range.getBoundingClientRect();
        if (top > lineTop + height / 2) lines.push('');
        lineTop = top;
        lines[lines.length - 1] += text.charAt(index);
      }
    }
    return lines;
  });
}

/**
 * An everyday address is cut only after the `@`, or not at all where the screen is wide enough,
 * and a long one takes few lines.
 */
async function expectReadableAddresses(
  scope: Locator,
  where: string,
  { everyday, long, wide = false }: { everyday: string; long: string[]; wide?: boolean }
): Promise<void> {
  const lines = await drawnLines(scope.getByText(everyday, { exact: true }));
  const [local = '', domain = ''] = everyday.split('@');
  const allowed = wide ? [[everyday]] : [[everyday], [`${local}@`, domain]];
  expect
    .soft(
      allowed.map((shown) => shown.join('|')),
      `${where} ${everyday} is cut where it should not`
    )
    .toContain(lines.join('|'));
  for (const address of long) {
    const shown = await drawnLines(scope.getByText(address, { exact: true }));
    expect
      .soft(shown.length, `${where} lines of ${address}:\n  ${shown.join('\n  ')}`)
      .toBeLessThanOrEqual(4);
  }
}

/** No row of the users table stacks its actions higher than the screen calls for. */
async function expectCompactActions(table: Locator, where: string, lines: number): Promise<void> {
  const linesPerRow = await table
    .locator('tbody tr')
    .evaluateAll((rows) =>
      rows.map(
        (row) =>
          new Set(
            [...row.querySelectorAll('button')].map((button) =>
              Math.round(button.getBoundingClientRect().top)
            )
          ).size
      )
    );
  expect
    .soft(Math.max(...linesPerRow), `${where} lines of actions per row: ${linesPerRow.join(', ')}`)
    .toBeLessThanOrEqual(lines);
}

/** Opened without pointer checks: a covered control must not hide the screen behind it. */
async function press(control: Locator): Promise<void> {
  await expect(control).toBeEnabled();
  await control.dispatchEvent('click');
}

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByTestId('login-email').fill(ADMIN_ACCOUNT.email);
  await page.getByTestId('login-password').fill(ADMIN_ACCOUNT.password);
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('classroompath-shell-main')).toBeVisible({ timeout: 20_000 });
}

for (const { screen, language } of WALKS) {
  const { width, height, touch } = screen;
  const spanish = language === 'es' ? ' in Spanish' : '';
  const size = `${String(width)}x${String(height)} ${touch ? 'touch' : 'mouse'}${spanish}`;
  /** Text of the public SPA. */
  const product = (key: string, params?: Record<string, string | number>): string =>
    translateProductText(language, key, params);
  /** Text of the wrapper. */
  const own = (
    key: Parameters<typeof translateClassroomPathText>[1],
    params?: Record<string, string | number>
  ): string => translateClassroomPathText(language, key, params);

  test.describe(`Responsive wrapper layout ${size}`, () => {
    test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch });

    test(`fits and stays usable at ${size} @responsive`, async ({ page }) => {
      test.setTimeout(150_000);
      const scenario = await mockWrapperData(page);
      const { check } = await startWalk(page, {
        label: size,
        shotPrefix: `${String(width)}${language === 'es' ? '-es' : ''}`,
        width,
        touch,
        language,
      });
      // The development server compiles a page the first time it is asked for.
      page.setDefaultNavigationTimeout(20_000);

      const button = (scope: Locator | Page, name: string): Locator =>
        scope.getByRole('button', { name, exact: true });
      const buttons = (scope: Locator, ...names: string[]): Record<string, Locator> =>
        Object.fromEntries(names.map((name) => [name, button(scope, name)]));
      const heading = (name: string): Locator => page.getByRole('heading', { name, exact: true });
      const testIds = (scope: Locator, ...ids: string[]): Record<string, Locator> =>
        Object.fromEntries(ids.map((id) => [id, scope.getByTestId(id)]));
      /** Loads a route and waits for what only that screen shows. */
      const open = async (path: string, ...landmarks: Locator[]): Promise<undefined> => {
        await page.goto(path);
        for (const landmark of landmarks) await loaded(landmark);
        return undefined;
      };
      const dialog = async (title: string): Promise<Locator> => {
        const shown = page.getByRole('dialog', { name: title, exact: true });
        await expect(shown).toBeVisible();
        return shown;
      };
      const cancelAnd =
        (confirm: string) =>
        (scope: Locator): Record<string, Locator> =>
          buttons(scope, own('app.common.cancel'), confirm);
      const submitOf = (scope: Locator): Record<string, Locator> => ({
        submit: scope.locator('form button[type="submit"]'),
      });

      /** The header offers it from tablets up, and on pricing at every width. */
      const requestActivation = (
        scope: Locator,
        options: { compact?: boolean } = {}
      ): Record<string, Locator> => {
        const name = own('public.nav.requestActivation');
        if (width < 768 && !options.compact) return {};
        return {
          [name]: scope.locator('header').first().getByRole('link', { name, exact: true }),
        };
      };
      // Without a Google client, the sign-in screens offer a retry.
      const googleRetry = button(page, own('google.retry'));

      const openPublicPage = async (path: string): Promise<undefined> => {
        await open(path, page.getByRole('heading', { level: 1 }));
        await revealSections(page);
        return undefined;
      };

      // Without a session.
      await check(
        'landing',
        () => openPublicPage('/'),
        (scope) => ({
          ...submitOf(scope),
          ...requestActivation(scope),
          [own('public.nav.calculatePrice')]: scope
            .locator('header')
            .first()
            .getByRole('link', { name: own('public.nav.calculatePrice'), exact: true }),
        })
      );
      await check(
        'pricing',
        () => openPublicPage('/pricing'),
        (scope) => ({ ...submitOf(scope), ...requestActivation(scope, { compact: true }) })
      );
      await check(
        'login',
        () => open('/login', page.getByTestId('login-email'), googleRetry),
        (scope) => ({ ...testIds(scope, 'login-submit'), retry: googleRetry })
      );
      await check(
        'register',
        () => open('/register', page.getByTestId('register-email'), googleRetry),
        (scope) => ({ ...testIds(scope, 'register-submit'), retry: googleRetry })
      );
      await check(
        'reset-password',
        () => open('/reset-password', heading(own('auth.reset.title'))),
        (scope) => buttons(scope, own('auth.reset.submit'))
      );
      await check(
        'invitation-new-account',
        () =>
          open(
            '/accept-invitation?token=rr-token',
            page.getByText(LONG_EMAIL),
            heading(own('auth.invitation.completeRegistration'))
          ),
        (scope) => testIds(scope, 'accept-invitation-submit')
      );
      if (width === 360) {
        scenario.invitationEmail = MEMBER_EMAIL;
        await check('invitation-everyday-address', async () => {
          await open('/accept-invitation?token=rr-token', page.getByText(MEMBER_EMAIL));
          await expectReadableAddresses(page.locator('body'), `${size} [invitation]`, {
            everyday: MEMBER_EMAIL,
            long: [],
          });
          return undefined;
        });
        scenario.invitationEmail = LONG_EMAIL;
      }
      await check(
        'invitation-without-token',
        () => open('/accept-invitation', heading(own('auth.invitation.invalidTitle'))),
        (scope) => buttons(scope, own('app.common.backToHome'))
      );

      await signIn(page);

      // As the administrator of a school.
      await check(
        'dashboard',
        async () => {
          await open('/', page.getByTestId('dashboard-classroom-rr-1'));
          await loaded(page.getByTestId('admin-pending-users-banner'));
          await loaded(
            page.getByRole('region', { name: product('dashboard.overview.attention.title') })
          );
          return undefined;
        },
        (scope) => ({
          ...buttons(scope, own('billing.banner.manage'), own('admin.review')),
          'Notice open classroom': scope.getByRole('button', {
            name: startingWith(product('dashboard.overview.action.openClassroom')),
          }),
          'Notice view computers': scope.getByRole('button', {
            name: startingWith(product('dashboard.overview.action.viewComputers')),
          }),
          'Notice review': scope.getByRole('button', {
            name: startingWith(product('dashboard.overview.action.review')),
          }),
        })
      );
      await check(
        'classroom-list',
        () => open('/classrooms', button(page, LONG_CLASSROOM_NAME), button(page, 'Room 24')),
        (scope) => buttons(scope, product('classrooms.list.new'))
      );
      const openMachines = async (): Promise<Locator> => {
        await open('/classrooms', button(page, LONG_CLASSROOM_NAME));
        await press(button(page, LONG_CLASSROOM_NAME));
        await press(page.locator('#classroom-detail-tab-machines'));
        const panel = page.locator('#classroom-detail-panel-machines');
        await loaded(panel.getByText('pc-online'));
        return panel;
      };
      const pinBar = () => page.getByTestId('cp-enrollment-pin-bar');
      await check(
        'classroom-detail',
        async () => {
          await openMachines();
          await loaded(pinBar().getByText(PIN));
          return undefined;
        },
        (scope) =>
          buttons(
            scope.getByTestId('cp-enrollment-pin-bar'),
            own('cp.enrollmentPin.copy'),
            own('cp.enrollmentPin.regenerate'),
            own('cp.enrollmentPin.revoke')
          )
      );
      await check(
        'classroom-pin-confirm',
        async () => {
          await openMachines();
          await press(button(pinBar(), own('cp.enrollmentPin.revoke')));
          await loaded(pinBar().getByText(own('cp.enrollmentPin.confirmRevoke')));
          return pinBar();
        },
        (scope) =>
          buttons(
            scope,
            own('cp.enrollmentPin.confirmRevokeAction'),
            own('cp.enrollmentPin.cancel')
          )
      );
      await check(
        'classroom-enroll-dialog',
        async () => {
          const panel = await openMachines();
          await press(button(panel, product('classrooms.machines.install')));
          const shown = await dialog(product('enroll.modal.title'));
          await loaded(shown.getByTestId('cp-enrollment-pin-panel').getByText(PIN));
          await loaded(shown.getByTestId('windows-offline-installer-action'));
          return shown;
        },
        (scope) => ({
          installer: scope.getByTestId('windows-offline-installer-action').getByRole('link'),
        })
      );
      await check(
        'groups',
        () =>
          open(
            '/policies',
            button(page, RULES_GROUP_NAME),
            button(page, own('groupLibrary.openAriaLabel'))
          ),
        (scope) =>
          buttons(scope, product('groups.header.newGroup'), own('groupLibrary.openAriaLabel'))
      );
      const openLibrary = async (): Promise<Locator> => {
        await open('/policies', button(page, own('groupLibrary.openAriaLabel')));
        await press(button(page, own('groupLibrary.openAriaLabel')));
        const shown = await dialog(own('groupLibrary.title'));
        await loaded(shown.getByText(TEMPLATE_NAME));
        return shown;
      };
      await check('group-library', openLibrary);
      await check(
        'group-library-publish',
        async () => {
          const library = await openLibrary();
          await press(button(library, own('groupLibrary.manageTab')));
          await loaded(library.getByText('Exam mode'));
          return library;
        },
        (scope) => buttons(scope, own('groupLibrary.publishTemplate'))
      );
      await check(
        'group-library-template',
        async () => {
          const library = await openLibrary();
          await press(button(library, own('groupLibrary.previewAction')).first());
          const preview = page
            .getByRole('dialog')
            .filter({ has: page.getByTestId('rules-preview-modal-body') });
          await loaded(preview.getByText(/interactive-simulations/));
          return preview;
        },
        (scope) =>
          buttons(
            scope,
            own('groupLibrary.import'),
            own('groupLibrary.previous'),
            own('groupLibrary.next')
          )
      );
      await check('rules', async () => {
        await open('/policies', button(page, RULES_GROUP_NAME));
        await press(button(page, RULES_GROUP_NAME));
        await loaded(page.getByText(RULE_ROOTS[0] ?? '', { exact: true }));
        return undefined;
      });
      const openUsers = () =>
        open('/users', page.getByText(LONG_EMAIL), page.getByText(INVITED_EMAIL));
      await check('members', openUsers, (scope) => buttons(scope, own('orgUsers.inviteUser')));
      const decisions = (scope: Locator): Record<string, Locator> =>
        buttons(scope, own('app.common.approve'), own('app.common.reject'));
      await check(
        'members-requests',
        async () => {
          await openUsers();
          await press(page.getByRole('tab', { name: own('orgUsers.tabs.requests') }));
          await loaded(page.getByText(PENDING_USER_EMAIL));
          return undefined;
        },
        decisions
      );
      const userDialog = async (action: string, title: string): Promise<Locator> => {
        await openUsers();
        await press(button(page, action).first());
        return dialog(title);
      };
      await check(
        'requests',
        () => open('/domain-requests', page.getByText(PENDING_DOMAIN)),
        (scope) => buttons(scope, own('pwa.enable'))
      );
      await check(
        'request-approval',
        () =>
          open(
            `/domain-requests/approve/${PENDING_REQUEST_ID}`,
            page.getByRole('main').getByText(PENDING_DOMAIN, { exact: true })
          ),
        (scope) =>
          buttons(scope, own('domainApproval.approve.action'), own('domainApproval.reject.action'))
      );
      await check(
        'settings',
        () =>
          open(
            '/settings',
            heading(own('billing.card.title')),
            page.getByText(LONG_SCHOOL_NAME, { exact: true })
          ),
        (scope) => ({
          ...buttons(scope, own('billing.card.renewOnline'), own('pwa.enable')),
          [product('settings.security.changePassword')]: button(
            scope,
            product('settings.security.changePassword')
          ),
        })
      );
      const pendingPanel = async (): Promise<Locator> => {
        await open('/', page.getByTestId('admin-pending-users-banner'));
        await press(button(page, own('admin.review')));
        const shown = await dialog(own('admin.accessRequests'));
        await loaded(shown.getByText(PENDING_USER_EMAIL));
        return shown;
      };
      await check('pending-users', pendingPanel, decisions);

      // The rest of the dialogs have the same layout with a mouse.
      if (touch) {
        await check(
          'dialog-invite',
          () => userDialog(own('orgUsers.inviteUser'), own('orgUsers.inviteUser')),
          cancelAnd(own('orgUsers.invite.send'))
        );
        await check(
          'dialog-role',
          () => userDialog(own('orgUsers.table.makeAdmin'), own('orgUsers.roleChange.title')),
          (scope) => buttons(scope, own('app.common.cancel'))
        );
        await check(
          'dialog-reset-access',
          () => userDialog(own('orgUsers.table.resetAccess'), own('orgUsers.generateRecovery')),
          cancelAnd(own('orgUsers.generateLink'))
        );
        await check(
          'dialog-delete-account',
          () => userDialog(own('orgUsers.deleteAccount'), own('orgUsers.deleteAccount')),
          cancelAnd(own('orgUsers.deleteAccount'))
        );
        await check(
          'dialog-revoke-invitation',
          () => userDialog(own('orgUsers.revokeInvitation'), own('orgUsers.revokeInvitation')),
          cancelAnd(own('orgUsers.revokeInvitation'))
        );
        await check(
          'dialog-reject-pending-user',
          async () => {
            const panel = await pendingPanel();
            await press(button(panel, own('app.common.reject')).first());
            return dialog(own('pendingUsers.rejectTitle'));
          },
          cancelAnd(own('pendingUsers.rejectTitle'))
        );
      }

      // An invitation to an account that already has a session.
      scenario.invitationHasAccount = true;
      await check(
        'invitation-existing-account',
        () =>
          open(
            '/accept-invitation?token=rr-token',
            page.getByTestId('accept-existing-invitation-submit')
          ),
        (scope) => testIds(scope, 'accept-existing-invitation-submit')
      );

      scenario.status = STATUS.invitedElsewhere;
      await check(
        'invitation-transfer',
        () => open('/', heading(own('onboarding.gate.pendingTitle'))),
        (scope) => buttons(scope, own('onboarding.gate.changeOrg'), own('onboarding.gate.keepOrg'))
      );

      scenario.status = STATUS.manualBilling;
      await check(
        'billing-success',
        () => open('/billing/success', button(page, own('billing.cancel.back'))),
        (scope) => buttons(scope, own('billing.cancel.back'), own('app.common.logout'))
      );
      await check(
        'billing-cancel',
        () => open('/billing/cancel', heading(own('billing.cancel.title'))),
        (scope) => buttons(scope, own('billing.cancel.back'), own('app.common.logout'))
      );

      scenario.status = STATUS.noSchool;
      await check(
        'onboarding',
        () => open('/', page.getByTestId('onboarding-choose-school')),
        (scope) => testIds(scope, 'onboarding-choose-school', 'onboarding-choose-teacher')
      );
      await check(
        'onboarding-school',
        async () => {
          await open('/', page.getByTestId('onboarding-choose-school'));
          await press(page.getByTestId('onboarding-choose-school'));
          await loaded(page.getByTestId('onboarding-org-name'));
          return undefined;
        },
        (scope) => testIds(scope, 'onboarding-request-public-center')
      );
      await check(
        'onboarding-teacher',
        async () => {
          await open('/', page.getByTestId('onboarding-choose-teacher'));
          await press(page.getByTestId('onboarding-choose-teacher'));
          await expect(page.getByTestId('onboarding-target-org')).toContainText(LONG_SCHOOL_NAME);
          return undefined;
        },
        (scope) => testIds(scope, 'onboarding-wait-invite')
      );

      scenario.status = STATUS.waiting;
      await check(
        'waiting',
        () => open('/', page.getByTestId('waiting-check-now')),
        (scope) => testIds(scope, 'waiting-check-now', 'waiting-cancel')
      );

      scenario.status = STATUS.platformAdmin;
      await check(
        'platform-panel',
        () =>
          open(
            '/',
            page.getByTestId('manual-request-rr-billing-1'),
            page.getByText('manual_request.approved_with_extended_grace_period', { exact: false })
          ),
        (scope) =>
          buttons(
            scope.getByTestId('manual-request-rr-billing-1'),
            own('platform.approveException'),
            own('app.common.reject')
          )
      );

      // The app takes the role from the stored session.
      const teacher = await mockWrapperData(page, teacherReads);
      teacher.status = STATUS.teacher;
      await page.clock.setFixedTime(TEACHER_NOW);
      await page.evaluate(
        (user) => localStorage.setItem('openpath_user', JSON.stringify(user)),
        TEACHER_USER
      );
      await check(
        'teacher-dashboard',
        () =>
          open(
            '/',
            heading(product('teacher.dashboard.hero.greeting')),
            button(page, product('teacher.today.viewDetails'))
          ),
        (scope) => buttons(scope, product('teacher.today.viewDetails'))
      );
    });
  });
}

// The users are tables from tablets up; a wide monitor shows each address and its actions whole.
const LARGE_TABLET = { width: 1366, height: 1024, touch: true };
const TABLE_SCREENS = [
  ...SCREENS.filter((screen) => screen.width >= 768),
  LARGE_TABLET,
  { width: 1536, height: 864, touch: false },
];

for (const { width, height, touch } of TABLE_SCREENS) {
  for (const language of ['en', 'es'] as const) {
    const size = `${String(width)}x${String(height)} ${touch ? 'touch' : 'mouse'} in ${language}`;

    test.describe(`Responsive wrapper tables ${size}`, () => {
      test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch });

      test(`shows readable e-mail addresses at ${size} @responsive`, async ({ page }) => {
        test.setTimeout(90_000);
        await mockWrapperData(page);
        const { check } = await startWalk(page, {
          label: size,
          shotPrefix: `tables-${String(width)}-${language}`,
          width,
          touch,
          language,
        });
        page.setDefaultNavigationTimeout(20_000);
        await signIn(page);

        const own = (key: Parameters<typeof translateClassroomPathText>[1]): string =>
          translateClassroomPathText(language, key);
        const buttons = (scope: Locator, ...keys: Parameters<typeof own>[0][]) =>
          Object.fromEntries(
            keys.map((key) => [
              own(key),
              scope.getByRole('button', { name: own(key), exact: true }),
            ])
          );
        const expectReadablePendingUsers = async (scope: Locator, name: string) => {
          await loaded(scope.getByText(PENDING_USER_EMAIL));
          await expectReadableAddresses(scope, `${size} [${name}]`, {
            everyday: EVERYDAY_PENDING_EMAIL,
            long: [PENDING_USER_EMAIL],
          });
        };
        const decisions = (scope: Locator) =>
          buttons(scope, 'app.common.approve', 'app.common.reject');

        await check(
          'members',
          async () => {
            await page.goto('/users');
            const table = page.getByTestId('users-table');
            await loaded(table.getByText(LONG_EMAIL));
            await expectReadableAddresses(table, `${size} [members]`, {
              everyday: MEMBER_EMAIL,
              long: [LONG_EMAIL, INVITED_EMAIL],
              wide: width >= 1536,
            });
            if (!touch) {
              await expectCompactActions(table, `${size} [members]`, width >= 1536 ? 1 : 2);
            }
            return undefined;
          },
          (scope) =>
            buttons(
              scope,
              'orgUsers.table.makeAdmin',
              'orgUsers.table.resetAccess',
              'orgUsers.deleteAccount',
              'orgUsers.table.resend',
              'orgUsers.revokeInvitation'
            )
        );
        await check(
          'members-requests',
          async () => {
            await page.goto('/users');
            await press(page.getByRole('tab', { name: own('orgUsers.tabs.requests') }));
            await expectReadablePendingUsers(page.getByRole('main'), 'members-requests');
            return undefined;
          },
          decisions
        );
        await check(
          'pending-users',
          async () => {
            await page.goto('/');
            await loaded(page.getByTestId('admin-pending-users-banner'));
            const review = own('admin.review');
            await press(page.getByRole('button', { name: review, exact: true }));
            const panel = page.getByRole('dialog');
            await expectReadablePendingUsers(panel, 'pending-users');
            return panel;
          },
          decisions
        );
      });
    });
  }
}

const longMachineExemption = {
  id: 'rr-long-exemption',
  machineId: 'rr-1-m3',
  machineHostname: LONG_HOSTNAME,
  classroomId: 'rr-1',
  scheduleId: null,
  groupId: 'rg-long',
  source: 'operational',
  reason: 'Practical exam for the vocational training students',
  createdBy: 'admin',
  createdAt: TEACHER_NOW.toISOString(),
  expiresAt: TEACHER_NOW.toISOString(),
};

for (const language of ['en', 'es'] as const) {
  const { width, height, touch } = LARGE_TABLET;
  const size = `${String(width)}x${String(height)} touch in ${language}`;

  test.describe(`Responsive wrapper classroom panes ${size}`, () => {
    test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch });

    test(`shows a long machine name and its exemption at ${size} @responsive`, async ({ page }) => {
      test.setTimeout(90_000);
      await mockWrapperData(page, {
        'classrooms.listExemptions': () => ({ exemptions: [longMachineExemption] }),
      });
      const { check } = await startWalk(page, {
        label: size,
        shotPrefix: `panes-${String(width)}-${language}`,
        width,
        touch,
        language,
      });
      page.setDefaultNavigationTimeout(20_000);
      await signIn(page);

      await check('classroom-exempt-long-name', async () => {
        await page.goto('/classrooms');
        const listed = page.getByRole('button', { name: LONG_CLASSROOM_NAME, exact: true });
        await press(listed);
        await press(page.locator('#classroom-detail-tab-machines'));
        const panel = page.locator('#classroom-detail-panel-machines');
        const name = panel.getByText(LONG_HOSTNAME, { exact: true });
        const label = panel.getByText(longMachineExemption.reason);
        await loaded(label);
        await expect(listed, 'the classroom list stays beside the detail').toBeVisible();

        for (const [what, text] of [
          ['machine name', name],
          ['exemption label', label],
        ] as const) {
          const { cutBy, ellipsis } = await text.evaluate((element) => ({
            cutBy: element.scrollWidth - element.clientWidth,
            ellipsis: getComputedStyle(element).textOverflow === 'ellipsis',
          }));
          expect.soft(cutBy, `${size} ${what} is cut, px`).toBeLessThanOrEqual(0);
          expect.soft(ellipsis, `${size} ${what} ends in an ellipsis`).toBe(false);
        }
        const shown = await drawnLines(name);
        expect
          .soft(shown.length, `${size} lines of the machine name:\n  ${shown.join('\n  ')}`)
          .toBeLessThanOrEqual(2);
        await name.evaluate((element) => element.scrollIntoView({ block: 'center' }));
        return undefined;
      });
    });
  });
}

test.describe('Responsive wrapper layout smoke', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

  test('the sign-in screen fits a phone @responsive @commit-smoke', async ({ page }) => {
    const { check } = await startWalk(page, {
      label: '360x740 touch',
      shotPrefix: 'smoke-360',
      width: 360,
      touch: true,
      language: 'en',
    });
    await check(
      'login',
      async () => {
        await page.goto('/login');
        await loaded(page.getByTestId('login-email'));
        return undefined;
      },
      (scope) => ({ submit: scope.getByTestId('login-submit') })
    );
  });
});

for (const width of [390, 1280]) {
  test.describe(`Register divider at ${String(width)}`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: false, isMobile: false });

    test('keeps its line apart from the button and the form @responsive', async ({ page }) => {
      await mockWrapperData(page);
      await page.goto('/register');
      await loaded(page.getByTestId('register-email'));
      // Without a Google client the button above ends in a retry, which makes it taller.
      await loaded(
        page.getByRole('button', {
          name: translateClassroomPathText('en', 'google.retry'),
          exact: true,
        })
      );

      const gaps = await page.locator('form').evaluate((form) => {
        const line = form.previousElementSibling as Element;
        const google = line.previousElementSibling?.querySelector(
          '[data-testid="google-login-container"]'
        ) as Element;
        const label = form.querySelector('label') as Element;
        const drawn = line.getBoundingClientRect();
        return {
          above: Math.round(drawn.top - google.getBoundingClientRect().bottom),
          below: Math.round(label.getBoundingClientRect().top - drawn.bottom),
        };
      });

      expect(gaps).toEqual({ above: 24, below: 24 });
    });
  });
}

for (const language of ['en', 'es'] as const) {
  test.describe(`Groups header beside the sidebar in ${language}`, () => {
    // The narrowest width with the desktop layout, with the wrapper's button in the header.
    test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });

    test('keeps each button label on one line @responsive', async ({ page }) => {
      await mockWrapperData(page);
      await page.addInitScript(
        (locale) => localStorage.setItem('openpath.locale', locale),
        language
      );
      await signIn(page);
      await page.goto('/policies');

      const tabs = ['tabMy', 'tabAll', 'tabLibrary'].map((key) =>
        page.getByRole('button', {
          name: new RegExp(`^${translateProductText(language, `groups.header.${key}`)}`),
        })
      );
      const actions = [
        translateProductText(language, 'groups.header.newGroup'),
        translateClassroomPathText(language, 'groupLibrary.openAriaLabel'),
      ].map((name) => page.getByRole('button', { name, exact: true }));
      for (const button of [...tabs, ...actions]) {
        await loaded(button);
        const lines = await drawnLines(button);
        expect.soft(lines.length, lines.join(' / ')).toBe(1);
      }
      expect(
        await page.locator('main').evaluate((element) => element.scrollWidth - element.clientWidth),
        'main, px wider than its space'
      ).toBe(0);
    });
  });
}
