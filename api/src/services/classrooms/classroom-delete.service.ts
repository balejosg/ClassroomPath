import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';

import { db } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import { countClassroomMachines } from '../../db/openpath-repos/classrooms.repo.js';
import { getOrCreateOrganizationMutationOperation } from '../../lib/organization-mutation-workflow/operations.js';
import { getMutationResult } from '../../lib/cross-system-mutations.js';
import { assertClassroomAccess, getOrgClassroomLinkOrThrow } from '../../lib/tenant-access.js';
import { runDeleteMutationWorkflow } from '../../lib/cross-system-workflow-engine.js';
import { deleteClassroomRecord } from './classroom-exemptions.service.js';
import { type ClassroomWriteContext } from './classroom-write-shared.js';

export async function deleteClassroomForTenant(params: {
  ctx: ClassroomWriteContext;
  classroomId: string;
}): Promise<void> {
  await assertClassroomAccess(params.ctx, params.classroomId);

  // Check before creating the ledger operation: a machine-bearing classroom must
  // not leave a half-written classroomDelete operation or a removed org link.
  // deleteClassroomRecord repeats the check atomically to close the race with a
  // machine enrolling after this point.
  const machineCount = await countClassroomMachines(params.classroomId);
  if (machineCount > 0) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: `Classroom has ${String(machineCount)} machines; remove them before deleting it`,
    });
  }

  const operation = await getOrCreateOrganizationMutationOperation({
    kind: 'classroomDelete',
    organizationId: params.ctx.organizationId!,
    userId: params.ctx.user.sub,
    classroomId: params.classroomId,
  });

  if (operation.status === 'completed') {
    return;
  }

  await runDeleteMutationWorkflow({
    operation,
    initialResult: getMutationResult<{ success: true; classroomId: string }>(operation),
    initialState: {},
    metadata: operation.metadata as Record<string, unknown>,
    commitLocalDelete: async () => {
      const orgClassroom = await getOrgClassroomLinkOrThrow(
        params.ctx.organizationId!,
        params.classroomId
      );

      await db
        .delete(schema.cpOrganizationClassrooms)
        .where(eq(schema.cpOrganizationClassrooms.id, orgClassroom.id));

      return {
        result: { success: true as const, classroomId: params.classroomId },
      };
    },
    completeDelete: async ({ result }) => {
      await deleteClassroomRecord(params.classroomId);

      return {
        result: result ?? { success: true as const, classroomId: params.classroomId },
      };
    },
  });
}
