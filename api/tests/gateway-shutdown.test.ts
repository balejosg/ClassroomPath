import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import {
  Agent,
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { getAvailablePort, waitForHealth } from './test-utils.js';

const tsx = import.meta.resolve('tsx');
const serverEntry = fileURLToPath(new URL('../src/server.ts', import.meta.url));
const timeoutChildEntry = fileURLToPath(
  new URL('./helpers/gateway-shutdown-child.ts', import.meta.url)
);

interface FakeOpenPath {
  url: string;
  waitForSlowRequest: Promise<void>;
  writeEventStream: (chunk: string) => void;
  close: () => Promise<void>;
}

async function startFakeOpenPath(options: { slowDelayMs?: number } = {}): Promise<FakeOpenPath> {
  let slowRequestStarted!: () => void;
  const waitForSlowRequest = new Promise<void>((resolve) => {
    slowRequestStarted = resolve;
  });
  const eventStreams: ServerResponse[] = [];

  const server = createServer((req, res) => {
    if (req.url?.startsWith('/api/config')) {
      slowRequestStarted();
      setTimeout(() => {
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('slow-complete');
      }, options.slowDelayMs ?? 1_000);
      return;
    }

    if (req.url?.startsWith('/api/machines/events')) {
      res.on('error', () => undefined);
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      });
      res.write('data: hello\n\n');
      eventStreams.push(res);
      res.on('close', () => {
        const index = eventStreams.indexOf(res);
        if (index >= 0) eventStreams.splice(index, 1);
      });
      return;
    }

    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${String(port)}`,
    waitForSlowRequest,
    writeEventStream(chunk: string): void {
      for (const stream of [...eventStreams]) {
        if (stream.writableEnded || stream.destroyed) continue;
        try {
          stream.write(chunk);
        } catch {
          // The gateway may already have closed its side of the connection.
        }
      }
    },
    async close(): Promise<void> {
      for (const stream of eventStreams) stream.destroy();
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}

interface ChildOutput {
  text: () => string;
  waitFor: (pattern: RegExp, timeoutMs?: number) => Promise<void>;
}

function watchOutput(child: ChildProcess): ChildOutput {
  let text = '';
  const observers = new Set<() => void>();

  const record = (chunk: string | Buffer): void => {
    text += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    for (const observer of [...observers]) observer();
  };
  child.stdout?.setEncoding('utf8').on('data', record);
  child.stderr?.setEncoding('utf8').on('data', record);

  return {
    text: () => text,
    waitFor(pattern: RegExp, timeoutMs = 10_000): Promise<void> {
      if (pattern.test(text)) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const check = (): void => {
          if (!pattern.test(text)) return;
          clearTimeout(timer);
          observers.delete(check);
          resolve();
        };
        const timer = setTimeout(() => {
          observers.delete(check);
          reject(new Error(`Timed out waiting for ${String(pattern)} in output:\n${text}`));
        }, timeoutMs);
        observers.add(check);
      });
    },
  };
}

interface ExitResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<ExitResult> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }

  return new Promise<ExitResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for process exit after ${String(timeoutMs)}ms`));
    }, timeoutMs);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${String(timeoutMs)}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface RunningGateway {
  child: ChildProcess;
  folder: string;
  baseUrl: string;
  output: ChildOutput;
  cleanup: () => Promise<void>;
}

function gatewayEnv(upstreamUrl: string, port: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    CP_PORT: String(port),
    OPENPATH_API_URL: upstreamUrl,
    DATABASE_URL: 'postgresql://127.0.0.1:1/openpath',
    JWT_SECRET: 'gateway-shutdown-test-secret',
    PUBLIC_URL: 'https://gateway.example.invalid',
    CORS_ORIGINS: 'https://gateway.example.invalid',
    CP_PLATFORM_ADMIN_EMAILS: 'admin@example.invalid',
    CP_BILLING_MODE: 'manual_only',
    CP_ALLOW_SELF_SERVICE_ORGS: 'false',
    CP_SERVE_SPA: 'false',
    LOG_LEVEL: 'info',
  };
  delete env.VAPID_PUBLIC_KEY;
  delete env.VAPID_PRIVATE_KEY;
  delete env.VAPID_CONTACT;
  delete env.VAPID_SUBJECT;
  delete env.CP_REQUIRE_PUSH_NOTIFICATIONS;
  return env;
}

async function startGatewayChild(upstreamUrl: string): Promise<RunningGateway> {
  const folder = await mkdtemp(path.join(tmpdir(), 'classroompath-gateway-shutdown-'));
  const port = await getAvailablePort();
  const baseUrl = `http://127.0.0.1:${String(port)}`;
  const child = spawn(process.execPath, ['--import', tsx, serverEntry], {
    cwd: folder,
    env: gatewayEnv(upstreamUrl, port),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = watchOutput(child);

  const cleanup = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await waitForExit(child, 1_000).catch(() => undefined);
    }
    await rm(folder, { recursive: true, force: true });
  };

  try {
    await waitForHealth(baseUrl, { timeoutMs: 30_000, intervalMs: 25 });
  } catch (error) {
    await cleanup();
    throw new Error(
      `Gateway did not become healthy: ${error instanceof Error ? error.message : String(error)}\n${output.text()}`
    );
  }

  return { child, folder, baseUrl, output, cleanup };
}

function openKeepAliveSocket(url: string, agent: Agent): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const request = httpRequest(url, { agent }, (response) => {
      const socket = request.socket;
      response.resume();
      response.on('end', () => resolve(socket));
    });
    request.on('error', reject);
    request.end();
  });
}

function waitForSocketClose(socket: Socket, timeoutMs: number): Promise<void> {
  if (socket.destroyed) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const finish = (): void => {
      clearTimeout(timer);
      socket.off('close', finish);
      socket.off('error', finish);
      resolve();
    };
    const timer = setTimeout(() => {
      socket.off('close', finish);
      socket.off('error', finish);
      socket.destroy();
      reject(new Error(`Timed out waiting for idle socket close after ${String(timeoutMs)}ms`));
    }, timeoutMs);
    socket.once('close', finish);
    socket.once('error', finish);
  });
}

interface EventStreamClient {
  firstData: Promise<string>;
  ended: Promise<number>;
  destroy: () => void;
}

async function openEventStream(url: string): Promise<EventStreamClient> {
  const request = httpRequest(url, { headers: { accept: 'text/event-stream' } });
  request.on('error', () => undefined);
  request.end();
  const [response] = (await once(request, 'response')) as [IncomingMessage];

  let body = '';
  let firstResolve!: (value: string) => void;
  const firstData = new Promise<string>((resolve) => {
    firstResolve = resolve;
  });
  let endedResolve!: (at: number) => void;
  const ended = new Promise<number>((resolve) => {
    endedResolve = resolve;
  });

  response.setEncoding('utf8');
  response.on('error', () => undefined);
  response.on('data', (chunk: string) => {
    body += chunk;
    if (body.includes('data:')) firstResolve(body);
  });
  response.on('end', () => endedResolve(performance.now()));

  await withTimeout(firstData, 10_000, 'first event stream chunk');
  return {
    firstData,
    ended,
    destroy: () => {
      request.destroy();
      response.destroy();
    },
  };
}

interface LogLine {
  message?: unknown;
  level?: unknown;
  [key: string]: unknown;
}

async function readCombinedLog(folder: string): Promise<LogLine[]> {
  const logs = path.join(folder, 'logs');
  const files = (await readdir(logs)).filter((name) => /^combined.*\.log$/u.test(name));
  const lines: LogLine[] = [];
  for (const file of files) {
    const raw = await readFile(path.join(logs, file), 'utf8');
    for (const line of raw.split('\n')) {
      if (line.trim().length > 0) lines.push(JSON.parse(line) as LogLine);
    }
  }
  return lines;
}

const timeoutChildEnv = (timeoutMs: number): NodeJS.ProcessEnv => ({
  ...gatewayEnv('http://127.0.0.1:1', 0),
  TEST_SHUTDOWN_TIMEOUT_MS: String(timeoutMs),
  LOG_LEVEL: 'info',
});

await describe('gateway graceful shutdown', { concurrency: false }, async () => {
  await test('finishes in-flight requests, ends event streams, closes idle connections and exits 0', async () => {
    const fake = await startFakeOpenPath({ slowDelayMs: 1_500 });
    const gateway = await startGatewayChild(fake.url);
    const idleAgent = new Agent({
      keepAlive: true,
      maxSockets: 1,
    });
    let stream: EventStreamClient | undefined;

    try {
      const idleSocket = await openKeepAliveSocket(`${gateway.baseUrl}/cp/health`, idleAgent);
      assert.equal(idleSocket.destroyed, false);

      let slowFinishedAt = 0;
      const slowResponse = fetch(`${gateway.baseUrl}/api/config?slow=1`).then(async (response) => {
        const result = {
          status: response.status,
          body: await response.text(),
          connection: response.headers.get('connection'),
        };
        slowFinishedAt = performance.now();
        return result;
      });
      await withTimeout(fake.waitForSlowRequest, 10_000, 'slow upstream request');

      stream = await openEventStream(`${gateway.baseUrl}/api/machines/events`);

      const exitPromise = waitForExit(gateway.child, 7_000);
      const signalAt = performance.now();
      gateway.child.kill('SIGTERM');

      await waitForSocketClose(idleSocket, 5_000);
      await assert.rejects(fetch(`${gateway.baseUrl}/cp/health`));

      const streamEndedAt = await withTimeout(stream.ended, 5_000, 'event stream end');

      const slow = await slowResponse;
      assert.ok(
        streamEndedAt < slowFinishedAt,
        `event stream ended at ${String(streamEndedAt)}ms, slow request at ${String(slowFinishedAt)}ms`
      );
      assert.deepEqual(slow, {
        status: 200,
        body: 'slow-complete',
        connection: 'close',
      });

      const exit = await exitPromise;
      const exitElapsedMs = performance.now() - signalAt;
      assert.equal(exit.code, 0);
      assert.equal(exit.signal, null);
      assert.ok(exitElapsedMs < 7_000, `gateway exited after ${String(exitElapsedMs)}ms`);

      const lines = await readCombinedLog(gateway.folder);
      const requestLines = lines.filter((line) => line.message === 'HTTP request completed');
      const slowLine = requestLines.find((line) => line['http.route'] === '/api/config');
      assert.ok(slowLine, JSON.stringify(lines));
      assert.equal(slowLine['http.response.status_code'], 200);
      assert.equal(slowLine.aborted, false);

      const streamLine = requestLines.find((line) => line['http.route'] === '/api/machines/events');
      assert.ok(streamLine, JSON.stringify(lines));
      assert.equal(streamLine['openpath.sse.close_reason'], 'server_closed');
    } finally {
      stream?.destroy();
      idleAgent.destroy();
      await fake.close();
      await gateway.cleanup();
    }
  });

  await test('exits 1 at the injected deadline and ignores a second signal', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'classroompath-gateway-timeout-'));
    const timeoutMs = 700;
    const child = spawn(process.execPath, ['--import', tsx, timeoutChildEntry], {
      cwd: folder,
      env: timeoutChildEnv(timeoutMs),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output = watchOutput(child);
    const cleanup = async (): Promise<void> => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await waitForExit(child, 1_000).catch(() => undefined);
      }
      await rm(folder, { recursive: true, force: true });
    };

    let hangRequest: ReturnType<typeof httpRequest> | undefined;
    let secondSignal: NodeJS.Timeout | undefined;
    try {
      await output.waitFor(/READY \d+/u, 30_000);
      const port = /READY (\d+)/u.exec(output.text())?.[1];
      assert.ok(port);

      hangRequest = httpRequest(`http://127.0.0.1:${port}/hang`);
      hangRequest.on('error', () => undefined);
      hangRequest.end();
      await output.waitFor(/HANGING/u);

      const exitPromise = waitForExit(child, 10_000);
      const signalAt = performance.now();
      child.kill('SIGTERM');
      secondSignal = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      }, 250);

      const exit = await exitPromise;
      const elapsedMs = performance.now() - signalAt;
      assert.equal(exit.code, 1);
      assert.equal(exit.signal, null);
      assert.ok(
        elapsedMs >= timeoutMs - 150,
        `gateway exited too early after ${String(elapsedMs)}ms`
      );

      const logLines = output
        .text()
        .split('\n')
        .filter((line) => line.trim().startsWith('{'))
        .map((line) => JSON.parse(line) as LogLine);
      assert.equal(
        logLines.filter((line) => line.message === 'Graceful shutdown timed out').length,
        1,
        output.text()
      );
      assert.equal(
        logLines.filter((line) => line.message === 'Graceful shutdown started').length,
        1,
        output.text()
      );
    } finally {
      if (secondSignal) clearTimeout(secondSignal);
      hangRequest?.destroy();
      await cleanup();
    }
  });

  await test('handles event stream data arriving after shutdown without an unhandled error', async () => {
    const fake = await startFakeOpenPath();
    const gateway = await startGatewayChild(fake.url);
    let stream: EventStreamClient | undefined;

    try {
      stream = await openEventStream(`${gateway.baseUrl}/api/machines/events`);
      const exitPromise = waitForExit(gateway.child, 7_000);
      gateway.child.kill('SIGTERM');

      fake.writeEventStream('data: late-after-signal\n\n');
      await withTimeout(stream.ended, 5_000, 'event stream end');
      fake.writeEventStream('data: late-after-end\n\n');

      const exit = await exitPromise;
      assert.equal(exit.code, 0);
      assert.equal(exit.signal, null);
      assert.doesNotMatch(gateway.output.text(), /Uncaught exception|Unhandled rejection/u);

      const lines = await readCombinedLog(gateway.folder);
      assert.equal(
        lines.filter(
          (line) => line.message === 'Uncaught exception' || line.message === 'Unhandled rejection'
        ).length,
        0,
        JSON.stringify(lines)
      );
    } finally {
      stream?.destroy();
      await fake.close();
      await gateway.cleanup();
    }
  });
});
