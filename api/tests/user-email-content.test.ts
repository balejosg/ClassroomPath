import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

import { buildEmailVerificationEmail } from '../src/trpc/routers/auth-email-delivery.js';
import { buildPasswordResetEmail } from '../src/services/auth-recovery.service.js';
import { buildOrganizationInvitationEmail } from '../src/services/invitation-delivery-content.service.js';
import { extractLinksFromMessage } from '../../tests/e2e/fixtures/mailboxes/mailbox-message-utils.js';
import type { MailTmMessage } from '../../tests/e2e/fixtures/mailbox-provider.types.js';

const originalPublicUrl = process.env.PUBLIC_URL;

afterEach(() => {
  if (originalPublicUrl === undefined) {
    delete process.env.PUBLIC_URL;
  } else {
    process.env.PUBLIC_URL = originalPublicUrl;
  }
});

const EXPIRES_AT = '2027-01-04T11:30:00.000Z';
const INVITATION_URL = 'https://classroompath.test/accept-invitation?token=abc&next=/welcome';
const RESET_URL =
  'https://classroompath.test/reset-password?email=ana.ruiz%40example.org&token=def';

function buildInvitation(
  overrides: Partial<Parameters<typeof buildOrganizationInvitationEmail>[0]> = {}
) {
  return buildOrganizationInvitationEmail({
    expiresAtIso: EXPIRES_AT,
    invitationUrl: INVITATION_URL,
    organizationName: 'IES Ejemplo',
    recipientName: 'Ana Ruiz',
    role: 'teacher',
    ...overrides,
  });
}

function buildVerification(
  overrides: Partial<Parameters<typeof buildEmailVerificationEmail>[0]> = {}
) {
  return buildEmailVerificationEmail({
    name: 'Ana Ruiz',
    verificationExpiresAt: '2027-01-02T11:30:00.000Z',
    verificationUrl:
      'https://classroompath.test/login?email=ana.ruiz%40example.org&token=4f9c1e7ab2d0',
    ...overrides,
  });
}

function buildReset(overrides: Partial<Parameters<typeof buildPasswordResetEmail>[0]> = {}) {
  return buildPasswordResetEmail({
    expiresAtIso: '2027-01-01T12:30:00.000Z',
    name: 'Ana Ruiz',
    resetUrl: RESET_URL,
    ...overrides,
  });
}

describe('user email content', () => {
  test('renders teacher and admin invitation copy in both languages', () => {
    const esTeacher = buildInvitation({ locale: 'es', role: 'teacher' });
    assert.equal(esTeacher.subject, 'Invitación a IES Ejemplo en ClassroomPath');
    assert.match(esTeacher.text, /Hola, Ana Ruiz:/);
    assert.match(esTeacher.text, /IES Ejemplo usa ClassroomPath/);
    assert.match(esTeacher.text, /como docente\./);
    assert.match(esTeacher.text, /Activar acceso:\nhttps:\/\//);
    assert.match(
      esTeacher.html,
      /y te ha invitado como <strong class="cp-strong" style="color:#0f172a">docente<\/strong>\./
    );
    assert.match(esTeacher.html, /IES Ejemplo te ha invitado como docente\./);
    assert.match(esTeacher.html, /<h1[^>]*>Te han invitado a IES Ejemplo<\/h1>/);
    assert.match(
      esTeacher.html,
      /El enlace caduca el <strong[^>]*>lunes, 4 de enero de 2027, a las 12:30<\/strong> \(hora peninsular española\)\./
    );
    assert.match(
      esTeacher.text,
      /Si no lo esperabas, no hagas nada: no se creará ninguna cuenta\./
    );

    const esAdmin = buildInvitation({ locale: 'es', role: 'admin' });
    assert.equal(esAdmin.subject, 'Invitación a IES Ejemplo en ClassroomPath');
    assert.match(
      esAdmin.html,
      /y te ha invitado <strong class="cp-strong" style="color:#0f172a">con permisos de administración<\/strong>\./
    );
    assert.doesNotMatch(esAdmin.html, />docente<\/strong>/);
    assert.match(esAdmin.text, /con permisos de administración\./);
    assert.match(esAdmin.html, /IES Ejemplo te ha invitado con permisos de administración\./);

    const enTeacher = buildInvitation({ locale: 'en', role: 'teacher' });
    assert.equal(enTeacher.subject, 'Invitation to IES Ejemplo on ClassroomPath');
    assert.match(enTeacher.text, /Hello Ana Ruiz,/);
    assert.match(enTeacher.text, /IES Ejemplo uses ClassroomPath/);
    assert.match(enTeacher.text, /as a teacher\./);
    assert.match(enTeacher.text, /Activate access:\nhttps:\/\//);
    assert.match(
      enTeacher.html,
      /and has invited you as a <strong class="cp-strong" style="color:#0f172a">teacher<\/strong>\./
    );
    assert.match(enTeacher.html, /IES Ejemplo invited you as a teacher\./);
    assert.match(enTeacher.html, /<h1[^>]*>You have been invited to IES Ejemplo<\/h1>/);
    assert.match(
      enTeacher.html,
      /This link expires on <strong[^>]*>Monday, 4 January 2027, at 12:30<\/strong> \(mainland Spain time\)\./
    );

    const enAdmin = buildInvitation({ locale: 'en', role: 'admin' });
    assert.equal(enAdmin.subject, 'Invitation to IES Ejemplo on ClassroomPath');
    assert.match(
      enAdmin.html,
      /and has invited you as an <strong class="cp-strong" style="color:#0f172a">administrator<\/strong>\./
    );
    assert.doesNotMatch(enAdmin.html, />teacher<\/strong>/);
    assert.match(enAdmin.text, /as an administrator\./);
    assert.match(enAdmin.html, /IES Ejemplo invited you as an administrator\./);
  });

  test('keeps the verification and reset subjects and renders all localized copy', () => {
    const esVerify = buildVerification({ locale: 'es-ES' });
    const enVerify = buildVerification({ locale: 'en-US' });
    const esReset = buildReset({ locale: 'es-ES' });
    const enReset = buildReset({ locale: 'en-US' });

    assert.equal(esVerify.subject, 'Verifica tu correo de ClassroomPath');
    assert.equal(enVerify.subject, 'Verify your ClassroomPath email');
    assert.equal(esReset.subject, 'Restablece tu acceso a ClassroomPath');
    assert.equal(enReset.subject, 'Reset your ClassroomPath access');

    assert.match(esVerify.html, /<h1[^>]*>Verifica tu correo<\/h1>/);
    assert.match(esVerify.html, /<html lang="es">/);
    assert.match(esVerify.text, /Hola, Ana Ruiz:/);
    assert.match(esVerify.text, /Tu cuenta de ClassroomPath ya está creada/);
    assert.match(esVerify.text, /Verificar correo:\n/);
    assert.match(esVerify.text, /pide otro desde la pantalla de inicio de sesión/);
    assert.match(esVerify.text, /sin verificar el correo no se puede entrar en esa cuenta/);

    assert.match(enVerify.html, /<h1[^>]*>Verify your email<\/h1>/);
    assert.match(enVerify.html, /<html lang="en">/);
    assert.match(enVerify.text, /Hello Ana Ruiz,/);
    assert.match(
      enVerify.text,
      /Your ClassroomPath account has been created\. We just need to confirm that this address is yours; then you can sign in\./
    );
    assert.match(enVerify.text, /Verify email:\n/);
    assert.match(enVerify.text, /if you miss it, ask for another one from the sign-in screen/i);
    assert.match(enVerify.text, /nobody can sign in to that account until the email is verified/);

    assert.match(esReset.html, /<h1[^>]*>Elige una contraseña nueva<\/h1>/);
    assert.match(esReset.text, /La administración de tu centro ha generado este enlace/);
    assert.match(esReset.text, /Restablecer contraseña:\n/);
    assert.match(esReset.text, /No reenvíes este correo/);
    assert.match(esReset.text, /tu contraseña actual sigue funcionando/);

    assert.match(enReset.html, /<h1[^>]*>Choose a new password<\/h1>/);
    assert.match(
      enReset.text,
      /Your school administrator generated this link so you can get back into ClassroomPath\./
    );
    assert.match(enReset.text, /Reset password:\n/);
    assert.match(
      enReset.text,
      /Do not forward this email: anyone who opens the link can change your password\./
    );
    assert.match(enReset.text, /your current password still works/);
    assert.match(esReset.html, /ClassroomPath · Filtrado web escolar por aula/);
    assert.match(enReset.html, /ClassroomPath · Web filtering by classroom/);
  });

  test('neutralizes malicious names and organizations in every user email', () => {
    const dangerousValues = [
      '<a href="https://malo.example">x</a>',
      '<script>alert(1)</script>',
      'https://malo.example',
      'malo.example',
      'malo.example/x',
      'Ana\nRuiz',
      'x'.repeat(500),
    ];

    for (const locale of ['es', 'en'] as const) {
      for (const value of dangerousValues) {
        const invitation = buildInvitation({
          locale,
          organizationName: value,
          recipientName: value,
        });
        const verification = buildVerification({ locale, name: value });
        const reset = buildReset({ locale, name: value });

        for (const email of [invitation, verification, reset]) {
          assert.doesNotMatch(email.subject, /https?:\/\/malo\.example|malo\.example/);
          assert.doesNotMatch(email.html, /https?:\/\/malo\.example|malo\.example/);
          assert.doesNotMatch(email.text, /https?:\/\/malo\.example|malo\.example/);
          assert.doesNotMatch(email.subject, /\n/);
          assert.doesNotMatch(email.html, /<a href="https:\/\/malo\.example"/);
          assert.doesNotMatch(email.html, /<script>alert\(1\)<\/script>/);
          assert.doesNotMatch(email.html, /undefined|null/);
          assert.doesNotMatch(email.text, /undefined|null/);
          assert.doesNotMatch(email.subject, /undefined|null/);
        }

        assert.doesNotMatch(invitation.html, /Ana\nRuiz/);
        assert.doesNotMatch(invitation.text, /Ana\nRuiz/);
        if (value.length > 100) {
          assert.doesNotMatch(invitation.html, /x{90}/);
          assert.doesNotMatch(invitation.text, /x{90}/);
          assert.doesNotMatch(invitation.subject, /x{90}/);
        }
      }

      const nullInvitation = buildInvitation({
        locale,
        organizationName: 'https://malo.example',
        recipientName: 'malo.example',
      });
      if (locale === 'es') {
        assert.equal(nullInvitation.subject, 'Invitación a tu centro en ClassroomPath');
        assert.match(nullInvitation.text, /^Hola:/);
        assert.match(nullInvitation.text, /Tu centro usa ClassroomPath/);
        assert.match(nullInvitation.html, /<h1[^>]*>Te han invitado a tu centro<\/h1>/);
        assert.match(nullInvitation.html, /la administración de tu centro ha escrito tu dirección/);
      } else {
        assert.equal(nullInvitation.subject, 'Invitation to your school on ClassroomPath');
        assert.match(nullInvitation.text, /^Hello,/);
        assert.match(nullInvitation.text, /Your school uses ClassroomPath/);
        assert.match(nullInvitation.html, /<h1[^>]*>You have been invited to your school<\/h1>/);
        assert.match(nullInvitation.html, /an administrator at your school entered your address/);
      }

      const nullVerification = buildVerification({ locale, name: 'https://malo.example' });
      const nullReset = buildReset({ locale, name: 'malo.example' });
      for (const email of [nullVerification, nullReset]) {
        assert.match(email.text, locale === 'es' ? /^Hola:/ : /^Hello,/);
      }
    }
  });

  test('escapes HTML in ordinary values while keeping names readable', () => {
    const invitation = buildInvitation({
      locale: 'es',
      organizationName: 'Colegio <b>A&B</b>',
      recipientName: 'Ana <i>Ruiz</i>',
    });

    assert.match(invitation.html, /Colegio &lt;b&gt;A&amp;B&lt;\/b&gt;/);
    assert.match(invitation.html, /Ana &lt;i&gt;Ruiz&lt;\/i&gt;/);
    assert.doesNotMatch(invitation.html, /<b>A&B<\/b>/);
    assert.doesNotMatch(invitation.html, /<i>Ruiz<\/i>/);
    assert.match(invitation.text, /Hola, Ana <i>Ruiz<\/i>:/);
  });

  test('keeps common names through the sanitizer and email builders', () => {
    const names = [
      "Mª José Núñez-O'Neill",
      'I.E.S. Ejemplo',
      'C.E.I.P. San José',
      'I.E.S.Ejemplo',
      'Sta.María',
      'Colegio A&B',
    ];

    for (const name of names) {
      const verification = buildVerification({ locale: 'es', name });
      const expected = name === 'I.E.S.Ejemplo' ? 'I.E.S. Ejemplo' : name;
      const expectedInText = name === 'Sta.María' ? 'Sta. María' : expected;
      assert.match(verification.text, new RegExp(`^Hola, ${escapeRegex(expectedInText)}:`));
      if (name === 'Colegio A&B') {
        assert.match(verification.html, /Colegio A&amp;B/);
      }
    }
  });

  test('extracts the exact action link from text and HTML separately', () => {
    process.env.PUBLIC_URL = 'https://classroompath.test';

    const baseMessage = {
      id: 'msg-1',
      accountId: 'acc-1',
      msgid: 'msgid-1',
      from: { name: 'ClassroomPath', address: 'noreply@classroompath.test' },
      to: [{ name: 'Ana', address: 'ana.ruiz@example.org' }],
      subject: 'subject',
      seen: false,
      isDeleted: false,
      hasAttachments: false,
      size: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } satisfies MailTmMessage;

    const cases = [
      {
        email: buildInvitation(),
        url: INVITATION_URL,
      },
      {
        email: buildVerification(),
        url: 'https://classroompath.test/login?email=ana.ruiz%40example.org&token=4f9c1e7ab2d0',
      },
      {
        email: buildReset(),
        url: RESET_URL,
      },
    ];

    for (const { email, url } of cases) {
      assert.ok(email.html.includes(url.replace('&', '&amp;')));
      assert.ok(email.text.includes(url));
      assert.ok(!email.text.includes('&amp;'));

      const textMessage: MailTmMessage = { ...baseMessage, text: email.text };
      const htmlMessage: MailTmMessage = { ...baseMessage, html: [email.html] };

      const textLinks = extractLinksFromMessage(textMessage);
      const htmlLinks = extractLinksFromMessage(htmlMessage);

      assert.deepEqual(textLinks, [url]);
      assert.ok(
        htmlLinks.includes(url),
        `HTML links should include ${url}: ${htmlLinks.join(', ')}`
      );
      assert.equal(
        htmlLinks.some((link) => link.includes('amp;') || link.includes('%26')),
        false
      );
    }
  });

  test('sets replyTo to the public contact address in all three user emails', () => {
    assert.equal(buildInvitation().replyTo, PUBLIC_CONTACT_EMAIL);
    assert.equal(buildVerification().replyTo, PUBLIC_CONTACT_EMAIL);
    assert.equal(buildReset().replyTo, PUBLIC_CONTACT_EMAIL);
    assert.equal(PUBLIC_CONTACT_EMAIL, 'hola@classroompath.eu');
  });
});

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
