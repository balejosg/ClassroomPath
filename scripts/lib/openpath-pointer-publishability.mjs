/**
 * Decides whether a ClassroomPath push may move the upstream/openpath pointer to an OpenPath SHA.
 *
 * Invoked by: Imported by `check-openpath-pointer-push.mjs` (pre-push hook); tested by
 * `openpath-pointer-publishability.test.ts`.
 * Usage: (library module, not invoked directly)
 *
 * Release Candidate Images needs the OpenPath promotion contract for the exact pinned SHA, and
 * only that SHA's own Release Installation Scripts run publishes it. A SHA in the middle of a
 * multi-commit OpenPath push gets no run, and a superseded one gets a cancelled run, so pinning
 * either turns ClassroomPath main red until someone moves the pointer again.
 */
import {
  describeOpenPathPublisherStatus,
  OPENPATH_PROMOTION_CONTRACT_PUBLISHER_WORKFLOW,
} from './openpath-promotion-contract.mjs';

const ZERO_SHA = /^0{40}$/u;
const SHA40 = /^[0-9a-f]{40}$/u;

/**
 * @param {{
 *   pushLines: string[];
 *   gitlinkAt: (commit: string) => string | null;
 *   remoteMainGitlink: () => string | null;
 * }} options
 * @returns {Array<{ localSha: string; openpathSha: string; previousSha: string | null }>}
 */
export function findChangedOpenPathPointers({ pushLines, gitlinkAt, remoteMainGitlink }) {
  const changed = [];
  for (const line of pushLines) {
    const [localRef, localSha, remoteRef, remoteSha] = String(line).trim().split(/\s+/u);
    if (!localRef || remoteRef !== 'refs/heads/main') continue;
    if (localRef === '(delete)' || !SHA40.test(localSha ?? '') || ZERO_SHA.test(localSha)) continue;

    const openpathSha = gitlinkAt(localSha);
    if (!openpathSha) continue;
    const previousSha =
      (remoteSha && !ZERO_SHA.test(remoteSha) ? gitlinkAt(remoteSha) : null) ?? remoteMainGitlink();
    if (openpathSha !== previousSha) {
      changed.push({ localSha, openpathSha, previousSha });
    }
  }
  return changed;
}

/**
 * @param {{
 *   sha: string;
 *   readPublisherStatus: () => Promise<import('./openpath-promotion-contract.mjs').OpenPathPublisherStatus>;
 *   appearanceGraceMs?: number;
 *   pollMs?: number;
 *   now?: () => number;
 *   sleep?: (ms: number) => Promise<unknown>;
 *   log?: (message: string) => void;
 * }} options
 * @returns {Promise<{ ok: boolean; message: string }>}
 */
export async function checkOpenPathPointerPublishable({
  sha,
  readPublisherStatus,
  appearanceGraceMs = 120_000,
  pollMs = 10_000,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = () => {},
}) {
  const remedy =
    `Push OpenPath first and point upstream/openpath at an OpenPath SHA whose own ` +
    `'${OPENPATH_PROMOTION_CONTRACT_PUBLISHER_WORKFLOW.name}' run succeeded or is still running ` +
    `(normally the head of an OpenPath push).`;
  const start = now();

  for (;;) {
    const status = await readPublisherStatus();
    if (status.state === 'succeeded' || status.state === 'pending') {
      return { ok: true, message: describeOpenPathPublisherStatus(status, sha) };
    }
    if (status.state === 'failed') {
      return { ok: false, message: `${describeOpenPathPublisherStatus(status, sha)} ${remedy}` };
    }

    // `none` right after an OpenPath push is normal for a few seconds; `unknown` may be a
    // transient API error. Both get the same bounded grace before failing closed.
    if (now() - start >= appearanceGraceMs) {
      const reason =
        status.state === 'none'
          ? `${describeOpenPathPublisherStatus(status, sha)} A SHA in the middle of a multi-commit OpenPath push never gets its own run.`
          : describeOpenPathPublisherStatus(status, sha);
      return { ok: false, message: `${reason} ${remedy}` };
    }
    log(`Waiting for OpenPath release run of ${sha} (${status.state})...`);
    await sleep(pollMs);
  }
}
