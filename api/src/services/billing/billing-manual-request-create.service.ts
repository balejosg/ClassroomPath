import { MAX_SELF_SERVICE_CLASSROOMS, PAID_PLANS_OPEN } from '@classroompath/contracts';
import { TRPCError } from '@trpc/server';
import { and, eq, inArray } from 'drizzle-orm';

import { db, schema } from '../../db/index.js';
import { getUserById, getUserEmailVerificationById } from '../../db/openpath-repos/users.repo.js';
import { generateId } from '../../lib/id.js';
import { logger } from '../../lib/logger.js';
import { refusal } from '../../lib/trpc-errors.js';
import { BILLING_AUDIT_TARGET_REQUEST, type ManualRequest } from './billing-types.js';
import { getExistingBillingOrganization, recordBillingAuditEvent } from './billing-store.js';
import { getOrganizationBillingStatus } from './billing-status-read.service.js';
import { sendNewBillingRequestEmail } from './billing-email.service.js';
import { assertClassroomCount } from './billing-utils.js';

function isPlanRequestKind(kind: ManualRequest['kind']): kind is 'free_classroom' | 'annual' {
  return kind === 'free_classroom' || kind === 'annual';
}

function assertPlanRequestInput(input: ManualRequest): void {
  if (input.kind === 'free_classroom' && input.classrooms !== 1) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Free classroom plan includes exactly one classroom',
    });
  }

  if (input.kind === 'annual' && input.classrooms > MAX_SELF_SERVICE_CLASSROOMS) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Annual plan supports up to 25 classrooms',
    });
  }
}

async function assertEmailVerified(userId: string): Promise<void> {
  const user = await getUserEmailVerificationById(userId);

  if (!user) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'User not found' });
  }

  if (!user.emailVerified) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Email verification required before onboarding',
    });
  }
}

export async function createManualBillingRequest(
  input: ManualRequest,
  paidPlansOpen: boolean = PAID_PLANS_OPEN
): Promise<{
  requestId: string;
}> {
  assertClassroomCount(input.classrooms);
  if (input.kind === 'annual' && !paidPlansOpen) {
    throw refusal('PRECONDITION_FAILED', 'Annual plans are not open yet', 'paid_plans_closed');
  }
  const planKind = isPlanRequestKind(input.kind) ? input.kind : null;
  if (planKind !== null) {
    assertPlanRequestInput(input);
    await assertEmailVerified(input.userId);
  }

  const existingOrganization = await getExistingBillingOrganization(input.userId);

  if (input.kind === 'free_classroom' && existingOrganization) {
    const billing = await getOrganizationBillingStatus(existingOrganization.id);
    if (billing.hasActiveEntitlement) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'Organization already has an active plan',
      });
    }
  }

  const organizationName = existingOrganization?.name ?? input.organizationName;

  if (planKind !== null) {
    const [pending] = await db
      .select()
      .from(schema.cpBillingManualRequests)
      .where(
        and(
          eq(schema.cpBillingManualRequests.userId, input.userId),
          eq(schema.cpBillingManualRequests.status, 'pending'),
          inArray(schema.cpBillingManualRequests.kind, ['free_classroom', 'annual'])
        )
      )
      .limit(1);

    if (pending) {
      await db
        .update(schema.cpBillingManualRequests)
        .set({
          organizationId: existingOrganization?.id ?? null,
          organizationName,
          kind: input.kind,
          classrooms: input.classrooms,
          note: input.note ?? null,
          updatedAt: new Date(),
        })
        .where(eq(schema.cpBillingManualRequests.id, pending.id));

      return { requestId: pending.id };
    }
  }

  const requestId = generateId('bill_req');

  await db.insert(schema.cpBillingManualRequests).values({
    id: requestId,
    userId: input.userId,
    organizationId: existingOrganization?.id ?? null,
    organizationName,
    kind: input.kind,
    classrooms: input.classrooms,
    status: 'pending',
    note: input.note ?? null,
  });

  await recordBillingAuditEvent({
    organizationId: existingOrganization?.id ?? null,
    actorType: 'user',
    actorId: input.userId,
    action: 'manual-request.created',
    targetType: BILLING_AUDIT_TARGET_REQUEST,
    targetId: requestId,
    metadata: {
      kind: input.kind,
      classrooms: input.classrooms,
      note: input.note ?? null,
    },
  });

  if (planKind !== null) {
    const user = await getUserById(input.userId);
    if (user) {
      await sendNewBillingRequestEmail({
        kind: planKind,
        organizationName,
        userEmail: user.email,
        classrooms: input.classrooms,
        existingOrganization: existingOrganization !== null,
      });
    } else {
      logger.warn('Billing request notification skipped: user not found', {
        kind: planKind,
        requestId,
      });
    }
  }

  return { requestId };
}
