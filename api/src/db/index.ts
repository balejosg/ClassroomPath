import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema.js';
import { closePool, pool } from './pool.js';

export const db = drizzle(pool, { schema });
export { schema };
export type DbExecutor = Pick<typeof db, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

export async function closeConnection(): Promise<void> {
  await closePool();
}
