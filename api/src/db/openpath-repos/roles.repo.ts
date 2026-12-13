import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';

import { openpathDb, roleGroups, roles } from '../openpath.js';

// Owning module for roles-table writes (statements moved verbatim from
// lib/openpath-roles.ts and services/group-role-membership.service.ts).
// No notify pairing (F5). Tenant scoping stays with the callers -- the
// tenant-service-guard exemptions for the calling leaves document that
// contract; this module must never import lib/tenant-access.

export type RoleRow = typeof roles.$inferSelect;
export type OpenPathDbExecutor = Pick<typeof openpathDb, 'select' | 'insert' | 'update' | 'delete'>;

export function isRoleActive(role: Pick<RoleRow, 'expiresAt'>, now: Date = new Date()): boolean {
  return role.expiresAt === null || role.expiresAt.getTime() > now.getTime();
}

function activeRoleCondition(now: Date) {
  return or(isNull(roles.expiresAt), gt(roles.expiresAt, now));
}

function normalizeGroupIds(groupIds: readonly string[]): string[] {
  return [...new Set(groupIds.map((groupId) => groupId.trim()).filter(Boolean))];
}

async function syncRoleGroups(
  roleId: string,
  groupIds: readonly string[],
  executor: OpenPathDbExecutor
): Promise<string[]> {
  const normalized = normalizeGroupIds(groupIds);
  await executor.delete(roleGroups).where(eq(roleGroups.roleId, roleId));

  if (normalized.length > 0) {
    await executor
      .insert(roleGroups)
      .values(normalized.map((groupId) => ({ roleId, groupId })))
      .onConflictDoNothing();
  }

  return normalized;
}

async function hydrateRolesWithGroups(
  roleRows: RoleRow[],
  executor: OpenPathDbExecutor = openpathDb
): Promise<RoleRow[]> {
  if (roleRows.length === 0) {
    return [];
  }

  const roleIds = roleRows.map((row) => row.id);
  const memberships = await executor
    .select({
      roleId: roleGroups.roleId,
      groupId: roleGroups.groupId,
    })
    .from(roleGroups)
    .where(inArray(roleGroups.roleId, roleIds))
    .orderBy(asc(roleGroups.createdAt), asc(roleGroups.groupId));

  const groupsByRoleId = new Map<string, string[]>();
  for (const membership of memberships) {
    const existing = groupsByRoleId.get(membership.roleId);
    if (existing) {
      existing.push(membership.groupId);
    } else {
      groupsByRoleId.set(membership.roleId, [membership.groupId]);
    }
  }

  return roleRows.map((row) => ({
    ...row,
    groupIds: groupsByRoleId.get(row.id) ?? [],
  }));
}

export async function getRolesByUserId(userId: string, now: Date = new Date()): Promise<RoleRow[]> {
  const rows = await openpathDb
    .select()
    .from(roles)
    .where(and(eq(roles.userId, userId), activeRoleCondition(now)));
  return hydrateRolesWithGroups(rows);
}

export async function getRoleByUserId(
  userId: string,
  now: Date = new Date()
): Promise<RoleRow | undefined> {
  const existing = await openpathDb
    .select()
    .from(roles)
    .where(and(eq(roles.userId, userId), activeRoleCondition(now)))
    .limit(1);
  const [hydrated] = await hydrateRolesWithGroups(existing);
  return hydrated;
}

/**
 * Unfiltered read of the stored role row for a user, regardless of `expiresAt`.
 * Reserved exclusively for synchronization / upsert flows that must avoid
 * violating `roles_user_id_key` when an expired row already exists.
 */
export async function getStoredRoleByUserId(userId: string): Promise<RoleRow | undefined> {
  const existing = await openpathDb.select().from(roles).where(eq(roles.userId, userId)).limit(1);
  const [hydrated] = await hydrateRolesWithGroups(existing);
  return hydrated;
}

export async function getRolesByUserIds(
  userIds: readonly string[],
  now: Date = new Date()
): Promise<RoleRow[]> {
  if (userIds.length === 0) {
    return [];
  }
  const rows = await openpathDb
    .select()
    .from(roles)
    .where(and(inArray(roles.userId, [...userIds]), activeRoleCondition(now)));
  return hydrateRolesWithGroups(rows);
}

export async function hasExpiredRoleForUser(
  userId: string,
  now: Date = new Date()
): Promise<boolean> {
  const expired = await openpathDb
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.userId, userId), isNotNull(roles.expiresAt), lte(roles.expiresAt, now)))
    .limit(1);
  return expired.length > 0;
}

export async function deleteRolesByUserId(userId: string): Promise<void> {
  await openpathDb.delete(roles).where(eq(roles.userId, userId));
}

export async function insertRole(values: {
  id: string;
  userId: string;
  role: string;
  groupIds: string[];
  createdBy: string;
  expiresAt?: Date | null;
}): Promise<void> {
  const normalizedGroupIds = normalizeGroupIds(values.groupIds);
  await openpathDb.transaction(async (tx) => {
    await tx.insert(roles).values({
      ...values,
      groupIds: normalizedGroupIds,
    });
    await syncRoleGroups(values.id, normalizedGroupIds, tx);
  });
}

export async function updateRoleByUserIdReturning(
  userId: string,
  set: { role: string; groupIds: string[]; expiresAt?: Date | null }
): Promise<RoleRow> {
  const normalizedGroupIds = normalizeGroupIds(set.groupIds);
  return openpathDb.transaction(async (tx) => {
    const [updated] = await tx
      .update(roles)
      .set({
        ...set,
        groupIds: normalizedGroupIds,
      })
      .where(eq(roles.userId, userId))
      .returning();

    if (updated) {
      await syncRoleGroups(updated.id, normalizedGroupIds, tx);
      return { ...updated, groupIds: normalizedGroupIds };
    }

    return updated;
  });
}

export async function addGroupToTeacherRole(params: {
  userId: string;
  groupId: string;
  createdBy: string;
  now?: Date;
}): Promise<void> {
  const now = params.now ?? new Date();
  await openpathDb.transaction(async (tx) => {
    const existingRoles = await tx.select().from(roles).where(eq(roles.userId, params.userId));

    if (existingRoles.some((row) => !isRoleActive(row, now))) {
      throw new Error('Cannot add group to expired role');
    }

    const hydratedRoles = await hydrateRolesWithGroups(existingRoles, tx);
    const teacherRole = hydratedRoles.find((role) => role.role === 'teacher');

    if (!teacherRole) {
      const roleId = nanoid();
      const nextGroupIds = normalizeGroupIds([params.groupId]);
      await tx.insert(roles).values({
        id: roleId,
        userId: params.userId,
        role: 'teacher',
        groupIds: nextGroupIds,
        createdBy: params.createdBy,
      });
      await syncRoleGroups(roleId, nextGroupIds, tx);
      return;
    }

    const current = Array.isArray(teacherRole.groupIds) ? teacherRole.groupIds : [];
    const next = normalizeGroupIds([...current, params.groupId]);
    await tx
      .update(roles)
      .set({ groupIds: next as unknown as string[] })
      .where(eq(roles.id, teacherRole.id));
    await syncRoleGroups(teacherRole.id, next, tx);
  });
}

export async function removeGroupFromTeacherRole(params: {
  userId: string;
  groupId: string;
}): Promise<void> {
  await openpathDb.transaction(async (tx) => {
    const existingRoles = await tx.select().from(roles).where(eq(roles.userId, params.userId));
    const hydratedRoles = await hydrateRolesWithGroups(existingRoles, tx);
    const teacherRole = hydratedRoles.find((role) => role.role === 'teacher');
    if (!teacherRole || !Array.isArray(teacherRole.groupIds)) return;

    const next = teacherRole.groupIds.filter((groupId) => groupId !== params.groupId);
    await tx
      .update(roles)
      .set({ groupIds: next as unknown as string[] })
      .where(eq(roles.id, teacherRole.id));
    await syncRoleGroups(teacherRole.id, next, tx);
  });
}

export async function removeGroupFromAllRoles(
  groupId: string,
  tx?: OpenPathDbExecutor
): Promise<number> {
  const execute = async (executor: OpenPathDbExecutor): Promise<number> => {
    const [joinMatches, arrayMatches] = await Promise.all([
      executor
        .select({ roleId: roleGroups.roleId })
        .from(roleGroups)
        .where(eq(roleGroups.groupId, groupId)),
      executor
        .select({ id: roles.id })
        .from(roles)
        .where(sql`${roles.groupIds} @> ARRAY[${groupId}]::text[]`),
    ]);

    const affectedRoleIds = [
      ...new Set([...joinMatches.map((row) => row.roleId), ...arrayMatches.map((row) => row.id)]),
    ];

    if (affectedRoleIds.length === 0) {
      return 0;
    }

    await executor.delete(roleGroups).where(eq(roleGroups.groupId, groupId));

    const affectedRoles = await executor
      .select()
      .from(roles)
      .where(inArray(roles.id, affectedRoleIds));

    let updatedCount = 0;
    for (const role of affectedRoles) {
      const nextGroups = (role.groupIds ?? []).filter((candidate: string) => candidate !== groupId);
      await executor.update(roles).set({ groupIds: nextGroups }).where(eq(roles.id, role.id));
      updatedCount++;
    }

    return updatedCount;
  };

  if (tx) {
    return execute(tx);
  }

  return openpathDb.transaction(async (innerTx) => execute(innerTx));
}
