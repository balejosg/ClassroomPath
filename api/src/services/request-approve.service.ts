import { TRPCError } from '@trpc/server';
import { nanoid } from 'nanoid';

import {
  applyApprovedRuleAndPublish,
  getRulesByGroupId,
  type WhitelistRuleRow,
} from '../db/openpath-repos/whitelist-rules.repo.js';
import { resolveRequest } from '../db/openpath-repos/requests.repo.js';
import {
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

function findMatchingRule(
  host: string,
  rules: ReadonlyArray<Pick<WhitelistRuleRow, 'value'>>
): string | null {
  for (const rule of rules) {
    if (matchesRule(host, rule.value)) {
      return rule.value.toLowerCase();
    }
  }

  return null;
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
  const blockedRules = await getRulesByGroupId(requestGroupId, 'blocked_subdomain');
  const matchedBlockedRule = findMatchingRule(host, blockedRules);

  if (matchedBlockedRule && !options.unblock) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Blocked by rule ${matchedBlockedRule}; approve with unblock to remove it`,
    });
  }

  const whitelistRules = await getRulesByGroupId(requestGroupId, 'whitelist');
  const matchedAllowedRule = findMatchingRule(host, whitelistRules);

  if (!matchedAllowedRule) {
    await applyApprovedRuleAndPublish({
      groupId: requestGroupId,
      ...(matchedBlockedRule ? { removeBlockedValue: matchedBlockedRule } : {}),
      rule: {
        id: `rule-${nanoid(16)}`,
        value: ruleValueForApprovalScope(host, options.scope ?? 'host'),
      },
    });
  }

  let resolutionNote = 'Approved from tenant gateway';
  if (matchedAllowedRule) {
    resolutionNote = `Already allowed by ${matchedAllowedRule}`;
  } else if (matchedBlockedRule) {
    resolutionNote = `Added to ${requestGroupId}; removed blocking rule ${matchedBlockedRule}`;
  }

  await resolveRequest(requestId, {
    status: 'approved',
    resolvedBy: ctx.user.name,
    resolutionNote,
  });

  return { success: true };
}
