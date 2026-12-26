import { getGroupsByIds, getOwnerNamesByIds } from '../db/openpath-repos/groups.repo.js';
import {
  getRequestsByGroupIds,
  listRequestsByGroupIds,
} from '../db/openpath-repos/requests.repo.js';
import {
  getRequestAccessesByRules,
  getRulesByGroupId,
} from '../db/openpath-repos/whitelist-rules.repo.js';
import {
  normalizeRequestHost,
  resolveTemporaryApprovalBounds,
  type RequestAccess,
  type RequestBlockCause,
} from '../openpath/domain.js';
import type { TenantProcedureContext } from '../trpc/tenant-procedure-helpers.js';
import { findMatchingRules } from './request-approve.service.js';
import { getOwnNotificationGroupIds } from '../lib/tenant-access.js';
import {
  filterRequestsForViewer,
  getAccessibleRequestGroupIds,
  presentTenantRequest,
} from './request-shared.service.js';
import { resolveRequestClassContextsByHostname } from './request-approval-class-context.service.js';
import { getScheduleTimeZone } from './schedules/schedule-time.js';

interface GroupRules {
  blocked: string[];
  whitelist: string[];
  disabledWhitelist: string[];
}

function computeBlockCause(host: string, rules: GroupRules): RequestBlockCause {
  const [blockedRule] = findMatchingRules(
    host,
    rules.blocked.map((value) => ({ value }))
  );
  if (blockedRule) {
    return { kind: 'blocked_by_rule', matchedRule: blockedRule };
  }

  const [allowedRule] = findMatchingRules(
    host,
    rules.whitelist.map((value) => ({ value }))
  );
  if (allowedRule) {
    return { kind: 'already_allowed', matchedRule: allowedRule };
  }

  const [disabledRule] = findMatchingRules(
    host,
    rules.disabledWhitelist.map((value) => ({ value }))
  );
  if (disabledRule) {
    return { kind: 'disabled_in_whitelist', matchedRule: disabledRule };
  }

  return { kind: 'not_allowed' };
}

async function attachBlockCauses<
  T extends { groupId: string | null; domain: string; status: string | null },
>(rows: T[]): Promise<Array<T & { blockCause?: RequestBlockCause }>> {
  const rulesByGroup = new Map<string, GroupRules>();
  const enriched: Array<T & { blockCause?: RequestBlockCause }> = [];

  for (const row of rows) {
    if (row.status !== 'pending' || !row.groupId) {
      enriched.push(row);
      continue;
    }

    let rules = rulesByGroup.get(row.groupId);
    if (!rules) {
      const allGroupRules = await getRulesByGroupId(row.groupId);
      const enabledRules = allGroupRules.filter((rule) => rule.enabled === 1);
      rules = {
        blocked: enabledRules
          .filter((rule) => rule.type === 'blocked_subdomain')
          .map((rule) => rule.value),
        whitelist: enabledRules
          .filter((rule) => rule.type === 'whitelist' && rule.expiresAt === null)
          .map((rule) => rule.value),
        disabledWhitelist: allGroupRules
          .filter(
            (rule) => rule.type === 'whitelist' && rule.enabled === 0 && rule.expiresAt === null
          )
          .map((rule) => rule.value),
      };
      rulesByGroup.set(row.groupId, rules);
    }

    enriched.push({
      ...row,
      blockCause: computeBlockCause(normalizeRequestHost(row.domain), rules),
    });
  }

  return enriched;
}

export async function listAccessibleRequestGroups(ctx: TenantProcedureContext) {
  const groupIds = await getAccessibleRequestGroupIds(ctx);

  if (groupIds.length === 0) return [];

  const groups = await getGroupsByIds(groupIds);
  const ownerNames = await getOwnerNamesByIds(
    groups
      .map((group) => group.ownerUserId)
      .filter((ownerUserId): ownerUserId is string => Boolean(ownerUserId))
  );

  return groups.map((group) => ({
    id: group.id,
    name: group.displayName ?? group.name,
    path: group.id,
    ownerUserId: group.ownerUserId ?? null,
    ownerName: group.ownerUserId ? (ownerNames.get(group.ownerUserId) ?? null) : null,
  }));
}

export async function getTenantRequestStats(ctx: TenantProcedureContext) {
  const groupIds = await getAccessibleRequestGroupIds(ctx);

  if (groupIds.length === 0) {
    return { total: 0, pending: 0, approved: 0, rejected: 0 };
  }

  const allRequests = await filterRequestsForViewer(ctx, await getRequestsByGroupIds(groupIds));

  return {
    total: allRequests.length,
    pending: allRequests.filter((request) => (request.status ?? 'pending') === 'pending').length,
    approved: allRequests.filter((request) => request.status === 'approved').length,
    rejected: allRequests.filter((request) => request.status === 'rejected').length,
  };
}

/** What the rules do with each reviewed domain today, whatever was decided back then. */
async function attachAccess<
  T extends { id: string; groupId: string | null; domain: string; status: string | null },
>(rows: T[], now: Date = new Date()): Promise<Array<T & { access?: RequestAccess }>> {
  const reviewed = rows.flatMap((row) =>
    row.status !== 'pending' && row.groupId
      ? [{ id: row.id, groupId: row.groupId, domain: row.domain }]
      : []
  );
  if (reviewed.length === 0) {
    return rows;
  }

  const accesses = await getRequestAccessesByRules(reviewed, now);
  return rows.map((row) => {
    const access = accesses.get(row.id);
    return access ? { ...row, access } : row;
  });
}

async function attachClassDurationAvailability<
  T extends { groupId: string | null; machineHostname: string | null },
>(rows: T[], now: Date = new Date()): Promise<Array<T & { classDurationAvailable?: boolean }>> {
  if (rows.length === 0) {
    return rows;
  }

  const contexts = await resolveRequestClassContextsByHostname(
    rows.map((row) => row.machineHostname),
    now
  );
  const timeZone = getScheduleTimeZone();

  return rows.map((row) => {
    if (!row.groupId) {
      return row;
    }
    const hostname = row.machineHostname?.trim().toLowerCase();
    const classContext = hostname ? contexts.get(hostname) : undefined;
    return {
      ...row,
      classDurationAvailable:
        classContext !== undefined &&
        resolveTemporaryApprovalBounds({
          duration: 'class',
          now,
          targetGroupId: row.groupId,
          classContext,
          timeZone,
        }).ok,
    };
  });
}

export async function listTenantRequests(
  ctx: TenantProcedureContext,
  status?: 'pending' | 'approved' | 'rejected',
  scope?: 'own' | 'all'
) {
  const groupIds =
    scope === 'own'
      ? await getOwnNotificationGroupIds({
          organizationId: ctx.organizationId,
          userRole: ctx.userRole,
          userId: ctx.user.sub,
        })
      : await getAccessibleRequestGroupIds(ctx);

  if (groupIds.length === 0) return [];

  const results = await filterRequestsForViewer(
    ctx,
    await listRequestsByGroupIds({ groupIds, status })
  );
  const withCauses = await attachBlockCauses(
    results.map((request) => presentTenantRequest(request))
  );
  return await attachClassDurationAvailability(await attachAccess(withCauses));
}
