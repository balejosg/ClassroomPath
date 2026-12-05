import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  listTenantClassroomMachines,
  presentClassroomMachineSummary,
} from '../src/services/classrooms/classroom-machine-access.service.js';

void describe('classroom-machine-access.service', () => {
  void test('exports the classroom machine access use-cases', () => {
    assert.equal(typeof listTenantClassroomMachines, 'function');
    assert.equal(typeof presentClassroomMachineSummary, 'function');
  });

  void test('presentClassroomMachineSummary exposes the decommission status', () => {
    const requestedAt = new Date('2026-12-05T10:00:00.000Z');
    const base = {
      id: 'm1',
      hostname: 'pc-1',
      reportedHostname: null,
      classroomId: 'c1',
      version: '1.0.0',
      configPosture: null,
      firefoxRegistration: null,
      lastSeen: null,
      downloadTokenHash: null,
      downloadTokenLastRotatedAt: null,
      agentRing: 'stable',
      createdAt: null,
      updatedAt: null,
      decommissionCommandId: null,
      decommissionRequestedAt: null,
      decommissionRequestedBy: null,
      decommissionStartedAt: null,
      decommissionAttempt: null,
      decommissionFailedAt: null,
      decommissionLastError: null,
    };
    assert.equal(presentClassroomMachineSummary(base).decommission, null);
    assert.deepEqual(
      presentClassroomMachineSummary({
        ...base,
        decommissionCommandId: '55555555-5555-4555-8555-555555555555',
        decommissionRequestedAt: requestedAt,
        decommissionRequestedBy: 'admin-1',
        decommissionAttempt: 2,
        decommissionLastError: 'locked',
      }).decommission,
      {
        state: 'pending',
        requestedAt: requestedAt.toISOString(),
        startedAt: null,
        attempt: 2,
        failedAt: null,
        lastError: 'locked',
      }
    );
  });
});
