import {
  getClassroomsByIds,
  getMachinesByHostnames,
} from '../db/openpath-repos/classrooms.repo.js';
import type { ClassroomRow } from '../db/openpath-repos/classrooms.repo.js';
import type { ApprovalClassContext, TemporaryGroupSource } from '../openpath/domain.js';
import { presentClassroomBase } from './classrooms/classroom-list-presenter.js';
import { calculateWeeklyScheduleExpiresAt } from './schedules/current-group-expiration.service.js';
import { getCurrentScheduleForClassroom } from './schedules/current-group.service.js';
import { getScheduleClock } from './schedules/schedule-time.js';

export interface RequestApprovalClassContext extends ApprovalClassContext {
  classroomDisplayName: string;
}

type ScheduleRow = NonNullable<Awaited<ReturnType<typeof getCurrentScheduleForClassroom>>>;

function toTemporaryGroupSource(
  source: ReturnType<typeof presentClassroomBase>['currentGroupSource']
): TemporaryGroupSource | null {
  return source === 'manual' || source === 'schedule' || source === 'default' ? source : null;
}

export function resolveScheduleEndAt(schedule: ScheduleRow | undefined, now: Date): Date | null {
  if (!schedule) return null;
  if (schedule.recurrence === 'one_off') {
    return schedule.endAt ?? null;
  }
  if (!schedule.endTime) return null;
  try {
    return calculateWeeklyScheduleExpiresAt({
      now,
      nowTimeHHMM: getScheduleClock(now).timeHHMM,
      endTime: schedule.endTime,
    });
  } catch {
    return null;
  }
}

function buildContext(
  classroom: ClassroomRow,
  schedule: ScheduleRow | undefined,
  now: Date
): RequestApprovalClassContext | null {
  const presented = presentClassroomBase({
    classroom,
    scheduleGroupId: schedule?.groupId ?? null,
  });
  if (!presented.currentGroupId) return null;
  const source = toTemporaryGroupSource(presented.currentGroupSource);
  if (!source) return null;
  return {
    classroomId: classroom.id,
    classroomDisplayName: presented.displayName ?? presented.name,
    groupId: presented.currentGroupId,
    source,
    scheduleEndsAt: source === 'schedule' ? resolveScheduleEndAt(schedule, now) : null,
  };
}

async function resolveClassContextsByClassroomId(
  classroomIds: readonly string[],
  now: Date
): Promise<Map<string, RequestApprovalClassContext>> {
  const contexts = new Map<string, RequestApprovalClassContext>();
  const classrooms = await getClassroomsByIds([...new Set(classroomIds)]);
  await Promise.all(
    classrooms.map(async (classroom) => {
      const schedule = await getCurrentScheduleForClassroom({
        classroomId: classroom.id,
        date: now,
      });
      const context = buildContext(classroom, schedule, now);
      if (context) contexts.set(classroom.id, context);
    })
  );
  return contexts;
}

export async function resolveClassroomClassContext(
  classroomId: string,
  now: Date = new Date()
): Promise<RequestApprovalClassContext | null> {
  const contexts = await resolveClassContextsByClassroomId([classroomId], now);
  return contexts.get(classroomId) ?? null;
}

export async function resolveRequestClassContextsByHostname(
  hostnames: readonly (string | null | undefined)[],
  now: Date = new Date()
): Promise<Map<string, RequestApprovalClassContext>> {
  const contexts = new Map<string, RequestApprovalClassContext>();
  const machines = await getMachinesByHostnames(
    hostnames.filter((hostname): hostname is string => typeof hostname === 'string')
  );
  if (machines.length === 0) {
    return contexts;
  }

  const contextsByClassroomId = await resolveClassContextsByClassroomId(
    machines
      .map((machine) => machine.classroomId)
      .filter((classroomId): classroomId is string => classroomId !== null),
    now
  );
  for (const machine of machines) {
    if (!machine.classroomId) continue;
    const context = contextsByClassroomId.get(machine.classroomId);
    if (context) {
      contexts.set(machine.hostname.trim().toLowerCase(), context);
    }
  }

  return contexts;
}

export async function resolveRequestClassContext(
  request: { machineHostname: string | null },
  now: Date = new Date()
): Promise<RequestApprovalClassContext | null> {
  const hostname = request.machineHostname?.trim();
  if (!hostname) return null;
  const contexts = await resolveRequestClassContextsByHostname([hostname], now);
  return contexts.get(hostname.toLowerCase()) ?? null;
}
