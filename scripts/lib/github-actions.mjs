/**
 * Core GitHub Actions helpers: writing step outputs, detecting direct execution, normalizing run IDs.
 *
 * Invoked by: Imported by most scripts that interact with GitHub Actions.
 * Usage: (library module, not invoked directly)
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function buildGitHubApiHeaders({
  token,
  userAgent,
  accept = 'application/vnd.github+json',
}) {
  const normalizedToken = String(token ?? '').trim();
  if (!normalizedToken) {
    throw new Error('GitHub token cannot be empty');
  }

  const normalizedUserAgent = String(userAgent ?? '').trim();
  if (!normalizedUserAgent) {
    throw new Error('GitHub user-agent cannot be empty');
  }

  return {
    Accept: accept,
    Authorization: `Bearer ${normalizedToken}`,
    'User-Agent': normalizedUserAgent,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

export function readJsonFile(path) {
  return JSON.parse(readFileSync(resolve(path), 'utf8'));
}

export function writeOutputs(outputMap) {
  for (const [key, value] of Object.entries(outputMap)) {
    process.stdout.write(`${key}=${value}\n`);
  }
}

export function serializeOutputs(outputMap) {
  return Object.entries(outputMap)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

const GITHUB_OUTPUT_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/u;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

/**
 * Validate and write step outputs to a GITHUB_OUTPUT file.
 * Keys must be simple identifiers and values must be single-line text without
 * control characters. Errors name the key and never echo the value.
 *
 * @param {string} outputPath
 * @param {Record<string, unknown>} outputs
 * @returns {string}
 */
export function writeGitHubOutputs(outputPath, outputs) {
  const lines = Object.entries(outputs).map(([key, rawValue]) => {
    if (!GITHUB_OUTPUT_KEY_PATTERN.test(key)) {
      throw new Error(`Invalid GitHub output key: ${key}`);
    }
    const value = String(rawValue ?? '');
    if (CONTROL_CHARACTER_PATTERN.test(value)) {
      throw new Error(`GitHub output ${key} contains control characters`);
    }
    return `${key}=${value}`;
  });
  const rendered = lines.length > 0 ? `${lines.join('\n')}\n` : '';
  if (outputPath && rendered) {
    appendFileSync(outputPath, rendered, 'utf-8');
  }
  return rendered;
}

export function normalizeWorkflowRuns(payload) {
  return Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.workflow_runs)
      ? payload.workflow_runs
      : [];
}

export function normalizeWorkflowRunId(run) {
  return run?.id ?? run?.databaseId ?? null;
}

export function normalizeWorkflowRunHeadSha(run) {
  return run?.head_sha ?? run?.headSha ?? null;
}

export function normalizeWorkflowRunUpdatedAt(run) {
  return run?.updated_at ?? run?.updatedAt ?? run?.created_at ?? run?.createdAt ?? null;
}

export function withNormalizedWorkflowRunId(run) {
  const runId = normalizeWorkflowRunId(run);
  if (!runId || run?.id) {
    return run;
  }

  return {
    ...run,
    id: runId,
  };
}

export function sortWorkflowRunsNewestFirst(runs) {
  return [...normalizeWorkflowRuns(runs)].sort((left, right) => {
    const leftTime = Date.parse(normalizeWorkflowRunUpdatedAt(left) ?? '');
    const rightTime = Date.parse(normalizeWorkflowRunUpdatedAt(right) ?? '');
    return rightTime - leftTime;
  });
}

export function normalizeArtifacts(payload) {
  return Array.isArray(payload?.artifacts) ? payload.artifacts : [];
}

export function resolveArtifactRunId(artifact) {
  return artifact?.workflow_run?.id ?? artifact?.workflowRun?.id ?? null;
}

export function resolveArtifactUpdatedAt(artifact) {
  return (
    artifact?.updated_at ??
    artifact?.updatedAt ??
    artifact?.created_at ??
    artifact?.createdAt ??
    null
  );
}

export function sortArtifactsNewestFirst(artifacts) {
  return [...normalizeArtifacts(artifacts)].sort((left, right) => {
    const leftTime = Date.parse(resolveArtifactUpdatedAt(left) ?? '');
    const rightTime = Date.parse(resolveArtifactUpdatedAt(right) ?? '');
    return rightTime - leftTime;
  });
}

export function isDirectExecution(importMetaUrl, argv1) {
  return Boolean(argv1) && importMetaUrl === new URL(`file://${argv1}`).href;
}
