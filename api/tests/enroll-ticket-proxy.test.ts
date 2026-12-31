import { describe, it } from 'node:test';
import assert from 'node:assert';

import { injectEnrollTicketAuth, preserveClientIpHeader } from '../src/lib/enroll-ticket-proxy.js';

describe('enroll-ticket-proxy', () => {
  it('injects Authorization for POST /api/enroll/:id/ticket when cookie token exists', () => {
    const headers: Record<string, string> = {};

    injectEnrollTicketAuth(
      {
        setHeader: (name, value) => {
          headers[name] = value;
        },
      },
      {
        method: 'POST',
        url: '/api/enroll/cls_123/ticket',
        headers: {
          cookie: 'cp_access_token=token-abc; other=1',
        },
      }
    );

    assert.equal(headers.Authorization, 'Bearer token-abc');
  });

  it('does not override existing Authorization header', () => {
    const headers: Record<string, string> = {};

    injectEnrollTicketAuth(
      {
        setHeader: (name, value) => {
          headers[name] = value;
        },
      },
      {
        method: 'POST',
        url: '/api/enroll/cls_123/ticket',
        headers: {
          authorization: 'Bearer already',
          cookie: 'cp_access_token=token-abc',
        },
      }
    );

    assert.equal(headers.Authorization, undefined);
  });

  it('does not require or inject user auth for the public PIN exchange route', () => {
    const headers: Record<string, string> = {};

    injectEnrollTicketAuth(
      {
        setHeader: (name, value) => {
          headers[name] = value;
        },
      },
      {
        method: 'POST',
        url: '/api/enroll/pin/exchange',
        headers: {
          cookie: 'cp_access_token=token-abc',
        },
      }
    );

    assert.equal(headers.Authorization, undefined);
  });

  it('preserves the client IP resolved by Express for upstream enrollment rate limiting', () => {
    const headers: Record<string, string> = {};

    preserveClientIpHeader(
      {
        setHeader: (name, value) => {
          headers[name] = value;
        },
      },
      {
        headers: { 'x-forwarded-for': '203.0.113.42, 198.51.100.7' },
        ip: '198.51.100.7',
        socket: { remoteAddress: '127.0.0.1' },
      }
    );
    assert.equal(headers['X-Forwarded-For'], '198.51.100.7');

    const fallbackHeaders: Record<string, string> = {};
    preserveClientIpHeader(
      {
        setHeader: (name, value) => {
          fallbackHeaders[name] = value;
        },
      },
      {
        headers: {},
        ip: '203.0.113.5',
        socket: { remoteAddress: '203.0.113.8' },
      }
    );
    assert.equal(fallbackHeaders['X-Forwarded-For'], '203.0.113.5');

    const directHeaders: Record<string, string> = {};
    preserveClientIpHeader(
      {
        setHeader: (name, value) => {
          directHeaders[name] = value;
        },
      },
      {
        headers: { 'x-forwarded-for': '198.51.100.7' },
        socket: { remoteAddress: '203.0.113.42' },
      }
    );
    assert.equal(directHeaders['X-Forwarded-For'], '203.0.113.42');

    const unknownHeaders: Record<string, string> = {};
    preserveClientIpHeader(
      {
        setHeader: (name, value) => {
          unknownHeaders[name] = value;
        },
      },
      {
        headers: {},
        socket: {},
      }
    );
    assert.equal(unknownHeaders['X-Forwarded-For'], undefined);
  });

  it('ignores non-matching routes', () => {
    const headers: Record<string, string> = {};

    injectEnrollTicketAuth(
      {
        setHeader: (name, value) => {
          headers[name] = value;
        },
      },
      {
        method: 'POST',
        url: '/api/enroll/cls_123',
        headers: {
          cookie: 'cp_access_token=token-abc',
        },
      }
    );

    assert.equal(headers.Authorization, undefined);
  });
});
