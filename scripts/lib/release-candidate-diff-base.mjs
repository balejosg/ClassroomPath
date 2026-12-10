#!/usr/bin/env node

/**
 * Selects the release-candidate diff base for push and manual dispatch runs.
 *
 * Invoked by: `scripts/resolve-release-candidate-diff-base.mjs`; tested by
 * `tests/release-candidate-diff-base.test.ts`.
 * Usage: (library module, not invoked directly)
 */

export const RELEASE_CANDIDATE_PUSH_BRANCH = 'main';
export const ZERO_SHA = '0'.repeat(40);

const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidCommitSha(value) {
  return typeof value === 'string' && COMMIT_SHA_PATTERN.test(value) && value !== ZERO_SHA;
}

/**
 * @typedef {object} ReleaseCandidateWorkflowRun
 * @property {number|string} [id]
 * @property {string} [event]
 * @property {string} [head_branch]
 * @property {string} [conclusion]
 * @property {string} [head_sha]
 * @property {string} [created_at]
 */

/**
 * @param {ReleaseCandidateWorkflowRun} run
 * @returns {number}
 */
function runTimestamp(run) {
  const timestamp = Date.parse(run?.created_at ?? '');
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

/**
 * @param {ReleaseCandidateWorkflowRun} left
 * @param {ReleaseCandidateWorkflowRun} right
 * @returns {number}
 */
function compareRunsNewestFirst(left, right) {
  const timestampDelta = runTimestamp(right) - runTimestamp(left);
  if (timestampDelta !== 0) {
    return timestampDelta;
  }

  return (Number(right?.id) || 0) - (Number(left?.id) || 0);
}

/**
 * @param {ReleaseCandidateWorkflowRun[]} runs
 * @returns {ReleaseCandidateWorkflowRun[]}
 */
function sortRunsNewestFirst(runs) {
  return [...runs].sort(compareRunsNewestFirst);
}

/**
 * Resolve the commit the release-candidate detector should diff against.
 *
 * Push events use `event.before` when it is a real commit. Manual dispatches
 * (and first pushes whose `before` is all zeros) fall back to the newest
 * successful push run on `main` whose head is an ancestor of the dispatched
 * commit. An empty result means "no safe base", so the detector rebuilds every
 * image family, which is the pre-existing behaviour.
 *
 * @param {object} input
 * @param {string} input.eventName
 * @param {string} input.eventBefore
 * @param {string} input.headSha
 * @param {ReleaseCandidateWorkflowRun[]} input.runs
 * @param {(candidateSha: string, headSha: string) => boolean} input.isAncestor
 * @returns {string}
 */
export function selectReleaseCandidateDiffBase({
  eventName,
  eventBefore,
  headSha,
  runs,
  isAncestor,
}) {
  if (eventName === 'push' && isValidCommitSha(eventBefore)) {
    return eventBefore;
  }

  if (typeof isAncestor !== 'function') {
    throw new TypeError(
      'selectReleaseCandidateDiffBase requires an isAncestor(candidateSha, headSha) function'
    );
  }

  if (!isValidCommitSha(headSha)) {
    return '';
  }

  const candidates = sortRunsNewestFirst(Array.isArray(runs) ? runs : []).filter(
    (run) =>
      run?.event === 'push' &&
      run?.head_branch === RELEASE_CANDIDATE_PUSH_BRANCH &&
      run?.conclusion === 'success' &&
      isValidCommitSha(run?.head_sha) &&
      run.head_sha !== headSha
  );

  for (const run of candidates) {
    const candidateSha = String(run.head_sha);
    if (isAncestor(candidateSha, headSha)) {
      return candidateSha;
    }
  }

  return '';
}
