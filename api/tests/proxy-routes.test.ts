import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { RequestHandler } from 'express';
import express from 'express';
import { createServer, request, type Server } from 'node:http';
import { dirname, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { composeGatewayApp } from '../src/lib/gateway/compose-gateway.ts';
import { registerGatewayProxyRoutes } from '../src/lib/gateway/proxy-routes.ts';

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
