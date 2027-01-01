import { getUserById } from '../db/openpath-repos/users.repo.js';
import { isPlatformAdminEmail } from './billing/billing-utils.js';
import {
  getMutationOperationByTypeAndKey,
  getMutationResult,
  restartMutationOperation,
} from '../lib/cross-system-mutations.js';
import { refusal } from '../lib/trpc-errors.js';
import { getOrCreateOrganizationMutationOperation } from '../lib/organization-mutation-workflow/operations.js';
import { runLocalFirstMutationWorkflow } from '../lib/cross-system-workflow-engine.js';
import { deleteUserAccount } from './privacy/account-deletion.service.js';

export { deleteUserAccount } from './privacy/account-deletion.service.js';
import {
  assertManagedOrganizationUser,
  assertOrganizationAdminSurvivability,
} from './organization-user-helpers.js';

const DELETE_OPERATION_TYPE = 'users.delete_organization_user';

function operationKey(organizationId: string, userId: string): string {
  return `${organizationId}:${userId}`;
}

export async function deleteOrganizationUser(params: {
  organizationId: string;
  userId: string;
  actedBy: string;
}) {
  const key = operationKey(params.organizationId, params.userId);
  const existingOperation = await getMutationOperationByTypeAndKey(DELETE_OPERATION_TYPE, key);
  const existingUser = await getUserById(params.userId);

  // The account transaction committed, but the process stopped before the
  // ledger operation could be closed. Finish the ledger without asking for a
  // membership that was already deleted with the account.
  if (existingOperation && !existingUser) {
    if (existingOperation.status === 'completed') {
      return { success: true };
    }
    const initialResult = getMutationResult(existingOperation) ?? {
      success: true,
      role: null,
    };
    await runLocalFirstMutationWorkflow({
      operation: existingOperation,
      initialResult,
      initialState: {},
      metadata: existingOperation.metadata as Record<string, unknown>,
      localCommitProof: 'result',
      commitLocal: async () => undefined,
      syncUpstream: async ({ result }) => (result ? { result } : undefined),
      complete: async ({ result }) => (result ? { result } : undefined),
    });
    return { success: true };
  }

  await assertManagedOrganizationUser(params);
  if (existingUser && isPlatformAdminEmail(existingUser.email)) {
    throw refusal(
      'FORBIDDEN',
      'Platform administrator accounts cannot be deleted',
      'platform_admin_not_deletable'
    );
  }
  await assertOrganizationAdminSurvivability({
    organizationId: params.organizationId,
    userId: params.userId,
    nextRole: null,
  });

  const storedOperation = await getOrCreateOrganizationMutationOperation({
    kind: 'userDelete',
    organizationId: params.organizationId,
    userId: params.userId,
    actedBy: params.actedBy,
  });

  // The caller already verified this person is a member right now, so any saved
  // result belongs to an earlier membership. Always restart; the local account
  // deletion is safe to repeat until its single transaction commits.
  const operation = await restartMutationOperation(storedOperation, {
    metadata: { actedBy: params.actedBy },
  });

  await runLocalFirstMutationWorkflow({
    operation,
    initialResult: null,
    initialState: {},
    metadata: operation.metadata as Record<string, unknown>,
    localCommitProof: 'current-step',
    commitLocal: async () => {
      const result = await deleteUserAccount({
        organizationId: params.organizationId,
        userId: params.userId,
        actedBy: params.actedBy,
      });
      return {
        result: { success: true as const, role: result.role },
      };
    },
    syncUpstream: async ({ result }) => (result ? { result } : undefined),
    complete: async ({ result }) => (result ? { result } : undefined),
  });

  return { success: true };
}
