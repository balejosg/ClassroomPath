/**
 * Validates and sanitizes the promotion state artifact from the laboratory and
 * strictly parses the exact five-line Release Bundle locator before it may be
 * sourced by the orchestrator.
 *
 * Invoked by: `scripts/prepare-promotion-state.mjs` and `scripts/describe-promotion.mjs`.
 * Usage: (library module, not invoked directly)
 */
import { readFileSync } from 'node:fs';

const TAG_PATTERN = /^v\d+\.\d+\.\d+$/u;
const RC_RUN_ID_PATTERN = /^\d+$/u;
const SHA40_PATTERN = /^[0-9a-f]{40}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const STEP_STATUSES = new Set(['success', 'failed']);

export const KNOWN_PROMOTION_STEP_IDS = Object.freeze([
  'resolve-release-candidate',
  'verify-clean-repos',
  'verify-promotion-identity',
  'verify-fleet-soak',
  'deploy-staging',
  'ensure-windows-prepromotion-evidence',
  'verify-staging-exact',
  'verify-candidate-tooling',
  'production-readiness',
  'release-preflight',
  'approval',
  'tag-production',
  'wait-production-deploy',
  'verify-production-host-state',
  'verify-production-health',
  'run-post-production-windows-canary',
  'report-residual-actions-runs',
  'print-summary',
  'build-production-deploy-brief',
]);

/** @type {Array<[string, string, RegExp]>} */
const STAGING_RELEASE_LINES = [
  ['releaseId', 'STAGING_RELEASE_ID', SHA256_PATTERN],
  ['classroomPathSha', 'STAGING_CLASSROOMPATH_SHA', SHA40_PATTERN],
  ['openpathSha', 'STAGING_OPENPATH_SHA', SHA40_PATTERN],
  ['openpathContractSha256', 'STAGING_OPENPATH_CONTRACT_SHA256', SHA256_PATTERN],
  ['rcRunId', 'STAGING_RELEASE_RUN_ID', RC_RUN_ID_PATTERN],
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireString(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error(`Promotion state field ${label} has an invalid format`);
  }
  return value;
}

function sanitizeStep(stepId, rawStep) {
  if (!isPlainObject(rawStep)) {
    throw new Error(`Promotion state step ${stepId} must be an object`);
  }
  const { status, seconds } = rawStep;
  if (typeof status !== 'string' || !STEP_STATUSES.has(status)) {
    throw new Error(`Promotion state step ${stepId} has an invalid status`);
  }
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    throw new Error(`Promotion state step ${stepId} has invalid seconds`);
  }
  return { status, seconds };
}

/**
 * Keeps only known, strictly validated promotion state fields.
 *
 * @param {unknown} value
 */
export function sanitizePromotionState(value) {
  if (!isPlainObject(value)) {
    throw new Error('Promotion state must be a JSON object');
  }
  const record = /** @type {Record<string, any>} */ (value);
  const sanitized = {
    tag: requireString(record.tag, TAG_PATTERN, 'tag'),
    rcRunId: requireString(record.rcRunId, RC_RUN_ID_PATTERN, 'rcRunId'),
    releaseId: requireString(record.releaseId, SHA256_PATTERN, 'releaseId'),
    classroomPathSha: requireString(record.classroomPathSha, SHA40_PATTERN, 'classroomPathSha'),
    openpathSha: requireString(record.openpathSha, SHA40_PATTERN, 'openpathSha'),
    openpathContractSha256: requireString(
      record.openpathContractSha256,
      SHA256_PATTERN,
      'openpathContractSha256'
    ),
  };
  if (record.steps !== undefined) {
    if (!isPlainObject(record.steps)) {
      throw new Error('Promotion state steps must be an object');
    }
    const rawSteps = /** @type {Record<string, any>} */ (record.steps);
    /** @type {Record<string, { status: string, seconds: number }>} */
    const steps = {};
    for (const stepId of KNOWN_PROMOTION_STEP_IDS) {
      if (!Object.prototype.hasOwnProperty.call(rawSteps, stepId)) continue;
      steps[stepId] = sanitizeStep(stepId, rawSteps[stepId]);
    }
    sanitized.steps = steps;
  }
  return sanitized;
}

/**
 * @param {string} stateFile
 */
export function readSanitizedPromotionStateFile(stateFile) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    throw new Error(`Promotion state file is missing or unreadable: ${stateFile}`);
  }
  return sanitizePromotionState(parsed);
}

/**
 * Strictly parses the five-line staging release locator. Any extra line,
 * quote, command substitution, or malformed value fails.
 *
 * @param {string} text
 * @param {{ expectedRcRunId?: string }} [options]
 */
export function parseStagingReleaseEnv(text, { expectedRcRunId } = {}) {
  if (typeof text !== 'string' || text.includes('\r')) {
    throw new Error('staging-release.env has an invalid format');
  }
  const withoutFinalNewline = text.endsWith('\n') ? text.slice(0, -1) : text;
  const lines = withoutFinalNewline.split('\n');
  if (lines.length !== STAGING_RELEASE_LINES.length) {
    throw new Error(
      `staging-release.env must contain exactly ${STAGING_RELEASE_LINES.length} lines`
    );
  }
  /** @type {Record<string, string>} */
  const parsed = {};
  for (const [index, [field, key, pattern]] of STAGING_RELEASE_LINES.entries()) {
    const match = new RegExp(`^${key}=([^\\s"'$]+)$`, 'u').exec(lines[index] ?? '');
    if (!match || !pattern.test(match[1])) {
      throw new Error(`staging-release.env line ${index + 1} (${key}) is invalid`);
    }
    parsed[field] = match[1];
  }
  if (expectedRcRunId !== undefined && parsed.rcRunId !== String(expectedRcRunId)) {
    throw new Error(
      `staging-release.env RC run id ${parsed.rcRunId} does not match ${expectedRcRunId}`
    );
  }
  return parsed;
}

/**
 * Compares a sanitized state with the strictly parsed release locator.
 *
 * @param {{ state: Record<string, any>, locator?: Record<string, string> | null, expectedTag?: string, expectedSha?: string, expectedRcRunId?: string, label?: string }} input
 */
export function assertPromotionStateMatches({
  state,
  locator,
  expectedTag,
  expectedSha,
  expectedRcRunId,
  label = 'Promotion state',
}) {
  const sanitized = sanitizePromotionState(state);
  if (expectedTag !== undefined && sanitized.tag !== String(expectedTag)) {
    throw new Error(`${label} tag ${sanitized.tag} does not match ${expectedTag}`);
  }
  if (expectedSha !== undefined && sanitized.classroomPathSha !== String(expectedSha)) {
    throw new Error(`${label} commit ${sanitized.classroomPathSha} does not match ${expectedSha}`);
  }
  if (expectedRcRunId !== undefined && sanitized.rcRunId !== String(expectedRcRunId)) {
    throw new Error(
      `${label} RC run id ${sanitized.rcRunId} does not match the requested RC run ${expectedRcRunId}`
    );
  }
  if (locator) {
    const exact = parseStagingReleaseEnv(
      [
        `STAGING_RELEASE_ID=${locator.releaseId}`,
        `STAGING_CLASSROOMPATH_SHA=${locator.classroomPathSha}`,
        `STAGING_OPENPATH_SHA=${locator.openpathSha}`,
        `STAGING_OPENPATH_CONTRACT_SHA256=${locator.openpathContractSha256}`,
        `STAGING_RELEASE_RUN_ID=${locator.rcRunId}`,
        '',
      ].join('\n'),
      { expectedRcRunId: sanitized.rcRunId }
    );
    for (const field of [
      'releaseId',
      'classroomPathSha',
      'openpathSha',
      'openpathContractSha256',
      'rcRunId',
    ]) {
      if (exact[field] !== sanitized[field]) {
        throw new Error(`${label} ${field} does not match the re-resolved Release Bundle`);
      }
    }
  }
  return sanitized;
}
