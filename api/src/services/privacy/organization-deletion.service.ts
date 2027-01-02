import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { TRPCError } from '@trpc/server';

import { db, schema, type DbExecutor } from '../../db/index.js';
import {
  deleteOrganizationClassrooms,
  openpathSchema,
  removeOrganizationMachines,
} from '../../db/openpath-repos/organization-privacy.repo.js';
import { removeGroupFromAllRoles } from '../../db/openpath-repos/roles.repo.js';
import { removeGroupIdFromSubscriptionsForUsers } from '../../db/openpath-repos/push-subscriptions.repo.js';
import { generateId } from '../../lib/id.js';
import { logger } from '../../lib/logger.js';
import { refusal } from '../../lib/trpc-errors.js';
import { isPlatformAdminEmail } from '../billing/billing-utils.js';
import { deleteUserAccountInTransaction } from './account-deletion.service.js';

export const ORGANIZATION_DELETE_OPERATION_TYPE = 'organizations.delete';

/**
 * Canary organizations created before this instant are never deleted by the
 * daily task. Existing pre-canary organizations need a separate, explicit
 * permission that the user has not granted.
 */
export const CANARY_CLEANUP_SINCE = new Date('2027-01-02T00:00:00.000Z');
export const CANARY_CLEANUP_MAX_ORGANIZATIONS = 50;
export const CANARY_CLEANUP_MIN_AGE_DAYS = 7;
export const CANARY_CLEANUP_MACHINE_QUIET_DAYS = 3;
export const CANARY_NAME_PREFIX = '[client-canary]';

const DAY_MS = 24 * 60 * 60 * 1000;
const CANARY_EMAIL_PATTERN = '^[^@[:space:]]+@test\\.local$';
const CANARY_EMAIL_JS_PATTERN = /^[^@\s]+@test\.local$/;

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

type DeletionReason =
  | 'organization_has_machines'
  | 'organization_has_stripe_billing'
  | 'organization_classroom_shared'
  | 'organization_group_shared'
  | 'organization_member_shared'
  | 'organization_member_used_outside'
  | 'organization_group_used_by_foreign_classroom'
  | 'organization_group_used_by_schedule'
  | 'organization_group_used_by_exemption'
  | 'organization_group_used_by_foreign_role'
  | 'organization_group_used_by_foreign_push'
  | 'organization_group_bound_outside'
  | 'foreign_rule_bound_to_classroom';

const BLOCKER_ORDER: readonly DeletionReason[] = [
  'organization_has_machines',
  'organization_has_stripe_billing',
  'organization_classroom_shared',
  'organization_group_shared',
  'organization_member_shared',
  'organization_member_used_outside',
  'organization_group_used_by_foreign_classroom',
  'organization_group_used_by_schedule',
  'organization_group_used_by_exemption',
  'organization_group_used_by_foreign_role',
  'organization_group_used_by_foreign_push',
  'organization_group_bound_outside',
  'foreign_rule_bound_to_classroom',
];

export interface OrganizationDeletionCounts {
  users: number;
  memberships: number;
  classrooms: number;
  groups: number;
  rules: number;
  machines: number;
  requests: number;
  schedules: number;
  exemptions: number;
  appRequests: number;
  approvedApps: number;
  favorites: number;
  enrollmentPins: number;
  downloadRefs: number;
  downloadLeases: number;
  invitations: number;
  entitlements: number;
  auditEvents: number;
  mutationOperations: number;
  billingManualRequests: number;
  billingCheckoutIntents: number;
  billingAuditEvents: number;
  userStatuses: number;
  healthReports: number;
}

export interface OrganizationDeletionPreview {
  organizationId: string;
  name: string;
  counts: {
    users: number;
    people: number;
    classrooms: number;
    groups: number;
    rules: number;
    machines: number;
    requests: number;
    schedules: number;
    invitations: number;
  };
  reasons: DeletionReason[];
  canDelete: boolean;
}

export interface OrganizationDeletionReceipt {
  organizationId: string;
  deletedAt: string;
  userIds: string[];
  classroomIds: string[];
  groupIds: string[];
  counts: OrganizationDeletionCounts;
}

export interface DeleteOrganizationParams {
  organizationId: string;
  confirmationName: string;
  actedBy: string | null;
  now?: Date;
}

interface DeletionState {
  organization: {
    id: string;
    name: string;
    createdBy: string;
    createdAt: Date | null;
  };
  memberships: Array<{
    id: string;
    userId: string;
    role: string;
  }>;
  memberUsers: Array<{ id: string; email: string; name: string }>;
  deletableMemberIds: string[];
  deletableMemberEmails: string[];
  deletableMemberValues: string[];
  classroomLinks: Array<{ id: string; classroomId: string }>;
  groupLinks: Array<{ id: string; groupId: string }>;
  classroomIds: string[];
  groupIds: string[];
  memberIds: string[];
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))].sort();
}

function zeroCounts(): OrganizationDeletionCounts {
  return {
    users: 0,
    memberships: 0,
    classrooms: 0,
    groups: 0,
    rules: 0,
    machines: 0,
    requests: 0,
    schedules: 0,
    exemptions: 0,
    appRequests: 0,
    approvedApps: 0,
    favorites: 0,
    enrollmentPins: 0,
    downloadRefs: 0,
    downloadLeases: 0,
    invitations: 0,
    entitlements: 0,
    auditEvents: 0,
    mutationOperations: 0,
    billingManualRequests: 0,
    billingCheckoutIntents: 0,
    billingAuditEvents: 0,
    userStatuses: 0,
    healthReports: 0,
  };
}

function sqlArray(values: readonly string[]): SQL {
  if (values.length === 0) return sql`ARRAY[]::text[]`;
  return sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `
  )}]::text[]`;
}

function assembleDeletionState(params: {
  organization: DeletionState['organization'];
  memberships: DeletionState['memberships'];
  memberUsers: DeletionState['memberUsers'];
  classroomLinks: DeletionState['classroomLinks'];
  groupLinks: DeletionState['groupLinks'];
}): DeletionState {
  const memberIds = uniqueSorted(params.memberships.map((row) => row.userId));
  const userById = new Map(params.memberUsers.map((user) => [user.id, user]));
  const deletableMembers = params.memberships.filter((membership) => {
    const email = userById.get(membership.userId)?.email;
    return !(email && isPlatformAdminEmail(email));
  });
  const deletableMemberIds = uniqueSorted(deletableMembers.map((membership) => membership.userId));
  const deletableMemberEmails = uniqueSorted(
    deletableMembers.map(
      (membership) => userById.get(membership.userId)?.email?.trim().toLowerCase() ?? ''
    )
  );
  const deletableMemberValues = uniqueSorted(
    deletableMembers.flatMap((membership) => {
      const user = userById.get(membership.userId);
      return [membership.userId, user?.name ?? '', user?.email ?? ''];
    })
  );
  const classroomIds = uniqueSorted(params.classroomLinks.map((row) => row.classroomId));
  const groupIds = uniqueSorted(params.groupLinks.map((row) => row.groupId));

  return {
    organization: params.organization,
    memberships: params.memberships,
    memberUsers: params.memberUsers,
    deletableMemberIds,
    deletableMemberEmails,
    deletableMemberValues,
    classroomLinks: params.classroomLinks,
    groupLinks: params.groupLinks,
    classroomIds,
    groupIds,
    memberIds,
  };
}

async function loadState(
  executor: DbExecutor,
  organizationId: string
): Promise<DeletionState | null> {
  const [organization] = await executor
    .select({
      id: schema.cpOrganizations.id,
      name: schema.cpOrganizations.name,
      createdBy: schema.cpOrganizations.createdBy,
      createdAt: schema.cpOrganizations.createdAt,
    })
    .from(schema.cpOrganizations)
    .where(eq(schema.cpOrganizations.id, organizationId))
    .limit(1);

  if (!organization) return null;

  const memberships = await executor
    .select({
      id: schema.cpMemberships.id,
      userId: schema.cpMemberships.userId,
      role: schema.cpMemberships.role,
    })
    .from(schema.cpMemberships)
    .where(eq(schema.cpMemberships.organizationId, organizationId))
    .orderBy(asc(schema.cpMemberships.userId), asc(schema.cpMemberships.id));

  const memberIds = uniqueSorted(memberships.map((row) => row.userId));
  const memberUsers =
    memberIds.length > 0
      ? await executor
          .select({
            id: openpathSchema.users.id,
            email: openpathSchema.users.email,
            name: openpathSchema.users.name,
          })
          .from(openpathSchema.users)
          .where(inArray(openpathSchema.users.id, memberIds))
          .orderBy(asc(openpathSchema.users.id))
      : [];

  const classroomLinks = await executor
    .select({
      id: schema.cpOrganizationClassrooms.id,
      classroomId: schema.cpOrganizationClassrooms.classroomId,
    })
    .from(schema.cpOrganizationClassrooms)
    .where(eq(schema.cpOrganizationClassrooms.organizationId, organizationId))
    .orderBy(asc(schema.cpOrganizationClassrooms.id));

  const groupLinks = await executor
    .select({
      id: schema.cpOrganizationGroups.id,
      groupId: schema.cpOrganizationGroups.groupId,
    })
    .from(schema.cpOrganizationGroups)
    .where(eq(schema.cpOrganizationGroups.organizationId, organizationId))
    .orderBy(asc(schema.cpOrganizationGroups.id));

  return assembleDeletionState({
    organization: {
      id: organization.id,
      name: organization.name,
      createdBy: organization.createdBy,
      createdAt: organization.createdAt ?? null,
    },
    memberships,
    memberUsers,
    classroomLinks,
    groupLinks,
  });
}

async function lockAndLoadState(
  tx: Transaction,
  organizationId: string
): Promise<DeletionState | null> {
  const [organization] = await tx
    .select({
      id: schema.cpOrganizations.id,
      name: schema.cpOrganizations.name,
      createdBy: schema.cpOrganizations.createdBy,
      createdAt: schema.cpOrganizations.createdAt,
    })
    .from(schema.cpOrganizations)
    .where(eq(schema.cpOrganizations.id, organizationId))
    .for('update')
    .limit(1);

  if (!organization) return null;

  const memberships = await tx
    .select({
      id: schema.cpMemberships.id,
      userId: schema.cpMemberships.userId,
      role: schema.cpMemberships.role,
    })
    .from(schema.cpMemberships)
    .where(eq(schema.cpMemberships.organizationId, organizationId))
    .orderBy(asc(schema.cpMemberships.userId), asc(schema.cpMemberships.id))
    .for('update');

  const memberIds = uniqueSorted(memberships.map((row) => row.userId));
  const memberUsers =
    memberIds.length > 0
      ? await tx
          .select({
            id: openpathSchema.users.id,
            email: openpathSchema.users.email,
            name: openpathSchema.users.name,
          })
          .from(openpathSchema.users)
          .where(inArray(openpathSchema.users.id, memberIds))
          .orderBy(asc(openpathSchema.users.id))
          .for('update')
      : [];

  const preliminaryState = assembleDeletionState({
    organization: {
      id: organization.id,
      name: organization.name,
      createdBy: organization.createdBy,
      createdAt: organization.createdAt ?? null,
    },
    memberships,
    memberUsers,
    classroomLinks: [],
    groupLinks: [],
  });

  const classroomLinks = await tx
    .select({
      id: schema.cpOrganizationClassrooms.id,
      classroomId: schema.cpOrganizationClassrooms.classroomId,
    })
    .from(schema.cpOrganizationClassrooms)
    .where(eq(schema.cpOrganizationClassrooms.organizationId, organizationId))
    .orderBy(asc(schema.cpOrganizationClassrooms.id))
    .for('update');

  const groupLinks = await tx
    .select({
      id: schema.cpOrganizationGroups.id,
      groupId: schema.cpOrganizationGroups.groupId,
    })
    .from(schema.cpOrganizationGroups)
    .where(eq(schema.cpOrganizationGroups.organizationId, organizationId))
    .orderBy(asc(schema.cpOrganizationGroups.id))
    .for('update');

  const state = assembleDeletionState({
    organization: preliminaryState.organization,
    memberships,
    memberUsers,
    classroomLinks,
    groupLinks,
  });

  if (state.classroomIds.length > 0) {
    await tx
      .select({ id: openpathSchema.classrooms.id })
      .from(openpathSchema.classrooms)
      .where(inArray(openpathSchema.classrooms.id, state.classroomIds))
      .orderBy(asc(openpathSchema.classrooms.id))
      .for('update');
  }

  if (state.groupIds.length > 0) {
    await tx
      .select({ id: openpathSchema.whitelistGroups.id })
      .from(openpathSchema.whitelistGroups)
      .where(inArray(openpathSchema.whitelistGroups.id, state.groupIds))
      .orderBy(asc(openpathSchema.whitelistGroups.id))
      .for('update');

    await tx
      .select({ id: openpathSchema.whitelistRules.id })
      .from(openpathSchema.whitelistRules)
      .where(inArray(openpathSchema.whitelistRules.groupId, state.groupIds))
      .orderBy(asc(openpathSchema.whitelistRules.id))
      .for('update');
  }

  await tx
    .select({ organizationId: schema.cpOrganizationEntitlements.organizationId })
    .from(schema.cpOrganizationEntitlements)
    .where(eq(schema.cpOrganizationEntitlements.organizationId, organizationId))
    .for('update');

  const checkoutScope: SQL[] = [eq(schema.cpBillingCheckoutIntents.organizationId, organizationId)];
  if (state.deletableMemberIds.length > 0) {
    checkoutScope.push(
      and(
        isNull(schema.cpBillingCheckoutIntents.organizationId),
        inArray(schema.cpBillingCheckoutIntents.userId, state.deletableMemberIds)
      )!
    );
  }
  await tx
    .select({ id: schema.cpBillingCheckoutIntents.id })
    .from(schema.cpBillingCheckoutIntents)
    .where(or(...checkoutScope))
    .orderBy(asc(schema.cpBillingCheckoutIntents.id))
    .for('update');

  return state;
}

async function countMachinesInClassrooms(
  executor: DbExecutor,
  classroomIds: readonly string[]
): Promise<number> {
  if (classroomIds.length === 0) return 0;
  const [row] = await executor
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(openpathSchema.machines)
    .where(inArray(openpathSchema.machines.classroomId, [...classroomIds]));
  return row?.count ?? 0;
}

async function collectBlockers(
  executor: DbExecutor,
  state: DeletionState,
  options: { ignoreMachines?: boolean } = {}
): Promise<DeletionReason[]> {
  const found = new Set<DeletionReason>();
  const { classroomIds, groupIds, memberIds } = state;
  const groupsArray = sqlArray(groupIds);
  const membersArray = sqlArray(memberIds);

  if (!options.ignoreMachines) {
    if ((await countMachinesInClassrooms(executor, classroomIds)) > 0) {
      found.add('organization_has_machines');
    }
  }

  const entitlementRows = await executor
    .select({ id: schema.cpOrganizationEntitlements.organizationId })
    .from(schema.cpOrganizationEntitlements)
    .where(
      and(
        eq(schema.cpOrganizationEntitlements.organizationId, state.organization.id),
        sql`(
          ${schema.cpOrganizationEntitlements.stripeCustomerId} IS NOT NULL OR
          ${schema.cpOrganizationEntitlements.stripeSubscriptionId} IS NOT NULL OR
          ${schema.cpOrganizationEntitlements.stripeCheckoutSessionId} IS NOT NULL OR
          ${schema.cpOrganizationEntitlements.lastStripeEventId} IS NOT NULL OR
          ${schema.cpOrganizationEntitlements.lastStripeEventType} IS NOT NULL OR
          ${schema.cpOrganizationEntitlements.source} LIKE 'stripe%'
        )`
      )
    )
    .limit(1);
  if (entitlementRows.length > 0) found.add('organization_has_stripe_billing');

  const checkoutConditions: SQL[] = [
    sql`(
      ${schema.cpBillingCheckoutIntents.stripeCheckoutSessionId} IS NOT NULL OR
      ${schema.cpBillingCheckoutIntents.stripeCustomerId} IS NOT NULL OR
      ${schema.cpBillingCheckoutIntents.stripeSubscriptionId} IS NOT NULL OR
      ${schema.cpBillingCheckoutIntents.stripePaymentIntentId} IS NOT NULL OR
      ${schema.cpBillingCheckoutIntents.status} = 'completed'
    )`,
  ];
  const checkoutScope: SQL[] = [
    eq(schema.cpBillingCheckoutIntents.organizationId, state.organization.id),
  ];
  if (state.deletableMemberIds.length > 0) {
    checkoutScope.push(
      and(
        isNull(schema.cpBillingCheckoutIntents.organizationId),
        inArray(schema.cpBillingCheckoutIntents.userId, state.deletableMemberIds)
      )!
    );
  }
  checkoutConditions.push(or(...checkoutScope)!);
  const checkoutRows = await executor
    .select({ id: schema.cpBillingCheckoutIntents.id })
    .from(schema.cpBillingCheckoutIntents)
    .where(and(...checkoutConditions))
    .limit(1);
  if (checkoutRows.length > 0) found.add('organization_has_stripe_billing');

  if (classroomIds.length > 0) {
    const sharedClassrooms = await executor
      .select({ id: schema.cpOrganizationClassrooms.id })
      .from(schema.cpOrganizationClassrooms)
      .where(
        and(
          inArray(schema.cpOrganizationClassrooms.classroomId, classroomIds),
          ne(schema.cpOrganizationClassrooms.organizationId, state.organization.id)
        )
      )
      .limit(1);
    if (sharedClassrooms.length > 0) found.add('organization_classroom_shared');
  }

  if (groupIds.length > 0) {
    const sharedGroups = await executor
      .select({ id: schema.cpOrganizationGroups.id })
      .from(schema.cpOrganizationGroups)
      .where(
        and(
          inArray(schema.cpOrganizationGroups.groupId, groupIds),
          ne(schema.cpOrganizationGroups.organizationId, state.organization.id)
        )
      )
      .limit(1);
    if (sharedGroups.length > 0) found.add('organization_group_shared');
  }

  if (memberIds.length > 0) {
    const sharedMembers = await executor
      .select({ id: schema.cpMemberships.id })
      .from(schema.cpMemberships)
      .where(
        and(
          inArray(schema.cpMemberships.userId, memberIds),
          ne(schema.cpMemberships.organizationId, state.organization.id)
        )
      )
      .limit(1);
    if (sharedMembers.length > 0) found.add('organization_member_shared');
  }

  if (state.deletableMemberIds.length > 0) {
    const deletableIdsArray = sqlArray(state.deletableMemberIds);
    const deletableEmailsArray = sqlArray(state.deletableMemberEmails);
    const deletableValuesArray = sqlArray(state.deletableMemberValues);
    const classroomScopeArray = sqlArray(classroomIds);
    const groupScopeArray = sqlArray(groupIds);
    const memberScopeArray = sqlArray(memberIds);

    const outsideChecks: SQL[] = [
      sql`SELECT id FROM schedules
          WHERE teacher_id = ANY(${deletableIdsArray})
            AND NOT (classroom_id = ANY(${classroomScopeArray}))
          LIMIT 1`,
      sql`SELECT id FROM classrooms
          WHERE exclusive_teacher_id = ANY(${deletableIdsArray})
            AND NOT (id = ANY(${classroomScopeArray}))
          LIMIT 1`,
      sql`SELECT id FROM whitelist_groups
          WHERE owner_user_id = ANY(${deletableIdsArray})
            AND NOT (id = ANY(${groupScopeArray}))
          LIMIT 1`,
      sql`SELECT id FROM machines
          WHERE decommission_requested_by = ANY(${deletableIdsArray})
            AND (classroom_id IS NULL OR NOT (classroom_id = ANY(${classroomScopeArray})))
          LIMIT 1`,
      sql`SELECT id FROM machine_exemptions
          WHERE created_by = ANY(${deletableIdsArray})
            AND NOT (classroom_id = ANY(${classroomScopeArray}))
          LIMIT 1`,
      sql`SELECT id FROM windows_offline_download_refs
          WHERE created_by = ANY(${deletableIdsArray})
            AND NOT (classroom_id = ANY(${classroomScopeArray}))
          LIMIT 1`,
      sql`SELECT id FROM classroom_enrollment_pins
          WHERE created_by = ANY(${deletableIdsArray})
            AND NOT (classroom_id = ANY(${classroomScopeArray}))
          LIMIT 1`,
      sql`SELECT id FROM roles
          WHERE created_by = ANY(${deletableIdsArray})
            AND NOT (user_id = ANY(${memberScopeArray}))
          LIMIT 1`,
      sql`SELECT id FROM requests
          WHERE (lower(requester_email) = ANY(${deletableEmailsArray})
                 OR resolved_by = ANY(${deletableValuesArray}))
            AND NOT (group_id = ANY(${groupScopeArray}))
          LIMIT 1`,
      sql`SELECT id FROM classroom_app_requests
          WHERE resolved_by = ANY(${deletableValuesArray})
            AND NOT (classroom_id = ANY(${classroomScopeArray}))
          LIMIT 1`,
      sql`SELECT id FROM classroom_approved_apps
          WHERE approved_by = ANY(${deletableValuesArray})
            AND NOT (classroom_id = ANY(${classroomScopeArray}))
          LIMIT 1`,
      sql`SELECT id FROM cp_audit_events
          WHERE organization_id <> ${state.organization.id}
            AND ((target_type = 'user' AND target_id = ANY(${deletableIdsArray}))
                 OR lower(metadata ->> 'email') = ANY(${deletableEmailsArray}))
          LIMIT 1`,
      sql`SELECT id FROM cp_invitations
          WHERE organization_id <> ${state.organization.id}
            AND lower(email) = ANY(${deletableEmailsArray})
          LIMIT 1`,
      sql`SELECT id FROM cp_billing_manual_requests
          WHERE organization_id IS NULL
            AND user_id = ANY(${deletableIdsArray})
            AND status = 'pending'
            AND lower(trim(organization_name)) <> lower(trim(${state.organization.name}))
          LIMIT 1`,
    ];

    let usedOutside = false;
    for (const check of outsideChecks) {
      const rows = await executor.execute<{ id: string }>(check);
      if (rows.rows.length > 0) {
        usedOutside = true;
        break;
      }
    }
    if (!usedOutside) {
      const legacyTable = await executor.execute<{ exists: boolean }>(sql`
        SELECT to_regclass('public.cp_windows_offline_download_refs') IS NOT NULL AS exists
      `);
      if (legacyTable.rows[0]?.exists) {
        const legacyRows = await executor.execute<{ id: string }>(sql`
          SELECT id FROM cp_windows_offline_download_refs
          WHERE created_by = ANY(${deletableIdsArray})
            AND organization_id <> ${state.organization.id}
          LIMIT 1
        `);
        usedOutside = legacyRows.rows.length > 0;
      }
    }
    if (usedOutside) found.add('organization_member_used_outside');
  }

  if (groupIds.length > 0) {
    const foreignClassroomConditions = [
      inArray(openpathSchema.classrooms.defaultGroupId, groupIds),
      inArray(openpathSchema.classrooms.activeGroupId, groupIds),
      inArray(openpathSchema.classrooms.vmInternetBoundGroupId, groupIds),
    ];
    const foreignClassroomWhere =
      classroomIds.length > 0
        ? and(
            or(...foreignClassroomConditions)!,
            notInArray(openpathSchema.classrooms.id, classroomIds)
          )
        : or(...foreignClassroomConditions)!;
    const foreignClassroom = await executor
      .select({ id: openpathSchema.classrooms.id })
      .from(openpathSchema.classrooms)
      .where(foreignClassroomWhere)
      .limit(1);
    if (foreignClassroom.length > 0) {
      found.add('organization_group_used_by_foreign_classroom');
    }

    const foreignBoundRule = await executor
      .select({ id: openpathSchema.whitelistRules.id })
      .from(openpathSchema.whitelistRules)
      .where(
        and(
          inArray(openpathSchema.whitelistRules.groupId, groupIds),
          isNotNull(openpathSchema.whitelistRules.boundClassroomId),
          classroomIds.length > 0
            ? notInArray(openpathSchema.whitelistRules.boundClassroomId, classroomIds)
            : undefined
        )
      )
      .limit(1);
    if (foreignBoundRule.length > 0) found.add('organization_group_bound_outside');

    const foreignScheduleWhere =
      classroomIds.length > 0
        ? and(
            inArray(openpathSchema.schedules.groupId, groupIds),
            notInArray(openpathSchema.schedules.classroomId, classroomIds)
          )
        : inArray(openpathSchema.schedules.groupId, groupIds);
    const foreignSchedule = await executor
      .select({ id: openpathSchema.schedules.id })
      .from(openpathSchema.schedules)
      .where(foreignScheduleWhere)
      .limit(1);
    if (foreignSchedule.length > 0) found.add('organization_group_used_by_schedule');

    const foreignExemptionWhere: SQL =
      classroomIds.length > 0
        ? and(
            inArray(openpathSchema.machineExemptions.groupId, groupIds),
            or(
              notInArray(openpathSchema.machineExemptions.classroomId, classroomIds),
              sql`${openpathSchema.machineExemptions.machineId} NOT IN (
                SELECT id FROM machines WHERE classroom_id = ANY(${sqlArray(classroomIds)})
              )`
            )!
          )!
        : inArray(openpathSchema.machineExemptions.groupId, groupIds);
    const foreignExemption = await executor
      .select({ id: openpathSchema.machineExemptions.id })
      .from(openpathSchema.machineExemptions)
      .where(foreignExemptionWhere)
      .limit(1);
    if (foreignExemption.length > 0) found.add('organization_group_used_by_exemption');

    const foreignRole = await executor.execute<{ id: string }>(sql`
      SELECT r.id
      FROM roles r
      LEFT JOIN role_groups rg ON rg.role_id = r.id
      WHERE (r.group_ids && ${groupsArray} OR rg.group_id = ANY(${groupsArray}))
        AND NOT (r.user_id = ANY(${membersArray}))
      LIMIT 1
    `);
    if (foreignRole.rows.length > 0) found.add('organization_group_used_by_foreign_role');

    const foreignPush = await executor
      .select({ id: openpathSchema.pushSubscriptions.id })
      .from(openpathSchema.pushSubscriptions)
      .where(
        sql`${openpathSchema.pushSubscriptions.groupIds} && ${groupsArray}
          AND NOT (${openpathSchema.pushSubscriptions.userId} = ANY(${membersArray}))`
      )
      .limit(1);
    if (foreignPush.length > 0) found.add('organization_group_used_by_foreign_push');
  }

  if (classroomIds.length > 0) {
    const foreignRuleBound = await executor
      .select({ id: openpathSchema.whitelistRules.id })
      .from(openpathSchema.whitelistRules)
      .where(
        and(
          inArray(openpathSchema.whitelistRules.boundClassroomId, classroomIds),
          groupIds.length > 0
            ? notInArray(openpathSchema.whitelistRules.groupId, groupIds)
            : undefined
        )
      )
      .limit(1);
    if (foreignRuleBound.length > 0) {
      found.add('foreign_rule_bound_to_classroom');
    }
  }

  return BLOCKER_ORDER.filter((reason) => found.has(reason));
}

async function previewCounts(executor: DbExecutor, state: DeletionState) {
  const { classroomIds, groupIds } = state;
  const memberCount = state.memberships.length;

  const [rulesRow] = groupIds.length
    ? await executor
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(openpathSchema.whitelistRules)
        .where(inArray(openpathSchema.whitelistRules.groupId, groupIds))
    : [{ count: 0 }];

  const [requestsRow] = groupIds.length
    ? await executor
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(openpathSchema.requests)
        .where(inArray(openpathSchema.requests.groupId, groupIds))
    : [{ count: 0 }];

  let schedulesCount = 0;
  if (classroomIds.length > 0 || groupIds.length > 0) {
    const scheduleWhere =
      classroomIds.length > 0 && groupIds.length > 0
        ? or(
            inArray(openpathSchema.schedules.classroomId, classroomIds),
            inArray(openpathSchema.schedules.groupId, groupIds)
          )!
        : classroomIds.length > 0
          ? inArray(openpathSchema.schedules.classroomId, classroomIds)
          : inArray(openpathSchema.schedules.groupId, groupIds);
    const [row] = await executor
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(openpathSchema.schedules)
      .where(scheduleWhere);
    schedulesCount = row?.count ?? 0;
  }

  const [invitationsRow] = await executor
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(schema.cpInvitations)
    .where(eq(schema.cpInvitations.organizationId, state.organization.id));

  return {
    users: memberCount,
    people: memberCount,
    classrooms: state.classroomIds.length,
    groups: state.groupIds.length,
    rules: rulesRow?.count ?? 0,
    machines: await countMachinesInClassrooms(executor, classroomIds),
    requests: requestsRow?.count ?? 0,
    schedules: schedulesCount,
    invitations: invitationsRow?.count ?? 0,
  };
}

export async function previewOrganizationDeletion(
  organizationId: string
): Promise<OrganizationDeletionPreview> {
  return db.transaction(async (tx) => {
    const state = await loadState(tx, organizationId);
    if (!state) {
      throw refusal('NOT_FOUND', 'Organization not found', 'organization_not_found');
    }
    const reasons = await collectBlockers(tx, state);
    return {
      organizationId: state.organization.id,
      name: state.organization.name,
      counts: await previewCounts(tx, state),
      reasons,
      canDelete: reasons.length === 0,
    };
  });
}

function receiptFromOperation(
  operation: typeof schema.cpMutationOperations.$inferSelect
): OrganizationDeletionReceipt {
  const metadata = operation.metadata as {
    organizationId?: unknown;
    deletedAt?: unknown;
    userIds?: unknown;
    classroomIds?: unknown;
    groupIds?: unknown;
  };
  const result = operation.result as { counts?: unknown } | null;
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  const storedCounts = (result?.counts ?? {}) as Partial<OrganizationDeletionCounts>;
  const counts = zeroCounts();
  for (const key of Object.keys(counts) as Array<keyof OrganizationDeletionCounts>) {
    const value = storedCounts[key];
    if (typeof value === 'number' && Number.isFinite(value)) counts[key] = value;
  }
  return {
    organizationId:
      typeof metadata.organizationId === 'string'
        ? metadata.organizationId
        : operation.idempotencyKey,
    deletedAt: typeof metadata.deletedAt === 'string' ? metadata.deletedAt : '',
    userIds: strings(metadata.userIds),
    classroomIds: strings(metadata.classroomIds),
    groupIds: strings(metadata.groupIds),
    counts,
  };
}

async function findDeletionNote(
  executor: DbExecutor,
  organizationId: string
): Promise<typeof schema.cpMutationOperations.$inferSelect | null> {
  const [operation] = await executor
    .select()
    .from(schema.cpMutationOperations)
    .where(
      and(
        eq(schema.cpMutationOperations.operationType, ORGANIZATION_DELETE_OPERATION_TYPE),
        eq(schema.cpMutationOperations.idempotencyKey, organizationId)
      )
    )
    .limit(1);
  return operation ?? null;
}

function assertDeletionName(state: DeletionState, confirmationName: string): void {
  if (confirmationName !== state.organization.name) {
    throw refusal(
      'BAD_REQUEST',
      'Confirmation name does not match the organization',
      'organization_confirmation_name_mismatch'
    );
  }
}

async function collectKnownHostnames(
  executor: DbExecutor,
  state: DeletionState
): Promise<Set<string>> {
  const names = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed.length > 0) names.add(trimmed);
  };

  if (state.classroomIds.length > 0) {
    const appRequestRows = await executor
      .select({ machineHostnames: openpathSchema.classroomAppRequests.machineHostnames })
      .from(openpathSchema.classroomAppRequests)
      .where(inArray(openpathSchema.classroomAppRequests.classroomId, state.classroomIds));
    for (const row of appRequestRows) {
      for (const hostname of row.machineHostnames ?? []) add(hostname);
    }
  }

  return names;
}

async function deleteOrganizationInTransaction(
  tx: Transaction,
  state: DeletionState,
  params: {
    now: Date;
    actedBy: string | null;
    existingNote: typeof schema.cpMutationOperations.$inferSelect | null;
    allowForgetMachines: boolean;
  }
): Promise<OrganizationDeletionReceipt> {
  const { organization } = state;
  const { now, actedBy, existingNote, allowForgetMachines } = params;
  const counts = zeroCounts();
  const deletedUserIds: string[] = [];
  const knownHostnames = await collectKnownHostnames(tx, state);

  // Machine exemptions first, before schedules or machines are deleted.
  if (state.classroomIds.length > 0 || state.groupIds.length > 0) {
    const scheduleCondition =
      state.classroomIds.length > 0 && state.groupIds.length > 0
        ? sql`(classroom_id = ANY(${sqlArray(state.classroomIds)}) OR group_id = ANY(${sqlArray(state.groupIds)}))`
        : state.classroomIds.length > 0
          ? sql`classroom_id = ANY(${sqlArray(state.classroomIds)})`
          : sql`group_id = ANY(${sqlArray(state.groupIds)})`;
    const exemptionConditions: SQL[] = [
      sql`classroom_id = ANY(${sqlArray(state.classroomIds)})`,
      sql`group_id = ANY(${sqlArray(state.groupIds)})`,
      sql`schedule_id IN (SELECT id FROM schedules WHERE ${scheduleCondition})`,
    ];
    const deleted = await tx.execute<{ id: string }>(sql`
      DELETE FROM machine_exemptions
      WHERE ${sql.join(exemptionConditions, sql` OR `)}
      RETURNING id
    `);
    counts.exemptions = deleted.rows.length;
  }

  if (allowForgetMachines && state.classroomIds.length > 0) {
    const machinesToRemove = await tx
      .select({ id: openpathSchema.machines.id })
      .from(openpathSchema.machines)
      .where(inArray(openpathSchema.machines.classroomId, state.classroomIds));
    if (machinesToRemove.length > 0) {
      const removed = await removeOrganizationMachines(tx, state.classroomIds);
      counts.machines = removed.length;
      for (const machine of removed) {
        if (machine.hostname && machine.hostname.trim().length > 0) {
          knownHostnames.add(machine.hostname.trim());
        }
      }
    }
  }

  if (state.classroomIds.length > 0) {
    const classroomArray = sqlArray(state.classroomIds);
    const leaseResult = await tx.execute<{ id: string }>(sql`
      DELETE FROM windows_offline_download_transfer_leases
      WHERE download_ref_id IN (
        SELECT id FROM windows_offline_download_refs
        WHERE classroom_id = ANY(${classroomArray})
      )
      RETURNING id
    `);
    counts.downloadLeases = leaseResult.rows.length;

    const refDeleted = await tx.execute<{ id: string }>(sql`
      DELETE FROM windows_offline_download_refs
      WHERE classroom_id = ANY(${classroomArray})
      RETURNING id
    `);
    counts.downloadRefs = refDeleted.rows.length;

    const pinDeleted = await tx.execute<{ id: string }>(sql`
      DELETE FROM classroom_enrollment_pins
      WHERE classroom_id = ANY(${classroomArray})
      RETURNING id
    `);
    counts.enrollmentPins = pinDeleted.rows.length;

    const favoritesDeleted = await tx.execute<{ user_id: string }>(sql`
      DELETE FROM user_favorite_classrooms
      WHERE classroom_id = ANY(${classroomArray})
      RETURNING user_id
    `);
    counts.favorites = favoritesDeleted.rows.length;

    const approvedDeleted = await tx
      .delete(openpathSchema.classroomApprovedApps)
      .where(sql`${openpathSchema.classroomApprovedApps.classroomId} = ANY(${classroomArray})`)
      .returning({ id: openpathSchema.classroomApprovedApps.id });
    counts.approvedApps = approvedDeleted.length;

    const appRequestsDeleted = await tx
      .delete(openpathSchema.classroomAppRequests)
      .where(sql`${openpathSchema.classroomAppRequests.classroomId} = ANY(${classroomArray})`)
      .returning({ id: openpathSchema.classroomAppRequests.id });
    counts.appRequests = appRequestsDeleted.length;
  }

  if (state.classroomIds.length > 0 || state.groupIds.length > 0) {
    const scheduleWhere =
      state.classroomIds.length > 0 && state.groupIds.length > 0
        ? or(
            sql`${openpathSchema.schedules.classroomId} = ANY(${sqlArray(state.classroomIds)})`,
            sql`${openpathSchema.schedules.groupId} = ANY(${sqlArray(state.groupIds)})`
          )!
        : state.classroomIds.length > 0
          ? sql`${openpathSchema.schedules.classroomId} = ANY(${sqlArray(state.classroomIds)})`
          : sql`${openpathSchema.schedules.groupId} = ANY(${sqlArray(state.groupIds)})`;
    const deletedSchedules = await tx
      .delete(openpathSchema.schedules)
      .where(scheduleWhere)
      .returning({ id: openpathSchema.schedules.id });
    counts.schedules = deletedSchedules.length;
  }

  if (state.groupIds.length > 0) {
    const deletedRequests = await tx
      .delete(openpathSchema.requests)
      .where(sql`${openpathSchema.requests.groupId} = ANY(${sqlArray(state.groupIds)})`)
      .returning({ id: openpathSchema.requests.id });
    counts.requests = deletedRequests.length;

    const deletedRules = await tx
      .delete(openpathSchema.whitelistRules)
      .where(sql`${openpathSchema.whitelistRules.groupId} = ANY(${sqlArray(state.groupIds)})`)
      .returning({ id: openpathSchema.whitelistRules.id });
    counts.rules = deletedRules.length;
  }

  for (const groupId of state.groupIds) {
    await removeGroupFromAllRoles(
      groupId,
      tx as unknown as Parameters<typeof removeGroupFromAllRoles>[1]
    );
    await removeGroupIdFromSubscriptionsForUsers(
      groupId,
      state.memberIds,
      tx as unknown as Parameters<typeof removeGroupIdFromSubscriptionsForUsers>[2]
    );
  }

  if (state.classroomIds.length > 0) {
    counts.classrooms = await deleteOrganizationClassrooms(tx, state.classroomIds);
  }

  if (state.groupIds.length > 0) {
    const groupsArray = sqlArray(state.groupIds);
    const membersArray = sqlArray(state.memberIds);
    const foreignPush = await tx
      .select({ id: openpathSchema.pushSubscriptions.id })
      .from(openpathSchema.pushSubscriptions)
      .where(
        sql`${openpathSchema.pushSubscriptions.groupIds} && ${groupsArray}
          AND NOT (${openpathSchema.pushSubscriptions.userId} = ANY(${membersArray}))`
      )
      .limit(1);
    if (foreignPush.length > 0) {
      throw refusal(
        'CONFLICT',
        'Organization deletion blocked: organization_group_used_by_foreign_push',
        'organization_group_used_by_foreign_push'
      );
    }
    const vmBoundConditions: SQL[] = [
      sql`${openpathSchema.classrooms.vmInternetBoundGroupId} = ANY(${groupsArray})`,
    ];
    if (state.classroomIds.length > 0) {
      vmBoundConditions.push(
        sql`NOT (${openpathSchema.classrooms.id} = ANY(${sqlArray(state.classroomIds)}))`
      );
    }
    const foreignVmClassroom = await tx
      .select({ id: openpathSchema.classrooms.id })
      .from(openpathSchema.classrooms)
      .where(and(...vmBoundConditions))
      .limit(1);
    if (foreignVmClassroom.length > 0) {
      throw refusal(
        'CONFLICT',
        'Organization deletion blocked: organization_group_used_by_foreign_classroom',
        'organization_group_used_by_foreign_classroom'
      );
    }
    const deletedGroups = await tx
      .delete(openpathSchema.whitelistGroups)
      .where(sql`${openpathSchema.whitelistGroups.id} = ANY(${groupsArray})`)
      .returning({ id: openpathSchema.whitelistGroups.id });
    counts.groups = deletedGroups.length;
  }

  const legacyTable = await tx.execute<{ exists: boolean }>(sql`
    SELECT to_regclass('public.cp_windows_offline_download_refs') IS NOT NULL AS exists
  `);
  if (legacyTable.rows[0]?.exists) {
    const legacyDeleted = await tx.execute<{ id: string }>(sql`
      DELETE FROM cp_windows_offline_download_refs
      WHERE organization_id = ${organization.id}
         OR classroom_id = ANY(${sqlArray(state.classroomIds)})
      RETURNING id
    `);
    counts.downloadRefs += legacyDeleted.rows.length;
  }

  await tx
    .delete(schema.cpOrganizationClassrooms)
    .where(eq(schema.cpOrganizationClassrooms.organizationId, organization.id));
  await tx
    .delete(schema.cpOrganizationGroups)
    .where(eq(schema.cpOrganizationGroups.organizationId, organization.id));

  if (knownHostnames.size > 0) {
    const lowercase = [...new Set([...knownHostnames].map((name) => name.toLowerCase()))];
    const reports = await tx.execute<{ id: string }>(sql`
      DELETE FROM health_reports hr
      WHERE lower(hr.hostname) = ANY(${sqlArray(lowercase)})
        AND NOT EXISTS (
          SELECT 1 FROM machines m
          WHERE lower(m.hostname) = lower(hr.hostname)
             OR lower(m.reported_hostname) = lower(hr.hostname)
        )
      RETURNING hr.id
    `);
    counts.healthReports = reports.rows.length;
  }

  const deletedInvitations = await tx
    .delete(schema.cpInvitations)
    .where(eq(schema.cpInvitations.organizationId, organization.id))
    .returning({ id: schema.cpInvitations.id });
  counts.invitations = deletedInvitations.length;

  const statusConditions: SQL[] = [
    sql`${schema.cpUserStatus.targetOrganizationId} = ${organization.id}`,
  ];
  if (state.memberIds.length > 0) {
    statusConditions.push(sql`${schema.cpUserStatus.userId} = ANY(${sqlArray(state.memberIds)})`);
  }
  const deletedStatuses = await tx
    .delete(schema.cpUserStatus)
    .where(or(...statusConditions)!)
    .returning({ userId: schema.cpUserStatus.userId });
  counts.userStatuses = deletedStatuses.length;

  const userEmailById = new Map(state.memberUsers.map((user) => [user.id, user.email]));

  for (const membership of state.memberships) {
    const email = userEmailById.get(membership.userId);
    if (email && isPlatformAdminEmail(email)) {
      await tx
        .delete(openpathSchema.roles)
        .where(eq(openpathSchema.roles.userId, membership.userId))
        .returning({ id: openpathSchema.roles.id });
      await tx
        .delete(schema.cpMemberships)
        .where(eq(schema.cpMemberships.id, membership.id))
        .returning({ id: schema.cpMemberships.id });
      continue;
    }

    const result = await deleteUserAccountInTransaction(tx, {
      userId: membership.userId,
      actedBy: null,
      now,
    });
    if (result.deleted) {
      counts.users += 1;
      deletedUserIds.push(membership.userId);
    }
  }

  const leftoverMemberships = await tx
    .delete(schema.cpMemberships)
    .where(eq(schema.cpMemberships.organizationId, organization.id))
    .returning({ id: schema.cpMemberships.id });
  counts.memberships = state.memberships.length;
  if (leftoverMemberships.length > 0 && state.memberships.length === 0) {
    counts.memberships = leftoverMemberships.length;
  }

  const deletedEntitlements = await tx
    .delete(schema.cpOrganizationEntitlements)
    .where(eq(schema.cpOrganizationEntitlements.organizationId, organization.id))
    .returning({ organizationId: schema.cpOrganizationEntitlements.organizationId });
  counts.entitlements = deletedEntitlements.length;

  const manualScope: SQL[] = [eq(schema.cpBillingManualRequests.organizationId, organization.id)];
  if (state.deletableMemberIds.length > 0) {
    manualScope.push(
      and(
        isNull(schema.cpBillingManualRequests.organizationId),
        inArray(schema.cpBillingManualRequests.userId, state.deletableMemberIds)
      )!
    );
  }
  const billingManualIds = await tx
    .select({ id: schema.cpBillingManualRequests.id })
    .from(schema.cpBillingManualRequests)
    .where(or(...manualScope));

  const checkoutScope: SQL[] = [
    eq(schema.cpBillingCheckoutIntents.organizationId, organization.id),
  ];
  if (state.deletableMemberIds.length > 0) {
    checkoutScope.push(
      and(
        isNull(schema.cpBillingCheckoutIntents.organizationId),
        inArray(schema.cpBillingCheckoutIntents.userId, state.deletableMemberIds)
      )!
    );
  }
  const checkoutIds = await tx
    .select({ id: schema.cpBillingCheckoutIntents.id })
    .from(schema.cpBillingCheckoutIntents)
    .where(or(...checkoutScope));

  const manualIdList = billingManualIds.map((row) => row.id);
  const checkoutIdList = checkoutIds.map((row) => row.id);
  const billingAuditConditions: SQL[] = [
    sql`${schema.cpBillingAuditEvents.organizationId} = ${organization.id}`,
    sql`(${schema.cpBillingAuditEvents.targetType} = 'organization_entitlement' AND ${schema.cpBillingAuditEvents.targetId} = ${organization.id})`,
  ];
  if (manualIdList.length > 0) {
    billingAuditConditions.push(
      sql`(${schema.cpBillingAuditEvents.targetType} = 'billing_manual_request' AND ${schema.cpBillingAuditEvents.targetId} = ANY(${sqlArray(manualIdList)}))`
    );
  }
  if (checkoutIdList.length > 0) {
    billingAuditConditions.push(
      sql`(${schema.cpBillingAuditEvents.targetType} = 'billing_checkout_intent' AND ${schema.cpBillingAuditEvents.targetId} = ANY(${sqlArray(checkoutIdList)}))`
    );
  }
  const deletedBillingAudit = await tx
    .delete(schema.cpBillingAuditEvents)
    .where(or(...billingAuditConditions)!)
    .returning({ id: schema.cpBillingAuditEvents.id });
  counts.billingAuditEvents = deletedBillingAudit.length;

  if (manualIdList.length > 0) {
    const deletedManual = await tx
      .delete(schema.cpBillingManualRequests)
      .where(inArray(schema.cpBillingManualRequests.id, manualIdList))
      .returning({ id: schema.cpBillingManualRequests.id });
    counts.billingManualRequests = deletedManual.length;
  }
  if (checkoutIdList.length > 0) {
    const deletedCheckout = await tx
      .delete(schema.cpBillingCheckoutIntents)
      .where(inArray(schema.cpBillingCheckoutIntents.id, checkoutIdList))
      .returning({ id: schema.cpBillingCheckoutIntents.id });
    counts.billingCheckoutIntents = deletedCheckout.length;
  }

  const deletedAuditEvents = await tx
    .delete(schema.cpAuditEvents)
    .where(eq(schema.cpAuditEvents.organizationId, organization.id))
    .returning({ id: schema.cpAuditEvents.id });
  counts.auditEvents = deletedAuditEvents.length;

  const deletedOperations = await tx
    .delete(schema.cpMutationOperations)
    .where(
      and(
        eq(schema.cpMutationOperations.organizationId, organization.id),
        ne(schema.cpMutationOperations.operationType, ORGANIZATION_DELETE_OPERATION_TYPE)
      )
    )
    .returning({ id: schema.cpMutationOperations.id });
  counts.mutationOperations = deletedOperations.length;

  if (state.deletableMemberIds.length > 0) {
    const deletedMemberOperations = await tx
      .delete(schema.cpMutationOperations)
      .where(
        and(
          isNull(schema.cpMutationOperations.organizationId),
          ne(schema.cpMutationOperations.operationType, ORGANIZATION_DELETE_OPERATION_TYPE),
          or(
            inArray(schema.cpMutationOperations.userId, state.deletableMemberIds),
            and(
              eq(schema.cpMutationOperations.operationType, 'onboarding.create_organization'),
              inArray(schema.cpMutationOperations.idempotencyKey, state.deletableMemberIds)
            )
          )!
        )
      )
      .returning({ id: schema.cpMutationOperations.id });
    counts.mutationOperations += deletedMemberOperations.length;
  }

  const deletedOrganization = await tx
    .delete(schema.cpOrganizations)
    .where(eq(schema.cpOrganizations.id, organization.id))
    .returning({ id: schema.cpOrganizations.id });
  if (deletedOrganization.length !== 1) {
    throw new Error('Organization row disappeared during deletion');
  }

  const previousMetadata = (existingNote?.metadata ?? {}) as Record<string, unknown>;
  const metadataArray = (key: string): string[] => {
    const value = previousMetadata[key];
    return Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === 'string')
      : [];
  };
  const metadata = {
    organizationId: organization.id,
    userIds: uniqueSorted([...metadataArray('userIds'), ...deletedUserIds]),
    classroomIds: uniqueSorted([...metadataArray('classroomIds'), ...state.classroomIds]),
    groupIds: uniqueSorted([...metadataArray('groupIds'), ...state.groupIds]),
    deletedAt: now.toISOString(),
  };
  const resultPayload = { counts };
  await tx
    .insert(schema.cpMutationOperations)
    .values({
      id: generateId('mut'),
      operationType: ORGANIZATION_DELETE_OPERATION_TYPE,
      idempotencyKey: organization.id,
      status: 'completed',
      currentStep: 'completed',
      organizationId: null,
      userId: actedBy,
      metadata,
      result: resultPayload,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      completedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        schema.cpMutationOperations.operationType,
        schema.cpMutationOperations.idempotencyKey,
      ],
      set: {
        status: 'completed',
        currentStep: 'completed',
        organizationId: null,
        userId: actedBy,
        metadata,
        result: resultPayload,
        lastError: null,
        updatedAt: now,
        completedAt: now,
      },
    });

  return {
    organizationId: organization.id,
    deletedAt: metadata.deletedAt,
    userIds: metadata.userIds,
    classroomIds: metadata.classroomIds,
    groupIds: metadata.groupIds,
    counts,
  };
}

export async function deleteOrganization(
  params: DeleteOrganizationParams
): Promise<OrganizationDeletionReceipt> {
  const now = params.now ?? new Date();
  return db.transaction(async (tx) => {
    const state = await lockAndLoadState(tx, params.organizationId);
    if (!state) {
      // A concurrent deletion may have committed while this transaction was
      // waiting for the organization row lock; read the note after the lock.
      const existingNote = await findDeletionNote(tx, params.organizationId);
      if (existingNote && existingNote.status === 'completed') {
        return receiptFromOperation(existingNote);
      }
      throw refusal('NOT_FOUND', 'Organization not found', 'organization_not_found');
    }
    const existingNote = await findDeletionNote(tx, params.organizationId);

    assertDeletionName(state, params.confirmationName);
    const blockers = await collectBlockers(tx, state);
    if (blockers.length > 0) {
      throw refusal('CONFLICT', `Organization deletion blocked: ${blockers[0]!}`, blockers[0]!);
    }

    return deleteOrganizationInTransaction(tx, state, {
      now,
      actedBy: params.actedBy,
      existingNote,
      allowForgetMachines: false,
    });
  });
}

type CanaryCandidate = {
  id: string;
  [key: string]: unknown;
};

function hasPostgresErrorCode(error: unknown, expected: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    if ('code' in current && String((current as { code?: unknown }).code) === expected) {
      return true;
    }
    current = 'cause' in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return false;
}

const CANARY_CANDIDATE_PAGE_SIZE = 100;

async function findCanaryCandidates(
  executor: DbExecutor,
  now: Date,
  afterId: string
): Promise<CanaryCandidate[]> {
  const olderThan = new Date(now.getTime() - CANARY_CLEANUP_MIN_AGE_DAYS * DAY_MS);
  const machinesCutoff = new Date(now.getTime() - CANARY_CLEANUP_MACHINE_QUIET_DAYS * DAY_MS);
  const result = await executor.execute<CanaryCandidate>(sql`
    SELECT o.id
    FROM cp_organizations o
    WHERE o.id > ${afterId}
      AND o.name LIKE ${`${CANARY_NAME_PREFIX}%`}
      AND o.created_at IS NOT NULL
      AND o.created_at > ${CANARY_CLEANUP_SINCE}
      AND o.created_at < ${olderThan}
      AND EXISTS (
        SELECT 1 FROM cp_memberships m WHERE m.organization_id = o.id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM cp_memberships m
        LEFT JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = o.id
          AND (u.id IS NULL OR lower(u.email) !~ ${CANARY_EMAIL_PATTERN})
      )
      AND NOT EXISTS (
        SELECT 1
        FROM machines mc
        JOIN cp_organization_classrooms l ON l.classroom_id = mc.classroom_id
        WHERE l.organization_id = o.id
          AND (
            mc.last_seen >= ${machinesCutoff}
            OR (
              mc.last_seen IS NULL
              AND (mc.created_at IS NULL OR mc.created_at >= ${machinesCutoff})
            )
          )
      )
    ORDER BY o.id ASC
    LIMIT ${CANARY_CANDIDATE_PAGE_SIZE}
  `);
  return result.rows;
}

async function canaryConditionsStillHold(
  tx: Transaction,
  state: DeletionState,
  now: Date,
  machineRows: Array<{ id: string; lastSeen: Date | null; createdAt: Date | null }>
): Promise<boolean> {
  const olderThan = new Date(now.getTime() - CANARY_CLEANUP_MIN_AGE_DAYS * DAY_MS);
  const machinesCutoff = new Date(now.getTime() - CANARY_CLEANUP_MACHINE_QUIET_DAYS * DAY_MS);
  const org = state.organization;

  if (!org.name.startsWith(CANARY_NAME_PREFIX)) return false;
  if (!org.createdAt) return false;
  if (!(org.createdAt.getTime() > CANARY_CLEANUP_SINCE.getTime())) return false;
  if (!(org.createdAt.getTime() < olderThan.getTime())) return false;

  if (state.memberships.length === 0) return false;
  const users =
    state.memberIds.length > 0
      ? await tx
          .select({ id: openpathSchema.users.id, email: openpathSchema.users.email })
          .from(openpathSchema.users)
          .where(inArray(openpathSchema.users.id, state.memberIds))
      : [];
  const emailById = new Map(users.map((user) => [user.id, user.email]));
  for (const membership of state.memberships) {
    const email = emailById.get(membership.userId);
    if (!email || !CANARY_EMAIL_JS_PATTERN.test(email.toLowerCase())) {
      return false;
    }
  }

  for (const machine of machineRows) {
    const rawActivity = machine.lastSeen ?? machine.createdAt;
    const activityAt = rawActivity ? new Date(rawActivity) : null;
    if (
      !activityAt ||
      Number.isNaN(activityAt.getTime()) ||
      activityAt.getTime() >= machinesCutoff.getTime()
    ) {
      return false;
    }
  }

  const blockers = await collectBlockers(tx, state, { ignoreMachines: true });
  return blockers.length === 0;
}

export interface CanaryCleanupResult {
  deleted: number;
  failed: number;
  skipped: number;
}

/**
 * Daily deletion of disposable test organizations. It is intentionally only
 * reachable from the retention task: the normal deleteOrganization path never
 * forgets machines or skips the machine blocker.
 */
export async function deleteCanaryOrganizations(
  now: Date = new Date()
): Promise<CanaryCleanupResult> {
  let deleted = 0;
  let failed = 0;
  let skipped = 0;
  let afterId = '';

  while (deleted < CANARY_CLEANUP_MAX_ORGANIZATIONS && failed < CANARY_CLEANUP_MAX_ORGANIZATIONS) {
    const candidates = await findCanaryCandidates(db, now, afterId);
    if (candidates.length === 0) break;

    for (const candidate of candidates) {
      if (
        deleted >= CANARY_CLEANUP_MAX_ORGANIZATIONS ||
        failed >= CANARY_CLEANUP_MAX_ORGANIZATIONS
      ) {
        break;
      }
      afterId = candidate.id;
      try {
        const outcome = await db.transaction(async (tx) => {
          const state = await lockAndLoadState(tx, candidate.id);
          if (!state) return 'skipped' as const;

          const machineRows =
            state.classroomIds.length > 0
              ? (
                  await tx.execute<{
                    id: string;
                    lastSeen: Date | null;
                    createdAt: Date | null;
                  }>(sql`
                    SELECT id, last_seen AS "lastSeen", created_at AS "createdAt"
                    FROM machines
                    WHERE classroom_id = ANY(${sqlArray(state.classroomIds)})
                    ORDER BY id ASC
                    FOR UPDATE NOWAIT
                  `)
                ).rows
              : [];

          if (!(await canaryConditionsStillHold(tx, state, now, machineRows))) {
            return 'skipped' as const;
          }

          const existingNote = await findDeletionNote(tx, state.organization.id);
          await deleteOrganizationInTransaction(tx, state, {
            now,
            actedBy: null,
            existingNote,
            allowForgetMachines: true,
          });
          return 'deleted' as const;
        });
        if (outcome === 'deleted') deleted += 1;
        else skipped += 1;
      } catch (error) {
        if (hasPostgresErrorCode(error, '55P03')) {
          skipped += 1;
          continue;
        }
        failed += 1;
        logger.warn('Privacy retention canary organization failed', {
          organizationId: candidate.id,
          error: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
  }

  return { deleted, failed, skipped };
}
