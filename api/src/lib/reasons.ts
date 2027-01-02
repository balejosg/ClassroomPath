/**
 * Why a request was refused or a fallback answered: one stable code per cause,
 * with its meaning. A code that OpenPath also has means the same there.
 */
export const REASONS = {
  rate_limited: 'A rate limit ran out; openpath.rate_limit.bucket says which.',
  email_unavailable: 'The email could not be sent because the delivery service is unavailable.',
  upstream_refused: 'OpenPath refused what the gateway asked of it.',
  upstream_unavailable: 'OpenPath did not answer, failed or answered something unreadable.',
  not_signed_in: 'No session was sent with the request.',
  role_not_allowed: 'The role of the user does not allow this action.',
  role_expired: 'The role of the user has expired.',
  no_organization_membership: 'The user belongs to no organization.',
  membership_conflict: 'The user already belongs elsewhere or to several organizations.',
  billing_inactive: 'The organization has no active billing.',
  classroom_limit_reached: 'The organization already uses every classroom of its plan.',
  paid_plans_closed: 'Paid school plans are not open yet.',
  request_not_found: 'The access request does not exist.',
  request_not_pending: 'The access request has already been reviewed.',
  request_still_pending: 'The access request has not been reviewed yet.',
  request_already_pending: 'There is already a pending request for this domain.',
  access_no_longer_allowed: 'The group no longer allows the domain.',
  local_access_only_removable: 'Local access can only be removed, not blocked.',
  undo_data_mismatch: 'The undo data does not belong to this request.',
  missing_request_fields: 'The submitted request lacks a required field.',
  invalid_domain: 'The submitted domain is not valid.',
  group_not_found: 'The group does not exist.',
  group_inactive: 'The group is not active.',
  group_permission_denied: 'The teacher may not act on this group.',
  temporary_with_unblock: 'A temporary approval cannot remove blocking rules.',
  class_duration_unavailable: 'No class is running that the approval could end with.',
  blocked_by_rule: 'A blocking rule of the group covers the domain.',
  classroom_not_found: 'The classroom does not exist.',
  classroom_exclusive: 'The classroom is reserved for another teacher.',
  not_a_teacher: 'The chosen user is not an active teacher.',
  unconfirmed_reservations: 'Reservations of the classroom were not confirmed for cancellation.',
  machine_not_found: 'The machine does not exist.',
  decommission_already_failed: 'The decommission of the machine already failed.',
  decommission_not_pending: 'The machine has no pending decommission to cancel.',
  exemption_not_found: 'The exemption does not exist.',
  exemption_admin_owned: 'Only an administrator may revoke this exemption.',
  exemption_conflict: 'The exemption could not be stored.',
  invalid_exemption: 'The duration or the reason of the exemption is not valid.',
  schedule_not_active: 'The scheduled class is not running now.',
  schedule_not_found: 'The scheduled class does not exist.',
  schedule_not_owned: 'A teacher may only manage their own scheduled classes.',
  schedule_conflict: 'The time slot is already reserved.',
  schedule_type_mismatch: 'The scheduled class is not of the expected kind.',
  invalid_schedule_time: 'The times of the scheduled class are not valid.',
  invalid_app_request: 'The application request is not valid.',
  app_never_approvable: 'The application can never be approved.',
  app_request_conflict: 'The application request clashes with its current state.',
  app_request_not_found: 'The application request does not exist.',
  platform_admin_not_deletable: 'A platform administrator account cannot be deleted.',
  organization_not_found: 'The organization does not exist.',
  organization_search_query_too_short: 'An organization search needs at least two characters.',
  organization_confirmation_name_mismatch:
    'The confirmation name does not exactly match the organization name.',
  organization_has_machines: 'The organization still has machines in its classrooms.',
  organization_has_stripe_billing: 'The organization has Stripe billing records that must be kept.',
  organization_classroom_shared:
    'A classroom of the organization also belongs to another organization.',
  organization_group_shared: 'A group of the organization also belongs to another organization.',
  organization_member_shared: 'A member of the organization also belongs to another organization.',
  organization_member_used_outside:
    'A member to be deleted still appears in resources or history of another organization.',
  organization_group_used_by_foreign_classroom:
    'A group of the organization is used by a classroom of another organization.',
  organization_group_used_by_schedule:
    'A group of the organization is used by a schedule outside the organization.',
  organization_group_used_by_exemption:
    'A group of the organization is used by a machine exemption outside the organization.',
  organization_group_used_by_foreign_role:
    'A group of the organization is used by a role of a person outside the organization.',
  organization_group_used_by_foreign_push:
    'A group of the organization is used by a notification subscription of a person outside the organization.',
  organization_group_bound_outside:
    'A rule of a group of the organization is bound to a classroom outside the organization.',
  foreign_rule_bound_to_classroom:
    'A rule of another organization is bound to a classroom of this organization.',
} as const;

export type Reason = keyof typeof REASONS;
