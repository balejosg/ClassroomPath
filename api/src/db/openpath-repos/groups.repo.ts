import { and, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { nanoid } from 'nanoid';

import {
  classrooms,
  openpathDb,
  schedules,
  users,
  whitelistGroups,
  whitelistRules,
} from '../openpath.js';
import { notifyOpenPathGroupChanged } from './publish.js';
import { removeGroupIdFromAllSubscriptions } from './push-subscriptions.repo.js';
import { removeGroupFromAllRoles } from './roles.repo.js';

// Owning module for whitelist_groups writes (and the group display-name read
// helper folded in from lib/openpath-groups.ts).
// - updateGroupAndNotify: flavor A -- the UPDATE already stamps updatedAt, so
//   the pairing is a bare notify (not a publish/touch), exactly as
//   group-update.service.ts did. A vanished group returns undefined (no
//   notify) so the caller can raise a clean NOT_FOUND instead of the
//   pre-refactor TypeError (plan F13(b)).
// - createGroupWithRules / deleteGroupCascade: flavor B -- bare writes for the
//   cross-system ledger workflows (ADR 0001), which sequence publish/notify as
//   their own resumable step. Do NOT fold a publish in here; it would change
//   crash/resume semantics.

export type WhitelistGroupRow = typeof whitelistGroups.$inferSelect;
type WhitelistRuleRow = typeof whitelistRules.$inferSelect;
export type GroupRuleSeed = Pick<WhitelistRuleRow, 'type' | 'value' | 'comment'> &
  Partial<Pick<WhitelistRuleRow, 'enabled'>>;

export async function updateGroupAndNotify(
  groupId: string,
  set: { updatedAt: Date; displayName?: string; enabled?: number }
): Promise<WhitelistGroupRow | undefined> {
  const [updated] = await openpathDb
    .update(whitelistGroups)
    .set(set)
    .where(eq(whitelistGroups.id, groupId))
    .returning();

  if (!updated) {
    return undefined;
  }

  await notifyOpenPathGroupChanged(updated.id);
  return updated;
}

export async function createGroupWithRules(params: {
  name: string;
  displayName: string;
  enabled: 0 | 1;
  ownerUserId: string | null;
  rules: GroupRuleSeed[];
}): Promise<WhitelistGroupRow> {
  const groupId = nanoid();

  return openpathDb.transaction(async (tx) => {
    const [created] = await tx
      .insert(whitelistGroups)
      .values({
        id: groupId,
        name: params.name,
        displayName: params.displayName,
        enabled: params.enabled,
        ownerUserId: params.ownerUserId,
      })
      .returning();

    if (params.rules.length > 0) {
      await tx.insert(whitelistRules).values(
        params.rules.map((rule) => ({
          id: nanoid(),
          groupId: created.id,
          type: rule.type,
          value: rule.value,
          comment: rule.comment,
          enabled: rule.enabled ?? 1,
        }))
      );
    }

    return created;
  });
}

export async function deleteGroupCascade(groupId: string): Promise<void> {
  await openpathDb.transaction(async (tx) => {
    await removeGroupFromAllRoles(groupId, tx);
    await removeGroupIdFromAllSubscriptions(groupId, tx);
    await tx.delete(whitelistRules).where(eq(whitelistRules.groupId, groupId));
    await tx.delete(whitelistGroups).where(eq(whitelistGroups.id, groupId));
  });
}

export async function getGroupById(groupId: string): Promise<WhitelistGroupRow | undefined> {
  const rows = await openpathDb
    .select()
    .from(whitelistGroups)
    .where(eq(whitelistGroups.id, groupId))
    .limit(1);
  return rows[0];
}

export async function getGroupsByIds(groupIds: readonly string[]): Promise<WhitelistGroupRow[]> {
  if (groupIds.length === 0) {
    return [];
  }

  return openpathDb
    .select()
    .from(whitelistGroups)
    .where(inArray(whitelistGroups.id, [...groupIds]));
}

export async function getOwnerNamesByIds(userIds: readonly string[]): Promise<Map<string, string>> {
  const uniqueIds = [
    ...new Set(userIds.filter((userId) => typeof userId === 'string' && userId.trim().length > 0)),
  ];
  const map = new Map<string, string>();

  if (uniqueIds.length === 0) {
    return map;
  }

  const rows = await openpathDb
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, uniqueIds));

  for (const row of rows) {
    map.set(row.id, row.name);
  }

  return map;
}

export async function getGroupDisplayNamesByIds(
  groupIds: readonly string[]
): Promise<Map<string, string>> {
  const uniqueIds = [
    ...new Set(
      groupIds.filter((groupId) => typeof groupId === 'string' && groupId.trim().length > 0)
    ),
  ];
  const map = new Map<string, string>();

  if (uniqueIds.length === 0) {
    return map;
  }

  const rows = await openpathDb
    .select({
      id: whitelistGroups.id,
      name: whitelistGroups.name,
      displayName: whitelistGroups.displayName,
    })
    .from(whitelistGroups)
    .where(inArray(whitelistGroups.id, uniqueIds));

  for (const row of rows) {
    map.set(row.id, row.displayName?.trim() || row.name);
  }

  return map;
}

export interface GroupClassroomRow {
  id: string;
  name: string;
  displayName: string;
}

/**
 * Read model for "is this group still in use?": among `classroomIds`, the
 * classrooms that have the group as default/active group, and those with a
 * weekly or not-yet-finished one-off schedule for it.
 */
export async function listGroupClassroomUsageRows(
  groupId: string,
  classroomIds: readonly string[],
  now: Date
): Promise<{
  assigned: (GroupClassroomRow & { defaultGroupId: string | null; activeGroupId: string | null })[];
  scheduled: GroupClassroomRow[];
}> {
  if (classroomIds.length === 0) {
    return { assigned: [], scheduled: [] };
  }

  const assigned = await openpathDb
    .select({
      id: classrooms.id,
      name: classrooms.name,
      displayName: classrooms.displayName,
      defaultGroupId: classrooms.defaultGroupId,
      activeGroupId: classrooms.activeGroupId,
    })
    .from(classrooms)
    .where(
      and(
        inArray(classrooms.id, [...classroomIds]),
        or(eq(classrooms.defaultGroupId, groupId), eq(classrooms.activeGroupId, groupId))
      )
    );

  const scheduled = await openpathDb
    .select({ id: classrooms.id, name: classrooms.name, displayName: classrooms.displayName })
    .from(schedules)
    .innerJoin(classrooms, eq(schedules.classroomId, classrooms.id))
    .where(
      and(
        eq(schedules.groupId, groupId),
        inArray(classrooms.id, [...classroomIds]),
        or(isNull(schedules.endAt), gt(schedules.endAt, now))
      )
    );

  return { assigned, scheduled };
}
