import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { classifyNightlyRun, runDeployFailureReport } from '../scripts/classify-nightly-run.mjs';
import {
  classifyNightlyDeployJobFailure,
  classifyNightlyRunFromJobs,
  NIGHTLY_FAILURE_ARTIFACT_FILE,
  NIGHTLY_FAILURE_ARTIFACT_NAME,
  renderNightlyFailureIssueBody,
  renderNightlyFailureSummaryMarkdown,
} from '../scripts/lib/nightly-failure-classification.mjs';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const RUN_URL = `https://github.com/balejosg/ClassroomPath/actions/runs/123456`;

type Job = {
  name: string;
  conclusion?: string | null;
  steps?: Array<{ name: string; conclusion?: string | null }>;
};

function failedRun(overrides: Record<string, unknown> = {}) {
  return {
    status: 'completed',
    conclusion: 'failure',
    html_url: RUN_URL,
    head_sha: SHA,
    ...overrides,
  };
}

function deployJobWithFailedStep(stepName: string): Job {
  return {
    name: 'Deploy current main to staging',
    conclusion: 'failure',
    steps: [{ name: stepName, conclusion: 'failure' }],
  };
}

describe('nightly failure classification', () => {
  test('classifies npm ci failure as inherited-main deterministic', () => {
    const result = classifyNightlyDeployJobFailure({
      installOutcome: 'failure',
      sha: SHA,
      runId: '1',
      runUrl: RUN_URL,
    });

    assert.equal(result.origin, 'inherited-main');
    assert.equal(result.failureClass, 'deterministic');
    assert.equal(result.retryable, false);
    assert.equal(result.failedStep, 'Install dependencies');

    const summary = renderNightlyFailureSummaryMarkdown(result);
    assert.match(summary, /Release promotion state \| blocked/);
    assert.match(summary, /operational blocker/);
    assert.match(summary, /inherited from main/);
    assert.equal(summary.includes('Failed step | Deploy staging'), false);

    const issue = renderNightlyFailureIssueBody(result);
    assert.match(issue, /Failure origin \| inherited-main/);
    assert.match(issue, /Failure class \| deterministic/);
    assert.match(issue, /Retryable \| no/);
  });

  test('classifies terminal failed release candidate as inherited-main with run URL', () => {
    const publisherUrl = 'https://github.com/balejosg/ClassroomPath/actions/runs/777777';
    const result = classifyNightlyDeployJobFailure({
      resolveBundleOutcome: 'failure',
      resolveBundleError: `Release Candidate Images run 777777 for SHA ${SHA} finished failure without publishing a Release Bundle v2 (${publisherUrl}); fix or re-run it, then re-dispatch`,
      sha: SHA,
      runId: '2',
      runUrl: RUN_URL,
    });

    assert.equal(result.origin, 'inherited-main');
    assert.equal(result.failureClass, 'deterministic');
    assert.equal(result.retryable, false);
    assert.equal(result.failedStep, 'Resolve release-candidate bundle');
    assert.equal(result.inheritedRunUrl, publisherUrl);

    const summary = renderNightlyFailureSummaryMarkdown(result);
    assert.match(summary, /Release Candidate Images/);
    assert.ok(summary.includes(publisherUrl));
  });

  test('classifies already failed publisher error as inherited-main', () => {
    const result = classifyNightlyDeployJobFailure({
      resolveBundleOutcome: 'failure',
      resolveBundleError: 'Release Candidate Images already failed for this SHA',
    });
    assert.equal(result.origin, 'inherited-main');
    assert.equal(result.failureClass, 'deterministic');
    assert.equal(result.retryable, false);
  });

  test('classifies transient release-candidate resolution failure as retryable infra', () => {
    const result = classifyNightlyDeployJobFailure({
      resolveBundleOutcome: 'failure',
      resolveBundleError: 'request to GitHub API timed out while waiting for artifact',
    });

    assert.equal(result.origin, 'staging-deploy');
    assert.equal(result.failureClass, 'infra');
    assert.equal(result.retryable, true);
    assert.equal(result.failedStep, 'Resolve release-candidate bundle');
  });

  test('classifies explicit transient deploy failures as retryable infra', () => {
    for (const log of [
      'ssh: connection reset by peer',
      'Get https://ghcr.io/v2/: TLS handshake timeout',
      'docker pull returned HTTP 503 Service Unavailable',
      'Transient GHCR failure while inspecting manifest',
      'EOF while reading remote response',
      'Linux bootstrap canary artifact bundle not found after run was cancelled',
    ]) {
      const result = classifyNightlyDeployJobFailure({
        deployStagingOutcome: 'failure',
        deployLogExcerpt: log,
      });
      assert.equal(result.origin, 'staging-deploy', log);
      assert.equal(result.failureClass, 'infra', log);
      assert.equal(result.retryable, true, log);
      assert.equal(result.failedStep, 'Deploy staging', log);
    }
  });

  test('fail-closes deploy failures without explicit infra signals as product', () => {
    const result = classifyNightlyDeployJobFailure({
      deployStagingOutcome: 'failure',
      deployLogExcerpt: 'staging API health check failed: HTTP 500 from application route',
      sha: SHA,
      runUrl: RUN_URL,
    });

    assert.equal(result.origin, 'staging-deploy');
    assert.equal(result.failureClass, 'product');
    assert.equal(result.retryable, false);
    assert.equal(result.failedStep, 'Deploy staging');

    const summary = renderNightlyFailureSummaryMarkdown(result);
    assert.match(summary, /Failed step \| Deploy staging/);
    assert.match(summary, /Release promotion state \| blocked/);
    assert.match(summary, /operational blocker/);

    const issue = renderNightlyFailureIssueBody(result);
    assert.match(issue, /Failed step \| Deploy staging/);
    assert.match(issue, /Scheduled nightly staging candidate failures block release promotion/);
  });

  test('prefers a valid classification artifact over job fallback', () => {
    const result = classifyNightlyRunFromJobs(
      [deployJobWithFailedStep('Resolve release-candidate bundle')],
      {
        origin: 'staging-deploy',
        failureClass: 'infra',
        retryable: true,
        failedStep: 'Deploy staging',
        summary: 'artifact wins',
      }
    );

    assert.ok(result);
    assert.equal(result.failureClass, 'infra');
    assert.equal(result.retryable, true);
    assert.equal(result.summary, 'artifact wins');
  });

  test('a failed Windows canary retry overrides a deploy artifact', () => {
    const result = classifyNightlyRunFromJobs(
      [
        {
          name: 'Windows Staging Bootstrap Canary (infra retry)',
          conclusion: 'failure',
        },
      ],
      {
        origin: 'staging-deploy',
        failureClass: 'infra',
        retryable: true,
        failedStep: 'Deploy staging',
        summary: 'artifact',
      }
    );

    assert.ok(result);
    assert.equal(result.origin, 'windows-canary');
    assert.equal(result.failureClass, 'infra');
    assert.equal(result.retryable, false);
  });

  test('uses deterministic job fallbacks without an artifact', () => {
    const install = classifyNightlyRunFromJobs([deployJobWithFailedStep('Install dependencies')]);
    assert.equal(install?.origin, 'inherited-main');
    assert.equal(install?.failureClass, 'deterministic');
    assert.equal(install?.retryable, false);

    const resolve = classifyNightlyRunFromJobs([
      deployJobWithFailedStep('Resolve release-candidate bundle'),
    ]);
    assert.equal(resolve?.origin, 'inherited-main');
    assert.equal(resolve?.failureClass, 'deterministic');
    assert.equal(resolve?.retryable, false);

    const retry = classifyNightlyRunFromJobs([
      {
        name: 'Windows Staging Bootstrap Canary (infra retry)',
        conclusion: 'failure',
      },
    ]);
    assert.equal(retry?.origin, 'windows-canary');
    assert.equal(retry?.failureClass, 'infra');
    assert.equal(retry?.retryable, false);

    const readiness = classifyNightlyRunFromJobs([
      { name: 'Verify production promotion readiness', conclusion: 'failure' },
    ]);
    assert.equal(readiness?.origin, 'promotion-readiness');
    assert.equal(readiness?.failureClass, 'product');
    assert.equal(readiness?.retryable, false);
  });

  test('CLI exits 0 only for retryable infra artifacts', async () => {
    const result = await classifyNightlyRun({
      runId: '99',
      repo: 'balejosg/ClassroomPath',
      getRun: () => failedRun(),
      listJobs: () => [{ name: 'Deploy current main to staging', conclusion: 'failure' }],
      listArtifacts: () => [{ name: NIGHTLY_FAILURE_ARTIFACT_NAME, expired: false }],
      downloadArtifact: () => ({
        origin: 'staging-deploy',
        failureClass: 'infra',
        retryable: true,
        failedStep: 'Deploy staging',
        summary: 'transient',
      }),
    });

    assert.equal(result.exitCode, 0);
    assert.equal(result.classification?.failureClass, 'infra');
    assert.equal(result.classification?.retryable, true);
  });

  test('CLI exits 2 for deterministic and product failures', async () => {
    const deterministic = await classifyNightlyRun({
      runId: '100',
      getRun: () => failedRun(),
      listJobs: () => [deployJobWithFailedStep('Install dependencies')],
      listArtifacts: () => [],
      downloadArtifact: () => null,
    });
    assert.equal(deterministic.exitCode, 2);
    assert.equal(deterministic.classification?.failureClass, 'deterministic');

    const product = await classifyNightlyRun({
      runId: '101',
      getRun: () => failedRun(),
      listJobs: () => [deployJobWithFailedStep('Deploy staging')],
      listArtifacts: () => [],
      downloadArtifact: () => null,
    });
    assert.equal(product.exitCode, 2);
    assert.equal(product.classification?.failureClass, 'product');
  });

  test('CLI exits 1 for non-failed runs and query errors', async () => {
    const success = await classifyNightlyRun({
      runId: '102',
      getRun: () => failedRun({ conclusion: 'success' }),
      listJobs: () => [],
      listArtifacts: () => [],
      downloadArtifact: () => null,
    });
    assert.equal(success.exitCode, 1);

    const apiError = await classifyNightlyRun({
      runId: '103',
      getRun: () => {
        throw new Error('gh api unavailable');
      },
      listJobs: () => [],
      listArtifacts: () => [],
      downloadArtifact: () => null,
    });
    assert.equal(apiError.exitCode, 1);
    assert.match(String(apiError.error), /gh api unavailable/);
  });

  test('deploy-failure helper writes JSON artifact, summary, issue, and outputs', () => {
    const directory = mkdtempSync(join(tmpdir(), 'nightly-classification-test-'));
    try {
      const resolveErrorFile = join(directory, 'resolve.err');
      const deployLogFile = join(directory, 'deploy.log');
      const outputJson = join(directory, NIGHTLY_FAILURE_ARTIFACT_FILE);
      const outputSummary = join(directory, 'summary.md');
      const outputIssue = join(directory, 'issue.md');
      const outputEnv = join(directory, 'outputs.txt');
      writeFileSync(resolveErrorFile, '', 'utf8');
      writeFileSync(deployLogFile, 'ssh: connection reset by peer\n', 'utf8');

      const classification = runDeployFailureReport([
        '--install-outcome',
        'skipped',
        '--resolve-outcome',
        'success',
        '--deploy-outcome',
        'failure',
        '--resolve-error-file',
        resolveErrorFile,
        '--deploy-log-file',
        deployLogFile,
        '--sha',
        SHA,
        '--run-id',
        '123456',
        '--run-url',
        RUN_URL,
        '--output-json',
        outputJson,
        '--output-summary',
        outputSummary,
        '--output-issue',
        outputIssue,
        '--output-env',
        outputEnv,
      ]);

      assert.equal(classification.failureClass, 'infra');
      assert.equal(classification.retryable, true);
      assert.deepEqual(JSON.parse(readFileSync(outputJson, 'utf8')), classification);
      assert.match(readFileSync(outputSummary, 'utf8'), /Failure class \| infra/);
      assert.match(readFileSync(outputIssue, 'utf8'), /Retryable \| yes/);
      assert.equal(
        readFileSync(outputEnv, 'utf8'),
        'failure_origin=staging-deploy\nfailure_class=infra\nretryable=true\nfailed_step=Deploy staging\n'
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
