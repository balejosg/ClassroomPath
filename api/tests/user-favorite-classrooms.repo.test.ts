import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';

import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import {
  addFavoriteClassroom,
  listFavoriteClassroomIdsForUser,
  removeFavoriteClassroom,
} from '../src/db/openpath-repos/user-favorite-classrooms.repo.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const USER_ID = `favrepo_user_${RUN_ID}`;
const OTHER_USER_ID = `favrepo_other_${RUN_ID}`;
const CLASSROOM_A = `favrepo_a_${RUN_ID}`;
const CLASSROOM_B = `favrepo_b_${RUN_ID}`;

before(async () => {
  await openpathDb.insert(openpathSchema.users).values(
    [USER_ID, OTHER_USER_ID].map((id) => ({
      id,
      email: `${id}@test.local`,
      name: 'Favorites Repo Test User',
      passwordHash: 'hashed',
      isActive: true,
      emailVerified: true,
    }))
  );
  await openpathDb.insert(openpathSchema.classrooms).values([
    { id: CLASSROOM_A, name: `favrepo-a-${RUN_ID}`, displayName: 'Fav A' },
    { id: CLASSROOM_B, name: `favrepo-b-${RUN_ID}`, displayName: 'Fav B' },
  ]);
});

after(async () => {
  await openpathDb
    .delete(openpathSchema.userFavoriteClassrooms)
    .where(inArray(openpathSchema.userFavoriteClassrooms.userId, [USER_ID, OTHER_USER_ID]));
  await openpathDb
    .delete(openpathSchema.classrooms)
    .where(inArray(openpathSchema.classrooms.id, [CLASSROOM_A, CLASSROOM_B]));
  await openpathDb
    .delete(openpathSchema.users)
    .where(inArray(openpathSchema.users.id, [USER_ID, OTHER_USER_ID]));
});

describe('user-favorite-classrooms.repo', () => {
  it('adds idempotently, filters by the given classroom ids and removes per user', async () => {
    await addFavoriteClassroom(USER_ID, CLASSROOM_A);
    await addFavoriteClassroom(USER_ID, CLASSROOM_A);
    await addFavoriteClassroom(USER_ID, CLASSROOM_B);
    await addFavoriteClassroom(OTHER_USER_ID, CLASSROOM_A);

    assert.deepEqual(
      (
        await listFavoriteClassroomIdsForUser({
          userId: USER_ID,
          classroomIds: [CLASSROOM_A, CLASSROOM_B],
        })
      ).sort(),
      [CLASSROOM_A, CLASSROOM_B].sort()
    );
    assert.deepEqual(
      await listFavoriteClassroomIdsForUser({ userId: USER_ID, classroomIds: [CLASSROOM_B] }),
      [CLASSROOM_B]
    );
    assert.deepEqual(
      await listFavoriteClassroomIdsForUser({ userId: USER_ID, classroomIds: [] }),
      []
    );

    await removeFavoriteClassroom(USER_ID, CLASSROOM_A);
    assert.deepEqual(
      await listFavoriteClassroomIdsForUser({
        userId: USER_ID,
        classroomIds: [CLASSROOM_A, CLASSROOM_B],
      }),
      [CLASSROOM_B]
    );
    assert.deepEqual(
      await listFavoriteClassroomIdsForUser({
        userId: OTHER_USER_ID,
        classroomIds: [CLASSROOM_A],
      }),
      [CLASSROOM_A]
    );
  });

  it('drops favorites when the classroom is deleted', async () => {
    await addFavoriteClassroom(USER_ID, CLASSROOM_B);
    await openpathDb
      .delete(openpathSchema.classrooms)
      .where(eq(openpathSchema.classrooms.id, CLASSROOM_B));

    const rows = await openpathDb
      .select()
      .from(openpathSchema.userFavoriteClassrooms)
      .where(eq(openpathSchema.userFavoriteClassrooms.classroomId, CLASSROOM_B));
    assert.equal(rows.length, 0);
  });
});
