import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { sql } from 'drizzle-orm';

import { closeConnection, db } from '../../src/db/index.js';
import { ORGANIZATION_DELETION_COLUMN_POLICY } from '../../src/services/privacy/organization-deletion-column-policy.js';

async function listRealColumns(): Promise<Array<{ table: string; column: string }>> {
  const result = await db.execute<{ table_name: string; column_name: string }>(sql`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (
        column_name IN (
          'organization_id',
          'classroom_id',
          'group_id',
          'machine_id',
          'hostname',
          'reported_hostname',
          'machine_hostname',
          'machine_hostnames',
          'default_group_id',
          'active_group_id',
          'vm_internet_bound_group_id',
          'bound_classroom_id',
          'target_organization_id',
          'group_ids',
          'schedule_id',
          'organization_name',
          'classroom_name'
        )
        OR column_name LIKE '%\_organization\_id'
        OR column_name LIKE '%\_classroom\_id'
        OR column_name LIKE '%\_group\_id'
        OR column_name LIKE '%\_machine\_id'
        OR (table_name = 'cp_audit_events' AND column_name = 'target_id')
        OR (table_name = 'cp_billing_audit_events' AND column_name = 'target_id')
      )
    ORDER BY table_name, column_name
  `);
  return result.rows.map((row) => ({ table: row.table_name, column: row.column_name }));
}

after(async () => {
  await closeConnection();
});

void describe('privacy organization deletion column inventory', { concurrency: 1 }, () => {
  test('every real column pointing to an organization, classroom, group or machine has a decision', async () => {
    const columns = await listRealColumns();
    assert.ok(columns.length > 0, 'expected real columns from information_schema');

    const missing: string[] = [];
    for (const { table, column } of columns) {
      const key = `${table}.${column}`;
      if (!ORGANIZATION_DELETION_COLUMN_POLICY[key]) missing.push(key);
    }

    assert.deepStrictEqual(
      missing,
      [],
      missing.length === 0
        ? ''
        : `New organization, classroom, group or machine column(s) found: ${missing.join(', ')}.\n` +
            'Decide what organization deletion must do with each one and add it to ORGANIZATION_DELETION_COLUMN_POLICY in api/src/services/privacy/organization-deletion-column-policy.ts, then implement the matching step and test.'
    );
  });

  test('the registry has no stale entries and every decision is explicit', async () => {
    const columns = new Set(
      (await listRealColumns()).map(({ table, column }) => `${table}.${column}`)
    );
    const legacy = await db.execute<{ exists: boolean }>(sql`
      SELECT to_regclass('public.cp_windows_offline_download_refs') IS NOT NULL AS exists
    `);
    const legacyExists = legacy.rows[0]?.exists === true;
    const stale = Object.keys(ORGANIZATION_DELETION_COLUMN_POLICY).filter((key) => {
      if (columns.has(key)) return false;
      if (!legacyExists && key.startsWith('cp_windows_offline_download_refs.')) return false;
      return true;
    });
    assert.deepStrictEqual(
      stale,
      [],
      `Stale ORGANIZATION_DELETION_COLUMN_POLICY entries: ${stale.join(', ')}.`
    );
    for (const [key, action] of Object.entries(ORGANIZATION_DELETION_COLUMN_POLICY)) {
      assert.match(
        action,
        /^(delete|refuse|keep)/i,
        `${key} must document a concrete organization deletion treatment, got: ${action}`
      );
    }
  });
});
