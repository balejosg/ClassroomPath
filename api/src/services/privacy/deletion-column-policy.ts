/**
 * Explicit account-deletion policy for every database column that can point to
 * a person. The privacy inventory integration test reads the live schema and
 * fails when a new matching column is missing here, with instructions on what
 * to decide and where to implement it.
 *
 * Actions start with one of: delete, set null, clear, scrub, keep opaque id,
 * cascade, replace with empty string.
 */
export const PRIVACY_DELETION_COLUMN_POLICY: Readonly<Record<string, string>> = {
  'api_tokens.user_id': 'delete row through users ON DELETE CASCADE',
  'classroom_app_requests.resolved_by':
    'set null when it exactly matches the deleted name, email or id inside the organization classrooms',
  'classroom_approved_apps.approved_by':
    'replace with empty string when it exactly matches the deleted name, email or id inside the organization classrooms',
  'classroom_enrollment_pins.created_by':
    'set null (explicitly and through users ON DELETE SET NULL)',
  'classrooms.exclusive_teacher_id':
    'set null while keeping exclusive_access true, so the classroom stays closed to administrators',
  'cp_audit_events.actor_user_id': 'keep opaque id; historical actor remains as id only',
  'cp_audit_events.target_id':
    'scrub email and name keys from metadata when target_type is user and target_id is the deleted id',
  'cp_billing_audit_events.actor_id': 'keep opaque id; billing audit has no name or email metadata',
  'cp_billing_audit_events.target_id':
    'keep opaque id; billing targets are requests, checkouts or entitlements',
  'cp_billing_checkout_intents.user_id': 'keep opaque id; billing record has no name or email',
  'cp_billing_manual_requests.reviewed_by':
    'keep opaque id; platform reviewer is not the deleted account',
  'cp_billing_manual_requests.user_id': 'keep opaque id; billing request has no name or email',
  'cp_group_templates.created_by': 'keep opaque id; template author is referenced by id only',
  'cp_invitations.email':
    'delete invitations whose email matches the account when they belong to the deleting organization or are expired, for any organization; keep active invitations of other organizations',
  'cp_invitations.invited_by': 'keep opaque id for invitations that belong to other people',
  'cp_invitations.name':
    'delete invitations whose email matches the account when they belong to the deleting organization or are expired, for any organization; keep active invitations of other organizations',
  'cp_memberships.invited_by': 'keep opaque id; membership belongs to another person',
  'cp_memberships.user_id': 'delete membership row',
  'cp_mutation_operations.user_id':
    'keep opaque id; ledger is untouched and group creator lookup tolerates deletion',
  'cp_organization_entitlements.granted_by':
    'keep opaque id; plan grant records the platform grantor id',
  'cp_organizations.created_by': 'keep opaque id; organization remains with its creator id',
  'cp_terms_acceptance.user_id': 'delete terms acceptance row',
  'cp_user_status.user_id': 'delete onboarding status row',
  'dashboard_users.username':
    'keep unchanged; legacy dashboard auth is a separate table from users accounts',
  'email_verification_tokens.user_id': 'delete row through users ON DELETE CASCADE',
  'machine_exemptions.created_by': 'set null (explicitly and through users ON DELETE SET NULL)',
  'machines.decommission_requested_by': 'set null',
  'password_reset_tokens.user_id': 'delete row through users ON DELETE CASCADE',
  'push_subscriptions.user_id': 'delete row through users ON DELETE CASCADE',
  'requests.requester_email':
    'clear to null when it matches the deleted account email case-insensitively',
  'requests.resolved_by':
    'set null when it exactly matches the deleted name, email or id inside the organization groups',
  'roles.created_by': 'set null on roles granted to other people',
  'roles.user_id': 'delete row through users ON DELETE CASCADE',
  'schedules.teacher_id':
    'delete finished one-off schedules; transfer remaining schedules by classroom organization: the deleting organization transfers to the deleter (or oldest remaining admin on self-delete), and other organizations to their oldest admin; delete schedules of organizations without administrators or classrooms without an organization',
  'tokens.user_id': 'delete row through users ON DELETE CASCADE',
  'user_favorite_classrooms.user_id': 'delete row through users ON DELETE CASCADE',
  'users.email': 'delete the users row',
  'users.google_id': 'delete the users row',
  'users.id': 'delete the users row',
  'users.name': 'delete the users row',
  'users.password_hash': 'delete the users row',
  'whitelist_groups.owner_user_id': 'set null; the group remains managed by administrators',
  'windows_offline_download_refs.created_by':
    'set null (explicitly and through users ON DELETE SET NULL)',
};
