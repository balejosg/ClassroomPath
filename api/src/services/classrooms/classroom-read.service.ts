import {
  getCaptivePortalDomainsByIds,
  getClassroomById,
  getClassroomsByIds,
  getMachinesByClassroomIds,
  type ClassroomRow,
} from '../../db/openpath-repos/classrooms.repo.js';
import { getGroupDisplayNamesByIds } from '../../db/openpath-repos/groups.repo.js';
import {
  listMachineHealthSnapshots,
  type MachineHealthSnapshot,
} from '../../db/openpath-repos/health-reports.repo.js';
import { getUserNamesByIds } from '../../db/openpath-repos/users.repo.js';
import { isOrgAdmin } from '../../lib/tenant-access.js';
import { resolveScheduleEnd } from '../../openpath/domain.js';
import { getAccessibleClassroomIds } from '../org-classroom-membership.service.js';
import {
  getCurrentScheduleGroupId,
  getCurrentSchedulesByClassroomIds,
} from '../schedules/current-group.service.js';
import { getScheduleTimeZone } from '../schedules/schedule-time.js';
import {
  groupMachinesByClassroomIdForList,
  isMachineHealthEligible,
  presentClassroomBase,
  presentClassroomListItem,
} from './classroom-presenter.js';

type OpenPathClassroomRow = ClassroomRow;
type OpenPathClassroomRowWithCaptivePortalDomains = OpenPathClassroomRow & {
  captivePortalDomains?: string[] | null;
};

export async function loadClassroomGroupDisplayNames(params: {
  classrooms: OpenPathClassroomRow[];
  scheduleGroupIdByClassroomId?: ReadonlyMap<string, string>;
  scheduleGroupId?: string | null;
}): Promise<Map<string, string>> {
  const groupIds = params.classrooms.flatMap((classroom) =>
    [classroom.defaultGroupId, classroom.activeGroupId].filter((value): value is string => !!value)
  );

  if (params.scheduleGroupIdByClassroomId) {
    groupIds.push(...params.scheduleGroupIdByClassroomId.values());
  }

  if (params.scheduleGroupId) {
    groupIds.push(params.scheduleGroupId);
  }

  return getGroupDisplayNamesByIds(groupIds);
}

export async function listTenantClassrooms(params: {
  organizationId: string;
  userRole: string | undefined;
  userId: string;
  now?: Date | undefined;
}) {
  const classroomIds = await getAccessibleClassroomIds(params);
  if (classroomIds.length === 0) {
    return [];
  }

  const rows = await getClassroomsByIds(classroomIds);
  const rowsWithCaptivePortalDomains = await attachCaptivePortalDomains(rows);

  const now = params.now ?? new Date();
  const scheduleByClassroomId = await getCurrentSchedulesByClassroomIds({
    classroomIds,
    date: now,
  });
  const scheduleGroupByClassroomId = new Map<string, string>();
  for (const [classroomId, schedule] of scheduleByClassroomId) {
    scheduleGroupByClassroomId.set(classroomId, schedule.groupId);
  }

  const groupDisplayNamesById = await loadClassroomGroupDisplayNames({
    classrooms: rowsWithCaptivePortalDomains,
    scheduleGroupIdByClassroomId: scheduleGroupByClassroomId,
  });
  const machineRows = await getMachinesByClassroomIds(classroomIds);

  const admin = isOrgAdmin(params);
  let healthByHostname: Map<string, MachineHealthSnapshot> | undefined;
  let currentClassByClassroomId:
    | Map<string, { teacherName: string | null; endsAt: string }>
    | undefined;

  if (admin) {
    const classEnds = new Map<string, { teacherId: string; endsAt: Date }>();
    for (const classroom of rowsWithCaptivePortalDomains) {
      const schedule = scheduleByClassroomId.get(classroom.id);
      if (!schedule) continue;
      const endsAt = resolveScheduleEnd(schedule, now, getScheduleTimeZone());
      if (!endsAt) continue;
      classEnds.set(classroom.id, { teacherId: schedule.teacherId, endsAt });
    }

    const teacherIds = [...new Set([...classEnds.values()].map((entry) => entry.teacherId))];
    const hostnames = machineRows
      .filter((machine) => isMachineHealthEligible(machine, now))
      .map((machine) => machine.hostname);
    const [teacherNames, healthSnapshots] = await Promise.all([
      getUserNamesByIds(teacherIds),
      listMachineHealthSnapshots({ hostnames, now }),
    ]);
    healthByHostname = healthSnapshots;

    currentClassByClassroomId = new Map();
    for (const [classroomId, entry] of classEnds) {
      const teacherName = teacherNames.get(entry.teacherId)?.trim() ?? '';
      currentClassByClassroomId.set(classroomId, {
        teacherName: teacherName.length > 0 ? teacherName : null,
        endsAt: entry.endsAt.toISOString(),
      });
    }
  }

  const machinesByClassroomId = groupMachinesByClassroomIdForList(
    machineRows,
    now,
    admin && healthByHostname ? { healthByHostname } : undefined
  );

  return rowsWithCaptivePortalDomains.map((classroom) =>
    presentClassroomListItem({
      classroom,
      scheduleGroupId: scheduleGroupByClassroomId.get(classroom.id) ?? null,
      groupDisplayNamesById,
      machines: machinesByClassroomId.get(classroom.id) ?? [],
      ...(admin ? { currentClass: currentClassByClassroomId?.get(classroom.id) ?? null } : {}),
    })
  );
}

export async function getTenantClassroomById(params: { classroomId: string }) {
  const classroom = await getClassroomById(params.classroomId);
  if (!classroom) {
    return null;
  }

  return presentTenantClassroom({ classroom });
}

export async function presentTenantClassroom(params: { classroom: OpenPathClassroomRow }) {
  const [classroom] = await attachCaptivePortalDomains([params.classroom]);
  const scheduleGroupId = await getCurrentScheduleGroupId({ classroomId: params.classroom.id });
  const groupDisplayNamesById = await loadClassroomGroupDisplayNames({
    classrooms: [classroom],
    scheduleGroupId,
  });
  return presentClassroomBase({
    classroom,
    scheduleGroupId,
    groupDisplayNamesById,
  });
}

async function attachCaptivePortalDomains(
  rows: OpenPathClassroomRow[]
): Promise<OpenPathClassroomRowWithCaptivePortalDomains[]> {
  if (rows.length === 0) {
    return [];
  }

  const domainsByClassroomId = await getCaptivePortalDomainsByIds(rows.map((row) => row.id));

  return rows.map((row) => ({
    ...row,
    captivePortalDomains: domainsByClassroomId.get(row.id) ?? [],
  }));
}
