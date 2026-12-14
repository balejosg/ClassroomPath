import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { readProjectJson, readProjectText } from './helpers/ops-contracts.ts';
import {
  collectRunEvidence,
  dispatchWorkflow,
  downloadArtifacts,
  waitForRun,
  writeEvidenceFile,
} from '../scripts/lib/github-actions-diagnostic-client.mjs';
import {
  formatRunTimingMarkdown,
  summarizeRunTiming,
} from '../scripts/lib/github-actions-run-timing.mjs';
import { loadRunnerDiagnosticEnvLocal } from '../scripts/lib/runner-diagnostic-execution.mjs';
import {
  classifyReleaseWaitBlocker,
  formatReleaseWaitBlocker,
} from '../scripts/lib/release-wait-summary.mjs';

type PackageDefinition = {
  scripts?: Record<string, string>;
};

const currentFilePath = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFilePath), '..');
const scriptPath = resolve(projectRoot, 'scripts/run-runner-diagnostic.mjs');
const directScriptPath = resolve(projectRoot, 'scripts/run-windows-ajax-direct.mjs');
const preparedOpenPathRoot = resolve(projectRoot, 'upstream/openpath');
const linuxStudentDirectScriptPath = resolve(
  projectRoot,
  'scripts/run-linux-student-diagnostic.mjs'
);
const linuxAjaxDirectScriptPath = resolve(projectRoot, 'scripts/run-linux-ajax-direct.mjs');
const runTimingScriptPath = resolve(projectRoot, 'scripts/run-github-run-timing-summary.mjs');

function runDiagnostic(args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      RUNNER_DIAGNOSTIC_DRY_RUN: '1',
    },
  });
}

function runDirectDiagnostic(args: string[]) {
  const resolvedArgs = args.includes('--openpath-root')
    ? args
    : ['--openpath-root', preparedOpenPathRoot, ...args];

  return spawnSync(process.execPath, [directScriptPath, ...resolvedArgs], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      WINDOWS_AJAX_DIRECT_DRY_RUN: '1',
      WINDOWS_RUNNER_VMID: '<vmid>',
      // Keep the dry-run plan independent of a real operator .env.local.
      PROXMOX_SSH_ALIAS: '',
      WINDOWS_RUNNER_PROXMOX_HOST: '',
    },
  });
}

function runLinuxStudentDirectDiagnostic(args: string[]) {
  return spawnSync(process.execPath, [linuxStudentDirectScriptPath, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      LINUX_STUDENT_DIRECT_DRY_RUN: '1',
    },
  });
}

function runLinuxAjaxDirectDiagnostic(args: string[]) {
  return spawnSync(process.execPath, [linuxAjaxDirectScriptPath, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      LINUX_AJAX_DIRECT_DRY_RUN: '1',
      CP_CLIENT_CANARY_ADMIN_TOKEN: 'test-admin-token',
    },
  });
}

function runTimingSummary(args: string[]) {
  return spawnSync(process.execPath, [runTimingScriptPath, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      RUN_TIMING_DRY_RUN: '1',
    },
  });
}

describe('runner diagnostic wrapper', () => {
  test('summarizes GitHub Actions queue, execution, and skipped job timing', () => {
    const summary = summarizeRunTiming({
      run: {
        databaseId: 25083630863,
        status: 'completed',
        conclusion: 'success',
      },
      jobs: [
        {
          name: 'Windows Student Policy',
          conclusion: 'success',
          createdAt: '2026-04-29T10:00:00Z',
          startedAt: '2026-04-29T10:02:30Z',
          completedAt: '2026-04-29T10:11:19Z',
        },
        {
          name: 'Hosted Windows Advisory',
          conclusion: 'skipped',
          createdAt: '2026-04-29T10:00:00Z',
          startedAt: null,
          completedAt: '2026-04-29T10:00:01Z',
        },
      ],
    });

    assert.equal(summary.jobs[0].queueSeconds, 150);
    assert.equal(summary.jobs[0].executionSeconds, 529);
    assert.deepEqual(
      summary.skippedJobs.map((job) => job.name),
      ['Hosted Windows Advisory']
    );
    assert.deepEqual(summary.criticalPath.terminalJob, {
      name: 'Windows Student Policy',
      conclusion: 'success',
      queueSeconds: 150,
      executionSeconds: 529,
    });
  });

  test('formats critical path timing so deploy wait blockers are visible', () => {
    const summary = summarizeRunTiming({
      run: {
        databaseId: 25214295571,
        status: 'completed',
        conclusion: 'success',
        createdAt: '2026-05-01T12:29:40Z',
      },
      jobs: [
        {
          name: 'Deploy to Production',
          conclusion: 'success',
          startedAt: '2026-05-01T12:31:41Z',
          completedAt: '2026-05-01T12:32:37Z',
        },
        {
          name: 'Linux Production Bootstrap Canary',
          conclusion: 'success',
          startedAt: '2026-05-01T12:32:41Z',
          completedAt: '2026-05-01T12:37:36Z',
        },
        {
          name: 'Release Evidence',
          conclusion: 'success',
          startedAt: '2026-05-01T12:37:45Z',
          completedAt: '2026-05-01T12:37:55Z',
        },
      ],
    });

    assert.equal(summary.criticalPath.terminalJob?.name, 'Release Evidence');
    assert.equal(summary.criticalPath.longestQueueJob?.name, 'Release Evidence');
    assert.equal(
      summary.criticalPath.longestExecutionJob?.name,
      'Linux Production Bootstrap Canary'
    );
    assert.equal(summary.totals.wallSeconds, 495);
    assert.deepEqual(
      summary.criticalPath.jobs.map((job) => job.name),
      ['Deploy to Production', 'Linux Production Bootstrap Canary', 'Release Evidence']
    );

    const markdown = formatRunTimingMarkdown(summary);
    assert.match(markdown, /### Critical Path/);
    assert.match(markdown, /Total wall seconds: 495/);
    assert.match(
      markdown,
      /Critical path jobs: Deploy to Production -> Linux Production Bootstrap Canary -> Release Evidence/
    );
    assert.match(markdown, /Terminal job: Release Evidence \(queue 485s, execution 10s\)/);
    assert.match(markdown, /Longest execution: Linux Production Bootstrap Canary/);
  });

  test('classifies OpenPath prerelease APT wait blockers', () => {
    const blocker = classifyReleaseWaitBlocker({
      currentStep: 'Wait for OpenPath prerelease APT publish',
      workflow: 'release-candidate-images.yml',
      runUrl: 'https://github.com/balejosg/ClassroomPath/actions/runs/25098843070',
      upstreamSha: 'e88ccd5e7931de41d2d789e81b9b98f32ba2a164',
    });

    assert.equal(blocker.kind, 'openpath-prerelease-apt');
    assert.equal(blocker.upstreamSha, 'e88ccd5e7931de41d2d789e81b9b98f32ba2a164');
  });

  test('formats release wait blockers with next actions', () => {
    const text = formatReleaseWaitBlocker({
      kind: 'openpath-prerelease-apt',
      runUrl: 'https://github.com/balejosg/ClassroomPath/actions/runs/25098843070',
      upstreamSha: 'e88ccd5e7931de41d2d789e81b9b98f32ba2a164',
    });

    assert.match(text, /Waiting on OpenPath prerelease APT/);
    assert.match(text, /e88ccd5e7931de41d2d789e81b9b98f32ba2a164/);
    assert.match(text, /25098843070/);
  });

  test('run timing summary dry-run prints the GitHub run view command', () => {
    const result = runTimingSummary(['--repo', 'balejosg/Openpath', '--run-id', '25083630863']);

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /gh run view 25083630863 --repo balejosg\/Openpath --json databaseId,status,conclusion,createdAt,updatedAt,jobs/
    );
  });

  test('client dry-run dispatch renders expected workflow command', () => {
    const commands: string[] = [];
    dispatchWorkflow({
      repo: 'balejosg/ClassroomPath',
      workflow: 'linux-production-bootstrap-canary.yml',
      ref: 'main',
      fields: {
        target_environment: 'staging',
        diagnostic_mode: 'true',
      },
      dryRun: true,
      emit: (line) => commands.push(line),
    });

    assert.equal(
      commands[0],
      'gh workflow run linux-production-bootstrap-canary.yml --repo balejosg/ClassroomPath --ref main -f target_environment=staging -f diagnostic_mode=true'
    );
  });

  test('client watch failure still collects metadata, artifacts, logs, and summary', () => {
    const commands: string[] = [];
    const watch = waitForRun({
      repo: 'balejosg/ClassroomPath',
      runId: '<latest-run-id>',
      dryRun: true,
      fakeWatchFailure: true,
      emit: (line) => commands.push(line),
    });
    const summary = collectRunEvidence({
      repo: 'balejosg/ClassroomPath',
      runId: '<latest-run-id>',
      evidenceDir: '.opencode/tmp/runner-diagnostics/<latest-run-id>',
      suite: 'linux-production-bootstrap-canary.yml',
      watchStatus: watch.status,
      artifactDownloadStatus: 0,
      dryRun: true,
      emit: (line) => commands.push(line),
    });

    assert.equal(watch.status, 1);
    assert.equal(summary.log_incomplete, true);
    assert.match(
      commands.join('\n'),
      /gh run view "?<latest-run-id>"? --repo balejosg\/ClassroomPath --json/
    );
    assert.match(
      commands.join('\n'),
      /gh api "?repos\/balejosg\/ClassroomPath\/actions\/runs\/<latest-run-id>\/artifacts"?/
    );
    assert.match(
      commands.join('\n'),
      /gh run view "?<latest-run-id>"? --repo balejosg\/ClassroomPath --job "?<job-id>"? --log/
    );
    assert.match(commands.join('\n'), /write .*diagnostic-summary\.json/);
  });

  test('client artifact download failure writes artifact-download-error.txt', () => {
    const commands: string[] = [];
    const result = downloadArtifacts({
      repo: 'balejosg/ClassroomPath',
      runId: '<latest-run-id>',
      evidenceDir: '.opencode/tmp/runner-diagnostics/<latest-run-id>',
      dryRun: true,
      fakeArtifactDownloadFailure: true,
      emit: (line) => commands.push(line),
      error: (line) => commands.push(line),
    });

    assert.equal(result.status, 1);
    assert.match(
      commands.join('\n'),
      /gh run download "?<latest-run-id>"? --repo balejosg\/ClassroomPath/
    );
    assert.match(commands.join('\n'), /write .*artifact-download-error\.txt/);
  });

  test('evidence writer creates nested diagnostic directories', () => {
    const tempDir = mkdtempSync(resolve(tmpdir(), 'runner-diagnostic-'));
    try {
      const evidencePath = resolve(tempDir, 'missing', 'nested', 'artifact-download-error.txt');

      writeEvidenceFile(evidencePath, 'artifact download failed\n');

      assert.equal(readFileSync(evidencePath, 'utf8'), 'artifact download failed\n');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('package.json exposes the local diagnostics entrypoint', () => {
    const packageJson = readProjectJson<PackageDefinition>('package.json');

    assert.equal(
      packageJson.scripts?.['diagnostics:runner'],
      'node scripts/run-runner-diagnostic.mjs'
    );
  });

  test('package.json exposes the direct Windows AJAX runner diagnostic', () => {
    const packageJson = readProjectJson<PackageDefinition>('package.json');

    assert.equal(
      packageJson.scripts?.['diagnostics:windows-ajax:direct'],
      'node scripts/run-windows-ajax-direct.mjs'
    );
  });

  test('package.json exposes the prepromotion Windows AJAX rehearsal', () => {
    const packageJson = readProjectJson<PackageDefinition>('package.json');

    assert.equal(
      packageJson.scripts?.['verify:prepromotion-windows-ajax'],
      'node scripts/prepromotion-runner-rehearsal.mjs run'
    );
  });

  test('package.json exposes the direct Linux student-policy diagnostic', () => {
    const packageJson = readProjectJson<PackageDefinition>('package.json');

    assert.equal(
      packageJson.scripts?.['diagnostics:linux-student:direct'],
      'node scripts/run-linux-student-diagnostic.mjs'
    );
  });

  test('package.json exposes the direct Linux AJAX runner diagnostic', () => {
    const packageJson = readProjectJson<PackageDefinition>('package.json');

    assert.equal(
      packageJson.scripts?.['diagnostics:linux-ajax:direct'],
      'node scripts/run-linux-ajax-direct.mjs'
    );
  });

  test('dispatches the Windows bootstrap AJAX diagnostic against staging by default', () => {
    const result = runDiagnostic([
      '--suite',
      'windows-bootstrap-ajax',
      '--wait',
      '--download-artifacts',
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /gh workflow run windows-production-bootstrap-canary\.yml/);
    assert.match(result.stdout, /--repo balejosg\/ClassroomPath/);
    assert.match(result.stdout, /-f target_environment=staging/);
    assert.match(result.stdout, /-f diagnostic_mode=true/);
    assert.match(result.stdout, /gh run watch/);
    assert.match(result.stdout, /gh run download/);
  });

  test('dispatches the Linux bootstrap AJAX diagnostic against staging', () => {
    const result = runDiagnostic([
      '--suite',
      'linux-bootstrap-ajax',
      '--wait',
      '--download-artifacts',
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /gh workflow run linux-production-bootstrap-canary\.yml/);
    assert.match(result.stdout, /--repo balejosg\/ClassroomPath/);
    assert.match(result.stdout, /-f target_environment=staging/);
    assert.match(result.stdout, /-f diagnostic_mode=true/);
    assert.match(result.stdout, /gh run watch/);
    assert.match(result.stdout, /gh run download/);
  });

  test('dispatches the Linux bootstrap prepromotion gate against staging', () => {
    const result = spawnSync(process.execPath, ['scripts/run-staging-linux-bootstrap-gate.mjs'], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        STAGING_LINUX_BOOTSTRAP_GATE_DRY_RUN: '1',
        STAGING_LINUX_BOOTSTRAP_GATE_ID: 'gate-123',
      },
    });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /gh workflow run linux-production-bootstrap-canary\.yml/);
    assert.match(result.stdout, /--repo balejosg\/ClassroomPath/);
    assert.match(result.stdout, /-f target_environment=staging/);
    assert.match(result.stdout, /-f diagnostic_mode=true/);
    assert.match(result.stdout, /-f gate_id=gate-123/);
    assert.match(result.stdout, /gh run list/);
    assert.match(result.stdout, /displayTitle/);
    assert.match(result.stdout, /STAGING_LINUX_BOOTSTRAP_RESULT='success'/);
  });

  test('collects runner evidence when watch and artifact download fail', () => {
    const commands: string[] = [];
    const errors: string[] = [];
    const watch = waitForRun({
      repo: 'balejosg/ClassroomPath',
      runId: '<latest-run-id>',
      dryRun: true,
      fakeWatchFailure: true,
      emit: (line) => commands.push(line),
    });
    const artifactDownload = downloadArtifacts({
      repo: 'balejosg/ClassroomPath',
      runId: '<latest-run-id>',
      evidenceDir: '.opencode/tmp/runner-diagnostics/<latest-run-id>',
      dryRun: true,
      fakeArtifactDownloadFailure: true,
      emit: (line) => commands.push(line),
      error: (line) => errors.push(line),
    });
    const summary = collectRunEvidence({
      repo: 'balejosg/ClassroomPath',
      runId: '<latest-run-id>',
      evidenceDir: '.opencode/tmp/runner-diagnostics/<latest-run-id>',
      suite: 'linux-production-bootstrap-canary.yml',
      watchStatus: watch.status,
      artifactDownloadStatus: artifactDownload.status,
      dryRun: true,
      emit: (line) => commands.push(line),
    });

    assert.equal(watch.status, 1);
    assert.equal(artifactDownload.status, 1);
    assert.equal(summary.artifact_download_status, 1);
    assert.equal(summary.log_incomplete, true);
    assert.match(
      commands.join('\n'),
      /gh run view "?<latest-run-id>"? --repo balejosg\/ClassroomPath --json/
    );
    assert.match(
      commands.join('\n'),
      /gh api "?repos\/balejosg\/ClassroomPath\/actions\/runs\/<latest-run-id>\/artifacts"?/
    );
    assert.match(
      commands.join('\n'),
      /gh run view "?<latest-run-id>"? --repo balejosg\/ClassroomPath --log/
    );
    assert.match(commands.join('\n'), /\.opencode\/tmp\/runner-diagnostics\/<latest-run-id>/);
    assert.match(errors.join('\n'), /artifact-download-error\.txt/);
  });

  test('runner diagnostic captures job-specific logs and writes a diagnostic summary', () => {
    const commands: string[] = [];
    const summary = collectRunEvidence({
      repo: 'balejosg/ClassroomPath',
      runId: '<latest-run-id>',
      evidenceDir: '.opencode/tmp/runner-diagnostics/<latest-run-id>',
      suite: 'linux-production-bootstrap-canary.yml',
      watchStatus: 1,
      artifactDownloadStatus: 1,
      dryRun: true,
      emit: (line) => commands.push(line),
    });

    assert.equal(summary.log_incomplete, true);
    assert.deepEqual(summary.job_log_statuses, [{ jobId: '<job-id>', status: 0 }]);
    assert.match(
      commands.join('\n'),
      /gh run view "?<latest-run-id>"? --repo balejosg\/ClassroomPath --job "?<job-id>"? --log/
    );
    assert.match(commands.join('\n'), /write .*job-<job-id>\.log/);
    assert.match(commands.join('\n'), /write .*diagnostic-summary\.json/);
  });

  test('runner diagnostic summary separates queue, execution, runner metadata, and skipped jobs', () => {
    const commands: string[] = [];
    const summary = collectRunEvidence({
      repo: 'balejosg/ClassroomPath',
      runId: '<latest-run-id>',
      evidenceDir: '.opencode/tmp/runner-diagnostics/<latest-run-id>',
      suite: 'self-hosted-windows-runner-smoke.yml',
      dryRun: true,
      emit: (line) => commands.push(line),
    });

    assert.equal(summary.queue_seconds, 150);
    assert.equal(summary.execution_seconds, 529);
    assert.equal(summary.runner_name, '<runner-name>');
    assert.equal(summary.runner_group_name, 'Default');
    assert.deepEqual(summary.labels, ['self-hosted', 'Windows', 'X64', 'proxmox', 'classroompath']);
    assert.deepEqual(summary.skipped_jobs, ['Hosted Windows Advisory']);
  });

  test('runner diagnostic dry-run can inspect runner state before dispatch', () => {
    const result = runDiagnostic([
      '--suite',
      'runner-smoke',
      '--check-runner-state',
      '--runner-name',
      '<runner-name>',
      '--wait',
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /gh api repos\/balejosg\/ClassroomPath\/actions\/runners --paginate/
    );
    assert.match(result.stdout, /write .*runner-state\.json/);
    assert.match(
      result.stdout,
      /gh workflow run self-hosted-windows-runner-smoke\.yml --repo balejosg\/ClassroomPath/
    );
  });

  test('refuses production diagnostics without explicit confirmation', () => {
    const result = runDiagnostic([
      '--suite',
      'windows-bootstrap-ajax',
      '--environment',
      'production',
    ]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--confirm-production/);
  });

  test('maps OpenPath Windows student policy to the targeted E2E workflow inputs', () => {
    const result = runDiagnostic(['--suite', 'openpath-windows-student-policy']);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /--repo balejosg\/Openpath/);
    assert.match(result.stdout, /gh workflow run e2e-tests\.yml/);
    assert.match(result.stdout, /-f platform=windows/);
    assert.match(result.stdout, /-f suite=student-policy/);
  });

  test('plans a direct Windows AJAX staging diagnostic through the Proxmox guest agent', () => {
    const privateLanHost = 'private-lan.example.test';
    const result = runDirectDiagnostic(['--base-url', `http://${privateLanHost}:3000`]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /target_environment=staging/);
    assert.match(
      result.stdout,
      new RegExp(
        `PRODUCTION_WINDOWS_BOOTSTRAP_CANARY_URL=http://${privateLanHost.replaceAll('.', '\\.')}:3000`
      )
    );
    assert.match(
      result.stdout,
      /ssh proxmox-host.example.invalid qm guest exec <vmid> -- powershell\.exe/
    );
    assert.match(result.stdout, /--pass-stdin 1/);
    assert.match(result.stdout, /C:\\OpenPath\\scripts\\Start-SSEListener\.ps1/);
    assert.match(result.stdout, /C:\\OpenPath\\scripts\\Update-OpenPath\.ps1/);
    assert.match(result.stdout, /C:\\OpenPath\\scripts\\Apply-RuntimeDependencyQueue\.ps1/);
    assert.match(result.stdout, /C:\\OpenPath\\scripts\\OpenPath-NativeHost\.ps1/);
    assert.match(result.stdout, /C:\\OpenPath\\lib\\Update\.Runtime\.psm1/);
    assert.match(result.stdout, /C:\\OpenPath\\lib\\Services\.psm1/);
    assert.match(result.stdout, /C:\\OpenPath\\lib\\internal\\Services\.TaskBuilders\.ps1/);
    assert.match(result.stdout, /C:\\OpenPath\\lib\\internal\\NativeHost\.Actions\.ps1/);
    assert.match(
      result.stdout,
      /C:\\OpenPath\\browser-extension\\firefox\\native\\OpenPath-NativeHost\.ps1/
    );
    assert.match(
      result.stdout,
      /C:\\OpenPath\\browser-extension\\firefox\\native\\NativeHost\.Actions\.ps1/
    );
    assert.match(result.stdout, /scripts\/windows-ajax-auto-allow-canary\.mjs/);
    assert.match(result.stdout, /scripts\/lib\/windows-ajax-auto-allow-runtime\.mjs/);
    assert.match(result.stdout, /scripts\/lib\/ajax-auto-allow-canary-harness\.mjs/);
    assert.match(result.stdout, /scripts\/lib\/auto-allow-observation\.mjs/);
    assert.match(result.stdout, /scripts\/lib\/auto-allow-boundary-evidence\.mjs/);
    assert.match(result.stdout, /scripts\/lib\/windows-auto-allow-canary-evidence\.mjs/);
    assert.match(result.stdout, /scripts\/summarize-windows-ajax-auto-allow-evidence\.mjs/);
    assert.match(
      result.stdout,
      /WINDOWS_AJAX_AUTO_ALLOW_CANARY_API_URL=http:\/\/private-lan\.example\.test:3000/
    );
  });

  test('direct Windows AJAX diagnostic delegates plan facts to the shared execution module', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    assert.match(script, /buildRunnerDiagnosticPlan/);
    assert.match(script, /validateRunnerDiagnosticPlan/);
    assert.match(script, /plan\.openpathOverlays/);
    assert.match(script, /plan\.canaryScriptUploads/);
    assert.doesNotMatch(script, /const OPENPATH_OVERLAYS = \[/);
    assert.doesNotMatch(script, /const CANARY_SCRIPT_UPLOADS = \[/);
  });

  test('direct Windows AJAX diagnostic collects JSON artifacts as bytes', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    assert.match(script, /function readGuestFileUtf8/);
    assert.match(script, /\[Convert\]::ToBase64String\(\[System\.IO\.File\]::ReadAllBytes/);
    assert.match(script, /readGuestFileUtf8\(\s*options,\s*`\$\{WINDOWS_WORKSPACE\}/);
    assert.match(script, /\$WarningPreference = 'SilentlyContinue'/);
  });

  test('refuses direct production diagnostics without explicit confirmation', () => {
    const result = runDirectDiagnostic(['--environment', 'production']);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--confirm-production/);
  });

  test('direct Linux AJAX diagnostic is staging-first and preserves local evidence', () => {
    const result = runLinuxAjaxDirectDiagnostic([
      '--confirm-local-state-reset',
      '--base-url',
      'http://staging-host.example.invalid:3000',
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /target_environment=staging/);
    assert.match(
      result.stdout,
      /PRODUCTION_LINUX_BOOTSTRAP_CANARY_URL=http:\/\/staging-host\.example\.invalid:3000/
    );
    assert.match(
      result.stdout,
      /PRODUCTION_LINUX_BOOTSTRAP_CANARY_ARTIFACT_PATH=.*production-linux-bootstrap-canary\.json/
    );
    assert.match(result.stdout, /curl -fsSL -H "Authorization: Bearer \[redacted\]"/);
    assert.match(result.stdout, /sudo bash .*install-openpath\.sh/);
    assert.match(
      result.stdout,
      /LINUX_AJAX_AUTO_ALLOW_CANARY_ARTIFACT=.*production-linux-ajax-auto-allow-canary\.json/
    );
    assert.match(result.stdout, /scripts\/linux-ajax-auto-allow-canary\.mjs/);
    assert.match(result.stdout, /scripts\/summarize-linux-ajax-auto-allow-evidence\.mjs/);
  });

  test('direct Linux AJAX diagnostic delegates artifact and canary facts to the shared execution module', () => {
    const script = readProjectText('scripts/run-linux-ajax-direct.mjs');
    const executionModule = readProjectText('scripts/lib/runner-diagnostic-execution.mjs');

    assert.match(script, /buildRunnerDiagnosticPlan/);
    assert.match(script, /validateRunnerDiagnosticPlan/);
    assert.match(script, /buildLinuxAjaxCanaryEnvironment/);
    assert.match(script, /plan\.canary\.command/);
    assert.match(executionModule, /plan\.artifacts\.linuxAjaxCanary/);
  });

  test('direct AJAX diagnostics delegate shared runtime lifecycle to the execution module', () => {
    const windowsScript = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const linuxScript = readProjectText('scripts/run-linux-ajax-direct.mjs');

    for (const script of [windowsScript, linuxScript]) {
      assert.match(script, /loadRunnerDiagnosticEnvLocal/);
      assert.match(script, /resolveRunnerDiagnosticBaseUrl/);
      assert.match(script, /resolveRunnerDiagnosticArtifactDir/);
      assert.match(script, /initializeRunnerDiagnosticRuntime/);
      assert.doesNotMatch(script, /function loadEnvLocal/);
    }
  });

  test('direct AJAX diagnostics delegate uploads, environment, and result summaries', () => {
    const windowsScript = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const linuxScript = readProjectText('scripts/run-linux-ajax-direct.mjs');

    assert.match(windowsScript, /uploadRunnerDiagnosticPlanFiles/);
    assert.match(windowsScript, /buildWindowsAjaxCanaryGuestEnvironment/);
    assert.match(windowsScript, /emitRunnerDiagnosticEnvironment/);
    assert.match(windowsScript, /summarizeRunnerDiagnosticArtifact/);
    assert.doesNotMatch(windowsScript, /writeGuestText\(options,\s*resolve\(options\.openpathRoot/);
    assert.doesNotMatch(windowsScript, /writeGuestText\(options,\s*resolve\(projectRoot/);

    assert.match(linuxScript, /buildLinuxAjaxCanaryEnvironment/);
    assert.match(linuxScript, /summarizeRunnerDiagnosticArtifact/);
  });

  test('direct Linux AJAX diagnostic preflights before provisioning remote canaries', () => {
    const result = runLinuxAjaxDirectDiagnostic([
      '--confirm-local-state-reset',
      '--base-url',
      'http://staging-host.example.invalid:3000',
    ]);

    assert.equal(result.status, 0, result.stderr);
    const sudoPreflightIndex = result.stdout.indexOf('sudo -n true');
    const healthIndex = result.stdout.indexOf(
      'curl -fsS http://staging-host.example.invalid:3000/cp/health'
    );
    const provisionIndex = result.stdout.indexOf(
      'scripts/create-production-linux-bootstrap-canary.mjs'
    );
    const resetIndex = result.stdout.indexOf('sudo rm -rf /etc/openpath');
    const installerIndex = result.stdout.indexOf('/api/enroll/<classroom-id>');

    assert.ok(sudoPreflightIndex >= 0, 'sudo preflight should be visible');
    assert.ok(healthIndex >= 0, 'staging health preflight should be visible');
    assert.ok(
      sudoPreflightIndex < provisionIndex,
      'sudo preflight should happen before provisioning'
    );
    assert.ok(healthIndex < provisionIndex, 'health preflight should happen before provisioning');
    assert.ok(installerIndex < resetIndex, 'installer should be downloaded before local reset');
  });

  test('direct Linux AJAX diagnostic fails before provisioning when sudo preflight fails', () => {
    const result = spawnSync(
      process.execPath,
      [
        linuxAjaxDirectScriptPath,
        '--confirm-local-state-reset',
        '--base-url',
        'http://staging-host.example.invalid:3000',
      ],
      {
        cwd: projectRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          LINUX_AJAX_DIRECT_DRY_RUN: '1',
          LINUX_AJAX_DIRECT_FAKE_SUDO_FAILURE: '1',
        },
      }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /sudo -n true/);
    assert.doesNotMatch(result.stdout, /scripts\/create-production-linux-bootstrap-canary\.mjs/);
  });

  test('direct Linux AJAX diagnostic refuses state reset without explicit confirmation', () => {
    const result = runLinuxAjaxDirectDiagnostic([]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--confirm-local-state-reset/);
  });

  test('direct Linux AJAX diagnostic refuses production without explicit confirmation', () => {
    const result = runLinuxAjaxDirectDiagnostic([
      '--environment',
      'production',
      '--confirm-local-state-reset',
    ]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--confirm-production/);
  });

  test('direct Windows AJAX diagnostic only mutates DNS after proving a resolver works', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const dnsRepairScript = readProjectText('scripts/Restore-WindowsRunnerDns.ps1');

    assert.match(script, /import \{ isIP \} from 'node:net'/);
    assert.match(script, /WINDOWS_RUNNER_DNS_REPAIR_SCRIPT/);
    assert.match(script, /Restore-WindowsRunnerDns\.ps1/);
    assert.match(
      script,
      /writeGuestText\(\s*options,\s*resolve\(projectRoot, WINDOWS_RUNNER_DNS_REPAIR_SCRIPT\)/
    );
    assert.match(
      script,
      /& \$dnsRepairScript -DnsServers @\('1\.1\.1\.1', '8\.8\.8\.8'\) -ConnectivityHosts @\(\$targetHost\) -RequireConnectivity \$false/
    );
    assert.match(dnsRepairScript, /param\(/);
    assert.match(dnsRepairScript, /\[string\[\]\]\$DnsServers/);
    assert.match(dnsRepairScript, /\[string\[\]\]\$ConnectivityHosts/);
    assert.match(script, /-QuickTimeout/);
    assert.match(script, /\$label DNS configuration can resolve/);
    assert.match(dnsRepairScript, /Set-DnsClientServerAddress/);
    assert.match(dnsRepairScript, /1\.1\.1\.1/);
    assert.match(dnsRepairScript, /8\.8\.8\.8/);
    assert.match(script, /\[System\.Net\.Dns\]::GetHostAddresses/);
    assert.match(script, /function Repair-OpenPathTargetDns/);
    assert.match(script, /function Invoke-OpenPathWebRequestWithDnsRecovery/);
    assert.match(script, /Download attempt \$attempt failed due to DNS/);
    assert.match(script, /\$attempt -le 2/);
    assert.match(script, /isIP\(hostname\) !== 0/);
    assert.match(script, /Resolve-DnsName/);
    assert.match(script, /Skipping DNS lookup for literal IP target/);
  });

  test('direct Windows AJAX diagnostic uploads DNS repair before reset can need it', () => {
    const result = runDirectDiagnostic([]);
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    assert.equal(result.status, 0, result.stderr);

    const dnsRepairUploads = [
      ...result.stdout.matchAll(/guest-upload: .*Restore-WindowsRunnerDns\.ps1 ->/g),
    ];
    assert.ok(dnsRepairUploads.length >= 2, result.stdout);

    const firstDnsRepairUpload = result.stdout.indexOf('Restore-WindowsRunnerDns.ps1 ->');
    const seleniumBundleUpload = result.stdout.indexOf('selenium-node-modules.zip ->');
    assert.ok(firstDnsRepairUpload >= 0, result.stdout);
    assert.ok(seleniumBundleUpload >= 0, result.stdout);
    assert.ok(
      firstDnsRepairUpload < seleniumBundleUpload,
      'DNS repair script must be uploaded before reset/installer staging removes the workspace'
    );

    const resetStart = script.indexOf('function resetWindowsClient(options, baseUrl)');
    const resetEnd = script.indexOf('function verifyWindowsPreflight', resetStart);
    const resetClientSource = script.slice(resetStart, resetEnd);
    const dnsBootstrapIndex = resetClientSource.indexOf('buildDnsBootstrapScript(baseUrl)');
    const workspaceRemovalIndex = resetClientSource.indexOf(
      'Remove-Item ${psSingleQuote(WINDOWS_WORKSPACE)}'
    );
    assert.ok(resetStart >= 0, script);
    assert.ok(resetEnd > resetStart, script);
    assert.ok(dnsBootstrapIndex >= 0, resetClientSource);
    assert.ok(workspaceRemovalIndex >= 0, resetClientSource);
    assert.ok(
      dnsBootstrapIndex < workspaceRemovalIndex,
      'reset must repair target DNS before removing the workspace that contains the repair script'
    );
  });

  test('direct Windows AJAX diagnostic refreshes integrity after overlaying local OpenPath files', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    assert.match(script, /function registerOpenPathRuntimeTasksAndNativeHost/);
    assert.match(script, /Import-Module \(Join-Path \$openPathRoot 'lib\\\\Common\.psm1'\) -Force/);
    assert.match(script, /Register-OpenPathTask/);
    assert.match(script, /Register-OpenPathFirefoxNativeHost/);
    assert.match(script, /registerOpenPathRuntimeTasksAndNativeHost\(options\)/);
    assert.match(script, /function refreshOpenPathIntegrity/);
    assert.match(script, /Save-OpenPathIntegrityBackup/);
    assert.match(script, /New-OpenPathIntegrityBaseline/);
    assert.match(script, /refreshOpenPathIntegrity\(options\)/);
  });

  test('direct Windows AJAX diagnostic extends the browser canary timeout for local runner feedback', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const executionModule = readProjectText('scripts/lib/runner-diagnostic-execution.mjs');

    assert.match(executionModule, /WINDOWS_AJAX_AUTO_ALLOW_CANARY_TIMEOUT_MS/);
    assert.match(script, /DEFAULT_CANARY_TIMEOUT_MS = '180000'/);
    assert.match(script, /--canary-timeout-ms/);
  });

  test('direct Windows AJAX diagnostic captures late local sync after canary failure', () => {
    const directScript = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const canaryScript = readProjectText('scripts/lib/windows-ajax-auto-allow-runtime.mjs');
    const executionModule = readProjectText('scripts/lib/runner-diagnostic-execution.mjs');

    assert.match(executionModule, /WINDOWS_AJAX_AUTO_ALLOW_POST_FAILURE_OBSERVATION_MS/);
    assert.match(directScript, /DEFAULT_POST_FAILURE_OBSERVATION_MS = '60000'/);
    assert.match(directScript, /--post-failure-observation-ms/);
    assert.match(canaryScript, /POST_FAILURE_OBSERVATION_MS/);
    assert.match(canaryScript, /postFailureObservation/);
    assert.match(canaryScript, /waitForLocalWhitelistObservation/);
  });

  test('direct Windows AJAX diagnostic waits for a fresh SSE connection before launching Firefox', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    assert.match(script, /Wait for the restarted SSE task to connect/);
    assert.match(script, /SSE: Connected to API - listening for rule changes/);
  });

  test('Windows AJAX canary reports observed page-resource candidate messages', () => {
    const script = readProjectText('scripts/lib/windows-ajax-auto-allow-runtime.mjs');
    const sharedHarness = readProjectText('scripts/lib/ajax-auto-allow-canary-harness.mjs');

    assert.match(script, /createAjaxAutoAllowCanaryRuntimeServer/);
    assert.match(script, /emitAjaxAutoAllowCanaryRuntimeSummary/);
    assert.match(sharedHarness, /pageResourceCandidateEvents/);
    assert.match(sharedHarness, /openpath-page-resource-candidate/);
    assert.match(sharedHarness, /completedCandidateEvents/);
    assert.match(sharedHarness, /pageObserverInstalled/);
    assert.match(sharedHarness, /__openpathPageResourceObserverInstalled/);
  });

  test('Windows AJAX canary keeps probing until the configured timeout deadline', () => {
    const script = readProjectText('scripts/lib/windows-ajax-auto-allow-runtime.mjs');

    assert.match(script, /CANARY_TIMEOUT_MS/);
    assert.match(script, /Date\.now\(\) < deadline/);
    assert.doesNotMatch(script, /attempt <= 40/);
  });

  test('direct Windows AJAX diagnostic passes server diagnostics context to the canary', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const executionModule = readProjectText('scripts/lib/runner-diagnostic-execution.mjs');

    assert.match(executionModule, /WINDOWS_AJAX_AUTO_ALLOW_CANARY_GROUP_ID/);
    assert.match(executionModule, /WINDOWS_AJAX_AUTO_ALLOW_CANARY_ADMIN_TOKEN/);
    assert.match(script, /summary\.groupId/);
    assert.match(script, /billingContext\.adminToken/);
  });

  test('direct Windows AJAX diagnostic defaults reddit real navigation to diagnostic mode', () => {
    const result = runDirectDiagnostic(['--environment', 'staging']);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /WINDOWS_AJAX_REDDIT_NAVIGATION_MODE=diagnostic/);
    assert.match(result.stdout, /WINDOWS_AJAX_REDDIT_DIAGNOSTIC_RETRY_DELAY_MS=/);
    assert.match(result.stdout, /WINDOWS_AJAX_REDDIT_NAVIGATION_TIMEOUT_MS=/);
    assert.match(
      result.stdout,
      /WINDOWS_AJAX_REDDIT_EXPLICIT_ALLOWLIST_HOSTS=reddit\.com,www\.reddit\.com,emoji\.redditmedia\.com,external-preview\.redd\.it,i\.redd\.it,styles\.redditmedia\.com,www\.redditstatic\.com/
    );
  });

  test('direct Windows AJAX diagnostic does not default reddit allowlist in production', () => {
    const result = runDirectDiagnostic(['--environment', 'production', '--confirm-production']);

    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /WINDOWS_AJAX_REDDIT_EXPLICIT_ALLOWLIST_HOSTS=/);
  });

  test('production bootstrap workflow does not opt into reddit diagnostics by default', () => {
    const workflow = readProjectText('.github/workflows/windows-production-bootstrap-canary.yml');

    assert.doesNotMatch(workflow, /WINDOWS_AJAX_REDDIT_NAVIGATION_MODE/);
    assert.doesNotMatch(workflow, /WINDOWS_AJAX_REDDIT_EXPLICIT_ALLOWLIST_HOSTS/);
  });

  test('direct Windows AJAX diagnostic preserves boundary-enriched artifacts locally', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const executionModule = readProjectText('scripts/lib/runner-diagnostic-execution.mjs');

    assert.match(executionModule, /summarize-windows-ajax-auto-allow-evidence\.mjs/);
    assert.match(executionModule, /production-windows-ajax-auto-allow-canary\.json/);
    assert.match(script, /failureBoundary/);
    assert.match(script, /diagnosticPhases/);
  });

  test('direct Windows AJAX diagnostic cleans up browser driver processes after canary execution', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    assert.match(script, /function cleanupWindowsAjaxBrowserProcesses/);
    assert.match(script, /Name = 'geckodriver\.exe' OR Name = 'firefox\.exe'/);
    assert.match(script, /openpath-ajax-auto-allow-firefox-/);
    assert.match(script, /openpath-ajax-direct/);
    assert.match(script, /cleanupWindowsAjaxBrowserProcesses\(options\)/);
  });

  test('direct Windows AJAX diagnostic keeps bootstrap canary artifacts inside its evidence directory', () => {
    const directScript = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const bootstrapScript = readProjectText(
      'scripts/create-production-windows-bootstrap-canary.mjs'
    );

    assert.match(directScript, /PRODUCTION_WINDOWS_BOOTSTRAP_CANARY_ARTIFACT_PATH/);
    assert.match(
      directScript,
      /resolve\(artifactDir, 'production-windows-bootstrap-canary\.json'\)/
    );
    assert.doesNotMatch(
      directScript,
      /resolve\(projectRoot, 'production-windows-bootstrap-canary\.json'\)/
    );
    assert.match(bootstrapScript, /PRODUCTION_WINDOWS_BOOTSTRAP_CANARY_ARTIFACT_PATH/);
  });

  test('direct Linux student diagnostic runs OpenPath locally with an isolated artifact directory', () => {
    const result = runLinuxStudentDirectDiagnostic([]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /openpath_root=.*\/OpenPath/);
    assert.match(result.stdout, /artifact_dir=.*\.opencode\/tmp\/linux-student-direct/);
    assert.match(result.stdout, /OPENPATH_STUDENT_ARTIFACTS_DIR=/);
    assert.match(result.stdout, /npm run test:student-policy:linux/);
    assert.match(result.stdout, /scripts\/summarize-linux-student-policy-evidence\.mjs/);
    assert.match(result.stdout, /linux-auto-allow-boundary\.json/);
  });

  test('direct Linux student diagnostic accepts explicit OpenPath root and artifact directory', () => {
    const result = runLinuxStudentDirectDiagnostic([
      '--openpath-root',
      '/tmp/openpath-checkout',
      '--artifact-dir',
      '/tmp/linux-student-artifacts',
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /openpath_root=\/tmp\/openpath-checkout/);
    assert.match(result.stdout, /artifact_dir=\/tmp\/linux-student-artifacts/);
  });

  test('direct Windows AJAX diagnostic can run Firefox with the local extension build', () => {
    const result = runDirectDiagnostic(['--firefox-extension-source', 'local']);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /firefox_extension_source=local/);
    assert.match(result.stdout, /windows_bootstrap_source=managed/);
    assert.match(result.stdout, /local: npm run build --workspace=@openpath\/firefox-extension/);
    assert.match(
      result.stdout,
      /guest-upload-binary: .*openpath-firefox-extension\.xpi -> C:\\Windows\\Temp\\openpath-ajax-direct\\openpath-firefox-extension\.xpi/
    );
    assert.match(
      result.stdout,
      /guest-upload-binary: .*selenium-node-modules\.zip -> C:\\Windows\\Temp\\openpath-ajax-direct\\selenium-node-modules\.zip/
    );
    assert.match(result.stdout, /guest-env: WINDOWS_AJAX_AUTO_ALLOW_FIREFOX_MODE=selenium/);
    assert.match(
      result.stdout,
      /guest-env: WINDOWS_AJAX_AUTO_ALLOW_LOCAL_ADDON_PATH=C:\\Windows\\Temp\\openpath-ajax-direct\\openpath-firefox-extension\.xpi/
    );
    assert.match(result.stdout, /guest-env: WINDOWS_AJAX_AUTO_ALLOW_LOCAL_ADDON_VERSION=dry-run/);
  });

  test('direct Windows AJAX diagnostic can overlay the local installer runtime before windows.ps1 runs', () => {
    const result = runDirectDiagnostic(['--windows-bootstrap-source', 'local-installer-runtime']);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /windows_bootstrap_source=local-installer-runtime/);
    assert.match(
      result.stdout,
      /guest-upload: .*scripts\/Restore-WindowsRunnerDns\.ps1 -> C:\\Windows\\Temp\\openpath-ajax-direct\\Restore-WindowsRunnerDns\.ps1/
    );
    assert.match(
      result.stdout,
      /guest-upload: .*windows\/lib\/install\/Installer\.Runtime\.ps1 -> C:\\Windows\\Temp\\openpath-ajax-direct\\local-windows\\lib\\install\\Installer\.Runtime\.ps1/
    );
    assert.match(
      result.stdout,
      /guest-upload: .*windows\/Install-OpenPath\.ps1 -> C:\\Windows\\Temp\\openpath-ajax-direct\\local-windows\\Install-OpenPath\.ps1/
    );
    assert.match(
      result.stdout,
      /guest-upload: .*windows\/lib\/install\/Installer\.Plan\.ps1 -> C:\\Windows\\Temp\\openpath-ajax-direct\\local-windows\\lib\\install\\Installer\.Plan\.ps1/
    );
    assert.match(
      result.stdout,
      /guest-upload: .*windows\/lib\/install\/Installer\.Dns\.ps1 -> C:\\Windows\\Temp\\openpath-ajax-direct\\local-windows\\lib\\install\\Installer\.Dns\.ps1/
    );
    assert.match(
      result.stdout,
      /guest-upload: .*windows\/lib\/internal\/CapabilityStorage\.ps1 -> C:\\Windows\\Temp\\openpath-ajax-direct\\local-windows\\lib\\internal\\CapabilityStorage\.ps1/
    );

    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');
    assert.match(script, /function buildLocalInstallerOverlays/);
    assert.match(script, /Copy-Item -Path '\$\{WINDOWS_WORKSPACE\}\\\\local-windows\\\\\*'/);
    assert.match(script, /windows\/lib\/internal/);
    assert.match(script, /windows\/runtime\/browser-policy-spec\.json/);
    assert.match(script, /\[System\.IO\.File\]::WriteAllBytes\(\$path, \$bytes\)/);
    assert.ok(script.includes("'Push-Location \\\\$WindowsRoot'"));
  });

  test('direct Windows AJAX diagnostic runs managed signed Firefox through Selenium', () => {
    const result = runDirectDiagnostic(['--firefox-extension-source', 'managed']);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /firefox_extension_source=managed/);
    assert.match(result.stdout, /windows_bootstrap_source=managed/);
    assert.match(
      result.stdout,
      /guest-upload-binary: .*selenium-node-modules\.zip -> C:\\Windows\\Temp\\openpath-ajax-direct\\selenium-node-modules\.zip/
    );
    assert.match(result.stdout, /guest-env: WINDOWS_AJAX_AUTO_ALLOW_FIREFOX_MODE=selenium/);
    assert.match(
      result.stdout,
      /guest-env: WINDOWS_BLOCKED_PAGE_UNBLOCK_REQUEST_DOMAIN=blocked-page-unblock-request-classroom-id\.127\.0\.0\.1\.sslip\.io/
    );
    assert.doesNotMatch(result.stdout, /WINDOWS_AJAX_AUTO_ALLOW_LOCAL_ADDON_PATH=/);
  });

  test('direct Windows AJAX local extension mode does not require npm inside the runner', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    assert.match(script, /selenium-node-modules\.zip/);
    assert.match(script, /Expand-Archive/);
    assert.doesNotMatch(script, /npm install selenium-webdriver/);
  });

  test('direct Windows AJAX diagnostic chunks binary uploads under guest-agent stdin limits', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const chunkMatch = script.match(/const BINARY_UPLOAD_CHUNK_CHARS = (?<value>\d+);/);

    assert.match(script, /BINARY_UPLOAD_CHUNK_CHARS/);
    assert.match(script, /FileMode\]::Append/);
    assert.match(script, /base64\.slice\(offset, offset \+ BINARY_UPLOAD_CHUNK_CHARS\)/);
    assert.match(script, /Read-GuestStdinExact/);
    assert.match(script, /Buffer\.from\(content, 'utf8'\)\.toString\('base64'\)/);
    assert.match(script, /\[System\.IO\.File\]::WriteAllBytes\(\$path, \$bytes\)/);
    assert.doesNotMatch(script, /\[Console\]::In\.ReadToEnd\(\)/);
    assert.ok(chunkMatch?.groups?.value, 'binary upload chunk size should be explicit');
    assert.ok(
      Number(chunkMatch.groups.value) <= 700000,
      'binary upload chunks should stay below the guest-agent 1 MiB stdin limit'
    );
  });

  test('direct Windows AJAX diagnostic pauses GitHub runner services while mutating the VM', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    assert.match(script, /function pauseWindowsRunnerServices/);
    assert.match(script, /buildAcquireWindowsRunnerScript/);
    assert.match(script, /function resumeWindowsRunnerServices/);
    assert.match(script, /buildReleaseWindowsRunnerScript/);
    assert.match(script, /pauseWindowsRunnerServices\(options\)/);
    assert.match(script, /resumeWindowsRunnerServices\(options\)/);
  });

  test('Windows AJAX canary supports Selenium-installed local Firefox addons', () => {
    const script = readProjectText('scripts/lib/windows-ajax-auto-allow-runtime.mjs');

    assert.match(script, /WINDOWS_AJAX_AUTO_ALLOW_FIREFOX_MODE/);
    assert.match(script, /WINDOWS_AJAX_AUTO_ALLOW_LOCAL_ADDON_PATH/);
    assert.match(script, /selenium-webdriver/);
    assert.match(script, /addExtensions\(LOCAL_ADDON_PATH\)/);
    assert.match(script, /setFirefoxService/);
  });

  test('Windows AJAX canary supports Selenium with enterprise-managed Firefox addons', () => {
    const script = readProjectText('scripts/lib/windows-ajax-auto-allow-runtime.mjs');

    assert.match(script, /USE_LOCAL_FIREFOX_ADDON/);
    assert.match(script, /launchFirefoxWithSelenium/);
    assert.match(
      script,
      /mode: USE_LOCAL_FIREFOX_ADDON \? 'selenium-local-addon' : 'selenium-managed'/
    );
    assert.doesNotMatch(script, /WINDOWS_AJAX_AUTO_ALLOW_LOCAL_ADDON_PATH is required/);
  });

  test('Windows AJAX local addon mode suspends managed Firefox policy during Selenium', () => {
    const script = readProjectText('scripts/lib/windows-ajax-auto-allow-runtime.mjs');

    assert.match(script, /suspendFirefoxEnterprisePolicy/);
    assert.match(script, /restoreFirefoxEnterprisePolicy/);
    assert.match(script, /policies\.json/);
    assert.match(script, /managedPolicySuspension/);
  });

  test('direct Windows AJAX local extension mode uses an unsigned-addon Firefox channel', () => {
    const directScript = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const canaryScript = readProjectText('scripts/lib/windows-ajax-auto-allow-runtime.mjs');

    assert.match(directScript, /firefox-dev/);
    assert.match(directScript, /Firefox Developer Edition/);
    assert.match(canaryScript, /Firefox Developer Edition/);
    assert.match(canaryScript, /Firefox Nightly/);
  });

  test('Windows AJAX canary waits for post-success rule propagation before asserting whitelist state', () => {
    const script = readProjectText('scripts/lib/windows-ajax-auto-allow-runtime.mjs');

    assert.match(script, /WINDOWS_AJAX_AUTO_ALLOW_POST_SUCCESS_OBSERVATION_MS/);
    assert.match(script, /waitForRemoteRuleObservation/);
    assert.match(script, /postSuccessObservation/);
    assert.match(script, /waitForLocalWhitelistObservation\(expectedHosts, remaining/);
  });

  test('loadRunnerDiagnosticEnvLocal reads .env.local through the shared env-local parser', () => {
    const tempDir = mkdtempSync(resolve(tmpdir(), 'runner-diagnostic-env-local-'));
    try {
      writeFileSync(
        resolve(tempDir, '.env.local'),
        [
          '# operator overrides',
          '',
          'STAGING_HOST="staging.internal"',
          'URL=https://classroompath.internal/path?x=1',
          "UNPAIRED='kept",
          '',
        ].join('\n'),
        'utf8'
      );

      assert.deepEqual(loadRunnerDiagnosticEnvLocal(tempDir), {
        STAGING_HOST: 'staging.internal',
        URL: 'https://classroompath.internal/path?x=1',
        UNPAIRED: "'kept",
      });
      assert.deepEqual(loadRunnerDiagnosticEnvLocal(tempDir, 'missing.env'), {});
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('direct Windows AJAX diagnostic loads .env.local before resolving env vars for proxmoxHost and vmid', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    // The import must be present.
    assert.match(
      script,
      /import \{ readEnvLocalFile \} from '\.\/lib\/prepromotion-windows-evidence\.mjs'/
    );
    // The merge-under-process.env loop must appear before parseArgs reads process.env.
    const mergeIndex = script.indexOf('readEnvLocalFile(resolve(projectRoot');
    const parseArgsIndex = script.indexOf('function parseArgs(');
    assert.ok(mergeIndex >= 0, 'readEnvLocalFile merge block should be present');
    assert.ok(parseArgsIndex >= 0, 'parseArgs function should be present');
    assert.ok(
      mergeIndex < parseArgsIndex,
      '.env.local merge must appear before the parseArgs function declaration so defaults pick it up'
    );
    // process.env wins: the merge only sets keys not already in process.env.
    assert.match(script, /if \(!\(key in process\.env\)\)/);
  });

  test('direct Windows AJAX diagnostic exits 0 with skip marker when token absent and --skip-when-canary-token-absent is set', () => {
    // DRY_RUN=1 so no real SSH calls are made; token vars absent trigger the graceful-skip path.
    // The skip fires inside resolveBillingContext before the DRY_RUN short-circuit so DRY_RUN
    // is safe here — it gates guest commands only, not the billing context resolution.
    const result = spawnSync(
      process.execPath,
      [
        directScriptPath,
        '--openpath-root',
        preparedOpenPathRoot,
        '--environment',
        'production',
        '--confirm-production',
        '--skip-when-canary-token-absent',
      ],
      {
        cwd: projectRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          WINDOWS_AJAX_DIRECT_DRY_RUN: '1',
          WINDOWS_RUNNER_VMID: '<vmid>',
          // Absent token env vars: trigger the graceful-skip path.
          CP_CLIENT_CANARY_ADMIN_TOKEN: '',
          PRODUCTION_WINDOWS_BOOTSTRAP_CANARY_ADMIN_TOKEN: '',
        },
      }
    );

    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    assert.match(result.stdout, /POST_PRODUCTION_WINDOWS_CANARY_SKIPPED=token-absent/);
    assert.match(result.stderr, /CP_CLIENT_CANARY_ADMIN_TOKEN is absent/);
    assert.match(result.stderr, /--skip-when-canary-token-absent/);
    // Missing credentials must be decided before pausing any runner service.
    assert.doesNotMatch(result.stdout, /^ssh .*qm.*guest.*exec/m);
  });

  test('direct Windows AJAX diagnostic still throws when token is absent and skip flag is not set', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    // The throw path must remain for the default (no skip flag) case.
    assert.match(
      script,
      /CP_CLIENT_CANARY_ADMIN_TOKEN is missing for \$\{options\.environment\}; set it in the environment \(CI secret\)/
    );
    // The skip path must be conditional on skipWhenCanaryTokenAbsent.
    assert.match(script, /options\.skipWhenCanaryTokenAbsent/);
    // The skip and throw must be distinct branches.
    assert.match(script, /POST_PRODUCTION_WINDOWS_CANARY_SKIPPED=token-absent/);
  });

  test('direct Windows AJAX diagnostic accepts --skip-when-canary-token-absent CLI flag', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');

    assert.match(script, /--skip-when-canary-token-absent/);
    assert.match(script, /options\.skipWhenCanaryTokenAbsent = true/);
    assert.match(script, /CP_CANARY_SKIP_WHEN_TOKEN_ABSENT/);
  });
});
