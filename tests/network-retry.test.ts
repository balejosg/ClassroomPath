import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import {
  fetchWithConnectionRetry,
  fetchWithReadRetry,
  isTransientFetchError,
  isTransientGitHubCliError,
  isTransientGitHubCliReadError,
} from '../scripts/lib/network-retry.mjs';

function fetchError(code: string): TypeError {
  return new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });
}

describe('network-retry', () => {
  const originalFetch = globalThis.fetch;
  const originalDelay = process.env.CLASSROOMPATH_NETWORK_RETRY_DELAY_MS;
  const originalWrite = process.stderr.write;

  beforeEach(() => {
    process.env.CLASSROOMPATH_NETWORK_RETRY_DELAY_MS = '1';
    process.stderr.write = (() => true) as typeof process.stderr.write;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.stderr.write = originalWrite;
    if (originalDelay === undefined) {
      delete process.env.CLASSROOMPATH_NETWORK_RETRY_DELAY_MS;
    } else {
      process.env.CLASSROOMPATH_NETWORK_RETRY_DELAY_MS = originalDelay;
    }
  });

  test('retries fetch on ENOTFOUND then succeeds', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls < 3) {
        throw fetchError('ENOTFOUND');
      }
      return new Response('ok');
    }) as typeof fetch;

    const response = await fetchWithConnectionRetry('https://example.test/');
    assert.equal(await response.text(), 'ok');
    assert.equal(calls, 3);
  });

  test('returns an HTTP 500 response without retrying', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response('boom', { status: 500 });
    }) as typeof fetch;

    const response = await fetchWithConnectionRetry('https://example.test/');
    assert.equal(response.status, 500);
    assert.equal(calls, 1);
  });

  test('returns retryable 502/503/504 responses without retrying by default', async () => {
    for (const status of [502, 503, 504]) {
      let calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        return new Response('upstream', { status });
      }) as typeof fetch;

      const response = await fetchWithConnectionRetry('https://example.test/');
      assert.equal(response.status, status);
      assert.equal(await response.text(), 'upstream');
      assert.equal(calls, 1);
    }
  });

  test('fetchWithReadRetry retries 502/503/504 with the same backoff then succeeds', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) return new Response('bad gateway', { status: 502 });
      if (calls === 2) return new Response('unavailable', { status: 503 });
      if (calls === 3) return new Response('timed out', { status: 504 });
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const response = await fetchWithReadRetry('https://api.github.com/repos/o/r/actions/runs/1');
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'ok');
    assert.equal(calls, 4);
  });

  test('fetchWithReadRetry returns a persistent retryable status after bounded attempts', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response('down', { status: 503 });
    }) as typeof fetch;

    const response = await fetchWithReadRetry('https://api.github.com/repos/o/r/actions/runs/1');
    assert.equal(response.status, 503);
    assert.equal(await response.text(), 'down');
    assert.equal(calls, 4);
  });

  test('fetchWithReadRetry refuses non-idempotent methods without calling fetch', async () => {
    for (const method of ['POST', 'patch', 'PUT', 'DELETE']) {
      let calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        return new Response('ok');
      }) as typeof fetch;

      await assert.rejects(
        fetchWithReadRetry('https://api.github.com/repos/o/r/git/refs', { method }),
        /only retries idempotent GET\/HEAD requests/u
      );
      assert.equal(calls, 0, method);
    }

    let headCalls = 0;
    globalThis.fetch = (async () => {
      headCalls += 1;
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const head = await fetchWithReadRetry('https://example.test/', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(headCalls, 1);
  });

  test('fetchWithReadRetry releases the body of each discarded 5xx response', async () => {
    const cancelled: number[] = [];
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      const attempt = calls;
      const body = new ReadableStream({
        cancel() {
          cancelled.push(attempt);
        },
      });
      return calls < 3 ? new Response(body, { status: 503 }) : new Response('ok');
    }) as typeof fetch;

    const response = await fetchWithReadRetry('https://api.github.com/repos/o/r/actions/runs/1');
    assert.equal(await response.text(), 'ok');
    await new Promise((resolveTick) => setImmediate(resolveTick));
    assert.deepEqual(cancelled, [1, 2]);
  });

  test('fetchWithReadRetry still retries connection errors', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) throw fetchError('ENOTFOUND');
      return new Response('ok');
    }) as typeof fetch;

    const response = await fetchWithReadRetry('https://api.github.com/repos/o/r/actions/runs/1');
    assert.equal(await response.text(), 'ok');
    assert.equal(calls, 2);
  });

  test('does not retry ECONNRESET on POST but does on GET', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw fetchError('ECONNRESET');
    }) as typeof fetch;

    await assert.rejects(
      fetchWithConnectionRetry('https://example.test/', { method: 'POST' }),
      /fetch failed/
    );
    assert.equal(calls, 1);

    assert.equal(isTransientFetchError(fetchError('ECONNRESET'), 'GET'), true);
    assert.equal(isTransientFetchError(fetchError('UND_ERR_SOCKET'), 'HEAD'), true);
    assert.equal(isTransientFetchError(fetchError('ECONNRESET'), 'POST'), false);
    assert.equal(isTransientFetchError(fetchError('ETIMEDOUT'), 'POST'), true);
    assert.equal(isTransientFetchError(fetchError('ENETUNREACH'), 'POST'), true);
    assert.equal(isTransientFetchError(fetchError('EPERM'), 'GET'), false);
    assert.equal(isTransientFetchError(new Error('fetch failed'), 'GET'), false);
  });

  test('gives up after 4 attempts and rethrows the last error', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw fetchError('EAI_AGAIN');
    }) as typeof fetch;

    await assert.rejects(fetchWithConnectionRetry('https://example.test/'), /fetch failed/);
    assert.equal(calls, 4);
  });

  test('classifies gh stderr', () => {
    assert.equal(isTransientGitHubCliError('error connecting to api.github.com'), true);
    assert.equal(isTransientGitHubCliError('dial tcp 1.2.3.4:443: i/o timeout'), true);
    assert.equal(isTransientGitHubCliError('HTTP 404: Not Found'), false);
    assert.equal(isTransientGitHubCliError(''), false);
  });

  test('isTransientGitHubCliReadError adds gh server 5xx only for the opt-in read predicate', () => {
    for (const stderr of [
      'gh: Bad Gateway (HTTP 502)',
      'HTTP 503: Service Unavailable',
      'gh: Gateway Timeout (HTTP 504)',
      'error connecting to api.github.com',
    ]) {
      assert.equal(isTransientGitHubCliReadError(stderr), true, stderr);
    }
    assert.equal(isTransientGitHubCliError('gh: Bad Gateway (HTTP 502)'), false);
    for (const stderr of [
      'gh: Not Found (HTTP 404)',
      'HTTP 500: Internal Server Error',
      'HTTP 5020',
    ]) {
      assert.equal(isTransientGitHubCliReadError(stderr), false, stderr);
    }
  });
});
