import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq, inArray } from 'drizzle-orm';

import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import {
  getCurrentOneOffScheduleGroupId,
  getCurrentScheduleGroupByClassroomId,
  getCurrentScheduleGroupId,
  getCurrentSchedulesByClassroomIds,
  getCurrentWeeklyScheduleGroupId,
} from '../src/services/schedules/current-group-read.service.js';
import { getScheduleClock } from '../src/services/schedules/schedule-time.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const GROUP_A = `group_cur_a_${RUN_ID}`;
const GROUP_B = `group_cur_b_${RUN_ID}`;
const TEACHER_A = `teacher_cur_a_${RUN_ID}`;
const TEACHER_B = `teacher_cur_b_${RUN_ID}`;
const WEEKLY_ROOM = `room_cur_weekly_${RUN_ID}`;
const ONEOFF_ROOM = `room_cur_oneoff_${RUN_ID}`;
const WEEKLY_ID_A = '00000000-0000-4000-8000-0000000000a1';
const WEEKLY_ID_B = '00000000-0000-4000-8000-0000000000a2';
const ONEOFF_ID_A = '00000000-0000-4000-8000-0000000000b1';
const ONEOFF_ID_B = '00000000-0000-4000-8000-0000000000b2';

function pickWeekday(): Date {
  let date = new Date('2026-12-04T12:00:00.000Z');
  while ([0, 6].includes(getScheduleClock(date).dayOfWeek)) {
    date = new Date(date.getTime() + 24 * 60 * 60 * 1000);
  }
  return date;
}

const NOW = pickWeekday();
const DAY_OF_WEEK = getScheduleClock(NOW).dayOfWeek;

async function cleanup(): Promise<void> {
  await openpathDb
    .delete(openpathSchema.schedules)
    .where(inArray(openpathSchema.schedules.classroomId, [WEEKLY_ROOM, ONEOFF_ROOM]));
  await openpathDb
    .delete(openpathSchema.classrooms)
    .where(inArray(openpathSchema.classrooms.id, [WEEKLY_ROOM, ONEOFF_ROOM]));
  await openpathDb
    .delete(openpathSchema.users)
    .where(inArray(openpathSchema.users.id, [TEACHER_A, TEACHER_B]));
  await openpathDb
    .delete(openpathSchema.whitelistGroups)
    .where(inArray(openpathSchema.whitelistGroups.id, [GROUP_A, GROUP_B]));
}

void describe('current-group-read.service', () => {
  before(async () => {
    await cleanup();
    await openpathDb.insert(openpathSchema.users).values([
      {
        id: TEACHER_A,
        email: `${TEACHER_A}@example.test`,
        name: 'Teacher A',
        passwordHash: 'placeholder',
      },
      {
        id: TEACHER_B,
        email: `${TEACHER_B}@example.test`,
        name: 'Teacher B',
        passwordHash: 'placeholder',
      },
    ]);
    await openpathDb.insert(openpathSchema.whitelistGroups).values([
      { id: GROUP_A, name: GROUP_A, displayName: 'Group A', enabled: 1 },
      { id: GROUP_B, name: GROUP_B, displayName: 'Group B', enabled: 1 },
    ]);
    await openpathDb.insert(openpathSchema.classrooms).values([
      {
        id: WEEKLY_ROOM,
        name: `cp-${RUN_ID}-weekly`,
        displayName: 'Weekly Room',
      },
      {
        id: ONEOFF_ROOM,
        name: `cp-${RUN_ID}-oneoff`,
        displayName: 'One-off Room',
      },
    ]);
  });

  after(cleanup);

  void test('exports the active schedule group lookup helpers', () => {
    assert.equal(typeof getCurrentWeeklyScheduleGroupId, 'function');
    assert.equal(typeof getCurrentOneOffScheduleGroupId, 'function');
    assert.equal(typeof getCurrentScheduleGroupId, 'function');
    assert.equal(typeof getCurrentScheduleGroupByClassroomId, 'function');
    assert.equal(typeof getCurrentSchedulesByClassroomIds, 'function');
  });

  void test('overlapping weekly schedules always resolve to the lowest id', async () => {
    await openpathDb
      .delete(openpathSchema.schedules)
      .where(eq(openpathSchema.schedules.classroomId, WEEKLY_ROOM));
    await openpathDb.insert(openpathSchema.schedules).values([
      {
        id: WEEKLY_ID_B,
        classroomId: WEEKLY_ROOM,
        teacherId: TEACHER_B,
        groupId: GROUP_B,
        dayOfWeek: DAY_OF_WEEK,
        startTime: '00:00:00',
        endTime: '23:59:59',
        recurrence: 'weekly',
      },
      {
        id: WEEKLY_ID_A,
        classroomId: WEEKLY_ROOM,
        teacherId: TEACHER_A,
        groupId: GROUP_A,
        dayOfWeek: DAY_OF_WEEK,
        startTime: '00:00:00',
        endTime: '23:59:59',
        recurrence: 'weekly',
      },
    ]);

    const first = await getCurrentSchedulesByClassroomIds({
      classroomIds: [WEEKLY_ROOM],
      date: NOW,
    });
    const second = await getCurrentSchedulesByClassroomIds({
      classroomIds: [WEEKLY_ROOM],
      date: NOW,
    });
    assert.strictEqual(first.get(WEEKLY_ROOM)?.id, WEEKLY_ID_A);
    assert.strictEqual(second.get(WEEKLY_ROOM)?.id, WEEKLY_ID_A);
    assert.strictEqual(first.get(WEEKLY_ROOM)?.groupId, GROUP_A);
    const groups = await getCurrentScheduleGroupByClassroomId({
      classroomIds: [WEEKLY_ROOM],
      date: NOW,
    });
    assert.strictEqual(groups.get(WEEKLY_ROOM), GROUP_A);
  });

  void test('overlapping one-off schedules always resolve by startAt then lowest id', async () => {
    await openpathDb
      .delete(openpathSchema.schedules)
      .where(eq(openpathSchema.schedules.classroomId, ONEOFF_ROOM));
    await openpathDb.insert(openpathSchema.schedules).values([
      {
        id: ONEOFF_ID_B,
        classroomId: ONEOFF_ROOM,
        teacherId: TEACHER_B,
        groupId: GROUP_B,
        startAt: new Date(NOW.getTime() - 60_000),
        endAt: new Date(NOW.getTime() + 60 * 60_000),
        recurrence: 'one_off',
      },
      {
        id: ONEOFF_ID_A,
        classroomId: ONEOFF_ROOM,
        teacherId: TEACHER_A,
        groupId: GROUP_A,
        startAt: new Date(NOW.getTime() - 60_000),
        endAt: new Date(NOW.getTime() + 60 * 60_000),
        recurrence: 'one_off',
      },
    ]);

    const first = await getCurrentSchedulesByClassroomIds({
      classroomIds: [ONEOFF_ROOM],
      date: NOW,
    });
    assert.strictEqual(first.get(ONEOFF_ROOM)?.id, ONEOFF_ID_A);
    assert.strictEqual(first.get(ONEOFF_ROOM)?.groupId, GROUP_A);
  });
});
