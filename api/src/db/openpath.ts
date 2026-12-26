import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import {
  pgTable,
  varchar,
  text,
  timestamp,
  boolean,
  integer,
  jsonb,
  unique,
  uniqueIndex,
  index,
  check,
  uuid,
  time,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { logger } from '../lib/logger.js';
import { closePool, pool } from './pool.js';

export const openpathDb = drizzle(pool);

const DEFAULT_OPENPATH_DB_EVENTS_CHANNEL = 'openpath_events';

export type OpenPathDbEventPayload =
  | { type: 'group'; groupId: string; origin?: string }
  | { type: 'classroom'; classroomId: string; origin?: string }
  | { type: 'machine-refresh'; hostnames: string[]; origin?: string }
  | { type: 'broadcast'; origin?: string };

export function resolveOpenPathDbEventsChannel(): string {
  const raw = process.env.OPENPATH_DB_EVENTS_CHANNEL ?? DEFAULT_OPENPATH_DB_EVENTS_CHANNEL;
  return /^[a-zA-Z0-9_]+$/.test(raw) ? raw : DEFAULT_OPENPATH_DB_EVENTS_CHANNEL;
}

export async function notifyOpenPathEvent(event: OpenPathDbEventPayload): Promise<void> {
  try {
    await pool.query('SELECT pg_notify($1, $2)', [
      resolveOpenPathDbEventsChannel(),
      JSON.stringify(event),
    ]);
  } catch (err) {
    // Best-effort: notifications should not break normal operations.
    logger.warn('Failed to NOTIFY OpenPath DB events channel', {
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function closeOpenPathConnection(): Promise<void> {
  await closePool();
}

export const roles = pgTable('roles', {
  id: varchar('id', { length: 50 }).primaryKey(),
  userId: varchar('user_id', { length: 50 }).notNull(),
  role: varchar('role', { length: 20 }).notNull(),
  groupIds: text('group_ids').array(),
  createdBy: varchar('created_by', { length: 50 }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const roleGroups = pgTable(
  'role_groups',
  {
    roleId: varchar('role_id', { length: 50 }).notNull(),
    groupId: varchar('group_id', { length: 50 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.roleId, table.groupId] }),
    index('role_groups_role_id_idx').on(table.roleId),
    index('role_groups_group_id_idx').on(table.groupId),
  ]
);

export const users = pgTable('users', {
  id: varchar('id', { length: 50 }).primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  name: varchar('name', { length: 255 }).notNull(),
  passwordHash: varchar('password_hash', { length: 255 }),
  googleId: varchar('google_id', { length: 255 }).unique(),
  isActive: boolean('is_active').default(true).notNull(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

export const classrooms = pgTable('classrooms', {
  id: varchar('id', { length: 50 }).primaryKey(),
  name: varchar('name', { length: 100 }).notNull().unique(),
  displayName: varchar('display_name', { length: 255 }).notNull(),
  defaultGroupId: varchar('default_group_id', { length: 50 }),
  activeGroupId: varchar('active_group_id', { length: 50 }),
  activeUnrestricted: boolean('active_unrestricted').default(false).notNull(),
  captivePortalDomains: text('captive_portal_domains')
    .array()
    .default(sql`'{}'::text[]`)
    .notNull(),
  // Internet and USB of virtual machines. Written only by
  // openpath-repos/classroom-vm-internet.repo.ts.
  vmInternetBlocked: boolean('vm_internet_blocked').default(true).notNull(),
  vmInternetAllowedUntil: timestamp('vm_internet_allowed_until', { withTimezone: true }),
  vmInternetBoundGroupId: varchar('vm_internet_bound_group_id', { length: 50 }),
  vmInternetBoundGroupSource: varchar('vm_internet_bound_group_source', { length: 16 }),
  // Classroom reserved for one teacher and administrators. Written only by
  // openpath-repos/classroom-exclusive-access.repo.ts.
  exclusiveAccess: boolean('exclusive_access').default(false).notNull(),
  exclusiveTeacherId: varchar('exclusive_teacher_id', { length: 50 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

export const whitelistGroups = pgTable('whitelist_groups', {
  id: varchar('id', { length: 50 }).primaryKey(),
  name: varchar('name', { length: 100 }).notNull().unique(),
  displayName: varchar('display_name', { length: 255 }).notNull(),
  enabled: integer('enabled').default(1).notNull(),
  ownerUserId: varchar('owner_user_id', { length: 50 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

export const whitelistRules = pgTable(
  'whitelist_rules',
  {
    id: varchar('id', { length: 50 }).primaryKey(),
    groupId: varchar('group_id', { length: 50 }).notNull(),
    type: varchar('type', { length: 50 }).notNull(),
    value: varchar('value', { length: 500 }).notNull(),
    enabled: integer('enabled').default(1).notNull(), // 1=active, 0=disabled (rule-level toggle)
    comment: text('comment'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    boundClassroomId: varchar('bound_classroom_id', { length: 50 }).references(
      () => classrooms.id,
      {
        onDelete: 'set null',
      }
    ),
    boundGroupSource: varchar('bound_group_source', { length: 20 }),
    restoreDisabled: boolean('restore_disabled').default(false).notNull(),
  },
  (table) => ({
    // Unique constraint for ON CONFLICT DO NOTHING
    groupTypeValueUnique: unique('whitelist_rules_group_type_value_key').on(
      table.groupId,
      table.type,
      table.value
    ),
  })
);

export const machines = pgTable('machines', {
  id: varchar('id', { length: 50 }).primaryKey(),
  hostname: varchar('hostname', { length: 255 }).unique().notNull(),
  reportedHostname: varchar('reported_hostname', { length: 255 }),
  classroomId: varchar('classroom_id', { length: 50 }).references(() => classrooms.id, {
    onDelete: 'cascade',
  }),
  version: varchar('version', { length: 50 }).default('unknown'),
  // Mirror of OpenPath machines.config_posture: latest effective agent flag
  // posture written by OpenPath's health-report flow. CP only reads it.
  configPosture: jsonb('config_posture').$type<Record<string, string>>(),
  // Mirror of OpenPath machines.firefox_registration: latest Firefox managed-
  // extension registration state from the agent's health payload. CP only reads it.
  firefoxRegistration: jsonb('firefox_registration').$type<{
    registered: number;
    targetCount: number;
    lastCheckedAt?: string;
  }>(),
  lastSeen: timestamp('last_seen', { withTimezone: true }).defaultNow(),
  downloadTokenHash: varchar('download_token_hash', { length: 64 }).unique(),
  downloadTokenLastRotatedAt: timestamp('download_token_last_rotated_at', { withTimezone: true }),
  // Mirror of OpenPath machines.agent_ring: server-side canary assignment.
  agentRing: varchar('agent_ring', { length: 20 }).default('stable').notNull(),
  // Mirror of OpenPath machines.decommission_*: server-issued remote-uninstall
  // command. CP writes request/cancel directly (like machine_exemptions); the
  // agent's ack (started/failed/completed) is served by OpenPath's API.
  decommissionCommandId: varchar('decommission_command_id', { length: 64 }),
  decommissionRequestedAt: timestamp('decommission_requested_at', { withTimezone: true }),
  decommissionRequestedBy: varchar('decommission_requested_by', { length: 50 }),
  decommissionStartedAt: timestamp('decommission_started_at', { withTimezone: true }),
  decommissionAttempt: integer('decommission_attempt'),
  decommissionFailedAt: timestamp('decommission_failed_at', { withTimezone: true }),
  decommissionLastError: varchar('decommission_last_error', { length: 500 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

// Mirror of OpenPath health_reports: read-only fleet health. The agent writes
// these rows through OpenPath's tRPC surface; ClassroomPath only reads the
// latest row per hostname for the operator fleet view.
export const healthReports = pgTable(
  'health_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    hostname: varchar('hostname', { length: 255 }).notNull(),
    status: varchar('status', { length: 50 }).notNull(),
    dnsmasqRunning: integer('dnsmasq_running'),
    dnsResolving: integer('dns_resolving'),
    firewallActive: integer('firewall_active'),
    whitelistAgeHours: integer('whitelist_age_hours'),
    captivePortalMode: integer('captive_portal_mode'),
    healthReportFailStreak: integer('health_report_fail_streak'),
    failCount: integer('fail_count').default(0),
    actions: text('actions'),
    reasonCodes: text('reason_codes').array(),
    version: varchar('version', { length: 50 }),
    reportedAt: timestamp('reported_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [index('health_reports_hostname_reported_at_idx').on(table.hostname, table.reportedAt)]
);

export const schedules = pgTable('schedules', {
  id: uuid('id').primaryKey().defaultRandom(),
  classroomId: varchar('classroom_id', { length: 50 }).notNull(),
  teacherId: varchar('teacher_id', { length: 50 }).notNull(),
  groupId: varchar('group_id', { length: 50 }).notNull(),
  dayOfWeek: integer('day_of_week'),
  startTime: time('start_time'),
  endTime: time('end_time'),
  startAt: timestamp('start_at', { withTimezone: true }),
  endAt: timestamp('end_at', { withTimezone: true }),
  recurrence: varchar('recurrence', { length: 20 }).default('weekly'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

export const machineExemptions = pgTable(
  'machine_exemptions',
  {
    id: varchar('id', { length: 50 }).primaryKey(),
    machineId: varchar('machine_id', { length: 50 }).notNull(),
    classroomId: varchar('classroom_id', { length: 50 }).notNull(),
    scheduleId: uuid('schedule_id'),
    groupId: varchar('group_id', { length: 50 }),
    source: varchar('source', { length: 20 }).notNull().default('schedule'),
    reason: text('reason'),
    createdBy: varchar('created_by', { length: 50 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('machine_exemptions_machine_schedule_expires_key')
      .on(table.machineId, table.scheduleId, table.expiresAt)
      .where(sql`${table.source} = 'schedule'`),
    uniqueIndex('machine_exemptions_machine_operational_expires_key')
      .on(table.machineId, table.expiresAt)
      .where(sql`${table.source} = 'operational' AND ${table.scheduleId} IS NULL`),
    index('machine_exemptions_classroom_expires_idx').on(table.classroomId, table.expiresAt),
    index('machine_exemptions_machine_expires_idx').on(table.machineId, table.expiresAt),
    check(
      'machine_exemptions_source_schedule_id_check',
      sql`${table.source} IN ('schedule', 'operational') AND ((${table.source} = 'schedule' AND ${table.scheduleId} IS NOT NULL) OR (${table.source} = 'operational' AND ${table.scheduleId} IS NULL))`
    ),
  ]
);

export const userFavoriteClassrooms = pgTable(
  'user_favorite_classrooms',
  {
    userId: varchar('user_id', { length: 50 }).notNull(),
    classroomId: varchar('classroom_id', { length: 50 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.classroomId] })]
);

export const requests = pgTable('requests', {
  id: varchar('id', { length: 50 }).primaryKey(),
  domain: varchar('domain', { length: 255 }).notNull(),
  reason: text('reason'),
  status: varchar('status', { length: 20 }).default('pending'),
  requesterEmail: varchar('requester_email', { length: 255 }),
  groupId: varchar('group_id', { length: 50 })
    .notNull()
    .references(() => whitelistGroups.id),
  source: varchar('source', { length: 50 }).default('unknown'),
  machineHostname: varchar('machine_hostname', { length: 255 }),
  originHost: varchar('origin_host', { length: 255 }),
  originPage: text('origin_page'),
  clientVersion: varchar('client_version', { length: 50 }),
  errorType: varchar('error_type', { length: 100 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: varchar('resolved_by', { length: 255 }),
  resolutionNote: text('resolution_note'),
});

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: varchar('id', { length: 50 }).primaryKey(),
  userId: varchar('user_id', { length: 50 }).notNull(),
  groupIds: text('group_ids').array().notNull(),
  scope: varchar('scope', { length: 20 }).default('groups').notNull(),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: varchar('id', { length: 50 }).primaryKey(),
  userId: varchar('user_id', { length: 50 }).notNull(),
  tokenHash: varchar('token_hash', { length: 255 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const emailVerificationTokens = pgTable('email_verification_tokens', {
  id: varchar('id', { length: 50 }).primaryKey(),
  userId: varchar('user_id', { length: 50 }).notNull(),
  tokenHash: varchar('token_hash', { length: 255 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const classroomAppRequests = pgTable(
  'classroom_app_requests',
  {
    id: varchar('id', { length: 50 }).primaryKey(),
    classroomId: varchar('classroom_id', { length: 50 })
      .notNull()
      .references(() => classrooms.id, { onDelete: 'cascade' }),
    publisherName: text('publisher_name').notNull(),
    productName: text('product_name').notNull(),
    displayName: varchar('display_name', { length: 255 }).notNull(),
    sampleBinary: varchar('sample_binary', { length: 255 }).notNull(),
    reason: text('reason'),
    clientVersion: varchar('client_version', { length: 50 }),
    status: varchar('status', { length: 20 }).default('pending').notNull(),
    requestCount: integer('request_count').default(1).notNull(),
    machineHostnames: text('machine_hostnames')
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: varchar('resolved_by', { length: 255 }),
    resolutionNote: text('resolution_note'),
  },
  (table) => [
    uniqueIndex('classroom_app_requests_pending_unique')
      .on(table.classroomId, table.publisherName, table.productName)
      .where(sql`${table.status} = 'pending'`),
    index('classroom_app_requests_classroom_status_created_idx').on(
      table.classroomId,
      table.status,
      table.createdAt
    ),
  ]
);

export const classroomApprovedApps = pgTable(
  'classroom_approved_apps',
  {
    id: varchar('id', { length: 50 }).primaryKey(),
    classroomId: varchar('classroom_id', { length: 50 })
      .notNull()
      .references(() => classrooms.id, { onDelete: 'cascade' }),
    publisherName: text('publisher_name').notNull(),
    productName: text('product_name').notNull(),
    approvedBy: varchar('approved_by', { length: 255 }).notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }).defaultNow(),
    sourceRequestId: varchar('source_request_id', { length: 50 }).references(
      () => classroomAppRequests.id,
      { onDelete: 'set null' }
    ),
  },
  (table) => [
    unique('classroom_approved_apps_classroom_publisher_product_key').on(
      table.classroomId,
      table.publisherName,
      table.productName
    ),
  ]
);

export const openpathSchema = {
  roles,
  roleGroups,
  users,
  classrooms,
  machines,
  healthReports,
  schedules,
  machineExemptions,
  userFavoriteClassrooms,
  whitelistGroups,
  whitelistRules,
  requests,
  pushSubscriptions,
  classroomAppRequests,
  classroomApprovedApps,
  passwordResetTokens,
  emailVerificationTokens,
};
