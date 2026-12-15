#!/usr/bin/env node
/**
 * Pre-push guard: refuses a main push that pins upstream/openpath to an OpenPath SHA that will
 * never get a published promotion contract (no own release run, or a cancelled/failed one).
 *
 * Invoked by: `.husky/pre-push` with the hook's ref lines on stdin.
 * Usage: printf '%s\n' "$PUSH_REFS" | node scripts/check-openpath-pointer-push.mjs
 * Env: GITHUB_TOKEN or GH_TOKEN (optional; the OpenPath repository is public).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import {
  checkOpenPathPointerPublishable,
  findChangedOpenPathPointers,
} from './lib/openpath-pointer-publishability.mjs';
import { createOpenPathPublisherStatusReader } from './lib/openpath-promotion-contract.mjs';

const OPENPATH_REPO = 'balejosg/OpenPath';

function gitlinkAt(commit) {
  try {
    return execFileSync('git', ['rev-parse', `${commit}:upstream/openpath`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

async function main() {
  const pushLines = readFileSync(0, 'utf8')
    .split('\n')
    .filter((line) => line.trim());
  const changed = findChangedOpenPathPointers({
    pushLines,
    gitlinkAt,
    remoteMainGitlink: () => gitlinkAt('refs/remotes/origin/main'),
  });
  if (changed.length === 0) return 0;

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined;
  let failed = false;
  for (const { openpathSha } of changed) {
    const result = await checkOpenPathPointerPublishable({
      sha: openpathSha,
      readPublisherStatus: createOpenPathPublisherStatusReader({
        repo: OPENPATH_REPO,
        sha: openpathSha,
        token,
      }),
      log: (message) => console.error(message),
    });
    if (result.ok) {
      console.log(
        `Pre-push: upstream/openpath ${openpathSha.slice(0, 12)} is publishable: ${result.message}`
      );
    } else {
      console.error(`Pre-push: refusing to pin upstream/openpath to ${openpathSha}.`);
      console.error(result.message);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

process.exitCode = await main();
