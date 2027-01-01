import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';

import type { Context } from '../src/trpc/context.js';
import { db, schema } from '../src/db/index.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { readReason } from '../src/openpath/request-log.js';
import { createOperationalClassroomExemptionForTenant } from '../src/services/classrooms/classroom-exemptions.service.js';
import { resolveActiveScheduleExpiresAt } from '../src/services/schedules/current-group-expiration.service.js';
import { appRouter } from '../src/trpc/router.js';
import { resetDb } from './test-utils.js';

const RUN = Math.random().toString(36).slice(2, 10);
const ORG = `rr_org_${RUN}`;
const ORG_NO_BILLING = `rr_org_nobilling_${RUN}`;
const ADMIN = `rr_admin_${RUN}`;
const EXPIRED = `rr_expired_${RUN}`;
const BILLING = `rr_billing_${RUN}`;
const GROUP = `rr_group_${RUN}`;
const INACTIVE_GROUP = `rr_inactive_group_${RUN}`;
const CLASSROOM = `rr_classroom_${RUN}`;

const WEEKDAY = new Date('2026-01-05T12:00:00.000Z');

function callerFor(user: {
  sub: string;
  email: string;
  name: string;
  roles: Array<{ role: string; groupIds: string[] }>;
}) {
  const context: Context = {
    user,
    token: 'test-token',
    req: { headers: {} } as never,
    res: {} as never,
    authFailure: null,
  };
  return appRouter.createCaller(context);
}

function adminCaller() {
  return callerFor({
    sub: ADMIN,
    email: `rr-admin-${RUN}@example.com`,
    name: 'RR Admin',
    roles: [{ role: 'admin', groupIds: [] }],
  });
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.strictEqual(
      readReason(error),
      reason,
      error instanceof Error ? error.message : String(error)
    );
    return true;
  });
}

let sequence = 0;

async function addRequest(values: { status: string; domain?: string; groupId?: string }) {
  sequence += 1;
  const id = `rr_req_${sequence}_${RUN}`;
  const domain = values.domain ?? `rr-${sequence}-${RUN}.example`;
  await openpathDb.insert(openpathSchema.requests).values({
    id,
    domain,
    groupId: values.groupId ?? GROUP,
    status: values.status,
    reason: 'refusal reason test',
    requesterEmail: 'rr-teacher@example.com',
    source: 'manual',
  });
  return { id, domain };
}

async function addRule(type: 'whitelist' | 'blocked_subdomain', value: string): Promise<void> {
  sequence += 1;
  const id = `rr_rule_${sequence}_${RUN}`;
  await openpathDb
    .insert(openpathSchema.whitelistRules)
    .values({ id, groupId: GROUP, type, value, enabled: 1 });
}

async function addSchedule(values: Partial<typeof openpathSchema.schedules.$inferInsert>) {
  await openpathDb.insert(openpathSchema.schedules).values({
    classroomId: CLASSROOM,
    teacherId: ADMIN,
    groupId: GROUP,
    ...values,
  });
}

void describe('refusal reasons', { concurrency: 1 }, () => {
  before(async () => {
    await resetDb();

    await openpathDb.insert(openpathSchema.users).values([
      {
        id: ADMIN,
        email: `rr-admin-${RUN}@example.com`,
        name: 'RR Admin',
        passwordHash: 'hashed',
        isActive: true,
        emailVerified: true,
      },
      {
        id: EXPIRED,
        email: `rr-expired-${RUN}@example.com`,
        name: 'RR Expired',
        passwordHash: 'hashed',
        isActive: true,
        emailVerified: true,
      },
    ]);

    await db.insert(schema.cpOrganizations).values([
      { id: ORG, name: `RR Org ${RUN}`, createdBy: ADMIN },
      { id: ORG_NO_BILLING, name: `RR Org No Billing ${RUN}`, createdBy: BILLING },
    ]);

    await db.insert(schema.cpMemberships).values([
      {
        id: `rr_mem_admin_${RUN}`,
        userId: ADMIN,
        organizationId: ORG,
        role: 'admin',
        invitedBy: ADMIN,
      },
      {
        id: `rr_mem_expired_${RUN}`,
        userId: EXPIRED,
        organizationId: ORG,
        role: 'teacher',
        invitedBy: ADMIN,
      },
      {
        id: `rr_mem_billing_${RUN}`,
        userId: BILLING,
        organizationId: ORG_NO_BILLING,
        role: 'admin',
        invitedBy: BILLING,
      },
    ]);

    await db.insert(schema.cpOrganizationEntitlements).values({
      organizationId: ORG,
      source: 'manual_admin',
      status: 'active',
      productKind: 'annual',
      classroomLimit: 25,
      grantedBy: ADMIN,
    });

    await openpathDb.insert(openpathSchema.roles).values({
      id: `rr_role_expired_${RUN}`,
      userId: EXPIRED,
      role: 'teacher',
      groupIds: [],
      createdBy: ADMIN,
      expiresAt: new Date(Date.now() - 60_000),
    });

    await openpathDb.insert(openpathSchema.whitelistGroups).values([
      {
        id: GROUP,
        name: `rr-group-${RUN}`,
        displayName: 'RR Group',
        enabled: 1,
      },
      {
        id: INACTIVE_GROUP,
        name: `rr-inactive-group-${RUN}`,
        displayName: 'RR Inactive Group',
        enabled: 0,
      },
    ]);

    await db.insert(schema.cpOrganizationGroups).values([
      {
        id: `rr_og_${RUN}`,
        organizationId: ORG,
        groupId: GROUP,
        publicName: `rr-pub-${RUN}`,
      },
      {
        id: `rr_og_inactive_${RUN}`,
        organizationId: ORG,
        groupId: INACTIVE_GROUP,
        publicName: `rr-pub-inactive-${RUN}`,
      },
    ]);

    await openpathDb.insert(openpathSchema.classrooms).values({
      id: CLASSROOM,
      name: `rr-classroom-${RUN}`,
      displayName: 'RR Classroom',
      defaultGroupId: GROUP,
    });

    await db.insert(schema.cpOrganizationClassrooms).values({
      id: `rr_link_${RUN}`,
      organizationId: ORG,
      classroomId: CLASSROOM,
    });
  });

  after(async () => {
    await resetDb();
  });

  test('classroom_limit_reached', async () => {
    await db
      .update(schema.cpOrganizationEntitlements)
      .set({ classroomLimit: 1 })
      .where(eq(schema.cpOrganizationEntitlements.organizationId, ORG));
    try {
      await expectReason(
        adminCaller().classrooms.create({ name: `rr-over-limit-${RUN}` }),
        'classroom_limit_reached'
      );
    } finally {
      await db
        .update(schema.cpOrganizationEntitlements)
        .set({ classroomLimit: 25 })
        .where(eq(schema.cpOrganizationEntitlements.organizationId, ORG));
    }
  });

  test('billing_inactive', async () => {
    const caller = callerFor({
      sub: BILLING,
      email: `rr-billing-${RUN}@example.com`,
      name: 'RR Billing',
      roles: [{ role: 'admin', groupIds: [] }],
    });
    await expectReason(caller.classrooms.list(), 'billing_inactive');
  });

  test('role_expired', async () => {
    const caller = callerFor({
      sub: EXPIRED,
      email: `rr-expired-${RUN}@example.com`,
      name: 'RR Expired',
      roles: [{ role: 'teacher', groupIds: [] }],
    });
    await expectReason(caller.classrooms.list(), 'role_expired');
  });

  test('request_not_found', async () => {
    await expectReason(
      adminCaller().requests.approve({ id: `rr_missing_${RUN}` }),
      'request_not_found'
    );
  });

  test('request_still_pending', async () => {
    const { id } = await addRequest({ status: 'pending' });
    await expectReason(adminCaller().requests.allow({ id }), 'request_still_pending');
  });

  test('access_no_longer_allowed', async () => {
    const { id } = await addRequest({ status: 'approved', domain: `gone-${RUN}.example` });
    await expectReason(
      adminCaller().requests.setDuration({ id, duration: '1h' }),
      'access_no_longer_allowed'
    );
  });

  test('local_access_only_removable', async () => {
    await addRule('whitelist', 'localhost');
    const { id } = await addRequest({ status: 'approved', domain: 'localhost' });
    await expectReason(
      adminCaller().requests.revoke({ id, mode: 'block_host' }),
      'local_access_only_removable'
    );
  });

  test('undo_data_mismatch', async () => {
    const { id } = await addRequest({ status: 'rejected', domain: `undo-${RUN}.example` });
    await expectReason(
      adminCaller().requests.restore({
        id,
        undo: { removedRules: [], blockedHost: 'another.example', blockWasDisabled: false },
      }),
      'undo_data_mismatch'
    );
  });

  test('invalid_domain', async () => {
    await expectReason(
      adminCaller().requests.create({ domain: 'https://', groupId: GROUP }),
      'invalid_domain'
    );
  });

  test('group_inactive', async () => {
    await expectReason(
      adminCaller().requests.create({
        domain: `inactive-${RUN}.example`,
        groupId: INACTIVE_GROUP,
      }),
      'group_inactive'
    );
  });

  test('temporary_with_unblock', async () => {
    const { id } = await addRequest({ status: 'pending', domain: `temp-${RUN}.example` });
    await expectReason(
      adminCaller().requests.approve({ id, unblock: true, duration: '1h' }),
      'temporary_with_unblock'
    );
  });

  test('blocked_by_rule', async () => {
    const domain = `blocked-${RUN}.example`;
    await addRule('blocked_subdomain', domain);
    const { id } = await addRequest({ status: 'pending', domain });
    await expectReason(adminCaller().requests.approve({ id }), 'blocked_by_rule');
  });

  test('exemption_not_found', async () => {
    await expectReason(
      adminCaller().classrooms.deleteExemption({ id: `rr_exempt_missing_${RUN}` }),
      'exemption_not_found'
    );
  });

  test('invalid_exemption', async () => {
    await expectReason(
      createOperationalClassroomExemptionForTenant({
        ctx: { organizationId: ORG, userRole: 'admin', user: { sub: ADMIN } },
        input: {
          machineId: `rr_machine_${RUN}`,
          classroomId: CLASSROOM,
          durationHours: 30,
          reason: 'valid reason',
        },
      }),
      'invalid_exemption'
    );
  });

  test('schedule_not_active', async () => {
    await expectReason(
      resolveActiveScheduleExpiresAt({
        classroomId: CLASSROOM,
        scheduleId: '00000000-0000-4000-8000-000000000001',
        now: WEEKDAY,
      }),
      'schedule_not_active'
    );
  });

  test('schedule_not_found', async () => {
    await expectReason(
      adminCaller().schedules.update({ id: '00000000-0000-4000-8000-000000000002' }),
      'schedule_not_found'
    );
  });

  test('schedule_conflict', async () => {
    await addSchedule({
      id: '00000000-0000-4000-8000-000000000010',
      dayOfWeek: 1,
      startTime: '10:00',
      endTime: '11:00',
      recurrence: 'weekly',
    });
    await expectReason(
      adminCaller().schedules.create({
        classroomId: CLASSROOM,
        groupId: GROUP,
        dayOfWeek: 1,
        startTime: '10:30',
        endTime: '11:30',
      }),
      'schedule_conflict'
    );
  });

  test('schedule_type_mismatch', async () => {
    const now = Date.now();
    await addSchedule({
      id: '00000000-0000-4000-8000-000000000011',
      startAt: new Date(now + 60 * 60 * 1000),
      endAt: new Date(now + 2 * 60 * 60 * 1000),
      recurrence: 'one_off',
    });
    await expectReason(
      adminCaller().schedules.update({ id: '00000000-0000-4000-8000-000000000011' }),
      'schedule_type_mismatch'
    );
  });
});
