import type { Server, ServerResponse } from 'node:http';

export const SHUTDOWN_TIMEOUT_MS = 8_000;
const LOG_FLUSH_TIMEOUT_MS = 1_000;

export interface GracefulShutdownLogger {
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  flush: () => Promise<void>;
}

export interface GracefulShutdownOptions {
  server: Server;
  closePool: () => Promise<void>;
  logger: GracefulShutdownLogger;
  exitProcess: (code: number) => void;
  timeoutMs?: number;
  processApi?: Pick<NodeJS.Process, 'on'>;
  onShutdown?: () => void | Promise<void>;
}

export interface GracefulShutdownController {
  shutdown: () => void;
}

function isEventStream(res: ServerResponse): boolean {
  const contentType = res.getHeader('content-type');
  return (
    typeof contentType === 'string' && contentType.toLowerCase().startsWith('text/event-stream')
  );
}

function endEventStream(res: ServerResponse): void {
  // Late chunks from the proxy may arrive after the response has ended.
  res.on('error', () => undefined);
  if (res.writableEnded) return;
  try {
    res.end();
  } catch {
    // The client may have closed the connection at the same time.
  }
}

function markConnectionClose(res: ServerResponse): void {
  if (res.headersSent || res.writableEnded) return;
  try {
    res.setHeader('Connection', 'close');
  } catch {
    // Headers became immutable between the check and the write.
  }
}

function waitForResponseDone(res: ServerResponse): Promise<void> {
  if (res.writableFinished || res.destroyed) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = (): void => {
      res.off('finish', done);
      res.off('close', done);
      resolve();
    };
    res.once('finish', done);
    res.once('close', done);
  });
}

async function flushLogs(logger: GracefulShutdownLogger): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    let flushPromise: Promise<void>;
    try {
      flushPromise = Promise.resolve(logger.flush());
    } catch {
      return;
    }
    await Promise.race([
      flushPromise.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, LOG_FLUSH_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function installGracefulShutdown(
  options: GracefulShutdownOptions
): GracefulShutdownController {
  const { server, closePool, logger, exitProcess, timeoutMs = SHUTDOWN_TIMEOUT_MS } = options;
  const processApi = options.processApi ?? process;
  const activeResponses = new Set<ServerResponse>();
  let shuttingDown = false;
  let exited = false;

  server.prependListener('request', (_req, res) => {
    activeResponses.add(res);
    const remove = (): void => {
      if (!activeResponses.delete(res)) return;
      if (shuttingDown) setImmediate(() => server.closeIdleConnections());
    };
    res.once('finish', remove);
    res.once('close', remove);
    res.on('pipe', () => {
      if (!shuttingDown || res.writableEnded) return;
      if (isEventStream(res)) {
        endEventStream(res);
      } else {
        markConnectionClose(res);
      }
    });
    if (shuttingDown) {
      if (isEventStream(res)) {
        endEventStream(res);
      } else {
        markConnectionClose(res);
      }
    }
  });

  async function drainActiveResponses(): Promise<void> {
    while (activeResponses.size > 0) {
      const pending = [...activeResponses];
      await Promise.all(pending.map((res) => waitForResponseDone(res)));
    }
  }

  function forceCloseRemaining(): void {
    for (const res of activeResponses) {
      res.on('error', () => undefined);
      try {
        res.destroy();
      } catch {
        // The response is already gone.
      }
    }
    activeResponses.clear();
    try {
      server.closeAllConnections();
    } catch {
      // The server is already closed.
    }
  }

  async function exitAfterFlush(code: number): Promise<void> {
    if (exited) return;
    exited = true;
    await flushLogs(logger);
    exitProcess(code);
  }

  function shutdown(): void {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Graceful shutdown started');

    try {
      server.close();
    } catch {
      // A server that is not listening has nothing to stop accepting.
    }
    server.closeIdleConnections();

    for (const res of [...activeResponses]) {
      if (isEventStream(res)) {
        endEventStream(res);
      } else {
        markConnectionClose(res);
      }
    }

    let timedOut = false;
    let timeout: NodeJS.Timeout | undefined;
    const deadline = new Promise<'timeout'>((resolve) => {
      timeout = setTimeout(() => {
        timedOut = true;
        resolve('timeout');
      }, timeoutMs);
    });

    const work = (async () => {
      try {
        await options.onShutdown?.();
      } catch {
        // Background task cleanup must never prevent graceful shutdown.
      }
      await drainActiveResponses();
      if (timedOut) return;
      server.closeIdleConnections();
      if (timedOut) return;
      try {
        await closePool();
      } catch {
        logger.warn('Database pool close failed');
      }
    })();

    void Promise.race([work.then(() => 'done' as const), deadline]).then((outcome) => {
      if (timeout) clearTimeout(timeout);
      if (outcome === 'timeout') {
        forceCloseRemaining();
        logger.warn('Graceful shutdown timed out');
        void exitAfterFlush(1);
        return;
      }
      void exitAfterFlush(0);
    });
  }

  processApi.on('SIGTERM', () => {
    shutdown();
  });
  processApi.on('SIGINT', () => {
    shutdown();
  });

  return { shutdown };
}
