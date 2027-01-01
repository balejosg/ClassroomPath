// Runs a real HTTP server with an injected short shutdown deadline.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { installGracefulShutdown } from '../../src/lib/gateway/graceful-shutdown.js';
import { logger } from '../../src/lib/logger.js';

const timeoutMs = Number(process.env.TEST_SHUTDOWN_TIMEOUT_MS ?? '800');
const port = Number(process.env.TEST_SHUTDOWN_PORT ?? '0');

const server = createServer((req, res) => {
  if (req.url === '/hang') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('partial');
    process.stdout.write('HANGING\n');
    return;
  }

  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"status":"ok"}');
});

server.listen(port, '127.0.0.1', () => {
  installGracefulShutdown({
    server,
    closePool: async () => undefined,
    logger,
    exitProcess: (code) => process.exit(code),
    timeoutMs,
  });
  const address = server.address() as AddressInfo;
  process.stdout.write(`READY ${String(address.port)}\n`);
});
