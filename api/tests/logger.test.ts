import { once } from 'node:events';
import { describe, test } from 'node:test';
import assert from 'node:assert';
import type { AddressInfo } from 'node:net';
import express from 'express';

import { logger } from '../src/lib/logger.js';
import { captureLogLines, linesOf, requestLines, type LogLine } from './helpers/log-capture.js';

/** The `text` field as the emitted line carries it. */
async function emitted(value: string): Promise<string> {
  const output = await captureLogLines(() => {
    logger.info('sample', { text: value });
  });
  return String((linesOf(output, 'sample')[0] as LogLine).text);
}

async function lineFor(
  path: string,
  headers: Record<string, string> = {},
  status = 200
): Promise<LogLine> {
  const app = express();
  app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal']);
  app.use(logger.requestMiddleware);
  app.use((_req, res) => {
    res.status(status).end();
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  try {
    const lines = await requestLines(async () => {
      await (await fetch(`http://127.0.0.1:${String(port)}${path}`, { headers })).text();
    });
    assert.strictEqual(lines.length, 1);
    return lines[0] as LogLine;
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

await describe('logger', async () => {
  await test('exposes standard log methods', () => {
    assert.strictEqual(typeof logger.info, 'function');
    assert.strictEqual(typeof logger.warn, 'function');
    assert.strictEqual(typeof logger.error, 'function');
    assert.strictEqual(typeof logger.debug, 'function');

    // Smoke: should not throw.
    logger.debug('test debug');
    logger.info('test info');
    logger.warn('test warn');
    logger.error('test error');
  });

  await test('child logger merges metadata', () => {
    assert.strictEqual(typeof logger.child, 'function');

    const child = logger.child({ requestId: 'req-123' });
    assert.strictEqual(typeof child.info, 'function');
    child.info('child info', { extra: true });
  });

  await test('redacts installer refs and other credential-like query values', async () => {
    assert.equal(
      await emitted(
        '/api/windows-offline-installer/download?ref=opaque-ref&keep=visible&token=jwt-value'
      ),
      '/api/windows-offline-installer/download?ref=[REDACTED]&keep=visible&token=[REDACTED]'
    );
  });

  await test('redacts the machine token of a whitelist path, however it is written', async () => {
    assert.equal(
      await emitted('/w/machine-token-value/whitelist.txt?v=1'),
      '/w/[REDACTED]/whitelist.txt?v=1'
    );
    // Express matches routes without regard to case, so /W/ also delivers.
    assert.equal(
      await emitted('/W/machine-token-value/whitelist.txt'),
      '/W/[REDACTED]/whitelist.txt'
    );
    assert.equal(
      await emitted('proxy to "http://api:3000/w/machine-token-value" failed'),
      'proxy to "http://api:3000/w/[REDACTED]" failed'
    );
    assert.equal(await emitted('/cp/health'), '/cp/health');
  });

  await test('redacts the whole input of a tRPC query', async () => {
    const input = encodeURIComponent(JSON.stringify({ 0: { token: 'invite-token-value' } }));
    assert.equal(
      await emitted(`/trpc/some.query?batch=1&input=${input}&keep=visible`),
      '/trpc/some.query?batch=1&input=[REDACTED]&keep=visible'
    );
    // A client that does not encode the JSON leaves its quotes in the URL.
    assert.equal(
      await emitted('/trpc/some.query?input={"token":"invite-token-value"}'),
      '/trpc/some.query?input=[REDACTED]'
    );
  });

  await test('redacts an email address carried in a query string', async () => {
    const value = await emitted('/reset-password?email=teacher%40example.com&token=abc');
    assert.doesNotMatch(value, /teacher|abc/u);
  });

  await test('requestMiddleware keeps the machine token of a whitelist download out of the log', async () => {
    const line = await lineFor('/w/machine-token-value/whitelist.txt');

    assert.equal(line.path, '/w/[REDACTED]/whitelist.txt');
    assert.doesNotMatch(JSON.stringify(line), /machine-token-value/u);
  });

  await test('requestMiddleware logs the last untrusted forwarded address on errors', async () => {
    const line = await lineFor(
      '/cp/anything',
      { 'x-forwarded-for': '203.0.113.42, 198.51.100.7' },
      403
    );

    assert.equal(line.ip, '198.51.100.7');
  });

  await test('requestMiddleware leaves the IP out of successful, cached, slow and aborted requests', async () => {
    for (const status of [200, 304]) {
      const line = await lineFor('/cp/ok', {}, status);
      assert.equal(line['http.response.status_code'], status);
      assert.equal(Object.hasOwn(line, 'ip'), false, JSON.stringify(line));
      assert.equal(line.ip, undefined);
    }

    const app = express();
    app.use(logger.requestMiddleware);
    app.get('/slow', (_req, res) => {
      setTimeout(() => res.send('ok'), 1_100);
    });
    app.get('/hang', () => undefined);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    try {
      const slow = await requestLines(async () => {
        await (await fetch(`http://127.0.0.1:${String(port)}/slow`)).text();
      });
      assert.equal(slow.length, 1);
      assert.equal(slow[0]?.slow, true);
      assert.equal(slow[0]?.ip, undefined);

      const aborted = await requestLines(async () => {
        await assert.rejects(
          fetch(`http://127.0.0.1:${String(port)}/hang`, { signal: AbortSignal.timeout(30) })
        );
      });
      assert.equal(aborted.length, 1);
      assert.equal(aborted[0]?.aborted, true);
      assert.equal(aborted[0]?.ip, undefined);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  await test('requestMiddleware includes the IP from 400 up', async () => {
    for (const status of [401, 403, 404, 429, 500]) {
      const line = await lineFor('/cp/error', {}, status);
      assert.equal(line['http.response.status_code'], status);
      assert.equal(line.ip, '127.0.0.1', JSON.stringify(line));
    }
  });
});
