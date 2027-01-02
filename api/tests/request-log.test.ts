import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express, { type RequestHandler } from 'express';

import { composeGatewayApp } from '../src/lib/gateway/compose-gateway.js';
import {
  createGatewayRateLimitRules,
  createRateLimitMiddleware,
} from '../src/lib/gateway-rate-limits.js';
import { captureLogLines, linesOf, requestLines, type LogLine } from './helpers/log-capture.js';

const ORIGIN = 'http://127.0.0.1:4173';
const SECRET_TOKEN = 'secretmachinetoken';

async function listen(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

function close(server: Server): void {
  server.closeAllConnections();
  server.close();
}

// Stands for OpenPath.
const upstreamApp = express();
upstreamApp.get('/w/:token/whitelist.txt', (_req, res) => {
  res.type('text/plain').send('example.org\n');
});
upstreamApp.get('/api/machines/events', (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: hello\n\n');
  if (req.query.end === 'server') setTimeout(() => res.end(), 30);
});
upstreamApp.get('/api/config', (req, res) => {
  if (req.query.mode === 'hang') return;
  res.status(503).json({ error: 'down for maintenance' });
});

let upstream: Server;
let upstreamUrl = '';
const gateways: Server[] = [];
let spaPath = '';

const fail: RequestHandler = (_req, _res, next) => {
  next(new TypeError('cannot read someone@example.org'));
};
const noContent: RequestHandler = (_req, res) => {
  res.status(204).end();
};

async function startGateway(
  options: { target?: string; rateLimit?: RequestHandler; serveSpa?: boolean } = {}
): Promise<string> {
  const server = createServer(
    composeGatewayApp({
      app: express(),
      corsOrigins: [ORIGIN],
      publicOrigin: ORIGIN,
      rateLimitMiddleware: options.rateLimit ?? null,
      openPathApiTarget: options.target ?? upstreamUrl,
      getGatewayReadiness: () =>
        Promise.resolve({
          ready: true,
          upstreamAvailable: true,
          databaseConnected: true,
          databaseSchemaReady: true,
          missingTables: [],
          offlineInstallerReady: true,
          offlineInstallerCode: 'OK',
        }),
      jsonBodyLimit: '1kb',
      trpcMiddleware: noContent,
      stripeWebhookHandler: fail,
      notificationApproveDomainRequestHandler: noContent,
      clientCanaryManualBillingApprovalHandler: noContent,
      clientCanaryGroupDiagnosticsHandler: noContent,
      clientCanaryFleetHealthHandler: noContent,
      clientCanaryCleanupHandler: noContent,
      serveSpa: options.serveSpa ?? false,
      reactSpaPath: spaPath,
    })
  );
  gateways.push(server);
  return listen(server);
}

async function onlyLine(run: () => Promise<unknown>): Promise<LogLine> {
  const lines = await requestLines(run);
  assert.equal(lines.length, 1, JSON.stringify(lines));
  return lines[0] as LogLine;
}

async function read(url: string, init?: RequestInit): Promise<{ status: number; body: string }> {
  const response = await fetch(url, init);
  return { status: response.status, body: await response.text() };
}

/** Sends a request and drops the connection after `ready` settles. */
async function abandon(
  url: string,
  ready: (request: ReturnType<typeof httpRequest>) => Promise<unknown>
): Promise<void> {
  const request = httpRequest(url);
  request.on('error', () => undefined);
  request.end();
  await ready(request);
  request.destroy();
}

const noCallerIds = (line: LogLine): void => {
  for (const key of ['openpath.machine.id', 'openpath.classroom.id', 'openpath.group.id']) {
    assert.equal(line[key], undefined, key);
  }
};

await describe('gateway request line', { concurrency: false }, async () => {
  let gateway = '';

  before(async () => {
    spaPath = await mkdtemp(path.join(tmpdir(), 'classroompath-spa-'));
    await writeFile(path.join(spaPath, 'index.html'), '<!doctype html><title>shell</title>');
    await writeFile(path.join(spaPath, 'app.js'), 'export {};');
    upstream = createServer(upstreamApp);
    upstreamUrl = await listen(upstream);
    gateway = await startGateway();
  });

  after(async () => {
    for (const server of [...gateways, upstream]) close(server);
    await rm(spaPath, { recursive: true, force: true });
  });

  await test('names a proxied delivery by the rule of the proxy, without its token', async () => {
    let requestId: string | null = null;
    const output = await captureLogLines(async () => {
      const response = await fetch(`${gateway}/w/${SECRET_TOKEN}/whitelist.txt`);
      requestId = response.headers.get('x-request-id');
      assert.equal(await response.text(), 'example.org\n');
      await delay(50);
    });

    const lines = linesOf(output, 'HTTP request completed');
    assert.equal(lines.length, 1);
    const [line] = lines as [LogLine];
    assert.equal(line.level, 'info');
    assert.equal(line.requestId, requestId);
    assert.equal(line['http.request.method'], 'GET');
    assert.equal(line['http.route'], '/w');
    assert.equal(line['http.response.status_code'], 200);
    assert.equal(line.aborted, false);
    assert.equal(typeof line.durationMs, 'number');
    assert.equal(line.path, '/w/[REDACTED]/whitelist.txt');
    assert.equal(line['service.name'], 'classroompath-gateway');
    assert.equal(typeof line['service.version'], 'string');
    noCallerIds(line);
    assert.doesNotMatch(output, new RegExp(SECRET_TOKEN, 'u'));
  });

  await test('says which side closed a proxied event stream', async () => {
    const byServer = await onlyLine(() => read(`${gateway}/api/machines/events?end=server`));
    assert.equal(byServer['openpath.sse.close_reason'], 'server_closed');

    const byClient = await onlyLine(() =>
      abandon(`${gateway}/api/machines/events`, async (request) => {
        const [response] = (await once(request, 'response')) as [IncomingMessage];
        await once(response, 'data');
      })
    );
    assert.equal(byClient['openpath.sse.close_reason'], 'client_closed');

    for (const line of [byServer, byClient]) {
      assert.equal(line.level, 'info');
      assert.equal(line.aborted, false);
      assert.equal(line.slow, undefined);
      assert.equal(line['http.route'], '/api/machines/events');
      assert.equal(line['openpath.result.reason'], undefined);
    }
  });

  await test('marks a request the client abandoned', async () => {
    const line = await onlyLine(() => abandon(`${gateway}/api/config?mode=hang`, () => delay(100)));

    assert.equal(line.aborted, true);
    assert.equal(line.level, 'warn');
    assert.equal(line['http.route'], '/api/config');
  });

  await test('gives upstream_unavailable for a 5xx of OpenPath, answer unchanged', async () => {
    let answer = { status: 0, body: '' };
    const line = await onlyLine(async () => {
      answer = await read(`${gateway}/api/config`);
    });

    assert.deepEqual(answer, { status: 503, body: '{"error":"down for maintenance"}' });
    assert.equal(line['openpath.result.reason'], 'upstream_unavailable');
    assert.equal(line.level, 'error');
  });

  await test('gives upstream_unavailable when OpenPath is down, answer unchanged', async () => {
    const stopped = createServer();
    const target = await listen(stopped);
    stopped.close();
    const orphan = await startGateway({ target });

    let answer = { status: 0, body: '' };
    const output = await captureLogLines(async () => {
      answer = await read(`${orphan}/api/config`);
      await delay(50);
    });

    assert.equal(answer.status, 504);
    assert.match(answer.body, /^Error occurred while trying to proxy: /u);
    const lines = linesOf(output, 'HTTP request completed');
    assert.equal(lines.length, 1);
    const [line] = lines as [LogLine];
    assert.equal(line['openpath.result.reason'], 'upstream_unavailable');
    assert.equal(line['error.type'], 'ECONNREFUSED');
    assert.equal(line['http.route'], '/api/config');
    assert.equal(line.level, 'error');
    const [failure] = linesOf(output, 'Proxied request failed');
    assert.equal(failure?.requestId, line.requestId);
  });

  await test('keeps health checks at debug and names what no route answered', async () => {
    const health = await onlyLine(() => read(`${gateway}/cp/health`));
    assert.equal(health.level, 'debug');
    assert.equal(health['http.route'], '/cp/health');

    const ready = await onlyLine(() => read(`${gateway}/cp/ready`));
    assert.equal(ready.level, 'debug');

    const missing = await onlyLine(() => read(`${gateway}/nowhere/at/all`));
    assert.equal(missing['http.route'], 'unmatched');
    assert.equal(missing['http.response.status_code'], 404);
    assert.equal(missing.level, 'warn');

    const blocked = await onlyLine(() => read(`${gateway}/trpc/groups.list`));
    assert.equal(blocked['http.route'], 'unmatched');
    assert.equal(blocked['http.response.status_code'], 403);

    const trpc = await onlyLine(() => read(`${gateway}/cp/trpc/classrooms.list`));
    assert.equal(trpc['http.route'], '/cp/trpc/:procedure');
  });

  await test('names static files and the SPA without their paths', async () => {
    const spa = await startGateway({ serveSpa: true });

    assert.equal((await onlyLine(() => read(`${spa}/app.js`)))['http.route'], 'static');
    assert.equal((await onlyLine(() => read(`${spa}/classrooms/abc`)))['http.route'], 'static');
    assert.equal((await onlyLine(() => read(`${spa}/`)))['http.route'], 'static');
    assert.equal((await onlyLine(() => read(`${spa}/cp/nothing`)))['http.route'], 'unmatched');
  });

  await test('writes one line for a refusal made before any route', async () => {
    const csrf = await onlyLine(() =>
      read(`${gateway}/cp/trpc/x`, {
        method: 'POST',
        headers: { cookie: 'cp_access_token=abc', origin: 'http://elsewhere.example' },
      })
    );
    assert.equal(csrf['http.response.status_code'], 403);
    assert.equal(csrf['http.route'], 'unmatched');

    const post = (body: string): Promise<unknown> =>
      read(`${gateway}/cp/notification-actions/domain-request/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });

    let malformedAnswer = { status: 0, body: '' };
    const malformedOutput = await captureLogLines(async () => {
      malformedAnswer = await post('{"a":');
      await delay(50);
    });
    const malformedLines = linesOf(malformedOutput, 'HTTP request completed');
    assert.equal(malformedLines.length, 1);
    const [malformed] = malformedLines as [LogLine];
    assert.equal(malformedAnswer.status, 400);
    assert.equal(malformed['http.route'], 'unmatched');
    assert.equal(malformed['http.response.status_code'], 400);
    assert.equal(malformed.level, 'warn');
    assert.equal(malformed['error.type'], undefined);
    assert.equal(linesOf(malformedOutput, 'Unhandled gateway error').length, 0);
    assert.equal(linesOf(malformedOutput, 'Rejected unreadable request').length, 1);

    const tooLarge = await onlyLine(() => post(JSON.stringify({ a: 'x'.repeat(5000) })));
    assert.equal(tooLarge['http.response.status_code'], 413);
    assert.equal(tooLarge['http.route'], 'unmatched');
    assert.equal(tooLarge.level, 'warn');
  });

  await test('says where a server error came from, its text in local fields only', async () => {
    let answer = { status: 0, body: '' };
    const output = await captureLogLines(async () => {
      answer = await read(`${gateway}/cp/stripe/webhook`, { method: 'POST' });
      await delay(50);
    });

    assert.equal(answer.status, 500);
    const [line] = linesOf(output, 'HTTP request completed') as [LogLine];
    assert.equal(line.level, 'error');
    assert.equal(line['http.route'], '/cp/stripe/webhook');
    assert.equal(line['error.type'], 'TypeError');
    assert.equal(line['code.file.path'], 'api/tests/request-log.test.ts');
    assert.equal(typeof line['code.line.number'], 'number');
    const [failure] = linesOf(output, 'Unhandled gateway error') as [LogLine];
    assert.equal(failure.requestId, line.requestId);
    assert.match(String(failure.stack), /cannot read \[REDACTED\]/u);
    assert.doesNotMatch(output, /someone@example\.org/u);
  });

  await test('annotates a 429 and leaves its answer as it was', async () => {
    const limited = await startGateway({
      rateLimit: createRateLimitMiddleware(
        createGatewayRateLimitRules({
          agentDeliveryRateLimitMax: 1,
          agentDeliveryRateLimitWindowMs: 60_000,
          authRateLimitMax: 100,
          authRateLimitWindowMs: 60_000,
          globalRateLimitMax: 100,
          globalRateLimitWindowMs: 60_000,
          onboardingRateLimitMax: 100,
          onboardingRateLimitWindowMs: 60_000,
        })
      ),
    });
    await read(`${limited}/api/agent/linux/latest.json`);

    let status = 0;
    let body = '';
    let headers = new Headers();
    const line = await onlyLine(async () => {
      const response = await fetch(`${limited}/api/agent/linux/latest.json`);
      status = response.status;
      headers = response.headers;
      body = await response.text();
    });

    const requestId = headers.get('x-request-id') ?? '';
    const { retryAfterMs } = (JSON.parse(body) as { error: { data: { retryAfterMs: number } } })
      .error.data;
    assert.equal(status, 429);
    assert.equal(
      body,
      `{"error":{"message":"Too many requests","code":"TOO_MANY_REQUESTS","data":{"code":"TOO_MANY_REQUESTS","bucket":"agentDelivery","requestId":"${requestId}","retryAfterMs":${String(retryAfterMs)}}}}`
    );
    assert.equal(headers.get('retry-after'), '60');
    assert.equal(headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(headers.get('x-ratelimit-limit'), null);
    assert.equal(line.level, 'warn');
    assert.equal(line['http.route'], 'unmatched');
    assert.equal(line['openpath.result.reason'], 'rate_limited');
    assert.equal(line['openpath.rate_limit.bucket'], 'agent_delivery');
    assert.equal(line['openpath.rate_limit.limit'], 1);
    assert.equal(line['openpath.rate_limit.target'], 'machine');
    assert.equal(line['openpath.rate_limit.key_type'], 'ip');
  });
});
