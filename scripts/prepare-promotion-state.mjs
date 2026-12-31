#!/usr/bin/env node

/**
 * Sanitizes the laboratory promotion state artifact and, on GitHub-hosted
 * runners, re-resolves the exact Release Bundle from the RC run before writing
 * any orchestrator input.
 *
 * Invoked by: `.github/workflows/promote-current-staging-candidate.yml`.
 * Usage:
 *   node scripts/prepare-promotion-state.mjs sanitize --state-file <in> --output-file <out>
 *   node scripts/prepare-promotion-state.mjs prepare --rc-run-id <id> [--repo <owner/repo>]
 *     --lab-state-file <state.json> --orchestrator-root <dir>
 *     --expected-tag <tag> --expected-sha <sha>
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { buildResolveReleaseCandidateScript } from './lib/release-orchestration.mjs';
import {
  assertPromotionStateMatches,
  parseStagingReleaseEnv,
  readSanitizedPromotionStateFile,
  sanitizePromotionState,
} from './lib/promotion-state.mjs';

const DEFAULT_REPO = 'balejosg/ClassroomPath';

function writeJsonFile(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function defaultRunResolve({ rcRunId, repo, stateDir, cwd = process.cwd() }) {
  const script = buildResolveReleaseCandidateScript({
    rcRunId,
    repo,
    releaseBundleStateDir: join(stateDir, 'bundle'),
  });
  execFileSync('bash', ['-c', script], {
    cwd,
    env: process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * @param {{ stateFile: string, outputFile: string }} options
 */
export function sanitizeStateFile({ stateFile, outputFile }) {
  const state = readSanitizedPromotionStateFile(stateFile);
  writeJsonFile(outputFile, state);
  return state;
}

/**
 * @param {{
 *   rcRunId: string,
 *   repo?: string,
 *   labStateFile: string,
 *   orchestratorRoot: string,
 *   expectedTag: string,
 *   expectedSha: string,
 *   runResolve?: Function,
 *   cwd?: string,
 * }} options
 */
export function preparePromotionState({
  rcRunId,
  repo = DEFAULT_REPO,
  labStateFile,
  orchestratorRoot,
  expectedTag,
  expectedSha,
  runResolve = defaultRunResolve,
  cwd = process.cwd(),
}) {
  const normalizedRcRunId = String(rcRunId ?? '');
  if (!/^\d+$/u.test(normalizedRcRunId)) {
    throw new Error('--rc-run-id must be a numeric GitHub workflow run id');
  }
  if (!labStateFile || !existsSync(labStateFile)) {
    throw new Error('Laboratory promotion state file is missing');
  }
  if (!orchestratorRoot) {
    throw new Error('--orchestrator-root is required');
  }
  rmSync(orchestratorRoot, { recursive: true, force: true });

  const labState = readSanitizedPromotionStateFile(labStateFile);
  assertPromotionStateMatches({
    state: labState,
    expectedTag,
    expectedSha,
    expectedRcRunId: normalizedRcRunId,
    label: 'Laboratory promotion state',
  });

  const workRoot = mkdtempSync(join(tmpdir(), 'classroompath-promotion-prepare-'));
  try {
    runResolve({
      rcRunId: normalizedRcRunId,
      repo,
      stateDir: workRoot,
      cwd,
    });

    const stagingReleasePath = join(workRoot, 'bundle', 'staging-release.env');
    let stagingReleaseText;
    try {
      stagingReleaseText = readFileSync(stagingReleasePath, 'utf8');
    } catch {
      throw new Error('Re-resolved Release Bundle is missing staging-release.env');
    }
    const locator = parseStagingReleaseEnv(stagingReleaseText, {
      expectedRcRunId: normalizedRcRunId,
    });
    const sanitized = assertPromotionStateMatches({
      state: labState,
      locator,
      expectedTag,
      expectedSha,
      expectedRcRunId: normalizedRcRunId,
      label: 'Laboratory promotion state',
    });

    const bundleFile = join(
      workRoot,
      'bundle',
      'release-bundle',
      'classroompath-release-bundle.json'
    );
    if (!existsSync(bundleFile)) {
      throw new Error('Re-resolved Release Bundle is missing classroompath-release-bundle.json');
    }
    let bundle;
    try {
      bundle = JSON.parse(readFileSync(bundleFile, 'utf8'));
    } catch {
      throw new Error('Re-resolved Release Bundle JSON is invalid');
    }
    if (
      bundle?.classroomPathSha !== sanitized.classroomPathSha ||
      bundle?.openPath?.sourceSha !== sanitized.openpathSha ||
      bundle?.openPath?.contractSha256 !== sanitized.openpathContractSha256
    ) {
      throw new Error('Re-resolved Release Bundle identity does not match the RC lab state');
    }
    const contractFile = join(
      workRoot,
      'bundle',
      'release-bundle',
      'openpath-promotion-contract.json'
    );
    if (!existsSync(contractFile)) {
      throw new Error('Re-resolved Release Bundle is missing openpath-promotion-contract.json');
    }
    const contractSha = createHash('sha256').update(readFileSync(contractFile)).digest('hex');
    if (contractSha !== sanitized.openpathContractSha256) {
      throw new Error('Re-resolved OpenPath contract bytes do not match the RC lab state');
    }

    mkdirSync(orchestratorRoot, { recursive: true });
    cpSync(join(workRoot, 'bundle'), join(orchestratorRoot, 'bundle'), {
      recursive: true,
    });
    writeJsonFile(join(orchestratorRoot, 'state.json'), sanitized);
    return sanitized;
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  /** @type {Record<string, any>} */
  const options = { command: command ?? '' };
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`${flag} requires a value`);
    }
    if (flag === '--state-file' || flag === '--input') options.stateFile = value;
    else if (flag === '--output-file' || flag === '--output') options.outputFile = value;
    else if (flag === '--rc-run-id') options.rcRunId = value;
    else if (flag === '--repo') options.repo = value;
    else if (flag === '--lab-state-file') options.labStateFile = value;
    else if (flag === '--orchestrator-root') options.orchestratorRoot = value;
    else if (flag === '--expected-tag') options.expectedTag = value;
    else if (flag === '--expected-sha') options.expectedSha = value;
    else throw new Error(`Unknown argument: ${flag}`);
  }
  return options;
}

function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.command === 'sanitize') {
    if (!options.stateFile || !options.outputFile) {
      throw new Error('sanitize requires --state-file and --output-file');
    }
    const state = sanitizeStateFile({
      stateFile: options.stateFile,
      outputFile: options.outputFile,
    });
    console.log(`Sanitized promotion state for ${state.tag} (${state.rcRunId}).`);
    return;
  }
  if (options.command === 'prepare') {
    const state = preparePromotionState({
      rcRunId: options.rcRunId,
      repo: options.repo || process.env.GITHUB_REPOSITORY || DEFAULT_REPO,
      labStateFile: options.labStateFile,
      orchestratorRoot: options.orchestratorRoot,
      expectedTag: options.expectedTag,
      expectedSha: options.expectedSha,
    });
    console.log(`Prepared promotion state for ${state.tag} (${state.rcRunId}).`);
    return;
  }
  throw new Error('Usage: prepare-promotion-state.mjs sanitize|prepare ... (see script header)');
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
