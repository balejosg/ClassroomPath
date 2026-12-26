import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  allowTenantRequest,
  clearTenantRequestHistory,
  restoreTenantRequestAccess,
  revokeTenantRequestAccess,
  setTenantRequestDuration,
} from '../src/services/request-history.service.js';
import * as requestsService from '../src/services/requests.service.js';

describe('request-history.service', () => {
  test('exports the reviewed request use-cases through the requests service', () => {
    assert.equal(requestsService.allowTenantRequest, allowTenantRequest);
    assert.equal(requestsService.setTenantRequestDuration, setTenantRequestDuration);
    assert.equal(requestsService.revokeTenantRequestAccess, revokeTenantRequestAccess);
    assert.equal(requestsService.restoreTenantRequestAccess, restoreTenantRequestAccess);
    assert.equal(requestsService.clearTenantRequestHistory, clearTenantRequestHistory);
  });
});
