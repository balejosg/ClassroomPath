import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { nanoid } from 'nanoid';

import {
  cleanRuleValueForType,
  validateRuleValue,
  type RuleType,
} from '../../openpath/rules-validation.js';
import { openpathDb, whitelistRules } from '../openpath.js';
import {
  applyWhitelistApproval,
  getRequestAccesses,
  restoreDeletedRules,
  restoreRequestAccess,
  revokeRequestAccess,
  ruleReachesHost,
  setRequestAccessDuration,
  toDeletedRule,
  WhitelistRuleError,
  type ApplyWhitelistApprovalResult,
  type DbExecutor,
  type TemporaryApprovalBounds,
} from '../../openpath/domain-db.js';
import type {
  DeletedRule,
  RequestAccess,
  RequestAccessUndo,
  RevokeAccessMode,
} from '../../openpath/domain.js';
import { publishWhitelistGroupChanged, publishWhitelistGroupsChanged } from './publish.js';

// Owning module for all whitelist_rules writes. Every method that changes
// agent-visible rule content performs its mandatory publish (group updated_at
// touch + pg_notify) itself, with the same conditions the call sites used to
// hand-roll: created / insertedCount>0 / valueChanged / deleted. Tenant
// scoping stays in the calling services (ADR 0003) -- this module never sees
// an organizationId.

export { ruleReachesHost, WhitelistRuleError };

export type WhitelistRuleRow = typeof whitelistRules.$inferSelect;
export type WhitelistRuleSeed = Pick<WhitelistRuleRow, 'type' | 'value' | 'comment' | 'enabled'>;

export type WhitelistRuleRepoErrorCode = 'BAD_REQUEST' | 'NOT_FOUND' | 'CONFLICT';

export class WhitelistRuleRepoError extends Error {
  readonly code: WhitelistRuleRepoErrorCode;

  constructor(code: WhitelistRuleRepoErrorCode, message: string) {
    super(message);
    this.name = 'WhitelistRuleRepoError';
    this.code = code;
  }
}

function normalizeAndValidateRuleValue(value: string, type: RuleType): string {
  const cleaned = cleanRuleValueForType(value, type);
  if (!cleaned) {
    throw new WhitelistRuleRepoError('BAD_REQUEST', 'Value cannot be empty');
  }

  const validation = validateRuleValue(cleaned, type);
  if (!validation.valid) {
    throw new WhitelistRuleRepoError(
      'BAD_REQUEST',
      validation.error ?? 'Invalid rule value format'
    );
  }

  return cleaned;
}

function isUniqueViolationError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const pgError = error as { code?: unknown; cause?: unknown };
  if (pgError.code === '23505') {
    return true;
  }
  if (typeof pgError.cause === 'object' && pgError.cause !== null) {
    return (pgError.cause as { code?: unknown }).code === '23505';
  }
  return false;
}

export async function createOrReuseRuleAndPublish(input: {
  groupId: string;
  type: WhitelistRuleRow['type'];
  value: string;
  comment?: string;
}): Promise<{ row: WhitelistRuleRow | undefined; created: boolean }> {
  const normalizedValue = normalizeAndValidateRuleValue(input.value, input.type as RuleType);

  const insertResult = await openpathDb
    .insert(whitelistRules)
    .values({
      id: nanoid(),
      groupId: input.groupId,
      type: input.type,
      value: normalizedValue,
      comment: input.comment,
    })
    .onConflictDoNothing({
      target: [whitelistRules.groupId, whitelistRules.type, whitelistRules.value],
    })
    .returning();

  if (insertResult.length > 0) {
    await publishWhitelistGroupChanged(input.groupId);
    return { row: insertResult[0], created: true };
  }

  const existingRule = await openpathDb
    .select()
    .from(whitelistRules)
    .where(
      and(
        eq(whitelistRules.groupId, input.groupId),
        eq(whitelistRules.type, input.type),
        eq(whitelistRules.value, normalizedValue)
      )
    )
    .limit(1);

  return { row: existingRule[0], created: false };
}

export async function bulkCreateRulesAndPublish(params: {
  groupId: string;
  type: WhitelistRuleRow['type'];
  values: string[];
}): Promise<number> {
  if (params.values.length === 0) {
    return 0;
  }

  const cleanedValues = params.values.map((value) =>
    normalizeAndValidateRuleValue(value, params.type as RuleType)
  );
  const uniqueValues = [...new Set(cleanedValues)];

  const insertedRules = await openpathDb
    .insert(whitelistRules)
    .values(
      uniqueValues.map((value) => ({
        id: nanoid(),
        groupId: params.groupId,
        type: params.type,
        value,
      }))
    )
    .onConflictDoNothing({
      target: [whitelistRules.groupId, whitelistRules.type, whitelistRules.value],
    })
    .returning();

  if (insertedRules.length > 0) {
    await publishWhitelistGroupChanged(params.groupId);
  }

  return insertedRules.length;
}

export async function updateRuleAndPublish(params: {
  id: string;
  groupId: string;
  value?: string;
  comment?: string | null;
}): Promise<{ row: WhitelistRuleRow; valueChanged: boolean }> {
  const [existing] = await openpathDb
    .select()
    .from(whitelistRules)
    .where(eq(whitelistRules.id, params.id));

  if (!existing || existing.groupId !== params.groupId) {
    throw new WhitelistRuleRepoError('NOT_FOUND', 'Rule not found');
  }

  const updates: Partial<{ value: string; comment: string | null }> = {};
  let valueChanged = false;

  if (params.value !== undefined) {
    const normalizedValue = normalizeAndValidateRuleValue(params.value, existing.type as RuleType);

    const [duplicate] = await openpathDb
      .select()
      .from(whitelistRules)
      .where(
        and(
          eq(whitelistRules.groupId, existing.groupId),
          eq(whitelistRules.type, existing.type),
          eq(whitelistRules.value, normalizedValue)
        )
      );

    if (duplicate && duplicate.id !== params.id) {
      throw new WhitelistRuleRepoError('CONFLICT', 'A rule with this value already exists');
    }

    if (normalizedValue !== existing.value) {
      updates.value = normalizedValue;
      valueChanged = true;
    }
  }

  if (params.comment !== undefined) {
    updates.comment = params.comment;
  }

  if (Object.keys(updates).length > 0) {
    try {
      await openpathDb.update(whitelistRules).set(updates).where(eq(whitelistRules.id, params.id));
    } catch (error) {
      if (isUniqueViolationError(error)) {
        throw new WhitelistRuleRepoError('CONFLICT', 'A rule with this value already exists');
      }
      throw error;
    }
  }

  const [updated] = await openpathDb
    .select()
    .from(whitelistRules)
    .where(eq(whitelistRules.id, params.id));

  if (valueChanged) {
    await publishWhitelistGroupChanged(params.groupId);
  }

  return { row: updated, valueChanged };
}

export async function setRuleEnabledAndPublish(params: {
  id: string;
  groupId: string;
  enabled: boolean;
}): Promise<WhitelistRuleRow> {
  const [existing] = await openpathDb
    .select()
    .from(whitelistRules)
    .where(eq(whitelistRules.id, params.id))
    .limit(1);

  if (!existing || existing.groupId !== params.groupId) {
    throw new WhitelistRuleRepoError('NOT_FOUND', 'Rule not found');
  }

  const nextEnabled = params.enabled ? 1 : 0;
  const [updated] = await openpathDb
    .update(whitelistRules)
    .set({ enabled: nextEnabled })
    .where(eq(whitelistRules.id, params.id))
    .returning();

  if (existing.enabled !== nextEnabled) {
    await publishWhitelistGroupChanged(params.groupId);
  }

  return updated ?? { ...existing, enabled: nextEnabled };
}

export async function setRulesEnabledByIdsAndPublishGroups(params: {
  ruleIds: readonly string[];
  groupIds: readonly string[];
  enabled: boolean;
}): Promise<number> {
  const updateResult = await openpathDb
    .update(whitelistRules)
    .set({ enabled: params.enabled ? 1 : 0 })
    .where(inArray(whitelistRules.id, [...params.ruleIds]));

  await publishWhitelistGroupsChanged(params.groupIds);

  return updateResult.rowCount ?? params.ruleIds.length;
}

export async function deleteRuleAndPublish(params: {
  id: string;
  groupId: string;
}): Promise<DeletedRule[]> {
  const [existing] = await openpathDb
    .select()
    .from(whitelistRules)
    .where(eq(whitelistRules.id, params.id))
    .limit(1);

  if (!existing || existing.groupId !== params.groupId) {
    throw new WhitelistRuleRepoError('NOT_FOUND', 'Rule not found');
  }

  const deleted = await openpathDb
    .delete(whitelistRules)
    .where(eq(whitelistRules.id, params.id))
    .returning();

  if (deleted.length > 0) {
    await publishWhitelistGroupChanged(params.groupId);
  }

  return deleted.map(toDeletedRule);
}

export async function getRulesByIds(ruleIds: readonly string[]): Promise<WhitelistRuleRow[]> {
  return openpathDb
    .select()
    .from(whitelistRules)
    .where(inArray(whitelistRules.id, [...ruleIds]));
}

export async function deleteRulesByIdsAndPublishGroups(params: {
  ruleIds: readonly string[];
  groupIds: readonly string[];
}): Promise<DeletedRule[]> {
  const deleted = await openpathDb
    .delete(whitelistRules)
    .where(inArray(whitelistRules.id, [...params.ruleIds]))
    .returning();

  await publishWhitelistGroupsChanged(params.groupIds);

  return deleted.map(toDeletedRule);
}

/** Undo `deleteRuleAndPublish` or `deleteRulesByIdsAndPublishGroups`. */
export async function restoreDeletedRulesAndPublish(
  rules: readonly DeletedRule[]
): Promise<{ restored: number }> {
  const { restored, groupIds } = await openpathDb.transaction((tx) =>
    restoreDeletedRules(tx as unknown as DbExecutor, rules, new Date())
  );
  if (restored > 0) {
    await publishWhitelistGroupsChanged(groupIds);
  }
  return { restored };
}

export async function applyApprovedRuleAndPublish(params: {
  groupId: string;
  /** Every blocking rule that reaches the approved host; all are removed together. */
  removeBlockedValues?: readonly string[];
  /** Omitted when an enabled permanent whitelist rule already covers the approval. */
  rule?: { id: string; value: string; bounds?: TemporaryApprovalBounds | null };
}): Promise<{
  createdRule: boolean;
  reenabledRule: boolean;
  removedBlockedRule: boolean;
  changedRule: boolean;
}> {
  const result = await openpathDb.transaction(async (tx) => {
    let removedBlockedRule = false;

    if (params.removeBlockedValues && params.removeBlockedValues.length > 0) {
      const deleteResult = await tx
        .delete(whitelistRules)
        .where(
          and(
            eq(whitelistRules.groupId, params.groupId),
            eq(whitelistRules.type, 'blocked_subdomain'),
            inArray(whitelistRules.value, [...params.removeBlockedValues])
          )
        );
      removedBlockedRule = (deleteResult.rowCount ?? 0) > 0;
    }

    if (!params.rule) {
      return {
        createdRule: false,
        reenabledRule: false,
        removedBlockedRule,
        changedRule: false,
      };
    }

    const approval: ApplyWhitelistApprovalResult = await applyWhitelistApproval(
      tx as unknown as DbExecutor,
      {
        id: params.rule.id,
        groupId: params.groupId,
        value: params.rule.value,
        bounds: params.rule.bounds ?? null,
      }
    );

    return {
      createdRule: approval.outcome === 'created',
      reenabledRule: approval.outcome === 'reenabled',
      removedBlockedRule,
      changedRule: approval.changed,
    };
  });

  if (result.changedRule || result.removedBlockedRule) {
    await publishWhitelistGroupChanged(params.groupId);
  }

  return result;
}

export async function getRulesByGroupId(
  groupId: string,
  type?: string,
  enabled?: boolean
): Promise<WhitelistRuleRow[]> {
  const conditions = [eq(whitelistRules.groupId, groupId)];
  if (type) {
    conditions.push(eq(whitelistRules.type, type as WhitelistRuleRow['type']));
  }
  if (enabled !== undefined) {
    conditions.push(eq(whitelistRules.enabled, enabled ? 1 : 0));
  }

  return openpathDb
    .select()
    .from(whitelistRules)
    .where(and(...conditions));
}

/** Permanent rules only: a temporary approval must not outlive its expiry in a copy. */
export async function getRuleSeedsByGroupId(groupId: string): Promise<WhitelistRuleSeed[]> {
  return openpathDb
    .select({
      type: whitelistRules.type,
      value: whitelistRules.value,
      comment: whitelistRules.comment,
      enabled: whitelistRules.enabled,
    })
    .from(whitelistRules)
    .where(and(eq(whitelistRules.groupId, groupId), isNull(whitelistRules.expiresAt)));
}

export async function getRuleGroupIdsAndTypesByGroupIds(
  groupIds: readonly string[]
): Promise<Array<Pick<WhitelistRuleRow, 'groupId' | 'type'>>> {
  if (groupIds.length === 0) {
    return [];
  }

  return openpathDb
    .select({ groupId: whitelistRules.groupId, type: whitelistRules.type })
    .from(whitelistRules)
    .where(inArray(whitelistRules.groupId, [...groupIds]));
}

export async function getRecentRulesForGroup(
  groupId: string,
  limit: number
): Promise<Array<Pick<WhitelistRuleRow, 'id' | 'type' | 'value' | 'comment' | 'createdAt'>>> {
  return openpathDb
    .select({
      id: whitelistRules.id,
      type: whitelistRules.type,
      value: whitelistRules.value,
      comment: whitelistRules.comment,
      createdAt: whitelistRules.createdAt,
    })
    .from(whitelistRules)
    .where(eq(whitelistRules.groupId, groupId))
    .orderBy(desc(whitelistRules.createdAt))
    .limit(limit);
}

export async function insertRuleIfAbsentAndPublish(values: {
  id: string;
  groupId: string;
  type: WhitelistRuleRow['type'];
  value: string;
}): Promise<boolean> {
  const inserted = await openpathDb
    .insert(whitelistRules)
    .values(values)
    .onConflictDoNothing({
      target: [whitelistRules.groupId, whitelistRules.type, whitelistRules.value],
    })
    .returning();

  if (inserted.length > 0) {
    await publishWhitelistGroupChanged(values.groupId);
    return true;
  }

  return false;
}

// Actions on reviewed requests. The domain-db functions change the group's rules
// and record the decision on the request row, so both commit together.

export interface ReviewedRequestRuleChange {
  requestId: string;
  groupId: string;
  domain: string;
  resolvedBy: string;
  now: Date;
}

/** Current access of reviewed requests, according to their group's rules. */
export async function getRequestAccessesByRules(
  reviewed: readonly { id: string; groupId: string; domain: string }[],
  now: Date
): Promise<Map<string, RequestAccess>> {
  return getRequestAccesses(openpathDb as unknown as DbExecutor, reviewed, now);
}

export async function revokeRequestAccessAndPublish(
  input: ReviewedRequestRuleChange & { mode: RevokeAccessMode }
): Promise<RequestAccessUndo> {
  const undo = await openpathDb.transaction((tx) =>
    revokeRequestAccess(tx as unknown as DbExecutor, input)
  );
  await publishWhitelistGroupChanged(input.groupId);
  return undo;
}

export async function restoreRequestAccessAndPublish(
  input: ReviewedRequestRuleChange & { undo: RequestAccessUndo }
): Promise<{ restored: boolean }> {
  const result = await openpathDb.transaction((tx) =>
    restoreRequestAccess(tx as unknown as DbExecutor, input)
  );
  if (result.restored) {
    await publishWhitelistGroupChanged(input.groupId);
  }
  return result;
}

export async function setRequestAccessDurationAndPublish(
  input: ReviewedRequestRuleChange & { bounds: TemporaryApprovalBounds | null; note: string }
): Promise<void> {
  await openpathDb.transaction((tx) =>
    setRequestAccessDuration(tx as unknown as DbExecutor, input)
  );
  await publishWhitelistGroupChanged(input.groupId);
}
