import {
  getOneOffSchedulesForTeacher,
  getWeeklySchedulesForTeacher,
} from '../../db/openpath-repos/schedules.repo.js';
import { getAccessibleClassroomIds } from '../org-classroom-membership.service.js';
import { loadScheduleMetadataMaps } from './schedule-metadata.service.js';
import {
  presentOneOffScheduleWithPermissions,
  presentWeeklySchedule,
  presentWeeklyScheduleWithPermissions,
} from './schedule-presenter.js';
import type { ScheduleReadContext } from './schedule-read.types.js';
import type { DbSchedule } from './schedule-write-shared.service.js';

export async function getTeacherSchedulesForTenant(params: { ctx: ScheduleReadContext }) {
  const classroomIds = await getAccessibleClassroomIds({
    organizationId: params.ctx.organizationId!,
    userRole: params.ctx.userRole,
    userId: params.ctx.user.sub,
  });
  if (classroomIds.length === 0) return [];

  const rows: DbSchedule[] = await getWeeklySchedulesForTeacher({
    teacherId: params.ctx.user.sub,
    classroomIds,
  });

  const metadata = await loadScheduleMetadataMaps(rows);
  return rows.map((row) => presentWeeklySchedule(row, metadata));
}

export async function listTeacherSchedulesForTenant(params: { ctx: ScheduleReadContext }) {
  const classroomIds = await getAccessibleClassroomIds({
    organizationId: params.ctx.organizationId!,
    userRole: params.ctx.userRole,
    userId: params.ctx.user.sub,
  });
  if (classroomIds.length === 0) {
    return { schedules: [], oneOffSchedules: [] };
  }

  const [weeklyRows, oneOffRows] = await Promise.all([
    getWeeklySchedulesForTeacher({
      teacherId: params.ctx.user.sub,
      classroomIds,
    }),
    getOneOffSchedulesForTeacher({
      teacherId: params.ctx.user.sub,
      classroomIds,
    }),
  ]);

  const metadata = await loadScheduleMetadataMaps([...weeklyRows, ...oneOffRows]);
  const viewer = {
    userId: params.ctx.user.sub,
    admin: params.ctx.userRole === 'admin',
  };

  return {
    schedules: weeklyRows.map((row) => presentWeeklyScheduleWithPermissions(row, metadata, viewer)),
    oneOffSchedules: oneOffRows.map((row) =>
      presentOneOffScheduleWithPermissions(row, metadata, viewer)
    ),
  };
}
