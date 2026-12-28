import pg from 'pg';
import { resolveDatabaseUrl } from '../lib/database-url.js';
import { logger } from '../lib/logger.js';

export const DEFAULT_DB_POOL_MAX = 20;

export function resolveDbPoolMax(env: Record<string, string | undefined> = process.env): number {
  const raw = env.CP_DB_POOL_MAX?.trim();
  if (!raw) {
    return DEFAULT_DB_POOL_MAX;
  }

  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid CP_DB_POOL_MAX value "${raw}": expected a positive integer`);
  }

  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid CP_DB_POOL_MAX value "${raw}": expected a positive safe integer`);
  }

  return parsed;
}

export function resolvePoolConfig(
  env: Record<string, string | undefined> = process.env
): pg.PoolConfig {
  return {
    connectionString: resolveDatabaseUrl(env),
    max: resolveDbPoolMax(env),
    // Let test processes exit without waiting for idle clients; other envs keep the default.
    allowExitOnIdle: env.NODE_ENV === 'test',
  };
}

export function attachPoolErrorHandler(
  targetPool: Pick<pg.Pool, 'on'>,
  errorLogger: Pick<typeof logger, 'error'> = logger
): void {
  targetPool.on('error', (err) => {
    errorLogger.error('Unexpected error on PostgreSQL idle client', {
      message: err.message,
      stack: err.stack,
    });
  });
}

export function createDatabasePool(
  env: Record<string, string | undefined> = process.env,
  errorLogger: Pick<typeof logger, 'error'> = logger
): pg.Pool {
  const targetPool = new pg.Pool(resolvePoolConfig(env));
  attachPoolErrorHandler(targetPool, errorLogger);
  return targetPool;
}

export function createPoolCloser(
  targetPool: Pick<pg.Pool, 'end' | 'ending' | 'ended'>
): () => Promise<void> {
  let closePromise: Promise<void> | null = null;

  return () => {
    if (closePromise) {
      return closePromise;
    }

    if (targetPool.ending || targetPool.ended) {
      closePromise = Promise.resolve();
      return closePromise;
    }

    closePromise = targetPool.end();
    return closePromise;
  };
}

export const pool = createDatabasePool();
export const closePool = createPoolCloser(pool);
