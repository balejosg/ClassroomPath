import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';

import { classrooms, machines, openpathDb } from '../src/db/openpath.js';
import {
  createClassroom,
  deleteClassroomById,
  cancelMachineDecommission,
  deleteMachineFromClassroom,
  requestMachineDecommission,
  setActiveGroupAndNotify,
  updateCaptivePortalDomainsIfSupported,
} from '../src/db/openpath-repos/classrooms.repo.js';
import { startOpenPathNotifyCapture } from './helpers/openpath-notify.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Self-contained 1:1 gate-named coverage for classrooms.repo.ts. Pins the
// write/notify flavors preserved by the repository refactor (plan F5/F13):
// createClassroom is BARE (no notify); setActiveGroupAndNotify pairs
// write+notify on success only; deleteMachineFromClassroom and
// deleteClassroomById each notify the classroom after the delete (closing the
// F13(d) no-notify gap); updateCaptivePortalDomainsIfSupported returns true
// when the column exists. Mirrors the classroom assertions co-located in
// machine-exemptions.repo.test.ts, with its own seed/cleanup.

const RUN_ID = Math.random().toString(36).slice(2, 10);
const classroomIds = new Set<string>();
const machineIds = new Set<string>();

after(async () => {
  if (machineIds.size > 0) {
    await openpathDb.delete(machines).where(inArray(machines.id, [...machineIds]));
  }
  if (classroomIds.size > 0) {
    await openpathDb.delete(classrooms).where(inArray(classrooms.id, [...classroomIds]));
  }
});

describe('classrooms.repo (1:1 named)', () => {
  it('createClassroom is bare (no notify); setActiveGroupAndNotify notifies on success only', async () => {
    const capture = await startOpenPathNotifyCapture();
    try {
      const room = await createClassroom({
        id: `croom_${RUN_ID}_1`,
        name: `croom-repo-${RUN_ID}-1`,
        displayName: 'Classrooms Repo 1',
      });
      classroomIds.add(room.id);
      assert.equal(
        (await capture.waitForCount(1, 400)).length,
        0,
        'create is a bare workflow write'
      );

      const updated = await setActiveGroupAndNotify(room.id, null);
      assert.ok(updated);
      const missing = await setActiveGroupAndNotify(`croom_missing_${RUN_ID}`, null);
      assert.equal(missing, undefined);

      const events = await capture.waitForCount(1);
      assert.deepEqual(events, [{ type: 'classroom', classroomId: room.id }]);
    } finally {
      await capture.stop();
    }
  });

  it('setActiveGroupAndNotify persists free browsing and clears the flag on follow', async () => {
    const room = await createClassroom({
      id: `croom_${RUN_ID}_2`,
      name: `croom-repo-${RUN_ID}-2`,
      displayName: 'Classrooms Repo 2',
    });
    classroomIds.add(room.id);

    const free = await setActiveGroupAndNotify(room.id, null, { unrestricted: true });
    assert.equal(free?.activeGroupId, null);
    assert.equal(free?.activeUnrestricted, true);

    const follow = await setActiveGroupAndNotify(room.id, null);
    assert.equal(follow?.activeGroupId, null);
    assert.equal(follow?.activeUnrestricted, false);
  });

  it('deleteMachineFromClassroom and deleteClassroomById notify the classroom', async () => {
    const room = await createClassroom({
      id: `croom_${RUN_ID}_3`,
      name: `croom-repo-${RUN_ID}-3`,
      displayName: 'Classrooms Repo 3',
    });
    classroomIds.add(room.id);
    await openpathDb.insert(machines).values({
      id: `mach_${RUN_ID}_2`,
      hostname: `mach-repo-${RUN_ID}-2`,
      classroomId: room.id,
    });
    machineIds.add(`mach_${RUN_ID}_2`);

    const capture = await startOpenPathNotifyCapture();
    try {
      await deleteMachineFromClassroom(`mach_${RUN_ID}_2`, room.id);
      await deleteClassroomById(room.id);
      const events = await capture.waitForCount(2);
      assert.deepEqual(events, [
        { type: 'classroom', classroomId: room.id },
        { type: 'classroom', classroomId: room.id },
      ]);
    } finally {
      await capture.stop();
    }
  });

  it('updateCaptivePortalDomainsIfSupported returns true when the column exists', async () => {
    const room = await createClassroom({
      id: `croom_${RUN_ID}_4`,
      name: `croom-repo-${RUN_ID}-4`,
      displayName: 'Classrooms Repo 4',
    });
    classroomIds.add(room.id);
    assert.equal(await updateCaptivePortalDomainsIfSupported(room.id, ['portal.example']), true);
    const [row] = await openpathDb.select().from(classrooms).where(eq(classrooms.id, room.id));
    assert.deepEqual(row.captivePortalDomains, ['portal.example']);
  });

  describe('machine decommission', () => {
    async function seedMachine(
      suffix: string,
      overrides: Partial<typeof machines.$inferInsert> = {}
    ) {
      const room = await createClassroom({
        id: `croom_${RUN_ID}_${suffix}`,
        name: `croom-repo-${RUN_ID}-${suffix}`,
        displayName: `Classrooms Repo ${suffix}`,
      });
      classroomIds.add(room.id);
      const machineId = `mach_${RUN_ID}_${suffix}`;
      const hostname = `mach-repo-${RUN_ID}-${suffix}`;
      await openpathDb.insert(machines).values({
        id: machineId,
        hostname,
        classroomId: room.id,
        ...overrides,
      });
      machineIds.add(machineId);
      return { classroomId: room.id, machineId, hostname };
    }

    async function readMachine(machineId: string) {
      const [row] = await openpathDb.select().from(machines).where(eq(machines.id, machineId));
      return row;
    }

    it('requestMachineDecommission sets pending with a uuid and publishes machine-refresh for that hostname', async () => {
      const { classroomId, machineId, hostname } = await seedMachine('d1');
      const capture = await startOpenPathNotifyCapture();
      try {
        const result = await requestMachineDecommission(machineId, classroomId, 'admin-user');
        assert.ok(typeof result === 'object');
        assert.match(result.commandId, UUID_V4);

        const row = await readMachine(machineId);
        assert.equal(row.decommissionCommandId, result.commandId);
        assert.equal(row.decommissionRequestedBy, 'admin-user');
        assert.ok(row.decommissionRequestedAt instanceof Date);
        assert.equal(row.decommissionStartedAt, null);
        assert.equal(row.decommissionFailedAt, null);

        const events = await capture.waitForCount(1);
        assert.deepEqual(events, [{ type: 'machine-refresh', hostnames: [hostname] }]);
      } finally {
        await capture.stop();
      }
    });

    it('request twice returns the same commandId', async () => {
      const { classroomId, machineId } = await seedMachine('d2');
      const first = await requestMachineDecommission(machineId, classroomId, 'admin-1');
      const second = await requestMachineDecommission(machineId, classroomId, 'admin-2');
      assert.ok(typeof first === 'object' && typeof second === 'object');
      assert.equal(second.commandId, first.commandId);
      assert.equal((await readMachine(machineId)).decommissionRequestedBy, 'admin-1');
    });

    it('request returns not_found for a missing machine or a machine of another classroom', async () => {
      const { classroomId, machineId } = await seedMachine('d3');
      assert.equal(
        await requestMachineDecommission(`missing_${RUN_ID}`, classroomId, 'u'),
        'not_found'
      );
      assert.equal(
        await requestMachineDecommission(machineId, `other_${RUN_ID}`, 'u'),
        'not_found'
      );
      assert.equal((await readMachine(machineId)).decommissionCommandId, null);
    });

    it('request on a finally failed decommission reports already_failed and keeps the state', async () => {
      const failedAt = new Date('2026-12-01T10:00:00.000Z');
      const { classroomId, machineId } = await seedMachine('d4', {
        decommissionCommandId: '11111111-1111-4111-8111-111111111111',
        decommissionRequestedAt: new Date('2026-12-01T09:00:00.000Z'),
        decommissionStartedAt: new Date('2026-12-01T09:05:00.000Z'),
        decommissionFailedAt: failedAt,
        decommissionAttempt: 5,
        decommissionLastError: 'boom',
      });
      assert.equal(await requestMachineDecommission(machineId, classroomId, 'u'), 'already_failed');
      const row = await readMachine(machineId);
      assert.equal(row.decommissionCommandId, '11111111-1111-4111-8111-111111111111');
      assert.equal(row.decommissionFailedAt?.toISOString(), failedAt.toISOString());
    });

    it('cancel clears a pending decommission and publishes machine-refresh', async () => {
      const { classroomId, machineId, hostname } = await seedMachine('d5');
      await requestMachineDecommission(machineId, classroomId, 'admin');
      const capture = await startOpenPathNotifyCapture();
      try {
        assert.equal(await cancelMachineDecommission(machineId, classroomId), 'cancelled');
        const row = await readMachine(machineId);
        assert.equal(row.decommissionCommandId, null);
        assert.equal(row.decommissionRequestedAt, null);
        assert.equal(row.decommissionRequestedBy, null);
        assert.equal(row.decommissionStartedAt, null);
        assert.equal(row.decommissionAttempt, null);
        assert.equal(row.decommissionFailedAt, null);
        assert.equal(row.decommissionLastError, null);

        const events = await capture.waitForCount(1);
        assert.deepEqual(events, [{ type: 'machine-refresh', hostnames: [hostname] }]);
      } finally {
        await capture.stop();
      }
    });

    it('cancel after started rejects and leaves the command intact', async () => {
      const { classroomId, machineId } = await seedMachine('d6', {
        decommissionCommandId: '22222222-2222-4222-8222-222222222222',
        decommissionRequestedAt: new Date(),
        decommissionStartedAt: new Date(),
      });
      const capture = await startOpenPathNotifyCapture();
      try {
        assert.equal(await cancelMachineDecommission(machineId, classroomId), 'not_pending');
        assert.equal(
          (await readMachine(machineId)).decommissionCommandId,
          '22222222-2222-4222-8222-222222222222'
        );
        assert.equal(
          (await capture.waitForCount(1, 300)).length,
          0,
          'rejected cancel must not notify'
        );
      } finally {
        await capture.stop();
      }
    });

    it('cancel with no decommission is not_pending; missing or foreign machine is not_found', async () => {
      const { classroomId, machineId } = await seedMachine('d7');
      assert.equal(await cancelMachineDecommission(machineId, classroomId), 'not_pending');
      assert.equal(await cancelMachineDecommission(`missing_${RUN_ID}`, classroomId), 'not_found');
      assert.equal(await cancelMachineDecommission(machineId, `other_${RUN_ID}`), 'not_found');
    });
  });
});
