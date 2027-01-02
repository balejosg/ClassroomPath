import assert from 'node:assert/strict';
import { after, describe, mock, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';

import { closeConnection, db, schema } from '../../src/db/index.js';
import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import { resolveDatabaseUrl } from '../../src/lib/database-url.js';
import { logger } from '../../src/lib/logger.js';
import {
  CANARY_CLEANUP_SINCE,
  ORGANIZATION_DELETE_OPERATION_TYPE,
} from '../../src/services/privacy/organization-deletion.service.js';
import { runPrivacyRetention } from '../../src/services/privacy/retention.service.js';
import { resetDb } from '../test-db.js';

const NOW = new Date('2027-02-01T00:00:00.000Z');
const OLD_ENOUGH = new Date('2027-01-10T00:00:00.000Z');
const RECENT = new Date('2027-01-31T12:00:00.000Z');
const QUIET_MACHINE = new Date('2027-01-10T00:00:00.000Z');
const RECENT_MACHINE = new Date('2027-01-31T12:00:00.000Z');

async function cleanDb(): Promise<void> {
  await resetDb();
  await db.execute(
    sql.raw(
      `TRUNCATE TABLE "health_reports", "removed_machine_tokens", "windows_offline_download_refs", "windows_offline_download_transfer_leases", "classroom_enrollment_pins", "agent_releases", "api_tokens", "tokens", "settings", "dashboard_users" CASCADE`
    )
  );
}

async function insertCanaryOrganization(params: {
  id: string;
  name: string;
  createdAt: Date;
  emails: string[];
  withClassroom?: boolean;
  machine?: { id: string; hostname: string; lastSeen: Date; tokenHash: string };
}): Promise<{ classroomId?: string }> {
  const creatorId = `user_${params.id}_0`;
  await db.insert(schema.cpOrganizations).values({
    id: params.id,
    name: params.name,
    createdBy: creatorId,
    createdAt: params.createdAt,
  });

  if (params.emails.length > 0) {
    await openpathDb.insert(openpathSchema.users).values(
      params.emails.map((email, index) => ({
        id: `user_${params.id}_${index}`,
        email,
        name: `User ${index} ${params.id}`,
        passwordHash: 'hash',
      }))
    );
    await db.insert(schema.cpMemberships).values(
      params.emails.map((_, index) => ({
        id: `mem_${params.id}_${index}`,
        userId: `user_${params.id}_${index}`,
        organizationId: params.id,
        role: index === 0 ? 'admin' : 'teacher',
        invitedBy: creatorId,
      }))
    );
    await openpathDb.insert(openpathSchema.roles).values(
      params.emails.map((_, index) => ({
        id: `role_${params.id}_${index}`,
        userId: `user_${params.id}_${index}`,
        role: index === 0 ? 'admin' : 'teacher',
        groupIds: [],
        createdBy: creatorId,
      }))
    );
  }

  if (params.withClassroom || params.machine) {
    const groupId = `group_${params.id}`;
    const classroomId = `class_${params.id}`;
    await openpathDb.insert(openpathSchema.whitelistGroups).values({
      id: groupId,
      name: groupId,
      displayName: `Group ${params.id}`,
    });
    await db.insert(schema.cpOrganizationGroups).values({
      id: `link_group_${params.id}`,
      organizationId: params.id,
      groupId,
      publicName: groupId,
      visibility: 'private',
    });
    await openpathDb.insert(openpathSchema.classrooms).values({
      id: classroomId,
      name: classroomId,
      displayName: `Class ${params.id}`,
      defaultGroupId: groupId,
      activeGroupId: null,
      activeUnrestricted: false,
    });
    await db.insert(schema.cpOrganizationClassrooms).values({
      id: `link_class_${params.id}`,
      organizationId: params.id,
      classroomId,
    });
    if (params.machine) {
      await openpathDb.insert(openpathSchema.machines).values({
        id: params.machine.id,
        hostname: params.machine.hostname,
        classroomId,
        lastSeen: params.machine.lastSeen,
        downloadTokenHash: params.machine.tokenHash,
      });
    }
    return { classroomId };
  }
  return {};
}

after(async () => {
  await resetDb().catch(() => undefined);
  await closeConnection();
});

void describe('privacy canary organization cleanup integration', { concurrency: 1 }, () => {
  test('deletes only fully eligible canary organizations and keeps every other condition intact', async () => {
    await cleanDb();

    const eligible = await insertCanaryOrganization({
      id: 'org_canary_ok',
      name: '[client-canary] Eligible',
      createdAt: OLD_ENOUGH,
      emails: ['ok.one@test.local', 'ok.two@test.local'],
      withClassroom: true,
      machine: {
        id: 'machine_canary_ok',
        hostname: 'canary-ok-host.test',
        lastSeen: QUIET_MACHINE,
        tokenHash: 'removed-token-hash-ok',
      },
    });
    await openpathDb.insert(openpathSchema.healthReports).values({
      hostname: 'CANARY-OK-HOST.TEST',
      status: 'ok',
      reportedAt: new Date('2027-01-31T00:00:00Z'),
    });

    const kept = [
      {
        id: 'org_canary_prefix',
        name: 'Not a client canary',
        createdAt: OLD_ENOUGH,
        emails: ['prefix@test.local'],
      },
      {
        id: 'org_canary_normal_email',
        name: '[client-canary] Normal Email',
        createdAt: OLD_ENOUGH,
        emails: ['normal@example.com'],
      },
      {
        id: 'org_canary_subdomain_email',
        name: '[client-canary] Subdomain Email',
        createdAt: OLD_ENOUGH,
        emails: ['sub@sub.test.local'],
      },
      {
        id: 'org_canary_no_accounts',
        name: '[client-canary] No Accounts',
        createdAt: OLD_ENOUGH,
        emails: [],
      },
      {
        id: 'org_canary_before_cutoff',
        name: '[client-canary] Instituto',
        createdAt: new Date('2027-01-01T23:59:59.000Z'),
        emails: ['before@test.local'],
      },
      {
        id: 'org_canary_exact_cutoff',
        name: '[client-canary] Exact Cutoff',
        createdAt: CANARY_CLEANUP_SINCE,
        emails: ['exact@test.local'],
      },
      {
        id: 'org_canary_recent',
        name: '[client-canary] Recent',
        createdAt: RECENT,
        emails: ['recent@test.local'],
      },
      {
        id: 'org_canary_exact_age',
        name: '[client-canary] Exact Age',
        createdAt: new Date(NOW.getTime() - 7 * 24 * 60 * 60 * 1000),
        emails: ['age@test.local'],
      },
      {
        id: 'org_canary_real_center',
        name: '[client-canary] Instituto',
        createdAt: OLD_ENOUGH,
        emails: ['direccion@colegio.example'],
      },
    ];
    for (const org of kept) {
      await insertCanaryOrganization(org);
    }

    await insertCanaryOrganization({
      id: 'org_canary_recent_machine',
      name: '[client-canary] Recent Machine',
      createdAt: OLD_ENOUGH,
      emails: ['machine@test.local'],
      withClassroom: true,
      machine: {
        id: 'machine_canary_recent',
        hostname: 'canary-recent-host.test',
        lastSeen: RECENT_MACHINE,
        tokenHash: 'removed-token-hash-recent',
      },
    });

    const result = await runPrivacyRetention(NOW);
    assert.strictEqual(result.skipped, false);
    assert.deepStrictEqual(result.failedTables, []);
    assert.strictEqual(result.canaryOrganizationsDeleted, 1);
    assert.strictEqual(result.canaryOrganizationsFailed, 0);

    const remainingIds = (
      await db
        .select({ id: schema.cpOrganizations.id })
        .from(schema.cpOrganizations)
        .orderBy(schema.cpOrganizations.id)
    ).map((row) => row.id);
    assert.deepStrictEqual(
      remainingIds,
      [
        'org_canary_before_cutoff',
        'org_canary_exact_age',
        'org_canary_exact_cutoff',
        'org_canary_no_accounts',
        'org_canary_normal_email',
        'org_canary_prefix',
        'org_canary_real_center',
        'org_canary_recent',
        'org_canary_recent_machine',
        'org_canary_subdomain_email',
      ].sort()
    );

    const deletedUsers = await openpathDb
      .select()
      .from(openpathSchema.users)
      .where(sql`${openpathSchema.users.id} LIKE 'user_org_canary_ok_%'`);
    assert.strictEqual(deletedUsers.length, 0);
    const deletedClassroom = await openpathDb
      .select()
      .from(openpathSchema.classrooms)
      .where(eq(openpathSchema.classrooms.id, eligible.classroomId ?? ''));
    assert.strictEqual(deletedClassroom.length, 0);
    const healthReports = await openpathDb
      .select()
      .from(openpathSchema.healthReports)
      .where(eq(openpathSchema.healthReports.hostname, 'CANARY-OK-HOST.TEST'));
    assert.strictEqual(healthReports.length, 0);

    const removedTokens = await db.execute<{ token_hash: string }>(
      sql`SELECT token_hash FROM removed_machine_tokens`
    );
    assert.deepStrictEqual(
      removedTokens.rows.map((row) => row.token_hash),
      ['removed-token-hash-ok']
    );

    const notes = await db
      .select()
      .from(schema.cpMutationOperations)
      .where(eq(schema.cpMutationOperations.operationType, ORGANIZATION_DELETE_OPERATION_TYPE));
    assert.strictEqual(notes.length, 1);
    assert.strictEqual(notes[0]?.idempotencyKey, 'org_canary_ok');
    assert.strictEqual(notes[0]?.organizationId, null);

    const recentMachine = await openpathDb
      .select()
      .from(openpathSchema.machines)
      .where(eq(openpathSchema.machines.id, 'machine_canary_recent'));
    assert.strictEqual(recentMachine.length, 1);
    const recentOrg = await db
      .select()
      .from(schema.cpOrganizations)
      .where(eq(schema.cpOrganizations.id, 'org_canary_recent_machine'));
    assert.strictEqual(recentOrg.length, 1);
  });

  test('deletes at most 50 canary organizations per run', async () => {
    await cleanDb();
    for (let index = 0; index < 52; index += 1) {
      const suffix = String(index).padStart(2, '0');
      await insertCanaryOrganization({
        id: `org_canary_bulk_${suffix}`,
        name: `[client-canary] Bulk ${suffix}`,
        createdAt: OLD_ENOUGH,
        emails: [`bulk${suffix}@test.local`],
      });
    }

    const first = await runPrivacyRetention(NOW);
    assert.strictEqual(first.skipped, false);
    assert.deepStrictEqual(first.failedTables, []);
    assert.strictEqual(first.canaryOrganizationsDeleted, 50);
    const afterFirst = await db
      .select({ id: schema.cpOrganizations.id })
      .from(schema.cpOrganizations);
    assert.strictEqual(afterFirst.length, 2);

    const second = await runPrivacyRetention(NOW);
    assert.strictEqual(second.canaryOrganizationsDeleted, 2);
    const afterSecond = await db
      .select({ id: schema.cpOrganizations.id })
      .from(schema.cpOrganizations);
    assert.strictEqual(afterSecond.length, 0);
  });

  test('skips blocked canary candidates without hiding later eligible ones and reports the skipped count', async () => {
    await cleanDb();
    for (let index = 0; index < 50; index += 1) {
      const suffix = String(index).padStart(2, '0');
      await insertCanaryOrganization({
        id: `org_canary_blocked_${suffix}`,
        name: `[client-canary] Blocked ${suffix}`,
        createdAt: OLD_ENOUGH,
        emails: [`blocked${suffix}@test.local`],
      });
      await db.insert(schema.cpOrganizationEntitlements).values({
        organizationId: `org_canary_blocked_${suffix}`,
        source: 'manual',
        status: 'active',
        productKind: 'annual',
        classroomLimit: 1,
        stripeCustomerId: `cus_blocked_${suffix}`,
      });
    }
    await insertCanaryOrganization({
      id: 'org_canary_zz_clean',
      name: '[client-canary] Clean Later',
      createdAt: OLD_ENOUGH,
      emails: ['clean.later@test.local'],
    });

    const result = await runPrivacyRetention(NOW);
    assert.strictEqual(result.skipped, false);
    assert.deepStrictEqual(result.failedTables, []);
    assert.strictEqual(result.canaryOrganizationsDeleted, 1);
    assert.strictEqual(result.canaryOrganizationsFailed, 0);
    assert.strictEqual(result.canaryOrganizationsSkipped, 50);

    const clean = await db
      .select()
      .from(schema.cpOrganizations)
      .where(eq(schema.cpOrganizations.id, 'org_canary_zz_clean'));
    assert.strictEqual(clean.length, 0);
    const blocked = await db
      .select()
      .from(schema.cpOrganizations)
      .where(sql`${schema.cpOrganizations.id} LIKE 'org_canary_blocked_%'`);
    assert.strictEqual(blocked.length, 50);
  });

  test('logs a failing canary organization and continues with the next one', async () => {
    await cleanDb();
    await insertCanaryOrganization({
      id: 'org_canary_fail',
      name: '[client-canary] Fails',
      createdAt: OLD_ENOUGH,
      emails: ['fails@test.local'],
    });
    await insertCanaryOrganization({
      id: 'org_canary_ok_next',
      name: '[client-canary] Next',
      createdAt: OLD_ENOUGH,
      emails: ['next@test.local'],
    });

    const client = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await client.connect();
    const warnMock = mock.method(logger, 'warn', () => undefined);
    try {
      await client.query(`
        CREATE OR REPLACE FUNCTION privacy_test_fail_canary_org() RETURNS trigger AS $$
        BEGIN
          IF OLD.id = 'org_canary_fail' THEN
            RAISE EXCEPTION 'forced canary organization failure';
          END IF;
          RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await client.query(`
        DROP TRIGGER IF EXISTS privacy_test_fail_canary_org_trigger ON cp_organizations;
        CREATE TRIGGER privacy_test_fail_canary_org_trigger
          BEFORE DELETE ON cp_organizations
          FOR EACH ROW EXECUTE FUNCTION privacy_test_fail_canary_org();
      `);

      const result = await runPrivacyRetention(NOW);
      assert.strictEqual(result.canaryOrganizationsDeleted, 1);
      assert.strictEqual(result.canaryOrganizationsFailed, 1);
      assert.ok(
        warnMock.mock.calls.some(
          (call) =>
            String(call.arguments[0]).includes('Privacy retention canary organization failed') &&
            (call.arguments[1] as { organizationId?: string } | undefined)?.organizationId ===
              'org_canary_fail'
        )
      );
    } finally {
      warnMock.mock.restore();
      await client.query(
        'DROP TRIGGER IF EXISTS privacy_test_fail_canary_org_trigger ON cp_organizations'
      );
      await client.query('DROP FUNCTION IF EXISTS privacy_test_fail_canary_org()');
      await client.end();
    }

    const remaining = await db
      .select({ id: schema.cpOrganizations.id })
      .from(schema.cpOrganizations);
    assert.deepStrictEqual(
      remaining.map((row) => row.id),
      ['org_canary_fail']
    );
  });

  test('deletes orphan health reports older than 30 days unless a machine still owns the name', async () => {
    await cleanDb();
    await openpathDb.insert(openpathSchema.machines).values({
      id: 'machine_owner',
      hostname: 'known-host.test',
      reportedHostname: 'Reported-Known.test',
      classroomId: null,
    });
    const old = new Date(NOW.getTime() - 31 * 24 * 60 * 60 * 1000);
    const exact = new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000);
    const recent = new Date(NOW.getTime() - 10 * 24 * 60 * 60 * 1000);
    await openpathDb.insert(openpathSchema.healthReports).values([
      { hostname: 'orphan-host.test', status: 'ok', reportedAt: old },
      { hostname: 'KNOWN-HOST.TEST', status: 'ok', reportedAt: old },
      { hostname: 'reported-known.test', status: 'ok', reportedAt: old },
      { hostname: 'recent-orphan.test', status: 'ok', reportedAt: recent },
      { hostname: 'exact-orphan.test', status: 'ok', reportedAt: exact },
    ]);

    const result = await runPrivacyRetention(NOW);
    assert.strictEqual(result.skipped, false);
    assert.deepStrictEqual(result.failedTables, []);
    assert.strictEqual(result.orphanHealthReportsDeleted, 1);
    assert.strictEqual(result.counts.healthReports, 0);

    const rows = await openpathDb
      .select({ hostname: openpathSchema.healthReports.hostname })
      .from(openpathSchema.healthReports)
      .orderBy(openpathSchema.healthReports.hostname);
    assert.deepStrictEqual(
      rows.map((row) => row.hostname).sort(),
      ['KNOWN-HOST.TEST', 'exact-orphan.test', 'recent-orphan.test', 'reported-known.test'].sort()
    );
  });
});
