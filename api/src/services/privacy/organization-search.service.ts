import { asc, sql } from 'drizzle-orm';

import { db } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import { refusal } from '../../lib/trpc-errors.js';

export const ORGANIZATION_SEARCH_MIN_QUERY_LENGTH = 2;
export const ORGANIZATION_SEARCH_LIMIT = 20;

export interface OrganizationSearchResult {
  id: string;
  name: string;
  createdAt: string | null;
}

export async function searchOrganizations(
  input: { query: string } | string
): Promise<OrganizationSearchResult[]> {
  const rawQuery = typeof input === 'string' ? input : input.query;
  const query = rawQuery.trim();
  if (query.length < ORGANIZATION_SEARCH_MIN_QUERY_LENGTH) {
    throw refusal(
      'BAD_REQUEST',
      `Search query must have at least ${ORGANIZATION_SEARCH_MIN_QUERY_LENGTH} characters`,
      'organization_search_query_too_short'
    );
  }

  const includeCanary = query.toLowerCase().includes('canary');
  const rows = await db
    .select({
      id: schema.cpOrganizations.id,
      name: schema.cpOrganizations.name,
      createdAt: schema.cpOrganizations.createdAt,
    })
    .from(schema.cpOrganizations)
    .where(
      sql`
        (
          position(lower(${query}) in lower(${schema.cpOrganizations.name})) > 0
          OR lower(${schema.cpOrganizations.id}) = lower(${query})
        )
        AND (
          ${includeCanary}
          OR ${schema.cpOrganizations.name} NOT LIKE '[client-canary]%'
          OR lower(${schema.cpOrganizations.id}) = lower(${query})
        )
      `
    )
    .orderBy(asc(schema.cpOrganizations.name), asc(schema.cpOrganizations.id))
    .limit(ORGANIZATION_SEARCH_LIMIT);

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    createdAt: row.createdAt ? row.createdAt.toISOString() : null,
  }));
}
