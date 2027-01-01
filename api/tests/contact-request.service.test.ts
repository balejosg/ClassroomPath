import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { logger } from '../src/lib/logger.js';
import { readReason } from '../src/openpath/request-log.js';
import {
  CONTACT_REQUEST_MAX_PER_IP,
  CONTACT_REQUEST_MAX_TOTAL,
  CONTACT_REQUEST_WINDOW_MS,
  createContactRequestService,
  type ContactRequestInput,
} from '../src/services/contact-request.service.js';
import type { SendEmailParams, SendEmailResult } from '../src/services/email.service.js';

function baseInput(overrides: Partial<ContactRequestInput> = {}): ContactRequestInput {
  return {
    name: 'Ana Pérez',
    center: 'IES Central',
    email: 'ana@example.com',
    classrooms: 12,
    deploymentPartnerNeed: 'no',
    intent: 'quote',
    ...overrides,
  };
}

function captureSender(result: SendEmailResult = { sent: true, provider: 'mock', id: 'email-1' }) {
  const calls: SendEmailParams[] = [];
  return {
    calls,
    sendEmail: async (params: SendEmailParams) => {
      calls.push(params);
      return result;
    },
  };
}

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

describe('contact-request.service', () => {
  it('sends the Spanish contact message to the public address with replyTo and escaped HTML', async () => {
    const { calls, sendEmail } = captureSender();
    const service = createContactRequestService({ now: () => 0, sendEmail });

    await service.submit(
      baseInput({
        name: '<Ana & "Co">',
        center: 'IES\r\nCentral',
        classrooms: undefined,
        intent: 'remoteActivation',
        deploymentPartnerNeed: 'notSure',
      }),
      '203.0.113.10'
    );

    assert.equal(calls.length, 1);
    const mail = calls[0]!;
    assert.equal(mail.to, 'hola@classroompath.eu');
    assert.equal(mail.replyTo, 'ana@example.com');
    assert.equal(mail.subject, 'Solicitud ClassroomPath: IES Central');
    assert.doesNotMatch(mail.subject, /[\r\n\u0000-\u001f\u007f]/);
    assert.equal(
      mail.text,
      [
        'Qué necesitas: Sesión remota',
        'Nombre: <Ana & "Co">',
        'Centro: IES\r\nCentral',
        'Email: ana@example.com',
        'N.º de aulas (aprox.): No indicado',
        'Responsable técnico: No indicado',
        '¿Necesita socio de implantación?: No lo sé',
      ].join('\n')
    );
    assert.match(mail.html, /&lt;Ana &amp; &quot;Co&quot;&gt;/);
    assert.doesNotMatch(mail.html, /<Ana & "Co">/);
    assert.match(mail.html, /N\.º de aulas \(aprox\.\)<\/td>/);
    assert.match(mail.html, />No indicado<\/td>/);
    assert.match(mail.html, /<a class="cp-link" href="mailto:ana@example\.com"/);
  });

  it('omits the implementation partner row when deploymentPartnerNeed is not sent', async () => {
    const { calls, sendEmail } = captureSender();
    const service = createContactRequestService({ now: () => 0, sendEmail });

    await service.submit(
      {
        name: 'Ana Pérez',
        center: 'IES Central',
        email: 'ana@example.com',
        intent: 'quote',
      },
      '203.0.113.17'
    );

    assert.equal(calls.length, 1);
    const mail = calls[0]!;
    assert.equal(
      mail.text,
      [
        'Qué necesitas: Presupuesto',
        'Nombre: Ana Pérez',
        'Centro: IES Central',
        'Email: ana@example.com',
        'N.º de aulas (aprox.): No indicado',
        'Responsable técnico: No indicado',
      ].join('\n')
    );
    assert.doesNotMatch(mail.html, /socio de implantación/i);
  });

  it('strips control characters and newlines from the subject', async () => {
    const { calls, sendEmail } = captureSender();
    const service = createContactRequestService({ now: () => 0, sendEmail });

    await service.submit(
      baseInput({ center: 'IES\u0000 Central\r\n\u0007Bcc: otro@example.com' }),
      '203.0.113.11'
    );

    assert.equal(calls.length, 1);
    const subject = calls[0]!.subject;
    assert.equal(subject, 'Solicitud ClassroomPath: IES Central Bcc: otro@example.com');
    assert.doesNotMatch(subject, /[\r\n\u0000-\u001f\u007f]/);
  });

  it('keeps subject and text intact while escaping values in the HTML layout', async () => {
    const { calls, sendEmail } = captureSender();
    const service = createContactRequestService({ now: () => 0, sendEmail });
    const input = baseInput({
      name: '<a href="https://malo.example">Ana</a>',
      center: '<b>IES</b> Central',
      email: 'ana@example.com',
    });

    await service.submit(input, '203.0.113.16');

    assert.equal(calls.length, 1);
    const mail = calls[0]!;
    assert.equal(mail.subject, 'Solicitud ClassroomPath: <b>IES</b> Central');
    assert.equal(
      mail.text,
      [
        'Qué necesitas: Presupuesto',
        'Nombre: <a href="https://malo.example">Ana</a>',
        'Centro: <b>IES</b> Central',
        'Email: ana@example.com',
        'N.º de aulas (aprox.): 12',
        'Responsable técnico: No indicado',
        '¿Necesita socio de implantación?: No',
      ].join('\n')
    );
    assert.match(mail.html, /&lt;a href=&quot;https:\/\/malo\.example&quot;&gt;Ana&lt;\/a&gt;/);
    assert.doesNotMatch(mail.html, /<a href="https:\/\/malo\.example">Ana<\/a>/);
    assert.match(mail.html, /&lt;b&gt;IES&lt;\/b&gt; Central/);
    assert.doesNotMatch(mail.html, /<b>IES<\/b>/);
    assert.match(mail.html, /<h1[^>]*>Solicitud de &lt;b&gt;IES&lt;\/b&gt; Central<\/h1>/);
    assert.match(
      mail.html,
      /Presupuesto · &lt;a href=&quot;https:\/\/malo\.example&quot;&gt;Ana&lt;\/a&gt;/
    );
    assert.match(mail.html, /Enviado desde el formulario de contacto de la web/);
    assert.doesNotMatch(mail.html, /¿Dudas\?/);
    assert.match(mail.html, /<a class="cp-link" href="mailto:ana@example\.com"/);
  });

  it('fails with email_unavailable when delivery reports sent: false', async () => {
    const service = createContactRequestService({
      now: () => 0,
      sendEmail: async () => ({ sent: false, provider: 'disabled' }),
    });

    await assert.rejects(service.submit(baseInput(), '203.0.113.12'), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'SERVICE_UNAVAILABLE');
      assert.equal(readReason(error), 'email_unavailable');
      return true;
    });
  });

  it('fails with email_unavailable when the provider throws', async () => {
    const service = createContactRequestService({
      now: () => 0,
      sendEmail: async () => {
        throw new Error('provider rejected message for ana@example.com');
      },
    });

    await assert.rejects(service.submit(baseInput(), '203.0.113.13'), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'SERVICE_UNAVAILABLE');
      assert.equal(readReason(error), 'email_unavailable');
      return true;
    });
  });

  it('keeps personal data out of logs for successful and failed submissions', async () => {
    const input = baseInput({
      name: 'Ana Secreta',
      center: 'IES Secreto',
      email: 'ana.secreta@example.com',
      technicalOwner: 'TIC Secreto',
    });
    const successful = createContactRequestService({
      now: () => 0,
      sendEmail: async () => ({ sent: true, provider: 'mock', id: 'email-1' }),
    });
    const failing = createContactRequestService({
      now: () => 0,
      sendEmail: async () => {
        throw new Error('failed for ana.secreta@example.com');
      },
    });

    const logs = await captureLogs(async () => {
      await successful.submit(input, '203.0.113.14');
      await assert.rejects(failing.submit(input, '203.0.113.15'));
    });

    assert.doesNotMatch(
      JSON.stringify(logs),
      /Ana Secreta|IES Secreto|ana\.secreta@example\.com|TIC Secreto/
    );
  });

  it(`rejects the ${String(CONTACT_REQUEST_MAX_PER_IP + 1)}th request from the same IP`, async () => {
    const { calls, sendEmail } = captureSender();
    const service = createContactRequestService({ now: () => 1_000_000, sendEmail });

    for (let index = 0; index < CONTACT_REQUEST_MAX_PER_IP; index += 1) {
      await service.submit(baseInput(), '203.0.113.20');
    }

    await assert.rejects(service.submit(baseInput(), '203.0.113.20'), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'TOO_MANY_REQUESTS');
      assert.equal(readReason(error), 'rate_limited');
      return true;
    });
    assert.equal(calls.length, CONTACT_REQUEST_MAX_PER_IP);
  });

  it('rejects the request over the total limit even from distinct IPs', async () => {
    const { calls, sendEmail } = captureSender();
    let currentTime = 2_000_000;
    const service = createContactRequestService({ now: () => currentTime, sendEmail });

    for (let index = 0; index < CONTACT_REQUEST_MAX_TOTAL; index += 1) {
      await service.submit(baseInput(), `198.51.100.${String(index + 1)}`);
    }

    await assert.rejects(service.submit(baseInput(), '203.0.113.250'), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'TOO_MANY_REQUESTS');
      assert.equal(readReason(error), 'rate_limited');
      return true;
    });
    assert.equal(calls.length, CONTACT_REQUEST_MAX_TOTAL);

    currentTime += CONTACT_REQUEST_WINDOW_MS;
    await service.submit(baseInput(), '203.0.113.250');
    assert.equal(calls.length, CONTACT_REQUEST_MAX_TOTAL + 1);
  });

  it('resets the per-IP window after one hour', async () => {
    const { calls, sendEmail } = captureSender();
    let currentTime = 3_000_000;
    const service = createContactRequestService({ now: () => currentTime, sendEmail });

    for (let index = 0; index < CONTACT_REQUEST_MAX_PER_IP; index += 1) {
      await service.submit(baseInput(), '203.0.113.30');
    }
    await assert.rejects(service.submit(baseInput(), '203.0.113.30'));

    currentTime += CONTACT_REQUEST_WINDOW_MS;
    await service.submit(baseInput(), '203.0.113.30');
    assert.equal(calls.length, CONTACT_REQUEST_MAX_PER_IP + 1);
  });
});
