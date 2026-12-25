import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';

import { logger } from '../../lib/logger.js';
import { classrooms, machines, openpathDb } from '../openpath.js';
import { notifyOpenPathClassroomChanged, notifyOpenPathMachinesRefresh } from './publish.js';
import { removeMachines, type DbExecutor } from '../../openpath/domain-db.js';

// Owning module for classrooms/machines writes. Mixed flavors, all preserving
// the pre-refactor pairings exactly (plan F5/F13):
// - createClassroom / updateClassroomFields are BARE: creates belong to the
//   ledger createUpstream step; the field-update notify is input-conditioned
//   and owned by classroom-update.service.
// - deleteClassroomById is conditional (it refuses while machines exist) and
//   notifies the classroom after the delete, closing the F13(d) no-notify gap
//   (agents were left applying policy for a deleted classroom).
//   deleteMachineFromClassroom notifies for the same reason.
// - requestClassroomMachinesDecommission / forgetClassroomMachines are the bulk
//   siblings of the per-machine operations, with one notify per batch.
// - requestMachineDecommission / cancelMachineDecommission pair write+notify
//   (machine-refresh for the machine's hostname) because the decommission does
//   not change policy and only a hostname-targeted event wakes the agent.
//   Semantics mirror OpenPath's classroom-storage-machines.ts exactly.
// - setActiveGroupAndNotify pairs write+notify (unconditional on success).
// - updateCaptivePortalDomainsIfSupported tolerates a missing column (42703)
//   for mixed-version shared DBs -- previously duplicated in two services.

export type ClassroomRow = typeof classrooms.$inferSelect;
export type NewClassroom = typeof classrooms.$inferInsert;
export type MachineRow = typeof machines.$inferSelect;

export type DeleteClassroomByIdResult =
  | { status: 'deleted' }
  | { status: 'not_found' }
  | { status: 'has_machines'; machineCount: number };

// The workspace adapter may resolve a separate copy of the same drizzle version
// through the submodule install. Both copies share the same entity symbols at
// runtime, so these casts bridge only the duplicate type identity.
function removeOpenPathMachines(condition: SQL | undefined): ReturnType<typeof removeMachines> {
  return removeMachines(
    openpathDb as unknown as DbExecutor,
    condition as unknown as Parameters<typeof removeMachines>[1]
  );
}

export async function createClassroom(values: NewClassroom): Promise<ClassroomRow> {
  const [created] = await openpathDb.insert(classrooms).values(values).returning();
  return created;
}

export async function getClassroomById(classroomId: string): Promise<ClassroomRow | undefined> {
  const rows = await openpathDb
    .select()
    .from(classrooms)
    .where(eq(classrooms.id, classroomId))
    .limit(1);
  return rows[0];
}

export async function updateClassroomFields(
  classroomId: string,
  set: Partial<NewClassroom>
): Promise<ClassroomRow | undefined> {
  const [updated] = await openpathDb
    .update(classrooms)
    .set(set)
    .where(eq(classrooms.id, classroomId))
    .returning();
  return updated;
}

export async function updateCaptivePortalDomainsIfSupported(
  classroomId: string,
  captivePortalDomains: string[]
): Promise<boolean> {
  try {
    await openpathDb
      .update(classrooms)
      .set({ captivePortalDomains })
      .where(eq(classrooms.id, classroomId));
    return true;
  } catch (err) {
    if (isMissingCaptivePortalDomainsColumnError(err)) {
      return false;
    }
    throw err;
  }
}

function isMissingCaptivePortalDomainsColumnError(err: unknown): boolean {
  const error = err as { code?: string; cause?: { code?: string } };
  return error.code === '42703' || error.cause?.code === '42703';
}

export async function setActiveGroupAndNotify(
  classroomId: string,
  groupId: string | null,
  options: { unrestricted?: boolean | undefined } = {}
): Promise<ClassroomRow | undefined> {
  const activeUnrestricted = groupId === null && options.unrestricted === true;
  const [updated] = await openpathDb
    .update(classrooms)
    .set({ activeGroupId: groupId, activeUnrestricted })
    .where(eq(classrooms.id, classroomId))
    .returning();

  if (!updated) {
    return undefined;
  }

  await notifyOpenPathClassroomChanged(updated.id);
  return updated;
}

export async function countClassroomMachines(classroomId: string): Promise<number> {
  const [row] = await openpathDb
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(machines)
    .where(eq(machines.classroomId, classroomId));
  return row?.count ?? 0;
}

/**
 * Deletes a classroom only when it has no machines.
 *
 * The row lock on the classroom serializes against machine registration: the
 * machines.classroom_id foreign key takes a KEY SHARE lock on the parent row,
 * which conflicts with FOR UPDATE. A concurrent enrollment either commits
 * before the count (and the delete reports has_machines) or waits until this
 * transaction commits (and then fails the foreign key check because the
 * classroom is gone). A separate pre-check without the lock would leave a
 * window for a machine to be cascade-deleted.
 */
export async function deleteClassroomById(classroomId: string): Promise<DeleteClassroomByIdResult> {
  const result = await openpathDb.transaction(async (tx) => {
    const [locked] = await tx
      .select({ id: classrooms.id })
      .from(classrooms)
      .where(eq(classrooms.id, classroomId))
      .for('update');

    if (!locked) {
      return { status: 'not_found' } as const;
    }

    const [machineRow] = await tx
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(machines)
      .where(eq(machines.classroomId, classroomId));
    const machineCount = machineRow?.count ?? 0;

    if (machineCount > 0) {
      return { status: 'has_machines', machineCount } as const;
    }

    await tx.delete(classrooms).where(eq(classrooms.id, classroomId));
    return { status: 'deleted' } as const;
  });

  if (result.status === 'deleted') {
    await notifyOpenPathClassroomChanged(classroomId);
  }

  return result;
}

export async function deleteMachineFromClassroom(
  machineId: string,
  classroomId: string
): Promise<void> {
  await removeOpenPathMachines(
    and(eq(machines.id, machineId), eq(machines.classroomId, classroomId))
  );
  await notifyOpenPathClassroomChanged(classroomId);
}

/**
 * Marks every machine of the classroom that has no decommission yet. Idempotent
 * per machine: pending, started and finally failed rows keep their original
 * state and are counted as skipped. One machine-refresh event covers all rows.
 */
export async function requestClassroomMachinesDecommission(
  classroomId: string,
  userId: string
): Promise<{ requested: number; skipped: number }> {
  const updated = await openpathDb
    .update(machines)
    .set({
      decommissionCommandId: sql`gen_random_uuid()::text`,
      decommissionRequestedAt: new Date(),
      decommissionRequestedBy: userId,
    })
    .where(and(eq(machines.classroomId, classroomId), isNull(machines.decommissionCommandId)))
    .returning({ hostname: machines.hostname });

  const [row] = await openpathDb
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(machines)
    .where(eq(machines.classroomId, classroomId));

  if (updated.length > 0) {
    await notifyOpenPathMachinesRefresh(updated.map((machine) => machine.hostname));
  }

  return {
    requested: updated.length,
    skipped: Math.max(0, (row?.count ?? 0) - updated.length),
  };
}

/** Removes every machine row of the classroom without uninstalling the agent. */
export async function forgetClassroomMachines(classroomId: string): Promise<{ removed: number }> {
  const removed = await removeOpenPathMachines(eq(machines.classroomId, classroomId));

  // Mirrors deleteMachineFromClassroom: the classroom event is unconditional.
  await notifyOpenPathClassroomChanged(classroomId);
  return { removed: removed.length };
}

const CLEARED_DECOMMISSION_COLUMNS = {
  decommissionCommandId: null,
  decommissionRequestedAt: null,
  decommissionRequestedBy: null,
  decommissionStartedAt: null,
  decommissionAttempt: null,
  decommissionFailedAt: null,
  decommissionLastError: null,
} as const;

/**
 * Marks a machine for remote decommission. Idempotent: a pending/started request
 * keeps its original commandId; a finally failed one reports 'already_failed'.
 */
export async function requestMachineDecommission(
  machineId: string,
  classroomId: string,
  userId: string
): Promise<{ commandId: string } | 'not_found' | 'already_failed'> {
  const scope = and(eq(machines.id, machineId), eq(machines.classroomId, classroomId));
  await openpathDb
    .update(machines)
    .set({
      decommissionCommandId: randomUUID(),
      decommissionRequestedAt: new Date(),
      decommissionRequestedBy: userId,
    })
    .where(and(scope, isNull(machines.decommissionCommandId)));

  const [row] = await openpathDb
    .select({
      hostname: machines.hostname,
      commandId: machines.decommissionCommandId,
      failedAt: machines.decommissionFailedAt,
    })
    .from(machines)
    .where(scope)
    .limit(1);

  if (!row) return 'not_found';
  if (row.failedAt !== null) return 'already_failed';
  if (row.commandId === null) return 'not_found';

  await notifyOpenPathMachinesRefresh([row.hostname]);
  return { commandId: row.commandId };
}

/** Cancels a decommission that the agent has not started yet. */
export async function cancelMachineDecommission(
  machineId: string,
  classroomId: string
): Promise<'cancelled' | 'not_pending' | 'not_found'> {
  const scope = and(eq(machines.id, machineId), eq(machines.classroomId, classroomId));
  const cancelled = await openpathDb
    .update(machines)
    .set({ ...CLEARED_DECOMMISSION_COLUMNS })
    .where(
      and(
        scope,
        isNotNull(machines.decommissionCommandId),
        isNull(machines.decommissionStartedAt),
        isNull(machines.decommissionFailedAt)
      )
    )
    .returning({ hostname: machines.hostname });
  const [cancelledRow] = cancelled;
  if (cancelledRow) {
    await notifyOpenPathMachinesRefresh([cancelledRow.hostname]);
    return 'cancelled';
  }

  const [row] = await openpathDb.select({ id: machines.id }).from(machines).where(scope).limit(1);
  return row ? 'not_pending' : 'not_found';
}

export async function getClassroomsByIds(classroomIds: readonly string[]): Promise<ClassroomRow[]> {
  if (classroomIds.length === 0) {
    return [];
  }
  return openpathDb
    .select()
    .from(classrooms)
    .where(inArray(classrooms.id, [...classroomIds]));
}

export async function getMachinesByClassroomId(classroomId: string): Promise<MachineRow[]> {
  return openpathDb.select().from(machines).where(eq(machines.classroomId, classroomId));
}

// Best-effort wake-up of every machine in a classroom, for settings that change
// the agent client-config without changing the group. Call it after the write
// has committed: a failure here must not turn a saved change into an error,
// because agents also pick the change up on their next poll.
export async function notifyClassroomMachinesRefresh(classroomId: string): Promise<void> {
  try {
    const rows = await getMachinesByClassroomId(classroomId);
    const hostnames = rows
      .map((machine) => machine.hostname)
      .filter((hostname) => hostname.trim().length > 0);
    await notifyOpenPathMachinesRefresh(hostnames);
  } catch (err) {
    logger.warn('Failed to notify classroom machines after a settings change', {
      classroomId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function getMachinesByHostnames(hostnames: readonly string[]): Promise<MachineRow[]> {
  const normalized = [
    ...new Set(
      hostnames
        .map((hostname) => hostname.trim().toLowerCase())
        .filter((hostname) => hostname.length > 0)
    ),
  ];
  if (normalized.length === 0) {
    return [];
  }
  return openpathDb.select().from(machines).where(inArray(machines.hostname, normalized));
}

export async function getMachinesByClassroomIds(
  classroomIds: readonly string[]
): Promise<MachineRow[]> {
  if (classroomIds.length === 0) {
    return [];
  }
  return openpathDb
    .select()
    .from(machines)
    .where(inArray(machines.classroomId, [...classroomIds]));
}

export async function getCaptivePortalDomainsByIds(
  classroomIds: readonly string[]
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (classroomIds.length === 0) {
    return map;
  }

  try {
    const ids = sql.join(
      classroomIds.map((id) => sql`${id}`),
      sql`, `
    );
    const result = await openpathDb.execute<{
      id: string;
      captive_portal_domains: string[] | null;
    }>(sql`
      SELECT id, captive_portal_domains
      FROM classrooms
      WHERE id IN (${ids})
    `);
    for (const row of result.rows) {
      map.set(row.id, row.captive_portal_domains ?? []);
    }
    return map;
  } catch (err) {
    if (isMissingCaptivePortalDomainsColumnError(err)) {
      return map;
    }
    throw err;
  }
}

export async function getMachineClassroomLink(
  machineId: string
): Promise<{ id: string; classroomId: string | null } | undefined> {
  const machineRow = await openpathDb
    .select({ id: machines.id, classroomId: machines.classroomId })
    .from(machines)
    .where(eq(machines.id, machineId))
    .limit(1);
  return machineRow[0];
}
