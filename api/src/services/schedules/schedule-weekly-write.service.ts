import { TRPCError } from '@trpc/server';

import {
  createScheduleAndNotify,
  type NewSchedule,
  updateScheduleAndNotify,
} from '../../db/openpath-repos/schedules.repo.js';
import {
  assertCanUseGroup,
  assertClassroomAccess,
  assertOrgGroupAccess,
} from '../../lib/tenant-access.js';
import {
  assertCanManageSchedule,
  assertNoConflict,
  assertQuarterHour,
  getWeeklyScheduleBase,
  loadScheduleOrThrow,
  type DbSchedule,
  type ScheduleWriteContext,
} from './schedule-write-shared.service.js';
import { normalizeTimeHHMM, parseTimeToMinutes } from './schedule-time.js';
import { refusal } from '../../lib/trpc-errors.js';

export interface WeeklyScheduleUpdateInput {
  id: string;
  dayOfWeek?: number;
  startTime?: string;
  endTime?: string;
  groupId?: string;
}

export interface WeeklyScheduleCreateInput {
  classroomId: string;
  groupId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

export async function createWeeklyScheduleForTenant(params: {
  ctx: ScheduleWriteContext;
  input: WeeklyScheduleCreateInput;
}): Promise<DbSchedule> {
  await assertClassroomAccess(params.ctx, params.input.classroomId);
  await assertOrgGroupAccess(params.ctx.organizationId!, params.input.groupId);

  await assertCanUseGroup(params.ctx, params.input.groupId, {
    notAllowedMessage: 'You can only create schedules for your assigned groups',
  });

  assertQuarterHour(params.input.startTime, 'startTime');
  assertQuarterHour(params.input.endTime, 'endTime');
  const start = parseTimeToMinutes(params.input.startTime);
  const end = parseTimeToMinutes(params.input.endTime);
  if (!(start < end)) {
    throw refusal('BAD_REQUEST', 'startTime must be before endTime', 'invalid_schedule_time');
  }

  await assertNoConflict({
    classroomId: params.input.classroomId,
    dayOfWeek: params.input.dayOfWeek,
    startTime: params.input.startTime,
    endTime: params.input.endTime,
  });

  const created = await createScheduleAndNotify({
    classroomId: params.input.classroomId,
    teacherId: params.ctx.user.sub,
    groupId: params.input.groupId,
    dayOfWeek: params.input.dayOfWeek,
    startTime: params.input.startTime,
    endTime: params.input.endTime,
    startAt: null,
    endAt: null,
    recurrence: 'weekly',
  });

  if (!created) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to create schedule' });
  }

  return created;
}

export async function updateWeeklyScheduleForTenant(params: {
  ctx: ScheduleWriteContext;
  input: WeeklyScheduleUpdateInput;
}): Promise<DbSchedule> {
  const schedule = await loadScheduleOrThrow(params.input.id);
  const weeklyBase = getWeeklyScheduleBase(schedule);

  await assertClassroomAccess(params.ctx, schedule.classroomId);
  assertCanManageSchedule(params.ctx, schedule);

  const nextDayOfWeek = params.input.dayOfWeek ?? weeklyBase.dayOfWeek;
  const nextStart = params.input.startTime ?? weeklyBase.startTime;
  const nextEnd = params.input.endTime ?? weeklyBase.endTime;
  const nextGroupId = params.input.groupId ?? schedule.groupId;

  await assertOrgGroupAccess(params.ctx.organizationId!, nextGroupId);

  if (params.input.groupId !== undefined && params.input.groupId !== schedule.groupId) {
    await assertCanUseGroup(params.ctx, params.input.groupId, {
      notAllowedMessage: 'You can only create schedules for your assigned groups',
    });
  }

  assertQuarterHour(nextStart, 'startTime');
  assertQuarterHour(nextEnd, 'endTime');
  const start = parseTimeToMinutes(nextStart);
  const end = parseTimeToMinutes(nextEnd);
  if (!(start < end)) {
    throw refusal('BAD_REQUEST', 'startTime must be before endTime', 'invalid_schedule_time');
  }

  await assertNoConflict({
    classroomId: schedule.classroomId,
    dayOfWeek: nextDayOfWeek,
    startTime: nextStart,
    endTime: nextEnd,
    excludeId: params.input.id,
    checkOtherKind:
      nextDayOfWeek !== weeklyBase.dayOfWeek ||
      normalizeTimeHHMM(nextStart) !== weeklyBase.startTime ||
      normalizeTimeHHMM(nextEnd) !== weeklyBase.endTime,
  });

  const updateValues: Partial<NewSchedule> = {
    startAt: null,
    endAt: null,
    updatedAt: new Date(),
  };

  if (params.input.dayOfWeek !== undefined) {
    updateValues.dayOfWeek = params.input.dayOfWeek;
  }
  if (params.input.startTime !== undefined) {
    updateValues.startTime = params.input.startTime;
  }
  if (params.input.endTime !== undefined) {
    updateValues.endTime = params.input.endTime;
  }
  if (params.input.groupId !== undefined) {
    updateValues.groupId = params.input.groupId;
  }

  const updated = await updateScheduleAndNotify(params.input.id, updateValues);

  if (!updated) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to update schedule' });
  }

  return updated;
}
