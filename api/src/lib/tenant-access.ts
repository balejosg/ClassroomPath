import { annotateRequestLog } from '../openpath/request-log.js';
import { TRPCError } from '@trpc/server';
import { and, eq, inArray } from 'drizzle-orm';

import { db } from '../db/index.js';
import * as schema from '../db/schema.js';
import { openpathDb, openpathSchema } from '../db/openpath.js';
import { filterClassroomIdsByExclusiveAccess } from '../db/openpath-repos/classroom-exclusive-access.repo.js';
import { getRolesByUserId } from '../db/openpath-repos/roles.repo.js';
import { refusal } from './trpc-errors.js';

export function isOrgAdmin(ctx: { userRole?: string }): boolean {
  return ctx.userRole === 'admin';
}

export function requireTeacherOrAdmin(ctx: { userRole?: string }): void {
  if (ctx.userRole !== 'admin' && ctx.userRole !== 'teacher') {
    throw refusal('FORBIDDEN', 'Teacher access required', 'role_not_allowed');
  }
}

export type OpenPathEnabledInput = number | boolean;

export function toOpenPathEnabledFlag(value: OpenPathEnabledInput): 0 | 1 {
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value === 1 ? 1 : 0;
}

export function isOpenPathGroupEnabled(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  return false;
}

export type GroupAccessLevel = 'view' | 'edit';

export async function getOrgGroupLinkOrThrow(
  organizationId: string,
  groupId: string
): Promise<{ id: string; visibility: string }> {
  const orgGroup = await db
    .select({
      id: schema.cpOrganizationGroups.id,
      visibility: schema.cpOrganizationGroups.visibility,
    })
    .from(schema.cpOrganizationGroups)
    .where(
      and(
        eq(schema.cpOrganizationGroups.organizationId, organizationId),
        eq(schema.cpOrganizationGroups.groupId, groupId)
      )
    )
    .limit(1);

  const row = orgGroup[0];
  if (!row) throw refusal('NOT_FOUND', 'Group not found or access denied', 'group_not_found');

  return row;
}

export async function assertOrgGroupAccess(organizationId: string, groupId: string): Promise<void> {
  await getOrgGroupLinkOrThrow(organizationId, groupId);
}

// The caller cannot tell the two causes apart; the log line can.
function classroomAccessDenied(reason: 'classroom_not_found' | 'classroom_exclusive'): TRPCError {
  return refusal('NOT_FOUND', 'Classroom not found or access denied', reason);
}

/**
 * Access check for anything a non-admin can reach: the organization link plus
 * exclusivity. A classroom exclusive to someone else looks like it is missing.
 */
export async function assertClassroomAccess(
  ctx: { organizationId?: string; userRole?: string; user: { sub: string } },
  classroomId: string
): Promise<void> {
  if (!ctx.organizationId) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Missing organizationId' });
  }
  await getOrgClassroomLinkOrThrow(ctx.organizationId, classroomId);

  const visible = await filterClassroomIdsByExclusiveAccess([classroomId], {
    userId: ctx.user.sub,
    admin: isOrgAdmin(ctx),
  });
  if (visible.length === 0) throw classroomAccessDenied('classroom_exclusive');
  annotateRequestLog({ 'openpath.classroom.id': classroomId });
}

/**
 * Organization link only, ignoring exclusivity: for admin-only paths. Anything a
 * non-admin can reach must use assertClassroomAccess.
 */
export async function assertOrgClassroomAccess(
  organizationId: string,
  classroomId: string
): Promise<void> {
  await getOrgClassroomLinkOrThrow(organizationId, classroomId);
  annotateRequestLog({ 'openpath.classroom.id': classroomId });
}

/**
 * Undo data comes back from the client, so the classrooms its rules are bound to must be
 * the organization's. Exclusivity is left out on purpose: whoever could delete the rule can
 * put it back, and the binding only decides when the rule ends.
 */
export async function assertRuleClassroomsInOrganization(
  organizationId: string | undefined,
  rules: readonly { boundClassroomId: string | null }[]
): Promise<void> {
  if (!organizationId) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Missing organizationId' });
  }
  for (const classroomId of new Set(rules.map((rule) => rule.boundClassroomId))) {
    if (classroomId !== null) {
      await getOrgClassroomLinkOrThrow(organizationId, classroomId);
    }
  }
}

export async function getOrgClassroomLinkOrThrow(
  organizationId: string,
  classroomId: string
): Promise<{ id: string }> {
  const orgClassroom = await db
    .select({ id: schema.cpOrganizationClassrooms.id })
    .from(schema.cpOrganizationClassrooms)
    .where(
      and(
        eq(schema.cpOrganizationClassrooms.organizationId, organizationId),
        eq(schema.cpOrganizationClassrooms.classroomId, classroomId)
      )
    )
    .limit(1);

  const row = orgClassroom[0];

  if (!row) throw classroomAccessDenied('classroom_not_found');

  return row;
}

export async function getTeacherGroupIdentifiers(userId: string, now?: Date): Promise<Set<string>> {
  const rows = await getRolesByUserId(userId, now);

  const identifiers = new Set<string>();
  for (const r of rows) {
    if (r.role !== 'teacher') continue;
    if (!Array.isArray(r.groupIds)) continue;
    for (const gid of r.groupIds) {
      if (typeof gid !== 'string') continue;
      const trimmed = gid.trim();
      if (trimmed) identifiers.add(trimmed);
    }
  }
  return identifiers;
}

export async function teacherCanUseGroup(params: {
  userId: string;
  groupId: string;
}): Promise<boolean> {
  const identifiers = await getTeacherGroupIdentifiers(params.userId);
  return identifiers.has(params.groupId);
}

export async function assertCanUseGroup(
  ctx: { organizationId?: string; userRole?: string; user: { sub: string } },
  groupId: string,
  opts?: { notTeacherMessage?: string; notAllowedMessage?: string }
): Promise<void> {
  await assertCanAccessGroup(ctx, groupId, 'edit', opts);

  const row = await openpathDb
    .select({ enabled: openpathSchema.whitelistGroups.enabled })
    .from(openpathSchema.whitelistGroups)
    .where(eq(openpathSchema.whitelistGroups.id, groupId))
    .limit(1);

  const enabledValue = row[0]?.enabled;
  const enabled = isOpenPathGroupEnabled(enabledValue);
  if (!enabled) {
    throw refusal('BAD_REQUEST', 'No puedes usar un grupo inactivo', 'group_inactive');
  }
}

export async function assertCanViewGroup(
  ctx: { organizationId?: string; userRole?: string; user: { sub: string } },
  groupId: string,
  opts?: { notTeacherMessage?: string; notAllowedMessage?: string }
): Promise<void> {
  await assertCanAccessGroup(ctx, groupId, 'view', opts);
}

export async function assertCanAccessGroup(
  ctx: { organizationId?: string; userRole?: string; user: { sub: string } },
  groupId: string,
  access: GroupAccessLevel,
  opts?: { notTeacherMessage?: string; notAllowedMessage?: string }
): Promise<void> {
  requireTeacherOrAdmin(ctx);
  const organizationId = ctx.organizationId;
  if (!organizationId) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Missing organizationId' });
  }

  const orgGroup = await getOrgGroupLinkOrThrow(organizationId, groupId);

  const granted = (): void => annotateRequestLog({ 'openpath.group.id': groupId });
  if (isOrgAdmin(ctx)) return granted();

  if (ctx.userRole !== 'teacher') {
    throw refusal(
      'FORBIDDEN',
      opts?.notTeacherMessage ?? 'Teacher access required',
      'role_not_allowed'
    );
  }

  if (access === 'view' && orgGroup.visibility === 'instance_public') return granted();

  const ok = await teacherCanUseGroup({ userId: ctx.user.sub, groupId });
  if (!ok) {
    throw refusal(
      'FORBIDDEN',
      opts?.notAllowedMessage ?? 'You can only use your assigned groups',
      'group_permission_denied'
    );
  }
  granted();
}

export async function getAccessibleTenantGroupIds(params: {
  organizationId: string;
  userRole?: string;
  userId: string;
}): Promise<string[]> {
  const orgGroups = await db
    .select({ groupId: schema.cpOrganizationGroups.groupId })
    .from(schema.cpOrganizationGroups)
    .where(eq(schema.cpOrganizationGroups.organizationId, params.organizationId));

  const groupIds = orgGroups.map((group) => group.groupId);
  if (groupIds.length === 0) return [];

  if (params.userRole === 'admin') return groupIds;
  if (params.userRole !== 'teacher') return [];

  const identifiers = await getTeacherGroupIdentifiers(params.userId);
  if (identifiers.size === 0) return [];

  const groups = await openpathDb
    .select({ id: openpathSchema.whitelistGroups.id })
    .from(openpathSchema.whitelistGroups)
    .where(inArray(openpathSchema.whitelistGroups.id, groupIds));

  return groups.filter((g) => identifiers.has(g.id)).map((g) => g.id);
}

export async function getOwnNotificationGroupIds(params: {
  organizationId: string;
  userRole?: string;
  userId: string;
}): Promise<string[]> {
  if (params.userRole !== 'admin') {
    return getAccessibleTenantGroupIds(params);
  }

  const orgGroups = await db
    .select({ groupId: schema.cpOrganizationGroups.groupId })
    .from(schema.cpOrganizationGroups)
    .where(eq(schema.cpOrganizationGroups.organizationId, params.organizationId));

  const groupIds = orgGroups.map((group) => group.groupId);
  if (groupIds.length === 0) return [];

  const ownedGroups = await openpathDb
    .select({ id: openpathSchema.whitelistGroups.id })
    .from(openpathSchema.whitelistGroups)
    .where(
      and(
        inArray(openpathSchema.whitelistGroups.id, groupIds),
        eq(openpathSchema.whitelistGroups.ownerUserId, params.userId)
      )
    );

  return ownedGroups.map((group) => group.id);
}
