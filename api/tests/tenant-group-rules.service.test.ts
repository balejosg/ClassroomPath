import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createTenantGroupRules,
  type TenantGroupRulesDependencies,
} from '../src/services/tenant-group-rules.service.js';

describe('tenant-group-rules.service', () => {
  test('coordinates authorization, OpenPath mutation, and publication for created rules', async () => {
    const calls: string[] = [];
    const dependencies: TenantGroupRulesDependencies = {
      assertCanUseGroup: async (_ctx, groupId, options) => {
        calls.push(`assert:${groupId}:${options.notAllowedMessage}`);
      },
      createOrReuseGroupRule: async (input) => {
        calls.push(`create:${input.groupId}:${input.value}`);
        return {
          id: 'rule-1',
          groupId: input.groupId,
          type: input.type,
          value: input.value,
          comment: input.comment ?? null,
          createdAt: null,
          created: true,
        };
      },
      bulkCreateGroupRules: async () => 0,
      deleteGroupRule: async () => [],
      assertRuleClassroomsInOrganization: async (_ctx, rules) => {
        calls.push(`classrooms:${rules.map((rule) => rule.boundClassroomId).join(',')}`);
      },
      restoreGroupRules: async (rules) => {
        calls.push(`restore:${rules.length}`);
        return { restored: rules.length };
      },
      updateGroupRule: async () => {
        throw new Error('not used');
      },
      setGroupRuleEnabled: async (input) => {
        calls.push(`setEnabled:${input.groupId}:${input.id}:${input.enabled}`);
        return {
          id: input.id,
          groupId: input.groupId,
          type: 'whitelist',
          value: 'example.org',
          comment: null,
          enabled: input.enabled,
          createdAt: null,
        };
      },
    };

    const service = createTenantGroupRules(dependencies);

    const result = await service.createRule(
      {
        organizationId: 'org-1',
        userRole: 'teacher',
        user: { sub: 'user-1', name: 'Teacher One' },
      },
      {
        groupId: 'group-1',
        type: 'whitelist',
        value: 'example.org',
      }
    );

    const toggled = await service.setRuleEnabled(
      {
        organizationId: 'org-1',
        userRole: 'teacher',
        user: { sub: 'user-1', name: 'Teacher One' },
      },
      {
        id: 'rule-1',
        groupId: 'group-1',
        enabled: false,
      }
    );

    assert.equal(result.created, true);
    assert.equal(toggled.enabled, false);
    assert.deepEqual(calls, [
      'assert:group-1:Insufficient permissions for this group',
      'create:group-1:example.org',
      'assert:group-1:Insufficient permissions for this group',
      'setEnabled:group-1:rule-1:false',
    ]);
  });
});
