import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { and, eq, sql } from 'drizzle-orm';
import pg from 'pg';

import { closeConnection, db, schema } from '../../src/db/index.js';
import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import { resolveDatabaseUrl } from '../../src/lib/database-url.js';
import { getOrCreateMutationOperation } from '../../src/lib/cross-system-mutations.js';
import { readReason } from '../../src/openpath/request-log.js';
import { acceptOrganizationInvitation } from '../../src/services/invitation-accept.service.js';
import { exportOrganization } from '../../src/services/privacy/organization-export.service.js';
import { deleteUserAccount } from '../../src/services/privacy/account-deletion.service.js';
import {
  deleteCanaryOrganizations,
  deleteOrganization,
  previewOrganizationDeletion,
} from '../../src/services/privacy/organization-deletion.service.js';
import { ORGANIZATION_DELETION_COLUMN_POLICY } from '../../src/services/privacy/organization-deletion-column-policy.js';
import { runCreateClassroomWorkflow } from '../../src/services/classrooms/classroom-create-workflow.service.js';
import { runCreateOrganizationGroupFromRulesWorkflow } from '../../src/services/group-create-from-rules-workflow.service.js';
import { resetDb } from '../test-db.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const CANARY_NOW = new Date('2027-02-01T00:00:00.000Z');
const CANARY_OLD = new Date('2027-01-10T00:00:00.000Z');
const CANARY_RECENT = new Date('2027-01-31T12:00:00.000Z');

async function cleanDb(): Promise<void> {
  await resetDb();
  await db.execute(
    sql.raw(
      `TRUNCATE TABLE "health_reports", "removed_machine_tokens", "windows_offline_download_refs", "windows_offline_download_transfer_leases", "classroom_enrollment_pins", "agent_releases", "api_tokens", "tokens", "settings", "dashboard_users" CASCADE`
    )
  );
}

async function insertUser(params: {
  id: string;
  email: string;
  name: string;
  createdAt?: Date;
}): Promise<void> {
  await openpathDb.insert(openpathSchema.users).values({
    id: params.id,
    email: params.email,
    name: params.name,
    passwordHash: 'password-hash',
    isActive: true,
    emailVerified: true,
    ...(params.createdAt ? { createdAt: params.createdAt, updatedAt: params.createdAt } : {}),
  });
}

interface SeededOrg {
  organizationId: string;
  name: string;
  adminId: string;
  adminEmail: string;
  adminName: string;
  teacherId: string;
  teacherEmail: string;
  teacherName: string;
  groupId: string;
  groupName: string;
  classroomId: string;
  classroomName: string;
  ruleId: string;
  ruleValue: string;
}

async function seedBaseOrg(suffix: string): Promise<SeededOrg> {
  const organizationId = `org_${suffix}`;
  const name = `Colegio ${suffix}`;
  const adminId = `admin_${suffix}`;
  const adminEmail = `admin.${suffix}@colegio-${suffix}.test`;
  const adminName = `Admin ${suffix}`;
  const teacherId = `teacher_${suffix}`;
  const teacherEmail = `teacher.${suffix}@colegio-${suffix}.test`;
  const teacherName = `Teacher ${suffix}`;
  const groupId = `group_${suffix}`;
  const groupName = `group-${suffix}`;
  const classroomId = `class_${suffix}`;
  const classroomName = `class-${suffix}`;
  const ruleId = `rule_${suffix}`;
  const ruleValue = `allowed-${suffix}.example`;

  await insertUser({ id: adminId, email: adminEmail, name: adminName });
  await insertUser({ id: teacherId, email: teacherEmail, name: teacherName });
  await db.insert(schema.cpOrganizations).values({
    id: organizationId,
    name,
    createdBy: adminId,
  });
  await db.insert(schema.cpMemberships).values([
    {
      id: `mem_admin_${suffix}`,
      userId: adminId,
      organizationId,
      role: 'admin',
      invitedBy: adminId,
    },
    {
      id: `mem_teacher_${suffix}`,
      userId: teacherId,
      organizationId,
      role: 'teacher',
      invitedBy: adminId,
    },
  ]);
  await openpathDb.insert(openpathSchema.roles).values([
    {
      id: `role_admin_${suffix}`,
      userId: adminId,
      role: 'admin',
      groupIds: [],
      createdBy: adminId,
    },
    {
      id: `role_teacher_${suffix}`,
      userId: teacherId,
      role: 'teacher',
      groupIds: [groupId],
      createdBy: adminId,
    },
  ]);
  await openpathDb.insert(openpathSchema.whitelistGroups).values({
    id: groupId,
    name: groupName,
    displayName: `Group ${suffix}`,
    ownerUserId: teacherId,
  });
  await db.insert(schema.cpOrganizationGroups).values({
    id: `link_group_${suffix}`,
    organizationId,
    groupId,
    publicName: groupName,
    visibility: 'private',
  });
  await openpathDb.insert(openpathSchema.whitelistRules).values({
    id: ruleId,
    groupId,
    type: 'whitelist',
    value: ruleValue,
    comment: `Rule ${suffix}`,
  });
  await openpathDb.insert(openpathSchema.classrooms).values({
    id: classroomId,
    name: classroomName,
    displayName: `Class ${suffix}`,
    defaultGroupId: groupId,
    activeGroupId: null,
    activeUnrestricted: false,
  });
  await db.insert(schema.cpOrganizationClassrooms).values({
    id: `link_class_${suffix}`,
    organizationId,
    classroomId,
  });
  await db.insert(schema.cpOrganizationEntitlements).values({
    organizationId,
    source: 'manual',
    status: 'active',
    productKind: 'annual',
    classroomLimit: 10,
    grantedBy: adminId,
  });

  return {
    organizationId,
    name,
    adminId,
    adminEmail,
    adminName,
    teacherId,
    teacherEmail,
    teacherName,
    groupId,
    groupName,
    classroomId,
    classroomName,
    ruleId,
    ruleValue,
  };
}

async function listPublicTables(): Promise<string[]> {
  const result = await db.execute<{ table_name: string }>(sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `);
  return result.rows.map((row) => row.table_name);
}

async function snapshotAllRows(): Promise<Map<string, string[]>> {
  const tables = await listPublicTables();
  const snapshot = new Map<string, string[]>();
  for (const table of tables) {
    const result = await db.execute<{ row: string }>(
      sql`SELECT row_to_json(t)::text AS row FROM ${sql.identifier(table)} t`
    );
    snapshot.set(table, result.rows.map((row) => row.row).sort());
  }
  return snapshot;
}

function assertSnapshotsEqual(
  before: Map<string, string[]>,
  after: Map<string, string[]>,
  label: string
): void {
  for (const [table, rows] of before) {
    assert.deepStrictEqual(after.get(table), rows, `${label}: table ${table} changed`);
  }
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

function errorCodes(error: unknown): string[] {
  const codes: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    if ('code' in current && typeof (current as { code?: unknown }).code === 'string') {
      codes.push((current as { code: string }).code);
    }
    current = 'cause' in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return codes;
}

async function waitForActivity(
  client: pg.Client,
  predicate: (row: {
    state: string;
    wait_event_type: string | null;
    wait_event: string | null;
    query: string;
  }) => boolean,
  label: string
): Promise<void> {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const result = await client.query<{
      state: string;
      wait_event_type: string | null;
      wait_event: string | null;
      query: string;
    }>(
      `SELECT state, wait_event_type, wait_event, query
       FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid()`
    );
    if (result.rows.filter(predicate).length > 0) return;
    await delay(25);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function waitForAdvisoryWait(client: pg.Client, minimum = 1): Promise<void> {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM pg_stat_activity
       WHERE datname = current_database()
         AND pid <> pg_backend_pid()
         AND wait_event_type = 'Lock'
         AND wait_event = 'advisory'`
    );
    if ((result.rows[0]?.count ?? 0) >= minimum) return;
    await delay(25);
  }
  throw new Error('Timed out waiting for advisory lock wait');
}

async function waitForTransactionWaiters(client: pg.Client, minimum: number): Promise<void> {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM pg_stat_activity
       WHERE datname = current_database()
         AND pid <> pg_backend_pid()
         AND wait_event_type = 'Lock'
         AND wait_event = 'transactionid'`
    );
    if ((result.rows[0]?.count ?? 0) >= minimum) return;
    await delay(25);
  }
  throw new Error('Timed out waiting for transaction lock waiters');
}

after(async () => {
  await resetDb().catch(() => undefined);
  await closeConnection();
});

void describe('privacy organization correction 2 integration', { concurrency: 1 }, () => {
  test('H1 refuses when a deletable member is still referenced outside the organization', async () => {
    const cases: Array<{
      name: string;
      apply: (orgA: SeededOrg, orgB: SeededOrg) => Promise<void>;
    }> = [
      {
        name: 'schedule',
        apply: async (orgA, orgB) => {
          await openpathDb.insert(openpathSchema.schedules).values({
            classroomId: orgB.classroomId,
            teacherId: orgA.adminId,
            groupId: orgB.groupId,
            dayOfWeek: 1,
            startTime: '09:00:00',
            endTime: '10:00:00',
            recurrence: 'weekly',
          });
        },
      },
      {
        name: 'owner_user_id',
        apply: async (orgA, orgB) => {
          await openpathDb
            .update(openpathSchema.whitelistGroups)
            .set({ ownerUserId: orgA.adminId })
            .where(eq(openpathSchema.whitelistGroups.id, orgB.groupId));
        },
      },
      {
        name: 'exclusive_teacher_id',
        apply: async (orgA, orgB) => {
          await openpathDb
            .update(openpathSchema.classrooms)
            .set({ exclusiveAccess: true, exclusiveTeacherId: orgA.adminId })
            .where(eq(openpathSchema.classrooms.id, orgB.classroomId));
        },
      },
      {
        name: 'audit_target',
        apply: async (orgA, orgB) => {
          await db.insert(schema.cpAuditEvents).values({
            id: 'audit_b_member',
            organizationId: orgB.organizationId,
            actorUserId: orgB.adminId,
            action: 'user.role-assigned',
            targetType: 'user',
            targetId: orgA.adminId,
            metadata: { role: 'teacher' },
          });
        },
      },
      {
        name: 'audit_email',
        apply: async (orgA, orgB) => {
          await db.insert(schema.cpAuditEvents).values({
            id: 'audit_b_member_email',
            organizationId: orgB.organizationId,
            actorUserId: orgB.adminId,
            action: 'invitation.created',
            targetType: 'invitation',
            targetId: 'inv_other',
            metadata: { email: orgA.adminEmail, name: orgA.adminName, role: 'teacher' },
          });
        },
      },
      {
        name: 'invitation_active',
        apply: async (orgA, orgB) => {
          await db.insert(schema.cpInvitations).values({
            id: 'inv_b_member_active',
            organizationId: orgB.organizationId,
            email: orgA.adminEmail,
            name: orgA.adminName,
            role: 'teacher',
            tokenHash: 'inv-b-active-hash',
            invitedBy: orgB.adminId,
            expiresAt: new Date('2027-06-01T00:00:00Z'),
          });
        },
      },
      {
        name: 'invitation_expired',
        apply: async (orgA, orgB) => {
          await db.insert(schema.cpInvitations).values({
            id: 'inv_b_member_expired',
            organizationId: orgB.organizationId,
            email: orgA.adminEmail,
            name: orgA.adminName,
            role: 'teacher',
            tokenHash: 'inv-b-expired-hash',
            invitedBy: orgB.adminId,
            expiresAt: new Date('2026-01-01T00:00:00Z'),
          });
        },
      },
      {
        name: 'request_requester',
        apply: async (orgA, orgB) => {
          await openpathDb.insert(openpathSchema.requests).values({
            id: 'req_b_requester',
            domain: 'b-requester.example',
            groupId: orgB.groupId,
            status: 'pending',
            requesterEmail: orgA.adminEmail,
          });
        },
      },
      {
        name: 'approved_app',
        apply: async (orgA, orgB) => {
          await openpathDb.insert(openpathSchema.classroomApprovedApps).values({
            id: 'approved_b_member',
            classroomId: orgB.classroomId,
            publisherName: 'P',
            productName: `Product H1`,
            approvedBy: orgA.adminName,
          });
        },
      },
      {
        name: 'pending_billing_other_name',
        apply: async (orgA) => {
          await db.insert(schema.cpBillingManualRequests).values({
            id: 'manual_b_member_other_name',
            userId: orgA.adminId,
            organizationId: null,
            organizationName: 'Otro Centro Distinto',
            kind: 'annual',
            classrooms: 5,
            status: 'pending',
          });
        },
      },
    ];

    for (const testCase of cases) {
      await cleanDb();
      const orgA = await seedBaseOrg('h1a');
      const orgB = await seedBaseOrg('h1b');
      await testCase.apply(orgA, orgB);
      const before = await snapshotAllRows();
      const preview = await previewOrganizationDeletion(orgA.organizationId);
      assert.ok(
        preview.reasons.includes('organization_member_used_outside' as never),
        `H1 ${testCase.name}: preview reasons ${preview.reasons.join(', ')}`
      );
      await expectReason(
        deleteOrganization({
          organizationId: orgA.organizationId,
          confirmationName: orgA.name,
          actedBy: 'platform_operator',
        }),
        'organization_member_used_outside'
      );
      assertSnapshotsEqual(before, await snapshotAllRows(), `H1 ${testCase.name}`);
    }
  });

  test('H2+H16 billing rows with organization_id null use only deletable members and matching names', async () => {
    await cleanDb();
    const previous = process.env.CP_PLATFORM_ADMIN_EMAILS;
    process.env.CP_PLATFORM_ADMIN_EMAILS = 'platform.billing@test.local';
    try {
      const orgA = await seedBaseOrg('h2a');
      await insertUser({
        id: 'platform_h2',
        email: 'platform.billing@test.local',
        name: 'Platform Billing',
      });
      await db.insert(schema.cpMemberships).values({
        id: 'mem_platform_h2',
        userId: 'platform_h2',
        organizationId: orgA.organizationId,
        role: 'admin',
        invitedBy: orgA.adminId,
      });
      await db.insert(schema.cpBillingManualRequests).values([
        {
          id: 'manual_platform_null',
          userId: 'platform_h2',
          organizationId: null,
          organizationName: orgA.name,
          kind: 'annual',
          classrooms: 5,
          status: 'approved',
        },
        {
          id: 'manual_deletable_other_name',
          userId: orgA.adminId,
          organizationId: null,
          organizationName: 'Centro Ajeno',
          kind: 'annual',
          classrooms: 5,
          status: 'rejected',
        },
        {
          id: 'manual_deletable_same_name',
          userId: orgA.adminId,
          organizationId: null,
          organizationName: `  ${orgA.name.toLowerCase()}  `,
          kind: 'annual',
          classrooms: 5,
          status: 'approved',
        },
        {
          id: 'manual_org',
          userId: orgA.adminId,
          organizationId: orgA.organizationId,
          organizationName: orgA.name,
          kind: 'annual',
          classrooms: 5,
          status: 'approved',
        },
      ]);
      await db.insert(schema.cpBillingCheckoutIntents).values({
        id: 'checkout_platform_null',
        userId: 'platform_h2',
        organizationId: null,
        organizationName: orgA.name,
        kind: 'annual',
        status: 'pending',
        classrooms: 5,
      });

      const exported = await exportOrganization({
        organizationId: orgA.organizationId,
        actedBy: 'platform_operator',
      });
      assert.deepStrictEqual(exported.signupRequests.map((row) => row.id).sort(), [
        'manual_deletable_same_name',
        'manual_org',
      ]);

      const beforePlatform = await snapshotAllRows();
      await deleteOrganization({
        organizationId: orgA.organizationId,
        confirmationName: orgA.name,
        actedBy: 'platform_operator',
      });
      const after = await snapshotAllRows();
      for (const table of ['cp_billing_manual_requests', 'cp_billing_checkout_intents'] as const) {
        const beforePlatformRows = (beforePlatform.get(table) ?? []).filter(
          (row) =>
            row.includes('"platform_h2"') ||
            row.includes('"manual_platform_null"') ||
            row.includes('"checkout_platform_null"')
        );
        for (const row of beforePlatformRows) {
          assert.ok(
            (after.get(table) ?? []).includes(row),
            `H2: platform billing row changed in ${table}: ${row}`
          );
        }
      }
      const platformManual = await db
        .select()
        .from(schema.cpBillingManualRequests)
        .where(eq(schema.cpBillingManualRequests.id, 'manual_platform_null'));
      assert.strictEqual(platformManual.length, 1);
      const platformCheckout = await db
        .select()
        .from(schema.cpBillingCheckoutIntents)
        .where(eq(schema.cpBillingCheckoutIntents.id, 'checkout_platform_null'));
      assert.strictEqual(platformCheckout.length, 1);
    } finally {
      if (previous === undefined) delete process.env.CP_PLATFORM_ADMIN_EMAILS;
      else process.env.CP_PLATFORM_ADMIN_EMAILS = previous;
    }
  });

  test('H3 request machine_hostname does not delete another organization health report', async () => {
    await cleanDb();
    const orgA = await seedBaseOrg('h3a');
    await seedBaseOrg('h3b');
    await openpathDb.insert(openpathSchema.requests).values({
      id: 'req_h3',
      domain: 'h3.example',
      groupId: orgA.groupId,
      status: 'pending',
      machineHostname: 'pc-removed-b.test',
    });
    await openpathDb.insert(openpathSchema.healthReports).values({
      hostname: 'pc-removed-b.test',
      status: 'ok',
      reportedAt: new Date('2027-01-31T00:00:00Z'),
    });

    const receipt = await deleteOrganization({
      organizationId: orgA.organizationId,
      confirmationName: orgA.name,
      actedBy: 'platform_operator',
    });
    assert.strictEqual(receipt.counts.healthReports, 0);
    const reports = await openpathDb
      .select()
      .from(openpathSchema.healthReports)
      .where(eq(openpathSchema.healthReports.hostname, 'pc-removed-b.test'));
    assert.strictEqual(reports.length, 1);
  });

  test('H4 deletes null-organization member operations but keeps kept platform admin operations', async () => {
    await cleanDb();
    const previous = process.env.CP_PLATFORM_ADMIN_EMAILS;
    process.env.CP_PLATFORM_ADMIN_EMAILS = 'platform.ops@test.local';
    try {
      const orgA = await seedBaseOrg('h4a');
      await insertUser({
        id: 'platform_h4',
        email: 'platform.ops@test.local',
        name: 'Platform H4',
      });
      await db.insert(schema.cpMemberships).values({
        id: 'mem_platform_h4',
        userId: 'platform_h4',
        organizationId: orgA.organizationId,
        role: 'admin',
        invitedBy: orgA.adminId,
      });
      await db.insert(schema.cpMutationOperations).values([
        {
          id: 'op_del_onboarding',
          operationType: 'onboarding.create_organization',
          idempotencyKey: orgA.adminId,
          status: 'completed',
          currentStep: 'completed',
          organizationId: null,
          userId: orgA.adminId,
          metadata: {},
          result: {},
        },
        {
          id: 'op_del_user',
          operationType: 'groups.create_group',
          idempotencyKey: 'del-user-op',
          status: 'completed',
          currentStep: 'completed',
          organizationId: null,
          userId: orgA.teacherId,
          metadata: {},
          result: {},
        },
        {
          id: 'op_keep_platform_onboarding',
          operationType: 'onboarding.create_organization',
          idempotencyKey: 'platform_h4',
          status: 'completed',
          currentStep: 'completed',
          organizationId: null,
          userId: 'platform_h4',
          metadata: {},
          result: {},
        },
        {
          id: 'op_keep_platform_other',
          operationType: 'groups.create_group',
          idempotencyKey: 'platform-other-op',
          status: 'completed',
          currentStep: 'completed',
          organizationId: null,
          userId: 'platform_h4',
          metadata: {},
          result: {},
        },
      ]);

      await deleteOrganization({
        organizationId: orgA.organizationId,
        confirmationName: orgA.name,
        actedBy: 'platform_operator',
      });
      const rows = await db
        .select({
          id: schema.cpMutationOperations.id,
          operationType: schema.cpMutationOperations.operationType,
        })
        .from(schema.cpMutationOperations)
        .orderBy(schema.cpMutationOperations.id);
      const ids = rows.map((row) => row.id);
      assert.equal(ids.includes('op_del_onboarding'), false);
      assert.equal(ids.includes('op_del_user'), false);
      assert.equal(ids.includes('op_keep_platform_onboarding'), true);
      assert.equal(ids.includes('op_keep_platform_other'), true);
      assert.equal(rows.filter((row) => row.operationType === 'organizations.delete').length, 1);
    } finally {
      if (previous === undefined) delete process.env.CP_PLATFORM_ADMIN_EMAILS;
      else process.env.CP_PLATFORM_ADMIN_EMAILS = previous;
    }
  });

  test('H5 deletes inherited cp_windows_offline_download_refs rows for the organization only', async () => {
    await cleanDb();
    const orgA = await seedBaseOrg('h5a');
    const orgB = await seedBaseOrg('h5b');
    const client = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await client.connect();
    try {
      await client.query('DROP TABLE IF EXISTS cp_windows_offline_download_refs');
      await client.query(`
        CREATE TABLE cp_windows_offline_download_refs (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
          organization_id varchar(50) NOT NULL,
          classroom_id varchar(50) NOT NULL,
          classroom_name text NOT NULL,
          reference_hash text NOT NULL UNIQUE,
          artifact_sha256 text NOT NULL,
          artifact_size bigint NOT NULL,
          max_attempts integer DEFAULT 3 NOT NULL,
          used_attempts integer DEFAULT 0 NOT NULL,
          expires_at timestamp with time zone NOT NULL,
          consumed_at timestamp with time zone,
          created_by varchar(50) NOT NULL,
          created_at timestamp with time zone DEFAULT now() NOT NULL
        )
      `);
      await client.query(
        `INSERT INTO cp_windows_offline_download_refs
          (organization_id, classroom_id, classroom_name, reference_hash, artifact_sha256,
           artifact_size, expires_at, created_by)
         VALUES ($1, $2, $3, 'legacy-hash-a', 'sha-a', 100, $4, $5),
                ($6, $7, $8, 'legacy-hash-b', 'sha-b', 100, $4, $9)`,
        [
          orgA.organizationId,
          orgA.classroomId,
          'Class h5a',
          new Date('2027-06-01T00:00:00Z'),
          orgA.teacherId,
          orgB.organizationId,
          orgB.classroomId,
          'Class h5b',
          orgB.teacherId,
        ]
      );
      for (const key of [
        'cp_windows_offline_download_refs.organization_id',
        'cp_windows_offline_download_refs.classroom_id',
        'cp_windows_offline_download_refs.classroom_name',
      ]) {
        assert.ok(ORGANIZATION_DELETION_COLUMN_POLICY[key], `missing policy ${key}`);
      }

      await deleteOrganization({
        organizationId: orgA.organizationId,
        confirmationName: orgA.name,
        actedBy: 'platform_operator',
      });
      const rows = await client.query<{ reference_hash: string }>(
        'SELECT reference_hash FROM cp_windows_offline_download_refs ORDER BY reference_hash'
      );
      assert.deepStrictEqual(
        rows.rows.map((row) => row.reference_hash),
        ['legacy-hash-b']
      );
    } finally {
      await client
        .query('DROP TABLE IF EXISTS cp_windows_offline_download_refs')
        .catch(() => undefined);
      await client.end();
    }
  });

  test('H8 locks entitlements and checkout intents before blockers race updates', async () => {
    await cleanDb();
    const orgA = await seedBaseOrg('h8a');
    await db.insert(schema.cpBillingCheckoutIntents).values({
      id: 'checkout_h8',
      userId: orgA.adminId,
      organizationId: orgA.organizationId,
      organizationName: orgA.name,
      kind: 'annual',
      status: 'pending',
      classrooms: 1,
    });
    await db.execute(sql`
      INSERT INTO classroom_enrollment_pins
        (classroom_id, pin_hmac, pin_ciphertext, created_by, expires_at)
      VALUES (${orgA.classroomId}, 'pin-hmac-h8', 'pin-cipher-h8', ${orgA.teacherId}, ${new Date('2027-06-01T00:00:00Z')})
    `);
    const blocker = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    const client1 = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    const client2 = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await Promise.all([blocker.connect(), client1.connect(), client2.connect()]);
    const lockKey = 481801;
    try {
      await blocker.query(`
        CREATE OR REPLACE FUNCTION h8_pause_pin_delete() RETURNS trigger AS $$
        BEGIN
          PERFORM pg_advisory_xact_lock(${lockKey}::bigint);
          RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await blocker.query(`
        DROP TRIGGER IF EXISTS h8_pause_pin_delete_trigger ON classroom_enrollment_pins;
        CREATE TRIGGER h8_pause_pin_delete_trigger
          BEFORE DELETE ON classroom_enrollment_pins
          FOR EACH ROW EXECUTE FUNCTION h8_pause_pin_delete();
      `);
      await blocker.query('SELECT pg_advisory_lock($1)', [lockKey]);

      const deletion = deleteOrganization({
        organizationId: orgA.organizationId,
        confirmationName: orgA.name,
        actedBy: 'platform_operator',
      });
      await waitForAdvisoryWait(blocker);

      let settled1 = false;
      let settled2 = false;
      const update1 = client1
        .query(
          `UPDATE cp_organization_entitlements
           SET stripe_customer_id = 'cus_race_h8'
           WHERE organization_id = $1`,
          [orgA.organizationId]
        )
        .then((result) => {
          settled1 = true;
          return result;
        });
      const update2 = client2
        .query(
          `UPDATE cp_billing_checkout_intents
           SET stripe_checkout_session_id = 'cs_race_h8'
           WHERE id = 'checkout_h8'`
        )
        .then((result) => {
          settled2 = true;
          return result;
        });
      await delay(250);
      const updatesBlocked = !settled1 && !settled2;

      await blocker.query('SELECT pg_advisory_unlock($1)', [lockKey]);
      await deletion;
      const [result1, result2] = await Promise.all([update1, update2]);
      assert.strictEqual(updatesBlocked, true, 'H8: concurrent Stripe updates must wait for locks');
      assert.strictEqual(result1.rowCount, 0);
      assert.strictEqual(result2.rowCount, 0);
    } finally {
      await blocker.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
      await blocker
        .query('DROP TRIGGER IF EXISTS h8_pause_pin_delete_trigger ON classroom_enrollment_pins')
        .catch(() => undefined);
      await blocker.query('DROP FUNCTION IF EXISTS h8_pause_pin_delete()').catch(() => undefined);
      await Promise.all([
        blocker.end().catch(() => undefined),
        client1.end().catch(() => undefined),
        client2.end().catch(() => undefined),
      ]);
    }
  });

  test('H9 classroom and group creation compensate orphan OpenPath rows on 23503', async () => {
    await cleanDb();
    const orgA = await seedBaseOrg('h9a');
    const previousPlatform = process.env.CP_PLATFORM_ADMIN_EMAILS;
    const blocker = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await blocker.connect();
    try {
      await blocker.query(`
        CREATE OR REPLACE FUNCTION h9_pause_class_link() RETURNS trigger AS $$
        BEGIN
          PERFORM pg_advisory_xact_lock(491901::bigint);
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await blocker.query(`
        DROP TRIGGER IF EXISTS h9_pause_class_link_trigger ON cp_organization_classrooms;
        CREATE TRIGGER h9_pause_class_link_trigger
          BEFORE INSERT ON cp_organization_classrooms
          FOR EACH ROW EXECUTE FUNCTION h9_pause_class_link();
      `);
      await blocker.query('SELECT pg_advisory_lock(491901)');
      const classroomOp = await getOrCreateMutationOperation({
        operationType: 'classrooms.create_classroom',
        idempotencyKey: `${orgA.organizationId}:race-class-h9`,
        organizationId: orgA.organizationId,
        userId: orgA.adminId,
        metadata: { publicName: 'race-class-h9' },
      });
      const classroomWorkflow = runCreateClassroomWorkflow({
        captivePortalDomains: [],
        defaultGroupId: null,
        displayName: 'Race Class H9',
        operation: classroomOp,
        organizationId: orgA.organizationId,
        scopedName: 'race-class-h9',
        storedResult: null,
      });
      await waitForAdvisoryWait(blocker);
      await deleteOrganization({
        organizationId: orgA.organizationId,
        confirmationName: orgA.name,
        actedBy: 'platform_operator',
      });
      await blocker.query('SELECT pg_advisory_unlock(491901)');
      await assert.rejects(classroomWorkflow);
      const orphanClassrooms = await openpathDb
        .select()
        .from(openpathSchema.classrooms)
        .where(eq(openpathSchema.classrooms.name, 'race-class-h9'));
      assert.strictEqual(orphanClassrooms.length, 0);

      await blocker.query(
        'DROP TRIGGER IF EXISTS h9_pause_class_link_trigger ON cp_organization_classrooms'
      );
      await blocker.query(`
        CREATE OR REPLACE FUNCTION h9_pause_group_link() RETURNS trigger AS $$
        BEGIN
          PERFORM pg_advisory_xact_lock(491902::bigint);
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await blocker.query(`
        DROP TRIGGER IF EXISTS h9_pause_group_link_trigger ON cp_organization_groups;
        CREATE TRIGGER h9_pause_group_link_trigger
          BEFORE INSERT ON cp_organization_groups
          FOR EACH ROW EXECUTE FUNCTION h9_pause_group_link();
      `);
      const orgG = await seedBaseOrg('h9b');
      process.env.CP_PLATFORM_ADMIN_EMAILS = orgG.adminEmail;
      const groupOp = await getOrCreateMutationOperation({
        operationType: 'groups.create_group',
        idempotencyKey: `${orgG.organizationId}:race-group-h9`,
        organizationId: orgG.organizationId,
        userId: orgG.adminId,
        metadata: { publicName: 'race-group-h9' },
      });
      await blocker.query('SELECT pg_advisory_lock(491902)');
      const groupWorkflow = runCreateOrganizationGroupFromRulesWorkflow({
        actorRole: 'admin',
        actorUserId: orgG.adminId,
        displayName: 'Race Group H9',
        enabled: 1,
        name: 'race-group-h9',
        operation: groupOp,
        organizationId: orgG.organizationId,
        publicName: 'race-group-h9',
        rules: [{ type: 'whitelist', value: 'race-group-h9.example', comment: null }],
        storedResult: null,
        visibility: 'private',
      });
      await waitForAdvisoryWait(blocker);
      await deleteOrganization({
        organizationId: orgG.organizationId,
        confirmationName: orgG.name,
        actedBy: 'platform_operator',
      });
      await blocker.query('SELECT pg_advisory_unlock(491902)');
      await assert.rejects(groupWorkflow);
      const orphanGroups = await openpathDb
        .select()
        .from(openpathSchema.whitelistGroups)
        .where(eq(openpathSchema.whitelistGroups.name, 'race-group-h9'));
      assert.strictEqual(orphanGroups.length, 0);
      const orphanRules = await openpathDb
        .select()
        .from(openpathSchema.whitelistRules)
        .where(eq(openpathSchema.whitelistRules.value, 'race-group-h9.example'));
      assert.strictEqual(orphanRules.length, 0);
    } finally {
      await blocker.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
      await blocker
        .query('DROP TRIGGER IF EXISTS h9_pause_class_link_trigger ON cp_organization_classrooms')
        .catch(() => undefined);
      await blocker
        .query('DROP TRIGGER IF EXISTS h9_pause_group_link_trigger ON cp_organization_groups')
        .catch(() => undefined);
      await blocker.query('DROP FUNCTION IF EXISTS h9_pause_class_link()').catch(() => undefined);
      await blocker.query('DROP FUNCTION IF EXISTS h9_pause_group_link()').catch(() => undefined);
      await blocker.end().catch(() => undefined);
      if (previousPlatform === undefined) delete process.env.CP_PLATFORM_ADMIN_EMAILS;
      else process.env.CP_PLATFORM_ADMIN_EMAILS = previousPlatform;
    }
  });

  test('H10 locks rules and never updates foreign push subscriptions', async () => {
    await cleanDb();
    const orgA = await seedBaseOrg('h10a');
    const orgB = await seedBaseOrg('h10b');
    await db.execute(sql`
      INSERT INTO classroom_enrollment_pins
        (classroom_id, pin_hmac, pin_ciphertext, created_by, expires_at)
      VALUES (${orgA.classroomId}, 'pin-hmac-h10', 'pin-cipher-h10', ${orgA.teacherId}, ${new Date('2027-06-01T00:00:00Z')})
    `);
    const blocker = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    const updater = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await Promise.all([blocker.connect(), updater.connect()]);
    try {
      await blocker.query(`
        CREATE OR REPLACE FUNCTION h10_pause_pin_delete() RETURNS trigger AS $$
        BEGIN
          PERFORM pg_advisory_xact_lock(410101::bigint);
          RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await blocker.query(`
        DROP TRIGGER IF EXISTS h10_pause_pin_delete_trigger ON classroom_enrollment_pins;
        CREATE TRIGGER h10_pause_pin_delete_trigger
          BEFORE DELETE ON classroom_enrollment_pins
          FOR EACH ROW EXECUTE FUNCTION h10_pause_pin_delete();
      `);
      await blocker.query('SELECT pg_advisory_lock(410101)');

      const deletion = deleteOrganization({
        organizationId: orgA.organizationId,
        confirmationName: orgA.name,
        actedBy: 'platform_operator',
      });
      await waitForAdvisoryWait(blocker);
      let updateSettled = false;
      const ruleUpdate = updater
        .query(`UPDATE whitelist_rules SET bound_classroom_id = $1 WHERE id = $2`, [
          orgB.classroomId,
          orgA.ruleId,
        ])
        .then((result) => {
          updateSettled = true;
          return result;
        });
      await delay(250);
      const ruleUpdateBlocked = !updateSettled;
      await blocker.query('SELECT pg_advisory_unlock(410101)');
      await deletion;
      const ruleResult = await ruleUpdate;
      assert.strictEqual(ruleUpdateBlocked, true, 'H10: rule update must wait for rule lock');
      assert.strictEqual(ruleResult.rowCount, 0);
    } finally {
      await blocker.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
      await blocker
        .query('DROP TRIGGER IF EXISTS h10_pause_pin_delete_trigger ON classroom_enrollment_pins')
        .catch(() => undefined);
      await blocker.query('DROP FUNCTION IF EXISTS h10_pause_pin_delete()').catch(() => undefined);
      await Promise.all([
        blocker.end().catch(() => undefined),
        updater.end().catch(() => undefined),
      ]);
    }

    await cleanDb();
    const orgA2 = await seedBaseOrg('h10c');
    const orgB2 = await seedBaseOrg('h10d');
    await openpathDb.insert(openpathSchema.requests).values({
      id: 'req_h10_push',
      domain: 'h10-push.example',
      groupId: orgA2.groupId,
      status: 'pending',
    });
    const blocker2 = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await blocker2.connect();
    try {
      await blocker2.query(`
        CREATE OR REPLACE FUNCTION h10_pause_request_delete() RETURNS trigger AS $$
        BEGIN
          PERFORM pg_advisory_xact_lock(410102::bigint);
          RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await blocker2.query(`
        DROP TRIGGER IF EXISTS h10_pause_request_delete_trigger ON requests;
        CREATE TRIGGER h10_pause_request_delete_trigger
          BEFORE DELETE ON requests
          FOR EACH ROW EXECUTE FUNCTION h10_pause_request_delete();
      `);
      await blocker2.query('SELECT pg_advisory_lock(410102)');
      const deletion = deleteOrganization({
        organizationId: orgA2.organizationId,
        confirmationName: orgA2.name,
        actedBy: 'platform_operator',
      });
      await waitForAdvisoryWait(blocker2);
      await openpathDb.insert(openpathSchema.pushSubscriptions).values({
        id: 'push_foreign_h10',
        userId: orgB2.teacherId,
        groupIds: [orgA2.groupId],
        endpoint: 'https://foreign-h10.test/endpoint',
        p256dh: 'p256dh-h10',
        auth: 'auth-h10',
      });
      await blocker2.query('SELECT pg_advisory_unlock(410102)');
      await expectReason(deletion, 'organization_group_used_by_foreign_push');
      const foreignPush = await openpathDb
        .select({ groupIds: openpathSchema.pushSubscriptions.groupIds })
        .from(openpathSchema.pushSubscriptions)
        .where(eq(openpathSchema.pushSubscriptions.id, 'push_foreign_h10'));
      assert.deepStrictEqual(foreignPush[0]?.groupIds, [orgA2.groupId]);
      const orgStillThere = await db
        .select()
        .from(schema.cpOrganizations)
        .where(eq(schema.cpOrganizations.id, orgA2.organizationId));
      assert.strictEqual(orgStillThere.length, 1);
    } finally {
      await blocker2.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
      await blocker2
        .query('DROP TRIGGER IF EXISTS h10_pause_request_delete_trigger ON requests')
        .catch(() => undefined);
      await blocker2
        .query('DROP FUNCTION IF EXISTS h10_pause_request_delete()')
        .catch(() => undefined);
      await blocker2.end().catch(() => undefined);
    }
  });

  test('H11 organization deletion and account deletion do not deadlock', async () => {
    for (const organizationIdProvided of [true, false]) {
      await cleanDb();
      const orgA = await seedBaseOrg('h11a');
      const blocker = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
      await blocker.connect();
      try {
        await blocker.query('BEGIN');
        await blocker.query('SELECT id FROM classrooms WHERE id = $1 FOR UPDATE', [
          orgA.classroomId,
        ]);
        const organizationDeletion = deleteOrganization({
          organizationId: orgA.organizationId,
          confirmationName: orgA.name,
          actedBy: 'platform_operator',
        });
        await waitForTransactionWaiters(blocker, 1);
        const accountDeletion = deleteUserAccount({
          userId: orgA.teacherId,
          ...(organizationIdProvided ? { organizationId: orgA.organizationId } : {}),
          actedBy: orgA.adminId,
        });
        await waitForTransactionWaiters(blocker, 2);
        await blocker.query('ROLLBACK');
        const results = await Promise.allSettled([organizationDeletion, accountDeletion]);
        const codes = results.flatMap((result) =>
          result.status === 'rejected' ? errorCodes(result.reason) : []
        );
        assert.equal(
          codes.includes('40P01'),
          false,
          `H11 (organizationIdProvided=${String(organizationIdProvided)}): deadlock codes ${codes.join(', ')}`
        );
      } finally {
        await blocker.query('ROLLBACK').catch(() => undefined);
        await blocker.end().catch(() => undefined);
      }
    }
  });

  test('H12 invitation acceptance and organization deletion do not deadlock with a waiting user', async () => {
    await cleanDb();
    const orgA = await seedBaseOrg('h12a');
    await insertUser({ id: 'invitee_h12', email: 'invitee.h12@test.local', name: 'Invitee H12' });
    await db.insert(schema.cpUserStatus).values({
      userId: 'invitee_h12',
      status: 'waiting',
      targetOrganizationId: orgA.organizationId,
    });
    await db.insert(schema.cpInvitations).values({
      id: 'inv_h12',
      organizationId: orgA.organizationId,
      email: 'invitee.h12@test.local',
      name: 'Invitee H12',
      role: 'teacher',
      tokenHash: 'inv-h12-hash',
      invitedBy: orgA.adminId,
      expiresAt: new Date('2027-06-01T00:00:00Z'),
    });
    const blocker = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await blocker.connect();
    const lockKey = 412012;
    try {
      await blocker.query(`
        CREATE OR REPLACE FUNCTION h12_pause_status_delete() RETURNS trigger AS $$
        BEGIN
          PERFORM pg_advisory_xact_lock(${lockKey}::bigint);
          RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await blocker.query(`
        DROP TRIGGER IF EXISTS h12_pause_status_delete_trigger ON cp_user_status;
        CREATE TRIGGER h12_pause_status_delete_trigger
          AFTER DELETE ON cp_user_status
          FOR EACH ROW EXECUTE FUNCTION h12_pause_status_delete();
      `);
      await blocker.query('SELECT pg_advisory_lock($1)', [lockKey]);

      const acceptance = acceptOrganizationInvitation({
        invitationId: 'inv_h12',
        organizationId: orgA.organizationId,
        userId: 'invitee_h12',
        invitedBy: orgA.adminId,
        role: 'teacher',
      });
      await waitForAdvisoryWait(blocker);
      const deletion = deleteOrganization({
        organizationId: orgA.organizationId,
        confirmationName: orgA.name,
        actedBy: 'platform_operator',
      });
      await waitForTransactionWaiters(blocker, 1);
      await delay(150);
      await blocker.query('SELECT pg_advisory_unlock($1)', [lockKey]);
      const results = await Promise.allSettled([acceptance, deletion]);
      const codes = results.flatMap((result) =>
        result.status === 'rejected' ? errorCodes(result.reason) : []
      );
      assert.equal(codes.includes('40P01'), false, `H12 deadlock codes: ${codes.join(', ')}`);
      const orgRow = await db
        .select()
        .from(schema.cpOrganizations)
        .where(eq(schema.cpOrganizations.id, orgA.organizationId));
      assert.strictEqual(orgRow.length, 0);
    } finally {
      await blocker.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
      await blocker
        .query('DROP TRIGGER IF EXISTS h12_pause_status_delete_trigger ON cp_user_status')
        .catch(() => undefined);
      await blocker
        .query('DROP FUNCTION IF EXISTS h12_pause_status_delete()')
        .catch(() => undefined);
      await blocker.end().catch(() => undefined);
    }
  });

  test('H13+H14 canary cleanup skips locked machines and treats null last_seen as recent', async () => {
    await cleanDb();
    const seedCanary = async (params: {
      id: string;
      name: string;
      machineId: string;
      hostname: string;
      tokenHash: string;
      lastSeen: Date | null;
      createdAt: Date;
    }) => {
      await db.insert(schema.cpOrganizations).values({
        id: params.id,
        name: params.name,
        createdBy: `user_${params.id}`,
        createdAt: CANARY_OLD,
      });
      await insertUser({
        id: `user_${params.id}`,
        email: `${params.id}@test.local`,
        name: `User ${params.id}`,
      });
      await db.insert(schema.cpMemberships).values({
        id: `mem_${params.id}`,
        userId: `user_${params.id}`,
        organizationId: params.id,
        role: 'admin',
        invitedBy: `user_${params.id}`,
      });
      await openpathDb.insert(openpathSchema.classrooms).values({
        id: `class_${params.id}`,
        name: `class_${params.id}`,
        displayName: `Class ${params.id}`,
        defaultGroupId: null,
        activeGroupId: null,
        activeUnrestricted: false,
      });
      await db.insert(schema.cpOrganizationClassrooms).values({
        id: `link_class_${params.id}`,
        organizationId: params.id,
        classroomId: `class_${params.id}`,
      });
      await openpathDb.insert(openpathSchema.machines).values({
        id: params.machineId,
        hostname: params.hostname,
        classroomId: `class_${params.id}`,
        lastSeen: params.lastSeen,
        createdAt: params.createdAt,
        downloadTokenHash: params.tokenHash,
      });
    };

    await seedCanary({
      id: 'org_canary_null_old',
      name: '[client-canary] Null Old',
      machineId: 'machine_null_old',
      hostname: 'null-old.test',
      tokenHash: 'null-old-token',
      lastSeen: null,
      createdAt: CANARY_OLD,
    });
    await seedCanary({
      id: 'org_canary_null_recent',
      name: '[client-canary] Null Recent',
      machineId: 'machine_null_recent',
      hostname: 'null-recent.test',
      tokenHash: 'null-recent-token',
      lastSeen: null,
      createdAt: CANARY_RECENT,
    });
    await seedCanary({
      id: 'org_canary_locked',
      name: '[client-canary] Locked',
      machineId: 'machine_locked',
      hostname: 'locked-canary.test',
      tokenHash: 'locked-token',
      lastSeen: CANARY_OLD,
      createdAt: CANARY_OLD,
    });

    const blocker = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM machines WHERE id = $1 FOR UPDATE', ['machine_locked']);
      let early: Awaited<ReturnType<typeof deleteCanaryOrganizations>> | null = null;
      const deletion = deleteCanaryOrganizations(CANARY_NOW);
      const raced = await Promise.race([
        deletion.then((result) => ({ result })),
        delay(700).then(() => null),
      ]);
      if (raced) {
        early = raced.result;
        await blocker.query('ROLLBACK');
      } else {
        await blocker.query('ROLLBACK');
        await deletion;
      }
      assert.ok(raced, 'H13: canary cleanup must skip a locked machine without waiting');
      assert.ok(early);
      assert.strictEqual(early.skipped, 1);
      assert.strictEqual(early.failed, 0);
      assert.strictEqual(early.deleted, 1);

      const remainingOrgs = await db
        .select({ id: schema.cpOrganizations.id })
        .from(schema.cpOrganizations)
        .orderBy(schema.cpOrganizations.id);
      assert.deepStrictEqual(
        remainingOrgs.map((row) => row.id),
        ['org_canary_locked', 'org_canary_null_recent']
      );
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      await blocker.end().catch(() => undefined);
    }
  });

  test('H17 export schedules only includes classrooms of the organization', async () => {
    await cleanDb();
    const orgA = await seedBaseOrg('h17a');
    const orgB = await seedBaseOrg('h17b');
    const [scheduleA] = await openpathDb
      .insert(openpathSchema.schedules)
      .values({
        classroomId: orgA.classroomId,
        teacherId: orgA.teacherId,
        groupId: orgA.groupId,
        dayOfWeek: 1,
        startTime: '09:00:00',
        endTime: '10:00:00',
        recurrence: 'weekly',
      })
      .returning({ id: openpathSchema.schedules.id });
    const [scheduleB] = await openpathDb
      .insert(openpathSchema.schedules)
      .values({
        classroomId: orgB.classroomId,
        teacherId: orgB.teacherId,
        groupId: orgA.groupId,
        dayOfWeek: 1,
        startTime: '09:00:00',
        endTime: '10:00:00',
        recurrence: 'weekly',
      })
      .returning({ id: openpathSchema.schedules.id });
    assert.ok(scheduleA && scheduleB);

    const exported = await exportOrganization({
      organizationId: orgA.organizationId,
      actedBy: 'platform_operator',
    });
    assert.deepStrictEqual(
      exported.schedules.map((schedule) => schedule.id),
      [scheduleA.id]
    );
  });

  test('H18 restoring and deleting again merges previous and new note identifiers', async () => {
    await cleanDb();
    const orgA = await seedBaseOrg('h18a');
    const first = await deleteOrganization({
      organizationId: orgA.organizationId,
      confirmationName: orgA.name,
      actedBy: 'platform_operator',
      now: new Date('2027-02-01T00:00:00.000Z'),
    });
    assert.deepStrictEqual(first.userIds, [orgA.adminId, orgA.teacherId].sort());
    assert.deepStrictEqual(first.classroomIds, [orgA.classroomId]);
    assert.deepStrictEqual(first.groupIds, [orgA.groupId]);

    await db.insert(schema.cpOrganizations).values({
      id: orgA.organizationId,
      name: orgA.name,
      createdBy: orgA.adminId,
    });
    await insertUser({ id: orgA.adminId, email: orgA.adminEmail, name: orgA.adminName });
    await insertUser({ id: 'teacher_new_h18', email: 'new.h18@test.local', name: 'New H18' });
    await db.insert(schema.cpMemberships).values([
      {
        id: 'mem_restored_admin',
        userId: orgA.adminId,
        organizationId: orgA.organizationId,
        role: 'admin',
        invitedBy: orgA.adminId,
      },
      {
        id: 'mem_restored_new',
        userId: 'teacher_new_h18',
        organizationId: orgA.organizationId,
        role: 'teacher',
        invitedBy: orgA.adminId,
      },
    ]);
    await openpathDb.insert(openpathSchema.whitelistGroups).values({
      id: 'group_new_h18',
      name: 'group-new-h18',
      displayName: 'Group New H18',
    });
    await db.insert(schema.cpOrganizationGroups).values({
      id: 'link_group_new_h18',
      organizationId: orgA.organizationId,
      groupId: 'group_new_h18',
      publicName: 'group-new-h18',
      visibility: 'private',
    });
    await openpathDb.insert(openpathSchema.classrooms).values({
      id: 'class_new_h18',
      name: 'class-new-h18',
      displayName: 'Class New H18',
      defaultGroupId: 'group_new_h18',
      activeGroupId: null,
      activeUnrestricted: false,
    });
    await db.insert(schema.cpOrganizationClassrooms).values({
      id: 'link_class_new_h18',
      organizationId: orgA.organizationId,
      classroomId: 'class_new_h18',
    });

    const second = await deleteOrganization({
      organizationId: orgA.organizationId,
      confirmationName: orgA.name,
      actedBy: 'platform_operator',
      now: new Date('2027-02-02T00:00:00.000Z'),
    });
    assert.deepStrictEqual(
      second.userIds,
      [orgA.adminId, orgA.teacherId, 'teacher_new_h18'].sort()
    );
    assert.deepStrictEqual(second.classroomIds, [orgA.classroomId, 'class_new_h18'].sort());
    assert.deepStrictEqual(second.groupIds, [orgA.groupId, 'group_new_h18'].sort());
    const notes = await db
      .select()
      .from(schema.cpMutationOperations)
      .where(
        and(
          eq(schema.cpMutationOperations.operationType, 'organizations.delete'),
          eq(schema.cpMutationOperations.idempotencyKey, orgA.organizationId)
        )
      );
    assert.strictEqual(notes.length, 1);
    assert.deepStrictEqual(notes[0]?.metadata.userIds, second.userIds);
    assert.deepStrictEqual(notes[0]?.metadata.classroomIds, second.classroomIds);
    assert.deepStrictEqual(notes[0]?.metadata.groupIds, second.groupIds);
  });
});
