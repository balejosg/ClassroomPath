import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { TRPCError } from '@trpc/server';

import { assertOrgAdminTenantProcedureContext } from '../src/trpc/tenant-procedure-helpers.js';
import type { Context } from '../src/trpc/context.js';

process.env.NODE_ENV = 'test';

const routerModule = await import('../src/trpc/routers/enrollment-pin.js');
const { appRouter } = await import('../src/trpc/router.js');

const ROUTER_SOURCE = await readFile(
  path.join(import.meta.dirname, '..', 'src', 'trpc', 'routers', 'enrollment-pin.ts'),
  'utf8'
);

describe('enrollment-pin tRPC router', () => {
  test('mounts getActivePin, generatePin, and revokePin on the app router', () => {
    assert.ok(appRouter.enrollmentPin, 'appRouter should mount enrollmentPin');
    assert.equal(typeof routerModule.enrollmentPinRouter.getActivePin, 'function');
    assert.equal(typeof routerModule.enrollmentPinRouter.generatePin, 'function');
    assert.equal(typeof routerModule.enrollmentPinRouter.revokePin, 'function');
  });

  test('uses the tenant-scoped admin procedure for every PIN procedure', () => {
    assert.match(ROUTER_SOURCE, /tenantAdminProcedure/);
    assert.match(ROUTER_SOURCE, /const adminProcedure = tenantAdminProcedure/);
    assert.doesNotMatch(ROUTER_SOURCE, /teacherOrAdminProcedure/);
    assert.match(ROUTER_SOURCE, /classroomId: z\.string\(\)\.min\(1\)\.max\(128\)/);
    assert.match(ROUTER_SOURCE, /getActivePin:[\s\S]*\.query\(/);
    assert.match(ROUTER_SOURCE, /generatePin:[\s\S]*\.mutation\(/);
    assert.match(ROUTER_SOURCE, /revokePin:[\s\S]*\.mutation\(/);
  });

  test('rejects teacher tenant members with FORBIDDEN before PIN procedures execute', () => {
    const teacherContext = {
      user: {
        sub: 'teacher-1',
        email: 'teacher@example.test',
        name: 'Teacher',
        roles: [{ role: 'teacher', groupIds: [] }],
      },
      token: 'teacher-token',
      req: { headers: {} },
      res: {},
      authFailure: null,
      organizationId: 'org-1',
      userRole: 'teacher',
    } as unknown as Context;

    assert.throws(
      () => assertOrgAdminTenantProcedureContext(teacherContext),
      (error: unknown) =>
        error instanceof TRPCError && error.code === 'FORBIDDEN' && /admin/i.test(error.message)
    );
  });
});
