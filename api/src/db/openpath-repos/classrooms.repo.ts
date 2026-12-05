import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

import { classrooms, machines, openpathDb } from '../openpath.js';
import { notifyOpenPathClassroomChanged, notifyOpenPathMachinesRefresh } from './publish.js';

// Owning module for classrooms/machines writes. Mixed flavors, all preserving
// the pre-refactor pairings exactly (plan F5/F13):
// - createClassroom / updateClassroomFields are BARE: creates belong to the
//   ledger createUpstream step; the field-update notify is input-conditioned
//   and owned by classroom-update.service.
// - deleteClassroomById / deleteMachineFromClassroom now notify the classroom
//   after the delete, closing the F13(d) no-notify gap (agents were left
//   applying policy for a deleted classroom).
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

export async function deleteClassroomById(classroomId: string): Promise<void> {
  await openpathDb.delete(classrooms).where(eq(classrooms.id, classroomId));
  await notifyOpenPathClassroomChanged(classroomId);
}

export async function deleteMachineFromClassroom(
  machineId: string,
  classroomId: string
): Promise<void> {
  await openpathDb
    .delete(machines)
    .where(and(eq(machines.id, machineId), eq(machines.classroomId, classroomId)));
  await notifyOpenPathClassroomChanged(classroomId);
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
