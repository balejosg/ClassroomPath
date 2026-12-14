// @ts-check

/**
 * Pure policy for reusing fresh, exact-candidate Windows staging canary evidence in Deploy.
 *
 * Invoked by: scripts/decide-windows-canary-reuse.mjs.
 * Usage: (library module, not invoked directly)
 * Tested by: tests/workflow-deploy.test.ts.
 */

import { evaluateWindowsBootstrapCanaryEvidence } from './promotion-eligibility-contract.mjs';

export const WINDOWS_CANARY_REUSE_MAX_AGE_MS = 24 * 3600 * 1000;

export const WINDOWS_CANARY_REUSE_IMAGE_FIELDS = Object.freeze([
  ['gateway', 'STAGING_VERIFIED_GATEWAY_IMAGE'],
  ['migrations', 'STAGING_VERIFIED_MIGRATIONS_IMAGE'],
  ['openpathFirefoxAssets', 'STAGING_VERIFIED_OPENPATH_FIREFOX_ASSETS_IMAGE'],
  ['openpathApi', 'STAGING_VERIFIED_OPENPATH_API_IMAGE'],
  ['spa', 'STAGING_VERIFIED_SPA_IMAGE'],
  ['verifier', 'STAGING_VERIFIED_VERIFIER_IMAGE'],
]);

/** @param {unknown} value */
function isSuccess(value) {
  return (
    String(value ?? '')
      .trim()
      .toLowerCase() === 'success'
  );
}

/** @param {unknown} value */
function text(value) {
  return String(value ?? '').trim();
}

/**
 * @typedef {{
 *   gateway?: unknown;
 *   migrations?: unknown;
 *   openpathFirefoxAssets?: unknown;
 *   openpathApi?: unknown;
 *   spa?: unknown;
 *   verifier?: unknown;
 * }} ExpectedWindowsCanaryImages
 */

/**
 * @typedef {{
 *   verification: Record<string, unknown>|null|undefined;
 *   expectedAppSha?: unknown;
 *   expectedReleaseId?: unknown;
 *   expectedOpenpathSha?: unknown;
 *   expectedImages?: ExpectedWindowsCanaryImages;
 *   forceWindowsCanaries?: unknown;
 *   now?: Date|string|number;
 * }} EvaluateWindowsCanaryReuseOptions
 */

/**
 * @typedef {{
 *   reuse: boolean;
 *   failures: string[];
 *   reuseFromRunId: string;
 *   reusedVerifiedAt: string;
 *   windowsStagingBootstrapCanaryResult: string;
 *   windowsFirefoxCanaryResult: string;
 * }} WindowsCanaryReuseEvaluation
 */

/**
 * Reuses both Windows staging canaries only when the persisted staging
 * verification evidence is fresh, exact-candidate, and green. Any missing,
 * mismatched, stale, or forced input fails closed (both canaries run).
 *
 * @param {EvaluateWindowsCanaryReuseOptions} options
 * @returns {WindowsCanaryReuseEvaluation}
 */
export function evaluateWindowsCanaryReuse(options) {
  const {
    verification,
    expectedAppSha,
    expectedReleaseId,
    expectedOpenpathSha,
    expectedImages = {},
    forceWindowsCanaries = false,
    now = new Date(),
  } = options;
  const state =
    verification && typeof verification === 'object'
      ? /** @type {Record<string, unknown>} */ (verification)
      : {};

  /** @type {string[]} */
  const failures = [];

  if (text(forceWindowsCanaries).toLowerCase() === 'true') {
    failures.push('forced-by-operator');
  }

  const expectedSha = text(expectedAppSha);
  const expectedRelease = text(expectedReleaseId);
  const expectedOpenpath = text(expectedOpenpathSha);
  if (!expectedSha || !expectedRelease || !expectedOpenpath) {
    failures.push('expected-candidate-identity-missing');
  }
  if (!expectedSha || text(state.STAGING_VERIFIED_APP_SHA) !== expectedSha) {
    failures.push('candidate-app-sha-mismatch');
  }
  if (!expectedRelease || text(state.STAGING_VERIFIED_RELEASE_ID) !== expectedRelease) {
    failures.push('candidate-release-id-mismatch');
  }
  if (!expectedOpenpath || text(state.STAGING_VERIFIED_OPENPATH_SHA) !== expectedOpenpath) {
    failures.push('candidate-openpath-sha-mismatch');
  }

  for (const [key, field] of WINDOWS_CANARY_REUSE_IMAGE_FIELDS) {
    const expectedImage = text(/** @type {Record<string, unknown>} */ (expectedImages)[key]);
    if (!expectedImage || text(state[field]) !== expectedImage) {
      failures.push(`candidate-image-mismatch:${key}`);
    }
  }

  const verifiedAt = text(state.STAGING_VERIFIED_AT);
  const verifiedMs = Date.parse(verifiedAt);
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
  if (!verifiedAt || !Number.isFinite(verifiedMs)) {
    failures.push('verified-at-missing-or-invalid');
  } else if (!Number.isFinite(nowMs) || verifiedMs > nowMs) {
    failures.push('verified-at-in-future');
  } else if (nowMs - verifiedMs > WINDOWS_CANARY_REUSE_MAX_AGE_MS) {
    failures.push('verified-at-expired');
  }

  const bootstrap = evaluateWindowsBootstrapCanaryEvidence(state, { expectedAppSha: expectedSha });
  for (const failure of bootstrap.failures) {
    failures.push(`bootstrap-canary:${failure.code}`);
  }
  const runId = text(state.STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID);
  if (!runId) {
    failures.push('bootstrap-canary:run-id-missing');
  }

  const explicitFirefoxResult = text(
    state.STAGING_WINDOWS_FIREFOX_CANARY_RESULT ?? state.WINDOWS_FIREFOX_CANARY_RESULT
  );
  const derivedFirefoxSuccess =
    isSuccess(state.STAGING_WINDOWS_BOOTSTRAP_RESULT) &&
    isSuccess(state.STAGING_FIREFOX_POLICY_RESULT) &&
    text(state.STAGING_FIREFOX_RELEASE_ARTIFACTS) === 'present' &&
    text(state.STAGING_FIREFOX_SIGNATURE_SOURCE) === 'amo' &&
    text(state.STAGING_FIREFOX_SIGNATURE_STATE) === 'signed' &&
    Boolean(text(state.STAGING_FIREFOX_EXTENSION_ID)) &&
    Boolean(text(state.STAGING_FIREFOX_RELEASE_VERSION)) &&
    Boolean(text(state.STAGING_FIREFOX_METADATA_SHA256)) &&
    Boolean(text(state.STAGING_FIREFOX_XPI_SHA256));
  const firefoxResult = explicitFirefoxResult || (derivedFirefoxSuccess ? 'success' : 'missing');
  if (!isSuccess(firefoxResult)) {
    failures.push('windows-firefox-canary:result-not-success');
  }

  const reuse = failures.length === 0;
  return {
    reuse,
    failures,
    reuseFromRunId: reuse ? runId : '',
    reusedVerifiedAt: reuse ? verifiedAt : '',
    windowsStagingBootstrapCanaryResult: reuse ? 'success' : '',
    windowsFirefoxCanaryResult: reuse ? 'success' : '',
  };
}
