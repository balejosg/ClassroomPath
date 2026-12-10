import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { selectReleaseCandidateDiffBase } from '../scripts/lib/release-candidate-diff-base.mjs';

const ZERO_SHA = '0'.repeat(40);
const HEAD_SHA = 'f'.repeat(40);

type WorkflowRun = {
  id: number;
  event: string;
  head_branch: string;
  conclusion: string;
  head_sha: string;
  created_at: string;
};

function makeRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 1,
    event: 'push',
    head_branch: 'main',
    conclusion: 'success',
    head_sha: 'a'.repeat(40),
    created_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function select(
  overrides: {
    eventName?: string;
    eventBefore?: string;
    headSha?: string;
    runs?: WorkflowRun[];
    isAncestor?: (candidateSha: string, headSha: string) => boolean;
  } = {}
): string {
  return selectReleaseCandidateDiffBase({
    eventName: 'workflow_dispatch',
    eventBefore: '',
    headSha: HEAD_SHA,
    runs: [],
    isAncestor: () => false,
    ...overrides,
  });
}

describe('release candidate diff base selection', () => {
  test('push uses event.before', () => {
    const eventBefore = '1'.repeat(40);
    let ancestorCalls = 0;

    const baseSha = select({
      eventName: 'push',
      eventBefore,
      isAncestor: () => {
        ancestorCalls += 1;
        return false;
      },
    });

    assert.equal(baseSha, eventBefore);
    assert.equal(ancestorCalls, 0);
  });

  test('push with zero before falls back to runs', () => {
    const ancestorSha = '2'.repeat(40);

    const baseSha = select({
      eventName: 'push',
      eventBefore: ZERO_SHA,
      runs: [makeRun({ head_sha: ancestorSha })],
      isAncestor: (candidateSha, headSha) => candidateSha === ancestorSha && headSha === HEAD_SHA,
    });

    assert.equal(baseSha, ancestorSha);
  });

  test('dispatch picks the newest successful main push that is an ancestor', () => {
    const failedSha = '3'.repeat(40);
    const otherBranchSha = '4'.repeat(40);
    const ancestorSha = '5'.repeat(40);
    const olderAncestorSha = '6'.repeat(40);

    const baseSha = select({
      runs: [
        makeRun({
          id: 1,
          head_sha: olderAncestorSha,
          created_at: '2026-12-01T00:00:00Z',
        }),
        makeRun({
          id: 2,
          head_sha: failedSha,
          conclusion: 'failure',
          created_at: '2026-12-04T00:00:00Z',
        }),
        makeRun({
          id: 3,
          head_sha: otherBranchSha,
          head_branch: 'feature',
          created_at: '2026-12-03T00:00:00Z',
        }),
        makeRun({
          id: 4,
          head_sha: ancestorSha,
          created_at: '2026-12-02T00:00:00Z',
        }),
      ],
      isAncestor: (candidateSha) =>
        candidateSha === ancestorSha || candidateSha === olderAncestorSha,
    });

    assert.equal(baseSha, ancestorSha);
  });

  test('dispatch skips runs on the same head sha', () => {
    const baseSha = select({
      runs: [makeRun({ head_sha: HEAD_SHA })],
      isAncestor: () => true,
    });

    assert.equal(baseSha, '');
  });

  test('dispatch skips non-ancestors', () => {
    const nonAncestorSha = '7'.repeat(40);
    const ancestorSha = '8'.repeat(40);

    const baseSha = select({
      runs: [
        makeRun({
          id: 1,
          head_sha: ancestorSha,
          created_at: '2026-12-01T00:00:00Z',
        }),
        makeRun({
          id: 2,
          head_sha: nonAncestorSha,
          created_at: '2026-12-02T00:00:00Z',
        }),
      ],
      isAncestor: (candidateSha) => candidateSha === ancestorSha,
    });

    assert.equal(baseSha, ancestorSha);
  });

  test('no candidates yields empty base', () => {
    assert.equal(select({ runs: [] }), '');
  });
});
