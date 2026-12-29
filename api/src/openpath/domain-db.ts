export type { DbExecutor } from '@openpath/domain-db/executor';
export { removeMachines } from '@openpath/domain-db/removed-machine-tokens';
export {
  listMachineHealthSnapshots,
  MACHINE_HEALTH_WINDOW_MS,
  type ListMachineHealthSnapshotsInput,
  type MachineHealthSnapshot,
} from '@openpath/domain-db/machine-health';
export {
  deleteMachineExemption,
  getActiveMachineExemptionsByClassroom,
  getMachineExemptionById,
  upsertMachineExemption,
  type ActiveMachineExemption,
} from '@openpath/domain-db/machine-exemptions';
export {
  applyWhitelistApproval,
  expireWhitelistRules,
  listTemporaryWhitelistRules,
  type ApplyWhitelistApprovalInput,
  type ApplyWhitelistApprovalResult,
  type TemporaryWhitelistRule,
  type WhitelistApprovalOutcome,
} from '@openpath/domain-db/whitelist-rules';
export {
  endOfScheduleDay,
  resolveTemporaryApprovalBounds,
  type ApprovalClassContext,
  type ApprovalDurationValue,
  type ResolveTemporaryApprovalBoundsResult,
  type TemporaryApprovalBounds,
  type TemporaryGroupSource,
} from '@openpath/domain-db/temporary-approval';
export {
  ClassroomAppError,
  approveClassroomAppRequest,
  getClassroomAppRequestClassroomId,
  getClassroomAppRequestStatus,
  getClassroomApprovedAppClassroomId,
  listClassroomAppRequests,
  listClassroomApprovedApps,
  rejectClassroomAppRequest,
  removeClassroomApprovedApp,
  submitClassroomAppRequest,
  type ClassroomAppErrorCode,
  type ClassroomAppRequestStatus,
  type GetClassroomAppRequestStatusInput,
  type SubmitClassroomAppRequestInput,
  type SubmitClassroomAppRequestResult,
} from '@openpath/domain-db/classroom-apps';
export {
  clearClassroomVmInternetAllowance,
  getClassroomVmInternet,
  setClassroomVmInternetAllowance,
  setClassroomVmInternetDefault,
  type ClassroomVmInternetRow,
  type VmInternetAllowance,
} from '@openpath/domain-db/classroom-vm-internet';
export {
  clearClassroomExclusiveAccess,
  detachExclusiveTeacher,
  filterByClassroomExclusiveAccess,
  filterRequestsByExclusiveAccess,
  filterUserIdsByExclusiveAccess,
  hasRequestWithSameAudience,
  listDisplacedReservations,
  setClassroomExclusiveTeacher,
  type ClassroomViewer,
  type DisplacedReservation,
  type SetClassroomExclusiveTeacherResult,
} from '@openpath/domain-db/classroom-exclusive-access';
export {
  deleteReviewedRequests,
  getRequestAccesses,
  getRequestOrigins,
  restoreRequestAccess,
  revokeRequestAccess,
  ruleReachesHost,
  setRequestAccessDuration,
  type RequestOrigin,
} from '@openpath/domain-db/request-access';
export {
  restoreDeletedRules,
  toDeletedRule,
  WhitelistRuleError,
} from '@openpath/domain-db/whitelist-rules';
