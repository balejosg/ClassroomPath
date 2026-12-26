import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { filterClassroomIdsByExclusiveAccess } from '../db/openpath-repos/classroom-exclusive-access.repo.js';
import { getClassroomsByIds } from '../db/openpath-repos/classrooms.repo.js';
import * as schema from '../db/schema.js';
import { getOwnNotificationGroupIds, isOrgAdmin } from '../lib/tenant-access.js';
import { getCurrentScheduleGroupByClassroomId } from './schedules/current-group.service.js';

export async function getOrgClassroomIds(params: { organizationId: string }): Promise<string[]> {
  const rows = await db
    .select({ classroomId: schema.cpOrganizationClassrooms.classroomId })
    .from(schema.cpOrganizationClassrooms)
    .where(eq(schema.cpOrganizationClassrooms.organizationId, params.organizationId));

  return rows.map((row) => row.classroomId);
}

/** Organization classrooms minus those exclusive to someone else. */
export async function getAccessibleClassroomIds(params: {
  organizationId: string;
  userRole?: string | undefined;
  userId: string;
}): Promise<string[]> {
  const classroomIds = await getOrgClassroomIds({ organizationId: params.organizationId });
  return filterClassroomIdsByExclusiveAccess(classroomIds, {
    userId: params.userId,
    admin: isOrgAdmin(params),
  });
}

export async function getOwnClassroomIdsForUser(params: {
  organizationId: string;
  userRole?: string;
  userId: string;
}): Promise<string[]> {
  const classroomIds = await getAccessibleClassroomIds(params);
  if (classroomIds.length === 0) return [];

  const ownGroupIds = await getOwnNotificationGroupIds(params);

  const ownGroupIdSet = new Set(ownGroupIds);
  const [classrooms, scheduleGroupByClassroomId] = await Promise.all([
    getClassroomsByIds(classroomIds),
    getCurrentScheduleGroupByClassroomId({ classroomIds }),
  ]);

  return classrooms
    .filter(
      (classroom) =>
        (classroom.exclusiveAccess && classroom.exclusiveTeacherId === params.userId) ||
        [
          classroom.defaultGroupId,
          classroom.activeGroupId,
          scheduleGroupByClassroomId.get(classroom.id),
        ].some((groupId) => groupId !== null && groupId !== undefined && ownGroupIdSet.has(groupId))
    )
    .map((classroom) => classroom.id);
}

export async function orgHasClassroom(params: {
  organizationId: string;
  classroomId: string;
}): Promise<boolean> {
  const rows = await db
    .select({ id: schema.cpOrganizationClassrooms.id })
    .from(schema.cpOrganizationClassrooms)
    .where(
      and(
        eq(schema.cpOrganizationClassrooms.organizationId, params.organizationId),
        eq(schema.cpOrganizationClassrooms.classroomId, params.classroomId)
      )
    )
    .limit(1);

  return rows.length > 0;
}
