import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';

import { classrooms, machines, openpathDb } from '../src/db/openpath.js';
import {
  allowVmInternetAndNotify,
  blockVmInternetAndNotify,
  getVmInternetRow,
  setVmInternetDefaultAndNotify,
} from '../src/db/openpath-repos/classroom-vm-internet.repo.js';
import { startOpenPathNotifyCapture } from './helpers/openpath-notify.js';

// 1:1 named coverage for classroom-vm-internet.repo.ts: every write changes
// only its own classroom and wakes every machine in it.

const RUN_ID = Math.random().toString(36).slice(2, 10);
const CLASSROOM_ID = `cvmi_room_${RUN_ID}`;
const OTHER_CLASSROOM_ID = `cvmi_other_${RUN_ID}`;
const MISSING_ID = `cvmi_missing_${RUN_ID}`;
const HOSTNAMES = [`cvmi-pc-${RUN_ID}-1`, `cvmi-pc-${RUN_ID}-2`];
const UNTIL = new Date('2999-01-12T11:00:00.000Z');

const NOTHING_ALLOWED = {
  vmInternetBlocked: true,
  vmInternetAllowedUntil: null,
  vmInternetBoundGroupId: null,
  vmInternetBoundGroupSource: null,
};

before(async () => {
  await openpathDb.insert(classrooms).values([
    { id: CLASSROOM_ID, name: `cvmi-room-${RUN_ID}`, displayName: 'VM Room' },
    { id: OTHER_CLASSROOM_ID, name: `cvmi-other-${RUN_ID}`, displayName: 'VM Other' },
  ]);
  await openpathDb.insert(machines).values(
    HOSTNAMES.map((hostname, index) => ({
      id: `cvmi_mach_${RUN_ID}_${String(index)}`,
      hostname,
      classroomId: CLASSROOM_ID,
    }))
  );
});

after(async () => {
  const roomIds = [CLASSROOM_ID, OTHER_CLASSROOM_ID];
  await openpathDb.delete(machines).where(inArray(machines.classroomId, roomIds));
  await openpathDb.delete(classrooms).where(inArray(classrooms.id, roomIds));
});

describe('classroom-vm-internet.repo (1:1 named)', () => {
  it('reads a classroom created without the setting as blocked with no permission', async () => {
    assert.deepEqual(await getVmInternetRow(CLASSROOM_ID), NOTHING_ALLOWED);
    assert.equal(await getVmInternetRow(MISSING_ID), null);
  });

  it('allowing, blocking and changing the default each wake every machine of the classroom', async () => {
    const capture = await startOpenPathNotifyCapture();
    const expectWakeUp = async (count: number) => {
      const events = await capture.waitForCount(count);
      assert.equal(events.length, count);
      assert.equal(events[count - 1]?.type, 'machine-refresh');
      assert.deepEqual([...(events[count - 1]?.hostnames ?? [])].sort(), [...HOSTNAMES].sort());
    };

    try {
      const allowance = {
        allowedUntil: UNTIL,
        boundGroupId: 'group-1',
        boundGroupSource: 'schedule' as const,
      };
      assert.equal(await allowVmInternetAndNotify(CLASSROOM_ID, allowance), true);
      assert.deepEqual(await getVmInternetRow(CLASSROOM_ID), {
        vmInternetBlocked: true,
        vmInternetAllowedUntil: UNTIL,
        vmInternetBoundGroupId: 'group-1',
        vmInternetBoundGroupSource: 'schedule',
      });
      await expectWakeUp(1);

      assert.equal(await blockVmInternetAndNotify(CLASSROOM_ID), true);
      assert.deepEqual(await getVmInternetRow(CLASSROOM_ID), NOTHING_ALLOWED);
      await expectWakeUp(2);

      assert.equal(await setVmInternetDefaultAndNotify(CLASSROOM_ID, false), true);
      assert.deepEqual(await getVmInternetRow(CLASSROOM_ID), {
        ...NOTHING_ALLOWED,
        vmInternetBlocked: false,
      });
      await expectWakeUp(3);
    } finally {
      await capture.stop();
    }

    assert.deepEqual(await getVmInternetRow(OTHER_CLASSROOM_ID), NOTHING_ALLOWED);
  });

  it('reports a missing classroom without waking anybody', async () => {
    const capture = await startOpenPathNotifyCapture();
    try {
      assert.equal(await blockVmInternetAndNotify(MISSING_ID), false);
      assert.equal((await capture.waitForCount(1, 400)).length, 0);
    } finally {
      await capture.stop();
    }
    const rows = await openpathDb.select().from(classrooms).where(eq(classrooms.id, MISSING_ID));
    assert.equal(rows.length, 0);
  });
});
