#!/usr/bin/env node
// @ts-check

/**
 * CLI wrapper that decides whether Deploy can reuse fresh Windows staging canary evidence.
 *
 * Invoked by: .github/workflows/deploy.yml (verify-staging-release-state job).
 * Usage: node scripts/decide-windows-canary-reuse.mjs
 * Tested by: tests/workflow-deploy.test.ts.
 */
import { appendFileSync, readFileSync } from 'node:fs';

import { parseReleaseStateText } from './lib/release-state-contract.mjs';
import { evaluateWindowsCanaryReuse } from './lib/windows-canary-reuse.mjs';

const env = process.env;
const verificationFile = env.WINDOWS_CANARY_REUSE_VERIFICATION_FILE || 'staging-verification.env';

/** @type {import('./lib/windows-canary-reuse.mjs').WindowsCanaryReuseEvaluation} */
let result;
try {
  const verification = /** @type {Record<string, unknown>} */ (
    parseReleaseStateText(readFileSync(verificationFile, 'utf8'))
  );
  const now = env.WINDOWS_CANARY_REUSE_NOW ? new Date(env.WINDOWS_CANARY_REUSE_NOW) : new Date();
  result = evaluateWindowsCanaryReuse({
    verification,
    expectedAppSha: env.EXPECTED_APP_SHA,
    expectedReleaseId: env.EXPECTED_RELEASE_ID,
    expectedOpenpathSha: env.EXPECTED_OPENPATH_SHA,
    expectedImages: {
      gateway: env.EXPECTED_GATEWAY_IMAGE,
      migrations: env.EXPECTED_MIGRATIONS_IMAGE,
      openpathFirefoxAssets: env.EXPECTED_OPENPATH_FIREFOX_ASSETS_IMAGE,
      openpathApi: env.EXPECTED_OPENPATH_API_IMAGE,
      spa: env.EXPECTED_SPA_IMAGE,
      verifier: env.EXPECTED_VERIFIER_IMAGE,
    },
    forceWindowsCanaries: env.FORCE_WINDOWS_CANARIES,
    now,
  });
} catch {
  result = {
    reuse: false,
    failures: ['verification-evidence-unreadable'],
    reuseFromRunId: '',
    reusedVerifiedAt: '',
    windowsStagingBootstrapCanaryResult: '',
    windowsFirefoxCanaryResult: '',
  };
}

const reason = result.reuse ? 'staging-verified-evidence' : result.failures.join(',');
/** @type {Record<string, string>} */
const outputs = {
  reuse_windows_canaries: result.reuse ? 'true' : 'false',
  windows_canary_reuse_reason: reason,
  windows_staging_bootstrap_canary_result: result.windowsStagingBootstrapCanaryResult,
  windows_firefox_canary_result: result.windowsFirefoxCanaryResult,
  windows_canary_reused_from_run_id: result.reuseFromRunId,
  windows_canary_reused_verified_at: result.reusedVerifiedAt,
};
const rendered = `${Object.entries(outputs)
  .map(([key, value]) => `${key}=${value}`)
  .join('\n')}\n`;
if (env.GITHUB_OUTPUT) {
  appendFileSync(env.GITHUB_OUTPUT, rendered);
} else {
  process.stdout.write(rendered);
}
console.log(`windows-canary-reuse: reuse=${outputs.reuse_windows_canaries} reason=${reason}`);
