import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  checkOpenPathPointerPublishable,
  findChangedOpenPathPointers,
} from '../scripts/lib/openpath-pointer-publishability.mjs';

const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const ZERO = '0'.repeat(40);

function clock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

function statuses(...values: Array<Record<string, string>>) {
  let index = 0;
  const calls = () => index;
  const read = async () => values[Math.min(index++, values.length - 1)] as never;
  return { read, calls };
}

describe('checkOpenPathPointerPublishable', () => {
  test('accepts a SHA whose release run succeeded or is still running', async () => {
    for (const state of ['succeeded', 'pending']) {
      const { read } = statuses({ state, status: 'in_progress', url: 'https://run' });
      const result = await checkOpenPathPointerPublishable({
        sha: SHA,
        readPublisherStatus: read,
        ...clock(),
      });
      assert.equal(result.ok, true, state);
    }
  });

  test('rejects a SHA whose release run was cancelled or failed', async () => {
    const { read } = statuses({
      state: 'failed',
      status: 'completed',
      conclusion: 'cancelled',
      url: 'https://run',
    });
    const result = await checkOpenPathPointerPublishable({
      sha: SHA,
      readPublisherStatus: read,
      ...clock(),
    });

    assert.equal(result.ok, false);
    assert.match(result.message, /finished cancelled without publishing the contract/u);
    assert.match(result.message, /point upstream\/openpath at an OpenPath SHA whose/u);
  });

  test('waits for a just-pushed SHA to get its run, then accepts it', async () => {
    const { read, calls } = statuses(
      { state: 'none' },
      { state: 'none' },
      { state: 'pending', status: 'queued' }
    );
    const result = await checkOpenPathPointerPublishable({
      sha: SHA,
      readPublisherStatus: read,
      ...clock(),
    });

    assert.equal(result.ok, true);
    assert.equal(calls(), 3);
  });

  test('rejects a SHA that never gets its own run, such as a middle commit of a multi-commit push', async () => {
    const { read } = statuses({ state: 'none' });
    const result = await checkOpenPathPointerPublishable({
      sha: SHA,
      readPublisherStatus: read,
      appearanceGraceMs: 30_000,
      pollMs: 10_000,
      ...clock(),
    });

    assert.equal(result.ok, false);
    assert.match(result.message, /no run of OpenPath 'Release Installation Scripts' exists/u);
    assert.match(result.message, /middle of a multi-commit OpenPath push/u);
  });

  test('fails closed when the runs API cannot be read', async () => {
    const { read } = statuses({ state: 'unknown', detail: 'runs API returned HTTP 503' });
    const result = await checkOpenPathPointerPublishable({
      sha: SHA,
      readPublisherStatus: read,
      appearanceGraceMs: 20_000,
      pollMs: 10_000,
      ...clock(),
    });

    assert.equal(result.ok, false);
    assert.match(result.message, /HTTP 503/u);
  });
});

describe('findChangedOpenPathPointers', () => {
  const gitlinkAt = (commit: string) =>
    ({ [`${'1'.repeat(40)}`]: SHA, [`${'2'.repeat(40)}`]: OLD })[commit] ?? OLD;

  test('reports a main push that moves the pointer and ignores one that keeps it', () => {
    const changed = findChangedOpenPathPointers({
      pushLines: [
        `refs/heads/main ${'1'.repeat(40)} refs/heads/main ${'2'.repeat(40)}`,
        `refs/heads/main ${'2'.repeat(40)} refs/heads/main ${'2'.repeat(40)}`,
      ],
      gitlinkAt,
      remoteMainGitlink: () => OLD,
    });

    assert.deepEqual(changed, [{ localSha: '1'.repeat(40), openpathSha: SHA, previousSha: OLD }]);
  });

  test('compares against the remote main pointer when the remote commit is unknown, and skips deletes and tags', () => {
    const changed = findChangedOpenPathPointers({
      pushLines: [
        `refs/heads/main ${'1'.repeat(40)} refs/heads/main ${ZERO}`,
        `(delete) ${ZERO} refs/heads/main ${'2'.repeat(40)}`,
        `refs/tags/v1 ${'1'.repeat(40)} refs/tags/v1 ${ZERO}`,
      ],
      gitlinkAt: (commit: string) => (commit === '1'.repeat(40) ? SHA : null),
      remoteMainGitlink: () => OLD,
    });

    assert.deepEqual(changed, [{ localSha: '1'.repeat(40), openpathSha: SHA, previousSha: OLD }]);
  });
});
