import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';

import { closeConnection, db, schema } from '../../src/db/index.js';
import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import { readReason } from '../../src/openpath/request-log.js';
import { exportOrganization } from '../../src/services/privacy/organization-export.service.js';
import { resetDb } from '../test-db.js';

async function cleanDb(): Promise<void> {
  await resetDb();
  await db.execute(
    sql.raw(
      `TRUNCATE TABLE "health_reports", "removed_machine_tokens", "windows_offline_download_refs", "windows_offline_download_transfer_leases", "classroom_enrollment_pins", "agent_releases", "api_tokens", "tokens", "settings", "dashboard_users" CASCADE`
    )
  );
}

const SECRET_A = {
  password: 'sentinel-password-a',
  google: 'sentinel-google-a',
  invitationToken: 'sentinel-invitation-token-a',
  machineDownloadToken: 'sentinel-machine-token-a',
  pushEndpoint: 'https://sentinel-push-a.invalid',
  pushP256dh: 'sentinel-p256dh-a',
  pushAuth: 'sentinel-push-auth-a',
  apiToken: 'sentinel-api-token-a',
  refreshToken: 'sentinel-refresh-token-a',
  resetToken: 'sentinel-reset-token-a',
  verifyToken: 'sentinel-verify-token-a',
  pinHmac: 'sentinel-pin-hmac-a',
  pinCipher: 'sentinel-pin-cipher-a',
  stripeCustomer: 'sentinel-stripe-customer-a',
  stripeSubscription: 'sentinel-stripe-subscription-a',
  stripeSession: 'sentinel-stripe-session-a',
  stripePayment: 'sentinel-stripe-payment-a',
  auditToken: 'sentinel-audit-token-a',
};

async function seedOrganization(suffix: 'a' | 'b'): Promise<void> {
  const orgId = `org_exp_${suffix}`;
  const adminId = `admin_exp_${suffix}`;
  const teacherId = `teacher_exp_${suffix}`;
  const outsiderId = `outsider_exp_${suffix}`;
  const groupId = `group_exp_${suffix}`;
  const classroomId = `class_exp_${suffix}`;
  const hostname = `host-exp-${suffix}.test`;
  const secrets = suffix === 'a' ? SECRET_A : null;

  await openpathDb.insert(openpathSchema.users).values([
    {
      id: adminId,
      email: `admin.${suffix}@org-${suffix}.test`,
      name: `Admin ${suffix.toUpperCase()}`,
      passwordHash: secrets?.password ?? 'hash-b',
      googleId: secrets?.google ?? null,
    },
    {
      id: teacherId,
      email: `teacher.${suffix}@org-${suffix}.test`,
      name: `Teacher ${suffix.toUpperCase()}`,
      passwordHash: 'hash-b',
    },
    {
      id: outsiderId,
      email: `outsider.${suffix}@org-${suffix}.test`,
      name: `Outsider ${suffix.toUpperCase()}`,
      passwordHash: 'hash-b',
    },
  ]);
  await db.insert(schema.cpOrganizations).values({
    id: orgId,
    name: `Centro Export ${suffix.toUpperCase()}`,
    createdBy: adminId,
  });
  await db.insert(schema.cpMemberships).values([
    {
      id: `mem_admin_${suffix}`,
      userId: adminId,
      organizationId: orgId,
      role: 'admin',
      invitedBy: adminId,
    },
    {
      id: `mem_teacher_${suffix}`,
      userId: teacherId,
      organizationId: orgId,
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
    name: `group-exp-${suffix}`,
    displayName: `Group Export ${suffix.toUpperCase()}`,
    ownerUserId: teacherId,
  });
  await db.insert(schema.cpOrganizationGroups).values({
    id: `link_group_${suffix}`,
    organizationId: orgId,
    groupId,
    publicName: `group-exp-${suffix}`,
    visibility: 'private',
  });
  await openpathDb.insert(openpathSchema.whitelistRules).values({
    id: `rule_exp_${suffix}`,
    groupId,
    type: 'whitelist',
    value: `allowed-${suffix}.example`,
    comment: `Rule ${suffix}`,
    enabled: 1,
  });
  await openpathDb.insert(openpathSchema.classrooms).values({
    id: classroomId,
    name: `class-exp-${suffix}`,
    displayName: `Class Export ${suffix.toUpperCase()}`,
    defaultGroupId: groupId,
    activeGroupId: null,
    activeUnrestricted: false,
  });
  await db.insert(schema.cpOrganizationClassrooms).values({
    id: `link_class_${suffix}`,
    organizationId: orgId,
    classroomId,
  });
  await openpathDb.insert(openpathSchema.machines).values({
    id: `machine_exp_${suffix}`,
    hostname,
    reportedHostname: `reported-exp-${suffix}.test`,
    classroomId,
    downloadTokenHash: secrets?.machineDownloadToken ?? 'download-token-hash-b',
    lastSeen: new Date('2026-12-20T10:00:00Z'),
  });
  await openpathDb.insert(openpathSchema.schedules).values({
    classroomId,
    teacherId,
    groupId,
    dayOfWeek: 1,
    startTime: '09:00:00',
    endTime: '10:00:00',
    recurrence: 'weekly',
  });
  await openpathDb.insert(openpathSchema.requests).values({
    id: `req_exp_${suffix}`,
    domain: `requested-${suffix}.example`,
    groupId,
    status: 'approved',
    requesterEmail: `teacher.${suffix}@org-${suffix}.test`,
    machineHostname: hostname,
  });
  await openpathDb.insert(openpathSchema.classroomAppRequests).values({
    id: `appreq_exp_${suffix}`,
    classroomId,
    publisherName: `Publisher ${suffix}`,
    productName: `Product ${suffix}`,
    displayName: `Display ${suffix}`,
    sampleBinary: `sample-${suffix}.exe`,
    status: 'approved',
    machineHostnames: [hostname],
  });
  await openpathDb.insert(openpathSchema.classroomApprovedApps).values({
    id: `approved_exp_${suffix}`,
    classroomId,
    publisherName: `Publisher ${suffix}`,
    productName: `Product ${suffix}`,
    approvedBy: `Admin ${suffix.toUpperCase()}`,
    sourceRequestId: `appreq_exp_${suffix}`,
  });
  await db.insert(schema.cpInvitations).values({
    id: `inv_exp_${suffix}`,
    organizationId: orgId,
    email: `invited.${suffix}@org-${suffix}.test`,
    name: `Invited ${suffix.toUpperCase()}`,
    role: 'teacher',
    tokenHash: secrets?.invitationToken ?? 'invitation-token-hash-b',
    invitedBy: adminId,
    expiresAt: new Date('2027-06-01T00:00:00Z'),
  });
  await openpathDb.insert(openpathSchema.pushSubscriptions).values({
    id: `push_exp_${suffix}`,
    userId: teacherId,
    groupIds: [groupId],
    endpoint: secrets?.pushEndpoint ?? 'https://push-b.invalid',
    p256dh: secrets?.pushP256dh ?? 'p256dh-b',
    auth: secrets?.pushAuth ?? 'auth-b',
  });
  await db.execute(sql`
    INSERT INTO api_tokens (id, user_id, name, token_hash, last_four)
    VALUES (${`api_token_exp_${suffix}`}, ${teacherId}, 'Token', ${secrets?.apiToken ?? 'api-token-b'}, '1234')
  `);
  await db.execute(sql`
    INSERT INTO tokens (id, user_id, token_hash, expires_at)
    VALUES (${`token_exp_${suffix}`}, ${teacherId}, ${secrets?.refreshToken ?? 'refresh-token-b'}, ${new Date('2027-06-01T00:00:00Z')})
  `);
  await openpathDb.insert(openpathSchema.passwordResetTokens).values({
    id: `reset_exp_${suffix}`,
    userId: teacherId,
    tokenHash: secrets?.resetToken ?? 'reset-token-b',
    expiresAt: new Date('2027-06-01T00:00:00Z'),
  });
  await openpathDb.insert(openpathSchema.emailVerificationTokens).values({
    id: `verify_exp_${suffix}`,
    userId: teacherId,
    tokenHash: secrets?.verifyToken ?? 'verify-token-b',
    expiresAt: new Date('2027-06-01T00:00:00Z'),
  });
  await db.execute(sql`
    INSERT INTO classroom_enrollment_pins
      (classroom_id, pin_hmac, pin_ciphertext, created_by, expires_at)
    VALUES
      (${classroomId}, ${secrets?.pinHmac ?? 'pin-hmac-b'}, ${secrets?.pinCipher ?? 'pin-cipher-b'}, ${teacherId}, ${new Date('2027-06-01T00:00:00Z')})
  `);
  await db.execute(sql`
    INSERT INTO windows_offline_download_refs
      (classroom_id, classroom_name, created_by, reference_hash, artifact_file_name,
       artifact_storage_file_name, artifact_sha256, artifact_size, max_attempts, expires_at)
    VALUES
      (${classroomId}, ${`Class Export ${suffix.toUpperCase()}`}, ${teacherId}, ${`reference-hash-${suffix}`},
       'Classroom.exe', ${`stored-${suffix}.exe`}, ${`artifact-sha-${suffix}`}, 100, 3, ${new Date('2027-06-01T00:00:00Z')})
  `);
  await db.insert(schema.cpOrganizationEntitlements).values({
    organizationId: orgId,
    source: 'manual',
    status: 'active',
    productKind: 'annual',
    classroomLimit: 10,
    grantedBy: adminId,
    stripeCustomerId: secrets?.stripeCustomer ?? null,
    stripeSubscriptionId: secrets?.stripeSubscription ?? null,
    stripeCheckoutSessionId: secrets?.stripeSession ?? null,
  });
  await db.insert(schema.cpBillingCheckoutIntents).values({
    id: `checkout_exp_${suffix}`,
    userId: adminId,
    organizationId: orgId,
    organizationName: `Centro Export ${suffix.toUpperCase()}`,
    kind: 'annual',
    status: 'pending',
    classrooms: 5,
    stripeCustomerId: secrets?.stripeCustomer ?? null,
    stripeSubscriptionId: secrets?.stripeSubscription ?? null,
    stripeCheckoutSessionId: secrets?.stripeSession ?? null,
    stripePaymentIntentId: secrets?.stripePayment ?? null,
  });
  await db.insert(schema.cpBillingManualRequests).values({
    id: `signup_exp_${suffix}`,
    userId: adminId,
    organizationId: orgId,
    organizationName: `Centro Export ${suffix.toUpperCase()}`,
    kind: 'annual',
    classrooms: 5,
    status: 'approved',
    note: `Signup note ${suffix}`,
    resolutionNote: `Resolution ${suffix}`,
    reviewedBy: `platform_${suffix}`,
  });
  await db.insert(schema.cpAuditEvents).values({
    id: `audit_exp_${suffix}`,
    organizationId: orgId,
    actorUserId: adminId,
    action: 'invitation.created',
    targetType: 'invitation',
    targetId: `inv_exp_${suffix}`,
    metadata: {
      email: `invited.${suffix}@org-${suffix}.test`,
      name: `Invited ${suffix.toUpperCase()}`,
      role: 'teacher',
      token: secrets?.auditToken ?? 'audit-token-b',
    },
  });
  await db.insert(schema.cpTermsAcceptance).values({
    userId: adminId,
    termsVersion: '2026-03-09',
    acceptedAt: new Date('2026-01-02T00:00:00Z'),
  });
  await openpathDb.insert(openpathSchema.healthReports).values([
    {
      hostname: `HOST-EXP-${suffix}.TEST`,
      status: 'ok',
      version: '1.0.0',
      reportedAt: new Date('2026-12-20T10:00:00Z'),
    },
    {
      hostname: `unrelated-${suffix}.test`,
      status: 'ok',
      reportedAt: new Date('2026-12-20T10:00:00Z'),
    },
  ]);
}

after(async () => {
  await resetDb().catch(() => undefined);
  await closeConnection();
});

void describe('privacy organization export integration', { concurrency: 1 }, () => {
  test('exports only allowed columns and never leaks secrets or another organization', async () => {
    await cleanDb();
    await seedOrganization('a');
    await seedOrganization('b');

    const result = await exportOrganization({
      organizationId: 'org_exp_a',
      actedBy: 'admin_exp_a',
    });
    const json = JSON.stringify(result);

    assert.strictEqual(result.formatVersion, 1);
    assert.ok(Number.isFinite(Date.parse(result.exportedAt)));
    assert.strictEqual(result.organization.id, 'org_exp_a');
    assert.strictEqual(result.organization.name, 'Centro Export A');
    assert.deepStrictEqual(result.people.map((person) => [person.userId, person.role]).sort(), [
      ['admin_exp_a', 'admin'],
      ['teacher_exp_a', 'teacher'],
    ]);
    assert.strictEqual(result.classrooms.length, 1);
    assert.strictEqual(result.groups.length, 1);
    assert.strictEqual((result.groups[0]?.rules as unknown[]).length, 1);
    assert.strictEqual(result.machines.length, 1);
    assert.strictEqual(result.schedules.length, 1);
    assert.strictEqual(result.requests.length, 1);
    assert.strictEqual(result.classroomAppRequests.length, 1);
    assert.strictEqual(result.classroomApprovedApps.length, 1);
    assert.strictEqual(result.invitations.length, 1);
    assert.strictEqual(result.signupRequests.length, 1);
    assert.strictEqual(result.auditEvents.length, 1);
    assert.strictEqual(result.healthReports.length, 1);
    assert.strictEqual(
      (result.healthReports[0] as { hostname?: string }).hostname,
      'HOST-EXP-a.TEST'
    );

    for (const [name, secret] of Object.entries(SECRET_A)) {
      assert.equal(json.includes(secret), false, `secret ${name} must not be exported`);
    }
    assert.equal(json.includes('sentinel-pin-hmac-a'), false);
    assert.equal(json.includes('artifact-sha-a'), false);
    assert.equal(json.includes('reference-hash-a'), false);

    for (const other of [
      'org_exp_b',
      'admin_exp_b',
      'teacher_exp_b',
      'group_exp_b',
      'class_exp_b',
      'host-exp-b.test',
      'org-b.test',
      'Centro Export B',
      'Invited B',
    ]) {
      assert.equal(json.includes(other), false, `other organization value leaked: ${other}`);
    }

    const auditEvents = await db
      .select()
      .from(schema.cpAuditEvents)
      .where(eq(schema.cpAuditEvents.organizationId, 'org_exp_a'));
    const exportedEvent = auditEvents.find((event) => event.action === 'organization.exported');
    assert.ok(exportedEvent, 'organization.exported audit event must be recorded');
    assert.deepStrictEqual(exportedEvent.metadata, { formatVersion: 1 });
    assert.equal(JSON.stringify(exportedEvent.metadata).includes('Admin'), false);
    assert.equal(JSON.stringify(exportedEvent.metadata).includes('admin_exp_a@'), false);
  });

  test('does not include health reports when only another organization hostname matches reported_hostname', async () => {
    await cleanDb();
    await openpathDb.insert(openpathSchema.users).values([
      {
        id: 'export_host_admin_a',
        email: 'admin@export-host-a.test',
        name: 'Admin Host A',
        passwordHash: 'hash',
      },
      {
        id: 'export_host_admin_b',
        email: 'admin@export-host-b.test',
        name: 'Admin Host B',
        passwordHash: 'hash',
      },
    ]);
    await db.insert(schema.cpOrganizations).values([
      { id: 'org_host_a', name: 'Host A', createdBy: 'export_host_admin_a' },
      { id: 'org_host_b', name: 'Host B', createdBy: 'export_host_admin_b' },
    ]);
    await db.insert(schema.cpMemberships).values([
      {
        id: 'mem_host_a',
        userId: 'export_host_admin_a',
        organizationId: 'org_host_a',
        role: 'admin',
        invitedBy: 'export_host_admin_a',
      },
      {
        id: 'mem_host_b',
        userId: 'export_host_admin_b',
        organizationId: 'org_host_b',
        role: 'admin',
        invitedBy: 'export_host_admin_b',
      },
    ]);
    await openpathDb.insert(openpathSchema.classrooms).values([
      {
        id: 'class_host_a',
        name: 'class-host-a',
        displayName: 'Class Host A',
        defaultGroupId: null,
        activeGroupId: null,
        activeUnrestricted: false,
      },
      {
        id: 'class_host_b',
        name: 'class-host-b',
        displayName: 'Class Host B',
        defaultGroupId: null,
        activeGroupId: null,
        activeUnrestricted: false,
      },
    ]);
    await db.insert(schema.cpOrganizationClassrooms).values([
      {
        id: 'link_class_host_a',
        organizationId: 'org_host_a',
        classroomId: 'class_host_a',
      },
      {
        id: 'link_class_host_b',
        organizationId: 'org_host_b',
        classroomId: 'class_host_b',
      },
    ]);
    await openpathDb.insert(openpathSchema.machines).values([
      {
        id: 'machine_host_a',
        hostname: 'unique-a-host.test',
        reportedHostname: 'PC01',
        classroomId: 'class_host_a',
      },
      {
        id: 'machine_host_b',
        hostname: 'PC01',
        reportedHostname: 'other-b.test',
        classroomId: 'class_host_b',
      },
    ]);
    await openpathDb.insert(openpathSchema.healthReports).values([
      {
        id: '00000000-0000-4000-8000-000000000001',
        hostname: 'unique-a-host.test',
        status: 'ok',
        reportedAt: new Date('2027-01-01T00:00:00Z'),
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        hostname: 'PC01',
        status: 'ok',
        reportedAt: new Date('2027-01-01T00:00:00Z'),
      },
    ]);

    const exported = await exportOrganization({
      organizationId: 'org_host_a',
      actedBy: 'export_host_admin_a',
    });
    assert.deepStrictEqual(
      exported.healthReports.map((report) => report.hostname),
      ['unique-a-host.test']
    );
    assert.equal(
      exported.healthReports.some((report) => report.id === '00000000-0000-4000-8000-000000000002'),
      false
    );
  });

  test('refuses to export a missing organization with its own reason', async () => {
    await cleanDb();
    await assert.rejects(
      () => exportOrganization({ organizationId: 'missing_org', actedBy: 'admin' }),
      (error: unknown) => {
        assert.strictEqual(readReason(error), 'organization_not_found');
        return true;
      }
    );
  });
});
