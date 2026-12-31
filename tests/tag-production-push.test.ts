import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, test } from 'node:test';

const projectRoot = resolve(import.meta.dirname, '..');
const temporaryRoots: string[] = [];
const CANDIDATE_SHA = 'a'.repeat(40);
const OPENPATH_SHA = 'b'.repeat(40);
const RELEASE_ID = 'c'.repeat(64);
const KEY_MATERIAL = 'SECRET-KEY-MATERIAL-DO-NOT-COPY-0123456789';

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temporaryRoots.push(dir);
  return dir;
}

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content, { encoding: 'utf8', mode: 0o755 });
  chmodSync(path, 0o755);
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function createPushFixture({ existingTag = false } = {}) {
  const fixtureRoot = makeTempDir('classroompath-tag-push-');
  const root = join(fixtureRoot, 'a', 'b', 'worktree');
  const fakeBin = join(fixtureRoot, 'bin');
  const gitLog = join(fixtureRoot, 'git.log');
  const sshLog = join(fixtureRoot, 'ssh.log');
  const contractFile = join(fixtureRoot, 'openpath-contract.json');
  const bundleFile = join(fixtureRoot, 'release-bundle.json');
  const stagingCurrentFile = join(fixtureRoot, 'staging-current.env');
  const stagingVerificationFile = join(fixtureRoot, 'staging-verification.env');
  const tagName = 'v9.9.21';

  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true });
  mkdirSync(join(root, 'config'), { recursive: true });
  mkdirSync(fakeBin, { recursive: true });
  for (const relativePath of [
    'scripts/tag-production-release.sh',
    'scripts/require-main-branch.sh',
    'scripts/require-canonical-operator-tooling.sh',
    'scripts/lib/common.sh',
    'scripts/lib/github-token.sh',
    'scripts/lib/production-tag.sh',
    'scripts/lib/production-tag-push.sh',
    'config/github-known-hosts',
  ]) {
    cpSync(resolve(projectRoot, relativePath), join(root, relativePath));
  }
  writeFileSync(contractFile, '{"fixture":true}\n', 'utf8');
  writeFileSync(bundleFile, '{}\n', 'utf8');
  const contractSha256 = sha256File(contractFile);
  writeFileSync(
    stagingCurrentFile,
    [
      `APP_SHA=${CANDIDATE_SHA}`,
      `RELEASE_ID=${RELEASE_ID}`,
      'RC_RUN_ID=123',
      `OPENPATH_SHA=${OPENPATH_SHA}`,
      `OPENPATH_CONTRACT_SHA256=${contractSha256}`,
      'IMAGE_SOURCE=release-candidate',
      '',
    ].join('\n'),
    'utf8'
  );
  writeFileSync(
    stagingVerificationFile,
    [
      `STAGING_VERIFIED_APP_SHA=${CANDIDATE_SHA}`,
      `STAGING_VERIFIED_RELEASE_ID=${RELEASE_ID}`,
      'STAGING_VERIFIED_RC_RUN_ID=123',
      `STAGING_VERIFIED_OPENPATH_SHA=${OPENPATH_SHA}`,
      `STAGING_VERIFIED_OPENPATH_CONTRACT_SHA256=${contractSha256}`,
      'STAGING_VERIFIED_IMAGE_SOURCE=release-candidate',
      'STAGING_VERIFICATION_STATE=success',
      '',
    ].join('\n'),
    'utf8'
  );

  writeExecutable(
    join(fakeBin, 'node'),
    `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "scripts/promotion-evidence-cli.mjs" ] && [ "\${2:-}" = "write-tag-message" ]; then
  shift 2
  output=""
  tag=""
  release_id=""
  rc_run_id=""
  classroompath_sha=""
  openpath_sha=""
  contract_sha=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --output) output="$2"; shift 2 ;;
      --tag) tag="$2"; shift 2 ;;
      --release-id) release_id="$2"; shift 2 ;;
      --rc-run-id) rc_run_id="$2"; shift 2 ;;
      --classroompath-sha) classroompath_sha="$2"; shift 2 ;;
      --openpath-sha) openpath_sha="$2"; shift 2 ;;
      --contract-sha256) contract_sha="$2"; shift 2 ;;
      *) shift ;;
    esac
  done
  cat >"$output" <<EOF
ClassroomPath production release $tag
ClassroomPath-Release-Id: $release_id
ClassroomPath-RC-Run-Id: $rc_run_id
ClassroomPath-SHA: $classroompath_sha
OpenPath-SHA: $openpath_sha
OpenPath-Contract-SHA256: $contract_sha
EOF
fi
exit 0
`
  );

  writeExecutable(
    join(fakeBin, 'git'),
    `#!/usr/bin/env bash
set -euo pipefail
printf 'ARGV=%s GIT_SSH_COMMAND=%s\\n' "$*" "\${GIT_SSH_COMMAND:-}" >> "$FAKE_GIT_LOG"
if [ "\${1:-}" = "-c" ]; then
  for argument in "$@"; do
    if [ "$argument" = "push" ]; then
      exit 0
    fi
  done
  exit 1
fi
case "\${1:-}" in
  config)
    if [ "\${2:-}" = "--get" ] && [ "\${3:-}" = "remote.origin.url" ]; then
      printf '%s\\n' 'https://github.com/example/ClassroomPath.git'
      exit 0
    fi
    exit 0
    ;;
  symbolic-ref)
    printf '%s\\n' main
    exit 0
    ;;
  fetch|merge-base)
    exit 0
    ;;
  diff)
    exit 0
    ;;
  cat-file)
    if [ "\${2:-}" = "-e" ]; then exit 0; fi
    if [ "\${2:-}" = "-t" ]; then printf '%s\\n' tag; exit 0; fi
    exit 0
    ;;
  ls-remote)
    if [ "\${FAKE_EXISTING_TAG:-0}" = "1" ]; then
      printf '1111111111111111111111111111111111111111\\trefs/tags/${tagName}\\n'
    fi
    exit 0
    ;;
  rev-parse)
    case "\${*:-}" in
      *"--verify"*)
        if [ "\${FAKE_EXISTING_TAG:-0}" = "1" ]; then
          printf '%s\\n' '1111111111111111111111111111111111111111'
          exit 0
        fi
        exit 1
        ;;
      *":upstream/openpath"*)
        printf '%s\\n' '${OPENPATH_SHA}'
        exit 0
        ;;
      *"^{commit}"*)
        printf '%s\\n' '${CANDIDATE_SHA}'
        exit 0
        ;;
      *"origin/main"*|*"HEAD"*)
        printf '%s\\n' '${CANDIDATE_SHA}'
        exit 0
        ;;
    esac
    exit 0
    ;;
  for-each-ref)
    cat <<'EOF'
ClassroomPath production release ${tagName}
ClassroomPath-Release-Id: ${RELEASE_ID}
ClassroomPath-RC-Run-Id: 123
ClassroomPath-SHA: ${CANDIDATE_SHA}
OpenPath-SHA: ${OPENPATH_SHA}
OpenPath-Contract-SHA256: ${contractSha256}
EOF
    exit 0
    ;;
  tag)
    exit 0
    ;;
  *)
    exit 0
    ;;
esac
`
  );

  writeExecutable(
    join(fakeBin, 'ssh'),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$FAKE_SSH_LOG"
exit 0
`
  );

  const keyFile = join(fixtureRoot, 'production-tag-deploy-key');
  writeFileSync(keyFile, `${KEY_MATERIAL}\n`, { mode: 0o600 });

  const args = [
    'scripts/tag-production-release.sh',
    tagName,
    '--rc-run-id',
    '123',
    '--candidate-sha',
    CANDIDATE_SHA,
    '--release-id',
    RELEASE_ID,
    '--openpath-sha',
    OPENPATH_SHA,
    '--contract-sha256',
    contractSha256,
    '--bundle-file',
    bundleFile,
    '--contract-file',
    contractFile,
    '--staging-current',
    stagingCurrentFile,
    '--staging-verification',
    stagingVerificationFile,
  ];
  const baseEnv: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
    HOME: fixtureRoot,
    GH_TOKEN: 'fixture-token',
    GITHUB_TOKEN: 'fixture-token',
    FAKE_GIT_LOG: gitLog,
    FAKE_SSH_LOG: sshLog,
    FAKE_EXISTING_TAG: existingTag ? '1' : '0',
  };

  return {
    fixtureRoot,
    root,
    keyFile,
    gitLog,
    sshLog,
    args,
    baseEnv,
    tagName,
  };
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('production tag deploy key push', () => {
  test('repository known_hosts pins the published GitHub ed25519 fingerprint', () => {
    const lines = readFileSync(resolve(projectRoot, 'config/github-known-hosts'), 'utf8')
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    const ed25519 = lines.find((line) => line.startsWith('github.com ssh-ed25519 '));
    assert.ok(ed25519, 'github.com ed25519 key must be present');
    const blob = Buffer.from(ed25519.split(/\s+/u)[2], 'base64');
    const fingerprint = `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/u, '')}`;
    assert.equal(fingerprint, 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU');
    assert.ok(lines.some((line) => line.startsWith('github.com ssh-rsa ')));
  });

  test('fails early without a key and never creates a tag', () => {
    const fixture = createPushFixture();
    const result = spawnSync('bash', fixture.args, {
      cwd: fixture.root,
      env: fixture.baseEnv,
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(
      `${result.stdout}${result.stderr}`,
      /production tags are created only by the production promotion workflow/u
    );
    const log = existsSync(fixture.gitLog) ? readFileSync(fixture.gitLog, 'utf8') : '';
    assert.doesNotMatch(log, /tag -a/u);
    assert.doesNotMatch(log, / push /u);
  });

  test('pushes with the indicated key file without copying its content', () => {
    const fixture = createPushFixture();
    const result = spawnSync('bash', fixture.args, {
      cwd: fixture.root,
      env: {
        ...fixture.baseEnv,
        PROMOTION_TAG_PUSH_KEY_FILE: fixture.keyFile,
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const log = readFileSync(fixture.gitLog, 'utf8');
    assert.match(log, /core\.sshCommand=ssh -F \/dev\/null -i/u);
    assert.match(log, /GlobalKnownHostsFile=\/dev\/null/u);
    assert.match(log, /IdentitiesOnly=yes/u);
    assert.match(log, /StrictHostKeyChecking=yes/u);
    assert.match(log, /UserKnownHostsFile=.*config\/github-known-hosts/u);
    assert.match(log, new RegExp(fixture.keyFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(log, /-c core\.hooksPath=\/dev\/null/u);
    assert.match(log, /push/u);
    assert.match(log, /--no-recurse-submodules/u);
    assert.match(log, / -- git@github\.com:example\/ClassroomPath\.git /u);
    assert.match(log, new RegExp(`refs/tags/${fixture.tagName}:refs/tags/${fixture.tagName}`));
    assert.doesNotMatch(log, new RegExp(KEY_MATERIAL));
    assert.equal(statSync(fixture.keyFile).mode & 0o777, 0o600);
    assert.equal(existsSync(fixture.sshLog) ? readFileSync(fixture.sshLog, 'utf8') : '', '');

    const walk = (directory: string): string[] =>
      readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const full = join(directory, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
      });
    for (const file of walk(fixture.fixtureRoot)) {
      if (file === fixture.keyFile) continue;
      const content = readFileSync(file, 'utf8');
      assert.ok(!content.includes(KEY_MATERIAL), `key material leaked into ${file}`);
    }
  });

  test('is idempotent when the same exact tag already exists on origin', () => {
    const fixture = createPushFixture({ existingTag: true });
    const result = spawnSync('bash', fixture.args, {
      cwd: fixture.root,
      env: {
        ...fixture.baseEnv,
        PROMOTION_TAG_PUSH_KEY_FILE: fixture.keyFile,
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /idempotent success/u);
    const log = readFileSync(fixture.gitLog, 'utf8');
    assert.doesNotMatch(log, /push/u);
    assert.doesNotMatch(log, /tag -a/u);
  });
});

describe('production tag local verification helper', () => {
  test('accepts only an annotated local tag pointing at the expected commit', () => {
    const dir = makeTempDir('classroompath-tag-verify-');
    const git = (...args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    assert.equal(git('init', '--quiet').status, 0);
    assert.equal(git('config', 'user.name', 'Tag Fixture').status, 0);
    assert.equal(git('config', 'user.email', 'fixture@example.invalid').status, 0);
    writeFileSync(join(dir, 'file.txt'), 'fixture\n', 'utf8');
    assert.equal(git('add', 'file.txt').status, 0);
    assert.equal(git('commit', '--quiet', '-m', 'first').status, 0);
    const expectedSha = git('rev-parse', 'HEAD').stdout.trim();
    assert.equal(git('tag', 'lightweight').status, 0);
    assert.equal(git('tag', '-a', 'annotated', '-m', 'annotated tag').status, 0);
    writeFileSync(join(dir, 'other.txt'), 'other\n', 'utf8');
    assert.equal(git('add', 'other.txt').status, 0);
    assert.equal(git('commit', '--quiet', '-m', 'second').status, 0);
    assert.equal(git('tag', '-a', 'wrong', '-m', 'wrong tag').status, 0);

    const runVerify = (tag: string, sha: string) =>
      spawnSync(
        'bash',
        [
          '-c',
          [
            'set -euo pipefail',
            `source ${JSON.stringify(resolve(projectRoot, 'scripts/lib/production-tag-push.sh'))}`,
            'die() { echo "$1" >&2; exit "${2:-1}"; }',
            'production_tag_verify_local_annotated_tag "$1" "$2"',
          ].join('\n'),
          'verify-tag',
          tag,
          sha,
        ],
        { cwd: dir, encoding: 'utf8' }
      );

    const accepted = runVerify('annotated', expectedSha);
    assert.equal(accepted.status, 0, accepted.stderr);
    const lightweight = runVerify('lightweight', expectedSha);
    assert.notEqual(lightweight.status, 0);
    assert.match(lightweight.stderr, /not an annotated tag/u);
    const wrong = runVerify('wrong', expectedSha);
    assert.notEqual(wrong.status, 0);
    assert.match(wrong.stderr, /points at/u);
  });
});
