import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { readReason } from '../src/openpath/request-log.js';
import { createManualBillingRequest } from '../src/services/billing/billing-manual-request-create.service.js';

describe('billing-manual-request-create.service', () => {
  test('exports the manual billing request creation helper', () => {
    assert.equal(typeof createManualBillingRequest, 'function');
  });

  test('rejects annual requests while paid plans are closed', async () => {
    await assert.rejects(
      createManualBillingRequest(
        {
          userId: 'closed-annual-user',
          organizationName: 'Closed School',
          classrooms: 5,
          kind: 'annual',
        },
        false
      ),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'PRECONDITION_FAILED');
        assert.equal(readReason(error), 'paid_plans_closed');
        return true;
      }
    );
  });

  test('validates the annual classroom count with paid plans open by default', async () => {
    await assert.rejects(
      createManualBillingRequest({
        userId: 'open-annual-user',
        organizationName: 'Open School',
        classrooms: 26,
        kind: 'annual',
      }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'BAD_REQUEST');
        assert.match(error instanceof Error ? error.message : '', /up to 25 classrooms/);
        return true;
      }
    );
  });
});
