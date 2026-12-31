import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  parseReleaseStateText,
  readReleaseStateSnapshot,
  validateStagingVerification,
  validateReleaseStatePromotionEvidence,
} from '../scripts/lib/release-state-contract.mjs';

const currentFilePath = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFilePath), '..');
const cliPath = resolve(projectRoot, 'scripts/release-state-cli.mjs');
const promotionEvidenceCliPath = resolve(projectRoot, 'scripts/promotion-evidence-cli.mjs');

test('release-runtime fails closed when projection fields cannot be enumerated', () => {
  const result = spawnSync(
    'bash',
    [
      '-c',
      `
      source scripts/lib/release-runtime.sh
      runtime="$(mktemp)"
      env_file="$(mktemp)"
      trap 'rm -f "$runtime" "$env_file"' EXIT
      log_error() { :; }
      release_state_require_snapshot_fields() { :; }
      release_state_list_fields() { return 42; }
      release_state_snapshot_value() { printf candidate; }
      upsert_env_file_var() { :; }
      if apply_release_runtime_projection_to_env_file "$runtime" "$env_file"; then
        echo accepted
      else
        echo rejected
      fi
    `,
    ],
    { cwd: projectRoot, encoding: 'utf8' }
  );
  assert.equal(result.stdout.trim(), 'rejected');
});

test('release-runtime fails closed when projection field enumeration is empty', () => {
  const result = spawnSync(
    'bash',
    [
      '-c',
      `
      source scripts/lib/release-runtime.sh
      runtime="$(mktemp)"
      env_file="$(mktemp)"
      trap 'rm -f "$runtime" "$env_file"' EXIT
      log_error() { :; }
      release_state_require_snapshot_fields() { :; }
      release_state_list_fields() { :; }
      release_state_snapshot_value() { printf candidate; }
      upsert_env_file_var() { :; }
      if apply_release_runtime_projection_to_env_file "$runtime" "$env_file"; then
        echo accepted
      else
        echo rejected
      fi
    `,
    ],
    { cwd: projectRoot, encoding: 'utf8' }
  );
  assert.equal(result.stdout.trim(), 'rejected');
});

function runCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  encoding: 'utf-8' | 'utf8' = 'utf-8'
): string {
  const executable = command === 'node' ? process.execPath : command;
  const result = spawnSync(executable, args, {
    cwd: projectRoot,
    encoding,
    env,
  });

  if (result.status !== 0) {
    throw (
      result.error ??
      new Error(result.stderr || `${executable} exited with code ${String(result.status)}`)
    );
  }

  if (result.error && result.error.code !== 'EPERM') {
    throw result.error;
  }

  return result.stdout;
}

function writePromotionEligibleCurrentState(path: string) {
  writeFileSync(
    path,
    [
      'APP_SHA=abc123',
      'IMAGE_SOURCE=release-candidate',
      'CLASSROOMPATH_GATEWAY_IMAGE=ghcr.io/balejosg/classroompath-gateway:abc123',
      'CLASSROOMPATH_MIGRATIONS_IMAGE=ghcr.io/balejosg/classroompath-migrations:abc123',
      'OPENPATH_API_IMAGE=ghcr.io/balejosg/openpath-api:abc123',
      'OPENPATH_VERSION=4.1.19',
      'OPENPATH_LINUX_AGENT_VERSION=4.1.19',
      'OPENPATH_LINUX_AGENT_APT_SUITE=stable',
      'CLASSROOMPATH_SPA_IMAGE=ghcr.io/balejosg/classroompath-spa:abc123',
      '',
    ].join('\n'),
    'utf-8'
  );
}

function writeHighRiskVerificationState(path: string, overrides: string[] = []) {
  writeFileSync(
    path,
    [
      'STAGING_VERIFIED_AT=2026-04-11T06:00:00Z',
      'STAGING_VERIFIED_BY=github-actions',
      'STAGING_VERIFIED_APP_SHA=abc123',
      'STAGING_VERIFIED_OPENPATH_SHA=openpathsha',
      'STAGING_VERIFIED_IMAGE_SOURCE=release-candidate',
      'STAGING_VERIFIED_GATEWAY_IMAGE=ghcr.io/balejosg/classroompath-gateway:abc123',
      'STAGING_VERIFIED_MIGRATIONS_IMAGE=ghcr.io/balejosg/classroompath-migrations:abc123',
      'STAGING_VERIFIED_OPENPATH_API_IMAGE=ghcr.io/balejosg/openpath-api:abc123',
      'STAGING_VERIFIED_OPENPATH_VERSION=4.1.19',
      'STAGING_VERIFIED_OPENPATH_LINUX_AGENT_VERSION=4.1.19',
      'STAGING_VERIFIED_OPENPATH_LINUX_AGENT_APT_SUITE=stable',
      'STAGING_VERIFIED_SPA_IMAGE=ghcr.io/balejosg/classroompath-spa:abc123',
      'STAGING_VERIFIED_FIREFOX_RELEASE_ARTIFACTS=present',
      'STAGING_SMOKE_RESULT=success',
      'STAGING_SMOKE_STATUS=PASS',
      'STAGING_RELEASE_GATE_RESULT=success',
      'STAGING_ENROLLMENT_DOWNLOAD_RESULT=success',
      'STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT=success',
      'STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT=success',
      'STAGING_WINDOWS_BOOTSTRAP_RESULT=success',
      'STAGING_FIREFOX_POLICY_RESULT=success',
      'STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT=success',
      'STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA=abc123',
      'STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID=123456789',
      'STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID=none',
      'STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE=Windows page-resource observation completed without automatic rule creation and explicit allowlist probes succeeded.',
      'STAGING_FIREFOX_EXTENSION_ID=openpath@example',
      'STAGING_FIREFOX_RELEASE_VERSION=4.1.19',
      'STAGING_FIREFOX_SIGNATURE_SOURCE=amo',
      'STAGING_FIREFOX_SIGNATURE_STATE=signed',
      'STAGING_FIREFOX_METADATA_SHA256=meta123',
      'STAGING_FIREFOX_XPI_SHA256=xpi123',
      ...overrides,
      '',
    ].join('\n'),
    'utf-8'
  );
}

function runVerifyStaging(currentStatePath: string, verificationStatePath: string) {
  return spawnSync(
    process.execPath,
    [
      cliPath,
      'verify-staging',
      '--current',
      currentStatePath,
      '--verification',
      verificationStatePath,
      '--deployment-mode',
      'promotion-eligible',
      '--high-risk',
      'true',
    ],
    {
      cwd: projectRoot,
      encoding: 'utf-8',
      env: {
        ...process.env,
        EXPECTED_APP_SHA: 'abc123',
        EXPECTED_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
        EXPECTED_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
        EXPECTED_OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
        EXPECTED_OPENPATH_VERSION: '4.1.19',
        EXPECTED_OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
        EXPECTED_OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
        EXPECTED_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
      },
    }
  );
}

test('release-state CLI writes shell-compatible snapshots through the typed contract', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-write-'));
  const snapshotPath = join(tempDir, 'current-images.env');

  runCommand(
    'node',
    [cliPath, 'write-snapshot', '--snapshot-type', 'current-runtime', '--output', snapshotPath],
    {
      ...process.env,
      APP_SHA: 'abc123',
      IMAGE_SOURCE: 'release-candidate',
      CLASSROOMPATH_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
      CLASSROOMPATH_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
      OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
      OPENPATH_VERSION: '4.1.19',
      OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
      OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
      CLASSROOMPATH_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
      OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION: '4.1.0',
      OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT: '0123456789abcdef0123456789abcdef01234567',
      OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG: 'scripts-v4.1.0-0123456',
      OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256:
        'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    }
  );

  const writtenText = readFileSync(snapshotPath, 'utf-8');
  const snapshot = parseReleaseStateText(writtenText);

  assert.match(writtenText, /APP_SHA=abc123/);
  assert.equal(
    snapshot.CLASSROOMPATH_GATEWAY_IMAGE,
    'ghcr.io/balejosg/classroompath-gateway:abc123'
  );
  assert.equal(snapshot.OPENPATH_LINUX_AGENT_VERSION, '4.1.19');
  assert.equal(snapshot.OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION, '4.1.0');
  assert.equal(
    snapshot.OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT,
    '0123456789abcdef0123456789abcdef01234567'
  );
  assert.equal(snapshot.OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG, 'scripts-v4.1.0-0123456');
  assert.equal(
    snapshot.OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256,
    'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789'
  );
});

test('release-runtime helper persists and restores the complete offline-installer pin', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-runtime-offline-pin-'));
  const snapshotPath = join(tempDir, 'current-images.env');
  const previousSnapshotPath = join(tempDir, 'previous-images.env');
  const commit = 'c'.repeat(40);
  const sha256 = 'd'.repeat(64);

  runCommand(
    'bash',
    [
      '-lc',
      [
        'source scripts/lib/common.sh',
        'source scripts/lib/release-state.sh',
        'source scripts/lib/release-runtime.sh',
        'source scripts/lib/deployment-state.sh',
        `write_release_runtime_state ${snapshotPath} app-sha release-candidate gateway migrations firefox-assets openpath-api 4.1.0 4.1.0 stable spa 4.1.0 ${commit} scripts-v4.1.0-ccccccc ${sha256}`,
      ].join('; '),
    ],
    { ...process.env }
  );

  const snapshot = readReleaseStateSnapshot(snapshotPath);
  assert.equal(snapshot.OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION, '4.1.0');
  assert.equal(snapshot.OPENPATH_LINUX_AGENT_APT_SUITE, 'stable');
  assert.equal(snapshot.OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT, commit);
  assert.equal(snapshot.OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG, 'scripts-v4.1.0-ccccccc');
  assert.equal(snapshot.OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256, sha256);

  const restored = runCommand(
    'bash',
    [
      '-lc',
      [
        'source scripts/lib/common.sh',
        'source scripts/lib/release-state.sh',
        'source scripts/lib/deployment-state.sh',
        `deployment_state_init_paths ${tempDir}`,
        'deployment_state_capture_previous_release',
        `load_release_state_env ${previousSnapshotPath}`,
        'printf "%s,%s,%s,%s,%s\\n" "$OPENPATH_LINUX_AGENT_APT_SUITE" "$OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION" "$OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT" "$OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG" "$OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256"',
      ].join('; '),
    ],
    { ...process.env }
  );
  assert.equal(restored.trim(), `stable,4.1.0,${commit},scripts-v4.1.0-ccccccc,${sha256}`);
});

test('release-runtime helper persists Release Bundle identity beside legacy projections', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-runtime-bundle-identity-'));
  const snapshotPath = join(tempDir, 'current-images.env');
  const releaseId = 'a'.repeat(64);
  const openpathSha = 'b'.repeat(40);
  const contractSha256 = 'c'.repeat(64);

  runCommand(
    'bash',
    [
      '-lc',
      [
        'source scripts/lib/common.sh',
        'source scripts/lib/release-state.sh',
        'source scripts/lib/release-runtime.sh',
        `write_release_runtime_state ${snapshotPath} app-sha release-candidate gateway migrations firefox-assets openpath-api 4.1.0 4.1.0 stable spa 4.1.0 ${'d'.repeat(40)} scripts-v4.1.0-ddddddd ${'e'.repeat(64)} ${releaseId} ${openpathSha} ${contractSha256}`,
      ].join('; '),
    ],
    { ...process.env }
  );

  const snapshot = readReleaseStateSnapshot(snapshotPath);
  assert.equal(snapshot.RELEASE_ID, releaseId);
  assert.equal(snapshot.OPENPATH_SHA, openpathSha);
  assert.equal(snapshot.OPENPATH_CONTRACT_SHA256, contractSha256);
});

test('deployment state runs the exact v2 CLI in the verifier when host Node is unavailable', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'deployment-state-no-node-'));
  const fakeBin = join(tempDir, 'bin');
  const dockerLog = join(tempDir, 'docker-args.log');
  const bundlePath = join(tempDir, 'bundle.json');
  const contractPath = join(tempDir, 'contract.json');
  const stateRoot = join(tempDir, 'state');

  mkdirSync(fakeBin);
  for (const command of ['awk', 'chmod', 'cp', 'dirname', 'id', 'mktemp', 'rm', 'tr']) {
    symlinkSync(`/usr/bin/${command}`, join(fakeBin, command));
  }
  writeFileSync(
    join(fakeBin, 'docker'),
    ['#!/bin/sh', 'printf "%s\\n" "$@" >> "$FAKE_DOCKER_LOG"', ''].join('\n'),
    'utf8'
  );
  chmodSync(join(fakeBin, 'docker'), 0o755);
  writeFileSync(bundlePath, '{}\n', 'utf8');
  writeFileSync(contractPath, '{}\n', 'utf8');

  const result = spawnSync(
    '/usr/bin/bash',
    [
      '--noprofile',
      '--norc',
      '-c',
      [
        'set -eu',
        'source scripts/lib/common.sh',
        'source scripts/lib/release-state.sh',
        'source scripts/lib/deployment-state.sh',
        'deployment_state_init_paths "$STATE_ROOT"',
        'deployment_state_persist_v2_release "$BUNDLE_PATH" "$CONTRACT_PATH" "$RELEASE_ID" 123',
        'deployment_state_activate_v2_release "$RELEASE_ID"',
      ].join('\n'),
    ],
    {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: fakeBin,
        FAKE_DOCKER_LOG: dockerLog,
        STATE_ROOT: stateRoot,
        BUNDLE_PATH: bundlePath,
        CONTRACT_PATH: contractPath,
        RELEASE_ID: 'a'.repeat(64),
        CLASSROOMPATH_VERIFIER_IMAGE:
          'ghcr.io/example/classroompath-release-verifier@sha256:' + 'b'.repeat(64),
      },
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const dockerArgs = readFileSync(dockerLog, 'utf8');
  assert.match(dockerArgs, /persist/u);
  assert.match(dockerArgs, /activate/u);
  assert.match(dockerArgs, /--entrypoint\nnode/u);
  assert.match(dockerArgs, /\/app\/scripts\/lib\/release-bundle-state\.mjs/u);
  assert.match(dockerArgs, /ghcr\.io\/example\/classroompath-release-verifier@sha256:/u);
  assert.match(dockerArgs, /\/tmp\/classroompath-release-state/u);
});

test('promotion evidence rejects an OpenPath Linux agent APT suite drift', () => {
  const report = validateReleaseStatePromotionEvidence({
    deploymentMode: 'debug',
    imageSource: 'release-candidate',
    currentState: {
      IMAGE_SOURCE: 'release-candidate',
      APP_SHA: 'abc123',
      CLASSROOMPATH_GATEWAY_IMAGE: 'gateway',
      CLASSROOMPATH_MIGRATIONS_IMAGE: 'migrations',
      OPENPATH_FIREFOX_ASSETS_IMAGE: 'firefox-assets',
      OPENPATH_API_IMAGE: 'openpath-api',
      OPENPATH_VERSION: '4.1.0',
      OPENPATH_LINUX_AGENT_VERSION: '4.1.0',
      OPENPATH_LINUX_AGENT_APT_SUITE: 'unstable',
      CLASSROOMPATH_SPA_IMAGE: 'spa',
    },
    verificationState: {},
    expectedRuntime: {
      EXPECTED_APP_SHA: 'abc123',
      EXPECTED_GATEWAY_IMAGE: 'gateway',
      EXPECTED_MIGRATIONS_IMAGE: 'migrations',
      EXPECTED_OPENPATH_FIREFOX_ASSETS_IMAGE: 'firefox-assets',
      EXPECTED_OPENPATH_API_IMAGE: 'openpath-api',
      EXPECTED_OPENPATH_VERSION: '4.1.0',
      EXPECTED_OPENPATH_LINUX_AGENT_VERSION: '4.1.0',
      EXPECTED_OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
      EXPECTED_SPA_IMAGE: 'spa',
    },
  });

  assert.equal(report.checks.currentRuntime.status, 'fail');
  assert.match(report.checks.currentRuntime.errors.join('\n'), /APT suite mismatch/);
});

test('promotion evidence rejects a Release Bundle identity drift', () => {
  const report = validateReleaseStatePromotionEvidence({
    deploymentMode: 'debug',
    imageSource: 'release-candidate',
    currentState: {
      IMAGE_SOURCE: 'release-candidate',
      RELEASE_ID: 'b'.repeat(64),
      APP_SHA: 'abc123',
      OPENPATH_SHA: 'd'.repeat(40),
      OPENPATH_CONTRACT_SHA256: 'e'.repeat(64),
      CLASSROOMPATH_GATEWAY_IMAGE: 'gateway',
      CLASSROOMPATH_MIGRATIONS_IMAGE: 'migrations',
      OPENPATH_FIREFOX_ASSETS_IMAGE: 'firefox-assets',
      OPENPATH_API_IMAGE: 'openpath-api',
      OPENPATH_VERSION: '4.1.0',
      OPENPATH_LINUX_AGENT_VERSION: '4.1.0',
      OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
      CLASSROOMPATH_SPA_IMAGE: 'spa',
    },
    verificationState: {
      STAGING_VERIFICATION_STATE: 'success',
      STAGING_VERIFIED_IMAGE_SOURCE: 'release-candidate',
      STAGING_VERIFIED_RELEASE_ID: 'b'.repeat(64),
      STAGING_VERIFIED_APP_SHA: 'abc123',
      STAGING_VERIFIED_OPENPATH_SHA: 'd'.repeat(40),
      STAGING_VERIFIED_OPENPATH_CONTRACT_SHA256: 'e'.repeat(64),
    },
    expectedRuntime: {
      EXPECTED_RELEASE_ID: 'a'.repeat(64),
      EXPECTED_APP_SHA: 'abc123',
      EXPECTED_OPENPATH_SHA: 'c'.repeat(40),
      EXPECTED_OPENPATH_CONTRACT_SHA256: 'f'.repeat(64),
    },
  });

  assert.equal(report.checks.currentRuntime.status, 'fail');
  assert.equal(report.checks.stagingVerification.status, 'fail');
  assert.match(report.errors.join('\n'), /Release ID mismatch/);
  assert.match(report.errors.join('\n'), /OpenPath SHA mismatch/);
  assert.match(report.errors.join('\n'), /contract hash mismatch/);
});

test('promotion evidence outputs the verified Release Bundle identity', () => {
  const report = validateReleaseStatePromotionEvidence({
    deploymentMode: 'debug',
    imageSource: 'release-candidate',
    currentState: {
      IMAGE_SOURCE: 'release-candidate',
      APP_SHA: 'abc123',
      CLASSROOMPATH_GATEWAY_IMAGE: 'gateway',
      CLASSROOMPATH_MIGRATIONS_IMAGE: 'migrations',
      OPENPATH_FIREFOX_ASSETS_IMAGE: 'firefox-assets',
      OPENPATH_API_IMAGE: 'openpath-api',
      OPENPATH_VERSION: '4.1.0',
      OPENPATH_LINUX_AGENT_VERSION: '4.1.0',
      OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
      CLASSROOMPATH_SPA_IMAGE: 'spa',
    },
    verificationState: {
      STAGING_VERIFIED_RELEASE_ID: 'a'.repeat(64),
      STAGING_VERIFIED_OPENPATH_SHA: 'b'.repeat(40),
      STAGING_VERIFIED_OPENPATH_CONTRACT_SHA256: 'c'.repeat(64),
      STAGING_VERIFIED_AT: '2026-08-31T00:00:00Z',
    },
    expectedRuntime: {
      EXPECTED_APP_SHA: 'abc123',
    },
  });

  assert.equal(report.outputs.release_id, 'a'.repeat(64));
  assert.equal(report.outputs.openpath_sha, 'b'.repeat(40));
  assert.equal(report.outputs.openpath_contract_sha256, 'c'.repeat(64));
});

test('promotion evidence detects a runtime offline-installer pin drift', () => {
  const report = validateReleaseStatePromotionEvidence({
    deploymentMode: 'debug',
    imageSource: 'release-candidate',
    currentState: {
      IMAGE_SOURCE: 'release-candidate',
      APP_SHA: 'abc123',
      CLASSROOMPATH_GATEWAY_IMAGE: 'gateway',
      CLASSROOMPATH_MIGRATIONS_IMAGE: 'migrations',
      OPENPATH_FIREFOX_ASSETS_IMAGE: 'firefox-assets',
      OPENPATH_API_IMAGE: 'openpath-api',
      OPENPATH_VERSION: '4.1.0',
      OPENPATH_LINUX_AGENT_VERSION: '4.1.0',
      CLASSROOMPATH_SPA_IMAGE: 'spa',
      OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION: '4.1.0',
      OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT: 'a'.repeat(40),
      OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG: 'scripts-v4.1.0-aaaaaaa',
      OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256: 'a'.repeat(64),
    },
    verificationState: {},
    expectedRuntime: {
      EXPECTED_APP_SHA: 'abc123',
      EXPECTED_GATEWAY_IMAGE: 'gateway',
      EXPECTED_MIGRATIONS_IMAGE: 'migrations',
      EXPECTED_OPENPATH_FIREFOX_ASSETS_IMAGE: 'firefox-assets',
      EXPECTED_OPENPATH_API_IMAGE: 'openpath-api',
      EXPECTED_OPENPATH_VERSION: '4.1.0',
      EXPECTED_OPENPATH_LINUX_AGENT_VERSION: '4.1.0',
      EXPECTED_SPA_IMAGE: 'spa',
      EXPECTED_OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION: '4.1.0',
      EXPECTED_OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT: 'b'.repeat(40),
      EXPECTED_OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG: 'scripts-v4.1.0-bbbbbbb',
      EXPECTED_OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256: 'b'.repeat(64),
    },
  });

  assert.equal(report.checks.currentRuntime.status, 'fail');
  assert.match(report.checks.currentRuntime.errors.join('\n'), /offline installer template/);
});

test('release-state CLI verifies staging evidence and emits workflow outputs', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-verify-'));
  const currentStatePath = join(tempDir, 'staging-release-state.env');
  const verificationStatePath = join(tempDir, 'staging-verification.env');
  const outputPath = join(tempDir, 'github-output.env');
  const reportPath = join(tempDir, 'promotion-eligibility.json');

  writeFileSync(
    currentStatePath,
    [
      'APP_SHA=abc123',
      'IMAGE_SOURCE=release-candidate',
      'CLASSROOMPATH_GATEWAY_IMAGE=ghcr.io/balejosg/classroompath-gateway:abc123',
      'CLASSROOMPATH_MIGRATIONS_IMAGE=ghcr.io/balejosg/classroompath-migrations:abc123',
      'OPENPATH_API_IMAGE=ghcr.io/balejosg/openpath-api:abc123',
      'OPENPATH_VERSION=4.1.19',
      'OPENPATH_LINUX_AGENT_VERSION=4.1.19',
      'OPENPATH_LINUX_AGENT_APT_SUITE=stable',
      'CLASSROOMPATH_SPA_IMAGE=ghcr.io/balejosg/classroompath-spa:abc123',
      '',
    ].join('\n'),
    'utf-8'
  );

  writeFileSync(
    verificationStatePath,
    [
      'STAGING_VERIFIED_AT=2026-04-11T06:00:00Z',
      'STAGING_VERIFIED_BY=github-actions',
      'STAGING_VERIFIED_APP_SHA=abc123',
      'STAGING_VERIFIED_OPENPATH_SHA=openpathsha',
      'STAGING_VERIFIED_IMAGE_SOURCE=release-candidate',
      'STAGING_VERIFIED_GATEWAY_IMAGE=ghcr.io/balejosg/classroompath-gateway:abc123',
      'STAGING_VERIFIED_MIGRATIONS_IMAGE=ghcr.io/balejosg/classroompath-migrations:abc123',
      'STAGING_VERIFIED_OPENPATH_API_IMAGE=ghcr.io/balejosg/openpath-api:abc123',
      'STAGING_VERIFIED_OPENPATH_VERSION=4.1.19',
      'STAGING_VERIFIED_OPENPATH_LINUX_AGENT_VERSION=4.1.19',
      'STAGING_VERIFIED_OPENPATH_LINUX_AGENT_APT_SUITE=stable',
      'STAGING_VERIFIED_SPA_IMAGE=ghcr.io/balejosg/classroompath-spa:abc123',
      'STAGING_VERIFIED_FIREFOX_RELEASE_ARTIFACTS=present',
      'STAGING_EMAIL_PREFLIGHT_MODE=required',
      'STAGING_EMAIL_DELIVERY_HIGH_RISK=true',
      'STAGING_EMAIL_PREFLIGHT_RESULT=success',
      'STAGING_EMAIL_PREFLIGHT_PROVIDER=resend',
      'STAGING_SMOKE_RESULT=success',
      'STAGING_SMOKE_STATUS=PASS',
      'STAGING_RELEASE_GATE_RESULT=success',
      'STAGING_ENROLLMENT_DOWNLOAD_RESULT=success',
      'STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT=success',
      'STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT=success',
      'STAGING_WINDOWS_BOOTSTRAP_RESULT=success',
      'STAGING_FIREFOX_POLICY_RESULT=success',
      'STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT=success',
      'STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA=abc123',
      'STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID=123456789',
      'STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID=none',
      'STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE=Windows page-resource observation completed without automatic rule creation and explicit allowlist probes succeeded.',
      'STAGING_FIREFOX_EXTENSION_ID=openpath@example',
      'STAGING_FIREFOX_RELEASE_VERSION=4.1.19',
      'STAGING_FIREFOX_SIGNATURE_SOURCE=amo',
      'STAGING_FIREFOX_SIGNATURE_STATE=signed',
      'STAGING_FIREFOX_METADATA_SHA256=meta123',
      'STAGING_FIREFOX_XPI_SHA256=xpi123',
      'STAGING_LINUX_BOOTSTRAP_RESULT=success',
      'STAGING_LINUX_BOOTSTRAP_RUN_ID=123456',
      'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID=none',
      'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE=Linux page-resource observation completed without automatic rule creation and explicit allowlist probes succeeded.',
      'STAGING_WINDOWS_SELF_UPDATE_RESULT=success',
      'STAGING_LINUX_SELF_UPDATE_RESULT=success',
      'STAGING_PREPROMOTION_REHEARSAL_RESULT=success',
      '',
    ].join('\n'),
    'utf-8'
  );

  runCommand(
    'node',
    [
      cliPath,
      'verify-staging',
      '--current',
      currentStatePath,
      '--verification',
      verificationStatePath,
      '--deployment-mode',
      'promotion-eligible',
      '--high-risk',
      'true',
      '--report-json',
      reportPath,
      '--github-output',
      outputPath,
    ],
    {
      ...process.env,
      EXPECTED_APP_SHA: 'abc123',
      EXPECTED_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
      EXPECTED_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
      EXPECTED_OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
      EXPECTED_OPENPATH_VERSION: '4.1.19',
      EXPECTED_OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
      EXPECTED_OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
      EXPECTED_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
    }
  );

  const outputs = readReleaseStateSnapshot(outputPath);
  const report = JSON.parse(readFileSync(reportPath, 'utf-8')) as {
    eligible: boolean;
    deploymentMode: string;
    checks: {
      signedFirefoxRelease: { status: string };
      windowsFirefox: { status: string };
    };
  };

  assert.equal(outputs.promotion_eligible, 'true');
  assert.equal(outputs.promotion_deployment_mode, 'promotion-eligible');
  assert.equal(outputs.staging_smoke_result, 'success');
  assert.equal(outputs.staging_enrollment_download_result, 'success');
  assert.equal(outputs.staging_linux_enrollment_script_result, 'success');
  assert.equal(outputs.staging_windows_enrollment_script_result, 'success');
  assert.equal(outputs.staging_email_preflight_result, 'success');
  assert.equal(outputs.staging_email_preflight_mode, 'required');
  assert.equal(outputs.staging_firefox_release_version, '4.1.19');
  assert.equal(outputs.staging_firefox_signature_source, 'amo');
  assert.equal(outputs.staging_firefox_signature_state, 'signed');
  assert.equal(outputs.staging_linux_bootstrap_result, 'success');
  assert.equal(outputs.staging_windows_self_update_result, 'success');
  assert.equal(outputs.staging_linux_self_update_result, 'success');
  assert.equal(outputs.staging_prepromotion_rehearsal_result, 'success');
  assert.equal(outputs.staging_verified_at, '2026-04-11T06:00:00Z');
  assert.equal(report.eligible, true);
  assert.equal(report.deploymentMode, 'promotion-eligible');
  assert.equal(report.checks.signedFirefoxRelease.status, 'pass');
  assert.equal(report.checks.windowsFirefox.status, 'pass');
});

test('release-state contract owns promotion-evidence validation policy', () => {
  const report = validateReleaseStatePromotionEvidence({
    deploymentMode: 'promotion-eligible',
    currentState: {
      APP_SHA: 'abc123',
      IMAGE_SOURCE: 'release-candidate',
      CLASSROOMPATH_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
      CLASSROOMPATH_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
      OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
      OPENPATH_VERSION: '4.1.19',
      OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
      OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
      CLASSROOMPATH_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
    },
    verificationState: {
      STAGING_VERIFIED_APP_SHA: 'abc123',
      STAGING_VERIFIED_IMAGE_SOURCE: 'release-candidate',
      STAGING_VERIFIED_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
      STAGING_VERIFIED_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
      STAGING_VERIFIED_OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
      STAGING_VERIFIED_OPENPATH_VERSION: '4.1.19',
      STAGING_VERIFIED_OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
      STAGING_VERIFIED_OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
      STAGING_VERIFIED_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
      STAGING_VERIFIED_FIREFOX_RELEASE_ARTIFACTS: 'present',
      STAGING_SMOKE_RESULT: 'success',
      STAGING_SMOKE_STATUS: 'PASS',
      STAGING_RELEASE_GATE_RESULT: 'success',
      STAGING_ENROLLMENT_DOWNLOAD_RESULT: 'success',
      STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT: 'success',
      STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT: 'success',
      STAGING_FIREFOX_POLICY_RESULT: 'success',
      STAGING_FIREFOX_EXTENSION_ID: 'openpath@example',
      STAGING_FIREFOX_RELEASE_VERSION: '4.1.19',
      STAGING_FIREFOX_SIGNATURE_SOURCE: 'amo',
      STAGING_FIREFOX_SIGNATURE_STATE: 'signed',
      STAGING_FIREFOX_METADATA_SHA256: 'meta123',
      STAGING_FIREFOX_XPI_SHA256: 'xpi123',
    },
    expectedRuntime: {
      EXPECTED_APP_SHA: 'abc123',
      EXPECTED_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
      EXPECTED_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
      EXPECTED_OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
      EXPECTED_OPENPATH_VERSION: '4.1.19',
      EXPECTED_OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
      EXPECTED_OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
      EXPECTED_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
    },
    highRisk: false,
  });

  assert.equal(report.eligible, true);
  assert.equal(report.checks.currentRuntime.status, 'pass');
  assert.equal(report.checks.signedFirefoxRelease.status, 'pass');
});

test('staging verification fails closed when expected Release Bundle identity is missing', () => {
  const errors = validateStagingVerification(
    {
      STAGING_VERIFICATION_STATE: 'success',
      STAGING_VERIFIED_APP_SHA: 'abc123',
    },
    {
      EXPECTED_APP_SHA: 'abc123',
      EXPECTED_RELEASE_ID: 'a'.repeat(64),
      EXPECTED_OPENPATH_SHA: 'b'.repeat(40),
      EXPECTED_OPENPATH_CONTRACT_SHA256: 'c'.repeat(64),
    }
  );

  assert.match(errors.join('\n'), /Release ID intent is missing/);
  assert.match(errors.join('\n'), /Verified Release ID is missing/);
  assert.match(errors.join('\n'), /OpenPath SHA intent is missing/);
  assert.match(errors.join('\n'), /Verified OpenPath SHA is missing/);
  assert.match(errors.join('\n'), /OpenPath contract hash intent is missing/);
  assert.match(errors.join('\n'), /Verified OpenPath contract hash is missing/);
});

test('staging verification compares the verified migrations image projection', () => {
  const errors = validateStagingVerification(
    {
      STAGING_VERIFICATION_STATE: 'success',
      STAGING_EXPECTED_APP_SHA: 'abc123',
      STAGING_VERIFIED_APP_SHA: 'abc123',
      STAGING_VERIFIED_IMAGE_SOURCE: 'release-candidate',
      STAGING_SMOKE_RESULT: 'success',
      STAGING_RELEASE_GATE_RESULT: 'success',
      STAGING_ENROLLMENT_DOWNLOAD_RESULT: 'success',
      STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT: 'success',
      STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT: 'success',
      STAGING_VERIFIED_MIGRATIONS_IMAGE: 'wrong-image',
    },
    {
      EXPECTED_APP_SHA: 'abc123',
      EXPECTED_MIGRATIONS_IMAGE: 'expected-image',
    }
  );

  assert.match(errors.join('\n'), /Verified migrations image mismatch/);
});

test('verify-promotion-ready rejects staging evidence without signed Firefox release metadata', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-firefox-signature-'));
  const currentStatePath = join(tempDir, 'staging-release-state.env');
  const verificationStatePath = join(tempDir, 'staging-verification.env');

  writePromotionEligibleCurrentState(currentStatePath);
  writeHighRiskVerificationState(verificationStatePath, [
    'STAGING_FIREFOX_SIGNATURE_STATE=',
    'STAGING_LINUX_BOOTSTRAP_RESULT=success',
    'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID=none',
  ]);

  const result = spawnSync(
    process.execPath,
    [
      cliPath,
      'verify-promotion-ready',
      '--current',
      currentStatePath,
      '--verification',
      verificationStatePath,
      '--deployment-mode',
      'promotion-eligible',
      '--high-risk',
      'false',
    ],
    {
      cwd: projectRoot,
      encoding: 'utf-8',
      env: {
        ...process.env,
        EXPECTED_APP_SHA: 'abc123',
        EXPECTED_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
        EXPECTED_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
        EXPECTED_OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
        EXPECTED_OPENPATH_VERSION: '4.1.19',
        EXPECTED_OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
        EXPECTED_OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
        EXPECTED_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
      },
    }
  );

  assert.equal(
    result.status,
    10,
    'ineligible promotion evidence is blocked (10), not an error (1)'
  );
  assert.match(result.stderr, /STAGING_FIREFOX_SIGNATURE_STATE is missing/);
});

test('verify-promotion-ready rejects staging evidence without enrollment download canary success', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-enrollment-download-'));
  const currentStatePath = join(tempDir, 'staging-release-state.env');
  const verificationStatePath = join(tempDir, 'staging-verification.env');

  writePromotionEligibleCurrentState(currentStatePath);
  writeHighRiskVerificationState(verificationStatePath, [
    'STAGING_ENROLLMENT_DOWNLOAD_RESULT=failed',
    'STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT=success',
    'STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT=failed',
    'STAGING_LINUX_BOOTSTRAP_RESULT=success',
    'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID=none',
  ]);

  const result = spawnSync(
    process.execPath,
    [
      cliPath,
      'verify-promotion-ready',
      '--current',
      currentStatePath,
      '--verification',
      verificationStatePath,
      '--deployment-mode',
      'promotion-eligible',
      '--high-risk',
      'false',
    ],
    {
      cwd: projectRoot,
      encoding: 'utf-8',
      env: {
        ...process.env,
        EXPECTED_APP_SHA: 'abc123',
        EXPECTED_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
        EXPECTED_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
        EXPECTED_OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
        EXPECTED_OPENPATH_VERSION: '4.1.19',
        EXPECTED_OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
        EXPECTED_OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
        EXPECTED_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
      },
    }
  );

  assert.equal(
    result.status,
    10,
    'ineligible promotion evidence is blocked (10), not an error (1)'
  );
  assert.match(result.stderr, /Enrollment download evidence is missing or failed/);
  assert.match(result.stderr, /STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT=failed/);
});

test('release-state CLI rejects high-risk promotion without Linux staging bootstrap evidence', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-linux-gate-'));
  const currentStatePath = join(tempDir, 'staging-release-state.env');
  const verificationStatePath = join(tempDir, 'staging-verification.env');

  writeFileSync(
    currentStatePath,
    [
      'APP_SHA=abc123',
      'IMAGE_SOURCE=release-candidate',
      'CLASSROOMPATH_GATEWAY_IMAGE=ghcr.io/balejosg/classroompath-gateway:abc123',
      'CLASSROOMPATH_MIGRATIONS_IMAGE=ghcr.io/balejosg/classroompath-migrations:abc123',
      'OPENPATH_API_IMAGE=ghcr.io/balejosg/openpath-api:abc123',
      'OPENPATH_VERSION=4.1.19',
      'OPENPATH_LINUX_AGENT_VERSION=4.1.19',
      'CLASSROOMPATH_SPA_IMAGE=ghcr.io/balejosg/classroompath-spa:abc123',
      '',
    ].join('\n'),
    'utf-8'
  );

  writeFileSync(
    verificationStatePath,
    [
      'STAGING_VERIFIED_AT=2026-04-11T06:00:00Z',
      'STAGING_VERIFIED_BY=github-actions',
      'STAGING_VERIFIED_APP_SHA=abc123',
      'STAGING_VERIFIED_OPENPATH_SHA=openpathsha',
      'STAGING_VERIFIED_IMAGE_SOURCE=release-candidate',
      'STAGING_VERIFIED_GATEWAY_IMAGE=ghcr.io/balejosg/classroompath-gateway:abc123',
      'STAGING_VERIFIED_MIGRATIONS_IMAGE=ghcr.io/balejosg/classroompath-migrations:abc123',
      'STAGING_VERIFIED_OPENPATH_API_IMAGE=ghcr.io/balejosg/openpath-api:abc123',
      'STAGING_VERIFIED_OPENPATH_VERSION=4.1.19',
      'STAGING_VERIFIED_OPENPATH_LINUX_AGENT_VERSION=4.1.19',
      'STAGING_VERIFIED_OPENPATH_LINUX_AGENT_APT_SUITE=stable',
      'STAGING_VERIFIED_SPA_IMAGE=ghcr.io/balejosg/classroompath-spa:abc123',
      'STAGING_VERIFIED_FIREFOX_RELEASE_ARTIFACTS=present',
      'STAGING_SMOKE_RESULT=success',
      'STAGING_SMOKE_STATUS=PASS',
      'STAGING_RELEASE_GATE_RESULT=success',
      'STAGING_ENROLLMENT_DOWNLOAD_RESULT=success',
      'STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT=success',
      'STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT=success',
      'STAGING_WINDOWS_BOOTSTRAP_RESULT=success',
      'STAGING_FIREFOX_POLICY_RESULT=success',
      'STAGING_FIREFOX_EXTENSION_ID=openpath@example',
      'STAGING_FIREFOX_RELEASE_VERSION=4.1.19',
      'STAGING_FIREFOX_SIGNATURE_SOURCE=amo',
      'STAGING_FIREFOX_SIGNATURE_STATE=signed',
      'STAGING_FIREFOX_METADATA_SHA256=meta123',
      'STAGING_FIREFOX_XPI_SHA256=xpi123',
      'STAGING_LINUX_BOOTSTRAP_RESULT=failure',
      'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID=firefox-extension-ready',
      '',
    ].join('\n'),
    'utf-8'
  );

  const result = spawnSync(
    process.execPath,
    [
      cliPath,
      'verify-staging',
      '--current',
      currentStatePath,
      '--verification',
      verificationStatePath,
      '--deployment-mode',
      'promotion-eligible',
      '--high-risk',
      'true',
    ],
    {
      cwd: projectRoot,
      encoding: 'utf-8',
      env: {
        ...process.env,
        EXPECTED_APP_SHA: 'abc123',
        EXPECTED_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
        EXPECTED_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
        EXPECTED_OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
        EXPECTED_OPENPATH_VERSION: '4.1.19',
        EXPECTED_OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
        EXPECTED_OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
        EXPECTED_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
      },
    }
  );

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Linux bootstrap evidence is missing or failed/);
  assert.match(result.stderr, /firefox-extension-ready/);
});

test('release-state CLI accepts LAN staging Linux bootstrap skip for high-risk promotion', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-lan-linux-skip-'));
  const currentStatePath = join(tempDir, 'staging-release-state.env');
  const verificationStatePath = join(tempDir, 'staging-verification.env');

  writePromotionEligibleCurrentState(currentStatePath);
  writeHighRiskVerificationState(verificationStatePath, [
    'STAGING_LINUX_BOOTSTRAP_RESULT=skipped-lan-staging',
    'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID=skipped-lan-staging',
  ]);

  const result = runVerifyStaging(currentStatePath, verificationStatePath);

  assert.equal(result.status, 0, result.stderr);
});

test('release-state CLI rejects LAN Linux skip when the boundary is missing', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-lan-linux-missing-boundary-'));
  const currentStatePath = join(tempDir, 'staging-release-state.env');
  const verificationStatePath = join(tempDir, 'staging-verification.env');

  writePromotionEligibleCurrentState(currentStatePath);
  writeHighRiskVerificationState(verificationStatePath, [
    'STAGING_LINUX_BOOTSTRAP_RESULT=skipped-lan-staging',
  ]);

  const result = runVerifyStaging(currentStatePath, verificationStatePath);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Linux bootstrap evidence is missing or failed/);
  assert.match(result.stderr, /boundary=unset/);
});

test('release-state CLI rejects LAN Linux skip when the boundary changes', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-lan-linux-wrong-boundary-'));
  const currentStatePath = join(tempDir, 'staging-release-state.env');
  const verificationStatePath = join(tempDir, 'staging-verification.env');

  writePromotionEligibleCurrentState(currentStatePath);
  writeHighRiskVerificationState(verificationStatePath, [
    'STAGING_LINUX_BOOTSTRAP_RESULT=skipped-lan-staging',
    'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID=firefox-extension-ready',
  ]);

  const result = runVerifyStaging(currentStatePath, verificationStatePath);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Linux bootstrap evidence is missing or failed/);
  assert.match(result.stderr, /firefox-extension-ready/);
});

test('verify-promotion-ready rejects pending staging verification for target SHA', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-pending-'));
  const currentStatePath = join(tempDir, 'staging-release-state.env');
  const verificationStatePath = join(tempDir, 'staging-verification.env');

  writeFileSync(
    currentStatePath,
    [
      'APP_SHA=abc123',
      'IMAGE_SOURCE=release-candidate',
      'CLASSROOMPATH_GATEWAY_IMAGE=ghcr.io/balejosg/classroompath-gateway:abc123',
      'CLASSROOMPATH_MIGRATIONS_IMAGE=ghcr.io/balejosg/classroompath-migrations:abc123',
      'OPENPATH_API_IMAGE=ghcr.io/balejosg/openpath-api:abc123',
      'OPENPATH_VERSION=4.1.19',
      'OPENPATH_LINUX_AGENT_VERSION=4.1.19',
      'CLASSROOMPATH_SPA_IMAGE=ghcr.io/balejosg/classroompath-spa:abc123',
      '',
    ].join('\n'),
    'utf-8'
  );

  writeFileSync(
    verificationStatePath,
    [
      'STAGING_VERIFICATION_STATE=pending',
      'STAGING_EXPECTED_APP_SHA=abc123',
      'STAGING_EXPECTED_OPENPATH_SHA=openpathsha',
      'STAGING_EXPECTED_IMAGE_SOURCE=release-candidate',
      'STAGING_VERIFICATION_STARTED_AT=2026-04-11T06:00:00Z',
      'STAGING_VERIFIED_APP_SHA=',
      'STAGING_SMOKE_RESULT=pending',
      'STAGING_RELEASE_GATE_RESULT=pending',
      'STAGING_ENROLLMENT_DOWNLOAD_RESULT=pending',
      'STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT=pending',
      'STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT=pending',
      '',
    ].join('\n'),
    'utf-8'
  );

  const result = spawnSync(
    process.execPath,
    [
      cliPath,
      'verify-promotion-ready',
      '--current',
      currentStatePath,
      '--verification',
      verificationStatePath,
    ],
    {
      cwd: projectRoot,
      encoding: 'utf-8',
      env: {
        ...process.env,
        EXPECTED_APP_SHA: 'abc123',
        EXPECTED_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
        EXPECTED_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
        EXPECTED_OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
        EXPECTED_OPENPATH_VERSION: '4.1.19',
        EXPECTED_OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
        EXPECTED_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
      },
    }
  );

  assert.equal(result.status, 10, 'pending staging verification is blocked (10), not an error (1)');
  assert.match(
    result.stderr,
    /Staging verification for abc123 is pending or failed; expected successful evidence for abc123/
  );
});

test('promotion evidence CLI embeds and extracts staging evidence from annotated tag messages', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'promotion-evidence-cli-'));
  const currentStatePath = join(tempDir, 'current-images.env');
  const verificationStatePath = join(tempDir, 'staging-verification.env');
  const tagMessagePath = join(tempDir, 'tag-message.txt');
  const extractedCurrentPath = join(tempDir, 'extracted-current-images.env');
  const extractedVerificationPath = join(tempDir, 'extracted-staging-verification.env');

  const currentStateText = [
    'APP_SHA=abc123',
    'IMAGE_SOURCE=release-candidate',
    'CLASSROOMPATH_GATEWAY_IMAGE=ghcr.io/balejosg/classroompath-gateway:abc123',
    '',
  ].join('\n');
  const verificationStateText = [
    'STAGING_VERIFIED_AT=2026-04-11T06:00:00Z',
    'STAGING_VERIFIED_APP_SHA=abc123',
    'STAGING_SMOKE_STATUS=PASS',
    '',
  ].join('\n');

  writeFileSync(currentStatePath, currentStateText, 'utf-8');
  writeFileSync(verificationStatePath, verificationStateText, 'utf-8');

  runCommand(
    'node',
    [
      promotionEvidenceCliPath,
      'write-tag-message',
      '--tag',
      'v1.2.131',
      '--commit',
      'abc123',
      '--staging-current',
      currentStatePath,
      '--staging-verification',
      verificationStatePath,
      '--output',
      tagMessagePath,
    ],
    { ...process.env }
  );

  const tagMessage = readFileSync(tagMessagePath, 'utf-8');
  assert.match(tagMessage, /CLASSROOMPATH_PROMOTION_EVIDENCE_V1_BEGIN/);
  assert.match(tagMessage, /staging-current-images.env.base64=/);
  assert.match(tagMessage, /staging-verification.env.base64=/);

  runCommand(
    'node',
    [
      promotionEvidenceCliPath,
      'extract-tag-message',
      '--message-file',
      tagMessagePath,
      '--staging-current-output',
      extractedCurrentPath,
      '--staging-verification-output',
      extractedVerificationPath,
    ],
    { ...process.env }
  );

  assert.match(readFileSync(extractedCurrentPath, 'utf-8'), /^APP_SHA=abc123$/mu);
  assert.match(
    readFileSync(extractedVerificationPath, 'utf-8'),
    /^STAGING_VERIFIED_APP_SHA=abc123$/mu
  );
  assert.doesNotMatch(readFileSync(extractedCurrentPath, 'utf-8'), /SECRET/u);
});

test('promotion evidence CLI rejects non-schema fields before they can enter an annotated tag', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'promotion-evidence-secret-'));
  const currentStatePath = join(tempDir, 'current-images.env');
  const verificationStatePath = join(tempDir, 'staging-verification.env');
  writeFileSync(currentStatePath, 'APP_SHA=abc123\nAUTHORIZATION=secret-value\n', 'utf8');
  writeFileSync(verificationStatePath, 'STAGING_VERIFIED_APP_SHA=abc123\n', 'utf8');

  const result = spawnSync(
    process.execPath,
    [
      promotionEvidenceCliPath,
      'write-tag-message',
      '--tag',
      'v1.2.132',
      '--commit',
      'abc123',
      '--staging-current',
      currentStatePath,
      '--staging-verification',
      verificationStatePath,
      '--output',
      join(tempDir, 'tag-message.txt'),
    ],
    { encoding: 'utf8' }
  );

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unsafe or duplicate field/u);
});

test('promotion evidence CLI rejects unknown options through the shared parser', () => {
  const result = spawnSync(
    process.execPath,
    [promotionEvidenceCliPath, 'write-tag-message', '--unexpected', 'value'],
    {
      cwd: projectRoot,
      encoding: 'utf-8',
      env: { ...process.env },
    }
  );

  assert.equal(result.status, 1);
  if (result.error?.code === 'EPERM') {
    return;
  }
  assert.match(result.stderr, /Unknown argument: --unexpected/);
});

test('release-state CLI lists canonical snapshot fields for shell consumers', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-fields-'));
  const outputPath = join(tempDir, 'fields.txt');
  const currentOutputPath = join(tempDir, 'current-fields.txt');
  const verificationOutputPath = join(tempDir, 'verification-fields.txt');

  runCommand(
    'bash',
    [
      '-lc',
      `node "${cliPath}" list-fields --snapshot-type staging-verification-run > "${outputPath}"`,
    ],
    { ...process.env }
  );
  const output = readFileSync(outputPath, 'utf-8');

  runCommand(
    'bash',
    [
      '-lc',
      `node "${cliPath}" list-fields --snapshot-type current-runtime > "${currentOutputPath}"`,
    ],
    { ...process.env }
  );
  runCommand(
    'bash',
    [
      '-lc',
      `node "${cliPath}" list-fields --snapshot-type staging-verification > "${verificationOutputPath}"`,
    ],
    { ...process.env }
  );
  assert.ok(readFileSync(currentOutputPath, 'utf-8').includes('OPENPATH_LINUX_AGENT_APT_SUITE\n'));
  assert.ok(readFileSync(currentOutputPath, 'utf-8').includes('CLASSROOMPATH_VERIFIER_IMAGE\n'));
  assert.ok(readFileSync(currentOutputPath, 'utf-8').includes('RC_RUN_ID\n'));
  assert.ok(
    readFileSync(verificationOutputPath, 'utf-8').includes(
      'STAGING_VERIFIED_OPENPATH_LINUX_AGENT_APT_SUITE\n'
    )
  );
  assert.ok(
    readFileSync(verificationOutputPath, 'utf-8').includes('STAGING_VERIFIED_VERIFIER_IMAGE\n')
  );

  assert.deepEqual(output.trim().split('\n'), [
    'RELEASE_ID',
    'OPENPATH_SHA',
    'OPENPATH_CONTRACT_SHA256',
    'SMOKE_TARGET_URL',
    'SMOKE_SKIP_CORS',
    'STAGING_SMOKE_RESULT',
    'STAGING_SMOKE_STATUS',
    'RELEASE_GATE_TARGET_URL',
    'RELEASE_GATE_EXPECTED_ORIGIN',
    'STAGING_RELEASE_GATE_RESULT',
    'STAGING_ENROLLMENT_DOWNLOAD_RESULT',
    'STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT',
    'STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT',
    'STAGING_VERIFIED_AT',
    'STAGING_EXPECTED_RELEASE_ID',
    'STAGING_EXPECTED_RC_RUN_ID',
    'STAGING_EXPECTED_OPENPATH_SHA',
    'STAGING_EXPECTED_OPENPATH_CONTRACT_SHA256',
    'STAGING_VERIFIED_RELEASE_ID',
    'STAGING_VERIFIED_RC_RUN_ID',
    'STAGING_VERIFIED_VERIFIER_IMAGE',
    'STAGING_EMAIL_PREFLIGHT_MODE',
    'STAGING_EMAIL_DELIVERY_HIGH_RISK',
    'STAGING_EMAIL_PREFLIGHT_RESULT',
    'STAGING_EMAIL_PREFLIGHT_PROVIDER',
    'STAGING_WINDOWS_FIREFOX_HIGH_RISK',
    'STAGING_FIREFOX_RELEASE_ARTIFACTS',
    'STAGING_WINDOWS_BOOTSTRAP_RESULT',
    'STAGING_FIREFOX_POLICY_RESULT',
    'STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT',
    'STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA',
    'STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID',
    'STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID',
    'STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE',
    'STAGING_FIREFOX_EXTENSION_ID',
    'STAGING_FIREFOX_RELEASE_VERSION',
    'STAGING_FIREFOX_SIGNATURE_SOURCE',
    'STAGING_FIREFOX_SIGNATURE_STATE',
    'STAGING_FIREFOX_METADATA_SHA256',
    'STAGING_FIREFOX_XPI_SHA256',
    'STAGING_LINUX_BOOTSTRAP_RESULT',
    'STAGING_LINUX_BOOTSTRAP_RUN_ID',
    'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID',
    'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE',
    'STAGING_WINDOWS_SELF_UPDATE_RESULT',
    'STAGING_LINUX_SELF_UPDATE_RESULT',
    'STAGING_PREPROMOTION_REHEARSAL_RESULT',
  ]);
});

test('canonical shell release-state helper serializes snapshots through the typed contract', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-shell-write-'));
  const snapshotPath = join(tempDir, 'staging-verification.env');

  runCommand(
    'bash',
    [
      '-lc',
      [
        'source scripts/lib/common.sh',
        'source scripts/lib/release-state.sh',
        'STAGING_VERIFIED_AT=2026-04-11T06:00:00Z',
        'STAGING_VERIFIED_BY=github-actions',
        'STAGING_VERIFIED_APP_SHA=abc123',
        'STAGING_VERIFIED_OPENPATH_SHA=openpathsha',
        'STAGING_VERIFIED_IMAGE_SOURCE=release-candidate',
        'STAGING_VERIFIED_GATEWAY_IMAGE=ghcr.io/balejosg/classroompath-gateway:abc123',
        'STAGING_VERIFIED_MIGRATIONS_IMAGE=ghcr.io/balejosg/classroompath-migrations:abc123',
        'STAGING_VERIFIED_OPENPATH_API_IMAGE=ghcr.io/balejosg/openpath-api:abc123',
        'STAGING_VERIFIED_OPENPATH_VERSION=4.1.19',
        'STAGING_VERIFIED_OPENPATH_LINUX_AGENT_VERSION=4.1.19',
        'STAGING_VERIFIED_OPENPATH_LINUX_AGENT_APT_SUITE=stable',
        'STAGING_VERIFIED_SPA_IMAGE=ghcr.io/balejosg/classroompath-spa:abc123',
        'STAGING_VERIFIED_FIREFOX_RELEASE_ARTIFACTS=present',
        'STAGING_EMAIL_PREFLIGHT_MODE=skip',
        'STAGING_EMAIL_DELIVERY_HIGH_RISK=false',
        'STAGING_EMAIL_PREFLIGHT_RESULT=skipped-low-risk',
        'STAGING_EMAIL_PREFLIGHT_PROVIDER=skipped',
        'STAGING_WINDOWS_FIREFOX_HIGH_RISK=true',
        'STAGING_SMOKE_RESULT=success',
        'STAGING_SMOKE_STATUS=PASS',
        'STAGING_RELEASE_GATE_RESULT=success',
        'STAGING_ENROLLMENT_DOWNLOAD_RESULT=success',
        'STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT=success',
        'STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT=success',
        'STAGING_WINDOWS_BOOTSTRAP_RESULT=success',
        'STAGING_FIREFOX_POLICY_RESULT=success',
        'STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT=success',
        'STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA=abc123',
        'STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID=123456789',
        'STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID=none',
        'STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE=Windows page-resource observation completed without automatic rule creation and explicit allowlist probes succeeded.',
        'STAGING_FIREFOX_EXTENSION_ID=openpath@example',
        'STAGING_FIREFOX_RELEASE_VERSION=4.1.19',
        'STAGING_FIREFOX_SIGNATURE_SOURCE=amo',
        'STAGING_FIREFOX_SIGNATURE_STATE=signed',
        'STAGING_FIREFOX_METADATA_SHA256=meta123',
        'STAGING_FIREFOX_XPI_SHA256=xpi123',
        'STAGING_LINUX_BOOTSTRAP_RESULT=skipped-low-risk',
        'STAGING_LINUX_BOOTSTRAP_RUN_ID=',
        'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID=skipped-low-risk',
        'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE=Linux bootstrap gate skipped for low-risk staging deploy.',
        `write_release_state_snapshot staging-verification ${snapshotPath}`,
      ].join('; '),
    ],
    { ...process.env }
  );

  const snapshot = readReleaseStateSnapshot(snapshotPath);
  assert.equal(snapshot.STAGING_VERIFIED_APP_SHA, 'abc123');
  assert.equal(snapshot.STAGING_EMAIL_PREFLIGHT_RESULT, 'skipped-low-risk');
  assert.equal(snapshot.STAGING_WINDOWS_FIREFOX_HIGH_RISK, 'true');
  assert.equal(snapshot.STAGING_VERIFIED_OPENPATH_LINUX_AGENT_VERSION, '4.1.19');
  assert.equal(snapshot.STAGING_VERIFIED_OPENPATH_LINUX_AGENT_APT_SUITE, 'stable');
  assert.equal(snapshot.STAGING_FIREFOX_SIGNATURE_SOURCE, 'amo');
  assert.equal(snapshot.STAGING_FIREFOX_SIGNATURE_STATE, 'signed');
  assert.equal(snapshot.STAGING_FIREFOX_XPI_SHA256, 'xpi123');
  assert.equal(snapshot.STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT, 'success');
  assert.equal(snapshot.STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA, 'abc123');
});

test('canonical shell release-state helper serializes pending staging verification intent', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-shell-pending-'));
  const snapshotPath = join(tempDir, 'staging-verification.env');

  runCommand(
    'bash',
    [
      '-lc',
      [
        'source scripts/lib/common.sh',
        'source scripts/lib/release-state.sh',
        `write_staging_verification_pending_state ${snapshotPath} abc123 openpathsha release-candidate`,
      ].join('; '),
    ],
    { ...process.env }
  );

  const snapshot = readReleaseStateSnapshot(snapshotPath);
  assert.equal(snapshot.STAGING_VERIFICATION_STATE, 'pending');
  assert.equal(snapshot.STAGING_EXPECTED_APP_SHA, 'abc123');
  assert.equal(snapshot.STAGING_EXPECTED_OPENPATH_SHA, 'openpathsha');
  assert.equal(snapshot.STAGING_EXPECTED_IMAGE_SOURCE, 'release-candidate');
  assert.match(snapshot.STAGING_VERIFICATION_STARTED_AT ?? '', /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(snapshot.STAGING_VERIFIED_APP_SHA, '');
  assert.equal(snapshot.STAGING_VERIFIED_OPENPATH_LINUX_AGENT_APT_SUITE, '');
  assert.equal(snapshot.STAGING_SMOKE_RESULT, 'pending');
  assert.equal(snapshot.STAGING_RELEASE_GATE_RESULT, 'pending');
  assert.equal(snapshot.STAGING_ENROLLMENT_DOWNLOAD_RESULT, 'pending');
  assert.equal(snapshot.STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT, 'pending');
  assert.equal(snapshot.STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT, 'pending');
  assert.equal(snapshot.STAGING_WINDOWS_BOOTSTRAP_RESULT, 'pending');
  assert.equal(snapshot.STAGING_LINUX_BOOTSTRAP_RESULT, 'pending');
});

test('bash release-state helpers preserve shell-only staging verification values when delegating to the typed CLI', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-shell-helper-'));
  const snapshotPath = join(tempDir, 'staging-verification-run.env');

  runCommand(
    'bash',
    [
      '-lc',
      [
        'source scripts/lib/common.sh',
        'source scripts/lib/release-state.sh',
        'STAGING_SMOKE_RESULT=success',
        'STAGING_SMOKE_STATUS=PASS',
        'STAGING_RELEASE_GATE_RESULT=success',
        'STAGING_ENROLLMENT_DOWNLOAD_RESULT=success',
        'STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT=success',
        'STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT=success',
        'STAGING_VERIFIED_AT=2026-04-11T10:00:00Z',
        'STAGING_EMAIL_PREFLIGHT_MODE=skip',
        'STAGING_EMAIL_DELIVERY_HIGH_RISK=false',
        'STAGING_EMAIL_PREFLIGHT_RESULT=skipped-low-risk',
        'STAGING_EMAIL_PREFLIGHT_PROVIDER=skipped',
        'STAGING_WINDOWS_FIREFOX_HIGH_RISK=false',
        'STAGING_FIREFOX_RELEASE_ARTIFACTS=present',
        'STAGING_WINDOWS_BOOTSTRAP_RESULT=success',
        'STAGING_FIREFOX_POLICY_RESULT=success',
        'STAGING_FIREFOX_EXTENSION_ID=openpath@example',
        'STAGING_FIREFOX_RELEASE_VERSION=4.1.19',
        'STAGING_FIREFOX_SIGNATURE_SOURCE=amo',
        'STAGING_FIREFOX_SIGNATURE_STATE=signed',
        'STAGING_FIREFOX_METADATA_SHA256=meta123',
        'STAGING_FIREFOX_XPI_SHA256=xpi123',
        'STAGING_LINUX_BOOTSTRAP_RESULT=skipped-low-risk',
        'STAGING_LINUX_BOOTSTRAP_RUN_ID=',
        'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID=skipped-low-risk',
        'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE=Linux bootstrap gate skipped for low-risk staging deploy.',
        `write_staging_verification_run_state ${snapshotPath}`,
      ].join('; '),
    ],
    { ...process.env }
  );

  const snapshot = readReleaseStateSnapshot(snapshotPath);
  assert.equal(snapshot.STAGING_SMOKE_RESULT, 'success');
  assert.equal(snapshot.STAGING_RELEASE_GATE_RESULT, 'success');
  assert.equal(snapshot.STAGING_ENROLLMENT_DOWNLOAD_RESULT, 'success');
  assert.equal(snapshot.STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT, 'success');
  assert.equal(snapshot.STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT, 'success');
  assert.equal(snapshot.STAGING_EMAIL_PREFLIGHT_RESULT, 'skipped-low-risk');
  assert.equal(snapshot.STAGING_WINDOWS_FIREFOX_HIGH_RISK, 'false');
  assert.equal(snapshot.STAGING_VERIFIED_AT, '2026-04-11T10:00:00Z');
  assert.equal(snapshot.STAGING_WINDOWS_BOOTSTRAP_RESULT, 'success');
  assert.equal(snapshot.STAGING_FIREFOX_EXTENSION_ID, 'openpath@example');
  assert.equal(snapshot.STAGING_FIREFOX_SIGNATURE_SOURCE, 'amo');
  assert.equal(snapshot.STAGING_FIREFOX_SIGNATURE_STATE, 'signed');
});

test('verify-promotion-ready exits 1 (not 10) when snapshot files cannot be read', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-crash-'));
  const missingCurrentPath = join(tempDir, 'does-not-exist-current.env');
  const missingVerificationPath = join(tempDir, 'does-not-exist-verification.env');

  const result = spawnSync(
    process.execPath,
    [
      cliPath,
      'verify-promotion-ready',
      '--current',
      missingCurrentPath,
      '--verification',
      missingVerificationPath,
    ],
    {
      cwd: projectRoot,
      encoding: 'utf-8',
      env: { ...process.env },
    }
  );

  assert.equal(
    result.status,
    1,
    'gate crashes must stay exit 1 so callers treat them as genuine errors'
  );
});

test('shared GitHub output writer rejects unsafe keys and control characters by key name only', async () => {
  const { writeGitHubOutputs } = await import('../scripts/lib/github-actions.mjs');
  const tempDir = mkdtempSync(join(tmpdir(), 'github-output-writer-'));
  const outputPath = join(tempDir, 'output.env');

  writeGitHubOutputs(outputPath, { safe_key: 'safe-value' });
  assert.equal(readFileSync(outputPath, 'utf8'), 'safe_key=safe-value\n');

  assert.throws(() => writeGitHubOutputs(outputPath, { 'bad key': 'secret-value' }), /bad key/u);
  for (const value of ['line1\nline2', 'tab\there', 'bell\u0007', 'del\u007f']) {
    assert.throws(
      () => writeGitHubOutputs(outputPath, { named_key: value }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /named_key/u);
        assert.doesNotMatch(message, new RegExp(value.replace(/[\n\t\u0007\u007f]/gu, '.'), 'u'));
        return true;
      }
    );
  }
});

test('promotion evidence rejects control characters in either release state and names the field', () => {
  const currentState = {
    APP_SHA: 'abc123',
    IMAGE_SOURCE: 'release-candidate',
    CLASSROOMPATH_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
    CLASSROOMPATH_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
    OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
    OPENPATH_VERSION: '4.1.19',
    OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
    OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
    CLASSROOMPATH_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
  };
  const verificationState = {
    STAGING_VERIFIED_APP_SHA: 'abc123',
    STAGING_VERIFIED_IMAGE_SOURCE: 'release-candidate',
    STAGING_VERIFIED_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
    STAGING_VERIFIED_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
    STAGING_VERIFIED_OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
    STAGING_VERIFIED_OPENPATH_VERSION: '4.1.19',
    STAGING_VERIFIED_OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
    STAGING_VERIFIED_OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
    STAGING_VERIFIED_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
    STAGING_VERIFIED_FIREFOX_RELEASE_ARTIFACTS: 'present',
    STAGING_SMOKE_RESULT: 'success',
    STAGING_SMOKE_STATUS: 'PASS',
    STAGING_RELEASE_GATE_RESULT: 'success',
    STAGING_ENROLLMENT_DOWNLOAD_RESULT: 'success',
    STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT: 'success',
    STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT: 'success',
    STAGING_FIREFOX_POLICY_RESULT: 'success',
    STAGING_FIREFOX_EXTENSION_ID: 'openpath@example',
    STAGING_FIREFOX_RELEASE_VERSION: '4.1.19',
    STAGING_FIREFOX_SIGNATURE_SOURCE: 'amo',
    STAGING_FIREFOX_SIGNATURE_STATE: 'signed',
    STAGING_FIREFOX_METADATA_SHA256: 'meta123',
    STAGING_FIREFOX_XPI_SHA256: 'xpi123',
  };
  const expectedRuntime = {
    EXPECTED_APP_SHA: 'abc123',
    EXPECTED_GATEWAY_IMAGE: 'ghcr.io/balejosg/classroompath-gateway:abc123',
    EXPECTED_MIGRATIONS_IMAGE: 'ghcr.io/balejosg/classroompath-migrations:abc123',
    EXPECTED_OPENPATH_API_IMAGE: 'ghcr.io/balejosg/openpath-api:abc123',
    EXPECTED_OPENPATH_VERSION: '4.1.19',
    EXPECTED_OPENPATH_LINUX_AGENT_VERSION: '4.1.19',
    EXPECTED_OPENPATH_LINUX_AGENT_APT_SUITE: 'stable',
    EXPECTED_SPA_IMAGE: 'ghcr.io/balejosg/classroompath-spa:abc123',
  };

  for (const [stateKey, field] of [
    ['currentState', 'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG'],
    ['verificationState', 'STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE'],
  ] as const) {
    const mutatedCurrent: Record<string, string> = { ...currentState };
    const mutatedVerification: Record<string, string> = { ...verificationState };
    if (stateKey === 'currentState') mutatedCurrent[field] = 'safe\ninjected';
    if (stateKey === 'verificationState') mutatedVerification[field] = 'line1\nline2';
    const report = validateReleaseStatePromotionEvidence({
      deploymentMode: 'promotion-eligible',
      imageSource: 'release-candidate',
      currentState: mutatedCurrent,
      verificationState: mutatedVerification,
      expectedRuntime,
      highRisk: false,
    });
    assert.equal(report.eligible, false, field);
    assert.match(report.errors.join('\n'), new RegExp(field, 'u'));
  }
});

test('write-snapshot flattens control characters in free text and round-trips through tag evidence', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-state-cli-control-'));
  const verificationPath = join(tempDir, 'staging-verification.env');
  const tagMessagePath = join(tempDir, 'tag-message.txt');
  const extractedPath = join(tempDir, 'extracted.env');

  runCommand(
    'node',
    [
      cliPath,
      'write-snapshot',
      '--snapshot-type',
      'staging-verification',
      '--output',
      verificationPath,
    ],
    {
      ...process.env,
      STAGING_VERIFICATION_STATE: 'success',
      STAGING_VERIFIED_AT: '2026-04-11T06:00:00Z',
      STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE:
        'primera línea\nsegunda línea\tcon tabulador',
      STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE: 'windows\r\nfallo',
    }
  );

  const writtenText = readFileSync(verificationPath, 'utf8');
  const snapshot = parseReleaseStateText(writtenText);
  assert.equal(
    snapshot.STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE,
    'primera línea segunda línea con tabulador'
  );
  assert.equal(
    snapshot.STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE,
    'windows  fallo'
  );
  assert.doesNotMatch(writtenText, /[\u0000-\u0008\u000b-\u001f\u007f]/u);

  const currentPath = join(tempDir, 'current-images.env');
  writeFileSync(currentPath, 'APP_SHA=abc123\nIMAGE_SOURCE=release-candidate\n', 'utf8');
  runCommand(
    'node',
    [
      promotionEvidenceCliPath,
      'write-tag-message',
      '--tag',
      'v1.2.133',
      '--commit',
      'abc123',
      '--staging-current',
      currentPath,
      '--staging-verification',
      verificationPath,
      '--output',
      tagMessagePath,
    ],
    { ...process.env }
  );
  runCommand(
    'node',
    [
      promotionEvidenceCliPath,
      'extract-tag-message',
      '--message-file',
      tagMessagePath,
      '--staging-current-output',
      join(tempDir, 'extracted-current.env'),
      '--staging-verification-output',
      extractedPath,
    ],
    { ...process.env }
  );
  assert.equal(
    parseReleaseStateText(readFileSync(extractedPath, 'utf8'))
      .STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE,
    'primera línea segunda línea con tabulador'
  );
});

test('promotion evidence refuses control characters when encoding and when reading tag evidence', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'promotion-evidence-control-'));
  const currentPath = join(tempDir, 'current-images.env');
  const verificationPath = join(tempDir, 'staging-verification.env');
  writeFileSync(currentPath, 'APP_SHA=abc123\n', 'utf8');
  writeFileSync(
    verificationPath,
    "STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE=$'line1\\nline2'\n",
    'utf8'
  );

  const writeResult = spawnSync(
    process.execPath,
    [
      promotionEvidenceCliPath,
      'write-tag-message',
      '--tag',
      'v1.2.134',
      '--commit',
      'abc123',
      '--staging-current',
      currentPath,
      '--staging-verification',
      verificationPath,
      '--output',
      join(tempDir, 'tag-message.txt'),
    ],
    { cwd: projectRoot, encoding: 'utf8' }
  );
  assert.notEqual(writeResult.status, 0);
  assert.match(writeResult.stderr, /STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE/u);

  const forgedSnapshot = "APP_SHA=$'abc\\nAPP_SHA=evil'\n";
  const forgedMessage = [
    'ClassroomPath production release v1.2.135',
    'CLASSROOMPATH_PROMOTION_EVIDENCE_V1_BEGIN',
    `staging-current-images.env.base64=${Buffer.from(forgedSnapshot, 'utf8').toString('base64')}`,
    `staging-verification.env.base64=${Buffer.from('STAGING_VERIFIED_APP_SHA=abc123\n', 'utf8').toString('base64')}`,
    'CLASSROOMPATH_PROMOTION_EVIDENCE_V1_END',
    '',
  ].join('\n');
  const forgedPath = join(tempDir, 'forged-message.txt');
  writeFileSync(forgedPath, forgedMessage, 'utf8');
  const extractResult = spawnSync(
    process.execPath,
    [
      promotionEvidenceCliPath,
      'extract-tag-message',
      '--message-file',
      forgedPath,
      '--staging-current-output',
      join(tempDir, 'out-current.env'),
      '--staging-verification-output',
      join(tempDir, 'out-verification.env'),
    ],
    { cwd: projectRoot, encoding: 'utf8' }
  );
  assert.notEqual(extractResult.status, 0);
  assert.match(extractResult.stderr, /APP_SHA/u);
});

test('current staging preflight never writes to the caller GITHUB_OUTPUT', () => {
  const script = readFileSync(
    resolve(projectRoot, 'scripts/preflight-current-staging-promotion.sh'),
    'utf8'
  );
  assert.match(
    script,
    /GITHUB_OUTPUT=''\s+node "\$SCRIPT_DIR\/release-state-cli\.mjs" verify-promotion-ready/u
  );
});
