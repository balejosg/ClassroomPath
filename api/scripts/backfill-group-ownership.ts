import { Client } from 'pg';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

import { resolveDatabaseUrl } from '../src/lib/database-url.js';

export type BackfillMode = 'dry-run' | 'apply';

export interface BackfillReport {
  mode: BackfillMode;
  groupOwnershipUpdates: number;
  adminSubscriptionUpdates: number;
}

export interface BackfillQueryable {
  query(
    text: string,
    params?: unknown[]
  ): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
}

export function parseBackfillArgs(args: readonly string[]): { apply: boolean } {
  const unknownArguments = args.filter((argument) => argument !== '--apply');
  if (unknownArguments.length > 0) {
    throw new Error(`Unknown backfill argument: ${unknownArguments.join(', ')}`);
  }

  return { apply: args.includes('--apply') };
}

async function findGroupOwnershipCandidates(
  client: BackfillQueryable
): Promise<Array<{ groupId: string; ownerUserId: string }>> {
  const result = await client.query(`
    SELECT
      wg.id AS group_id,
      candidate.user_id AS owner_user_id
    FROM whitelist_groups AS wg
    JOIN LATERAL (
      SELECT operation.user_id
      FROM cp_organization_groups AS link
      JOIN cp_mutation_operations AS operation
        ON operation.organization_id = link.organization_id
       AND operation.operation_type = 'groups.create_group'
       AND operation.result ->> 'groupId' = link.group_id
       AND operation.user_id IS NOT NULL
      JOIN users AS owner
        ON owner.id = operation.user_id
      WHERE link.group_id = wg.id
      ORDER BY operation.created_at DESC NULLS LAST, operation.id DESC
      LIMIT 1
    ) AS candidate ON TRUE
    WHERE wg.owner_user_id IS NULL
    ORDER BY wg.id
  `);

  return result.rows.map((row) => ({
    groupId: String(row.group_id),
    ownerUserId: String(row.owner_user_id),
  }));
}

async function findAdminSubscriptionIds(client: BackfillQueryable): Promise<string[]> {
  const result = await client.query(`
    SELECT subscription.id
    FROM push_subscriptions AS subscription
    JOIN cp_memberships AS membership
      ON membership.user_id = subscription.user_id
     AND membership.role = 'admin'
    WHERE subscription.scope = 'groups'
    ORDER BY subscription.id
  `);

  return result.rows.map((row) => String(row.id));
}

async function updateGroupOwnership(
  client: BackfillQueryable,
  candidates: readonly { groupId: string; ownerUserId: string }[]
): Promise<number> {
  let updated = 0;
  for (const candidate of candidates) {
    const result = await client.query(
      `UPDATE whitelist_groups
       SET owner_user_id = $1
       WHERE id = $2 AND owner_user_id IS NULL`,
      [candidate.ownerUserId, candidate.groupId]
    );
    updated += result.rowCount ?? 0;
  }
  return updated;
}

async function updateAdminSubscriptions(
  client: BackfillQueryable,
  subscriptionIds: readonly string[]
): Promise<number> {
  if (subscriptionIds.length === 0) {
    return 0;
  }

  const result = await client.query(
    `UPDATE push_subscriptions
     SET scope = 'own', group_ids = ARRAY[]::text[]
     WHERE id = ANY($1::text[]) AND scope = 'groups'`,
    [subscriptionIds]
  );
  return result.rowCount ?? 0;
}

export async function runGroupOwnershipBackfill(
  client: BackfillQueryable,
  options: { apply: boolean }
): Promise<BackfillReport> {
  if (!options.apply) {
    const groupCandidates = await findGroupOwnershipCandidates(client);
    const adminSubscriptionIds = await findAdminSubscriptionIds(client);
    return {
      mode: 'dry-run',
      groupOwnershipUpdates: groupCandidates.length,
      adminSubscriptionUpdates: adminSubscriptionIds.length,
    };
  }

  await client.query('BEGIN');
  try {
    const groupCandidates = await findGroupOwnershipCandidates(client);
    const groupOwnershipUpdates = await updateGroupOwnership(client, groupCandidates);
    const adminSubscriptionIds = await findAdminSubscriptionIds(client);
    const adminSubscriptionUpdates = await updateAdminSubscriptions(client, adminSubscriptionIds);
    await client.query('COMMIT');

    return {
      mode: 'apply',
      groupOwnershipUpdates,
      adminSubscriptionUpdates,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

async function main(): Promise<void> {
  const { apply } = parseBackfillArgs(process.argv.slice(2));
  const client = new Client({ connectionString: resolveDatabaseUrl(process.env) });
  await client.connect();
  try {
    const report = await runGroupOwnershipBackfill(client as unknown as BackfillQueryable, {
      apply,
    });
    if (report.mode === 'dry-run') {
      console.log(
        `[dry-run] would set owner_user_id on ${String(report.groupOwnershipUpdates)} group(s) and move ${String(report.adminSubscriptionUpdates)} admin push subscription(s) to scope=own; rerun with --apply to write`
      );
      return;
    }

    console.log(
      `[apply] set owner_user_id on ${String(report.groupOwnershipUpdates)} group(s) and moved ${String(report.adminSubscriptionUpdates)} admin push subscription(s) to scope=own`
    );
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  main().catch((error: unknown) => {
    console.error('Group ownership backfill failed:', error);
    process.exit(1);
  });
}
