import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';

import { openpathDb, whitelistGroups, whitelistRules } from '../src/db/openpath.js';
import {
  bulkCreateRulesAndPublish,
  createOrReuseRuleAndPublish,
  deleteRuleAndPublish,
  deleteRulesByIdsAndPublishGroups,
  getRulesByGroupId,
  getRulesByIds,
  insertRuleIfAbsentAndPublish,
  restoreDeletedRulesAndPublish,
  setRuleEnabledAndPublish,
  setRulesEnabledByIdsAndPublishGroups,
  updateRuleAndPublish,
  WhitelistRuleRepoError,
} from '../src/db/openpath-repos/whitelist-rules.repo.js';
import { startOpenPathNotifyCapture } from './helpers/openpath-notify.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const createdGroupIds = new Set<string>();
let counter = 0;

async function seedGroup(label: string): Promise<string> {
  counter += 1;
  const groupId = `rrepo_${RUN_ID}_${counter}`;
  createdGroupIds.add(groupId);
  await openpathDb.insert(whitelistGroups).values({
    id: groupId,
    name: `rules-repo-${RUN_ID}-${counter}`,
    displayName: label,
    enabled: 1,
  });
  return groupId;
}

after(async () => {
  const groupIds = [...createdGroupIds];
  if (groupIds.length === 0) return;
  await openpathDb.delete(whitelistRules).where(inArray(whitelistRules.groupId, groupIds));
  await openpathDb.delete(whitelistGroups).where(inArray(whitelistGroups.id, groupIds));
});

describe('whitelist-rules.repo', () => {
  it('createOrReuseRuleAndPublish inserts once, publishes once, and reuses silently', async () => {
    const groupId = await seedGroup('create-or-reuse');
    const capture = await startOpenPathNotifyCapture();
    try {
      const created = await createOrReuseRuleAndPublish({
        groupId,
        type: 'whitelist',
        value: 'repo-example.com',
        comment: 'first',
      });
      assert.equal(created.created, true);
      assert.equal(created.row?.value, 'repo-example.com');

      const reused = await createOrReuseRuleAndPublish({
        groupId,
        type: 'whitelist',
        value: 'repo-example.com',
      });
      assert.equal(reused.created, false);
      assert.equal(reused.row?.id, created.row?.id);

      const events = await capture.waitForCount(1);
      assert.deepEqual(
        events,
        [{ type: 'group', groupId }],
        'exactly one publish, for the create only'
      );
    } finally {
      await capture.stop();
    }
  });

  it('bulkCreateRulesAndPublish publishes once for >0 inserts and not for all-duplicates', async () => {
    const groupId = await seedGroup('bulk');
    const capture = await startOpenPathNotifyCapture();
    try {
      const inserted = await bulkCreateRulesAndPublish({
        groupId,
        type: 'whitelist',
        values: ['bulk-a.com', 'bulk-b.com'],
      });
      assert.equal(inserted, 2);

      const insertedAgain = await bulkCreateRulesAndPublish({
        groupId,
        type: 'whitelist',
        values: ['bulk-a.com', 'bulk-b.com'],
      });
      assert.equal(insertedAgain, 0);

      const events = await capture.waitForCount(1);
      assert.deepEqual(events, [{ type: 'group', groupId }]);
    } finally {
      await capture.stop();
    }
  });

  it('updateRuleAndPublish publishes only on value change; deleteRuleAndPublish publishes on delete', async () => {
    const groupId = await seedGroup('update-delete');
    const { row } = await createOrReuseRuleAndPublish({
      groupId,
      type: 'whitelist',
      value: 'mutate-me.com',
    });
    assert.ok(row);

    const capture = await startOpenPathNotifyCapture();
    try {
      const commentOnly = await updateRuleAndPublish({
        id: row.id,
        groupId,
        comment: 'annotated',
      });
      assert.equal(commentOnly.valueChanged, false);

      const valueChange = await updateRuleAndPublish({
        id: row.id,
        groupId,
        value: 'Mutated.com',
      });
      assert.equal(valueChange.valueChanged, true);
      assert.equal(valueChange.row.value, 'mutated.com');

      const deleted = await deleteRuleAndPublish({ id: row.id, groupId });
      assert.equal(deleted.length, 1);

      const events = await capture.waitForCount(2);
      assert.deepEqual(events, [
        { type: 'group', groupId },
        { type: 'group', groupId },
      ]);
    } finally {
      await capture.stop();
    }
  });

  it('insertRuleIfAbsentAndPublish keeps the caller-supplied id and skips publish on conflict', async () => {
    const groupId = await seedGroup('if-absent');
    const capture = await startOpenPathNotifyCapture();
    try {
      const created = await insertRuleIfAbsentAndPublish({
        id: `rule-${RUN_ID}-approve`,
        groupId,
        type: 'whitelist',
        value: 'approved.com',
      });
      assert.equal(created, true);
      const again = await insertRuleIfAbsentAndPublish({
        id: `rule-${RUN_ID}-approve-2`,
        groupId,
        type: 'whitelist',
        value: 'approved.com',
      });
      assert.equal(again, false);

      const [stored] = await openpathDb
        .select()
        .from(whitelistRules)
        .where(eq(whitelistRules.id, `rule-${RUN_ID}-approve`));
      assert.ok(stored, 'the caller-supplied id must be persisted');

      const events = await capture.waitForCount(1);
      assert.deepEqual(events, [{ type: 'group', groupId }]);
    } finally {
      await capture.stop();
    }
  });

  it('deleteRulesByIdsAndPublishGroups deletes by id and publishes each affected group once', async () => {
    const groupA = await seedGroup('bulk-del-a');
    const groupB = await seedGroup('bulk-del-b');
    const { row: ruleA } = await createOrReuseRuleAndPublish({
      groupId: groupA,
      type: 'whitelist',
      value: 'del-a.com',
    });
    const { row: ruleB } = await createOrReuseRuleAndPublish({
      groupId: groupB,
      type: 'whitelist',
      value: 'del-b.com',
    });
    assert.ok(ruleA && ruleB);

    const fetched = await getRulesByIds([ruleA.id, ruleB.id]);
    assert.equal(fetched.length, 2);

    const capture = await startOpenPathNotifyCapture();
    try {
      await deleteRulesByIdsAndPublishGroups({
        ruleIds: [ruleA.id, ruleB.id],
        groupIds: [groupA, groupB, groupA],
      });
      const events = await capture.waitForCount(2);
      assert.deepEqual(
        events.map((event) => event.groupId).sort(),
        [groupA, groupB].sort(),
        'dedupe: one publish per affected group'
      );
    } finally {
      await capture.stop();
    }
  });

  it('restoreDeletedRulesAndPublish puts rules back as they were and publishes only then', async () => {
    const groupId = await seedGroup('restore');
    await openpathDb.insert(whitelistRules).values([
      {
        id: `rule-${RUN_ID}-tmp`,
        groupId,
        type: 'whitelist',
        value: 'a-temporary.com',
        comment: 'for the lab',
        expiresAt: new Date(Date.now() + 3_600_000),
        boundGroupSource: 'manual',
        restoreDisabled: true,
      },
      { id: `rule-${RUN_ID}-off`, groupId, type: 'whitelist', value: 'b-off.com', enabled: 0 },
    ]);
    const stored = async () =>
      (await getRulesByGroupId(groupId))
        .map(({ id: _id, createdAt: _createdAt, ...rest }) => rest)
        .sort((left, right) => left.value.localeCompare(right.value));
    const before = await stored();
    const deleted = await deleteRulesByIdsAndPublishGroups({
      ruleIds: (await getRulesByGroupId(groupId)).map((rule) => rule.id),
      groupIds: [groupId],
    });
    assert.deepEqual(await stored(), []);

    const capture = await startOpenPathNotifyCapture();
    try {
      assert.deepEqual(await restoreDeletedRulesAndPublish(deleted), { restored: 2 });
      assert.deepEqual(await stored(), before);
      assert.deepEqual(await restoreDeletedRulesAndPublish(deleted), { restored: 0 });
      assert.deepEqual(await capture.waitForCount(1), [{ type: 'group', groupId }]);
    } finally {
      await capture.stop();
    }
  });

  it('setRuleEnabledAndPublish toggles enabled and publishes only when state changes', async () => {
    const groupId = await seedGroup('toggle-enabled');
    const { row } = await createOrReuseRuleAndPublish({
      groupId,
      type: 'whitelist',
      value: 'toggle.com',
    });
    assert.ok(row);

    const capture = await startOpenPathNotifyCapture();
    try {
      const disabled = await setRuleEnabledAndPublish({
        id: row.id,
        groupId,
        enabled: false,
      });
      assert.equal(disabled.enabled, 0);

      const same = await setRuleEnabledAndPublish({
        id: row.id,
        groupId,
        enabled: false,
      });
      assert.equal(same.enabled, 0);

      const reenabled = await setRuleEnabledAndPublish({
        id: row.id,
        groupId,
        enabled: true,
      });
      assert.equal(reenabled.enabled, 1);

      const events = await capture.waitForCount(2);
      assert.deepEqual(events, [
        { type: 'group', groupId },
        { type: 'group', groupId },
      ]);
    } finally {
      await capture.stop();
    }
  });

  it('setRulesEnabledByIdsAndPublishGroups updates enabled in bulk and publishes each group once', async () => {
    const groupA = await seedGroup('bulk-en-a');
    const groupB = await seedGroup('bulk-en-b');
    const { row: ruleA } = await createOrReuseRuleAndPublish({
      groupId: groupA,
      type: 'whitelist',
      value: 'en-a.com',
    });
    const { row: ruleB } = await createOrReuseRuleAndPublish({
      groupId: groupB,
      type: 'whitelist',
      value: 'en-b.com',
    });
    assert.ok(ruleA && ruleB);

    const capture = await startOpenPathNotifyCapture();
    try {
      const updated = await setRulesEnabledByIdsAndPublishGroups({
        ruleIds: [ruleA.id, ruleB.id],
        groupIds: [groupA, groupB, groupA],
        enabled: false,
      });
      assert.equal(updated, 2);

      const stored = await getRulesByIds([ruleA.id, ruleB.id]);
      assert.deepEqual(
        stored.map((r) => r.enabled),
        [0, 0]
      );

      const events = await capture.waitForCount(2);
      assert.deepEqual(events.map((event) => event.groupId).sort(), [groupA, groupB].sort());
    } finally {
      await capture.stop();
    }
  });

  it('createOrReuseRuleAndPublish cleans values, preserves path trailing slashes, and rejects invalid values', async () => {
    const groupId = await seedGroup('create-clean-validate');
    const capture = await startOpenPathNotifyCapture();
    try {
      const created = await createOrReuseRuleAndPublish({
        groupId,
        type: 'whitelist',
        value: '  HTTPS://Clean-Repo.COM/  ',
      });
      assert.equal(created.created, true);
      assert.equal(created.row?.value, 'clean-repo.com');

      const reused = await createOrReuseRuleAndPublish({
        groupId,
        type: 'whitelist',
        value: 'HTTPS://CLEAN-REPO.COM/',
      });
      assert.equal(reused.created, false);
      assert.equal(reused.row?.id, created.row?.id);

      const allowedPath = await createOrReuseRuleAndPublish({
        groupId,
        type: 'allowed_path',
        value: '  https://YouTube.COM/Course/  ',
      });
      assert.equal(allowedPath.created, true);
      assert.equal(allowedPath.row?.value, 'youtube.com/course/');

      const blockedPath = await createOrReuseRuleAndPublish({
        groupId,
        type: 'blocked_path',
        value: '  https://Example.COM/Ads/  ',
      });
      assert.equal(blockedPath.created, true);
      assert.equal(blockedPath.row?.value, 'example.com/ads/');

      await assert.rejects(
        () =>
          createOrReuseRuleAndPublish({
            groupId,
            type: 'whitelist',
            value: 'not a domain',
          }),
        (err: unknown) => err instanceof WhitelistRuleRepoError && err.code === 'BAD_REQUEST'
      );

      const stored = await getRulesByGroupId(groupId);
      assert.equal(stored.length, 3);

      const events = await capture.waitForCount(3);
      assert.equal(events.length, 3);
    } finally {
      await capture.stop();
    }
  });

  it('bulkCreateRulesAndPublish handles empty input, cleans/dedupes, and rejects whole batch on invalid item', async () => {
    const groupId = await seedGroup('bulk-clean-validate');
    const capture = await startOpenPathNotifyCapture();
    try {
      const emptyCount = await bulkCreateRulesAndPublish({
        groupId,
        type: 'whitelist',
        values: [],
      });
      assert.equal(emptyCount, 0);

      await assert.rejects(
        () =>
          bulkCreateRulesAndPublish({
            groupId,
            type: 'whitelist',
            values: ['valid-before-bad.com', 'not a domain'],
          }),
        (err: unknown) => err instanceof WhitelistRuleRepoError && err.code === 'BAD_REQUEST'
      );
      assert.equal((await getRulesByGroupId(groupId)).length, 0);

      const inserted = await bulkCreateRulesAndPublish({
        groupId,
        type: 'whitelist',
        values: ['HTTPS://BULK-NORM.COM/', 'bulk-norm.com'],
      });
      assert.equal(inserted, 1);

      const stored = await getRulesByGroupId(groupId);
      assert.deepEqual(
        stored.map((r) => r.value),
        ['bulk-norm.com']
      );

      const events = await capture.waitForCount(1);
      assert.deepEqual(events, [{ type: 'group', groupId }]);
    } finally {
      await capture.stop();
    }
  });

  it('updateRuleAndPublish cleans values, skips publish on normalized no-op, and throws typed domain errors', async () => {
    const groupId = await seedGroup('update-clean-validate');
    const otherGroupId = await seedGroup('update-other-group');

    const { row: domainRule } = await createOrReuseRuleAndPublish({
      groupId,
      type: 'whitelist',
      value: 'example.com',
    });
    const { row: secondDomainRule } = await createOrReuseRuleAndPublish({
      groupId,
      type: 'whitelist',
      value: 'existing.com',
    });
    const { row: allowedPathRule } = await createOrReuseRuleAndPublish({
      groupId,
      type: 'allowed_path',
      value: 'youtube.com/old/',
    });
    assert.ok(domainRule && secondDomainRule && allowedPathRule);

    const capture = await startOpenPathNotifyCapture();
    try {
      const normalizedNoop = await updateRuleAndPublish({
        id: domainRule.id,
        groupId,
        value: 'HTTPS://EXAMPLE.COM/',
      });
      assert.equal(normalizedNoop.valueChanged, false);
      assert.equal(normalizedNoop.row.value, 'example.com');

      const commentOnly = await updateRuleAndPublish({
        id: domainRule.id,
        groupId,
        comment: 'still valid',
      });
      assert.equal(commentOnly.valueChanged, false);

      for (const invalidValue of ['not a domain', '   ', 'https://']) {
        await assert.rejects(
          () =>
            updateRuleAndPublish({
              id: domainRule.id,
              groupId,
              value: invalidValue,
            }),
          (err: unknown) => err instanceof WhitelistRuleRepoError && err.code === 'BAD_REQUEST'
        );
      }

      await assert.rejects(
        () =>
          updateRuleAndPublish({
            id: allowedPathRule.id,
            groupId,
            value: '*/watch',
          }),
        (err: unknown) => err instanceof WhitelistRuleRepoError && err.code === 'BAD_REQUEST'
      );

      await assert.rejects(
        () =>
          updateRuleAndPublish({
            id: domainRule.id,
            groupId,
            value: 'HTTPS://EXISTING.COM/',
          }),
        (err: unknown) =>
          err instanceof WhitelistRuleRepoError &&
          err.code === 'CONFLICT' &&
          err.message === 'A rule with this value already exists'
      );

      await assert.rejects(
        () =>
          updateRuleAndPublish({
            id: 'missing-rule-id',
            groupId,
            value: 'fresh.com',
          }),
        (err: unknown) =>
          err instanceof WhitelistRuleRepoError &&
          err.code === 'NOT_FOUND' &&
          err.message === 'Rule not found'
      );

      await assert.rejects(
        () =>
          updateRuleAndPublish({
            id: domainRule.id,
            groupId: otherGroupId,
            value: 'fresh.com',
          }),
        (err: unknown) =>
          err instanceof WhitelistRuleRepoError &&
          err.code === 'NOT_FOUND' &&
          err.message === 'Rule not found'
      );

      const cleanedDomain = await updateRuleAndPublish({
        id: domainRule.id,
        groupId,
        value: '  HTTPS://UPDATED.COM/  ',
      });
      assert.equal(cleanedDomain.valueChanged, true);
      assert.equal(cleanedDomain.row.value, 'updated.com');

      const cleanedAllowedPath = await updateRuleAndPublish({
        id: allowedPathRule.id,
        groupId,
        value: '  https://YouTube.COM/Course/  ',
      });
      assert.equal(cleanedAllowedPath.valueChanged, true);
      assert.equal(cleanedAllowedPath.row.value, 'youtube.com/course/');

      const events = await capture.waitForCount(2);
      assert.deepEqual(events, [
        { type: 'group', groupId },
        { type: 'group', groupId },
      ]);
    } finally {
      await capture.stop();
    }
  });
});
