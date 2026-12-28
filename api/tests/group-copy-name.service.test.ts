import { describe, it } from 'node:test';
import assert from 'node:assert';
import { eq } from 'drizzle-orm';

import { sanitizeSlug } from '@openpath/shared/slug';

import { db, schema } from '../src/db/index.js';
import {
  getOrCreateMutationOperation,
  setMutationOperationProgress,
} from '../src/lib/cross-system-mutations.js';
import {
  findAvailableGroupPublicName,
  findAvailableName,
} from '../src/services/group-copy-name.service.js';
import { withTestDbLock } from './test-db.js';

describe('group-copy-name.service', () => {
  describe('sanitizeSlug', () => {
    it('lowercases and replaces unsafe characters', () => {
      assert.strictEqual(sanitizeSlug('TeSt_ABC'), 'test_abc');
      assert.strictEqual(sanitizeSlug('My Group!'), 'my-group');
      assert.strictEqual(sanitizeSlug('A  B'), 'a-b');
    });
  });

  describe('findAvailableName', () => {
    it('returns baseName when candidate is available', async () => {
      const name = await findAvailableName({
        baseName: 'my-group',
        maxLength: 100,
        fallbackPrefix: 'group',
        exists: async () => false,
      });
      assert.strictEqual(name, 'my-group');
    });

    it('adds suffix when baseName is already taken', async () => {
      const seen: string[] = [];
      const name = await findAvailableName({
        baseName: 'my-group',
        maxLength: 100,
        fallbackPrefix: 'group',
        exists: async (candidate) => {
          seen.push(candidate);
          return candidate === 'my-group';
        },
      });

      assert.strictEqual(name, 'my-group-2');
      assert.deepStrictEqual(seen.slice(0, 2), ['my-group', 'my-group-2']);
    });

    it('preserves suffix when baseName is truncated by maxLength', async () => {
      const seen: string[] = [];
      const name = await findAvailableName({
        baseName: 'a'.repeat(40),
        maxLength: 10,
        fallbackPrefix: 'group',
        exists: async (candidate) => {
          seen.push(candidate);
          return candidate === 'aaaaaaaaaa';
        },
      });

      assert.strictEqual(name, 'aaaaaaaa-2');
      assert.deepStrictEqual(seen.slice(0, 2), ['aaaaaaaaaa', 'aaaaaaaa-2']);
    });

    it('falls back to prefix when baseName sanitizes to empty', async () => {
      const name = await findAvailableName({
        baseName: '!!!',
        maxLength: 50,
        fallbackPrefix: 'template',
        exists: async () => false,
      });

      assert.ok(name.startsWith('template-'));
      assert.ok(name.length <= 50);
    });
  });

  describe('findAvailableGroupPublicName', () => {
    it('ignores completed creation operations and only checks current organization groups', async () => {
      const organizationId = `org-copy-name-${Date.now()}`;
      await withTestDbLock(async () => {
        try {
          await db.insert(schema.cpOrganizations).values({
            id: organizationId,
            name: 'Copy Name Org',
            createdBy: 'admin-copy-name',
          });

          const operation = await getOrCreateMutationOperation({
            operationType: 'groups.create_group',
            idempotencyKey: `${organizationId}:copy-name`,
            organizationId,
            userId: 'admin-copy-name',
            metadata: { publicName: 'copy-name' },
          });
          await setMutationOperationProgress(operation.id, {
            step: 'completed',
            status: 'completed',
            result: {
              groupId: 'grp_copied_once',
              publicName: 'copy-name',
              visibility: 'private',
            },
            completed: true,
          });

          assert.strictEqual(
            await findAvailableGroupPublicName({ organizationId, baseName: 'copy-name' }),
            'copy-name'
          );

          await db.insert(schema.cpOrganizationGroups).values({
            id: `link-copy-name-${Date.now()}`,
            organizationId,
            groupId: 'grp_copied_once',
            publicName: 'copy-name',
            visibility: 'private',
          });

          assert.strictEqual(
            await findAvailableGroupPublicName({ organizationId, baseName: 'copy-name' }),
            'copy-name-2'
          );
        } finally {
          await db
            .delete(schema.cpOrganizationGroups)
            .where(eq(schema.cpOrganizationGroups.organizationId, organizationId));
          await db
            .delete(schema.cpMutationOperations)
            .where(eq(schema.cpMutationOperations.organizationId, organizationId));
          await db
            .delete(schema.cpOrganizations)
            .where(eq(schema.cpOrganizations.id, organizationId));
        }
      });
    });
  });
});
