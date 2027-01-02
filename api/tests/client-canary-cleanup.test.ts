import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { after, before, beforeEach, describe, test } from 'node:test';

import { clientCanaryCleanupHandler } from '../src/lib/client-canary-manual-approval-route.ts';
import { pool } from '../src/db/pool.js';
import {
  CANARY_ORGANIZATION_MARKER,
  isCanaryEmail,
  isCanaryOrganizationName,
} from '../src/services/client-canary-cleanup.service.js';
import { deriveDatabaseComponentEnv } from '../src/lib/database-url.js';
import { getAvailablePort } from './test-utils.js';
import { resetDb } from './test-db.js';

const originalToken = process.env.CP_CLIENT_CANARY_ADMIN_TOKEN;
const TEST_TOKEN = 'cleanup-test-token';
const currentFilePath = fileURLToPath(import.meta.url);
const apiRoot = resolve(dirname(currentFilePath), '..');
const projectRoot = resolve(apiRoot, '..');

async function ensureOpenPathSchema(): Promise<void> {
  const result = await pool.query<{ reg: string | null }>(
    `SELECT to_regclass('public.users')::text AS reg`
  );
  if (result.rows[0]?.reg) {
    return;
  }

  const generated = spawnSync(
    resolve(projectRoot, 'node_modules/.bin/drizzle-kit'),
    ['push', '--force'],
    {
      cwd: resolve(projectRoot, 'upstream/openpath/api'),
      encoding: 'utf8',
      env: {
        ...process.env,
        ...deriveDatabaseComponentEnv(process.env),
      },
    }
  );
  if (generated.status !== 0) {
    throw new Error(
      `Failed to push OpenPath schema into the test database:\n${generated.stdout ?? ''}\n${generated.stderr ?? ''}`
    );
  }
}

let server: Server | undefined;
let baseUrl = '';

async function startServer(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.post('/cp/internal/client-canary/cleanup', clientCanaryCleanupHandler);
  app.use(
    (error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const message = error instanceof Error ? error.message : String(error);
      res.status(500).json({ error: 'internal_error', message });
    }
  );

  const port = await getAvailablePort();
  const url = `http://127.0.0.1:${String(port)}`;
  server = app.listen(port);
  await new Promise<void>((resolveListening) =>
    server?.once('listening', () => resolveListening())
  );
  return url;
}

async function stopServer(): Promise<void> {
  await new Promise<void>((resolveClose, rejectClose) => {
    if (!server) {
      resolveClose();
      return;
    }
    server.close((error) => {
      server = undefined;
      if (error) {
        rejectClose(error);
        return;
      }
      resolveClose();
    });
  });
}

async function postCleanup(body: Record<string, unknown>, token: string | null = TEST_TOKEN) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token !== null) {
    headers.Authorization = `Bearer ${token}`;
  }
  return fetch(`${baseUrl}/cp/internal/client-canary/cleanup`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

async function query<T extends Record<string, unknown>>(
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  const result = await pool.query<T>(text, params);
  return result.rows;
}

async function count(table: string, where: string, params: unknown[] = []): Promise<number> {
  const rows = await query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ${table} WHERE ${where}`,
    params
  );
  return Number(rows[0]?.count ?? '0');
}

async function insertUser(id: string, email: string, name = id): Promise<void> {
  await pool.query(
    `INSERT INTO users (id, email, name, password_hash, is_active, email_verified)
     VALUES ($1, $2, $3, 'hash', true, true)`,
    [id, email, name]
  );
}

async function insertOrganization(id: string, name: string, createdBy: string): Promise<void> {
  await pool.query(`INSERT INTO cp_organizations (id, name, created_by) VALUES ($1, $2, $3)`, [
    id,
    name,
    createdBy,
  ]);
}

async function insertMembership(
  id: string,
  userId: string,
  organizationId: string,
  role = 'admin',
  invitedBy = userId
): Promise<void> {
  await pool.query(
    `INSERT INTO cp_memberships (id, user_id, organization_id, role, invited_by)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, userId, organizationId, role, invitedBy]
  );
}

async function insertRole(
  id: string,
  userId: string,
  createdBy = userId,
  role = 'admin'
): Promise<void> {
  await pool.query(
    `INSERT INTO roles (id, user_id, role, group_ids, created_by)
     VALUES ($1, $2, $3, '{}'::text[], $4)`,
    [id, userId, role, createdBy]
  );
}

async function insertGroup(id: string, ownerUserId: string | null, name = id): Promise<void> {
  await pool.query(
    `INSERT INTO whitelist_groups (id, name, display_name, enabled, owner_user_id)
     VALUES ($1, $2, $2, 1, $3)`,
    [id, name, ownerUserId]
  );
}

async function insertClassroom(
  id: string,
  defaultGroupId: string | null,
  exclusiveTeacherId: string | null = null
): Promise<void> {
  await pool.query(
    `INSERT INTO classrooms
       (id, name, display_name, default_group_id, active_group_id, active_unrestricted,
        exclusive_access, exclusive_teacher_id)
     VALUES ($1, $1, $1, $2, NULL, false, $3, $4)`,
    [id, defaultGroupId, exclusiveTeacherId !== null, exclusiveTeacherId]
  );
}

async function insertCanaryOrganizationGraph(params: {
  orgId: string;
  orgName: string;
  userId: string;
  email: string;
}): Promise<{ classroomId: string; groupId: string; machineHostname: string }> {
  const { orgId, orgName, userId, email } = params;
  const groupId = `grp_${orgId}`;
  const classroomId = `cls_${orgId}`;
  const machineHostname = `${orgId}.canary.local`;

  await insertUser(userId, email);
  await insertOrganization(orgId, orgName, userId);
  await insertMembership(`mem_${userId}`, userId, orgId);
  await insertRole(`role_${userId}`, userId, userId);
  await pool.query(
    `INSERT INTO cp_terms_acceptance (user_id, terms_version, accepted_at)
     VALUES ($1, '1.0', now())`,
    [userId]
  );
  await pool.query(`INSERT INTO cp_user_status (user_id, status) VALUES ($1, 'active')`, [userId]);
  await insertGroup(groupId, userId, groupId);
  await pool.query(
    `INSERT INTO cp_organization_groups (id, organization_id, group_id, public_name, visibility)
     VALUES ($1, $2, $3, $3, 'private')`,
    [`og_${orgId}`, orgId, groupId]
  );
  await pool.query(
    `INSERT INTO whitelist_rules (id, group_id, type, value) VALUES ($1, $2, 'whitelist', 'example.com')`,
    [`rule_${orgId}`, groupId]
  );
  await insertClassroom(classroomId, groupId, userId);
  await pool.query(
    `INSERT INTO cp_organization_classrooms (id, organization_id, classroom_id)
     VALUES ($1, $2, $3)`,
    [`oc_${orgId}`, orgId, classroomId]
  );
  await pool.query(
    `INSERT INTO machines (id, hostname, classroom_id, download_token_hash)
     VALUES ($1, $2, $3, $4)`,
    [`machine_${orgId}`, machineHostname, classroomId, `hash-${orgId}`]
  );
  await pool.query(`INSERT INTO health_reports (hostname, status) VALUES ($1, 'ok')`, [
    machineHostname,
  ]);
  await pool.query(
    `INSERT INTO requests (id, domain, group_id, status) VALUES ($1, 'blocked.example', $2, 'pending')`,
    [`req_${orgId}`, groupId]
  );
  await pool.query(
    `INSERT INTO schedules (classroom_id, teacher_id, group_id, day_of_week, start_time, end_time, recurrence)
     VALUES ($1, $2, $3, 1, '09:00', '10:00', 'weekly')`,
    [classroomId, userId, groupId]
  );
  await pool.query(
    `INSERT INTO tokens (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')`,
    [`tok_${userId}`, userId, `token-hash-${userId}`]
  );
  await pool.query(
    `INSERT INTO email_verification_tokens (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + interval '1 day')`,
    [`evt_${userId}`, userId, `evt-hash-${userId}`]
  );
  await pool.query(
    `INSERT INTO cp_mutation_operations
       (id, operation_type, idempotency_key, status, current_step, organization_id, user_id)
     VALUES ($1, 'org.create', $1, 'completed', 'done', $2, $3)`,
    [`mut_${orgId}`, orgId, userId]
  );

  return { classroomId, groupId, machineHostname };
}

async function seedRealOrganization(): Promise<void> {
  await insertUser('real_owner', 'owner@school.es', 'Real Owner');
  await insertOrganization('org_real', 'Real School', 'real_owner');
  await insertMembership('mem_real_owner', 'real_owner', 'org_real');
  await insertRole('role_real_owner', 'real_owner', 'real_owner');
  await insertGroup('grp_real', 'real_owner', 'grp_real');
  await insertClassroom('cls_real', 'grp_real', 'real_owner');
  await pool.query(
    `INSERT INTO cp_organization_classrooms (id, organization_id, classroom_id)
     VALUES ('oc_real', 'org_real', 'cls_real')`
  );
  await pool.query(
    `INSERT INTO machines (id, hostname, classroom_id, download_token_hash)
     VALUES ('machine_real', 'real-school.local', 'cls_real', 'real-machine-hash')`
  );
}

async function expectRealOrganizationIntact(): Promise<void> {
  assert.equal(await count('cp_organizations', 'id = $1', ['org_real']), 1);
  assert.equal(await count('users', 'id = $1', ['real_owner']), 1);
  assert.equal(await count('cp_memberships', 'id = $1', ['mem_real_owner']), 1);
  assert.equal(await count('roles', 'id = $1', ['role_real_owner']), 1);
  assert.equal(await count('whitelist_groups', 'id = $1', ['grp_real']), 1);
  assert.equal(await count('classrooms', 'id = $1', ['cls_real']), 1);
  assert.equal(await count('machines', 'id = $1', ['machine_real']), 1);
}

describe('client canary cleanup unit and route surface', () => {
  before(async () => {
    baseUrl = await startServer();
  });

  after(async () => {
    await stopServer();
    if (originalToken === undefined) {
      delete process.env.CP_CLIENT_CANARY_ADMIN_TOKEN;
    } else {
      process.env.CP_CLIENT_CANARY_ADMIN_TOKEN = originalToken;
    }
  });

  test('classifies canary emails and organization names strictly', () => {
    assert.equal(isCanaryEmail('canary@test.local'), true);
    assert.equal(isCanaryEmail('  Canary@Example.Invalid '), true);
    assert.equal(isCanaryEmail('@test.local'), false);
    assert.equal(isCanaryEmail('real@school.es'), false);
    assert.equal(isCanaryEmail('real@test.local.evil.com'), false);
    assert.equal(isCanaryOrganizationName(`${CANARY_ORGANIZATION_MARKER} Org`), true);
    assert.equal(isCanaryOrganizationName('Real School'), false);
  });

  test('route source reads the admin token only through config', () => {
    const routeSource = readFileSync(
      resolve(apiRoot, 'src/lib/client-canary-manual-approval-route.ts'),
      'utf8'
    );
    assert.ok(routeSource.includes('config.clientCanaryAdminToken'));
    assert.ok(!routeSource.includes('process.env.CP_CLIENT_CANARY_ADMIN_TOKEN'));
  });

  test('fails closed when the runtime token is not configured', async () => {
    delete process.env.CP_CLIENT_CANARY_ADMIN_TOKEN;
    const response = await postCleanup({ email: 'canary@test.local' }, 'presented-token');
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'forbidden' });
  });

  test('rejects mismatched tokens before reading the cleanup target', async () => {
    process.env.CP_CLIENT_CANARY_ADMIN_TOKEN = TEST_TOKEN;
    const response = await postCleanup({ email: 'canary@test.local' }, 'wrong-token');
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'forbidden' });
  });

  test('rejects requests without an organizationId or email target', async () => {
    process.env.CP_CLIENT_CANARY_ADMIN_TOKEN = TEST_TOKEN;
    for (const body of [{}, { organizationId: '   ' }, { email: '' }, { email: 123 }]) {
      const response = await postCleanup(body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.deepEqual(await response.json(), { error: 'cleanup_target_required' });
    }
  });
});

describe('client canary cleanup database integration', { concurrency: 1 }, () => {
  before(async () => {
    await ensureOpenPathSchema();
    process.env.CP_CLIENT_CANARY_ADMIN_TOKEN = TEST_TOKEN;
    baseUrl = await startServer();
  });

  beforeEach(async () => {
    await resetDb();
    await pool.query(`
      TRUNCATE TABLE
        "health_reports",
        "removed_machine_tokens",
        "windows_offline_download_refs",
        "classroom_enrollment_pins",
        "api_tokens",
        "password_reset_tokens"
      CASCADE
    `);
  });

  after(async () => {
    await stopServer();
    await pool.end().catch(() => undefined);
    if (originalToken === undefined) {
      delete process.env.CP_CLIENT_CANARY_ADMIN_TOKEN;
    } else {
      process.env.CP_CLIENT_CANARY_ADMIN_TOKEN = originalToken;
    }
  });

  test('rejects a real organization without touching its rows', async () => {
    await seedRealOrganization();
    const response = await postCleanup({ organizationId: 'org_real' });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'cleanup_target_not_canary_scoped' });
    await expectRealOrganizationIntact();
  });

  test('rejects a canary organization with a real member and preserves all rows', async () => {
    await seedRealOrganization();
    await insertUser('canary_user', 'canary@test.local');
    await insertOrganization(
      'org_canary',
      `${CANARY_ORGANIZATION_MARKER} Mixed Member Org`,
      'canary_user'
    );
    await insertMembership('mem_canary', 'canary_user', 'org_canary');
    await insertRole('role_canary', 'canary_user', 'canary_user');
    // Real member attached to canary org (and detached from org_real for unique user constraint).
    await insertUser('real_member', 'real@school.es');
    await insertMembership(
      'mem_real_member',
      'real_member',
      'org_canary',
      'teacher',
      'canary_user'
    );
    await insertGroup('grp_canary', 'canary_user', 'grp_canary');
    await pool.query(
      `INSERT INTO cp_organization_groups (id, organization_id, group_id, public_name)
       VALUES ('og_canary', 'org_canary', 'grp_canary', 'grp_canary')`
    );

    const response = await postCleanup({ organizationId: 'org_canary' });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'cleanup_target_not_canary_scoped' });
    assert.equal(await count('cp_organizations', 'id = $1', ['org_canary']), 1);
    assert.equal(await count('users', 'id = ANY($1::text[])', [['canary_user', 'real_member']]), 2);
    assert.equal(await count('whitelist_groups', 'id = $1', ['grp_canary']), 1);
    await expectRealOrganizationIntact();
  });

  test('rejects a canary organization created by a real user', async () => {
    await seedRealOrganization();
    await insertOrganization(
      'org_canary_creator',
      `${CANARY_ORGANIZATION_MARKER} Real Creator Org`,
      'real_owner'
    );
    const response = await postCleanup({ organizationId: 'org_canary_creator' });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'cleanup_target_not_canary_scoped' });
    assert.equal(await count('cp_organizations', 'id = $1', ['org_canary_creator']), 1);
    await expectRealOrganizationIntact();
  });

  test('rejects a canary organization with a real invitation email and preserves rows', async () => {
    await seedRealOrganization();
    await insertUser('canary_inviter', 'canary-inviter@test.local');
    await insertOrganization(
      'org_canary_invite',
      `${CANARY_ORGANIZATION_MARKER} Invited Real`,
      'canary_inviter'
    );
    await insertMembership('mem_canary_inviter', 'canary_inviter', 'org_canary_invite');
    await insertRole('role_canary_inviter', 'canary_inviter', 'canary_inviter');
    await pool.query(
      `INSERT INTO cp_invitations
         (id, organization_id, email, name, role, token_hash, invited_by, expires_at)
       VALUES ('inv_real', 'org_canary_invite', 'real@school.es', 'Real', 'teacher', 'hash-inv-real', 'canary_inviter', now() + interval '1 day')`
    );
    const response = await postCleanup({ organizationId: 'org_canary_invite' });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'cleanup_target_not_canary_scoped' });
    assert.equal(await count('cp_organizations', 'id = $1', ['org_canary_invite']), 1);
    assert.equal(await count('cp_invitations', 'id = $1', ['inv_real']), 1);
    assert.equal(await count('users', 'id = $1', ['canary_inviter']), 1);
    await expectRealOrganizationIntact();
  });

  test('rejects a real user email without deleting anything', async () => {
    await seedRealOrganization();
    const response = await postCleanup({ email: 'owner@school.es' });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'cleanup_target_not_canary_scoped' });
    await expectRealOrganizationIntact();
  });

  test('rejects a synthetic user that belongs to a real organization', async () => {
    await seedRealOrganization();
    await insertUser('synthetic_in_real', 'synthetic@test.local');
    await insertMembership(
      'mem_synthetic_in_real',
      'synthetic_in_real',
      'org_real',
      'teacher',
      'real_owner'
    );
    await insertRole('role_synthetic_in_real', 'synthetic_in_real', 'synthetic_in_real');
    const response = await postCleanup({ email: 'synthetic@test.local' });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'cleanup_target_not_canary_scoped' });
    assert.equal(await count('users', 'id = $1', ['synthetic_in_real']), 1);
    assert.equal(await count('cp_memberships', 'id = $1', ['mem_synthetic_in_real']), 1);
    await expectRealOrganizationIntact();
  });

  for (const scenario of [
    {
      table: 'cp_billing_manual_requests',
      insert: `INSERT INTO cp_billing_manual_requests
                 (id, user_id, organization_id, organization_name, kind, classrooms, status)
               VALUES ('mr_history', 'synthetic_history', 'org_real', 'Real School', 'custom_quote', 12, 'pending')`,
      where: 'id = $1',
      params: ['mr_history'],
    },
    {
      table: 'cp_billing_checkout_intents',
      insert: `INSERT INTO cp_billing_checkout_intents
                 (id, user_id, organization_id, organization_name, kind, status, classrooms, metadata)
               VALUES ('ci_history', 'synthetic_history', 'org_real', 'Real School', 'annual', 'completed', 12, '{}'::jsonb)`,
      where: 'id = $1',
      params: ['ci_history'],
    },
    {
      table: 'cp_mutation_operations',
      insert: `INSERT INTO cp_mutation_operations
                 (id, operation_type, idempotency_key, status, current_step, organization_id, user_id)
               VALUES ('mut_history', 'history.op', 'mut_history_key', 'completed', 'done', 'org_real', 'synthetic_history')`,
      where: 'id = $1',
      params: ['mut_history'],
    },
    {
      table: 'cp_audit_events',
      insert: `INSERT INTO cp_audit_events
                 (id, organization_id, actor_user_id, action, target_type, target_id, metadata)
               VALUES ('audit_history', 'org_real', 'synthetic_history', 'history.action', 'organization', 'org_real', '{}'::jsonb)`,
      where: 'id = $1',
      params: ['audit_history'],
    },
  ]) {
    test(`rejects a synthetic user with ${scenario.table} history in a real organization`, async () => {
      await seedRealOrganization();
      await insertUser('synthetic_history', 'synthetic-history@test.local');
      await insertRole('role_synthetic_history', 'synthetic_history', 'synthetic_history');
      await pool.query(scenario.insert);

      const response = await postCleanup({ email: 'synthetic-history@test.local' });
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), { error: 'cleanup_target_not_canary_scoped' });

      assert.equal(await count('users', 'id = $1', ['synthetic_history']), 1);
      assert.equal(await count('roles', 'user_id = $1', ['synthetic_history']), 1);
      assert.equal(await count(scenario.table, scenario.where, scenario.params), 1);
      await expectRealOrganizationIntact();
    });
  }

  test('cleans a full manual_only canary graph and leaves a parallel real org untouched', async () => {
    await seedRealOrganization();
    const graph = await insertCanaryOrganizationGraph({
      orgId: 'org_manual',
      orgName: `${CANARY_ORGANIZATION_MARKER} Manual Org`,
      userId: 'user_manual',
      email: 'manual-canary@test.local',
    });
    await pool.query(
      `INSERT INTO cp_billing_manual_requests
         (id, user_id, organization_id, organization_name, kind, classrooms, status, note)
       VALUES ('mr_manual', 'user_manual', 'org_manual', $1, 'custom_quote', 12, 'pending', $2)`,
      [`${CANARY_ORGANIZATION_MARKER} Manual Org`, `${CANARY_ORGANIZATION_MARKER} automated`]
    );
    await pool.query(
      `INSERT INTO cp_billing_audit_events
         (id, organization_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES
         ('bae_1', 'org_manual', 'user', 'user_manual', 'create', 'billing_manual_request', 'mr_manual', '{}'::jsonb),
         ('bae_2', 'org_manual', 'system', NULL, 'request', 'billing_manual_request', 'mr_manual', '{}'::jsonb),
         ('bae_3', NULL, 'system', NULL, 'approve', 'billing_manual_request', 'mr_manual', '{}'::jsonb)`
    );
    await pool.query(
      `INSERT INTO cp_organization_entitlements
         (organization_id, source, status, product_kind, classroom_limit, last_stripe_event_id)
       VALUES ('org_manual', 'manual', 'active', 'school', 20, NULL)`
    );
    await pool.query(`INSERT INTO removed_machine_tokens (token_hash) VALUES ('hash-org_manual')`);
    await pool.query(
      `INSERT INTO cp_user_status (user_id, status, target_organization_id)
       VALUES ('real_owner', 'waiting', 'org_manual')`
    );

    const response = await postCleanup({ organizationId: 'org_manual' });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      status: string;
      found: boolean;
      deleted: Record<string, number>;
    };
    assert.equal(body.status, 'cleaned');
    assert.equal(body.found, true);
    assert.equal(body.deleted.organizations, 1);
    assert.equal(body.deleted.users, 1);
    assert.equal(body.deleted.classrooms, 1);
    assert.equal(body.deleted.groups, 1);
    assert.equal(body.deleted.rules, 1);
    assert.equal(body.deleted.machines, 1);
    assert.equal(body.deleted.healthReports, 1);
    assert.equal(body.deleted.requests, 1);
    assert.equal(body.deleted.billingManualRequests, 1);
    assert.equal(body.deleted.billingAuditEvents, 3);
    assert.equal(body.deleted.mutationOperations, 1);

    assert.equal(await count('cp_organizations', 'id = $1', ['org_manual']), 0);
    assert.equal(await count('users', 'id = $1', ['user_manual']), 0);
    assert.equal(await count('cp_memberships', 'organization_id = $1', ['org_manual']), 0);
    assert.equal(await count('cp_terms_acceptance', 'user_id = $1', ['user_manual']), 0);
    assert.equal(await count('cp_user_status', 'user_id = $1', ['user_manual']), 0);
    assert.equal(await count('roles', 'user_id = $1', ['user_manual']), 0);
    assert.equal(await count('whitelist_groups', 'id = $1', [graph.groupId]), 0);
    assert.equal(await count('cp_organization_groups', 'organization_id = $1', ['org_manual']), 0);
    assert.equal(await count('whitelist_rules', 'group_id = $1', [graph.groupId]), 0);
    assert.equal(await count('classrooms', 'id = $1', [graph.classroomId]), 0);
    assert.equal(
      await count('cp_organization_classrooms', 'organization_id = $1', ['org_manual']),
      0
    );
    assert.equal(await count('machines', 'classroom_id = $1', [graph.classroomId]), 0);
    assert.equal(await count('health_reports', 'hostname = $1', [graph.machineHostname]), 0);
    assert.equal(await count('removed_machine_tokens', 'token_hash = $1', ['hash-org_manual']), 0);
    assert.equal(await count('requests', 'group_id = $1', [graph.groupId]), 0);
    assert.equal(await count('schedules', 'classroom_id = $1', [graph.classroomId]), 0);
    assert.equal(await count('tokens', 'user_id = $1', ['user_manual']), 0);
    assert.equal(await count('email_verification_tokens', 'user_id = $1', ['user_manual']), 0);
    assert.equal(await count('cp_mutation_operations', 'organization_id = $1', ['org_manual']), 0);
    assert.equal(
      await count('cp_billing_manual_requests', 'organization_id = $1', ['org_manual']),
      0
    );
    assert.equal(
      await count('cp_billing_audit_events', 'organization_id = $1 OR target_id = $2', [
        'org_manual',
        'mr_manual',
      ]),
      0
    );
    assert.equal(
      await count('cp_organization_entitlements', 'organization_id = $1', ['org_manual']),
      0
    );

    const realStatus = await query<{ target_organization_id: string | null }>(
      `SELECT target_organization_id FROM cp_user_status WHERE user_id = 'real_owner'`
    );
    assert.equal(realStatus.length, 1);
    assert.equal(realStatus[0]?.target_organization_id, null);
    await expectRealOrganizationIntact();
  });

  test('cleans a full stripe canary graph including checkout intents, webhook events, and audit metadata events', async () => {
    await seedRealOrganization();
    await insertCanaryOrganizationGraph({
      orgId: 'org_stripe',
      orgName: `${CANARY_ORGANIZATION_MARKER} Stripe Org`,
      userId: 'user_stripe',
      email: 'stripe-canary@example.invalid',
    });
    await pool.query(
      `INSERT INTO cp_billing_checkout_intents
         (id, user_id, organization_id, organization_name, kind, status, classrooms, metadata)
       VALUES
         ('ci_stripe', 'user_stripe', 'org_stripe', $1, 'annual', 'completed', 12, '{}'::jsonb),
         ('ci_real', 'real_owner', 'org_real', 'Real School', 'annual', 'completed', 12, '{}'::jsonb)`,
      [`${CANARY_ORGANIZATION_MARKER} Stripe Org`]
    );
    await pool.query(
      `INSERT INTO cp_organization_entitlements
         (organization_id, source, status, product_kind, classroom_limit, last_stripe_event_id)
       VALUES
         ('org_stripe', 'stripe', 'active', 'school', 20, 'evt_stripe_entitlement'),
         ('org_real', 'stripe', 'active', 'school', 20, 'evt_real_entitlement')`
    );
    await pool.query(
      `INSERT INTO cp_stripe_webhook_events (id, type, processed_at)
       VALUES
         ('evt_stripe_entitlement', 'customer.subscription.updated', now()),
         ('evt_stripe_audit', 'checkout.session.completed', now()),
         ('evt_real_entitlement', 'customer.subscription.updated', now())`
    );
    await pool.query(
      `INSERT INTO cp_billing_audit_events
         (id, organization_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES
         ('bae_stripe_1', 'org_stripe', 'system', NULL, 'checkout', 'billing_checkout_intent', 'ci_stripe', '{"stripeEventId":"evt_stripe_entitlement"}'::jsonb),
         ('bae_stripe_2', NULL, 'system', NULL, 'webhook', 'billing_checkout_intent', 'ci_stripe', '{"stripeEventId":"evt_stripe_audit"}'::jsonb),
         ('bae_real', 'org_real', 'system', NULL, 'checkout', 'billing_checkout_intent', 'ci_real', '{"stripeEventId":"evt_real_entitlement"}'::jsonb)`
    );

    const response = await postCleanup({ organizationId: 'org_stripe' });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      status: string;
      deleted: Record<string, number>;
    };
    assert.equal(body.status, 'cleaned');
    assert.equal(body.deleted.billingCheckoutIntents, 1);
    assert.equal(body.deleted.stripeWebhookEvents, 2);
    assert.equal(body.deleted.billingAuditEvents, 2);

    assert.equal(
      await count('cp_billing_checkout_intents', 'organization_id = $1', ['org_stripe']),
      0
    );
    assert.equal(await count('cp_billing_checkout_intents', 'id = $1', ['ci_real']), 1);
    assert.equal(
      await count('cp_stripe_webhook_events', 'id = ANY($1::text[])', [
        ['evt_stripe_entitlement', 'evt_stripe_audit'],
      ]),
      0
    );
    assert.equal(await count('cp_stripe_webhook_events', 'id = $1', ['evt_real_entitlement']), 1);
    assert.equal(await count('cp_billing_audit_events', 'id = $1', ['bae_stripe_1']), 0);
    assert.equal(await count('cp_billing_audit_events', 'id = $1', ['bae_stripe_2']), 0);
    assert.equal(await count('cp_billing_audit_events', 'id = $1', ['bae_real']), 1);
    await expectRealOrganizationIntact();
  });

  test('cleans a synthetic user without an organization and its rows only', async () => {
    await seedRealOrganization();
    await insertUser('user_alone', 'alone@test.local');
    await insertRole('role_user_alone', 'user_alone', 'user_alone');
    await pool.query(
      `INSERT INTO cp_terms_acceptance (user_id, terms_version, accepted_at)
       VALUES ('user_alone', '1.0', now())`
    );
    await pool.query(
      `INSERT INTO cp_user_status (user_id, status) VALUES ('user_alone', 'active')`
    );
    await pool.query(
      `INSERT INTO tokens (id, user_id, token_hash, expires_at)
       VALUES ('tok_alone', 'user_alone', 'hash-tok-alone', now() + interval '1 day')`
    );
    await pool.query(
      `INSERT INTO email_verification_tokens (id, user_id, token_hash, expires_at)
       VALUES ('evt_alone', 'user_alone', 'hash-evt-alone', now() + interval '1 day')`
    );
    await pool.query(
      `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at)
       VALUES ('prt_alone', 'user_alone', 'hash-prt-alone', now() + interval '1 day')`
    );
    await pool.query(
      `INSERT INTO api_tokens (id, user_id, name, token_hash, last_four)
       VALUES ('api_alone', 'user_alone', 'test key', 'hash-api-alone', 'last')`
    );
    await pool.query(
      `INSERT INTO push_subscriptions (id, user_id, group_ids, scope, endpoint, p256dh, auth)
       VALUES ('push_alone', 'user_alone', '{}'::text[], 'own', 'https://push.example/alone', 'key', 'auth')`
    );
    await pool.query(
      `INSERT INTO cp_mutation_operations
         (id, operation_type, idempotency_key, status, current_step, organization_id, user_id)
       VALUES ('mut_alone', 'user.update', 'mut_alone', 'completed', 'done', NULL, 'user_alone')`
    );

    const response = await postCleanup({ email: ' ALONE@test.local ' });
    const responseText = await response.text();
    assert.equal(response.status, 200, responseText);
    const body = JSON.parse(responseText) as { status: string; deleted: Record<string, number> };
    assert.equal(body.status, 'cleaned');
    assert.equal(body.deleted.users, 1);
    assert.equal(body.deleted.organizations, 0);

    assert.equal(await count('users', 'id = $1', ['user_alone']), 0);
    assert.equal(await count('roles', 'user_id = $1', ['user_alone']), 0);
    assert.equal(await count('cp_terms_acceptance', 'user_id = $1', ['user_alone']), 0);
    assert.equal(await count('cp_user_status', 'user_id = $1', ['user_alone']), 0);
    assert.equal(await count('tokens', 'user_id = $1', ['user_alone']), 0);
    assert.equal(await count('email_verification_tokens', 'user_id = $1', ['user_alone']), 0);
    assert.equal(await count('password_reset_tokens', 'user_id = $1', ['user_alone']), 0);
    assert.equal(await count('api_tokens', 'user_id = $1', ['user_alone']), 0);
    assert.equal(await count('push_subscriptions', 'user_id = $1', ['user_alone']), 0);
    assert.equal(await count('cp_mutation_operations', 'user_id = $1', ['user_alone']), 0);
    await expectRealOrganizationIntact();
  });

  test('is idempotent for a target already cleaned', async () => {
    await seedRealOrganization();
    await insertCanaryOrganizationGraph({
      orgId: 'org_idem',
      orgName: `${CANARY_ORGANIZATION_MARKER} Idempotent Org`,
      userId: 'user_idem',
      email: 'idem@test.local',
    });

    const first = await postCleanup({ organizationId: 'org_idem' });
    const firstText = await first.text();
    assert.equal(first.status, 200, firstText);
    assert.equal((JSON.parse(firstText) as { status: string }).status, 'cleaned');

    const second = await postCleanup({ organizationId: 'org_idem' });
    assert.equal(second.status, 200);
    const body = (await second.json()) as {
      status: string;
      found: boolean;
      deleted: Record<string, number>;
    };
    assert.equal(body.status, 'not_found');
    assert.equal(body.found, false);
    for (const value of Object.values(body.deleted)) {
      assert.equal(value, 0);
    }
    await expectRealOrganizationIntact();
  });
});
