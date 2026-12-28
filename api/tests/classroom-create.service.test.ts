import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';

import { db, schema } from '../src/db/index.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { createClassroom, getClassroomById } from '../src/db/openpath-repos/classrooms.repo.js';
import {
  getMutationOperationById,
  setMutationOperationProgress,
} from '../src/lib/cross-system-mutations.js';
import { getOrCreateOrganizationMutationOperation } from '../src/lib/organization-mutation-workflow/index.js';
import { createClassroomForTenant } from '../src/services/classrooms/classroom-create.service.js';
import { resetDb, withTestDbLock } from './test-db.js';

const ACTOR_ID = 'classroom_service_actor';
const ORG_ID = 'org_classroom_create_service';
const CTX = {
  organizationId: ORG_ID,
  userRole: 'admin',
  user: { sub: ACTOR_ID },
};

async function seedServiceOrganization(): Promise<void> {
  await resetDb();
  await openpathDb.insert(openpathSchema.users).values({
    id: ACTOR_ID,
    email: `${ACTOR_ID}@example.com`,
    name: 'Classroom Service Actor',
    passwordHash: 'hashed',
    isActive: true,
    emailVerified: true,
  });
  await db.insert(schema.cpOrganizations).values({
    id: ORG_ID,
    name: 'Classroom Create Service Org',
    createdBy: ACTOR_ID,
  });
  await db.insert(schema.cpMemberships).values({
    id: `mem_${ACTOR_ID}`,
    userId: ACTOR_ID,
    organizationId: ORG_ID,
    role: 'admin',
    invitedBy: ACTOR_ID,
  });
}

void describe('classroom-create.service', () => {
  void test('resumes a failed creation whose stored classroom exists and creates a new one when it is missing', async () => {
    await withTestDbLock(async () => {
      await seedServiceOrganization();

      const existingClassroom = await createClassroom({
        id: 'room_existing_failed',
        name: 'existing-room-upstream',
        displayName: 'Existing Room',
      });
      const existingOperation = await getOrCreateOrganizationMutationOperation({
        kind: 'classroomCreate',
        organizationId: ORG_ID,
        userId: ACTOR_ID,
        publicName: 'existing-room',
        displayName: 'Existing Room',
        captivePortalDomains: [],
      });
      await setMutationOperationProgress(existingOperation.id, {
        step: 'failed',
        status: 'failed',
        result: { classroomId: existingClassroom.id },
        lastError: { message: 'sync failed' },
      });

      const resumed = await createClassroomForTenant({
        ctx: CTX,
        input: { name: 'existing-room', displayName: 'Existing Room' },
      });

      assert.strictEqual(resumed.id, existingClassroom.id);
      const classroomsAfterResume = await openpathDb.select().from(openpathSchema.classrooms);
      assert.strictEqual(classroomsAfterResume.length, 1);
      const resumedOperation = await getMutationOperationById(existingOperation.id);
      assert.strictEqual(resumedOperation?.status, 'completed');
      assert.strictEqual(resumedOperation?.result.classroomId, existingClassroom.id);
      const existingLinks = await db
        .select()
        .from(schema.cpOrganizationClassrooms)
        .where(eq(schema.cpOrganizationClassrooms.classroomId, existingClassroom.id));
      assert.strictEqual(existingLinks.length, 1);

      const missingOperation = await getOrCreateOrganizationMutationOperation({
        kind: 'classroomCreate',
        organizationId: ORG_ID,
        userId: ACTOR_ID,
        publicName: 'missing-room',
        displayName: 'Missing Room',
        captivePortalDomains: [],
      });
      await setMutationOperationProgress(missingOperation.id, {
        step: 'failed',
        status: 'failed',
        result: { classroomId: 'room_missing_from_openpath' },
        lastError: { message: 'sync failed' },
      });

      const recreated = await createClassroomForTenant({
        ctx: CTX,
        input: { name: 'missing-room', displayName: 'Missing Room' },
      });

      assert.notStrictEqual(recreated.id, 'room_missing_from_openpath');
      assert.ok(await getClassroomById(recreated.id));
      const classroomsAfterCreate = await openpathDb.select().from(openpathSchema.classrooms);
      assert.strictEqual(classroomsAfterCreate.length, 2);
      const recreatedOperation = await getMutationOperationById(missingOperation.id);
      assert.strictEqual(recreatedOperation?.status, 'completed');
      assert.strictEqual(recreatedOperation?.result.classroomId, recreated.id);
      const recreatedLinks = await db
        .select()
        .from(schema.cpOrganizationClassrooms)
        .where(eq(schema.cpOrganizationClassrooms.classroomId, recreated.id));
      assert.strictEqual(recreatedLinks.length, 1);
    });
  });
});
