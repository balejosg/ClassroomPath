import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { TRPCError } from '@trpc/server';

import { db, schema } from '../src/db/index.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { classroomsRouter } from '../src/trpc/routers/classrooms.js';
import { appRouter } from '../src/trpc/router.js';
import type { Context } from '../src/trpc/context.js';
import { resetDb } from './test-utils.js';
import { enumerateProcedures } from './tenant-isolation-manifest.js';

const ORG_A = 'org_vmi_a';
const ORG_B = 'org_vmi_b';
const CLASSROOM_A = 'classroom_vmi_a';
const CLASSROOM_B = 'classroom_vmi_b';
type MembershipRole = 'admin' | 'teacher' | 'viewer';

function callerFor(userId: string, role: 'teacher' | 'admin' | 'student' = 'teacher') {
  const context: Context = {
    user: {
      sub: userId,
      email: `${userId}@example.com`,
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

async function seedOrganization(orgId: string, classroomId: string) {
  await db
    .insert(schema.cpOrganizations)
    .values({ id: orgId, name: `Org ${orgId}`, createdBy: 'seed' });
  await db.insert(schema.cpOrganizationEntitlements).values({
    organizationId: orgId,
    source: 'manual_admin',
    status: 'active',
    productKind: 'annual',
    classroomLimit: 25,
    grantedBy: 'seed',
  });
  await db
    .insert(schema.cpOrganizationClassrooms)
    .values({ id: `link_${classroomId}`, organizationId: orgId, classroomId });
  await openpathDb
    .insert(openpathSchema.classrooms)
    .values({ id: classroomId, name: classroomId, displayName: classroomId });
}

async function seedMember(userId: string, orgId: string, role: MembershipRole) {
  await db.insert(schema.cpMemberships).values({
    id: `mem_${userId}`,
    organizationId: orgId,
    userId,
    role,
    invitedBy: 'seed',
  });
}

async function expectTrpcError(promise: Promise<unknown>, code: TRPCError['code']) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof TRPCError, String(error));
    assert.equal(error.code, code);
    return true;
  });
}

describe('virtual machine Internet for tenants', { concurrency: 1 }, () => {
  beforeEach(async () => {
    await resetDb();
    await seedOrganization(ORG_A, CLASSROOM_A);
    await seedOrganization(ORG_B, CLASSROOM_B);
    await seedMember('vmi-teacher-a', ORG_A, 'teacher');
    await seedMember('vmi-admin-a', ORG_A, 'admin');
    await seedMember('vmi-viewer-a', ORG_A, 'viewer');
    await seedMember('vmi-admin-b', ORG_B, 'admin');
  });

  test('nobody reads or changes a classroom of another organization', async () => {
    const outsider = callerFor('vmi-admin-b', 'admin');
    const classroomId = CLASSROOM_A;

    await expectTrpcError(outsider.getVmInternet({ classroomId }), 'NOT_FOUND');
    await expectTrpcError(outsider.allowVmInternet({ classroomId, duration: '1h' }), 'NOT_FOUND');
    await expectTrpcError(outsider.blockVmInternet({ classroomId }), 'NOT_FOUND');
    await expectTrpcError(
      outsider.setVmInternetDefault({ classroomId, blocked: false }),
      'NOT_FOUND'
    );

    const status = await callerFor('vmi-teacher-a').getVmInternet({ classroomId });
    assert.equal(status.effective, 'blocked');
    assert.equal(status.blockedByDefault, true);
  });

  test('a teacher allows and cuts, but only an admin changes the default', async () => {
    const teacher = callerFor('vmi-teacher-a');
    const admin = callerFor('vmi-admin-a', 'admin');
    const classroomId = CLASSROOM_A;

    const allowed = await teacher.allowVmInternet({ classroomId, duration: '2h' });
    assert.equal(allowed.effective, 'allowed');
    assert.equal((await teacher.blockVmInternet({ classroomId })).effective, 'blocked');

    await expectTrpcError(
      teacher.setVmInternetDefault({ classroomId, blocked: false }),
      'FORBIDDEN'
    );
    assert.equal((await teacher.getVmInternet({ classroomId })).blockedByDefault, true);

    const opened = await admin.setVmInternetDefault({ classroomId, blocked: false });
    assert.equal(opened.blockedByDefault, false);
  });

  test('members who are not teachers cannot see or change it', async () => {
    const viewer = callerFor('vmi-viewer-a', 'student');
    const classroomId = CLASSROOM_A;

    await expectTrpcError(viewer.getVmInternet({ classroomId }), 'FORBIDDEN');
    await expectTrpcError(viewer.allowVmInternet({ classroomId, duration: '1h' }), 'FORBIDDEN');
    await expectTrpcError(viewer.blockVmInternet({ classroomId }), 'FORBIDDEN');
    await expectTrpcError(
      viewer.setVmInternetDefault({ classroomId, blocked: false }),
      'FORBIDDEN'
    );
  });

  test('rejects the class duration without a class and unknown durations', async () => {
    const teacher = callerFor('vmi-teacher-a');
    const classroomId = CLASSROOM_A;

    await assert.rejects(
      teacher.allowVmInternet({ classroomId, duration: 'class' }),
      (error: unknown) =>
        error instanceof TRPCError &&
        error.code === 'BAD_REQUEST' &&
        error.message === 'CLASS_DURATION_UNAVAILABLE'
    );
    await expectTrpcError(
      teacher.allowVmInternet({ classroomId, duration: 'permanent' as never }),
      'BAD_REQUEST'
    );
    assert.equal((await teacher.getVmInternet({ classroomId })).effective, 'blocked');
  });

  test('all four procedures are classified as tenant-scoped', () => {
    const procedures = enumerateProcedures(appRouter);
    for (const name of [
      'getVmInternet',
      'allowVmInternet',
      'blockVmInternet',
      'setVmInternetDefault',
    ]) {
      const procedure = procedures.find((entry) => entry.path === `classrooms.${name}`);
      assert.ok(procedure, `missing procedure ${name}`);
      assert.equal(procedure.tenantScoped, true, `${name} must be tenant-scoped`);
    }
  });
});
