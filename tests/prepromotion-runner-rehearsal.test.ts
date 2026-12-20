import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  classifyPrepromotionRequirement,
  readStagingVerificationEnv,
  verifyWindowsAjaxArtifact,
} from '../scripts/lib/prepromotion-runner-rehearsal.mjs';
import {
  applyStagingTargetToEnv,
  assertRealStagingHost,
  buildWindowsPrepromotionPersistEnv,
  buildPrepromotionProcessEnv,
  resolveWindowsPrepromotionRequirement,
  runAndPersistWindowsPrepromotionEvidence,
  shouldRunWindowsPrepromotionCanary,
} from '../scripts/lib/prepromotion-windows-evidence.mjs';
import {
  isPlaceholderHost,
  resolveWindowsRunnerTarget,
} from '../scripts/lib/windows-runner-target.mjs';

const tempDirs: string[] = [];
const currentFilePath = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFilePath), '..');
const cliPath = resolve(projectRoot, 'scripts/prepromotion-runner-rehearsal.mjs');
const evidenceCliPath = resolve(projectRoot, 'scripts/prepromotion-windows-evidence.mjs');

const GUEST_EXEC_OK = JSON.stringify({ exitcode: 0, exited: 1, 'out-data': 'cleanup complete' });

function guestExecResult(payload: Record<string, unknown> = { exitcode: 0, exited: 1 }) {
  return { status: 0, stdout: JSON.stringify(payload), stderr: '' };
}

function createTempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeText(filePath: string, text: string) {
  writeFileSync(filePath, text, 'utf8');
}

function writeJson(filePath: string, value: unknown) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function writeStagingVerification(
  filePath: string,
  highRisk: 'true' | 'false',
  overrides: Record<string, string> = {}
) {
  const fields = {
    STAGING_VERIFIED_AT: '2026-04-30T10:00:00Z',
    STAGING_SMOKE_RESULT: 'success',
    STAGING_RELEASE_GATE_RESULT: 'success',
    STAGING_VERIFIED_APP_SHA: 'abc123',
    STAGING_WINDOWS_FIREFOX_HIGH_RISK: highRisk,
    STAGING_WINDOWS_BOOTSTRAP_RESULT: 'success',
    STAGING_FIREFOX_POLICY_RESULT: 'success',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: 'success',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: 'abc123',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID: '123456789',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID: 'none',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE:
      'Windows page-resource observation completed without automatic rule creation and explicit allowlist probes succeeded.',
    STAGING_LINUX_BOOTSTRAP_RESULT: 'success',
    ...overrides,
  };
  writeText(
    filePath,
    `${Object.entries(fields)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n')}\n`
  );
}

function writeWindowsAjaxArtifact(filePath: string, overrides: Record<string, unknown> = {}) {
  writeJson(filePath, {
    success: true,
    failureBoundary: { id: 'none', message: 'success' },
    diagnosticPhases: [
      { id: 'firefox-extension-ready', status: 'passed' },
      { id: 'external-allowlisted-navigation', status: 'passed' },
      { id: 'artifact-written', status: 'passed' },
    ],
    allowlistedNavigation: {
      url: 'https://example.com/',
      expectedHosts: ['example.com'],
      finalHost: 'example.com',
      href: 'https://example.com/',
      title: 'Example Domain',
      success: true,
      blockedByOpenPath: false,
      timedOut: false,
      errors: [],
    },
    redditDiagnostics: {
      page: {
        completedRedditDiagnosticEvents: {
          'reddit-emoji-image': true,
          'reddit-external-preview-image': true,
          'reddit-i-image': true,
          'reddit-stylesheet': true,
          'reddit-static-script': true,
        },
      },
      whitelist: {
        global: {
          containsExpectedHosts: {
            'emoji.redditmedia.com': true,
            'external-preview.redd.it': true,
            'i.redd.it': true,
            'styles.redditmedia.com': true,
            'www.redditstatic.com': true,
          },
        },
        native: {
          containsExpectedHosts: {
            'emoji.redditmedia.com': true,
            'external-preview.redd.it': true,
            'i.redd.it': true,
            'styles.redditmedia.com': true,
            'www.redditstatic.com': true,
          },
        },
      },
    },
    ...overrides,
  });
}

function decodeGuestPowerShell(remoteCommand: string): string {
  const encoded = remoteCommand.match(/-EncodedCommand\s+([A-Za-z0-9+/=]+)/u)?.[1];
  assert.ok(encoded, 'cleanup command must carry an encoded PowerShell payload');
  return Buffer.from(encoded, 'base64').toString('utf16le');
}

function buildCliEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of [
    'CLASSROOMPATH_DEPLOY_TARGETS_FILE',
    'CLASSROOMPATH_DEPLOY_TARGETS_ALLOW_EXAMPLE',
    'STAGING_HOST',
    'STAGING_SSH_KEY',
  ]) {
    delete env[key];
  }
  return { ...env, ...overrides };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

describe('prepromotion runner rehearsal', () => {
  test('reads staging verification evidence from the shell snapshot', () => {
    const tempDir = createTempDir('classroompath-prepromotion-env-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeStagingVerification(stagingVerificationPath, 'true');

    const stagingVerification = readStagingVerificationEnv(stagingVerificationPath);

    assert.equal(stagingVerification.STAGING_WINDOWS_FIREFOX_HIGH_RISK, 'true');
    assert.equal(stagingVerification.STAGING_WINDOWS_BOOTSTRAP_RESULT, 'success');
  });

  test('returns not_required when staging evidence says Windows Firefox risk is false', () => {
    const tempDir = createTempDir('classroompath-prepromotion-not-required-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeStagingVerification(stagingVerificationPath, 'false');

    const result = classifyPrepromotionRequirement({
      artifactPath: resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json'),
      stagingVerification: readStagingVerificationEnv(stagingVerificationPath),
    });

    assert.equal(result.state, 'not_required');
    assert.equal(result.missingHosts.length, 0);
  });

  test('returns passed when current high-risk staging evidence is present and no artifact exists', () => {
    const tempDir = createTempDir('classroompath-prepromotion-required-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeStagingVerification(stagingVerificationPath, 'true');

    const result = classifyPrepromotionRequirement({
      artifactPath: resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json'),
      stagingVerification: readStagingVerificationEnv(stagingVerificationPath),
    });

    assert.equal(result.state, 'passed');
    assert.match(result.reason, /preproduction runner evidence passed/i);
  });

  test('diagnoses missing Windows canary result with the direct diagnostic command', () => {
    const tempDir = createTempDir('classroompath-prepromotion-missing-canary-result-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeStagingVerification(stagingVerificationPath, 'true', {
      STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: '',
    });

    const result = resolveWindowsPrepromotionRequirement({
      artifactDir: '',
      openpathRoot: '',
      stagingVerification: readStagingVerificationEnv(stagingVerificationPath),
    });

    assert.equal(result.required, true);
    assert.equal(result.state, 'failed');
    assert.match(result.reason, /STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT/);
    assert.equal(
      result.command,
      'npm run diagnostics:windows-ajax:direct -- --environment staging'
    );
  });

  test('runs the Windows prepromotion canary when both app SHAs are missing', () => {
    const empty = {
      STAGING_WINDOWS_FIREFOX_HIGH_RISK: 'true',
      STAGING_VERIFIED_APP_SHA: undefined,
      STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: undefined,
    };
    assert.equal(shouldRunWindowsPrepromotionCanary(empty), true);
    assert.equal(
      shouldRunWindowsPrepromotionCanary({
        STAGING_WINDOWS_FIREFOX_HIGH_RISK: 'true',
        STAGING_VERIFIED_APP_SHA: '',
        STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: '',
      }),
      true
    );
  });

  test('skips the Windows prepromotion canary only when all three freshness fields match', () => {
    assert.equal(
      shouldRunWindowsPrepromotionCanary({
        STAGING_WINDOWS_FIREFOX_HIGH_RISK: 'true',
        STAGING_VERIFIED_APP_SHA: 'abc123',
        STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: 'success',
        STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: 'abc123',
        STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID: 'none',
      }),
      false
    );
    assert.equal(
      shouldRunWindowsPrepromotionCanary({
        STAGING_WINDOWS_FIREFOX_HIGH_RISK: 'true',
        STAGING_VERIFIED_APP_SHA: 'abc123',
        STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: 'success',
        STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: 'old',
        STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID: 'none',
      }),
      true
    );
  });

  test('loads local staging SSH config for prepromotion persistence without overriding exports', () => {
    const tempDir = createTempDir('classroompath-prepromotion-env-local-');
    writeText(
      resolve(tempDir, '.env.local'),
      [
        'STAGING_HOST=staging-host.example.invalid',
        'STAGING_SSH_KEY=~/.ssh/classroompath_staging',
        'EXPORTED_VALUE=from-file',
        '',
      ].join('\n')
    );

    const env = buildPrepromotionProcessEnv({
      cwd: tempDir,
      env: { EXPORTED_VALUE: 'from-process' },
    });

    assert.equal(env.STAGING_HOST, 'staging-host.example.invalid');
    assert.equal(env.STAGING_SSH_KEY, '~/.ssh/classroompath_staging');
    assert.equal(env.EXPORTED_VALUE, 'from-process');
  });

  test('adds prepromotion rehearsal success only for successful canary evidence on the staged SHA', () => {
    const persistEnv = buildWindowsPrepromotionPersistEnv({
      artifact: {
        success: true,
        failureBoundary: { id: 'none', message: 'success' },
      },
      appSha: 'abc123',
      targetSha: 'abc123',
      stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
      runId: 'direct-staging-test',
      env: {},
    });

    assert.equal(persistEnv.STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT, 'success');
    assert.equal(persistEnv.STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA, 'abc123');
    assert.equal(persistEnv.STAGING_PREPROMOTION_REHEARSAL_RESULT, 'success');
  });

  test('does not add prepromotion rehearsal success when canary evidence failed', () => {
    const persistEnv = buildWindowsPrepromotionPersistEnv({
      artifact: {
        success: false,
        failureBoundary: { id: 'firefox-extension-ready', message: 'failed' },
      },
      appSha: 'abc123',
      targetSha: 'abc123',
      stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
      runId: 'direct-staging-test',
      env: {},
    });

    assert.equal(persistEnv.STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT, 'failed');
    assert.equal(
      persistEnv.STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID,
      'firefox-extension-ready'
    );
    assert.equal('STAGING_PREPROMOTION_REHEARSAL_RESULT' in persistEnv, false);
  });

  test('refuses to persist prepromotion success when target SHA mismatches staging', () => {
    assert.throws(
      () =>
        buildWindowsPrepromotionPersistEnv({
          artifact: {
            success: true,
            failureBoundary: { id: 'none', message: 'success' },
          },
          appSha: 'new-sha',
          targetSha: 'new-sha',
          stagingVerification: { STAGING_VERIFIED_APP_SHA: 'old-sha' },
          env: {},
        }),
      /does not match staging verification SHA/
    );
  });

  test('run-and-persist passes rehearsal success through the existing canary persistence env', () => {
    const tempDir = createTempDir('classroompath-prepromotion-persist-');
    const artifactPath = resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json');
    writeWindowsAjaxArtifact(artifactPath);
    const calls: Array<{ command: string; args: string[]; env?: Record<string, string> }> = [];

    const result = runAndPersistWindowsPrepromotionEvidence({
      artifactDir: tempDir,
      openpathRoot: '',
      targetSha: 'abc123',
      stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
      env: {
        STAGING_SSH_KEY: '/tmp/classroompath_staging_key',
        STAGING_HOST: '192.0.2.10',
        WINDOWS_RUNNER_VMID: 'test-vmid',
        WINDOWS_RUNNER_PROXMOX_HOST: 'proxmox.test',
      },
      cwd: projectRoot,
      spawnCommand(command, args, options) {
        calls.push({ command, args, env: options?.env });
        if (command === 'ssh' && String(args[1]).includes('qm guest exec')) {
          return { status: 0, stdout: GUEST_EXEC_OK };
        }
        return { status: 0 };
      },
    });

    assert.equal(result.persisted.STAGING_PREPROMOTION_REHEARSAL_RESULT, 'success');
    assert.equal(calls.length, 4);
    assert.equal(calls[1].command, 'bash');
    assert.equal(calls[1].env?.STAGING_PREPROMOTION_REHEARSAL_RESULT, 'success');
    assert.equal(calls[2].command, 'ssh');
    assert.equal(calls[2].args.includes('/tmp/classroompath_staging_key'), true);

    assert.equal(calls[3].command, 'ssh');
    assert.equal(calls[3].args[0], 'proxmox.test');
    assert.match(calls[3].args[1], /qm guest exec test-vmid/u);
    const cleanupScript = decodeGuestPowerShell(calls[3].args[1]);
    assert.match(cleanupScript, /C:\\OpenPath\\Uninstall-OpenPath\.ps1/u);
    assert.match(cleanupScript, /Set-DnsClientServerAddress/u);
    assert.match(cleanupScript, /127\.0\.0\.1/u);
    assert.ok(
      cleanupScript.lastIndexOf('Start-Service') > cleanupScript.indexOf('$cleanupFailures.Count'),
      'GitHub runner services must restart only after the VM is clean'
    );
    assert.ok(calls[0].args.includes('--keep-runner-paused'));
  });

  test('still uninstalls OpenPath and restores DNS when the canary fails', () => {
    const tempDir = createTempDir('classroompath-prepromotion-cleanup-after-failure-');
    const calls: Array<{ command: string; args: string[] }> = [];

    assert.throws(
      () =>
        runAndPersistWindowsPrepromotionEvidence({
          artifactDir: tempDir,
          openpathRoot: '',
          targetSha: 'abc123',
          stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
          env: {
            STAGING_SSH_KEY: '/tmp/classroompath_staging_key',
            STAGING_HOST: '192.0.2.10',
            WINDOWS_RUNNER_VMID: 'test-vmid',
            WINDOWS_RUNNER_PROXMOX_HOST: 'proxmox.test',
          },
          cwd: projectRoot,
          spawnCommand(command, args) {
            calls.push({ command, args });
            if (command === 'npm') {
              return { status: 1 };
            }
            if (command === 'ssh' && String(args[1]).includes('qm guest exec')) {
              return guestExecResult();
            }
            return { status: 0 };
          },
        }),
      /Windows AJAX direct canary failed/u
    );

    assert.ok(
      calls.some(
        ({ command, args }) =>
          command === 'ssh' && String(args[1]).includes('qm guest exec test-vmid')
      ),
      'cleanup must run after a failed canary'
    );
  });

  test('leaves the VM alone when the canary never acquired it', () => {
    const calls: string[] = [];

    assert.throws(
      () =>
        runAndPersistWindowsPrepromotionEvidence({
          artifactDir: createTempDir('classroompath-prepromotion-not-acquired-'),
          openpathRoot: '',
          targetSha: 'abc123',
          stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
          env: {
            WINDOWS_RUNNER_VMID: 'test-vmid',
            WINDOWS_RUNNER_PROXMOX_HOST: 'proxmox.test',
          },
          cwd: projectRoot,
          spawnCommand(command) {
            calls.push(command);
            return { status: 75 };
          },
        }),
      /did not get the Windows runner VM/u
    );

    assert.deepEqual(calls, ['npm'], 'another job may be using the VM');
  });

  test('fails clearly when Windows cleanup cannot uninstall OpenPath or restore DNS', () => {
    const tempDir = createTempDir('classroompath-prepromotion-cleanup-failure-');
    const artifactPath = resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json');
    writeWindowsAjaxArtifact(artifactPath);

    assert.throws(
      () =>
        runAndPersistWindowsPrepromotionEvidence({
          artifactDir: tempDir,
          openpathRoot: '',
          targetSha: 'abc123',
          stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
          env: {
            STAGING_SSH_KEY: '/tmp/classroompath_staging_key',
            STAGING_HOST: '192.0.2.10',
            WINDOWS_RUNNER_VMID: 'test-vmid',
            WINDOWS_RUNNER_PROXMOX_HOST: 'proxmox.test',
          },
          cwd: projectRoot,
          spawnCommand(command, args) {
            if (command === 'ssh' && String(args[1]).includes('qm guest exec')) {
              return { status: 1, stderr: 'guest cleanup failed' };
            }
            return { status: 0 };
          },
        }),
      /Windows prepromotion cleanup failed/u
    );
  });

  test('still cleans the VM when the canary process throws', () => {
    const tempDir = createTempDir('classroompath-prepromotion-cleanup-after-throw-');
    const calls: string[] = [];

    assert.throws(
      () =>
        runAndPersistWindowsPrepromotionEvidence({
          artifactDir: tempDir,
          openpathRoot: '',
          targetSha: 'abc123',
          stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
          env: {
            STAGING_SSH_KEY: '/tmp/classroompath_staging_key',
            STAGING_HOST: '192.0.2.10',
            WINDOWS_RUNNER_VMID: 'test-vmid',
            WINDOWS_RUNNER_PROXMOX_HOST: 'proxmox.test',
          },
          cwd: projectRoot,
          spawnCommand(command, args) {
            calls.push(`${command} ${String(args[1] ?? '')}`);
            if (command === 'npm') {
              throw new Error('spawn exploded');
            }
            if (command === 'ssh' && String(args[1]).includes('qm guest exec')) {
              return guestExecResult();
            }
            return { status: 0 };
          },
        }),
      /spawn exploded/u
    );

    assert.ok(
      calls.some((call) => call.startsWith('ssh') && call.includes('qm guest exec test-vmid')),
      'cleanup must run after an exception'
    );
  });

  const cleanupEnv = {
    STAGING_SSH_KEY: '/tmp/classroompath_staging_key',
    STAGING_HOST: '192.0.2.10',
    WINDOWS_RUNNER_VMID: 'test-vmid',
    WINDOWS_RUNNER_PROXMOX_HOST: 'proxmox.test',
  };

  function runWithGuestCleanupResult(guestResult: {
    status: number;
    stdout?: string;
    stderr?: string;
  }) {
    const tempDir = createTempDir('classroompath-prepromotion-guest-exit-');
    writeWindowsAjaxArtifact(resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json'));
    return () =>
      runAndPersistWindowsPrepromotionEvidence({
        artifactDir: tempDir,
        openpathRoot: '',
        targetSha: 'abc123',
        stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
        env: cleanupEnv,
        cwd: projectRoot,
        spawnCommand(command, args) {
          if (command === 'ssh' && String(args[1]).includes('qm guest exec')) {
            return guestResult;
          }
          return { status: 0 };
        },
      });
  }

  test('fails when the guest cleanup exits non-zero even though ssh/qm exit 0', () => {
    assert.throws(
      runWithGuestCleanupResult(
        guestExecResult({ exitcode: 1, exited: 1, 'err-data': 'DNS still points at 127.0.0.1' })
      ),
      /Windows prepromotion cleanup exited with code 1 on VM test-vmid[\s\S]*DNS still points at 127\.0\.0\.1/u
    );
  });

  test('fails when the guest cleanup did not finish within the guest exec timeout', () => {
    assert.throws(
      runWithGuestCleanupResult(guestExecResult({ exited: 0 })),
      /Windows prepromotion cleanup did not finish within the guest exec timeout/u
    );
  });

  test('fails when qm guest exec output cannot prove the cleanup result', () => {
    assert.throws(
      runWithGuestCleanupResult({ status: 0, stdout: 'not json' }),
      /Windows prepromotion cleanup result on VM test-vmid is unknown/u
    );
    assert.throws(
      runWithGuestCleanupResult({ status: 0 }),
      /Windows prepromotion cleanup result on VM test-vmid is unknown/u
    );
  });

  test('reports both the canary failure and a failed guest cleanup', () => {
    const tempDir = createTempDir('classroompath-prepromotion-both-fail-');
    assert.throws(
      () =>
        runAndPersistWindowsPrepromotionEvidence({
          artifactDir: tempDir,
          openpathRoot: '',
          targetSha: 'abc123',
          stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
          env: cleanupEnv,
          cwd: projectRoot,
          spawnCommand(command, args) {
            if (command === 'npm') return { status: 1 };
            if (command === 'ssh' && String(args[1]).includes('qm guest exec')) {
              return guestExecResult({ exitcode: 1, exited: 1 });
            }
            return { status: 0 };
          },
        }),
      /Windows AJAX direct canary failed[\s\S]*Windows prepromotion cleanup also failed: Windows prepromotion cleanup exited with code 1/u
    );
  });

  const exactShaSuccessState = {
    STAGING_VERIFIED_APP_SHA: 'abc123',
    STAGING_WINDOWS_FIREFOX_HIGH_RISK: 'true',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: 'success',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: 'abc123',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID: 'none',
    STAGING_PREPROMOTION_REHEARSAL_RESULT: 'success',
  };

  test('run-and-persist skips the canary and never touches the VM when staging already has success for the exact SHA', () => {
    for (const targetSha of ['abc123', undefined]) {
      const calls: string[] = [];
      const result = runAndPersistWindowsPrepromotionEvidence({
        artifactDir: createTempDir('classroompath-prepromotion-skip-'),
        openpathRoot: '',
        targetSha,
        stagingVerification: exactShaSuccessState,
        env: cleanupEnv,
        cwd: projectRoot,
        spawnCommand(command) {
          calls.push(command);
          return { status: 0 };
        },
      });

      assert.equal(result.skipped, true);
      assert.match(result.reason, /already recorded success for abc123/u);
      assert.equal(result.persisted.STAGING_PREPROMOTION_REHEARSAL_RESULT, 'success');
      assert.deepEqual(calls, [], 'no canary, persist or VM cleanup command may run');
    }
  });

  test('run-and-persist still runs the canary when the recorded evidence is not fresh for the exact SHA', () => {
    const cases: Array<Record<string, string>> = [
      { ...exactShaSuccessState, STAGING_PREPROMOTION_REHEARSAL_RESULT: 'failed' },
      { ...exactShaSuccessState, STAGING_PREPROMOTION_REHEARSAL_RESULT: '' },
      { ...exactShaSuccessState, STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: 'old-sha' },
      { ...exactShaSuccessState, STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID: 'x' },
    ];
    for (const stagingVerification of cases) {
      const calls: string[] = [];
      assert.throws(
        () =>
          runAndPersistWindowsPrepromotionEvidence({
            artifactDir: createTempDir('classroompath-prepromotion-no-skip-'),
            openpathRoot: '',
            targetSha: 'abc123',
            stagingVerification,
            env: cleanupEnv,
            cwd: projectRoot,
            spawnCommand(command, args) {
              calls.push(command);
              if (command === 'npm') return { status: 1 };
              if (command === 'ssh' && String(args[1]).includes('qm guest exec')) {
                return guestExecResult();
              }
              return { status: 0 };
            },
          }),
        /Windows AJAX direct canary failed/u
      );
      assert.equal(calls[0], 'npm', 'the canary must run when evidence is not fresh');
    }
  });

  test('run-and-persist refuses a target SHA that staging does not hold before touching the VM', () => {
    const calls: string[] = [];
    assert.throws(
      () =>
        runAndPersistWindowsPrepromotionEvidence({
          artifactDir: createTempDir('classroompath-prepromotion-mismatch-'),
          openpathRoot: '',
          targetSha: 'def456',
          stagingVerification: exactShaSuccessState,
          env: cleanupEnv,
          cwd: projectRoot,
          spawnCommand(command) {
            calls.push(command);
            return { status: 0 };
          },
        }),
      /Target SHA def456 does not match staging verification SHA abc123/u
    );
    assert.deepEqual(calls, []);
  });

  test('applyStagingTargetToEnv writes a validated --staging-host and ssh options into the child env', () => {
    const env = applyStagingTargetToEnv({
      env: { STAGING_USER: 'old-user', OTHER: 'kept' },
      stagingHost: ' 192.0.2.20 ',
      stagingUser: 'deploy',
      stagingPort: 2222,
      stagingSshKey: '/tmp/key',
    });
    assert.equal(env.STAGING_HOST, '192.0.2.20');
    assert.equal(env.STAGING_USER, 'deploy');
    assert.equal(env.STAGING_PORT, '2222');
    assert.equal(env.STAGING_SSH_KEY, '/tmp/key');
    assert.equal(env.OTHER, 'kept');

    const unchanged = applyStagingTargetToEnv({
      env: { STAGING_SSH_KEY: '/from/env-local' },
      stagingHost: '192.0.2.20',
      stagingSshKey: '',
    });
    assert.equal(unchanged.STAGING_SSH_KEY, '/from/env-local');
  });

  test('run-and-persist children receive the --staging-host target instead of the placeholder', () => {
    const tempDir = createTempDir('classroompath-prepromotion-staging-host-env-');
    writeWindowsAjaxArtifact(resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json'));
    const childEnvs: Array<{ command: string; host?: string }> = [];

    runAndPersistWindowsPrepromotionEvidence({
      artifactDir: tempDir,
      openpathRoot: '',
      targetSha: 'abc123',
      stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
      env: applyStagingTargetToEnv({
        env: {
          STAGING_SSH_KEY: '/tmp/classroompath_staging_key',
          WINDOWS_RUNNER_VMID: 'test-vmid',
          WINDOWS_RUNNER_PROXMOX_HOST: 'proxmox.test',
        },
        stagingHost: '192.0.2.20',
      }),
      cwd: projectRoot,
      spawnCommand(command, args, options) {
        childEnvs.push({ command, host: options?.env?.STAGING_HOST });
        if (command === 'ssh' && String(args[1]).includes('qm guest exec')) {
          return guestExecResult();
        }
        return { status: 0 };
      },
    });

    const canary = childEnvs.find((entry) => entry.command === 'npm');
    const persist = childEnvs.find((entry) => entry.command === 'bash');
    assert.equal(canary?.host, '192.0.2.20');
    assert.equal(persist?.host, '192.0.2.20');
  });

  test('resolveWindowsRunnerTarget matches the direct canary precedence and skips empty values', () => {
    assert.deepEqual(
      resolveWindowsRunnerTarget({
        WINDOWS_RUNNER_PROXMOX_HOST: ' ',
        PROXMOX_SSH_ALIAS: 'alias.test',
        PROXMOX_HOST: 'ignored.test',
        WINDOWS_RUNNER_VMID: ' test-vmid ',
      }),
      { proxmoxHost: 'alias.test', vmid: 'test-vmid' }
    );
    assert.deepEqual(resolveWindowsRunnerTarget({}), {
      proxmoxHost: 'proxmox-host.example.invalid',
      vmid: '',
    });
  });

  test('placeholder detection covers every .invalid host', () => {
    for (const host of [
      'staging-host.example.invalid',
      'X.EXAMPLE.INVALID',
      'foo.invalid',
      'invalid',
    ]) {
      assert.equal(isPlaceholderHost(host), true, host);
    }
    for (const host of ['192.0.2.10', 'staging.example.com', 'invalid.example.com', '']) {
      assert.equal(isPlaceholderHost(host), false, host);
    }
  });

  test('run-and-persist refuses a placeholder or incomplete runner target before running anything', () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [
        { WINDOWS_RUNNER_VMID: 'test-vmid' },
        /real Proxmox host[\s\S]*proxmox-host\.example\.invalid/u,
      ],
      [{ WINDOWS_RUNNER_PROXMOX_HOST: 'proxmox.test' }, /require WINDOWS_RUNNER_VMID/u],
    ];
    for (const [runnerEnv, expected] of cases) {
      const calls: string[] = [];
      assert.throws(
        () =>
          runAndPersistWindowsPrepromotionEvidence({
            artifactDir: createTempDir('classroompath-prepromotion-runner-target-'),
            openpathRoot: '',
            targetSha: 'abc123',
            stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
            env: { STAGING_SSH_KEY: '/tmp/key', STAGING_HOST: '192.0.2.10', ...runnerEnv },
            cwd: projectRoot,
            spawnCommand(command) {
              calls.push(command);
              return { status: 0 };
            },
          }),
        expected
      );
      assert.deepEqual(calls, [], 'no canary or ssh may start');
    }
  });

  test('dry-run never runs the VM cleanup', () => {
    const calls: string[] = [];
    assert.throws(
      () =>
        runAndPersistWindowsPrepromotionEvidence({
          artifactDir: createTempDir('classroompath-prepromotion-dry-run-'),
          openpathRoot: '',
          targetSha: 'abc123',
          stagingVerification: { STAGING_VERIFIED_APP_SHA: 'abc123' },
          env: { WINDOWS_AJAX_DIRECT_DRY_RUN: '1' },
          cwd: projectRoot,
          spawnCommand(command) {
            calls.push(command);
            return { status: 1 };
          },
        }),
      /Windows AJAX direct canary failed/u
    );
    assert.deepEqual(calls, ['npm']);
  });

  test('accepts LAN staging Linux bootstrap skip with the matching boundary', () => {
    const tempDir = createTempDir('classroompath-prepromotion-linux-lan-skip-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeStagingVerification(stagingVerificationPath, 'true', {
      STAGING_LINUX_BOOTSTRAP_RESULT: 'skipped-lan-staging',
      STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID: 'skipped-lan-staging',
    });

    const result = classifyPrepromotionRequirement({
      artifactPath: resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json'),
      stagingVerification: readStagingVerificationEnv(stagingVerificationPath),
    });

    assert.equal(result.state, 'passed');
    assert.match(result.reason, /preproduction runner evidence passed/i);
  });

  test('rejects LAN staging Linux bootstrap skip without the matching boundary', () => {
    const tempDir = createTempDir('classroompath-prepromotion-linux-lan-boundary-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeStagingVerification(stagingVerificationPath, 'true', {
      STAGING_LINUX_BOOTSTRAP_RESULT: 'skipped-lan-staging',
      STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID: 'different-boundary',
    });

    const result = classifyPrepromotionRequirement({
      artifactPath: resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json'),
      stagingVerification: readStagingVerificationEnv(stagingVerificationPath),
    });

    assert.equal(result.state, 'failed');
    assert.match(result.reason, /STAGING_LINUX_BOOTSTRAP_RESULT=skipped-lan-staging/);
    assert.match(result.reason, /STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_ID=different-boundary/);
  });

  test('does not require self-update or persisted prepromotion results yet', () => {
    const tempDir = createTempDir('classroompath-prepromotion-optional-future-fields-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeStagingVerification(stagingVerificationPath, 'true', {
      STAGING_WINDOWS_SELF_UPDATE_RESULT: 'failed',
      STAGING_LINUX_SELF_UPDATE_RESULT: 'missing',
      STAGING_PREPROMOTION_REHEARSAL_RESULT: '',
    });

    const result = classifyPrepromotionRequirement({
      artifactPath: resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json'),
      stagingVerification: readStagingVerificationEnv(stagingVerificationPath),
    });

    assert.equal(result.state, 'passed');
  });

  test('returns passed when the artifact proves failureBoundary none and every expected host', () => {
    const tempDir = createTempDir('classroompath-prepromotion-passed-');
    const artifactPath = resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json');

    writeWindowsAjaxArtifact(artifactPath);

    const result = verifyWindowsAjaxArtifact({ artifactPath });

    assert.equal(result.state, 'passed');
    assert.deepEqual(result.missingHosts, []);
  });

  test('returns failed when an expected host is missing from the artifact evidence', () => {
    const tempDir = createTempDir('classroompath-prepromotion-missing-host-');
    const artifactPath = resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json');

    writeWindowsAjaxArtifact(artifactPath, {
      redditDiagnostics: {
        page: {
          completedRedditDiagnosticEvents: {
            'reddit-emoji-image': true,
            'reddit-external-preview-image': true,
            'reddit-i-image': true,
            'reddit-stylesheet': true,
            'reddit-static-script': false,
          },
        },
        whitelist: {
          global: {
            containsExpectedHosts: {
              'emoji.redditmedia.com': true,
              'external-preview.redd.it': true,
              'i.redd.it': true,
              'styles.redditmedia.com': true,
              'www.redditstatic.com': false,
            },
          },
          native: {
            containsExpectedHosts: {
              'emoji.redditmedia.com': true,
              'external-preview.redd.it': true,
              'i.redd.it': true,
              'styles.redditmedia.com': true,
              'www.redditstatic.com': false,
            },
          },
        },
      },
    });

    const result = verifyWindowsAjaxArtifact({ artifactPath });

    assert.equal(result.state, 'failed');
    assert.deepEqual(result.missingHosts, ['www.redditstatic.com']);
  });

  test('returns failed when external allowlisted navigation evidence is missing', () => {
    const tempDir = createTempDir('classroompath-prepromotion-missing-navigation-');
    const artifactPath = resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json');

    writeWindowsAjaxArtifact(artifactPath, {
      allowlistedNavigation: null,
      diagnosticPhases: [
        { id: 'firefox-extension-ready', status: 'passed' },
        { id: 'external-allowlisted-navigation', status: 'pending' },
        { id: 'artifact-written', status: 'passed' },
      ],
    });

    const result = verifyWindowsAjaxArtifact({ artifactPath });

    assert.equal(result.state, 'failed');
    assert.match(result.reason, /external allowlisted navigation/i);
  });

  test('returns failed when external allowlisted navigation was blocked', () => {
    const tempDir = createTempDir('classroompath-prepromotion-blocked-navigation-');
    const artifactPath = resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json');

    writeWindowsAjaxArtifact(artifactPath, {
      allowlistedNavigation: {
        url: 'https://example.com/',
        expectedHosts: ['example.com'],
        finalHost: 'example.com',
        href: 'https://example.com/',
        success: false,
        blockedByOpenPath: true,
        timedOut: false,
        errors: [],
      },
    });

    const result = verifyWindowsAjaxArtifact({ artifactPath });

    assert.equal(result.state, 'failed');
    assert.match(result.reason, /external allowlisted navigation/i);
  });

  test('returns failed when failureBoundary is not none', () => {
    const tempDir = createTempDir('classroompath-prepromotion-boundary-');
    const artifactPath = resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json');

    writeWindowsAjaxArtifact(artifactPath, {
      failureBoundary: { id: 'page-resource-candidates', message: 'missing page evidence' },
    });

    const result = verifyWindowsAjaxArtifact({ artifactPath });

    assert.equal(result.state, 'failed');
    assert.match(result.reason, /failureBoundary/i);
  });

  test('returns failed when staging verification omits the risk field', () => {
    const tempDir = createTempDir('classroompath-prepromotion-missing-risk-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeText(
      stagingVerificationPath,
      ['STAGING_VERIFIED_AT=2026-04-30T10:00:00Z', 'STAGING_SMOKE_RESULT=success', ''].join('\n')
    );

    const result = classifyPrepromotionRequirement({
      artifactPath: resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json'),
      stagingVerification: readStagingVerificationEnv(stagingVerificationPath),
    });

    assert.equal(result.state, 'failed');
    assert.match(result.reason, /STAGING_WINDOWS_FIREFOX_HIGH_RISK/);
  });

  test('returns failed when staging verification has ambiguous risk evidence', () => {
    const tempDir = createTempDir('classroompath-prepromotion-unknown-risk-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeText(
      stagingVerificationPath,
      [
        'STAGING_VERIFIED_AT=2026-04-30T10:00:00Z',
        'STAGING_WINDOWS_FIREFOX_HIGH_RISK=unknown',
        '',
      ].join('\n')
    );

    const result = classifyPrepromotionRequirement({
      artifactPath: resolve(tempDir, 'production-windows-ajax-auto-allow-canary.json'),
      stagingVerification: readStagingVerificationEnv(stagingVerificationPath),
    });

    assert.equal(result.state, 'failed');
    assert.match(result.reason, /must be true or false/);
  });

  test('rejects placeholder staging hosts before touching a real host', () => {
    assert.throws(
      () => assertRealStagingHost('staging-host.example.invalid'),
      /STAGING_HOST.*placeholder.*staging-host\.example\.invalid/u
    );
    assert.throws(
      () => assertRealStagingHost('staging-host.example.invalid'),
      /config\/deploy-targets\.local\.json|CLASSROOMPATH_DEPLOY_TARGETS_FILE/u
    );
    assert.throws(() => assertRealStagingHost(''), /STAGING_HOST is required/u);
    assert.equal(assertRealStagingHost('staging.internal'), 'staging.internal');
  });

  test('CLI run-and-persist aborts before SSH when deploy targets are placeholders', () => {
    const tempDir = createTempDir('classroompath-prepromotion-placeholder-targets-');
    const configPath = resolve(tempDir, 'deploy-targets.json');
    writeJson(configPath, {
      staging: { publicUrl: 'https://staging.example.invalid' },
      production: { publicUrl: 'https://production.example.invalid' },
    });

    const result = spawnSync(
      process.execPath,
      [
        evidenceCliPath,
        'run-and-persist',
        '--staging-host',
        'staging-host.example.invalid',
        '--artifact-dir',
        tempDir,
      ],
      {
        cwd: projectRoot,
        encoding: 'utf8',
        env: buildCliEnv({ CLASSROOMPATH_DEPLOY_TARGETS_FILE: configPath }),
      }
    );

    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /config\/deploy-targets\.local\.json|CLASSROOMPATH_DEPLOY_TARGETS_FILE/u
    );
    assert.match(result.stderr, /\.invalid/u);
    assert.doesNotMatch(result.stderr, /getaddrinfo/u);
    assert.doesNotMatch(result.stderr, /qm guest exec/u);
  });

  test('CLI run-and-persist rejects a placeholder STAGING_HOST with real deploy targets', () => {
    const tempDir = createTempDir('classroompath-prepromotion-placeholder-host-');
    const configPath = resolve(tempDir, 'deploy-targets.json');
    writeJson(configPath, {
      staging: { publicUrl: 'https://192.0.2.10', containerPlatform: 'linux/amd64' },
      production: { publicUrl: 'https://192.0.2.11', containerPlatform: 'linux/arm64' },
    });

    const result = spawnSync(
      process.execPath,
      [evidenceCliPath, 'run-and-persist', '--artifact-dir', tempDir],
      {
        cwd: projectRoot,
        encoding: 'utf8',
        env: buildCliEnv({
          CLASSROOMPATH_DEPLOY_TARGETS_FILE: configPath,
          STAGING_HOST: 'staging-host.example.invalid',
        }),
      }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /STAGING_HOST/u);
    assert.match(result.stderr, /staging-host\.example\.invalid/u);
    assert.match(
      result.stderr,
      /config\/deploy-targets\.local\.json|CLASSROOMPATH_DEPLOY_TARGETS_FILE/u
    );
    assert.doesNotMatch(result.stderr, /getaddrinfo/u);
  });

  test('CLI inspect rejects a placeholder --staging-host before SSH', () => {
    const tempDir = createTempDir('classroompath-prepromotion-inspect-placeholder-');
    const configPath = resolve(tempDir, 'deploy-targets.json');
    writeJson(configPath, {
      staging: { publicUrl: 'https://192.0.2.10' },
      production: { publicUrl: 'https://192.0.2.11' },
    });

    const result = spawnSync(
      process.execPath,
      [evidenceCliPath, 'inspect', '--staging-host', 'staging-host.example.invalid'],
      {
        cwd: projectRoot,
        encoding: 'utf8',
        env: buildCliEnv({
          CLASSROOMPATH_DEPLOY_TARGETS_FILE: configPath,
          STAGING_SSH_KEY: '/tmp/classroompath_staging_key',
        }),
      }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /staging-host\.example\.invalid/u);
    assert.match(
      result.stderr,
      /config\/deploy-targets\.local\.json|CLASSROOMPATH_DEPLOY_TARGETS_FILE/u
    );
    assert.doesNotMatch(result.stderr, /getaddrinfo/u);
  });

  test('CLI plan prints the direct runner command when rehearsal is required', () => {
    const tempDir = createTempDir('classroompath-prepromotion-cli-plan-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeStagingVerification(stagingVerificationPath, 'true');

    const result = spawnSync(
      process.execPath,
      [
        cliPath,
        'plan',
        '--staging-verification',
        stagingVerificationPath,
        '--artifact-dir',
        tempDir,
      ],
      { cwd: projectRoot, encoding: 'utf8' }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /state=passed/);
    assert.doesNotMatch(result.stdout, /npm run diagnostics:windows-ajax:direct/);
  });

  test('CLI selective plan prints path-aware recommendations without staging evidence', () => {
    const tempDir = createTempDir('classroompath-prepromotion-selective-plan-');
    const changedFilesPath = resolve(tempDir, 'changed-files.txt');
    writeText(changedFilesPath, 'linux/lib/runtime-cli-system.sh\n');

    const result = spawnSync(
      process.execPath,
      [
        cliPath,
        'plan',
        '--staging-verification',
        resolve(tempDir, 'missing-staging-verification.env'),
        '--changed-files',
        changedFilesPath,
        '--target-sha',
        'abc1234',
      ],
      { cwd: projectRoot, encoding: 'utf8' }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Prepromotion runner rehearsal plan for abc1234/);
    assert.match(result.stdout, /linux\/lib\/runtime-cli-system\.sh -> linux-bootstrap/);
    assert.match(
      result.stdout,
      /scripts\/validate-hypothesis\.sh classroompath linux-ajax-gh --integration/
    );
    assert.match(result.stdout, /Required before promotion: yes/);
  });

  test('CLI selective plan activates both rehearsal surfaces for Rust native host changes', () => {
    const tempDir = createTempDir('classroompath-prepromotion-rust-plan-');
    const changedFilesPath = resolve(tempDir, 'changed-files.txt');
    writeText(changedFilesPath, 'rust/crates/openpath-native-host/src/host.rs\n');

    const result = spawnSync(
      process.execPath,
      [
        cliPath,
        'plan',
        '--staging-verification',
        resolve(tempDir, 'missing-staging-verification.env'),
        '--changed-files',
        changedFilesPath,
        '--target-sha',
        'abc1234',
      ],
      { cwd: projectRoot, encoding: 'utf8' }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /rust\/crates\/openpath-native-host\/src\/host\.rs -> linux-bootstrap/
    );
    assert.match(
      result.stdout,
      /rust\/crates\/openpath-native-host\/src\/host\.rs -> windows-native-host/
    );
    assert.match(
      result.stdout,
      /scripts\/validate-hypothesis\.sh classroompath linux-ajax-gh --integration/
    );
    assert.match(
      result.stdout,
      /scripts\/validate-hypothesis\.sh classroompath windows-ajax-direct/
    );
    assert.match(result.stdout, /Required before promotion: yes/);
  });

  test('CLI selective plan does not require rehearsal for ClassroomPath docs-only changes', () => {
    const tempDir = createTempDir('classroompath-prepromotion-selective-noop-');
    const changedFilesPath = resolve(tempDir, 'changed-files.txt');
    writeText(changedFilesPath, 'docs/runbooks/deploy-production.md\n');

    const result = spawnSync(
      process.execPath,
      [
        cliPath,
        'plan',
        '--staging-verification',
        resolve(tempDir, 'missing-staging-verification.env'),
        '--changed-files',
        changedFilesPath,
        '--target-sha',
        'abc1234',
      ],
      { cwd: projectRoot, encoding: 'utf8' }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Recommended lanes:\n  - \(none\)/);
    assert.match(result.stdout, /Required before promotion: no/);
    assert.match(result.stdout, /Reason: no OpenPath platform-sensitive files changed/);
  });

  test('CLI plan preserves artifact paths with spaces in the result summary', () => {
    const tempDir = createTempDir('classroompath prepromotion cli quote ');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeStagingVerification(stagingVerificationPath, 'true');

    const result = spawnSync(
      process.execPath,
      [
        cliPath,
        'plan',
        '--staging-verification',
        stagingVerificationPath,
        '--artifact-dir',
        tempDir,
      ],
      { cwd: projectRoot, encoding: 'utf8' }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /artifact_path=\/tmp\/classroompath prepromotion cli quote/);
  });

  test('CLI run without --staging-verification prints usage and exits 1 without an uncaught throw', () => {
    const result = spawnSync(process.execPath, [cliPath, 'run'], {
      cwd: projectRoot,
      encoding: 'utf8',
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /--staging-verification is required/);
    assert.match(result.stderr, /Usage:/);
    assert.match(
      result.stderr,
      /verify:prepromotion-windows-ajax.*-- --staging-verification <path>/
    );
    assert.match(result.stderr, /prepromotion-windows-evidence\.mjs run-and-persist/);
    assert.doesNotMatch(result.stderr, /throw new Error/);
    assert.doesNotMatch(result.stderr, /^\s+at /m);
    assert.doesNotMatch(result.stderr, /prepromotion-runner-rehearsal\.mjs:\d+/);
  });

  test('CLI verify passes from current staging evidence without requiring its own artifact', () => {
    const tempDir = createTempDir('classroompath-prepromotion-cli-verify-');
    const stagingVerificationPath = resolve(tempDir, 'staging-verification.env');
    writeStagingVerification(stagingVerificationPath, 'true');

    const result = spawnSync(
      process.execPath,
      [
        cliPath,
        'verify',
        '--staging-verification',
        stagingVerificationPath,
        '--artifact-dir',
        tempDir,
      ],
      { cwd: projectRoot, encoding: 'utf8' }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /state=passed/);
  });
});
