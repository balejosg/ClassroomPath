import { TRPCError } from '@trpc/server';

import {
  cancelMachineDecommission,
  deleteMachineFromClassroom,
  getMachineClassroomLink,
  requestMachineDecommission,
} from '../../db/openpath-repos/classrooms.repo.js';
import { assertOrgClassroomAccess } from '../../lib/tenant-access.js';
import type { ClassroomWriteContext } from './classroom-write-shared.js';

// Admin-only machine removal (decommission vs forget). Semantics and error
// codes mirror OpenPath's classroom-machine-command.service.ts; the repository
// owns the writes and the machine-refresh publish. Callers are tenant-admin
// procedures: every use-case asserts the classroom belongs to the caller's
// organization first, so a foreign machine id is indistinguishable from a
// missing one (NOT_FOUND).

export interface MachineRemovalInput {
  machineId: string;
  classroomId: string;
}

const machineNotFound = () => new TRPCError({ code: 'NOT_FOUND', message: 'Machine not found' });

export async function requestMachineDecommissionForTenant(params: {
  ctx: ClassroomWriteContext;
  input: MachineRemovalInput;
}): Promise<{ commandId: string }> {
  await assertOrgClassroomAccess(params.ctx.organizationId!, params.input.classroomId);

  const result = await requestMachineDecommission(
    params.input.machineId,
    params.input.classroomId,
    params.ctx.user.sub
  );
  if (result === 'not_found') throw machineNotFound();
  if (result === 'already_failed') {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'Decommission already failed; forget the machine instead',
    });
  }
  return { commandId: result.commandId };
}

export async function cancelMachineDecommissionForTenant(params: {
  ctx: ClassroomWriteContext;
  input: MachineRemovalInput;
}): Promise<void> {
  await assertOrgClassroomAccess(params.ctx.organizationId!, params.input.classroomId);

  const result = await cancelMachineDecommission(params.input.machineId, params.input.classroomId);
  if (result === 'not_found') throw machineNotFound();
  if (result === 'not_pending') {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'Decommission is not pending and cannot be cancelled',
    });
  }
}

/** Removes the machine row without uninstalling the agent (the pre-existing delete). */
export async function forgetMachineForTenant(params: {
  ctx: ClassroomWriteContext;
  input: MachineRemovalInput;
}): Promise<void> {
  await assertOrgClassroomAccess(params.ctx.organizationId!, params.input.classroomId);

  const machine = await getMachineClassroomLink(params.input.machineId);
  if (machine?.classroomId !== params.input.classroomId) throw machineNotFound();

  await deleteMachineFromClassroom(params.input.machineId, params.input.classroomId);
}
