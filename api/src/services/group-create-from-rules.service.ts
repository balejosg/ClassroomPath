import { TRPCError } from '@trpc/server';
import { and, eq } from 'drizzle-orm';

import { db } from '../db/index.js';
import * as schema from '../db/schema.js';
import { getGroupById, type WhitelistGroupRow } from '../db/openpath-repos/groups.repo.js';
import { throwConflictOnUniqueViolation } from '../lib/pg-errors.js';
import { getOrCreateOrganizationMutationOperation } from '../lib/organization-mutation-workflow/operations.js';
import { buildOrganizationMutationOperation } from '../lib/organization-mutation-workflow/catalog.js';
import { getMutationResult, restartMutationOperation } from '../lib/cross-system-mutations.js';
import {
  normalizeOrganizationGroupFromRulesParams,
  type CreateOrganizationGroupFromRulesParams,
} from './group-create-from-rules-params.service.js';
import { runCreateOrganizationGroupFromRulesWorkflow } from './group-create-from-rules-workflow.service.js';
import type { GroupRuleSeed } from './group-seeded-upstream-create.service.js';

export async function createOrganizationGroupFromRules(
  params: CreateOrganizationGroupFromRulesParams
): Promise<{
  group: WhitelistGroupRow;
  publicName: string;
  visibility: string;
}> {
  const normalized = normalizeOrganizationGroupFromRulesParams(params);
  const mutation = {
    kind: 'groupCreate' as const,
    organizationId: normalized.organizationId,
    actorUserId: normalized.actorUserId,
    actorRole: normalized.actorRole,
    displayName: normalized.displayName,
    enabled: normalized.enabled,
    publicName: normalized.publicName,
    rules: normalized.rules,
    visibility: normalized.visibility,
  };
  const storedOperation = await getOrCreateOrganizationMutationOperation(mutation);
  const facts = buildOrganizationMutationOperation(mutation);

  let storedResult = getMutationResult<{
    groupId: string;
    publicName: string;
    visibility: string;
  }>(storedOperation);
  let operation = storedOperation;

  if (operation.status === 'completed') {
    const [link] = await db
      .select({ id: schema.cpOrganizationGroups.id })
      .from(schema.cpOrganizationGroups)
      .where(
        and(
          eq(schema.cpOrganizationGroups.organizationId, normalized.organizationId),
          eq(schema.cpOrganizationGroups.publicName, normalized.publicName)
        )
      )
      .limit(1);

    // A completed operation only blocks the name while the organization still
    // links that publicName; a deleted group frees the name for a fresh start.
    if (link) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'Ya existe un grupo con ese identificador (slug)',
      });
    }

    operation = await restartMutationOperation(storedOperation, {
      metadata: facts.metadata,
      userId: facts.userId,
    });
    storedResult = null;
  } else if (storedResult && !(await getGroupById(storedResult.groupId))) {
    // An unfinished operation whose upstream group vanished must start over.
    // Restarting also refreshes metadata and userId from the current request.
    operation = await restartMutationOperation(storedOperation, {
      metadata: facts.metadata,
      userId: facts.userId,
    });
    storedResult = null;
  }

  try {
    const group = await runCreateOrganizationGroupFromRulesWorkflow({
      actorRole: normalized.actorRole,
      actorUserId: normalized.actorUserId,
      displayName: normalized.displayName,
      enabled: normalized.enabled,
      name: normalized.name,
      operation,
      organizationId: normalized.organizationId,
      publicName: normalized.publicName,
      rules: normalized.rules,
      storedResult: storedResult ?? null,
      visibility: normalized.visibility,
    });
    if (!group) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to create group' });
    }
    return {
      group,
      publicName: normalized.publicName,
      visibility: normalized.visibility,
    };
  } catch (err) {
    throwConflictOnUniqueViolation(err, 'Ya existe un grupo con ese identificador (slug)');
    throw err;
  }
}

export type { GroupRuleSeed } from './group-seeded-upstream-create.service.js';
