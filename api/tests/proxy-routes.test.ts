import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { RequestHandler } from 'express';
import express from 'express';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { dirname, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { composeGatewayApp } from '../src/lib/gateway/compose-gateway.ts';
import { registerGatewayProxyRoutes } from '../src/lib/gateway/proxy-routes.ts';
import { OPENPATH_PROXY_MANIFEST } from '../src/lib/openpath-proxy-policy.ts';

let server: Server | undefined;
let baseUrl = '';
const proxyOptions: unknown[] = [];
const proxyRoutesPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../src/lib/gateway/proxy-routes.ts'
);

await describe('proxy-routes', { concurrency: false }, async () => {
  before(async () => {
    const app = express();

    registerGatewayProxyRoutes(app, {
      openPathApiTarget: 'http://openpath.test',
      proxyMiddlewareFactory: ((options: unknown) => {
        proxyOptions.push(options);
        const proxyConfig = options as {
          pathRewrite?: (path: string, req: { originalUrl?: string; url: string }) => string;
        };

        const handler: RequestHandler = (req, res) => {
          const proxiedPath =
            typeof proxyConfig.pathRewrite === 'function'
              ? proxyConfig.pathRewrite(req.url, {
                  originalUrl: req.originalUrl,
                  url: req.url,
                })
              : req.url;

          res.status(418).json({ proxied: true, path: proxiedPath });
        };

        return handler;
      }) as never,
    });

    server = app.listen(0);
    await new Promise<void>((resolve) => server?.once('listening', () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === 'object', 'server should expose a bound address');
    baseUrl = `http://127.0.0.1:${String(address.port)}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      if (!server) {
        resolve();
        return;
      }

      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
  });

  test('blocks direct trpc passthrough and keeps the unified gateway error shape', async () => {
    const response = await fetch(`${baseUrl}/trpc/groups.list`);

    assert.equal(response.status, 403);

    const json = (await response.json()) as {
      error?: {
        message?: string;
        code?: string;
        data?: { code?: string; blocked?: string };
      };
    };

    assert.equal(json.error?.message, 'Use /cp/trpc for tenant-scoped data');
    assert.equal(json.error?.code, 'FORBIDDEN');
    assert.equal(json.error?.data?.blocked, 'groups.list');
  });

  test('proxies public enrollment and tokenized download routes upstream', async () => {
    const configResponse = await fetch(`${baseUrl}/api/config`);
    assert.equal(configResponse.status, 418);
    assert.deepEqual(await configResponse.json(), {
      proxied: true,
      path: '/api/config',
    });

    const enrollResponse = await fetch(`${baseUrl}/api/enroll/cls_123`);
    assert.equal(enrollResponse.status, 418);
    assert.deepEqual(await enrollResponse.json(), {
      proxied: true,
      path: '/api/enroll/cls_123',
    });

    const firefoxResponse = await fetch(`${baseUrl}/api/extensions/firefox/openpath.xpi`);
    assert.equal(firefoxResponse.status, 418);
    assert.deepEqual(await firefoxResponse.json(), {
      proxied: true,
      path: '/api/extensions/firefox/openpath.xpi',
    });

    const versionedFirefoxResponse = await fetch(
      `${baseUrl}/api/extensions/firefox/openpath.xpi?openpath_version=2.1.2.986980711`
    );
    assert.equal(versionedFirefoxResponse.status, 418);
    assert.deepEqual(await versionedFirefoxResponse.json(), {
      proxied: true,
      path: '/api/extensions/firefox/openpath.xpi?openpath_version=2.1.2.986980711',
    });

    const chromiumResponse = await fetch(`${baseUrl}/api/extensions/chromium/updates.xml`);
    assert.equal(chromiumResponse.status, 418);
    assert.deepEqual(await chromiumResponse.json(), {
      proxied: true,
      path: '/api/extensions/chromium/updates.xml',
    });

    const bootstrapResponse = await fetch(`${baseUrl}/api/agent/windows/bootstrap/latest.json`);
    assert.equal(bootstrapResponse.status, 418);
    assert.deepEqual(await bootstrapResponse.json(), {
      proxied: true,
      path: '/api/agent/windows/bootstrap/manifest',
    });

    const bootstrapFileResponse = await fetch(
      `${baseUrl}/api/agent/windows/bootstrap/file?path=${encodeURIComponent('runtime/browser-policy-spec.json')}`
    );
    assert.equal(bootstrapFileResponse.status, 418);
    assert.deepEqual(await bootstrapFileResponse.json(), {
      proxied: true,
      path: '/api/agent/windows/bootstrap/files/runtime/browser-policy-spec.json',
    });

    const windowsManifestResponse = await fetch(`${baseUrl}/api/agent/windows/latest.json`);
    assert.equal(windowsManifestResponse.status, 418);
    assert.deepEqual(await windowsManifestResponse.json(), {
      proxied: true,
      path: '/api/agent/windows/manifest',
    });

    const linuxManifestResponse = await fetch(`${baseUrl}/api/agent/linux/latest.json`);
    assert.equal(linuxManifestResponse.status, 418);
    assert.deepEqual(await linuxManifestResponse.json(), {
      proxied: true,
      path: '/api/agent/linux/manifest',
    });

    const windowsFileResponse = await fetch(
      `${baseUrl}/api/agent/windows/file?path=${encodeURIComponent('agents/windows/OpenPath Setup.exe')}`
    );
    assert.equal(windowsFileResponse.status, 418);
    assert.deepEqual(await windowsFileResponse.json(), {
      proxied: true,
      path: '/api/agent/windows/files/agents/windows/OpenPath%20Setup.exe',
    });

    const whitelistResponse = await fetch(`${baseUrl}/w/token-123/whitelist.txt`);
    assert.equal(whitelistResponse.status, 418);
    assert.deepEqual(await whitelistResponse.json(), {
      proxied: true,
      path: '/w/token-123/whitelist.txt',
    });
  });

  test('configures proxy request auth injection for enrollment tickets', () => {
    const hasProxyReqHook = proxyOptions.some((options) => {
      const maybeOptions = options as {
        on?: {
          proxyReq?: unknown;
        };
      };

      return typeof maybeOptions.on?.proxyReq === 'function';
    });

    assert.equal(hasProxyReqHook, true);
  });

  test('keeps the events stream route without proxy timeouts', () => {
    const eventsIndex = OPENPATH_PROXY_MANIFEST.proxyRoutes.findIndex(
      (route) => route.path === '/api/machines/events'
    );
    assert.ok(eventsIndex >= 0);
    const options = proxyOptions[eventsIndex] as { timeout?: number; proxyTimeout?: number };
    assert.equal(options.timeout, 0);
    assert.equal(options.proxyTimeout, 0);
  });

  test('delegates alias rewrites to the shared proxy policy module', async () => {
    const source = await import('../src/lib/gateway/proxy-routes.ts');
    const moduleText = readFileSync(proxyRoutesPath, 'utf-8');

    assert.equal(typeof source.registerGatewayProxyRoutes, 'function');
    assert.match(moduleText, /rewriteOpenPathProxyUrl/);
    assert.ok(!moduleText.includes('switch (requestPath)'));
  });
});

const TOKEN_REJECTION = {
  success: false,
  code: 'MACHINE_TOKEN_REJECTED',
  error: 'Invalid machine token',
};

await describe('machine routes through the composed gateway', { concurrency: false }, async () => {
  const upstreamRequests: string[] = [];
  let rotationHits = 0;
  let upstream: Server | undefined;
  let gateway: Server | undefined;
  let gatewayPort = 0;

  async function listen(candidate: Server): Promise<number> {
    await new Promise<void>((resolveListen) => candidate.listen(0, '127.0.0.1', resolveListen));
    const address = candidate.address();
    assert.ok(address && typeof address === 'object', 'server should expose a bound address');
    return address.port;
  }

  // node:http sends the path verbatim; fetch would normalize dot segments first.
  async function send(method: string, path: string): Promise<number> {
    return new Promise((resolveStatus, reject) => {
      const outgoing = request(
        { host: '127.0.0.1', port: gatewayPort, method, path },
        (response) => {
          response.resume();
          response.on('end', () => resolveStatus(response.statusCode ?? 0));
        }
      );
      outgoing.on('error', reject);
      outgoing.end();
    });
  }

  async function sendWithHeaders(
    method: string,
    path: string,
    headers: Record<string, string>
  ): Promise<{ status: number; headers: IncomingHttpHeaders }> {
    return new Promise((resolveResponse, reject) => {
      const outgoing = request(
        { host: '127.0.0.1', port: gatewayPort, method, path, headers },
        (response) => {
          response.resume();
          response.on('end', () =>
            resolveResponse({ status: response.statusCode ?? 0, headers: response.headers })
          );
        }
      );
      outgoing.on('error', reject);
      outgoing.end();
    });
  }

  before(async () => {
    // Same routing defaults as the upstream API: case-insensitive, non-strict.
    const upstreamApp = express();
    upstreamApp.use((req, _res, next) => {
      upstreamRequests.push(`${req.method} ${req.originalUrl}`);
      next();
    });
    // The upstream answer for a machine token it refuses.
    upstreamApp.get('/w/refused/whitelist.txt', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-OpenPath-Token-Status', 'rejected');
      res.status(403).json(TOKEN_REJECTION);
    });
    upstreamApp.post('/api/machines/:hostname/rotate-download-token', (_req, res) => {
      rotationHits += 1;
      res.json({ rotated: true });
    });
    upstreamApp.post('/api/enroll/pin/exchange', (req, res) => {
      res.json({ forwardedFor: req.headers['x-forwarded-for'] });
    });
    upstreamApp.options('/api/requests/submit', (req, res) => {
      if (req.headers.origin !== 'moz-extension://test-extension') {
        res.status(403).end();
        return;
      }
      res.status(204);
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Vary', 'Origin');
      res.end();
    });
    upstreamApp.use((_req, res) => {
      res.json({ upstream: true });
    });
    upstream = createServer(upstreamApp);
    const upstreamPort = await listen(upstream);

    const unused: RequestHandler = (_req, res) => {
      res.status(204).end();
    };
    gateway = createServer(
      composeGatewayApp({
        app: express(),
        corsOrigins: ['http://127.0.0.1:4173'],
        publicOrigin: 'http://127.0.0.1:4173',
        rateLimitMiddleware: null,
        openPathApiTarget: `http://127.0.0.1:${String(upstreamPort)}`,
        getGatewayReadiness: async () => ({
          ready: true,
          upstreamAvailable: true,
          databaseConnected: true,
          databaseSchemaReady: true,
          missingTables: [],
          offlineInstallerReady: true,
          offlineInstallerCode: 'OK',
        }),
        jsonBodyLimit: '1kb',
        trpcMiddleware: unused,
        stripeWebhookHandler: unused,
        notificationApproveDomainRequestHandler: unused,
        clientCanaryManualBillingApprovalHandler: unused,
        clientCanaryGroupDiagnosticsHandler: unused,
        clientCanaryFleetHealthHandler: unused,
        clientCanaryCleanupHandler: unused,
        serveSpa: false,
        reactSpaPath: '/nonexistent-spa',
      })
    );
    gatewayPort = await listen(gateway);
  });

  after(async () => {
    for (const candidate of [gateway, upstream]) {
      candidate?.closeAllConnections();
      await new Promise<void>((resolveClose) => {
        if (!candidate) {
          resolveClose();
          return;
        }
        candidate.close(() => resolveClose());
      });
    }
  });

  // Agents act on a rejection only when both the status and the header arrive.
  test('passes a machine token rejection through untouched', async () => {
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(
        `http://127.0.0.1:${String(gatewayPort)}/w/refused/whitelist.txt`,
        { method }
      );

      assert.equal(response.status, 403, method);
      assert.equal(response.headers.get('x-openpath-token-status'), 'rejected', method);
      assert.equal(response.headers.get('cache-control'), 'no-store', method);
      assert.equal(
        await response.text(),
        method === 'HEAD' ? '' : JSON.stringify(TOKEN_REJECTION),
        method
      );
    }
  });

  test('forwards exactly the machine routes that agents use', async () => {
    const agentRequests = [
      ['POST', '/api/machines/register'],
      ['GET', '/api/machines/client-config'],
      ['GET', '/api/machines/events'],
      ['POST', '/api/machines/decommission/ack'],
      ['POST', '/api/machines/app-requests'],
      ['GET', '/api/machines/app-requests/appreq_123'],
    ] as const;

    for (const [method, path] of agentRequests) {
      upstreamRequests.length = 0;
      assert.equal(await send(method, path), 200, `${method} ${path}`);
      assert.deepEqual(upstreamRequests, [`${method} ${path}`]);
    }
  });

  test('never forwards any other machine route', async () => {
    const rotate = 'rotate-download-token';
    const blockedRequests = [
      ['POST', `/api/machines/pc-01/${rotate}`],
      ['POST', '/API/Machines/pc-01/Rotate-Download-Token'],
      ['POST', `/api/machines/pc-01/${rotate}/`],
      ['POST', `/api/machines/pc-01/${rotate}?source=agent`],
      ['POST', `/api/machines/events/${rotate}`],
      ['POST', `/API/MACHINES/EVENTS/${rotate}`],
      ['POST', `/api/machines/app-requests/${rotate}`],
      ['POST', `/api/machines/register/${rotate}`],
      ['POST', `/api/machines/client-config/${rotate}`],
      ['POST', `/api/machines/decommission/${rotate}`],
      ['POST', `/api/machines/pc-01%2F${rotate}`],
      ['GET', '/api/machines'],
      ['GET', '/api/machines/'],
      ['GET', '/api/machines/events/pc-01'],
      ['DELETE', '/api/machines/pc-01'],
    ] as const;

    for (const [method, path] of blockedRequests) {
      upstreamRequests.length = 0;
      assert.equal(await send(method, path), 403, `${method} ${path}`);
      assert.deepEqual(upstreamRequests, [], `${method} ${path}`);
    }
  });

  test('does not forward an agent route requested with another method', async () => {
    const wrongMethods = [
      ['GET', '/api/machines/register'],
      ['POST', '/api/machines/client-config'],
      ['POST', '/api/machines/events'],
      ['GET', '/api/machines/decommission/ack'],
      ['POST', '/api/machines/app-requests/appreq_123'],
      ['DELETE', '/api/machines/app-requests/appreq_123'],
    ] as const;

    for (const [method, path] of wrongMethods) {
      upstreamRequests.length = 0;
      assert.equal(await send(method, path), 403, `${method} ${path}`);
      assert.deepEqual(upstreamRequests, [], `${method} ${path}`);
    }
  });

  test('forwards browser extension preflight OPTIONS and relays its response headers', async () => {
    upstreamRequests.length = 0;
    const response = await sendWithHeaders('OPTIONS', '/api/requests/submit', {
      Origin: 'moz-extension://test-extension',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    });

    assert.equal(response.status, 204);
    assert.equal(response.headers['access-control-allow-origin'], 'moz-extension://test-extension');
    assert.equal(response.headers['access-control-allow-methods'], 'POST,OPTIONS');
    assert.equal(response.headers['access-control-allow-headers'], 'Content-Type');
    assert.deepEqual(upstreamRequests, ['OPTIONS /api/requests/submit']);
  });

  test('forwards only the resolved client IP to OpenPath for the PIN exchange', async () => {
    upstreamRequests.length = 0;
    const response = await fetch(
      `http://127.0.0.1:${String(gatewayPort)}/api/enroll/pin/exchange`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.42, 198.51.100.7',
        },
        body: JSON.stringify({ pin: '123456' }),
      }
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { forwardedFor: '198.51.100.7' });
  });

  test('cannot reach the rotation route through another proxied prefix', async () => {
    const target = 'machines/pc-01/rotate-download-token';
    const detours = [
      `/w/../api/${target}`,
      `/w/%2e%2e/api/${target}`,
      `/api/enroll/../${target}`,
      `/api/requests/status/../../${target}`,
      `/api/agent/windows/../../${target}`,
      `/api/agent/windows/file?path=../../../${target}`,
      `/api/agent/windows/bootstrap/file?path=../../../../${target}`,
      `/api/extensions/chromium/../../${target}`,
      `/trpc/healthReports.submit/../../api/${target}`,
      `http://openpath.test/api/${target}`,
    ];

    rotationHits = 0;
    for (const path of detours) {
      await send('POST', path);
    }

    assert.equal(rotationHits, 0);
  });
});

await describe(
  'gateway /trpc and twisted-path proxy filtering',
  { concurrency: false },
  async () => {
    interface ReceivedRequest {
      method: string;
      url: string;
      authorization?: string;
      body: string;
    }

    let received: ReceivedRequest[] = [];
    let upstream: Server | undefined;
    let gateway: Server | undefined;
    let gatewayPort = 0;

    async function listen(server: Server): Promise<number> {
      await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
      const address = server.address();
      assert.ok(address && typeof address === 'object', 'server should expose a bound address');
      return address.port;
    }

    function sendRaw(
      method: string,
      path: string,
      options: { headers?: Record<string, string | number>; body?: string } = {}
    ): Promise<{ status: number; text: string }> {
      return new Promise((resolveResponse, reject) => {
        const headers = { ...(options.headers ?? {}) };
        const body = options.body;
        if (body !== undefined && headers['Content-Length'] === undefined) {
          headers['Content-Length'] = Buffer.byteLength(body);
        }

        const outgoing = request(
          { host: '127.0.0.1', port: gatewayPort, method, path, headers },
          (response) => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', (chunk: string) => {
              text += chunk;
            });
            response.on('end', () => resolveResponse({ status: response.statusCode ?? 0, text }));
          }
        );
        outgoing.on('error', reject);
        outgoing.end(body);
      });
    }

    before(async () => {
      upstream = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        received.push({
          method: req.method ?? '',
          url: req.originalUrl ?? req.url ?? '',
          authorization: req.headers.authorization,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ upstream: true }));
      });
      const upstreamPort = await listen(upstream);

      const app = express();
      registerGatewayProxyRoutes(app, {
        openPathApiTarget: `http://127.0.0.1:${String(upstreamPort)}`,
      });
      app.use((_req, res) => {
        res.status(404).type('text/plain').send('Not found');
      });
      gateway = createServer(app);
      gatewayPort = await listen(gateway);
    });

    after(async () => {
      for (const candidate of [gateway, upstream]) {
        candidate?.closeAllConnections();
        await new Promise<void>((resolveClose) => {
          if (!candidate) {
            resolveClose();
            return;
          }
          candidate.close(() => resolveClose());
        });
      }
    });

    test('rejects direct /trpc variants and twisted routes before forwarding', async () => {
      const rejected: [string, string, number][] = [
        ['GET', '/trpc/auth.query', 403],
        ['POST', '/trpc/auth.mutate', 403],
        ['GET', '/trpc/healthReports.submit,auth.query?batch=1', 403],
        ['GET', '/trpc/healthReports.submit/,auth.query?batch=1', 403],
        ['POST', '/trpc/healthReports.submit/,auth.mutate?batch=1', 403],
        ['GET', '/trpc/healthReports.submit/../auth.query', 400],
        ['GET', '/trpc/healthReports.submit/%2e%2e/auth.query', 400],
        ['GET', '/trpc/healthReports.submit/%2E./auth.query', 400],
        ['POST', '/trpc/healthReports.submit%2cauth.mutate?batch=1', 403],
        ['GET', '/trpc/healthReports.submit%2fauth.query', 400],
        ['POST', '/trpc/healthReports.submit%5cauth.mutate', 400],
        ['POST', '/trpc/healthReports.submit\\auth.mutate', 400],
        ['GET', '/trpc/healthReports.submit//auth.query', 403],
        ['POST', '/trpc/healthReports.submit;foo', 403],
        ['GET', '/trpc/healthReports.submit/extra', 403],
        ['GET', '/TRPC/auth.query', 403],
        ['POST', '/TRPC/healthReports.submit', 403],
        ['HEAD', '/trpc/healthReports.submit', 403],
        ['PUT', '/trpc/healthReports.submit', 403],
        ['GET', '/trpc/healthReports.submit?batch=1', 403],
        ['GET', '/trpc/healthReports.submit', 403],
        ['GET', '/api/requests/submit', 403],
        ['POST', '/api/requests/submit/extra', 403],
        ['POST', '/w/../api/machines/register', 400],
        ['POST', '/api/enroll/../api/machines/register', 400],
        ['POST', '/api/agent/windows/../../api/machines/register', 400],
        ['GET', '/api/agent/windows/files/foo%2fbar', 400],
        ['GET', '/api/agent/windows/files/foo%5cbar', 400],
        ['GET', '/api/agent/windows/files/foo\\bar', 400],
        ['GET', '/api/agent/windows/files/bad%zz', 400],
        ['GET', '/w/token-123/../api/machines/register', 400],
        ['GET', 'http://127.0.0.1/trpc/auth.query', 400],
        ['GET', 'http://127.0.0.1/api/config', 400],
      ];

      for (const [method, path, expectedStatus] of rejected) {
        received = [];
        const response = await sendRaw(method, path);
        assert.equal(response.status, expectedStatus, `${method} ${path}: ${response.text}`);
        assert.deepEqual(received, [], `${method} ${path} reached upstream`);
      }

      received = [];
      const doubleSlash = await sendRaw('GET', '//trpc/healthReports.submit');
      assert.ok(doubleSlash.status >= 400);
      assert.deepEqual(received, []);
    });

    test('rejects rewritten agent file query paths that are invalid routes', async () => {
      const paths = [
        '/api/agent/windows/file?path=../../api/machines/register',
        '/api/agent/windows/bootstrap/file?path=..%2F..%2Fapi%2Fmachines%2Fregister',
        '/api/agent/windows/file?path=%2e%2e/%2e%2e/api/machines/register',
        '/api/agent/windows/file?path=..%5C..%5Capi%5Cmachines%5Cregister',
      ];

      for (const path of paths) {
        received = [];
        const response = await sendRaw('GET', path);
        assert.equal(response.status, 400, `${path}: ${response.text}`);
        assert.deepEqual(received, [], path);
      }
    });

    test('keeps normal rewritten agent file downloads working', async () => {
      received = [];
      const response = await sendRaw(
        'GET',
        '/api/agent/windows/file?path=agents/windows/OpenPath%20Setup.exe'
      );

      assert.equal(response.status, 200);
      assert.equal(received.length, 1);
      assert.equal(
        received[0]?.url,
        '/api/agent/windows/files/agents/windows/OpenPath%20Setup.exe'
      );
    });

    test('forwards a normal machine POST with body and Authorization intact', async () => {
      const body = JSON.stringify({ json: { hostname: 'room-01', status: 'HEALTHY' } });
      received = [];

      const response = await sendRaw('POST', '/trpc/healthReports.submit', {
        headers: {
          Authorization: 'Bearer machine-token',
          'Content-Type': 'application/json',
        },
        body,
      });

      assert.equal(response.status, 200);
      assert.equal(received.length, 1);
      const hit = received[0];
      assert.ok(hit);
      assert.equal(hit.method, 'POST');
      assert.equal(hit.url, '/trpc/healthReports.submit');
      assert.equal(hit.authorization, 'Bearer machine-token');
      assert.equal(hit.body, body);
    });

    test('rewrites the allowed route to the fixed target without client query', async () => {
      for (const path of [
        '/trpc/healthReports.submit?batch=1&input=ignored',
        '/trpc/healthReports.submit?next=%2f',
      ]) {
        received = [];
        const response = await sendRaw('POST', path, {
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        assert.equal(response.status, 200, path);
        assert.equal(received.length, 1, path);
        assert.equal(received[0]?.url, '/trpc/healthReports.submit', path);
      }
    });

    test('keeps every manifest route reaching its existing destination', async () => {
      const samples: Record<string, { method: string; path: string; expected: string }> = {
        '/health': { method: 'GET', path: '/health', expected: '/health' },
        '/api/config': { method: 'GET', path: '/api/config', expected: '/api/config' },
        '/api/windows-offline-installer/download': {
          method: 'GET',
          path: '/api/windows-offline-installer/download?ref=opaque',
          expected: '/api/windows-offline-installer/download?ref=opaque',
        },
        '/api/extensions/firefox/openpath.xpi': {
          method: 'GET',
          path: '/api/extensions/firefox/openpath.xpi',
          expected: '/api/extensions/firefox/openpath.xpi',
        },
        '/api/extensions/chromium': {
          method: 'GET',
          path: '/api/extensions/chromium/updates.xml',
          expected: '/api/extensions/chromium/updates.xml',
        },
        '/api/enroll': {
          method: 'GET',
          path: '/api/enroll/cls_123',
          expected: '/api/enroll/cls_123',
        },
        '/api/requests/submit': {
          method: 'POST',
          path: '/api/requests/submit',
          expected: '/api/requests/submit',
        },
        '/api/requests/status': {
          method: 'GET',
          path: '/api/requests/status/req-1',
          expected: '/api/requests/status/req-1',
        },
        '/cp/api/requests/status': {
          method: 'GET',
          path: '/cp/api/requests/status/req-1',
          expected: '/api/requests/status/req-1',
        },
        '/api/agent/windows': {
          method: 'GET',
          path: '/api/agent/windows/manifest',
          expected: '/api/agent/windows/manifest',
        },
        '/api/agent/linux': {
          method: 'GET',
          path: '/api/agent/linux/manifest',
          expected: '/api/agent/linux/manifest',
        },
        '/api/machines/register': {
          method: 'POST',
          path: '/api/machines/register',
          expected: '/api/machines/register',
        },
        '/api/machines/client-config': {
          method: 'GET',
          path: '/api/machines/client-config',
          expected: '/api/machines/client-config',
        },
        '/api/machines/events': {
          method: 'GET',
          path: '/api/machines/events',
          expected: '/api/machines/events',
        },
        '/api/machines/decommission/ack': {
          method: 'POST',
          path: '/api/machines/decommission/ack',
          expected: '/api/machines/decommission/ack',
        },
        '/api/machines/app-requests': {
          method: 'POST',
          path: '/api/machines/app-requests',
          expected: '/api/machines/app-requests',
        },
        '/api/machines/app-requests/:id': {
          method: 'GET',
          path: '/api/machines/app-requests/appreq_123',
          expected: '/api/machines/app-requests/appreq_123',
        },
        '/w': {
          method: 'GET',
          path: '/w/token-123/whitelist.txt',
          expected: '/w/token-123/whitelist.txt',
        },
        '/trpc/healthReports.submit': {
          method: 'POST',
          path: '/trpc/healthReports.submit',
          expected: '/trpc/healthReports.submit',
        },
      };

      assert.deepEqual(
        Object.keys(samples).sort(),
        [...new Set(OPENPATH_PROXY_MANIFEST.proxyRoutes.map((route) => route.path))].sort()
      );

      for (const route of OPENPATH_PROXY_MANIFEST.proxyRoutes) {
        const sample =
          route.method === 'options'
            ? { method: 'OPTIONS', path: route.path, expected: route.path }
            : samples[route.path];
        assert.ok(sample, `missing sample for ${route.path}`);
        received = [];
        const response = await sendRaw(sample.method, sample.path, {
          ...(sample.method === 'POST'
            ? { headers: { 'Content-Type': 'application/json' }, body: '{}' }
            : {}),
        });
        assert.equal(response.status, 200, `${sample.method} ${sample.path}`);
        assert.equal(received.length, 1, `${sample.method} ${sample.path}`);
        assert.equal(received[0]?.method, sample.method, `${sample.method} ${sample.path}`);
        assert.equal(received[0]?.url, sample.expected, `${sample.method} ${sample.path}`);
      }
    });

    test('keeps notFoundRoutes answering 404 without reaching upstream', async () => {
      for (const route of OPENPATH_PROXY_MANIFEST.notFoundRoutes) {
        received = [];
        const response = await sendRaw('GET', route);
        assert.equal(response.status, 404, route);
        assert.deepEqual(received, [], route);
      }
    });
  }
);
