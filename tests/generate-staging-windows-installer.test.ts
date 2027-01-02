import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(
  new URL('../scripts/generate-staging-windows-installer.mjs', import.meta.url)
);

function trpcResult(data: unknown) {
  return JSON.stringify({ result: { data } });
}

describe('generate-staging-windows-installer', () => {
  test('defaults generated canary accounts to the reserved test.local domain', () => {
    const source = readFileSync(scriptPath, 'utf8');

    assert.match(source, /op-staging-canary-\$\{suffix\}@test\.local/);
    assert.doesNotMatch(source, /op-staging-canary-\$\{suffix\}@example\.invalid/);
  });

  test('explains that reusable installers need an organization admin service account', async () => {
    const server = createServer((request, response) => {
      const url = request.url ?? '';
      response.setHeader('content-type', 'application/json');
      if (url.startsWith('/cp/trpc/auth.register')) {
        response.writeHead(409);
        response.end(JSON.stringify({ error: { message: 'Account already exists' } }));
        return;
      }
      if (url.startsWith('/cp/trpc/auth.login')) {
        response.writeHead(200);
        response.end(trpcResult({ ok: true }));
        return;
      }
      if (url.startsWith('/cp/trpc/windowsOfflineInstaller.generate')) {
        response.writeHead(403);
        response.end(JSON.stringify({ error: { json: { message: 'Admin access required' } } }));
        return;
      }
      response.writeHead(404);
      response.end('{}');
    });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const { port } = server.address() as AddressInfo;

    try {
      const child = spawn(process.execPath, [scriptPath], {
        env: {
          ...process.env,
          STAGING_PUBLIC_URL: `http://127.0.0.1:${port}`,
          CANARY_EMAIL: 'canary@test.local',
          CANARY_PASSWORD: 'not-a-real-secret',
          CLASSROOM_ID: 'classroom-1',
          OUTPUT_PATH: '/dev/null',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      const [exitCode] = await once(child, 'close');

      assert.equal(exitCode, 1);
      assert.match(stderr, /windowsOfflineInstaller\.generate: Admin access required/u);
      assert.match(stderr, /must be an admin of its staging organization/u);
      assert.doesNotMatch(stderr, /not-a-real-secret/u);
    } finally {
      server.close();
    }
  });
});
