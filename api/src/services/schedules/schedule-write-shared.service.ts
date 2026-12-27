import { TRPCError } from '@trpc/server';
import { weeklySlotOverlapsInterval } from '../../openpath/schedule-time.js';

import {
  findConflictingOneOffScheduleId,
  findConflictingWeeklyScheduleId,
  getOneOffSchedulesForClassroom,
  getScheduleById,
  getWeeklySchedulesForClassroom,
  weeklyRecurrenceWhereClause as repoWeeklyRecurrenceWhereClause,
  type ScheduleRow,
} from '../../db/openpath-repos/schedules.repo.js';
import { getScheduleTimeZone, normalizeTimeHHMM, parseTimeToMinutes } from './schedule-time.js';
import { isOrgAdmin } from '../../lib/tenant-access.js';
import { refusal } from '../../lib/trpc-errors.js';

export type DbSchedule = ScheduleRow;

export type ScheduleWriteContext = Parameters<typeof isOrgAdmin>[0] & {
  organizationId?: string;
  user: { sub: string };
};

export const weeklyRecurrenceWhereClause = repoWeeklyRecurrenceWhereClause;

/**
 * Allowed minute step for schedule start/end times.
 *
 * Source of truth lives in OpenPath (`@openpath/shared`'s
 * SCHEDULE_TIME_STEP_MINUTES). This is a deliberate local copy of the wrapper's
 * validator; the cross-repo contract test in this package guards that the two
 * values stay in sync. Keep them equal.
 */
export const SCHEDULE_TIME_STEP_MINUTES = 5;

export function assertQuarterHour(t: string, field: string): void {
  const minutes = parseTimeToMinutes(t);
  if (!Number.isFinite(minutes)) {
    throw refusal('BAD_REQUEST', `${field} must be a valid time`, 'invalid_schedule_time');
  }
  const minuteOfHour = minutes % 60;
  if (minuteOfHour % SCHEDULE_TIME_STEP_MINUTES !== 0) {
    throw refusal(
      'BAD_REQUEST',
      `${field} must be in ${String(SCHEDULE_TIME_STEP_MINUTES)}-minute increments`,
      'invalid_schedule_time'
    );
  }
}

export function parseIsoDate(value: string, field: string): Date {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw refusal('BAD_REQUEST', `${field} must be a valid date`, 'invalid_schedule_time');
  }
  return parsed;
}

export function assertQuarterHourInstant(date: Date, field: string): void {
  if (date.getUTCSeconds() !== 0 || date.getUTCMilliseconds() !== 0) {
    throw refusal('BAD_REQUEST', `${field} must not include seconds`, 'invalid_schedule_time');
  }
  if (date.getUTCMinutes() % SCHEDULE_TIME_STEP_MINUTES !== 0) {
    throw refusal(
      'BAD_REQUEST',
      `${field} must be in ${String(SCHEDULE_TIME_STEP_MINUTES)}-minute increments`,
      'invalid_schedule_time'
    );
  }
}

// Weekly and one-off reservations of the same classroom must not overlap.
// Callers pass checkOtherKind=false when an edit leaves the time unchanged, so a
// pre-existing overlap never blocks unrelated edits such as changing the group.

async function findWeeklyScheduleOverlappingInterval(params: {
  classroomId: string;
  startAt: Date;
  endAt: Date;
}): Promise<string | undefined> {
  const weekly = await getWeeklySchedulesForClassroom(params.classroomId);
  const timeZone = getScheduleTimeZone();
  return weekly.find(
    (row) =>
      row.dayOfWeek !== null &&
      row.startTime !== null &&
      row.endTime !== null &&
      weeklySlotOverlapsInterval(
        { dayOfWeek: row.dayOfWeek, startTime: row.startTime, endTime: row.endTime },
        params.startAt,
        params.endAt,
        timeZone
      )
  )?.id;
}

async function findOneOffScheduleOverlappingWeeklySlot(params: {
  classroomId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  now?: Date;
}): Promise<string | undefined> {
  const now = params.now ?? new Date();
  const oneOffs = await getOneOffSchedulesForClassroom(params.classroomId);
  const timeZone = getScheduleTimeZone();
  return oneOffs.find((row) => {
    if (!row.startAt || !row.endAt || row.endAt.getTime() <= now.getTime()) return false;
    const from = row.startAt.getTime() < now.getTime() ? now : row.startAt;
    return weeklySlotOverlapsInterval(params, from, row.endAt, timeZone);
  })?.id;
}

export async function assertNoOneOffConflict(params: {
  classroomId: string;
  startAt: Date;
  endAt: Date;
  excludeId?: string;
  checkOtherKind?: boolean;
}): Promise<void> {
  const conflictId =
    (await findConflictingOneOffScheduleId(params)) ??
    (params.checkOtherKind === false
      ? undefined
      : await findWeeklyScheduleOverlappingInterval(params));

  if (conflictId) {
    throw refusal('CONFLICT', 'Ese tramo horario ya está reservado', 'schedule_conflict');
  }
}

export async function assertNoConflict(params: {
  classroomId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  excludeId?: string;
  checkOtherKind?: boolean;
}): Promise<void> {
  const conflictId =
    (await findConflictingWeeklyScheduleId(params)) ??
    (params.checkOtherKind === false
      ? undefined
      : await findOneOffScheduleOverlappingWeeklySlot(params));

  if (conflictId) {
    throw refusal('CONFLICT', 'Ese tramo horario ya está reservado', 'schedule_conflict');
  }
}

export function assertCanManageSchedule(ctx: ScheduleWriteContext, schedule: DbSchedule): void {
  const admin = isOrgAdmin(ctx);
  const isOwner = schedule.teacherId === ctx.user.sub;
  if (!admin && !isOwner) {
    throw refusal('FORBIDDEN', 'You can only manage your own schedules', 'schedule_not_owned');
  }
}

export function mapToWeeklyScheduleBase(schedule: DbSchedule) {
  if (schedule.dayOfWeek === null || schedule.startTime === null || schedule.endTime === null) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Invalid weekly schedule row' });
  }

  return {
    id: schedule.id,
    classroomId: schedule.classroomId,
    dayOfWeek: schedule.dayOfWeek,
    startTime: normalizeTimeHHMM(schedule.startTime),
    endTime: normalizeTimeHHMM(schedule.endTime),
    groupId: schedule.groupId,
    teacherId: schedule.teacherId,
    recurrence: schedule.recurrence ?? 'weekly',
    createdAt: schedule.createdAt?.toISOString?.() ?? new Date().toISOString(),
    updatedAt: schedule.updatedAt?.toISOString?.() ?? undefined,
  };
}

export function mapToOneOffScheduleBase(schedule: DbSchedule) {
  return {
    id: schedule.id,
    classroomId: schedule.classroomId,
    startAt: schedule.startAt?.toISOString?.() ?? null,
    endAt: schedule.endAt?.toISOString?.() ?? null,
    groupId: schedule.groupId,
    teacherId: schedule.teacherId,
    recurrence: 'one_off' as const,
    createdAt: schedule.createdAt?.toISOString?.() ?? new Date().toISOString(),
    updatedAt: schedule.updatedAt?.toISOString?.() ?? undefined,
  };
}

export async function loadScheduleOrThrow(id: string): Promise<DbSchedule> {
  const schedule = await getScheduleById(id);
  if (!schedule) {
    throw refusal('NOT_FOUND', 'Schedule not found', 'schedule_not_found');
  }
  return schedule;
}

export function getWeeklyScheduleBase(schedule: DbSchedule) {
  if (schedule.recurrence === 'one_off') {
    throw refusal('BAD_REQUEST', 'Schedule is not weekly', 'schedule_type_mismatch');
  }

  if (schedule.dayOfWeek === null || schedule.startTime === null || schedule.endTime === null) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid weekly schedule' });
  }

  return {
    dayOfWeek: schedule.dayOfWeek,
    startTime: normalizeTimeHHMM(schedule.startTime),
    endTime: normalizeTimeHHMM(schedule.endTime),
  };
}

export function getOneOffScheduleBase(schedule: DbSchedule) {
  if (schedule.recurrence !== 'one_off') {
    throw refusal('BAD_REQUEST', 'Schedule is not one-off', 'schedule_type_mismatch');
  }

  if (!schedule.startAt || !schedule.endAt) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid one-off schedule' });
  }

  return {
    startAt: schedule.startAt,
    endAt: schedule.endAt,
  };
}
