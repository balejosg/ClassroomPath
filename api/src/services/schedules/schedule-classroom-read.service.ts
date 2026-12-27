import { getClassroomById } from '../../db/openpath-repos/classrooms.repo.js';
import {
  getOneOffSchedulesForClassroom,
  getWeeklySchedulesForClassroom,
} from '../../db/openpath-repos/schedules.repo.js';
import { assertClassroomAccess, isOrgAdmin } from '../../lib/tenant-access.js';
import { loadScheduleMetadataMaps } from './schedule-metadata.service.js';
import {
  presentOneOffScheduleWithPermissions,
  presentWeeklyScheduleWithPermissions,
} from './schedule-permission-presenter.js';
import type { ScheduleReadContext } from './schedule-read.types.js';
import type { DbSchedule } from './schedule-write-shared.service.js';
import { refusal } from '../../lib/trpc-errors.js';

async function loadClassroomOrThrow(classroomId: string) {
  const row = await getClassroomById(classroomId);
  if (!row) {
    throw refusal('NOT_FOUND', 'Classroom not found', 'classroom_not_found');
  }

  return row;
}

export async function getClassroomSchedulesForTenant(params: {
  ctx: ScheduleReadContext;
  classroomId: string;
}) {
  await assertClassroomAccess(params.ctx, params.classroomId);

  const classroom = await loadClassroomOrThrow(params.classroomId);
  const [weeklyRows, oneOffRows] = await Promise.all([
    getWeeklySchedulesForClassroom(params.classroomId),
    getOneOffSchedulesForClassroom(params.classroomId),
  ]);

  const metadata = await loadScheduleMetadataMaps([...weeklyRows, ...oneOffRows]);
  const viewer = { userId: params.ctx.user.sub, admin: isOrgAdmin(params.ctx) };

  return {
    classroom: {
      id: classroom.id,
      name: classroom.name,
      displayName: classroom.displayName,
    },
    schedules: weeklyRows.map((row) =>
      presentWeeklyScheduleWithPermissions(row as DbSchedule, metadata, viewer)
    ),
    oneOffSchedules: oneOffRows.map((row) =>
      presentOneOffScheduleWithPermissions(row as DbSchedule, metadata, viewer)
    ),
  };
}
