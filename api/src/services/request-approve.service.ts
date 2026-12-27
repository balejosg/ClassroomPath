import { nanoid } from 'nanoid';

import {
  applyApprovedRuleAndPublish,
  getRulesByGroupId,
  ruleReachesHost,
  type WhitelistRuleRow,
} from '../db/openpath-repos/whitelist-rules.repo.js';
import { resolveRequest, type RequestRow } from '../db/openpath-repos/requests.repo.js';
import {
  DEFAULT_APPROVAL_DURATION,
  DEFAULT_APPROVAL_SCOPE,
  normalizeRequestHost,
  resolveTemporaryApprovalBounds,
  ruleValueForApprovalScope,
  type ApprovalDurationValue,
  type ApprovalScope,
  type TemporaryApprovalBounds,
} from '../openpath/domain.js';
import type { TenantProcedureContext } from '../trpc/tenant-procedure-helpers.js';
import { resolveRequestClassContext } from './request-approval-class-context.service.js';
import { getScheduleClock, getScheduleTimeZone } from './schedules/schedule-time.js';
import {
  annotateRequest,
  assertCanManageGroup,
  assertCanReachRequestClassroom,
  assertPendingRequest,
  assertRequestBelongsToTenant,
  assertRequestHasGroupId,
  getRequestById,
} from './request-shared.service.js';
import { refusal } from '../lib/trpc-errors.js';

export interface ApproveTenantRequestOptions {
  scope?: ApprovalScope;
  unblock?: boolean;
  duration?: ApprovalDurationValue;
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
    if (ruleReachesHost(host, rule.value)) {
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
  await assertCanReachRequestClassroom(
    ctx,
    request,
    'You do not have permission to approve for this group'
  );
  annotateRequest(request);

  await applyTenantRequestApproval(ctx, request, requestGroupId, options);
  return { success: true };
}

/**
 * How long an approval lasts, with the note that records it. `bounds` is null for
 * a permanent approval.
 */
export async function resolveTenantApprovalDuration(
  request: { machineHostname: string | null },
  targetGroupId: string,
  duration: ApprovalDurationValue,
  now: Date
): Promise<{ bounds: TemporaryApprovalBounds | null; temporaryNote: string | null }> {
  const classContext =
    duration === 'class'
      ? await resolveRequestClassContext({ machineHostname: request.machineHostname }, now)
      : null;
  const boundsResult = resolveTemporaryApprovalBounds({
    duration,
    now,
    targetGroupId,
    classContext,
    timeZone: getScheduleTimeZone(),
  });
  if (!boundsResult.ok) {
    throw refusal(
      'BAD_REQUEST',
      'Class duration is not available for this request',
      'class_duration_unavailable'
    );
  }
  const bounds: TemporaryApprovalBounds | null = boundsResult.bounds;
  const temporaryNote =
    bounds === null
      ? null
      : bounds.boundGroupSource !== null && classContext !== null
        ? `Temporary until the class in ${classContext.classroomDisplayName} ends`
        : `Temporary until ${getScheduleClock(bounds.expiresAt).timeHHMM}`;

  return { bounds, temporaryNote };
}

/**
 * Grant the access a request asks for. The caller has already checked that the
 * request is in the status it expects and that the user may manage its group.
 */
export async function applyTenantRequestApproval(
  ctx: TenantProcedureContext,
  request: RequestRow,
  requestGroupId: string,
  options: ApproveTenantRequestOptions
): Promise<void> {
  const duration = options.duration ?? DEFAULT_APPROVAL_DURATION;
  if (options.unblock && duration !== 'permanent') {
    throw refusal(
      'BAD_REQUEST',
      'Temporary approval is not available when unblocking blocked rules',
      'temporary_with_unblock'
    );
  }

  const { bounds, temporaryNote } = await resolveTenantApprovalDuration(
    request,
    requestGroupId,
    duration,
    new Date()
  );

  const host = normalizeRequestHost(request.domain);
  const groupRules = (await getRulesByGroupId(requestGroupId)).filter((rule) => rule.enabled === 1);
  const blockedRules = groupRules.filter((rule) => rule.type === 'blocked_subdomain');
  // Only permanent rules already allow the domain; a temporary rule can be
  // replaced by the new approval duration.
  const allowedRules = groupRules.filter(
    (rule) => rule.type === 'whitelist' && rule.expiresAt === null
  );
  // A wildcard and an exact rule can both block the host: unblocking removes all of them.
  const matchedBlockedRules = findMatchingRules(host, blockedRules);
  const matchedBlockedRule = matchedBlockedRules.length > 0 ? matchedBlockedRules.join(', ') : null;

  if (matchedBlockedRule && !options.unblock) {
    throw refusal(
      'BAD_REQUEST',
      `Blocked by rule ${matchedBlockedRule}; approve with unblock to remove it`,
      'blocked_by_rule'
    );
  }

  const ruleValue = ruleValueForApprovalScope(host, options.scope ?? DEFAULT_APPROVAL_SCOPE);
  // Only the blocking rules that reach the host are removed; a whitelist rule is created only
  // when nothing enabled permanent already covers the chosen scope (host or whole family).
  const [matchedAllowedRule] = findMatchingRules(ruleValue, allowedRules);

  if (matchedBlockedRule || !matchedAllowedRule) {
    await applyApprovedRuleAndPublish({
      groupId: requestGroupId,
      ...(matchedBlockedRule ? { removeBlockedValues: matchedBlockedRules } : {}),
      ...(matchedAllowedRule
        ? {}
        : { rule: { id: `rule-${nanoid(16)}`, value: ruleValue, bounds } }),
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
  // Nothing temporary is written when a permanent rule already covers it.
  if (temporaryNote !== null && !matchedAllowedRule) {
    resolutionNote = `${resolutionNote}; ${temporaryNote}`;
  }

  await resolveRequest(request.id, {
    status: 'approved',
    resolvedBy: ctx.user.name,
    resolutionNote,
  });
}
