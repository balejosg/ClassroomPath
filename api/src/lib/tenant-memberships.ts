import { TRPCError } from '@trpc/server';
import { and, eq } from 'drizzle-orm';

import { db, schema } from '../db/index.js';

export const SINGLE_ORG_MEMBERSHIP_MESSAGE =
  'Users must belong to a single organization before creating or accepting another membership';
export const AMBIGUOUS_TENANT_CONTEXT_MESSAGE =
  'Ambiguous tenant context: user belongs to multiple organizations';

export function getMembershipConflictMessage(membershipCount: number): string {
  return membershipCount > 1 ? AMBIGUOUS_TENANT_CONTEXT_MESSAGE : SINGLE_ORG_MEMBERSHIP_MESSAGE;
}

export function throwMembershipConflict(membershipCount: number): never {
  throw new TRPCError({
    code: 'CONFLICT',
    message: getMembershipConflictMessage(membershipCount),
  });
}

export async function listMembershipsForUser(
  userId: string
): Promise<Array<typeof schema.cpMemberships.$inferSelect>> {
  return db
    .select()
    .from(schema.cpMemberships)
    .where(eq(schema.cpMemberships.userId, userId))
    .limit(2);
}

export async function isOrganizationAdmin(
  userId: string,
  organizationId: string
): Promise<boolean> {
  const rows = await db
    .select({ role: schema.cpMemberships.role })
    .from(schema.cpMemberships)
    .where(
      and(
        eq(schema.cpMemberships.userId, userId),
        eq(schema.cpMemberships.organizationId, organizationId)
      )
    )
    .limit(1);

  return rows[0]?.role === 'admin';
}

export async function getSingleMembershipOrThrow(
  userId: string
): Promise<typeof schema.cpMemberships.$inferSelect | null> {
  const memberships = await listMembershipsForUser(userId);
  if (memberships.length > 1) {
    throwMembershipConflict(memberships.length);
  }

  return memberships[0] ?? null;
}

export async function membershipExists(params: {
  membershipId: string;
  userId: string;
  organizationId: string;
}): Promise<boolean> {
  const [membership] = await db
    .select({ id: schema.cpMemberships.id })
    .from(schema.cpMemberships)
    .where(
      and(
        eq(schema.cpMemberships.id, params.membershipId),
        eq(schema.cpMemberships.userId, params.userId),
        eq(schema.cpMemberships.organizationId, params.organizationId)
      )
    )
    .limit(1);

  return Boolean(membership);
}

export async function assertNoExistingMembershipOrThrow(userId: string): Promise<void> {
  const memberships = await listMembershipsForUser(userId);
  if (memberships.length > 0) {
    throwMembershipConflict(memberships.length);
  }
}
