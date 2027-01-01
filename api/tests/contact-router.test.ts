import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { readReason } from '../src/openpath/request-log.js';
import type { Context } from '../src/trpc/context.js';
import { appRouter } from '../src/trpc/router.js';

const originalFetch = globalThis.fetch;
const originalResendApiKey = process.env.RESEND_API_KEY;
const originalResendFromEmail = process.env.RESEND_FROM_EMAIL;
const originalMockEmailDelivery = process.env.CP_FAKE_EMAIL_DELIVERY;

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
});

function createContext(clientIp: string): Context {
  return {
    user: null,
    token: null,
    req: {
      headers: { 'x-forwarded-for': clientIp },
      socket: { remoteAddress: clientIp },
    } as never,
    res: {} as never,
    authFailure: null,
  };
}

function configureResend(): void {
  process.env.RESEND_API_KEY = 're_test_123';
  process.env.RESEND_FROM_EMAIL = 'noreply@classroompath.test';
  delete process.env.CP_FAKE_EMAIL_DELIVERY;
}

describe('contact.submit router procedure', () => {
  it('submits trimmed contact requests through the public mutation', async () => {
    configureResend();
    let seenBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input, init) => {
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: 'email_contact' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const result = await appRouter.createCaller(createContext('203.0.113.40')).contact.submit({
      name: '  Ana Pérez  ',
      center: '  IES <Central>  ',
      email: '  ana@example.com  ',
      classrooms: 8,
      technicalOwner: '  Equipo TIC  ',
      deploymentPartnerNeed: 'yes',
      intent: 'demo',
    });

    assert.deepStrictEqual(result, { success: true });
    assert.deepStrictEqual(seenBody?.to, ['hola@classroompath.eu']);
    assert.equal(seenBody?.reply_to, 'ana@example.com');
    assert.equal(seenBody?.subject, 'Solicitud ClassroomPath: IES <Central>');
    assert.match(String(seenBody?.text), /Nombre: Ana Pérez/);
    assert.match(String(seenBody?.text), /Responsable técnico: Equipo TIC/);
    assert.match(String(seenBody?.html), /IES &lt;Central&gt;/);
  });

  it('accepts requests from older public pages without deploymentPartnerNeed', async () => {
    configureResend();
    let seenBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input, init) => {
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: 'email_contact_legacy' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const result = await appRouter.createCaller(createContext('203.0.113.43')).contact.submit({
      name: 'Ana Pérez',
      center: 'IES Central',
      email: 'ana@example.com',
      intent: 'quote',
    });

    assert.deepStrictEqual(result, { success: true });
    assert.doesNotMatch(String(seenBody?.text), /socio de implantación/i);
    assert.match(String(seenBody?.text), /Qué necesitas: Presupuesto/);
  });

  it('fails the mutation with email_unavailable when the provider rejects the request', async () => {
    configureResend();
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ name: 'provider_error' }), { status: 500 })) as typeof fetch;

    await assert.rejects(
      appRouter.createCaller(createContext('203.0.113.41')).contact.submit({
        name: 'Ana Pérez',
        center: 'IES Central',
        email: 'ana@example.com',
        deploymentPartnerNeed: 'no',
        intent: 'quote',
      }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'SERVICE_UNAVAILABLE');
        assert.equal(readReason(error), 'email_unavailable');
        return true;
      }
    );
  });

  it('rejects invalid input before sending email', async () => {
    configureResend();
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ id: 'unexpected' }), { status: 200 });
    }) as typeof fetch;

    await assert.rejects(
      appRouter.createCaller(createContext('203.0.113.42')).contact.submit({
        name: '   ',
        center: 'IES Central',
        email: 'not-an-email',
        classrooms: 10_001,
        deploymentPartnerNeed: 'maybe' as never,
        intent: 'quote',
      })
    );
    assert.equal(fetchCalled, false);
  });
});
