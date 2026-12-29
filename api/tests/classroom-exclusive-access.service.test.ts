import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { TRPCError } from '@trpc/server';

import { readReason } from '../src/openpath/request-log.js';
import {
  previewExclusiveTeacherForTenant,
  setExclusiveTeacherForTenant,
} from '../src/services/classrooms/classroom-exclusive-access.service.js';
import {
  ADMIN,
  ASSIGNED,
  CLASSROOM,
  ORG,
  OTHER_ADMIN,
  OTHER_ORG,
  OUTSIDER,
  VIEWER,
  seedExclusiveScenario,
  seedReservation,
} from './classroom-exclusive-access-fixtures.js';
import { resetDb } from './test-utils.js';

// 1:1 named coverage for classroom-exclusive-access.service.ts.

const target = { organizationId: ORG, classroomId: CLASSROOM };

async function expectError(
  promise: Promise<unknown>,
  code: TRPCError['code'],
  message: string,
  reason?: string
) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof TRPCError, String(error));
    assert.equal(error.code, code);
    assert.equal(error.message, message);
    if (reason !== undefined) assert.equal(readReason(error), reason);
    return true;
  });
}

describe('classroom-exclusive-access.service', { concurrency: 1 }, () => {
  beforeEach(async () => {
    await resetDb();
    await seedExclusiveScenario();
  });

  test('only accepts a teacher of this organization', async () => {
    for (const teacherId of [ADMIN, VIEWER, OTHER_ADMIN, 'missing']) {
      await expectError(
        setExclusiveTeacherForTenant({ ...target, teacherId, confirmedReservationIds: [] }),
        'BAD_REQUEST',
        'EXCLUSIVE_ACCESS_NOT_A_TEACHER',
        'not_a_teacher'
      );
    }
    await expectError(
      previewExclusiveTeacherForTenant({
        ...target,
        organizationId: OTHER_ORG,
        teacherId: ASSIGNED,
      }),
      'NOT_FOUND',
      'Classroom not found or access denied',
      'classroom_not_found'
    );
  });

  test('previews, demands confirmation, assigns and shares again', async () => {
    const displaced = await seedReservation(OUTSIDER, 1);

    const { reservations } = await previewExclusiveTeacherForTenant({
      ...target,
      teacherId: ASSIGNED,
    });
    assert.equal(reservations.length, 1);
    assert.equal(reservations[0]?.teacherName, OUTSIDER);
    assert.equal(reservations[0]?.startAt, null);

    await expectError(
      setExclusiveTeacherForTenant({
        ...target,
        teacherId: ASSIGNED,
        confirmedReservationIds: [],
      }),
      'CONFLICT',
      'EXCLUSIVE_ACCESS_UNCONFIRMED_RESERVATIONS',
      'unconfirmed_reservations'
    );
    assert.deepEqual(
      await setExclusiveTeacherForTenant({
        ...target,
        teacherId: ASSIGNED,
        confirmedReservationIds: [displaced],
      }),
      { exclusiveAccess: true, exclusiveTeacherId: ASSIGNED, removedReservations: 1 }
    );
    assert.deepEqual(
      await setExclusiveTeacherForTenant({
        ...target,
        teacherId: null,
        confirmedReservationIds: [],
      }),
      { exclusiveAccess: false, exclusiveTeacherId: null, removedReservations: 0 }
    );
  });
});
