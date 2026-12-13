import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';

import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import {
  addGroupToTeacherRole,
  getRoleByUserId,
  getRolesByUserId,
  getRolesByUserIds,
  hasExpiredRoleForUser,
  insertRole,
  isRoleActive,
  removeGroupFromAllRoles,
  removeGroupFromTeacherRole,
} from '../src/db/openpath-repos/roles.repo.js';
import { findUserIdById, getUserById } from '../src/db/openpath-repos/users.repo.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const userIds = new Set<string>();
const groupIds = new Set<string>();

async function seedGroup(id: string): Promise<string> {
  groupIds.add(id);
  await openpathDb
    .insert(openpathSchema.whitelistGroups)
    .values({
      id,
      name: `name-${id}`,
      displayName: `Group ${id}`,
      enabled: 1,
    })
    .onConflictDoNothing();
  return id;
}

async function seedUser(suffix: string): Promise<string> {
  const id = `urepo_${RUN_ID}_${suffix}`;
  userIds.add(id);
  await openpathDb.insert(openpathSchema.users).values({
    id,
    email: `urepo-${RUN_ID}-${suffix}@test.local`,
    name: `Users Repo ${suffix}`,
    passwordHash: 'hashed',
    isActive: true,
    emailVerified: true,
  });
  return id;
}

after(async () => {
  const ids = [...userIds];
  if (ids.length > 0) {
    await openpathDb.delete(openpathSchema.roles).where(inArray(openpathSchema.roles.userId, ids));
    await openpathDb.delete(openpathSchema.users).where(inArray(openpathSchema.users.id, ids));
  }
  const gIds = [...groupIds];
  if (gIds.length > 0) {
    await openpathDb
      .delete(openpathSchema.whitelistGroups)
      .where(inArray(openpathSchema.whitelistGroups.id, gIds));
  }
});

describe('roles.repo + users.repo', () => {
  it('addGroupToTeacherRole creates a teacher role, then merges group ids uniquely', async () => {
    const userId = await seedUser('teacher');
    await seedGroup('g1');
    await seedGroup('g2');
    await addGroupToTeacherRole({ userId, groupId: 'g1', createdBy: userId });
    await addGroupToTeacherRole({ userId, groupId: 'g2', createdBy: userId });
    await addGroupToTeacherRole({ userId, groupId: 'g1', createdBy: userId });

    const rolesAfter = await getRolesByUserId(userId);
    assert.equal(rolesAfter.length, 1);
    assert.deepEqual(rolesAfter[0].groupIds, ['g1', 'g2']);

    const joinRowsAfterAdd = await openpathDb
      .select({ groupId: openpathSchema.roleGroups.groupId })
      .from(openpathSchema.roleGroups)
      .where(eq(openpathSchema.roleGroups.roleId, rolesAfter[0].id));
    assert.deepEqual(joinRowsAfterAdd.map((row) => row.groupId).sort(), ['g1', 'g2']);

    await removeGroupFromTeacherRole({ userId, groupId: 'g1' });
    const afterRemove = await getRolesByUserId(userId);
    assert.deepEqual(afterRemove[0].groupIds, ['g2']);

    const removedCount = await removeGroupFromAllRoles('g2');
    assert.ok(removedCount >= 1);
    const afterRemoveAll = await getRolesByUserId(userId);
    assert.deepEqual(afterRemoveAll[0].groupIds, []);
  });

  it('enforces expiresAt boundary (null, future, === now, past) across reads, hasExpiredRoleForUser, and addGroupToTeacherRole', async () => {
    const now = new Date('2026-06-01T12:00:00.000Z');
    const past = new Date('2026-06-01T11:59:59.000Z');
    const future = new Date('2026-06-01T12:00:01.000Z');

    assert.equal(isRoleActive({ expiresAt: null }, now), true);
    assert.equal(isRoleActive({ expiresAt: future }, now), true);
    assert.equal(isRoleActive({ expiresAt: now }, now), false);
    assert.equal(isRoleActive({ expiresAt: past }, now), false);

    const nullUser = await seedUser('exp_null');
    const futureUser = await seedUser('exp_future');
    const exactUser = await seedUser('exp_exact');
    const pastUser = await seedUser('exp_past');
    const noRoleUser = await seedUser('exp_none');

    await seedGroup('g1');
    await seedGroup('g2');
    await seedGroup('g3');
    await seedGroup('g4');

    await insertRole({
      id: `r_null_${RUN_ID}`,
      userId: nullUser,
      role: 'teacher',
      groupIds: ['g1'],
      createdBy: nullUser,
      expiresAt: null,
    });
    await insertRole({
      id: `r_fut_${RUN_ID}`,
      userId: futureUser,
      role: 'teacher',
      groupIds: ['g2'],
      createdBy: futureUser,
      expiresAt: future,
    });
    await insertRole({
      id: `r_eq_${RUN_ID}`,
      userId: exactUser,
      role: 'teacher',
      groupIds: ['g3'],
      createdBy: exactUser,
      expiresAt: now,
    });
    await insertRole({
      id: `r_past_${RUN_ID}`,
      userId: pastUser,
      role: 'teacher',
      groupIds: ['g4'],
      createdBy: pastUser,
      expiresAt: past,
    });

    assert.equal((await getRolesByUserId(nullUser, now)).length, 1);
    assert.equal((await getRolesByUserId(futureUser, now)).length, 1);
    assert.equal((await getRolesByUserId(exactUser, now)).length, 0);
    assert.equal((await getRolesByUserId(pastUser, now)).length, 0);

    assert.ok(await getRoleByUserId(nullUser, now));
    assert.ok(await getRoleByUserId(futureUser, now));
    assert.equal(await getRoleByUserId(exactUser, now), undefined);
    assert.equal(await getRoleByUserId(pastUser, now), undefined);

    const batch = await getRolesByUserIds([nullUser, futureUser, exactUser, pastUser], now);
    assert.deepEqual(batch.map((r) => r.userId).sort(), [nullUser, futureUser].sort());

    assert.equal(await hasExpiredRoleForUser(nullUser, now), false);
    assert.equal(await hasExpiredRoleForUser(futureUser, now), false);
    assert.equal(await hasExpiredRoleForUser(exactUser, now), true);
    assert.equal(await hasExpiredRoleForUser(pastUser, now), true);
    assert.equal(await hasExpiredRoleForUser(noRoleUser, now), false);

    await assert.rejects(
      () => addGroupToTeacherRole({ userId: pastUser, groupId: 'g9', createdBy: pastUser, now }),
      /Cannot add group to expired role/
    );
    await assert.rejects(
      () => addGroupToTeacherRole({ userId: exactUser, groupId: 'g9', createdBy: exactUser, now }),
      /Cannot add group to expired role/
    );
  });

  it('users.repo reads project the same columns as the old lib helpers', async () => {
    const userId = await seedUser('reader');
    const user = await getUserById(userId);
    assert.deepEqual(user, {
      id: userId,
      email: `urepo-${RUN_ID}-reader@test.local`,
      name: 'Users Repo reader',
    });
    assert.equal(await findUserIdById(userId), userId);
    assert.equal(await findUserIdById(`missing_${RUN_ID}`), undefined);
  });
});
