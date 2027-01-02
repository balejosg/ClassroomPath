import { sql, type SQL } from 'drizzle-orm';
import type { PoolClient } from 'pg';

import { db } from '../../db/index.js';
import { logger } from '../../lib/logger.js';
import { pool } from '../../db/pool.js';
import { isPlatformAdminEmail } from '../billing/billing-utils.js';
import { deleteUserAccountInTransaction } from './account-deletion.service.js';
import {
  CANARY_CLEANUP_SINCE,
  CANARY_CLEANUP_MAX_ORGANIZATIONS,
  deleteCanaryOrganizations,
} from './organization-deletion.service.js';

export {
  CANARY_CLEANUP_SINCE,
  CANARY_CLEANUP_MAX_ORGANIZATIONS,
} from './organization-deletion.service.js';

/** Single retention period: no environment variable can change it. */
export const RETENTION_MONTHS = 12;
export const RETENTION_BATCH_SIZE = 100;
export const RETENTION_ADVISORY_LOCK_KEY = 20270112;
export const HEALTH_REPORT_ORPHAN_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionCounts {
  requests: number;
  classroomAppRequests: number;
  auditEvents: number;
  billingAuditEvents: number;
  healthReports: number;
  invitations: number;
  accounts: number;
}

export interface RetentionRunResult {
  skipped: boolean;
  counts: RetentionCounts;
  failedTables: string[];
  canaryOrganizationsDeleted: number;
  canaryOrganizationsFailed: number;
  canaryOrganizationsSkipped: number;
  orphanHealthReportsDeleted: number;
}

function zeroCounts(): RetentionCounts {
  return {
    requests: 0,
    classroomAppRequests: 0,
    auditEvents: 0,
    billingAuditEvents: 0,
    healthReports: 0,
    invitations: 0,
    accounts: 0,
  };
}

export function retentionCutoff(now: Date): Date {
  const cutoff = new Date(now.getTime());
  cutoff.setUTCMonth(cutoff.getUTCMonth() - RETENTION_MONTHS);
  return cutoff;
}

async function deleteOlderInBatches(
  tableName: string,
  idColumn: string,
  timeColumn: string,
  cutoff: Date,
  batchSize: number
): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await db.transaction(async (tx) => {
      const selected = await tx.execute<{ id: string }>(sql`
        SELECT ${sql.identifier(idColumn)}::text AS id
        FROM ${sql.identifier(tableName)}
        WHERE ${sql.identifier(timeColumn)} < ${cutoff}
        ORDER BY ${sql.identifier(timeColumn)} ASC, ${sql.identifier(idColumn)} ASC
        LIMIT ${batchSize}
      `);
      const ids = selected.rows.map((row) => row.id);
      if (ids.length === 0) return 0;
      const idParams = sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `
      );
      await tx.execute(sql`
        DELETE FROM ${sql.identifier(tableName)}
        WHERE ${sql.identifier(idColumn)}::text IN (${idParams})
      `);
      return ids.length;
    });
    total += deleted;
    if (deleted === 0) return total;
  }
}

async function deleteOrphanHealthReports(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - HEALTH_REPORT_ORPHAN_RETENTION_DAYS * DAY_MS);
  let total = 0;
  for (;;) {
    const deleted = await db.transaction(async (tx) => {
      const selected = await tx.execute<{ id: string }>(sql`
        SELECT hr.id::text AS id
        FROM health_reports hr
        WHERE hr.reported_at < ${cutoff}
          AND NOT EXISTS (
            SELECT 1 FROM machines m
            WHERE lower(m.hostname) = lower(hr.hostname)
               OR lower(m.reported_hostname) = lower(hr.hostname)
          )
        ORDER BY hr.reported_at ASC, hr.id ASC
        LIMIT ${RETENTION_BATCH_SIZE}
      `);
      const ids = selected.rows.map((row) => row.id);
      if (ids.length === 0) return 0;
      const idParams = sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `
      );
      await tx.execute(sql`
        DELETE FROM health_reports
        WHERE id IN (${idParams})
      `);
      return ids.length;
    });
    total += deleted;
    if (deleted === 0) return total;
  }
}

function orphanAccountConditions(cutoff: Date, now: Date): SQL {
  return sql`
    u.created_at < ${cutoff}
    AND u.updated_at < ${cutoff}
    AND NOT EXISTS (SELECT 1 FROM cp_memberships m WHERE m.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM roles r WHERE r.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM schedules s WHERE s.teacher_id = u.id)
    AND NOT EXISTS (
      SELECT 1 FROM cp_invitations i
      WHERE lower(i.email) = lower(u.email)
        AND i.expires_at > ${now}
    )
    AND NOT EXISTS (
      SELECT 1 FROM cp_user_status st
      WHERE st.user_id = u.id
        AND st.status = 'waiting'
        AND st.created_at > ${cutoff}
    )
    AND NOT EXISTS (
      SELECT 1 FROM cp_billing_manual_requests bmr
      WHERE bmr.user_id = u.id
        AND bmr.status = 'pending'
        AND bmr.created_at > ${cutoff}
    )
    AND NOT EXISTS (
      SELECT 1 FROM cp_billing_checkout_intents bci
      WHERE bci.user_id = u.id
        AND bci.status = 'pending'
        AND bci.created_at > ${cutoff}
    )
  `;
}

async function findEligibleOrphanIds(
  cutoff: Date,
  now: Date,
  afterId: string,
  limit: number
): Promise<Array<{ id: string; email: string }>> {
  const result = await db.execute<{ id: string; email: string }>(sql`
    SELECT u.id, u.email
    FROM users u
    WHERE u.id > ${afterId}
      AND ${orphanAccountConditions(cutoff, now)}
    ORDER BY u.id ASC
    LIMIT ${limit}
  `);
  return result.rows;
}

async function recheckEligibleOrphanInTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: string,
  cutoff: Date,
  now: Date
): Promise<{ id: string; email: string } | null> {
  const result = await tx.execute<{ id: string; email: string }>(sql`
    SELECT u.id, u.email
    FROM users u
    WHERE u.id = ${userId}
      AND ${orphanAccountConditions(cutoff, now)}
    FOR UPDATE
  `);
  return result.rows[0] ?? null;
}

async function deleteOrphanAccounts(cutoff: Date, now: Date): Promise<number> {
  let total = 0;
  let afterId = '';
  for (;;) {
    const candidates = await findEligibleOrphanIds(cutoff, now, afterId, RETENTION_BATCH_SIZE);
    if (candidates.length === 0) return total;

    for (const candidate of candidates) {
      afterId = candidate.id;
      if (isPlatformAdminEmail(candidate.email)) continue;
      const deleted = await db.transaction(async (tx) => {
        const current = await recheckEligibleOrphanInTx(tx, candidate.id, cutoff, now);
        if (!current || isPlatformAdminEmail(current.email)) return false;
        const result = await deleteUserAccountInTransaction(tx, {
          userId: current.id,
          organizationId: null,
          actedBy: null,
          now,
        });
        return result.deleted;
      });
      if (deleted) total += 1;
    }

    if (candidates.length < RETENTION_BATCH_SIZE) return total;
  }
}

function errorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    if ('code' in current) {
      const code = (current as { code?: unknown }).code;
      if (typeof code === 'string' || typeof code === 'number') return String(code);
    }
    current = 'cause' in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return undefined;
}

async function runTableStep(
  failedTables: string[],
  table: string,
  work: () => Promise<void>
): Promise<void> {
  try {
    await work();
  } catch (error) {
    failedTables.push(table);
    logger.warn('Privacy retention table failed', {
      table,
      code: errorCode(error),
      error: error instanceof Error ? error.name : 'UnknownError',
    });
  }
}

async function releaseAdvisoryLock(client: PoolClient): Promise<void> {
  try {
    await client.query('SELECT pg_advisory_unlock($1)', [RETENTION_ADVISORY_LOCK_KEY]);
  } catch {
    // The connection may already be gone during shutdown.
  }
}

export async function runPrivacyRetention(now: Date = new Date()): Promise<RetentionRunResult> {
  const client = await pool.connect();
  let locked = false;
  try {
    const lockResult = await client.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS acquired',
      [RETENTION_ADVISORY_LOCK_KEY]
    );
    locked = lockResult.rows[0]?.acquired === true;
    if (!locked) {
      return {
        skipped: true,
        counts: zeroCounts(),
        failedTables: [],
        canaryOrganizationsDeleted: 0,
        canaryOrganizationsFailed: 0,
        canaryOrganizationsSkipped: 0,
        orphanHealthReportsDeleted: 0,
      };
    }

    const cutoff = retentionCutoff(now);
    const counts = zeroCounts();
    const failedTables: string[] = [];

    await runTableStep(failedTables, 'requests', async () => {
      counts.requests = await deleteOlderInBatches(
        'requests',
        'id',
        'created_at',
        cutoff,
        RETENTION_BATCH_SIZE
      );
    });
    await runTableStep(failedTables, 'classroom_app_requests', async () => {
      counts.classroomAppRequests = await deleteOlderInBatches(
        'classroom_app_requests',
        'id',
        'created_at',
        cutoff,
        RETENTION_BATCH_SIZE
      );
    });
    await runTableStep(failedTables, 'cp_audit_events', async () => {
      counts.auditEvents = await deleteOlderInBatches(
        'cp_audit_events',
        'id',
        'created_at',
        cutoff,
        RETENTION_BATCH_SIZE
      );
    });
    await runTableStep(failedTables, 'cp_billing_audit_events', async () => {
      counts.billingAuditEvents = await deleteOlderInBatches(
        'cp_billing_audit_events',
        'id',
        'created_at',
        cutoff,
        RETENTION_BATCH_SIZE
      );
    });
    await runTableStep(failedTables, 'health_reports', async () => {
      counts.healthReports = await deleteOlderInBatches(
        'health_reports',
        'id',
        'reported_at',
        cutoff,
        RETENTION_BATCH_SIZE
      );
    });
    await runTableStep(failedTables, 'cp_invitations', async () => {
      counts.invitations = await deleteOlderInBatches(
        'cp_invitations',
        'id',
        'expires_at',
        cutoff,
        RETENTION_BATCH_SIZE
      );
    });
    await runTableStep(failedTables, 'accounts', async () => {
      counts.accounts = await deleteOrphanAccounts(cutoff, now);
    });
    let orphanHealthReportsDeleted = 0;
    await runTableStep(failedTables, 'orphan_health_reports', async () => {
      orphanHealthReportsDeleted = await deleteOrphanHealthReports(now);
    });
    let canaryOrganizationsDeleted = 0;
    let canaryOrganizationsFailed = 0;
    let canaryOrganizationsSkipped = 0;
    await runTableStep(failedTables, 'canary_organizations', async () => {
      const result = await deleteCanaryOrganizations(now);
      canaryOrganizationsDeleted = result.deleted;
      canaryOrganizationsFailed = result.failed;
      canaryOrganizationsSkipped = result.skipped;
    });

    logger.info('Privacy retention cleanup finished', {
      requests: counts.requests,
      classroom_app_requests: counts.classroomAppRequests,
      audit_events: counts.auditEvents,
      billing_audit_events: counts.billingAuditEvents,
      health_reports: counts.healthReports,
      invitations: counts.invitations,
      accounts: counts.accounts,
      orphan_health_reports: orphanHealthReportsDeleted,
      canary_organizations_deleted: canaryOrganizationsDeleted,
      canary_organizations_failed: canaryOrganizationsFailed,
      canary_organizations_skipped: canaryOrganizationsSkipped,
    });

    return {
      skipped: false,
      counts,
      failedTables,
      canaryOrganizationsDeleted,
      canaryOrganizationsFailed,
      canaryOrganizationsSkipped,
      orphanHealthReportsDeleted,
    };
  } finally {
    if (locked) {
      await releaseAdvisoryLock(client);
    }
    client.release();
  }
}
