/**
 * Library: exclusive use of the shared Windows runner VM for direct (non-GitHub) diagnostics.
 *
 * GitHub jobs of several repositories run on the same VM. The lease waits for the running
 * job to end, stops the runner services before the next one starts, and restarts them later.
 */

/** sysexits EX_TEMPFAIL: the VM was never ours, so the caller must not clean it up. */
export const WINDOWS_RUNNER_NOT_ACQUIRED_EXIT_CODE = 75;

/** Outside the canary workspace, which the canary deletes and recreates. */
export const WINDOWS_RUNNER_SERVICE_STATE_ON_WINDOWS =
  'C:\\ProgramData\\OpenPathRunnerLocks\\github-runner-services-paused.json';

const DEFAULT_WAIT_MINUTES = 90;
const GUEST_WINDOW_SECONDS = 240;

function psSingleQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** @param {Record<string, string | undefined>} [env] */
export function resolveWindowsRunnerWaitMinutes(env = process.env) {
  const raw = String(env.WINDOWS_RUNNER_WAIT_MINUTES ?? '').trim();
  if (!raw) return DEFAULT_WAIT_MINUTES;
  const minutes = Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0) {
    throw new Error(`WINDOWS_RUNNER_WAIT_MINUTES must be a number of minutes, got '${raw}'`);
  }
  return minutes;
}

/**
 * Waits inside the guest, so the short gap between two queued jobs is not missed.
 *
 * @param {{ statePath: string; windowSeconds?: number }} options
 */
export function buildAcquireWindowsRunnerScript({
  statePath,
  windowSeconds = GUEST_WINDOW_SECONDS,
}) {
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$statePath = ${psSingleQuote(statePath)}
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $statePath) | Out-Null

function Get-RunnerBlockers {
  Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
    $cmd = [string]$_.CommandLine
    $name = [string]$_.Name
    (-not [string]::IsNullOrWhiteSpace($cmd)) -and
      ($name -notin @('Runner.Listener.exe', 'RunnerService.exe')) -and
      ($cmd -notlike '*openpath-ajax-direct*') -and
      (($cmd -match '\\\\_work\\\\') -or ($cmd -match 'actions-runner') -or ($cmd -match 'Runner\\.Worker'))
  } | Select-Object -First 8 -Property Name, ProcessId, @{Name='Reason'; Expression={
    $cmd = [string]$_.CommandLine
    if ($cmd -match '\\\\_work\\\\') { 'runner-workspace' }
    elseif ($cmd -match 'Runner\\.Worker') { 'runner-worker' }
    else { 'actions-runner' }
  }}
}
function Format-RunnerBlockers($items) {
  (@($items) | ForEach-Object { "$($_.Reason):$($_.Name):$($_.ProcessId)" }) -join ', '
}

$services = @(Get-CimInstance Win32_Service -ErrorAction Stop | Where-Object {
  ($_.Name -like 'actions.runner.*') -or
    ([string]$_.PathName -match 'RunnerService\\.exe') -or
    ([string]$_.PathName -match 'actions-runner')
} | Sort-Object Name | Select-Object Name, State, StartMode)
$running = @($services | Where-Object { $_.State -eq 'Running' } | ForEach-Object { $_.Name })

$deadline = (Get-Date).AddSeconds(${Math.trunc(windowSeconds)})
while ($true) {
  $blockers = @(Get-RunnerBlockers)
  if ($blockers.Count -eq 0) { break }
  if ((Get-Date) -ge $deadline) {
    Write-Host "WINDOWS_RUNNER_LEASE=busy blockers=$(Format-RunnerBlockers $blockers)"
    exit 0
  }
  Start-Sleep -Milliseconds 500
}

try {
  foreach ($name in $running) { Stop-Service -Name $name -Force -NoWait -ErrorAction Stop }
  ConvertTo-Json -InputObject $services -Depth 4 | Set-Content -LiteralPath $statePath -Encoding UTF8
  $stopDeadline = (Get-Date).AddSeconds(60)
  while ($true) {
    $stillRunning = @($running | Where-Object { (Get-Service -Name $_).Status -ne 'Stopped' })
    $blockers = @(Get-RunnerBlockers)
    if ($stillRunning.Count -eq 0 -and $blockers.Count -eq 0) { break }
    if ((Get-Date) -ge $stopDeadline) {
      throw "Timed out pausing GitHub runner services: services=$($stillRunning -join ', ') blockers=$(Format-RunnerBlockers $blockers)"
    }
    Start-Sleep -Seconds 1
  }
} catch {
  foreach ($name in $running) { Start-Service -Name $name -ErrorAction SilentlyContinue }
  throw
}
Write-Host "WINDOWS_RUNNER_LEASE=acquired paused=$($running -join ', ')"
`;
}

/** @param {{ statePath: string }} options */
export function buildReleaseWindowsRunnerScript({ statePath }) {
  return `
$ErrorActionPreference = 'Continue'
$statePath = ${psSingleQuote(statePath)}
$serviceState = @()
if (Test-Path -LiteralPath $statePath) {
  $raw = Get-Content -LiteralPath $statePath -Raw
  if (-not [string]::IsNullOrWhiteSpace($raw)) {
    $serviceState = @($raw | ConvertFrom-Json | ForEach-Object { $_ })
  }
}
if ($serviceState.Count -eq 0) {
  $serviceState = @(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object {
    ($_.Name -like 'actions.runner.*') -or
      ([string]$_.PathName -match 'RunnerService\\.exe') -or
      ([string]$_.PathName -match 'actions-runner')
  } | Select-Object Name, State, StartMode)
}
foreach ($service in @($serviceState)) {
  if ([string]$service.StartMode -eq 'Disabled') { continue }
  Start-Service -Name $service.Name -ErrorAction SilentlyContinue
}
Remove-Item -LiteralPath $statePath -Force -ErrorAction SilentlyContinue
Write-Host "Resumed GitHub runner services after direct Windows diagnostic: $(@($serviceState | ForEach-Object { $_.Name }) -join ', ')"
`;
}

/**
 * @param {{
 *   runGuest: (windowSeconds: number) => string;
 *   waitMinutes?: number;
 *   now?: () => number;
 *   log?: (line: string) => void;
 * }} options
 */
export function acquireWindowsRunner({
  runGuest,
  waitMinutes = DEFAULT_WAIT_MINUTES,
  now = Date.now,
  log = console.log,
}) {
  const deadline = now() + waitMinutes * 60_000;
  while (true) {
    const output = String(runGuest(GUEST_WINDOW_SECONDS));
    const [, state, detail] = output.match(/WINDOWS_RUNNER_LEASE=(acquired|busy) (.*)/u) ?? [];
    if (state === 'acquired') {
      log(`Windows runner acquired: ${detail.trim()}`);
      return;
    }
    if (state !== 'busy') {
      throw new Error(
        `Windows runner lease returned an unexpected result: ${output.slice(0, 200)}`
      );
    }
    const blockers = detail.replace(/^blockers=/u, '').trim();
    if (now() >= deadline) {
      throw new Error(`Windows runner is still busy after ${waitMinutes} minutes: ${blockers}`);
    }
    log(`Waiting for the job running on the Windows runner: ${blockers}`);
  }
}
