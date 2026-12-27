import { annotateRequestLog } from '../openpath/request-log.js';
import {
  getRequestById as getRequestRowById,
  type RequestRow,
} from '../db/openpath-repos/requests.repo.js';
import { filterRequestsByClassroomAccess } from '../db/openpath-repos/classroom-exclusive-access.repo.js';
import {
  assertCanUseGroup,
  getAccessibleTenantGroupIds,
  isOrgAdmin,
} from '../lib/tenant-access.js';
import type { TenantProcedureContext } from '../trpc/tenant-procedure-helpers.js';
import { orgHasGroup } from './org-group-membership.service.js';
import { refusal } from '../lib/trpc-errors.js';

export type TenantRequestRow = RequestRow;

/** Names on the request line a request the caller has been allowed to act on. */
export function annotateRequest(request: { id: string; groupId: string | null }): void {
  annotateRequestLog({
    'openpath.request.id': request.id,
    'openpath.group.id': request.groupId ?? undefined,
  });
}

export async function assertGroupBelongsToTenant(
  ctx: TenantProcedureContext,
  groupId: string
): Promise<void> {
  const inTenant = await orgHasGroup({ organizationId: ctx.organizationId, groupId });
  if (!inTenant) {
    throw refusal('FORBIDDEN', 'Group does not belong to tenant', 'group_not_found');
  }
}

export async function assertCanManageGroup(
  ctx: TenantProcedureContext,
  groupId: string
): Promise<void> {
  await assertCanUseGroup(ctx, groupId, {
    notTeacherMessage: 'Insufficient permissions for this group',
    notAllowedMessage: 'Insufficient permissions for this group',
  });
}

export async function assertRequestBelongsToTenant(
  ctx: TenantProcedureContext,
  requestGroupId: string
): Promise<void> {
  const inTenant = await orgHasGroup({
    organizationId: ctx.organizationId,
    groupId: requestGroupId,
  });
  if (!inTenant) {
    throw refusal('FORBIDDEN', 'Request does not belong to tenant', 'request_not_found');
  }
}

/** Drops the requests sent from classrooms that are exclusive to someone else. */
export async function filterRequestsForViewer<T extends { machineHostname: string | null }>(
  ctx: TenantProcedureContext,
  requests: T[]
): Promise<T[]> {
  return filterRequestsByClassroomAccess(requests, {
    userId: ctx.user.sub,
    admin: isOrgAdmin(ctx),
  });
}

export async function assertCanReachRequestClassroom(
  ctx: TenantProcedureContext,
  request: { machineHostname: string | null },
  message: string
): Promise<void> {
  if ((await filterRequestsForViewer(ctx, [request])).length === 0) {
    throw refusal('FORBIDDEN', message, 'classroom_exclusive');
  }
}

export async function getRequestById(requestId: string): Promise<TenantRequestRow> {
  const request = await getRequestRowById(requestId);

  if (!request) {
    throw refusal('NOT_FOUND', 'Request not found', 'request_not_found');
  }

  return request;
}

export async function getAccessibleRequestGroupIds(ctx: TenantProcedureContext): Promise<string[]> {
  return getAccessibleTenantGroupIds({
    organizationId: ctx.organizationId,
    userRole: ctx.userRole,
    userId: ctx.user.sub,
  });
}

export function assertRequestHasGroupId(request: { groupId: string | null }): string {
  if (!request.groupId) {
    throw refusal('BAD_REQUEST', 'Request has no group assigned', 'missing_request_fields');
  }
  return request.groupId;
}

export function assertPendingRequest(request: { status: string | null }): void {
  if (request.status !== 'pending') {
    throw refusal('BAD_REQUEST', 'Request is not pending', 'request_not_pending');
  }
}

export function serializeRequestDates<T extends { createdAt: Date | null; updatedAt: Date | null }>(
  request: T
) {
  return {
    ...request,
    createdAt: request.createdAt?.toISOString() ?? null,
    updatedAt: request.updatedAt?.toISOString() ?? null,
  };
}

export function presentTenantRequest(request: TenantRequestRow) {
  return {
    ...request,
    status: (request.status ?? 'pending') as 'pending' | 'approved' | 'rejected',
    source: request.source ?? 'unknown',
    machineHostname: request.machineHostname ?? null,
    originHost: request.originHost ?? null,
    originPage: request.originPage ?? null,
    clientVersion: request.clientVersion ?? null,
    errorType: request.errorType ?? null,
    createdAt: request.createdAt?.toISOString() ?? null,
    updatedAt: request.updatedAt?.toISOString() ?? null,
    resolvedAt: request.resolvedAt?.toISOString() ?? null,
  };
}
