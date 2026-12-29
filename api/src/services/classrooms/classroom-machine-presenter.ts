import {
  calculateClassroomMachineStatus,
  deriveMachineDecommissionState,
  type MachineDecommissionStatus,
} from '../../openpath/shared.js';

export type MachineStatus = ReturnType<typeof calculateClassroomMachineStatus>;

/** Decommission columns of an OpenPath machine row (all optional for older callers). */
export interface MachineDecommissionColumns {
  decommissionCommandId?: string | null;
  decommissionRequestedAt?: Date | null;
  decommissionStartedAt?: Date | null;
  decommissionAttempt?: number | null;
  decommissionFailedAt?: Date | null;
  decommissionLastError?: string | null;
}

/**
 * Presents the remote-uninstall progress in the shape of the shared
 * MachineDecommissionStatusSchema; the command id is never exposed.
 */
export function toMachineDecommissionStatus(
  machine: MachineDecommissionColumns
): MachineDecommissionStatus | null {
  const state = deriveMachineDecommissionState({
    commandId: machine.decommissionCommandId ?? null,
    startedAt: machine.decommissionStartedAt ?? null,
    failedAt: machine.decommissionFailedAt ?? null,
  });
  if (state === null) return null;
  return {
    state,
    requestedAt: (machine.decommissionRequestedAt ?? new Date(0)).toISOString(),
    startedAt: machine.decommissionStartedAt?.toISOString() ?? null,
    attempt: machine.decommissionAttempt ?? null,
    failedAt: machine.decommissionFailedAt?.toISOString() ?? null,
    lastError: machine.decommissionLastError ?? null,
  };
}

export interface MachineHealthSnapshotLike {
  status: string;
  reasonCodes: string[];
  firewallActive: boolean | null;
  dnsResolving: boolean | null;
  reportedAt: Date;
}

export interface MachineHealthListItem {
  status: string;
  reasonCodes: string[];
  firewallActive: boolean | null;
  dnsResolving: boolean | null;
  reportedAt: string;
}

export type ClassroomMachineListItem = {
  id: string;
  hostname: string;
  classroomId: string;
  version: string | null;
  lastSeen: string | null;
  status: MachineStatus;
  decommission: MachineDecommissionStatus | null;
  health?: MachineHealthListItem | null;
};

export type OpenPathMachineRowForList = MachineDecommissionColumns & {
  id: string;
  hostname: string;
  classroomId: string | null;
  version: string | null;
  lastSeen: Date | null;
};

export function isMachineHealthEligible(
  machine: MachineDecommissionColumns & Pick<OpenPathMachineRowForList, 'lastSeen'>,
  now: Date
): boolean {
  return (
    calculateClassroomMachineStatus(machine.lastSeen ?? null, now) === 'online' &&
    toMachineDecommissionStatus(machine) === null
  );
}

export function presentMachineForClassroomList(
  machine: OpenPathMachineRowForList,
  now: Date,
  healthByHostname?: ReadonlyMap<string, MachineHealthSnapshotLike>
): ClassroomMachineListItem | null {
  const classroomId = machine.classroomId;
  if (!classroomId) return null;

  const status = calculateClassroomMachineStatus(machine.lastSeen ?? null, now);
  const decommission = toMachineDecommissionStatus(machine);
  let health: MachineHealthListItem | null | undefined;
  if (healthByHostname !== undefined) {
    if (status === 'online' && decommission === null) {
      const snapshot = healthByHostname.get(machine.hostname);
      health = snapshot
        ? {
            status: snapshot.status,
            reasonCodes: snapshot.reasonCodes,
            firewallActive: snapshot.firewallActive,
            dnsResolving: snapshot.dnsResolving,
            reportedAt: snapshot.reportedAt.toISOString(),
          }
        : null;
    } else {
      health = null;
    }
  }

  return {
    id: machine.id,
    hostname: machine.hostname,
    classroomId,
    version: machine.version,
    lastSeen: machine.lastSeen?.toISOString?.() ?? null,
    status,
    decommission,
    ...(health !== undefined ? { health } : {}),
  };
}

export function groupMachinesByClassroomIdForList(
  machineRows: OpenPathMachineRowForList[],
  now: Date,
  options?: { healthByHostname?: ReadonlyMap<string, MachineHealthSnapshotLike> }
): Map<string, ClassroomMachineListItem[]> {
  const machinesByClassroomId = new Map<string, ClassroomMachineListItem[]>();

  for (const m of machineRows) {
    const item = presentMachineForClassroomList(m, now, options?.healthByHostname);
    if (!item) continue;

    const list = machinesByClassroomId.get(item.classroomId) ?? [];
    list.push(item);
    machinesByClassroomId.set(item.classroomId, list);
  }

  return machinesByClassroomId;
}
