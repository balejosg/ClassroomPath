import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import pg from 'pg';

import { resolveDatabaseUrl } from '../src/lib/database-url.js';
import {
  TEST_DB_LOCK_KEY,
  acquireTestDbLock,
  releaseTestDbLock,
  resetDb,
  withTestDbLock,
} from './test-db.js';

const { Client } = pg;

async function canAnotherConnectionTakeTheLock(): Promise<boolean> {
  const client = new Client({ connectionString: resolveDatabaseUrl(process.env) });
  await client.connect();
  try {
    const result = await client.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS acquired',
      [TEST_DB_LOCK_KEY]
    );
    const acquired = Boolean(result.rows[0]?.acquired);
    if (acquired) {
      await client.query('SELECT pg_advisory_unlock($1)', [TEST_DB_LOCK_KEY]);
    }
    return acquired;
  } finally {
    await client.end();
  }
}

describe('test database advisory lock', () => {
  it('resetDb inside withTestDbLock finishes in under 3 seconds', async () => {
    const startedAt = Date.now();

    await withTestDbLock(async () => {
      await resetDb();
    });

    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 3000, `resetDb inside withTestDbLock took ${elapsedMs}ms`);
  });

  it('blocks other connections while held and releases after success or failure', async () => {
    await withTestDbLock(async () => {
      assert.equal(await canAnotherConnectionTakeTheLock(), false);
    });
    assert.equal(await canAnotherConnectionTakeTheLock(), true);

    await assert.rejects(
      withTestDbLock(async () => {
        assert.equal(await canAnotherConnectionTakeTheLock(), false);
        throw new Error('inner work failed');
      }),
      /inner work failed/
    );
    assert.equal(await canAnotherConnectionTakeTheLock(), true);
  });

  it('rejects acquiring the lock twice in the same process without releasing it', async () => {
    await acquireTestDbLock();
    try {
      await assert.rejects(acquireTestDbLock(), /already/i);
    } finally {
      await releaseTestDbLock();
    }
    assert.equal(await canAnotherConnectionTakeTheLock(), true);
  });
});
