import assert from 'node:assert';
import { describe, test } from 'node:test';

import { REQUEST_ID_HEADER, assignRequestId, getRequestId } from '../src/lib/request-id.js';

await describe('request-id helpers', async () => {
  await test('the middleware replaces any inbound request id with its own', () => {
    for (const inbound of ['req-incoming-123', 'free text from the caller', undefined]) {
      const headers: Record<string, string | undefined> = { 'x-request-id': inbound };
      const responseHeaders = new Map<string, string>();
      const req = { headers } as { headers: typeof headers; requestId?: string };
      let nextCalls = 0;

      assignRequestId(
        req as never,
        {
          setHeader: (name: string, value: string) => {
            responseHeaders.set(name, value);
          },
        } as never,
        () => {
          nextCalls += 1;
        }
      );

      assert.match(req.requestId ?? '', /^[A-Za-z0-9_-]{21}$/);
      assert.strictEqual(headers['x-request-id'], req.requestId);
      assert.strictEqual(responseHeaders.get(REQUEST_ID_HEADER), req.requestId);
      assert.strictEqual(nextCalls, 1);
    }
  });

  await test('getRequestId without the middleware never takes the id from a header', () => {
    assert.strictEqual(
      getRequestId({ requestId: 'req-from-request', headers: {} } as never),
      'req-from-request'
    );

    const req = { headers: { 'x-request-id': 'req-from-header' } } as never;
    const requestId = getRequestId(req);

    assert.notStrictEqual(requestId, 'req-from-header');
    assert.match(requestId, /^[A-Za-z0-9_-]{21}$/);
    assert.strictEqual(getRequestId(req), requestId);
  });
});
