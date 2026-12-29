import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import { TRPCError } from '@trpc/server';

import { db, schema } from '../src/db/index.js';
import { classrooms, machines, openpathDb, whitelistGroups } from '../src/db/openpath.js';
import { readReason } from '../src/openpath/request-log.js';
import {
  allowVmInternetForTenant,
  blockVmInternetForTenant,
  getVmInternetForTenant,
  setVmInternetDefaultForTenant,
} from '../src/services/classrooms/classroom-vm-internet.service.js';

// 1:1 named coverage for classroom-vm-internet.service.ts: the status a teacher
// sees and how a permission starts, ends and stops applying.

const VIEWER = { userRole: 'admin', userId: 'vmis-admin' };
const RUN_ID = Math.random().toString(36).slice(2, 10);
const ORG_ID = `vmis_org_${RUN_ID}`;
const classroomIds: string[] = [];
const groupIds: string[] = [];

async function seedClassroom(suffix: string, groups: { active?: string; default?: string } = {}) {
  const id = `vmis_room_${RUN_ID}_${suffix}`;
  for (const group of [groups.active, groups.default]) {
    if (!group || groupIds.includes(group)) continue;
    await openpathDb.insert(whitelistGroups).values({ id: group, name: group, displayName: group });
    groupIds.push(group);
  }
  await openpathDb.insert(classrooms).values({
    id,
    name: id,
    displayName: id,
    activeGroupId: groups.active ?? null,
    defaultGroupId: groups.default ?? null,
  });
  await db
    .insert(schema.cpOrganizationClassrooms)
    .values({ id: `link_${id}`, organizationId: ORG_ID, classroomId: id });
  classroomIds.push(id);
  return id;
}

before(async () => {
  await db.insert(schema.cpOrganizations).values({ id: ORG_ID, name: ORG_ID, createdBy: 'seed' });
});

after(async () => {
  await db
    .delete(schema.cpOrganizationClassrooms)
    .where(eq(schema.cpOrganizationClassrooms.organizationId, ORG_ID));
  await db.delete(schema.cpOrganizations).where(eq(schema.cpOrganizations.id, ORG_ID));
  if (classroomIds.length > 0) {
    await openpathDb.delete(machines).where(inArray(machines.classroomId, classroomIds));
    await openpathDb.delete(classrooms).where(inArray(classrooms.id, classroomIds));
  }
  if (groupIds.length > 0) {
    await openpathDb.delete(whitelistGroups).where(inArray(whitelistGroups.id, groupIds));
  }
});

async function expectTrpcError(
  promise: Promise<unknown>,
  code: string,
  message?: string,
  reason?: string
) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof TRPCError);
    assert.equal(error.code, code);
    if (message) assert.equal(error.message, message);
    if (reason !== undefined) assert.equal(readReason(error), reason);
    return true;
  });
}

describe('classroom-vm-internet.service (1:1 named)', () => {
  it('reports a classroom that never touched the setting as blocked', async () => {
    const classroomId = await seedClassroom('untouched');

    assert.deepEqual(
      await getVmInternetForTenant({
        ...VIEWER,
        organizationId: ORG_ID,
        classroomId,
      }),
      {
        classroomId,
        blockedByDefault: true,
        allowedUntil: null,
        effective: 'blocked',
        classActive: false,
        classEndAvailable: false,
        machines: {
          total: 0,
          blocked: 0,
          allowed: 0,
          withoutVirtualBox: 0,
          pending: [],
          failed: [],
          unconfirmed: 0,
        },
      }
    );
    await expectTrpcError(
      getVmInternetForTenant({
        ...VIEWER,
        organizationId: ORG_ID,
        classroomId: `missing_${RUN_ID}`,
      }),
      'NOT_FOUND',
      undefined,
      'classroom_not_found'
    );
  });

  it('counts each machine once, from its last report', async () => {
    const classroomId = await seedClassroom('machines');
    const postures: (Record<string, string> | null)[] = [
      { vmInternet: 'blocked' },
      { vmInternet: 'allowed' },
      { vmInternet: 'none' },
      { vmInternet: 'pending' },
      { vmInternet: 'failed' },
      { failureMode: 'closed' },
      null,
    ];
    await openpathDb.insert(machines).values(
      postures.map((configPosture, index) => ({
        id: `vmis_mach_${RUN_ID}_${String(index)}`,
        hostname: `vmis-pc-${RUN_ID}-${String(index)}`,
        classroomId,
        configPosture,
      }))
    );

    const { machines: summary } = await getVmInternetForTenant({
      ...VIEWER,
      organizationId: ORG_ID,
      classroomId,
    });

    assert.deepEqual(summary, {
      total: 7,
      blocked: 1,
      allowed: 1,
      withoutVirtualBox: 1,
      pending: [`vmis-pc-${RUN_ID}-3`],
      failed: [`vmis-pc-${RUN_ID}-4`],
      unconfirmed: 2,
    });
  });

  it('allows for a fixed time, also outside a class, and cuts again', async () => {
    const classroomId = await seedClassroom('hour');
    const now = Date.now();

    const allowed = await allowVmInternetForTenant({
      ...VIEWER,
      organizationId: ORG_ID,
      classroomId,
      duration: '1h',
    });
    assert.equal(allowed.effective, 'allowed');
    assert.equal(allowed.blockedByDefault, true);
    const minutes = (Date.parse(allowed.allowedUntil ?? '') - now) / 60_000;
    assert.ok(minutes > 58 && minutes < 62, `unexpected duration: ${String(minutes)} minutes`);

    const blocked = await blockVmInternetForTenant({
      ...VIEWER,
      organizationId: ORG_ID,
      classroomId,
    });
    assert.equal(blocked.effective, 'blocked');
    assert.equal(blocked.allowedUntil, null);
  });

  it('refuses the class duration without a class and changes nothing', async () => {
    const classroomId = await seedClassroom('noclass');

    // The shared card looks for this exact text.
    await expectTrpcError(
      allowVmInternetForTenant({
        ...VIEWER,
        organizationId: ORG_ID,
        classroomId,
        duration: 'class',
      }),
      'BAD_REQUEST',
      'CLASS_DURATION_UNAVAILABLE',
      'class_duration_unavailable'
    );
    assert.equal(
      (
        await getVmInternetForTenant({
          ...VIEWER,
          organizationId: ORG_ID,
          classroomId,
        })
      ).effective,
      'blocked'
    );
  });

  it('ends a class permission as soon as the group of the classroom changes', async () => {
    const first = `vmis_group_${RUN_ID}_1`;
    const second = `vmis_group_${RUN_ID}_2`;
    const classroomId = await seedClassroom('bound', { active: first });
    await openpathDb
      .insert(whitelistGroups)
      .values({ id: second, name: second, displayName: second });
    groupIds.push(second);

    const allowed = await allowVmInternetForTenant({
      ...VIEWER,
      organizationId: ORG_ID,
      classroomId,
      duration: 'class',
    });
    assert.equal(allowed.classActive, true);
    assert.equal(allowed.classEndAvailable, true);
    assert.equal(allowed.effective, 'allowed');

    await openpathDb
      .update(classrooms)
      .set({ activeGroupId: second })
      .where(eq(classrooms.id, classroomId));

    const changed = await getVmInternetForTenant({
      ...VIEWER,
      organizationId: ORG_ID,
      classroomId,
    });
    assert.equal(changed.effective, 'blocked');
    assert.equal(changed.allowedUntil, null);
  });

  it('keeps a fixed-time permission when the group changes', async () => {
    const group = `vmis_group_${RUN_ID}_3`;
    const classroomId = await seedClassroom('unbound', { active: group });
    await allowVmInternetForTenant({
      ...VIEWER,
      organizationId: ORG_ID,
      classroomId,
      duration: '2h',
    });

    await openpathDb
      .update(classrooms)
      .set({ activeGroupId: null })
      .where(eq(classrooms.id, classroomId));

    assert.equal(
      (
        await getVmInternetForTenant({
          ...VIEWER,
          organizationId: ORG_ID,
          classroomId,
        })
      ).effective,
      'allowed'
    );
  });

  it('allows always when the default changes, and blocks again', async () => {
    const classroomId = await seedClassroom('default');

    const open = await setVmInternetDefaultForTenant({
      organizationId: ORG_ID,
      classroomId,
      blocked: false,
    });
    assert.equal(open.blockedByDefault, false);
    assert.equal(open.effective, 'allowed');

    const closed = await setVmInternetDefaultForTenant({
      organizationId: ORG_ID,
      classroomId,
      blocked: true,
    });
    assert.equal(closed.effective, 'blocked');
    await expectTrpcError(
      setVmInternetDefaultForTenant({
        organizationId: ORG_ID,
        classroomId: `missing_${RUN_ID}`,
        blocked: false,
      }),
      'NOT_FOUND',
      undefined,
      'classroom_not_found'
    );
  });
});
