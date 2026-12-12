import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { bulkSetOrganizationGroupRulesEnabled } from '../src/services/group-rule-bulk-enable.service.js';

describe('group-rule-bulk-enable.service', () => {
  test('exports the bulk enable helper', () => {
    assert.equal(typeof bulkSetOrganizationGroupRulesEnabled, 'function');
  });
});
