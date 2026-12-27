/**
 * Mocked reads for responsive.spec.ts on top of the public SPA's own: the
 * wrapper's procedures, with long names and addresses, so each screen is measured
 * with the content that stresses its layout. A spec switches what the account is
 * (administrator, without a school, waiting...) by changing `scenario`.
 */

import type { Page } from '@playwright/test';

import {
  createOnboardingPolicy,
  type OnboardingPolicy,
} from '@classroompath/contracts/onboarding-policy';
import type { OnboardingStatusDto } from '@classroompath/presenters/onboarding';

import { mockResponsiveData } from '../../../upstream/openpath/react-spa/e2e/fixtures/responsive-data';

const DAY = 86_400_000;
const inDays = (days: number): string => new Date(Date.now() + days * DAY).toISOString();

export const LONG_SCHOOL_NAME =
  'Northern District Vocational and Secondary Education Center (Example)';
export const LONG_PERSON_NAME = 'Maria Fernanda Gonzalez de la Torre y Villanueva';
export const LONG_EMAIL =
  'maria.fernanda.gonzalez.de.la.torre.villanueva@secondary-school.example.org';
export const INVITED_EMAIL =
  'alejandro.maximiliano.fernandez.de.cordoba@vocational-training.example.org';
export const PENDING_USER_EMAIL =
  'guillermina.esperanza.rodriguez.santamaria@adult-education.example.org';
/** Addresses of everyday length, one in each table of users. */
export const MEMBER_EMAIL = 'carlos.martin@school.example.org';
export const EVERYDAY_PENDING_EMAIL = 'luis.gil@school.example.org';
export const PENDING_REQUEST_ID = 'rr-request-1';
export const TEMPLATE_NAME = 'Science and Mathematics Learning Resources for Secondary Education';
export const PIN = '48213977';

const policy = (billingMode: 'stripe' | 'manual'): OnboardingPolicy =>
  createOnboardingPolicy({ allowSelfServiceOrgs: true, allowOrgDirectory: true, billingMode });

const member = (role: 'admin' | 'teacher'): OnboardingStatusDto => ({
  hasMembership: true,
  isWaiting: false,
  organization: { id: 'rr-school', name: LONG_SCHOOL_NAME, role },
  pendingInvitation: null,
  platformAdmin: false,
  // In its grace period, so the billing banner shows.
  billing: {
    hasActiveEntitlement: true,
    source: 'stripe',
    status: 'grace_period',
    productKind: 'annual',
    classroomLimit: 30,
    currentPeriodEnd: inDays(10),
    graceEndsAt: inDays(10),
    cancelAtPeriodEnd: false,
    expiresAt: null,
  },
  policy: policy('stripe'),
});

const noSchool: OnboardingStatusDto = {
  hasMembership: false,
  isWaiting: false,
  organization: null,
  pendingInvitation: null,
  platformAdmin: false,
  billing: null,
  policy: policy('stripe'),
};

export const STATUS = {
  admin: member('admin'),
  teacher: member('teacher'),
  noSchool,
  waiting: { ...noSchool, isWaiting: true },
  platformAdmin: { ...noSchool, platformAdmin: true },
  /** A checkout that cannot be finished online, which stays on screen. */
  manualBilling: { ...noSchool, policy: policy('manual') },
  invitedElsewhere: {
    ...member('admin'),
    pendingInvitation: {
      organizationId: 'rr-other-school',
      organizationName: 'Southern District Adult Education Institute (Example)',
      role: 'teacher',
      requiresMigration: true,
    },
  },
} satisfies Record<string, OnboardingStatusDto>;

export interface Scenario {
  status: OnboardingStatusDto;
  invitationHasAccount: boolean;
  invitationEmail: string;
}

const members = [
  { name: LONG_PERSON_NAME, email: LONG_EMAIL, roles: ['admin', 'teacher'], isActive: true },
  { name: 'Ana Ruiz', email: 'ana.ruiz@school.example.org', roles: ['teacher'], isActive: true },
  {
    name: 'Carlos Martin',
    email: MEMBER_EMAIL,
    roles: ['teacher'],
    isActive: false,
  },
].map(({ roles, ...user }, index) => ({
  ...user,
  id: `rr-user-${String(index + 1)}`,
  roles: roles.map((role) => ({ role, groupIds: [] })),
}));

const invitations = [
  {
    id: 'rr-invitation-1',
    name: 'Alejandro Maximiliano Fernandez de Cordoba',
    email: INVITED_EMAIL,
    role: 'teacher',
    expiresAt: inDays(6),
  },
];

const pendingUsers = [
  {
    userId: 'rr-pending-user-0001',
    name: 'Guillermina Esperanza Rodriguez Santamaria',
    email: PENDING_USER_EMAIL,
    createdAt: inDays(-1),
  },
  {
    userId: 'rr-pending-user-0002',
    name: 'Luis Gil',
    email: EVERYDAY_PENDING_EMAIL,
    createdAt: inDays(-3),
  },
];

const templates = [TEMPLATE_NAME, 'Essentials'].map((displayName, index) => ({
  id: `rr-template-${String(index + 1)}`,
  name: `template-${String(index + 1)}`,
  displayName,
  description: 'Sites that the departments of the school use during their classes.',
  ruleCount: 128,
}));

const templateRules = [
  {
    id: 'rr-template-rule-1',
    type: 'whitelist',
    value: 'interactive-simulations.science-education-platform.example',
  },
  {
    id: 'rr-template-rule-2',
    type: 'blocked_path',
    value: 'video-platform.example/channels/entertainment/recommended-for-students',
  },
  { id: 'rr-template-rule-3', type: 'blocked_subdomain', value: 'games.example.org' },
];

const manualRequests = (['pending', 'pending', 'approved'] as const).map((status, index) => ({
  id: `rr-billing-${String(index + 1)}`,
  organizationName: index === 0 ? LONG_SCHOOL_NAME : `School ${String(index + 1)}`,
  kind: index === 1 ? 'custom_quote' : 'public_campaign',
  classrooms: 120,
  status,
  note: 'Public school applying to the campaign; the invoice goes to the education department.',
  resolutionNote: status === 'approved' ? 'Approved for the whole school year.' : null,
}));

const entitlements = [
  {
    organizationId: 'organization-7f9c2ba4-e884-41f1-b1a0-1c2d3e4f5a6b',
    organizationName: LONG_SCHOOL_NAME,
    productKind: 'public_campaign',
    classroomLimit: 120,
    status: 'grace_period',
    source: 'manual',
    currentPeriodEnd: inDays(200),
    graceEndsAt: inDays(214),
    expiresAt: null,
    updatedAt: inDays(-2),
  },
];

const auditTrail = [
  {
    id: 'rr-audit-1',
    action: 'manual_request.approved_with_extended_grace_period',
    createdAt: inDays(-2),
    actorType: 'platform_admin',
    targetType: 'organization',
    targetId: 'organization-7f9c2ba4-e884-41f1-b1a0-1c2d3e4f5a6b',
  },
];

/** A later call takes precedence over an earlier one; `extra` wins over the reads here. */
export async function mockWrapperData(
  page: Page,
  extra: Parameters<typeof mockResponsiveData>[1] = {}
): Promise<Scenario> {
  const scenario: Scenario = {
    status: STATUS.admin,
    invitationHasAccount: false,
    invitationEmail: LONG_EMAIL,
  };

  // Without a Google client, whatever the shell that runs the tests has set.
  await page.route('**/api/config', (route) => route.fulfill({ json: {} }));
  await mockResponsiveData(page, {
    'onboarding.status': () => scenario.status,
    'onboarding.listOrganizations': () => [{ id: 'rr-school', name: LONG_SCHOOL_NAME }],
    'auth.getInvitation': () => ({
      name: LONG_PERSON_NAME,
      email: scenario.invitationEmail,
      role: 'teacher',
      organizationName: LONG_SCHOOL_NAME,
      hasExistingAccount: scenario.invitationHasAccount,
      currentOrganizationName: scenario.invitationHasAccount ? 'School 2' : null,
    }),
    'users.list': () => members,
    'users.listInvitations': () => invitations,
    'pendingUsers.list': () => pendingUsers,
    'templates.list': () => templates,
    'templates.listRulesPaginated': () => ({
      total: 128,
      rules: templateRules,
      hasMore: true,
    }),
    'requests.listGroups': () => [
      {
        id: 'rg-long',
        name: 'Advanced Vocational Training - Web Development Allowed Sites',
        path: 'rg-long',
        ownerUserId: 'rr-user-2',
        ownerName: LONG_PERSON_NAME,
      },
    ],
    'enrollmentPin.getActivePin': () => ({
      active: true,
      pin: PIN,
      expiresAt: inDays(1),
      useCount: 12,
    }),
    'billing.listManualRequests': () => manualRequests,
    'billing.listEntitlements': () => entitlements,
    'billing.getAuditTrail': () => auditTrail,
    'push.getStatus': () => ({ pushEnabled: true, subscriptions: [] }),
    ...extra,
  });
  // The one mutation a walk triggers by itself; the shared helper answers reads only.
  await page.route(/\/trpc\/auth\.refresh/, (route) => {
    const url = new URL(route.request().url());
    const answers = url.pathname.split(',').map(() => ({ result: { data: {} } }));
    return route.fulfill({
      json: url.searchParams.get('batch') === '1' ? answers : answers[0],
    });
  });
  await page.route('**/api/enroll/*/ticket', (route) =>
    route.fulfill({ json: { success: true, enrollmentToken: 'responsive-ticket' } })
  );

  return scenario;
}
