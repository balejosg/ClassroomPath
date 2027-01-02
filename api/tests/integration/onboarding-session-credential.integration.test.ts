import { TEST_JWT_SECRET } from '../helpers/test-env.js';

import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { eq } from 'drizzle-orm';

import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import { computeSessionCredential } from '../../src/lib/session-credential.js';
import { bearerAuth, parseTRPC, resetDb, trpcMutate, uniqueEmail } from '../test-utils.js';
import { ensureOpenPathUser, useIntegrationServer } from './harness.js';

const integration = useIntegrationServer({ resetBeforeStart: true });
const originalAllowSelfServiceOrgs = process.env.CP_ALLOW_SELF_SERVICE_ORGS;

function getSetCookieHeaders(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}

function signAccessToken(params: {
  userId: string;
  email: string;
  name: string;
  cred?: string;
}): string {
  const payload: Record<string, unknown> = {
    sub: params.userId,
    email: params.email,
    name: params.name,
    roles: [],
    type: 'access',
  };
  if (params.cred !== undefined) {
    payload.cred = params.cred;
  }
  return jwt.sign(payload, TEST_JWT_SECRET, {
    issuer: 'openpath-api',
    expiresIn: '1h',
  });
}

function uniqueUserId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

describe('ClassroomPath onboarding session credential', { concurrency: 1 }, () => {
  beforeEach(async () => {
    process.env.CP_ALLOW_SELF_SERVICE_ORGS = 'true';
    await resetDb();
  });

  afterEach(() => {
    if (originalAllowSelfServiceOrgs === undefined) {
      delete process.env.CP_ALLOW_SELF_SERVICE_ORGS;
    } else {
      process.env.CP_ALLOW_SELF_SERVICE_ORGS = originalAllowSelfServiceOrgs;
    }
  });

  test('creates an organization and stores session cookies when the token credential matches', async () => {
    const userId = uniqueUserId('onboarding-session-normal');
    const email = uniqueEmail('onboarding-session-normal');
    await ensureOpenPathUser({ userId, email, name: 'Normal Onboarding User' });
    const cred = computeSessionCredential({ id: userId, passwordHash: 'hashed', googleId: null });
    const token = signAccessToken({ userId, email, name: 'Normal Onboarding User', cred });

    const response = await trpcMutate(
      integration.baseUrl,
      'onboarding.createOrganization',
      { name: 'Normal Session Org' },
      bearerAuth(token)
    );

    assert.equal(response.status, 200);
    const parsed = (await parseTRPC(response)) as { data?: { organizationId?: string } };
    assert.ok(parsed.data?.organizationId);
    assert.ok(getSetCookieHeaders(response).length > 0);
  });

  test('rejects organization creation without cookies when the account changed after the token was issued', async () => {
    const userId = uniqueUserId('onboarding-session-changed');
    const email = uniqueEmail('onboarding-session-changed');
    await ensureOpenPathUser({ userId, email, name: 'Changed Onboarding User' });
    const oldCred = computeSessionCredential({
      id: userId,
      passwordHash: 'hashed',
      googleId: null,
    });
    const token = signAccessToken({
      userId,
      email,
      name: 'Changed Onboarding User',
      cred: oldCred,
    });
    await openpathDb
      .update(openpathSchema.users)
      .set({ passwordHash: 'changed-hash' })
      .where(eq(openpathSchema.users.id, userId));

    const response = await trpcMutate(
      integration.baseUrl,
      'onboarding.createOrganization',
      { name: 'Changed Session Org' },
      bearerAuth(token)
    );

    assert.equal(response.status, 401);
    assert.equal(getSetCookieHeaders(response).length, 0);
    const parsed = (await parseTRPC(response)) as { code?: string };
    assert.equal(parsed.code, 'UNAUTHORIZED');
  });

  test('rejects organization creation without cookies when the token has no credential', async () => {
    const userId = uniqueUserId('onboarding-session-missing');
    const email = uniqueEmail('onboarding-session-missing');
    await ensureOpenPathUser({ userId, email, name: 'Missing Credential User' });
    const token = signAccessToken({
      userId,
      email,
      name: 'Missing Credential User',
    });

    const response = await trpcMutate(
      integration.baseUrl,
      'onboarding.createOrganization',
      { name: 'Missing Credential Org' },
      bearerAuth(token)
    );

    assert.equal(response.status, 401);
    assert.equal(getSetCookieHeaders(response).length, 0);
    const parsed = (await parseTRPC(response)) as { code?: string };
    assert.equal(parsed.code, 'UNAUTHORIZED');
  });
});
