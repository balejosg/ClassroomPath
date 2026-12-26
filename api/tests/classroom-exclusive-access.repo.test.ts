import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import {
  clearExclusiveAccess,
  detachExclusiveTeacherFromClassrooms,
  filterClassroomIdsByExclusiveAccess,
  filterRequestsByClassroomAccess,
  filterUserIdsByClassroomAccess,
  hasPendingRequestWithSameAudience,
  listDisplacedClassroomReservations,
  setExclusiveTeacherAndNotify,
} from '../src/db/openpath-repos/classroom-exclusive-access.repo.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import {
  ADMIN,
  ASSIGNED,
  CLASSROOM,
  OUTSIDER,
  SHARED_CLASSROOM,
  seedExclusiveScenario,
  seedReservation,
} from './classroom-exclusive-access-fixtures.js';
import { resetDb } from './test-utils.js';

// 1:1 named coverage for classroom-exclusive-access.repo.ts.

const HOST = 'excl-pc-01';
const outsider = { userId: OUTSIDER, admin: false };

async function give(confirmedReservationIds: string[] = []) {
  return setExclusiveTeacherAndNotify({
    classroomId: CLASSROOM,
    teacherId: ASSIGNED,
    confirmedReservationIds,
  });
}

describe('classroom-exclusive-access.repo', { concurrency: 1 }, () => {
  beforeEach(async () => {
    await resetDb();
    await seedExclusiveScenario();
    await openpathDb
      .insert(openpathSchema.machines)
      .values({ id: 'excl-machine', hostname: HOST, classroomId: CLASSROOM });
  });

  test('previews and removes only the confirmed reservations of other teachers', async () => {
    const displaced = await seedReservation(OUTSIDER, 1);
    await seedReservation(ASSIGNED, 2);
    await seedReservation(ADMIN, 3);

    const preview = await listDisplacedClassroomReservations({
      classroomId: CLASSROOM,
      teacherId: ASSIGNED,
    });
    assert.deepEqual(
      preview.map((item) => item.id),
      [displaced]
    );
    assert.deepEqual(await give(), { status: 'unconfirmed_reservations' });
    assert.deepEqual(await give([displaced]), { status: 'updated', removedReservations: 1 });
  });

  test('closes the classroom for everybody else until it is shared again', async () => {
    await give();
    const ids = [CLASSROOM, SHARED_CLASSROOM];
    const requests = [{ machineHostname: HOST }, { machineHostname: null }];

    assert.deepEqual(await filterClassroomIdsByExclusiveAccess(ids, outsider), [SHARED_CLASSROOM]);
    assert.deepEqual(await filterRequestsByClassroomAccess(requests, outsider), [requests[1]]);
    assert.deepEqual(
      [...(await filterUserIdsByClassroomAccess(HOST, [ADMIN, ASSIGNED, OUTSIDER]))].sort(),
      [ADMIN, ASSIGNED]
    );
    assert.equal(await hasPendingRequestWithSameAudience([{ machineHostname: HOST }], null), false);

    await detachExclusiveTeacherFromClassrooms(ASSIGNED);
    await detachExclusiveTeacherFromClassrooms(ASSIGNED);
    assert.deepEqual(
      await filterClassroomIdsByExclusiveAccess(ids, { userId: ASSIGNED, admin: false }),
      [SHARED_CLASSROOM]
    );

    assert.equal(await clearExclusiveAccess(CLASSROOM), true);
    assert.deepEqual(await filterClassroomIdsByExclusiveAccess(ids, outsider), ids);
    assert.equal(await clearExclusiveAccess('missing'), false);
  });
});
