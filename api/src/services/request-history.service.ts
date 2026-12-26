/**
 * Actions on requests that were already reviewed: allow, change the duration,
 * remove the access (and undo it) and clear the history.
 */
import { TRPCError } from '@trpc/server';

import {
  deleteReviewedRequestsByIds,
  getRequestOriginsByIds,
  type RequestRow,
} from '../db/openpath-repos/requests.repo.js';
import {
  restoreRequestAccessAndPublish,
  revokeRequestAccessAndPublish,
  setRequestAccessDurationAndPublish,
  WhitelistRuleError,
  type ReviewedRequestRuleChange,
} from '../db/openpath-repos/whitelist-rules.repo.js';
import { assertOrgClassroomAccess } from '../lib/tenant-access.js';
import type {
  ApprovalDurationValue,
  RequestAccessUndo,
  RevokeAccessMode,
} from '../openpath/domain.js';
import type { TenantProcedureContext } from '../trpc/tenant-procedure-helpers.js';
import {
  applyTenantRequestApproval,
  resolveTenantApprovalDuration,
  type ApproveTenantRequestOptions,
} from './request-approve.service.js';
import {
  assertCanManageGroup,
  assertCanReachRequestClassroom,
  assertRequestBelongsToTenant,
  assertRequestHasGroupId,
  filterRequestsForViewer,
  getAccessibleRequestGroupIds,
  getRequestById,
  presentTenantRequest,
} from './request-shared.service.js';

async function getManageableRequest(
  ctx: TenantProcedureContext,
  requestId: string
): Promise<{ request: RequestRow; groupId: string }> {
  const request = await getRequestById(requestId);
  const groupId = assertRequestHasGroupId(request);
  await assertRequestBelongsToTenant(ctx, groupId);
  await assertCanManageGroup(ctx, groupId);
  await assertCanReachRequestClassroom(
    ctx,
    request,
    'You do not have permission to manage this request'
  );
  return { request, groupId };
}

function ruleChange(
  ctx: TenantProcedureContext,
  request: RequestRow,
  groupId: string,
  now: Date
): ReviewedRequestRuleChange {
  return {
    requestId: request.id,
    groupId,
    domain: request.domain,
    resolvedBy: ctx.user.name,
    now,
  };
}

function rethrowRuleError(error: unknown): never {
  if (error instanceof WhitelistRuleError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw error;
}

export async function allowTenantRequest(
  ctx: TenantProcedureContext,
  requestId: string,
  options: ApproveTenantRequestOptions = {}
) {
  const { request, groupId } = await getManageableRequest(ctx, requestId);
  if ((request.status ?? 'pending') === 'pending') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Request is still pending' });
  }

  await applyTenantRequestApproval(ctx, request, groupId, options);
  return presentTenantRequest(await getRequestById(requestId));
}

export async function setTenantRequestDuration(
  ctx: TenantProcedureContext,
  requestId: string,
  duration: ApprovalDurationValue
) {
  const { request, groupId } = await getManageableRequest(ctx, requestId);
  const now = new Date();
  const { bounds, temporaryNote } = await resolveTenantApprovalDuration(
    request,
    groupId,
    duration,
    now
  );

  await setRequestAccessDurationAndPublish({
    ...ruleChange(ctx, request, groupId, now),
    bounds,
    note: temporaryNote ?? 'Made permanent',
  }).catch(rethrowRuleError);

  return presentTenantRequest(await getRequestById(requestId));
}

export async function revokeTenantRequestAccess(
  ctx: TenantProcedureContext,
  requestId: string,
  mode: RevokeAccessMode
): Promise<{ undo: RequestAccessUndo }> {
  const { request, groupId } = await getManageableRequest(ctx, requestId);
  const undo = await revokeRequestAccessAndPublish({
    ...ruleChange(ctx, request, groupId, new Date()),
    mode,
  }).catch(rethrowRuleError);
  return { undo };
}

export async function restoreTenantRequestAccess(
  ctx: TenantProcedureContext,
  requestId: string,
  undo: RequestAccessUndo
): Promise<{ restored: boolean }> {
  const { request, groupId } = await getManageableRequest(ctx, requestId);

  // The undo data comes back from the client: its classrooms must be the tenant's.
  const classroomIds = new Set(
    undo.removedRules.flatMap((rule) =>
      rule.boundClassroomId === null ? [] : [rule.boundClassroomId]
    )
  );
  for (const classroomId of classroomIds) {
    await assertOrgClassroomAccess(ctx.organizationId, classroomId);
  }

  return restoreRequestAccessAndPublish({
    ...ruleChange(ctx, request, groupId, new Date()),
    undo,
  }).catch(rethrowRuleError);
}

/**
 * Teachers clear the history of their own groups and admins that of the whole
 * organization, inactive groups included. No rule changes.
 */
export async function clearTenantRequestHistory(
  ctx: TenantProcedureContext,
  ids: readonly string[]
): Promise<{ deleted: number }> {
  const origins = await getRequestOriginsByIds(ids);
  const reachable = await filterRequestsForViewer(ctx, origins);
  const accessible = new Set(await getAccessibleRequestGroupIds(ctx));
  if (
    reachable.length < origins.length ||
    !origins.every((origin) => accessible.has(origin.groupId))
  ) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Insufficient permissions for these requests',
    });
  }

  return { deleted: await deleteReviewedRequestsByIds(ids) };
}
