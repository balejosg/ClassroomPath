import type { ApprovalScope as ApprovalScopeValue } from '@openpath/shared/schemas';

export {
  getRootDomain,
  normalizeRequestHost,
  ruleValueForApprovalScope,
} from '@openpath/shared/domain';
export { ApprovalScope } from '@openpath/shared/schemas';
export type { RequestBlockCause } from '@openpath/shared/schemas';

/**
 * Approvals whitelist the whole domain family unless the reviewer narrows it to
 * the host. Mirrors OpenPath's DEFAULT_APPROVAL_SCOPE; switch to re-exporting it
 * once upstream/openpath includes that constant.
 */
export const DEFAULT_APPROVAL_SCOPE: ApprovalScopeValue = 'family';
