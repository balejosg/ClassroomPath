import { and, eq, inArray, lte, sql } from 'drizzle-orm';

import { openpathDb, openpathSchema } from '../openpath.js';

// Owning module for OpenPath-owned tables touched by account deletion. The
// caller opens the ClassroomPath transaction and passes it as the executor so
// every write remains atomic with the cp_* rows and audit event.

type AccountDeletionRepoExecutor = Pick<
  typeof openpathDb,
  'select' | 'update' | 'delete' | 'execute'
>;

export interface DeletableOpenPathUser {
  id: string;
  email: string;
  name: string;
}

export async function lockOpenPathUserForDeletion(
  executor: AccountDeletionRepoExecutor,
  userId: string
): Promise<DeletableOpenPathUser | null> {
  const [user] = await executor
    .select({
      id: openpathSchema.users.id,
      email: openpathSchema.users.email,
      name: openpathSchema.users.name,
    })
    .from(openpathSchema.users)
    .where(eq(openpathSchema.users.id, userId))
    .for('update')
    .limit(1);

  return user ?? null;
}

export async function deleteFinishedOneOffSchedulesForTeacher(
  executor: AccountDeletionRepoExecutor,
  params: { teacherId: string; now: Date }
): Promise<void> {
  await executor
    .delete(openpathSchema.schedules)
    .where(
      and(
        eq(openpathSchema.schedules.teacherId, params.teacherId),
        eq(openpathSchema.schedules.recurrence, 'one_off'),
        lte(openpathSchema.schedules.endAt, params.now)
      )
    );
}

export async function listTeacherScheduleClassroomIds(
  executor: AccountDeletionRepoExecutor,
  teacherId: string
): Promise<string[]> {
  const rows = await executor
    .select({ classroomId: openpathSchema.schedules.classroomId })
    .from(openpathSchema.schedules)
    .where(eq(openpathSchema.schedules.teacherId, teacherId));
  return [...new Set(rows.map((row) => row.classroomId))];
}

export async function reassignOrDeleteTeacherSchedules(
  executor: AccountDeletionRepoExecutor,
  params: {
    teacherId: string;
    targetByClassroom: ReadonlyMap<string, string | null>;
    now: Date;
  }
): Promise<void> {
  for (const [classroomId, targetUserId] of params.targetByClassroom) {
    if (targetUserId) {
      await executor
        .update(openpathSchema.schedules)
        .set({ teacherId: targetUserId, updatedAt: params.now })
        .where(
          and(
            eq(openpathSchema.schedules.teacherId, params.teacherId),
            eq(openpathSchema.schedules.classroomId, classroomId)
          )
        );
    } else {
      await executor
        .delete(openpathSchema.schedules)
        .where(
          and(
            eq(openpathSchema.schedules.teacherId, params.teacherId),
            eq(openpathSchema.schedules.classroomId, classroomId)
          )
        );
    }
  }

  const [remainingSchedule] = await executor
    .select({ id: openpathSchema.schedules.id })
    .from(openpathSchema.schedules)
    .where(eq(openpathSchema.schedules.teacherId, params.teacherId))
    .limit(1);
  if (remainingSchedule) {
    throw new Error('Cannot delete an account that still owns unassigned schedules');
  }
}

export async function applyOpenPathAccountDeletion(
  executor: AccountDeletionRepoExecutor,
  params: {
    user: DeletableOpenPathUser;
    organizationGroupIds: readonly string[];
    organizationClassroomIds: readonly string[];
    now: Date;
  }
): Promise<{ deleted: boolean }> {
  const { user, now } = params;
  const values = [...new Set([user.name, user.email, user.id].filter((value) => value.length > 0))];

  await executor
    .update(openpathSchema.roles)
    .set({ createdBy: null })
    .where(eq(openpathSchema.roles.createdBy, user.id));

  await executor
    .update(openpathSchema.classrooms)
    .set({ exclusiveTeacherId: null, updatedAt: now })
    .where(eq(openpathSchema.classrooms.exclusiveTeacherId, user.id));

  await executor
    .update(openpathSchema.machines)
    .set({ decommissionRequestedBy: null })
    .where(eq(openpathSchema.machines.decommissionRequestedBy, user.id));

  await executor
    .update(openpathSchema.whitelistGroups)
    .set({ ownerUserId: null })
    .where(eq(openpathSchema.whitelistGroups.ownerUserId, user.id));

  await executor
    .update(openpathSchema.machineExemptions)
    .set({ createdBy: null })
    .where(eq(openpathSchema.machineExemptions.createdBy, user.id));

  await executor.execute(sql`
    UPDATE windows_offline_download_refs
    SET created_by = NULL
    WHERE created_by = ${user.id}
  `);
  await executor.execute(sql`
    UPDATE classroom_enrollment_pins
    SET created_by = NULL
    WHERE created_by = ${user.id}
  `);

  await executor
    .update(openpathSchema.requests)
    .set({ requesterEmail: null })
    .where(sql`lower(${openpathSchema.requests.requesterEmail}) = lower(${user.email})`);

  if (params.organizationGroupIds.length > 0) {
    await executor
      .update(openpathSchema.requests)
      .set({ resolvedBy: null })
      .where(
        and(
          inArray(openpathSchema.requests.resolvedBy, values),
          inArray(openpathSchema.requests.groupId, [...params.organizationGroupIds])
        )
      );
  }

  if (params.organizationClassroomIds.length > 0) {
    await executor
      .update(openpathSchema.classroomAppRequests)
      .set({ resolvedBy: null })
      .where(
        and(
          inArray(openpathSchema.classroomAppRequests.resolvedBy, values),
          inArray(openpathSchema.classroomAppRequests.classroomId, [
            ...params.organizationClassroomIds,
          ])
        )
      );
    await executor
      .update(openpathSchema.classroomApprovedApps)
      .set({ approvedBy: '' })
      .where(
        and(
          inArray(openpathSchema.classroomApprovedApps.approvedBy, values),
          inArray(openpathSchema.classroomApprovedApps.classroomId, [
            ...params.organizationClassroomIds,
          ])
        )
      );
  }

  const deletedRows = await executor
    .delete(openpathSchema.users)
    .where(eq(openpathSchema.users.id, user.id))
    .returning({ id: openpathSchema.users.id });

  return { deleted: deletedRows.length > 0 };
}
