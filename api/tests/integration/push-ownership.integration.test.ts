import { TEST_JWT_SECRET } from '../helpers/test-env.js';

import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq, sql } from 'drizzle-orm';
import webPush from 'web-push';

import {
  bearerAuth,
  parseTRPC,
  resetDb,
  trpcMutate,
  trpcQuery,
  assertStatus,
} from '../test-utils.js';
import { useIntegrationServer } from './harness.js';
import { createTenantScenario } from './scenario-builder.js';
import { db } from '../../src/db/index.js';
import * as cpSchema from '../../src/db/schema.js';
import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import {
  getSubscriptionsByUserId,
  getSubscriptionsForGroup,
} from '../../src/db/openpath-repos/push-subscriptions.repo.js';
import { notifyTenantTeachersOfNewRequest } from '../../src/services/push.service.js';

const integration = useIntegrationServer({ resetBeforeStart: true });
const ORIGINAL_VAPID = {
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
  VAPID_CONTACT: process.env.VAPID_CONTACT,
};

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL_VAPID)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

function buildScenario() {
  return createTenantScenario({ baseUrl: integration.baseUrl, jwtSecret: TEST_JWT_SECRET });
}

function configureVapid(): void {
  const keys = webPush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = keys.publicKey;
  process.env.VAPID_PRIVATE_KEY = keys.privateKey;
  process.env.VAPID_CONTACT = 'mailto:push@example.test';
}

function createMockSubscription(label: string) {
  const suffix = `${label}-${Date.now().toString()}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    endpoint: `https://push.example.test/${encodeURIComponent(suffix)}`,
    expirationTime: null,
    keys: {
      p256dh: `p256dh-${suffix}`,
      auth: `auth-${suffix}`,
    },
  };
}

async function subscribe(
  token: string,
  input: {
    scope?: 'own' | 'all';
    groupIds?: string[];
    label?: string;
  } = {}
) {
  const subscription = createMockSubscription(input.label ?? 'sub');
  const response = await trpcMutate(
    integration.baseUrl,
    'push.subscribe',
    {
      subscription,
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.groupIds !== undefined ? { groupIds: input.groupIds } : {}),
    },
    bearerAuth(token)
  );
  return { response, subscription };
}

interface CapturedPush {
  endpoint: string;
  payload: {
    title?: string;
    body?: string;
    data?: { groupName?: string; approvalUrl?: string };
  };
}

async function notifyAndCapture(groupId: string, requestId = `req-${Date.now().toString()}`) {
  configureVapid();
  const captures: CapturedPush[] = [];
  const sendMock = webPush.sendNotification;
  (
    webPush as unknown as {
      sendNotification: (
        subscription: { endpoint: string },
        payload: string
      ) => Promise<{ statusCode: number }>;
    }
  ).sendNotification = (subscription, payload) => {
    captures.push({
      endpoint: subscription.endpoint,
      payload: JSON.parse(payload) as CapturedPush['payload'],
    });
    return Promise.resolve({ statusCode: 201 });
  };

  try {
    const result = await notifyTenantTeachersOfNewRequest({
      id: requestId,
      domain: 'new-domain.example.test',
      reason: 'request test',
      requesterEmail: 'student@example.test',
      groupId,
      machineHostname: null,
    });
    return { result, captures };
  } finally {
    (webPush as unknown as { sendNotification: typeof sendMock }).sendNotification = sendMock;
  }
}

describe('push ownership and dynamic scopes integration', () => {
  test('admin with zero groups can subscribe to own scope and receives the first group notification', async () => {
    await resetDb();
    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'push-int-admin-own',
      organizationName: 'Push Own Org',
    });

    const { response, subscription } = await subscribe(admin.token, {
      scope: 'own',
      label: 'admin-own-zero',
    });
    assert.equal(response.status, 200);
    const subscribeData = (await parseTRPC(response)).data as {
      scope?: string;
      groupIds?: string[];
    };
    assert.equal(subscribeData.scope, 'own');
    assert.deepEqual(subscribeData.groupIds, []);

    const statusResponse = await trpcQuery(
      integration.baseUrl,
      'push.getStatus',
      undefined,
      bearerAuth(admin.token)
    );
    assertStatus(statusResponse, 200);
    const statusData = (await parseTRPC(statusResponse)).data as {
      subscriptions: Array<{ scope?: string; endpoint: string }>;
    };
    assert.equal(
      statusData.subscriptions.find((row) => row.endpoint === subscription.endpoint)?.scope,
      'own'
    );

    const group = await scenario.createGroup({
      token: admin.token,
      name: 'first-owned-group',
      displayName: 'First Owned Group',
    });
    const { result, captures } = await notifyAndCapture(group.id, 'req-first-own');

    assert.equal(result.sent, 1);
    assert.equal(captures.length, 1);
    assert.equal(captures[0]?.endpoint, subscription.endpoint);
    assert.match(captures[0]?.payload.body ?? '', /First Owned Group/);
    assert.ok(organization.organizationId);
  });

  test('admin in all scope receives groups created later by another teacher and keeps own-group distinction', async () => {
    await resetDb();
    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'push-int-admin-all',
      organizationName: 'Push All Org',
    });
    const { response, subscription } = await subscribe(admin.token, {
      scope: 'all',
      label: 'admin-all-zero',
    });
    assert.equal(response.status, 200);
    assert.equal((await parseTRPC(response)).data !== undefined, true);

    const teacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'push-int-teacher-later',
    });
    const teacherGroup = await scenario.createGroup({
      token: teacher.token,
      name: 'later-teacher-group',
      displayName: 'Later Teacher Group',
    });

    const adminRows = await getSubscriptionsByUserId(admin.userId);
    assert.equal(adminRows.length, 1);
    assert.equal(adminRows[0]?.scope, 'all');
    assert.ok(adminRows[0]?.groupIds.includes(teacherGroup.id));
    assert.equal(adminRows[0]?.groupIds.includes('*'), false);

    const teacherNotification = await notifyAndCapture(teacherGroup.id, 'req-later-teacher');
    assert.equal(teacherNotification.result.sent, 1);
    assert.equal(teacherNotification.captures[0]?.endpoint, subscription.endpoint);
    assert.match(
      teacherNotification.captures[0]?.payload.body ?? '',
      /Center: Later Teacher Group/
    );

    const adminGroup = await scenario.createGroup({
      token: admin.token,
      name: 'own-admin-group',
      displayName: 'Own Admin Group',
    });
    const ownNotification = await notifyAndCapture(adminGroup.id, 'req-own-admin');
    assert.equal(ownNotification.result.sent, 1);
    assert.match(ownNotification.captures[0]?.payload.body ?? '', /Your group: Own Admin Group/);
    assert.equal(ownNotification.captures[0]?.payload.data?.groupName, 'Own Admin Group');
  });

  test('multi-tenant isolation: org admins never receive push rows or notifications from another org', async () => {
    await resetDb();
    const scenario = buildScenario();
    const { actor: adminA } = await scenario.createOrgAdmin({
      userId: 'push-int-tenant-a',
      organizationName: 'Push Tenant A',
    });
    const { actor: adminB } = await scenario.createOrgAdmin({
      userId: 'push-int-tenant-b',
      organizationName: 'Push Tenant B',
    });

    const groupA = await scenario.createGroup({
      token: adminA.token,
      name: 'tenant-a-push-group',
      displayName: 'Tenant A Push Group',
    });
    const groupB = await scenario.createGroup({
      token: adminB.token,
      name: 'tenant-b-push-group',
      displayName: 'Tenant B Push Group',
    });
    const subAAll = await subscribe(adminA.token, { scope: 'all', label: 'tenant-a-all' });
    const subAOwn = await subscribe(adminA.token, { scope: 'own', label: 'tenant-a-own' });
    const subBAll = await subscribe(adminB.token, { scope: 'all', label: 'tenant-b-all' });
    assert.equal(subAAll.response.status, 200);
    assert.equal(subAOwn.response.status, 200);
    assert.equal(subBAll.response.status, 200);

    const cpSubscriptions = await getSubscriptionsForGroup(groupB.id, adminB.userId);
    const cpEndpoints = cpSubscriptions.map((row) => row.endpoint);
    assert.deepEqual(cpEndpoints, [subBAll.subscription.endpoint]);

    // Mirrors the OpenPath getSubscriptionsForGroup condition: explicit groupIds,
    // wildcard, or own-scope only for the group owner.
    const openPathRows = await openpathDb.execute<{ endpoint: string }>(
      sql`SELECT endpoint FROM push_subscriptions
          WHERE group_ids @> ARRAY[${groupB.id}]::text[]
             OR group_ids @> ARRAY['*']::text[]
             OR (scope = 'own' AND user_id = ${adminB.userId})`
    );
    const openPathEndpoints = (openPathRows.rows ?? []).map((row) => row.endpoint);
    assert.ok(openPathEndpoints.includes(subBAll.subscription.endpoint));
    assert.equal(openPathEndpoints.includes(subAAll.subscription.endpoint), false);
    assert.equal(openPathEndpoints.includes(subAOwn.subscription.endpoint), false);

    const { result, captures } = await notifyAndCapture(groupB.id, 'req-tenant-b');
    assert.equal(result.sent, 1);
    assert.deepEqual(
      captures.map((capture) => capture.endpoint),
      [subBAll.subscription.endpoint]
    );
    assert.ok(groupA.id);
  });

  test('creating and deleting groups keeps all-scope subscriptions current only for the owning org', async () => {
    await resetDb();
    const scenario = buildScenario();
    const { actor: adminA, organization: orgA } = await scenario.createOrgAdmin({
      userId: 'push-int-sync-a',
      organizationName: 'Push Sync A',
    });
    const { actor: adminB } = await scenario.createOrgAdmin({
      userId: 'push-int-sync-b',
      organizationName: 'Push Sync B',
    });
    const teacherA = await scenario.addTeacher({
      adminToken: adminA.token,
      organizationId: orgA.organizationId,
      userId: 'push-int-sync-teacher-a',
    });

    await subscribe(adminA.token, { scope: 'all', label: 'sync-a' });
    await subscribe(adminB.token, { scope: 'all', label: 'sync-b' });

    const group = await scenario.createGroup({
      token: teacherA.token,
      name: 'sync-created-group',
      displayName: 'Sync Created Group',
    });

    const [rowABeforeDelete] = await getSubscriptionsByUserId(adminA.userId);
    const [rowBBeforeDelete] = await getSubscriptionsByUserId(adminB.userId);
    assert.ok(rowABeforeDelete?.groupIds.includes(group.id));
    assert.equal(rowBBeforeDelete?.groupIds.includes(group.id), false);

    const deleteResponse = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: group.id },
      bearerAuth(teacherA.token)
    );
    assertStatus(deleteResponse, 200);

    const [rowAAfterDelete] = await getSubscriptionsByUserId(adminA.userId);
    const [rowBAfterDelete] = await getSubscriptionsByUserId(adminB.userId);
    assert.equal(rowAAfterDelete?.groupIds.includes(group.id), false);
    assert.deepEqual(rowBAfterDelete?.groupIds, rowBBeforeDelete?.groupIds);
  });

  test('role changes reconcile push rows: demotion to groups, promotion to own, no groups deletes', async () => {
    await resetDb();
    const scenario = buildScenario();
    const { actor: adminA, organization } = await scenario.createOrgAdmin({
      userId: 'push-int-role-admin-a',
      organizationName: 'Push Role Org',
    });
    const adminB = await scenario.seedMember({
      organizationId: organization.organizationId,
      invitedBy: adminA.userId,
      role: 'admin',
      userId: 'push-int-role-admin-b',
    });
    const group = await scenario.createGroup({
      token: adminA.token,
      name: 'role-teacher-group',
      displayName: 'Role Teacher Group',
    });

    await subscribe(adminB.token, { scope: 'own', label: 'role-b-own' });
    await subscribe(adminB.token, { scope: 'all', label: 'role-b-all' });

    const demoteResponse = await trpcMutate(
      integration.baseUrl,
      'users.assignRole',
      { userId: adminB.userId, role: 'teacher', groupIds: [group.id] },
      bearerAuth(adminA.token)
    );
    assertStatus(demoteResponse, 200);

    const afterDemote = await getSubscriptionsByUserId(adminB.userId);
    assert.equal(afterDemote.length, 2);
    for (const row of afterDemote) {
      assert.equal(row.scope, 'groups');
      assert.deepEqual(row.groupIds, [group.id]);
    }

    const promoteResponse = await trpcMutate(
      integration.baseUrl,
      'users.assignRole',
      { userId: adminB.userId, role: 'admin', groupIds: [] },
      bearerAuth(adminA.token)
    );
    assertStatus(promoteResponse, 200);

    const afterPromote = await getSubscriptionsByUserId(adminB.userId);
    assert.equal(afterPromote.length, 2);
    for (const row of afterPromote) {
      assert.equal(row.scope, 'own');
      assert.deepEqual(row.groupIds, []);
    }

    const demoteNoGroups = await trpcMutate(
      integration.baseUrl,
      'users.assignRole',
      { userId: adminB.userId, role: 'teacher', groupIds: [] },
      bearerAuth(adminA.token)
    );
    assertStatus(demoteNoGroups, 200);
    assert.deepEqual(await getSubscriptionsByUserId(adminB.userId), []);
  });

  test('revoked and deleted users lose every push subscription and stop receiving notifications', async () => {
    await resetDb();
    const scenario = buildScenario();
    const { actor: adminA, organization } = await scenario.createOrgAdmin({
      userId: 'push-int-revoke-admin-a',
      organizationName: 'Push Revoke Org',
    });
    const revokedUser = await scenario.seedMember({
      organizationId: organization.organizationId,
      invitedBy: adminA.userId,
      role: 'admin',
      userId: 'push-int-revoked-user',
    });
    const deletedUser = await scenario.seedMember({
      organizationId: organization.organizationId,
      invitedBy: adminA.userId,
      role: 'admin',
      userId: 'push-int-deleted-user',
    });

    const revokedGroup = await scenario.createGroup({
      token: revokedUser.token,
      name: 'revoked-user-group',
      displayName: 'Revoked User Group',
    });
    const deletedGroup = await scenario.createGroup({
      token: deletedUser.token,
      name: 'deleted-user-group',
      displayName: 'Deleted User Group',
    });
    const revokedSub = await subscribe(revokedUser.token, {
      scope: 'own',
      label: 'revoked-user',
    });
    const deletedSub = await subscribe(deletedUser.token, {
      scope: 'own',
      label: 'deleted-user',
    });
    assert.equal(revokedSub.response.status, 200);
    assert.equal(deletedSub.response.status, 200);

    assert.equal((await getSubscriptionsForGroup(revokedGroup.id, revokedUser.userId)).length, 1);
    assert.equal((await getSubscriptionsForGroup(deletedGroup.id, deletedUser.userId)).length, 1);

    const revokeResponse = await trpcMutate(
      integration.baseUrl,
      'users.revokeRole',
      { userId: revokedUser.userId },
      bearerAuth(adminA.token)
    );
    assertStatus(revokeResponse, 200);
    assert.deepEqual(await getSubscriptionsByUserId(revokedUser.userId), []);
    const revokedNotification = await notifyAndCapture(revokedGroup.id, 'req-revoked');
    assert.equal(revokedNotification.result.sent, 0);
    assert.equal(revokedNotification.captures.length, 0);

    const deleteResponse = await trpcMutate(
      integration.baseUrl,
      'users.delete',
      { id: deletedUser.userId },
      bearerAuth(adminA.token)
    );
    assertStatus(deleteResponse, 200);
    assert.deepEqual(await getSubscriptionsByUserId(deletedUser.userId), []);
    const deletedNotification = await notifyAndCapture(deletedGroup.id, 'req-deleted');
    assert.equal(deletedNotification.result.sent, 0);
    assert.equal(deletedNotification.captures.length, 0);
  });

  test('teacher scope is forbidden and updateScope only mutates the admin own endpoint', async () => {
    await resetDb();
    const scenario = buildScenario();
    const { actor: adminA, organization } = await scenario.createOrgAdmin({
      userId: 'push-int-scope-admin-a',
      organizationName: 'Push Scope Org A',
    });
    const { actor: adminB } = await scenario.createOrgAdmin({
      userId: 'push-int-scope-admin-b',
      organizationName: 'Push Scope Org B',
    });
    const teacher = await scenario.addTeacher({
      adminToken: adminA.token,
      organizationId: organization.organizationId,
      userId: 'push-int-scope-teacher',
    });

    for (const scope of ['own', 'all'] as const) {
      const { response } = await subscribe(teacher.token, { scope, label: `teacher-${scope}` });
      assert.equal(response.status, 403);
      const parsed = await parseTRPC(response);
      assert.equal(parsed.code, 'FORBIDDEN');
    }

    const group = await scenario.createGroup({
      token: adminA.token,
      name: 'scope-group',
      displayName: 'Scope Group',
    });
    const adminSub = await subscribe(adminA.token, { scope: 'own', label: 'scope-admin' });
    assert.equal(adminSub.response.status, 200);

    const foreignUpdate = await trpcMutate(
      integration.baseUrl,
      'push.updateScope',
      { endpoint: adminSub.subscription.endpoint, scope: 'all' },
      bearerAuth(adminB.token)
    );
    assert.equal(foreignUpdate.status, 404);
    assert.equal((await parseTRPC(foreignUpdate)).code, 'NOT_FOUND');

    const ownUpdate = await trpcMutate(
      integration.baseUrl,
      'push.updateScope',
      { endpoint: adminSub.subscription.endpoint, scope: 'all' },
      bearerAuth(adminA.token)
    );
    assertStatus(ownUpdate, 200);
    const [rowAll] = await getSubscriptionsByUserId(adminA.userId);
    assert.equal(rowAll?.scope, 'all');
    assert.ok(rowAll?.groupIds.includes(group.id));
    assert.equal(rowAll?.groupIds.includes('*'), false);

    const backToOwn = await trpcMutate(
      integration.baseUrl,
      'push.updateScope',
      { endpoint: adminSub.subscription.endpoint, scope: 'own' },
      bearerAuth(adminA.token)
    );
    assertStatus(backToOwn, 200);
    const [rowOwn] = await getSubscriptionsByUserId(adminA.userId);
    assert.equal(rowOwn?.scope, 'own');
    assert.deepEqual(rowOwn?.groupIds, []);
  });

  test('group ownership and admin membership tables remain consistent for created groups', async () => {
    await resetDb();
    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'push-int-owner-admin',
      organizationName: 'Push Owner Org',
    });
    const group = await scenario.createGroup({
      token: admin.token,
      name: 'owner-check-group',
      displayName: 'Owner Check Group',
    });

    const [openPathGroup] = await openpathDb
      .select({ ownerUserId: openpathSchema.whitelistGroups.ownerUserId })
      .from(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, group.id));
    assert.equal(openPathGroup?.ownerUserId, admin.userId);

    const [membership] = await db
      .select({ role: cpSchema.cpMemberships.role })
      .from(cpSchema.cpMemberships)
      .where(
        and(
          eq(cpSchema.cpMemberships.organizationId, organization.organizationId),
          eq(cpSchema.cpMemberships.userId, admin.userId)
        )
      );
    assert.equal(membership?.role, 'admin');
  });
});
