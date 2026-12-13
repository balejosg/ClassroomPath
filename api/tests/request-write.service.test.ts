import assert from 'node:assert';
import { after, before, describe, it } from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';

import { db } from '../src/db/index.js';
import * as schema from '../src/db/schema.js';
import {
  openpathDb,
  requests,
  roleGroups,
  roles,
  users,
  whitelistGroups,
  whitelistRules,
} from '../src/db/openpath.js';
import {
  approveTenantRequest,
  createTenantRequest,
  deleteTenantRequest,
  rejectTenantRequest,
} from '../src/services/request-write.service.js';
import type { TenantProcedureContext } from '../src/trpc/tenant-procedure-helpers.js';
import { acquireTestDbLock, releaseTestDbLock } from './test-db.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const TEACHER_ID = `req_write_teacher_${RUN_ID}`;
const ADMIN_ID = `req_write_admin_${RUN_ID}`;
const ORG_ID = `req_write_org_${RUN_ID}`;
const GROUP_ID = `req_write_group_${RUN_ID}`;
const ROLE_ID = `req_write_role_${RUN_ID}`;
const ORG_GROUP_ID = `req_write_org_group_${RUN_ID}`;
const SEEDED_REQUEST_IDS = [`req_write_reject_${RUN_ID}`, `req_write_delete_${RUN_ID}`];

function teacherContext(): TenantProcedureContext {
  return {
    user: {
      sub: TEACHER_ID,
      email: `request-write-teacher-${RUN_ID}@example.com`,
      name: 'Request Write Teacher',
    },
    organizationId: ORG_ID,
    userRole: 'teacher',
  } as TenantProcedureContext;
}

function adminContext(): TenantProcedureContext {
  return {
    user: {
      sub: ADMIN_ID,
      email: `request-write-admin-${RUN_ID}@example.com`,
      name: 'Request Write Admin',
    },
    organizationId: ORG_ID,
    userRole: 'admin',
  } as TenantProcedureContext;
}

describe('request-write.service', () => {
  before(async () => {
    await acquireTestDbLock();

    await openpathDb.delete(requests).where(inArray(requests.id, SEEDED_REQUEST_IDS));
    await openpathDb.delete(roles).where(eq(roles.id, ROLE_ID));
    await db
      .delete(schema.cpMemberships)
      .where(inArray(schema.cpMemberships.userId, [TEACHER_ID, ADMIN_ID]));
    await db
      .delete(schema.cpOrganizationGroups)
      .where(eq(schema.cpOrganizationGroups.id, ORG_GROUP_ID));
    await db.delete(schema.cpOrganizations).where(eq(schema.cpOrganizations.id, ORG_ID));
    await openpathDb.delete(whitelistRules).where(eq(whitelistRules.groupId, GROUP_ID));
    await openpathDb.delete(whitelistGroups).where(eq(whitelistGroups.id, GROUP_ID));
    await openpathDb.delete(users).where(inArray(users.id, [TEACHER_ID, ADMIN_ID]));

    await db.insert(schema.cpOrganizations).values({
      id: ORG_ID,
      name: `Request Write Org ${RUN_ID}`,
      createdBy: ADMIN_ID,
    });

    await db.insert(schema.cpMemberships).values([
      {
        id: `req_write_membership_teacher_${RUN_ID}`,
        organizationId: ORG_ID,
        userId: TEACHER_ID,
        role: 'teacher',
        invitedBy: ADMIN_ID,
      },
      {
        id: `req_write_membership_admin_${RUN_ID}`,
        organizationId: ORG_ID,
        userId: ADMIN_ID,
        role: 'admin',
        invitedBy: ADMIN_ID,
      },
    ]);

    await openpathDb.insert(users).values([
      {
        id: TEACHER_ID,
        email: `request-write-teacher-${RUN_ID}@example.com`,
        name: 'Request Write Teacher',
        passwordHash: 'hashed-password',
        isActive: true,
      },
      {
        id: ADMIN_ID,
        email: `request-write-admin-${RUN_ID}@example.com`,
        name: 'Request Write Admin',
        passwordHash: 'hashed-password',
        isActive: true,
      },
    ]);

    await openpathDb.insert(whitelistGroups).values({
      id: GROUP_ID,
      name: `request-write-group-${RUN_ID}`.slice(0, 100),
      displayName: 'Request Write Group',
      enabled: 1,
    });

    await db.insert(schema.cpOrganizationGroups).values({
      id: ORG_GROUP_ID,
      organizationId: ORG_ID,
      groupId: GROUP_ID,
      publicName: `request-write-${RUN_ID}`,
    });

    await openpathDb.insert(roles).values({
      id: ROLE_ID,
      userId: TEACHER_ID,
      role: 'teacher',
      groupIds: [GROUP_ID],
      createdBy: ADMIN_ID,
    });
    await openpathDb.insert(roleGroups).values({
      roleId: ROLE_ID,
      groupId: GROUP_ID,
    });
  });

  after(async () => {
    try {
      const createdRequests = await openpathDb
        .select({ id: requests.id })
        .from(requests)
        .where(eq(requests.groupId, GROUP_ID));
      const requestIds = [...SEEDED_REQUEST_IDS, ...createdRequests.map((request) => request.id)];

      if (requestIds.length > 0) {
        await openpathDb.delete(requests).where(inArray(requests.id, requestIds));
      }

      await openpathDb.delete(whitelistRules).where(eq(whitelistRules.groupId, GROUP_ID));
      await openpathDb.delete(roles).where(eq(roles.id, ROLE_ID));
      await db
        .delete(schema.cpMemberships)
        .where(inArray(schema.cpMemberships.userId, [TEACHER_ID, ADMIN_ID]));
      await db
        .delete(schema.cpOrganizationGroups)
        .where(eq(schema.cpOrganizationGroups.id, ORG_GROUP_ID));
      await db.delete(schema.cpOrganizations).where(eq(schema.cpOrganizations.id, ORG_ID));
      await openpathDb.delete(whitelistGroups).where(eq(whitelistGroups.id, GROUP_ID));
      await openpathDb.delete(users).where(inArray(users.id, [TEACHER_ID, ADMIN_ID]));
    } finally {
      await releaseTestDbLock();
    }
  });

  it('creates a tenant request with the exact host and approves the family by default', async () => {
    const rootDomain = `created-${RUN_ID}.test`;
    const exactHost = `lesson.${rootDomain}`;
    const created = await createTenantRequest({
      ctx: teacherContext(),
      input: {
        domain: exactHost,
        groupId: GROUP_ID,
        reason: 'teacher request',
      },
    });

    assert.strictEqual(created.domain, exactHost);
    assert.strictEqual(created.groupId, GROUP_ID);
    assert.strictEqual(created.status, 'pending');

    const approval = await approveTenantRequest(teacherContext(), created.id);
    assert.deepStrictEqual(approval, { success: true });

    const [updatedRequest] = await openpathDb
      .select()
      .from(requests)
      .where(eq(requests.id, created.id))
      .limit(1);
    assert.strictEqual(updatedRequest?.status, 'approved');
    assert.strictEqual(updatedRequest?.resolvedBy, 'Request Write Teacher');

    const insertedRules = await openpathDb
      .select({ id: whitelistRules.id, value: whitelistRules.value })
      .from(whitelistRules)
      .where(and(eq(whitelistRules.groupId, GROUP_ID), eq(whitelistRules.type, 'whitelist')));
    const values = insertedRules.map((rule) => rule.value);
    assert.ok(values.includes(rootDomain), 'default approval should whitelist the root domain');
    assert.ok(!values.includes(exactHost), 'default approval should not add an exact-host rule');
  });

  it('approves family scope with the root domain', async () => {
    const rootDomain = `family-${RUN_ID}.test`;
    const exactHost = `lesson.${rootDomain}`;
    const created = await createTenantRequest({
      ctx: teacherContext(),
      input: {
        domain: exactHost,
        groupId: GROUP_ID,
        reason: 'family request',
      },
    });

    await approveTenantRequest(teacherContext(), created.id, { scope: 'family' });

    const rootRule = await openpathDb
      .select({ id: whitelistRules.id })
      .from(whitelistRules)
      .where(
        and(
          eq(whitelistRules.groupId, GROUP_ID),
          eq(whitelistRules.type, 'whitelist'),
          eq(whitelistRules.value, rootDomain)
        )
      )
      .limit(1);
    assert.strictEqual(rootRule.length, 1);
  });

  it('requires explicit unblock for a host blocked by a subdomain rule', async () => {
    const rootDomain = `blocked-${RUN_ID}.test`;
    const exactHost = `gemini.${rootDomain}`;
    const blockedRuleValue = `*.${rootDomain}`;

    await openpathDb.insert(whitelistRules).values({
      id: `blocked-rule-${RUN_ID}`,
      groupId: GROUP_ID,
      type: 'blocked_subdomain',
      value: blockedRuleValue,
    });

    const created = await createTenantRequest({
      ctx: teacherContext(),
      input: {
        domain: exactHost,
        groupId: GROUP_ID,
        reason: 'blocked request',
      },
    });

    await assert.rejects(
      () => approveTenantRequest(teacherContext(), created.id),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'BAD_REQUEST' &&
        error.message.includes(blockedRuleValue)
    );

    const stillBlocked = await openpathDb
      .select({ id: whitelistRules.id })
      .from(whitelistRules)
      .where(
        and(
          eq(whitelistRules.groupId, GROUP_ID),
          eq(whitelistRules.type, 'blocked_subdomain'),
          eq(whitelistRules.value, blockedRuleValue)
        )
      )
      .limit(1);
    assert.strictEqual(stillBlocked.length, 1);

    await approveTenantRequest(teacherContext(), created.id, { unblock: true });

    const remainingBlocked = await openpathDb
      .select({ id: whitelistRules.id })
      .from(whitelistRules)
      .where(
        and(
          eq(whitelistRules.groupId, GROUP_ID),
          eq(whitelistRules.type, 'blocked_subdomain'),
          eq(whitelistRules.value, blockedRuleValue)
        )
      )
      .limit(1);
    assert.strictEqual(remainingBlocked.length, 0);

    const whitelistRule = await openpathDb
      .select({ id: whitelistRules.id })
      .from(whitelistRules)
      .where(
        and(
          eq(whitelistRules.groupId, GROUP_ID),
          eq(whitelistRules.type, 'whitelist'),
          eq(whitelistRules.value, rootDomain)
        )
      )
      .limit(1);
    assert.strictEqual(whitelistRule.length, 1);
  });

  async function ruleRows(type: string, value: string) {
    return openpathDb
      .select({ id: whitelistRules.id, enabled: whitelistRules.enabled })
      .from(whitelistRules)
      .where(
        and(
          eq(whitelistRules.groupId, GROUP_ID),
          eq(whitelistRules.type, type),
          eq(whitelistRules.value, value)
        )
      );
  }

  async function requestNote(id: string): Promise<string | null | undefined> {
    const [row] = await openpathDb
      .select({ note: requests.resolutionNote })
      .from(requests)
      .where(eq(requests.id, id))
      .limit(1);
    return row?.note;
  }

  async function createRequestFor(domain: string) {
    return createTenantRequest({
      ctx: teacherContext(),
      input: { domain, groupId: GROUP_ID, reason: 'scenario' },
    });
  }

  it('unblocks a host whose parent domain is already allowed without adding a rule', async () => {
    const rootDomain = `parent-allowed-${RUN_ID}.test`;
    const exactHost = `gemini.${rootDomain}`;
    await openpathDb.insert(whitelistRules).values([
      { id: `pa-allow-${RUN_ID}`, groupId: GROUP_ID, type: 'whitelist', value: rootDomain },
      { id: `pa-block-${RUN_ID}`, groupId: GROUP_ID, type: 'blocked_subdomain', value: exactHost },
    ]);
    const created = await createRequestFor(exactHost);

    await approveTenantRequest(teacherContext(), created.id, { unblock: true });

    assert.strictEqual((await ruleRows('blocked_subdomain', exactHost)).length, 0);
    assert.strictEqual((await ruleRows('whitelist', exactHost)).length, 0);
    assert.strictEqual((await ruleRows('whitelist', rootDomain)).length, 1);
    assert.strictEqual(
      await requestNote(created.id),
      `Removed blocking rule ${exactHost}; already allowed by ${rootDomain}`
    );
  });

  it('family scope creates the root even when the exact host is already allowed', async () => {
    const rootDomain = `family-allowed-${RUN_ID}.test`;
    const exactHost = `docs.${rootDomain}`;
    await openpathDb.insert(whitelistRules).values({
      id: `fa-allow-${RUN_ID}`,
      groupId: GROUP_ID,
      type: 'whitelist',
      value: exactHost,
    });
    const created = await createRequestFor(exactHost);

    await approveTenantRequest(teacherContext(), created.id, { scope: 'family' });

    assert.strictEqual((await ruleRows('whitelist', rootDomain)).length, 1);
    assert.doesNotMatch((await requestNote(created.id)) ?? '', /Already allowed/);
  });

  it('ignores disabled rules and re-enables a disabled matching whitelist rule', async () => {
    const rootDomain = `disabled-${RUN_ID}.test`;
    const exactHost = `maps.${rootDomain}`;
    await openpathDb.insert(whitelistRules).values([
      {
        id: `dis-block-${RUN_ID}`,
        groupId: GROUP_ID,
        type: 'blocked_subdomain',
        value: exactHost,
        enabled: 0,
      },
      {
        id: `dis-allow-${RUN_ID}`,
        groupId: GROUP_ID,
        type: 'whitelist',
        value: rootDomain,
        enabled: 0,
      },
    ]);
    const created = await createRequestFor(exactHost);

    await approveTenantRequest(teacherContext(), created.id);

    const allowRows = await ruleRows('whitelist', rootDomain);
    assert.deepStrictEqual(
      allowRows.map((row) => row.enabled),
      [1]
    );
    assert.doesNotMatch((await requestNote(created.id)) ?? '', /Already allowed/);
  });

  it('removes only the matching blocking rule and keeps blocked siblings', async () => {
    const rootDomain = `siblings-${RUN_ID}.test`;
    const exactHost = `gemini.${rootDomain}`;
    const siblingHost = `bard.${rootDomain}`;
    await openpathDb.insert(whitelistRules).values([
      { id: `sib-allow-${RUN_ID}`, groupId: GROUP_ID, type: 'whitelist', value: rootDomain },
      {
        id: `sib-block-gemini-${RUN_ID}`,
        groupId: GROUP_ID,
        type: 'blocked_subdomain',
        value: exactHost,
      },
      {
        id: `sib-block-bard-${RUN_ID}`,
        groupId: GROUP_ID,
        type: 'blocked_subdomain',
        value: siblingHost,
      },
    ]);
    const created = await createRequestFor(exactHost);

    await approveTenantRequest(teacherContext(), created.id, { unblock: true });

    assert.strictEqual((await ruleRows('blocked_subdomain', exactHost)).length, 0);
    assert.strictEqual((await ruleRows('blocked_subdomain', siblingHost)).length, 1);
    assert.strictEqual((await ruleRows('whitelist', exactHost)).length, 0);
    assert.strictEqual((await ruleRows('whitelist', rootDomain)).length, 1);
    assert.strictEqual(
      await requestNote(created.id),
      `Removed blocking rule ${exactHost}; already allowed by ${rootDomain}`
    );
  });

  it('removes every overlapping blocking rule so the approved host is reachable', async () => {
    const rootDomain = `overlap-${RUN_ID}.test`;
    const exactHost = `gemini.${rootDomain}`;
    const siblingHost = `bard.${rootDomain}`;
    const wildcard = `*.${rootDomain}`;
    await openpathDb.insert(whitelistRules).values([
      {
        id: `ov-block-exact-${RUN_ID}`,
        groupId: GROUP_ID,
        type: 'blocked_subdomain',
        value: exactHost,
      },
      {
        id: `ov-block-wild-${RUN_ID}`,
        groupId: GROUP_ID,
        type: 'blocked_subdomain',
        value: wildcard,
      },
      {
        id: `ov-block-sibling-${RUN_ID}`,
        groupId: GROUP_ID,
        type: 'blocked_subdomain',
        value: siblingHost,
      },
    ]);
    const created = await createRequestFor(exactHost);

    await approveTenantRequest(teacherContext(), created.id, { unblock: true });

    assert.strictEqual((await ruleRows('blocked_subdomain', exactHost)).length, 0);
    assert.strictEqual((await ruleRows('blocked_subdomain', wildcard)).length, 0);
    assert.strictEqual((await ruleRows('blocked_subdomain', siblingHost)).length, 1);
    assert.strictEqual((await ruleRows('whitelist', rootDomain)).length, 1);
    assert.strictEqual(
      await requestNote(created.id),
      `Added to ${GROUP_ID}; removed blocking rule ${wildcard}, ${exactHost}`
    );
  });

  it('rejects and deletes tenant requests through the tenant facade operations', async () => {
    await openpathDb.insert(requests).values([
      {
        id: SEEDED_REQUEST_IDS[0],
        domain: `reject-${RUN_ID}.example.com`,
        requesterEmail: `request-write-admin-${RUN_ID}@example.com`,
        groupId: GROUP_ID,
        status: 'pending',
      },
      {
        id: SEEDED_REQUEST_IDS[1],
        domain: `delete-${RUN_ID}.example.com`,
        requesterEmail: `request-write-admin-${RUN_ID}@example.com`,
        groupId: GROUP_ID,
        status: 'pending',
      },
    ]);

    const rejection = await rejectTenantRequest(
      adminContext(),
      SEEDED_REQUEST_IDS[0],
      'not allowed'
    );
    assert.deepStrictEqual(rejection, { success: true });

    const [rejectedRequest] = await openpathDb
      .select()
      .from(requests)
      .where(eq(requests.id, SEEDED_REQUEST_IDS[0]))
      .limit(1);
    assert.strictEqual(rejectedRequest?.status, 'rejected');
    assert.strictEqual(rejectedRequest?.resolutionNote, 'not allowed');

    const deletion = await deleteTenantRequest(adminContext(), SEEDED_REQUEST_IDS[1]);
    assert.deepStrictEqual(deletion, { success: true });

    const deletedRequest = await openpathDb
      .select({ id: requests.id })
      .from(requests)
      .where(eq(requests.id, SEEDED_REQUEST_IDS[1]))
      .limit(1);
    assert.strictEqual(deletedRequest.length, 0);
  });

  it('persists and returns diagnostic metadata in createTenantRequest', async () => {
    const created = await createTenantRequest({
      ctx: adminContext(),
      input: {
        domain: `diag-write-${RUN_ID}.example.com`,
        groupId: GROUP_ID,
        reason: 'Blocked in class',
        source: 'firefox-extension',
        machineHostname: 'lab-01-pc2',
        originHost: 'portal.example.com',
        originPage: 'https://portal.example.com/activity',
        clientVersion: '2.5.1',
        errorType: 'dns_nxdomain',
      },
    });

    try {
      assert.strictEqual(created.source, 'firefox-extension');
      assert.strictEqual(created.machineHostname, 'lab-01-pc2');
      assert.strictEqual(created.originHost, 'portal.example.com');
      assert.strictEqual(created.originPage, 'https://portal.example.com/activity');
      assert.strictEqual(created.clientVersion, '2.5.1');
      assert.strictEqual(created.errorType, 'dns_nxdomain');
    } finally {
      await openpathDb.delete(requests).where(eq(requests.id, created.id));
    }
  });

  it('scopes pending duplicate detection by groupId within the same organization', async () => {
    const secondGroupId = `req_write_group_2_${RUN_ID}`;
    const secondOrgGroupId = `req_write_org_group_2_${RUN_ID}`;
    const domain = `group-scoped-${RUN_ID}.example.com`;
    const createdIds: string[] = [];

    await openpathDb.insert(whitelistGroups).values({
      id: secondGroupId,
      name: `request-write-group-2-${RUN_ID}`.slice(0, 100),
      displayName: 'Request Write Group 2',
      enabled: 1,
    });
    await db.insert(schema.cpOrganizationGroups).values({
      id: secondOrgGroupId,
      organizationId: ORG_ID,
      groupId: secondGroupId,
      publicName: `request-write-2-${RUN_ID}`,
    });

    try {
      const first = await createTenantRequest({
        ctx: adminContext(),
        input: { domain, groupId: GROUP_ID, reason: 'group 1' },
      });
      createdIds.push(first.id);

      const second = await createTenantRequest({
        ctx: adminContext(),
        input: { domain, groupId: secondGroupId, reason: 'group 2' },
      });
      createdIds.push(second.id);
      assert.notStrictEqual(first.id, second.id);
      assert.strictEqual(second.groupId, secondGroupId);

      await assert.rejects(
        () =>
          createTenantRequest({
            ctx: adminContext(),
            input: { domain: `HTTPS://${domain.toUpperCase()}/`, groupId: secondGroupId },
          }),
        (err: unknown) =>
          err instanceof Error && 'code' in err && (err as { code: unknown }).code === 'CONFLICT'
      );
    } finally {
      if (createdIds.length > 0) {
        await openpathDb.delete(requests).where(inArray(requests.id, createdIds));
      }
      await db
        .delete(schema.cpOrganizationGroups)
        .where(eq(schema.cpOrganizationGroups.id, secondOrgGroupId));
      await openpathDb.delete(whitelistGroups).where(eq(whitelistGroups.id, secondGroupId));
    }
  });
});
