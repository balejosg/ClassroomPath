/**
 * Explicit organization-deletion policy for every database column that can
 * point to an organization, a classroom, a group or a machine. The privacy
 * organization inventory integration test reads the live schema and fails
 * when a new matching column is missing here.
 *
 * Refusal reasons mean deletion is blocked while the reference exists;
 * "delete" means the row is removed in the same transaction as the
 * organization; "keep" documents data that intentionally survives.
 */
export const ORGANIZATION_DELETION_COLUMN_POLICY: Readonly<Record<string, string>> = {
  'classroom_app_requests.classroom_id':
    'delete row with the classroom; collect machine_hostnames for health report cleanup',
  'classroom_app_requests.machine_hostnames':
    'delete row with the classroom; use the names to remove unowned health reports',
  'classroom_approved_apps.classroom_id': 'delete row with the classroom',
  'classroom_enrollment_pins.classroom_id': 'delete row with the classroom',
  'classrooms.active_group_id':
    'refuse when another organization classroom uses the group; otherwise delete row with the classroom',
  'classrooms.default_group_id':
    'refuse when another organization classroom uses the group; otherwise delete row with the classroom',
  'classrooms.vm_internet_bound_group_id':
    'refuse when another organization classroom uses the group; otherwise delete row with the classroom',
  'cp_audit_events.organization_id': 'delete rows of the organization with the organization',
  'cp_audit_events.target_id': 'delete rows of the organization with the organization',
  'cp_billing_audit_events.organization_id':
    'delete rows of the organization and its billing requests and checkout intents',
  'cp_billing_audit_events.target_id':
    'delete rows of the organization and its billing requests and checkout intents',
  'cp_billing_checkout_intents.organization_id':
    'refuse if Stripe traces exist; otherwise delete rows of the organization or deletable members with matching unlinked organization_name',
  'cp_billing_checkout_intents.organization_name':
    'delete unlinked checkout intents only when the row belongs to a deletable member with matching organization_name; never touch another organization',
  'cp_billing_manual_requests.organization_id':
    'delete rows of the organization or deletable members; pending unlinked rows with another name refuse',
  'cp_billing_manual_requests.organization_name':
    'refuse pending unlinked signup requests with another name; otherwise delete rows of deletable members and export only matching names',
  'cp_invitations.organization_id': 'delete invitations of the organization',
  'cp_memberships.organization_id': 'delete memberships of the organization',
  'cp_mutation_operations.organization_id':
    'delete operations of the organization; add one organization_id null deletion note',
  'cp_organization_classrooms.classroom_id': 'delete link rows of the organization',
  'cp_organization_classrooms.organization_id': 'delete link rows of the organization',
  'cp_organization_entitlements.organization_id':
    'refuse if Stripe traces exist; otherwise delete row of the organization',
  'cp_organization_groups.group_id': 'delete link rows of the organization',
  'cp_organization_groups.organization_id': 'delete link rows of the organization',
  'cp_user_status.target_organization_id':
    'delete rows targeting the organization so waiting users return to the start',
  'health_reports.hostname':
    'delete reports whose name belonged to the organization and matches no remaining machine hostname or reported_hostname (case-insensitive)',
  'machine_exemptions.classroom_id':
    'refuse when a group of the organization is used outside; otherwise delete rows with their classroom or group',
  'machine_exemptions.group_id':
    'refuse when the group is used outside the organization; otherwise delete rows with their classroom or group',
  'machine_exemptions.machine_id':
    'refuse while machines exist; canary cleanup forgets machines and cascades exemptions',
  'machine_exemptions.schedule_id':
    'delete rows with their classroom, schedule or group inside the organization',
  'machines.classroom_id':
    'refuse while machines exist; canary cleanup forgets machines with removeMachines',
  'machines.hostname':
    'refuse while machines exist; canary cleanup forgets them and records their token hashes',
  'machines.reported_hostname':
    'refuse while machines exist; canary cleanup forgets them; also protects matching health reports',
  'push_subscriptions.group_ids':
    'refuse when a person outside the organization follows the group; otherwise remove the group id only from member subscriptions and recheck before deleting groups',
  'requests.group_id': 'delete requests of the organization groups',
  'requests.machine_hostname':
    'delete the request with its group; free-form value is never used to remove health reports',
  'role_groups.group_id':
    'refuse when a role outside the organization uses the group; otherwise delete join rows and remove the id from roles.group_ids',
  'roles.group_ids':
    'refuse when a role of a person outside the organization uses the group; otherwise remove the group id from every role',
  'schedules.classroom_id':
    'refuse when a group of the organization is used outside; otherwise delete schedules of the classrooms and groups',
  'schedules.group_id':
    'refuse when a schedule outside the organization uses the group; otherwise delete schedules of the classrooms and groups',
  'user_favorite_classrooms.classroom_id': 'delete favorites of the classrooms',
  'whitelist_rules.bound_classroom_id':
    'refuse when a foreign group rule is bound to the classroom; otherwise delete rules of the organization groups',
  'whitelist_rules.group_id': 'delete rules of the organization groups',
  'windows_offline_download_refs.classroom_id':
    'delete download refs and their transfer leases of the classrooms',
  'windows_offline_download_refs.classroom_name':
    'delete with the classroom; informational name only',
  'cp_windows_offline_download_refs.organization_id':
    'delete rows of the organization when the inherited table exists',
  'cp_windows_offline_download_refs.classroom_id':
    'delete rows of the organization classrooms when the inherited table exists',
  'cp_windows_offline_download_refs.classroom_name':
    'delete with the inherited organization row when present; informational name only',
};
