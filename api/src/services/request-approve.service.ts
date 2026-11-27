import { TRPCError } from '@trpc/server';
import { nanoid } from 'nanoid';

import {
  applyApprovedRuleAndPublish,
  getRulesByGroupId,
  type WhitelistRuleRow,
} from '../db/openpath-repos/whitelist-rules.repo.js';
import { resolveRequest } from '../db/openpath-repos/requests.repo.js';
import {
  DEFAULT_APPROVAL_SCOPE,
  normalizeRequestHost,
  ruleValueForApprovalScope,
  type ApprovalScope,
} from '../openpath/domain.js';
import type { TenantProcedureContext } from '../trpc/tenant-procedure-helpers.js';
import {
  assertCanManageGroup,
  assertPendingRequest,
  assertRequestBelongsToTenant,
  assertRequestHasGroupId,
  getRequestById,
} from './request-shared.service.js';

export interface ApproveTenantRequestOptions {
  scope?: ApprovalScope;
  unblock?: boolean;
}

function matchesRule(host: string, pattern: string): boolean {
  const normalizedPattern = pattern.toLowerCase();

  if (normalizedPattern.startsWith('*.')) {
    const baseDomain = normalizedPattern.slice(2);
    return host === baseDomain || host.endsWith(`.${baseDomain}`);
  }

  return host === normalizedPattern || host.endsWith(`.${normalizedPattern}`);
}

function ruleBase(rule: string): string {
  return rule.startsWith('*.') ? rule.slice(2) : rule;
}

/**
 * Every rule that reaches `host`, broadest first (shortest base, wildcard before
 * the bare domain). Mirrors OpenPath's request-block-cause ordering.
 */
export function findMatchingRules(
  host: string,
  rules: ReadonlyArray<Pick<WhitelistRuleRow, 'value'>>
): string[] {
  const matched = new Set<string>();
  for (const rule of rules) {
    if (matchesRule(host, rule.value)) {
      matched.add(rule.value.toLowerCase());
    }
  }

  return [...matched].sort((left, right) => {
    const byBase = ruleBase(left).length - ruleBase(right).length;
    if (byBase !== 0) return byBase;
    return Number(right.startsWith('*.')) - Number(left.startsWith('*.'));
  });
}

export async function approveTenantRequest(
  ctx: TenantProcedureContext,
  requestId: string,
  options: ApproveTenantRequestOptions = {}
): Promise<{ success: true }> {
  const request = await getRequestById(requestId);
  const requestGroupId = assertRequestHasGroupId(request);
  assertPendingRequest(request);
  await assertRequestBelongsToTenant(ctx, requestGroupId);
  await assertCanManageGroup(ctx, requestGroupId);

  const host = normalizeRequestHost(request.domain);
  const groupRules = (await getRulesByGroupId(requestGroupId)).filter((rule) => rule.enabled === 1);
  const blockedRules = groupRules.filter((rule) => rule.type === 'blocked_subdomain');
  const allowedRules = groupRules.filter((rule) => rule.type === 'whitelist');
  // A wildcard and an exact rule can both block the host: unblocking removes all of them.
  const matchedBlockedRules = findMatchingRules(host, blockedRules);
  const matchedBlockedRule = matchedBlockedRules.length > 0 ? matchedBlockedRules.join(', ') : null;

  if (matchedBlockedRule && !options.unblock) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Blocked by rule ${matchedBlockedRule}; approve with unblock to remove it`,
    });
  }

  const ruleValue = ruleValueForApprovalScope(host, options.scope ?? DEFAULT_APPROVAL_SCOPE);
  // Only the blocking rules that reach the host are removed; a whitelist rule is created only
  // when nothing enabled already covers the chosen scope (host or whole family).
  const [matchedAllowedRule] = findMatchingRules(ruleValue, allowedRules);

  if (matchedBlockedRule || !matchedAllowedRule) {
    await applyApprovedRuleAndPublish({
      groupId: requestGroupId,
      ...(matchedBlockedRule ? { removeBlockedValues: matchedBlockedRules } : {}),
      ...(matchedAllowedRule ? {} : { rule: { id: `rule-${nanoid(16)}`, value: ruleValue } }),
    });
  }

  let resolutionNote = 'Approved from tenant gateway';
  if (matchedBlockedRule && matchedAllowedRule) {
    resolutionNote = `Removed blocking rule ${matchedBlockedRule}; already allowed by ${matchedAllowedRule}`;
  } else if (matchedBlockedRule) {
    resolutionNote = `Added to ${requestGroupId}; removed blocking rule ${matchedBlockedRule}`;
  } else if (matchedAllowedRule) {
    resolutionNote = `Already allowed by ${matchedAllowedRule}`;
  }

  await resolveRequest(requestId, {
    status: 'approved',
    resolvedBy: ctx.user.name,
    resolutionNote,
  });

  return { success: true };
}
