/**
 * Library: reads and validates pre-promotion Windows canary evidence artifacts for the runner rehearsal gate.
 *
 * Invoked by: Imported by `scripts/lib/prepromotion-runner-rehearsal.mjs`.
 * Usage: (library module, not invoked directly)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hasSuccessfulPrepromotionRehearsal } from './promotion-eligibility-contract.mjs';
import { parseReleaseStateText } from './release-state-contract.mjs';
import {
  assertWindowsRunnerTargetReady,
  isPlaceholderHost,
  resolveWindowsRunnerTarget,
} from './windows-runner-target.mjs';
import {
  buildReleaseWindowsRunnerScript,
  WINDOWS_RUNNER_NOT_ACQUIRED_EXIT_CODE,
  WINDOWS_RUNNER_SERVICE_STATE_ON_WINDOWS,
} from './windows-runner-lease.mjs';

const CANARY_ARTIFACT_NAME = 'production-windows-ajax-auto-allow-canary.json';
const DEFAULT_OPENPATH_ROOT = '../OpenPath';
const DEFAULT_STAGING_VERIFICATION_PATH =
  '/srv/classroompath/release-state/staging-verification.env';
const DIRECT_WINDOWS_COMMAND = 'npm run diagnostics:windows-ajax:direct -- --environment staging';
const DEFAULT_DNS_RESTORE_SCRIPT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../Restore-WindowsRunnerDns.ps1'
);

function valueOrNull(value) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function shellQuote(value) {
  const text = String(value ?? '');
  return /^[A-Za-z0-9_./:@=+-]+$/u.test(text) ? text : `'${text.replace(/'/g, `'\''`)}'`;
}

function expandTilde(path, env) {
  const value = String(path ?? '').trim();
  if (value === '~') return env.HOME ?? value;
  if (value.startsWith('~/')) return resolve(env.HOME ?? '.', value.slice(2));
  return value;
}

function isTrueFlag(value) {
  return (
    String(value ?? '')
      .trim()
      .toLowerCase() === 'true'
  );
}

export function readEnvLocalFile(path) {
  if (!existsSync(path)) {
    return {};
  }

  const env = {};
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) {
      continue;
    }

    const [key, ...valueParts] = line.split('=');
    let value = valueParts.join('=').trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key.trim()] = value;
  }

  return env;
}

export function buildPrepromotionProcessEnv({
  cwd = process.cwd(),
  env = process.env,
  envFile = '.env.local',
} = {}) {
  return {
    ...readEnvLocalFile(resolve(cwd, envFile)),
    ...env,
  };
}

/**
 * Child processes of run-and-persist (the direct Windows canary, the canary
 * persistence script and the rehearsal persistence over ssh) read the staging
 * target from the environment, so a validated `--staging-host` (and its ssh
 * options) must be written into the env they receive; otherwise they would fall
 * back to the committed `*.example.invalid` placeholder and fail late.
 *
 * @param {{
 *   env: Record<string, string | undefined>;
 *   stagingHost?: string;
 *   stagingUser?: string;
 *   stagingPort?: string | number;
 *   stagingSshKey?: string;
 * }} options
 * @returns {Record<string, string | undefined>}
 */
export function applyStagingTargetToEnv({
  env,
  stagingHost,
  stagingUser,
  stagingPort,
  stagingSshKey,
}) {
  const next = { ...env };
  const assignments = {
    STAGING_HOST: stagingHost,
    STAGING_USER: stagingUser,
    STAGING_PORT: stagingPort,
    STAGING_SSH_KEY: stagingSshKey,
  };
  for (const [key, value] of Object.entries(assignments)) {
    const trimmed = String(value ?? '').trim();
    if (trimmed) next[key] = trimmed;
  }
  return next;
}

export function shouldRunWindowsPrepromotionCanary(stagingVerification) {
  return (
    stagingVerification.STAGING_WINDOWS_FIREFOX_HIGH_RISK === 'true' &&
    (stagingVerification.STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT !== 'success' ||
      stagingVerification.STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA !==
        stagingVerification.STAGING_VERIFIED_APP_SHA ||
      stagingVerification.STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID !== 'none')
  );
}

export function buildWindowsPrepromotionCommand({
  artifactDir,
  openpathRoot = DEFAULT_OPENPATH_ROOT,
} = {}) {
  const command = [
    'npm',
    'run',
    'diagnostics:windows-ajax:direct',
    '--',
    '--environment',
    'staging',
  ];
  if (artifactDir) {
    command.push('--artifact-dir', artifactDir);
  }
  if (openpathRoot) {
    command.push('--openpath-root', openpathRoot);
  }
  return command;
}

export function buildWindowsPrepromotionCommandText(options = {}) {
  return buildWindowsPrepromotionCommand(options).map(shellQuote).join(' ');
}

export function readStagingVerificationFromFile(path) {
  return parseReleaseStateText(readFileSync(path, 'utf8'));
}

export function isPlaceholderStagingHost(host) {
  return isPlaceholderHost(host);
}

/**
 * Refuses placeholder hosts in modes that touch a real staging host. The
 * committed deploy target uses `*.example.invalid`; without a private config the
 * script must abort here instead of failing later inside `ssh` with getaddrinfo.
 */
export function assertRealStagingHost(host, { source = 'STAGING_HOST' } = {}) {
  const value = String(host ?? '').trim();
  if (!value) {
    throw new Error(
      `${source} is required for runs that touch the staging host. Create config/deploy-targets.local.json or set CLASSROOMPATH_DEPLOY_TARGETS_FILE, and set STAGING_HOST in .env.local (or pass --staging-host).`
    );
  }
  if (isPlaceholderStagingHost(value)) {
    throw new Error(
      `${source} resolved to placeholder host '${value}'. Create config/deploy-targets.local.json or set CLASSROOMPATH_DEPLOY_TARGETS_FILE, and set STAGING_HOST in .env.local (or pass --staging-host) before touching a real host.`
    );
  }
  return value;
}

export function readStagingVerificationFromHost({
  stagingHost,
  stagingUser = 'deploy',
  stagingPort = '22',
  stagingSshKey,
  stagingSshConfig = '/dev/null',
  stagingSshStrictHostkey = 'accept-new',
  remotePath = DEFAULT_STAGING_VERIFICATION_PATH,
}) {
  const resolvedHost = assertRealStagingHost(stagingHost, {
    source: 'STAGING_HOST (environment or .env.local) or --staging-host',
  });
  if (!stagingSshKey)
    throw new Error('--staging-ssh-key or STAGING_SSH_KEY is required with --staging-host');

  const output = execFileSync(
    'ssh',
    [
      '-F',
      stagingSshConfig,
      '-o',
      'ConnectTimeout=10',
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      `StrictHostKeyChecking=${stagingSshStrictHostkey}`,
      '-i',
      stagingSshKey,
      '-p',
      String(stagingPort),
      `${stagingUser}@${resolvedHost}`,
      `cat ${shellQuote(remotePath)}`,
    ],
    { encoding: 'utf8' }
  );
  return parseReleaseStateText(output);
}

/**
 * @param {{
 *   stagingVerification?: Record<string, any> | null;
 *   artifactDir?: string;
 *   openpathRoot?: string;
 *   targetSha?: string | null;
 * }} [options]
 */
export function resolveWindowsPrepromotionRequirement({
  stagingVerification,
  artifactDir,
  openpathRoot = DEFAULT_OPENPATH_ROOT,
  targetSha,
} = {}) {
  const stagedSha =
    valueOrNull(targetSha) ?? valueOrNull(stagingVerification?.STAGING_VERIFIED_APP_SHA);
  const effectiveVerification = { ...stagingVerification };
  if (stagedSha) effectiveVerification.STAGING_VERIFIED_APP_SHA = stagedSha;

  const command = buildWindowsPrepromotionCommandText({ artifactDir, openpathRoot });
  const remediationCommand = [
    'node',
    'scripts/prepromotion-windows-evidence.mjs',
    'run-and-persist',
    ...(artifactDir ? ['--artifact-dir', artifactDir] : []),
    ...(openpathRoot ? ['--openpath-root', openpathRoot] : []),
    ...(stagedSha ? ['--target-sha', stagedSha] : []),
  ]
    .map(shellQuote)
    .join(' ');
  const persistCommand = buildPersistCommand({
    appSha: stagedSha ?? '<staged-sha>',
    runId: 'direct-staging-<timestamp>',
    failureBoundaryId: 'none',
    failureBoundaryMessage: '<artifact message>',
    result: 'success',
  });

  if (!isTrueFlag(effectiveVerification.STAGING_WINDOWS_FIREFOX_HIGH_RISK)) {
    return {
      state: 'not_required',
      required: false,
      reason: 'STAGING_WINDOWS_FIREFOX_HIGH_RISK is not true.',
      command,
      remediationCommand: '',
      persistCommand: '',
    };
  }

  if (effectiveVerification.STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT !== 'success') {
    return {
      state: 'failed',
      required: true,
      reason: 'missing STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT for staged SHA',
      command,
      remediationCommand,
      persistCommand,
    };
  }

  if (
    !valueOrNull(effectiveVerification.STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA) ||
    effectiveVerification.STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA !==
      effectiveVerification.STAGING_VERIFIED_APP_SHA
  ) {
    return {
      state: 'failed',
      required: true,
      reason: 'stale STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA for staged SHA',
      command,
      remediationCommand,
      persistCommand,
    };
  }

  if (effectiveVerification.STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID !== 'none') {
    return {
      state: 'failed',
      required: true,
      reason: 'STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID is not none',
      command,
      remediationCommand,
      persistCommand,
    };
  }

  return {
    state: 'passed',
    required: false,
    reason: 'fresh Windows prepromotion evidence already exists for staged SHA',
    command,
    remediationCommand: '',
    persistCommand: '',
  };
}

export function buildPersistCommand({
  result,
  appSha,
  runId,
  failureBoundaryId,
  failureBoundaryMessage,
}) {
  return [
    `STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT=${shellQuote(result)}`,
    `STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA=${shellQuote(appSha)}`,
    `STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID=${shellQuote(runId)}`,
    `STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID=${shellQuote(failureBoundaryId)}`,
    `STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE=${shellQuote(failureBoundaryMessage)}`,
    'bash scripts/persist-staging-windows-bootstrap-canary.sh',
  ].join(' ');
}

function assertStagedShaMatches({ appSha, targetSha, stagingVerification }) {
  const stagedSha = valueOrNull(stagingVerification?.STAGING_VERIFIED_APP_SHA);
  const explicitSha = valueOrNull(targetSha);

  if (explicitSha && stagedSha && explicitSha !== stagedSha) {
    throw new Error(
      `Target SHA ${explicitSha} does not match staging verification SHA ${stagedSha}`
    );
  }

  if (!valueOrNull(appSha)) {
    throw new Error('Cannot persist Windows prepromotion evidence without a staged app SHA');
  }
}

function resolveTargetSha({ targetSha, stagingVerification }) {
  const explicit = valueOrNull(targetSha);
  if (explicit) return explicit;

  const staged = valueOrNull(stagingVerification?.STAGING_VERIFIED_APP_SHA);
  if (staged) return staged;

  return execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
}

export function readCanaryArtifact(artifactPath) {
  if (!existsSync(artifactPath)) {
    throw new Error(`Windows AJAX canary artifact not found: ${artifactPath}`);
  }
  return JSON.parse(readFileSync(artifactPath, 'utf8'));
}

function deriveBoundaryMessage(artifact) {
  return (
    valueOrNull(artifact?.failureBoundary?.message) ??
    valueOrNull(artifact?.message) ??
    'Windows AJAX direct staging canary completed.'
  );
}

export function buildWindowsPrepromotionPersistEnv({
  artifact,
  appSha,
  targetSha,
  stagingVerification,
  runId = `direct-staging-${Date.now()}`,
  env = process.env,
} = {}) {
  assertStagedShaMatches({ appSha, targetSha, stagingVerification });

  const boundaryId = valueOrNull(artifact?.failureBoundary?.id) ?? 'unknown';
  const canarySucceeded = artifact?.success !== false && boundaryId === 'none';
  return {
    ...env,
    STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: canarySucceeded ? 'success' : 'failed',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: appSha,
    STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID: runId,
    STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID: boundaryId,
    STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE: deriveBoundaryMessage(artifact),
    ...(canarySucceeded ? { STAGING_PREPROMOTION_REHEARSAL_RESULT: 'success' } : {}),
  };
}

function buildStagingSshArgs({ env, remoteCommand }) {
  const stagingSshKey = expandTilde(env.STAGING_SSH_KEY, env);
  if (!stagingSshKey) {
    throw new Error('STAGING_SSH_KEY is required to persist prepromotion rehearsal success');
  }
  const stagingHost = assertRealStagingHost(env.STAGING_HOST, { source: 'STAGING_HOST' });

  return [
    '-F',
    '/dev/null',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'BatchMode=yes',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    `StrictHostKeyChecking=${env.STAGING_SSH_STRICT_HOSTKEY ?? 'no'}`,
    '-i',
    stagingSshKey,
    '-p',
    String(env.STAGING_PORT ?? '22'),
    `${env.STAGING_USER ?? 'deploy'}@${stagingHost}`,
    remoteCommand,
  ];
}

function buildPersistPrepromotionRehearsalCommand(env) {
  const stateDir = env.STATE_DIR ?? '/srv/classroompath/release-state';
  const appDir = env.APP_DIR ?? '/srv/classroompath/app';
  return [
    `STATE_DIR=${shellQuote(stateDir)}`,
    `APP_DIR=${shellQuote(appDir)}`,
    `INPUT_STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA=${shellQuote(
      env.STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA
    )}`,
    'bash -s',
  ].join(' ');
}

function persistPrepromotionRehearsalSuccess({ env, cwd, spawnCommand }) {
  const remoteCommand = buildPersistPrepromotionRehearsalCommand(env);
  const persistResult = spawnCommand('ssh', buildStagingSshArgs({ env, remoteCommand }), {
    cwd,
    env,
    input: `
set -euo pipefail

state_file="$STATE_DIR/staging-verification.env"
release_state_sh="$APP_DIR/scripts/lib/release-state.sh"

if [ ! -f "$state_file" ]; then
  echo "Staging verification state file not found: $state_file" >&2
  exit 1
fi

if [ ! -f "$release_state_sh" ]; then
  echo "release-state helper not found at $release_state_sh" >&2
  exit 1
fi

# shellcheck disable=SC1090
source "$state_file"
if [ "\${STAGING_VERIFIED_APP_SHA:-}" != "$INPUT_STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA" ]; then
  echo "Staging verification SHA does not match Windows prepromotion canary SHA" >&2
  exit 1
fi

STAGING_PREPROMOTION_REHEARSAL_RESULT=success
# shellcheck disable=SC1090
source "$release_state_sh"
write_staging_verification_state "$state_file"
`,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (persistResult.status !== 0) {
    throw new Error(
      `Persisting staging prepromotion rehearsal failed with exit code ${persistResult.status ?? 1}`
    );
  }
}

/**
 * PowerShell payload executed inside the Windows VM after the canary, on success or failure.
 * Reuses the repository DNS restore helper so the runner does not keep OpenPath's loopback DNS.
 * The canary leaves the GitHub runner services stopped; they restart only after the cleanup, so
 * no queued job runs on a VM that is still being cleaned.
 */
/**
 * @param {{ dnsRestoreScriptPath?: string }} [options]
 */
export function buildWindowsPrepromotionCleanupScript({
  dnsRestoreScriptPath = DEFAULT_DNS_RESTORE_SCRIPT_PATH,
} = {}) {
  const dnsRestoreScript = readFileSync(dnsRestoreScriptPath, 'utf8').trim();
  const releaseRunnerScript = buildReleaseWindowsRunnerScript({
    statePath: WINDOWS_RUNNER_SERVICE_STATE_ON_WINDOWS,
  }).trim();
  return `
try {
$ErrorActionPreference = 'Stop'
$cleanupFailures = New-Object System.Collections.Generic.List[string]
$uninstallPath = 'C:\\OpenPath\\Uninstall-OpenPath.ps1'

if (Test-Path -LiteralPath $uninstallPath) {
  Write-Host "windows-prepromotion-cleanup: running $uninstallPath"
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $uninstallPath
  if ($LASTEXITCODE -ne 0) {
    $cleanupFailures.Add("Uninstall-OpenPath.ps1 exited with $LASTEXITCODE") | Out-Null
  }
} else {
  Write-Host "windows-prepromotion-cleanup: $uninstallPath not present; nothing to uninstall"
}

try {
  & {
${dnsRestoreScript.replace(/^/gmu, '    ')}
  } -DnsServers @('1.1.1.1', '8.8.8.8') -ConnectivityHosts @('github.com', 'pipelines.actions.githubusercontent.com') -RequireConnectivity $false
} catch {
  $cleanupFailures.Add("DNS restore failed: $($_.Exception.Message)") | Out-Null
}

$loopbackDns = @(Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.ServerAddresses -contains '127.0.0.1' })
if ($loopbackDns.Count -gt 0) {
  $interfaces = ($loopbackDns | ForEach-Object { $_.InterfaceAlias }) -join ', '
  $cleanupFailures.Add("DNS still points at 127.0.0.1 on: $interfaces") | Out-Null
}

$remainingRules = @(Get-NetFirewallRule -DisplayName 'OpenPath-*' -ErrorAction SilentlyContinue)
if ($remainingRules.Count -gt 0) {
  $cleanupFailures.Add("OpenPath firewall rules remain: $($remainingRules.Count)") | Out-Null
}

if ($cleanupFailures.Count -gt 0) {
  Write-Error ("windows-prepromotion-cleanup failed: " + ($cleanupFailures -join '; '))
  exit 1
}

Write-Host 'windows-prepromotion-cleanup complete: OpenPath uninstalled and DNS restored'
} finally {
${releaseRunnerScript}
}
`.trim();
}

/**
 * @param {{ env?: NodeJS.ProcessEnv; dnsRestoreScriptPath?: string }} [options]
 */
export function buildWindowsPrepromotionCleanupCommand({
  env = process.env,
  dnsRestoreScriptPath,
} = {}) {
  const { proxmoxHost, vmid } = assertWindowsRunnerTargetReady(resolveWindowsRunnerTarget(env), {
    purpose: 'Windows prepromotion evidence and cleanup',
  });

  const encodedCommand = Buffer.from(
    buildWindowsPrepromotionCleanupScript({ dnsRestoreScriptPath }),
    'utf16le'
  ).toString('base64');
  const remoteCommand = [
    'qm',
    'guest',
    'exec',
    vmid,
    '--timeout',
    '600',
    '--',
    'powershell.exe',
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    encodedCommand,
  ]
    .map(shellQuote)
    .join(' ');

  return { command: 'ssh', args: [proxmoxHost, remoteCommand] };
}

/**
 * `qm guest exec` exits 0 whenever the guest agent ran the command and reports
 * the guest's own result only in its JSON payload (`exited`, `exitcode`), so the
 * ssh exit status alone cannot prove the cleanup succeeded inside the VM.
 *
 * @param {unknown} stdout
 * @returns {{ exitcode?: unknown; exited?: unknown; 'out-data'?: unknown; 'err-data'?: unknown }}
 */
function parseGuestExecPayload(stdout) {
  const text = String(stdout ?? '').trim();
  try {
    const payload = JSON.parse(text);
    if (payload && typeof payload === 'object') return payload;
  } catch {
    // fall through to the explicit error below
  }
  throw new Error(
    `qm guest exec did not return a JSON result (${text ? text.slice(0, 200) : 'empty output'})`
  );
}

function isDirectWindowsDryRun(env) {
  return env.WINDOWS_AJAX_DIRECT_DRY_RUN === '1';
}

function runWindowsPrepromotionCleanup({ env, cwd, spawnCommand }) {
  if (isDirectWindowsDryRun(env)) {
    // The direct canary only prints its guest commands in dry-run; never touch the VM here either.
    process.stdout.write(
      'windows-prepromotion-cleanup: dry-run (WINDOWS_AJAX_DIRECT_DRY_RUN=1); skipping qm guest exec\n'
    );
    return;
  }
  const cleanup = buildWindowsPrepromotionCleanupCommand({ env });
  const vmLabel = env.WINDOWS_RUNNER_VMID ?? '<unknown>';
  const cleanupResult = spawnCommand(cleanup.command, cleanup.args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (cleanupResult?.error) {
    throw new Error(
      `Windows prepromotion cleanup failed to start: ${
        cleanupResult.error.message ?? String(cleanupResult.error)
      }`
    );
  }
  const sshStderr = String(cleanupResult?.stderr ?? '').trim();
  if (cleanupResult?.status !== 0) {
    throw new Error(
      `Windows prepromotion cleanup failed with exit code ${
        cleanupResult?.status ?? 'unknown'
      } on VM ${vmLabel}; OpenPath may still be active or DNS may still point at 127.0.0.1.${
        sshStderr ? `\n${sshStderr}` : ''
      }`
    );
  }

  let payload;
  try {
    payload = parseGuestExecPayload(cleanupResult?.stdout);
  } catch (error) {
    throw new Error(
      `Windows prepromotion cleanup result on VM ${vmLabel} is unknown: ${
        error instanceof Error ? error.message : String(error)
      }; OpenPath may still be active or DNS may still point at 127.0.0.1.`
    );
  }
  const outData = String(payload['out-data'] ?? '').trim();
  const errData = String(payload['err-data'] ?? '').trim();
  if (outData) process.stdout.write(`${outData}\n`);
  if (errData) process.stderr.write(`${errData}\n`);
  if (payload.exited !== 1 || payload.exitcode !== 0) {
    const reason =
      payload.exited !== 1
        ? 'did not finish within the guest exec timeout'
        : `exited with code ${String(payload.exitcode ?? 'unknown')}`;
    throw new Error(
      `Windows prepromotion cleanup ${reason} on VM ${vmLabel}; OpenPath may still be active or DNS may still point at 127.0.0.1.${
        errData || outData ? `\n${errData || outData}` : ''
      }`
    );
  }
}

/**
 * Returns the already-persisted evidence when staging records a successful
 * prepromotion rehearsal AND fresh bootstrap canary evidence for the exact
 * staged SHA, so run-and-persist never re-runs the canary (and never touches
 * the shared Windows runner VM) for evidence that already exists.
 * Throws before touching the VM when an explicit target SHA is not the staged SHA,
 * because the persist step would refuse that evidence anyway.
 */
function resolveExistingWindowsPrepromotionEvidence({
  targetSha,
  stagingVerification,
  artifactDir,
  openpathRoot,
}) {
  const stagedSha = valueOrNull(stagingVerification?.STAGING_VERIFIED_APP_SHA);
  const explicitSha = valueOrNull(targetSha);
  if (explicitSha && stagedSha && explicitSha !== stagedSha) {
    throw new Error(
      `Target SHA ${explicitSha} does not match staging verification SHA ${stagedSha}; refusing to run Windows prepromotion evidence for a SHA staging does not hold.`
    );
  }
  const requestedSha = explicitSha ?? stagedSha;
  if (!requestedSha || !hasSuccessfulPrepromotionRehearsal(stagingVerification, requestedSha)) {
    return null;
  }
  const requirement = resolveWindowsPrepromotionRequirement({
    stagingVerification,
    artifactDir,
    openpathRoot,
    targetSha: requestedSha,
  });
  if (requirement.state !== 'passed') {
    return null;
  }

  return {
    skipped: true,
    reason: `Windows prepromotion evidence already recorded success for ${requestedSha}; not re-running the Windows canary.`,
    artifactPath: null,
    command: null,
    persisted: {
      STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT:
        stagingVerification.STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT,
      STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA:
        stagingVerification.STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA,
      STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID:
        stagingVerification.STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID,
      STAGING_PREPROMOTION_REHEARSAL_RESULT:
        stagingVerification.STAGING_PREPROMOTION_REHEARSAL_RESULT,
    },
  };
}

class WindowsRunnerNotAcquiredError extends Error {
  constructor() {
    super(
      'Windows AJAX direct canary did not get the Windows runner VM; another job may be using it, so it was left untouched.'
    );
  }
}

export function runAndPersistWindowsPrepromotionEvidence(options = {}) {
  const { env = process.env, cwd = process.cwd(), spawnCommand = spawnSync } = options;
  const existing = resolveExistingWindowsPrepromotionEvidence({
    targetSha: options.targetSha,
    stagingVerification: options.stagingVerification,
    artifactDir: options.artifactDir,
    openpathRoot: options.openpathRoot ?? DEFAULT_OPENPATH_ROOT,
  });
  if (existing) {
    return existing;
  }
  if (!isDirectWindowsDryRun(env)) {
    // Fail before the long canary (and before any ssh) when the runner VM the
    // canary and its cleanup target is unknown or still a placeholder.
    assertWindowsRunnerTargetReady(resolveWindowsRunnerTarget(env), {
      purpose: 'Windows prepromotion evidence and cleanup',
    });
  }
  let primaryError = null;
  try {
    return runAndPersistWindowsPrepromotionEvidenceUnchecked(options);
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      if (!(primaryError instanceof WindowsRunnerNotAcquiredError)) {
        runWindowsPrepromotionCleanup({ env, cwd, spawnCommand });
      }
    } catch (cleanupError) {
      const cleanupMessage =
        cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      if (primaryError) {
        const primaryMessage =
          primaryError instanceof Error ? primaryError.message : String(primaryError);
        throw new Error(
          `${primaryMessage}\nWindows prepromotion cleanup also failed: ${cleanupMessage}`
        );
      }
      throw cleanupError;
    }
  }
}

function runAndPersistWindowsPrepromotionEvidenceUnchecked({
  artifactDir,
  openpathRoot = DEFAULT_OPENPATH_ROOT,
  targetSha,
  stagingVerification,
  env = process.env,
  cwd = process.cwd(),
  spawnCommand = spawnSync,
} = {}) {
  const resolvedArtifactDir =
    artifactDir ?? mkdtempSync(resolve(tmpdir(), 'classroompath-prepromotion-windows-'));
  const command = [
    ...buildWindowsPrepromotionCommand({ artifactDir: resolvedArtifactDir, openpathRoot }),
    '--keep-runner-paused',
  ];
  const runResult = spawnCommand(command[0], command.slice(1), { cwd, env, stdio: 'inherit' });
  if (runResult.status === WINDOWS_RUNNER_NOT_ACQUIRED_EXIT_CODE) {
    throw new WindowsRunnerNotAcquiredError();
  }
  if (runResult.status !== 0) {
    throw new Error(`Windows AJAX direct canary failed with exit code ${runResult.status ?? 1}`);
  }

  const artifactPath = resolve(resolvedArtifactDir, CANARY_ARTIFACT_NAME);
  const artifact = readCanaryArtifact(artifactPath);
  const appSha = resolveTargetSha({ targetSha, stagingVerification });
  const persistEnv = buildWindowsPrepromotionPersistEnv({
    artifact,
    appSha,
    targetSha,
    stagingVerification,
    env,
  });

  const persistResult = spawnCommand(
    'bash',
    ['scripts/persist-staging-windows-bootstrap-canary.sh'],
    {
      cwd,
      env: persistEnv,
      stdio: 'inherit',
    }
  );
  if (persistResult.status !== 0) {
    throw new Error(
      `Persisting staging Windows bootstrap canary failed with exit code ${persistResult.status ?? 1}`
    );
  }

  if (persistEnv.STAGING_PREPROMOTION_REHEARSAL_RESULT === 'success') {
    persistPrepromotionRehearsalSuccess({ env: persistEnv, cwd, spawnCommand });
  }

  return {
    artifactPath,
    command,
    persisted: {
      STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: persistEnv.STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT,
      STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: persistEnv.STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA,
      STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID: persistEnv.STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID,
      STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID:
        persistEnv.STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID,
      STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE:
        persistEnv.STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE,
      ...(persistEnv.STAGING_PREPROMOTION_REHEARSAL_RESULT
        ? {
            STAGING_PREPROMOTION_REHEARSAL_RESULT: persistEnv.STAGING_PREPROMOTION_REHEARSAL_RESULT,
          }
        : {}),
    },
  };
}

export { DIRECT_WINDOWS_COMMAND };
