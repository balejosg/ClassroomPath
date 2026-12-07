import { TRPCError } from '@trpc/server';

import {
  getRulesByIds,
  setRulesEnabledByIdsAndPublishGroups,
} from '../db/openpath-repos/whitelist-rules.repo.js';
import { getAccessibleTenantGroupIds } from '../lib/tenant-access.js';

type GroupActor = {
  organizationId: string;
  userId: string;
  userRole?: string;
};

export async function bulkSetOrganizationGroupRulesEnabled(
  params: GroupActor & { ids: string[]; enabled: boolean }
): Promise<{ updated: number }> {
  const rulesToUpdate = await getRulesByIds(params.ids);

  if (rulesToUpdate.length === 0) {
    return { updated: 0 };
  }

  const accessibleGroupIds = new Set(
    await getAccessibleTenantGroupIds({
      organizationId: params.organizationId,
      userId: params.userId,
      userRole: params.userRole,
    })
  );

  const accessibleRules = rulesToUpdate.filter((rule) => accessibleGroupIds.has(rule.groupId));

  if (accessibleRules.length === 0) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'No accessible rules found' });
  }

  const accessibleIds = accessibleRules.map((rule) => rule.id);
  const affectedGroupIds = [...new Set(accessibleRules.map((rule) => rule.groupId))];
  const updated = await setRulesEnabledByIdsAndPublishGroups({
    ruleIds: accessibleIds,
    groupIds: affectedGroupIds,
    enabled: params.enabled,
  });

  return { updated };
}
