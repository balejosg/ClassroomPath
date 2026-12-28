import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';

import {
  classrooms,
  openpathDb,
  pushSubscriptions,
  schedules,
  users,
  whitelistGroups,
  whitelistRules,
} from '../src/db/openpath.js';
import {
  createGroupWithRules,
  deleteGroupCascade,
  getGroupById,
  getGroupDisplayNamesByIds,
  getOwnerNamesByIds,
  listGroupClassroomUsageRows,
  updateGroupAndNotify,
} from '../src/db/openpath-repos/groups.repo.js';
import { startOpenPathNotifyCapture } from './helpers/openpath-notify.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const createdGroupIds = new Set<string>();

after(async () => {
  const ids = [...createdGroupIds];
  if (ids.length === 0) return;
  await openpathDb.delete(whitelistRules).where(inArray(whitelistRules.groupId, ids));
  await openpathDb.delete(whitelistGroups).where(inArray(whitelistGroups.id, ids));
});

describe('groups.repo', () => {
  it('persists ownerUserId and resolves owner names in batch', async () => {
    const ownerId = `grepo_owner_${RUN_ID}`;
    await openpathDb.insert(users).values({
      id: ownerId,
      email: `${ownerId}@test.local`,
      name: 'Group Owner Name',
      passwordHash: 'hashed',
      isActive: true,
      emailVerified: true,
    });

    try {
      const created = await createGroupWithRules({
        name: `grepo-${RUN_ID}-owned`,
        displayName: 'Owned Group',
        enabled: 1,
        ownerUserId: ownerId,
        rules: [],
      });
      createdGroupIds.add(created.id);

      assert.equal(created.ownerUserId, ownerId);
      const stored = await getGroupById(created.id);
      assert.equal(stored?.ownerUserId, ownerId);

      const names = await getOwnerNamesByIds([ownerId, ownerId, '', 'missing-owner']);
      assert.equal(names.get(ownerId), 'Group Owner Name');
      assert.equal(names.size, 1);
    } finally {
      const created = await openpathDb
        .select({ id: whitelistGroups.id })
        .from(whitelistGroups)
        .where(eq(whitelistGroups.ownerUserId, ownerId));
      for (const group of created) {
        createdGroupIds.delete(group.id);
        await openpathDb.delete(whitelistGroups).where(eq(whitelistGroups.id, group.id));
      }
      await openpathDb.delete(users).where(eq(users.id, ownerId));
    }
  });

  it('deleteGroupCascade removes the deleted group id from push subscriptions', async () => {
    const ownerId = `grepo_push_${RUN_ID}`;
    const subscriptionId = `push_${RUN_ID}`;
    await openpathDb.insert(users).values({
      id: ownerId,
      email: `${ownerId}@test.local`,
      name: 'Push Cleanup User',
      passwordHash: 'hashed',
      isActive: true,
      emailVerified: true,
    });
    const created = await createGroupWithRules({
      name: `grepo-${RUN_ID}-push`,
      displayName: 'Push Group',
      enabled: 1,
      ownerUserId: ownerId,
      rules: [],
    });
    createdGroupIds.add(created.id);

    await openpathDb.insert(pushSubscriptions).values({
      id: subscriptionId,
      userId: ownerId,
      groupIds: [created.id, 'grp-keep'],
      scope: 'all',
      endpoint: `https://push.groups-repo.test/${RUN_ID}`,
      p256dh: 'key',
      auth: 'auth',
    });

    try {
      await deleteGroupCascade(created.id);
      createdGroupIds.delete(created.id);

      const [row] = await openpathDb
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.id, subscriptionId));
      assert.deepEqual(row?.groupIds, ['grp-keep']);
      assert.equal(await getGroupById(created.id), undefined);
    } finally {
      await openpathDb.delete(pushSubscriptions).where(eq(pushSubscriptions.id, subscriptionId));
      await openpathDb.delete(whitelistGroups).where(eq(whitelistGroups.id, created.id));
      await openpathDb.delete(users).where(eq(users.id, ownerId));
    }
  });

  it('createGroupWithRules seeds group + rules in one transaction WITHOUT publishing (workflow publishes)', async () => {
    const capture = await startOpenPathNotifyCapture();
    try {
      const created = await createGroupWithRules({
        name: `grepo-${RUN_ID}-seeded`,
        displayName: 'Groups Repo Seeded',
        enabled: 1,
        ownerUserId: null,
        rules: [
          { type: 'whitelist', value: 'seed-a.com', comment: null },
          { type: 'whitelist', value: 'seed-b.com', comment: 'second' },
          { type: 'whitelist', value: 'seed-c.com', comment: null, enabled: 0 },
        ],
      });
      createdGroupIds.add(created.id);

      const rules = await openpathDb
        .select()
        .from(whitelistRules)
        .where(eq(whitelistRules.groupId, created.id));
      // Seeds without a state (templates, creations recorded earlier) are enabled.
      assert.deepEqual(Object.fromEntries(rules.map((rule) => [rule.value, rule.enabled])), {
        'seed-a.com': 1,
        'seed-b.com': 1,
        'seed-c.com': 0,
      });

      const events = await capture.waitForCount(1, 500);
      assert.equal(
        events.length,
        0,
        'bare workflow-step write: publish is the ledger complete step'
      );
    } finally {
      await capture.stop();
    }
  });

  it('updateGroupAndNotify updates and notifies {type:group} unconditionally', async () => {
    const created = await createGroupWithRules({
      name: `grepo-${RUN_ID}-upd`,
      displayName: 'Before',
      enabled: 1,
      ownerUserId: null,
      rules: [],
    });
    createdGroupIds.add(created.id);

    const capture = await startOpenPathNotifyCapture();
    try {
      const updated = await updateGroupAndNotify(created.id, {
        updatedAt: new Date(),
        displayName: 'After',
      });
      assert.ok(updated, 'an existing group updates and returns the row');
      assert.equal(updated.displayName, 'After');

      const events = await capture.waitForCount(1);
      assert.deepEqual(events, [{ type: 'group', groupId: created.id }]);
    } finally {
      await capture.stop();
    }
  });

  it('updateGroupAndNotify returns undefined and emits no event for a vanished group', async () => {
    const capture = await startOpenPathNotifyCapture();
    try {
      const updated = await updateGroupAndNotify(`missing-${RUN_ID}`, {
        updatedAt: new Date(),
        displayName: 'x',
      });
      assert.equal(updated, undefined);

      const events = await capture.waitForCount(1, 400);
      assert.equal(events.length, 0, 'no update happened, so no notify');
    } finally {
      await capture.stop();
    }
  });

  it('deleteGroupCascade removes rules then group, no publish of its own', async () => {
    const created = await createGroupWithRules({
      name: `grepo-${RUN_ID}-del`,
      displayName: 'Cascade Me',
      enabled: 1,
      ownerUserId: null,
      rules: [{ type: 'whitelist', value: 'cascade.com', comment: null }],
    });
    createdGroupIds.add(created.id);

    const capture = await startOpenPathNotifyCapture();
    try {
      await deleteGroupCascade(created.id);
      assert.equal(await getGroupById(created.id), undefined);
      const events = await capture.waitForCount(1, 500);
      assert.equal(events.length, 0, 'delete workflow notifies in completeDelete, not here');
    } finally {
      await capture.stop();
    }
  });

  it('getGroupDisplayNamesByIds prefers displayName and falls back to name', async () => {
    const withDisplay = await createGroupWithRules({
      name: `grepo-${RUN_ID}-disp`,
      displayName: 'Pretty Name',
      enabled: 1,
      ownerUserId: null,
      rules: [],
    });
    createdGroupIds.add(withDisplay.id);
    await openpathDb
      .update(whitelistGroups)
      .set({ displayName: '   ' })
      .where(eq(whitelistGroups.id, withDisplay.id));

    const map = await getGroupDisplayNamesByIds([withDisplay.id, '', withDisplay.id]);
    assert.equal(
      map.get(withDisplay.id),
      `grepo-${RUN_ID}-disp`,
      'blank displayName falls back to name'
    );
  });

  it('listGroupClassroomUsageRows reports assigned and scheduled classrooms within scope', async () => {
    const group = await createGroupWithRules({
      name: `grepo-${RUN_ID}-usage`,
      displayName: 'Groups Repo Usage',
      enabled: 1,
      ownerUserId: null,
      rules: [],
    });
    createdGroupIds.add(group.id);
    const teacherId = `grepo_teacher_${RUN_ID}`;
    const ids = {
      assigned: `grepo_c_assigned_${RUN_ID}`,
      weekly: `grepo_c_weekly_${RUN_ID}`,
      finished: `grepo_c_finished_${RUN_ID}`,
      outOfScope: `grepo_c_scope_${RUN_ID}`,
    };
    const now = new Date('2026-12-05T10:00:00.000Z');

    await openpathDb.insert(users).values({
      id: teacherId,
      email: `${teacherId}@test.local`,
      name: 'Groups Repo Teacher',
      passwordHash: 'hashed',
      isActive: true,
      emailVerified: true,
    });
    await openpathDb.insert(classrooms).values([
      {
        id: ids.assigned,
        name: `grepo-a-${RUN_ID}`,
        displayName: 'Assigned',
        activeGroupId: group.id,
      },
      { id: ids.weekly, name: `grepo-w-${RUN_ID}`, displayName: 'Weekly' },
      { id: ids.finished, name: `grepo-f-${RUN_ID}`, displayName: 'Finished' },
      {
        id: ids.outOfScope,
        name: `grepo-o-${RUN_ID}`,
        displayName: 'Out of scope',
        defaultGroupId: group.id,
      },
    ]);
    await openpathDb.insert(schedules).values([
      {
        classroomId: ids.weekly,
        teacherId,
        groupId: group.id,
        dayOfWeek: 1,
        startTime: '08:00',
        endTime: '09:00',
        recurrence: 'weekly',
      },
      {
        classroomId: ids.finished,
        teacherId,
        groupId: group.id,
        startAt: new Date('2026-12-01T08:00:00.000Z'),
        endAt: new Date('2026-12-01T09:00:00.000Z'),
        recurrence: 'one_off',
      },
    ]);

    try {
      const usage = await listGroupClassroomUsageRows(
        group.id,
        [ids.assigned, ids.weekly, ids.finished],
        now
      );

      assert.deepEqual(
        usage.assigned.map((row) => [row.id, row.activeGroupId]),
        [[ids.assigned, group.id]]
      );
      assert.deepEqual(
        usage.scheduled.map((row) => row.id),
        [ids.weekly]
      );
      assert.deepEqual(await listGroupClassroomUsageRows(group.id, [], now), {
        assigned: [],
        scheduled: [],
      });
    } finally {
      await openpathDb.delete(schedules).where(eq(schedules.groupId, group.id));
      await openpathDb.delete(classrooms).where(inArray(classrooms.id, Object.values(ids)));
      await openpathDb.delete(users).where(eq(users.id, teacherId));
    }
  });
});
