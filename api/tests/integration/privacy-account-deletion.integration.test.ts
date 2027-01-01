import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { and, eq, sql } from 'drizzle-orm';

import { closeConnection, db, schema } from '../../src/db/index.js';
import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import { readReason } from '../../src/openpath/request-log.js';
import { deleteOrganizationUser } from '../../src/services/organization-user-delete.service.js';
import {
  findOrganizationGroupCreatorUserId,
  getOrganizationGroupDeletionStatus,
} from '../../src/services/group-delete-direct.service.js';
import { listOrganizationGroups } from '../../src/services/group-summary-read.service.js';
import { updateOrganizationGroup } from '../../src/services/group-update.service.js';
import { deleteOrganizationGroup } from '../../src/services/group-delete-direct.service.js';
import { acceptOrganizationInvitation } from '../../src/services/invitation-accept.service.js';
import { deleteUserAccount } from '../../src/services/privacy/account-deletion.service.js';
import { resetDb } from '../test-db.js';
import { resolveDatabaseUrl } from '../../src/lib/database-url.js';
import pg from 'pg';

// Test database setup is intentionally explicit: every test runs against the
// real PostgreSQL schema (ClassroomPath + OpenPath tables are in the same DB).
async function cleanDb(): Promise<void> {
  await resetDb();
  await db.execute(
    sql.raw(
      `TRUNCATE TABLE "health_reports", "removed_machine_tokens", "windows_offline_download_refs", "windows_offline_download_transfer_leases", "classroom_enrollment_pins", "agent_releases", "api_tokens", "tokens", "settings", "dashboard_users" CASCADE`
    )
  );
}

async function insertUser(values: {
  id: string;
  email: string;
  name: string;
  createdAt?: Date;
  updatedAt?: Date;
}): Promise<void> {
  await openpathDb.insert(openpathSchema.users).values({
    id: values.id,
    email: values.email,
    name: values.name,
    passwordHash: 'hashed-password-placeholder',
    isActive: true,
    emailVerified: true,
    ...(values.createdAt ? { createdAt: values.createdAt } : {}),
    ...(values.updatedAt ? { updatedAt: values.updatedAt } : {}),
  });
}

async function insertOrgWithAdmin(params: {
  orgId: string;
  orgName: string;
  adminId: string;
  adminEmail: string;
  adminName: string;
}): Promise<void> {
  await insertUser({
    id: params.adminId,
    email: params.adminEmail,
    name: params.adminName,
  });
  await db.insert(schema.cpOrganizations).values({
    id: params.orgId,
    name: params.orgName,
    createdBy: params.adminId,
  });
  await db.insert(schema.cpMemberships).values({
    id: `mem_${params.adminId}`,
    userId: params.adminId,
    organizationId: params.orgId,
    role: 'admin',
    invitedBy: params.adminId,
  });
  await openpathDb.insert(openpathSchema.roles).values({
    id: `role_${params.adminId}`,
    userId: params.adminId,
    role: 'admin',
    groupIds: [],
    createdBy: params.adminId,
  });
}

async function insertGroup(params: {
  id: string;
  name: string;
  displayName: string;
  ownerUserId: string | null;
  orgId?: string;
  publicName?: string;
  visibility?: 'private' | 'instance_public';
}): Promise<void> {
  await openpathDb.insert(openpathSchema.whitelistGroups).values({
    id: params.id,
    name: params.name,
    displayName: params.displayName,
    enabled: 1,
    ownerUserId: params.ownerUserId,
  });
  if (params.orgId) {
    await db.insert(schema.cpOrganizationGroups).values({
      id: `link_${params.id}`,
      organizationId: params.orgId,
      groupId: params.id,
      publicName: params.publicName ?? params.name,
      visibility: params.visibility ?? 'private',
    });
  }
}

async function insertClassroom(params: {
  id: string;
  name: string;
  displayName: string;
  orgId?: string;
  defaultGroupId?: string;
  exclusiveAccess?: boolean;
  exclusiveTeacherId?: string | null;
}): Promise<void> {
  await openpathDb.insert(openpathSchema.classrooms).values({
    id: params.id,
    name: params.name,
    displayName: params.displayName,
    defaultGroupId: params.defaultGroupId ?? null,
    activeGroupId: null,
    activeUnrestricted: false,
    exclusiveAccess: params.exclusiveAccess ?? false,
    exclusiveTeacherId: params.exclusiveTeacherId ?? null,
  });
  if (params.orgId) {
    await db.insert(schema.cpOrganizationClassrooms).values({
      id: `link_${params.id}`,
      organizationId: params.orgId,
      classroomId: params.id,
    });
  }
}

async function insertTeacherMember(params: {
  orgId: string;
  adminId: string;
  userId: string;
  email: string;
  name: string;
}): Promise<void> {
  await insertUser({ id: params.userId, email: params.email, name: params.name });
  await db.insert(schema.cpMemberships).values({
    id: `mem_${params.userId}`,
    userId: params.userId,
    organizationId: params.orgId,
    role: 'teacher',
    invitedBy: params.adminId,
  });
  await openpathDb.insert(openpathSchema.roles).values({
    id: `role_${params.userId}`,
    userId: params.userId,
    role: 'teacher',
    groupIds: [],
    createdBy: params.adminId,
  });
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

async function listTextColumns(): Promise<Array<{ table: string; column: string }>> {
  const result = await db.execute<{ table_name: string; column_name: string }>(sql`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND data_type IN ('character varying', 'text', 'character', 'json', 'jsonb', 'ARRAY')
    ORDER BY table_name, column_name
  `);
  return result.rows.map((row) => ({ table: row.table_name, column: row.column_name }));
}

async function scanTextValue(
  needle: string
): Promise<Array<{ table: string; column: string; row: string }>> {
  const hits: Array<{ table: string; column: string; row: string }> = [];
  const lowered = needle.toLowerCase();
  for (const { table, column } of await listTextColumns()) {
    const result = await db.execute<{ row: string }>(sql`
      SELECT row_to_json(t)::text AS row
      FROM ${sql.identifier(table)} t
      WHERE position(${lowered} in lower((${sql.identifier(column)})::text)) > 0
    `);
    for (const row of result.rows) {
      hits.push({ table, column, row: row.row });
    }
  }
  return hits;
}

function markersOf(...values: string[]): string[] {
  return values.filter((value) => value.length > 0);
}

function rowContainsAny(row: string, markers: readonly string[]): boolean {
  return markers.some((marker) => row.includes(marker));
}

function assertRowsPreserved(
  before: Map<string, string[]>,
  after: Map<string, string[]>,
  markers: readonly string[],
  label: string
): void {
  for (const [table, beforeRows] of before) {
    const beforeTracked = beforeRows.filter((row) => rowContainsAny(row, markers));
    if (beforeTracked.length === 0) continue;
    const afterRows = after.get(table) ?? [];
    const counts = new Map<string, number>();
    for (const row of afterRows) counts.set(row, (counts.get(row) ?? 0) + 1);
    const needed = new Map<string, number>();
    for (const row of beforeTracked) needed.set(row, (needed.get(row) ?? 0) + 1);
    for (const [row, count] of needed) {
      assert.ok(
        (counts.get(row) ?? 0) >= count,
        `${label}: table ${table} changed or lost a tracked row\nbefore: ${row}\nafter rows for table:\n${afterRows.join('\n')}`
      );
    }
  }
}

const DELETE_PAUSE_LOCK_KEY = 918273645;

async function installDeletePauseTrigger(client: pg.Client): Promise<void> {
  await client.query(`
    CREATE OR REPLACE FUNCTION privacy_test_pause_delete_ops() RETURNS trigger AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(${DELETE_PAUSE_LOCK_KEY}::bigint);
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);
  await client.query(`
    DROP TRIGGER IF EXISTS privacy_test_pause_delete_ops_trigger ON cp_mutation_operations;
    CREATE TRIGGER privacy_test_pause_delete_ops_trigger
      BEFORE INSERT ON cp_mutation_operations
      FOR EACH ROW
      WHEN (NEW.operation_type = 'users.delete_organization_user')
      EXECUTE FUNCTION privacy_test_pause_delete_ops();
  `);
}

async function removeDeletePauseTrigger(client: pg.Client): Promise<void> {
  await client.query(
    'DROP TRIGGER IF EXISTS privacy_test_pause_delete_ops_trigger ON cp_mutation_operations'
  );
  await client.query('DROP FUNCTION IF EXISTS privacy_test_pause_delete_ops()');
}

async function waitForBlockedDeleteCalls(client: pg.Client, expected: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM pg_stat_activity
       WHERE datname = current_database()
         AND pid <> pg_backend_pid()
         AND state = 'active'
         AND wait_event_type = 'Lock'
         AND query ILIKE '%cp_mutation_operations%'
         AND query NOT ILIKE '%pg_stat_activity%'`
    );
    if (Number(result.rows[0]?.count ?? 0) >= expected) return;
    await delay(25);
  }
  throw new Error(`Timed out waiting for ${String(expected)} blocked delete operation(s)`);
}

after(async () => {
  await resetDb().catch(() => undefined);
  await closeConnection();
});

void describe('privacy account deletion integration', { concurrency: 1 }, () => {
  test('deletes one similar account with no identity trace and leaves the other organization row-for-row identical', async () => {
    await cleanDb();

    const name = 'Alice Shared';
    const emailA = 'alice.a@privacidad.test';
    const emailB = 'alice.b@privacidad.test';

    await insertOrgWithAdmin({
      orgId: 'org_priv_a',
      orgName: 'Col A',
      adminId: 'admin_a',
      adminEmail: 'admin.a@privacidad.test',
      adminName: 'Admin A',
    });
    await insertOrgWithAdmin({
      orgId: 'org_priv_b',
      orgName: 'Col B',
      adminId: 'admin_b',
      adminEmail: 'admin.b@privacidad.test',
      adminName: 'Admin B',
    });
    await insertTeacherMember({
      orgId: 'org_priv_a',
      adminId: 'admin_a',
      userId: 'target_a',
      email: emailA,
      name,
    });
    await insertTeacherMember({
      orgId: 'org_priv_b',
      adminId: 'admin_b',
      userId: 'target_b',
      email: emailB,
      name,
    });

    // A second member in A whose role was created by the deleted person.
    await insertTeacherMember({
      orgId: 'org_priv_a',
      adminId: 'admin_a',
      userId: 'other_a',
      email: 'other.a@privacidad.test',
      name: 'Other A',
    });
    await openpathDb
      .update(openpathSchema.roles)
      .set({ createdBy: 'target_a' })
      .where(eq(openpathSchema.roles.userId, 'other_a'));

    await insertGroup({
      id: 'group_a',
      name: 'group-a',
      displayName: 'Group A',
      ownerUserId: 'target_a',
      orgId: 'org_priv_a',
    });
    await insertGroup({
      id: 'group_b',
      name: 'group-b',
      displayName: 'Group B',
      ownerUserId: 'target_b',
      orgId: 'org_priv_b',
    });
    await insertClassroom({
      id: 'class_a',
      name: 'class-a',
      displayName: 'Class A',
      orgId: 'org_priv_a',
      defaultGroupId: 'group_a',
      exclusiveAccess: true,
      exclusiveTeacherId: 'target_a',
    });
    await insertClassroom({
      id: 'class_b',
      name: 'class-b',
      displayName: 'Class B',
      orgId: 'org_priv_b',
      defaultGroupId: 'group_b',
      exclusiveAccess: true,
      exclusiveTeacherId: 'target_b',
    });

    await db.insert(schema.cpUserStatus).values([
      { userId: 'target_a', status: 'active', targetOrganizationId: 'org_priv_a' },
      { userId: 'target_b', status: 'active', targetOrganizationId: 'org_priv_b' },
    ]);
    await db.insert(schema.cpTermsAcceptance).values([
      {
        userId: 'target_a',
        termsVersion: '2026-03-09',
        acceptedAt: new Date('2026-01-02T00:00:00Z'),
      },
      {
        userId: 'target_b',
        termsVersion: '2026-03-09',
        acceptedAt: new Date('2026-01-02T00:00:00Z'),
      },
    ]);

    await openpathDb.insert(openpathSchema.requests).values([
      {
        id: 'req_a_name',
        domain: 'name-a.example',
        groupId: 'group_a',
        status: 'approved',
        requesterEmail: emailA,
        resolvedBy: name,
      },
      {
        id: 'req_b_name',
        domain: 'name-b.example',
        groupId: 'group_b',
        status: 'approved',
        requesterEmail: emailB,
        resolvedBy: emailB,
      },
    ]);
    await openpathDb.insert(openpathSchema.classroomAppRequests).values([
      {
        id: 'appreq_a',
        classroomId: 'class_a',
        publisherName: 'Publisher A',
        productName: 'Product A',
        displayName: 'Product A',
        sampleBinary: 'a.exe',
        status: 'rejected',
        resolvedBy: emailA,
      },
      {
        id: 'appreq_b',
        classroomId: 'class_b',
        publisherName: 'Publisher B',
        productName: 'Product B',
        displayName: 'Product B',
        sampleBinary: 'b.exe',
        status: 'rejected',
        resolvedBy: emailB,
      },
    ]);
    await openpathDb.insert(openpathSchema.classroomApprovedApps).values([
      {
        id: 'approved_a',
        classroomId: 'class_a',
        publisherName: 'Publisher A',
        productName: 'Approved A',
        approvedBy: name,
      },
      {
        id: 'approved_b',
        classroomId: 'class_b',
        publisherName: 'Publisher B',
        productName: 'Approved B',
        approvedBy: name,
      },
    ]);
    await openpathDb.insert(openpathSchema.machines).values([
      {
        id: 'machine_a',
        hostname: 'machine-a-host',
        classroomId: 'class_a',
        decommissionRequestedBy: 'target_a',
      },
      {
        id: 'machine_b',
        hostname: 'machine-b-host',
        classroomId: 'class_b',
        decommissionRequestedBy: 'target_b',
      },
    ]);
    await db.insert(schema.cpAuditEvents).values([
      {
        id: 'audit_a_target',
        organizationId: 'org_priv_a',
        actorUserId: 'admin_a',
        action: 'user.role-assigned',
        targetType: 'user',
        targetId: 'target_a',
        metadata: { email: emailA.toUpperCase(), name, role: 'teacher' },
      },
      {
        id: 'audit_a_email',
        organizationId: 'org_priv_a',
        actorUserId: 'admin_a',
        action: 'invitation.created',
        targetType: 'invitation',
        targetId: 'inv_a',
        metadata: { email: emailA, name, role: 'teacher' },
      },
      {
        id: 'audit_b_target',
        organizationId: 'org_priv_b',
        actorUserId: 'admin_b',
        action: 'user.role-assigned',
        targetType: 'user',
        targetId: 'target_b',
        metadata: { email: emailB, name, role: 'teacher' },
      },
    ]);
    await db.insert(schema.cpInvitations).values([
      {
        id: 'inv_target_a',
        organizationId: 'org_priv_a',
        email: emailA,
        name,
        role: 'teacher',
        tokenHash: 'hash-inv-a',
        invitedBy: 'admin_a',
        expiresAt: new Date('2027-06-01T00:00:00Z'),
      },
      {
        id: 'inv_target_b',
        organizationId: 'org_priv_b',
        email: emailB,
        name,
        role: 'teacher',
        tokenHash: 'hash-inv-b',
        invitedBy: 'admin_b',
        expiresAt: new Date('2027-06-01T00:00:00Z'),
      },
      {
        // Active invitation from another organization for the deleted.email.
        // It is the ONLY identity trace allowed to survive the deletion.
        id: 'inv_target_a_active_b',
        organizationId: 'org_priv_b',
        email: emailA,
        name,
        role: 'teacher',
        tokenHash: 'hash-inv-a-active-b',
        invitedBy: 'admin_b',
        expiresAt: new Date('2028-06-01T00:00:00Z'),
      },
    ]);
    await db.insert(schema.cpMutationOperations).values([
      {
        id: 'op_creator_a',
        operationType: 'groups.create_group',
        idempotencyKey: 'org_priv_a:group-a:op',
        status: 'completed',
        currentStep: 'completed',
        organizationId: 'org_priv_a',
        userId: 'target_a',
        metadata: { publicName: 'group-a' },
        result: { groupId: 'group_a' },
      },
      {
        id: 'op_creator_b',
        operationType: 'groups.create_group',
        idempotencyKey: 'org_priv_b:group-b:op',
        status: 'completed',
        currentStep: 'completed',
        organizationId: 'org_priv_b',
        userId: 'target_b',
        metadata: { publicName: 'group-b' },
        result: { groupId: 'group_b' },
      },
    ]);

    const before = await snapshotAllRows();
    // Quote the id markers so they do not collide with column names such as
    // approved_by (which contains the substring approved_b).
    const bMarkers = markersOf(
      '"org_priv_b"',
      '"admin_b"',
      '"target_b"',
      '"class_b"',
      '"machine_b"',
      '"appreq_b"',
      '"approved_b"',
      '"req_b_name"',
      '"group_b"',
      '"audit_b_target"',
      '"inv_target_b"',
      '"inv_target_a_active_b"',
      '"op_creator_b"',
      emailB
    );
    const beforeBRows = new Set<string>();
    for (const rows of before.values()) {
      for (const row of rows) {
        if (rowContainsAny(row, bMarkers)) beforeBRows.add(row);
      }
    }

    await deleteOrganizationUser({
      organizationId: 'org_priv_a',
      userId: 'target_a',
      actedBy: 'admin_a',
    });

    const after = await snapshotAllRows();
    assertRowsPreserved(before, after, bMarkers, 'other organization');

    const emailHits = await scanTextValue(emailA);
    const afterInvitations = after.get('cp_invitations') ?? [];
    const allowedInvitationRow = afterInvitations.find((row) =>
      row.includes('"inv_target_a_active_b"')
    );
    assert.ok(allowedInvitationRow, 'active invitation from another organization must remain');
    const allowedEmailHits = emailHits.filter(
      (hit) => hit.table === 'cp_invitations' && hit.row === allowedInvitationRow
    );
    assert.strictEqual(
      allowedEmailHits.length,
      1,
      'the surviving other-organization invitation is the single allowed email hit'
    );
    assert.strictEqual(
      emailHits.length,
      allowedEmailHits.length,
      `deleted email still appears outside the active other-organization invitation: ${JSON.stringify(
        emailHits.filter((hit) => hit !== allowedEmailHits[0]),
        null,
        2
      )}`
    );
    const [survivingInvitation] = await db
      .select()
      .from(schema.cpInvitations)
      .where(eq(schema.cpInvitations.id, 'inv_target_a_active_b'));
    assert.ok(survivingInvitation);

    const nameHits = await scanTextValue(name);
    const foreignNameHits = nameHits.filter(
      (hit) => hit.table !== 'users' && !beforeBRows.has(hit.row)
    );
    assert.deepStrictEqual(
      foreignNameHits,
      [],
      `deleted name still appears outside the untouched other organization: ${JSON.stringify(foreignNameHits, null, 2)}`
    );
    for (const hit of nameHits) {
      assert.ok(
        beforeBRows.has(hit.row),
        `name hit is not an unchanged row from the other organization: ${JSON.stringify(hit)}`
      );
    }

    const [targetUser] = await openpathDb
      .select({ id: openpathSchema.users.id })
      .from(openpathSchema.users)
      .where(eq(openpathSchema.users.id, 'target_a'));
    assert.strictEqual(targetUser, undefined);

    const [otherOrgClassroom] = await openpathDb
      .select()
      .from(openpathSchema.classrooms)
      .where(eq(openpathSchema.classrooms.id, 'class_b'));
    assert.strictEqual(otherOrgClassroom?.exclusiveTeacherId, 'target_b');
    assert.strictEqual(otherOrgClassroom?.exclusiveAccess, true);
  });

  test('applies every deletion rule, scope, cascade and audit cleanup', async () => {
    await cleanDb();

    await insertOrgWithAdmin({
      orgId: 'org_rules_a',
      orgName: 'Org Rules A',
      adminId: 'admin_rules_a',
      adminEmail: 'admin.rules.a@privacidad.test',
      adminName: 'Admin Rules A',
    });
    await insertOrgWithAdmin({
      orgId: 'org_rules_b',
      orgName: 'Org Rules B',
      adminId: 'admin_rules_b',
      adminEmail: 'admin.rules.b@privacidad.test',
      adminName: 'Admin Rules B',
    });
    await insertTeacherMember({
      orgId: 'org_rules_a',
      adminId: 'admin_rules_a',
      userId: 'target_rules_a',
      email: 'target.rules.a@privacidad.test',
      name: 'Target Rules',
    });
    await insertTeacherMember({
      orgId: 'org_rules_b',
      adminId: 'admin_rules_b',
      userId: 'target_rules_b',
      email: 'target.rules.b@privacidad.test',
      name: 'Target Rules',
    });
    await insertTeacherMember({
      orgId: 'org_rules_a',
      adminId: 'admin_rules_a',
      userId: 'peer_rules_a',
      email: 'peer.rules.a@privacidad.test',
      name: 'Peer Rules',
    });
    await openpathDb
      .update(openpathSchema.roles)
      .set({ createdBy: 'target_rules_a' })
      .where(eq(openpathSchema.roles.userId, 'peer_rules_a'));

    await insertGroup({
      id: 'group_rules_a',
      name: 'group-rules-a',
      displayName: 'Group Rules A',
      ownerUserId: 'target_rules_a',
      orgId: 'org_rules_a',
    });
    await insertGroup({
      id: 'group_rules_b',
      name: 'group-rules-b',
      displayName: 'Group Rules B',
      ownerUserId: 'target_rules_b',
      orgId: 'org_rules_b',
    });
    await insertClassroom({
      id: 'class_rules_a',
      name: 'class-rules-a',
      displayName: 'Class Rules A',
      orgId: 'org_rules_a',
      defaultGroupId: 'group_rules_a',
      exclusiveAccess: true,
      exclusiveTeacherId: 'target_rules_a',
    });
    await insertClassroom({
      id: 'class_rules_b',
      name: 'class-rules-b',
      displayName: 'Class Rules B',
      orgId: 'org_rules_b',
      defaultGroupId: 'group_rules_b',
    });

    const now = new Date();
    const weeklyGroup = 'group_rules_a';
    const finishedStart = new Date(now.getTime() - 3 * 60 * 60 * 1000);
    const finishedEnd = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const activeStart = new Date(now.getTime() - 60 * 60 * 1000);
    const activeEnd = new Date(now.getTime() + 60 * 60 * 1000);

    const insertedSchedules = await openpathDb
      .insert(openpathSchema.schedules)
      .values([
        {
          classroomId: 'class_rules_a',
          teacherId: 'target_rules_a',
          groupId: weeklyGroup,
          dayOfWeek: 1,
          startTime: '11:00:00',
          endTime: '13:00:00',
          recurrence: 'weekly',
        },
        {
          classroomId: 'class_rules_a',
          teacherId: 'target_rules_a',
          groupId: weeklyGroup,
          recurrence: 'one_off',
          startAt: activeStart,
          endAt: activeEnd,
        },
        {
          classroomId: 'class_rules_a',
          teacherId: 'target_rules_a',
          groupId: weeklyGroup,
          recurrence: 'one_off',
          startAt: finishedStart,
          endAt: finishedEnd,
        },
        {
          classroomId: 'class_rules_b',
          teacherId: 'target_rules_b',
          groupId: 'group_rules_b',
          dayOfWeek: 2,
          startTime: '09:00:00',
          endTime: '10:00:00',
          recurrence: 'weekly',
        },
      ])
      .returning({
        id: openpathSchema.schedules.id,
        recurrence: openpathSchema.schedules.recurrence,
        startAt: openpathSchema.schedules.startAt,
        endAt: openpathSchema.schedules.endAt,
      });

    const filterDate = new Date('2026-06-01T10:00:00.000Z');
    const { getCurrentScheduleGroupId } =
      await import('../../src/services/schedules/current-group-read.service.js');
    const filterBefore = await getCurrentScheduleGroupId({
      classroomId: 'class_rules_a',
      date: filterDate,
    });
    assert.strictEqual(filterBefore, weeklyGroup);

    // Identity-valued resolution columns in A and collision rows in B.
    await openpathDb.insert(openpathSchema.requests).values([
      {
        id: 'req_by_name',
        domain: 'by-name.example',
        groupId: 'group_rules_a',
        status: 'approved',
        requesterEmail: 'target.rules.a@privacidad.test',
        resolvedBy: 'Target Rules',
      },
      {
        id: 'req_by_email',
        domain: 'by-email.example',
        groupId: 'group_rules_a',
        status: 'approved',
        resolvedBy: 'target.rules.a@privacidad.test',
      },
      {
        id: 'req_by_id',
        domain: 'by-id.example',
        groupId: 'group_rules_a',
        status: 'approved',
        resolvedBy: 'target_rules_a',
      },
      {
        id: 'req_other_name_a',
        domain: 'other-name.example',
        groupId: 'group_rules_a',
        status: 'approved',
        resolvedBy: 'Someone Else',
      },
      {
        id: 'req_b_same_name',
        domain: 'b-same.example',
        groupId: 'group_rules_b',
        status: 'approved',
        resolvedBy: 'Target Rules',
      },
    ]);
    await openpathDb.insert(openpathSchema.classroomAppRequests).values([
      {
        id: 'appreq_by_name',
        classroomId: 'class_rules_a',
        publisherName: 'P',
        productName: 'By Name',
        displayName: 'By Name',
        sampleBinary: 'by-name.exe',
        status: 'rejected',
        resolvedBy: 'Target Rules',
      },
      {
        id: 'appreq_by_email',
        classroomId: 'class_rules_a',
        publisherName: 'P',
        productName: 'By Email',
        displayName: 'By Email',
        sampleBinary: 'by-email.exe',
        status: 'rejected',
        resolvedBy: 'target.rules.a@privacidad.test',
      },
      {
        id: 'appreq_by_id',
        classroomId: 'class_rules_a',
        publisherName: 'P',
        productName: 'By Id',
        displayName: 'By Id',
        sampleBinary: 'by-id.exe',
        status: 'rejected',
        resolvedBy: 'target_rules_a',
      },
      {
        id: 'appreq_b_same_name',
        classroomId: 'class_rules_b',
        publisherName: 'P',
        productName: 'B Same',
        displayName: 'B Same',
        sampleBinary: 'b-same.exe',
        status: 'rejected',
        resolvedBy: 'Target Rules',
      },
    ]);
    await openpathDb.insert(openpathSchema.classroomApprovedApps).values([
      {
        id: 'approved_by_name',
        classroomId: 'class_rules_a',
        publisherName: 'P',
        productName: 'Approved Name',
        approvedBy: 'Target Rules',
      },
      {
        id: 'approved_by_email',
        classroomId: 'class_rules_a',
        publisherName: 'P',
        productName: 'Approved Email',
        approvedBy: 'target.rules.a@privacidad.test',
      },
      {
        id: 'approved_by_id',
        classroomId: 'class_rules_a',
        publisherName: 'P',
        productName: 'Approved Id',
        approvedBy: 'target_rules_a',
      },
      {
        id: 'approved_b_same_name',
        classroomId: 'class_rules_b',
        publisherName: 'P',
        productName: 'Approved B Same',
        approvedBy: 'Target Rules',
      },
    ]);
    await openpathDb.insert(openpathSchema.machines).values({
      id: 'machine_rules_a',
      hostname: 'machine-rules-a-host',
      classroomId: 'class_rules_a',
      decommissionRequestedBy: 'target_rules_a',
    });
    await openpathDb.insert(openpathSchema.machineExemptions).values({
      id: 'exemption_rules_a',
      machineId: 'machine_rules_a',
      classroomId: 'class_rules_a',
      source: 'operational',
      createdBy: 'target_rules_a',
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    });
    await openpathDb.insert(openpathSchema.userFavoriteClassrooms).values({
      userId: 'target_rules_a',
      classroomId: 'class_rules_a',
    });
    await openpathDb.insert(openpathSchema.pushSubscriptions).values({
      id: 'push_rules_a',
      userId: 'target_rules_a',
      groupIds: [weeklyGroup],
      scope: 'groups',
      endpoint: 'https://push.rules.test/a',
      p256dh: 'p256dh',
      auth: 'auth',
    });
    await openpathDb.insert(openpathSchema.passwordResetTokens).values({
      id: 'reset_rules_a',
      userId: 'target_rules_a',
      tokenHash: 'reset-hash',
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    });
    await openpathDb.insert(openpathSchema.emailVerificationTokens).values({
      id: 'verify_rules_a',
      userId: 'target_rules_a',
      tokenHash: 'verify-hash',
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    });
    await db.execute(sql`
      INSERT INTO tokens (id, user_id, token_hash, expires_at)
      VALUES ('token_rules_a', 'target_rules_a', 'token-hash', ${new Date(now.getTime() + 60 * 60 * 1000)})
    `);
    await db.execute(sql`
      INSERT INTO api_tokens (id, user_id, name, token_hash, last_four)
      VALUES ('api_token_rules_a', 'target_rules_a', 'Test token', 'api-token-hash', '1234')
    `);
    await db.execute(sql`
      INSERT INTO windows_offline_download_refs
        (classroom_id, classroom_name, created_by, reference_hash, artifact_file_name,
         artifact_storage_file_name, artifact_sha256, artifact_size, max_attempts, expires_at)
      VALUES
        ('class_rules_a', 'Class Rules A', 'target_rules_a', 'ref-hash-rules-a',
         'Classroom.exe', 'stored-a.exe', 'sha-a', 100, 3, ${new Date(now.getTime() + 60 * 60 * 1000)})
    `);
    await db.execute(sql`
      INSERT INTO classroom_enrollment_pins
        (classroom_id, pin_hmac, pin_ciphertext, created_by, expires_at)
      VALUES
        ('class_rules_a', 'pin-hmac-rules-a', 'pin-cipher', 'target_rules_a',
         ${new Date(now.getTime() + 60 * 60 * 1000)})
    `);

    await db.insert(schema.cpUserStatus).values({
      userId: 'target_rules_a',
      status: 'active',
      targetOrganizationId: 'org_rules_a',
    });
    await db.insert(schema.cpTermsAcceptance).values({
      userId: 'target_rules_a',
      termsVersion: '2026-03-09',
      acceptedAt: new Date('2026-01-01T00:00:00Z'),
    });
    await db.insert(schema.cpAuditEvents).values([
      {
        id: 'audit_rules_target',
        organizationId: 'org_rules_a',
        actorUserId: 'admin_rules_a',
        action: 'user.role-assigned',
        targetType: 'user',
        targetId: 'target_rules_a',
        metadata: {
          email: 'TARGET.RULES.A@PRIVACIDAD.TEST',
          name: 'Target Rules',
          role: 'teacher',
        },
      },
      {
        id: 'audit_rules_email_only',
        organizationId: 'org_rules_a',
        actorUserId: 'admin_rules_a',
        action: 'invitation.created',
        targetType: 'invitation',
        targetId: 'inv_rules_any',
        metadata: {
          email: 'target.rules.a@privacidad.test',
          name: 'Target Rules',
          role: 'teacher',
        },
      },
      {
        id: 'audit_rules_other',
        organizationId: 'org_rules_a',
        actorUserId: 'admin_rules_a',
        action: 'invitation.created',
        targetType: 'invitation',
        targetId: 'inv_rules_other',
        metadata: { email: 'other@privacidad.test', name: 'Target Rules', role: 'teacher' },
      },
    ]);
    const [operationBefore] = await db
      .insert(schema.cpMutationOperations)
      .values({
        id: 'op_rules_target',
        operationType: 'groups.create_group',
        idempotencyKey: 'org_rules_a:group-rules-a:op',
        status: 'completed',
        currentStep: 'completed',
        organizationId: 'org_rules_a',
        userId: 'target_rules_a',
        metadata: { publicName: 'group-rules-a' },
        result: { groupId: 'group_rules_a' },
      })
      .returning();

    const result = await deleteOrganizationUser({
      organizationId: 'org_rules_a',
      userId: 'target_rules_a',
      actedBy: 'admin_rules_a',
    });
    assert.deepStrictEqual(result, { success: true });

    const filterAfter = await getCurrentScheduleGroupId({
      classroomId: 'class_rules_a',
      date: filterDate,
    });
    assert.strictEqual(filterAfter, filterBefore, 'classroom schedule filter must not change');

    const remainingSchedules = await openpathDb
      .select()
      .from(openpathSchema.schedules)
      .where(eq(openpathSchema.schedules.classroomId, 'class_rules_a'));
    assert.strictEqual(remainingSchedules.length, 2);
    const weekly = remainingSchedules.find((schedule) => schedule.recurrence === 'weekly');
    const activeOneOff = remainingSchedules.find((schedule) => schedule.recurrence === 'one_off');
    assert.ok(weekly);
    assert.ok(activeOneOff);
    assert.strictEqual(weekly.teacherId, 'admin_rules_a');
    assert.strictEqual(activeOneOff.teacherId, 'admin_rules_a');
    assert.ok(
      insertedSchedules.some((schedule) => schedule.endAt?.getTime() === finishedEnd.getTime())
    );
    const finishedDeleted = insertedSchedules.find(
      (schedule) => schedule.endAt?.getTime() === finishedEnd.getTime()
    );
    assert.ok(finishedDeleted);
    const [finishedRow] = await openpathDb
      .select()
      .from(openpathSchema.schedules)
      .where(eq(openpathSchema.schedules.id, finishedDeleted.id));
    assert.strictEqual(finishedRow, undefined);

    const [rolePeer] = await openpathDb
      .select()
      .from(openpathSchema.roles)
      .where(eq(openpathSchema.roles.userId, 'peer_rules_a'));
    assert.strictEqual(rolePeer?.createdBy, null);
    assert.strictEqual(rolePeer?.role, 'teacher');
    const [targetRole] = await openpathDb
      .select()
      .from(openpathSchema.roles)
      .where(eq(openpathSchema.roles.userId, 'target_rules_a'));
    assert.strictEqual(targetRole, undefined);

    const [exclusiveClassroom] = await openpathDb
      .select()
      .from(openpathSchema.classrooms)
      .where(eq(openpathSchema.classrooms.id, 'class_rules_a'));
    assert.strictEqual(exclusiveClassroom?.exclusiveAccess, true);
    assert.strictEqual(exclusiveClassroom?.exclusiveTeacherId, null);

    const requests = await openpathDb
      .select()
      .from(openpathSchema.requests)
      .where(eq(openpathSchema.requests.groupId, 'group_rules_a'));
    for (const id of ['req_by_name', 'req_by_email', 'req_by_id']) {
      const row = requests.find((request) => request.id === id);
      assert.strictEqual(row?.resolvedBy, null, `request ${id} resolved_by should be null`);
    }
    const otherRequest = requests.find((request) => request.id === 'req_other_name_a');
    assert.strictEqual(otherRequest?.resolvedBy, 'Someone Else');
    const byNameRow = requests.find((request) => request.id === 'req_by_name');
    assert.strictEqual(byNameRow?.requesterEmail, null);
    const [otherOrgRequest] = await openpathDb
      .select()
      .from(openpathSchema.requests)
      .where(eq(openpathSchema.requests.id, 'req_b_same_name'));
    assert.strictEqual(otherOrgRequest?.resolvedBy, 'Target Rules');

    const appRequests = await openpathDb
      .select()
      .from(openpathSchema.classroomAppRequests)
      .where(eq(openpathSchema.classroomAppRequests.classroomId, 'class_rules_a'));
    for (const id of ['appreq_by_name', 'appreq_by_email', 'appreq_by_id']) {
      const row = appRequests.find((request) => request.id === id);
      assert.strictEqual(row?.resolvedBy, null, `app request ${id} resolved_by should be null`);
    }
    const [otherOrgAppRequest] = await openpathDb
      .select()
      .from(openpathSchema.classroomAppRequests)
      .where(eq(openpathSchema.classroomAppRequests.id, 'appreq_b_same_name'));
    assert.strictEqual(otherOrgAppRequest?.resolvedBy, 'Target Rules');

    const approvedApps = await openpathDb
      .select()
      .from(openpathSchema.classroomApprovedApps)
      .where(eq(openpathSchema.classroomApprovedApps.classroomId, 'class_rules_a'));
    for (const id of ['approved_by_name', 'approved_by_email', 'approved_by_id']) {
      const row = approvedApps.find((app) => app.id === id);
      assert.strictEqual(row?.approvedBy, '', `approved app ${id} approved_by should be empty`);
    }
    const [otherOrgApproved] = await openpathDb
      .select()
      .from(openpathSchema.classroomApprovedApps)
      .where(eq(openpathSchema.classroomApprovedApps.id, 'approved_b_same_name'));
    assert.strictEqual(otherOrgApproved?.approvedBy, 'Target Rules');

    const [machine] = await openpathDb
      .select()
      .from(openpathSchema.machines)
      .where(eq(openpathSchema.machines.id, 'machine_rules_a'));
    assert.strictEqual(machine?.decommissionRequestedBy, null);

    const [exemption] = await openpathDb
      .select()
      .from(openpathSchema.machineExemptions)
      .where(eq(openpathSchema.machineExemptions.id, 'exemption_rules_a'));
    assert.strictEqual(exemption?.createdBy, null);

    const auditRows = await db
      .select()
      .from(schema.cpAuditEvents)
      .where(eq(schema.cpAuditEvents.organizationId, 'org_rules_a'));
    const targetAudit = auditRows.find((event) => event.id === 'audit_rules_target');
    assert.deepStrictEqual(targetAudit?.metadata, { role: 'teacher' });
    const emailAudit = auditRows.find((event) => event.id === 'audit_rules_email_only');
    assert.deepStrictEqual(emailAudit?.metadata, { role: 'teacher' });
    const otherAudit = auditRows.find((event) => event.id === 'audit_rules_other');
    assert.deepStrictEqual(otherAudit?.metadata, {
      email: 'other@privacidad.test',
      name: 'Target Rules',
      role: 'teacher',
    });
    const deletedEvent = auditRows.find(
      (event) => event.action === 'user.deleted' && event.targetId === 'target_rules_a'
    );
    assert.ok(deletedEvent, 'user.deleted event must be recorded');
    assert.deepStrictEqual(deletedEvent.metadata, { role: 'teacher' });
    assert.strictEqual(deletedEvent.actorUserId, 'admin_rules_a');

    const memberships = await db
      .select()
      .from(schema.cpMemberships)
      .where(eq(schema.cpMemberships.userId, 'target_rules_a'));
    assert.strictEqual(memberships.length, 0);
    const statuses = await db
      .select()
      .from(schema.cpUserStatus)
      .where(eq(schema.cpUserStatus.userId, 'target_rules_a'));
    assert.strictEqual(statuses.length, 0);
    const terms = await db
      .select()
      .from(schema.cpTermsAcceptance)
      .where(eq(schema.cpTermsAcceptance.userId, 'target_rules_a'));
    assert.strictEqual(terms.length, 0);

    const [group] = await openpathDb
      .select()
      .from(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, 'group_rules_a'));
    assert.strictEqual(group?.ownerUserId, null);

    const [operationAfter] = await db
      .select()
      .from(schema.cpMutationOperations)
      .where(eq(schema.cpMutationOperations.id, 'op_rules_target'));
    assert.deepStrictEqual(operationAfter, operationBefore);

    const [usersLeft] = await openpathDb
      .select()
      .from(openpathSchema.users)
      .where(eq(openpathSchema.users.id, 'target_rules_a'));
    assert.strictEqual(usersLeft, undefined);
    const fkRows = await db.execute<{ count: number }>(sql`
      SELECT
        (SELECT count(*)::int FROM tokens WHERE user_id = 'target_rules_a') AS tokens,
        (SELECT count(*)::int FROM api_tokens WHERE user_id = 'target_rules_a') AS api_tokens,
        (SELECT count(*)::int FROM password_reset_tokens WHERE user_id = 'target_rules_a') AS reset,
        (SELECT count(*)::int FROM email_verification_tokens WHERE user_id = 'target_rules_a') AS verify,
        (SELECT count(*)::int FROM push_subscriptions WHERE user_id = 'target_rules_a') AS push,
        (SELECT count(*)::int FROM user_favorite_classrooms WHERE user_id = 'target_rules_a') AS favorites
    `);
    assert.deepStrictEqual(fkRows.rows[0], {
      tokens: 0,
      api_tokens: 0,
      reset: 0,
      verify: 0,
      push: 0,
      favorites: 0,
    });
    const [windowRef] = await db
      .execute<{ created_by: string | null }>(
        sql`
      SELECT created_by FROM windows_offline_download_refs WHERE reference_hash = 'ref-hash-rules-a'
    `
      )
      .then((res) => res.rows);
    assert.strictEqual(windowRef?.created_by, null);
    const [pin] = await db
      .execute<{ created_by: string | null }>(
        sql`
      SELECT created_by FROM classroom_enrollment_pins WHERE pin_hmac = 'pin-hmac-rules-a'
    `
      )
      .then((res) => res.rows);
    assert.strictEqual(pin?.created_by, null);
  });

  test('self-deletion transfers schedules to the oldest remaining administrator', async () => {
    await cleanDb();

    await insertOrgWithAdmin({
      orgId: 'org_self',
      orgName: 'Org Self',
      adminId: 'admin_old',
      adminEmail: 'old@privacidad.test',
      adminName: 'Old Admin',
    });
    await insertUser({ id: 'admin_mid', email: 'mid@privacidad.test', name: 'Mid Admin' });
    await insertUser({ id: 'admin_new', email: 'new@privacidad.test', name: 'New Admin' });
    await db.insert(schema.cpMemberships).values([
      {
        id: 'mem_admin_mid',
        userId: 'admin_mid',
        organizationId: 'org_self',
        role: 'admin',
        invitedBy: 'admin_old',
        createdAt: new Date('2026-02-01T00:00:00Z'),
      },
      {
        id: 'mem_admin_new',
        userId: 'admin_new',
        organizationId: 'org_self',
        role: 'admin',
        invitedBy: 'admin_old',
        createdAt: new Date('2026-03-01T00:00:00Z'),
      },
    ]);
    await openpathDb.insert(openpathSchema.roles).values([
      { id: 'role_admin_mid', userId: 'admin_mid', role: 'admin', groupIds: [] },
      { id: 'role_admin_new', userId: 'admin_new', role: 'admin', groupIds: [] },
    ]);
    await db
      .update(schema.cpMemberships)
      .set({ createdAt: new Date('2026-01-01T00:00:00Z') })
      .where(eq(schema.cpMemberships.userId, 'admin_old'));

    await insertGroup({
      id: 'group_self',
      name: 'group-self',
      displayName: 'Group Self',
      ownerUserId: null,
      orgId: 'org_self',
    });
    await insertClassroom({
      id: 'class_self',
      name: 'class-self',
      displayName: 'Class Self',
      orgId: 'org_self',
      defaultGroupId: 'group_self',
    });
    await openpathDb.insert(openpathSchema.schedules).values({
      classroomId: 'class_self',
      teacherId: 'admin_new',
      groupId: 'group_self',
      dayOfWeek: 3,
      startTime: '08:00:00',
      endTime: '09:00:00',
      recurrence: 'weekly',
    });

    await deleteOrganizationUser({
      organizationId: 'org_self',
      userId: 'admin_new',
      actedBy: 'admin_new',
    });

    const schedules = await openpathDb
      .select()
      .from(openpathSchema.schedules)
      .where(eq(openpathSchema.schedules.classroomId, 'class_self'));
    assert.strictEqual(schedules.length, 1);
    assert.strictEqual(schedules[0]?.teacherId, 'admin_old');
    const [deletedUser] = await openpathDb
      .select({ id: openpathSchema.users.id })
      .from(openpathSchema.users)
      .where(eq(openpathSchema.users.id, 'admin_new'));
    assert.strictEqual(deletedUser, undefined);
    const remainingAdmins = await db
      .select({ userId: schema.cpMemberships.userId })
      .from(schema.cpMemberships)
      .where(
        and(
          eq(schema.cpMemberships.organizationId, 'org_self'),
          eq(schema.cpMemberships.role, 'admin')
        )
      );
    assert.deepStrictEqual(remainingAdmins.map((row) => row.userId).sort(), [
      'admin_mid',
      'admin_old',
    ]);
  });

  test('rejects deleting a platform administrator with its own reason and keeps the last admin protected', async () => {
    await cleanDb();
    const previous = process.env.CP_PLATFORM_ADMIN_EMAILS;
    process.env.CP_PLATFORM_ADMIN_EMAILS = 'platform.admin@privacidad.test';
    try {
      await insertOrgWithAdmin({
        orgId: 'org_platform',
        orgName: 'Org Platform',
        adminId: 'admin_platform',
        adminEmail: 'platform.admin@privacidad.test',
        adminName: 'Platform Admin',
      });
      await insertOrgWithAdmin({
        orgId: 'org_platform2',
        orgName: 'Org Platform 2',
        adminId: 'admin_platform_2',
        adminEmail: 'second.admin@privacidad.test',
        adminName: 'Second Admin',
      });
      await insertUser({ id: 'admin_helper', email: 'helper@privacidad.test', name: 'Helper' });
      await db.insert(schema.cpMemberships).values({
        id: 'mem_helper',
        userId: 'admin_helper',
        organizationId: 'org_platform',
        role: 'admin',
        invitedBy: 'admin_platform',
      });
      await openpathDb.insert(openpathSchema.roles).values({
        id: 'role_helper',
        userId: 'admin_helper',
        role: 'admin',
        groupIds: [],
      });

      await assert.rejects(
        deleteOrganizationUser({
          organizationId: 'org_platform',
          userId: 'admin_platform',
          actedBy: 'admin_helper',
        }),
        (error: unknown) => {
          assert.strictEqual(readReason(error), 'platform_admin_not_deletable');
          return true;
        }
      );
      const [platformUser] = await openpathDb
        .select()
        .from(openpathSchema.users)
        .where(eq(openpathSchema.users.id, 'admin_platform'));
      assert.ok(platformUser);
      const platformMembership = await db
        .select()
        .from(schema.cpMemberships)
        .where(eq(schema.cpMemberships.userId, 'admin_platform'));
      assert.strictEqual(platformMembership.length, 1);

      // Last-admin protection still applies in an organization with one admin.
      await insertOrgWithAdmin({
        orgId: 'org_last',
        orgName: 'Org Last',
        adminId: 'solo_admin',
        adminEmail: 'solo.admin@privacidad.test',
        adminName: 'Solo Admin',
      });
      await assert.rejects(
        deleteOrganizationUser({
          organizationId: 'org_last',
          userId: 'solo_admin',
          actedBy: 'solo_admin',
        }),
        /last admin/i
      );
      const [solo] = await openpathDb
        .select({ id: openpathSchema.users.id })
        .from(openpathSchema.users)
        .where(eq(openpathSchema.users.id, 'solo_admin'));
      assert.ok(solo);
    } finally {
      if (previous === undefined) delete process.env.CP_PLATFORM_ADMIN_EMAILS;
      else process.env.CP_PLATFORM_ADMIN_EMAILS = previous;
    }
  });

  test('accepting an invitation to another organization moves the account without deleting it', async () => {
    await cleanDb();
    await insertOrgWithAdmin({
      orgId: 'org_move_a',
      orgName: 'Org Move A',
      adminId: 'admin_move_a',
      adminEmail: 'admin.move.a@privacidad.test',
      adminName: 'Admin Move A',
    });
    await insertOrgWithAdmin({
      orgId: 'org_move_b',
      orgName: 'Org Move B',
      adminId: 'admin_move_b',
      adminEmail: 'admin.move.b@privacidad.test',
      adminName: 'Admin Move B',
    });
    await insertTeacherMember({
      orgId: 'org_move_a',
      adminId: 'admin_move_a',
      userId: 'mover',
      email: 'mover@privacidad.test',
      name: 'Mover Person',
    });
    await db.insert(schema.cpInvitations).values({
      id: 'inv_move',
      organizationId: 'org_move_b',
      email: 'mover@privacidad.test',
      name: 'Mover Person',
      role: 'teacher',
      tokenHash: 'hash-move',
      invitedBy: 'admin_move_b',
      expiresAt: new Date('2027-06-01T00:00:00Z'),
    });

    await acceptOrganizationInvitation({
      invitationId: 'inv_move',
      organizationId: 'org_move_b',
      userId: 'mover',
      invitedBy: 'admin_move_b',
      role: 'teacher',
    });

    const [user] = await openpathDb
      .select()
      .from(openpathSchema.users)
      .where(eq(openpathSchema.users.id, 'mover'));
    assert.ok(user, 'accepting another organization invitation must not delete the account');
    const [membership] = await db
      .select()
      .from(schema.cpMemberships)
      .where(eq(schema.cpMemberships.userId, 'mover'));
    assert.strictEqual(membership?.organizationId, 'org_move_b');
  });

  test('retrying after the transaction committed but the operation was not closed succeeds cleanly', async () => {
    await cleanDb();
    await insertOrgWithAdmin({
      orgId: 'org_retry',
      orgName: 'Org Retry',
      adminId: 'admin_retry',
      adminEmail: 'admin.retry@privacidad.test',
      adminName: 'Admin Retry',
    });
    await insertTeacherMember({
      orgId: 'org_retry',
      adminId: 'admin_retry',
      userId: 'target_retry',
      email: 'target.retry@privacidad.test',
      name: 'Target Retry',
    });
    await db.insert(schema.cpMutationOperations).values({
      id: 'op_retry',
      operationType: 'users.delete_organization_user',
      idempotencyKey: 'org_retry:target_retry',
      status: 'in_progress',
      currentStep: 'pending',
      organizationId: 'org_retry',
      userId: 'target_retry',
      metadata: { actedBy: 'admin_retry' },
      result: {},
    });

    // Simulate the account transaction having committed while the operation
    // ledger still holds the previous pending state.
    await deleteUserAccount({
      organizationId: 'org_retry',
      userId: 'target_retry',
      actedBy: 'admin_retry',
    });

    const result = await deleteOrganizationUser({
      organizationId: 'org_retry',
      userId: 'target_retry',
      actedBy: 'admin_retry',
    });
    assert.deepStrictEqual(result, { success: true });

    const [operation] = await db
      .select()
      .from(schema.cpMutationOperations)
      .where(eq(schema.cpMutationOperations.id, 'op_retry'));
    assert.strictEqual(operation?.status, 'completed');
    assert.strictEqual(operation?.currentStep, 'completed');
    const deleteEvents = await db
      .select()
      .from(schema.cpAuditEvents)
      .where(
        and(
          eq(schema.cpAuditEvents.action, 'user.deleted'),
          eq(schema.cpAuditEvents.targetId, 'target_retry')
        )
      );
    assert.strictEqual(deleteEvents.length, 1, 'retry must not duplicate user.deleted event');
  });

  test('deletes invitations of the deleting organization and expired invitations, keeping active ones from other organizations', async () => {
    await cleanDb();
    await insertOrgWithAdmin({
      orgId: 'org_inv_a',
      orgName: 'Org Inv A',
      adminId: 'admin_inv_a',
      adminEmail: 'admin.inv.a@privacidad.test',
      adminName: 'Admin Inv A',
    });
    await insertOrgWithAdmin({
      orgId: 'org_inv_b',
      orgName: 'Org Inv B',
      adminId: 'admin_inv_b',
      adminEmail: 'admin.inv.b@privacidad.test',
      adminName: 'Admin Inv B',
    });
    await insertUser({
      id: 'admin_inv_c',
      email: 'admin.inv.c@privacidad.test',
      name: 'Admin Inv C',
    });
    await db.insert(schema.cpOrganizations).values({
      id: 'org_inv_c',
      name: 'Org Inv C',
      createdBy: 'admin_inv_c',
    });
    await insertTeacherMember({
      orgId: 'org_inv_a',
      adminId: 'admin_inv_a',
      userId: 'target_inv',
      email: 'target.inv@privacidad.test',
      name: 'Target Inv',
    });
    await db.insert(schema.cpInvitations).values([
      {
        id: 'inv_org_a_active',
        organizationId: 'org_inv_a',
        email: 'target.inv@privacidad.test',
        name: 'Target Inv',
        role: 'teacher',
        tokenHash: 'hash-inv-org-a-active',
        invitedBy: 'admin_inv_a',
        expiresAt: new Date('2028-06-01T00:00:00Z'),
      },
      {
        id: 'inv_org_b_active',
        organizationId: 'org_inv_b',
        email: 'target.inv@privacidad.test',
        name: 'Target Inv',
        role: 'teacher',
        tokenHash: 'hash-inv-org-b-active',
        invitedBy: 'admin_inv_b',
        expiresAt: new Date('2028-06-01T00:00:00Z'),
      },
      {
        id: 'inv_org_c_expired',
        organizationId: 'org_inv_c',
        email: 'target.inv@privacidad.test',
        name: 'Target Inv',
        role: 'teacher',
        tokenHash: 'hash-inv-org-c-expired',
        invitedBy: 'admin_inv_c',
        expiresAt: new Date('2020-01-01T00:00:00Z'),
      },
    ]);

    await deleteOrganizationUser({
      organizationId: 'org_inv_a',
      userId: 'target_inv',
      actedBy: 'admin_inv_a',
    });

    const remainingInvitations = await db
      .select({ id: schema.cpInvitations.id })
      .from(schema.cpInvitations)
      .orderBy(schema.cpInvitations.id);
    assert.deepStrictEqual(
      remainingInvitations.map((row) => row.id),
      ['inv_org_b_active']
    );
  });

  test('distributes schedules by the organization of each classroom when deleting an account', async () => {
    await cleanDb();
    await insertOrgWithAdmin({
      orgId: 'org_sched_a',
      orgName: 'Org Sched A',
      adminId: 'admin_sched_a',
      adminEmail: 'admin.sched.a@privacidad.test',
      adminName: 'Admin Sched A',
    });
    await insertUser({
      id: 'admin_sched_b_old',
      email: 'admin.sched.b.old@privacidad.test',
      name: 'Admin Sched B Old',
    });
    await insertUser({
      id: 'admin_sched_b_new',
      email: 'admin.sched.b.new@privacidad.test',
      name: 'Admin Sched B New',
    });
    await insertTeacherMember({
      orgId: 'org_sched_a',
      adminId: 'admin_sched_a',
      userId: 'target_sched',
      email: 'target.sched@privacidad.test',
      name: 'Target Sched',
    });
    await insertUser({
      id: 'admin_sched_c_placeholder',
      email: 'admin.sched.c@privacidad.test',
      name: 'Admin Sched C Placeholder',
    });
    await db.insert(schema.cpOrganizations).values([
      { id: 'org_sched_b', name: 'Org Sched B', createdBy: 'admin_sched_b_old' },
      { id: 'org_sched_c', name: 'Org Sched C', createdBy: 'admin_sched_c_placeholder' },
    ]);
    await db.insert(schema.cpMemberships).values([
      {
        id: 'mem_sched_b_old',
        userId: 'admin_sched_b_old',
        organizationId: 'org_sched_b',
        role: 'admin',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
      {
        id: 'mem_sched_b_new',
        userId: 'admin_sched_b_new',
        organizationId: 'org_sched_b',
        role: 'admin',
        createdAt: new Date('2026-02-01T00:00:00Z'),
      },
    ]);
    await insertGroup({
      id: 'group_sched_a',
      name: 'group-sched-a',
      displayName: 'Group Sched A',
      ownerUserId: null,
      orgId: 'org_sched_a',
    });
    await insertGroup({
      id: 'group_sched_b',
      name: 'group-sched-b',
      displayName: 'Group Sched B',
      ownerUserId: null,
      orgId: 'org_sched_b',
    });
    await insertGroup({
      id: 'group_sched_c',
      name: 'group-sched-c',
      displayName: 'Group Sched C',
      ownerUserId: null,
      orgId: 'org_sched_c',
    });
    await insertGroup({
      id: 'group_sched_orphan',
      name: 'group-sched-orphan',
      displayName: 'Group Sched Orphan',
      ownerUserId: null,
    });
    await insertClassroom({
      id: 'class_sched_a',
      name: 'class-sched-a',
      displayName: 'Class Sched A',
      orgId: 'org_sched_a',
      defaultGroupId: 'group_sched_a',
    });
    await insertClassroom({
      id: 'class_sched_b',
      name: 'class-sched-b',
      displayName: 'Class Sched B',
      orgId: 'org_sched_b',
      defaultGroupId: 'group_sched_b',
    });
    await insertClassroom({
      id: 'class_sched_c',
      name: 'class-sched-c',
      displayName: 'Class Sched C',
      orgId: 'org_sched_c',
      defaultGroupId: 'group_sched_c',
    });
    await insertClassroom({
      id: 'class_sched_orphan',
      name: 'class-sched-orphan',
      displayName: 'Class Sched Orphan',
      defaultGroupId: 'group_sched_orphan',
    });
    await openpathDb.insert(openpathSchema.schedules).values([
      {
        classroomId: 'class_sched_a',
        teacherId: 'target_sched',
        groupId: 'group_sched_a',
        dayOfWeek: 1,
        startTime: '11:00:00',
        endTime: '13:00:00',
        recurrence: 'weekly',
      },
      {
        classroomId: 'class_sched_b',
        teacherId: 'target_sched',
        groupId: 'group_sched_b',
        dayOfWeek: 1,
        startTime: '11:00:00',
        endTime: '13:00:00',
        recurrence: 'weekly',
      },
      {
        classroomId: 'class_sched_c',
        teacherId: 'target_sched',
        groupId: 'group_sched_c',
        dayOfWeek: 1,
        startTime: '11:00:00',
        endTime: '13:00:00',
        recurrence: 'weekly',
      },
      {
        classroomId: 'class_sched_orphan',
        teacherId: 'target_sched',
        groupId: 'group_sched_orphan',
        dayOfWeek: 1,
        startTime: '11:00:00',
        endTime: '13:00:00',
        recurrence: 'weekly',
      },
    ]);
    const { getCurrentScheduleGroupId } =
      await import('../../src/services/schedules/current-group-read.service.js');
    const filterDate = new Date('2026-06-01T10:00:00.000Z');
    const filterBeforeA = await getCurrentScheduleGroupId({
      classroomId: 'class_sched_a',
      date: filterDate,
    });
    const filterBeforeB = await getCurrentScheduleGroupId({
      classroomId: 'class_sched_b',
      date: filterDate,
    });
    assert.strictEqual(filterBeforeB, 'group_sched_b');

    await deleteOrganizationUser({
      organizationId: 'org_sched_a',
      userId: 'target_sched',
      actedBy: 'admin_sched_a',
    });

    const rows = await openpathDb
      .select()
      .from(openpathSchema.schedules)
      .where(eq(openpathSchema.schedules.teacherId, 'admin_sched_a'));
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0]?.classroomId, 'class_sched_a');
    const remainingSchedules = await openpathDb.select().from(openpathSchema.schedules);
    assert.strictEqual(
      remainingSchedules.length,
      2,
      'schedules in organizations without administrators or unlinked classrooms must be deleted'
    );
    const fromB = remainingSchedules.find((row) => row.classroomId === 'class_sched_b');
    assert.strictEqual(fromB?.teacherId, 'admin_sched_b_old');
    const fromC = remainingSchedules.find((row) => row.classroomId === 'class_sched_c');
    assert.strictEqual(fromC, undefined);
    const fromOrphan = remainingSchedules.find((row) => row.classroomId === 'class_sched_orphan');
    assert.strictEqual(fromOrphan, undefined);
    const filterAfterA = await getCurrentScheduleGroupId({
      classroomId: 'class_sched_a',
      date: filterDate,
    });
    const filterAfterB = await getCurrentScheduleGroupId({
      classroomId: 'class_sched_b',
      date: filterDate,
    });
    assert.strictEqual(filterAfterA, filterBeforeA);
    assert.strictEqual(filterAfterB, filterBeforeB);
  });

  test('repeating an already completed deletion returns success without adding another audit event', async () => {
    await cleanDb();
    await insertOrgWithAdmin({
      orgId: 'org_repeat',
      orgName: 'Org Repeat',
      adminId: 'admin_repeat',
      adminEmail: 'admin.repeat@privacidad.test',
      adminName: 'Admin Repeat',
    });
    await insertTeacherMember({
      orgId: 'org_repeat',
      adminId: 'admin_repeat',
      userId: 'target_repeat',
      email: 'target.repeat@privacidad.test',
      name: 'Target Repeat',
    });

    await deleteOrganizationUser({
      organizationId: 'org_repeat',
      userId: 'target_repeat',
      actedBy: 'admin_repeat',
    });
    const second = await deleteOrganizationUser({
      organizationId: 'org_repeat',
      userId: 'target_repeat',
      actedBy: 'admin_repeat',
    });
    assert.deepStrictEqual(second, { success: true });
    const events = await db
      .select()
      .from(schema.cpAuditEvents)
      .where(
        and(
          eq(schema.cpAuditEvents.action, 'user.deleted'),
          eq(schema.cpAuditEvents.targetId, 'target_repeat')
        )
      );
    assert.strictEqual(events.length, 1);
    const [operation] = await db
      .select()
      .from(schema.cpMutationOperations)
      .where(eq(schema.cpMutationOperations.idempotencyKey, 'org_repeat:target_repeat'));
    assert.strictEqual(operation?.status, 'completed');
  });

  test('concurrent invitation acceptance blocks deletion inside the account transaction', async () => {
    await cleanDb();
    await insertOrgWithAdmin({
      orgId: 'org_race_a',
      orgName: 'Org Race A',
      adminId: 'admin_race_a',
      adminEmail: 'admin.race.a@privacidad.test',
      adminName: 'Admin Race A',
    });
    await insertOrgWithAdmin({
      orgId: 'org_race_b',
      orgName: 'Org Race B',
      adminId: 'admin_race_b',
      adminEmail: 'admin.race.b@privacidad.test',
      adminName: 'Admin Race B',
    });
    await insertTeacherMember({
      orgId: 'org_race_a',
      adminId: 'admin_race_a',
      userId: 'target_race',
      email: 'target.race@privacidad.test',
      name: 'Target Race',
    });
    await db.insert(schema.cpInvitations).values({
      id: 'inv_race_b',
      organizationId: 'org_race_b',
      email: 'target.race@privacidad.test',
      name: 'Target Race',
      role: 'teacher',
      tokenHash: 'hash-inv-race-b',
      invitedBy: 'admin_race_b',
      expiresAt: new Date('2028-06-01T00:00:00Z'),
    });

    const client = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await client.connect();
    let deletePromise: Promise<unknown> | undefined;
    try {
      await client.query('SELECT pg_advisory_lock($1)', [DELETE_PAUSE_LOCK_KEY]);
      await installDeletePauseTrigger(client);
      deletePromise = deleteOrganizationUser({
        organizationId: 'org_race_a',
        userId: 'target_race',
        actedBy: 'admin_race_a',
      });
      await waitForBlockedDeleteCalls(client, 1);
      await acceptOrganizationInvitation({
        invitationId: 'inv_race_b',
        organizationId: 'org_race_b',
        userId: 'target_race',
        invitedBy: 'admin_race_b',
        role: 'teacher',
      });
      await client.query('SELECT pg_advisory_unlock($1)', [DELETE_PAUSE_LOCK_KEY]);
      await assert.rejects(deletePromise, (error: unknown) => {
        const candidate = error as { code?: string; message?: string; data?: { code?: string } };
        const code = candidate.code ?? candidate.data?.code;
        assert.strictEqual(code, 'FORBIDDEN');
        assert.match(candidate.message ?? '', /not found or access denied/i);
        return true;
      });
    } finally {
      await client
        .query('SELECT pg_advisory_unlock($1)', [DELETE_PAUSE_LOCK_KEY])
        .catch(() => undefined);
      if (deletePromise) await deletePromise.catch(() => undefined);
      await removeDeletePauseTrigger(client).catch(() => undefined);
      await client.end();
    }

    const [user] = await openpathDb
      .select()
      .from(openpathSchema.users)
      .where(eq(openpathSchema.users.id, 'target_race'));
    assert.ok(user, 'account must not be deleted after accepting another organization');
    const [membership] = await db
      .select()
      .from(schema.cpMemberships)
      .where(eq(schema.cpMemberships.userId, 'target_race'));
    assert.strictEqual(membership?.organizationId, 'org_race_b');
    const deleteEvents = await db
      .select()
      .from(schema.cpAuditEvents)
      .where(
        and(
          eq(schema.cpAuditEvents.action, 'user.deleted'),
          eq(schema.cpAuditEvents.targetId, 'target_race')
        )
      );
    assert.strictEqual(deleteEvents.length, 0);
  });

  test('two concurrent admin deletions leave one administrator and reject the other', async () => {
    await cleanDb();
    await insertOrgWithAdmin({
      orgId: 'org_admin_race',
      orgName: 'Org Admin Race',
      adminId: 'race_admin_1',
      adminEmail: 'race.admin.1@privacidad.test',
      adminName: 'Race Admin 1',
    });
    await insertUser({
      id: 'race_admin_2',
      email: 'race.admin.2@privacidad.test',
      name: 'Race Admin 2',
    });
    await db.insert(schema.cpMemberships).values({
      id: 'mem_race_admin_2',
      userId: 'race_admin_2',
      organizationId: 'org_admin_race',
      role: 'admin',
      invitedBy: 'race_admin_1',
    });
    await openpathDb.insert(openpathSchema.roles).values({
      id: 'role_race_admin_2',
      userId: 'race_admin_2',
      role: 'admin',
      groupIds: [],
      createdBy: 'race_admin_1',
    });

    const client = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await client.connect();
    let delete1: Promise<unknown> | undefined;
    let delete2: Promise<unknown> | undefined;
    try {
      await client.query('SELECT pg_advisory_lock($1)', [DELETE_PAUSE_LOCK_KEY]);
      await installDeletePauseTrigger(client);
      delete1 = deleteOrganizationUser({
        organizationId: 'org_admin_race',
        userId: 'race_admin_2',
        actedBy: 'race_admin_1',
      });
      delete2 = deleteOrganizationUser({
        organizationId: 'org_admin_race',
        userId: 'race_admin_1',
        actedBy: 'race_admin_2',
      });
      await waitForBlockedDeleteCalls(client, 2);
      await client.query('SELECT pg_advisory_unlock($1)', [DELETE_PAUSE_LOCK_KEY]);
      const settled = await Promise.allSettled([delete1, delete2]);
      const fulfilled = settled.filter((result) => result.status === 'fulfilled');
      const rejected = settled.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      );
      assert.strictEqual(fulfilled.length, 1, JSON.stringify(settled));
      assert.strictEqual(rejected.length, 1, JSON.stringify(settled));
      const error = rejected[0]?.reason as {
        code?: string;
        message?: string;
        data?: { code?: string };
      };
      const code = error.code ?? error.data?.code;
      assert.strictEqual(code, 'CONFLICT');
      assert.match(error.message ?? '', /last admin/i);
    } finally {
      await client
        .query('SELECT pg_advisory_unlock($1)', [DELETE_PAUSE_LOCK_KEY])
        .catch(() => undefined);
      await Promise.allSettled([delete1, delete2]);
      await removeDeletePauseTrigger(client).catch(() => undefined);
      await client.end();
    }

    const admins = await db
      .select({ userId: schema.cpMemberships.userId })
      .from(schema.cpMemberships)
      .where(
        and(
          eq(schema.cpMemberships.organizationId, 'org_admin_race'),
          eq(schema.cpMemberships.role, 'admin')
        )
      );
    assert.strictEqual(admins.length, 1);
    const remainingUsers = await openpathDb
      .select({ id: openpathSchema.users.id })
      .from(openpathSchema.users)
      .where(sql`${openpathSchema.users.id} IN ('race_admin_1', 'race_admin_2')`);
    assert.strictEqual(remainingUsers.length, 1);
  });

  test('an administrator can view, edit and delete an ownerless private group', async () => {
    await cleanDb();
    await insertOrgWithAdmin({
      orgId: 'org_group',
      orgName: 'Org Group',
      adminId: 'admin_group',
      adminEmail: 'admin.group@privacidad.test',
      adminName: 'Admin Group',
    });
    await insertGroup({
      id: 'group_ownerless',
      name: 'group-ownerless',
      displayName: 'Ownerless Group',
      ownerUserId: null,
      orgId: 'org_group',
      publicName: 'group-ownerless',
      visibility: 'private',
    });

    const listed = await listOrganizationGroups({
      organizationId: 'org_group',
      userId: 'admin_group',
      userRole: 'admin',
    });
    assert.ok(
      listed.some((group) => String(group.id) === 'group_ownerless'),
      'admin must see an ownerless private group in the list'
    );

    const updated = await updateOrganizationGroup({
      organizationId: 'org_group',
      userId: 'admin_group',
      userRole: 'admin',
      groupId: 'group_ownerless',
      displayName: 'Ownerless Group Renamed',
    });
    assert.strictEqual(String(updated.displayName), 'Ownerless Group Renamed');

    await deleteOrganizationGroup({
      organizationId: 'org_group',
      userId: 'admin_group',
      userRole: 'admin',
      groupId: 'group_ownerless',
    });
    const [gone] = await openpathDb
      .select({ id: openpathSchema.whitelistGroups.id })
      .from(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, 'group_ownerless'));
    assert.strictEqual(gone, undefined);
  });

  test('group creator lookup callers tolerate a deleted person referenced only by the operation ledger', async () => {
    await cleanDb();
    await insertOrgWithAdmin({
      orgId: 'org_ledger',
      orgName: 'Org Ledger',
      adminId: 'admin_ledger',
      adminEmail: 'admin.ledger@privacidad.test',
      adminName: 'Admin Ledger',
    });
    await insertTeacherMember({
      orgId: 'org_ledger',
      adminId: 'admin_ledger',
      userId: 'creator_ledger',
      email: 'creator.ledger@privacidad.test',
      name: 'Creator Ledger',
    });
    await insertTeacherMember({
      orgId: 'org_ledger',
      adminId: 'admin_ledger',
      userId: 'peer_ledger',
      email: 'peer.ledger@privacidad.test',
      name: 'Peer Ledger',
    });
    await insertGroup({
      id: 'group_ledger',
      name: 'group-ledger',
      displayName: 'Group Ledger',
      ownerUserId: 'creator_ledger',
      orgId: 'org_ledger',
    });
    await db.insert(schema.cpMutationOperations).values({
      id: 'op_group_ledger',
      operationType: 'groups.create_group',
      idempotencyKey: 'org_ledger:group-ledger',
      status: 'completed',
      currentStep: 'completed',
      organizationId: 'org_ledger',
      userId: 'creator_ledger',
      metadata: { publicName: 'group-ledger' },
      result: { groupId: 'group_ledger' },
    });

    await deleteOrganizationUser({
      organizationId: 'org_ledger',
      userId: 'creator_ledger',
      actedBy: 'admin_ledger',
    });

    const creatorId = await findOrganizationGroupCreatorUserId('org_ledger', 'group_ledger');
    assert.strictEqual(creatorId, 'creator_ledger');
    const status = await getOrganizationGroupDeletionStatus({
      organizationId: 'org_ledger',
      userId: 'peer_ledger',
      userRole: 'teacher',
      groupId: 'group_ledger',
    });
    assert.strictEqual(status.canDelete, false);
    assert.doesNotThrow(() =>
      getOrganizationGroupDeletionStatus({
        organizationId: 'org_ledger',
        userId: 'peer_ledger',
        userRole: 'teacher',
        groupId: 'group_ledger',
      })
    );
  });

  test('a failure midway through the transaction leaves all account data unchanged', async () => {
    await cleanDb();
    await insertOrgWithAdmin({
      orgId: 'org_fail',
      orgName: 'Org Fail',
      adminId: 'admin_fail',
      adminEmail: 'admin.fail@privacidad.test',
      adminName: 'Admin Fail',
    });
    await insertTeacherMember({
      orgId: 'org_fail',
      adminId: 'admin_fail',
      userId: 'target_fail',
      email: 'target.fail@privacidad.test',
      name: 'Target Fail',
    });
    await insertGroup({
      id: 'group_fail',
      name: 'group-fail',
      displayName: 'Group Fail',
      ownerUserId: 'target_fail',
      orgId: 'org_fail',
    });
    await insertClassroom({
      id: 'class_fail',
      name: 'class-fail',
      displayName: 'Class Fail',
      orgId: 'org_fail',
      defaultGroupId: 'group_fail',
      exclusiveAccess: true,
      exclusiveTeacherId: 'target_fail',
    });
    await openpathDb.insert(openpathSchema.schedules).values({
      classroomId: 'class_fail',
      teacherId: 'target_fail',
      groupId: 'group_fail',
      dayOfWeek: 1,
      startTime: '09:00:00',
      endTime: '10:00:00',
      recurrence: 'weekly',
    });
    await openpathDb.insert(openpathSchema.requests).values({
      id: 'req_fail',
      domain: 'fail.example',
      groupId: 'group_fail',
      status: 'approved',
      resolvedBy: 'Target Fail',
      requesterEmail: 'target.fail@privacidad.test',
    });
    await db.insert(schema.cpTermsAcceptance).values({
      userId: 'target_fail',
      termsVersion: '2026-03-09',
      acceptedAt: new Date('2026-01-01T00:00:00Z'),
    });
    await db.insert(schema.cpAuditEvents).values({
      id: 'audit_fail_target',
      organizationId: 'org_fail',
      actorUserId: 'admin_fail',
      action: 'user.role-assigned',
      targetType: 'user',
      targetId: 'target_fail',
      metadata: { email: 'target.fail@privacidad.test', name: 'Target Fail', role: 'teacher' },
    });

    const before = await snapshotAllRows();
    const pgClient = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await pgClient.connect();
    try {
      await pgClient.query(`
        CREATE OR REPLACE FUNCTION privacy_test_fail_user_delete() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'forced privacy deletion failure';
        END;
        $$ LANGUAGE plpgsql;
      `);
      await pgClient.query(`
        DROP TRIGGER IF EXISTS privacy_test_fail_user_delete_trigger ON users;
        CREATE TRIGGER privacy_test_fail_user_delete_trigger
          BEFORE DELETE ON users
          FOR EACH ROW EXECUTE FUNCTION privacy_test_fail_user_delete();
      `);

      await assert.rejects(
        deleteOrganizationUser({
          organizationId: 'org_fail',
          userId: 'target_fail',
          actedBy: 'admin_fail',
        }),
        (error: unknown) => {
          const message = `${error instanceof Error ? error.message : String(error)} ${
            error instanceof Error && 'cause' in error
              ? String((error as { cause?: unknown }).cause)
              : ''
          }`;
          assert.match(message, /forced privacy deletion failure/);
          return true;
        }
      );
    } finally {
      await pgClient.query('DROP TRIGGER IF EXISTS privacy_test_fail_user_delete_trigger ON users');
      await pgClient.query('DROP FUNCTION IF EXISTS privacy_test_fail_user_delete()');
      await pgClient.end();
    }

    const after = await snapshotAllRows();
    for (const [table, rows] of before) {
      if (table === 'cp_mutation_operations') continue;
      assert.deepStrictEqual(
        after.get(table),
        rows,
        `table ${table} changed despite the rolled-back account transaction`
      );
    }
    const userRow = await openpathDb
      .select()
      .from(openpathSchema.users)
      .where(eq(openpathSchema.users.id, 'target_fail'));
    assert.strictEqual(userRow.length, 1);
    const membershipRow = await db
      .select()
      .from(schema.cpMemberships)
      .where(eq(schema.cpMemberships.userId, 'target_fail'));
    assert.strictEqual(membershipRow.length, 1);
  });
});
