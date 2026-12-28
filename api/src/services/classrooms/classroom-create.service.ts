import { TRPCError } from '@trpc/server';
import { and, eq } from 'drizzle-orm';

import { db } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import { getClassroomById } from '../../db/openpath-repos/classrooms.repo.js';
import { getOrCreateOrganizationMutationOperation } from '../../lib/organization-mutation-workflow/operations.js';
import { buildOrganizationMutationOperation } from '../../lib/organization-mutation-workflow/catalog.js';
import { getMutationResult, restartMutationOperation } from '../../lib/cross-system-mutations.js';
import { throwConflictOnUniqueViolation } from '../../lib/pg-errors.js';
import { presentTenantClassroom } from './classroom-access.service.js';
import { normalizeCreateClassroomParams } from './classroom-create-params.service.js';
import { runCreateClassroomWorkflow } from './classroom-create-workflow.service.js';
import {
  assertUsableGroupIfProvided,
  type ClassroomWriteContext,
  type CreateClassroomInput,
} from './classroom-write-shared.js';

export async function createClassroomForTenant(params: {
  ctx: ClassroomWriteContext;
  input: CreateClassroomInput;
}) {
  const normalized = normalizeCreateClassroomParams(params);

  await assertUsableGroupIfProvided(params.ctx, params.input.defaultGroupId);

  const mutation = {
    kind: 'classroomCreate' as const,
    organizationId: normalized.organizationId,
    userId: normalized.userId,
    publicName: normalized.publicName,
    displayName: normalized.displayName,
    defaultGroupId: normalized.defaultGroupId,
    captivePortalDomains: normalized.captivePortalDomains,
  };
  const storedOperation = await getOrCreateOrganizationMutationOperation(mutation);
  const facts = buildOrganizationMutationOperation(mutation);

  let storedResult = getMutationResult<{ classroomId: string }>(storedOperation);
  let operation = storedOperation;

  if (operation.status === 'completed') {
    let linked = false;
    if (storedResult?.classroomId) {
      const [link] = await db
        .select({ id: schema.cpOrganizationClassrooms.id })
        .from(schema.cpOrganizationClassrooms)
        .where(
          and(
            eq(schema.cpOrganizationClassrooms.organizationId, normalized.organizationId),
            eq(schema.cpOrganizationClassrooms.classroomId, storedResult.classroomId)
          )
        )
        .limit(1);
      linked = Boolean(link);
    }

    // A completed operation only blocks the name while the organization still
    // links the stored classroomId; a deleted classroom frees the name.
    if (linked) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'Classroom with this name already exists in your organization',
      });
    }

    operation = await restartMutationOperation(storedOperation, {
      metadata: facts.metadata,
      userId: facts.userId,
    });
    storedResult = null;
  } else if (storedResult && !(await getClassroomById(storedResult.classroomId))) {
    // An unfinished operation whose upstream classroom vanished must start over.
    // Restarting also refreshes metadata and userId from the current request.
    operation = await restartMutationOperation(storedOperation, {
      metadata: facts.metadata,
      userId: facts.userId,
    });
    storedResult = null;
  }

  try {
    const classroom = await runCreateClassroomWorkflow({
      defaultGroupId: normalized.defaultGroupId,
      captivePortalDomains: normalized.captivePortalDomains,
      displayName: normalized.displayName,
      operation,
      organizationId: normalized.organizationId,
      scopedName: normalized.scopedName,
      storedResult: storedResult ?? null,
    });
    if (!classroom) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to create classroom' });
    }
    return presentTenantClassroom({ classroom });
  } catch (err) {
    if (!storedResult) {
      throwConflictOnUniqueViolation(
        err,
        'Classroom with this name already exists in your organization'
      );
    }
    throw err;
  }
}
