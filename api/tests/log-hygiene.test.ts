import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { TRPCError } from '@trpc/server';

import { logger } from '../src/lib/logger.js';
import { logTrpcError } from '../src/trpc/trpc.js';
import { deliverEmailVerification } from '../src/trpc/routers/auth-email-delivery.js';
import { captureLogLines, linesOf } from './helpers/log-capture.js';

type Meta = Record<string, unknown>;

function captureLogs(): Array<{ level: string; message: string; meta: Meta }> {
  const calls: Array<{ level: string; message: string; meta: Meta }> = [];
  for (const level of ['warn', 'error'] as const) {
    mock.method(logger, level, (message: string, meta: Meta) => {
      calls.push({ level, message, meta });
    });
  }
  return calls;
}

describe('log hygiene', () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  afterEach(() => {
    mock.restoreAll();
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it('logs an expected tRPC error as a warning without stack', () => {
    const calls = captureLogs();

    // A session that ran out is routine: the request line is enough.
    logTrpcError({
      path: 'cp.thing',
      error: new TRPCError({ code: 'UNAUTHORIZED', message: 'Not authenticated' }),
    });
    logTrpcError({
      path: 'cp.thing',
      error: new TRPCError({ code: 'FORBIDDEN', message: 'Admin access required' }),
    });

    assert.deepEqual(calls, [
      {
        level: 'warn',
        message: 'tRPC request failed',
        meta: {
          requestId: undefined,
          path: 'cp.thing',
          code: 'FORBIDDEN',
          error: 'Admin access required',
        },
      },
    ]);
  });

  it('logs an unexpected error as an error with the stack of its cause', () => {
    const calls = captureLogs();
    const cause = new Error('connection lost');
    cause.stack = 'Error: connection lost\n    at originalFailure';

    logTrpcError({
      path: 'cp.thing',
      error: new TRPCError({ code: 'INTERNAL_SERVER_ERROR', cause }),
    });
    logTrpcError({ path: 'cp.thing', error: new Error('boom') });

    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.level, 'error');
    assert.equal(calls[0]?.meta.code, 'INTERNAL_SERVER_ERROR');
    assert.equal(calls[0]?.meta.stack, cause.stack);
    assert.equal(calls[1]?.level, 'error');
    assert.match(String(calls[1]?.meta.stack), /Error: boom/);
  });

  it('redacts machine tokens and email addresses from error text and stack', async () => {
    const output = await captureLogLines(() => {
      logTrpcError({
        error: new Error(
          'GET http://api:3000/w/machine-token-value/whitelist.txt params: teacher@example.com,x'
        ),
      });
    });

    const [line] = linesOf(output, 'tRPC request failed');
    assert.match(String(line?.error), /\/w\/\[REDACTED\]\//);
    assert.match(String(line?.stack), /\/w\/\[REDACTED\]\//);
    assert.doesNotMatch(output, /machine-token-value|teacher@example\.com/);
  });

  it('omits the verification link for normal addresses and hides PII when the expiry date is invalid', async () => {
    process.env.PUBLIC_URL = 'https://classroompath.test';
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';
    delete process.env.CP_FAKE_EMAIL_DELIVERY;
    let result: Awaited<ReturnType<typeof deliverEmailVerification>> | undefined;

    const output = await captureLogLines(async () => {
      result = await deliverEmailVerification({
        email: 'ana.secreta@example.com',
        name: 'Ana Secreta',
        verificationToken: 'token-secreto',
        verificationExpiresAt: 'not-a-date',
      });
    });

    assert.equal(result?.emailSent, false);
    assert.equal(Object.hasOwn(result ?? {}, 'verificationUrl'), false);
    assert.doesNotMatch(output, /Ana Secreta|ana\.secreta@example\.com|token-secreto|https?:\/\//);
  });

  it('keeps the token and link out of logs even for reserved test recipients', async () => {
    process.env.PUBLIC_URL = 'https://classroompath.test';
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';
    delete process.env.CP_FAKE_EMAIL_DELIVERY;
    let result: Awaited<ReturnType<typeof deliverEmailVerification>> | undefined;

    const output = await captureLogLines(async () => {
      result = await deliverEmailVerification({
        email: 'ana.secreta@test.local',
        name: 'Ana Secreta',
        verificationToken: 'token-secreto',
        verificationExpiresAt: 'not-a-date',
      });
    });

    assert.equal(result?.emailSent, false);
    assert.equal(
      result?.verificationUrl,
      'https://classroompath.test/login?email=ana.secreta%40test.local&token=token-secreto'
    );
    assert.doesNotMatch(output, /Ana Secreta|ana\.secreta@test\.local|token-secreto|https?:\/\//);
  });

  it('keeps the address out of the log when a verification email fails', async () => {
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';
    delete process.env.CP_FAKE_EMAIL_DELIVERY;
    globalThis.fetch = (async () => {
      throw new Error('cannot reach provider for teacher@example.com');
    }) as typeof fetch;
    let result: Awaited<ReturnType<typeof deliverEmailVerification>> | undefined;

    const output = await captureLogLines(async () => {
      result = await deliverEmailVerification({
        email: 'teacher@example.com',
        name: 'Jane Example',
        verificationToken: 'abc',
        verificationExpiresAt: '2030-01-01T00:00:00.000Z',
      });
    });

    assert.equal(result?.email, 'teacher@example.com');
    assert.equal(result?.emailSent, false);
    assert.equal(Object.hasOwn(result ?? {}, 'verificationUrl'), false);
    assert.match(output, /\[REDACTED\]/);
    assert.doesNotMatch(output, /teacher@example\.com/);
  });
});
