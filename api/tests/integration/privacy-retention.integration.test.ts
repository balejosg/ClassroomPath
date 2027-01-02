import assert from 'node:assert/strict';
import { after, describe, mock, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';

import { closeConnection, db, schema } from '../../src/db/index.js';
import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import { resolveDatabaseUrl } from '../../src/lib/database-url.js';
import { logger } from '../../src/lib/logger.js';
import {
  RETENTION_ADVISORY_LOCK_KEY,
  RETENTION_BATCH_SIZE,
  RETENTION_MONTHS,
  runPrivacyRetention,
} from '../../src/services/privacy/retention.service.js';
import { resetDb } from '../test-db.js';

const NOW = new Date('2027-01-01T00:00:00.000Z');
const BEFORE_12_MONTHS = new Date('2025-12-31T23:59:59.999Z');
const EXACTLY_12_MONTHS = new Date('2026-01-01T00:00:00.000Z');
const AFTER_12_MONTHS = new Date('2026-01-01T00:00:00.001Z');
const OLD_ACCOUNT_DATE = new Date('2025-11-01T00:00:00.000Z');
const RECENT_ACCOUNT_DATE = new Date('2026-06-01T00:00:00.000Z');

async function cleanDb(): Promise<void> {
  await resetDb();
  await db.execute(sql.raw('TRUNCATE TABLE "health_reports" CASCADE'));
}

async function seedBase(): Promise<void> {
  await openpathDb.insert(openpathSchema.users).values([
    { id: 'admin_ret', email: 'admin.ret@test.local', name: 'Admin Ret' },
    { id: 'teacher_ret', email: 'teacher.ret@test.local', name: 'Teacher Ret' },
  ]);
  await openpathDb.insert(openpathSchema.roles).values({
    id: 'role_admin_ret',
    userId: 'admin_ret',
    role: 'admin',
    groupIds: [],
  });
  await db.insert(schema.cpOrganizations).values({
    id: 'org_ret',
    name: 'Org Ret',
    createdBy: 'admin_ret',
  });
  await openpathDb.insert(openpathSchema.whitelistGroups).values({
    id: 'group_ret',
    name: 'group-ret',
    displayName: 'Group Ret',
    enabled: 1,
    ownerUserId: null,
  });
  await openpathDb.insert(openpathSchema.classrooms).values({
    id: 'class_ret',
    name: 'class-ret',
    displayName: 'Class Ret',
    defaultGroupId: 'group_ret',
    activeGroupId: null,
    activeUnrestricted: false,
  });
}

async function insertUser(
  id: string,
  createdAt: Date,
  updatedAt: Date,
  email = `${id}@test.local`
): Promise<void> {
  await openpathDb.insert(openpathSchema.users).values({
    id,
    email,
    name: `Name ${id}`,
    passwordHash: 'hashed',
    createdAt,
    updatedAt,
  });
}

after(async () => {
  await resetDb().catch(() => undefined);
  await closeConnection();
});

void describe('privacy 12-month retention integration', { concurrency: 1 }, () => {
  test('retention period is the single hard-coded 12-month constant', () => {
    assert.strictEqual(RETENTION_MONTHS, 12);
    assert.ok(
      Number.isInteger(RETENTION_BATCH_SIZE) &&
        RETENTION_BATCH_SIZE > 0 &&
        RETENTION_BATCH_SIZE <= 500
    );
    assert.ok(Number.isInteger(RETENTION_ADVISORY_LOCK_KEY));
  });

  test('deletes exactly the rows older than 12 months from every expiring table and keeps approved access', async () => {
    await cleanDb();
    await seedBase();

    await openpathDb.insert(openpathSchema.requests).values([
      {
        id: 'req_old_pending',
        domain: 'old-pending.example',
        groupId: 'group_ret',
        status: 'pending',
        createdAt: BEFORE_12_MONTHS,
      },
      {
        id: 'req_old_approved',
        domain: 'old-approved.example',
        groupId: 'group_ret',
        status: 'approved',
        createdAt: BEFORE_12_MONTHS,
      },
      {
        id: 'req_exact',
        domain: 'exact.example',
        groupId: 'group_ret',
        status: 'approved',
        createdAt: EXACTLY_12_MONTHS,
      },
      {
        id: 'req_after',
        domain: 'after.example',
        groupId: 'group_ret',
        status: 'pending',
        createdAt: AFTER_12_MONTHS,
      },
    ]);
    await openpathDb.insert(openpathSchema.whitelistRules).values({
      id: 'rule_keep',
      groupId: 'group_ret',
      type: 'whitelist',
      value: 'old-approved.example',
    });
    await openpathDb.insert(openpathSchema.classroomAppRequests).values([
      {
        id: 'appreq_old_pending',
        classroomId: 'class_ret',
        publisherName: 'P',
        productName: 'Old Pending',
        displayName: 'Old Pending',
        sampleBinary: 'old-pending.exe',
        status: 'pending',
        createdAt: BEFORE_12_MONTHS,
      },
      {
        id: 'appreq_old_approved',
        classroomId: 'class_ret',
        publisherName: 'P',
        productName: 'Old Approved',
        displayName: 'Old Approved',
        sampleBinary: 'old-approved.exe',
        status: 'approved',
        createdAt: BEFORE_12_MONTHS,
      },
      {
        id: 'appreq_exact',
        classroomId: 'class_ret',
        publisherName: 'P',
        productName: 'Exact',
        displayName: 'Exact',
        sampleBinary: 'exact.exe',
        status: 'pending',
        createdAt: EXACTLY_12_MONTHS,
      },
      {
        id: 'appreq_after',
        classroomId: 'class_ret',
        publisherName: 'P',
        productName: 'After',
        displayName: 'After',
        sampleBinary: 'after.exe',
        status: 'pending',
        createdAt: AFTER_12_MONTHS,
      },
    ]);
    await openpathDb.insert(openpathSchema.classroomApprovedApps).values({
      id: 'approved_keep',
      classroomId: 'class_ret',
      publisherName: 'P',
      productName: 'Old Approved',
      approvedBy: 'Teacher Ret',
      sourceRequestId: 'appreq_old_approved',
    });
    await db.insert(schema.cpAuditEvents).values([
      {
        id: 'audit_old',
        organizationId: 'org_ret',
        actorUserId: 'admin_ret',
        action: 'old.action',
        targetType: 'user',
        targetId: 'x',
        metadata: {},
        createdAt: BEFORE_12_MONTHS,
      },
      {
        id: 'audit_exact',
        organizationId: 'org_ret',
        actorUserId: 'admin_ret',
        action: 'exact.action',
        targetType: 'user',
        targetId: 'x',
        metadata: {},
        createdAt: EXACTLY_12_MONTHS,
      },
      {
        id: 'audit_after',
        organizationId: 'org_ret',
        actorUserId: 'admin_ret',
        action: 'after.action',
        targetType: 'user',
        targetId: 'x',
        metadata: {},
        createdAt: AFTER_12_MONTHS,
      },
    ]);
    await db.insert(schema.cpBillingAuditEvents).values([
      {
        id: 'bill_audit_old',
        organizationId: 'org_ret',
        actorType: 'system',
        actorId: null,
        action: 'old',
        targetType: 'x',
        targetId: 'x',
        metadata: {},
        createdAt: BEFORE_12_MONTHS,
      },
      {
        id: 'bill_audit_exact',
        organizationId: 'org_ret',
        actorType: 'system',
        actorId: null,
        action: 'exact',
        targetType: 'x',
        targetId: 'x',
        metadata: {},
        createdAt: EXACTLY_12_MONTHS,
      },
      {
        id: 'bill_audit_after',
        organizationId: 'org_ret',
        actorType: 'system',
        actorId: null,
        action: 'after',
        targetType: 'x',
        targetId: 'x',
        metadata: {},
        createdAt: AFTER_12_MONTHS,
      },
    ]);
    // Register the two surviving names so the 30-day orphan-name step does
    // not remove them; this test guards the 12-month boundary only.
    await openpathDb.insert(openpathSchema.machines).values([
      { id: 'machine_host_exact', hostname: 'host-exact', classroomId: 'class_ret' },
      { id: 'machine_host_after', hostname: 'host-after', classroomId: 'class_ret' },
    ]);
    await openpathDb.insert(openpathSchema.healthReports).values([
      { hostname: 'host-old', status: 'ok', reportedAt: BEFORE_12_MONTHS },
      { hostname: 'host-exact', status: 'ok', reportedAt: EXACTLY_12_MONTHS },
      { hostname: 'host-after', status: 'ok', reportedAt: AFTER_12_MONTHS },
    ]);
    await db.insert(schema.cpInvitations).values([
      {
        id: 'inv_old',
        organizationId: 'org_ret',
        email: 'old-invite@test.local',
        name: 'Old Invite',
        role: 'teacher',
        tokenHash: 'hash-inv-old',
        invitedBy: 'admin_ret',
        expiresAt: BEFORE_12_MONTHS,
      },
      {
        id: 'inv_exact',
        organizationId: 'org_ret',
        email: 'exact-invite@test.local',
        name: 'Exact Invite',
        role: 'teacher',
        tokenHash: 'hash-inv-exact',
        invitedBy: 'admin_ret',
        expiresAt: EXACTLY_12_MONTHS,
      },
      {
        id: 'inv_after',
        organizationId: 'org_ret',
        email: 'after-invite@test.local',
        name: 'After Invite',
        role: 'teacher',
        tokenHash: 'hash-inv-after',
        invitedBy: 'admin_ret',
        expiresAt: AFTER_12_MONTHS,
      },
    ]);

    const result = await runPrivacyRetention(NOW);
    assert.strictEqual(result.skipped, false);
    assert.deepStrictEqual(result.failedTables, []);
    assert.deepStrictEqual(result.counts, {
      requests: 2,
      classroomAppRequests: 2,
      auditEvents: 1,
      billingAuditEvents: 1,
      healthReports: 1,
      invitations: 1,
      accounts: 0,
    });

    const requests = await openpathDb
      .select({ id: openpathSchema.requests.id })
      .from(openpathSchema.requests)
      .orderBy(openpathSchema.requests.id);
    assert.deepStrictEqual(
      requests.map((row) => row.id),
      ['req_after', 'req_exact']
    );
    const appRequests = await openpathDb
      .select({ id: openpathSchema.classroomAppRequests.id })
      .from(openpathSchema.classroomAppRequests)
      .orderBy(openpathSchema.classroomAppRequests.id);
    assert.deepStrictEqual(
      appRequests.map((row) => row.id),
      ['appreq_after', 'appreq_exact']
    );
    const rules = await openpathDb
      .select({ id: openpathSchema.whitelistRules.id })
      .from(openpathSchema.whitelistRules)
      .where(eq(openpathSchema.whitelistRules.id, 'rule_keep'));
    assert.strictEqual(rules.length, 1, 'approved access rule must survive request expiry');
    const approved = await openpathDb
      .select()
      .from(openpathSchema.classroomApprovedApps)
      .where(eq(openpathSchema.classroomApprovedApps.id, 'approved_keep'));
    assert.strictEqual(approved.length, 1, 'approved app must survive request expiry');
    assert.strictEqual(approved[0]?.sourceRequestId, null);

    const auditIds = (
      await db.select({ id: schema.cpAuditEvents.id }).from(schema.cpAuditEvents)
    ).map((row) => row.id);
    assert.deepStrictEqual(auditIds.sort(), ['audit_after', 'audit_exact']);
    const billingIds = (
      await db.select({ id: schema.cpBillingAuditEvents.id }).from(schema.cpBillingAuditEvents)
    ).map((row) => row.id);
    assert.deepStrictEqual(billingIds.sort(), ['bill_audit_after', 'bill_audit_exact']);
    const reportHosts = (
      await openpathDb
        .select({ hostname: openpathSchema.healthReports.hostname })
        .from(openpathSchema.healthReports)
    ).map((row) => row.hostname);
    assert.deepStrictEqual(reportHosts.sort(), ['host-after', 'host-exact']);
    const invitationIds = (
      await db
        .select({ id: schema.cpInvitations.id })
        .from(schema.cpInvitations)
        .orderBy(schema.cpInvitations.id)
    ).map((row) => row.id);
    assert.deepStrictEqual(invitationIds, ['inv_after', 'inv_exact']);
  });

  test('deletes orphan accounts only when every condition is met', async () => {
    await cleanDb();
    await seedBase();
    const previous = process.env.CP_PLATFORM_ADMIN_EMAILS;
    process.env.CP_PLATFORM_ADMIN_EMAILS = 'platform.retention@test.local';
    try {
      // Eligible: old account, no membership, no role, no schedule, no active
      // invitation, no pending request and not a platform admin.
      await insertUser('acc_eligible', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE, 'eligible@test.local');
      await db.insert(schema.cpTermsAcceptance).values({
        userId: 'acc_eligible',
        termsVersion: '2026-03-09',
        acceptedAt: OLD_ACCOUNT_DATE,
      });

      // Each remaining user violates one condition only.
      await insertUser('acc_member', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await db.insert(schema.cpMemberships).values({
        id: 'mem_acc_member',
        userId: 'acc_member',
        organizationId: 'org_ret',
        role: 'teacher',
      });

      await insertUser('acc_role', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await openpathDb.insert(openpathSchema.roles).values({
        id: 'role_acc_role',
        userId: 'acc_role',
        role: 'teacher',
        groupIds: [],
      });

      await insertUser('acc_schedule', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await openpathDb.insert(openpathSchema.schedules).values({
        classroomId: 'class_ret',
        teacherId: 'acc_schedule',
        groupId: 'group_ret',
        dayOfWeek: 1,
        startTime: '09:00:00',
        endTime: '10:00:00',
        recurrence: 'weekly',
      });

      await insertUser('acc_invite', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE, 'invited@test.local');
      await db.insert(schema.cpInvitations).values({
        id: 'inv_acc_invite',
        organizationId: 'org_ret',
        email: 'invited@test.local',
        name: 'Invited User',
        role: 'teacher',
        tokenHash: 'hash-invited',
        invitedBy: 'admin_ret',
        expiresAt: new Date('2027-06-01T00:00:00Z'),
      });

      await insertUser('acc_waiting', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await db.insert(schema.cpUserStatus).values({
        userId: 'acc_waiting',
        status: 'waiting',
        targetOrganizationId: 'org_ret',
      });

      await insertUser('acc_waiting_old', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await db.insert(schema.cpUserStatus).values({
        userId: 'acc_waiting_old',
        status: 'waiting',
        targetOrganizationId: 'org_ret',
        createdAt: BEFORE_12_MONTHS,
        updatedAt: BEFORE_12_MONTHS,
      });

      await insertUser('acc_waiting_exact', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await db.insert(schema.cpUserStatus).values({
        userId: 'acc_waiting_exact',
        status: 'waiting',
        targetOrganizationId: 'org_ret',
        createdAt: EXACTLY_12_MONTHS,
        updatedAt: EXACTLY_12_MONTHS,
      });

      await insertUser('acc_waiting_just_under', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await db.insert(schema.cpUserStatus).values({
        userId: 'acc_waiting_just_under',
        status: 'waiting',
        targetOrganizationId: 'org_ret',
        createdAt: AFTER_12_MONTHS,
        updatedAt: AFTER_12_MONTHS,
      });

      // updated_at is the last change timestamp, not a login timestamp.
      await insertUser('acc_updated', OLD_ACCOUNT_DATE, RECENT_ACCOUNT_DATE);
      await insertUser('acc_created', RECENT_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await insertUser(
        'acc_platform',
        OLD_ACCOUNT_DATE,
        OLD_ACCOUNT_DATE,
        'platform.retention@test.local'
      );

      await insertUser('acc_billing_req', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await db.insert(schema.cpBillingManualRequests).values({
        id: 'bmr_pending_for_account',
        userId: 'acc_billing_req',
        organizationId: null,
        organizationName: 'Pending School',
        kind: 'free_classroom',
        classrooms: 1,
        status: 'pending',
      });

      await insertUser('acc_checkout', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await db.insert(schema.cpBillingCheckoutIntents).values({
        id: 'bci_pending_for_account',
        userId: 'acc_checkout',
        organizationId: null,
        organizationName: 'Checkout School',
        kind: 'annual',
        status: 'pending',
        classrooms: 5,
      });

      await insertUser('acc_billing_req_old', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await db.insert(schema.cpBillingManualRequests).values({
        id: 'bmr_pending_old_for_account',
        userId: 'acc_billing_req_old',
        organizationId: null,
        organizationName: 'Old Pending School',
        kind: 'free_classroom',
        classrooms: 1,
        status: 'pending',
        createdAt: BEFORE_12_MONTHS,
        updatedAt: BEFORE_12_MONTHS,
      });

      await insertUser('acc_checkout_old', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);
      await db.insert(schema.cpBillingCheckoutIntents).values({
        id: 'bci_pending_old_for_account',
        userId: 'acc_checkout_old',
        organizationId: null,
        organizationName: 'Old Checkout School',
        kind: 'annual',
        status: 'pending',
        classrooms: 5,
        createdAt: BEFORE_12_MONTHS,
        updatedAt: BEFORE_12_MONTHS,
      });

      const result = await runPrivacyRetention(NOW);
      assert.strictEqual(result.skipped, false);
      assert.deepStrictEqual(result.failedTables, []);
      assert.strictEqual(result.counts.accounts, 5);

      const remaining = (
        await openpathDb
          .select({ id: openpathSchema.users.id })
          .from(openpathSchema.users)
          .orderBy(openpathSchema.users.id)
      )
        .map((row) => row.id)
        .filter((id) => id.startsWith('acc_'));
      assert.deepStrictEqual(remaining.sort(), [
        'acc_billing_req',
        'acc_checkout',
        'acc_created',
        'acc_invite',
        'acc_member',
        'acc_platform',
        'acc_role',
        'acc_schedule',
        'acc_updated',
        'acc_waiting',
        'acc_waiting_just_under',
      ]);
      const terms = await db
        .select()
        .from(schema.cpTermsAcceptance)
        .where(eq(schema.cpTermsAcceptance.userId, 'acc_eligible'));
      assert.strictEqual(terms.length, 0);
    } finally {
      if (previous === undefined) delete process.env.CP_PLATFORM_ADMIN_EMAILS;
      else process.env.CP_PLATFORM_ADMIN_EMAILS = previous;
    }
  });

  test('does nothing when the PostgreSQL advisory lock is held by another process', async () => {
    await cleanDb();
    await seedBase();
    await openpathDb.insert(openpathSchema.requests).values({
      id: 'req_locked',
      domain: 'locked.example',
      groupId: 'group_ret',
      status: 'pending',
      createdAt: BEFORE_12_MONTHS,
    });
    await insertUser('acc_locked', OLD_ACCOUNT_DATE, OLD_ACCOUNT_DATE);

    const client = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await client.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [RETENTION_ADVISORY_LOCK_KEY]);
      const skipped = await runPrivacyRetention(NOW);
      assert.strictEqual(skipped.skipped, true);
      assert.deepStrictEqual(skipped.counts, {
        requests: 0,
        classroomAppRequests: 0,
        auditEvents: 0,
        billingAuditEvents: 0,
        healthReports: 0,
        invitations: 0,
        accounts: 0,
      });
      const stillThere = await openpathDb
        .select({ id: openpathSchema.requests.id })
        .from(openpathSchema.requests)
        .where(eq(openpathSchema.requests.id, 'req_locked'));
      assert.strictEqual(stillThere.length, 1);
      const stillUser = await openpathDb
        .select({ id: openpathSchema.users.id })
        .from(openpathSchema.users)
        .where(eq(openpathSchema.users.id, 'acc_locked'));
      assert.strictEqual(stillUser.length, 1);
    } finally {
      await client
        .query('SELECT pg_advisory_unlock($1)', [RETENTION_ADVISORY_LOCK_KEY])
        .catch(() => undefined);
      await client.end();
    }

    const result = await runPrivacyRetention(NOW);
    assert.strictEqual(result.skipped, false);
    assert.strictEqual(result.counts.requests, 1);
    assert.strictEqual(result.counts.accounts, 1);
  });

  test('logs a failing table, continues with the remaining tables and never throws', async () => {
    await cleanDb();
    await seedBase();
    await openpathDb.insert(openpathSchema.requests).values({
      id: 'req_failing_table',
      domain: 'failing.example',
      groupId: 'group_ret',
      status: 'pending',
      createdAt: BEFORE_12_MONTHS,
    });
    await db.insert(schema.cpAuditEvents).values({
      id: 'audit_still_deleted',
      organizationId: 'org_ret',
      actorUserId: 'admin_ret',
      action: 'old.action',
      targetType: 'user',
      targetId: 'x',
      metadata: {},
      createdAt: BEFORE_12_MONTHS,
    });

    const client = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await client.connect();
    const warnMock = mock.method(logger, 'warn', () => undefined);
    try {
      await client.query(`
        CREATE OR REPLACE FUNCTION privacy_test_fail_retention() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'forced retention table failure';
        END;
        $$ LANGUAGE plpgsql;
      `);
      await client.query(`
        DROP TRIGGER IF EXISTS privacy_test_fail_retention_trigger ON requests;
        CREATE TRIGGER privacy_test_fail_retention_trigger
          BEFORE DELETE ON requests
          FOR EACH ROW EXECUTE FUNCTION privacy_test_fail_retention();
      `);

      const result = await runPrivacyRetention(NOW);
      assert.strictEqual(result.skipped, false);
      assert.deepStrictEqual(result.failedTables, ['requests']);
      assert.strictEqual(result.counts.requests, 0);
      assert.strictEqual(result.counts.auditEvents, 1);
      assert.ok(
        warnMock.mock.calls.some(
          (call) =>
            String(call.arguments[0]).includes('Privacy retention table failed') &&
            (call.arguments[1] as { table?: string } | undefined)?.table === 'requests'
        ),
        'the failing table must be logged'
      );
      const audit = await db
        .select()
        .from(schema.cpAuditEvents)
        .where(eq(schema.cpAuditEvents.id, 'audit_still_deleted'));
      assert.strictEqual(audit.length, 0);
      const request = await openpathDb
        .select()
        .from(openpathSchema.requests)
        .where(eq(openpathSchema.requests.id, 'req_failing_table'));
      assert.strictEqual(request.length, 1);
    } finally {
      warnMock.mock.restore();
      await client.query('DROP TRIGGER IF EXISTS privacy_test_fail_retention_trigger ON requests');
      await client.query('DROP FUNCTION IF EXISTS privacy_test_fail_retention()');
      await client.end();
    }

    const retried = await runPrivacyRetention(NOW);
    assert.strictEqual(retried.skipped, false);
    assert.deepStrictEqual(retried.failedTables, []);
    assert.strictEqual(retried.counts.requests, 1);
  });

  test('deletes old rows in small transactions across all batches', async () => {
    await cleanDb();
    await seedBase();
    const total = RETENTION_BATCH_SIZE + 5;
    const rows = Array.from({ length: total }, (_, index) => ({
      id: `req_batch_${String(index).padStart(4, '0')}`,
      domain: `batch-${index}.example`,
      groupId: 'group_ret',
      status: 'pending',
      createdAt: BEFORE_12_MONTHS,
    }));
    for (let index = 0; index < rows.length; index += 100) {
      await openpathDb.insert(openpathSchema.requests).values(rows.slice(index, index + 100));
    }
    const result = await runPrivacyRetention(NOW);
    assert.strictEqual(result.skipped, false);
    assert.deepStrictEqual(result.failedTables, []);
    assert.strictEqual(result.counts.requests, total);
    const remaining = await openpathDb
      .select({ id: openpathSchema.requests.id })
      .from(openpathSchema.requests);
    assert.strictEqual(remaining.length, 0);
  });
});
