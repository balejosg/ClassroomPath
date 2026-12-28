import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';

import { db, schema } from '../src/db/index.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import {
  getMutationOperationById,
  getOrCreateMutationOperation,
  setMutationOperationProgress,
} from '../src/lib/cross-system-mutations.js';
import { deleteOrganizationUser } from '../src/services/organization-user-delete.service.js';
import { resetDb, withTestDbLock } from './test-db.js';

async function seedDeletionTarget(): Promise<void> {
  await openpathDb.insert(openpathSchema.users).values([
    {
      id: 'admin_delete_in_progress',
      email: 'admin_delete_in_progress@example.com',
      name: 'Delete Admin',
      passwordHash: 'hashed',
      isActive: true,
      emailVerified: true,
    },
    {
      id: 'target_delete_in_progress',
      email: 'target_delete_in_progress@example.com',
      name: 'Delete Target',
      passwordHash: 'hashed',
      isActive: true,
      emailVerified: true,
    },
  ]);
  await openpathDb.insert(openpathSchema.roles).values({
    id: 'role_target_delete_in_progress',
    userId: 'target_delete_in_progress',
    role: 'teacher',
    groupIds: [],
    createdBy: 'admin_delete_in_progress',
  });
  await db.insert(schema.cpOrganizations).values({
    id: 'org_delete_in_progress',
    name: 'Delete In Progress Org',
    createdBy: 'admin_delete_in_progress',
  });
  await db.insert(schema.cpMemberships).values([
    {
      id: 'mem_admin_delete_in_progress',
      userId: 'admin_delete_in_progress',
      organizationId: 'org_delete_in_progress',
      role: 'admin',
      invitedBy: 'admin_delete_in_progress',
    },
    {
      id: 'mem_target_delete_in_progress',
      userId: 'target_delete_in_progress',
      organizationId: 'org_delete_in_progress',
      role: 'teacher',
      invitedBy: 'admin_delete_in_progress',
    },
  ]);
}

void describe('organization-user-delete.service', () => {
  void test('restarts an in-progress deletion stuck at local_committed and deletes the current membership', async () => {
    await withTestDbLock(async () => {
      await resetDb();
      await seedDeletionTarget();

      const operation = await getOrCreateMutationOperation({
        operationType: 'users.delete_organization_user',
        idempotencyKey: 'org_delete_in_progress:target_delete_in_progress',
        organizationId: 'org_delete_in_progress',
        userId: 'target_delete_in_progress',
        metadata: { actedBy: 'admin_delete_in_progress' },
      });
      await setMutationOperationProgress(operation.id, {
        step: 'local_committed',
        status: 'in_progress',
        result: { success: true, role: 'teacher' },
      });

      const result = await deleteOrganizationUser({
        organizationId: 'org_delete_in_progress',
        userId: 'target_delete_in_progress',
        actedBy: 'admin_delete_in_progress',
      });

      assert.deepStrictEqual(result, { success: true });

      const memberships = await db
        .select()
        .from(schema.cpMemberships)
        .where(eq(schema.cpMemberships.userId, 'target_delete_in_progress'));
      assert.strictEqual(memberships.length, 0);

      const roles = await openpathDb
        .select()
        .from(openpathSchema.roles)
        .where(eq(openpathSchema.roles.userId, 'target_delete_in_progress'));
      assert.strictEqual(roles.length, 0);

      const stored = await getMutationOperationById(operation.id);
      assert.strictEqual(stored?.status, 'completed');
      assert.strictEqual(stored?.currentStep, 'completed');
    });
  });
});
