import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { openpathDb, schedules } from '../../db/openpath.js';
import { getScheduleClock } from './schedule-time.js';

function weeklyRecurrenceWhereClause() {
  return or(eq(schedules.recurrence, 'weekly'), isNull(schedules.recurrence));
}

export async function getCurrentWeeklyScheduleGroupId(params: {
  classroomId: string;
  date?: Date | undefined;
}): Promise<string | null> {
  const date = params.date ?? new Date();
  const { dayOfWeek, timeHHMM } = getScheduleClock(date);

  if (dayOfWeek === 0 || dayOfWeek === 6) return null;

  const rows = await openpathDb
    .select({ groupId: schedules.groupId })
    .from(schedules)
    .where(
      and(
        eq(schedules.classroomId, params.classroomId),
        weeklyRecurrenceWhereClause(),
        eq(schedules.dayOfWeek, dayOfWeek),
        sql`${schedules.startTime} <= ${timeHHMM}::time`,
        sql`${schedules.endTime} > ${timeHHMM}::time`
      )
    )
    .limit(1);

  return rows[0]?.groupId ?? null;
}

export async function getCurrentOneOffScheduleGroupId(params: {
  classroomId: string;
  date?: Date | undefined;
}): Promise<string | null> {
  const date = params.date ?? new Date();

  const rows = await openpathDb
    .select({ groupId: schedules.groupId })
    .from(schedules)
    .where(
      and(
        eq(schedules.classroomId, params.classroomId),
        eq(schedules.recurrence, 'one_off'),
        sql`${schedules.startAt} <= ${date} AND ${schedules.endAt} > ${date}`
      )
    )
    .limit(1);

  return rows[0]?.groupId ?? null;
}

export async function getCurrentScheduleGroupId(params: {
  classroomId: string;
  date?: Date | undefined;
}): Promise<string | null> {
  const oneOff = await getCurrentOneOffScheduleGroupId(params);
  if (oneOff) return oneOff;
  return getCurrentWeeklyScheduleGroupId(params);
}

export async function getCurrentScheduleForClassroom(params: {
  classroomId: string;
  date?: Date | undefined;
}): Promise<typeof schedules.$inferSelect | undefined> {
  const date = params.date ?? new Date();
  const oneOffRows = await openpathDb
    .select()
    .from(schedules)
    .where(
      and(
        eq(schedules.classroomId, params.classroomId),
        eq(schedules.recurrence, 'one_off'),
        sql`${schedules.startAt} <= ${date} AND ${schedules.endAt} > ${date}`
      )
    )
    .orderBy(schedules.startAt)
    .limit(1);

  if (oneOffRows[0]) {
    return oneOffRows[0];
  }

  const { dayOfWeek, timeHHMM } = getScheduleClock(date);
  if (dayOfWeek === 0 || dayOfWeek === 6) return undefined;

  const weeklyRows = await openpathDb
    .select()
    .from(schedules)
    .where(
      and(
        eq(schedules.classroomId, params.classroomId),
        weeklyRecurrenceWhereClause(),
        eq(schedules.dayOfWeek, dayOfWeek),
        sql`${schedules.startTime} <= ${timeHHMM}::time`,
        sql`${schedules.endTime} > ${timeHHMM}::time`
      )
    )
    .limit(1);

  return weeklyRows[0];
}

export type CurrentScheduleRow = typeof schedules.$inferSelect;

export async function getCurrentSchedulesByClassroomIds(params: {
  classroomIds: string[];
  date?: Date | undefined;
}): Promise<Map<string, CurrentScheduleRow>> {
  const date = params.date ?? new Date();
  const classroomIds = params.classroomIds;
  const scheduleByClassroomId = new Map<string, CurrentScheduleRow>();

  if (classroomIds.length === 0) return scheduleByClassroomId;

  const activeOneOffRows = await openpathDb
    .select()
    .from(schedules)
    .where(
      and(
        inArray(schedules.classroomId, classroomIds),
        eq(schedules.recurrence, 'one_off'),
        sql`${schedules.startAt} <= ${date} AND ${schedules.endAt} > ${date}`
      )
    )
    .orderBy(schedules.classroomId, schedules.startAt, schedules.id);

  for (const row of activeOneOffRows) {
    if (!scheduleByClassroomId.has(row.classroomId)) {
      scheduleByClassroomId.set(row.classroomId, row);
    }
  }

  const unresolvedClassroomIds = classroomIds.filter((id) => !scheduleByClassroomId.has(id));
  const { dayOfWeek, timeHHMM } = getScheduleClock(date);
  if (unresolvedClassroomIds.length === 0 || dayOfWeek === 0 || dayOfWeek === 6) {
    return scheduleByClassroomId;
  }

  const activeWeeklyRows = await openpathDb
    .select()
    .from(schedules)
    .where(
      and(
        inArray(schedules.classroomId, unresolvedClassroomIds),
        weeklyRecurrenceWhereClause(),
        eq(schedules.dayOfWeek, dayOfWeek),
        sql`${schedules.startTime} <= ${timeHHMM}::time`,
        sql`${schedules.endTime} > ${timeHHMM}::time`
      )
    )
    .orderBy(schedules.classroomId, schedules.startTime, schedules.id);

  for (const row of activeWeeklyRows) {
    if (!scheduleByClassroomId.has(row.classroomId)) {
      scheduleByClassroomId.set(row.classroomId, row);
    }
  }

  return scheduleByClassroomId;
}

export async function getCurrentScheduleGroupByClassroomId(params: {
  classroomIds: string[];
  date?: Date | undefined;
}): Promise<Map<string, string>> {
  const schedulesByClassroomId = await getCurrentSchedulesByClassroomIds(params);
  const scheduleGroupByClassroomId = new Map<string, string>();

  for (const [classroomId, schedule] of schedulesByClassroomId) {
    scheduleGroupByClassroomId.set(classroomId, schedule.groupId);
  }

  return scheduleGroupByClassroomId;
}
