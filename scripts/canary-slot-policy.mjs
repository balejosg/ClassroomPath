#!/usr/bin/env node
// @ts-check
/**
 * CLI: evaluate the Windows canary slot-latch policy and optionally retire an active canary.
 *
 * Usage:
 *   node scripts/canary-slot-policy.mjs evaluate \
 *     --target-openpath-sha <sha> \
 *     --production-openpath-sha <sha> \
 *     --changed-files <path> \
 *     [--paused-by-failure] [--force-advance]
 *
 *   node scripts/canary-slot-policy.mjs retire --build <sha256>
 *
 * Env:
 *   OPENPATH_API_URL, OPENPATH_AGENT_RELEASE_TOKEN, GH_TOKEN / GITHUB_TOKEN
 */
import { readFileSync } from 'node:fs';

import { evaluateCanarySlotPolicy } from './lib/canary-slot-policy.mjs';
import { buildGitHubApiHeaders } from './lib/github-actions.mjs';

const OPENPATH_REPO = 'balejosg/openpath';

/**
 * @param {string} apiUrl
 * @param {string} token
 */
async function fetchActiveCanary(apiUrl, token) {
  const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/api/agent/windows/releases/active`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error(`GET /api/agent/windows/releases/active failed (HTTP ${response.status})`);
  }
  const body =
    /** @type {{ release?: { build: string; sourceSha: string; publishedAt?: string | null } | null }} */ (
      await response.json()
    );
  return body.release ?? null;
}

/**
 * @param {string} sha
 * @param {string} token
 */
async function fetchCommitStatuses(sha, token) {
  const url = `https://api.github.com/repos/${OPENPATH_REPO}/commits/${sha}/statuses?per_page=100`;
  const response = await fetch(url, {
    headers: buildGitHubApiHeaders({ token, userAgent: 'classroompath-canary-slot-policy' }),
  });
  if (!response.ok) {
    throw new Error(`GitHub statuses request failed for ${sha} (HTTP ${response.status})`);
  }
  const body = await response.json();
  return Array.isArray(body) ? body : [];
}

/**
 * @param {string} apiUrl
 * @param {string} token
 * @param {string} build
 */
async function retireCanaryBuild(apiUrl, token, build) {
  const response = await fetch(
    `${apiUrl.replace(/\/+$/, '')}/api/agent/windows/releases/${encodeURIComponent(build)}/retire`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(
      `POST /api/agent/windows/releases/${build}/retire failed (HTTP ${response.status})`
    );
  }
  console.log(`retired_build=${build}`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const apiUrl = (process.env.OPENPATH_API_URL ?? '').trim();
  const releaseToken = (process.env.OPENPATH_AGENT_RELEASE_TOKEN ?? '').trim();

  if (command === 'retire') {
    let build = '';
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--build') build = rest[++i] ?? '';
    }
    if (!build) throw new Error('--build is required');
    if (!apiUrl || !releaseToken) {
      throw new Error('OPENPATH_API_URL and OPENPATH_AGENT_RELEASE_TOKEN are required');
    }
    await retireCanaryBuild(apiUrl, releaseToken, build);
    return;
  }

  if (command !== 'evaluate') {
    throw new Error('usage: canary-slot-policy.mjs <evaluate|retire> ...');
  }

  let targetOpenPathSha = '';
  let productionOpenPathSha = '';
  let changedFilesPath = '';
  let pausedByFailure = false;
  let forceAdvance = false;

  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    if (flag === '--target-openpath-sha') targetOpenPathSha = rest[++i] ?? '';
    else if (flag === '--production-openpath-sha') productionOpenPathSha = rest[++i] ?? '';
    else if (flag === '--changed-files') changedFilesPath = rest[++i] ?? '';
    else if (flag === '--paused-by-failure') pausedByFailure = true;
    else if (flag === '--force-advance') forceAdvance = true;
    else throw new Error(`unknown option ${flag}`);
  }

  const changedFiles = changedFilesPath
    ? readFileSync(changedFilesPath, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
    : [];

  let activeCanary = null;
  if (apiUrl && releaseToken) {
    activeCanary = await fetchActiveCanary(apiUrl, releaseToken);
  }

  let activeSoakStatuses = [];
  if (activeCanary) {
    const ghToken = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
    if (!ghToken) {
      throw new Error('GH_TOKEN or GITHUB_TOKEN is required when an active canary exists');
    }
    activeSoakStatuses = await fetchCommitStatuses(activeCanary.sourceSha, ghToken);
  }

  const decision = evaluateCanarySlotPolicy({
    activeCanary,
    activeSoakStatuses,
    productionOpenPathSha,
    targetOpenPathSha,
    changedFiles,
    now: new Date(),
    pausedByFailure,
    forceAdvance,
  });

  console.log(`action=${decision.action}`);
  console.log(`allow_staging_advance=${decision.allowStagingAdvance ? 'true' : 'false'}`);
  console.log(`should_retire_canary=${decision.shouldRetireCanary ? 'true' : 'false'}`);
  console.log(`should_publish_canary=${decision.shouldPublishCanary ? 'true' : 'false'}`);
  console.log(`stale=${decision.stale ? 'true' : 'false'}`);
  console.log(`active_canary_build=${activeCanary?.build ?? ''}`);
  console.log(`active_canary_sha=${activeCanary?.sourceSha ?? ''}`);
  console.log(`reason=${decision.reason.replaceAll('\n', ' ')}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
