import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { evaluateCanarySlotPolicy } from '../scripts/lib/canary-slot-policy.mjs';

const SHA_PROD = '1111111111111111111111111111111111111111';
const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const NOW = new Date('2026-12-10T02:00:00Z');

describe('evaluateCanarySlotPolicy', () => {
  test('returns noop-not-required when slot is free and no Windows-relevant files changed', () => {
    const decision = evaluateCanarySlotPolicy({
      activeCanary: null,
      activeSoakStatuses: [],
      productionOpenPathSha: SHA_PROD,
      targetOpenPathSha: SHA_A,
      changedFiles: ['api/src/index.ts'],
      now: NOW,
    });

    assert.equal(decision.action, 'noop-not-required');
    assert.equal(decision.allowStagingAdvance, true);
    assert.equal(decision.shouldRetireCanary, false);
    assert.equal(decision.shouldPublishCanary, false);
  });

  test('publishes candidate when slot is free and Windows-relevant files changed', () => {
    const decision = evaluateCanarySlotPolicy({
      activeCanary: null,
      activeSoakStatuses: [],
      productionOpenPathSha: SHA_PROD,
      targetOpenPathSha: SHA_A,
      changedFiles: ['windows/OpenPath.ps1'],
      now: NOW,
    });

    assert.equal(decision.action, 'publish-candidate');
    assert.equal(decision.allowStagingAdvance, true);
    assert.equal(decision.shouldPublishCanary, true);
  });

  test('pauses automatic canary publication when pausedByFailure is true', () => {
    const decision = evaluateCanarySlotPolicy({
      activeCanary: null,
      activeSoakStatuses: [],
      productionOpenPathSha: SHA_PROD,
      targetOpenPathSha: SHA_B,
      changedFiles: ['windows/OpenPath.ps1'],
      now: NOW,
      pausedByFailure: true,
    });

    assert.equal(decision.action, 'hold-paused-by-failure');
    assert.equal(decision.allowStagingAdvance, true);
    assert.equal(decision.shouldPublishCanary, false);
  });

  test('holds canary and freezes staging advance when active canary is still soaking and target SHA differs', () => {
    const decision = evaluateCanarySlotPolicy({
      activeCanary: {
        build: 'b'.repeat(64),
        sourceSha: SHA_A,
        publishedAt: '2026-12-09T02:00:00Z',
      },
      activeSoakStatuses: [
        { context: 'fleet-canary/soak', state: 'pending', updated_at: '2026-12-10T00:00:00Z' },
      ],
      productionOpenPathSha: SHA_PROD,
      targetOpenPathSha: SHA_B,
      changedFiles: ['windows/OpenPath.ps1'],
      now: NOW,
    });

    assert.equal(decision.action, 'hold-soaking');
    assert.equal(decision.allowStagingAdvance, false);
    assert.equal(decision.shouldPublishCanary, false);
    assert.equal(decision.stale, false);
  });

  test('flags stale=true when active canary has been pending for >72h', () => {
    const decision = evaluateCanarySlotPolicy({
      activeCanary: {
        build: 'b'.repeat(64),
        sourceSha: SHA_A,
        publishedAt: '2026-12-06T01:00:00Z',
      },
      activeSoakStatuses: [],
      productionOpenPathSha: SHA_PROD,
      targetOpenPathSha: SHA_B,
      changedFiles: ['windows/OpenPath.ps1'],
      now: NOW,
    });

    assert.equal(decision.action, 'hold-soaking');
    assert.equal(decision.stale, true);
    assert.equal(decision.allowStagingAdvance, false);
  });

  test('allows staging advance when only ClassroomPath changed (same OpenPath SHA)', () => {
    const decision = evaluateCanarySlotPolicy({
      activeCanary: {
        build: 'b'.repeat(64),
        sourceSha: SHA_A,
        publishedAt: '2026-12-09T02:00:00Z',
      },
      activeSoakStatuses: [
        { context: 'fleet-canary/soak', state: 'pending', updated_at: '2026-12-10T00:00:00Z' },
      ],
      productionOpenPathSha: SHA_PROD,
      targetOpenPathSha: SHA_A,
      changedFiles: ['windows/OpenPath.ps1'],
      now: NOW,
    });

    assert.equal(decision.action, 'hold-soaking');
    assert.equal(decision.allowStagingAdvance, true);
    assert.equal(decision.shouldPublishCanary, false);
  });

  test('holds canary and freezes staging when active canary passed soak and is ready to promote', () => {
    const decision = evaluateCanarySlotPolicy({
      activeCanary: {
        build: 'b'.repeat(64),
        sourceSha: SHA_A,
        publishedAt: '2026-12-09T02:00:00Z',
      },
      activeSoakStatuses: [
        { context: 'fleet-canary/soak', state: 'success', updated_at: '2026-12-09T22:00:00Z' },
      ],
      productionOpenPathSha: SHA_PROD,
      targetOpenPathSha: SHA_B,
      changedFiles: ['windows/OpenPath.ps1'],
      now: NOW,
    });

    assert.equal(decision.action, 'hold-ready-to-promote');
    assert.equal(decision.allowStagingAdvance, false);
    assert.equal(decision.shouldRetireCanary, false);
    assert.equal(decision.shouldPublishCanary, false);
  });

  test('retires canary and halts when active canary soak failed', () => {
    const decision = evaluateCanarySlotPolicy({
      activeCanary: {
        build: 'b'.repeat(64),
        sourceSha: SHA_A,
        publishedAt: '2026-12-09T02:00:00Z',
      },
      activeSoakStatuses: [
        { context: 'fleet-canary/soak', state: 'failure', updated_at: '2026-12-09T18:00:00Z' },
      ],
      productionOpenPathSha: SHA_PROD,
      targetOpenPathSha: SHA_B,
      changedFiles: ['windows/OpenPath.ps1'],
      now: NOW,
    });

    assert.equal(decision.action, 'retire-and-halt-failed');
    assert.equal(decision.shouldRetireCanary, true);
    assert.equal(decision.shouldPublishCanary, false);
    assert.equal(decision.allowStagingAdvance, false);
  });

  test('retires canary and halts when success status is older than 24h (evaluator stopped)', () => {
    const decision = evaluateCanarySlotPolicy({
      activeCanary: {
        build: 'b'.repeat(64),
        sourceSha: SHA_A,
        publishedAt: '2026-12-08T02:00:00Z',
      },
      activeSoakStatuses: [
        { context: 'fleet-canary/soak', state: 'success', updated_at: '2026-12-08T10:00:00Z' },
      ],
      productionOpenPathSha: SHA_PROD,
      targetOpenPathSha: SHA_B,
      changedFiles: ['windows/OpenPath.ps1'],
      now: NOW,
    });

    assert.equal(decision.action, 'retire-and-halt-failed');
    assert.equal(decision.shouldRetireCanary, true);
    assert.equal(decision.shouldPublishCanary, false);
  });

  test('retires already-promoted canary and advances to next candidate', () => {
    const decision = evaluateCanarySlotPolicy({
      activeCanary: {
        build: 'b'.repeat(64),
        sourceSha: SHA_PROD,
        publishedAt: '2026-12-08T02:00:00Z',
      },
      activeSoakStatuses: [],
      productionOpenPathSha: SHA_PROD,
      targetOpenPathSha: SHA_B,
      changedFiles: ['firefox-extension/manifest.json'],
      now: NOW,
    });

    assert.equal(decision.action, 'retire-promoted-and-advance');
    assert.equal(decision.shouldRetireCanary, true);
    assert.equal(decision.shouldPublishCanary, true);
    assert.equal(decision.allowStagingAdvance, true);
  });
});
