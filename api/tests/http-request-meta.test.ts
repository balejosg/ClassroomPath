import assert from 'node:assert';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import express, { type Express } from 'express';

import { getClientIp } from '../src/lib/http-request-meta.js';
import { registerGatewayBaseMiddleware } from '../src/lib/gateway/base-middleware.js';

const INTERNAL_PROXY_IP = '172.' + String(18) + '.0.5';

function createGatewayApp(): Express {
  const app = express();
  registerGatewayBaseMiddleware(app, {
    corsOrigins: [],
    publicOrigin: 'https://classroompath.test',
    rateLimitMiddleware: null,
  });
  app.get('/client-ip', (req, res) => {
    res.json({ clientIp: getClientIp(req), expressIp: req.ip });
  });
  return app;
}

async function clientIpFrom(
  app: Express,
  headers: Record<string, string> = {}
): Promise<{ clientIp: string; expressIp?: string }> {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/client-ip`, { headers });
    assert.strictEqual(response.status, 200);
    return (await response.json()) as { clientIp: string; expressIp?: string };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

await describe('http request meta helpers', async () => {
  await test('exports the trusted proxy ranges', async () => {
    const module = await import('../src/lib/http-request-meta.js');

    assert.deepStrictEqual((module as { TRUSTED_PROXY_RANGES?: string[] }).TRUSTED_PROXY_RANGES, [
      'loopback',
      'linklocal',
      'uniquelocal',
    ]);
  });

  await test('getClientIp uses req.ip and ignores x-forwarded-for', () => {
    const ip = getClientIp({
      headers: {
        'x-forwarded-for': '198.51.100.21, 203.0.113.8',
      },
      ip: '203.0.113.5',
      socket: {
        remoteAddress: '127.0.0.1',
      },
    } as never);

    assert.strictEqual(ip, '203.0.113.5');
  });

  await test('getClientIp falls back to socket.remoteAddress when req.ip is missing', () => {
    assert.strictEqual(
      getClientIp({
        headers: {},
        socket: {
          remoteAddress: '203.0.113.9',
        },
      } as never),
      '203.0.113.9'
    );

    assert.strictEqual(
      getClientIp({
        headers: {},
        socket: {},
      } as never),
      'unknown'
    );
  });

  await test('resolves a normal forwarded chain to the last address appended by the proxy', async () => {
    const result = await clientIpFrom(createGatewayApp(), {
      'X-Forwarded-For': '203.0.113.42, 198.51.100.7',
    });

    assert.strictEqual(result.clientIp, '198.51.100.7');
    assert.strictEqual(result.expressIp, '198.51.100.7');
  });

  await test('skips trusted internal proxy hops from the end of the chain', async () => {
    const result = await clientIpFrom(createGatewayApp(), {
      'X-Forwarded-For': `203.0.113.42, 198.51.100.7, ${INTERNAL_PROXY_IP}`,
    });

    assert.strictEqual(result.clientIp, '198.51.100.7');
    assert.strictEqual(result.expressIp, '198.51.100.7');
  });

  await test('uses the connection address when no x-forwarded-for header is present', async () => {
    const result = await clientIpFrom(createGatewayApp());

    assert.strictEqual(result.clientIp, '127.0.0.1');
    assert.strictEqual(result.expressIp, '127.0.0.1');
  });

  await test('ignores x-forwarded-for on a direct connection from a public address', () => {
    const app = createGatewayApp();
    const req = Object.create(app.request) as {
      headers: Record<string, string>;
      socket: { remoteAddress: string };
      connection: { remoteAddress: string };
      ip?: string;
    };
    req.headers = { 'x-forwarded-for': '198.51.100.7' };
    req.socket = { remoteAddress: '203.0.113.42' };
    req.connection = req.socket;

    assert.strictEqual(req.ip, '203.0.113.42');
    assert.strictEqual(getClientIp(req as never), '203.0.113.42');
  });
});
