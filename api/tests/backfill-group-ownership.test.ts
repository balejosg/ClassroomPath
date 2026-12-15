import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { Client } from 'pg';

import { db } from '../src/db/index.js';
import * as schema from '../src/db/schema.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { resolveDatabaseUrl } from '../src/lib/database-url.js';
import {
  parseBackfillArgs,
  runGroupOwnershipBackfill,
  type BackfillQueryable,
} from '../scripts/backfill-group-ownership.js';
import { resetDb } from './test-utils.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const IDS = {
  orgA: `bf_org_a_${RUN_ID}`,
  orgB: `bf_org_b_${RUN_ID}`,
  groupRecent: `bf_group_recent_${RUN_ID}`,
  groupWrongOrg: `bf_group_org_${RUN_ID}`,
  groupGhostUser: `bf_group_ghost_${RUN_ID}`,
  groupNoTrace: `bf_group_none_${RUN_ID}`,
  groupExistingAuthor: `bf_group_existing_${RUN_ID}`,
  ownerOld: `bf_owner_old_${RUN_ID}`,
  ownerNew: `bf_owner_new_${RUN_ID}`,
  presetOwner: `bf_owner_preset_${RUN_ID}`,
  admin: `bf_admin_${RUN_ID}`,
  teacher: `bf_teacher_${RUN_ID}`,
  subAdmin: `bf_sub_admin_${RUN_ID}`,
  subTeacher: `bf_sub_teacher_${RUN_ID}`,
  subAdminExistingOwn: `bf_sub_admin_own_${RUN_ID}`,
  subAdminAll: `bf_sub_admin_all_${RUN_ID}`,
  linkRecent: `bf_link_recent_${RUN_ID}`,
  linkWrongOrg: `bf_link_org_${RUN_ID}`,
  linkGhost: `bf_link_ghost_${RUN_ID}`,
  linkNone: `bf_link_none_${RUN_ID}`,
  linkExisting: `bf_link_existing_${RUN_ID}`,
  opOld: `bf_op_old_${RUN_ID}`,
  opNew: `bf_op_new_${RUN_ID}`,
  opWrongOrg: `bf_op_wrong_org_${RUN_ID}`,
  opGhost: `bf_op_ghost_${RUN_ID}`,
};

const GROUP_IDS = [
  IDS.groupRecent,
  IDS.groupWrongOrg,
  IDS.groupGhostUser,
  IDS.groupNoTrace,
  IDS.groupExistingAuthor,
];
const USER_IDS = [IDS.ownerOld, IDS.ownerNew, IDS.presetOwner, IDS.admin, IDS.teacher];
const ORG_IDS = [IDS.orgA, IDS.orgB];
const LINK_IDS = [IDS.linkRecent, IDS.linkWrongOrg, IDS.linkGhost, IDS.linkNone, IDS.linkExisting];
const OP_IDS = [IDS.opOld, IDS.opNew, IDS.opWrongOrg, IDS.opGhost];
const SUB_IDS = [IDS.subAdmin, IDS.subTeacher, IDS.subAdminExistingOwn, IDS.subAdminAll];

function requireEnvColumnSetup(): Promise<unknown> {
  return db.execute(
    sql`ALTER TABLE "whitelist_groups" ADD COLUMN IF NOT EXISTS "owner_user_id" varchar(50)`
  );
}

async function cleanup(): Promise<void> {
  await openpathDb
    .delete(openpathSchema.pushSubscriptions)
    .where(inArray(openpathSchema.pushSubscriptions.id, SUB_IDS));
  await openpathDb
    .delete(openpathSchema.whitelistGroups)
    .where(inArray(openpathSchema.whitelistGroups.id, GROUP_IDS));
  await db
    .delete(schema.cpMutationOperations)
    .where(inArray(schema.cpMutationOperations.id, OP_IDS));
  await db
    .delete(schema.cpOrganizationGroups)
    .where(inArray(schema.cpOrganizationGroups.id, LINK_IDS));
  await db
    .delete(schema.cpMemberships)
    .where(inArray(schema.cpMemberships.userId, [IDS.admin, IDS.teacher]));
  await db.delete(schema.cpOrganizations).where(inArray(schema.cpOrganizations.id, ORG_IDS));
  await openpathDb.delete(openpathSchema.users).where(inArray(openpathSchema.users.id, USER_IDS));
}

async function seed(): Promise<void> {
  await requireEnvColumnSetup();
  await db.execute(
    sql`ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "scope" varchar(20) DEFAULT 'groups' NOT NULL`
  );

  await db.insert(schema.cpOrganizations).values([
    { id: IDS.orgA, name: `Backfill Org A ${RUN_ID}`, createdBy: IDS.admin },
    { id: IDS.orgB, name: `Backfill Org B ${RUN_ID}`, createdBy: IDS.admin },
  ]);

  await db.insert(schema.cpMemberships).values([
    {
      id: `bf_mem_admin_${RUN_ID}`,
      userId: IDS.admin,
      organizationId: IDS.orgA,
      role: 'admin',
      invitedBy: IDS.admin,
    },
    {
      id: `bf_mem_teacher_${RUN_ID}`,
      userId: IDS.teacher,
      organizationId: IDS.orgA,
      role: 'teacher',
      invitedBy: IDS.admin,
    },
  ]);

  await openpathDb.insert(openpathSchema.users).values(
    USER_IDS.map((id) => ({
      id,
      email: `${id}@test.local`,
      name: `User ${id}`,
      passwordHash: 'hashed',
      isActive: true,
      emailVerified: true,
    }))
  );

  await openpathDb.insert(openpathSchema.whitelistGroups).values([
    {
      id: IDS.groupRecent,
      name: `bf-recent-${RUN_ID}`,
      displayName: 'Recent Ledger Group',
      ownerUserId: null,
    },
    {
      id: IDS.groupWrongOrg,
      name: `bf-org-${RUN_ID}`,
      displayName: 'Wrong Org Group',
      ownerUserId: null,
    },
    {
      id: IDS.groupGhostUser,
      name: `bf-ghost-${RUN_ID}`,
      displayName: 'Ghost User Group',
      ownerUserId: null,
    },
    {
      id: IDS.groupNoTrace,
      name: `bf-none-${RUN_ID}`,
      displayName: 'No Trace Group',
      ownerUserId: null,
    },
    {
      id: IDS.groupExistingAuthor,
      name: `bf-existing-${RUN_ID}`,
      displayName: 'Existing Author Group',
      ownerUserId: IDS.presetOwner,
    },
  ]);

  await db.insert(schema.cpOrganizationGroups).values([
    {
      id: IDS.linkRecent,
      organizationId: IDS.orgA,
      groupId: IDS.groupRecent,
      publicName: 'recent',
    },
    {
      id: IDS.linkWrongOrg,
      organizationId: IDS.orgA,
      groupId: IDS.groupWrongOrg,
      publicName: 'wrong-org',
    },
    {
      id: IDS.linkGhost,
      organizationId: IDS.orgA,
      groupId: IDS.groupGhostUser,
      publicName: 'ghost',
    },
    {
      id: IDS.linkNone,
      organizationId: IDS.orgA,
      groupId: IDS.groupNoTrace,
      publicName: 'none',
    },
    {
      id: IDS.linkExisting,
      organizationId: IDS.orgA,
      groupId: IDS.groupExistingAuthor,
      publicName: 'existing',
    },
  ]);

  await db.insert(schema.cpMutationOperations).values([
    {
      id: IDS.opOld,
      operationType: 'groups.create_group',
      idempotencyKey: `bf-old-${RUN_ID}`,
      status: 'completed',
      currentStep: 'completed',
      organizationId: IDS.orgA,
      userId: IDS.ownerOld,
      result: { groupId: IDS.groupRecent },
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    {
      id: IDS.opNew,
      operationType: 'groups.create_group',
      idempotencyKey: `bf-new-${RUN_ID}`,
      status: 'completed',
      currentStep: 'completed',
      organizationId: IDS.orgA,
      userId: IDS.ownerNew,
      result: { groupId: IDS.groupRecent },
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    },
    {
      id: IDS.opWrongOrg,
      operationType: 'groups.create_group',
      idempotencyKey: `bf-wrong-${RUN_ID}`,
      status: 'completed',
      currentStep: 'completed',
      organizationId: IDS.orgB,
      userId: IDS.ownerNew,
      result: { groupId: IDS.groupWrongOrg },
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    },
    {
      id: IDS.opGhost,
      operationType: 'groups.create_group',
      idempotencyKey: `bf-ghost-${RUN_ID}`,
      status: 'completed',
      currentStep: 'completed',
      organizationId: IDS.orgA,
      userId: `bf_missing_user_${RUN_ID}`,
      result: { groupId: IDS.groupGhostUser },
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    },
  ]);

  await openpathDb.insert(openpathSchema.pushSubscriptions).values([
    {
      id: IDS.subAdmin,
      userId: IDS.admin,
      groupIds: [IDS.groupRecent],
      scope: 'groups',
      endpoint: `https://push.backfill.test/admin-${RUN_ID}`,
      p256dh: 'key',
      auth: 'auth',
    },
    {
      id: IDS.subTeacher,
      userId: IDS.teacher,
      groupIds: [IDS.groupRecent],
      scope: 'groups',
      endpoint: `https://push.backfill.test/teacher-${RUN_ID}`,
      p256dh: 'key',
      auth: 'auth',
    },
    {
      id: IDS.subAdminExistingOwn,
      userId: IDS.admin,
      groupIds: [],
      scope: 'own',
      endpoint: `https://push.backfill.test/admin-own-${RUN_ID}`,
      p256dh: 'key',
      auth: 'auth',
    },
    {
      id: IDS.subAdminAll,
      userId: IDS.admin,
      groupIds: [IDS.groupRecent],
      scope: 'all',
      endpoint: `https://push.backfill.test/admin-all-${RUN_ID}`,
      p256dh: 'key',
      auth: 'auth',
    },
  ]);
}

async function withClient<T>(work: (client: BackfillQueryable) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: resolveDatabaseUrl(process.env) });
  await client.connect();
  try {
    return await work(client as unknown as BackfillQueryable);
  } finally {
    await client.end();
  }
}

async function readState() {
  const groups = await openpathDb
    .select({
      id: openpathSchema.whitelistGroups.id,
      ownerUserId: openpathSchema.whitelistGroups.ownerUserId,
    })
    .from(openpathSchema.whitelistGroups)
    .where(inArray(openpathSchema.whitelistGroups.id, GROUP_IDS));
  const subscriptions = await openpathDb
    .select({
      id: openpathSchema.pushSubscriptions.id,
      scope: openpathSchema.pushSubscriptions.scope,
      groupIds: openpathSchema.pushSubscriptions.groupIds,
    })
    .from(openpathSchema.pushSubscriptions)
    .where(inArray(openpathSchema.pushSubscriptions.id, SUB_IDS));
  return { groups, subscriptions };
}

function findById<T extends { id: string }>(rows: T[], id: string): T | undefined {
  return rows.find((row) => row.id === id);
}

describe('backfill-group-ownership script', () => {
  before(async () => {
    await resetDb();
    await seed();
  });

  after(async () => {
    await cleanup();
  });

  it('parses only the explicit --apply flag', () => {
    assert.deepEqual(parseBackfillArgs([]), { apply: false });
    assert.deepEqual(parseBackfillArgs(['--apply']), { apply: true });
    assert.throws(() => parseBackfillArgs(['--force']), /Unknown backfill argument/);
  });

  it('dry-run reports changes without writing and apply is idempotent', async () => {
    const dryRun = await withClient((client) =>
      runGroupOwnershipBackfill(client, { apply: false })
    );
    assert.deepEqual(dryRun, {
      mode: 'dry-run',
      groupOwnershipUpdates: 1,
      adminSubscriptionUpdates: 1,
    });

    const afterDryRun = await readState();
    assert.equal(findById(afterDryRun.groups, IDS.groupRecent)?.ownerUserId, null);
    assert.equal(findById(afterDryRun.subscriptions, IDS.subAdmin)?.scope, 'groups');

    const firstApply = await withClient((client) =>
      runGroupOwnershipBackfill(client, { apply: true })
    );
    assert.deepEqual(firstApply, {
      mode: 'apply',
      groupOwnershipUpdates: 1,
      adminSubscriptionUpdates: 1,
    });

    const afterApply = await readState();
    assert.equal(
      findById(afterApply.groups, IDS.groupRecent)?.ownerUserId,
      IDS.ownerNew,
      'most recent ledger row wins'
    );
    assert.equal(
      findById(afterApply.groups, IDS.groupWrongOrg)?.ownerUserId,
      null,
      'ledger organization must match cp_organization_groups organization'
    );
    assert.equal(
      findById(afterApply.groups, IDS.groupGhostUser)?.ownerUserId,
      null,
      'missing ledger user is ignored'
    );
    assert.equal(
      findById(afterApply.groups, IDS.groupNoTrace)?.ownerUserId,
      null,
      'groups without ledger trace keep NULL'
    );
    assert.equal(
      findById(afterApply.groups, IDS.groupExistingAuthor)?.ownerUserId,
      IDS.presetOwner,
      'existing authors are never overwritten'
    );

    assert.deepEqual(findById(afterApply.subscriptions, IDS.subAdmin), {
      id: IDS.subAdmin,
      scope: 'own',
      groupIds: [],
    });
    assert.deepEqual(findById(afterApply.subscriptions, IDS.subTeacher), {
      id: IDS.subTeacher,
      scope: 'groups',
      groupIds: [IDS.groupRecent],
    });
    assert.deepEqual(findById(afterApply.subscriptions, IDS.subAdminExistingOwn), {
      id: IDS.subAdminExistingOwn,
      scope: 'own',
      groupIds: [],
    });
    assert.deepEqual(findById(afterApply.subscriptions, IDS.subAdminAll), {
      id: IDS.subAdminAll,
      scope: 'all',
      groupIds: [IDS.groupRecent],
    });

    const secondApply = await withClient((client) =>
      runGroupOwnershipBackfill(client, { apply: true })
    );
    assert.deepEqual(secondApply, {
      mode: 'apply',
      groupOwnershipUpdates: 0,
      adminSubscriptionUpdates: 0,
    });
    assert.deepEqual(await readState(), afterApply);
  });
});
