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
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { buildReleaseBundle, buildReleaseBundleArtifacts } from '../scripts/lib/release-bundle.mjs';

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

describe('full candidate dry-run path without node_modules', () => {
  function buildBundleArtifactBytes(classroomPathSha: string, openpathSha: string) {
    const digest = '1'.repeat(64);
    const contract = {
      schemaVersion: 2,
      openpathSha,
      openpathVersion: '4.1.0',
      interfaces: { wrapperIntegration: 1, windowsOfflineInstaller: 1, readiness: 1 },
      components: {
        linuxAgent: {
          sourceSha: openpathSha,
          inputsSha256: digest,
          packageName: 'openpath-dnsmasq',
          packageVersion: '0.0.20260830211724-1',
          aptSuite: 'unstable',
          filename: 'pool/unstable/main/openpath-dnsmasq_0.0.20260830211724-1_amd64.deb',
          sha256: digest,
        },
        windowsOfflineInstaller: {
          sourceSha: openpathSha,
          inputsSha256: digest,
          version: '4.1.0',
          releaseTag: `scripts-v4.1.0-${openpathSha.slice(0, 7)}`,
          templateAsset: 'OpenPath-Windows-Setup-Template.exe',
          templateSha256: digest,
          payloadManifestAsset: 'payload-manifest.json',
          payloadManifestSha256: digest,
        },
        browserPolicy: {
          sourceSha: openpathSha,
          inputsSha256: digest,
          firefoxExtensionVersion: '2.0.1',
          browserPolicySpecSha256: digest,
        },
      },
    };
    const contractBytes = Buffer.from(`${JSON.stringify(contract, null, 2)}\n`, 'utf8');
    const contractSha256 = createHash('sha256').update(contractBytes).digest('hex');
    const bundle = buildReleaseBundle({
      classroomPathSha,
      openPath: { sourceSha: openpathSha, contractSha256 },
      images: Object.fromEntries(
        ['gateway', 'migrations', 'openpathFirefoxAssets', 'openpathApi', 'spa', 'verifier'].map(
          (name) => [name, `ghcr.io/balejosg/classroompath-${name}@sha256:${digest}`]
        )
      ),
    });
    const artifact = buildReleaseBundleArtifacts({ bundle, contractBytes });
    return { bundleBytes: artifact.bundleBytes, contractBytes, releaseId: artifact.releaseId };
  }

  test('runs wrapper dry-run with fake ssh and gh and no node_modules or git identity', () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'promote-dry-run-full-'));
    try {
      for (const entry of ['scripts', 'config']) {
        cpSync(join(projectRoot, entry), join(fixtureRoot, entry), { recursive: true });
      }
      cpSync(join(projectRoot, 'package.json'), join(fixtureRoot, 'package.json'));
      assert.equal(existsSync(join(fixtureRoot, 'node_modules')), false);

      const candidateSha = 'a'.repeat(40);
      let prodOpenpathSha = '';
      let candidateOpenpathSha = '';
      const upstreamRoot = join(fixtureRoot, 'upstream', 'openpath');
      mkdirSync(upstreamRoot, { recursive: true });
      const git = (...args: string[]) =>
        spawnSync('git', args, { cwd: upstreamRoot, encoding: 'utf8' });
      assert.equal(git('init', '--quiet').status, 0);
      assert.equal(git('config', 'user.name', 'Fixture').status, 0);
      assert.equal(git('config', 'user.email', 'fixture@example.invalid').status, 0);
      mkdirSync(join(upstreamRoot, 'linux'), { recursive: true });
      writeFileSync(join(upstreamRoot, 'linux', 'change.sh'), 'one\n', 'utf8');
      assert.equal(git('add', '.').status, 0);
      assert.equal(git('commit', '--quiet', '-m', 'production openpath').status, 0);
      prodOpenpathSha = git('rev-parse', 'HEAD').stdout.trim();
      writeFileSync(join(upstreamRoot, 'linux', 'change.sh'), 'two\n', 'utf8');
      assert.equal(git('add', '.').status, 0);
      assert.equal(git('commit', '--quiet', '-m', 'candidate openpath').status, 0);
      candidateOpenpathSha = git('rev-parse', 'HEAD').stdout.trim();

      const originDir = join(fixtureRoot, 'origin.git');
      spawnSync('git', ['init', '--bare', '--quiet', originDir], { encoding: 'utf8' });
      spawnSync('git', ['init', '--quiet'], { cwd: fixtureRoot, encoding: 'utf8' });
      spawnSync('git', ['config', 'user.name', 'Fixture'], { cwd: fixtureRoot });
      spawnSync('git', ['config', 'user.email', 'fixture@example.invalid'], {
        cwd: fixtureRoot,
      });
      spawnSync('git', ['add', 'package.json'], { cwd: fixtureRoot });
      spawnSync('git', ['commit', '--quiet', '-m', 'base'], { cwd: fixtureRoot });
      spawnSync('git', ['tag', 'v1.2.0'], { cwd: fixtureRoot });
      spawnSync('git', ['remote', 'add', 'origin', originDir], { cwd: fixtureRoot });
      spawnSync('git', ['push', '--quiet', 'origin', 'v1.2.0'], { cwd: fixtureRoot });
      spawnSync('git', ['checkout', '--quiet', '--detach'], { cwd: fixtureRoot });
      spawnSync('git', ['config', '--unset-all', 'user.name'], { cwd: fixtureRoot });
      spawnSync('git', ['config', '--unset-all', 'user.email'], { cwd: fixtureRoot });

      const artifact = buildBundleArtifactBytes(candidateSha, candidateOpenpathSha);
      const artifactRoot = join(fixtureRoot, 'artifact-source');
      const bundleDir = join(artifactRoot, 'release-bundle');
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, 'classroompath-release-bundle.json'), artifact.bundleBytes);
      writeFileSync(join(bundleDir, 'openpath-promotion-contract.json'), artifact.contractBytes);
      const zipPath = join(fixtureRoot, 'artifact.zip');
      const zipResult = spawnSync('zip', ['-qr', zipPath, 'release-bundle'], {
        cwd: artifactRoot,
        encoding: 'utf8',
      });
      assert.equal(zipResult.status, 0, zipResult.stderr);

      const runJsonPath = join(fixtureRoot, 'run.json');
      writeFileSync(
        runJsonPath,
        JSON.stringify({
          databaseId: 123,
          headSha: candidateSha,
          status: 'completed',
          conclusion: 'success',
          event: 'push',
          workflowName: 'Release Candidate Images',
          name: 'Release Candidate Images',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: '2026-12-31T10:05:00Z',
        }),
        'utf8'
      );
      const artifactsJsonPath = join(fixtureRoot, 'artifacts.json');
      writeFileSync(
        artifactsJsonPath,
        JSON.stringify({
          artifacts: [
            {
              id: 456,
              name: `release-bundle-${candidateSha}`,
              expired: false,
              created_at: '2026-12-31T10:01:00Z',
              updated_at: '2026-12-31T10:02:00Z',
              expires_at: '',
              workflow_run: { id: 123 },
            },
          ],
        }),
        'utf8'
      );
      const fakeBin = join(fixtureRoot, 'fake-bin');
      mkdirSync(fakeBin, { recursive: true });
      const ghLog = join(fixtureRoot, 'gh.log');
      const sshLog = join(fixtureRoot, 'ssh.log');
      writeFileSync(
        join(fakeBin, 'gh'),
        `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> ${JSON.stringify(ghLog)}
case "$*" in
  "run view 123 "*) cat ${JSON.stringify(runJsonPath)} ;;
  "api repos/balejosg/ClassroomPath/actions/artifacts?"*) cat ${JSON.stringify(artifactsJsonPath)} ;;
  "api repos/balejosg/ClassroomPath/actions/artifacts/456/zip") cat ${JSON.stringify(zipPath)} ;;
  *) echo "unexpected gh: $*" >&2; exit 1 ;;
esac
`,
        { mode: 0o755 }
      );
      chmodSync(join(fakeBin, 'gh'), 0o755);
      writeFileSync(
        join(fakeBin, 'ssh'),
        `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> ${JSON.stringify(sshLog)}
printf 'OPENPATH_SHA=%s\n' ${JSON.stringify(prodOpenpathSha)}
`,
        { mode: 0o755 }
      );
      chmodSync(join(fakeBin, 'ssh'), 0o755);
      const keyPath = join(fixtureRoot, 'production-key');
      writeFileSync(keyPath, 'fixture-key\n', 'utf8');
      const resultFile = join(fixtureRoot, 'fleet-soak-result.json');
      const fakeHome = join(fixtureRoot, 'home');
      mkdirSync(fakeHome, { recursive: true });
      const env: Record<string, string> = {
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        HOME: fakeHome,
        GIT_CONFIG_GLOBAL: join(fixtureRoot, 'missing-gitconfig'),
        GIT_CONFIG_SYSTEM: '/dev/null',
        GH_TOKEN: 'fixture-token',
        GITHUB_TOKEN: 'fixture-token',
        GITHUB_REPOSITORY: 'balejosg/ClassroomPath',
        DEPLOY_HOST: 'production.example.test',
        DEPLOY_USER: 'deploy',
        DEPLOY_PORT: '22',
        DEPLOY_SSH_KEY: keyPath,
        CLASSROOMPATH_DEPLOY_ROOT: '/srv/classroompath',
        CLASSROOMPATH_PRODUCTION_PUBLIC_URL: 'https://production.example.test',
        FLEET_SOAK_RESULT_FILE: resultFile,
        FAKE_GH_LOG: ghLog,
        FAKE_SSH_LOG: sshLog,
      };
      const result = spawnSync(
        'bash',
        ['scripts/promote-current-staging-candidate.sh', '--rc-run-id', '123', '--dry-run'],
        { cwd: fixtureRoot, encoding: 'utf8', env }
      );
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /Production promotion plan for v1\.2\.1/u);
      assert.match(readFileSync(ghLog, 'utf8'), /run view 123 /u);
      assert.match(readFileSync(ghLog, 'utf8'), /actions\/artifacts\/456\/zip/u);
      assert.match(readFileSync(sshLog, 'utf8'), /current-images\.env/u);
      assert.deepEqual(JSON.parse(readFileSync(resultFile, 'utf8')), {
        openpathSha: candidateOpenpathSha,
        result: 'not-required',
      });
      assert.equal(existsSync(join(fixtureRoot, 'node_modules')), false);
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });
});
