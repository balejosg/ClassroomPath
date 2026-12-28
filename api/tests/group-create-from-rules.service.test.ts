import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';

import { db, schema } from '../src/db/index.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { createGroupWithRules } from '../src/db/openpath-repos/groups.repo.js';
import {
  getMutationOperationById,
  setMutationOperationProgress,
} from '../src/lib/cross-system-mutations.js';
import { getOrCreateOrganizationMutationOperation } from '../src/lib/organization-mutation-workflow/index.js';
import { createOrganizationGroupFromRules } from '../src/services/group-create-from-rules.service.js';
import { resetDb, withTestDbLock } from './test-db.js';

const ACTOR_ID = 'grp_service_actor';
const ORG_ID = 'org_group_create_service';

async function seedServiceOrganization(): Promise<void> {
  await resetDb();
  await openpathDb.insert(openpathSchema.users).values({
    id: ACTOR_ID,
    email: `${ACTOR_ID}@example.com`,
    name: 'Group Service Actor',
    passwordHash: 'hashed',
    isActive: true,
    emailVerified: true,
  });
  await db.insert(schema.cpOrganizations).values({
    id: ORG_ID,
    name: 'Group Create Service Org',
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

const baseParams = {
  organizationId: ORG_ID,
  actorUserId: ACTOR_ID,
  actorRole: 'admin',
  enabled: 1,
  visibility: 'private',
  rules: [],
} as const;

void describe('group-create-from-rules.service', () => {
  void test('resumes a failed creation whose stored group exists and creates a new group when it is missing', async () => {
    await withTestDbLock(async () => {
      await seedServiceOrganization();

      const existingGroup = await createGroupWithRules({
        name: 'cpg-existing-group',
        displayName: 'Existing Group',
        enabled: 1,
        ownerUserId: ACTOR_ID,
        rules: [],
      });
      const existingOperation = await getOrCreateOrganizationMutationOperation({
        kind: 'groupCreate',
        ...baseParams,
        publicName: 'existing-group',
        displayName: 'Existing Group',
      });
      await setMutationOperationProgress(existingOperation.id, {
        step: 'failed',
        status: 'failed',
        result: {
          groupId: existingGroup.id,
          publicName: 'existing-group',
          visibility: 'private',
        },
        lastError: { message: 'sync failed' },
      });

      const resumed = await createOrganizationGroupFromRules({
        ...baseParams,
        publicName: 'existing-group',
        displayName: 'Existing Group',
      });

      assert.strictEqual(resumed.group.id, existingGroup.id);
      const groupsAfterResume = await openpathDb.select().from(openpathSchema.whitelistGroups);
      assert.strictEqual(groupsAfterResume.length, 1);
      const resumedOperation = await getMutationOperationById(existingOperation.id);
      assert.strictEqual(resumedOperation?.status, 'completed');
      assert.strictEqual(resumedOperation?.result.groupId, existingGroup.id);

      const missingOperation = await getOrCreateOrganizationMutationOperation({
        kind: 'groupCreate',
        ...baseParams,
        publicName: 'missing-group',
        displayName: 'Missing Group',
      });
      await setMutationOperationProgress(missingOperation.id, {
        step: 'failed',
        status: 'failed',
        result: {
          groupId: 'grp_missing_from_openpath',
          publicName: 'missing-group',
          visibility: 'private',
        },
        lastError: { message: 'sync failed' },
      });

      const recreated = await createOrganizationGroupFromRules({
        ...baseParams,
        publicName: 'missing-group',
        displayName: 'Missing Group',
      });

      assert.notStrictEqual(recreated.group.id, 'grp_missing_from_openpath');
      const groupsAfterCreate = await openpathDb.select().from(openpathSchema.whitelistGroups);
      assert.strictEqual(groupsAfterCreate.length, 2);
      const recreatedOperation = await getMutationOperationById(missingOperation.id);
      assert.strictEqual(recreatedOperation?.status, 'completed');
      assert.strictEqual(recreatedOperation?.result.groupId, recreated.group.id);
      const link = await db
        .select()
        .from(schema.cpOrganizationGroups)
        .where(eq(schema.cpOrganizationGroups.groupId, recreated.group.id));
      assert.strictEqual(link.length, 1);
      assert.strictEqual(link[0]?.publicName, 'missing-group');
    });
  });
});
