#!/usr/bin/env node
// @ts-check

/**
 * Read-only classifier for `Nightly Staging Candidate` runs.
 *
 * The operator-host timer calls this against a failed run and retries only when
 * the classification is `failureClass=infra` with `retryable=true` (exit 0).
 * Deterministic and product failures exit 2 so the timer never loops on them.
 *
 * It also implements the workflow helper mode `deploy-failure`, which turns the
 * captured step outcomes/logs of `deploy-current-main-to-staging` into the
 * compact JSON artifact, step summary, and issue body.
 *
 * Invoked by: operator-host timer, `.github/workflows/nightly-staging-candidate.yml`.
 * Usage:
 *   node scripts/classify-nightly-run.mjs --run-id <id> [--repo <owner/repo>] [--json]
 *   node scripts/classify-nightly-run.mjs deploy-failure ...
 * Env: GH_TOKEN for the read-only GitHub API queries.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { isDirectExecution } from './lib/github-actions.mjs';
import {
  classifyNightlyDeployJobFailure,
  classifyNightlyRunFromJobs,
  NIGHTLY_FAILURE_ARTIFACT_FILE,
  NIGHTLY_FAILURE_ARTIFACT_NAME,
  renderNightlyFailureIssueBody,
  renderNightlyFailureSummaryMarkdown,
} from './lib/nightly-failure-classification.mjs';

const DEFAULT_REPO = 'balejosg/ClassroomPath';

/**
 * @typedef {import('./lib/nightly-failure-classification.mjs').NightlyFailureClassification} NightlyFailureClassification
 * @typedef {import('./lib/nightly-failure-classification.mjs').NightlyJob} NightlyJob
 * @typedef {{
 *   status?: string | null;
 *   conclusion?: string | null;
 *   html_url?: string | null;
 *   head_sha?: string | null;
 * }} NightlyRunInfo
 * @typedef {{
 *   repo: string;
 *   runId: string;
 *   artifactName?: string;
 *   artifact?: Record<string, unknown>;
 * }} DownloadArtifactInput
 * @typedef {(input: DownloadArtifactInput) => unknown} DownloadArtifactFn
 */

/**
 * @param {string[]} args
 * @param {string} repo
 * @returns {unknown}
 */
function runGhJson(args, repo) {
  const stdout = execFileSync('gh', ['api', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(String(stdout));
}

/**
 * @param {{ repo: string; runId: string }} input
 * @returns {NightlyRunInfo}
 */
function getRunWithGh({ repo, runId }) {
  const payload = runGhJson([`repos/${repo}/actions/runs/${runId}`], repo);
  return /** @type {NightlyRunInfo} */ (payload ?? {});
}

/**
 * @param {{ repo: string; runId: string }} input
 * @returns {NightlyJob[]}
 */
function listJobsWithGh({ repo, runId }) {
  const payload = runGhJson([`repos/${repo}/actions/runs/${runId}/jobs?per_page=100`], repo);
  const jobs = /** @type {{ jobs?: NightlyJob[] }} */ (payload ?? {}).jobs;
  return Array.isArray(jobs) ? jobs : [];
}

/**
 * @param {{ repo: string; runId: string }} input
 * @returns {Array<Record<string, unknown>>}
 */
function listArtifactsWithGh({ repo, runId }) {
  const payload = runGhJson([`repos/${repo}/actions/runs/${runId}/artifacts`], repo);
  const artifacts = /** @type {{ artifacts?: Array<Record<string, unknown>> }} */ (payload ?? {})
    .artifacts;
  return Array.isArray(artifacts) ? artifacts : [];
}

/**
 * @param {DownloadArtifactInput} input
 * @returns {unknown}
 */
function downloadArtifactWithGh({ repo, runId, artifactName = NIGHTLY_FAILURE_ARTIFACT_NAME }) {
  const directory = mkdtempSync(join(tmpdir(), 'classify-nightly-run-'));
  try {
    execFileSync(
      'gh',
      [
        'run',
        'download',
        String(runId),
        '--repo',
        repo,
        '--name',
        artifactName,
        '--dir',
        directory,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const artifactFile = join(directory, NIGHTLY_FAILURE_ARTIFACT_FILE);
    if (!existsSync(artifactFile)) return null;
    return JSON.parse(readFileSync(artifactFile, 'utf8'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Classifies a failed nightly run from GitHub Actions metadata.
 *
 * Injectable functions keep tests deterministic and offline.
 *
 * @param {{
 *   runId: string;
 *   repo?: string;
 *   getRun?: (input: { repo: string; runId: string }) => Promise<NightlyRunInfo> | NightlyRunInfo;
 *   listJobs?: (input: { repo: string; runId: string }) => Promise<NightlyJob[]> | NightlyJob[];
 *   listArtifacts?: (input: {
 *     repo: string;
 *     runId: string;
 *   }) => Promise<Array<Record<string, unknown>>> | Array<Record<string, unknown>>;
 *   downloadArtifact?: DownloadArtifactFn | ((input: DownloadArtifactInput) => Promise<unknown>);
 * }} input
 * @returns {Promise<{
 *   exitCode: number;
 *   classification?: NightlyFailureClassification;
 *   run?: NightlyRunInfo;
 *   error?: string;
 * }>}
 */
export async function classifyNightlyRun({
  runId,
  repo = DEFAULT_REPO,
  getRun = getRunWithGh,
  listJobs = listJobsWithGh,
  listArtifacts = listArtifactsWithGh,
  downloadArtifact = downloadArtifactWithGh,
}) {
  const normalizedRunId = String(runId ?? '').trim();
  if (!normalizedRunId) {
    return { exitCode: 1, error: '--run-id is required' };
  }

  let run;
  let jobs;
  try {
    run = await getRun({ repo, runId: normalizedRunId });
    if (String(run?.status ?? '') !== 'completed' || String(run?.conclusion ?? '') !== 'failure') {
      return {
        exitCode: 1,
        run,
        error: `Run ${normalizedRunId} is not a completed failed run (status=${String(run?.status ?? 'unknown')}, conclusion=${String(run?.conclusion ?? 'unknown')})`,
      };
    }
    jobs = await listJobs({ repo, runId: normalizedRunId });
  } catch (error) {
    return {
      exitCode: 1,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  let artifactPayload = null;
  try {
    const artifacts = await listArtifacts({ repo, runId: normalizedRunId });
    const artifact = artifacts.find(
      (candidate) =>
        String(candidate?.name ?? '') === NIGHTLY_FAILURE_ARTIFACT_NAME &&
        candidate?.expired !== true
    );
    if (artifact) {
      artifactPayload = await downloadArtifact({
        repo,
        runId: normalizedRunId,
        artifactName: NIGHTLY_FAILURE_ARTIFACT_NAME,
        artifact: /** @type {Record<string, unknown>} */ (artifact),
      });
    }
  } catch {
    // Artifact lookup is best-effort; the deterministic jobs fallback still works.
    artifactPayload = null;
  }

  const classification = classifyNightlyRunFromJobs(jobs, artifactPayload);
  if (!classification) {
    return {
      exitCode: 1,
      run,
      error: `Could not classify failed nightly run ${normalizedRunId}`,
    };
  }

  const withRunContext = {
    ...classification,
    ...(classification.sha || !run?.head_sha ? {} : { sha: String(run.head_sha) }),
    ...(classification.runUrl || !run?.html_url ? {} : { runUrl: String(run.html_url) }),
    ...(classification.runId ? {} : { runId: normalizedRunId }),
  };

  return {
    exitCode: withRunContext.failureClass === 'infra' && withRunContext.retryable ? 0 : 2,
    classification: withRunContext,
    run,
  };
}

/**
 * @param {string[]} argv
 * @returns {{ runId: string; repo: string; json: boolean }}
 */
export function parseClassifyArgs(argv) {
  const options = { runId: '', repo: process.env.GITHUB_REPOSITORY || DEFAULT_REPO, json: false };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${arg} requires a value`);
      }
      index += 1;
      return value;
    };

    if (arg === '--run-id') {
      options.runId = next();
    } else if (arg === '--repo') {
      options.repo = next();
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--help' || arg === '-h') {
      throw new Error(
        'Usage: node scripts/classify-nightly-run.mjs --run-id <id> [--repo <owner/repo>] [--json]'
      );
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!options.runId) {
    throw new Error('--run-id is required');
  }
  return options;
}

/**
 * @param {string[]} argv
 * @returns {Record<string, string>}
 */
function parseDeployFailureArgs(argv) {
  const options = {
    installOutcome: '',
    resolveBundleOutcome: '',
    deployStagingOutcome: '',
    resolveErrorFile: '',
    deployLogFile: '',
    sha: '',
    runId: '',
    runUrl: '',
    stagingUrl: '',
    releaseCandidateRunId: '',
    outputJson: '',
    outputSummary: '',
    outputIssue: '',
    outputEnv: '',
  };
  const mapping = {
    '--install-outcome': 'installOutcome',
    '--resolve-outcome': 'resolveBundleOutcome',
    '--deploy-outcome': 'deployStagingOutcome',
    '--resolve-error-file': 'resolveErrorFile',
    '--deploy-log-file': 'deployLogFile',
    '--sha': 'sha',
    '--run-id': 'runId',
    '--run-url': 'runUrl',
    '--staging-url': 'stagingUrl',
    '--release-candidate-run-id': 'releaseCandidateRunId',
    '--output-json': 'outputJson',
    '--output-summary': 'outputSummary',
    '--output-issue': 'outputIssue',
    '--output-env': 'outputEnv',
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const key = mapping[arg];
    if (!key) {
      throw new Error(`Unknown deploy-failure argument: ${arg}`);
    }
    const value = argv[index + 1];
    if (value === undefined) {
      throw new Error(`${arg} requires a value`);
    }
    options[key] = value;
    index += 1;
  }
  return options;
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function readOptionalFile(filePath) {
  if (!filePath || !existsSync(filePath)) return '';
  return readFileSync(filePath, 'utf8');
}

/**
 * @param {string} filePath
 * @param {string} content
 */
function writeOutputFile(filePath, content) {
  if (!filePath) return;
  const absolute = resolve(filePath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content, 'utf8');
}

/**
 * Workflow helper mode: classify and render the failed deploy job report.
 *
 * @param {string[]} argv
 * @returns {NightlyFailureClassification}
 */
export function runDeployFailureReport(argv) {
  const options = parseDeployFailureArgs(argv);
  const classification = classifyNightlyDeployJobFailure({
    installOutcome: options.installOutcome,
    resolveBundleOutcome: options.resolveBundleOutcome,
    deployStagingOutcome: options.deployStagingOutcome,
    resolveBundleError: readOptionalFile(options.resolveErrorFile),
    deployLogExcerpt: readOptionalFile(options.deployLogFile),
    sha: options.sha,
    runId: options.runId,
    runUrl: options.runUrl,
    stagingUrl: options.stagingUrl,
    releaseCandidateRunId: options.releaseCandidateRunId,
  });

  writeOutputFile(options.outputJson, `${JSON.stringify(classification, null, 2)}\n`);
  writeOutputFile(options.outputSummary, renderNightlyFailureSummaryMarkdown(classification));
  writeOutputFile(options.outputIssue, renderNightlyFailureIssueBody(classification));

  if (options.outputEnv) {
    const outputs = [
      `failure_origin=${classification.origin}`,
      `failure_class=${classification.failureClass}`,
      `retryable=${classification.retryable ? 'true' : 'false'}`,
      `failed_step=${classification.failedStep}`,
    ].join('\n');
    writeOutputFile(options.outputEnv, `${outputs}\n`);
  }

  return classification;
}

async function main(argv = process.argv.slice(2)) {
  if (argv[0] === 'deploy-failure') {
    runDeployFailureReport(argv.slice(1));
    return;
  }

  const options = parseClassifyArgs(argv);
  const result = await classifyNightlyRun({ runId: options.runId, repo: options.repo });

  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.classification) {
    process.stdout.write(
      `${result.classification.origin} ${result.classification.failureClass} retryable=${String(result.classification.retryable)} step=${result.classification.failedStep}\n`
    );
  } else {
    process.stderr.write(`${result.error ?? 'Nightly run classification failed'}\n`);
  }

  process.exitCode = result.exitCode;
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
