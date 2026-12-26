import {
  clearClassroomExclusiveAccess,
  detachExclusiveTeacher,
  filterByClassroomExclusiveAccess,
  filterRequestsByExclusiveAccess,
  filterUserIdsByExclusiveAccess,
  hasRequestWithSameAudience,
  listDisplacedReservations,
  setClassroomExclusiveTeacher,
  type ClassroomViewer,
  type DbExecutor,
  type DisplacedReservation,
  type SetClassroomExclusiveTeacherResult,
} from '../../openpath/domain-db.js';
import { openpathDb } from '../openpath.js';
import { notifyOpenPathClassroomChanged } from './publish.js';

// Owning module for the classrooms.exclusive_* columns. Persistence and the
// visibility rules are delegated to
// @openpath/domain-db/classroom-exclusive-access, shared with OpenPath.

export type { ClassroomViewer, DisplacedReservation };

const domainDbExecutor = openpathDb as unknown as DbExecutor;

export async function listDisplacedClassroomReservations(input: {
  classroomId: string;
  teacherId: string;
}): Promise<DisplacedReservation[]> {
  return listDisplacedReservations(domainDbExecutor, { ...input, now: new Date() });
}

export async function setExclusiveTeacherAndNotify(input: {
  classroomId: string;
  teacherId: string;
  confirmedReservationIds: readonly string[];
}): Promise<SetClassroomExclusiveTeacherResult> {
  const result = await setClassroomExclusiveTeacher(domainDbExecutor, {
    ...input,
    now: new Date(),
  });
  // Deleting a reservation can change the group that applies right now.
  if (result.status === 'updated' && result.removedReservations > 0) {
    await notifyOpenPathClassroomChanged(input.classroomId);
  }
  return result;
}

/** Returns false when the classroom is missing. */
export async function clearExclusiveAccess(classroomId: string): Promise<boolean> {
  return clearClassroomExclusiveAccess(domainDbExecutor, classroomId);
}

/** Idempotent. The classrooms stay closed, now to administrators only. */
export async function detachExclusiveTeacherFromClassrooms(
  teacherId: string,
  executor: Pick<typeof openpathDb, 'update'> = openpathDb
): Promise<void> {
  await detachExclusiveTeacher(executor as unknown as DbExecutor, teacherId);
}

export async function filterClassroomIdsByExclusiveAccess(
  classroomIds: readonly string[],
  viewer: ClassroomViewer
): Promise<string[]> {
  const items = classroomIds.map((classroomId) => ({ classroomId }));
  const visible = await filterByClassroomExclusiveAccess(domainDbExecutor, items, viewer);
  return visible.map((item) => item.classroomId);
}

export async function filterRequestsByClassroomAccess<
  T extends { machineHostname?: string | null | undefined },
>(requests: T[], viewer: ClassroomViewer): Promise<T[]> {
  return filterRequestsByExclusiveAccess(domainDbExecutor, requests, viewer);
}

export async function hasPendingRequestWithSameAudience(
  pending: readonly { machineHostname: string | null }[],
  machineHostname: string | null | undefined
): Promise<boolean> {
  return hasRequestWithSameAudience(domainDbExecutor, pending, machineHostname);
}

export async function filterUserIdsByClassroomAccess(
  machineHostname: string | null | undefined,
  userIds: readonly string[]
): Promise<Set<string>> {
  return filterUserIdsByExclusiveAccess(domainDbExecutor, machineHostname, userIds);
}
