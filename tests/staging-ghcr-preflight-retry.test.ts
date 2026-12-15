import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

const remoteScript = readFileSync(
  new URL('../scripts/deploy-staging-remote.sh', import.meta.url),
  'utf8'
);

function extractFunction(name: string): string {
  const start = remoteScript.indexOf(`\n${name}() {\n`);
  assert.ok(start >= 0, `${name} must exist in deploy-staging-remote.sh`);
  const end = remoteScript.indexOf('\n}\n', start);
  return remoteScript.slice(start + 1, end + 3);
}

/**
 * Runs the real preflight function with a fake `docker pull` that replays the given
 * outcomes in order (an empty string means success).
 */
function runPreflight(outcomes: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'classroompath-ghcr-preflight-'));
  const outcomesPath = join(dir, 'outcomes');
  const callsPath = join(dir, 'calls');
  writeFileSync(outcomesPath, outcomes.map((outcome) => outcome || 'OK').join('\n') + '\n');
  writeFileSync(callsPath, '');
  const script = `
set -euo pipefail
log_info() { echo "INFO $*"; }
log_warn() { echo "WARN $*"; }
log_error() { echo "ERROR $*"; }
sleep() { echo "sleep $*" >> "${callsPath}"; }
docker() {
  echo "docker $*" >> "${callsPath}"
  local outcome
  outcome="$(head -n 1 "${outcomesPath}")"
  sed -i '1d' "${outcomesPath}"
  if [ "$outcome" = "OK" ]; then echo "Digest: sha256:abc"; return 0; fi
  echo "$outcome" >&2
  return 1
}
${extractFunction('preflight_staging_release_candidate_image')}
preflight_staging_release_candidate_image migrations ghcr.io/example/migrations@sha256:abc
`;
  const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
  const calls = readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean);
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    pulls: calls.filter((call) => call.startsWith('docker pull')).length,
    sleeps: calls.filter((call) => call.startsWith('sleep')).length,
  };
}

const TOKEN_EOF =
  'Error response from daemon: failed to resolve reference "ghcr.io/example/migrations@sha256:abc": failed to authorize: failed to fetch oauth token: Post "https://ghcr.io/token": EOF';

describe('staging GHCR release-candidate preflight', () => {
  test('retries a transient registry network error and then passes', () => {
    const result = runPreflight([TOKEN_EOF, '']);

    assert.equal(result.status, 0, result.output);
    assert.equal(result.pulls, 2);
    assert.equal(result.sleeps, 1);
    assert.match(result.output, /transient registry error .*attempt 1/u);
  });

  test('fails after a bounded number of transient errors and names it a network error', () => {
    const result = runPreflight([TOKEN_EOF, TOKEN_EOF, TOKEN_EOF, TOKEN_EOF, TOKEN_EOF, '']);

    assert.equal(result.status, 1);
    assert.equal(result.pulls, 4);
    assert.match(result.output, /GHCR preflight failed for migrations image/u);
    assert.match(result.output, /Registry network error/u);
    assert.doesNotMatch(result.output, /Registry access or digest resolution failed/u);
  });

  test('does not retry denied access or a missing manifest', () => {
    for (const error of [
      'Error response from daemon: denied: requested access to the resource is denied',
      'Error response from daemon: manifest unknown',
    ]) {
      const result = runPreflight([error, '']);

      assert.equal(result.status, 1, error);
      assert.equal(result.pulls, 1, error);
      assert.match(result.output, /Registry access or digest resolution failed/u);
    }
  });
});
