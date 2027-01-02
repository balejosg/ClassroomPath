/**
 * Transactional, fail-closed cleanup for synthetic client-canary data.
 *
 * Removes every row owned by a `[client-canary]` organization and/or a
 * synthetic (`@test.local` / `@example.invalid`) user in one transaction.
 * Any target that could belong to a real user or real organization aborts
 * with `ClientCanaryCleanupScopeError` before a single row is deleted.
 */
import type { PoolClient } from 'pg';

import { pool } from '../db/pool.js';

export const CANARY_ORGANIZATION_MARKER = '[client-canary]';

const CANARY_EMAIL_SUFFIXES = ['@test.local', '@example.invalid'] as const;

export class ClientCanaryCleanupScopeError extends Error {
  constructor(message = 'Cleanup target is not canary-scoped') {
    super(message);
    this.name = 'ClientCanaryCleanupScopeError';
  }
}

export function isCanaryEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  for (const suffix of CANARY_EMAIL_SUFFIXES) {
    if (normalized.endsWith(suffix)) {
      const localPart = normalized.slice(0, -suffix.length);
      if (localPart.length > 0 && !localPart.includes('@')) {
        return true;
      }
    }
  }
  return false;
}

export function isCanaryOrganizationName(name: string): boolean {
  return name.includes(CANARY_ORGANIZATION_MARKER);
}

export interface ClientCanaryCleanupInput {
  organizationId?: string | null;
  email?: string | null;
}

export interface ClientCanaryCleanupDeletedCounts {
  organizations: number;
  users: number;
  classrooms: number;
  groups: number;
  rules: number;
  machines: number;
  healthReports: number;
  requests: number;
  billingManualRequests: number;
  billingCheckoutIntents: number;
  billingAuditEvents: number;
  stripeWebhookEvents: number;
  mutationOperations: number;
}

export interface ClientCanaryCleanupResult {
  status: 'cleaned' | 'not_found';
  found: boolean;
  deleted: ClientCanaryCleanupDeletedCounts;
}

function emptyDeletedCounts(): ClientCanaryCleanupDeletedCounts {
  return {
    organizations: 0,
    users: 0,
    classrooms: 0,
    groups: 0,
    rules: 0,
    machines: 0,
    healthReports: 0,
    requests: 0,
    billingManualRequests: 0,
    billingCheckoutIntents: 0,
    billingAuditEvents: 0,
    stripeWebhookEvents: 0,
    mutationOperations: 0,
  };
}

function normalizeOptional(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

async function collectStrings(
  client: PoolClient,
  sql: string,
  params: unknown[]
): Promise<string[]> {
  const result = await client.query<{ value: string | null }>(sql, params);
  const values: string[] = [];
  for (const row of result.rows) {
    if (typeof row.value === 'string' && row.value.length > 0) {
      values.push(row.value);
    }
  }
  return values;
}

async function countRows(client: PoolClient, sql: string, params: unknown[]): Promise<number> {
  const result = await client.query<{ count: number }>(sql, params);
  return Number(result.rows[0]?.count ?? 0);
}

async function deleteRows(
  client: PoolClient,
  sql: string,
  params: unknown[],
  guard: boolean
): Promise<number> {
  if (!guard) {
    return 0;
  }
  const result = await client.query(sql, params);
  return result.rowCount ?? 0;
}

export async function cleanupClientCanaryData(
  input: ClientCanaryCleanupInput
): Promise<ClientCanaryCleanupResult> {
  const organizationId = normalizeOptional(input.organizationId);
  const email = normalizeOptional(input.email)?.toLowerCase() ?? null;

  if (email && !isCanaryEmail(email)) {
    throw new ClientCanaryCleanupScopeError();
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const orgIds = new Set<string>();
    const userIds = new Set<string>();

    if (organizationId) {
      const result = await client.query<{ id: string; name: string; created_by: string | null }>(
        'SELECT id, name, created_by FROM cp_organizations WHERE id = $1',
        [organizationId]
      );
      const org = result.rows[0];
      if (org) {
        if (!isCanaryOrganizationName(org.name)) {
          throw new ClientCanaryCleanupScopeError();
        }
        orgIds.add(org.id);
      }
    }

    if (email) {
      const result = await client.query<{ id: string; email: string }>(
        'SELECT id, email FROM users WHERE lower(email) = $1',
        [email]
      );
      const user = result.rows[0];
      if (user) {
        if (!isCanaryEmail(user.email)) {
          throw new ClientCanaryCleanupScopeError();
        }
        userIds.add(user.id);

        const relatedOrgs = await client.query<{ id: string; name: string }>(
          `SELECT id, name FROM cp_organizations
           WHERE created_by = $1
              OR id IN (SELECT organization_id FROM cp_memberships WHERE user_id = $1)`,
          [user.id]
        );
        for (const org of relatedOrgs.rows) {
          if (!isCanaryOrganizationName(org.name)) {
            throw new ClientCanaryCleanupScopeError();
          }
          orgIds.add(org.id);
        }
      }
    }

    if (orgIds.size === 0 && userIds.size === 0) {
      await client.query('COMMIT');
      return { status: 'not_found', found: false, deleted: emptyDeletedCounts() };
    }

    const orgIdArray = [...orgIds];

    if (orgIdArray.length > 0) {
      const associatedUserQueries: Array<{ sql: string; params: unknown[] }> = [
        {
          sql: `SELECT user_id AS value FROM cp_memberships WHERE organization_id = ANY($1::text[]) AND user_id IS NOT NULL`,
          params: [orgIdArray],
        },
        {
          sql: `SELECT created_by AS value FROM cp_organizations WHERE id = ANY($1::text[]) AND created_by IS NOT NULL`,
          params: [orgIdArray],
        },
        {
          sql: `SELECT user_id AS value FROM cp_billing_manual_requests WHERE organization_id = ANY($1::text[]) AND user_id IS NOT NULL`,
          params: [orgIdArray],
        },
        {
          sql: `SELECT user_id AS value FROM cp_billing_checkout_intents WHERE organization_id = ANY($1::text[]) AND user_id IS NOT NULL`,
          params: [orgIdArray],
        },
        {
          sql: `SELECT wg.owner_user_id AS value
                FROM cp_organization_groups og
                JOIN whitelist_groups wg ON wg.id = og.group_id
                WHERE og.organization_id = ANY($1::text[]) AND wg.owner_user_id IS NOT NULL`,
          params: [orgIdArray],
        },
        {
          sql: `SELECT c.exclusive_teacher_id AS value
                FROM cp_organization_classrooms oc
                JOIN classrooms c ON c.id = oc.classroom_id
                WHERE oc.organization_id = ANY($1::text[]) AND c.exclusive_teacher_id IS NOT NULL`,
          params: [orgIdArray],
        },
        {
          sql: `SELECT DISTINCT s.teacher_id AS value
                FROM schedules s
                WHERE s.teacher_id IS NOT NULL
                  AND (
                    s.classroom_id IN (
                      SELECT classroom_id FROM cp_organization_classrooms WHERE organization_id = ANY($1::text[])
                    )
                    OR s.group_id IN (
                      SELECT group_id FROM cp_organization_groups WHERE organization_id = ANY($1::text[])
                    )
                  )`,
          params: [orgIdArray],
        },
      ];

      for (const query of associatedUserQueries) {
        for (const value of await collectStrings(client, query.sql, query.params)) {
          userIds.add(value);
        }
      }

      const invitationEmails = await collectStrings(
        client,
        `SELECT email AS value FROM cp_invitations WHERE organization_id = ANY($1::text[])`,
        [orgIdArray]
      );
      for (const invitationEmail of invitationEmails) {
        if (!isCanaryEmail(invitationEmail)) {
          throw new ClientCanaryCleanupScopeError();
        }
      }
    }

    const userIdArray = [...userIds];

    if (userIdArray.length > 0) {
      const existingUsers = await client.query<{ id: string; email: string }>(
        'SELECT id, email FROM users WHERE id = ANY($1::text[])',
        [userIdArray]
      );
      for (const user of existingUsers.rows) {
        if (!isCanaryEmail(user.email)) {
          throw new ClientCanaryCleanupScopeError();
        }
      }
    }

    const classroomIds = await collectStrings(
      client,
      `SELECT classroom_id AS value FROM cp_organization_classrooms WHERE organization_id = ANY($1::text[])`,
      [orgIdArray]
    );
    const groupIds = await collectStrings(
      client,
      `SELECT group_id AS value FROM cp_organization_groups WHERE organization_id = ANY($1::text[])`,
      [orgIdArray]
    );

    if (userIdArray.length > 0) {
      const outsideMemberships = await countRows(
        client,
        `SELECT count(*)::int AS count FROM cp_memberships
         WHERE user_id = ANY($1::text[]) AND NOT (organization_id = ANY($2::text[]))`,
        [userIdArray, orgIdArray]
      );
      if (outsideMemberships > 0) {
        throw new ClientCanaryCleanupScopeError();
      }

      const outsideCreatedOrgs = await countRows(
        client,
        `SELECT count(*)::int AS count FROM cp_organizations
         WHERE created_by = ANY($1::text[]) AND NOT (id = ANY($2::text[]))`,
        [userIdArray, orgIdArray]
      );
      if (outsideCreatedOrgs > 0) {
        throw new ClientCanaryCleanupScopeError();
      }

      const outsideOrganizationHistory = await countRows(
        client,
        `SELECT (
           (SELECT count(*) FROM cp_billing_manual_requests
             WHERE user_id = ANY($1::text[])
               AND organization_id IS NOT NULL
               AND NOT (organization_id = ANY($2::text[])))
           +
           (SELECT count(*) FROM cp_billing_checkout_intents
             WHERE user_id = ANY($1::text[])
               AND organization_id IS NOT NULL
               AND NOT (organization_id = ANY($2::text[])))
           +
           (SELECT count(*) FROM cp_mutation_operations
             WHERE user_id = ANY($1::text[])
               AND organization_id IS NOT NULL
               AND NOT (organization_id = ANY($2::text[])))
           +
           (SELECT count(*) FROM cp_audit_events
             WHERE actor_user_id = ANY($1::text[])
               AND organization_id IS NOT NULL
               AND NOT (organization_id = ANY($2::text[])))
         )::int AS count`,
        [userIdArray, orgIdArray]
      );
      if (outsideOrganizationHistory > 0) {
        throw new ClientCanaryCleanupScopeError();
      }

      const rolesCreatedForOthers = await countRows(
        client,
        `SELECT count(*)::int AS count FROM roles
         WHERE created_by = ANY($1::text[]) AND NOT (user_id = ANY($1::text[]))`,
        [userIdArray]
      );
      if (rolesCreatedForOthers > 0) {
        throw new ClientCanaryCleanupScopeError();
      }

      const outsideSchedules = await countRows(
        client,
        `SELECT count(*)::int AS count FROM schedules
         WHERE teacher_id = ANY($1::text[])
           AND NOT (classroom_id = ANY($2::text[]) OR group_id = ANY($3::text[]))`,
        [userIdArray, classroomIds, groupIds]
      );
      if (outsideSchedules > 0) {
        throw new ClientCanaryCleanupScopeError();
      }

      const templateCreators = await countRows(
        client,
        `SELECT count(*)::int AS count FROM cp_group_templates WHERE created_by = ANY($1::text[])`,
        [userIdArray]
      );
      if (templateCreators > 0) {
        throw new ClientCanaryCleanupScopeError();
      }
    }

    const machineRows = await client.query<{
      id: string;
      hostname: string;
      download_token_hash: string | null;
    }>(
      `SELECT id, hostname, download_token_hash FROM machines WHERE classroom_id = ANY($1::text[])`,
      [classroomIds]
    );
    const machineIds = machineRows.rows.map((row) => row.id).filter(Boolean);
    const machineHostnames = machineRows.rows.map((row) => row.hostname).filter(Boolean);
    const machineTokenHashes = machineRows.rows
      .map((row) => row.download_token_hash)
      .filter((value): value is string => typeof value === 'string' && value.length > 0);

    const manualRequestIds = await collectStrings(
      client,
      `SELECT id AS value FROM cp_billing_manual_requests
       WHERE organization_id = ANY($1::text[]) OR user_id = ANY($2::text[])`,
      [orgIdArray, userIdArray]
    );
    const checkoutIntentIds = await collectStrings(
      client,
      `SELECT id AS value FROM cp_billing_checkout_intents
       WHERE organization_id = ANY($1::text[]) OR user_id = ANY($2::text[])`,
      [orgIdArray, userIdArray]
    );

    const stripeEventIds = new Set<string>();
    for (const value of await collectStrings(
      client,
      `SELECT last_stripe_event_id AS value FROM cp_organization_entitlements
       WHERE organization_id = ANY($1::text[]) AND last_stripe_event_id IS NOT NULL`,
      [orgIdArray]
    )) {
      stripeEventIds.add(value);
    }
    const auditStripeEventQuery =
      checkoutIntentIds.length > 0
        ? `SELECT metadata->>'stripeEventId' AS value FROM cp_billing_audit_events
           WHERE (organization_id = ANY($1::text[])
                  OR (target_type = 'billing_checkout_intent' AND target_id = ANY($2::text[])))
             AND metadata->>'stripeEventId' IS NOT NULL`
        : `SELECT metadata->>'stripeEventId' AS value FROM cp_billing_audit_events
           WHERE organization_id = ANY($1::text[])
             AND metadata->>'stripeEventId' IS NOT NULL`;
    for (const value of await collectStrings(
      client,
      auditStripeEventQuery,
      checkoutIntentIds.length > 0 ? [orgIdArray, checkoutIntentIds] : [orgIdArray]
    )) {
      stripeEventIds.add(value);
    }
    const stripeEventIdArray = [...stripeEventIds];

    const deleted = emptyDeletedCounts();

    deleted.healthReports = await deleteRows(
      client,
      `DELETE FROM health_reports WHERE hostname = ANY($1::text[])`,
      [machineHostnames],
      machineHostnames.length > 0
    );

    if (machineTokenHashes.length > 0) {
      const removedTokensTable = await client.query<{ reg: string | null }>(
        `SELECT to_regclass('public.removed_machine_tokens')::text AS reg`
      );
      if (removedTokensTable.rows[0]?.reg) {
        await client.query(
          `DELETE FROM removed_machine_tokens WHERE token_hash = ANY($1::text[])`,
          [machineTokenHashes]
        );
      }
    }

    await deleteRows(
      client,
      `DELETE FROM machine_exemptions
       WHERE classroom_id = ANY($1::text[]) OR machine_id = ANY($2::text[]) OR created_by = ANY($3::text[])`,
      [classroomIds, machineIds, userIdArray],
      classroomIds.length > 0 || machineIds.length > 0 || userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM classroom_approved_apps WHERE classroom_id = ANY($1::text[])`,
      [classroomIds],
      classroomIds.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM classroom_app_requests WHERE classroom_id = ANY($1::text[])`,
      [classroomIds],
      classroomIds.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM classroom_enrollment_pins WHERE classroom_id = ANY($1::text[]) OR created_by = ANY($2::text[])`,
      [classroomIds, userIdArray],
      classroomIds.length > 0 || userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM windows_offline_download_refs WHERE classroom_id = ANY($1::text[]) OR created_by = ANY($2::text[])`,
      [classroomIds, userIdArray],
      classroomIds.length > 0 || userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM schedules WHERE classroom_id = ANY($1::text[]) OR group_id = ANY($2::text[]) OR teacher_id = ANY($3::text[])`,
      [classroomIds, groupIds, userIdArray],
      classroomIds.length > 0 || groupIds.length > 0 || userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM user_favorite_classrooms WHERE classroom_id = ANY($1::text[]) OR user_id = ANY($2::text[])`,
      [classroomIds, userIdArray],
      classroomIds.length > 0 || userIdArray.length > 0
    );
    deleted.machines = await deleteRows(
      client,
      `DELETE FROM machines WHERE id = ANY($1::text[])`,
      [machineIds],
      machineIds.length > 0
    );
    deleted.requests = await deleteRows(
      client,
      `DELETE FROM requests WHERE group_id = ANY($1::text[])`,
      [groupIds],
      groupIds.length > 0
    );
    deleted.rules = await deleteRows(
      client,
      `DELETE FROM whitelist_rules WHERE group_id = ANY($1::text[])`,
      [groupIds],
      groupIds.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM role_groups
       WHERE group_id = ANY($1::text[]) OR role_id IN (SELECT id FROM roles WHERE user_id = ANY($2::text[]))`,
      [groupIds, userIdArray],
      groupIds.length > 0 || userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM cp_organization_classrooms WHERE organization_id = ANY($1::text[])`,
      [orgIdArray],
      orgIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM cp_organization_groups WHERE organization_id = ANY($1::text[])`,
      [orgIdArray],
      orgIdArray.length > 0
    );
    deleted.classrooms = await deleteRows(
      client,
      `DELETE FROM classrooms WHERE id = ANY($1::text[])`,
      [classroomIds],
      classroomIds.length > 0
    );
    deleted.groups = await deleteRows(
      client,
      `DELETE FROM whitelist_groups WHERE id = ANY($1::text[])`,
      [groupIds],
      groupIds.length > 0
    );
    deleted.billingAuditEvents = await deleteRows(
      client,
      `DELETE FROM cp_billing_audit_events
       WHERE organization_id = ANY($1::text[])
          OR (target_type = 'billing_manual_request' AND target_id = ANY($2::text[]))
          OR (target_type = 'billing_checkout_intent' AND target_id = ANY($3::text[]))`,
      [orgIdArray, manualRequestIds, checkoutIntentIds],
      orgIdArray.length > 0 || manualRequestIds.length > 0 || checkoutIntentIds.length > 0
    );
    deleted.stripeWebhookEvents = await deleteRows(
      client,
      `DELETE FROM cp_stripe_webhook_events WHERE id = ANY($1::text[])`,
      [stripeEventIdArray],
      stripeEventIdArray.length > 0
    );
    deleted.billingManualRequests = await deleteRows(
      client,
      `DELETE FROM cp_billing_manual_requests WHERE id = ANY($1::text[])`,
      [manualRequestIds],
      manualRequestIds.length > 0
    );
    deleted.billingCheckoutIntents = await deleteRows(
      client,
      `DELETE FROM cp_billing_checkout_intents WHERE id = ANY($1::text[])`,
      [checkoutIntentIds],
      checkoutIntentIds.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM cp_organization_entitlements WHERE organization_id = ANY($1::text[])`,
      [orgIdArray],
      orgIdArray.length > 0
    );
    deleted.mutationOperations = await deleteRows(
      client,
      `DELETE FROM cp_mutation_operations
       WHERE organization_id = ANY($1::text[]) OR user_id = ANY($2::text[])`,
      [orgIdArray, userIdArray],
      orgIdArray.length > 0 || userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM cp_audit_events
       WHERE organization_id = ANY($1::text[]) OR actor_user_id = ANY($2::text[])`,
      [orgIdArray, userIdArray],
      orgIdArray.length > 0 || userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM cp_invitations
       WHERE organization_id = ANY($1::text[]) OR invited_by = ANY($2::text[])`,
      [orgIdArray, userIdArray],
      orgIdArray.length > 0 || userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM cp_memberships
       WHERE organization_id = ANY($1::text[]) OR user_id = ANY($2::text[])`,
      [orgIdArray, userIdArray],
      orgIdArray.length > 0 || userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM cp_user_status WHERE user_id = ANY($1::text[])`,
      [userIdArray],
      userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM cp_terms_acceptance WHERE user_id = ANY($1::text[])`,
      [userIdArray],
      userIdArray.length > 0
    );
    deleted.organizations = await deleteRows(
      client,
      `DELETE FROM cp_organizations WHERE id = ANY($1::text[])`,
      [orgIdArray],
      orgIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM push_subscriptions WHERE user_id = ANY($1::text[])`,
      [userIdArray],
      userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM tokens WHERE user_id = ANY($1::text[])`,
      [userIdArray],
      userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM api_tokens WHERE user_id = ANY($1::text[])`,
      [userIdArray],
      userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM email_verification_tokens WHERE user_id = ANY($1::text[])`,
      [userIdArray],
      userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM password_reset_tokens WHERE user_id = ANY($1::text[])`,
      [userIdArray],
      userIdArray.length > 0
    );
    await deleteRows(
      client,
      `DELETE FROM roles WHERE user_id = ANY($1::text[])`,
      [userIdArray],
      userIdArray.length > 0
    );
    deleted.users = await deleteRows(
      client,
      `DELETE FROM users WHERE id = ANY($1::text[])`,
      [userIdArray],
      userIdArray.length > 0
    );

    await client.query('COMMIT');
    return { status: 'cleaned', found: true, deleted };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
