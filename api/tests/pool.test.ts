import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { closeConnection, db } from '../src/db/index.js';
import { closeOpenPathConnection, openpathDb } from '../src/db/openpath.js';
import {
  attachPoolErrorHandler,
  closePool,
  createDatabasePool,
  createPoolCloser,
  DEFAULT_DB_POOL_MAX,
  pool,
  resolveDbPoolMax,
  resolvePoolConfig,
} from '../src/db/pool.js';

describe('shared PostgreSQL pool module', () => {
  describe('resolveDbPoolMax', () => {
    it('returns DEFAULT_DB_POOL_MAX when CP_DB_POOL_MAX is absent, empty, or whitespace', () => {
      assert.equal(resolveDbPoolMax({}), DEFAULT_DB_POOL_MAX);
      assert.equal(resolveDbPoolMax({ CP_DB_POOL_MAX: undefined }), 20);
      assert.equal(resolveDbPoolMax({ CP_DB_POOL_MAX: '' }), 20);
      assert.equal(resolveDbPoolMax({ CP_DB_POOL_MAX: '   ' }), 20);
    });

    it('parses valid positive integers with optional surrounding whitespace', () => {
      assert.equal(resolveDbPoolMax({ CP_DB_POOL_MAX: '15' }), 15);
      assert.equal(resolveDbPoolMax({ CP_DB_POOL_MAX: ' 25 ' }), 25);
    });

    it('throws a descriptive error for invalid values', () => {
      for (const invalid of ['0', '-1', '1.5', 'abc', '99999999999999999999']) {
        assert.throws(
          () => resolveDbPoolMax({ CP_DB_POOL_MAX: invalid }),
          /CP_DB_POOL_MAX/,
          `Expected CP_DB_POOL_MAX="${invalid}" to throw`
        );
      }
    });
  });

  describe('resolvePoolConfig', () => {
    it('resolves connectionString and max from environment', () => {
      const config = resolvePoolConfig({
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb',
        CP_DB_POOL_MAX: '12',
      });

      assert.equal(config.connectionString, 'postgresql://user:pass@localhost:5432/testdb');
      assert.equal(config.max, 12);
    });

    it('enables allowExitOnIdle only when NODE_ENV is test', () => {
      const databaseUrl = 'postgresql://user:pass@localhost:5432/testdb';

      const testConfig = resolvePoolConfig({ DATABASE_URL: databaseUrl, NODE_ENV: 'test' });
      assert.equal(testConfig.allowExitOnIdle, true);
      assert.equal(testConfig.connectionString, databaseUrl);
      assert.equal(testConfig.max, DEFAULT_DB_POOL_MAX);

      for (const nodeEnv of ['production', 'development', undefined]) {
        const config = resolvePoolConfig({ DATABASE_URL: databaseUrl, NODE_ENV: nodeEnv });
        assert.equal(
          config.allowExitOnIdle,
          false,
          `Expected allowExitOnIdle to be false for NODE_ENV=${String(nodeEnv)}`
        );
        assert.equal(config.connectionString, databaseUrl);
        assert.equal(config.max, DEFAULT_DB_POOL_MAX);
      }
    });
  });

  describe('attachPoolErrorHandler', () => {
    it('logs idle client errors with message and stack', () => {
      const emitter = new EventEmitter();
      const logged: Array<{ message: string; meta: Record<string, unknown> }> = [];
      const fakeLogger = {
        error(message: string, meta?: Record<string, unknown>) {
          logged.push({ message, meta: meta ?? {} });
        },
      };

      attachPoolErrorHandler(emitter, fakeLogger);

      const err = new Error('idle client boom');
      emitter.emit('error', err);

      assert.equal(logged.length, 1);
      assert.equal(logged[0]?.message, 'Unexpected error on PostgreSQL idle client');
      assert.equal(logged[0]?.meta.message, 'idle client boom');
      assert.equal(logged[0]?.meta.stack, err.stack);
    });
  });

  describe('createDatabasePool', () => {
    it('creates a pg.Pool with the resolved max option and closes cleanly', async () => {
      const testPool = createDatabasePool({
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb',
        CP_DB_POOL_MAX: '7',
      });

      try {
        assert.equal(testPool.options.max, 7);
        assert.equal(testPool.listenerCount('error'), 1);
      } finally {
        await testPool.end();
      }
      assert.equal(testPool.ended, true);
    });
  });

  describe('createPoolCloser', () => {
    it('invokes end() once for single and repeated sequential calls', async () => {
      let endCalls = 0;
      const fakePool = {
        ending: false,
        ended: false,
        async end() {
          endCalls += 1;
          this.ended = true;
        },
      };

      const close = createPoolCloser(fakePool);
      await close();
      await close();
      await close();

      assert.equal(endCalls, 1);
    });

    it('invokes end() once for concurrent calls', async () => {
      let endCalls = 0;
      let resolveEnd!: () => void;
      const endPromise = new Promise<void>((resolve) => {
        resolveEnd = resolve;
      });

      const fakePool = {
        ending: false,
        ended: false,
        end() {
          endCalls += 1;
          this.ending = true;
          return endPromise.then(() => {
            this.ending = false;
            this.ended = true;
          });
        },
      };

      const close = createPoolCloser(fakePool);
      const calls = Promise.all([close(), close(), close()]);
      resolveEnd();
      await calls;

      assert.equal(endCalls, 1);
    });

    it('does not invoke end() if the pool is already ending or ended', async () => {
      let endingCalls = 0;
      const endingPool = {
        ending: true,
        ended: false,
        async end() {
          endingCalls += 1;
        },
      };
      await createPoolCloser(endingPool)();
      assert.equal(endingCalls, 0);

      let endedCalls = 0;
      const endedPool = {
        ending: false,
        ended: true,
        async end() {
          endedCalls += 1;
        },
      };
      await createPoolCloser(endedPool)();
      assert.equal(endedCalls, 0);
    });
  });

  describe('singleton pool sharing and idempotent shutdown', () => {
    it('shares the exact same pg.Pool client across db and openpathDb', () => {
      assert.strictEqual(db.$client, pool);
      assert.strictEqual(openpathDb.$client, pool);
      assert.strictEqual(db.$client, openpathDb.$client);
    });

    it('closes the shared singleton pool idempotently across all close helpers', async () => {
      await Promise.all([closeConnection(), closeOpenPathConnection(), closePool()]);
      await closeConnection();
      await closeOpenPathConnection();
      await closePool();

      assert.equal(pool.ended, true);
    });
  });
});
