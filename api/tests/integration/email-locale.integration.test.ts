import { TEST_JWT_SECRET } from '../helpers/test-env.js';

import assert from 'node:assert';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { assertStatus, bearerAuth, trpcMutate, uniqueEmail } from '../test-utils.js';
import { useIntegrationServer } from './harness.js';
import { createTenantScenario } from './scenario-builder.js';

const integration = useIntegrationServer({ resetBeforeStart: true });

interface SinkEntry {
  createdAt: string;
  html: string;
  subject: string;
  text?: string;
  to: string;
}

async function readSinkEntries(sinkFile: string): Promise<SinkEntry[]> {
  const body = await readFile(sinkFile, 'utf8');
  return body
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SinkEntry);
}

describe('localized user emails integration', { concurrency: 1 }, () => {
  test('invitation and reset with Accept-Language es-ES arrive in Spanish in the mailbox sink', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'cp-email-locale-'));
    const sinkFile = join(tempDir, 'emails.jsonl');
    const originalFakeDelivery = process.env.CP_FAKE_EMAIL_DELIVERY;
    const originalSinkFile = process.env.CP_TEST_EMAIL_SINK_FILE;

    process.env.CP_FAKE_EMAIL_DELIVERY = '1';
    process.env.CP_TEST_EMAIL_SINK_FILE = sinkFile;

    try {
      const scenario = createTenantScenario({
        baseUrl: integration.baseUrl,
        jwtSecret: TEST_JWT_SECRET,
      });
      const stamp = Date.now();
      const { actor: admin, organization } = await scenario.seedOrgAdmin({
        userId: `u-admin-email-locale-${stamp}`,
        name: 'Admin Locale',
        organizationName: `Org Correo ${stamp}`,
      });
      const teacher = await scenario.seedMember({
        organizationId: organization.organizationId,
        invitedBy: admin.userId,
        role: 'teacher',
        userId: `u-teacher-email-locale-${stamp}`,
        name: 'Teacher Locale',
      });

      const invitedEmail = uniqueEmail('invite-locale');
      const inviteResponse = await trpcMutate(
        integration.baseUrl,
        'users.create',
        {
          email: invitedEmail,
          name: 'Invitada Ejemplo',
          role: 'teacher',
        },
        { ...bearerAuth(admin.token), 'Accept-Language': 'es-ES, en;q=0.8' }
      );
      assertStatus(inviteResponse, 200);

      const resetResponse = await trpcMutate(
        integration.baseUrl,
        'auth.generateResetToken',
        { email: teacher.email },
        { ...bearerAuth(admin.token), 'Accept-Language': 'es-ES, en;q=0.8' }
      );
      assertStatus(resetResponse, 200);

      const entries = await readSinkEntries(sinkFile);
      const invitationEntry = entries.find((entry) => entry.to === invitedEmail);
      const resetEntry = entries.find((entry) => entry.to === teacher.email);

      assert.ok(invitationEntry, 'invitation email should be written to the sink');
      assert.equal(invitationEntry.subject, `Invitación a Org Correo ${stamp} en ClassroomPath`);
      assert.ok(invitationEntry.html.includes('<html lang="es">'));
      assert.ok(invitationEntry.html.includes('Activar acceso'));
      assert.ok(invitationEntry.text?.includes('Hola, Invitada Ejemplo:'));

      assert.ok(resetEntry, 'reset email should be written to the sink');
      assert.equal(resetEntry.subject, 'Restablece tu acceso a ClassroomPath');
      assert.ok(resetEntry.html.includes('<html lang="es">'));
      assert.ok(resetEntry.html.includes('Restablecer contraseña'));
      assert.ok(resetEntry.text?.includes('Hola, Teacher Locale:'));
    } finally {
      if (originalFakeDelivery === undefined) {
        delete process.env.CP_FAKE_EMAIL_DELIVERY;
      } else {
        process.env.CP_FAKE_EMAIL_DELIVERY = originalFakeDelivery;
      }
      if (originalSinkFile === undefined) {
        delete process.env.CP_TEST_EMAIL_SINK_FILE;
      } else {
        process.env.CP_TEST_EMAIL_SINK_FILE = originalSinkFile;
      }
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
