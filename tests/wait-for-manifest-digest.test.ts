import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(
  new URL('../scripts/wait-for-manifest-digest.sh', import.meta.url)
);
const digest = `sha256:${'a'.repeat(64)}`;
const ref = `ghcr.io/example/app@${digest}`;
const workDir = mkdtempSync(join(tmpdir(), 'wait-for-manifest-digest-'));

after(() => rmSync(workDir, { recursive: true, force: true }));

// A fake `imagetools inspect` that fails the first `failures` calls the way GHCR
// does while a freshly pushed manifest is not yet readable, then succeeds.
function fakeInspect(name: string, failures: number, output = `Name: ${ref}\nDigest: ${digest}\n`) {
  const counter = join(workDir, `${name}.count`);
  writeFileSync(counter, '0');
  const fake = join(workDir, `${name}.sh`);
  writeFileSync(
    fake,
    `#!/usr/bin/env bash
count=$(( $(cat '${counter}') + 1 ))
echo "$count" > '${counter}'
if [ "$count" -le ${failures} ]; then
  echo "ERROR: ${ref}: not found" >&2
  exit 1
fi
printf '%s' '${output}'
`
  );
  chmodSync(fake, 0o755);
  return { fake, calls: () => Number(readFileSync(counter, 'utf8').trim()) };
}

function run(inspectCommand: string, deadlineSeconds: string) {
  return spawnSync('bash', [scriptPath, ref], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      MANIFEST_INSPECT_COMMAND: inspectCommand,
      MANIFEST_WAIT_DEADLINE_SECONDS: deadlineSeconds,
      MANIFEST_WAIT_INTERVAL_SECONDS: '0',
    },
  });
}

describe('wait-for-manifest-digest.sh', () => {
  test('keeps polling past the old 36-attempt budget until the registry serves the manifest', () => {
    const { fake, calls } = fakeInspect('slow', 40);
    const result = run(fake, '30');

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), digest);
    assert.equal(calls(), 41);
    assert.match(result.stderr, /Resolved manifest digest for .* on attempt 41 after \d+s/u);
  });

  test('reports the registry error instead of discarding it, once per distinct error', () => {
    const { fake } = fakeInspect('noisy', 3);
    const result = run(fake, '30');

    assert.equal(result.status, 0, result.stderr);
    const errorLines = result.stderr
      .split('\n')
      .filter((line) => line.includes('Manifest not readable yet'));
    assert.equal(errorLines.length, 1, result.stderr);
    assert.match(errorLines[0] ?? '', /attempt 1\): ERROR: .*: not found/u);
  });

  test('fails at the deadline with the last registry error', () => {
    const { fake } = fakeInspect('never', 1_000_000);
    const result = run(fake, '1');

    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(
      result.stderr,
      /::error::Timed out after \d+s \(\d+ attempts\) waiting for manifest digest for .*; last error: ERROR: .*: not found/u
    );
  });

  test('rejects a resolved digest that differs from the immutable ref it inspected', () => {
    const other = `sha256:${'b'.repeat(64)}`;
    const { fake } = fakeInspect('mismatch', 0, `Name: ${ref}\nDigest: ${other}\n`);
    const result = run(fake, '30');

    assert.equal(result.status, 1);
    assert.match(result.stderr, /resolved to sha256:b+, not the requested sha256:a+/u);
  });
});
