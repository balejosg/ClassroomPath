import { TRPCError } from '@trpc/server';
import { and, desc, eq, sql } from 'drizzle-orm';

import { db } from '../db/index.js';
import * as schema from '../db/schema.js';
import {
  deleteGroupCascade,
  getGroupById,
  listGroupClassroomUsageRows,
} from '../db/openpath-repos/groups.repo.js';
import { notifyOpenPathGroupChanged } from '../db/openpath-repos/publish.js';
import { getOrgGroupLinkOrThrow, isOrgAdmin, requireTeacherOrAdmin } from '../lib/tenant-access.js';
import { getOrCreateOrganizationMutationOperation } from '../lib/organization-mutation-workflow/operations.js';
import { runDeleteMutationWorkflow } from '../lib/cross-system-workflow-engine.js';
import { getMutationResult } from '../lib/cross-system-mutations.js';
import { removeGroupFromTeacherRole } from './group-role-membership.service.js';

type GroupActor = {
  organizationId: string;
  userId: string;
  userRole?: string;
};

export type GroupUsageReason = 'default' | 'active' | 'schedule';

export interface GroupUsage {
  classroomId: string;
  classroomName: string;
  reasons: GroupUsageReason[];
}

export interface GroupDeletionStatus {
  canDelete: boolean;
  usages: GroupUsage[];
}

const USAGE_REASON_LABELS: Record<GroupUsageReason, string> = {
  default: 'default group',
  active: 'active group',
  schedule: 'schedule',
};

/**
 * Who created a tenant group. Every tenant group is created through the
 * `groups.create_group` cross-system mutation, whose ledger row records the
 * acting user and the created group id, so the ledger is the creation record.
 */
export async function findOrganizationGroupCreatorUserId(
  organizationId: string,
  groupId: string
): Promise<string | null> {
  const group = await getGroupById(groupId);
  if (group?.ownerUserId) {
    return group.ownerUserId;
  }

  const rows = await db
    .select({ userId: schema.cpMutationOperations.userId })
    .from(schema.cpMutationOperations)
    .where(
      and(
        eq(schema.cpMutationOperations.operationType, 'groups.create_group'),
        eq(schema.cpMutationOperations.organizationId, organizationId),
        sql`${schema.cpMutationOperations.result}->>'groupId' = ${groupId}`
      )
    )
    .orderBy(desc(schema.cpMutationOperations.createdAt))
    .limit(1);

  return rows[0]?.userId ?? null;
}

/**
 * Classrooms of the organization that still depend on the group: as default
 * group, as manually applied group, or through a weekly or unfinished one-off
 * schedule. Classrooms of other organizations are never reported.
 */
export async function getOrganizationGroupUsage(
  organizationId: string,
  groupId: string,
  now: Date = new Date()
): Promise<GroupUsage[]> {
  const orgClassrooms = await db
    .select({ classroomId: schema.cpOrganizationClassrooms.classroomId })
    .from(schema.cpOrganizationClassrooms)
    .where(eq(schema.cpOrganizationClassrooms.organizationId, organizationId));
  const classroomIds = orgClassrooms.map((row) => row.classroomId);

  const { assigned, scheduled } = await listGroupClassroomUsageRows(groupId, classroomIds, now);

  const byClassroom = new Map<string, GroupUsage>();
  const add = (
    row: { id: string; name: string; displayName: string },
    reason: GroupUsageReason
  ): void => {
    const existing = byClassroom.get(row.id);
    if (existing) {
      if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
      return;
    }
    byClassroom.set(row.id, {
      classroomId: row.id,
      classroomName: row.displayName || row.name,
      reasons: [reason],
    });
  };

  for (const row of assigned) {
    if (row.defaultGroupId === groupId) add(row, 'default');
    if (row.activeGroupId === groupId) add(row, 'active');
  }
  for (const row of scheduled) add(row, 'schedule');

  return [...byClassroom.values()].sort((a, b) => a.classroomName.localeCompare(b.classroomName));
}

export function describeGroupUsage(usages: readonly GroupUsage[]): string {
  const parts = usages.map(
    (usage) =>
      `${usage.classroomName} (${usage.reasons.map((reason) => USAGE_REASON_LABELS[reason]).join(', ')})`
  );
  return `The group is still used by these classrooms: ${parts.join('; ')}. Change the classroom group or remove the schedules first.`;
}

async function canActorDeleteGroup(params: GroupActor & { groupId: string }): Promise<boolean> {
  if (isOrgAdmin({ userRole: params.userRole })) return true;
  if (params.userRole !== 'teacher') return false;
  const creatorUserId = await findOrganizationGroupCreatorUserId(
    params.organizationId,
    params.groupId
  );
  return creatorUserId !== null && creatorUserId === params.userId;
}

export async function getOrganizationGroupDeletionStatus(
  params: GroupActor & { groupId: string }
): Promise<GroupDeletionStatus> {
  requireTeacherOrAdmin({ userRole: params.userRole });
  await getOrgGroupLinkOrThrow(params.organizationId, params.groupId);

  return {
    canDelete: await canActorDeleteGroup(params),
    usages: await getOrganizationGroupUsage(params.organizationId, params.groupId),
  };
}

export async function deleteOrganizationGroup(params: GroupActor & { groupId: string }) {
  requireTeacherOrAdmin({ userRole: params.userRole });
  await getOrgGroupLinkOrThrow(params.organizationId, params.groupId);

  if (!(await canActorDeleteGroup(params))) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only the group creator or an admin can delete this group',
    });
  }

  const usages = await getOrganizationGroupUsage(params.organizationId, params.groupId);
  if (usages.length > 0) {
    throw new TRPCError({ code: 'CONFLICT', message: describeGroupUsage(usages) });
  }

  const operation = await getOrCreateOrganizationMutationOperation({
    kind: 'groupDelete',
    organizationId: params.organizationId,
    userId: params.userId,
    groupId: params.groupId,
    userRole: params.userRole,
  });

  if (operation.status === 'completed') {
    return { success: true };
  }

  await runDeleteMutationWorkflow({
    operation,
    initialResult: getMutationResult<{ success: true; groupId: string }>(operation),
    initialState: {},
    metadata: operation.metadata as Record<string, unknown>,
    commitLocalDelete: async () => {
      await db
        .delete(schema.cpOrganizationGroups)
        .where(
          and(
            eq(schema.cpOrganizationGroups.organizationId, params.organizationId),
            eq(schema.cpOrganizationGroups.groupId, params.groupId)
          )
        );

      return {
        result: { success: true as const, groupId: params.groupId },
      };
    },
    completeDelete: async ({ result }) => {
      const stillReferenced = await db
        .select({ id: schema.cpOrganizationGroups.id })
        .from(schema.cpOrganizationGroups)
        .where(eq(schema.cpOrganizationGroups.groupId, params.groupId))
        .limit(1);

      if (stillReferenced.length === 0) {
        await deleteGroupCascade(params.groupId);

        if (params.userRole === 'teacher') {
          await removeGroupFromTeacherRole({ userId: params.userId, groupId: params.groupId });
        }

        await notifyOpenPathGroupChanged(params.groupId);
      }

      return {
        result: result ?? { success: true as const, groupId: params.groupId },
      };
    },
  });

  return { success: true };
}
