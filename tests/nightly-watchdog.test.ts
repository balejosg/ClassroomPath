import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  buildWatchdogMessage,
  evaluateNightlyFreshness,
} from '../scripts/lib/nightly-freshness.mjs';
import { runNightlyWatchdog } from '../scripts/nightly-watchdog.mjs';

const NOW = new Date('2026-12-10T09:30:00Z');
const MAX_AGE_HOURS = 26;

function run(overrides: Record<string, unknown> = {}) {
  return {
    conclusion: 'success',
    head_branch: 'main',
    created_at: '2026-12-09T08:30:00Z',
    html_url: 'https://github.example/run/1',
    ...overrides,
  };
}

describe('Nightly watchdog', () => {
  test('fresh when the last green nightly is 25 hours old', () => {
    const result = evaluateNightlyFreshness({
      runs: [run()],
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
    });

    assert.equal(result.stale, false);
    assert.equal(result.lastSuccessAt, '2026-12-09T08:30:00.000Z');
    assert.equal(result.lastSuccessUrl, 'https://github.example/run/1');
  });

  test('stale when the last green nightly is 27 hours old', () => {
    const result = evaluateNightlyFreshness({
      runs: [run({ created_at: '2026-12-09T06:30:00Z' })],
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
    });

    assert.equal(result.stale, true);
    assert.equal(result.lastSuccessAt, '2026-12-09T06:30:00.000Z');
  });

  test('ignores other branches and non-success runs', () => {
    const result = evaluateNightlyFreshness({
      runs: [
        run({
          conclusion: 'failure',
          created_at: '2026-12-10T09:00:00Z',
          html_url: 'https://github.example/run/failure',
        }),
        run({
          head_branch: 'feature/x',
          created_at: '2026-12-10T08:00:00Z',
          html_url: 'https://github.example/run/other-branch',
        }),
        run({
          created_at: '2026-12-09T03:30:00Z',
          html_url: 'https://github.example/run/main-green',
        }),
      ],
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
    });

    assert.equal(result.stale, true);
    assert.equal(result.lastSuccessAt, '2026-12-09T03:30:00.000Z');
    assert.equal(result.lastSuccessUrl, 'https://github.example/run/main-green');
  });

  test('stale with no green runs', () => {
    const result = evaluateNightlyFreshness({
      runs: [
        run({ conclusion: 'cancelled' }),
        run({ conclusion: 'failure', head_branch: 'feature/x' }),
      ],
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
    });

    assert.equal(result.stale, true);
    assert.equal(result.lastSuccessAt, null);
    assert.equal(result.lastSuccessUrl, null);
  });

  test('message names the threshold and the last green run', () => {
    const message = buildWatchdogMessage({
      lastSuccessAt: '2026-12-08T02:21:00.000Z',
      lastSuccessUrl: 'https://github.example/run/42',
      maxAgeHours: MAX_AGE_HOURS,
      now: NOW,
    });

    assert.match(message, /26 h/u);
    assert.match(message, /2026-12-08 02:21 UTC/u);
    assert.match(message, /https:\/\/github\.example\/run\/42/u);
  });

  test('fresh nightly does not send any Telegram alert', async () => {
    let fetchCalls = 0;
    const result = await runNightlyWatchdog({
      env: {
        TELEGRAM_BOT_TOKEN: '123:secret-token',
        TELEGRAM_CHAT_ID: '12345',
      },
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
      listRuns: async () => [run()],
      fetchImpl: (async () => {
        fetchCalls += 1;
        return { ok: true, status: 200 };
      }) as unknown as typeof fetch,
      summaryPath: '',
      log: () => {},
    });

    assert.equal(result.exitCode, 0);
    assert.equal(result.stale, false);
    assert.equal(result.sent, false);
    assert.equal(fetchCalls, 0);
  });

  test('stale nightly sends the alert without printing the token', async () => {
    let capturedUrl = '';
    let capturedBody = '';
    const logs: string[] = [];
    const result = await runNightlyWatchdog({
      env: {
        TELEGRAM_BOT_TOKEN: '123:secret-token',
        TELEGRAM_CHAT_ID: '12345',
      },
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
      listRuns: async () => [run({ created_at: '2026-12-09T06:30:00Z' })],
      fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedBody = String(init?.body ?? '');
        return { ok: true, status: 200 };
      }) as unknown as typeof fetch,
      summaryPath: '',
      log: (message: string) => logs.push(message),
    });

    assert.equal(result.exitCode, 0);
    assert.equal(result.stale, true);
    assert.equal(result.sent, true);
    assert.equal(capturedUrl, 'https://api.telegram.org/bot123:secret-token/sendMessage');

    const body = new URLSearchParams(capturedBody);
    assert.equal(body.get('chat_id'), '12345');
    assert.match(String(body.get('text')), /26 h/u);
    assert.doesNotMatch(logs.join('\n'), /secret-token/u);
  });

  test('Telegram errors fail the job without printing the token', async () => {
    const logs: string[] = [];
    const result = await runNightlyWatchdog({
      env: {
        TELEGRAM_BOT_TOKEN: '123:secret-token',
        TELEGRAM_CHAT_ID: '12345',
      },
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
      listRuns: async () => [run({ created_at: '2026-12-09T06:30:00Z' })],
      fetchImpl: (async () => ({ ok: false, status: 429 })) as unknown as typeof fetch,
      summaryPath: '',
      log: (message: string) => logs.push(message),
    });

    assert.equal(result.exitCode, 1);
    assert.equal(result.sent, false);
    assert.match(String(result.error), /HTTP 429/u);
    assert.doesNotMatch(logs.join('\n'), /secret-token/u);
  });

  test('transport errors fail without printing the token', async () => {
    const logs: string[] = [];
    const result = await runNightlyWatchdog({
      env: {
        TELEGRAM_BOT_TOKEN: '123:secret-token',
        TELEGRAM_CHAT_ID: '12345',
      },
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
      listRuns: async () => [run({ created_at: '2026-12-09T06:30:00Z' })],
      fetchImpl: (async () => {
        throw new Error('request failed for https://api.telegram.org/bot123:secret-token');
      }) as unknown as typeof fetch,
      summaryPath: '',
      log: (message: string) => logs.push(message),
    });

    assert.equal(result.exitCode, 1);
    assert.equal(result.sent, false);
    assert.match(String(result.error), /network error/u);
    assert.doesNotMatch(logs.join('\n'), /secret-token/u);
    assert.doesNotMatch(String(result.error), /secret-token/u);
  });

  test('uses the existing TELEGRAM_API_BASE override', async () => {
    let capturedUrl = '';
    const result = await runNightlyWatchdog({
      env: {
        TELEGRAM_BOT_TOKEN: '123:secret-token',
        TELEGRAM_CHAT_ID: '12345',
        TELEGRAM_API_BASE: 'https://telegram.example.invalid/',
      },
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
      listRuns: async () => [run({ created_at: '2026-12-09T06:30:00Z' })],
      fetchImpl: (async (url: RequestInfo | URL) => {
        capturedUrl = String(url);
        return { ok: true, status: 200 };
      }) as unknown as typeof fetch,
      summaryPath: '',
      log: () => {},
    });

    assert.equal(result.exitCode, 0);
    assert.equal(capturedUrl, 'https://telegram.example.invalid/bot123:secret-token/sendMessage');
  });

  test('control characters in a Telegram secret fail without printing the value', async () => {
    let fetchCalls = 0;
    const result = await runNightlyWatchdog({
      env: {
        TELEGRAM_BOT_TOKEN: '123:SECRET\rX',
        TELEGRAM_CHAT_ID: '12345',
      },
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
      listRuns: async () => [],
      fetchImpl: (async () => {
        fetchCalls += 1;
        return { ok: true, status: 200 };
      }) as unknown as typeof fetch,
      summaryPath: '',
      log: () => {},
    });

    assert.equal(result.exitCode, 1);
    assert.match(String(result.error), /TELEGRAM_BOT_TOKEN/u);
    assert.doesNotMatch(String(result.error), /SECRET/u);
    assert.equal(fetchCalls, 0);
  });

  test('missing secret fails before sending', async () => {
    let fetchCalls = 0;
    const result = await runNightlyWatchdog({
      env: { TELEGRAM_CHAT_ID: '12345' },
      now: NOW,
      maxAgeHours: MAX_AGE_HOURS,
      listRuns: async () => [],
      fetchImpl: (async () => {
        fetchCalls += 1;
        return { ok: true, status: 200 };
      }) as unknown as typeof fetch,
      summaryPath: '',
      log: () => {},
    });

    assert.equal(result.exitCode, 1);
    assert.match(String(result.error), /TELEGRAM_BOT_TOKEN/u);
    assert.equal(fetchCalls, 0);
  });
});
