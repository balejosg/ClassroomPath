import { TRPCError } from '@trpc/server';
import { and, eq } from 'drizzle-orm';

import { db } from '../db/index.js';
import * as schema from '../db/schema.js';
import { reconcileSubscriptionsForUserRoleChange } from '../db/openpath-repos/push-subscriptions.repo.js';
import { getOrCreateOrganizationMutationOperation } from '../lib/organization-mutation-workflow/operations.js';
import { runLocalFirstMutationWorkflow } from '../lib/cross-system-workflow-engine.js';
import {
  getMutationResult,
  setMutationOperationProgress,
  type MutationOperationRecord,
} from '../lib/cross-system-mutations.js';
import { getAccessibleTenantGroupIds } from '../lib/tenant-access.js';
import { synchronizeOpenPathRole } from '../lib/openpath-roles.js';
import { recordUserRoleAssignedAuditEvent } from './audit.service.js';

type AssignmentParams = {
  organizationId: string;
  userId: string;
  actedBy: string;
  role: 'admin' | 'teacher';
  groupIds: string[];
};

export type AssignedRoleResult = {
  role: 'admin' | 'teacher';
  groupIds: string[];
  createdBy: string;
};

async function restartOperation(
  operation: MutationOperationRecord
): Promise<MutationOperationRecord> {
  await setMutationOperationProgress(operation.id, {
    step: 'pending',
    status: 'in_progress',
    result: {},
    lastError: null,
  });

  return { ...operation, status: 'in_progress', currentStep: 'pending', result: {} };
}

export async function assignOrganizationUserRoleWorkflow(
  params: AssignmentParams
): Promise<AssignedRoleResult> {
  const storedOperation = await getOrCreateOrganizationMutationOperation({
    kind: 'userAssignRole',
    organizationId: params.organizationId,
    userId: params.userId,
    actedBy: params.actedBy,
    role: params.role,
    groupIds: [...params.groupIds],
  });

  // The idempotency key only names the target role, so a completed operation says
  // nothing about the current one: the role may have been changed since. Only an
  // unfinished operation is resumed; a completed one runs again from the start.
  const operation =
    storedOperation.status === 'completed'
      ? await restartOperation(storedOperation)
      : storedOperation;
  const storedResult = getMutationResult<AssignedRoleResult>(operation);

  const workflow = await runLocalFirstMutationWorkflow({
    operation,
    initialResult: storedResult,
    initialState: {},
    metadata: operation.metadata as Record<string, unknown>,
    localCommitProof: 'current-step',
    commitLocal: async () => {
      const localResult: AssignedRoleResult = {
        role: params.role,
        groupIds: [...params.groupIds],
        createdBy: params.actedBy,
      };

      await db.transaction(async (tx) => {
        await tx
          .update(schema.cpMemberships)
          .set({ role: params.role })
          .where(
            and(
              eq(schema.cpMemberships.organizationId, params.organizationId),
              eq(schema.cpMemberships.userId, params.userId)
            )
          );
      });

      return { result: localResult };
    },
    syncUpstream: async ({ result }) => {
      if (!result) {
        return;
      }

      const synchronizedRole = await synchronizeOpenPathRole({
        userId: params.userId,
        actedBy: params.actedBy,
        groupIds: result.groupIds,
      });

      if (!synchronizedRole) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to synchronize upstream role state',
        });
      }

      return {
        result: {
          role: synchronizedRole.role,
          groupIds: synchronizedRole.groupIds,
          createdBy: params.actedBy,
        },
      };
    },
    complete: async ({ result }) => {
      if (!result) {
        return;
      }

      if (params.role === 'admin') {
        await reconcileSubscriptionsForUserRoleChange({
          userId: params.userId,
          role: 'admin',
        });
      } else {
        const accessibleGroupIds = await getAccessibleTenantGroupIds({
          organizationId: params.organizationId,
          userId: params.userId,
          userRole: 'teacher',
        });
        await reconcileSubscriptionsForUserRoleChange({
          userId: params.userId,
          role: 'teacher',
          groupIds: accessibleGroupIds,
        });
      }

      await recordUserRoleAssignedAuditEvent({
        organizationId: params.organizationId,
        actorUserId: params.actedBy,
        userId: params.userId,
        role: params.role,
        groupIds: [...result.groupIds],
      });

      return { result };
    },
  });

  return (
    workflow.result ?? {
      role: params.role,
      groupIds: [...params.groupIds],
      createdBy: params.actedBy,
    }
  );
}
