import { describe, test } from 'node:test';
import assert from 'node:assert';

import { logger, redactSensitiveUrlText } from '../src/lib/logger.js';

function captureStdout<T>(run: () => T): { result: T; output: string } {
  const originalWrite = process.stdout.write.bind(process.stdout);
  let output = '';

  process.stdout.write = ((chunk, encoding, callback) => {
    const text =
      typeof chunk === 'string'
        ? chunk
        : chunk.toString(typeof encoding === 'string' ? encoding : 'utf8');
    output += text;

    if (typeof encoding === 'function') {
      encoding();
    } else if (typeof callback === 'function') {
      callback();
    }

    return true;
  }) as typeof process.stdout.write;

  try {
    const result = run();
    return { result, output };
  } finally {
    process.stdout.write = originalWrite;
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

  await test('redacts installer refs and other credential-like query values', () => {
    const value = redactSensitiveUrlText(
      '/api/windows-offline-installer/download?ref=opaque-ref&keep=visible&token=jwt-value'
    );

    assert.equal(
      value,
      '/api/windows-offline-installer/download?ref=REDACTED&keep=visible&token=REDACTED'
    );
    assert.doesNotMatch(value, /opaque-ref|jwt-value/u);
  });

  await test('redacts the machine token of a whitelist path, however it is written', () => {
    assert.equal(
      redactSensitiveUrlText('/w/machine-token-value/whitelist.txt?v=1'),
      '/w/REDACTED/whitelist.txt?v=1'
    );
    // Express matches routes without regard to case, so /W/ also delivers.
    assert.equal(
      redactSensitiveUrlText('/W/machine-token-value/whitelist.txt'),
      '/W/REDACTED/whitelist.txt'
    );
    assert.equal(
      redactSensitiveUrlText('proxy to "http://api:3000/w/machine-token-value" failed'),
      'proxy to "http://api:3000/w/REDACTED" failed'
    );
    assert.equal(redactSensitiveUrlText('/cp/health'), '/cp/health');
  });

  await test('redacts the whole input of a tRPC query', () => {
    const input = encodeURIComponent(JSON.stringify({ 0: { token: 'invite-token-value' } }));
    assert.equal(
      redactSensitiveUrlText(`/trpc/some.query?batch=1&input=${input}&keep=visible`),
      '/trpc/some.query?batch=1&input=REDACTED&keep=visible'
    );
    // A client that does not encode the JSON leaves its quotes in the URL.
    assert.equal(
      redactSensitiveUrlText('/trpc/some.query?input={"token":"invite-token-value"}'),
      '/trpc/some.query?input=REDACTED'
    );
  });

  await test('redacts an email address carried in a query string', () => {
    assert.equal(
      redactSensitiveUrlText('/reset-password?email=teacher%40example.com&token=abc'),
      '/reset-password?email=REDACTED&token=REDACTED'
    );
  });

  await test('requestMiddleware keeps the machine token of a whitelist download out of the log', () => {
    const { output } = captureStdout(() => {
      logger.requestMiddleware(
        {
          method: 'GET',
          originalUrl: '/w/machine-token-value/whitelist.txt',
          url: '/w/machine-token-value/whitelist.txt',
          ip: '203.0.113.8',
          headers: {},
          get: () => 'node-test',
        } as never,
        {
          statusCode: 200,
          on: (_event: string, listener: () => void) => {
            listener();
          },
        } as never,
        () => undefined
      );
    });

    assert.match(output, /\/w\/REDACTED\/whitelist\.txt/);
    assert.doesNotMatch(output, /machine-token-value/);
  });

  await test('requestMiddleware prefers x-forwarded-for over req.ip when logging', () => {
    const finishListeners: Array<() => void> = [];
    let nextCalls = 0;

    const { output } = captureStdout(() => {
      logger.requestMiddleware(
        {
          requestId: 'req-logger-123',
          method: 'GET',
          originalUrl: '/cp/health',
          url: '/cp/health',
          ip: '203.0.113.8',
          headers: {
            'x-forwarded-for': '198.51.100.21, 203.0.113.8',
          },
          get: () => 'node-test',
        } as never,
        {
          statusCode: 200,
          on: (event: string, listener: () => void) => {
            if (event === 'finish') {
              finishListeners.push(listener);
            }
          },
        } as never,
        () => {
          nextCalls += 1;
        }
      );

      for (const listener of finishListeners) {
        listener();
      }
    });

    assert.strictEqual(nextCalls, 1);
    assert.match(output, /198\.51\.100\.21/);
    assert.doesNotMatch(output, /"ip":"10\.0\.0\.8"/);
  });
});
