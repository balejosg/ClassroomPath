import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { generateId } from '../lib/id.js';
import { getOrCreateOrganizationMutationOperation } from '../lib/organization-mutation-workflow/operations.js';
import { runLocalFirstMutationWorkflow } from '../lib/cross-system-workflow-engine.js';
import { getMutationResult, restartMutationOperation } from '../lib/cross-system-mutations.js';
import { synchronizeOpenPathRole } from '../lib/openpath-roles.js';
import { throwConflictOnUniqueViolation } from '../lib/pg-errors.js';
import { SINGLE_ORG_MEMBERSHIP_MESSAGE, membershipExists } from '../lib/tenant-memberships.js';
import { assertCanStartOnboarding } from './onboarding-status.service.js';

export async function createOrganization(
  name: string,
  userId: string
): Promise<{ organizationId: string; membershipId: string }> {
  const storedOperation = await getOrCreateOrganizationMutationOperation({
    kind: 'onboardingCreateOrganization',
    userId,
    name,
  });

  const storedResult = getMutationResult<{ organizationId: string; membershipId: string }>(
    storedOperation
  );
  const storedMembershipId = storedResult?.membershipId;
  const storedOrganizationId = storedResult?.organizationId;
  const storedMembershipStillExists =
    typeof storedMembershipId === 'string' &&
    storedMembershipId.length > 0 &&
    typeof storedOrganizationId === 'string' &&
    storedOrganizationId.length > 0 &&
    (await membershipExists({
      membershipId: storedMembershipId,
      userId,
      organizationId: storedOrganizationId,
    }));

  // The key only names the user, so a saved result is valid only while the
  // membership it created still exists. Otherwise start over with the new name
  // and detach the operation from the previous organization.
  const operation = storedMembershipStillExists
    ? storedOperation
    : await restartMutationOperation(storedOperation, {
        metadata: { name },
        userId,
        organizationId: null,
      });
  let localResult = storedMembershipStillExists ? storedResult : null;

  if (operation.status === 'completed' && localResult) {
    return localResult;
  }

  try {
    const workflow = await runLocalFirstMutationWorkflow({
      operation,
      initialResult: localResult,
      initialState: { organizationId: localResult?.organizationId ?? null },
      metadata: {
        ...(operation.metadata as Record<string, unknown>),
        name,
      },
      commitLocal: async () => {
        await assertCanStartOnboarding(userId);

        const organizationId = generateId('org');
        const membershipId = generateId('mem');

        await db.transaction(async (tx) => {
          await tx.insert(schema.cpOrganizations).values({
            id: organizationId,
            name,
            createdBy: userId,
          });

          await tx.insert(schema.cpMemberships).values({
            id: membershipId,
            userId,
            organizationId,
            role: 'admin',
            invitedBy: null,
          });

          await tx.delete(schema.cpUserStatus).where(eq(schema.cpUserStatus.userId, userId));
        });

        return {
          organizationId,
          result: { organizationId, membershipId },
          state: { organizationId },
        };
      },
      syncUpstream: async ({ result, state }) => {
        if (!result) {
          return;
        }

        await synchronizeOpenPathRole({
          userId,
          actedBy: userId,
          groupIds: [],
        });

        return {
          organizationId: state.organizationId,
          result,
        };
      },
      complete: async ({ result }) => (result ? { result } : undefined),
    });

    localResult = workflow.result;
  } catch (error) {
    throwConflictOnUniqueViolation(error, SINGLE_ORG_MEMBERSHIP_MESSAGE);
    throw error;
  }

  if (!localResult) {
    throw new Error('Onboarding workflow completed without a result');
  }

  return localResult;
}
