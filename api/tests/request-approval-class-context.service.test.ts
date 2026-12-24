import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { inArray } from 'drizzle-orm';

import { classrooms, machines, openpathDb, whitelistGroups } from '../src/db/openpath.js';
import {
  resolveClassroomClassContext,
  resolveRequestClassContext,
  resolveRequestClassContextsByHostname,
  resolveScheduleEndAt,
} from '../src/services/request-approval-class-context.service.js';
import { getScheduleClock } from '../src/services/schedules/schedule-time.js';

// 1:1 named coverage for request-approval-class-context.service.ts. The
// service maps request hostnames to the class (group + source + schedule end)
// that is in effect on the requesting machine's classroom.

const RUN_ID = Math.random().toString(36).slice(2, 10);
const classroomIds: string[] = [];
const machineIds: string[] = [];
const groupIds: string[] = [];

async function seedGroup(id: string): Promise<void> {
  await openpathDb
    .insert(whitelistGroups)
    .values({ id, name: id, displayName: id })
    .onConflictDoNothing();
  groupIds.push(id);
}

type ScheduleArg = NonNullable<Parameters<typeof resolveScheduleEndAt>[0]>;

function addMinutesToHHMM(timeHHMM: string, minutes: number): string {
  const [hours = 0, mins = 0] = timeHHMM.split(':').map(Number);
  const total = hours * 60 + mins + minutes;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

async function seedMachine(input: {
  suffix: string;
  activeGroupId: string | null;
  defaultGroupId?: string | null;
  hostname?: string;
}): Promise<{ classroomId: string; hostname: string }> {
  for (const groupId of [input.activeGroupId, input.defaultGroupId ?? null]) {
    if (groupId) await seedGroup(groupId);
  }
  const classroomId = `rcc_room_${RUN_ID}_${input.suffix}`;
  const hostname = input.hostname ?? `rcc-pc-${RUN_ID}-${input.suffix}`;
  await openpathDb.insert(classrooms).values({
    id: classroomId,
    name: `rcc-room-${RUN_ID}-${input.suffix}`,
    displayName: `Room ${input.suffix}`,
    activeGroupId: input.activeGroupId,
    defaultGroupId: input.defaultGroupId ?? null,
  });
  classroomIds.push(classroomId);
  const machineId = `rcc_mach_${RUN_ID}_${input.suffix}`;
  await openpathDb.insert(machines).values({ id: machineId, hostname, classroomId });
  machineIds.push(machineId);
  return { classroomId, hostname };
}

after(async () => {
  if (machineIds.length > 0) {
    await openpathDb.delete(machines).where(inArray(machines.id, machineIds));
  }
  if (classroomIds.length > 0) {
    await openpathDb.delete(classrooms).where(inArray(classrooms.id, classroomIds));
  }
  if (groupIds.length > 0) {
    await openpathDb.delete(whitelistGroups).where(inArray(whitelistGroups.id, groupIds));
  }
});

describe('request-approval-class-context.service (1:1 named)', () => {
  describe('resolveScheduleEndAt', () => {
    const now = new Date('2027-01-12T10:15:42.500Z');

    it('returns null without a schedule', () => {
      assert.equal(resolveScheduleEndAt(undefined, now), null);
    });

    it('returns the end instant of a one-off schedule, or null when it has none', () => {
      const endAt = new Date('2027-01-12T11:00:00.000Z');
      assert.equal(
        resolveScheduleEndAt({ recurrence: 'one_off', endAt } as ScheduleArg, now)?.toISOString(),
        endAt.toISOString()
      );
      assert.equal(
        resolveScheduleEndAt({ recurrence: 'one_off', endAt: null } as ScheduleArg, now),
        null
      );
    });

    it('computes the end of a weekly schedule from the schedule clock, dropping seconds', () => {
      const endTime = addMinutesToHHMM(getScheduleClock(now).timeHHMM, 30);
      const result = resolveScheduleEndAt({ recurrence: 'weekly', endTime } as ScheduleArg, now);
      assert.equal(result?.toISOString(), '2027-01-12T10:45:00.000Z');
    });

    it('returns null for a weekly schedule without end time or with one already past', () => {
      assert.equal(
        resolveScheduleEndAt({ recurrence: 'weekly', endTime: null } as ScheduleArg, now),
        null
      );
      const pastEnd = addMinutesToHHMM(getScheduleClock(now).timeHHMM, -30);
      assert.equal(
        resolveScheduleEndAt({ recurrence: 'weekly', endTime: pastEnd } as ScheduleArg, now),
        null
      );
    });
  });

  describe('resolveClassroomClassContext', () => {
    it('gives the same class by classroom as by the hostname of one of its machines', async () => {
      const { classroomId, hostname } = await seedMachine({
        suffix: 'byroom',
        activeGroupId: `rcc_group_${RUN_ID}_byroom`,
      });

      const byClassroom = await resolveClassroomClassContext(classroomId);
      assert.equal(byClassroom?.source, 'manual');
      assert.deepEqual(
        byClassroom,
        await resolveRequestClassContext({ machineHostname: hostname })
      );
    });

    it('returns null without a current group or without a classroom', async () => {
      const { classroomId } = await seedMachine({ suffix: 'byroom-empty', activeGroupId: null });
      assert.equal(await resolveClassroomClassContext(classroomId), null);
      assert.equal(await resolveClassroomClassContext(`rcc_missing_${RUN_ID}`), null);
    });
  });

  describe('resolveRequestClassContextsByHostname', () => {
    it('returns an empty map when no hostname matches a machine', async () => {
      const contexts = await resolveRequestClassContextsByHostname([
        null,
        undefined,
        `rcc-unknown-${RUN_ID}`,
      ]);
      assert.equal(contexts.size, 0);
    });

    it('maps a machine to its classroom with a manual source and no schedule end', async () => {
      const { classroomId, hostname } = await seedMachine({
        suffix: 'manual',
        activeGroupId: `rcc_group_${RUN_ID}`,
        hostname: `rcc-manual-${RUN_ID}`,
      });

      const contexts = await resolveRequestClassContextsByHostname([hostname.toUpperCase()]);
      assert.deepEqual(contexts.get(hostname), {
        classroomId,
        classroomDisplayName: 'Room manual',
        groupId: `rcc_group_${RUN_ID}`,
        source: 'manual',
        scheduleEndsAt: null,
      });
    });

    it('falls back to the default group and skips classrooms with no current group', async () => {
      const withDefault = await seedMachine({
        suffix: 'default',
        activeGroupId: null,
        defaultGroupId: `rcc_default_${RUN_ID}`,
      });
      const withoutGroup = await seedMachine({ suffix: 'nogroup', activeGroupId: null });

      const contexts = await resolveRequestClassContextsByHostname([
        withDefault.hostname,
        withoutGroup.hostname,
      ]);
      assert.equal(contexts.get(withDefault.hostname)?.source, 'default');
      assert.equal(contexts.get(withDefault.hostname)?.groupId, `rcc_default_${RUN_ID}`);
      assert.equal(contexts.has(withoutGroup.hostname), false);
    });
  });

  describe('resolveRequestClassContext', () => {
    it('returns null when the request has no machine hostname', async () => {
      assert.equal(await resolveRequestClassContext({ machineHostname: null }), null);
      assert.equal(await resolveRequestClassContext({ machineHostname: '   ' }), null);
    });

    it('resolves the context of the request machine, ignoring case and spaces', async () => {
      const { classroomId, hostname } = await seedMachine({
        suffix: 'single',
        activeGroupId: `rcc_single_${RUN_ID}`,
      });

      const context = await resolveRequestClassContext({
        machineHostname: `  ${hostname.toUpperCase()}  `,
      });
      assert.equal(context?.classroomId, classroomId);
      assert.equal(context?.groupId, `rcc_single_${RUN_ID}`);
      assert.equal(context?.source, 'manual');
    });
  });
});
