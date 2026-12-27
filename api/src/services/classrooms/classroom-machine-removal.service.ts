import { annotateRequestLog } from '../../openpath/request-log.js';
import {
  cancelMachineDecommission,
  deleteMachineFromClassroom,
  forgetClassroomMachines,
  getMachineClassroomLink,
  requestClassroomMachinesDecommission,
  requestMachineDecommission,
} from '../../db/openpath-repos/classrooms.repo.js';
import { runUpstreamOnlyMutationWorkflow } from '../../lib/cross-system-workflow-engine.js';
import { getOrCreateOrganizationMutationOperation } from '../../lib/organization-mutation-workflow/operations.js';
import { assertOrgClassroomAccess } from '../../lib/tenant-access.js';
import type { ClassroomWriteContext } from './classroom-write-shared.js';
import { refusal } from '../../lib/trpc-errors.js';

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

const machineNotFound = () => refusal('NOT_FOUND', 'Machine not found', 'machine_not_found');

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
    throw refusal(
      'CONFLICT',
      'Decommission already failed; forget the machine instead',
      'decommission_already_failed'
    );
  }
  annotateRequestLog({ 'openpath.machine.id': params.input.machineId });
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
    throw refusal(
      'CONFLICT',
      'Decommission is not pending and cannot be cancelled',
      'decommission_not_pending'
    );
  }
  annotateRequestLog({ 'openpath.machine.id': params.input.machineId });
}

/**
 * Bulk decommission, one ledger operation per organization+classroom. The
 * upstream step is re-applied on every call (machine-level idempotency) so a
 * later enrollment is picked up without duplicating pending commands.
 */
export async function requestClassroomMachinesDecommissionForTenant(params: {
  ctx: ClassroomWriteContext;
  classroomId: string;
}): Promise<{ requested: number; skipped: number }> {
  await assertOrgClassroomAccess(params.ctx.organizationId!, params.classroomId);

  const operation = await getOrCreateOrganizationMutationOperation({
    kind: 'classroomMachinesDecommission',
    organizationId: params.ctx.organizationId!,
    userId: params.ctx.user.sub,
    classroomId: params.classroomId,
  });

  const workflow = await runUpstreamOnlyMutationWorkflow<
    { requested: number; skipped: number },
    Record<string, never>,
    Record<string, unknown>
  >({
    operation,
    initialResult: null,
    initialState: {},
    metadata: operation.metadata,
    commitUpstream: async () => {
      const result = await requestClassroomMachinesDecommission(
        params.classroomId,
        params.ctx.user.sub
      );
      return { result };
    },
    complete: async ({ result }) => (result ? { result } : undefined),
  });

  return workflow.result ?? { requested: 0, skipped: 0 };
}

/** Bulk forget, one ledger operation per organization+classroom. */
export async function forgetClassroomMachinesForTenant(params: {
  ctx: ClassroomWriteContext;
  classroomId: string;
}): Promise<{ removed: number }> {
  await assertOrgClassroomAccess(params.ctx.organizationId!, params.classroomId);

  const operation = await getOrCreateOrganizationMutationOperation({
    kind: 'classroomMachinesForget',
    organizationId: params.ctx.organizationId!,
    userId: params.ctx.user.sub,
    classroomId: params.classroomId,
  });

  const workflow = await runUpstreamOnlyMutationWorkflow<
    { removed: number },
    Record<string, never>,
    Record<string, unknown>
  >({
    operation,
    initialResult: null,
    initialState: {},
    metadata: operation.metadata,
    commitUpstream: async () => {
      const result = await forgetClassroomMachines(params.classroomId);
      return { result };
    },
    complete: async ({ result }) => (result ? { result } : undefined),
  });

  return workflow.result ?? { removed: 0 };
}

/** Removes the machine row without uninstalling the agent (the pre-existing delete). */
export async function forgetMachineForTenant(params: {
  ctx: ClassroomWriteContext;
  input: MachineRemovalInput;
}): Promise<void> {
  await assertOrgClassroomAccess(params.ctx.organizationId!, params.input.classroomId);

  const machine = await getMachineClassroomLink(params.input.machineId);
  if (machine?.classroomId !== params.input.classroomId) throw machineNotFound();

  annotateRequestLog({ 'openpath.machine.id': machine.id });
  await deleteMachineFromClassroom(params.input.machineId, params.input.classroomId);
}
