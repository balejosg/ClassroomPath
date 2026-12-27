import { TRPCError } from '@trpc/server';
import { and, eq } from 'drizzle-orm';

import { db } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import {
  clearExclusiveAccess,
  listDisplacedClassroomReservations,
  setExclusiveTeacherAndNotify,
  type DisplacedReservation,
} from '../../db/openpath-repos/classroom-exclusive-access.repo.js';
import { assertOrgClassroomAccess } from '../../lib/tenant-access.js';
import { refusal } from '../../lib/trpc-errors.js';

// Same rules, response and error texts as OpenPath's
// classroom-exclusive-access.service.ts, so the shared SPA works unchanged.
// Admin-only; the teacher must belong to the caller's organization.

export interface DisplacedReservationDto extends Omit<DisplacedReservation, 'startAt' | 'endAt'> {
  startAt: string | null;
  endAt: string | null;
}

export interface SetExclusiveTeacherResult {
  exclusiveAccess: boolean;
  exclusiveTeacherId: string | null;
  removedReservations: number;
}

function classroomNotFound(): TRPCError {
  return refusal('NOT_FOUND', 'Classroom not found', 'classroom_not_found');
}

async function assertTenantTeacher(organizationId: string, userId: string): Promise<void> {
  const [membership] = await db
    .select({ id: schema.cpMemberships.id })
    .from(schema.cpMemberships)
    .where(
      and(
        eq(schema.cpMemberships.organizationId, organizationId),
        eq(schema.cpMemberships.userId, userId),
        eq(schema.cpMemberships.role, 'teacher')
      )
    )
    .limit(1);

  if (!membership) {
    throw refusal('BAD_REQUEST', 'EXCLUSIVE_ACCESS_NOT_A_TEACHER', 'not_a_teacher');
  }
}

/** Reservations that giving the classroom to this teacher would delete. */
export async function previewExclusiveTeacherForTenant(params: {
  organizationId: string;
  classroomId: string;
  teacherId: string;
}): Promise<{ reservations: DisplacedReservationDto[] }> {
  const { organizationId, classroomId, teacherId } = params;
  await assertOrgClassroomAccess(organizationId, classroomId);
  await assertTenantTeacher(organizationId, teacherId);

  const reservations = await listDisplacedClassroomReservations({ classroomId, teacherId });
  return {
    reservations: reservations.map((reservation) => ({
      ...reservation,
      startAt: reservation.startAt?.toISOString() ?? null,
      endAt: reservation.endAt?.toISOString() ?? null,
    })),
  };
}

/** Gives the classroom to one teacher, or shares it again with `teacherId: null`. */
export async function setExclusiveTeacherForTenant(params: {
  organizationId: string;
  classroomId: string;
  teacherId: string | null;
  confirmedReservationIds: readonly string[];
}): Promise<SetExclusiveTeacherResult> {
  const { organizationId, classroomId, teacherId, confirmedReservationIds } = params;
  await assertOrgClassroomAccess(organizationId, classroomId);

  if (teacherId === null) {
    if (!(await clearExclusiveAccess(classroomId))) throw classroomNotFound();
    return { exclusiveAccess: false, exclusiveTeacherId: null, removedReservations: 0 };
  }

  await assertTenantTeacher(organizationId, teacherId);
  const result = await setExclusiveTeacherAndNotify({
    classroomId,
    teacherId,
    confirmedReservationIds,
  });

  if (result.status === 'not_found') throw classroomNotFound();
  if (result.status === 'unconfirmed_reservations') {
    throw refusal(
      'CONFLICT',
      'EXCLUSIVE_ACCESS_UNCONFIRMED_RESERVATIONS',
      'unconfirmed_reservations'
    );
  }
  return {
    exclusiveAccess: true,
    exclusiveTeacherId: teacherId,
    removedReservations: result.removedReservations,
  };
}
