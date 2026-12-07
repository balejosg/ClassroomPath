import { TRPCError } from '@trpc/server';
import { addGroupToTeacherRole } from './group-role-membership.service.js';
export {
  bulkDeleteOrganizationGroupRules,
  deleteOrganizationGroup,
  getOrganizationGroupDeletionStatus,
} from './group-delete.service.js';
export { bulkSetOrganizationGroupRulesEnabled } from './group-rule-bulk-enable.service.js';
export {
  createOrganizationGroup,
  createOrganizationGroupFromRules,
  type GroupRuleSeed,
} from './group-create.service.js';
export { updateOrganizationGroup } from './group-update.service.js';
export {
  addGroupToTeacherRole,
  removeGroupFromTeacherRole,
} from './group-role-membership.service.js';
