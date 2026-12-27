import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { buildRefreshOpenPathIntegrityScript } from '../scripts/lib/windows-integrity-refresh.mjs';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
// The real OpenPath lock code, so the test exercises the agent's own lock rules.
const endpointLocksPath = join(
  projectRoot,
  'upstream/openpath/windows/lib/internal/EndpointLocks.ps1'
);
const pwshAvailable = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
const skip = !pwshAvailable || !existsSync(endpointLocksPath);

// What the direct diagnostic ran before: one attempt, which fails while the lock is busy.
const LEGACY_REFRESH_SCRIPT = (commonModulePath: string) => `
$ErrorActionPreference = 'Stop'
Stop-ScheduledTask -TaskName 'OpenPath-Watchdog' -ErrorAction SilentlyContinue
Import-Module '${commonModulePath}' -Force
if (-not (Save-OpenPathIntegrityBackup)) {
  throw 'Save-OpenPathIntegrityBackup failed after direct diagnostic overlay'
}
if (-not (New-OpenPathIntegrityBaseline)) {
  throw 'New-OpenPathIntegrityBaseline failed after direct diagnostic overlay'
}
Start-ScheduledTask -TaskName 'OpenPath-Watchdog'
`;

type Scenario = {
  holdMilliseconds: number;
  buildScript: (commonModulePath: string) => string;
};

/**
 * A second process holds the agent update lock, as an update cycle's native-host stage
 * does, while the refresh script runs. Both sides use the real EndpointLocks.ps1, so the
 * test does not depend on what backs the lock. The stand-in agent module's integrity
 * writers take the lock with a zero timeout and report false when it is busy, like the
 * agent's Common.Integrity.ps1.
 */
async function runWithBusyLock({ holdMilliseconds, buildScript }: Scenario) {
  const dir = mkdtempSync(join(tmpdir(), 'cp-integrity-refresh-'));
  const lockName = `Global\\OpenPathTest.Agent.${process.pid}.${Date.now()}`;
  const eventsPath = join(dir, 'events.txt');
  const heldPath = join(dir, 'held.txt');
  const modulePath = join(dir, 'Common.psm1');
  // A lock of its own, in the test's folder instead of the machine-wide one.
  const lockSetup = `
. '${endpointLocksPath}'
$script:OpenPathAgentUpdateLockName = '${lockName}'
$script:OpenPathEndpointLockDirectory = '${join(dir, 'locks')}'
`;
  writeFileSync(
    modulePath,
    `${lockSetup}
function Enter-OpenPathAgentUpdateLock {
  param([int]$TimeoutMilliseconds = 0, [int]$RetryDelayMilliseconds = 250)
  Enter-OpenPathEndpointLock -Lock AgentUpdate -TimeoutMilliseconds $TimeoutMilliseconds -RetryDelayMilliseconds $RetryDelayMilliseconds
}
function Exit-OpenPathAgentUpdateLock { param($Lock) Exit-OpenPathEndpointLock -Handle $Lock }
function Write-OpenPathTestIntegrityEvent {
  param([string]$Name)
  $lock = Enter-OpenPathEndpointLock -Lock AgentUpdate -TimeoutMilliseconds 0
  if (-not $lock.Acquired) { return $false }
  try { Add-Content -Path '${eventsPath}' -Value $Name; return $true }
  finally { Exit-OpenPathEndpointLock -Handle $lock }
}
function Save-OpenPathIntegrityBackup { Write-OpenPathTestIntegrityEvent -Name 'backup' }
function New-OpenPathIntegrityBaseline { Write-OpenPathTestIntegrityEvent -Name 'baseline' }
Export-ModuleMember -Function Enter-OpenPathAgentUpdateLock, Exit-OpenPathAgentUpdateLock, Save-OpenPathIntegrityBackup, New-OpenPathIntegrityBaseline
`
  );
  const holder = spawn('pwsh', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `${lockSetup}
$lock = Enter-OpenPathEndpointLock -Lock AgentUpdate
if (-not $lock.Acquired) { throw "The lock holder could not take the lock: $($lock.BusyReason) $($lock.Error)" }
Set-Content -Path '${heldPath}' -Value 'held'
Start-Sleep -Milliseconds ${holdMilliseconds}
Add-Content -Path '${eventsPath}' -Value 'update-cycle-released'
Exit-OpenPathEndpointLock -Handle $lock
`,
  ]);
  const holderExited = new Promise((resolveExit) => holder.on('exit', resolveExit));
  try {
    for (let waited = 0; !existsSync(heldPath); waited += 50) {
      assert.ok(waited < 15_000, 'the lock holder never took the lock');
      await sleep(50);
    }
    const prelude = `
function Stop-ScheduledTask { param([string]$TaskName) Add-Content -Path '${eventsPath}' -Value "stop $TaskName" }
function Start-ScheduledTask { param([string]$TaskName) Add-Content -Path '${eventsPath}' -Value "start $TaskName" }
`;
    const result = spawnSync(
      'pwsh',
      ['-NoProfile', '-NonInteractive', '-Command', prelude + buildScript(modulePath)],
      { encoding: 'utf8' }
    );
    await holderExited;
    const events = readFileSync(eventsPath, 'utf8').trim().split(/\r?\n/);
    return { result, events };
  } finally {
    holder.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

test(
  'control: the single-attempt refresh fails while an update cycle holds the lock',
  { skip },
  async () => {
    const { result, events } = await runWithBusyLock({
      holdMilliseconds: 2000,
      buildScript: LEGACY_REFRESH_SCRIPT,
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /Save-OpenPathIntegrityBackup failed/);
    assert.ok(!events.includes('baseline'));
  }
);

test(
  'waits for the update cycle to release the lock, then writes backup and baseline under it',
  { skip },
  async () => {
    const { result, events } = await runWithBusyLock({
      holdMilliseconds: 2000,
      buildScript: (commonModulePath) => buildRefreshOpenPathIntegrityScript({ commonModulePath }),
    });

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(events, [
      'stop OpenPath-Watchdog',
      'update-cycle-released',
      'backup',
      'baseline',
      'start OpenPath-Watchdog',
    ]);
  }
);

test(
  'gives up without writing anything when the lock stays busy past the wait',
  { skip },
  async () => {
    const { result, events } = await runWithBusyLock({
      holdMilliseconds: 4000,
      buildScript: (commonModulePath) =>
        buildRefreshOpenPathIntegrityScript({ commonModulePath, lockWaitSeconds: 1 }),
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /Agent update lock still busy after 1 s/);
    assert.deepEqual(events, ['stop OpenPath-Watchdog', 'update-cycle-released']);
  }
);

test('the direct Windows diagnostic uses the lock-holding integrity refresh', () => {
  const script = readFileSync(join(projectRoot, 'scripts/run-windows-ajax-direct.mjs'), 'utf8');

  assert.match(script, /buildRefreshOpenPathIntegrityScript\(/);
  assert.doesNotMatch(script, /if \(-not \(New-OpenPathIntegrityBaseline\)\)/);
});
