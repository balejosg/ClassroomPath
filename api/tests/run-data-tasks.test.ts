import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from 'pg';

import { db } from '../src/db/index.js';
import * as schema from '../src/db/schema.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { resolveDatabaseUrl } from '../src/lib/database-url.js';
import type { DataTask, DataTaskClient } from '../scripts/data-tasks.js';
import { parseDataTaskRunArgs, runDataTasks, runDataTasksCli } from '../scripts/run-data-tasks.js';
import { resetDb } from './test-utils.js';
import { eq, inArray, sql } from 'drizzle-orm';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const API_DIR = resolve(import.meta.dirname, '..');
const SCRIPT_PATH = resolve(API_DIR, 'scripts/run-data-tasks.ts');
const IDS = {
  org: `dt_org_${RUN_ID}`,
  group: `dt_group_${RUN_ID}`,
  link: `dt_link_${RUN_ID}`,
  op: `dt_op_${RUN_ID}`,
  admin: `dt_admin_${RUN_ID}`,
  sub: `dt_sub_${RUN_ID}`,
};

async function seed(): Promise<void> {
  await db.execute(
    sql`ALTER TABLE "whitelist_groups" ADD COLUMN IF NOT EXISTS "owner_user_id" varchar(50)`
  );
  await db.execute(
    sql`ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "scope" varchar(20) DEFAULT 'groups' NOT NULL`
  );

  await db.insert(schema.cpOrganizations).values({
    id: IDS.org,
    name: `Data Tasks Org ${RUN_ID}`,
    createdBy: IDS.admin,
  });
  await db.insert(schema.cpMemberships).values({
    id: `dt_mem_${RUN_ID}`,
    userId: IDS.admin,
    organizationId: IDS.org,
    role: 'admin',
    invitedBy: IDS.admin,
  });
  await openpathDb.insert(openpathSchema.users).values({
    id: IDS.admin,
    email: `${IDS.admin}@test.local`,
    name: 'Data Tasks Admin',
    passwordHash: 'hashed',
    isActive: true,
    emailVerified: true,
  });
  await openpathDb.insert(openpathSchema.whitelistGroups).values({
    id: IDS.group,
    name: `dt-group-${RUN_ID}`,
    displayName: 'Data Tasks Group',
    ownerUserId: null,
  });
  await db.insert(schema.cpOrganizationGroups).values({
    id: IDS.link,
    organizationId: IDS.org,
    groupId: IDS.group,
    publicName: `dt-${RUN_ID}`,
  });
  await db.insert(schema.cpMutationOperations).values({
    id: IDS.op,
    operationType: 'groups.create_group',
    idempotencyKey: `dt-op-${RUN_ID}`,
    status: 'completed',
    currentStep: 'completed',
    organizationId: IDS.org,
    userId: IDS.admin,
    result: { groupId: IDS.group },
  });
  await openpathDb.insert(openpathSchema.pushSubscriptions).values({
    id: IDS.sub,
    userId: IDS.admin,
    groupIds: [IDS.group],
    scope: 'groups',
    endpoint: `https://push.data-tasks.test/admin-${RUN_ID}`,
    p256dh: 'key',
    auth: 'auth',
  });
}

async function cleanup(): Promise<void> {
  await openpathDb
    .delete(openpathSchema.pushSubscriptions)
    .where(eq(openpathSchema.pushSubscriptions.id, IDS.sub));
  await openpathDb
    .delete(openpathSchema.whitelistGroups)
    .where(inArray(openpathSchema.whitelistGroups.id, [IDS.group]));
  await db.delete(schema.cpMutationOperations).where(eq(schema.cpMutationOperations.id, IDS.op));
  await db.delete(schema.cpOrganizationGroups).where(eq(schema.cpOrganizationGroups.id, IDS.link));
  await db.delete(schema.cpMemberships).where(eq(schema.cpMemberships.userId, IDS.admin));
  await db.delete(schema.cpOrganizations).where(eq(schema.cpOrganizations.id, IDS.org));
  await openpathDb.delete(openpathSchema.users).where(eq(openpathSchema.users.id, IDS.admin));
}

async function withClient<T>(work: (client: DataTaskClient) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: resolveDatabaseUrl(process.env) });
  await client.connect();
  try {
    return await work(client as unknown as DataTaskClient);
  } finally {
    await client.end();
  }
}

async function readState() {
  const group = await openpathDb
    .select({
      ownerUserId: openpathSchema.whitelistGroups.ownerUserId,
    })
    .from(openpathSchema.whitelistGroups)
    .where(eq(openpathSchema.whitelistGroups.id, IDS.group));
  const subscription = await openpathDb
    .select({
      scope: openpathSchema.pushSubscriptions.scope,
      groupIds: openpathSchema.pushSubscriptions.groupIds,
    })
    .from(openpathSchema.pushSubscriptions)
    .where(eq(openpathSchema.pushSubscriptions.id, IDS.sub));
  return { group: group[0], subscription: subscription[0] };
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', SCRIPT_PATH, ...args], {
    cwd: API_DIR,
    env: process.env,
    encoding: 'utf8',
  });
}

describe('run-data-tasks executor', () => {
  before(async () => {
    await resetDb();
    await seed();
  });

  after(async () => {
    await cleanup();
  });

  it('parses only one explicit --check or --apply mode', () => {
    assert.deepEqual(parseDataTaskRunArgs(['--check']), { mode: 'check' });
    assert.deepEqual(parseDataTaskRunArgs(['--apply']), { mode: 'apply' });
    assert.throws(() => parseDataTaskRunArgs([]), /Specify a data task mode/);
    assert.throws(() => parseDataTaskRunArgs(['--check', '--apply']), /only one data task mode/);
    assert.throws(() => parseDataTaskRunArgs(['--force']), /Unknown data task argument/);
  });

  it('check reports pending work without writing and exits non-zero naming the task', async () => {
    const beforeState = await readState();
    assert.equal(beforeState.group.ownerUserId, null);
    assert.equal(beforeState.subscription.scope, 'groups');

    const report = await withClient((client) =>
      runDataTasks(client, { mode: 'check', log: () => undefined })
    );
    assert.equal(report.pendingResults.length, 1);
    assert.equal(report.pendingResults[0].name, 'backfill-group-ownership');
    assert.equal(report.pendingResults[0].total, 2);

    const result = runCli(['--check']);
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /backfill-group-ownership/u);
    assert.deepEqual(await readState(), beforeState);
  });

  it('apply is idempotent and a second apply plus check both return zero', async () => {
    const first = runCli(['--apply']);
    assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
    assert.match(first.stdout, /backfill-group-ownership/u);

    const applied = await readState();
    assert.equal(applied.group.ownerUserId, IDS.admin);
    assert.deepEqual(applied.subscription, { scope: 'own', groupIds: [] });

    const secondReport = await withClient((client) =>
      runDataTasks(client, { mode: 'apply', log: () => undefined })
    );
    assert.equal(secondReport.results[0].name, 'backfill-group-ownership');
    assert.equal(secondReport.results[0].total, 0);
    assert.deepEqual(secondReport.results[0].counts, {
      groupOwnershipUpdates: 0,
      adminSubscriptionUpdates: 0,
    });

    const second = runCli(['--apply']);
    assert.equal(second.status, 0, `${second.stdout}\n${second.stderr}`);
    assert.match(second.stdout, /groupOwnershipUpdates=0/u);
    assert.match(second.stdout, /adminSubscriptionUpdates=0/u);

    const check = runCli(['--check']);
    assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
    assert.match(check.stdout, /backfill-group-ownership/u);
  });

  it('rolls back a failing task transaction without applying its writes', async () => {
    const groupId = `dt_fail_group_${RUN_ID}`;
    await openpathDb.insert(openpathSchema.whitelistGroups).values({
      id: groupId,
      name: `dt-fail-${RUN_ID}`,
      displayName: 'original-value',
      ownerUserId: null,
    });

    const failingTask: DataTask = {
      name: 'failing-data-task',
      script: 'backfill-failing.ts',
      async run(client, { apply }) {
        if (!apply) {
          return { rows: 0 };
        }
        await client.query('UPDATE whitelist_groups SET display_name = $1 WHERE id = $2', [
          'mutated-value',
          groupId,
        ]);
        throw new Error('simulated task failure');
      },
    };

    try {
      await assert.rejects(
        withClient((client) =>
          runDataTasks(client, {
            mode: 'apply',
            tasks: [failingTask],
            log: () => undefined,
          })
        ),
        /Data task failing-data-task failed: simulated task failure/u
      );

      const rows = await openpathDb
        .select({ displayName: openpathSchema.whitelistGroups.displayName })
        .from(openpathSchema.whitelistGroups)
        .where(eq(openpathSchema.whitelistGroups.id, groupId));
      assert.equal(rows[0]?.displayName, 'original-value');
    } finally {
      await openpathDb
        .delete(openpathSchema.whitelistGroups)
        .where(eq(openpathSchema.whitelistGroups.id, groupId));
    }
  });

  it('cli validates arguments before connecting', async () => {
    const messages: string[] = [];
    const exitCode = await runDataTasksCli(['--unknown'], process.env, {
      errorLog: (message) => messages.push(message),
      log: () => undefined,
    });
    assert.equal(exitCode, 2);
    assert.match(messages.join('\n'), /Unknown data task argument/u);
  });
});
