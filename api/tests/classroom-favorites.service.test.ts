import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';

import { db, schema } from '../src/db/index.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import {
  listFavoriteClassroomsForTenant,
  setFavoriteClassroomForTenant,
} from '../src/services/classrooms/classroom-favorites.service.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const ORG_ID = `org_favorites_${RUN_ID}`;
const USER_ID = `favsvc_user_${RUN_ID}`;
const ORG_CLASSROOM = `favsvc_org_${RUN_ID}`;
const FOREIGN_CLASSROOM = `favsvc_foreign_${RUN_ID}`;

before(async () => {
  await db.insert(schema.cpOrganizations).values({
    id: ORG_ID,
    name: `Favorites ${RUN_ID}`,
    createdBy: 'favorites-test',
  });
  await openpathDb.insert(openpathSchema.users).values({
    id: USER_ID,
    email: `${USER_ID}@test.local`,
    name: 'Favorites Service Test User',
    passwordHash: 'hashed',
    isActive: true,
    emailVerified: true,
  });
  await openpathDb.insert(openpathSchema.classrooms).values([
    { id: ORG_CLASSROOM, name: `favsvc-org-${RUN_ID}`, displayName: 'Org Classroom' },
    { id: FOREIGN_CLASSROOM, name: `favsvc-foreign-${RUN_ID}`, displayName: 'Foreign' },
  ]);
  await db.insert(schema.cpOrganizationClassrooms).values({
    id: `oc_favsvc_${RUN_ID}`,
    organizationId: ORG_ID,
    userRole: 'admin',
    classroomId: ORG_CLASSROOM,
  });
});

after(async () => {
  await openpathDb
    .delete(openpathSchema.userFavoriteClassrooms)
    .where(eq(openpathSchema.userFavoriteClassrooms.userId, USER_ID));
  await db
    .delete(schema.cpOrganizationClassrooms)
    .where(eq(schema.cpOrganizationClassrooms.organizationId, ORG_ID));
  await db.delete(schema.cpOrganizations).where(eq(schema.cpOrganizations.id, ORG_ID));
  await openpathDb
    .delete(openpathSchema.classrooms)
    .where(inArray(openpathSchema.classrooms.id, [ORG_CLASSROOM, FOREIGN_CLASSROOM]));
  await openpathDb.delete(openpathSchema.users).where(eq(openpathSchema.users.id, USER_ID));
});

describe('classroom-favorites.service', () => {
  it('marks and unmarks a favorite of an org classroom', async () => {
    const params = { organizationId: ORG_ID, userRole: 'admin', userId: USER_ID };

    assert.deepEqual(await listFavoriteClassroomsForTenant(params), { classroomIds: [] });
    assert.deepEqual(
      await setFavoriteClassroomForTenant({
        ...params,
        classroomId: ORG_CLASSROOM,
        favorite: true,
      }),
      { classroomIds: [ORG_CLASSROOM] }
    );
    assert.deepEqual(
      await setFavoriteClassroomForTenant({
        ...params,
        classroomId: ORG_CLASSROOM,
        favorite: false,
      }),
      { classroomIds: [] }
    );
  });

  it('rejects favoriting a classroom outside the org and hides stray favorites', async () => {
    const params = { organizationId: ORG_ID, userRole: 'admin', userId: USER_ID };

    await assert.rejects(
      setFavoriteClassroomForTenant({ ...params, classroomId: FOREIGN_CLASSROOM, favorite: true }),
      (error: unknown) => (error as { code?: string }).code === 'NOT_FOUND'
    );

    await openpathDb
      .insert(openpathSchema.userFavoriteClassrooms)
      .values({ userId: USER_ID, classroomId: FOREIGN_CLASSROOM });
    assert.deepEqual(await listFavoriteClassroomsForTenant(params), { classroomIds: [] });
  });
});
