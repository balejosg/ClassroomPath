/**
 * ClassroomPath requests integration tests (/cp/trpc/requests.*)
 */

import { TEST_JWT_SECRET } from '../helpers/test-env.js';

import { test, describe } from 'node:test';
import assert from 'node:assert';
import { eq, and } from 'drizzle-orm';

import {
  trpcMutate,
  trpcQuery,
  parseTRPC,
  bearerAuth,
  assertStatus,
  resetDb,
  uniqueEmail,
} from '../test-utils.js';
import { ensureOpenPathUser, signToken, useIntegrationServer } from './harness.js';
import { createTenantScenario } from './scenario-builder.js';

import { db } from '../../src/db/index.js';
import * as cpSchema from '../../src/db/schema.js';
import { openpathDb, openpathSchema } from '../../src/db/openpath.js';

const integration = useIntegrationServer({ resetBeforeStart: true });

function buildScenario() {
  return createTenantScenario({ baseUrl: integration.baseUrl, jwtSecret: TEST_JWT_SECRET });
}

async function seedGroupForOrg(params: { orgId: string; groupId: string }) {
  await openpathDb.insert(openpathSchema.whitelistGroups).values({
    id: params.groupId,
    name: params.groupId,
    displayName: params.groupId,
    enabled: 1,
  });

  await db.insert(cpSchema.cpOrganizationGroups).values({
    id: `og-${params.orgId}-${params.groupId}`,
    organizationId: params.orgId,
    groupId: params.groupId,
    publicName: params.groupId,
  });
}

async function seedRequest(params: { requestId: string; groupId: string; domain: string }) {
  await openpathDb.insert(openpathSchema.requests).values({
    id: params.requestId,
    domain: params.domain,
    requesterEmail: 'requester@test.local',
    groupId: params.groupId,
    status: 'pending',
  });
}

async function seedTeacherRoleOwnership(params: {
  userId: string;
  groupId: string;
}): Promise<void> {
  const roleId = `role-${params.userId}`;
  await openpathDb.insert(openpathSchema.roles).values({
    id: roleId,
    userId: params.userId,
    role: 'teacher',
    groupIds: [params.groupId],
    createdBy: params.userId,
  });
  await openpathDb
    .insert(openpathSchema.roleGroups)
    .values({ roleId, groupId: params.groupId })
    .onConflictDoNothing();
}

function createMockPushSubscription(label: string) {
  const suffix = encodeURIComponent(label);
  return {
    endpoint: `https://push.example.test/${suffix}`,
    expirationTime: null,
    keys: {
      p256dh: `p256dh-${suffix}`,
      auth: `auth-${suffix}`,
    },
  };
}

describe('ClassroomPath requests integration (/cp/trpc)', async () => {
  test('approve creates whitelist rule and marks request approved', async () => {
    await resetDb();

    const userId = 'req-admin-1';
    const email = uniqueEmail('req-admin-1');
    const orgId = 'org-req-1';
    const groupId = 'group-req-1';
    const requestId = 'request-req-1';

    await ensureOpenPathUser({ userId, email, name: 'Req Admin' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Req Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await seedGroupForOrg({ orgId, groupId });
    await seedRequest({ requestId, groupId, domain: 'example.com' });

    const resp = await trpcMutate(
      integration.baseUrl,
      'requests.approve',
      { id: requestId },
      bearerAuth(token)
    );
    assertStatus(resp, 200);

    const createdRule = await openpathDb
      .select()
      .from(openpathSchema.whitelistRules)
      .where(
        and(
          eq(openpathSchema.whitelistRules.groupId, groupId),
          eq(openpathSchema.whitelistRules.type, 'whitelist'),
          eq(openpathSchema.whitelistRules.value, 'example.com')
        )
      )
      .limit(1);
    assert.strictEqual(createdRule.length, 1);

    const updatedRequest = await openpathDb
      .select()
      .from(openpathSchema.requests)
      .where(eq(openpathSchema.requests.id, requestId))
      .limit(1);
    assert.strictEqual(updatedRequest[0]?.status, 'approved');
  });

  test('approve whitelists the requested family by default', async () => {
    await resetDb();

    const userId = 'req-admin-root-legacy';
    const email = uniqueEmail('req-admin-root-legacy');
    const orgId = 'org-req-root-legacy';
    const groupId = 'group-req-root-legacy';
    const requestId = 'request-req-root-legacy';

    await ensureOpenPathUser({ userId, email, name: 'Req Root Legacy Admin' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Req Root Legacy Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await seedGroupForOrg({ orgId, groupId });
    await seedRequest({ requestId, groupId, domain: 'es.wikipedia.org' });

    const resp = await trpcMutate(
      integration.baseUrl,
      'requests.approve',
      { id: requestId },
      bearerAuth(token)
    );
    assertStatus(resp, 200);

    const createdRule = await openpathDb
      .select()
      .from(openpathSchema.whitelistRules)
      .where(
        and(
          eq(openpathSchema.whitelistRules.groupId, groupId),
          eq(openpathSchema.whitelistRules.type, 'whitelist'),
          eq(openpathSchema.whitelistRules.value, 'wikipedia.org')
        )
      )
      .limit(1);
    assert.strictEqual(createdRule.length, 1);

    const exactHostRule = await openpathDb
      .select()
      .from(openpathSchema.whitelistRules)
      .where(
        and(
          eq(openpathSchema.whitelistRules.groupId, groupId),
          eq(openpathSchema.whitelistRules.type, 'whitelist'),
          eq(openpathSchema.whitelistRules.value, 'es.wikipedia.org')
        )
      )
      .limit(1);
    assert.strictEqual(exactHostRule.length, 0);
  });

  for (const [index, rule] of ['file://', 'localhost'].entries()) {
    test(`approve turns a ${rule} request into that whitelist rule`, async () => {
      await resetDb();

      const suffix = `local-${index}`;
      const userId = `req-admin-${suffix}`;
      const email = uniqueEmail(userId);
      const orgId = `org-req-${suffix}`;
      const groupId = `group-req-${suffix}`;
      const requestId = `request-req-${suffix}`;

      await ensureOpenPathUser({ userId, email, name: 'Req Local Admin' });
      const token = signToken({
        jwtSecret: TEST_JWT_SECRET,
        userId,
        email,
        name: 'Req Local Admin',
        roles: [{ role: 'admin', groupIds: [] }],
      });
      await buildScenario().seedOrganizationForToken({
        token,
        organizationName: `Org ${orgId}`,
        organizationId: orgId,
      });
      await seedGroupForOrg({ orgId, groupId });
      await seedRequest({ requestId, groupId, domain: rule });

      const resp = await trpcMutate(
        integration.baseUrl,
        'requests.approve',
        { id: requestId, duration: '1h' },
        bearerAuth(token)
      );
      assertStatus(resp, 200);

      const rules = await openpathDb
        .select()
        .from(openpathSchema.whitelistRules)
        .where(eq(openpathSchema.whitelistRules.groupId, groupId));
      assert.deepStrictEqual(
        rules.map(({ type, value }) => ({ type, value })),
        [{ type: 'whitelist', value: rule }]
      );
      assert.ok(rules[0]?.expiresAt);
    });
  }

  test('approve is blocked for cross-tenant request', async () => {
    await resetDb();

    const adminAId = 'req-admin-a';
    const adminAEmail = uniqueEmail('req-admin-a');
    const orgA = 'org-a';
    const orgB = 'org-b';
    const groupB = 'group-b';
    const requestId = 'request-cross-tenant';

    await ensureOpenPathUser({ userId: adminAId, email: adminAEmail, name: 'Admin A' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminAId,
      email: adminAEmail,
      name: 'Admin A',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: 'Org A',
      organizationId: orgA,
    });
    await db.insert(cpSchema.cpOrganizations).values({
      id: orgB,
      name: 'Org B',
      createdBy: adminAId,
    });
    await seedGroupForOrg({ orgId: orgB, groupId: groupB });
    await seedRequest({ requestId, groupId: groupB, domain: 'cross-tenant.com' });

    const resp = await trpcMutate(
      integration.baseUrl,
      'requests.approve',
      { id: requestId },
      bearerAuth(token)
    );
    assertStatus(resp, 403);
    const parsed = await parseTRPC(resp);
    assert.strictEqual(parsed.code, 'FORBIDDEN');
  });

  test('teacher requires group permission to approve', async () => {
    await resetDb();

    const teacherId = 'req-teacher-1';
    const teacherEmail = uniqueEmail('req-teacher-1');
    const orgId = 'org-teacher-1';
    const groupId = 'group-teacher-1';
    const requestId = 'request-teacher-1';

    await ensureOpenPathUser({ userId: teacherId, email: teacherEmail, name: 'Teacher 1' });
    const deniedToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: teacherId,
      email: teacherEmail,
      name: 'Teacher 1',
      roles: [{ role: 'teacher', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token: deniedToken,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
      membershipRole: 'teacher',
    });
    await seedGroupForOrg({ orgId, groupId });
    await seedRequest({ requestId, groupId, domain: 'teacher-denied.com' });

    const deniedResp = await trpcMutate(
      integration.baseUrl,
      'requests.approve',
      { id: requestId },
      bearerAuth(deniedToken)
    );
    assertStatus(deniedResp, 403);

    const allowedToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: teacherId,
      email: teacherEmail,
      name: 'Teacher 1',
      roles: [{ role: 'teacher', groupIds: [groupId] }],
    });

    await seedTeacherRoleOwnership({ userId: teacherId, groupId });

    const allowedResp = await trpcMutate(
      integration.baseUrl,
      'requests.approve',
      { id: requestId },
      bearerAuth(allowedToken)
    );
    assertStatus(allowedResp, 200);
  });

  test('push.subscribe stores subscriptions only for teacher-accessible tenant groups', async () => {
    await resetDb();

    const teacherId = 'req-push-teacher';
    const teacherEmail = uniqueEmail('req-push-teacher');
    const orgId = 'org-push-teacher';
    const ownedGroupId = 'group-push-owned';
    const otherGroupId = 'group-push-other';

    await ensureOpenPathUser({ userId: teacherId, email: teacherEmail, name: 'Push Teacher' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: teacherId,
      email: teacherEmail,
      name: 'Push Teacher',
      roles: [{ role: 'teacher', groupIds: [ownedGroupId] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
      membershipRole: 'teacher',
    });
    await seedGroupForOrg({ orgId, groupId: ownedGroupId });
    await seedGroupForOrg({ orgId, groupId: otherGroupId });
    await seedTeacherRoleOwnership({ userId: teacherId, groupId: ownedGroupId });

    const deniedResp = await trpcMutate(
      integration.baseUrl,
      'push.subscribe',
      {
        subscription: createMockPushSubscription('denied'),
        groupIds: [otherGroupId],
      },
      bearerAuth(token)
    );
    assertStatus(deniedResp, 403);

    const allowedResp = await trpcMutate(
      integration.baseUrl,
      'push.subscribe',
      {
        subscription: createMockPushSubscription('allowed'),
        groupIds: [ownedGroupId],
      },
      bearerAuth(token)
    );
    assertStatus(allowedResp, 200);

    const parsed = (await parseTRPC(allowedResp)) as {
      data?: { success?: boolean; subscriptionId?: string; groupIds?: string[] };
    };
    assert.strictEqual(parsed.data?.success, true);
    assert.ok(parsed.data?.subscriptionId);
    assert.deepStrictEqual(parsed.data?.groupIds, [ownedGroupId]);
  });

  test('notification approve action uses cookie session to approve one pending request', async () => {
    await resetDb();

    const teacherId = 'req-action-teacher';
    const teacherEmail = uniqueEmail('req-action-teacher');
    const orgId = 'org-action-teacher';
    const groupId = 'group-action-owned';
    const requestId = 'request-action-approve';

    await ensureOpenPathUser({ userId: teacherId, email: teacherEmail, name: 'Action Teacher' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: teacherId,
      email: teacherEmail,
      name: 'Action Teacher',
      roles: [{ role: 'teacher', groupIds: [groupId] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
      membershipRole: 'teacher',
    });
    await seedGroupForOrg({ orgId, groupId });
    await seedTeacherRoleOwnership({ userId: teacherId, groupId });
    await seedRequest({ requestId, groupId, domain: 'approve-from-notification.test' });

    const response = await fetch(
      `${integration.baseUrl}/cp/notification-actions/domain-request/approve`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `cp_access_token=${token}`,
          Origin: integration.baseUrl,
        },
        body: JSON.stringify({ requestId }),
      }
    );

    assertStatus(response, 200);
    assert.deepStrictEqual(await response.json(), {
      status: 'approved',
      requestId,
    });

    const updatedRequest = await openpathDb
      .select()
      .from(openpathSchema.requests)
      .where(eq(openpathSchema.requests.id, requestId))
      .limit(1);
    assert.strictEqual(updatedRequest[0]?.status, 'approved');
  });

  test('reject marks request rejected and stores resolution note', async () => {
    await resetDb();

    const userId = 'req-admin-reject';
    const email = uniqueEmail('req-admin-reject');
    const orgId = 'org-reject';
    const groupId = 'group-reject';
    const requestId = 'request-reject';

    await ensureOpenPathUser({ userId, email, name: 'Reject Admin' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Reject Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await seedGroupForOrg({ orgId, groupId });
    await seedRequest({ requestId, groupId, domain: 'reject-me.com' });

    const resp = await trpcMutate(
      integration.baseUrl,
      'requests.reject',
      { id: requestId, reason: 'Educational policy' },
      bearerAuth(token)
    );
    assertStatus(resp, 200);

    const updatedRequest = await openpathDb
      .select()
      .from(openpathSchema.requests)
      .where(eq(openpathSchema.requests.id, requestId))
      .limit(1);
    assert.strictEqual(updatedRequest[0]?.status, 'rejected');
    assert.strictEqual(updatedRequest[0]?.resolutionNote, 'Educational policy');
  });

  test('create rejects tenant request without groupId', async () => {
    await resetDb();

    const userId = 'req-create-mg';
    const email = uniqueEmail('req-create-mg');
    const orgId = 'org-cmg';
    const groupId = 'grp-cmg';

    await ensureOpenPathUser({ userId, email, name: 'Create Missing Group' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Create Missing Group',
      roles: [{ role: 'teacher', groupIds: [groupId] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
      membershipRole: 'teacher',
    });
    await seedGroupForOrg({ orgId, groupId });

    const createResp = await trpcMutate(
      integration.baseUrl,
      'requests.create',
      {
        domain: 'missing-groupid.test',
        reason: 'missing group id regression',
      },
      bearerAuth(token)
    );
    assertStatus(createResp, 400);

    const parsed = await parseTRPC(createResp);
    assert.strictEqual(parsed.code, 'BAD_REQUEST');
    assert.strictEqual(parsed.error, 'groupId is required for tenant requests');
  });

  test('create with valid groupId is visible in tenant queue', async () => {
    await resetDb();

    const userId = 'req-create-vis';
    const email = uniqueEmail('req-create-vis');
    const orgId = 'org-cv';
    const groupId = 'grp-cv';

    await ensureOpenPathUser({ userId, email, name: 'Create Visible' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Create Visible',
      roles: [{ role: 'teacher', groupIds: [groupId] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
      membershipRole: 'teacher',
    });
    await seedGroupForOrg({ orgId, groupId });
    await seedTeacherRoleOwnership({ userId, groupId });

    const createResp = await trpcMutate(
      integration.baseUrl,
      'requests.create',
      {
        domain: 'tenant-visible-request.test',
        groupId,
        reason: 'tenant scoped create',
      },
      bearerAuth(token)
    );
    assertStatus(createResp, 200);

    const listResp = await trpcQuery(
      integration.baseUrl,
      'requests.list',
      { status: 'pending' },
      bearerAuth(token)
    );
    assertStatus(listResp, 200);

    const parsed = (await parseTRPC(listResp)) as {
      data?: Array<{ domain: string; groupId: string }>;
    };
    const rows = parsed.data ?? [];
    const created = rows.find((row) => row.domain === 'tenant-visible-request.test');
    assert.ok(created, 'created request should appear in tenant list');
    assert.strictEqual(created?.groupId, groupId);
  });

  test('create keeps the exact host and duplicate detection is host-based', async () => {
    await resetDb();

    const userId = 'req-create-root';
    const email = uniqueEmail('req-create-root');
    const orgId = 'org-create-root';
    const groupId = 'grp-create-root';

    await ensureOpenPathUser({ userId, email, name: 'Create Root' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Create Root',
      roles: [{ role: 'teacher', groupIds: [groupId] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
      membershipRole: 'teacher',
    });
    await seedGroupForOrg({ orgId, groupId });
    await seedTeacherRoleOwnership({ userId, groupId });

    const createResp = await trpcMutate(
      integration.baseUrl,
      'requests.create',
      {
        domain: 'es.wikipedia.org',
        groupId,
        reason: 'tenant scoped root create',
      },
      bearerAuth(token)
    );
    assertStatus(createResp, 200);
    const parsed = (await parseTRPC(createResp)) as {
      data?: { domain: string };
    };
    assert.strictEqual(parsed.data?.domain, 'es.wikipedia.org');

    const duplicateResp = await trpcMutate(
      integration.baseUrl,
      'requests.create',
      {
        domain: 'HTTPS://ES.Wikipedia.org./wiki',
        groupId,
        reason: 'same host duplicate',
      },
      bearerAuth(token)
    );
    assertStatus(duplicateResp, 409);

    const siblingResp = await trpcMutate(
      integration.baseUrl,
      'requests.create',
      {
        domain: 'mobile.wikipedia.org',
        groupId,
        reason: 'sibling host is a different request',
      },
      bearerAuth(token)
    );
    assertStatus(siblingResp, 200);
  });

  test('listGroups returns groups for tenant admin', async () => {
    await resetDb();

    const userId = 'req-admin-listgroups';
    const email = uniqueEmail('req-admin-listgroups');
    const orgId = 'org-listgroups';
    const groupId = 'group-listgroups-1';

    await ensureOpenPathUser({ userId, email, name: 'ListGroups Admin' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'ListGroups Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await seedGroupForOrg({ orgId, groupId });

    const resp = await trpcQuery(
      integration.baseUrl,
      'requests.listGroups',
      undefined,
      bearerAuth(token)
    );
    assertStatus(resp, 200);

    const parsed = (await parseTRPC(resp)) as {
      data?: Array<{ name: string; path: string }>;
    };

    const groups = parsed.data ?? [];
    assert.ok(
      groups.some((g) => g.path === groupId),
      'expected group in listGroups results'
    );
  });

  test('stats counts requests by status for tenant admin', async () => {
    await resetDb();

    const userId = 'req-admin-stats';
    const email = uniqueEmail('req-admin-stats');
    const orgId = 'org-stats';
    const groupId = 'group-stats-1';

    await ensureOpenPathUser({ userId, email, name: 'Stats Admin' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Stats Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await seedGroupForOrg({ orgId, groupId });

    await openpathDb.insert(openpathSchema.requests).values([
      {
        id: 'req-stats-1',
        domain: 'stats-pending.test',
        requesterEmail: 'requester@test.local',
        groupId,
        status: 'pending',
      },
      {
        id: 'req-stats-2',
        domain: 'stats-approved.test',
        requesterEmail: 'requester@test.local',
        groupId,
        status: 'approved',
      },
      {
        id: 'req-stats-3',
        domain: 'stats-rejected.test',
        requesterEmail: 'requester@test.local',
        groupId,
        status: 'rejected',
      },
    ]);

    const resp = await trpcQuery(
      integration.baseUrl,
      'requests.stats',
      undefined,
      bearerAuth(token)
    );
    assertStatus(resp, 200);

    const parsed = (await parseTRPC(resp)) as {
      data?: { total: number; pending: number; approved: number; rejected: number };
    };

    assert.deepStrictEqual(parsed.data, {
      total: 3,
      pending: 1,
      approved: 1,
      rejected: 1,
    });
  });

  test('requests.list returns the 6 diagnostic columns and nullable requesterEmail over /cp/trpc', async () => {
    await resetDb();

    const userId = 'req-diag-admin-1';
    const email = uniqueEmail('req-diag-admin-1');
    const orgId = 'org-req-diag-1';
    const groupId = 'group-req-diag-1';

    await ensureOpenPathUser({ userId, email, name: 'Diag Admin' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Diag Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await seedGroupForOrg({ orgId, groupId });

    await openpathDb.insert(openpathSchema.requests).values({
      id: 'req-diag-row-1',
      domain: 'diag-roundtrip.example',
      reason: 'Lab resource',
      requesterEmail: null,
      groupId,
      status: 'pending',
      source: 'firefox-extension',
      machineHostname: 'aula-03-pc1',
      originHost: 'lms.example.edu',
      originPage: 'https://lms.example.edu/course/42',
      clientVersion: '2.6.0',
      errorType: 'dns_blocked',
    });

    const resp = await trpcQuery(
      integration.baseUrl,
      'requests.list',
      { status: 'pending' },
      bearerAuth(token)
    );
    assertStatus(resp, 200);

    const parsed = (await parseTRPC(resp)) as {
      data?: Array<Record<string, unknown>>;
    };
    const row = parsed.data?.find((item) => item.id === 'req-diag-row-1');
    assert.ok(row);
    assert.strictEqual(row.requesterEmail, null);
    assert.strictEqual(row.source, 'firefox-extension');
    assert.strictEqual(row.machineHostname, 'aula-03-pc1');
    assert.strictEqual(row.originHost, 'lms.example.edu');
    assert.strictEqual(row.originPage, 'https://lms.example.edu/course/42');
    assert.strictEqual(row.clientVersion, '2.6.0');
    assert.strictEqual(row.errorType, 'dns_blocked');
  });

  test('rejects teacher and admin with expired OpenPath role (403 FORBIDDEN) despite active cp_memberships', async () => {
    await resetDb();

    const adminId = 'req-exp-admin-1';
    const teacherId = 'req-exp-teacher-1';
    const orgId = 'org-req-exp-1';
    const groupId = 'group-req-exp-1';

    await ensureOpenPathUser({
      userId: adminId,
      email: uniqueEmail('req-exp-admin-1'),
      name: 'Expired Admin',
    });
    await ensureOpenPathUser({
      userId: teacherId,
      email: uniqueEmail('req-exp-teacher-1'),
      name: 'Expired Teacher',
    });

    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminId,
      email: uniqueEmail('req-exp-admin-1'),
      name: 'Expired Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    const teacherToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: teacherId,
      email: uniqueEmail('req-exp-teacher-1'),
      name: 'Expired Teacher',
      roles: [{ role: 'teacher', groupIds: [groupId] }],
    });

    await buildScenario().seedOrganizationForToken({
      token: adminToken,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await db.insert(cpSchema.cpMemberships).values({
      id: 'mem-exp-teacher-1',
      organizationId: orgId,
      userId: teacherId,
      role: 'teacher',
      invitedBy: adminId,
    });
    await seedGroupForOrg({ orgId, groupId });

    const expiredAt = new Date(Date.now() - 60_000);
    await openpathDb.insert(openpathSchema.roles).values([
      {
        id: 'role-exp-admin-1',
        userId: adminId,
        role: 'admin',
        groupIds: [],
        createdBy: adminId,
        expiresAt: expiredAt,
      },
      {
        id: 'role-exp-teacher-1',
        userId: teacherId,
        role: 'teacher',
        groupIds: [groupId],
        createdBy: adminId,
        expiresAt: expiredAt,
      },
    ]);

    const adminResp = await trpcQuery(
      integration.baseUrl,
      'requests.stats',
      undefined,
      bearerAuth(adminToken)
    );
    assertStatus(adminResp, 403);

    const teacherResp = await trpcQuery(
      integration.baseUrl,
      'requests.stats',
      undefined,
      bearerAuth(teacherToken)
    );
    assertStatus(teacherResp, 403);
  });

  test('pending request deduplication is isolated across organizations and across groups', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: adminA } = await scenario.createOrgAdmin({
      userId: 'req-dedupe-admin-a',
      organizationName: 'Dedupe Org A',
    });
    const { actor: adminB } = await scenario.createOrgAdmin({
      userId: 'req-dedupe-admin-b',
      organizationName: 'Dedupe Org B',
    });

    const groupA = await scenario.createGroup({
      token: adminA.token,
      name: 'dedupe-group-a',
      displayName: 'Dedupe Group A',
    });
    const groupB1 = await scenario.createGroup({
      token: adminB.token,
      name: 'dedupe-group-b1',
      displayName: 'Dedupe Group B1',
    });
    const groupB2 = await scenario.createGroup({
      token: adminB.token,
      name: 'dedupe-group-b2',
      displayName: 'Dedupe Group B2',
    });

    const createAResp = await trpcMutate(
      integration.baseUrl,
      'requests.create',
      { domain: 'shared-pending.example', groupId: groupA.id, reason: 'org A' },
      bearerAuth(adminA.token)
    );
    assertStatus(createAResp, 200);
    const createdA = ((await parseTRPC(createAResp)) as { data: { id: string } }).data;

    // Org B can request the same domain (including protocol/uppercase variant) in its own group.
    const createB1Resp = await trpcMutate(
      integration.baseUrl,
      'requests.create',
      {
        domain: 'HTTPS://SHARED-PENDING.EXAMPLE/path',
        groupId: groupB1.id,
        reason: 'org B group 1',
      },
      bearerAuth(adminB.token)
    );
    assertStatus(createB1Resp, 200);
    const createdB1 = ((await parseTRPC(createB1Resp)) as { data: { id: string; domain: string } })
      .data;
    assert.notStrictEqual(createdB1.id, createdA.id);
    assert.strictEqual(createdB1.domain, 'shared-pending.example');

    // A second group in Org B can also have a pending request for the same domain.
    const createB2Resp = await trpcMutate(
      integration.baseUrl,
      'requests.create',
      { domain: 'shared-pending.example', groupId: groupB2.id, reason: 'org B group 2' },
      bearerAuth(adminB.token)
    );
    assertStatus(createB2Resp, 200);

    // Repeating in the same group of Org B returns 409 CONFLICT.
    const dupB1Resp = await trpcMutate(
      integration.baseUrl,
      'requests.create',
      { domain: 'shared-pending.example', groupId: groupB1.id, reason: 'duplicate in B1' },
      bearerAuth(adminB.token)
    );
    assertStatus(dupB1Resp, 409);
    assert.strictEqual((await parseTRPC(dupB1Resp)).code, 'CONFLICT');

    // Org A's pending request row remains untouched.
    const [rowA] = await openpathDb
      .select()
      .from(openpathSchema.requests)
      .where(eq(openpathSchema.requests.id, createdA.id))
      .limit(1);
    assert.strictEqual(rowA?.status, 'pending');
    assert.strictEqual(rowA?.groupId, groupA.id);
    assert.strictEqual(rowA?.domain, 'shared-pending.example');
  });

  test('approve with a 2h duration creates an expiring rule instead of silently dropping duration', async () => {
    await resetDb();

    const userId = 'req-admin-2h';
    const email = uniqueEmail('req-admin-2h');
    const orgId = 'org-req-2h';
    const groupId = 'group-req-2h';
    const requestId = 'request-req-2h';
    const domain = `two-hour-${Date.now()}.example.test`;

    await ensureOpenPathUser({ userId, email, name: 'Req Two Hour Admin' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Req Two Hour Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await seedGroupForOrg({ orgId, groupId });
    await seedRequest({ requestId, groupId, domain });

    const before = Date.now();
    const resp = await trpcMutate(
      integration.baseUrl,
      'requests.approve',
      { id: requestId, duration: '2h', scope: 'host' },
      bearerAuth(token)
    );
    assertStatus(resp, 200);

    const [rule] = await openpathDb
      .select()
      .from(openpathSchema.whitelistRules)
      .where(
        and(
          eq(openpathSchema.whitelistRules.groupId, groupId),
          eq(openpathSchema.whitelistRules.value, domain)
        )
      )
      .limit(1);
    assert.ok(rule);
    assert.ok(rule.expiresAt instanceof Date);
    const delta = rule.expiresAt.getTime() - before;
    assert.ok(delta > 7_100_000 && delta < 7_300_000, `unexpected expiry delta ${String(delta)}`);
    assert.strictEqual(rule.boundClassroomId, null);
    assert.strictEqual(rule.boundGroupSource, null);
    assert.strictEqual(rule.restoreDisabled, false);

    const [updatedRequest] = await openpathDb
      .select()
      .from(openpathSchema.requests)
      .where(eq(openpathSchema.requests.id, requestId))
      .limit(1);
    assert.match(updatedRequest?.resolutionNote ?? '', /Temporary until \d{2}:\d{2}/);
  });

  test('temporary approval of an already allowed domain adds no temporary note', async () => {
    await resetDb();

    const userId = 'req-admin-allowed-temp';
    const email = uniqueEmail('req-admin-allowed-temp');
    const orgId = 'org-req-allowed-temp';
    const groupId = 'group-req-allowed-temp';
    const requestId = 'request-req-allowed-temp';
    const domain = `already-allowed-${Date.now()}.example.test`;

    await ensureOpenPathUser({ userId, email, name: 'Req Allowed Temp Admin' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Req Allowed Temp Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await seedGroupForOrg({ orgId, groupId });
    await openpathDb.insert(openpathSchema.whitelistRules).values({
      id: 'rule-req-allowed-temp',
      groupId,
      type: 'whitelist',
      value: domain,
      enabled: 1,
    });
    await seedRequest({ requestId, groupId, domain });

    const resp = await trpcMutate(
      integration.baseUrl,
      'requests.approve',
      { id: requestId, duration: '1h', scope: 'host' },
      bearerAuth(token)
    );
    assertStatus(resp, 200);

    const [updatedRequest] = await openpathDb
      .select()
      .from(openpathSchema.requests)
      .where(eq(openpathSchema.requests.id, requestId))
      .limit(1);
    assert.strictEqual(updatedRequest?.resolutionNote, `Already allowed by ${domain}`);

    const rules = await openpathDb
      .select()
      .from(openpathSchema.whitelistRules)
      .where(eq(openpathSchema.whitelistRules.groupId, groupId));
    assert.strictEqual(rules.length, 1);
    assert.strictEqual(rules[0]?.expiresAt, null);
  });

  test('approve without duration keeps the rule permanent and rejects unavailable class duration', async () => {
    await resetDb();

    const userId = 'req-admin-class-missing';
    const email = uniqueEmail('req-admin-class-missing');
    const orgId = 'org-req-class-missing';
    const groupId = 'group-req-class-missing';
    const permanentRequestId = 'request-req-permanent-default';
    const classRequestId = 'request-req-class-missing';

    await ensureOpenPathUser({ userId, email, name: 'Req Class Missing Admin' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Req Class Missing Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await seedGroupForOrg({ orgId, groupId });
    await seedRequest({
      requestId: permanentRequestId,
      groupId,
      domain: `permanent-default-${Date.now()}.example.test`,
    });
    await seedRequest({
      requestId: classRequestId,
      groupId,
      domain: `class-missing-${Date.now()}.example.test`,
    });

    const permanentResp = await trpcMutate(
      integration.baseUrl,
      'requests.approve',
      { id: permanentRequestId },
      bearerAuth(token)
    );
    assertStatus(permanentResp, 200);
    const [permanentRule] = await openpathDb
      .select()
      .from(openpathSchema.whitelistRules)
      .where(eq(openpathSchema.whitelistRules.groupId, groupId))
      .limit(1);
    assert.strictEqual(permanentRule?.expiresAt, null);

    const classResp = await trpcMutate(
      integration.baseUrl,
      'requests.approve',
      { id: classRequestId, duration: 'class' },
      bearerAuth(token)
    );
    assertStatus(classResp, 400);
    const parsed = await parseTRPC(classResp);
    assert.strictEqual(parsed.code, 'BAD_REQUEST');
    assert.strictEqual(parsed.error, 'Class duration is not available for this request');

    const [classRequest] = await openpathDb
      .select()
      .from(openpathSchema.requests)
      .where(eq(openpathSchema.requests.id, classRequestId))
      .limit(1);
    assert.strictEqual(classRequest?.status, 'pending');
  });

  test('class duration binds to the machine classroom and list exposes availability', async () => {
    await resetDb();

    const userId = 'req-admin-class-room';
    const email = uniqueEmail('req-admin-class-room');
    const orgId = 'org-req-class-room';
    const groupId = 'group-req-class-room';
    const classroomId = `cp-room-${Date.now()}`;
    const hostname = `host-${Date.now()}.example.test`;
    const classRequestId = 'request-req-class-room';
    const noHostRequestId = 'request-req-no-host';

    await ensureOpenPathUser({ userId, email, name: 'Req Class Room Admin' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId,
      email,
      name: 'Req Class Room Admin',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
    });
    await seedGroupForOrg({ orgId, groupId });
    await openpathDb.insert(openpathSchema.classrooms).values({
      id: classroomId,
      name: classroomId,
      displayName: 'Aula CP',
      activeGroupId: groupId,
    });
    await openpathDb.insert(openpathSchema.machines).values({
      id: `machine-${Date.now()}`,
      hostname,
      classroomId,
    });
    await openpathDb.insert(openpathSchema.requests).values([
      {
        id: classRequestId,
        domain: `class-room-${Date.now()}.example.test`,
        requesterEmail: 'requester@test.local',
        groupId,
        status: 'pending',
        machineHostname: hostname,
      },
      {
        id: noHostRequestId,
        domain: `no-host-${Date.now()}.example.test`,
        requesterEmail: 'requester@test.local',
        groupId,
        status: 'pending',
      },
    ]);

    const listResp = await trpcQuery(
      integration.baseUrl,
      'requests.list',
      { status: 'pending' },
      bearerAuth(token)
    );
    assertStatus(listResp, 200);
    const listed = (
      (await parseTRPC(listResp)) as {
        data?: Array<{ id: string; classDurationAvailable?: boolean }>;
      }
    ).data;
    assert.ok(listed);
    assert.strictEqual(
      listed.find((row) => row.id === classRequestId)?.classDurationAvailable,
      true
    );
    assert.strictEqual(
      listed.find((row) => row.id === noHostRequestId)?.classDurationAvailable,
      false
    );

    const approveResp = await trpcMutate(
      integration.baseUrl,
      'requests.approve',
      { id: classRequestId, duration: 'class', scope: 'host' },
      bearerAuth(token)
    );
    assertStatus(approveResp, 200);

    const [rule] = await openpathDb
      .select()
      .from(openpathSchema.whitelistRules)
      .where(eq(openpathSchema.whitelistRules.groupId, groupId))
      .limit(1);
    assert.ok(rule);
    assert.ok(rule.expiresAt instanceof Date);
    assert.strictEqual(rule.boundClassroomId, classroomId);
    assert.strictEqual(rule.boundGroupSource, 'manual');

    const [updatedRequest] = await openpathDb
      .select()
      .from(openpathSchema.requests)
      .where(eq(openpathSchema.requests.id, classRequestId))
      .limit(1);
    assert.match(updatedRequest?.resolutionNote ?? '', /Temporary until the class in Aula CP ends/);
  });

  test('teacher manages and clears the reviewed history of own groups only', async () => {
    await resetDb();

    const teacherId = 'req-history-teacher';
    const teacherEmail = uniqueEmail(teacherId);
    const orgId = 'org-history';
    const ownGroupId = 'group-history-own';
    const otherGroupId = 'group-history-other';
    const ownRequestId = 'request-history-own';
    const pendingRequestId = 'request-history-pending';
    const otherRequestId = 'request-history-other';

    await ensureOpenPathUser({ userId: teacherId, email: teacherEmail, name: 'History Teacher' });
    const token = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: teacherId,
      email: teacherEmail,
      name: 'History Teacher',
      roles: [{ role: 'teacher', groupIds: [ownGroupId] }],
    });
    await buildScenario().seedOrganizationForToken({
      token,
      organizationName: `Org ${orgId}`,
      organizationId: orgId,
      membershipRole: 'teacher',
    });
    await seedGroupForOrg({ orgId, groupId: ownGroupId });
    await seedGroupForOrg({ orgId, groupId: otherGroupId });
    await seedTeacherRoleOwnership({ userId: teacherId, groupId: ownGroupId });

    await seedRequest({ requestId: ownRequestId, groupId: ownGroupId, domain: 'own.example.test' });
    await seedRequest({
      requestId: pendingRequestId,
      groupId: ownGroupId,
      domain: 'pending.example.test',
    });
    await seedRequest({
      requestId: otherRequestId,
      groupId: otherGroupId,
      domain: 'other.example.test',
    });
    await openpathDb
      .update(openpathSchema.requests)
      .set({ status: 'approved' })
      .where(eq(openpathSchema.requests.id, ownRequestId));
    await openpathDb
      .update(openpathSchema.requests)
      .set({ status: 'approved' })
      .where(eq(openpathSchema.requests.id, otherRequestId));
    await openpathDb.insert(openpathSchema.whitelistRules).values([
      {
        id: 'rule-history-own',
        groupId: ownGroupId,
        type: 'whitelist',
        value: 'own.example.test',
        comment: 'kept comment',
      },
      {
        id: 'rule-history-other',
        groupId: otherGroupId,
        type: 'whitelist',
        value: 'other.example.test',
      },
    ]);

    const call = (procedure: string, input: unknown) =>
      trpcMutate(integration.baseUrl, procedure, input, bearerAuth(token));
    const rulesOf = (groupId: string) =>
      openpathDb
        .select()
        .from(openpathSchema.whitelistRules)
        .where(eq(openpathSchema.whitelistRules.groupId, groupId));
    const accessOf = async (requestId: string) => {
      const resp = await trpcQuery(integration.baseUrl, 'requests.list', {}, bearerAuth(token));
      assertStatus(resp, 200);
      const parsed = (await parseTRPC(resp)) as {
        data?: Array<{ id: string; access?: { state: string; expiresAt: string | null } }>;
      };
      return parsed.data?.find((row) => row.id === requestId)?.access;
    };

    assert.strictEqual((await accessOf(ownRequestId))?.state, 'allowed');
    assert.strictEqual(await accessOf(pendingRequestId), undefined);

    const revokeResp = await call('requests.revoke', { id: ownRequestId, mode: 'remove_rules' });
    assertStatus(revokeResp, 200);
    const { undo } = ((await parseTRPC(revokeResp)) as { data: { undo: unknown } }).data;
    assert.deepStrictEqual(await rulesOf(ownGroupId), []);
    assert.strictEqual((await accessOf(ownRequestId))?.state, 'none');

    const foreignClassroomResp = await call('requests.restore', {
      id: ownRequestId,
      undo: {
        removedRules: [
          {
            value: 'own.example.test',
            comment: null,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            boundClassroomId: 'classroom-of-nobody',
            boundGroupSource: 'manual',
            restoreDisabled: false,
          },
        ],
        blockedHost: null,
        blockWasDisabled: false,
      },
    });
    assertStatus(foreignClassroomResp, 404);
    assert.deepStrictEqual(await rulesOf(ownGroupId), []);

    assertStatus(await call('requests.restore', { id: ownRequestId, undo }), 200);
    const [restored] = await rulesOf(ownGroupId);
    assert.strictEqual(restored?.value, 'own.example.test');
    assert.strictEqual(restored.comment, 'kept comment');

    assertStatus(await call('requests.setDuration', { id: ownRequestId, duration: '1h' }), 200);
    assert.ok((await accessOf(ownRequestId))?.expiresAt);
    assertStatus(
      await call('requests.setDuration', { id: ownRequestId, duration: 'permanent' }),
      200
    );
    assert.strictEqual((await accessOf(ownRequestId))?.expiresAt, null);

    assertStatus(await call('requests.revoke', { id: ownRequestId, mode: 'block_host' }), 200);
    assert.strictEqual((await accessOf(ownRequestId))?.state, 'blocked');
    assertStatus(await call('requests.allow', { id: ownRequestId, unblock: true }), 200);
    assert.strictEqual((await accessOf(ownRequestId))?.state, 'allowed');

    for (const [procedure, input] of [
      ['requests.allow', { id: otherRequestId }],
      ['requests.setDuration', { id: otherRequestId, duration: '1h' }],
      ['requests.revoke', { id: otherRequestId, mode: 'remove_rules' }],
      [
        'requests.restore',
        {
          id: otherRequestId,
          undo: { removedRules: [], blockedHost: null, blockWasDisabled: false },
        },
      ],
      ['requests.clearHistory', { ids: [ownRequestId, otherRequestId] }],
    ] as const) {
      assertStatus(await call(procedure, input), 403);
    }
    assert.strictEqual((await rulesOf(otherGroupId)).length, 1);
    assert.strictEqual((await openpathDb.select().from(openpathSchema.requests)).length, 3);

    const ownRules = await rulesOf(ownGroupId);
    const clearResp = await call('requests.clearHistory', {
      ids: [ownRequestId, pendingRequestId],
    });
    assertStatus(clearResp, 200);
    assert.deepStrictEqual(((await parseTRPC(clearResp)) as { data: unknown }).data, {
      deleted: 1,
    });
    const remaining = await openpathDb.select().from(openpathSchema.requests);
    assert.deepStrictEqual(remaining.map((row) => row.id).sort(), [
      otherRequestId,
      pendingRequestId,
    ]);
    assert.deepStrictEqual(await rulesOf(ownGroupId), ownRules);
  });
});
