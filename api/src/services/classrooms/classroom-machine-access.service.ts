import { TRPCError } from '@trpc/server';

import {
  getMachinesByClassroomId,
  getMachinesByClassroomIds,
  type MachineRow,
} from '../../db/openpath-repos/classrooms.repo.js';
import { getAccessibleClassroomIds } from '../org-classroom-membership.service.js';
import type { MachineDecommissionStatus } from '../../openpath/shared.js';
import { toMachineDecommissionStatus } from './classroom-machine-presenter.js';

type OpenPathMachineRow = MachineRow;

export type ClassroomMachineSummary = {
  id: string;
  hostname: string;
  classroomId: string | null;
  version: string | null;
  lastSeen: string | null;
  hasDownloadToken: boolean;
  downloadTokenLastRotatedAt: string | null;
  decommission: MachineDecommissionStatus | null;
};

export function presentClassroomMachineSummary(
  machine: OpenPathMachineRow
): ClassroomMachineSummary {
  return {
    id: machine.id,
    hostname: machine.hostname,
    classroomId: machine.classroomId,
    version: machine.version,
    lastSeen: machine.lastSeen?.toISOString() ?? null,
    hasDownloadToken: machine.downloadTokenHash !== null,
    downloadTokenLastRotatedAt: machine.downloadTokenLastRotatedAt?.toISOString() ?? null,
    decommission: toMachineDecommissionStatus(machine),
  };
}

export async function listTenantClassroomMachines(params: {
  organizationId: string;
  userRole: string | undefined;
  userId: string;
  classroomId?: string;
}): Promise<ClassroomMachineSummary[]> {
  const classroomIds = await getAccessibleClassroomIds(params);
  if (classroomIds.length === 0) {
    return [];
  }

  if (params.classroomId) {
    if (!classroomIds.includes(params.classroomId)) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Classroom not found or access denied',
      });
    }

    const rows = await getMachinesByClassroomId(params.classroomId);
    return rows.map(presentClassroomMachineSummary);
  }

  const rows = await getMachinesByClassroomIds(classroomIds);
  return rows.map(presentClassroomMachineSummary);
}
