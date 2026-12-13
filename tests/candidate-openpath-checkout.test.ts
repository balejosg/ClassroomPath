import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { checkoutCandidateOpenPath } from '../scripts/lib/candidate-openpath-checkout.mjs';

// Hooks export GIT_DIR and friends, which would redirect these throwaway repositories.
for (const name of Object.keys(process.env)) {
  if (name.startsWith('GIT_')) delete process.env[name];
}

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd, encoding: 'utf8' }
  ).trim();
}

test('uses the OpenPath pinned by the candidate, not the newer one checked out', () => {
  const root = mkdtempSync(join(tmpdir(), 'candidate-openpath-test-'));
  try {
    const openpath = join(root, 'upstream/openpath');
    mkdirSync(openpath, { recursive: true });
    git(root, 'init', '-q');
    git(openpath, 'init', '-q');
    const commitOpenPath = (content: string) => {
      writeFileSync(join(openpath, 'agent.ps1'), content);
      git(openpath, 'add', '.');
      git(openpath, 'commit', '-qm', content);
      return git(openpath, 'rev-parse', 'HEAD');
    };
    const pinned = commitOpenPath('candidate');
    git(root, 'update-index', '--add', '--cacheinfo', `160000,${pinned},upstream/openpath`);
    git(root, 'commit', '-qm', 'candidate');
    const candidateSha = git(root, 'rev-parse', 'HEAD');
    commitOpenPath('newer main');

    const checkout = checkoutCandidateOpenPath({ projectRoot: root, candidateSha });
    assert.equal(checkout.openpathSha, pinned);
    assert.equal(readFileSync(join(checkout.path, 'agent.ps1'), 'utf8'), 'candidate');
    assert.equal(readFileSync(join(openpath, 'agent.ps1'), 'utf8'), 'newer main');
    checkout.cleanup();
    assert.equal(existsSync(checkout.path), false);
    assert.throws(() => checkoutCandidateOpenPath({ projectRoot: root, candidateSha: 'main' }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
