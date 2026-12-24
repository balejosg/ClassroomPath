import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as domainDb from '../src/openpath/domain-db.js';

void test('domain-db adapter exposes the canonical machine-exemption primitives', () => {
  assert.equal(typeof domainDb.deleteMachineExemption, 'function');
  assert.equal(typeof domainDb.getActiveMachineExemptionsByClassroom, 'function');
  assert.equal(typeof domainDb.getMachineExemptionById, 'function');
  assert.equal(typeof domainDb.upsertMachineExemption, 'function');
});

void test('domain-db adapter exposes the canonical virtual machine Internet primitives', () => {
  assert.equal(typeof domainDb.clearClassroomVmInternetAllowance, 'function');
  assert.equal(typeof domainDb.getClassroomVmInternet, 'function');
  assert.equal(typeof domainDb.setClassroomVmInternetAllowance, 'function');
  assert.equal(typeof domainDb.setClassroomVmInternetDefault, 'function');
});
