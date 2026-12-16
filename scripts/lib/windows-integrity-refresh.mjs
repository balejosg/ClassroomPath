/**
 * Library: re-bless the OpenPath integrity baseline after the direct Windows diagnostic
 * overlays files onto an installed agent.
 *
 * The agent writes the integrity backup and baseline only while it holds the agent update
 * lock, and gives up at once when another process has it. Right after the runtime tasks
 * are registered an update cycle is usually running, and its native-host stage holds that
 * lock for a few seconds. So the guest script does what the agent's own self-update does:
 * it waits for the lock, writes the backup and the baseline while holding it (the lock is
 * re-entrant within one process), and then releases it. The update cycle is never
 * interrupted, and no other writer can run between the backup and the baseline.
 */

export const INTEGRITY_LOCK_WAIT_SECONDS = 180;

function psSingleQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * @param {{ commonModulePath: string; lockWaitSeconds?: number }} options
 */
export function buildRefreshOpenPathIntegrityScript({
  commonModulePath,
  lockWaitSeconds = INTEGRITY_LOCK_WAIT_SECONDS,
}) {
  const lockWaitMilliseconds = Math.round(Number(lockWaitSeconds) * 1000);
  return `
$ErrorActionPreference = 'Stop'
Stop-ScheduledTask -TaskName 'OpenPath-Watchdog' -ErrorAction SilentlyContinue
Import-Module ${psSingleQuote(commonModulePath)} -Force
$integrityLock = Enter-OpenPathAgentUpdateLock -TimeoutMilliseconds ${lockWaitMilliseconds}
if (-not $integrityLock -or -not $integrityLock.Acquired) {
  throw 'Agent update lock still busy after ${Number(lockWaitSeconds)} s; integrity was not refreshed after direct diagnostic overlay (see openpath.log)'
}
try {
  if (-not (Save-OpenPathIntegrityBackup)) {
    throw 'Save-OpenPathIntegrityBackup failed after direct diagnostic overlay'
  }
  if (-not (New-OpenPathIntegrityBaseline)) {
    throw 'New-OpenPathIntegrityBaseline failed after direct diagnostic overlay'
  }
}
finally {
  Exit-OpenPathAgentUpdateLock -Lock $integrityLock
}
Start-ScheduledTask -TaskName 'OpenPath-Watchdog'
`;
}
