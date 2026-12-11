import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { and, eq } from 'drizzle-orm';

import { db, schema } from '../src/db/index.js';
import { classrooms, machines, openpathDb } from '../src/db/openpath.js';
import { deleteClassroomRecord } from '../src/services/classrooms/classroom-exemptions.service.js';
import { deleteClassroomForTenant } from '../src/services/classrooms/classroom-delete.service.js';
import { acquireTestDbLock, releaseTestDbLock, resetDb } from './test-db.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const ORG_A = `org_delete_a_${RUN_ID}`;
const ORG_B = `org_delete_b_${RUN_ID}`;
const ADMIN_A = `admin_delete_a_${RUN_ID}`;
const ADMIN_B = `admin_delete_b_${RUN_ID}`;

const ctxA = { organizationId: ORG_A, userRole: 'admin' as const, user: { sub: ADMIN_A } };
const ctxB = { organizationId: ORG_B, userRole: 'admin' as const, user: { sub: ADMIN_B } };

interface SeededClassroom {
  classroomId: string;
  linkId: string;
}

let counter = 0;

async function seedClassroom(organizationId: string, suffix: string): Promise<SeededClassroom> {
  counter += 1;
  const classroomId = `croom_delete_${RUN_ID}_${suffix}_${String(counter)}`;
  const linkId = `link_delete_${RUN_ID}_${suffix}_${String(counter)}`;
  await openpathDb.insert(classrooms).values({
    id: classroomId,
    name: classroomId,
    displayName: classroomId,
  });
  await db.insert(schema.cpOrganizationClassrooms).values({
    id: linkId,
    organizationId,
    classroomId,
  });
  return { classroomId, linkId };
}

async function seedMachine(classroomId: string, suffix: string): Promise<string> {
  const machineId = `machine_delete_${RUN_ID}_${suffix}_${String(counter)}`;
  await openpathDb.insert(machines).values({
    id: machineId,
    hostname: `machine-delete-${RUN_ID}-${suffix}`,
    classroomId,
  });
  return machineId;
}

async function assertTrpcError(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => (error as { code?: string }).code === code);
}

async function countDeleteOperations(classroomId: string): Promise<number> {
  const rows = await db
    .select()
    .from(schema.cpMutationOperations)
    .where(
      and(
        eq(schema.cpMutationOperations.operationType, 'classrooms.delete_classroom'),
        eq(schema.cpMutationOperations.idempotencyKey, `${ORG_A}:${classroomId}`)
      )
    );
  return rows.length;
}

describe('classroom-delete.service', () => {
  before(async () => {
    await acquireTestDbLock();
    await resetDb();
    await db.insert(schema.cpOrganizations).values([
      { id: ORG_A, name: `Delete A ${RUN_ID}`, createdBy: ADMIN_A },
      { id: ORG_B, name: `Delete B ${RUN_ID}`, createdBy: ADMIN_B },
    ]);
  });

  after(async () => {
    try {
      await resetDb();
    } finally {
      await releaseTestDbLock();
    }
  });

  it('deletes an empty classroom, its organization link and records the operation', async () => {
    const { classroomId, linkId } = await seedClassroom(ORG_A, 'empty');

    await deleteClassroomForTenant({ ctx: ctxA, classroomId });

    const [classroom] = await openpathDb
      .select()
      .from(classrooms)
      .where(eq(classrooms.id, classroomId));
    assert.equal(classroom, undefined);
    const [link] = await db
      .select()
      .from(schema.cpOrganizationClassrooms)
      .where(eq(schema.cpOrganizationClassrooms.id, linkId));
    assert.equal(link, undefined);

    const operations = await db
      .select()
      .from(schema.cpMutationOperations)
      .where(
        and(
          eq(schema.cpMutationOperations.operationType, 'classrooms.delete_classroom'),
          eq(schema.cpMutationOperations.idempotencyKey, `${ORG_A}:${classroomId}`)
        )
      );
    assert.equal(operations.length, 1);
    assert.equal(operations[0]?.status, 'completed');
  });

  it('refuses to delete a classroom with machines before creating an operation', async () => {
    const { classroomId, linkId } = await seedClassroom(ORG_A, 'busy');
    await seedMachine(classroomId, 'busy');

    await assertTrpcError(deleteClassroomForTenant({ ctx: ctxA, classroomId }), 'CONFLICT');

    const [classroom] = await openpathDb
      .select()
      .from(classrooms)
      .where(eq(classrooms.id, classroomId));
    assert.ok(classroom, 'classroom must survive a blocked delete');
    const [link] = await db
      .select()
      .from(schema.cpOrganizationClassrooms)
      .where(eq(schema.cpOrganizationClassrooms.id, linkId));
    assert.ok(link, 'organization link must survive a blocked delete');
    assert.equal(await countDeleteOperations(classroomId), 0);
  });

  it('rejects a classroom that belongs to another organization before touching it', async () => {
    const { classroomId, linkId } = await seedClassroom(ORG_A, 'foreign');
    const machineId = await seedMachine(classroomId, 'foreign');

    await assertTrpcError(deleteClassroomForTenant({ ctx: ctxB, classroomId }), 'NOT_FOUND');

    const [classroom] = await openpathDb
      .select()
      .from(classrooms)
      .where(eq(classrooms.id, classroomId));
    assert.ok(classroom);
    const [link] = await db
      .select()
      .from(schema.cpOrganizationClassrooms)
      .where(eq(schema.cpOrganizationClassrooms.id, linkId));
    assert.ok(link);
    const [machine] = await openpathDb.select().from(machines).where(eq(machines.id, machineId));
    assert.ok(machine);
  });

  it('deletes the classroom after the last machine row is gone (completed ACK)', async () => {
    const { classroomId, linkId } = await seedClassroom(ORG_A, 'acked');
    const machineId = await seedMachine(classroomId, 'acked');

    await openpathDb.delete(machines).where(eq(machines.id, machineId));
    await deleteClassroomForTenant({ ctx: ctxA, classroomId });

    const [classroom] = await openpathDb
      .select()
      .from(classrooms)
      .where(eq(classrooms.id, classroomId));
    assert.equal(classroom, undefined);
    const [link] = await db
      .select()
      .from(schema.cpOrganizationClassrooms)
      .where(eq(schema.cpOrganizationClassrooms.id, linkId));
    assert.equal(link, undefined);
  });

  it('keeps the classroom when a machine enrolls while the conditional delete is waiting', async () => {
    const { classroomId } = await seedClassroom(ORG_A, 'race');

    let releaseInsert = (): void => undefined;
    let markInsertStarted = (): void => undefined;
    const insertStarted = new Promise<void>((resolve) => {
      markInsertStarted = resolve;
    });
    const insertMayCommit = new Promise<void>((resolve) => {
      releaseInsert = resolve;
    });

    const insertTransaction = openpathDb.transaction(async (tx) => {
      await tx.insert(machines).values({
        id: `machine_delete_race_${RUN_ID}`,
        hostname: `machine-delete-race-${RUN_ID}`,
        classroomId,
      });
      markInsertStarted();
      await insertMayCommit;
    });

    await insertStarted;
    const deletePromise = assertTrpcError(deleteClassroomRecord(classroomId), 'CONFLICT');
    await new Promise((resolve) => setTimeout(resolve, 100));
    releaseInsert();
    await insertTransaction;

    await deletePromise;
    const [classroom] = await openpathDb
      .select()
      .from(classrooms)
      .where(eq(classrooms.id, classroomId));
    assert.ok(classroom, 'the raced classroom must survive');
  });
});
