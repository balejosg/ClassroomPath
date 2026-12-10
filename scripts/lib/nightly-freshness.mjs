#!/usr/bin/env node
// @ts-check

/**
 * Pure helpers for the nightly staging watchdog: decide whether the last green
 * `Nightly Staging Candidate` run on `main` is still fresh and render the alert text.
 *
 * Invoked by: `scripts/nightly-watchdog.mjs`; tested by `tests/nightly-watchdog.test.ts`.
 * Usage: (library module, not invoked directly)
 */

const MAIN_BRANCH = 'main';
const HOUR_MS = 3_600_000;

/**
 * @typedef {object} NightlyRun
 * @property {string} [conclusion]
 * @property {string} [head_branch]
 * @property {string} [created_at]
 * @property {string} [html_url]
 */

/**
 * @param {string | Date} value
 * @returns {string}
 */
export function formatUtcTimestamp(value) {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  const iso = date.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/**
 * Finds the newest successful run on `main` and decides whether it is older
 * than the freshness threshold. Other branches and non-success conclusions
 * never count as evidence.
 *
 * @param {{ runs?: NightlyRun[]; now?: Date; maxAgeHours?: number }} [input]
 * @returns {{ stale: boolean; lastSuccessAt: string | null; lastSuccessUrl: string | null }}
 */
export function evaluateNightlyFreshness({ runs = [], now = new Date(), maxAgeHours = 26 } = {}) {
  const maxAgeMs = Number(maxAgeHours) * HOUR_MS;
  let lastSuccessMs = null;
  let lastSuccessUrl = null;

  for (const run of runs) {
    if (String(run?.conclusion ?? '') !== 'success') continue;
    if (String(run?.head_branch ?? '') !== MAIN_BRANCH) continue;

    const createdAtMs = Date.parse(String(run?.created_at ?? ''));
    if (!Number.isFinite(createdAtMs)) continue;

    if (lastSuccessMs === null || createdAtMs > lastSuccessMs) {
      lastSuccessMs = createdAtMs;
      lastSuccessUrl = String(run?.html_url ?? '');
    }
  }

  return {
    stale: lastSuccessMs === null || now.getTime() - lastSuccessMs > maxAgeMs,
    lastSuccessAt: lastSuccessMs === null ? null : new Date(lastSuccessMs).toISOString(),
    lastSuccessUrl,
  };
}

/**
 * Spanish alert text for the Telegram message. The no-green variant ends with
 * the exact phrase operators use to tell "no runs at all" from "old runs".
 *
 * @param {{
 *   lastSuccessAt?: string | null;
 *   lastSuccessUrl?: string | null;
 *   maxAgeHours?: number;
 *   now?: Date;
 * }} [input]
 * @returns {string}
 */
export function buildWatchdogMessage({
  lastSuccessAt = null,
  lastSuccessUrl = null,
  maxAgeHours = 26,
} = {}) {
  const prefix = `ClassroomPath: no hay ningún nightly verde de staging en las últimas ${maxAgeHours} h.`;

  if (!lastSuccessAt) {
    return `${prefix} Último verde: ninguno en los runs consultados.`;
  }

  const when = formatUtcTimestamp(lastSuccessAt);
  const url = String(lastSuccessUrl ?? '').trim();
  return url ? `${prefix} Último verde: ${when} (${url}).` : `${prefix} Último verde: ${when}.`;
}
