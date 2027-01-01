import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { sql } from 'drizzle-orm';

import { closeConnection, db } from '../../src/db/index.js';
import { PRIVACY_DELETION_COLUMN_POLICY } from '../../src/services/privacy/deletion-column-policy.js';

const PERSON_TABLES = ['users', 'cp_invitations', 'dashboard_users'];

async function listRealColumns(): Promise<Array<{ table: string; column: string }>> {
  const result = await db.execute<{ table_name: string; column_name: string }>(sql`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (
        column_name = 'email'
        OR column_name LIKE '%\_email'
        OR column_name = 'username'
        OR (column_name = 'name' AND table_name IN ('users', 'cp_invitations', 'dashboard_users'))
        OR (
          table_name = 'users'
          AND column_name IN ('id', 'email', 'name', 'google_id', 'password_hash')
        )
        OR column_name LIKE '%\_by'
        OR column_name = 'created_by'
        OR column_name = 'granted_by'
        OR column_name = 'invited_by'
        OR column_name = 'reviewed_by'
        OR column_name = 'approved_by'
        OR column_name = 'resolved_by'
        OR column_name = 'decommission_requested_by'
        OR column_name LIKE '%\_user_id'
        OR column_name = 'user_id'
        OR column_name LIKE '%\_teacher_id'
        OR column_name = 'teacher_id'
        OR column_name = 'owner_user_id'
        OR column_name = 'actor_id'
        OR column_name = 'actor_user_id'
        OR column_name = 'target_id'
      )
    ORDER BY table_name, column_name
  `);
  return result.rows.map((row) => {
    assert.ok(
      PERSON_TABLES.includes(row.table_name) || row.column_name !== 'name',
      'name columns outside person tables must be handled by the explicit table list'
    );
    return { table: row.table_name, column: row.column_name };
  });
}

after(async () => {
  await closeConnection();
});

void describe('privacy deletion column inventory', { concurrency: 1 }, () => {
  test('every real database column that can point to a person has an explicit deletion decision', async () => {
    const columns = await listRealColumns();
    assert.ok(columns.length > 0, 'expected real columns from information_schema');

    const missing: string[] = [];
    for (const { table, column } of columns) {
      const key = `${table}.${column}`;
      const action = PRIVACY_DELETION_COLUMN_POLICY[key];
      if (!action || action.trim().length === 0) missing.push(key);
    }

    assert.deepStrictEqual(
      missing,
      [],
      missing.length === 0
        ? ''
        : `New person-identifying database column(s) found: ${missing.join(', ')}.\n` +
            'For each one, decide what account deletion must do with it (delete the row, set it to NULL, clear it to an empty string, remove the name/email from JSON metadata, cascade with the user row, or keep only the opaque id with a written reason) and add that decision to PRIVACY_DELETION_COLUMN_POLICY in api/src/services/privacy/deletion-column-policy.ts. Implement the matching step in deleteUserAccount / runPrivacyRetention and add a test.'
    );
  });

  test('the registry has no stale entries and every decision names a concrete treatment', async () => {
    const columns = new Set(
      (await listRealColumns()).map(({ table, column }) => `${table}.${column}`)
    );
    const stale = Object.keys(PRIVACY_DELETION_COLUMN_POLICY).filter((key) => !columns.has(key));
    assert.deepStrictEqual(
      stale,
      [],
      `Stale PRIVACY_DELETION_COLUMN_POLICY entries: ${stale.join(', ')}. Remove them or add the matching column.`
    );
    for (const [key, action] of Object.entries(PRIVACY_DELETION_COLUMN_POLICY)) {
      assert.match(
        action,
        /^(delete|set null|clear|scrub|keep opaque id|keep unchanged|cascade|replace with empty string|transfer)/i,
        `${key} must document a concrete deletion treatment, got: ${action}`
      );
    }
  });
});
