import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { TRPCError } from '@trpc/server';

import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { readReason } from '../src/openpath/request-log.js';
import { deleteOrganizationUser } from '../src/services/organization-user-delete.service.js';
import { acceptOrganizationInvitation } from '../src/services/invitation-accept.service.js';
import { appRouter } from '../src/trpc/router.js';
import {
  ADMIN,
  ASSIGNED,
  CLASSROOM,
  GROUP,
  HOUR,
  ORG,
  OTHER_ORG,
  OTHER_ADMIN,
  OUTSIDER,
  SHARED_CLASSROOM,
  VIEWER,
  callerFor,
  seedExclusiveScenario,
  seedReservation,
} from './classroom-exclusive-access-fixtures.js';
import { CROSS_TENANT_CASES, type TenantAResources } from './integration/tenant-isolation-cases.js';
import { enumerateProcedures } from './tenant-isolation-manifest.js';
import { resetDb } from './test-utils.js';

const HOST = 'excl-pc-01';
const DENIED = 'Classroom not found or access denied';

/** Every classrooms.* / schedules.* procedure that targets one classroom, directly or through a child row. */
const CLASSROOM_PROCEDURES = [
  'classrooms.getById',
  'classrooms.setFavorite',
  'classrooms.listMachines',
  'classrooms.listExemptions',
  'classrooms.listApprovedApps',
  'classrooms.listAppRequests',
  'classrooms.approveAppRequest',
  'classrooms.rejectAppRequest',
  'classrooms.removeApprovedApp',
  'classrooms.getVmInternet',
  'classrooms.allowVmInternet',
  'classrooms.blockVmInternet',
  'classrooms.createExemption',
  'classrooms.createOperationalExemption',
  'classrooms.deleteExemption',
  'classrooms.setActiveGroup',
  'classrooms.update',
  'classrooms.delete',
  'schedules.getByClassroom',
  'schedules.create',
  'schedules.createOneOff',
  'schedules.update',
  'schedules.updateOneOff',
  'schedules.delete',
];

/** Refused by role before the classroom is even looked at. */
const ADMIN_ONLY_PROCEDURES = [
  'classrooms.previewExclusiveTeacher',
  'classrooms.setExclusiveTeacher',
  'classrooms.setVmInternetDefault',
  'classrooms.deleteMachine',
  'classrooms.requestMachineDecommission',
  'classrooms.cancelMachineDecommission',
  'classrooms.forgetMachine',
  'classrooms.requestClassroomMachinesDecommission',
  'classrooms.forgetClassroomMachines',
];

const EXEMPT_PROCEDURES: Record<string, string> = {
  'classrooms.list': 'list without a classroom input; filtering asserted below',
  'classrooms.listFavorites': 'list without a classroom input; filtering asserted below',
  'classrooms.create': 'creates a new, shared classroom',
  'schedules.getMine': 'list without a classroom input; filtering asserted below',
  'schedules.listMine': 'list without a classroom input; filtering asserted below',
};

async function expectError(
  promise: Promise<unknown>,
  code: TRPCError['code'],
  message?: string,
  reason?: string
) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof TRPCError, String(error));
    assert.equal(error.code, code, error.message);
    if (message) assert.equal(error.message, message);
    if (reason !== undefined) assert.equal(readReason(error), reason);
    return true;
  });
}

async function call(userId: string, path: string, input: unknown): Promise<unknown> {
  const [namespace = '', name = ''] = path.split('.');
  const caller = callerFor(userId) as unknown as Record<
    string,
    Record<string, (value: unknown) => Promise<unknown>>
  >;
  const procedure = caller[namespace]?.[name];
  assert.ok(procedure, `missing procedure ${path}`);
  return procedure(input);
}

async function assign() {
  return callerFor(ADMIN, 'admin').classrooms.setExclusiveTeacher({
    classroomId: CLASSROOM,
    teacherId: ASSIGNED,
  });
}

/** Rows inside the classroom, including reservations the outsider still owns. */
async function seedChildRows(): Promise<TenantAResources> {
  await openpathDb
    .insert(openpathSchema.machines)
    .values({ id: 'excl-machine', hostname: HOST, classroomId: CLASSROOM });
  const scheduleId = await seedReservation(OUTSIDER, 1);
  const [oneOff] = await openpathDb
    .insert(openpathSchema.schedules)
    .values({
      classroomId: CLASSROOM,
      teacherId: OUTSIDER,
      groupId: GROUP,
      startAt: new Date(Date.now() + HOUR),
      endAt: new Date(Date.now() + 2 * HOUR),
      recurrence: 'one_off',
    })
    .returning({ id: openpathSchema.schedules.id });
  assert.ok(oneOff);
  await openpathDb.insert(openpathSchema.machineExemptions).values({
    id: 'excl-exemption',
    machineId: 'excl-machine',
    classroomId: CLASSROOM,
    scheduleId,
    source: 'schedule',
    expiresAt: new Date(Date.now() + HOUR),
  });
  const app = {
    classroomId: CLASSROOM,
    publisherName: 'O=MICROSOFT CORPORATION, L=REDMOND, S=WASHINGTON, C=US',
  };
  await openpathDb.insert(openpathSchema.classroomAppRequests).values({
    ...app,
    id: 'excl-appreq',
    productName: 'VISUAL STUDIO CODE',
    displayName: 'Visual Studio Code',
    sampleBinary: 'Code.exe',
    status: 'pending',
    requestCount: 1,
    machineHostnames: [HOST],
  });
  await openpathDb.insert(openpathSchema.classroomApprovedApps).values({
    ...app,
    id: 'excl-app',
    productName: 'WINDOWS TERMINAL',
    approvedBy: 'admin@example.com',
  });

  // Only the ids used by the classroom and schedule cases matter here.
  return {
    classroomId: CLASSROOM,
    groupId: GROUP,
    machineId: 'excl-machine',
    scheduleId,
    oneOffScheduleId: oneOff.id,
    exemptionId: 'excl-exemption',
    appRequestId: 'excl-appreq',
    approvedAppId: 'excl-app',
  } as TenantAResources;
}

async function visibleClassroomIds(userId: string, role: 'teacher' | 'admin' | 'student') {
  const list = await callerFor(userId, role).classrooms.list();
  return list.map((classroom) => classroom.id).sort();
}

describe('exclusive classrooms', { concurrency: 1 }, () => {
  beforeEach(async () => {
    await resetDb();
    await seedExclusiveScenario();
  });

  test('a row without the new columns stays visible to every member', async () => {
    for (const [userId, role] of [
      [ADMIN, 'admin'],
      [ASSIGNED, 'teacher'],
      [OUTSIDER, 'teacher'],
      [VIEWER, 'student'],
    ] as const) {
      assert.deepEqual(await visibleClassroomIds(userId, role), [CLASSROOM, SHARED_CLASSROOM]);
      const classroom = await callerFor(userId, role).classrooms.getById({ id: CLASSROOM });
      assert.equal(classroom?.exclusiveAccess, false);
      assert.equal(classroom?.exclusiveTeacherId, null);
    }
  });

  test('only the assigned teacher and admins get in', async () => {
    await assign();

    for (const [userId, role] of [
      [ADMIN, 'admin'],
      [ASSIGNED, 'teacher'],
    ] as const) {
      const classroom = await callerFor(userId, role).classrooms.getById({ id: CLASSROOM });
      assert.equal(classroom?.exclusiveAccess, true);
      assert.equal(classroom?.exclusiveTeacherId, ASSIGNED);
      assert.deepEqual(await visibleClassroomIds(userId, role), [CLASSROOM, SHARED_CLASSROOM]);
    }
    for (const [userId, role] of [
      [OUTSIDER, 'teacher'],
      [VIEWER, 'student'],
    ] as const) {
      assert.deepEqual(await visibleClassroomIds(userId, role), [SHARED_CLASSROOM]);
      await expectError(
        callerFor(userId, role).classrooms.getById({ id: CLASSROOM }),
        'NOT_FOUND',
        DENIED,
        'classroom_exclusive'
      );
    }
    await expectError(
      callerFor(OTHER_ADMIN, 'admin').classrooms.getById({ id: CLASSROOM }),
      'NOT_FOUND',
      DENIED,
      'classroom_not_found'
    );
  });

  test('every classroom and schedule procedure refuses the other teacher', async () => {
    await assign();
    const resources = await seedChildRows();
    const inputFor = (path: string): unknown => {
      const testCase = CROSS_TENANT_CASES[path];
      assert.ok(testCase, `no input for ${path}`);
      return testCase.input(resources);
    };

    for (const path of CLASSROOM_PROCEDURES) {
      await expectError(call(OUTSIDER, path, inputFor(path)), 'NOT_FOUND', DENIED);
    }
    for (const path of ADMIN_ONLY_PROCEDURES) {
      await expectError(call(OUTSIDER, path, inputFor(path)), 'FORBIDDEN');
    }

    const known = new Set([
      ...CLASSROOM_PROCEDURES,
      ...ADMIN_ONLY_PROCEDURES,
      ...Object.keys(EXEMPT_PROCEDURES),
    ]);
    const unlisted = enumerateProcedures(appRouter)
      .map((procedure) => procedure.path)
      .filter((path) => /^(classrooms|schedules)\./.test(path) && !known.has(path));
    assert.deepEqual(unlisted, [], 'decide how exclusivity applies to these procedures');
  });

  test('the lists without a classroom input leave it out, and unmarking still works', async () => {
    const resources = await seedChildRows();
    const outsider = callerFor(OUTSIDER);
    await outsider.classrooms.setFavorite({ classroomId: CLASSROOM, favorite: true });
    await callerFor(ADMIN, 'admin').classrooms.setExclusiveTeacher({
      classroomId: CLASSROOM,
      teacherId: ASSIGNED,
      confirmedReservationIds: [resources.scheduleId, resources.oneOffScheduleId],
    });
    await seedReservation(OUTSIDER, 2);

    assert.ok(!JSON.stringify(await outsider.classrooms.listFavorites()).includes(CLASSROOM));
    assert.ok(!JSON.stringify(await outsider.schedules.getMine()).includes(CLASSROOM));
    assert.ok(!JSON.stringify(await outsider.schedules.listMine()).includes(CLASSROOM));
    assert.ok(!JSON.stringify(await outsider.classrooms.listMachines({})).includes(HOST));
    assert.ok(!JSON.stringify(await outsider.classrooms.listAppRequests({})).includes(CLASSROOM));
    await outsider.classrooms.setFavorite({ classroomId: CLASSROOM, favorite: false });

    // The assigned teacher has no groups, yet the classroom counts as their own.
    const own = await callerFor(ASSIGNED).classrooms.listAppRequests({ scope: 'own' });
    assert.ok(JSON.stringify(own).includes('excl-appreq'));
  });

  test('assigning deletes only other teachers reservations, once confirmed', async () => {
    const displaced = await seedReservation(OUTSIDER, 1);
    const kept = [await seedReservation(ASSIGNED, 2), await seedReservation(ADMIN, 3)];
    const admin = callerFor(ADMIN, 'admin');

    const preview = await admin.classrooms.previewExclusiveTeacher({
      classroomId: CLASSROOM,
      teacherId: ASSIGNED,
    });
    assert.deepEqual(
      preview.reservations.map((reservation) => reservation.id),
      [displaced]
    );
    await expectError(assign(), 'CONFLICT', 'EXCLUSIVE_ACCESS_UNCONFIRMED_RESERVATIONS');

    const result = await admin.classrooms.setExclusiveTeacher({
      classroomId: CLASSROOM,
      teacherId: ASSIGNED,
      confirmedReservationIds: [displaced],
    });
    assert.equal(result.removedReservations, 1);
    const left = await openpathDb
      .select({ id: openpathSchema.schedules.id })
      .from(openpathSchema.schedules);
    assert.deepEqual(left.map((row) => row.id).sort(), [...kept].sort());
  });

  test('unblock requests from the classroom are hidden and cannot be resolved', async () => {
    await assign();
    await openpathDb
      .insert(openpathSchema.machines)
      .values({ id: 'excl-machine', hostname: HOST, classroomId: CLASSROOM });
    const input = { domain: 'blocked.test', groupId: GROUP };
    const outsider = callerFor(OUTSIDER);

    const hidden = await callerFor(ADMIN, 'admin').requests.create({
      ...input,
      machineHostname: HOST,
    });
    assert.ok(hidden);
    assert.equal((await outsider.requests.list({})).length, 0);
    assert.equal((await outsider.requests.stats()).pending, 0);
    await expectError(outsider.requests.approve({ id: hidden.id }), 'FORBIDDEN');
    await expectError(outsider.requests.reject({ id: hidden.id }), 'FORBIDDEN');

    // The hidden one must not swallow the same domain asked from a shared place.
    await outsider.requests.create(input);
    await expectError(outsider.requests.create(input), 'CONFLICT');
    assert.equal((await outsider.requests.list({})).length, 1);
    assert.equal((await callerFor(ADMIN, 'admin').requests.list({})).length, 2);
  });

  test('reviewed requests from the classroom cannot be managed by other teachers', async () => {
    await assign();
    await openpathDb
      .insert(openpathSchema.machines)
      .values({ id: 'excl-machine', hostname: HOST, classroomId: CLASSROOM });
    const reviewed = { groupId: GROUP, status: 'approved' as const };
    await openpathDb.insert(openpathSchema.requests).values([
      { id: 'excl-hidden', domain: 'hidden.test', machineHostname: HOST, ...reviewed },
      { id: 'excl-shared', domain: 'shared.test', ...reviewed },
    ]);
    const outsider = callerFor(OUTSIDER).requests;
    const id = 'excl-hidden';

    await expectError(outsider.allow({ id }), 'FORBIDDEN');
    await expectError(outsider.setDuration({ id, duration: '1h' }), 'FORBIDDEN');
    await expectError(outsider.revoke({ id, mode: 'remove_rules' }), 'FORBIDDEN');
    await expectError(
      outsider.restore({
        id,
        undo: { removedRules: [], blockedHost: null, blockWasDisabled: false },
      }),
      'FORBIDDEN'
    );
    // One request out of reach refuses the whole call.
    await expectError(outsider.clearHistory({ ids: [id, 'excl-shared'] }), 'FORBIDDEN');

    const admin = callerFor(ADMIN, 'admin').requests;
    assert.equal((await admin.list({})).length, 2);
    await admin.allow({ id });
    assert.deepEqual(await admin.clearHistory({ ids: [id] }), { deleted: 1 });
    assert.deepEqual(await outsider.clearHistory({ ids: ['excl-shared'] }), { deleted: 1 });
  });

  test('stays closed to teachers after its teacher leaves the organization', async () => {
    await assign();

    await deleteOrganizationUser({
      organizationId: ORG,
      userId: ASSIGNED,
      actedBy: ADMIN,
    });

    assert.deepEqual(await visibleClassroomIds(OUTSIDER, 'teacher'), [SHARED_CLASSROOM]);
    const classroom = await callerFor(ADMIN, 'admin').classrooms.getById({ id: CLASSROOM });
    assert.equal(classroom?.exclusiveAccess, true);
    assert.equal(classroom?.exclusiveTeacherId, null);
  });

  test('stays closed after its teacher moves to another organization', async () => {
    await callerFor(ADMIN, 'admin').classrooms.setExclusiveTeacher({
      classroomId: CLASSROOM,
      teacherId: ASSIGNED,
    });
    await acceptOrganizationInvitation({
      invitationId: 'inv_excl',
      organizationId: OTHER_ORG,
      userId: ASSIGNED,
      invitedBy: OTHER_ADMIN,
      role: 'teacher',
    });

    const room = await callerFor(ADMIN, 'admin').classrooms.getById({ id: CLASSROOM });
    assert.equal(room.exclusiveAccess, true);
    assert.equal(room.exclusiveTeacherId, null);
    await assert.rejects(callerFor(OUTSIDER).classrooms.getById({ id: CLASSROOM }));
  });
});
