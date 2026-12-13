import { TRPCError } from '@trpc/server';

import {
  deleteRuleAndPublish,
  setRuleEnabledAndPublish,
  updateRuleAndPublish,
  WhitelistRuleRepoError,
} from '../db/openpath-repos/whitelist-rules.repo.js';
import {
  serializeWhitelistRule,
  type SerializedWhitelistRule,
} from './group-rules-read.service.js';

// Thin service facade over the owning repository (see group-rules-create).

function rethrowRepoError(error: unknown): never {
  if (error instanceof WhitelistRuleRepoError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw error;
}

export async function deleteGroupRule(params: { id: string; groupId: string }): Promise<boolean> {
  return deleteRuleAndPublish(params).catch(rethrowRepoError);
}

export async function setGroupRuleEnabled(params: {
  id: string;
  groupId: string;
  enabled: boolean;
}): Promise<SerializedWhitelistRule> {
  const row = await setRuleEnabledAndPublish(params).catch(rethrowRepoError);
  return serializeWhitelistRule(row);
}

export async function updateGroupRule(params: {
  id: string;
  groupId: string;
  value?: string;
  comment?: string | null;
}): Promise<{ rule: SerializedWhitelistRule; valueChanged: boolean }> {
  const { row, valueChanged } = await updateRuleAndPublish(params).catch(rethrowRepoError);
  return {
    rule: serializeWhitelistRule(row),
    valueChanged,
  };
}
