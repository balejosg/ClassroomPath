import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, describe, it } from 'node:test';
import { inArray, sql } from 'drizzle-orm';

import { classrooms, machines, openpathDb } from '../src/db/openpath.js';
import {
  createClassroom,
  deleteMachineFromClassroom,
  forgetClassroomMachines,
} from '../src/db/openpath-repos/classrooms.repo.js';

// Both ways this wrapper removes a machine must record its token hash, so the
// agent left behind keeps failing open once unknown tokens are rejected.

const RUN_ID = Math.random().toString(36).slice(2, 10);
const classroomIds = new Set<string>();
const hashes = ['one', 'two', 'three'].map((name) =>
  createHash('sha256').update(`${RUN_ID}-${name}`).digest('hex')
);

after(async () => {
  await openpathDb.delete(classrooms).where(inArray(classrooms.id, [...classroomIds]));
  for (const hash of hashes) {
    await openpathDb.execute(sql`DELETE FROM removed_machine_tokens WHERE token_hash = ${hash}`);
  }
});

async function createRoom(): Promise<string> {
  const room = await createClassroom({
    id: `room_${RUN_ID}_removed`,
    name: `removed-${RUN_ID}`,
    displayName: 'Removed tokens',
  });
  classroomIds.add(room.id);
  return room.id;
}

async function addMachine(classroomId: string, name: string, hash: string | null): Promise<string> {
  const id = `mach_${RUN_ID}_${name}`;
  await openpathDb
    .insert(machines)
    .values({ id, hostname: `pc-${RUN_ID}-${name}`, classroomId, downloadTokenHash: hash });
  return id;
}

async function isRecorded(hash: string): Promise<boolean> {
  const result = await openpathDb.execute(
    sql`SELECT 1 FROM removed_machine_tokens WHERE token_hash = ${hash}`
  );
  return result.rows.length > 0;
}

describe('removed machine tokens', () => {
  it('records the hash of every machine the wrapper removes', async () => {
    const [first = '', second = '', third = ''] = hashes;
    const classroomId = await createRoom();
    const single = await addMachine(classroomId, 'single', first);
    await addMachine(classroomId, 'bulk', second);
    await addMachine(classroomId, 'bare', null);

    await deleteMachineFromClassroom(single, 'another-classroom');
    assert.equal(await isRecorded(first), false);
    await deleteMachineFromClassroom(single, classroomId);
    assert.equal(await isRecorded(first), true);
    assert.equal(await isRecorded(second), false);
    assert.equal(await isRecorded(third), false);

    assert.deepEqual(await forgetClassroomMachines(classroomId), { removed: 2 });
    assert.equal(await isRecorded(second), true);
  });
});
