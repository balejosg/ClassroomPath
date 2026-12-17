#!/usr/bin/env node
// @ts-check

/**
 * Pure failure classification and reporting helpers for `Nightly Staging Candidate`.
 *
 * The taxonomy separates failures inherited from `main` or a failed Release Candidate
 * run from transient infrastructure failures and fail-closed product/deploy failures.
 * No network or filesystem effects happen here.
 *
 * Invoked by: `scripts/classify-nightly-run.mjs`; tested by
 * `tests/nightly-failure-classification.test.ts`.
 * Usage: (library module, not invoked directly)
 */

export const NIGHTLY_FAILURE_ORIGINS = Object.freeze([
  'inherited-main',
  'staging-deploy',
  'windows-canary',
  'promotion-readiness',
]);

export const NIGHTLY_FAILURE_CLASSES = Object.freeze(['deterministic', 'infra', 'product']);

export const NIGHTLY_FAILURE_ARTIFACT_NAME = 'nightly-failure-classification';
export const NIGHTLY_FAILURE_ARTIFACT_FILE = 'nightly-failure-classification.json';

const PUBLISHER_TERMINAL_PATTERN =
  /finished (?:failure|cancelled|timed_out) without publishing a Release Bundle v2|already failed/iu;
const GITHUB_RUN_URL_PATTERN = /https:\/\/github\.com\/[^\s)]+\/actions\/runs\/\d+/u;
const TRANSIENT_INFRA_PATTERN =
  /\bEOF\b|TLS handshake timeout|connection reset|Transient GHCR|\b(?:HTTP|status(?: code)?)\s*(?:502|503|504)\b/iu;

/**
 * @typedef {typeof NIGHTLY_FAILURE_ORIGINS[number]} NightlyFailureOrigin
 * @typedef {typeof NIGHTLY_FAILURE_CLASSES[number]} NightlyFailureClass
 */

/**
 * @typedef {object} NightlyFailureClassification
 * @property {NightlyFailureOrigin} origin
 * @property {NightlyFailureClass} failureClass
 * @property {boolean} retryable
 * @property {string} failedStep
 * @property {string} summary
 * @property {string} [sha]
 * @property {string} [runId]
 * @property {string} [runUrl]
 * @property {string} [inheritedRunUrl]
 * @property {string} [stagingUrl]
 * @property {string} [releaseCandidateRunId]
 */

/**
 * @typedef {object} NightlyJobStep
 * @property {string} [name]
 * @property {string | null} [conclusion]
 */

/**
 * @typedef {object} NightlyJob
 * @property {string} [name]
 * @property {string | null} [conclusion]
 * @property {NightlyJobStep[]} [steps]
 */

/**
 * @param {unknown} value
 * @returns {value is NightlyFailureOrigin}
 */
function isFailureOrigin(value) {
  return typeof value === 'string' && NIGHTLY_FAILURE_ORIGINS.includes(/** @type {any} */ (value));
}

/**
 * @param {unknown} value
 * @returns {value is NightlyFailureClass}
 */
function isFailureClass(value) {
  return typeof value === 'string' && NIGHTLY_FAILURE_CLASSES.includes(/** @type {any} */ (value));
}

/**
 * @param {string | undefined} value
 * @returns {string | undefined}
 */
function extractGitHubRunUrl(value) {
  const match = String(value ?? '').match(GITHUB_RUN_URL_PATTERN);
  return match ? match[0] : undefined;
}

/**
 * @param {string | undefined} resolveBundleError
 * @returns {boolean}
 */
function isTerminalPublisherFailure(resolveBundleError) {
  return PUBLISHER_TERMINAL_PATTERN.test(String(resolveBundleError ?? ''));
}

/**
 * @param {string | undefined} deployLogExcerpt
 * @returns {boolean}
 */
function isTransientDeployStagingFailure(deployLogExcerpt) {
  const log = String(deployLogExcerpt ?? '');
  if (!log) return false;

  if (TRANSIENT_INFRA_PATTERN.test(log)) {
    return true;
  }

  const missingBundle = /Linux bootstrap canary artifact bundle not found/iu.test(log);
  const canceledOrMissingArtifact =
    /\bcancel(?:led|ed)?\b|no artifact|without artifact|artifact[^\n]*(?:missing|not found)/iu.test(
      log
    );
  return missingBundle && canceledOrMissingArtifact;
}

/**
 * Classifies a failure of the `Deploy current main to staging` job.
 *
 * @param {{
 *   installOutcome?: string | null;
 *   resolveBundleOutcome?: string | null;
 *   deployStagingOutcome?: string | null;
 *   resolveBundleError?: string;
 *   deployLogExcerpt?: string;
 *   sha?: string;
 *   runId?: string;
 *   runUrl?: string;
 *   stagingUrl?: string;
 *   releaseCandidateRunId?: string;
 * }} input
 * @returns {NightlyFailureClassification}
 */
export function classifyNightlyDeployJobFailure({
  installOutcome = '',
  resolveBundleOutcome = '',
  deployStagingOutcome = '',
  resolveBundleError = '',
  deployLogExcerpt = '',
  sha = '',
  runId = '',
  runUrl = '',
  stagingUrl = '',
  releaseCandidateRunId = '',
} = {}) {
  const base = {
    sha,
    runId,
    runUrl,
    ...(stagingUrl ? { stagingUrl } : {}),
    ...(releaseCandidateRunId ? { releaseCandidateRunId } : {}),
  };

  if (installOutcome === 'failure') {
    return {
      ...base,
      origin: 'inherited-main',
      failureClass: 'deterministic',
      retryable: false,
      failedStep: 'Install dependencies',
      summary:
        'Dependency installation (`npm ci`) failed for the current main commit; this is inherited from main, not a staging environment failure.',
    };
  }

  if (resolveBundleOutcome === 'failure') {
    if (isTerminalPublisherFailure(resolveBundleError)) {
      const inheritedRunUrl = extractGitHubRunUrl(resolveBundleError);
      return {
        ...base,
        origin: 'inherited-main',
        failureClass: 'deterministic',
        retryable: false,
        failedStep: 'Resolve release-candidate bundle',
        ...(inheritedRunUrl ? { inheritedRunUrl } : {}),
        summary:
          'The Release Candidate Images run for this main commit is already failed or finished without publishing a Release Bundle v2; this failure is inherited from main / Release Candidate Images, not staging.',
      };
    }

    return {
      ...base,
      origin: 'staging-deploy',
      failureClass: 'infra',
      retryable: true,
      failedStep: 'Resolve release-candidate bundle',
      summary:
        'Resolving the release-candidate bundle failed without a terminal failed publisher; treating it as a transient infrastructure failure.',
    };
  }

  if (deployStagingOutcome === 'failure') {
    if (isTransientDeployStagingFailure(deployLogExcerpt)) {
      return {
        ...base,
        origin: 'staging-deploy',
        failureClass: 'infra',
        retryable: true,
        failedStep: 'Deploy staging',
        summary:
          'Staging deployment failed with an explicit transient infrastructure signal; one retry is allowed.',
      };
    }

    return {
      ...base,
      origin: 'staging-deploy',
      failureClass: 'product',
      retryable: false,
      failedStep: 'Deploy staging',
      summary:
        'Staging deployment failed without an explicit transient infrastructure signal; fail-closed as a product or deploy failure.',
    };
  }

  return {
    ...base,
    origin: 'staging-deploy',
    failureClass: 'product',
    retryable: false,
    failedStep: 'Deploy current main to staging',
    summary: 'The nightly staging deploy job failed without a recognizable failed step.',
  };
}

/**
 * @param {NightlyFailureClassification} classification
 * @returns {boolean}
 */
function inheritedMain(classification) {
  return classification.origin === 'inherited-main';
}

/**
 * @param {NightlyFailureClassification} classification
 * @returns {string[]}
 */
function renderClassificationTableLines(classification) {
  const originLabel = inheritedMain(classification)
    ? 'inherited-main (inherited from main / Release Candidate Images)'
    : classification.origin;

  const lines = [
    '| Field | Value |',
    '| --- | --- |',
    `| SHA | \`${classification.sha || 'unknown'}\` |`,
  ];

  if (classification.releaseCandidateRunId) {
    lines.push(`| Release-candidate run | \`${classification.releaseCandidateRunId}\` |`);
  }

  lines.push(
    `| Workflow run | ${classification.runUrl || 'unknown'} |`,
    `| Failed step | ${classification.failedStep} |`,
    `| Failure origin | ${originLabel} |`,
    `| Failure class | ${classification.failureClass} |`,
    `| Retryable | ${classification.retryable ? 'yes' : 'no'} |`
  );

  if (classification.stagingUrl) {
    lines.push(`| Staging URL | ${classification.stagingUrl} |`);
  }

  lines.push('| Release promotion state | blocked |');
  return lines;
}

/**
 * @param {NightlyFailureClassification} classification
 * @returns {string}
 */
function renderInheritedNote(classification) {
  if (!inheritedMain(classification)) return '';

  const inheritedRun = classification.inheritedRunUrl
    ? ` (failed run: ${classification.inheritedRunUrl})`
    : '';
  return `This failure is inherited from main / Release Candidate Images${inheritedRun}, not a staging environment failure. Investigate the inherited main or Release Candidate Images cause before staging.`;
}

/**
 * @param {NightlyFailureClassification} classification
 * @returns {string}
 */
export function renderNightlyFailureSummaryMarkdown(classification) {
  const lines = [
    '## Nightly Staging Candidate',
    '',
    ...renderClassificationTableLines(classification),
    '',
  ];

  const inheritedNote = renderInheritedNote(classification);
  if (inheritedNote) {
    lines.push(inheritedNote, '');
  }

  lines.push(
    `Staging deployment failed (${classification.failedStep}), so production promotion readiness was not checked. This scheduled red is an operational blocker until the failure is fixed.`
  );
  return `${lines.join('\n')}\n`;
}

/**
 * @param {NightlyFailureClassification} classification
 * @returns {string}
 */
export function renderNightlyFailureIssueBody(classification) {
  const lines = [
    '## Nightly staging candidate failed',
    '',
    ...renderClassificationTableLines(classification),
    '',
  ];

  const inheritedNote = renderInheritedNote(classification);
  if (inheritedNote) {
    lines.push(inheritedNote, '');
  }

  lines.push(
    `Scheduled nightly staging candidate failures block release promotion until fixed. Inspect the workflow run logs for the ${classification.failedStep} step; this workflow remains failed after writing this evidence.`
  );
  return `${lines.join('\n')}\n`;
}

/**
 * @param {NightlyJob | undefined} job
 * @returns {boolean}
 */
function jobFailed(job) {
  return String(job?.conclusion ?? '') === 'failure';
}

/**
 * @param {NightlyJob | undefined} job
 * @param {string} stepName
 * @returns {boolean}
 */
function stepFailed(job, stepName) {
  return (job?.steps ?? []).some(
    (step) => String(step.name ?? '') === stepName && String(step.conclusion ?? '') === 'failure'
  );
}

/**
 * @param {NightlyJob[]} jobs
 * @returns {NightlyJob | undefined}
 */
function findJob(jobs, name) {
  return jobs.find((job) => String(job?.name ?? '') === name);
}

/**
 * @param {unknown} payload
 * @returns {NightlyFailureClassification | null}
 */
function normalizeArtifactPayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const candidate = /** @type {Record<string, unknown>} */ (payload);
  if (!isFailureClass(candidate.failureClass)) return null;
  if (typeof candidate.retryable !== 'boolean') return null;

  const origin = isFailureOrigin(candidate.origin)
    ? /** @type {NightlyFailureOrigin} */ (candidate.origin)
    : 'staging-deploy';
  const failedStep =
    typeof candidate.failedStep === 'string' && candidate.failedStep.trim()
      ? candidate.failedStep
      : 'Deploy staging';
  const summary =
    typeof candidate.summary === 'string' && candidate.summary.trim()
      ? candidate.summary
      : 'Nightly failure classification was loaded from the workflow artifact.';

  /** @type {NightlyFailureClassification} */
  const classification = {
    origin,
    failureClass: /** @type {NightlyFailureClass} */ (candidate.failureClass),
    retryable: candidate.retryable,
    failedStep,
    summary,
  };

  for (const key of [
    'sha',
    'runId',
    'runUrl',
    'inheritedRunUrl',
    'stagingUrl',
    'releaseCandidateRunId',
  ]) {
    const value = candidate[key];
    if (typeof value === 'string' && value.trim()) {
      classification[key] = value;
    }
  }

  return classification;
}

/**
 * @param {NightlyJob[]} jobs
 * @returns {NightlyFailureClassification | null}
 */
function classifyFromWindowsCanaryJobs(jobs) {
  const retryJob = findJob(jobs, 'Windows Staging Bootstrap Canary (infra retry)');
  if (jobFailed(retryJob)) {
    return {
      origin: 'windows-canary',
      failureClass: 'infra',
      retryable: false,
      failedStep: 'Windows Staging Bootstrap Canary (infra retry)',
      summary:
        'The Windows staging bootstrap canary failed as an infrastructure failure and exhausted its single in-workflow retry.',
    };
  }

  const primaryJob = findJob(jobs, 'Windows Staging Bootstrap Canary');
  if (jobFailed(primaryJob) && String(retryJob?.conclusion ?? '') !== 'success') {
    return {
      origin: 'windows-canary',
      failureClass: 'product',
      retryable: false,
      failedStep: 'Windows Staging Bootstrap Canary',
      summary:
        'The Windows staging bootstrap canary failed without a successful infrastructure retry; fail-closed as a product failure.',
    };
  }

  return null;
}

/**
 * @param {NightlyJob[]} jobs
 * @returns {NightlyFailureClassification | null}
 */
function classifyFromJobs(jobs) {
  const deployJob = findJob(jobs, 'Deploy current main to staging');
  if (jobFailed(deployJob)) {
    if (stepFailed(deployJob, 'Install dependencies')) {
      return classifyNightlyDeployJobFailure({ installOutcome: 'failure' });
    }
    if (stepFailed(deployJob, 'Resolve release-candidate bundle')) {
      return {
        origin: 'inherited-main',
        failureClass: 'deterministic',
        retryable: false,
        failedStep: 'Resolve release-candidate bundle',
        summary:
          'Resolving the release-candidate bundle failed; conservatively classified as inherited from main to avoid timer retry loops.',
      };
    }
    if (stepFailed(deployJob, 'Deploy staging')) {
      return {
        origin: 'staging-deploy',
        failureClass: 'product',
        retryable: false,
        failedStep: 'Deploy staging',
        summary:
          'Staging deployment failed without a classification artifact; fail-closed as a product failure.',
      };
    }
  }

  const windowsCanary = classifyFromWindowsCanaryJobs(jobs);
  if (windowsCanary) return windowsCanary;

  const readinessJob = findJob(jobs, 'Verify production promotion readiness');
  if (jobFailed(readinessJob)) {
    return {
      origin: 'promotion-readiness',
      failureClass: 'product',
      retryable: false,
      failedStep: 'Verify production promotion readiness',
      summary: 'The production promotion-readiness gate itself failed.',
    };
  }

  return null;
}

/**
 * Resolves the effective classification for a failed nightly run.
 *
 * A valid artifact payload is the primary source, unless a later Windows canary
 * job failure is present in the job list. Without an artifact, deterministic
 * fallbacks over the GitHub Actions jobs decide the result.
 *
 * @param {NightlyJob[]} [jobs]
 * @param {unknown} [artifactPayload]
 * @returns {NightlyFailureClassification | null}
 */
export function classifyNightlyRunFromJobs(jobs = [], artifactPayload = null) {
  const normalizedJobs = Array.isArray(jobs) ? jobs : [];
  const artifactClassification = normalizeArtifactPayload(artifactPayload);
  const canaryClassification = classifyFromWindowsCanaryJobs(normalizedJobs);

  if (artifactClassification) {
    if (canaryClassification && canaryClassification.origin === 'windows-canary') {
      return canaryClassification;
    }
    return artifactClassification;
  }

  return classifyFromJobs(normalizedJobs);
}
