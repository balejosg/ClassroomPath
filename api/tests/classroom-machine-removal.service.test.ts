import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';

import { db, schema } from '../src/db/index.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { readReason } from '../src/openpath/request-log.js';
import {
  cancelMachineDecommissionForTenant,
  forgetMachineForTenant,
  requestMachineDecommissionForTenant,
} from '../src/services/classrooms/classroom-machine-removal.service.js';
import { acquireTestDbLock, releaseTestDbLock } from './test-db.js';
import { startOpenPathNotifyCapture } from './helpers/openpath-notify.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const ORG_A = `org_machine_removal_a_${RUN_ID}`;
const ORG_B = `org_machine_removal_b_${RUN_ID}`;
const ADMIN_A = `admin_machine_removal_a_${RUN_ID}`;
const ADMIN_B = `admin_machine_removal_b_${RUN_ID}`;
const CLASSROOM_A = `croom_machine_removal_a_${RUN_ID}`;
const CLASSROOM_OTHER = `croom_machine_removal_o_${RUN_ID}`;

const ctxA = { organizationId: ORG_A, userRole: 'admin' as const, user: { sub: ADMIN_A } };
const ctxB = { organizationId: ORG_B, userRole: 'admin' as const, user: { sub: ADMIN_B } };

const machineIds: string[] = [];

async function seedMachine(
  suffix: string,
  overrides: Partial<typeof openpathSchema.machines.$inferInsert> = {}
) {
  const id = `machine_removal_${RUN_ID}_${suffix}`;
  machineIds.push(id);
  await openpathDb.insert(openpathSchema.machines).values({
    id,
    hostname: `machine-removal-${RUN_ID}-${suffix}`,
    classroomId: CLASSROOM_A,
    ...overrides,
  });
  return { id, hostname: `machine-removal-${RUN_ID}-${suffix}` };
}

async function readMachine(id: string) {
  const [row] = await openpathDb
    .select()
    .from(openpathSchema.machines)
    .where(eq(openpathSchema.machines.id, id));
  return row;
}

async function assertTrpcError(promise: Promise<unknown>, code: string, reason?: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal((error as { code?: string }).code, code);
    if (reason !== undefined) assert.equal(readReason(error), reason);
    return true;
  });
}

describe('classroom-machine-removal.service', () => {
  before(async () => {
    await acquireTestDbLock();
    for (const classroomId of [CLASSROOM_A, CLASSROOM_OTHER]) {
      await openpathDb.insert(openpathSchema.classrooms).values({
        id: classroomId,
        name: classroomId,
        displayName: classroomId,
      });
    }
    await db.insert(schema.cpOrganizations).values([
      { id: ORG_A, name: `Machine Removal A ${RUN_ID}`, createdBy: ADMIN_A },
      { id: ORG_B, name: `Machine Removal B ${RUN_ID}`, createdBy: ADMIN_B },
    ]);
    await db
      .insert(schema.cpOrganizationClassrooms)
      .values([{ id: `link_a_${RUN_ID}`, organizationId: ORG_A, classroomId: CLASSROOM_A }]);
  });

  after(async () => {
    try {
      if (machineIds.length > 0) {
        await openpathDb
          .delete(openpathSchema.machines)
          .where(inArray(openpathSchema.machines.id, machineIds));
      }
      await db
        .delete(schema.cpOrganizations)
        .where(inArray(schema.cpOrganizations.id, [ORG_A, ORG_B]));
      await openpathDb
        .delete(openpathSchema.classrooms)
        .where(inArray(openpathSchema.classrooms.id, [CLASSROOM_A, CLASSROOM_OTHER]));
    } finally {
      await releaseTestDbLock();
    }
  });

  it('requests a decommission, records the requesting user and is idempotent', async () => {
    const machine = await seedMachine('req');
    const capture = await startOpenPathNotifyCapture();
    try {
      const first = await requestMachineDecommissionForTenant({
        ctx: ctxA,
        input: { machineId: machine.id, classroomId: CLASSROOM_A },
      });
      const second = await requestMachineDecommissionForTenant({
        ctx: ctxA,
        input: { machineId: machine.id, classroomId: CLASSROOM_A },
      });
      assert.equal(second.commandId, first.commandId);
      assert.equal((await readMachine(machine.id)).decommissionRequestedBy, ADMIN_A);
      const events = await capture.waitForCount(2);
      assert.deepEqual(events[0], { type: 'machine-refresh', hostnames: [machine.hostname] });
    } finally {
      await capture.stop();
    }
  });

  it('maps repository results to NOT_FOUND and CONFLICT', async () => {
    const failed = await seedMachine('failed', {
      decommissionCommandId: '33333333-3333-4333-8333-333333333333',
      decommissionRequestedAt: new Date(),
      decommissionStartedAt: new Date(),
      decommissionFailedAt: new Date(),
    });
    await assertTrpcError(
      requestMachineDecommissionForTenant({
        ctx: ctxA,
        input: { machineId: failed.id, classroomId: CLASSROOM_A },
      }),
      'CONFLICT',
      'decommission_already_failed'
    );
    await assertTrpcError(
      requestMachineDecommissionForTenant({
        ctx: ctxA,
        input: { machineId: `missing_${RUN_ID}`, classroomId: CLASSROOM_A },
      }),
      'NOT_FOUND',
      'machine_not_found'
    );
    await assertTrpcError(
      cancelMachineDecommissionForTenant({
        ctx: ctxA,
        input: { machineId: failed.id, classroomId: CLASSROOM_A },
      }),
      'CONFLICT',
      'decommission_not_pending'
    );
    await assertTrpcError(
      cancelMachineDecommissionForTenant({
        ctx: ctxA,
        input: { machineId: `missing_${RUN_ID}`, classroomId: CLASSROOM_A },
      }),
      'NOT_FOUND',
      'machine_not_found'
    );
  });

  it('cancels a pending decommission but rejects once the agent started', async () => {
    const machine = await seedMachine('cancel');
    await requestMachineDecommissionForTenant({
      ctx: ctxA,
      input: { machineId: machine.id, classroomId: CLASSROOM_A },
    });
    await cancelMachineDecommissionForTenant({
      ctx: ctxA,
      input: { machineId: machine.id, classroomId: CLASSROOM_A },
    });
    assert.equal((await readMachine(machine.id)).decommissionCommandId, null);

    await requestMachineDecommissionForTenant({
      ctx: ctxA,
      input: { machineId: machine.id, classroomId: CLASSROOM_A },
    });
    await openpathDb
      .update(openpathSchema.machines)
      .set({ decommissionStartedAt: new Date() })
      .where(eq(openpathSchema.machines.id, machine.id));
    await assertTrpcError(
      cancelMachineDecommissionForTenant({
        ctx: ctxA,
        input: { machineId: machine.id, classroomId: CLASSROOM_A },
      }),
      'CONFLICT',
      'decommission_not_pending'
    );
  });

  it('forgets a machine through the existing delete, NOT_FOUND when absent', async () => {
    const machine = await seedMachine('forget');
    await forgetMachineForTenant({
      ctx: ctxA,
      input: { machineId: machine.id, classroomId: CLASSROOM_A },
    });
    assert.equal(await readMachine(machine.id), undefined);
    await assertTrpcError(
      forgetMachineForTenant({
        ctx: ctxA,
        input: { machineId: machine.id, classroomId: CLASSROOM_A },
      }),
      'NOT_FOUND',
      'machine_not_found'
    );
  });

  it('rejects a classroom outside the caller organization before touching the machine', async () => {
    const machine = await seedMachine('foreign');
    for (const run of [
      requestMachineDecommissionForTenant,
      cancelMachineDecommissionForTenant,
      forgetMachineForTenant,
    ]) {
      await assertTrpcError(
        run({ ctx: ctxB, input: { machineId: machine.id, classroomId: CLASSROOM_A } }),
        'NOT_FOUND',
        'classroom_not_found'
      );
    }
    const row = await readMachine(machine.id);
    assert.ok(row, 'machine must still exist');
    assert.equal(row.decommissionCommandId, null);
  });
});
