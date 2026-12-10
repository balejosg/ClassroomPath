#!/usr/bin/env node

/**
 * Resolves the release-candidate diff base once and writes `base_sha` to GITHUB_OUTPUT.
 *
 * Invoked by: `.github/workflows/release-candidate-images.yml` step
 * "Resolve release candidate diff base"; tested through
 * `tests/release-candidate-diff-base.test.ts` and the workflow contract test.
 * Usage: node scripts/resolve-release-candidate-diff-base.mjs --head-sha <sha>
 *   --event-name <event> --event-before <sha> [--repo <owner/repo>]
 *   [--workflow <workflow-file>] [--output <path>]
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import process from 'node:process';

import { isDirectExecution } from './lib/github-actions.mjs';
import {
  isValidCommitSha,
  selectReleaseCandidateDiffBase,
} from './lib/release-candidate-diff-base.mjs';

const DEFAULT_WORKFLOW = 'release-candidate-images.yml';
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const options = {
    headSha: process.env.GITHUB_SHA ?? '',
    eventName: process.env.GITHUB_EVENT_NAME ?? '',
    eventBefore: '',
    repo: process.env.GITHUB_REPOSITORY ?? '',
    workflow: DEFAULT_WORKFLOW,
    output: process.env.GITHUB_OUTPUT ?? '',
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const value = argv[index + 1] ?? '';

    if (token === '--head-sha') {
      options.headSha = value;
      index += 1;
      continue;
    }
    if (token === '--event-name') {
      options.eventName = value;
      index += 1;
      continue;
    }
    if (token === '--event-before') {
      options.eventBefore = value;
      index += 1;
      continue;
    }
    if (token === '--repo') {
      options.repo = value;
      index += 1;
      continue;
    }
    if (token === '--workflow') {
      options.workflow = value || DEFAULT_WORKFLOW;
      index += 1;
      continue;
    }
    if (token === '--output') {
      options.output = value;
      index += 1;
      continue;
    }

    throw new Error(`Unknown argument: ${token}`);
  }

  return options;
}

/**
 * Lists this workflow's runs with `gh api`. The `branch=` filter is
 * deliberately not used: it intermittently returns stale run data.
 *
 * @param {{ repo: string; workflow: string }} input
 * @returns {import('./lib/release-candidate-diff-base.mjs').ReleaseCandidateWorkflowRun[]}
 */
function fetchWorkflowRuns({ repo, workflow }) {
  const runs = [];

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const endpoint = `repos/${repo}/actions/workflows/${workflow}/runs?per_page=${PAGE_SIZE}&page=${page}`;
    const result = spawnSync('gh', ['api', endpoint], {
      encoding: 'utf8',
      env: process.env,
    });

    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      const detail = String(result.stderr ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
      throw new Error(
        `gh api ${endpoint} failed with exit ${result.status}${detail ? `: ${detail}` : ''}`
      );
    }

    const payload = JSON.parse(result.stdout || '{}');
    const pageRuns = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
    runs.push(...pageRuns);

    if (pageRuns.length < PAGE_SIZE) {
      break;
    }
  }

  return runs;
}

/**
 * @param {string} candidateSha
 * @param {string} headSha
 * @returns {boolean}
 */
function gitIsAncestor(candidateSha, headSha) {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', candidateSha, headSha], {
    stdio: 'ignore',
  });

  return result.status === 0;
}

/**
 * @param {{ output: string; baseSha: string }} input
 */
function writeBaseSha({ output, baseSha }) {
  const content = `base_sha=${baseSha}\n`;

  if (output) {
    appendFileSync(output, content);
    return;
  }

  process.stdout.write(content);
}

/**
 * Never fails the release-candidate job on unresolved bases: an empty
 * `base_sha` keeps the detector's fail-safe behaviour of rebuilding every
 * image family.
 *
 * @param {string[]} argv
 */
export function runResolveReleaseCandidateDiffBaseCli(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  let baseSha = '';

  try {
    if (options.eventName === 'push' && isValidCommitSha(options.eventBefore)) {
      baseSha = options.eventBefore;
    } else {
      if (!options.repo) {
        throw new Error('--repo or GITHUB_REPOSITORY is required');
      }

      const runs = fetchWorkflowRuns({ repo: options.repo, workflow: options.workflow });
      baseSha = selectReleaseCandidateDiffBase({
        eventName: options.eventName,
        eventBefore: options.eventBefore,
        headSha: options.headSha,
        runs,
        isAncestor: gitIsAncestor,
      });
    }

    if (baseSha) {
      process.stdout.write(`Release candidate diff base: ${baseSha}\n`);
    } else {
      process.stdout.write(
        'No safe release candidate diff base; every image family will be rebuilt.\n'
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stdout.write(
      `::warning::Could not resolve the release candidate diff base (${message}); every image family will be rebuilt.\n`
    );
  }

  writeBaseSha({ output: options.output, baseSha });
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  runResolveReleaseCandidateDiffBaseCli();
}
