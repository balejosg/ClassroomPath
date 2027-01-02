import { db } from '../db/index.js';
import { getGroupById, type WhitelistGroupRow } from '../db/openpath-repos/groups.repo.js';
import { deleteOrphanGroupWithoutLink } from '../db/openpath-repos/organization-privacy.repo.js';
import { isPgForeignKeyViolation } from '../lib/pg-errors.js';
import { publishWhitelistGroupChanged } from '../db/openpath-repos/publish.js';
import { runUpstreamFirstProvisioningWorkflow } from '../lib/cross-system-workflow-engine.js';
import type {
  getMutationResult,
  getOrCreateMutationOperation,
} from '../lib/cross-system-mutations.js';
import { linkOrganizationGroup } from './group-local-link.service.js';
import {
  createSeededUpstreamGroup,
  type GroupRuleSeed,
} from './group-seeded-upstream-create.service.js';

type MutationOperation = Awaited<ReturnType<typeof getOrCreateMutationOperation>>;

type StoredGroupCreateResult = NonNullable<
  ReturnType<
    typeof getMutationResult<{
      groupId: string;
      publicName: string;
      visibility: string;
    }>
  >
>;

export async function runCreateOrganizationGroupFromRulesWorkflow(params: {
  actorRole?: string;
  actorUserId: string;
  displayName: string;
  enabled: 0 | 1;
  name: string;
  operation: MutationOperation;
  organizationId: string;
  publicName: string;
  rules: GroupRuleSeed[];
  storedResult: StoredGroupCreateResult | null;
  visibility: string;
}): Promise<WhitelistGroupRow | undefined> {
  let group = params.storedResult ? await getGroupById(params.storedResult.groupId) : undefined;

  const workflow = await runUpstreamFirstProvisioningWorkflow({
    operation: params.operation,
    initialResult: params.storedResult,
    initialState: {
      group,
    },
    metadata: params.operation.metadata as Record<string, unknown>,
    createUpstream: async () => {
      const createdGroup = await createSeededUpstreamGroup({
        name: params.name,
        displayName: params.displayName,
        enabled: params.enabled,
        ownerUserId: params.actorUserId,
        rules: params.rules,
      });

      return {
        organizationId: params.organizationId,
        result: {
          groupId: createdGroup.id,
          publicName: params.publicName,
          visibility: params.visibility,
        },
        state: (current: { group?: WhitelistGroupRow }) => ({
          ...current,
          group: createdGroup,
        }),
      };
    },
    linkLocal: async ({ result, state }) => {
      if (!result || !state.group) {
        return;
      }

      try {
        await linkOrganizationGroup({
          organizationId: params.organizationId,
          actorUserId: params.actorUserId,
          actorRole: params.actorRole,
          groupId: state.group.id,
          publicName: params.publicName,
          visibility: params.visibility,
        });
      } catch (error) {
        if (isPgForeignKeyViolation(error)) {
          try {
            await deleteOrphanGroupWithoutLink(db, state.group.id);
          } catch {
            // Never replace the original foreign-key failure.
          }
        }
        throw error;
      }

      return {
        organizationId: params.organizationId,
        result,
      };
    },
    complete: async ({ result, state }) => {
      if (!result || !state.group) {
        return;
      }

      await publishWhitelistGroupChanged(state.group.id);

      return {
        organizationId: params.organizationId,
        result,
      };
    },
  });

  group = workflow.state.group;
  return group;
}
