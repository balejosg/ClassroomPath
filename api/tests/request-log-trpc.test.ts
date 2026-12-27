import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { TRPCError } from '@trpc/server';
import { createExpressMiddleware } from '@trpc/server/adapters/express';
import express from 'express';
import { z } from 'zod';

import { logger } from '../src/lib/logger.js';
import { callOpenPathTrpc } from '../src/lib/openpath/trpc-client.js';
import { assignRequestId } from '../src/lib/request-id.js';
import { refusal } from '../src/lib/trpc-errors.js';
import { createContext } from '../src/trpc/context.js';
import { logTrpcError, protectedProcedure, publicProcedure, router } from '../src/trpc/trpc.js';
import { captureLogLines, linesOf, type LogLine } from './helpers/log-capture.js';

const testRouter = router({
  ok: publicProcedure.query(() => 'ok'),
  refused: publicProcedure.query(() => {
    throw refusal('CONFLICT', 'Pending request exists for this domain', 'request_already_pending');
  }),
  plain: publicProcedure.query(() => {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Bad value from someone@example.org' });
  }),
  private: protectedProcedure.query(() => 'ok'),
  broken: publicProcedure.query(() => {
    throw new TypeError('broke on someone@example.org');
  }),
  upstream: publicProcedure.input(z.string()).query(({ input }) =>
    callOpenPathTrpc({
      procedure: input,
      method: 'GET',
      defaultErrorCode: 'BAD_REQUEST',
      upstreamFailureMessage: 'Upstream said no',
      unavailableMessage: 'Upstream unavailable',
    })
  ),
});

// Stands for OpenPath.
const upstreamApp = express();
upstreamApp.get('/trpc/auth.me', (req, res) => {
  const who = String(req.headers.authorization).replace('Bearer ', '');
  if (who === 'stranger') {
    res.status(401).json({ error: { message: 'Invalid token' } });
    return;
  }
  const roles = who === 'nobody' ? [] : [{ role: who, groupIds: [] }];
  res.json({
    result: { data: { user: { id: `id-${who}`, email: 'a@example.org', name: 'A', roles } } },
  });
});
upstreamApp.get('/trpc/taken', (_req, res) => {
  res.status(409).json({ error: { message: 'Already taken' } });
});
upstreamApp.get('/trpc/failing', (_req, res) => {
  res.status(502).json({ error: { message: 'Bad gateway' } });
});
upstreamApp.get('/trpc/garbled', (_req, res) => {
  res.type('text/plain').send('<html>');
});

interface Answer {
  status: number;
  body: string;
  output: string;
  line: LogLine;
}

await describe('gateway tRPC on the request line', { concurrency: false }, async () => {
  const servers: Server[] = [];
  const previousUpstream = process.env.OPENPATH_API_URL;
  let base = '';

  async function listen(server: Server): Promise<string> {
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  }

  before(async () => {
    process.env.OPENPATH_API_URL = await listen(createServer(upstreamApp));
    const app = express();
    app.use(assignRequestId);
    app.use(logger.requestMiddleware);
    app.use(
      '/cp/trpc',
      createExpressMiddleware({
        router: testRouter,
        createContext,
        onError({ path, ctx, error }) {
          logTrpcError({ path, ctx, error, procedures: testRouter._def.procedures });
        },
      })
    );
    base = await listen(createServer(app));
  });

  after(() => {
    if (previousUpstream === undefined) delete process.env.OPENPATH_API_URL;
    else process.env.OPENPATH_API_URL = previousUpstream;
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  });

  async function call(procedures: string, token?: string): Promise<Answer> {
    let status = 0;
    let body = '';
    const output = await captureLogLines(async () => {
      const response = await fetch(`${base}/cp/trpc/${procedures}`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      status = response.status;
      body = await response.text();
      await delay(50);
    });
    const lines = linesOf(output, 'HTTP request completed');
    assert.equal(lines.length, 1, output);
    return { status, body, output, line: lines[0] as LogLine };
  }

  const upstream = (procedure: string): Promise<Answer> =>
    call(`upstream?input=${encodeURIComponent(JSON.stringify(procedure))}`);

  await test('records each call of a batch in order, with the reason of a refusal', async () => {
    const { line, output } = await call('refused,ok,nope.nothing?batch=1&input=%7B%7D');

    assert.equal(line['http.route'], '/cp/trpc/:procedure');
    assert.equal(line['trpc.procedures'], 'refused,ok,unknown');
    assert.equal(line['trpc.result_codes'], 'CONFLICT,OK,NOT_FOUND');
    assert.equal(line['openpath.result.reason'], 'request_already_pending');
    assert.equal(linesOf(output, 'tRPC request failed').length, 1); // only the unknown one
  });

  await test('tells a refusal that has a reason on the request line alone', async () => {
    const { line, output } = await call('refused');

    assert.equal(line.level, 'warn');
    assert.equal(line['openpath.result.reason'], 'request_already_pending');
    assert.equal(linesOf(output, 'tRPC request failed').length, 0);
  });

  await test('keeps the text of a refusal without a reason in a local line', async () => {
    const { line, output } = await call('plain');

    assert.equal(line['openpath.result.reason'], undefined);
    const [local] = linesOf(output, 'tRPC request failed') as [LogLine];
    assert.equal(local.level, 'warn');
    assert.equal(local.requestId, line.requestId);
    assert.equal(local.error, 'Bad value from [REDACTED]');
    assert.equal(local.stack, undefined);
  });

  await test('says why a signed-out caller was refused, with no extra line', async () => {
    const signedOut = await call('private');
    assert.equal(signedOut.line['openpath.result.reason'], 'not_signed_in');

    const rejected = await call('private', 'stranger');
    assert.equal(rejected.status, 401);
    assert.equal(rejected.line['openpath.result.reason'], 'upstream_refused');
    assert.equal(linesOf(rejected.output, 'tRPC request failed').length, 0);
  });

  await test('gives a server error its origin, its text in local fields only', async () => {
    const { line, output } = await call('broken');

    assert.equal(line.level, 'error');
    assert.equal(line['error.type'], 'TypeError');
    assert.equal(line['code.file.path'], 'api/tests/request-log-trpc.test.ts');
    const [local] = linesOf(output, 'tRPC request failed') as [LogLine];
    assert.equal(local.level, 'error');
    assert.equal(local['code.line.number'], line['code.line.number']);
    assert.match(String(local.stack), /broke on \[REDACTED\]/u);
    assert.doesNotMatch(output, /someone@example\.org/u);
  });

  await test('names only teachers and administrators', async () => {
    const teacher = await call('private', 'teacher');
    assert.equal(teacher.line['user.id'], 'id-teacher');
    assert.equal(teacher.line['user.role'], 'teacher');
    assert.equal((await call('private', 'admin')).line['user.role'], 'admin');

    const other = await call('private', 'nobody');
    assert.equal(other.status, 200);
    assert.equal(other.line['user.id'], undefined);
    assert.equal(other.line['user.role'], undefined);
  });

  await test('tells an OpenPath refusal from an OpenPath failure', async () => {
    const refused = await upstream('taken');
    assert.match(refused.body, /"message":"Already taken"/u);
    assert.match(refused.body, /"code":"CONFLICT"/u);
    assert.equal(refused.line['openpath.result.reason'], 'upstream_refused');

    for (const procedure of ['failing', 'garbled']) {
      const failed = await upstream(procedure);
      assert.equal(failed.line['openpath.result.reason'], 'upstream_unavailable', procedure);
    }
  });
});
