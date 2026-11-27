import { getGroupsByIds } from '../db/openpath-repos/groups.repo.js';
import {
  getRequestsByGroupIds,
  listRequestsByGroupIds,
} from '../db/openpath-repos/requests.repo.js';
import { getRulesByGroupId } from '../db/openpath-repos/whitelist-rules.repo.js';
import { normalizeRequestHost, type RequestBlockCause } from '../openpath/domain.js';
import type { TenantProcedureContext } from '../trpc/tenant-procedure-helpers.js';
import { getAccessibleRequestGroupIds, serializeRequestDates } from './request-shared.service.js';

interface GroupRules {
  blocked: string[];
  whitelist: string[];
}

function matchesRule(host: string, pattern: string): boolean {
  const normalizedPattern = pattern.toLowerCase();

  if (normalizedPattern.startsWith('*.')) {
    const baseDomain = normalizedPattern.slice(2);
    return host === baseDomain || host.endsWith(`.${baseDomain}`);
  }

  return host === normalizedPattern || host.endsWith(`.${normalizedPattern}`);
}

function computeBlockCause(host: string, rules: GroupRules): RequestBlockCause {
  const blockedRule = rules.blocked.find((rule) => matchesRule(host, rule));
  if (blockedRule) {
    return { kind: 'blocked_by_rule', matchedRule: blockedRule.toLowerCase() };
  }

  const allowedRule = rules.whitelist.find((rule) => matchesRule(host, rule));
  if (allowedRule) {
    return { kind: 'already_allowed', matchedRule: allowedRule.toLowerCase() };
  }

  return { kind: 'not_allowed' };
}

async function attachBlockCauses<
  T extends { groupId: string | null; domain: string; status: string },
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
      const groupRules = (await getRulesByGroupId(row.groupId)).filter(
        (rule) => rule.enabled === 1
      );
      rules = {
        blocked: groupRules
          .filter((rule) => rule.type === 'blocked_subdomain')
          .map((rule) => rule.value),
        whitelist: groupRules.filter((rule) => rule.type === 'whitelist').map((rule) => rule.value),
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

  return groups.map((group) => ({
    name: group.displayName ?? group.name,
    path: group.id,
  }));
}

export async function getTenantRequestStats(ctx: TenantProcedureContext) {
  const groupIds = await getAccessibleRequestGroupIds(ctx);

  if (groupIds.length === 0) {
    return { total: 0, pending: 0, approved: 0, rejected: 0 };
  }

  const allRequests = await getRequestsByGroupIds(groupIds);

  return {
    total: allRequests.length,
    pending: allRequests.filter((request) => request.status === 'pending').length,
    approved: allRequests.filter((request) => request.status === 'approved').length,
    rejected: allRequests.filter((request) => request.status === 'rejected').length,
  };
}

export async function listTenantRequests(
  ctx: TenantProcedureContext,
  status?: 'pending' | 'approved' | 'rejected'
) {
  const groupIds = await getAccessibleRequestGroupIds(ctx);

  if (groupIds.length === 0) return [];

  const results = await listRequestsByGroupIds({ groupIds, status });

  return attachBlockCauses(results.map((request) => serializeRequestDates(request)));
}
