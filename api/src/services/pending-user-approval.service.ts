import { and, eq } from 'drizzle-orm';

import { db, schema } from '../db/index.js';
import { synchronizeOpenPathRole } from '../lib/openpath-roles.js';
import { throwConflictOnUniqueViolation } from '../lib/pg-errors.js';
import { SINGLE_ORG_MEMBERSHIP_MESSAGE } from '../lib/tenant-memberships.js';
import { getOrCreateOrganizationMutationOperation } from '../lib/organization-mutation-workflow/operations.js';
import { runLocalFirstMutationWorkflow } from '../lib/cross-system-workflow-engine.js';
import { getMutationResult, restartMutationOperation } from '../lib/cross-system-mutations.js';
import { recordPendingUserApprovedAuditEvent } from './audit.service.js';
import { commitPendingUserMembership } from './pending-user-membership-commit.service.js';

async function membershipExists(params: {
  membershipId: string;
  userId: string;
  organizationId: string;
}): Promise<boolean> {
  const [membership] = await db
    .select({ id: schema.cpMemberships.id })
    .from(schema.cpMemberships)
    .where(
      and(
        eq(schema.cpMemberships.id, params.membershipId),
        eq(schema.cpMemberships.userId, params.userId),
        eq(schema.cpMemberships.organizationId, params.organizationId)
      )
    )
    .limit(1);

  return Boolean(membership);
}

export async function approveUser(
  userId: string,
  organizationId: string,
  role: 'admin' | 'teacher',
  approvedBy: string
): Promise<{ membershipId: string }> {
  const storedOperation = await getOrCreateOrganizationMutationOperation({
    kind: 'pendingUserApproval',
    organizationId,
    userId,
    role,
    approvedBy,
  });

  const storedResult = getMutationResult<{ membershipId: string }>(storedOperation);
  const storedMembershipId = storedResult?.membershipId;
  const storedMembershipStillExists =
    typeof storedMembershipId === 'string' &&
    storedMembershipId.length > 0 &&
    (await membershipExists({ membershipId: storedMembershipId, userId, organizationId }));

  // The key only names org and user, so a saved result is valid only while the
  // membership it created still exists. Without it, a later request must start
  // a fresh approval even if the old operation was failed or in_progress.
  const operation = storedMembershipStillExists
    ? storedOperation
    : await restartMutationOperation(storedOperation, { role, approvedBy });
  let localResult = storedMembershipStillExists ? storedResult : null;

  if (operation.status === 'completed' && localResult) {
    return localResult;
  }

  try {
    const workflow = await runLocalFirstMutationWorkflow({
      operation,
      initialResult: localResult,
      initialState: {},
      metadata: {
        ...(operation.metadata as Record<string, unknown>),
        role,
        approvedBy,
      },
      commitLocal: async () => {
        const result = await commitPendingUserMembership({
          userId,
          organizationId,
          role,
          approvedBy,
        });

        return { result };
      },
      syncUpstream: async ({ result }) => {
        if (!result) {
          return;
        }

        await synchronizeOpenPathRole({
          userId,
          actedBy: approvedBy,
          groupIds: [],
        });

        return { result };
      },
      complete: async ({ result }) => {
        if (!result) {
          return;
        }

        await recordPendingUserApprovedAuditEvent({
          organizationId,
          actorUserId: approvedBy,
          userId,
          membershipId: result.membershipId,
          role,
        });

        return { result };
      },
    });

    localResult = workflow.result;
  } catch (error) {
    throwConflictOnUniqueViolation(error, SINGLE_ORG_MEMBERSHIP_MESSAGE);
    throw error;
  }

  if (!localResult) {
    throw new Error('Pending user approval completed without a membership result');
  }

  return localResult;
}
