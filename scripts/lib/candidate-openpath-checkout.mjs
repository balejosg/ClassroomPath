// @ts-check
/**
 * Library: temporary checkout of the exact OpenPath that a ClassroomPath candidate pins.
 *
 * The Windows canary copies OpenPath files over the installed candidate agent. Taking them
 * from the operator checkout mixes a newer main into an older candidate and breaks it.
 *
 * Invoked by: Imported by `scripts/prepromotion-windows-evidence.mjs`; tested by `candidate-openpath-checkout.test.ts`.
 * Usage: (library module, not invoked directly)
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * @param {{ projectRoot: string; candidateSha: string }} options
 * @returns {{ path: string; openpathSha: string; cleanup: () => void }}
 */
export function checkoutCandidateOpenPath({ projectRoot, candidateSha }) {
  if (!/^[0-9a-f]{40}$/.test(candidateSha)) {
    throw new Error('--candidate-openpath requires --target-sha with a full ClassroomPath SHA');
  }
  /** @param {string[]} args */
  const git = (args) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8' }).trim();
  const openpathSha = git(['rev-parse', `${candidateSha}:upstream/openpath`]);
  const path = mkdtempSync(join(tmpdir(), 'candidate-openpath-'));
  const cleanup = () => rmSync(path, { recursive: true, force: true });
  try {
    git(['clone', '--quiet', '--no-checkout', join(projectRoot, 'upstream/openpath'), path]);
    git(['-C', path, 'checkout', '--quiet', '--detach', openpathSha]);
  } catch (error) {
    cleanup();
    throw error;
  }
  return { path, openpathSha, cleanup };
}
