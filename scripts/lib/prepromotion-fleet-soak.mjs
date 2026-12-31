// @ts-check
/**
 * Library: pre-promotion gate on the fleet canary soak of the staged OpenPath SHA.
 *
 * Invoked by: Imported by `scripts/prepromotion-fleet-soak.mjs`; tested by `prepromotion-fleet-soak.test.ts`.
 * Usage: (library module, not invoked directly)
 * Env: GH_TOKEN or GITHUB_TOKEN, CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON.
 *
 * The fleet canary evaluator posts the commit status `fleet-canary/soak` on the exact
 * OpenPath SHA it soaked, and re-posts it as a heartbeat every 6 h. A Windows-relevant
 * OpenPath change is promotion-eligible only when the latest such status is `success`
 * and at most 24 h old; an older (or future) one means the evaluator stopped.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseRuntimeEnvironmentText } from './deployed-release-state.mjs';
import { buildGitHubApiHeaders } from './github-actions.mjs';

export const FLEET_SOAK_CONTEXT = 'fleet-canary/soak';
export const FLEET_SOAK_MAX_AGE_MS = 24 * 3600 * 1000;
export const FLEET_SOAK_BLOCKED_EXIT_CODE = 10;
export const FLEET_SOAK_RESULT_VALUES = Object.freeze([
  'not-required',
  'passed',
  'blocked',
  'overridden',
]);
const OPENPATH_REPO = 'balejosg/openpath';
const FLEET_SOAK_RISK_PATTERNS = [
  /^windows\//,
  /^rust\//,
  /^firefox-extension\//,
  /^scripts\/build-windows-agent-release\.mjs$/,
];

/**
 * @typedef {{ context?: unknown; state?: unknown; updated_at?: unknown }} CommitStatus
 * @typedef {{ result: 'not-required' | 'passed' | 'blocked' | 'overridden'; reason: string }} FleetSoakEvaluation
 */

/**
 * @param {{ changedFiles: string[]; statuses: CommitStatus[]; now: Date; override?: string }} input
 * @returns {FleetSoakEvaluation}
 */
export function evaluateFleetSoak({ changedFiles, statuses, now, override = '' }) {
  const relevant = changedFiles.filter((file) =>
    FLEET_SOAK_RISK_PATTERNS.some((pattern) => pattern.test(file))
  );
  if (relevant.length === 0) {
    return { result: 'not-required', reason: 'no Windows-relevant OpenPath changes' };
  }

  const overrideReason = String(override ?? '').trim();
  if (overrideReason) {
    return { result: 'overridden', reason: `fleet canary soak overridden: ${overrideReason}` };
  }

  let latest = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const status of statuses) {
    if (status?.context !== FLEET_SOAK_CONTEXT) continue;
    const time = Date.parse(String(status.updated_at ?? ''));
    const sortable = Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
    if (latest === null || sortable > latestTime) {
      latest = status;
      latestTime = sortable;
    }
  }
  if (latest === null) {
    return { result: 'blocked', reason: `no ${FLEET_SOAK_CONTEXT} status for this SHA yet` };
  }

  const age = now.getTime() - latestTime;
  if (!Number.isFinite(latestTime) || age < 0 || age > FLEET_SOAK_MAX_AGE_MS) {
    return {
      result: 'blocked',
      reason: `evaluador parado: latest ${FLEET_SOAK_CONTEXT} status is not from the last 24 h (${String(latest.updated_at)})`,
    };
  }
  if (latest.state !== 'success') {
    return {
      result: 'blocked',
      reason: `latest ${FLEET_SOAK_CONTEXT} status is ${String(latest.state)}`,
    };
  }
  return {
    result: 'passed',
    reason: `${FLEET_SOAK_CONTEXT} success at ${String(latest.updated_at)}`,
  };
}

function sanitizeLogText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function writeFleetSoakResultFile(env, openpathSha, result) {
  const resultFile = String(env?.FLEET_SOAK_RESULT_FILE ?? '').trim();
  if (!resultFile) return;
  if (!FLEET_SOAK_RESULT_VALUES.includes(result)) {
    throw new Error('unsupported fleet soak result');
  }
  writeFileSync(resultFile, `${JSON.stringify({ openpathSha, result })}\n`, 'utf8');
}

/**
 * @param {string[]} argv
 * @returns {{ openpathSha: string; changedFilesPath: string }}
 */
function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== 'verify') {
    throw new Error(
      'usage: prepromotion-fleet-soak.mjs verify --openpath-sha <sha> --changed-files <path>'
    );
  }
  let openpathSha = '';
  let changedFilesPath = '';
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (value === undefined) throw new Error(`${flag} requires a value`);
    if (flag === '--openpath-sha') openpathSha = value;
    else if (flag === '--changed-files') changedFilesPath = value;
    else throw new Error(`unknown option ${flag}`);
    index += 1;
  }
  if (!/^[0-9a-f]{40}$/.test(openpathSha)) throw new Error('--openpath-sha must be a 40-hex SHA');
  if (!changedFilesPath) throw new Error('--changed-files is required');
  return { openpathSha, changedFilesPath };
}

/**
 * @param {{
 *   argv: string[];
 *   env: Record<string, string | undefined>;
 *   fetchImpl: (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
 *   now: Date;
 *   log: (line: string) => void;
 * }} options
 * @returns {Promise<number>} 0 eligible, 10 blocked, 1 the gate could not evaluate
 */
export async function runFleetSoakVerify({ argv, env, fetchImpl, now, log }) {
  let args;
  let changedFiles;
  try {
    args = parseArgs(argv);
    changedFiles = readFileSync(args.changedFilesPath, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } catch (error) {
    log(`fleet canary soak gate error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const override = env.CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON ?? '';
  let statuses = [];
  const required = evaluateFleetSoak({ changedFiles, statuses: [], now }).result !== 'not-required';
  if (required && !String(override).trim()) {
    const token = env.GH_TOKEN || env.GITHUB_TOKEN || '';
    if (!token) {
      log('fleet canary soak gate error: GH_TOKEN or GITHUB_TOKEN is required');
      return 1;
    }
    const url = `https://api.github.com/repos/${OPENPATH_REPO}/commits/${args.openpathSha}/statuses?per_page=100`;
    try {
      const response = await fetchImpl(url, {
        headers: buildGitHubApiHeaders({ token, userAgent: 'classroompath-fleet-canary-soak' }),
      });
      if (!response.ok) {
        log(
          `fleet canary soak gate error: GitHub statuses request failed (HTTP ${response.status})`
        );
        return 1;
      }
      const body = await response.json();
      if (!Array.isArray(body)) {
        log('fleet canary soak gate error: unexpected GitHub statuses response');
        return 1;
      }
      statuses = body;
    } catch (error) {
      log(
        `fleet canary soak gate error: ${error instanceof Error ? error.name : 'request failed'}`
      );
      return 1;
    }
  }

  const evaluation = evaluateFleetSoak({ changedFiles, statuses, now, override });
  try {
    writeFleetSoakResultFile(env, args.openpathSha, evaluation.result);
  } catch (error) {
    log(`fleet canary soak gate error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  log(
    `fleet canary soak for OpenPath ${args.openpathSha}: ${evaluation.result} (${sanitizeLogText(evaluation.reason)})`
  );
  return evaluation.result === 'blocked' ? FLEET_SOAK_BLOCKED_EXIT_CODE : 0;
}

/**
 * The soak gate of `release:promote`: compare the candidate's OpenPath with the one
 * production is running right now, then require the soak of the candidate.
 *
 * The baseline is the live host state, not the last tag: a tagged release may have been
 * rolled back. Anything that cannot be read or compared fails the gate.
 *
 * @param {{
 *   openpathSha: string;
 *   deployRoot: string;
 *   readRemoteFile: (path: string) => Promise<string>;
 *   listChangedFiles: (fromSha: string, toSha: string) => Promise<string>;
 *   env: NodeJS.ProcessEnv;
 *   fetchImpl: (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
 *   now: Date;
 *   log: (line: string) => void;
 * }} options
 * @returns {Promise<number>} 0 eligible, 10 blocked, 1 the gate could not evaluate
 */
export async function runPromotionFleetSoak({
  openpathSha,
  deployRoot,
  readRemoteFile,
  listChangedFiles,
  env,
  fetchImpl,
  now,
  log,
}) {
  const workDir = mkdtempSync(join(tmpdir(), 'promotion-fleet-soak-'));
  try {
    if (!/^[0-9a-f]{40}$/.test(openpathSha)) throw new Error('--openpath-sha is not a full SHA');
    if (!deployRoot) throw new Error('CLASSROOMPATH_DEPLOY_ROOT is required');
    const state = parseRuntimeEnvironmentText(
      await readRemoteFile(`${deployRoot.replace(/\/+$/, '')}/release-state/current-images.env`)
    );
    const productionSha = String(state.OPENPATH_SHA ?? '');
    if (!/^[0-9a-f]{40}$/.test(productionSha)) {
      throw new Error('production release state has no OPENPATH_SHA');
    }
    const changedFilesPath = join(workDir, 'changed-files');
    writeFileSync(changedFilesPath, await listChangedFiles(productionSha, openpathSha));
    log(`comparing with the OpenPath running in production: ${productionSha}`);
    return await runFleetSoakVerify({
      argv: ['verify', '--openpath-sha', openpathSha, '--changed-files', changedFilesPath],
      env,
      fetchImpl,
      now,
      log,
    });
  } catch (error) {
    log(`fleet canary soak gate error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
