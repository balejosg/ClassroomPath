import { and, asc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { TRPCError } from '@trpc/server';

import { db, schema } from '../../db/index.js';
import {
  applyOpenPathAccountDeletion,
  deleteFinishedOneOffSchedulesForTeacher,
  listTeacherScheduleClassroomIds,
  lockOpenPathUserForDeletion,
  reassignOrDeleteTeacherSchedules,
} from '../../db/openpath-repos/account-deletion.repo.js';
import { isPlatformAdminEmail } from '../billing/billing-utils.js';
import { LAST_ADMIN_CONFLICT_MESSAGE } from '../organization-user-helpers.js';
import { refusal } from '../../lib/trpc-errors.js';
import { recordUserDeletedAuditEvent } from '../audit.service.js';

type AccountDeletionTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface DeleteUserAccountParams {
  userId: string;
  organizationId?: string | null;
  actedBy?: string | null;
  now?: Date;
}

export interface DeleteUserAccountResult {
  deleted: boolean;
  role: string | null;
}

async function resolveScheduleTransferee(
  tx: AccountDeletionTransaction,
  params: {
    userId: string;
    organizationId: string | null;
    actedBy: string | null;
  }
): Promise<string | null> {
  if (!params.actedBy) return null;
  if (params.actedBy !== params.userId) return params.actedBy;
  if (!params.organizationId) return null;

  const [oldestAdmin] = await tx
    .select({ userId: schema.cpMemberships.userId })
    .from(schema.cpMemberships)
    .where(
      and(
        eq(schema.cpMemberships.organizationId, params.organizationId),
        eq(schema.cpMemberships.role, 'admin'),
        ne(schema.cpMemberships.userId, params.userId)
      )
    )
    .orderBy(asc(schema.cpMemberships.createdAt), asc(schema.cpMemberships.id))
    .limit(1);

  return oldestAdmin?.userId ?? null;
}

async function buildScheduleTargets(
  tx: AccountDeletionTransaction,
  params: {
    userId: string;
    organizationId: string | null;
    deletingOrganizationTarget: string | null;
  }
): Promise<Map<string, string | null>> {
  const targets = new Map<string, string | null>();
  const classroomIds = await listTeacherScheduleClassroomIds(tx, params.userId);
  if (classroomIds.length === 0) return targets;

  const links = await tx
    .select({
      classroomId: schema.cpOrganizationClassrooms.classroomId,
      organizationId: schema.cpOrganizationClassrooms.organizationId,
    })
    .from(schema.cpOrganizationClassrooms)
    .where(inArray(schema.cpOrganizationClassrooms.classroomId, classroomIds));

  const organizationByClassroom = new Map<string, string>();
  for (const link of links) {
    if (
      !organizationByClassroom.has(link.classroomId) ||
      link.organizationId === params.organizationId
    ) {
      organizationByClassroom.set(link.classroomId, link.organizationId);
    }
  }

  const otherOrganizationIds = [
    ...new Set(
      classroomIds
        .map((classroomId) => organizationByClassroom.get(classroomId))
        .filter(
          (organizationId): organizationId is string =>
            typeof organizationId === 'string' &&
            organizationId.length > 0 &&
            organizationId !== params.organizationId
        )
    ),
  ];

  const oldestAdminByOrganization = new Map<string, string>();
  if (otherOrganizationIds.length > 0) {
    const adminRows = await tx
      .select({
        organizationId: schema.cpMemberships.organizationId,
        userId: schema.cpMemberships.userId,
      })
      .from(schema.cpMemberships)
      .where(
        and(
          inArray(schema.cpMemberships.organizationId, otherOrganizationIds),
          eq(schema.cpMemberships.role, 'admin'),
          ne(schema.cpMemberships.userId, params.userId)
        )
      )
      .orderBy(asc(schema.cpMemberships.createdAt), asc(schema.cpMemberships.id));
    for (const row of adminRows) {
      if (!oldestAdminByOrganization.has(row.organizationId)) {
        oldestAdminByOrganization.set(row.organizationId, row.userId);
      }
    }
  }

  for (const classroomId of classroomIds) {
    const classroomOrganizationId = organizationByClassroom.get(classroomId) ?? null;
    if (params.organizationId && classroomOrganizationId === params.organizationId) {
      targets.set(classroomId, params.deletingOrganizationTarget);
    } else if (classroomOrganizationId) {
      targets.set(classroomId, oldestAdminByOrganization.get(classroomOrganizationId) ?? null);
    } else {
      targets.set(classroomId, null);
    }
  }

  return targets;
}

/**
 * Deletes one account and every row that points to it inside the caller's
 * transaction. The caller must pass a transaction so either all changes commit
 * or none do.
 */
export async function deleteUserAccountInTransaction(
  tx: AccountDeletionTransaction,
  params: DeleteUserAccountParams
): Promise<DeleteUserAccountResult> {
  const now = params.now ?? new Date();

  let lockedMemberships: Array<{
    id: string;
    userId: string;
    organizationId: string;
    role: string;
  }> = [];
  let lockedOrganizationId: string | null = null;

  if (params.organizationId) {
    const [organization] = await tx
      .select({ id: schema.cpOrganizations.id })
      .from(schema.cpOrganizations)
      .where(eq(schema.cpOrganizations.id, params.organizationId))
      .for('share')
      .limit(1);
    lockedOrganizationId = organization?.id ?? null;

    lockedMemberships = await tx
      .select({
        id: schema.cpMemberships.id,
        userId: schema.cpMemberships.userId,
        organizationId: schema.cpMemberships.organizationId,
        role: schema.cpMemberships.role,
      })
      .from(schema.cpMemberships)
      .where(
        and(
          eq(schema.cpMemberships.organizationId, params.organizationId),
          or(eq(schema.cpMemberships.userId, params.userId), eq(schema.cpMemberships.role, 'admin'))
        )
      )
      .orderBy(asc(schema.cpMemberships.userId), asc(schema.cpMemberships.id))
      .for('update');
  } else {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const [initialMembership] = await tx
        .select({ organizationId: schema.cpMemberships.organizationId })
        .from(schema.cpMemberships)
        .where(eq(schema.cpMemberships.userId, params.userId))
        .limit(1);
      if (!initialMembership) {
        lockedMemberships = [];
        lockedOrganizationId = null;
        break;
      }

      const [organization] = await tx
        .select({ id: schema.cpOrganizations.id })
        .from(schema.cpOrganizations)
        .where(eq(schema.cpOrganizations.id, initialMembership.organizationId))
        .for('share')
        .limit(1);
      lockedOrganizationId = organization?.id ?? null;

      const membershipRows = await tx
        .select({
          id: schema.cpMemberships.id,
          userId: schema.cpMemberships.userId,
          organizationId: schema.cpMemberships.organizationId,
          role: schema.cpMemberships.role,
        })
        .from(schema.cpMemberships)
        .where(eq(schema.cpMemberships.userId, params.userId))
        .orderBy(asc(schema.cpMemberships.userId), asc(schema.cpMemberships.id))
        .for('update');
      if (membershipRows.length === 0) {
        lockedMemberships = [];
        break;
      }

      const currentOrganizationId = membershipRows[0]!.organizationId;
      if (currentOrganizationId === initialMembership.organizationId) {
        lockedMemberships = membershipRows;
        break;
      }

      const [newOrganization] = await tx
        .select({ id: schema.cpOrganizations.id })
        .from(schema.cpOrganizations)
        .where(eq(schema.cpOrganizations.id, currentOrganizationId))
        .for('share')
        .limit(1);
      if (!newOrganization) {
        lockedMemberships = membershipRows;
        lockedOrganizationId = null;
        break;
      }
      lockedOrganizationId = newOrganization.id;
      lockedMemberships = membershipRows;
      break;
    }
  }

  const user = await lockOpenPathUserForDeletion(tx, params.userId);

  if (!user) {
    return { deleted: false, role: null };
  }

  if (isPlatformAdminEmail(user.email)) {
    throw refusal(
      'FORBIDDEN',
      'Platform administrator accounts cannot be deleted',
      'platform_admin_not_deletable'
    );
  }

  let membership: { organizationId: string; role: string } | null = null;
  if (params.organizationId) {
    const currentMembership =
      lockedMemberships.find(
        (row) => row.userId === user.id && row.organizationId === params.organizationId
      ) ?? null;
    if (!currentMembership) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'User not found or access denied',
      });
    }
    if (currentMembership.role === 'admin') {
      const adminCount = lockedMemberships.filter(
        (row) => row.organizationId === params.organizationId && row.role === 'admin'
      ).length;
      if (adminCount <= 1) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: LAST_ADMIN_CONFLICT_MESSAGE,
        });
      }
    }
    membership = {
      organizationId: currentMembership.organizationId,
      role: currentMembership.role,
    };
  } else {
    const currentMembership =
      lockedMemberships.find((row) => row.userId === user.id) ?? lockedMemberships[0] ?? null;
    membership = currentMembership
      ? { organizationId: currentMembership.organizationId, role: currentMembership.role }
      : null;
  }

  const organizationId = params.organizationId ?? membership?.organizationId ?? null;
  const role = membership?.role ?? null;
  const transferSchedulesTo = await resolveScheduleTransferee(tx, {
    userId: user.id,
    organizationId,
    actedBy: params.actedBy ?? null,
  });

  await deleteFinishedOneOffSchedulesForTeacher(tx, {
    teacherId: user.id,
    now,
  });
  const targetByClassroom = await buildScheduleTargets(tx, {
    userId: user.id,
    organizationId,
    deletingOrganizationTarget: transferSchedulesTo,
  });
  await reassignOrDeleteTeacherSchedules(tx, {
    teacherId: user.id,
    targetByClassroom,
    now,
  });

  const orgGroups = organizationId
    ? await tx
        .select({ groupId: schema.cpOrganizationGroups.groupId })
        .from(schema.cpOrganizationGroups)
        .where(eq(schema.cpOrganizationGroups.organizationId, organizationId))
    : [];
  const orgClassrooms = organizationId
    ? await tx
        .select({ classroomId: schema.cpOrganizationClassrooms.classroomId })
        .from(schema.cpOrganizationClassrooms)
        .where(eq(schema.cpOrganizationClassrooms.organizationId, organizationId))
    : [];

  const { deleted } = await applyOpenPathAccountDeletion(tx, {
    user,
    organizationGroupIds: orgGroups.map((row) => row.groupId),
    organizationClassroomIds: orgClassrooms.map((row) => row.classroomId),
    now,
  });

  await tx.execute(sql`
    UPDATE cp_audit_events
    SET metadata = (metadata - 'email') - 'name'
    WHERE (target_type = 'user' AND target_id = ${user.id})
       OR lower(metadata ->> 'email') = lower(${user.email})
  `);

  if (organizationId) {
    await tx.execute(sql`
      DELETE FROM cp_invitations
      WHERE lower(email) = lower(${user.email})
        AND (organization_id = ${organizationId} OR expires_at <= ${now})
    `);
  } else {
    await tx.execute(sql`
      DELETE FROM cp_invitations
      WHERE lower(email) = lower(${user.email})
        AND expires_at <= ${now}
    `);
  }

  await tx.delete(schema.cpMemberships).where(eq(schema.cpMemberships.userId, user.id));
  await tx.delete(schema.cpUserStatus).where(eq(schema.cpUserStatus.userId, user.id));
  await tx.delete(schema.cpTermsAcceptance).where(eq(schema.cpTermsAcceptance.userId, user.id));

  if (deleted && organizationId && role && params.actedBy) {
    await recordUserDeletedAuditEvent(
      {
        organizationId,
        actorUserId: params.actedBy,
        userId: user.id,
        role,
      },
      tx
    );
  }

  return { deleted, role };
}

export async function deleteUserAccount(
  params: DeleteUserAccountParams
): Promise<DeleteUserAccountResult> {
  return db.transaction((tx) => deleteUserAccountInTransaction(tx, params));
}
