import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import { resolveRequestLocale } from '../src/lib/request-locale.js';

const originalFetch = globalThis.fetch;
const originalPublicUrl = process.env.PUBLIC_URL;
const originalResendApiKey = process.env.RESEND_API_KEY;
const originalResendFromEmail = process.env.RESEND_FROM_EMAIL;
const originalFakeEmailDelivery = process.env.CP_FAKE_EMAIL_DELIVERY;

afterEach(() => {
  globalThis.fetch = originalFetch;

  for (const [name, value] of [
    ['PUBLIC_URL', originalPublicUrl],
    ['RESEND_API_KEY', originalResendApiKey],
    ['RESEND_FROM_EMAIL', originalResendFromEmail],
    ['CP_FAKE_EMAIL_DELIVERY', originalFakeEmailDelivery],
  ] as const) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
});

describe('request-locale', () => {
  test('resolves Spanish and English from request headers', () => {
    assert.equal(resolveRequestLocale({ headers: { 'accept-language': 'es-ES, en;q=0.8' } }), 'es');
    assert.equal(resolveRequestLocale({ headers: { 'Accept-Language': 'en-US' } }), 'en');
    assert.equal(
      resolveRequestLocale({ headers: { 'accept-language': ['fr-FR', 'es-ES'] } }),
      'es'
    );
    assert.equal(resolveRequestLocale({ headers: { 'accept-language': 'fr-FR, es;q=0.9' } }), 'es');
  });

  test('tolerates requests without headers and defaults to English', () => {
    assert.equal(resolveRequestLocale(undefined), 'en');
    assert.equal(resolveRequestLocale(null), 'en');
    assert.equal(resolveRequestLocale({}), 'en');
    assert.equal(resolveRequestLocale({ headers: {} }), 'en');
    assert.equal(resolveRequestLocale({ headers: { 'accept-language': '' } }), 'en');
  });

  test('forwards the locale from registration verification flow to delivery', async () => {
    const { deliverRegistrationEmailVerification } =
      await import('../src/trpc/routers/auth-verification-flow.js');
    const deliveries: Array<Record<string, unknown>> = [];

    await deliverRegistrationEmailVerification(
      {
        locale: resolveRequestLocale({ headers: { 'accept-language': 'es-ES' } }),
        registration: {
          verificationRequired: true,
          user: {
            id: 'user-locale',
            email: 'user@example.com',
            name: 'Usuario Ejemplo',
          },
        },
      },
      {
        async issueVerificationToken() {
          return {
            verificationToken: 'locale-token',
            verificationExpiresAt: '2027-01-04T11:30:00.000Z',
          };
        },
        async deliverVerification(params) {
          deliveries.push(params as unknown as Record<string, unknown>);
          return {
            email: params.email,
            verificationRequired: true,
            emailSent: false,
            verificationUrl: 'https://classroompath.test/login?token=locale-token',
            verificationExpiresAt: params.verificationExpiresAt,
          };
        },
      }
    );

    assert.equal(deliveries[0]?.locale, 'es');
  });

  test('delivers a Spanish verification email with reply_to when the request is Spanish', async () => {
    process.env.PUBLIC_URL = 'https://classroompath.test';
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';
    delete process.env.CP_FAKE_EMAIL_DELIVERY;

    let seenBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input, init) => {
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: 'email_locale' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { deliverEmailVerification } = await import('../src/trpc/routers/auth-email-delivery.js');
    const locale = resolveRequestLocale({ headers: { 'accept-language': 'es-ES' } });

    const result = await deliverEmailVerification({
      email: 'ana.ruiz@example.org',
      locale,
      name: 'Ana Ruiz',
      verificationToken: '4f9c1e7ab2d0',
      verificationExpiresAt: '2027-01-02T11:30:00.000Z',
    });

    assert.equal(result.emailSent, true);
    assert.equal(seenBody?.subject, 'Verifica tu correo de ClassroomPath');
    assert.equal(seenBody?.from, 'ClassroomPath <noreply@classroompath.test>');
    assert.equal(seenBody?.reply_to, 'hola@classroompath.eu');
    assert.match(String(seenBody?.html), /<html lang="es">/);
    assert.match(
      String(seenBody?.text),
      /Verificar correo:\nhttps:\/\/classroompath\.test\/login\?/
    );
  });

  test('uses English when the request has no Accept-Language header', async () => {
    process.env.PUBLIC_URL = 'https://classroompath.test';
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';
    delete process.env.CP_FAKE_EMAIL_DELIVERY;

    let seenBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input, init) => {
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: 'email_en' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { deliverEmailVerification } = await import('../src/trpc/routers/auth-email-delivery.js');

    await deliverEmailVerification({
      email: 'ana.ruiz@example.org',
      locale: resolveRequestLocale({ headers: {} }),
      name: 'Ana Ruiz',
      verificationToken: '4f9c1e7ab2d0',
      verificationExpiresAt: '2027-01-02T11:30:00.000Z',
    });

    assert.equal(seenBody?.subject, 'Verify your ClassroomPath email');
    assert.equal(seenBody?.reply_to, 'hola@classroompath.eu');
    assert.match(String(seenBody?.html), /<html lang="en">/);
    assert.match(String(seenBody?.text), /Verify email:\nhttps:\/\/classroompath\.test\/login\?/);
  });
});
