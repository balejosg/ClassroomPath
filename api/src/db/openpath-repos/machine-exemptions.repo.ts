import type { machineExemptions } from '../openpath.js';
import { openpathDb } from '../openpath.js';
import {
  deleteMachineExemption,
  getActiveMachineExemptionsByClassroom,
  getMachineExemptionById,
  upsertMachineExemption,
  type DbExecutor,
} from '../../openpath/domain-db.js';
import { notifyOpenPathClassroomChanged } from './publish.js';

// Owning module for machine_exemptions writes. Pairing (F5): every effective
// exemption change notifies the classroom the caller resolved. Persistence is
// delegated to @openpath/domain-db through the local adapter; the repository
// keeps the executor binding and notification side effect co-located.

export type MachineExemptionRow = typeof machineExemptions.$inferSelect;
export type NewMachineExemption = typeof machineExemptions.$inferInsert;

// openpathDb is built from the root workspace drizzle-orm install; the workspace
// adapter may resolve a separate copy of the same drizzle version through the
// submodule install. Their runtime values share the same entity symbols, so the
// structural executor cast bridges only the duplicate type identity.
const domainDbExecutor = openpathDb as unknown as DbExecutor;

function isConflictError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && error.code === 'CONFLICT'
  );
}

async function upsertOrUndefined(input: {
  id?: string | undefined;
  machineId: string;
  classroomId: string;
  scheduleId: string | null;
  source: 'schedule' | 'operational';
  reason: string | null;
  createdBy: string | null;
  groupId?: string | null | undefined;
  expiresAt: Date;
}) {
  try {
    return await upsertMachineExemption(domainDbExecutor, input);
  } catch (error) {
    if (isConflictError(error)) {
      return undefined;
    }
    throw error;
  }
}

export async function createScheduleExemptionAndNotify(
  values: NewMachineExemption & { scheduleId: string }
): Promise<MachineExemptionRow | undefined> {
  const row = await upsertOrUndefined({
    id: values.id ?? undefined,
    machineId: values.machineId,
    classroomId: values.classroomId,
    scheduleId: values.scheduleId,
    source: 'schedule',
    reason: values.reason ?? null,
    createdBy: values.createdBy ?? null,
    groupId: values.groupId ?? null,
    expiresAt: values.expiresAt,
  });

  if (!row) {
    return undefined;
  }

  await notifyOpenPathClassroomChanged(values.classroomId);
  return row;
}

export async function createOperationalExemptionAndNotify(
  values: NewMachineExemption
): Promise<MachineExemptionRow | undefined> {
  const row = await upsertOrUndefined({
    id: values.id ?? undefined,
    machineId: values.machineId,
    classroomId: values.classroomId,
    scheduleId: null,
    source: 'operational',
    reason: values.reason ?? null,
    createdBy: values.createdBy ?? null,
    groupId: values.groupId ?? null,
    expiresAt: values.expiresAt,
  });

  if (!row) {
    return undefined;
  }

  await notifyOpenPathClassroomChanged(values.classroomId);
  return row;
}

export async function getActiveExemptionsForClassroom(params: {
  classroomId: string;
  now: Date;
}): Promise<
  Array<{
    id: string;
    machineId: string;
    machineHostname: string;
    classroomId: string;
    scheduleId: string | null;
    groupId: string | null;
    source: string;
    reason: string | null;
    createdBy: string | null;
    createdAt: Date | null;
    expiresAt: Date;
  }>
> {
  return await getActiveMachineExemptionsByClassroom(
    domainDbExecutor,
    params.classroomId,
    params.now
  );
}

export async function getExemptionById(
  id: string
): Promise<Pick<MachineExemptionRow, 'id' | 'classroomId' | 'source' | 'createdBy'> | undefined> {
  const row = await getMachineExemptionById(domainDbExecutor, id);
  return row ?? undefined;
}

export async function deleteExemptionAndNotify(
  exemptionId: string,
  classroomId: string
): Promise<void> {
  await deleteMachineExemption(domainDbExecutor, exemptionId);
  await notifyOpenPathClassroomChanged(classroomId);
}
