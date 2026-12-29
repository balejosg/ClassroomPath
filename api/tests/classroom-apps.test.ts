import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { TRPCError } from '@trpc/server';

import { db, schema } from '../src/db/index.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { readReason } from '../src/openpath/request-log.js';
import { classroomsRouter } from '../src/trpc/routers/classrooms.js';
import { appRouter } from '../src/trpc/router.js';
import type { Context } from '../src/trpc/context.js';
import { submitClassroomAppRequest } from '@openpath/domain-db/classroom-apps';
import type { DbExecutor } from '../src/openpath/domain-db.js';
import { resetDb } from './test-utils.js';
import { OPENPATH_TEST_RESET_TABLES } from '../src/db/test-table-inventory.js';
import { enumerateProcedures } from './tenant-isolation-manifest.js';
import { startOpenPathNotifyCapture } from './helpers/openpath-notify.js';

const TEACHER_A = 'teacher-apps-a';
const TEACHER_B = 'teacher-apps-b';
const ORG_A = 'org_apps_a';
const ORG_B = 'org_apps_b';
const CLASSROOM_A = 'classroom_apps_a';
const CLASSROOM_B = 'classroom_apps_b';
const PUBLISHER = 'O=MICROSOFT CORPORATION, L=REDMOND, S=WASHINGTON, C=US';
const VSCODE = 'VISUAL STUDIO CODE';
const TERMINAL = 'WINDOWS TERMINAL';

function callerFor(userId: string, email: string, role: 'teacher' | 'admin' = 'teacher') {
  const context: Context = {
    user: {
      sub: userId,
      email,
      name: userId,
      roles: [{ role, groupIds: [] }],
    },
    token: 'test-access-token',
    req: { headers: {} } as never,
    res: {} as never,
    authFailure: null,
  };
  return classroomsRouter.createCaller(context);
}

async function seedTenant(userId: string, orgId: string, classroomId: string) {
  await db.insert(schema.cpOrganizations).values({
    id: orgId,
    name: `Org ${orgId}`,
    createdBy: userId,
  });
  await db.insert(schema.cpMemberships).values({
    id: `mem_${userId}`,
    organizationId: orgId,
    userId,
    role: 'teacher',
    invitedBy: userId,
  });
  await db.insert(schema.cpOrganizationEntitlements).values({
    organizationId: orgId,
    source: 'manual_admin',
    status: 'active',
    productKind: 'annual',
    classroomLimit: 25,
    grantedBy: userId,
  });
  await db.insert(schema.cpOrganizationClassrooms).values({
    id: `link_${classroomId}`,
    organizationId: orgId,
    classroomId,
  });
  await openpathDb.insert(openpathSchema.classrooms).values({
    id: classroomId,
    name: classroomId,
    displayName: classroomId,
  });
}

async function seedRequest(classroomId: string, productName: string, hostname: string) {
  const executor = openpathDb as unknown as DbExecutor;
  const result = await submitClassroomAppRequest(executor, {
    classroomId,
    machineHostname: hostname,
    publisherName: PUBLISHER,
    productName,
    displayName: productName,
    sampleBinary: productName === VSCODE ? 'Code.exe' : 'OpenConsole.exe',
  });
  assert.ok(result.requestId);
  return result.requestId;
}

async function expectTrpcError(
  promise: Promise<unknown>,
  expectedCode: TRPCError['code'],
  expectedReason?: string
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof TRPCError);
    assert.equal(error.code, expectedCode);
    if (expectedReason !== undefined) assert.equal(readReason(error), expectedReason);
    return true;
  });
}

describe('classroom app approvals for tenants', { concurrency: 1 }, () => {
  test('a teacher from another organization cannot see or approve requests from a classroom', async () => {
    await resetDb();
    await seedTenant(TEACHER_A, ORG_A, CLASSROOM_A);
    await seedTenant(TEACHER_B, ORG_B, CLASSROOM_B);
    await openpathDb.insert(openpathSchema.machines).values({
      id: 'machine_apps_a_1',
      hostname: 'pc_apps_a_1',
      classroomId: CLASSROOM_A,
    });
    const requestId = await seedRequest(CLASSROOM_A, VSCODE, 'pc_apps_a_1');
    const approvedAppId = 'app_tenant_a_real';
    await openpathDb.insert(openpathSchema.classroomApprovedApps).values({
      id: approvedAppId,
      classroomId: CLASSROOM_A,
      publisherName: PUBLISHER,
      productName: TERMINAL,
      approvedBy: 'teacher-a@example.com',
    });
    const callerA = callerFor(TEACHER_A, 'teacher-a@example.com');
    const callerB = callerFor(TEACHER_B, 'teacher-b@example.com');

    await expectTrpcError(callerB.listApprovedApps({ classroomId: CLASSROOM_A }), 'NOT_FOUND');
    await expectTrpcError(callerB.listAppRequests({ classroomId: CLASSROOM_A }), 'NOT_FOUND');
    await expectTrpcError(callerB.approveAppRequest({ requestId }), 'NOT_FOUND');
    await expectTrpcError(callerB.rejectAppRequest({ requestId }), 'NOT_FOUND');
    await expectTrpcError(callerB.removeApprovedApp({ approvedAppId }), 'NOT_FOUND');

    const listed = await callerB.listAppRequests({});
    assert.deepEqual(listed, []);

    const approvedAppsA = await callerA.listApprovedApps({ classroomId: CLASSROOM_A });
    assert.equal(approvedAppsA.length, 1);
    assert.equal(approvedAppsA[0]?.id, approvedAppId);
  });

  test('approving notifies machines and lists the approved app; rejecting does not notify', async () => {
    await resetDb();
    await seedTenant(TEACHER_A, ORG_A, CLASSROOM_A);
    await seedTenant(TEACHER_B, ORG_B, CLASSROOM_B);
    await openpathDb.insert(openpathSchema.machines).values([
      { id: 'machine_apps_a_1', hostname: 'pc_apps_a_1', classroomId: CLASSROOM_A },
      { id: 'machine_apps_a_2', hostname: 'pc_apps_a_2', classroomId: CLASSROOM_A },
    ]);
    const requestId = await seedRequest(CLASSROOM_A, VSCODE, 'pc_apps_a_1');
    const rejectId = await seedRequest(CLASSROOM_A, TERMINAL, 'pc_apps_a_2');
    const callerA = callerFor(TEACHER_A, 'teacher-a@example.com');

    const listedRequests = await callerA.listAppRequests({ classroomId: CLASSROOM_A });
    assert.equal(listedRequests.length, 2);
    const vscodeRequest = listedRequests.find((request) => request.productName === VSCODE);
    assert.ok(vscodeRequest);
    assert.equal(vscodeRequest.publisherOrganization, 'MICROSOFT CORPORATION');
    assert.equal(vscodeRequest.interpreterWarning, true);

    const capture = await startOpenPathNotifyCapture();
    try {
      const approved = await callerA.approveAppRequest({ requestId });
      assert.equal(approved.productName, VSCODE);
      assert.equal(approved.publisherOrganization, 'MICROSOFT CORPORATION');
      assert.equal(approved.interpreterWarning, true);
      assert.equal(approved.approvedBy, 'teacher-a@example.com');
      const events = await capture.waitForCount(1);
      assert.deepEqual(events, [
        { type: 'machine-refresh', hostnames: ['pc_apps_a_1', 'pc_apps_a_2'] },
      ]);

      const listedApps = await callerA.listApprovedApps({ classroomId: CLASSROOM_A });
      assert.equal(listedApps.length, 1);
      assert.equal(listedApps[0]?.id, approved.id);

      const beforeReject = capture.events.length;
      const rejected = await callerA.rejectAppRequest({
        requestId: rejectId,
        note: 'No hace falta',
      });
      assert.deepEqual(rejected, { ok: true });
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
      assert.equal(capture.events.length, beforeReject);

      const removed = await callerA.removeApprovedApp({ approvedAppId: approved.id });
      assert.deepEqual(removed, { ok: true });
      const removeEvents = await capture.waitForCount(beforeReject + 1);
      assert.deepEqual(removeEvents[removeEvents.length - 1], {
        type: 'machine-refresh',
        hostnames: ['pc_apps_a_1', 'pc_apps_a_2'],
      });
    } finally {
      await capture.stop();
    }
  });

  test('own scope only lists app requests from classrooms in groups the admin owns', async () => {
    await resetDb();
    const adminId = 'admin_apps_scope';
    const ownedGroup = 'group_apps_scope_owned';
    const otherGroup = 'group_apps_scope_other';
    const ownedClassroom = 'classroom_apps_scope_owned';
    const otherClassroom = 'classroom_apps_scope_other';

    await openpathDb.insert(openpathSchema.users).values({
      id: adminId,
      email: 'admin-apps-scope@example.com',
      name: 'Admin Apps Scope',
      passwordHash: 'hashed-password',
      isActive: true,
      emailVerified: false,
    });
    await db.insert(schema.cpOrganizations).values({
      id: ORG_A,
      name: `Org ${ORG_A}`,
      createdBy: adminId,
    });
    await db.insert(schema.cpMemberships).values({
      id: `mem_${adminId}`,
      organizationId: ORG_A,
      userId: adminId,
      role: 'admin',
      invitedBy: adminId,
    });
    await db.insert(schema.cpOrganizationEntitlements).values({
      organizationId: ORG_A,
      source: 'manual_admin',
      status: 'active',
      productKind: 'annual',
      classroomLimit: 25,
      grantedBy: adminId,
    });
    await openpathDb.insert(openpathSchema.whitelistGroups).values([
      {
        id: ownedGroup,
        name: ownedGroup,
        displayName: 'Owned Group',
        enabled: 1,
        ownerUserId: adminId,
      },
      {
        id: otherGroup,
        name: otherGroup,
        displayName: 'Other Group',
        enabled: 1,
      },
    ]);
    await openpathDb.insert(openpathSchema.classrooms).values([
      {
        id: ownedClassroom,
        name: ownedClassroom,
        displayName: 'Owned Classroom',
        defaultGroupId: ownedGroup,
        activeGroupId: ownedGroup,
      },
      {
        id: otherClassroom,
        name: otherClassroom,
        displayName: 'Other Classroom',
        defaultGroupId: otherGroup,
        activeGroupId: otherGroup,
      },
    ]);
    await db.insert(schema.cpOrganizationGroups).values([
      {
        id: 'og_owned_apps_scope',
        organizationId: ORG_A,
        groupId: ownedGroup,
        publicName: 'owned-apps-scope',
      },
      {
        id: 'og_other_apps_scope',
        organizationId: ORG_A,
        groupId: otherGroup,
        publicName: 'other-apps-scope',
      },
    ]);
    await db.insert(schema.cpOrganizationClassrooms).values([
      { id: 'link_owned_apps_scope', organizationId: ORG_A, classroomId: ownedClassroom },
      { id: 'link_other_apps_scope', organizationId: ORG_A, classroomId: otherClassroom },
    ]);
    await seedRequest(ownedClassroom, VSCODE, 'pc-owned-apps');
    await seedRequest(otherClassroom, TERMINAL, 'pc-other-apps');

    const admin = callerFor(adminId, 'admin-apps-scope@example.com', 'admin');
    const allRequests = await admin.listAppRequests({ status: 'pending' });
    assert.equal(allRequests.length, 2);

    const ownRequests = await admin.listAppRequests({ status: 'pending', scope: 'own' });
    assert.deepEqual(
      ownRequests.map((request) => request.classroomId),
      [ownedClassroom]
    );
  });

  test('names the refusal of an invalid, never approvable, conflicting or missing app request', async () => {
    await resetDb();
    await seedTenant(TEACHER_A, ORG_A, CLASSROOM_A);
    const caller = callerFor(TEACHER_A, 'teacher-a@example.com');
    await openpathDb.insert(openpathSchema.classroomAppRequests).values([
      {
        id: 'appreq_invalid_identity',
        classroomId: CLASSROOM_A,
        publisherName: 'publisher without organization',
        productName: 'SOME APP',
        displayName: 'Some App',
        sampleBinary: 'some.exe',
        status: 'pending',
        requestCount: 1,
        machineHostnames: ['pc_invalid'],
      },
      {
        id: 'appreq_never_approvable',
        classroomId: CLASSROOM_A,
        publisherName: PUBLISHER,
        productName: 'GOOGLE CHROME',
        displayName: 'Google Chrome',
        sampleBinary: 'chrome.exe',
        status: 'pending',
        requestCount: 1,
        machineHostnames: ['pc_never'],
      },
      {
        id: 'appreq_not_pending',
        classroomId: CLASSROOM_A,
        publisherName: PUBLISHER,
        productName: TERMINAL,
        displayName: 'Windows Terminal',
        sampleBinary: 'wt.exe',
        status: 'rejected',
        requestCount: 1,
        machineHostnames: ['pc_rejected'],
      },
    ]);

    await expectTrpcError(
      caller.approveAppRequest({ requestId: 'appreq_invalid_identity' }),
      'BAD_REQUEST',
      'invalid_app_request'
    );
    await expectTrpcError(
      caller.approveAppRequest({ requestId: 'appreq_never_approvable' }),
      'BAD_REQUEST',
      'app_never_approvable'
    );
    await expectTrpcError(
      caller.approveAppRequest({ requestId: 'appreq_not_pending' }),
      'CONFLICT',
      'app_request_conflict'
    );
    await expectTrpcError(
      caller.approveAppRequest({ requestId: 'appreq_missing' }),
      'NOT_FOUND',
      'app_request_not_found'
    );
  });

  test('all five procedures are classified as tenant-scoped', () => {
    const procedures = enumerateProcedures(appRouter);
    for (const path of [
      'classrooms.listApprovedApps',
      'classrooms.listAppRequests',
      'classrooms.approveAppRequest',
      'classrooms.rejectAppRequest',
      'classrooms.removeApprovedApp',
    ]) {
      const procedure = procedures.find((entry) => entry.path === path);
      assert.ok(procedure, `missing procedure ${path}`);
      assert.equal(procedure.tenantScoped, true, `${path} must be tenant-scoped`);
    }
  });

  test('test reset inventory truncates app tables before classrooms', () => {
    const requestIndex = OPENPATH_TEST_RESET_TABLES.indexOf('classroom_app_requests');
    const approvedIndex = OPENPATH_TEST_RESET_TABLES.indexOf('classroom_approved_apps');
    const classroomIndex = OPENPATH_TEST_RESET_TABLES.indexOf('classrooms');
    assert.ok(requestIndex >= 0);
    assert.ok(approvedIndex >= 0);
    assert.ok(requestIndex < classroomIndex);
    assert.ok(approvedIndex < classroomIndex);
  });
});
