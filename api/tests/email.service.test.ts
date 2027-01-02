import assert from 'node:assert';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, it, mock } from 'node:test';

import { logger } from '../src/lib/logger.js';
import {
  EmailDeliveryProviderError,
  isReservedTestRecipient,
  sendTransactionalEmail,
} from '../src/services/email.service.js';

const originalFetch = globalThis.fetch;
const originalResendApiKey = process.env.RESEND_API_KEY;
const originalResendFromEmail = process.env.RESEND_FROM_EMAIL;
const originalMockEmailDelivery = process.env.CP_FAKE_EMAIL_DELIVERY;
const originalEmailSinkFile = process.env.CP_TEST_EMAIL_SINK_FILE;

afterEach(() => {
  globalThis.fetch = originalFetch;

  if (originalResendApiKey === undefined) {
    delete process.env.RESEND_API_KEY;
  } else {
    process.env.RESEND_API_KEY = originalResendApiKey;
  }

  if (originalResendFromEmail === undefined) {
    delete process.env.RESEND_FROM_EMAIL;
  } else {
    process.env.RESEND_FROM_EMAIL = originalResendFromEmail;
  }

  if (originalMockEmailDelivery === undefined) {
    delete process.env.CP_FAKE_EMAIL_DELIVERY;
  } else {
    process.env.CP_FAKE_EMAIL_DELIVERY = originalMockEmailDelivery;
  }

  if (originalEmailSinkFile === undefined) {
    delete process.env.CP_TEST_EMAIL_SINK_FILE;
  } else {
    process.env.CP_TEST_EMAIL_SINK_FILE = originalEmailSinkFile;
  }
});

describe('email.service', () => {
  it('recognizes only exact reserved test domains', () => {
    for (const address of [
      'a@test.local',
      'a@classroompath.test',
      '  A@TEST.LOCAL  ',
      'User@ClassRoomPath.Test',
    ]) {
      assert.equal(isReservedTestRecipient(address), true, address);
    }

    for (const address of [
      'a@test.local.example.com',
      'a@evil-test.local',
      '"x@test.local"@example.com',
      'a@sub.test.local',
      'a@test.local@example.com',
      'a@test.local@test.local',
      'user@test.local@classroompath.test',
      'a@b@c@test.local',
      'a@test.local.evil',
      'a@classroompath.test.example.com',
      'a@evil-classroompath.test',
      'a @test.local',
      '@test.local',
      'test.local',
      'a@example.com',
    ]) {
      assert.equal(isReservedTestRecipient(address), false, address);
    }
  });

  it('returns disabled delivery when Resend credentials are missing', async () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('fetch should not be called');
    }) as typeof fetch;

    const result = await sendTransactionalEmail({
      to: 'teacher@example.com',
      subject: 'Invite',
      html: '<p>Hello</p>',
      text: 'Hello',
    });

    assert.deepStrictEqual(result, { sent: false, provider: 'disabled' });
    assert.strictEqual(fetchCalled, false);
  });

  it('returns a successful mock delivery when test delivery is enabled', async () => {
    process.env.CP_FAKE_EMAIL_DELIVERY = '1';
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('fetch should not be called');
    }) as typeof fetch;

    const result = await sendTransactionalEmail({
      to: 'teacher@example.com',
      subject: 'Invite',
      html: '<p>Hello</p>',
      text: 'Hello',
    });

    assert.deepStrictEqual(result, { sent: true, provider: 'mock', id: 'mock-email' });
    assert.strictEqual(fetchCalled, false);
  });

  it('writes mock deliveries to the local sink when configured', async () => {
    process.env.CP_FAKE_EMAIL_DELIVERY = '1';
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;

    const tempDir = await mkdtemp(join(tmpdir(), 'cp-email-sink-'));
    const sinkFile = join(tempDir, 'emails.jsonl');
    process.env.CP_TEST_EMAIL_SINK_FILE = sinkFile;

    try {
      const result = await sendTransactionalEmail({
        to: 'teacher@example.com',
        subject: 'Invite',
        html: '<p>Hello <a href="https://classroompath.test/login?token=abc">verify</a></p>',
        text: 'Hello',
      });

      assert.deepStrictEqual(result, { sent: true, provider: 'mock', id: 'mock-email' });

      const sinkBody = await readFile(sinkFile, 'utf8');
      const entries = sinkBody
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);

      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0].to, 'teacher@example.com');
      assert.strictEqual(entries[0].subject, 'Invite');
      assert.strictEqual(typeof entries[0].createdAt, 'string');
      assert.match(String(entries[0].html), /token=abc/);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('routes reserved test recipients to the local sink even when Resend is configured', async () => {
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';
    delete process.env.CP_FAKE_EMAIL_DELIVERY;

    const tempDir = await mkdtemp(join(tmpdir(), 'cp-email-sink-'));
    const sinkFile = join(tempDir, 'emails.jsonl');
    process.env.CP_TEST_EMAIL_SINK_FILE = sinkFile;

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('fetch should not be called for reserved test recipients');
    }) as typeof fetch;

    try {
      const result = await sendTransactionalEmail({
        to: 'release-gate-123@test.local',
        subject: 'Verification',
        html: '<p><a href="http://staging-host.example.invalid:3000/login?token=abc">verify</a></p>',
        text: 'Verify',
      });

      assert.deepStrictEqual(result, { sent: true, provider: 'mock', id: 'mock-email' });
      assert.strictEqual(fetchCalled, false);

      const sinkBody = await readFile(sinkFile, 'utf8');
      const entries = sinkBody
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);

      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0].to, 'release-gate-123@test.local');
      assert.strictEqual(entries[0].subject, 'Verification');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps delivery disabled for reserved test recipients when Resend credentials are missing', async () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
    delete process.env.CP_FAKE_EMAIL_DELIVERY;

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('fetch should not be called without Resend credentials');
    }) as typeof fetch;

    const result = await sendTransactionalEmail({
      to: 'release-gate-123@test.local',
      subject: 'Verification',
      html: '<p>Verify</p>',
      text: 'Verify',
    });

    assert.deepStrictEqual(result, { sent: false, provider: 'disabled' });
    assert.strictEqual(fetchCalled, false);
  });

  it('posts email payloads to Resend when configured', async () => {
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';

    let seenUrl = '';
    let seenInit: RequestInit | undefined;
    globalThis.fetch = (async (input, init) => {
      seenUrl = String(input);
      seenInit = init;

      return new Response(JSON.stringify({ id: 'email_123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const result = await sendTransactionalEmail({
      to: 'teacher@example.com',
      subject: 'Invite',
      html: '<p>Hello</p>',
      text: 'Hello',
    });

    assert.strictEqual(seenUrl, 'https://api.resend.com/emails');
    assert.deepStrictEqual(result, {
      sent: true,
      provider: 'resend',
      id: 'email_123',
    });

    const headers = seenInit?.headers as Record<string, string>;
    assert.strictEqual(headers.Authorization, 'Bearer re_test_123');
    assert.strictEqual(headers['Content-Type'], 'application/json');

    assert.deepStrictEqual(JSON.parse(String(seenInit?.body)), {
      from: 'ClassroomPath <noreply@classroompath.test>',
      to: ['teacher@example.com'],
      subject: 'Invite',
      html: '<p>Hello</p>',
      text: 'Hello',
    });
  });

  it('keeps a configured sender display name as-is', async () => {
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.RESEND_FROM_EMAIL = 'ClassroomPath Soporte <soporte@classroompath.test>';

    let seenBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input, init) => {
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: 'email_123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await sendTransactionalEmail({
      to: 'teacher@example.com',
      subject: 'Invite',
      html: '<p>Hello</p>',
      text: 'Hello',
    });

    assert.equal(seenBody?.from, 'ClassroomPath Soporte <soporte@classroompath.test>');
  });

  it('sends user emails from ClassroomPath when the configured address is bare', async () => {
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';

    let seenBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input, init) => {
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: 'email_123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await sendTransactionalEmail({
      to: 'teacher@example.com',
      subject: 'Verify',
      html: '<p>Hello</p>',
      text: 'Hello',
      replyTo: 'hola@classroompath.eu',
    });

    assert.equal(seenBody?.from, 'ClassroomPath <noreply@classroompath.test>');
    assert.equal(seenBody?.reply_to, 'hola@classroompath.eu');
  });

  it('includes reply_to only when replyTo is provided', async () => {
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';

    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ id: 'email_reply' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await sendTransactionalEmail({
      to: 'hola@classroompath.eu',
      subject: 'Contact',
      html: '<p>Hello</p>',
      text: 'Hello',
    });
    await sendTransactionalEmail({
      to: 'hola@classroompath.eu',
      replyTo: 'visitor@example.com',
      subject: 'Contact',
      html: '<p>Hello</p>',
      text: 'Hello',
    });

    assert.equal(bodies.length, 2);
    assert.equal(Object.hasOwn(bodies[0]!, 'reply_to'), false);
    assert.equal(bodies[1]!.reply_to, 'visitor@example.com');
  });

  async function captureLogs(run: () => Promise<unknown>): Promise<unknown[][]> {
    const calls: unknown[][] = [];
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      mock.method(logger, level, (...args: unknown[]) => calls.push([level, ...args]));
    }
    try {
      await run();
    } finally {
      mock.restoreAll();
    }
    return calls;
  }

  const params = {
    to: 'teacher@example.com',
    subject: 'Invitation to Jane Example school',
    html: '<p>Hello</p>',
  };

  function assertNoPersonalData(calls: unknown[][]): void {
    assert.strictEqual(calls.length, 1);
    assert.doesNotMatch(JSON.stringify(calls), /teacher@example\.com|Jane Example/);
  }

  it('keeps recipient and subject out of the log when delivery is mocked', async () => {
    process.env.CP_FAKE_EMAIL_DELIVERY = '1';

    assertNoPersonalData(await captureLogs(() => sendTransactionalEmail(params)));
  });

  it('keeps recipient and subject out of the log when delivery is disabled', async () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
    delete process.env.CP_FAKE_EMAIL_DELIVERY;

    assertNoPersonalData(await captureLogs(() => sendTransactionalEmail(params)));
  });

  for (const { title, body, providerError } of [
    {
      title: 'logs only status and error name when the provider rejects a delivery',
      body: JSON.stringify({
        message: `Invalid recipient teacher@example.com ${'x'.repeat(600)}`,
        name: 'validation_error',
      }),
      providerError: 'validation_error',
    },
    {
      title: 'ignores a provider error name that is not a plain identifier',
      body: JSON.stringify({ name: 'teacher@example.com' }),
      providerError: undefined,
    },
    {
      title: 'does not log a provider body that is not JSON',
      body: 'Rejected teacher@example.com',
      providerError: undefined,
    },
  ]) {
    it(title, async () => {
      process.env.RESEND_API_KEY = 're_test_123';
      process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';
      delete process.env.CP_FAKE_EMAIL_DELIVERY;
      globalThis.fetch = (async () => new Response(body, { status: 422 })) as typeof fetch;

      const calls = await captureLogs(() =>
        assert.rejects(sendTransactionalEmail(params), EmailDeliveryProviderError)
      );

      assertNoPersonalData(calls);
      assert.deepStrictEqual(calls[0], [
        'error',
        'Failed to send email with Resend',
        { status: 422, providerError },
      ]);
    });
  }
});
