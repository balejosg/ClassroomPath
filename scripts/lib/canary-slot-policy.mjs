// @ts-check
/**
 * Library: canary ring slot-latch policy for nightly staging and canary publication.
 *
 * Ensures that an active Windows canary candidate is never overwritten while it is
 * still soaking or ready for promotion, retires failed canaries back to stable and
 * pauses automatic canary publication until a human dispatches the next one, and
 * keeps staging aligned with the active canary OpenPath SHA.
 */
import { FLEET_SOAK_CONTEXT, FLEET_SOAK_MAX_AGE_MS } from './prepromotion-fleet-soak.mjs';

export const CANARY_STALE_SOAK_MS = 72 * 3600 * 1000;

const WINDOWS_CANARY_RISK_PATTERNS = [
  /^windows\//,
  /^firefox-extension\//,
  /^scripts\/build-windows-agent-release\.mjs$/,
];

/**
 * @typedef {{ build: string; sourceSha: string; publishedAt?: string | null }} ActiveCanaryRelease
 * @typedef {{ context?: unknown; state?: unknown; updated_at?: unknown }} CommitStatus
 * @typedef {'noop-not-required'
 *   | 'publish-candidate'
 *   | 'hold-paused-by-failure'
 *   | 'hold-soaking'
 *   | 'hold-ready-to-promote'
 *   | 'retire-and-halt-failed'
 *   | 'retire-promoted-and-advance'} CanarySlotAction
 * @typedef {{
 *   action: CanarySlotAction;
 *   allowStagingAdvance: boolean;
 *   shouldRetireCanary: boolean;
 *   shouldPublishCanary: boolean;
 *   stale: boolean;
 *   reason: string;
 * }} CanarySlotDecision
 */

/**
 * @param {string[]} changedFiles
 * @returns {boolean}
 */
export function hasWindowsCanaryRisk(changedFiles) {
  return changedFiles.some((file) =>
    WINDOWS_CANARY_RISK_PATTERNS.some((pattern) => pattern.test(file))
  );
}

/**
 * @param {CommitStatus[]} statuses
 * @returns {{ state: string; updatedAt: string; timestampMs: number } | null}
 */
function findLatestFleetSoakStatus(statuses) {
  let latest = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const status of statuses) {
    if (status?.context !== FLEET_SOAK_CONTEXT) continue;
    const parsed = Date.parse(String(status.updated_at ?? ''));
    const sortable = Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
    if (latest === null || sortable > latestTime) {
      latest = status;
      latestTime = sortable;
    }
  }
  if (!latest) return null;
  return {
    state: String(latest.state ?? ''),
    updatedAt: String(latest.updated_at ?? ''),
    timestampMs: latestTime,
  };
}

/**
 * @param {{
 *   activeCanary: ActiveCanaryRelease | null;
 *   activeSoakStatuses: CommitStatus[];
 *   productionOpenPathSha: string;
 *   targetOpenPathSha: string;
 *   changedFiles: string[];
 *   now: Date;
 *   pausedByFailure?: boolean;
 *   forceAdvance?: boolean;
 * }} input
 * @returns {CanarySlotDecision}
 */
export function evaluateCanarySlotPolicy({
  activeCanary,
  activeSoakStatuses,
  productionOpenPathSha,
  targetOpenPathSha,
  changedFiles,
  now,
  pausedByFailure = false,
  forceAdvance = false,
}) {
  const windowsRelevant = hasWindowsCanaryRisk(changedFiles);

  // Case 1: Active canary already reached production -> retire it and treat slot as free.
  if (
    activeCanary &&
    productionOpenPathSha &&
    activeCanary.sourceSha.toLowerCase() === productionOpenPathSha.toLowerCase()
  ) {
    const canPublishNext = windowsRelevant && !pausedByFailure;
    return {
      action: 'retire-promoted-and-advance',
      allowStagingAdvance: true,
      shouldRetireCanary: true,
      shouldPublishCanary: canPublishNext,
      stale: false,
      reason: canPublishNext
        ? `active canary ${activeCanary.sourceSha} is already in production; retiring and advancing to ${targetOpenPathSha}`
        : `active canary ${activeCanary.sourceSha} is already in production; retiring`,
    };
  }

  // Case 2: No active canary in the ring.
  if (!activeCanary) {
    if (!windowsRelevant) {
      return {
        action: 'noop-not-required',
        allowStagingAdvance: true,
        shouldRetireCanary: false,
        shouldPublishCanary: false,
        stale: false,
        reason: 'no Windows-relevant OpenPath changes; canary ring stays on stable',
      };
    }
    if (pausedByFailure && !forceAdvance) {
      return {
        action: 'hold-paused-by-failure',
        allowStagingAdvance: true,
        shouldRetireCanary: false,
        shouldPublishCanary: false,
        stale: false,
        reason:
          'automatic canary publication is paused after a previous canary failure; dispatch publish-windows-canary manually to resume',
      };
    }
    return {
      action: 'publish-candidate',
      allowStagingAdvance: true,
      shouldRetireCanary: false,
      shouldPublishCanary: true,
      stale: false,
      reason: `canary slot is free and ${targetOpenPathSha} has Windows-relevant changes`,
    };
  }

  // Case 3: Active canary exists and is not yet in production.
  const latestStatus = findLatestFleetSoakStatus(activeSoakStatuses);
  const sameOpenPathSha = activeCanary.sourceSha.toLowerCase() === targetOpenPathSha.toLowerCase();
  const publishedMs = activeCanary.publishedAt ? Date.parse(activeCanary.publishedAt) : Number.NaN;
  const ageMs = Number.isFinite(publishedMs) ? now.getTime() - publishedMs : Number.NaN;
  const stale = Number.isFinite(ageMs) && ageMs > CANARY_STALE_SOAK_MS;

  if (latestStatus && (latestStatus.state === 'failure' || latestStatus.state === 'error')) {
    return {
      action: 'retire-and-halt-failed',
      allowStagingAdvance: forceAdvance,
      shouldRetireCanary: true,
      shouldPublishCanary: false,
      stale: false,
      reason: `active canary ${activeCanary.sourceSha} failed soak (${latestStatus.state}); retiring to stable and pausing automatic canary publication`,
    };
  }

  if (latestStatus && latestStatus.state === 'success') {
    const statusAgeMs = now.getTime() - latestStatus.timestampMs;
    const fresh =
      Number.isFinite(latestStatus.timestampMs) &&
      statusAgeMs >= 0 &&
      statusAgeMs <= FLEET_SOAK_MAX_AGE_MS;

    if (!fresh) {
      return {
        action: 'retire-and-halt-failed',
        allowStagingAdvance: forceAdvance,
        shouldRetireCanary: true,
        shouldPublishCanary: false,
        stale: true,
        reason: `fleet-canary/soak evaluator stopped for ${activeCanary.sourceSha} (last update ${latestStatus.updatedAt}); retiring to stable and pausing automatic canary publication`,
      };
    }

    return {
      action: 'hold-ready-to-promote',
      allowStagingAdvance: forceAdvance || sameOpenPathSha,
      shouldRetireCanary: false,
      shouldPublishCanary: false,
      stale: false,
      reason: `active canary ${activeCanary.sourceSha} passed soak and is ready to promote; holding canary slot`,
    };
  }

  // Pending or no status posted yet -> keep soaking without overwriting.
  return {
    action: 'hold-soaking',
    allowStagingAdvance: forceAdvance || sameOpenPathSha,
    shouldRetireCanary: false,
    shouldPublishCanary: false,
    stale,
    reason: stale
      ? `active canary ${activeCanary.sourceSha} has been soaking for >72 h without a verdict; holding canary slot (manual review recommended)`
      : `active canary ${activeCanary.sourceSha} is still soaking (${latestStatus ? latestStatus.state : 'no status yet'}); holding canary slot`,
  };
}
