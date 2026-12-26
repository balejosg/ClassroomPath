export {
  getLocalAccessRule,
  getRootDomain,
  normalizeRequestHost,
  ruleValueForApprovalScope,
} from '@openpath/shared/domain';
export {
  ApprovalDuration,
  ApprovalScope,
  ClearRequestHistoryDTO,
  DEFAULT_APPROVAL_DURATION,
  DEFAULT_APPROVAL_SCOPE,
  RequestAccessUndo,
  RevokeAccessMode,
} from '@openpath/shared/schemas';
export type {
  ApprovalDuration as ApprovalDurationValue,
  RequestAccess,
  RequestBlockCause,
} from '@openpath/shared/schemas';
export {
  endOfScheduleDay,
  resolveTemporaryApprovalBounds,
  type ApprovalClassContext,
  type ResolveTemporaryApprovalBoundsResult,
  type TemporaryApprovalBounds,
  type TemporaryGroupSource,
} from '@openpath/domain-db/temporary-approval';
export {
  resolveVmInternetAllowance,
  resolveVmInternetState,
  summarizeVmInternetPostures,
  type VmInternetAllowDuration,
} from '@openpath/domain-db/classroom-vm-internet';
