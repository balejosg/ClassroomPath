import { and, eq, inArray, sql } from 'drizzle-orm';

import { openpathDb, pushSubscriptions } from '../openpath.js';

// Owning module for push_subscriptions access. No notify pairing (F5).
// replaceSubscriptionByEndpoint preserves the pre-refactor delete-then-insert
// WITHOUT a transaction (plan F13(c)). Ownership (userId) is supplied by the
// calling service from its tenant/user context -- never derived here.

export type PushSubscriptionScope = 'own' | 'all' | 'groups';
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;
export type NewPushSubscription = typeof pushSubscriptions.$inferInsert;

export async function replaceSubscriptionByEndpoint(values: NewPushSubscription): Promise<void> {
  await openpathDb.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, values.endpoint));

  await openpathDb.insert(pushSubscriptions).values(values);
}

export async function getSubscriptionsByUserId(userId: string): Promise<PushSubscriptionRow[]> {
  return openpathDb.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
}

export async function getSubscriptionsForGroup(
  groupId: string,
  ownerUserId: string | null = null
): Promise<PushSubscriptionRow[]> {
  const condition = ownerUserId
    ? sql`(${pushSubscriptions.groupIds} @> ARRAY[${groupId}]::text[] OR (${pushSubscriptions.scope} = 'own' AND ${pushSubscriptions.userId} = ${ownerUserId}))`
    : sql`${pushSubscriptions.groupIds} @> ARRAY[${groupId}]::text[]`;

  return openpathDb.select().from(pushSubscriptions).where(condition);
}

export async function updateSubscriptionScopeOwnedBy(params: {
  userId: string;
  endpoint: string;
  scope: PushSubscriptionScope;
  groupIds: string[];
}): Promise<PushSubscriptionRow | undefined> {
  const [updated] = await openpathDb
    .update(pushSubscriptions)
    .set({
      scope: params.scope,
      groupIds: params.groupIds,
    })
    .where(
      and(
        eq(pushSubscriptions.userId, params.userId),
        eq(pushSubscriptions.endpoint, params.endpoint)
      )
    )
    .returning();

  return updated;
}

export async function appendGroupIdToAllScopeSubscriptionsForUsers(params: {
  userIds: readonly string[];
  groupId: string;
}): Promise<number> {
  const userIds = [...new Set(params.userIds.filter((userId) => userId.trim().length > 0))];
  if (userIds.length === 0) {
    return 0;
  }

  const updated = await openpathDb
    .update(pushSubscriptions)
    .set({
      groupIds: sql`CASE WHEN ${pushSubscriptions.groupIds} @> ARRAY[${params.groupId}]::text[] THEN ${pushSubscriptions.groupIds} ELSE array_append(${pushSubscriptions.groupIds}, ${params.groupId}::text) END`,
    })
    .where(and(eq(pushSubscriptions.scope, 'all'), inArray(pushSubscriptions.userId, userIds)))
    .returning({ id: pushSubscriptions.id });

  return updated.length;
}

export async function removeGroupIdFromAllSubscriptions(
  groupId: string,
  executor: Pick<typeof openpathDb, 'update'> = openpathDb
): Promise<number> {
  const updated = await executor
    .update(pushSubscriptions)
    .set({
      groupIds: sql`array_remove(${pushSubscriptions.groupIds}, ${groupId}::text)`,
    })
    .where(sql`${pushSubscriptions.groupIds} @> ARRAY[${groupId}]::text[]`)
    .returning({ id: pushSubscriptions.id });

  return updated.length;
}

export async function removeGroupIdFromSubscriptionsForUsers(
  groupId: string,
  userIds: readonly string[],
  executor: Pick<typeof openpathDb, 'update'> = openpathDb
): Promise<number> {
  const normalizedUserIds = [
    ...new Set(userIds.filter((userId) => typeof userId === 'string' && userId.length > 0)),
  ];
  if (normalizedUserIds.length === 0) return 0;
  const updated = await executor
    .update(pushSubscriptions)
    .set({
      groupIds: sql`array_remove(${pushSubscriptions.groupIds}, ${groupId}::text)`,
    })
    .where(
      and(
        sql`${pushSubscriptions.groupIds} @> ARRAY[${groupId}]::text[]`,
        inArray(pushSubscriptions.userId, normalizedUserIds)
      )
    )
    .returning({ id: pushSubscriptions.id });

  return updated.length;
}

export async function deleteAllSubscriptionsOwnedBy(userId: string): Promise<number> {
  const deleted = await openpathDb
    .delete(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .returning({ id: pushSubscriptions.id });

  return deleted.length;
}

export async function reconcileSubscriptionsForUserRoleChange(params: {
  userId: string;
  role: 'admin' | 'teacher';
  groupIds?: readonly string[];
}): Promise<void> {
  if (params.role === 'teacher') {
    const groupIds = [
      ...new Set((params.groupIds ?? []).map((groupId) => groupId.trim()).filter(Boolean)),
    ];

    if (groupIds.length === 0) {
      await deleteAllSubscriptionsOwnedBy(params.userId);
      return;
    }

    await openpathDb
      .update(pushSubscriptions)
      .set({ scope: 'groups', groupIds })
      .where(eq(pushSubscriptions.userId, params.userId));
    return;
  }

  await openpathDb
    .update(pushSubscriptions)
    .set({ scope: 'own', groupIds: [] })
    .where(and(eq(pushSubscriptions.userId, params.userId), eq(pushSubscriptions.scope, 'groups')));
}

export async function deleteSubscriptionOwnedBy(params: {
  userId: string;
  endpoint?: string;
  subscriptionId?: string;
}): Promise<Array<{ id: string }>> {
  const predicate = params.endpoint
    ? eq(pushSubscriptions.endpoint, params.endpoint)
    : eq(pushSubscriptions.id, params.subscriptionId ?? '');

  return openpathDb
    .delete(pushSubscriptions)
    .where(sql`${pushSubscriptions.userId} = ${params.userId} AND ${predicate}`)
    .returning({ id: pushSubscriptions.id });
}

export async function deleteSubscriptionByEndpoint(endpoint: string): Promise<void> {
  await openpathDb.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
}
