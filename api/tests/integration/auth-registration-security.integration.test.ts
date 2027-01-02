import '../helpers/test-env.js';

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { OAuth2Client, type LoginTicket } from 'google-auth-library';
import { eq } from 'drizzle-orm';
import { getMockEmailDeliveries } from '@classroompath/testkit';

import { assertStatus, parseTRPC, trpcMutate, trpcQuery, uniqueEmail } from '../test-utils.js';
import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import { authRouter } from '../../src/trpc/routers/auth.js';
import { CURRENT_TERMS_VERSION } from '../../src/lib/terms-version.js';
import { resetMockOpenPathUpstreamState, useIntegrationServer } from './harness.js';

const integration = useIntegrationServer({ resetBeforeStart: true });

const SECRET_RESPONSE_PATTERN =
  /verificationUrl|verificationToken|resetUrl|resetToken|\/login\?[^"'\s]*token=|\/reset-password\?[^"'\s]*token=|verify-[a-z0-9]/i;

const PUBLIC_AUTH_PROCEDURES = [
  'auth.register',
  'auth.login',
  'auth.googleLogin',
  'auth.googleSignup',
  'auth.refresh',
  'auth.logout',
  'auth.generateEmailVerificationToken',
  'auth.verifyEmail',
  'auth.resetPassword',
  'auth.getInvitation',
  'auth.acceptInvitation',
] as const;

const PROTECTED_AUTH_PROCEDURES = [
  'auth.me',
  'auth.changePassword',
  'auth.acceptPendingInvitation',
  'auth.generateResetToken',
] as const;

function assertNoSecretInResponse(context: string, body: string): void {
  assert.doesNotMatch(body, SECRET_RESPONSE_PATTERN, context);
}

describe('auth registration and public auth responses', () => {
  test('registering another person by normal email exposes no link or code and cannot sign in', async () => {
    resetMockOpenPathUpstreamState();
    const stamp = Date.now();
    const email = `victim-${stamp}@example.com`;
    const password = 'StrongPassword123!';

    const registerResponse = await trpcMutate(integration.baseUrl, 'auth.register', {
      email,
      name: 'Victim Person',
      password,
      termsAccepted: true,
      termsVersion: CURRENT_TERMS_VERSION,
    });
    assertStatus(registerResponse, 200);
    const registerBody = await registerResponse.text();
    assertNoSecretInResponse('auth.register', registerBody);
    const parsed = JSON.parse(registerBody) as {
      result?: { data?: Record<string, unknown> };
    };
    assert.equal('verificationUrl' in (parsed.result?.data ?? {}), false);
    assert.equal('verificationToken' in (parsed.result?.data ?? {}), false);
    assert.equal(parsed.result?.data?.email, email);
    assert.equal(parsed.result?.data?.emailSent, true);

    const deliveriesToVictim = getMockEmailDeliveries().filter((delivery) =>
      delivery.to.includes(email)
    );
    assert.ok(deliveriesToVictim.length > 0);
    assert.match(deliveriesToVictim[0]?.text ?? '', /\/login\?email=.*&token=/);

    const [registeredUser] = await openpathDb
      .select({
        id: openpathSchema.users.id,
        emailVerified: openpathSchema.users.emailVerified,
      })
      .from(openpathSchema.users)
      .where(eq(openpathSchema.users.email, email))
      .limit(1);
    assert.ok(registeredUser);
    assert.equal(registeredUser.emailVerified, false);

    const loginResponse = await trpcMutate(integration.baseUrl, 'auth.login', {
      email,
      password,
    });
    assert.ok([401, 403].includes(loginResponse.status));
    const loginBody = await loginResponse.text();
    assertNoSecretInResponse('auth.login', loginBody);
    assert.equal(loginResponse.headers.get('set-cookie'), null);

    const resendResponse = await trpcMutate(
      integration.baseUrl,
      'auth.generateEmailVerificationToken',
      { email }
    );
    assertStatus(resendResponse, 200);
    const resendBody = await resendResponse.text();
    assertNoSecretInResponse('auth.generateEmailVerificationToken', resendBody);
    const resendParsed = JSON.parse(resendBody) as {
      result?: { data?: Record<string, unknown> };
    };
    assert.equal('verificationUrl' in (resendParsed.result?.data ?? {}), false);
    assert.equal('verificationToken' in (resendParsed.result?.data ?? {}), false);
  });

  test('every public auth procedure with a normal email returns neither a link nor a code', async () => {
    resetMockOpenPathUpstreamState();
    const actualAuthProcedures = Object.keys(authRouter._def.procedures)
      .map((name) => `auth.${name}`)
      .sort();
    assert.deepEqual(
      actualAuthProcedures,
      [...PUBLIC_AUTH_PROCEDURES, ...PROTECTED_AUTH_PROCEDURES].sort()
    );

    const stamp = Date.now();
    const email = `scan-${stamp}@example.com`;
    const password = 'StrongPassword123!';
    const calls: Array<{
      name: string;
      run: () => Promise<Response>;
    }> = [];

    calls.push({
      name: 'auth.register',
      run: () =>
        trpcMutate(integration.baseUrl, 'auth.register', {
          email,
          name: 'Scan User',
          password,
          termsAccepted: true,
          termsVersion: CURRENT_TERMS_VERSION,
        }),
    });
    calls.push({
      name: 'auth.login',
      run: () => trpcMutate(integration.baseUrl, 'auth.login', { email, password }),
    });
    calls.push({
      name: 'auth.googleLogin',
      run: () =>
        trpcMutate(integration.baseUrl, 'auth.googleLogin', {
          idToken: 'google-id-token',
        }),
    });
    calls.push({
      name: 'auth.googleSignup',
      run: async () => {
        const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
        const originalVerifyIdToken = Reflect.get(OAuth2Client.prototype, 'verifyIdToken');
        process.env.GOOGLE_CLIENT_ID = 'test-google-client-id';
        OAuth2Client.prototype.verifyIdToken = ((): Promise<LoginTicket> =>
          Promise.resolve({
            getPayload: () => ({
              email: `scan-google-${stamp}@example.com`,
              sub: `google-scan-${stamp}`,
              name: 'Scan Google User',
              email_verified: true,
            }),
          } as unknown as LoginTicket)) as typeof OAuth2Client.prototype.verifyIdToken;

        try {
          return await trpcMutate(integration.baseUrl, 'auth.googleSignup', {
            idToken: 'scan-google-id-token',
            termsAccepted: true,
            termsVersion: CURRENT_TERMS_VERSION,
          });
        } finally {
          if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
          } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
          }
          OAuth2Client.prototype.verifyIdToken = originalVerifyIdToken;
        }
      },
    });
    calls.push({
      name: 'auth.refresh',
      run: () =>
        trpcMutate(integration.baseUrl, 'auth.refresh', {
          refreshToken: 'invalid-refresh-token',
        }),
    });
    calls.push({
      name: 'auth.logout',
      run: () => trpcMutate(integration.baseUrl, 'auth.logout', {}),
    });
    calls.push({
      name: 'auth.generateEmailVerificationToken',
      run: () => trpcMutate(integration.baseUrl, 'auth.generateEmailVerificationToken', { email }),
    });
    calls.push({
      name: 'auth.verifyEmail',
      run: () =>
        trpcMutate(integration.baseUrl, 'auth.verifyEmail', {
          email,
          token: 'invalid-verification-token',
        }),
    });
    calls.push({
      name: 'auth.resetPassword',
      run: () =>
        trpcMutate(integration.baseUrl, 'auth.resetPassword', {
          email,
          token: 'mock-reset-ok',
          newPassword: 'NewPassword123!',
        }),
    });
    calls.push({
      name: 'auth.getInvitation',
      run: () =>
        trpcQuery(integration.baseUrl, 'auth.getInvitation', {
          token: `missing-invitation-${stamp}`,
        }),
    });
    calls.push({
      name: 'auth.acceptInvitation',
      run: () =>
        trpcMutate(integration.baseUrl, 'auth.acceptInvitation', {
          token: `missing-invitation-${stamp}`,
          password: 'StrongPassword123!',
          termsAccepted: true,
          termsVersion: CURRENT_TERMS_VERSION,
          clientMode: 'web',
        }),
    });

    assert.deepEqual(calls.map((entry) => entry.name).sort(), [...PUBLIC_AUTH_PROCEDURES].sort());

    for (const entry of calls) {
      const response = await entry.run();
      const body = await response.text();
      assert.ok(response.status >= 200 && response.status < 600, entry.name);
      assertNoSecretInResponse(entry.name, body);
      if (entry.name === 'auth.register') {
        assert.equal(response.status, 200, body);
      }
    }
  });
});
