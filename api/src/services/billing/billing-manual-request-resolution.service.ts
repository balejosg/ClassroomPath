import {
  getSchoolPlanById,
  getSchoolPlanForClassrooms,
  type SchoolPlanId,
} from '@classroompath/contracts';
import { and, eq } from 'drizzle-orm';
import { TRPCError } from '@trpc/server';

import { db, schema } from '../../db/index.js';
import { getUserById } from '../../db/openpath-repos/users.repo.js';
import { logger } from '../../lib/logger.js';
import { BILLING_AUDIT_TARGET_ENTITLEMENT, BILLING_AUDIT_TARGET_REQUEST } from './billing-types.js';
import { sendPlanActivatedEmail } from './billing-email.service.js';
import {
  activateExistingOrganizationEntitlement,
  createOrganizationWithEntitlement,
  recordBillingAuditEvent,
} from './billing-store.js';

async function getPendingManualBillingRequest(requestId: string) {
  const [request] = await db
    .select()
    .from(schema.cpBillingManualRequests)
    .where(
      and(
        eq(schema.cpBillingManualRequests.id, requestId),
        eq(schema.cpBillingManualRequests.status, 'pending')
      )
    )
    .limit(1);

  if (!request) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Manual billing request not found' });
  }

  return request;
}

function assertResolutionNote(resolutionNote: string): string {
  const trimmedNote = resolutionNote.trim();
  if (!trimmedNote) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Resolution note is required' });
  }
  return trimmedNote;
}

function resolveApprovedLimit(request: { kind: string; classrooms: number }): number {
  if (request.kind === 'free_classroom') {
    return getSchoolPlanById('free').maxClassrooms;
  }
  if (request.kind === 'annual') {
    const plan = getSchoolPlanForClassrooms(request.classrooms) ?? getSchoolPlanById('large');
    return plan.maxClassrooms;
  }
  return request.classrooms;
}

function resolveActivatedPlanId(request: { kind: string; classrooms: number }): SchoolPlanId {
  if (request.kind === 'free_classroom') {
    return 'free';
  }
  const plan = getSchoolPlanForClassrooms(request.classrooms) ?? getSchoolPlanById('large');
  return plan.id;
}

function isPlanRequestKind(kind: string): kind is 'free_classroom' | 'annual' {
  return kind === 'free_classroom' || kind === 'annual';
}

function buildApprovalAuditMetadata(params: {
  request: { kind: string; classrooms: number };
  resolutionNote: string;
  limit: number;
}): Record<string, unknown> {
  if (!isPlanRequestKind(params.request.kind)) {
    return {
      resolutionNote: params.resolutionNote,
      classrooms: params.request.classrooms,
      kind: params.request.kind,
    };
  }

  return {
    resolutionNote: params.resolutionNote,
    kind: params.request.kind,
    classrooms: params.request.classrooms,
    requestedClassrooms: params.request.classrooms,
    classroomLimit: params.limit,
  };
}

function buildEntitlementAuditMetadata(params: {
  request: { kind: string; classrooms: number };
  resolutionNote: string;
  limit: number;
}): Record<string, unknown> {
  if (!isPlanRequestKind(params.request.kind)) {
    return {
      source: 'manual',
      productKind: params.request.kind,
      classrooms: params.request.classrooms,
      resolutionNote: params.resolutionNote,
    };
  }

  return {
    source: 'manual',
    productKind: params.request.kind,
    classrooms: params.request.classrooms,
    requestedClassrooms: params.request.classrooms,
    classroomLimit: params.limit,
    resolutionNote: params.resolutionNote,
  };
}

export async function approveManualBillingRequest(params: {
  requestId: string;
  reviewedBy: string;
  resolutionNote: string;
  locale?: string | null;
}): Promise<{ organizationId: string }> {
  const request = await getPendingManualBillingRequest(params.requestId);
  const trimmedNote = assertResolutionNote(params.resolutionNote);
  const classroomLimit = resolveApprovedLimit(request);

  const result = request.organizationId
    ? await activateExistingOrganizationEntitlement({
        userId: request.userId,
        organizationId: request.organizationId,
        classrooms: classroomLimit,
        source: 'manual',
        productKind: request.kind,
        grantedBy: params.reviewedBy,
      })
    : await createOrganizationWithEntitlement({
        userId: request.userId,
        organizationName: request.organizationName,
        classrooms: classroomLimit,
        source: 'manual',
        productKind: request.kind,
        grantedBy: params.reviewedBy,
      });

  await db
    .update(schema.cpBillingManualRequests)
    .set({
      status: 'approved',
      organizationId: result.organizationId,
      resolutionNote: trimmedNote,
      reviewedBy: params.reviewedBy,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(schema.cpBillingManualRequests.id, request.id));

  await recordBillingAuditEvent({
    organizationId: result.organizationId,
    actorType: 'platform_admin',
    actorId: params.reviewedBy,
    action: 'manual-request.approved',
    targetType: BILLING_AUDIT_TARGET_REQUEST,
    targetId: request.id,
    metadata: buildApprovalAuditMetadata({
      request,
      resolutionNote: trimmedNote,
      limit: classroomLimit,
    }),
  });

  await recordBillingAuditEvent({
    organizationId: result.organizationId,
    actorType: 'platform_admin',
    actorId: params.reviewedBy,
    action: 'entitlement.activated',
    targetType: BILLING_AUDIT_TARGET_ENTITLEMENT,
    targetId: result.organizationId,
    metadata: buildEntitlementAuditMetadata({
      request,
      resolutionNote: trimmedNote,
      limit: classroomLimit,
    }),
  });

  if (isPlanRequestKind(request.kind)) {
    const user = await getUserById(request.userId);
    if (user) {
      await sendPlanActivatedEmail({
        recipientEmail: user.email,
        recipientName: user.name,
        kind: request.kind,
        planId: resolveActivatedPlanId(request),
        limit: classroomLimit,
        locale: params.locale,
      });
    } else {
      logger.warn('Plan activation email skipped: user not found', {
        kind: request.kind,
        requestId: request.id,
      });
    }
  }

  return { organizationId: result.organizationId };
}

export async function rejectManualBillingRequest(params: {
  requestId: string;
  reviewedBy: string;
  resolutionNote: string;
}): Promise<{ requestId: string }> {
  const request = await getPendingManualBillingRequest(params.requestId);
  const trimmedNote = assertResolutionNote(params.resolutionNote);

  await db
    .update(schema.cpBillingManualRequests)
    .set({
      status: 'rejected',
      resolutionNote: trimmedNote,
      reviewedBy: params.reviewedBy,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(schema.cpBillingManualRequests.id, request.id));

  await recordBillingAuditEvent({
    organizationId: request.organizationId ?? null,
    actorType: 'platform_admin',
    actorId: params.reviewedBy,
    action: 'manual-request.rejected',
    targetType: BILLING_AUDIT_TARGET_REQUEST,
    targetId: request.id,
    metadata: {
      resolutionNote: trimmedNote,
      classrooms: request.classrooms,
      kind: request.kind,
    },
  });

  return { requestId: request.id };
}
