import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

const projectRoot = resolve(import.meta.dirname, '..');
const APP_SHA = 'a'.repeat(40);
const OPENPATH_SHA = 'b'.repeat(40);

let root = '';

function writeStub(name: string, body: string) {
  const path = join(root, 'bin', name);
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
}

function run(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync('bash', ['scripts/promote-current-staging-candidate.sh', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      HOME: root,
      GH_TOKEN: 'token',
      STUB_LOG: join(root, 'calls.log'),
      ...env,
    },
  });
  const calls = existsSync(join(root, 'calls.log'))
    ? readFileSync(join(root, 'calls.log'), 'utf8')
    : '';
  return { ...result, calls };
}

describe('promotion of an explicit release candidate', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'promote-wrapper-'));
    mkdirSync(join(root, 'bin'));
    mkdirSync(join(root, 'scripts'));
    cpSync(join(projectRoot, 'scripts/lib'), join(root, 'scripts/lib'), { recursive: true });
    cpSync(
      join(projectRoot, 'scripts/promote-current-staging-candidate.sh'),
      join(root, 'scripts/promote-current-staging-candidate.sh')
    );
    writeStub(
      'node',
      `echo "node $*" >> "$STUB_LOG"
case "$1" in
  */wait-for-release-candidate.mjs) printf 'APP_SHA=${APP_SHA}\\nopenpath_sha=${OPENPATH_SHA}\\n' ;;
  */verify-production-host-state.mjs) exit "\${HOST_STATE_EXIT:-0}" ;;
  */prepromotion-fleet-soak.mjs) exit "\${SOAK_EXIT:-0}" ;;
esac`
    );
    writeStub('npm', 'echo "npm $*" >> "$STUB_LOG"');
    writeStub('ssh', 'echo "ssh $*" >> "$STUB_LOG"; exit 1');
    writeStub('git', `printf '%b' "\${REMOTE_TAGS:-}"`);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('promotes it without asking staging which candidate it holds', () => {
    const result = run(['--rc-run-id', '123']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.calls,
      /npm run release:promote -- --rc-run-id 123 --auto-tag --execute\n$/u
    );
    assert.doesNotMatch(result.calls, /^ssh/mu);
  });

  test('--stop-before-tag reaches the orchestrator', () => {
    const result = run(['--rc-run-id', '123', '--stop-before-tag']);
    assert.match(result.calls, /--auto-tag --execute --stop-before-tag\n$/u);
  });

  test('--dry-run checks the soak and never executes', () => {
    const result = run(['--rc-run-id', '123', '--dry-run']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.calls,
      new RegExp(`prepromotion-fleet-soak.mjs promotion --openpath-sha ${OPENPATH_SHA}`, 'u')
    );
    assert.doesNotMatch(result.calls, /--execute/u);
    const blocked = run(['--rc-run-id', '123', '--dry-run'], { SOAK_EXIT: '10' });
    assert.notEqual(blocked.status, 0);
  });

  test('never creates a second tag for an already tagged candidate', () => {
    const tags = `${'c'.repeat(40)}\\trefs/tags/v1.2.9\\n${APP_SHA}\\trefs/tags/v1.2.9^{}\\n`;
    const live = run(['--rc-run-id', '123'], { REMOTE_TAGS: tags });
    assert.equal(live.status, 0, live.stderr);
    assert.match(live.stdout, /already in production as v1\.2\.9/u);
    assert.match(live.calls, /--tag v1\.2\.9 /u);
    assert.doesNotMatch(live.calls, /^npm/mu);

    const notLive = run(['--rc-run-id', '123'], { REMOTE_TAGS: tags, HOST_STATE_EXIT: '1' });
    assert.notEqual(notLive.status, 0);
    assert.doesNotMatch(notLive.calls, /^npm/mu);
  });

  test('rejects a malformed run ID', () => {
    assert.equal(run(['--rc-run-id', 'latest']).status, 2);
    assert.equal(run(['--rc-run-id']).status, 2);
  });
});
