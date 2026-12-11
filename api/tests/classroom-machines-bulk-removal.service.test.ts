import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { and, eq, inArray } from 'drizzle-orm';

import { db, schema } from '../src/db/index.js';
import { classrooms, machines, openpathDb } from '../src/db/openpath.js';
import {
  forgetClassroomMachinesForTenant,
  requestClassroomMachinesDecommissionForTenant,
  requestMachineDecommissionForTenant,
} from '../src/services/classrooms/classroom-machine-removal.service.js';
import { acquireTestDbLock, releaseTestDbLock, resetDb } from './test-db.js';
import { startOpenPathNotifyCapture } from './helpers/openpath-notify.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const ORG_A = `org_bulk_removal_a_${RUN_ID}`;
const ORG_B = `org_bulk_removal_b_${RUN_ID}`;
const ADMIN_A = `admin_bulk_removal_a_${RUN_ID}`;
const ADMIN_B = `admin_bulk_removal_b_${RUN_ID}`;
const CLASSROOM_A = `croom_bulk_removal_a_${RUN_ID}`;
const CLASSROOM_B = `croom_bulk_removal_b_${RUN_ID}`;
const CLASSROOM_OTHER = `croom_bulk_removal_other_${RUN_ID}`;

const ctxA = { organizationId: ORG_A, userRole: 'admin' as const, user: { sub: ADMIN_A } };
const ctxB = { organizationId: ORG_B, userRole: 'admin' as const, user: { sub: ADMIN_B } };

let machineCounter = 0;

async function seedMachine(
  classroomId: string,
  suffix: string,
  overrides: Partial<typeof machines.$inferInsert> = {}
): Promise<{ id: string; hostname: string }> {
  machineCounter += 1;
  const id = `machine_bulk_${RUN_ID}_${suffix}_${String(machineCounter)}`;
  const hostname = `machine-bulk-${RUN_ID}-${suffix}-${String(machineCounter)}`;
  await openpathDb.insert(machines).values({ id, hostname, classroomId, ...overrides });
  return { id, hostname };
}

async function readMachines(classroomId: string) {
  return openpathDb.select().from(machines).where(eq(machines.classroomId, classroomId));
}

async function listOperations(operationType: string, classroomId: string) {
  return db
    .select()
    .from(schema.cpMutationOperations)
    .where(
      and(
        eq(schema.cpMutationOperations.operationType, operationType),
        eq(schema.cpMutationOperations.idempotencyKey, `${ORG_A}:${classroomId}`)
      )
    );
}

async function assertTrpcError(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => (error as { code?: string }).code === code);
}

describe('classroom-machine-removal.service bulk operations', () => {
  before(async () => {
    await acquireTestDbLock();
    await resetDb();
    for (const classroomId of [CLASSROOM_A, CLASSROOM_B, CLASSROOM_OTHER]) {
      await openpathDb.insert(classrooms).values({
        id: classroomId,
        name: classroomId,
        displayName: classroomId,
      });
    }
    await db.insert(schema.cpOrganizations).values([
      { id: ORG_A, name: `Bulk Removal A ${RUN_ID}`, createdBy: ADMIN_A },
      { id: ORG_B, name: `Bulk Removal B ${RUN_ID}`, createdBy: ADMIN_B },
    ]);
    await db.insert(schema.cpOrganizationClassrooms).values([
      { id: `link_bulk_a_${RUN_ID}`, organizationId: ORG_A, classroomId: CLASSROOM_A },
      { id: `link_bulk_other_${RUN_ID}`, organizationId: ORG_A, classroomId: CLASSROOM_OTHER },
      { id: `link_bulk_b_${RUN_ID}`, organizationId: ORG_B, classroomId: CLASSROOM_B },
    ]);
  });

  after(async () => {
    try {
      await resetDb();
    } finally {
      await releaseTestDbLock();
    }
  });

  it('bulk-decommissions every eligible machine once, emits one refresh and records one operation', async () => {
    const first = await seedMachine(CLASSROOM_A, 'first');
    const second = await seedMachine(CLASSROOM_A, 'second');
    const capture = await startOpenPathNotifyCapture();
    try {
      const result = await requestClassroomMachinesDecommissionForTenant({
        ctx: ctxA,
        classroomId: CLASSROOM_A,
      });
      assert.deepEqual(result, { requested: 2, skipped: 0 });

      const rows = await readMachines(CLASSROOM_A);
      assert.equal(rows.length, 2);
      assert.ok(rows.every((row) => row.decommissionRequestedBy === ADMIN_A));
      assert.ok(rows.every((row) => typeof row.decommissionCommandId === 'string'));
      assert.notEqual(
        rows.find((row) => row.id === first.id)?.decommissionCommandId,
        rows.find((row) => row.id === second.id)?.decommissionCommandId
      );

      const events = await capture.waitForCount(1);
      assert.equal(events.length, 1);
      assert.equal(events[0]?.type, 'machine-refresh');
      assert.deepEqual(
        [...(events[0]?.hostnames ?? [])].sort(),
        [first.hostname, second.hostname].sort()
      );

      const repeated = await requestClassroomMachinesDecommissionForTenant({
        ctx: ctxA,
        classroomId: CLASSROOM_A,
      });
      assert.deepEqual(repeated, { requested: 0, skipped: 2 });
      const after = await readMachines(CLASSROOM_A);
      assert.deepEqual(
        after.map((row) => row.decommissionCommandId),
        rows.map((row) => row.decommissionCommandId)
      );

      const operations = await listOperations(
        'classrooms.decommission_classroom_machines',
        CLASSROOM_A
      );
      assert.equal(operations.length, 1);
      assert.equal(operations[0]?.status, 'completed');
    } finally {
      await capture.stop();
    }
  });

  it('bulk decommission skips pending and finally failed machines', async () => {
    await openpathDb.delete(machines).where(eq(machines.classroomId, CLASSROOM_OTHER));
    const pending = await seedMachine(CLASSROOM_OTHER, 'pending');
    const failed = await seedMachine(CLASSROOM_OTHER, 'failed', {
      decommissionCommandId: '11111111-1111-4111-8111-111111111111',
      decommissionRequestedAt: new Date(),
      decommissionFailedAt: new Date(),
    });
    const fresh = await seedMachine(CLASSROOM_OTHER, 'fresh');

    const requested = await requestMachineDecommissionForTenant({
      ctx: ctxA,
      input: { machineId: pending.id, classroomId: CLASSROOM_OTHER },
    });

    const result = await requestClassroomMachinesDecommissionForTenant({
      ctx: ctxA,
      classroomId: CLASSROOM_OTHER,
    });
    assert.deepEqual(result, { requested: 1, skipped: 2 });

    const rows = await readMachines(CLASSROOM_OTHER);
    assert.equal(
      rows.find((row) => row.id === pending.id)?.decommissionCommandId,
      requested.commandId
    );
    assert.equal(
      rows.find((row) => row.id === failed.id)?.decommissionCommandId,
      '11111111-1111-4111-8111-111111111111'
    );
    assert.equal(rows.find((row) => row.id === fresh.id)?.decommissionRequestedBy, ADMIN_A);
  });

  it('bulk forget removes every machine of the classroom only and is idempotent', async () => {
    await openpathDb.delete(machines).where(eq(machines.classroomId, CLASSROOM_A));
    await seedMachine(CLASSROOM_A, 'forget-one');
    await seedMachine(CLASSROOM_A, 'forget-two');
    const untouched = await seedMachine(CLASSROOM_OTHER, 'untouched');

    const capture = await startOpenPathNotifyCapture();
    try {
      const first = await forgetClassroomMachinesForTenant({
        ctx: ctxA,
        classroomId: CLASSROOM_A,
      });
      assert.deepEqual(first, { removed: 2 });
      assert.equal((await readMachines(CLASSROOM_A)).length, 0);

      const [other] = await openpathDb.select().from(machines).where(eq(machines.id, untouched.id));
      assert.ok(other);

      const events = await capture.waitForCount(1);
      assert.deepEqual(events, [{ type: 'classroom', classroomId: CLASSROOM_A }]);

      const repeated = await forgetClassroomMachinesForTenant({
        ctx: ctxA,
        classroomId: CLASSROOM_A,
      });
      assert.deepEqual(repeated, { removed: 0 });

      const operations = await listOperations('classrooms.forget_classroom_machines', CLASSROOM_A);
      assert.equal(operations.length, 1);
      assert.equal(operations[0]?.status, 'completed');
    } finally {
      await capture.stop();
    }
  });

  it('bulk operations cannot touch a classroom of another organization', async () => {
    const machine = await seedMachine(CLASSROOM_B, 'foreign');

    await assertTrpcError(
      requestClassroomMachinesDecommissionForTenant({ ctx: ctxB, classroomId: CLASSROOM_A }),
      'NOT_FOUND'
    );
    await assertTrpcError(
      forgetClassroomMachinesForTenant({ ctx: ctxB, classroomId: CLASSROOM_A }),
      'NOT_FOUND'
    );

    const rows = await openpathDb
      .select()
      .from(machines)
      .where(inArray(machines.id, [machine.id]));
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.decommissionCommandId, null);
    const operations = await db
      .select()
      .from(schema.cpMutationOperations)
      .where(eq(schema.cpMutationOperations.organizationId, ORG_B));
    assert.equal(operations.length, 0);
  });
});
