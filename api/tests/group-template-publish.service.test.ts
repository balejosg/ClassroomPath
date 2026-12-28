import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq, inArray } from 'drizzle-orm';

import { db } from '../src/db/index.js';
import * as schema from '../src/db/schema.js';
import { openpathDb, whitelistGroups, whitelistRules } from '../src/db/openpath.js';
import { publishTemplateFromGroup } from '../src/services/group-template-publish.service.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const createdGroupIds = new Set<string>();
const createdTemplateIds = new Set<string>();
let counter = 0;

interface SeedRule {
  type: string;
  value: string;
  comment: string | null;
  enabled?: number;
  expiresAt?: Date;
}

async function seedGroup(label: string, rules: SeedRule[]): Promise<string> {
  counter += 1;
  const groupId = `tplpub_group_${RUN_ID}_${String(counter)}`;
  createdGroupIds.add(groupId);

  await openpathDb.insert(whitelistGroups).values({
    id: groupId,
    name: `template-publish-${RUN_ID}-${label}`,
    displayName: `Template Publish ${label}`,
    enabled: 1,
  });

  await openpathDb.insert(whitelistRules).values(
    rules.map((rule) => {
      counter += 1;
      return {
        id: `tplpub_rule_${RUN_ID}_${String(counter)}`,
        groupId,
        type: rule.type,
        value: rule.value,
        comment: rule.comment,
        enabled: rule.enabled ?? 1,
        expiresAt: rule.expiresAt ?? null,
      };
    })
  );

  return groupId;
}

after(async () => {
  if (createdTemplateIds.size > 0) {
    const templateIds = [...createdTemplateIds];
    await db
      .delete(schema.cpGroupTemplateRules)
      .where(inArray(schema.cpGroupTemplateRules.templateId, templateIds));
    await db
      .delete(schema.cpGroupTemplates)
      .where(inArray(schema.cpGroupTemplates.id, templateIds));
  }

  if (createdGroupIds.size > 0) {
    const groupIds = [...createdGroupIds];
    await openpathDb.delete(whitelistRules).where(inArray(whitelistRules.groupId, groupIds));
    await openpathDb.delete(whitelistGroups).where(inArray(whitelistGroups.id, groupIds));
  }
});

void describe('group-template-publish.service', () => {
  void test('exports the template publish use-case', () => {
    assert.equal(typeof publishTemplateFromGroup, 'function');
  });

  void test('publishes only active permanent rules and an empty template otherwise', async () => {
    const mixedGroupId = await seedGroup('mixed', [
      {
        type: 'whitelist',
        value: 'publish-active.example',
        comment: 'keep this comment',
      },
      {
        type: 'whitelist',
        value: 'publish-disabled.example',
        comment: 'disabled rule',
        enabled: 0,
      },
      {
        type: 'whitelist',
        value: 'publish-temporary.example',
        comment: 'temporary rule',
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    ]);
    const filteredGroupId = await seedGroup('filtered', [
      {
        type: 'whitelist',
        value: 'publish-only-disabled.example',
        comment: null,
        enabled: 0,
      },
      {
        type: 'whitelist',
        value: 'publish-only-temporary.example',
        comment: null,
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    ]);

    const mixedTemplate = await publishTemplateFromGroup({
      actorUserId: `tplpub_actor_${RUN_ID}`,
      groupId: mixedGroupId,
      name: `tpl-publish-${RUN_ID}-mixed`,
    });
    createdTemplateIds.add(mixedTemplate.id);

    const mixedRules = await db
      .select({
        type: schema.cpGroupTemplateRules.type,
        value: schema.cpGroupTemplateRules.value,
        comment: schema.cpGroupTemplateRules.comment,
      })
      .from(schema.cpGroupTemplateRules)
      .where(eq(schema.cpGroupTemplateRules.templateId, mixedTemplate.id));
    assert.deepEqual(mixedRules, [
      {
        type: 'whitelist',
        value: 'publish-active.example',
        comment: 'keep this comment',
      },
    ]);

    const filteredTemplate = await publishTemplateFromGroup({
      actorUserId: `tplpub_actor_${RUN_ID}`,
      groupId: filteredGroupId,
      name: `tpl-publish-${RUN_ID}-filtered`,
    });
    createdTemplateIds.add(filteredTemplate.id);

    const filteredRules = await db
      .select({ id: schema.cpGroupTemplateRules.id })
      .from(schema.cpGroupTemplateRules)
      .where(eq(schema.cpGroupTemplateRules.templateId, filteredTemplate.id));
    assert.deepEqual(filteredRules, []);
  });
});
