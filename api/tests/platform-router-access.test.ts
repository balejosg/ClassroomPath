import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { TRPCError } from '@trpc/server';

import type { Context } from '../src/trpc/context.js';
import { appRouter } from '../src/trpc/router.js';
import { enumerateProcedures } from './tenant-isolation-manifest.js';

const PLATFORM_PROCEDURES = enumerateProcedures(appRouter)
  .filter((procedure) => procedure.path.startsWith('platform.'))
  .map((procedure) => procedure.path.slice('platform.'.length))
  .sort();

const INPUTS: Record<string, unknown> = {
  searchOrganizations: { query: 'colegio' },
  previewOrganizationDeletion: { organizationId: 'org_platform_access' },
  exportOrganization: { organizationId: 'org_platform_access' },
  deleteOrganization: { organizationId: 'org_platform_access', confirmationName: 'Colegio' },
};

function contextFor(user: Context['user']): Context {
  return {
    user,
    token: user ? 'test-token' : null,
    req: { headers: {} } as never,
    res: {} as never,
    authFailure: null,
  };
}

async function expectDenied(
  user: Context['user'],
  expectedCode: 'UNAUTHORIZED' | 'FORBIDDEN'
): Promise<void> {
  for (const name of PLATFORM_PROCEDURES) {
    const caller = appRouter.createCaller(contextFor(user));
    const procedures = caller.platform as unknown as Record<
      string,
      (input: unknown) => Promise<unknown>
    >;
    const method = procedures[name];
    assert.equal(typeof method, 'function', `${name} must exist on platform router`);
    await assert.rejects(
      () => method.call(procedures, INPUTS[name]),
      (error: unknown) => {
        assert.ok(error instanceof TRPCError, `${name} must throw a TRPCError`);
        assert.equal(error.code, expectedCode, `${name} must return ${expectedCode}`);
        return true;
      }
    );
  }
}

void describe('platform router access', () => {
  test('has the expected platform procedures', () => {
    assert.deepStrictEqual(PLATFORM_PROCEDURES, [
      'deleteOrganization',
      'exportOrganization',
      'previewOrganizationDeletion',
      'searchOrganizations',
    ]);
  });

  test('denies every platform procedure without a session', async () => {
    await expectDenied(null, 'UNAUTHORIZED');
  });

  test('denies every platform procedure to a teacher', async () => {
    await expectDenied(
      {
        sub: 'teacher_access',
        email: 'teacher@school.test',
        name: 'Teacher',
        roles: [{ role: 'teacher', groupIds: [] }],
      },
      'FORBIDDEN'
    );
  });

  test('denies every platform procedure to an organization administrator', async () => {
    await expectDenied(
      {
        sub: 'org_admin_access',
        email: 'admin@school.test',
        name: 'Org Admin',
        roles: [{ role: 'admin', groupIds: [] }],
      },
      'FORBIDDEN'
    );
  });
});
