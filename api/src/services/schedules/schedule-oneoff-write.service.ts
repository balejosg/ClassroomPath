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
  assertNoOneOffConflict,
  assertQuarterHourInstant,
  getOneOffScheduleBase,
  loadScheduleOrThrow,
  parseIsoDate,
  type DbSchedule,
  type ScheduleWriteContext,
} from './schedule-write-shared.service.js';
import { refusal } from '../../lib/trpc-errors.js';

export interface OneOffScheduleUpdateInput {
  id: string;
  startAt?: string;
  endAt?: string;
  groupId?: string;
}

export interface OneOffScheduleCreateInput {
  classroomId: string;
  groupId: string;
  startAt: string;
  endAt: string;
}

export async function createOneOffScheduleForTenant(params: {
  ctx: ScheduleWriteContext;
  input: OneOffScheduleCreateInput;
}): Promise<DbSchedule> {
  await assertClassroomAccess(params.ctx, params.input.classroomId);
  await assertOrgGroupAccess(params.ctx.organizationId!, params.input.groupId);

  await assertCanUseGroup(params.ctx, params.input.groupId, {
    notAllowedMessage: 'You can only create schedules for your assigned groups',
  });

  const startAt = parseIsoDate(params.input.startAt, 'startAt');
  const endAt = parseIsoDate(params.input.endAt, 'endAt');

  assertQuarterHourInstant(startAt, 'startAt');
  assertQuarterHourInstant(endAt, 'endAt');
  if (!(startAt.getTime() < endAt.getTime())) {
    throw refusal('BAD_REQUEST', 'endAt must be after startAt', 'invalid_schedule_time');
  }

  await assertNoOneOffConflict({
    classroomId: params.input.classroomId,
    startAt,
    endAt,
  });

  const created = await createScheduleAndNotify({
    classroomId: params.input.classroomId,
    teacherId: params.ctx.user.sub,
    groupId: params.input.groupId,
    dayOfWeek: null,
    startTime: null,
    endTime: null,
    startAt,
    endAt,
    recurrence: 'one_off',
  });

  if (!created) {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Failed to create one-off schedule',
    });
  }

  return created;
}

export async function updateOneOffScheduleForTenant(params: {
  ctx: ScheduleWriteContext;
  input: OneOffScheduleUpdateInput;
}): Promise<DbSchedule> {
  const schedule = await loadScheduleOrThrow(params.input.id);
  const oneOffBase = getOneOffScheduleBase(schedule);

  await assertClassroomAccess(params.ctx, schedule.classroomId);
  assertCanManageSchedule(params.ctx, schedule);

  const nextGroupId = params.input.groupId ?? schedule.groupId;
  await assertOrgGroupAccess(params.ctx.organizationId!, nextGroupId);

  if (params.input.groupId !== undefined && params.input.groupId !== schedule.groupId) {
    await assertCanUseGroup(params.ctx, params.input.groupId, {
      notAllowedMessage: 'You can only create schedules for your assigned groups',
    });
  }

  const nextStartAt = params.input.startAt
    ? parseIsoDate(params.input.startAt, 'startAt')
    : oneOffBase.startAt;
  const nextEndAt = params.input.endAt
    ? parseIsoDate(params.input.endAt, 'endAt')
    : oneOffBase.endAt;

  assertQuarterHourInstant(nextStartAt, 'startAt');
  assertQuarterHourInstant(nextEndAt, 'endAt');
  if (!(nextStartAt.getTime() < nextEndAt.getTime())) {
    throw refusal('BAD_REQUEST', 'endAt must be after startAt', 'invalid_schedule_time');
  }

  await assertNoOneOffConflict({
    classroomId: schedule.classroomId,
    startAt: nextStartAt,
    endAt: nextEndAt,
    excludeId: params.input.id,
    checkOtherKind:
      nextStartAt.getTime() !== oneOffBase.startAt.getTime() ||
      nextEndAt.getTime() !== oneOffBase.endAt.getTime(),
  });

  const updateValues: Partial<NewSchedule> = {
    updatedAt: new Date(),
  };

  if (params.input.groupId !== undefined) {
    updateValues.groupId = params.input.groupId;
  }
  if (params.input.startAt !== undefined) {
    updateValues.startAt = nextStartAt;
  }
  if (params.input.endAt !== undefined) {
    updateValues.endAt = nextEndAt;
  }

  const updated = await updateScheduleAndNotify(params.input.id, updateValues);

  if (!updated) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to update schedule' });
  }

  return updated;
}
