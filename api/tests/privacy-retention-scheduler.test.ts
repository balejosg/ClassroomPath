import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  PRIVACY_RETENTION_FIRST_RUN_DELAY_MS,
  PRIVACY_RETENTION_INTERVAL_MS,
  createPrivacyRetentionScheduler,
} from '../src/services/privacy/retention-scheduler.service.js';

void test('retention scheduler waits a few minutes, then runs every 24 hours', () => {
  assert.ok(PRIVACY_RETENTION_FIRST_RUN_DELAY_MS >= 60_000);
  assert.ok(PRIVACY_RETENTION_FIRST_RUN_DELAY_MS <= 10 * 60_000);
  assert.strictEqual(PRIVACY_RETENTION_INTERVAL_MS, 24 * 60 * 60 * 1000);
});

void test('retention scheduler does not run immediately and stops cleanly', async () => {
  let runs = 0;
  const scheduler = createPrivacyRetentionScheduler({
    initialDelayMs: 30,
    intervalMs: 30,
    run: async () => {
      runs += 1;
    },
  });
  try {
    scheduler.start();
    assert.strictEqual(runs, 0, 'first run must wait for the initial delay');
    await delay(15);
    assert.strictEqual(runs, 0);
    for (let attempt = 0; attempt < 50 && runs < 2; attempt += 1) {
      await delay(10);
    }
    assert.ok(runs >= 2, `expected repeated runs, got ${runs}`);
  } finally {
    scheduler.stop();
  }
  const runsAtStop = runs;
  await delay(80);
  assert.strictEqual(runs, runsAtStop, 'stop must cancel all scheduled timers');
});

void test('retention scheduler does not overlap runs and swallows run failures', async () => {
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const scheduler = createPrivacyRetentionScheduler({
    initialDelayMs: 5,
    intervalMs: 5,
    run: async () => {
      calls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(25);
      active -= 1;
      throw new Error('expected test failure');
    },
  });
  try {
    scheduler.start();
    await delay(70);
    assert.ok(calls >= 2, `expected multiple ticks, got ${calls}`);
    assert.strictEqual(maxActive, 1, 'scheduled runs must not overlap');
  } finally {
    scheduler.stop();
  }
});
