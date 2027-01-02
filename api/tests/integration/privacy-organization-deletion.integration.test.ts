import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { and, eq, sql } from 'drizzle-orm';
import pg from 'pg';

import { closeConnection, db, schema } from '../../src/db/index.js';
import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import { resolveDatabaseUrl } from '../../src/lib/database-url.js';
import { readReason } from '../../src/openpath/request-log.js';
import { acceptOrganizationInvitation } from '../../src/services/invitation-accept.service.js';
import {
  CANARY_CLEANUP_SINCE,
  ORGANIZATION_DELETE_OPERATION_TYPE,
  deleteOrganization,
  previewOrganizationDeletion,
} from '../../src/services/privacy/organization-deletion.service.js';
import { getOnboardingStatus } from '../../src/services/onboarding-status.service.js';
import { exportOrganization } from '../../src/services/privacy/organization-export.service.js';
import { searchOrganizations } from '../../src/services/privacy/organization-search.service.js';
import { resetDb } from '../test-db.js';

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

async function seedBaseOrg(
  suffix: string,
  options: { orgName?: string; createdAt?: Date; adminEmail?: string; adminName?: string } = {}
): Promise<SeededOrg> {
  const organizationId = `org_${suffix}`;
  const name = options.orgName ?? `Colegio ${suffix}`;
  const adminId = `admin_${suffix}`;
  const adminEmail = options.adminEmail ?? `admin.${suffix}@colegio-${suffix}.test`;
  const adminName = options.adminName ?? `Admin ${suffix}`;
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
    ...(options.createdAt ? { createdAt: options.createdAt } : {}),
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

async function seedFullOrg(
  suffix: string,
  options: { withMachine?: boolean } = {}
): Promise<SeededOrg> {
  const org = await seedBaseOrg(suffix);

  const [schedule] = await openpathDb
    .insert(openpathSchema.schedules)
    .values({
      classroomId: org.classroomId,
      teacherId: org.teacherId,
      groupId: org.groupId,
      dayOfWeek: 1,
      startTime: '09:00:00',
      endTime: '10:00:00',
      recurrence: 'weekly',
    })
    .returning({ id: openpathSchema.schedules.id });
  assert.ok(schedule);

  await openpathDb.insert(openpathSchema.requests).values({
    id: `req_${suffix}`,
    domain: `requested-${suffix}.example`,
    reason: `Reason ${suffix}`,
    groupId: org.groupId,
    status: 'approved',
    requesterEmail: org.teacherEmail,
    machineHostname: `host-${suffix}.test`,
    resolvedBy: org.teacherName,
  });
  await openpathDb.insert(openpathSchema.classroomAppRequests).values({
    id: `appreq_${suffix}`,
    classroomId: org.classroomId,
    publisherName: `Publisher ${suffix}`,
    productName: `Product ${suffix}`,
    displayName: `Display ${suffix}`,
    sampleBinary: `sample-${suffix}.exe`,
    status: 'approved',
    machineHostnames: [`host-${suffix}-app.test`],
    resolvedBy: org.adminEmail,
  });
  await openpathDb.insert(openpathSchema.classroomApprovedApps).values({
    id: `approved_${suffix}`,
    classroomId: org.classroomId,
    publisherName: `Publisher ${suffix}`,
    productName: `Product ${suffix}`,
    approvedBy: org.adminName,
    sourceRequestId: `appreq_${suffix}`,
  });
  await openpathDb.insert(openpathSchema.userFavoriteClassrooms).values({
    userId: org.teacherId,
    classroomId: org.classroomId,
  });
  await openpathDb.insert(openpathSchema.pushSubscriptions).values({
    id: `push_${suffix}`,
    userId: org.teacherId,
    groupIds: [org.groupId],
    endpoint: `https://push-${suffix}.test/endpoint`,
    p256dh: `p256dh-${suffix}`,
    auth: `auth-${suffix}`,
  });
  await db.insert(schema.cpInvitations).values({
    id: `inv_${suffix}`,
    organizationId: org.organizationId,
    email: `invited-${suffix}@colegio-${suffix}.test`,
    name: `Invited ${suffix}`,
    role: 'teacher',
    tokenHash: `invitation-hash-${suffix}`,
    invitedBy: org.adminId,
    expiresAt: new Date('2027-06-01T00:00:00Z'),
  });
  await db.insert(schema.cpAuditEvents).values({
    id: `audit_${suffix}`,
    organizationId: org.organizationId,
    actorUserId: org.adminId,
    action: 'invitation.created',
    targetType: 'invitation',
    targetId: `inv_${suffix}`,
    metadata: { email: org.teacherEmail, name: org.teacherName, role: 'teacher' },
  });
  await db.insert(schema.cpMutationOperations).values({
    id: `op_${suffix}`,
    operationType: 'groups.create_group',
    idempotencyKey: `${org.organizationId}:${org.groupName}`,
    status: 'completed',
    currentStep: 'completed',
    organizationId: org.organizationId,
    userId: org.adminId,
    metadata: { publicName: org.groupName },
    result: { groupId: org.groupId },
  });
  await db.insert(schema.cpBillingManualRequests).values({
    id: `manual_${suffix}`,
    userId: org.adminId,
    organizationId: org.organizationId,
    organizationName: org.name,
    kind: 'annual',
    classrooms: 5,
    status: 'approved',
    reviewedBy: `platform_reviewer_${suffix}`,
  });
  await db.insert(schema.cpBillingCheckoutIntents).values({
    id: `checkout_${suffix}`,
    userId: org.adminId,
    organizationId: org.organizationId,
    organizationName: org.name,
    kind: 'annual',
    status: 'pending',
    classrooms: 5,
  });
  await db.insert(schema.cpBillingAuditEvents).values([
    {
      id: `bill_audit_org_${suffix}`,
      organizationId: org.organizationId,
      actorType: 'platform_admin',
      actorId: `platform_${suffix}`,
      action: 'manual-request.approved',
      targetType: 'billing_manual_request',
      targetId: `manual_${suffix}`,
      metadata: { kind: 'annual' },
    },
    {
      id: `bill_audit_checkout_${suffix}`,
      organizationId: null,
      actorType: 'user',
      actorId: org.adminId,
      action: 'checkout.created',
      targetType: 'billing_checkout_intent',
      targetId: `checkout_${suffix}`,
      metadata: { kind: 'annual' },
    },
  ]);
  await db.insert(schema.cpTermsAcceptance).values([
    {
      userId: org.adminId,
      termsVersion: '2026-03-09',
      acceptedAt: new Date('2026-01-02T00:00:00Z'),
    },
    {
      userId: org.teacherId,
      termsVersion: '2026-03-09',
      acceptedAt: new Date('2026-01-02T00:00:00Z'),
    },
  ]);
  await db.insert(schema.cpUserStatus).values([
    {
      userId: org.adminId,
      status: 'active',
      targetOrganizationId: org.organizationId,
    },
    {
      userId: org.teacherId,
      status: 'active',
      targetOrganizationId: org.organizationId,
    },
  ]);
  await db.execute(sql`
    INSERT INTO api_tokens (id, user_id, name, token_hash, last_four)
    VALUES (${`api_token_${suffix}`}, ${org.teacherId}, 'Token', ${`api-token-hash-${suffix}`}, '1234')
  `);
  await db.execute(sql`
    INSERT INTO tokens (id, user_id, token_hash, expires_at)
    VALUES (${`token_${suffix}`}, ${org.teacherId}, ${`refresh-token-hash-${suffix}`}, ${new Date('2027-06-01T00:00:00Z')})
  `);
  await openpathDb.insert(openpathSchema.passwordResetTokens).values({
    id: `reset_${suffix}`,
    userId: org.teacherId,
    tokenHash: `reset-hash-${suffix}`,
    expiresAt: new Date('2027-06-01T00:00:00Z'),
  });
  await openpathDb.insert(openpathSchema.emailVerificationTokens).values({
    id: `verify_${suffix}`,
    userId: org.teacherId,
    tokenHash: `verify-hash-${suffix}`,
    expiresAt: new Date('2027-06-01T00:00:00Z'),
  });
  await db.execute(sql`
    INSERT INTO classroom_enrollment_pins
      (classroom_id, pin_hmac, pin_ciphertext, created_by, expires_at)
    VALUES
      (${org.classroomId}, ${`pin-hmac-${suffix}`}, ${`pin-cipher-${suffix}`}, ${org.teacherId}, ${new Date('2027-06-01T00:00:00Z')})
  `);
  const refResult = await db.execute<{ id: string }>(sql`
    INSERT INTO windows_offline_download_refs
      (classroom_id, classroom_name, created_by, reference_hash, artifact_file_name,
       artifact_storage_file_name, artifact_sha256, artifact_size, max_attempts, expires_at)
    VALUES
      (${org.classroomId}, ${`Class ${suffix}`}, ${org.teacherId}, ${`ref-hash-${suffix}`},
       'Classroom.exe', ${`stored-${suffix}.exe`}, ${`artifact-sha-${suffix}`}, 100, 3,
       ${new Date('2027-06-01T00:00:00Z')})
    RETURNING id
  `);
  const refId = refResult.rows[0]?.id;
  assert.ok(refId);
  await db.execute(sql`
    INSERT INTO windows_offline_download_transfer_leases (download_ref_id, expires_at)
    VALUES (${refId}::uuid, ${new Date('2027-06-01T00:00:00Z')})
  `);

  await openpathDb.insert(openpathSchema.healthReports).values([
    {
      hostname: `HOST-${suffix}-APP.TEST`,
      status: 'ok',
      version: '1.0.0',
      reportedAt: new Date('2026-12-20T10:00:00Z'),
    },
  ]);

  // A waiter who is not a member keeps their account but loses the waiting row.
  await insertUser({
    id: `waiter_${suffix}`,
    email: `waiter.${suffix}@waiter.test`,
    name: `Waiter ${suffix}`,
  });
  await db.insert(schema.cpUserStatus).values({
    userId: `waiter_${suffix}`,
    status: 'waiting',
    targetOrganizationId: org.organizationId,
  });

  if (options.withMachine) {
    await openpathDb.insert(openpathSchema.machines).values({
      id: `machine_${suffix}`,
      hostname: `host-${suffix}.test`,
      classroomId: org.classroomId,
      lastSeen: new Date('2026-12-20T10:00:00Z'),
    });
    await openpathDb.insert(openpathSchema.machineExemptions).values({
      id: `exemption_${suffix}`,
      machineId: `machine_${suffix}`,
      classroomId: org.classroomId,
      scheduleId: schedule.id,
      source: 'schedule',
      groupId: org.groupId,
      createdBy: org.teacherId,
      expiresAt: new Date('2027-06-01T00:00:00Z'),
    });
  }

  return org;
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
    const tracked = beforeRows.filter((row) => rowContainsAny(row, markers));
    if (tracked.length === 0) continue;
    const afterRows = after.get(table) ?? [];
    const counts = new Map<string, number>();
    for (const row of afterRows) counts.set(row, (counts.get(row) ?? 0) + 1);
    const needed = new Map<string, number>();
    for (const row of tracked) needed.set(row, (needed.get(row) ?? 0) + 1);
    for (const [row, count] of needed) {
      assert.ok(
        (counts.get(row) ?? 0) >= count,
        `${label}: table ${table} changed or lost a tracked row\nbefore: ${row}`
      );
    }
  }
}

function assertOnlyMarkedRowsChangedOrRemoved(
  before: Map<string, string[]>,
  after: Map<string, string[]>,
  markers: readonly string[],
  label: string
): void {
  const tables = new Set([...before.keys(), ...after.keys()]);
  for (const table of tables) {
    const beforeRows = before.get(table) ?? [];
    const afterRows = after.get(table) ?? [];
    const beforeCounts = new Map<string, number>();
    const afterCounts = new Map<string, number>();
    for (const row of beforeRows) beforeCounts.set(row, (beforeCounts.get(row) ?? 0) + 1);
    for (const row of afterRows) afterCounts.set(row, (afterCounts.get(row) ?? 0) + 1);
    for (const [row, count] of beforeCounts) {
      const remaining = afterCounts.get(row) ?? 0;
      if (count > remaining) {
        assert.ok(
          rowContainsAny(row, markers),
          `${label}: unmarked row disappeared or changed in ${table}: ${row}`
        );
      }
    }
    for (const [row, count] of afterCounts) {
      const previous = beforeCounts.get(row) ?? 0;
      if (count > previous) {
        assert.ok(
          table === 'cp_mutation_operations' &&
            row.includes('"operation_type":"organizations.delete"'),
          `${label}: unexpected new row in ${table}: ${row}`
        );
      }
    }
  }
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

async function waitForBlockedQuery(
  client: pg.Client,
  pattern: string,
  expected = 1
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM pg_stat_activity
       WHERE datname = current_database()
         AND pid <> pg_backend_pid()
         AND state = 'active'
         AND wait_event_type = 'Lock'
         AND query ILIKE $1
         AND query NOT ILIKE '%pg_stat_activity%'`,
      [pattern]
    );
    if (Number(result.rows[0]?.count ?? 0) >= expected) return;
    await delay(25);
  }
  const debug = await client.query(
    `SELECT pid, state, wait_event_type, wait_event, left(query, 160) AS query
     FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`
  );
  throw new Error(
    `Timed out waiting for blocked query matching ${pattern}: ${JSON.stringify(debug.rows)}`
  );
}

async function waitForTransactionLockWait(client: pg.Client): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM pg_stat_activity
       WHERE datname = current_database()
         AND pid <> pg_backend_pid()
         AND wait_event_type = 'Lock'
         AND wait_event = 'transactionid'`
    );
    if (Number(result.rows[0]?.count ?? 0) >= 1) return;
    await delay(25);
  }
  throw new Error('Timed out waiting for a transaction lock wait');
}

after(async () => {
  await resetDb().catch(() => undefined);
  await closeConnection();
});

void describe('privacy organization deletion integration', { concurrency: 1 }, () => {
  test('deletes one similar organization with no trace and leaves the other row-for-row identical', async () => {
    await cleanDb();
    const orgA = await seedFullOrg('a');
    const orgB = await seedFullOrg('b', { withMachine: true });
    const extraARows = await db.execute<{ id: string }>(sql`
      SELECT id::text AS id FROM windows_offline_download_refs
      WHERE classroom_id = ${orgA.classroomId}
      UNION ALL
      SELECT l.id::text AS id
      FROM windows_offline_download_transfer_leases l
      JOIN windows_offline_download_refs r ON r.id = l.download_ref_id
      WHERE r.classroom_id = ${orgA.classroomId}
    `);
    const extraAMarkers = extraARows.rows.map((row) => row.id);

    const before = await snapshotAllRows();
    const bMarkers = markersOf(
      `"${orgB.organizationId}"`,
      `"${orgB.adminId}"`,
      `"${orgB.teacherId}"`,
      `"${orgB.groupId}"`,
      `"${orgB.classroomId}"`,
      `"${orgB.ruleId}"`,
      `"req_b"`,
      `"appreq_b"`,
      `"approved_b"`,
      `"inv_b"`,
      `"audit_b"`,
      `"op_b"`,
      `"manual_b"`,
      `"checkout_b"`,
      `"machine_b"`,
      `"exemption_b"`,
      `"push_b"`,
      `"waiter_b"`,
      orgB.adminEmail,
      orgB.teacherEmail,
      orgB.name,
      `host-b.test`
    );

    const preview = await previewOrganizationDeletion(orgA.organizationId);
    assert.strictEqual(preview.name, orgA.name);
    assert.deepStrictEqual(preview.reasons, []);
    assert.deepStrictEqual(preview.counts, {
      users: 2,
      people: 2,
      classrooms: 1,
      groups: 1,
      rules: 1,
      machines: 0,
      requests: 1,
      schedules: 1,
      invitations: 1,
    });

    const receipt = await deleteOrganization({
      organizationId: orgA.organizationId,
      confirmationName: orgA.name,
      actedBy: 'platform_operator',
    });

    assert.strictEqual(receipt.organizationId, orgA.organizationId);
    assert.deepStrictEqual(receipt.userIds, [orgA.adminId, orgA.teacherId].sort());
    assert.deepStrictEqual(receipt.classroomIds, [orgA.classroomId]);
    assert.deepStrictEqual(receipt.groupIds, [orgA.groupId]);
    assert.strictEqual(receipt.counts.users, 2);
    assert.strictEqual(receipt.counts.classrooms, 1);
    assert.strictEqual(receipt.counts.groups, 1);
    assert.strictEqual(receipt.counts.rules, 1);
    assert.strictEqual(receipt.counts.requests, 1);
    assert.strictEqual(receipt.counts.schedules, 1);
    assert.strictEqual(receipt.counts.appRequests, 1);
    assert.strictEqual(receipt.counts.approvedApps, 1);
    assert.strictEqual(receipt.counts.invitations, 1);
    assert.strictEqual(receipt.counts.favorites, 1);
    assert.strictEqual(receipt.counts.enrollmentPins, 1);
    assert.strictEqual(receipt.counts.downloadRefs, 1);
    assert.strictEqual(receipt.counts.downloadLeases, 1);
    assert.strictEqual(receipt.counts.healthReports, 1);
    assert.strictEqual(receipt.counts.userStatuses, 3);

    const notes = await db
      .select()
      .from(schema.cpMutationOperations)
      .where(
        and(
          eq(schema.cpMutationOperations.operationType, ORGANIZATION_DELETE_OPERATION_TYPE),
          eq(schema.cpMutationOperations.idempotencyKey, orgA.organizationId)
        )
      );
    assert.strictEqual(notes.length, 1);
    const note = notes[0]!;
    assert.strictEqual(note.organizationId, null);
    assert.strictEqual(note.status, 'completed');
    assert.deepStrictEqual(Object.keys(note.metadata).sort(), [
      'classroomIds',
      'deletedAt',
      'groupIds',
      'organizationId',
      'userIds',
    ]);

    const repeated = await deleteOrganization({
      organizationId: orgA.organizationId,
      confirmationName: orgA.name,
      actedBy: 'platform_operator',
    });
    assert.deepStrictEqual(repeated, receipt);
    const notesAfterRepeat = await db
      .select()
      .from(schema.cpMutationOperations)
      .where(
        and(
          eq(schema.cpMutationOperations.operationType, ORGANIZATION_DELETE_OPERATION_TYPE),
          eq(schema.cpMutationOperations.idempotencyKey, orgA.organizationId)
        )
      );
    assert.strictEqual(notesAfterRepeat.length, 1);

    const noteRow = JSON.stringify(note);
    for (const forbidden of [
      orgA.name,
      orgA.adminName,
      orgA.teacherName,
      orgA.adminEmail,
      orgA.teacherEmail,
      orgA.groupName,
      orgA.classroomName,
      orgA.ruleValue,
      'host-a.test',
      'host-a-app.test',
    ]) {
      assert.equal(
        noteRow.toLowerCase().includes(forbidden.toLowerCase()),
        false,
        `deletion note must not contain ${forbidden}`
      );
    }

    const markers = markersOf(
      orgA.organizationId,
      orgA.name,
      orgA.adminId,
      orgA.teacherId,
      orgA.adminEmail,
      orgA.teacherEmail,
      orgA.adminName,
      orgA.teacherName,
      orgA.groupId,
      orgA.groupName,
      orgA.classroomId,
      orgA.classroomName,
      orgA.ruleId,
      orgA.ruleValue,
      'req_a',
      'requested-a.example',
      'appreq_a',
      'approved_a',
      'inv_a',
      'invited-a@',
      'audit_a',
      'op_a',
      'manual_a',
      'checkout_a',
      'push_a',
      'host-a.test',
      'host-a-app.test',
      'HOST-a-APP.TEST',
      ...extraAMarkers
    );
    for (const marker of markers) {
      const hits = await scanTextValue(marker);
      const unexpected = hits.filter((hit) => {
        if (hit.table !== 'cp_mutation_operations') return true;
        // The note row is the only row allowed to keep deleted identifiers.
        return !hit.row.includes('"operation_type":"organizations.delete"');
      });
      assert.deepStrictEqual(
        unexpected,
        [],
        `deleted marker ${marker} still appears outside the deletion note: ${JSON.stringify(
          unexpected.slice(0, 5),
          null,
          2
        )}`
      );
    }

    const after = await snapshotAllRows();
    assertRowsPreserved(before, after, bMarkers, 'other organization');
    assertOnlyMarkedRowsChangedOrRemoved(
      before,
      after,
      markers,
      'organization deletion must only remove marked rows and add the note'
    );

    const waiterA = await openpathDb
      .select({ id: openpathSchema.users.id })
      .from(openpathSchema.users)
      .where(eq(openpathSchema.users.id, 'waiter_a'));
    assert.strictEqual(waiterA.length, 1, 'waiting user keeps the account');
    const waiterStatus = await db
      .select()
      .from(schema.cpUserStatus)
      .where(eq(schema.cpUserStatus.userId, 'waiter_a'));
    assert.strictEqual(waiterStatus.length, 0, 'waiting row for the deleted organization is gone');
    const waiterB = await db
      .select()
      .from(schema.cpUserStatus)
      .where(eq(schema.cpUserStatus.userId, 'waiter_b'));
    assert.strictEqual(waiterB.length, 1);
  });

  test('does not delete or export billing rows that belong to another organization', async () => {
    await cleanDb();
    const orgA = await seedBaseOrg('bill_a');
    const orgB = await seedBaseOrg('bill_b');

    await db.insert(schema.cpBillingManualRequests).values({
      id: 'manual_b',
      userId: orgA.adminId,
      organizationId: orgB.organizationId,
      organizationName: orgB.name,
      kind: 'annual',
      classrooms: 5,
      status: 'approved',
    });
    await db.insert(schema.cpBillingCheckoutIntents).values({
      id: 'checkout_b',
      userId: orgA.adminId,
      organizationId: orgB.organizationId,
      organizationName: orgB.name,
      kind: 'annual',
      status: 'pending',
      classrooms: 5,
    });
    await db.insert(schema.cpBillingAuditEvents).values([
      {
        id: 'bill_audit_b_org',
        organizationId: orgB.organizationId,
        actorType: 'platform_admin',
        actorId: 'platform_operator',
        action: 'manual-request.approved',
        targetType: 'billing_manual_request',
        targetId: 'manual_b',
        metadata: { kind: 'annual' },
      },
      {
        id: 'bill_audit_b_null',
        organizationId: null,
        actorType: 'user',
        actorId: orgA.adminId,
        action: 'checkout.created',
        targetType: 'billing_checkout_intent',
        targetId: 'checkout_b',
        metadata: { kind: 'annual' },
      },
    ]);
    await db.insert(schema.cpBillingManualRequests).values({
      id: 'manual_a',
      userId: orgA.adminId,
      organizationId: orgA.organizationId,
      organizationName: orgA.name,
      kind: 'annual',
      classrooms: 2,
      status: 'approved',
    });
    await db.insert(schema.cpBillingCheckoutIntents).values({
      id: 'checkout_a',
      userId: orgA.adminId,
      organizationId: orgA.organizationId,
      organizationName: orgA.name,
      kind: 'annual',
      status: 'pending',
      classrooms: 2,
    });

    const bMarkers = markersOf(
      `"${orgB.organizationId}"`,
      `"${orgB.adminId}"`,
      `"manual_b"`,
      `"checkout_b"`,
      `"bill_audit_b_org"`,
      `"bill_audit_b_null"`,
      orgB.name,
      orgB.adminEmail
    );
    const before = await snapshotAllRows();

    const exported = await exportOrganization({
      organizationId: orgA.organizationId,
      actedBy: 'platform_operator',
    });
    const exportedJson = JSON.stringify(exported);
    assert.deepStrictEqual(
      exported.signupRequests.map((request) => request.id),
      ['manual_a']
    );
    for (const marker of bMarkers) {
      assert.equal(
        exportedJson.includes(marker),
        false,
        `export of A must not mention B value ${marker}`
      );
    }

    await deleteOrganization({
      organizationId: orgA.organizationId,
      confirmationName: orgA.name,
      actedBy: 'platform_operator',
    });

    const after = await snapshotAllRows();
    assertRowsPreserved(before, after, bMarkers, 'billing rows of the other organization');
    const remainingBManual = await db
      .select()
      .from(schema.cpBillingManualRequests)
      .where(eq(schema.cpBillingManualRequests.id, 'manual_b'));
    assert.strictEqual(remainingBManual.length, 1);
    const remainingBCheckout = await db
      .select()
      .from(schema.cpBillingCheckoutIntents)
      .where(eq(schema.cpBillingCheckoutIntents.id, 'checkout_b'));
    assert.strictEqual(remainingBCheckout.length, 1);
    const remainingBAudit = await db
      .select()
      .from(schema.cpBillingAuditEvents)
      .where(sql`${schema.cpBillingAuditEvents.id} IN ('bill_audit_b_org', 'bill_audit_b_null')`);
    assert.strictEqual(remainingBAudit.length, 2);
  });

  test('search finds organizations by exact id, including hidden test organizations', async () => {
    await cleanDb();
    await db.insert(schema.cpOrganizations).values([
      {
        id: 'org_hidden_id_test',
        name: '[client-canary] Oculto',
        createdBy: 'creator_hidden',
      },
      {
        id: 'org_visible_for_search',
        name: 'Instituto Norte',
        createdBy: 'creator_visible',
      },
    ]);

    const byHiddenId = await searchOrganizations({ query: 'org_hidden_id_test' });
    assert.deepStrictEqual(
      byHiddenId.map((row) => row.id),
      ['org_hidden_id_test']
    );
    const byVisibleId = await searchOrganizations({ query: 'org_visible_for_search' });
    assert.deepStrictEqual(
      byVisibleId.map((row) => row.id),
      ['org_visible_for_search']
    );
    const byName = await searchOrganizations({ query: 'Instituto' });
    assert.deepStrictEqual(
      byName.map((row) => row.id),
      ['org_visible_for_search']
    );
    const hiddenByPartialId = await searchOrganizations({ query: 'org_hidden' });
    assert.deepStrictEqual(hiddenByPartialId, []);
  });

  test('rejects similar names with differences in case, spacing or accents without changing anything', async () => {
    await cleanDb();
    const org = await seedBaseOrg('name', { orgName: 'Colegio Águila' });
    const before = await snapshotAllRows();

    for (const wrong of [
      'colegio águila',
      'COLEGIO ÁGUILA',
      'Colegio  Águila',
      ' Colegio Águila',
      'Colegio Águila ',
      'Colegio Aguila',
      'Colegio Águila\n',
    ]) {
      await expectReason(
        deleteOrganization({
          organizationId: org.organizationId,
          confirmationName: wrong,
          actedBy: 'platform_operator',
        }),
        'organization_confirmation_name_mismatch'
      );
    }

    const after = await snapshotAllRows();
    assertSnapshotsEqual(before, after, 'name mismatch');
  });

  test('refuses every blocking case with its own reason and leaves the database unchanged', async () => {
    const cases: Array<{
      reason: string;
      seed: (org: SeededOrg, orgB: SeededOrg) => Promise<void>;
    }> = [
      {
        reason: 'organization_has_machines',
        seed: async (org) => {
          await openpathDb.insert(openpathSchema.machines).values({
            id: 'block_machine',
            hostname: 'block-machine.test',
            classroomId: org.classroomId,
          });
        },
      },
      {
        reason: 'organization_has_stripe_billing',
        seed: async (org) => {
          await db
            .update(schema.cpOrganizationEntitlements)
            .set({ stripeCustomerId: 'cus_block' })
            .where(eq(schema.cpOrganizationEntitlements.organizationId, org.organizationId));
        },
      },
      {
        reason: 'organization_has_stripe_billing',
        seed: async (org) => {
          await db.insert(schema.cpBillingCheckoutIntents).values({
            id: 'checkout_block',
            userId: org.adminId,
            organizationId: org.organizationId,
            organizationName: org.name,
            kind: 'annual',
            status: 'pending',
            classrooms: 1,
            stripePaymentIntentId: 'pi_block',
          });
        },
      },
      {
        reason: 'organization_classroom_shared',
        seed: async (org, orgB) => {
          await db.insert(schema.cpOrganizationClassrooms).values({
            id: 'shared_class_link',
            organizationId: orgB.organizationId,
            classroomId: org.classroomId,
          });
        },
      },
      {
        reason: 'organization_group_shared',
        seed: async (org, orgB) => {
          await db.insert(schema.cpOrganizationGroups).values({
            id: 'shared_group_link',
            organizationId: orgB.organizationId,
            groupId: org.groupId,
            publicName: 'shared-group-name',
            visibility: 'private',
          });
        },
      },
      {
        reason: 'organization_group_used_by_foreign_classroom',
        seed: async (org, orgB) => {
          await openpathDb.insert(openpathSchema.classrooms).values({
            id: 'foreign_class',
            name: 'foreign-class',
            displayName: 'Foreign Class',
            defaultGroupId: org.groupId,
            activeGroupId: null,
            activeUnrestricted: false,
          });
          await db.insert(schema.cpOrganizationClassrooms).values({
            id: 'foreign_class_link',
            organizationId: orgB.organizationId,
            classroomId: 'foreign_class',
          });
        },
      },
      {
        reason: 'organization_group_used_by_schedule',
        seed: async (org, orgB) => {
          await openpathDb.insert(openpathSchema.classrooms).values({
            id: 'foreign_schedule_class',
            name: 'foreign-schedule-class',
            displayName: 'Foreign Schedule Class',
            defaultGroupId: null,
            activeGroupId: null,
            activeUnrestricted: false,
          });
          await db.insert(schema.cpOrganizationClassrooms).values({
            id: 'foreign_schedule_class_link',
            organizationId: orgB.organizationId,
            classroomId: 'foreign_schedule_class',
          });
          await openpathDb.insert(openpathSchema.schedules).values({
            classroomId: 'foreign_schedule_class',
            teacherId: orgB.teacherId,
            groupId: org.groupId,
            dayOfWeek: 1,
            startTime: '09:00:00',
            endTime: '10:00:00',
            recurrence: 'weekly',
          });
        },
      },
      {
        reason: 'organization_group_used_by_exemption',
        seed: async (org, orgB) => {
          await openpathDb.insert(openpathSchema.classrooms).values({
            id: 'foreign_exemption_class',
            name: 'foreign-exemption-class',
            displayName: 'Foreign Exemption Class',
            defaultGroupId: null,
            activeGroupId: null,
            activeUnrestricted: false,
          });
          await db.insert(schema.cpOrganizationClassrooms).values({
            id: 'foreign_exemption_class_link',
            organizationId: orgB.organizationId,
            classroomId: 'foreign_exemption_class',
          });
          await openpathDb.insert(openpathSchema.machines).values({
            id: 'foreign_machine',
            hostname: 'foreign-machine.test',
            classroomId: 'foreign_exemption_class',
          });
          await openpathDb.insert(openpathSchema.machineExemptions).values({
            id: 'foreign_exemption',
            machineId: 'foreign_machine',
            classroomId: 'foreign_exemption_class',
            source: 'operational',
            groupId: org.groupId,
            expiresAt: new Date('2027-06-01T00:00:00Z'),
          });
        },
      },
      {
        reason: 'organization_group_used_by_foreign_role',
        seed: async (org, orgB) => {
          await openpathDb
            .update(openpathSchema.roles)
            .set({ groupIds: [orgB.groupId, org.groupId] })
            .where(eq(openpathSchema.roles.id, `role_${orgB.teacherId}`));
          await openpathDb.insert(openpathSchema.roleGroups).values({
            roleId: `role_${orgB.teacherId}`,
            groupId: org.groupId,
          });
        },
      },
      {
        reason: 'organization_group_used_by_foreign_push',
        seed: async (org, orgB) => {
          await openpathDb.insert(openpathSchema.pushSubscriptions).values({
            id: 'foreign_push',
            userId: orgB.teacherId,
            groupIds: [org.groupId],
            endpoint: 'https://foreign-push.test/endpoint',
            p256dh: 'foreign-p256dh',
            auth: 'foreign-auth',
          });
        },
      },
      {
        reason: 'foreign_rule_bound_to_classroom',
        seed: async (org, orgB) => {
          await openpathDb.insert(openpathSchema.whitelistGroups).values({
            id: 'foreign_group',
            name: 'foreign-group',
            displayName: 'Foreign Group',
          });
          await db.insert(schema.cpOrganizationGroups).values({
            id: 'foreign_group_link',
            organizationId: orgB.organizationId,
            groupId: 'foreign_group',
            publicName: 'foreign-group',
            visibility: 'private',
          });
          await openpathDb.insert(openpathSchema.whitelistRules).values({
            id: 'foreign_rule',
            groupId: 'foreign_group',
            type: 'whitelist',
            value: 'foreign.example',
            boundClassroomId: org.classroomId,
          });
        },
      },
      {
        reason: 'organization_group_bound_outside',
        seed: async (org, orgB) => {
          await openpathDb.insert(openpathSchema.classrooms).values({
            id: 'foreign_bound_class',
            name: 'foreign-bound-class',
            displayName: 'Foreign Bound Class',
            defaultGroupId: null,
            activeGroupId: null,
            activeUnrestricted: false,
          });
          await db.insert(schema.cpOrganizationClassrooms).values({
            id: 'foreign_bound_class_link',
            organizationId: orgB.organizationId,
            classroomId: 'foreign_bound_class',
          });
          await openpathDb.insert(openpathSchema.whitelistRules).values({
            id: 'bound_outside_rule',
            groupId: org.groupId,
            type: 'whitelist',
            value: 'bound-outside.example',
            boundClassroomId: 'foreign_bound_class',
          });
        },
      },
    ];

    for (const [index, testCase] of cases.entries()) {
      await cleanDb();
      const org = await seedBaseOrg('block');
      const orgB = await seedBaseOrg('other');
      await testCase.seed(org, orgB);
      const before = await snapshotAllRows();

      const preview = await previewOrganizationDeletion(org.organizationId);
      assert.ok(
        preview.reasons.includes(testCase.reason as never),
        `case ${index}: expected ${testCase.reason} in preview, got ${preview.reasons.join(', ')}`
      );
      assert.strictEqual(preview.canDelete, false);

      await expectReason(
        deleteOrganization({
          organizationId: org.organizationId,
          confirmationName: org.name,
          actedBy: 'platform_operator',
        }),
        testCase.reason
      );

      const after = await snapshotAllRows();
      assertSnapshotsEqual(before, after, `blocker ${testCase.reason}`);
    }
  });

  test('rolls back everything when a mid-deletion failure happens', async () => {
    await cleanDb();
    const org = await seedFullOrg('fail');
    const before = await snapshotAllRows();
    const client = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await client.connect();
    try {
      await client.query(`
        CREATE OR REPLACE FUNCTION privacy_test_fail_org_delete() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'forced organization deletion failure';
        END;
        $$ LANGUAGE plpgsql;
      `);
      await client.query(`
        DROP TRIGGER IF EXISTS privacy_test_fail_org_delete_trigger ON whitelist_groups;
        CREATE TRIGGER privacy_test_fail_org_delete_trigger
          BEFORE DELETE ON whitelist_groups
          FOR EACH ROW EXECUTE FUNCTION privacy_test_fail_org_delete();
      `);

      await assert.rejects(
        deleteOrganization({
          organizationId: org.organizationId,
          confirmationName: org.name,
          actedBy: 'platform_operator',
        }),
        (error: unknown) => {
          const text = `${error instanceof Error ? error.message : String(error)} ${
            error instanceof Error && 'cause' in error
              ? String((error as { cause?: unknown }).cause)
              : ''
          }`;
          assert.match(text, /forced organization deletion failure/);
          return true;
        }
      );
    } finally {
      await client.query(
        'DROP TRIGGER IF EXISTS privacy_test_fail_org_delete_trigger ON whitelist_groups'
      );
      await client.query('DROP FUNCTION IF EXISTS privacy_test_fail_org_delete()');
      await client.end();
    }

    const after = await snapshotAllRows();
    assertSnapshotsEqual(before, after, 'rolled back deletion');
  });

  test('keeps a platform administrator account and removes only its membership and role', async () => {
    await cleanDb();
    const previous = process.env.CP_PLATFORM_ADMIN_EMAILS;
    process.env.CP_PLATFORM_ADMIN_EMAILS = 'platform.member@colegio-pa.test';
    try {
      const org = await seedFullOrg('pa');
      await db
        .update(schema.cpMemberships)
        .set({ role: 'admin' })
        .where(eq(schema.cpMemberships.userId, org.adminId));
      await openpathDb
        .update(openpathSchema.users)
        .set({ email: 'platform.member@colegio-pa.test' })
        .where(eq(openpathSchema.users.id, org.adminId));
      await db
        .update(schema.cpMemberships)
        .set({ role: 'teacher' })
        .where(eq(schema.cpMemberships.userId, org.teacherId));
      await openpathDb.insert(openpathSchema.pushSubscriptions).values({
        id: 'push_platform_member',
        userId: org.adminId,
        groupIds: [org.groupId],
        endpoint: 'https://push-platform-member.test/endpoint',
        p256dh: 'platform-p256dh',
        auth: 'platform-auth',
      });

      const receipt = await deleteOrganization({
        organizationId: org.organizationId,
        confirmationName: org.name,
        actedBy: 'platform_operator',
      });
      assert.strictEqual(receipt.counts.users, 1, 'only the non-platform account is deleted');
      assert.deepStrictEqual(receipt.userIds, [org.teacherId]);
      const platformDeleteNote = await db
        .select()
        .from(schema.cpMutationOperations)
        .where(
          and(
            eq(schema.cpMutationOperations.operationType, ORGANIZATION_DELETE_OPERATION_TYPE),
            eq(schema.cpMutationOperations.idempotencyKey, org.organizationId)
          )
        );
      assert.deepStrictEqual(platformDeleteNote[0]?.metadata.userIds, [org.teacherId]);

      const platformUser = await openpathDb
        .select({ id: openpathSchema.users.id, email: openpathSchema.users.email })
        .from(openpathSchema.users)
        .where(eq(openpathSchema.users.id, org.adminId));
      assert.strictEqual(platformUser.length, 1);
      assert.strictEqual(platformUser[0]?.email, 'platform.member@colegio-pa.test');

      const platformMemberships = await db
        .select()
        .from(schema.cpMemberships)
        .where(eq(schema.cpMemberships.userId, org.adminId));
      assert.strictEqual(platformMemberships.length, 0);
      const platformRoles = await openpathDb
        .select()
        .from(openpathSchema.roles)
        .where(eq(openpathSchema.roles.userId, org.adminId));
      assert.strictEqual(platformRoles.length, 0);
      const platformTerms = await db
        .select()
        .from(schema.cpTermsAcceptance)
        .where(eq(schema.cpTermsAcceptance.userId, org.adminId));
      assert.strictEqual(platformTerms.length, 1, 'terms acceptance stays with the kept account');
      const platformPush = await openpathDb
        .select()
        .from(openpathSchema.pushSubscriptions)
        .where(eq(openpathSchema.pushSubscriptions.userId, org.adminId));
      assert.strictEqual(platformPush.length, 1);
      assert.deepStrictEqual(platformPush[0]?.groupIds, []);

      const teacher = await openpathDb
        .select()
        .from(openpathSchema.users)
        .where(eq(openpathSchema.users.id, org.teacherId));
      assert.strictEqual(teacher.length, 0);

      const status = await getOnboardingStatus(org.adminId);
      assert.strictEqual(status.platformAdmin, true);
      assert.strictEqual(status.hasMembership, false);
    } finally {
      if (previous === undefined) delete process.env.CP_PLATFORM_ADMIN_EMAILS;
      else process.env.CP_PLATFORM_ADMIN_EMAILS = previous;
    }
  });

  test('races: concurrent machine enrollment and invitation acceptance serialize safely', async () => {
    const client = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await client.connect();
    try {
      // Machine enrollment starts inside an open transaction before deletion locks the classroom.
      await cleanDb();
      const org = await seedBaseOrg('race_machine');
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO machines (id, hostname, classroom_id) VALUES ('race_machine', 'race-machine.test', $1)`,
        [org.classroomId]
      );
      const deletion = deleteOrganization({
        organizationId: org.organizationId,
        confirmationName: org.name,
        actedBy: 'platform_operator',
      });
      await waitForTransactionLockWait(client);
      await client.query('COMMIT');
      await expectReason(deletion, 'organization_has_machines');
      const machine = await openpathDb
        .select()
        .from(openpathSchema.machines)
        .where(eq(openpathSchema.machines.id, 'race_machine'));
      assert.strictEqual(machine.length, 1);
      const orgRow = await db
        .select()
        .from(schema.cpOrganizations)
        .where(eq(schema.cpOrganizations.id, org.organizationId));
      assert.strictEqual(orgRow.length, 1);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end();
    }
  });

  test('races: invitation acceptance cannot add a member while deletion holds the organization lock', async () => {
    await cleanDb();
    const org = await seedBaseOrg('race_invite');
    await insertUser({
      id: 'race_invitee',
      email: 'race-invitee@race.test',
      name: 'Race Invitee',
    });
    await db.insert(schema.cpInvitations).values({
      id: 'race_invite',
      organizationId: org.organizationId,
      email: 'race-invitee@race.test',
      name: 'Race Invitee',
      role: 'teacher',
      tokenHash: 'race-invite-hash',
      invitedBy: org.adminId,
      expiresAt: new Date('2027-06-01T00:00:00Z'),
    });

    const blocker = new pg.Client({ connectionString: resolveDatabaseUrl(process.env) });
    await blocker.connect();
    const lockKey = 875421;
    try {
      await blocker.query(`
        CREATE OR REPLACE FUNCTION privacy_test_pause_group_delete() RETURNS trigger AS $$
        BEGIN
          PERFORM pg_advisory_xact_lock(${lockKey}::bigint);
          RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await blocker.query(`
        DROP TRIGGER IF EXISTS privacy_test_pause_group_delete_trigger ON whitelist_groups;
        CREATE TRIGGER privacy_test_pause_group_delete_trigger
          BEFORE DELETE ON whitelist_groups
          FOR EACH ROW EXECUTE FUNCTION privacy_test_pause_group_delete();
      `);
      await blocker.query('SELECT pg_advisory_lock($1)', [lockKey]);

      const deletion = deleteOrganization({
        organizationId: org.organizationId,
        confirmationName: org.name,
        actedBy: 'platform_operator',
      });

      // Wait until deletion is blocked in the trigger, after locking the
      // organization and its memberships.
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const result = await blocker.query<{ count: number }>(
          `SELECT count(*)::int AS count
           FROM pg_stat_activity
           WHERE datname = current_database()
             AND pid <> pg_backend_pid()
             AND state = 'active'
             AND wait_event_type = 'Lock'
             AND query ILIKE '%whitelist_groups%'`
        );
        if (Number(result.rows[0]?.count ?? 0) >= 1) break;
        if (attempt === 199) throw new Error('deletion did not block at trigger');
        await delay(25);
      }

      let acceptanceSettled = false;
      const acceptance = acceptOrganizationInvitation({
        invitationId: 'race_invite',
        organizationId: org.organizationId,
        userId: 'race_invitee',
        invitedBy: org.adminId,
        role: 'teacher',
      }).then(
        () => {
          acceptanceSettled = true;
        },
        (error: unknown) => {
          acceptanceSettled = true;
          throw error;
        }
      );
      await delay(100);
      assert.strictEqual(acceptanceSettled, false, 'acceptance must wait for the deletion lock');

      await blocker.query('SELECT pg_advisory_unlock($1)', [lockKey]);
      await deletion;
      await assert.rejects(acceptance);

      const memberships = await db
        .select()
        .from(schema.cpMemberships)
        .where(eq(schema.cpMemberships.userId, 'race_invitee'));
      assert.strictEqual(memberships.length, 0);
      const invitations = await db
        .select()
        .from(schema.cpInvitations)
        .where(eq(schema.cpInvitations.id, 'race_invite'));
      assert.strictEqual(invitations.length, 0);
      const invitee = await openpathDb
        .select()
        .from(openpathSchema.users)
        .where(eq(openpathSchema.users.id, 'race_invitee'));
      assert.strictEqual(invitee.length, 1);
    } finally {
      await blocker.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
      await blocker
        .query('DROP TRIGGER IF EXISTS privacy_test_pause_group_delete_trigger ON whitelist_groups')
        .catch(() => undefined);
      await blocker
        .query('DROP FUNCTION IF EXISTS privacy_test_pause_group_delete()')
        .catch(() => undefined);
      await blocker.end();
    }
  });

  test('races: two simultaneous deletions both succeed with the same receipt and a single note', async () => {
    await cleanDb();
    const org = await seedBaseOrg('race_delete');
    const [first, second] = await Promise.all([
      deleteOrganization({
        organizationId: org.organizationId,
        confirmationName: org.name,
        actedBy: 'platform_operator',
        now: new Date('2027-02-01T00:00:00.000Z'),
      }),
      deleteOrganization({
        organizationId: org.organizationId,
        confirmationName: org.name,
        actedBy: 'platform_operator',
        now: new Date('2027-02-01T00:00:00.000Z'),
      }),
    ]);
    assert.deepStrictEqual(first, second);
    const notes = await db
      .select()
      .from(schema.cpMutationOperations)
      .where(
        and(
          eq(schema.cpMutationOperations.operationType, ORGANIZATION_DELETE_OPERATION_TYPE),
          eq(schema.cpMutationOperations.idempotencyKey, org.organizationId)
        )
      );
    assert.strictEqual(notes.length, 1);
  });

  test('canary cleanup constant is the explicit cutoff for pre-existing organizations', () => {
    assert.strictEqual(CANARY_CLEANUP_SINCE.toISOString(), '2027-01-02T00:00:00.000Z');
  });
});
