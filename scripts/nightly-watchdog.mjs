#!/usr/bin/env node
// @ts-check

/**
 * Alerts over Telegram when the last green `Nightly Staging Candidate` run on
 * `main` is older than the freshness threshold. Runs on a GitHub-hosted runner
 * so the alert still arrives when the home Proxmox host is down.
 *
 * Invoked by: `.github/workflows/nightly-watchdog.yml`.
 * Usage: node scripts/nightly-watchdog.mjs [--force-alert]
 * Env: GH_TOKEN, GITHUB_STEP_SUMMARY, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
 *      optional TELEGRAM_API_BASE (same credential names and API shape as the
 *      operator fleet alerter).
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

import { isDirectExecution } from './lib/github-actions.mjs';
import {
  buildWatchdogMessage,
  evaluateNightlyFreshness,
  formatUtcTimestamp,
} from './lib/nightly-freshness.mjs';

const WORKFLOW_FILE = 'nightly-staging-candidate.yml';
const DEFAULT_MAX_AGE_HOURS = 26;
const DEFAULT_RUN_LIMIT = 30;
const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';
const TOKEN_ENV = 'TELEGRAM_BOT_TOKEN';
const CHAT_ID_ENV = 'TELEGRAM_CHAT_ID';
const API_BASE_ENV = 'TELEGRAM_API_BASE';

/**
 * Mirrors the operator fleet alerter's `clean_secret()`: trim the value and
 * refuse control characters before they reach a URL or header. The error names
 * the variable but never echoes its value.
 *
 * @param {string} name
 * @param {string | undefined} value
 * @returns {string}
 */
export function cleanTelegramSecret(name, value) {
  const cleaned = String(value ?? '').trim();

  for (const char of cleaned) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) {
      throw new Error(`${name} contains control characters (CR/LF); fix the secret`);
    }
  }

  return cleaned;
}

/**
 * @typedef {object} NightlyRun
 * @property {string} [conclusion]
 * @property {string} [head_branch]
 * @property {string} [created_at]
 * @property {string} [html_url]
 */

/**
 * Lists the latest runs of the nightly workflow without a `branch=` filter:
 * the API filter is unreliable, so branch selection happens in the pure helper.
 *
 * @param {{ limit?: number }} [options]
 * @returns {NightlyRun[]}
 */
export function listNightlyRunsWithGh({ limit = DEFAULT_RUN_LIMIT } = {}) {
  const stdout = execFileSync(
    'gh',
    ['api', `repos/{owner}/{repo}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=${limit}`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const payload = JSON.parse(String(stdout));
  return Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
}

/**
 * @param {string} summaryPath
 * @param {string[]} lines
 */
function writeSummary(summaryPath, lines) {
  if (!summaryPath) return;
  appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8');
}

/**
 * @param {{ lastSuccessAt: string | null; lastSuccessUrl: string | null }} freshness
 * @returns {string}
 */
function describeLastSuccess(freshness) {
  if (!freshness.lastSuccessAt) {
    return 'ninguno en los runs consultados';
  }

  const when = formatUtcTimestamp(freshness.lastSuccessAt);
  return freshness.lastSuccessUrl ? `${when} (${freshness.lastSuccessUrl})` : when;
}

/**
 * @param {{ lastSuccessAt: string | null; lastSuccessUrl: string | null }} freshness
 * @returns {string}
 */
function buildForcedMessage(freshness) {
  return `ClassroomPath: aviso de prueba del watchdog de nightly (force_alert). Último verde: ${describeLastSuccess(freshness)}.`;
}

/**
 * Runs the watchdog end to end. `listRuns` and `fetchImpl` are injectable so
 * tests can assert the missing-secret path never reaches the network.
 *
 * @param {{
 *   env?: Record<string, string | undefined>;
 *   now?: Date;
 *   maxAgeHours?: number;
 *   forceAlert?: boolean;
 *   listRuns?: (options?: { limit?: number }) => Promise<NightlyRun[]> | NightlyRun[];
 *   fetchImpl?: typeof fetch;
 *   summaryPath?: string;
 *   log?: (message: string) => void;
 * }} [input]
 * @returns {Promise<{
 *   exitCode: number;
 *   stale: boolean | null;
 *   sent: boolean;
 *   message: string | null;
 *   error?: string;
 *   lastSuccessAt?: string | null;
 *   lastSuccessUrl?: string | null;
 * }>}
 */
export async function runNightlyWatchdog({
  env = process.env,
  now = new Date(),
  maxAgeHours = DEFAULT_MAX_AGE_HOURS,
  forceAlert = false,
  listRuns = listNightlyRunsWithGh,
  fetchImpl = fetch,
  summaryPath = env.GITHUB_STEP_SUMMARY ?? '',
  log = console.log,
} = {}) {
  let token = '';
  let chatId = '';
  let apiBase = DEFAULT_TELEGRAM_API_BASE;

  try {
    token = cleanTelegramSecret(TOKEN_ENV, env[TOKEN_ENV]);
    chatId = cleanTelegramSecret(CHAT_ID_ENV, env[CHAT_ID_ENV]);
    apiBase = cleanTelegramSecret(API_BASE_ENV, env[API_BASE_ENV]) || DEFAULT_TELEGRAM_API_BASE;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`Nightly watchdog failed: ${message}`);
    writeSummary(summaryPath, [
      '### Nightly staging watchdog',
      '',
      '- Resultado: configuración de Telegram inválida',
      `- ${message}`,
    ]);
    return { exitCode: 1, stale: null, sent: false, message: null, error: message };
  }

  const missing = [];

  if (!token) missing.push(TOKEN_ENV);
  if (!chatId) missing.push(CHAT_ID_ENV);

  if (missing.length > 0) {
    const error = `Telegram credentials are not configured: missing ${missing.join(', ')}`;
    log(`Nightly watchdog failed: ${error}`);
    writeSummary(summaryPath, [
      '### Nightly staging watchdog',
      '',
      '- Resultado: configuración incompleta',
      `- ${error}`,
    ]);
    return { exitCode: 1, stale: null, sent: false, message: null, error };
  }

  let runs;
  try {
    runs = await listRuns({ limit: DEFAULT_RUN_LIMIT });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`Nightly watchdog failed to list workflow runs: ${message}`);
    writeSummary(summaryPath, [
      '### Nightly staging watchdog',
      '',
      '- Resultado: error al consultar los runs',
      `- ${message}`,
    ]);
    return { exitCode: 1, stale: null, sent: false, message: null, error: message };
  }

  const freshness = evaluateNightlyFreshness({ runs, now, maxAgeHours });
  const shouldAlert = freshness.stale || forceAlert;
  let message = null;
  let sent = false;

  if (shouldAlert) {
    message =
      forceAlert && !freshness.stale
        ? buildForcedMessage(freshness)
        : buildWatchdogMessage({
            lastSuccessAt: freshness.lastSuccessAt,
            lastSuccessUrl: freshness.lastSuccessUrl,
            maxAgeHours,
            now,
          });

    try {
      const body = new URLSearchParams({ chat_id: chatId, text: message });
      const response = await fetchImpl(`${apiBase.replace(/\/+$/u, '')}/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });

      if (!response.ok) {
        throw new Error(`Telegram sendMessage failed (HTTP ${response.status})`);
      }

      sent = true;
      log('Nightly watchdog: Telegram alert sent');
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const isHttpFailure = /^Telegram sendMessage failed \(HTTP \d+\)$/u.test(raw);
      // Mirror the fleet alerter: transport errors print only a safe label,
      // because some transports echo the request URL (which carries the token).
      const safeMessage = isHttpFailure ? raw : 'Telegram sendMessage failed (network error)';
      log(`Nightly watchdog failed to send the Telegram alert: ${safeMessage}`);
      writeSummary(summaryPath, [
        '### Nightly staging watchdog',
        '',
        '- Resultado: fallo al enviar el aviso de Telegram',
        `- ${safeMessage}`,
        `- Último verde: ${describeLastSuccess(freshness)}`,
      ]);
      return {
        exitCode: 1,
        stale: freshness.stale,
        sent: false,
        message,
        error: safeMessage,
        lastSuccessAt: freshness.lastSuccessAt,
        lastSuccessUrl: freshness.lastSuccessUrl,
      };
    }
  }

  writeSummary(summaryPath, [
    '### Nightly staging watchdog',
    '',
    `- Resultado: ${freshness.stale ? `caducado (más de ${maxAgeHours} h sin verde)` : `fresco (verde en las últimas ${maxAgeHours} h)`}`,
    `- Último verde: ${describeLastSuccess(freshness)}`,
    `- Aviso Telegram: ${sent ? 'enviado' : 'no enviado'}`,
  ]);

  log(
    sent
      ? `Nightly watchdog: stale=${String(freshness.stale)}, alert sent`
      : `Nightly watchdog: stale=${String(freshness.stale)}, no alert needed`
  );

  return {
    exitCode: 0,
    stale: freshness.stale,
    sent,
    message,
    lastSuccessAt: freshness.lastSuccessAt,
    lastSuccessUrl: freshness.lastSuccessUrl,
  };
}

/**
 * @param {string[]} argv
 * @returns {{ forceAlert: boolean }}
 */
export function parseWatchdogArgs(argv) {
  const options = { forceAlert: false };

  for (const arg of argv) {
    if (arg === '--force-alert') {
      options.forceAlert = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return options;
}

async function main() {
  const options = parseWatchdogArgs(process.argv.slice(2));
  const result = await runNightlyWatchdog({ forceAlert: options.forceAlert });
  process.exitCode = result.exitCode;
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
