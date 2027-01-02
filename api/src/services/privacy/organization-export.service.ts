import { and, asc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';

import { db } from '../../db/index.js';
import { openpathSchema } from '../../db/openpath-repos/organization-privacy.repo.js';
import * as schema from '../../db/schema.js';
import { refusal } from '../../lib/trpc-errors.js';
import { isPlatformAdminEmail } from '../billing/billing-utils.js';
import { recordAuditEvent } from '../audit-core.service.js';

export const ORGANIZATION_EXPORT_FORMAT_VERSION = 1;

export interface ExportOrganizationParams {
  organizationId: string;
  actedBy?: string | null;
  now?: Date;
}

const SENSITIVE_METADATA_KEY = /(token|hash|pin|password|secret|google|stripe)/i;

function sanitizeMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeMetadata);
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_METADATA_KEY.test(key)) continue;
      result[key] = sanitizeMetadata(entry);
    }
    return result;
  }
  return value;
}

function sqlArray(values: readonly string[]): SQL {
  if (values.length === 0) return sql`ARRAY[]::text[]`;
  return sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `
  )}]::text[]`;
}

function normalizeOrganizationId(
  input: string | ExportOrganizationParams
): ExportOrganizationParams {
  return typeof input === 'string' ? { organizationId: input } : input;
}

export async function exportOrganization(input: string | ExportOrganizationParams): Promise<{
  formatVersion: number;
  exportedAt: string;
  organization: {
    id: string;
    name: string;
    createdBy: string;
    createdAt: string | null;
  };
  people: Array<{
    userId: string;
    name: string | null;
    email: string | null;
    role: string;
    joinedAt: string | null;
  }>;
  classrooms: Array<Record<string, unknown>>;
  groups: Array<Record<string, unknown>>;
  machines: Array<Record<string, unknown>>;
  schedules: Array<Record<string, unknown>>;
  requests: Array<Record<string, unknown>>;
  classroomAppRequests: Array<Record<string, unknown>>;
  classroomApprovedApps: Array<Record<string, unknown>>;
  invitations: Array<Record<string, unknown>>;
  signupRequests: Array<Record<string, unknown>>;
  auditEvents: Array<Record<string, unknown>>;
  healthReports: Array<Record<string, unknown>>;
}> {
  const params = normalizeOrganizationId(input);
  const now = params.now ?? new Date();

  const snapshot = await db.transaction(
    async (tx) => {
      const [organization] = await tx
        .select({
          id: schema.cpOrganizations.id,
          name: schema.cpOrganizations.name,
          createdBy: schema.cpOrganizations.createdBy,
          createdAt: schema.cpOrganizations.createdAt,
        })
        .from(schema.cpOrganizations)
        .where(eq(schema.cpOrganizations.id, params.organizationId))
        .limit(1);

      if (!organization) {
        throw refusal('NOT_FOUND', 'Organization not found', 'organization_not_found');
      }

      const membershipRows = await tx
        .select({
          userId: schema.cpMemberships.userId,
          role: schema.cpMemberships.role,
          joinedAt: schema.cpMemberships.createdAt,
          name: openpathSchema.users.name,
          email: openpathSchema.users.email,
        })
        .from(schema.cpMemberships)
        .leftJoin(openpathSchema.users, eq(openpathSchema.users.id, schema.cpMemberships.userId))
        .where(eq(schema.cpMemberships.organizationId, organization.id))
        .orderBy(asc(schema.cpMemberships.userId));

      const memberIds = [...new Set(membershipRows.map((row) => row.userId))];
      const deletableMemberIds = [
        ...new Set(
          membershipRows
            .filter((row) => !(row.email && isPlatformAdminEmail(row.email)))
            .map((row) => row.userId)
        ),
      ];

      const classroomRows = await tx
        .select({
          id: openpathSchema.classrooms.id,
          name: openpathSchema.classrooms.name,
          displayName: openpathSchema.classrooms.displayName,
          defaultGroupId: openpathSchema.classrooms.defaultGroupId,
          activeGroupId: openpathSchema.classrooms.activeGroupId,
          activeUnrestricted: openpathSchema.classrooms.activeUnrestricted,
          captivePortalDomains: openpathSchema.classrooms.captivePortalDomains,
          vmInternetBlocked: openpathSchema.classrooms.vmInternetBlocked,
          vmInternetAllowedUntil: openpathSchema.classrooms.vmInternetAllowedUntil,
          vmInternetBoundGroupId: openpathSchema.classrooms.vmInternetBoundGroupId,
          vmInternetBoundGroupSource: openpathSchema.classrooms.vmInternetBoundGroupSource,
          exclusiveAccess: openpathSchema.classrooms.exclusiveAccess,
          exclusiveTeacherId: openpathSchema.classrooms.exclusiveTeacherId,
          createdAt: openpathSchema.classrooms.createdAt,
          updatedAt: openpathSchema.classrooms.updatedAt,
        })
        .from(schema.cpOrganizationClassrooms)
        .innerJoin(
          openpathSchema.classrooms,
          eq(openpathSchema.classrooms.id, schema.cpOrganizationClassrooms.classroomId)
        )
        .where(eq(schema.cpOrganizationClassrooms.organizationId, organization.id))
        .orderBy(asc(openpathSchema.classrooms.id));

      const classroomIds = classroomRows.map((row) => row.id);

      const groupRows = await tx
        .select({
          id: openpathSchema.whitelistGroups.id,
          name: openpathSchema.whitelistGroups.name,
          displayName: openpathSchema.whitelistGroups.displayName,
          enabled: openpathSchema.whitelistGroups.enabled,
          visibility: schema.cpOrganizationGroups.visibility,
          publicName: schema.cpOrganizationGroups.publicName,
          ownerUserId: openpathSchema.whitelistGroups.ownerUserId,
          createdAt: openpathSchema.whitelistGroups.createdAt,
          updatedAt: openpathSchema.whitelistGroups.updatedAt,
          linkedAt: schema.cpOrganizationGroups.createdAt,
        })
        .from(schema.cpOrganizationGroups)
        .innerJoin(
          openpathSchema.whitelistGroups,
          eq(openpathSchema.whitelistGroups.id, schema.cpOrganizationGroups.groupId)
        )
        .where(eq(schema.cpOrganizationGroups.organizationId, organization.id))
        .orderBy(asc(openpathSchema.whitelistGroups.id));

      const groupIds = groupRows.map((row) => row.id);

      const ruleRows =
        groupIds.length === 0
          ? []
          : await tx
              .select({
                id: openpathSchema.whitelistRules.id,
                groupId: openpathSchema.whitelistRules.groupId,
                type: openpathSchema.whitelistRules.type,
                value: openpathSchema.whitelistRules.value,
                enabled: openpathSchema.whitelistRules.enabled,
                comment: openpathSchema.whitelistRules.comment,
                expiresAt: openpathSchema.whitelistRules.expiresAt,
                boundClassroomId: openpathSchema.whitelistRules.boundClassroomId,
                boundGroupSource: openpathSchema.whitelistRules.boundGroupSource,
                restoreDisabled: openpathSchema.whitelistRules.restoreDisabled,
                createdAt: openpathSchema.whitelistRules.createdAt,
              })
              .from(openpathSchema.whitelistRules)
              .where(inArray(openpathSchema.whitelistRules.groupId, groupIds))
              .orderBy(asc(openpathSchema.whitelistRules.id));

      const rulesByGroup = new Map<string, Array<Record<string, unknown>>>();
      for (const rule of ruleRows) {
        const entries = rulesByGroup.get(rule.groupId) ?? [];
        entries.push(rule);
        rulesByGroup.set(rule.groupId, entries);
      }

      const groups = groupRows.map((group) => ({
        ...group,
        rules: rulesByGroup.get(group.id) ?? [],
      }));

      const machineRows =
        classroomIds.length === 0
          ? []
          : await tx
              .select({
                id: openpathSchema.machines.id,
                classroomId: openpathSchema.machines.classroomId,
                hostname: openpathSchema.machines.hostname,
                reportedHostname: openpathSchema.machines.reportedHostname,
                version: openpathSchema.machines.version,
                lastSeen: openpathSchema.machines.lastSeen,
                agentRing: openpathSchema.machines.agentRing,
                createdAt: openpathSchema.machines.createdAt,
                updatedAt: openpathSchema.machines.updatedAt,
              })
              .from(openpathSchema.machines)
              .where(inArray(openpathSchema.machines.classroomId, classroomIds))
              .orderBy(asc(openpathSchema.machines.id));

      const schedules =
        classroomIds.length === 0
          ? []
          : await tx
              .select({
                id: openpathSchema.schedules.id,
                classroomId: openpathSchema.schedules.classroomId,
                teacherId: openpathSchema.schedules.teacherId,
                groupId: openpathSchema.schedules.groupId,
                dayOfWeek: openpathSchema.schedules.dayOfWeek,
                startTime: openpathSchema.schedules.startTime,
                endTime: openpathSchema.schedules.endTime,
                startAt: openpathSchema.schedules.startAt,
                endAt: openpathSchema.schedules.endAt,
                recurrence: openpathSchema.schedules.recurrence,
                createdAt: openpathSchema.schedules.createdAt,
                updatedAt: openpathSchema.schedules.updatedAt,
              })
              .from(openpathSchema.schedules)
              .where(sql`${openpathSchema.schedules.classroomId} = ANY(${sqlArray(classroomIds)})`)
              .orderBy(asc(openpathSchema.schedules.id));

      const requests =
        groupIds.length === 0
          ? []
          : await tx
              .select({
                id: openpathSchema.requests.id,
                domain: openpathSchema.requests.domain,
                reason: openpathSchema.requests.reason,
                requesterEmail: openpathSchema.requests.requesterEmail,
                groupId: openpathSchema.requests.groupId,
                source: openpathSchema.requests.source,
                machineHostname: openpathSchema.requests.machineHostname,
                originHost: openpathSchema.requests.originHost,
                originPage: openpathSchema.requests.originPage,
                clientVersion: openpathSchema.requests.clientVersion,
                errorType: openpathSchema.requests.errorType,
                status: openpathSchema.requests.status,
                createdAt: openpathSchema.requests.createdAt,
                updatedAt: openpathSchema.requests.updatedAt,
                resolvedAt: openpathSchema.requests.resolvedAt,
                resolvedBy: openpathSchema.requests.resolvedBy,
                resolutionNote: openpathSchema.requests.resolutionNote,
              })
              .from(openpathSchema.requests)
              .where(inArray(openpathSchema.requests.groupId, groupIds))
              .orderBy(asc(openpathSchema.requests.id));

      const classroomAppRequests =
        classroomIds.length === 0
          ? []
          : await tx
              .select({
                id: openpathSchema.classroomAppRequests.id,
                classroomId: openpathSchema.classroomAppRequests.classroomId,
                publisherName: openpathSchema.classroomAppRequests.publisherName,
                productName: openpathSchema.classroomAppRequests.productName,
                displayName: openpathSchema.classroomAppRequests.displayName,
                sampleBinary: openpathSchema.classroomAppRequests.sampleBinary,
                reason: openpathSchema.classroomAppRequests.reason,
                clientVersion: openpathSchema.classroomAppRequests.clientVersion,
                status: openpathSchema.classroomAppRequests.status,
                requestCount: openpathSchema.classroomAppRequests.requestCount,
                machineHostnames: openpathSchema.classroomAppRequests.machineHostnames,
                createdAt: openpathSchema.classroomAppRequests.createdAt,
                updatedAt: openpathSchema.classroomAppRequests.updatedAt,
                resolvedAt: openpathSchema.classroomAppRequests.resolvedAt,
                resolvedBy: openpathSchema.classroomAppRequests.resolvedBy,
                resolutionNote: openpathSchema.classroomAppRequests.resolutionNote,
              })
              .from(openpathSchema.classroomAppRequests)
              .where(inArray(openpathSchema.classroomAppRequests.classroomId, classroomIds))
              .orderBy(asc(openpathSchema.classroomAppRequests.id));

      const classroomApprovedApps =
        classroomIds.length === 0
          ? []
          : await tx
              .select({
                id: openpathSchema.classroomApprovedApps.id,
                classroomId: openpathSchema.classroomApprovedApps.classroomId,
                publisherName: openpathSchema.classroomApprovedApps.publisherName,
                productName: openpathSchema.classroomApprovedApps.productName,
                approvedBy: openpathSchema.classroomApprovedApps.approvedBy,
                approvedAt: openpathSchema.classroomApprovedApps.approvedAt,
                sourceRequestId: openpathSchema.classroomApprovedApps.sourceRequestId,
              })
              .from(openpathSchema.classroomApprovedApps)
              .where(inArray(openpathSchema.classroomApprovedApps.classroomId, classroomIds))
              .orderBy(asc(openpathSchema.classroomApprovedApps.id));

      const invitations = await tx
        .select({
          id: schema.cpInvitations.id,
          organizationId: schema.cpInvitations.organizationId,
          email: schema.cpInvitations.email,
          name: schema.cpInvitations.name,
          role: schema.cpInvitations.role,
          invitedBy: schema.cpInvitations.invitedBy,
          createdAt: schema.cpInvitations.createdAt,
          expiresAt: schema.cpInvitations.expiresAt,
        })
        .from(schema.cpInvitations)
        .where(eq(schema.cpInvitations.organizationId, organization.id))
        .orderBy(asc(schema.cpInvitations.id));

      const signupConditions: SQL[] = [
        eq(schema.cpBillingManualRequests.organizationId, organization.id),
      ];
      if (deletableMemberIds.length > 0) {
        signupConditions.push(
          and(
            isNull(schema.cpBillingManualRequests.organizationId),
            inArray(schema.cpBillingManualRequests.userId, deletableMemberIds),
            sql`lower(trim(${schema.cpBillingManualRequests.organizationName})) = lower(trim(${organization.name}))`
          )!
        );
      }
      const signupRequests = await tx
        .select({
          id: schema.cpBillingManualRequests.id,
          userId: schema.cpBillingManualRequests.userId,
          organizationId: schema.cpBillingManualRequests.organizationId,
          organizationName: schema.cpBillingManualRequests.organizationName,
          kind: schema.cpBillingManualRequests.kind,
          classrooms: schema.cpBillingManualRequests.classrooms,
          status: schema.cpBillingManualRequests.status,
          note: schema.cpBillingManualRequests.note,
          resolutionNote: schema.cpBillingManualRequests.resolutionNote,
          reviewedBy: schema.cpBillingManualRequests.reviewedBy,
          reviewedAt: schema.cpBillingManualRequests.reviewedAt,
          createdAt: schema.cpBillingManualRequests.createdAt,
          updatedAt: schema.cpBillingManualRequests.updatedAt,
        })
        .from(schema.cpBillingManualRequests)
        .where(or(...signupConditions))
        .orderBy(asc(schema.cpBillingManualRequests.id));

      const auditRows = await tx
        .select({
          id: schema.cpAuditEvents.id,
          organizationId: schema.cpAuditEvents.organizationId,
          actorUserId: schema.cpAuditEvents.actorUserId,
          action: schema.cpAuditEvents.action,
          targetType: schema.cpAuditEvents.targetType,
          targetId: schema.cpAuditEvents.targetId,
          metadata: schema.cpAuditEvents.metadata,
          createdAt: schema.cpAuditEvents.createdAt,
        })
        .from(schema.cpAuditEvents)
        .where(eq(schema.cpAuditEvents.organizationId, organization.id))
        .orderBy(asc(schema.cpAuditEvents.id));

      const auditEvents = auditRows.map((event) => ({
        ...event,
        metadata: sanitizeMetadata(event.metadata),
      }));

      const knownHostnames = [
        ...new Set(
          machineRows
            .map((machine) => machine.hostname)
            .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
            .map((value) => value.trim().toLowerCase())
        ),
      ];

      const healthReports =
        knownHostnames.length === 0
          ? []
          : await tx
              .select({
                id: openpathSchema.healthReports.id,
                hostname: openpathSchema.healthReports.hostname,
                status: openpathSchema.healthReports.status,
                dnsmasqRunning: openpathSchema.healthReports.dnsmasqRunning,
                dnsResolving: openpathSchema.healthReports.dnsResolving,
                firewallActive: openpathSchema.healthReports.firewallActive,
                whitelistAgeHours: openpathSchema.healthReports.whitelistAgeHours,
                captivePortalMode: openpathSchema.healthReports.captivePortalMode,
                healthReportFailStreak: openpathSchema.healthReports.healthReportFailStreak,
                failCount: openpathSchema.healthReports.failCount,
                actions: openpathSchema.healthReports.actions,
                reasonCodes: openpathSchema.healthReports.reasonCodes,
                version: openpathSchema.healthReports.version,
                reportedAt: openpathSchema.healthReports.reportedAt,
              })
              .from(openpathSchema.healthReports)
              .where(
                sql`lower(${openpathSchema.healthReports.hostname}) = ANY(${sqlArray(knownHostnames)})`
              )
              .orderBy(asc(openpathSchema.healthReports.reportedAt));

      const people = membershipRows.map((row) => ({
        userId: row.userId,
        name: row.name ?? null,
        email: row.email ?? null,
        role: row.role,
        joinedAt: row.joinedAt ? row.joinedAt.toISOString() : null,
      }));

      return {
        organization,
        people,
        classrooms: classroomRows,
        groups,
        machines: machineRows,
        schedules,
        requests,
        classroomAppRequests,
        classroomApprovedApps,
        invitations,
        signupRequests,
        auditEvents,
        healthReports,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  );

  const actorUserId = params.actedBy ?? snapshot.organization.createdBy;
  await recordAuditEvent({
    organizationId: snapshot.organization.id,
    actorUserId,
    action: 'organization.exported',
    targetType: 'organization',
    targetId: snapshot.organization.id,
    metadata: { formatVersion: ORGANIZATION_EXPORT_FORMAT_VERSION },
  });

  return {
    formatVersion: ORGANIZATION_EXPORT_FORMAT_VERSION,
    exportedAt: now.toISOString(),
    organization: {
      id: snapshot.organization.id,
      name: snapshot.organization.name,
      createdBy: snapshot.organization.createdBy,
      createdAt: snapshot.organization.createdAt
        ? snapshot.organization.createdAt.toISOString()
        : null,
    },
    people: snapshot.people,
    classrooms: snapshot.classrooms,
    groups: snapshot.groups,
    machines: snapshot.machines,
    schedules: snapshot.schedules,
    requests: snapshot.requests,
    classroomAppRequests: snapshot.classroomAppRequests,
    classroomApprovedApps: snapshot.classroomApprovedApps,
    invitations: snapshot.invitations,
    signupRequests: snapshot.signupRequests,
    auditEvents: snapshot.auditEvents,
    healthReports: snapshot.healthReports,
  };
}
