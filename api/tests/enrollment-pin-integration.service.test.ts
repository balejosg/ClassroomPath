import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TRPCError } from '@trpc/server';

import {
  generateClassroomPathEnrollmentPin,
  getClassroomPathEnrollmentPin,
  revokeClassroomPathEnrollmentPin,
  type EnrollmentPinIntegrationGateway,
} from '../src/services/enrollment-pin-integration.service.js';

const activePin = {
  active: true,
  pin: 'A7K9-3M2P',
  expiresAt: '2026-08-28T10:00:00.000Z',
  useCount: 0,
};
const inactivePin = { active: false, pin: null, expiresAt: null, useCount: 0 };

function buildGateway(events: string[]): EnrollmentPinIntegrationGateway {
  return {
    getActiveClassroomEnrollmentPin: async (params) => {
      events.push(`get:${params.input.classroomId}`);
      return activePin;
    },
    generateClassroomEnrollmentPin: async (params) => {
      events.push(`generate:${params.input.classroomId}`);
      return activePin;
    },
    revokeClassroomEnrollmentPin: async (params) => {
      events.push(`revoke:${params.input.classroomId}`);
      return inactivePin;
    },
  };
}

describe('ClassroomPath enrollment PIN integration', () => {
  it('enforces tenant classroom access before calling OpenPath for every PIN action', async () => {
    const events: string[] = [];
    const gateway = buildGateway(events);
    const assertClassroomAccess = async (organizationId: string, classroomId: string) => {
      events.push(`policy:${organizationId}:${classroomId}`);
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Classroom not found or access denied',
      });
    };

    for (const action of [
      () =>
        getClassroomPathEnrollmentPin(
          { organizationId: 'org-a', classroomId: 'classroom-b', token: 'admin-a' },
          { gateway, assertClassroomAccess }
        ),
      () =>
        generateClassroomPathEnrollmentPin(
          { organizationId: 'org-a', classroomId: 'classroom-b', token: 'admin-a' },
          { gateway, assertClassroomAccess }
        ),
      () =>
        revokeClassroomPathEnrollmentPin(
          { organizationId: 'org-a', classroomId: 'classroom-b', token: 'admin-a' },
          { gateway, assertClassroomAccess }
        ),
    ]) {
      await assert.rejects(
        action,
        (error: unknown) => error instanceof TRPCError && error.code === 'NOT_FOUND'
      );
    }

    assert.deepEqual(events, [
      'policy:org-a:classroom-b',
      'policy:org-a:classroom-b',
      'policy:org-a:classroom-b',
    ]);
  });

  it('forwards session, request headers, and classroom id to OpenPath', async () => {
    const events: string[] = [];
    const gateway = buildGateway(events);
    const seen: unknown[] = [];
    const wrapped: EnrollmentPinIntegrationGateway = {
      ...gateway,
      getActiveClassroomEnrollmentPin: async (params) => {
        seen.push(params);
        return activePin;
      },
    };

    const result = await getClassroomPathEnrollmentPin(
      {
        organizationId: 'org-a',
        classroomId: 'classroom-7',
        token: 'admin-token',
        req: { headers: { 'x-forwarded-for': '203.0.113.7' } },
      },
      { gateway: wrapped, assertClassroomAccess: async () => undefined }
    );

    assert.deepEqual(result, activePin);
    assert.deepEqual(seen, [
      {
        req: { headers: { 'x-forwarded-for': '203.0.113.7' } },
        token: 'admin-token',
        input: { classroomId: 'classroom-7' },
      },
    ]);
  });
});
