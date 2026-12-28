import { and, eq } from 'drizzle-orm';

import { db } from '../db/index.js';
import * as schema from '../db/schema.js';
import { detachExclusiveTeacherFromClassrooms } from '../db/openpath-repos/classroom-exclusive-access.repo.js';
import { deleteAllSubscriptionsOwnedBy } from '../db/openpath-repos/push-subscriptions.repo.js';
import { getOrCreateOrganizationMutationOperation } from '../lib/organization-mutation-workflow/operations.js';
import { runLocalFirstMutationWorkflow } from '../lib/cross-system-workflow-engine.js';
import { synchronizeOpenPathRole } from '../lib/openpath-roles.js';
import { restartMutationOperation } from '../lib/cross-system-mutations.js';
import { recordUserDeletedAuditEvent } from './audit.service.js';
import {
  assertManagedOrganizationUser,
  assertOrganizationAdminSurvivability,
} from './organization-user-helpers.js';

export async function deleteOrganizationUser(params: {
  organizationId: string;
  userId: string;
  actedBy: string;
}) {
  await assertManagedOrganizationUser(params);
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
  // result belongs to an earlier membership. Always restart; the local delete
  // step is safe to repeat.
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
      const [membership] = await db
        .select({ role: schema.cpMemberships.role })
        .from(schema.cpMemberships)
        .where(
          and(
            eq(schema.cpMemberships.organizationId, params.organizationId),
            eq(schema.cpMemberships.userId, params.userId)
          )
        )
        .limit(1);

      await db
        .delete(schema.cpMemberships)
        .where(
          and(
            eq(schema.cpMemberships.organizationId, params.organizationId),
            eq(schema.cpMemberships.userId, params.userId)
          )
        );

      const membershipRole = membership?.role ?? null;

      return {
        result: { success: true as const, role: membershipRole },
      };
    },
    syncUpstream: async ({ result }) => {
      if (!result) {
        return;
      }

      await detachExclusiveTeacherFromClassrooms(params.userId);

      await synchronizeOpenPathRole({
        userId: params.userId,
        actedBy: params.actedBy,
      });

      return { result };
    },
    complete: async ({ result }) => {
      if (!result) {
        return;
      }

      await deleteAllSubscriptionsOwnedBy(params.userId);

      if (result.role) {
        await recordUserDeletedAuditEvent({
          organizationId: params.organizationId,
          actorUserId: params.actedBy,
          userId: params.userId,
          role: result.role,
        });
      }

      return { result };
    },
  });

  return { success: true };
}
