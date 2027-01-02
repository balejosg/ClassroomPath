import { asc, eq, and, inArray } from 'drizzle-orm';

import { db } from '../db/index.js';
import * as schema from '../db/schema.js';
import { detachExclusiveTeacherFromClassrooms } from '../db/openpath-repos/classroom-exclusive-access.repo.js';
import { generateId } from '../lib/id.js';
import { refusal } from '../lib/trpc-errors.js';
import { throwConflictOnUniqueViolation } from '../lib/pg-errors.js';
import {
  SINGLE_ORG_MEMBERSHIP_MESSAGE,
  throwMembershipConflict,
} from '../lib/tenant-memberships.js';

export async function acceptOrganizationInvitation(params: {
  invitationId: string;
  organizationId: string;
  userId: string;
  invitedBy: string;
  role: 'admin' | 'teacher';
}): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const existingMemberships = await tx
        .select({
          id: schema.cpMemberships.id,
          organizationId: schema.cpMemberships.organizationId,
        })
        .from(schema.cpMemberships)
        .where(eq(schema.cpMemberships.userId, params.userId))
        .limit(2);

      if (existingMemberships.length > 1) {
        throwMembershipConflict(existingMemberships.length);
      }

      const currentMembership = existingMemberships[0] ?? null;

      const organizationIds = [
        ...new Set([
          params.organizationId,
          ...(currentMembership ? [currentMembership.organizationId] : []),
        ]),
      ].sort();
      const lockedOrganizations = await tx
        .select({ id: schema.cpOrganizations.id })
        .from(schema.cpOrganizations)
        .where(inArray(schema.cpOrganizations.id, organizationIds))
        .orderBy(asc(schema.cpOrganizations.id))
        .for('key share');
      if (!lockedOrganizations.some((row) => row.id === params.organizationId)) {
        throw refusal('NOT_FOUND', 'Organization not found', 'organization_not_found');
      }

      if (currentMembership?.organizationId === params.organizationId) {
        await tx
          .delete(schema.cpInvitations)
          .where(
            and(
              eq(schema.cpInvitations.id, params.invitationId),
              eq(schema.cpInvitations.organizationId, params.organizationId)
            )
          );
        return;
      }

      if (currentMembership) {
        await tx
          .delete(schema.cpMemberships)
          .where(eq(schema.cpMemberships.id, currentMembership.id));
        // Leaving an organization gives up its exclusive classrooms, which stay closed.
        await detachExclusiveTeacherFromClassrooms(params.userId, tx);
      }

      await tx.delete(schema.cpUserStatus).where(eq(schema.cpUserStatus.userId, params.userId));

      await tx.insert(schema.cpMemberships).values({
        id: generateId('mem'),
        userId: params.userId,
        organizationId: params.organizationId,
        role: params.role,
        invitedBy: params.invitedBy,
      });

      await tx
        .delete(schema.cpInvitations)
        .where(
          and(
            eq(schema.cpInvitations.id, params.invitationId),
            eq(schema.cpInvitations.organizationId, params.organizationId)
          )
        );
    });
  } catch (error) {
    throwConflictOnUniqueViolation(error, SINGLE_ORG_MEMBERSHIP_MESSAGE);
    throw error;
  }
}
