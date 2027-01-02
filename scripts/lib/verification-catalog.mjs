/**
 * Defines the verification domain catalog: maps domain names to their canonical test suites and CI relevance rules.
 *
 * Invoked by: Imported by `scripts/detect-ci-relevant-changes.mjs` and verification orchestration scripts.
 * Usage: (library module, not invoked directly)
 */
const RELEASE_ENGINEERING = 'release-engineering';
const APPLICATION = 'application';
const STAGING_GATE = 'staging-release-gate';
const PRODUCTION_GATE = 'production-release-gate';

function releasePolicy(overrides = {}) {
  return {
    owner: RELEASE_ENGINEERING,
    requiredApprovals: [RELEASE_ENGINEERING],
    reviewers: [RELEASE_ENGINEERING],
    releaseGates: [STAGING_GATE, PRODUCTION_GATE],
    ...overrides,
  };
}

function applicationPolicy(overrides = {}) {
  return {
    owner: APPLICATION,
    requiredApprovals: [APPLICATION],
    reviewers: [APPLICATION],
    releaseGates: [STAGING_GATE],
    ...overrides,
  };
}

export const WINDOWS_RUNNER_DIAGNOSTIC_RULES = Object.freeze([
  Object.freeze({
    pattern: /^\.github\/workflows\/windows-production-bootstrap-canary\.yml$/u,
    suite: 'windows-bootstrap-ajax',
  }),
  Object.freeze({
    pattern: /^\.github\/workflows\/production-client-update-canary\.yml$/u,
    suite: 'production-client-update',
  }),
  Object.freeze({
    pattern: /^\.github\/workflows\/self-hosted-windows-runner-smoke\.yml$/u,
    suite: 'runner-smoke',
  }),
  Object.freeze({
    pattern: /^\.github\/workflows\/windows-firefox-canary\.yml$/u,
    suite: 'windows-bootstrap-ajax',
  }),
  Object.freeze({
    pattern: /^\.github\/actions\/restore-windows-runner-dns\/action\.yml$/u,
    suite: 'windows-bootstrap-ajax',
  }),
]);

/**
 * Resolves which runner-diagnostic suites are required for changed Windows runner files.
 * Suites are deduplicated in rule order; matched files are deduplicated in input order.
 *
 * @param {string[]} changedFiles
 * @returns {{ required: boolean; suites: string[]; matchedFiles: string[] }}
 */
export function resolveWindowsRunnerDiagnosticRequirement(changedFiles = []) {
  const files = Array.from(new Set(Array.isArray(changedFiles) ? changedFiles : []));
  const matchedFiles = [];
  const suites = [];

  for (const rule of WINDOWS_RUNNER_DIAGNOSTIC_RULES) {
    const ruleMatches = files.filter((filePath) => rule.pattern.test(String(filePath)));
    if (ruleMatches.length === 0) continue;

    for (const filePath of ruleMatches) {
      if (!matchedFiles.includes(filePath)) matchedFiles.push(filePath);
    }
    if (!suites.includes(rule.suite)) suites.push(rule.suite);
  }

  return {
    required: suites.length > 0,
    suites,
    matchedFiles,
  };
}

export const VERIFY_DOMAIN_POLICY_DEFINITIONS = [
  {
    name: 'workflow-definition',
    patterns: [
      '^\\.github/workflows/.+\\.ya?ml$',
      '^\\.github/actions/.+/action\\.ya?ml$',
      '^config/production-readonly-commands\\.json$',
      '^config/github-known-hosts$',
    ],
    capabilities: {
      ciRelevant: true,
      releaseAutomationSafe: true,
      verificationScope: 'release-automation',
    },
    ...releasePolicy(),
  },
  {
    name: 'windows-runner-workflow',
    patterns: [
      '^\\.github/workflows/windows-production-bootstrap-canary\\.yml$',
      '^\\.github/workflows/production-client-update-canary\\.yml$',
      '^\\.github/workflows/windows-firefox-canary\\.yml$',
      '^\\.github/workflows/self-hosted-windows-runner-smoke\\.yml$',
      '^\\.github/actions/restore-windows-runner-dns/action\\.yml$',
    ],
    capabilities: {
      ciRelevant: true,
      releaseAutomationSafe: true,
      verificationScope: 'release-automation',
      windowsRunnerDiagnosticRequired: true,
    },
    ...releasePolicy(),
  },
  {
    name: 'root-dependency-contract',
    patterns: ['^package(?:-lock)?\\.json$'],
    capabilities: {
      ciRelevant: true,
      verificationScope: 'full',
    },
    ...releasePolicy(),
  },
  {
    name: 'root-package-contract',
    patterns: ['^\\.gitmodules$'],
    capabilities: {
      ciRelevant: true,
      releaseAutomationSafe: true,
      verificationScope: 'release-automation',
    },
    ...releasePolicy(),
  },
  {
    name: 'docker-runtime',
    patterns: [
      '^docker/.+$',
      '^config/deploy-targets\\.json$',
      '^scripts/(?:retire-windows-offline-installer-legacy-storage|windows-offline-installer-volume-smoke)\\.mjs$',
    ],
    capabilities: { ciRelevant: true, verificationScope: 'ops-regression' },
    ...releasePolicy(),
  },
  {
    name: 'observability-ops',
    patterns: [
      '^docker/observability/.+$',
      '^scripts/(?:generate-observability-filter|start-observability|observability-leak-smoke|apply-grafana-alerts|apply-grafana-probes|observability-alerts-smoke)\\.(?:mjs|sh)$',
      '^scripts/lib/grafana-api\\.mjs$',
      '^tests/observability-.+\\.test\\.ts$',
    ],
    capabilities: { ciRelevant: true, verificationScope: 'ops-regression' },
    ...releasePolicy(),
  },
  {
    name: 'maintained-docs',
    patterns: [
      '^README\\.md$',
      '^AGENTS\\.md$',
      '^docs/(?:INDEX|DOCKER|SECRETS|SESSION_SECURITY_MODEL|verification-matrix)\\.md$',
      '^docs/evaluation/.+\\.md$',
      '^docs/archive/README\\.md$',
      '^docs/plans/README\\.md$',
      '^docs/contracts/.+\\.md$',
      '^docs/runbooks/.+\\.md$',
      '^docs/adr/.+\\.md$',
      '^scripts/verify-docs\\.mjs$',
      '^tests/docs-verification\\.test\\.ts$',
    ],
    capabilities: { ciRelevant: true, verificationScope: 'ops-regression' },
    ...releasePolicy(),
  },
  {
    name: 'deploy-shell',
    patterns: [
      '^scripts/lib/(?:deploy-runtime-executor|deployment-ledger)\\.sh$',
      '^tests/(?:deploy-runtime-executor|deploy-runtime-boundary-guards|deployment-ledger|production-runtime-projection|production-adapter-failures|production-recovery-authority|production-durable-state-workflow|staging-runtime-projection)\\.test\\.ts$',
      '^scripts/(?:deploy-.+|detect-email-delivery-risk|detect-windows-firefox-risk|package-production-recovery-bundle|production-deployment-diagnostic|production-recovery-authority|promote-production-recovery-authority|rollback-.+|persist-.+|run-migrations(?:-docker|-image)?|run-staging-release-gate|tag-production-release|verify-production-promotion-ready|verify-staging-release-state)\\.sh$',
      '^scripts/lib/(?:deployment-state|deployment-transaction|production-deployment-diagnostic-fallback|production-host-contract|production-recovery-artifact|production-recovery-contract|production-recovery-executor|release-execution|release-risk|release-risk-policy|release-runtime|release-state|remote-bootstrap|remote-deploy-scaffold|deploy-production-context|deploy-production-runtime|rollback-executor|rollback-readiness|staging-gates|staging-rollback)\\.sh$',
    ],
    capabilities: { ciRelevant: true, verificationScope: 'ops-regression' },
    ...releasePolicy(),
  },
  {
    name: 'release-cli',
    patterns: [
      '^scripts/(?:production-readiness|release-promote|release-preflight|release-status|promotion-evidence-cli|verify-candidate-tooling|check-scripts-typecheck|classify-nightly-run|describe-promotion|prepare-promotion-state|promotion-result)\\.mjs$',
      '^scripts/(?:check-npm-audit-critical|cleanup-client-canary|create-production-windows-bootstrap-canary|create-production-linux-bootstrap-canary|decide-windows-canary-reuse|detect-ci-relevant-changes|enrollment-download-canary|firefox-release-evidence|firefox-release-version|linux-ajax-auto-allow-canary|measure-ci-cache|measure-ci-routing|measure-release-candidate-timings|openpath-required-checks|prepromotion-runner-rehearsal|print-verify-report-summary|production-enrollment-download-canary|release-images|release-risk-cli|release-state-cli|release-verifier-package|resolve-deployed-release-state|resolve-firefox-release-assets-cache|resolve-latest-verifier-image|resolve-openpath-linux-agent-version|resolve-release-candidate-diff-base|run-ci-regression|summarize-linux-ajax-auto-allow-evidence|verify-full|verify-release-manifest-platforms|wait-for-release-candidate|windows-ajax-auto-allow-canary|write-release-evidence)\\.(?:mjs|ts)$',
    ],
    capabilities: {
      ciRelevant: true,
      releaseAutomationSafe: true,
      verificationScope: 'release-automation',
    },
    ...releasePolicy(),
  },
  {
    name: 'release-library',
    patterns: [
      '^scripts/lib/(?:github-actions-remote|production-tag-push|smoke-release-state-reader|staging-ghcr-auth)\\.sh$',
      '^scripts/lib/(?:production-readiness|promotion-announcement|promotion-state|release-candidate-resolution|release-orchestration|release-transcript|release-preflight|release-status-collector)\\.mjs$',
      '^scripts/lib/(?:ajax-auto-allow-canary-harness|ajax-auto-allow-canary-runtime|auto-allow-boundary-evidence|deployed-release-state|firefox-release-version|firefox-remote-automation-locks|github-actions|github-actions-artifacts|github-actions-diagnostic-client|linux-auto-allow-canary-evidence|migration-risk-classifier|nightly-failure-classification|openpath-ci-checks|prepromotion-runner-rehearsal|production-executor-scenario|production-host-contract|promotion-eligibility|regression-plan|release-candidate|release-candidate-components|release-candidate-diff-base|release-cli|release-evidence|release-images|release-risk|release-risk-policy|release-state-contract|release-verifier-contract|resolve-latest-verifier-image|rollback-executor|runner-diagnostic-execution|verification-catalog|verification-report-contract|verify-report-consumer|windows-ajax-auto-allow-runtime|windows-auto-allow-canary-evidence|windows-canary-reuse)\\.mjs$',
    ],
    capabilities: {
      ciRelevant: true,
      releaseAutomationSafe: true,
      verificationScope: 'release-automation',
    },
    ...releasePolicy(),
  },
  {
    name: 'verify-library',
    patterns: ['^scripts/lib/(?:verify-.+|verification-stage-runners|verify-domain-policy)\\.ts$'],
    capabilities: {
      ciRelevant: true,
      releaseAutomationSafe: true,
      verificationScope: 'release-automation',
    },
    ...releasePolicy(),
  },
  {
    name: 'release-contract-test',
    patterns: [
      '^tests/(?:production-readiness|promotion-announcement|promotion-result|promotion-state-security|production-promotion-workflow|tag-production-push|release-candidate-resolution|release-orchestration|release-promote-rc-first|release-promote-resume|release-preflight|release-status|candidate-tooling-provenance|check-scripts-typecheck|data-tasks-registry|nightly-failure-classification|regression-plan-layout)\\.test\\.ts$',
      '^tests/(?:ajax-auto-allow-canary-harness|ci-cache-measurement|ci-routing-measurement|cleanup-client-canary|deploy-intent|deployed-release-state|deployment(?:-foundation|-staging-release|-runtime-contracts)?|firefox-release-assets-cache|firefox-release-version|firefox-remote-automation-locks|github-actions-artifacts|github-actions-remote|linux-auto-allow-canary|linux-ajax-auto-allow-canary|npm-audit-critical|openpath-required-checks|prepromotion-runner-rehearsal|production-enrollment-download-canary|production-executor-fault-injection|production-executor-hermetic|production-executor-state|production-executor-workflow|production-readonly-key|production-remote-regressions|promotion-eligibility|release-candidate-components|release-candidate-diff-base|release-candidate-timings|release-cli|release-evidence|release-images|release-manifest-platforms|release-risk|release-risk-policy|release-state-cli|resolve-latest-verifier-image|rollback-executor|smoke-release-state-workflow|staging-gates|verification-pipeline|verify-cache|verify-plan|verify-report|verify-runtime|wait-for-release-candidate|windows-ajax-auto-allow-runtime|workflow(?:-core|-deploy|-production-client-canary|-release-candidate|-config|-production-executor)?)\\.test\\.ts$',
    ],
    capabilities: {
      ciRelevant: true,
      releaseAutomationSafe: true,
      verificationScope: 'release-automation',
    },
    ...releasePolicy(),
  },
  {
    name: 'release-test-helper',
    patterns: [
      '^tests/helpers/release-fixtures\\.ts$',
      '^tests/helpers/client-canary-cleanup\\.ts$',
    ],
    capabilities: {
      ciRelevant: true,
      releaseAutomationSafe: true,
      verificationScope: 'release-automation',
    },
    ...releasePolicy(),
  },
  {
    name: 'release-fixture',
    patterns: ['^tests/fixtures/release/.+$'],
    capabilities: {
      ciRelevant: true,
      releaseAutomationSafe: true,
      verificationScope: 'release-automation',
    },
    ...releasePolicy(),
  },
  {
    name: 'submodule-link',
    patterns: ['^upstream/openpath$'],
    capabilities: { ciRelevant: true },
    ...releasePolicy(),
  },
  {
    name: 'classroompath-workspace-manifest',
    patterns: ['^(?!upstream/openpath(?:/|$)).+/package\\.json$'],
    capabilities: { ciRelevant: true },
    ...applicationPolicy(),
  },
  {
    name: 'api-source',
    patterns: ['^api/src/.*\\.(?:ts|tsx)$'],
    capabilities: { ciRelevant: true, needsCoverage: 'api' },
    ...applicationPolicy(),
  },
  {
    name: 'spa-source',
    patterns: ['^react-spa/src/.*\\.(?:ts|tsx)$'],
    capabilities: { ciRelevant: true, needsCoverage: 'spa' },
    ...applicationPolicy(),
  },
  {
    name: 'api-test-or-contract',
    patterns: ['^api/(?:tests|scripts)/.+$', '^tests/e2e/.+$'],
    capabilities: { ciRelevant: true },
    ...applicationPolicy(),
  },
  {
    name: 'shared-workspace-source',
    patterns: ['^(?:contracts|presenters|trpc-contract|testkit)/src/.+$'],
    capabilities: { ciRelevant: true },
    ...applicationPolicy(),
  },
];

export const VERIFICATION_PIPELINE_DEFINITIONS = {
  full: {
    beforeAll: ['cleanup-stale-verification-projects', 'cleanup-verification'],
    stages: [
      {
        id: 'test-file-coverage',
        label: 'Test file coverage inventory',
        cache: 'diff-safe',
        runner: 'test-file-coverage',
        progressLabel: '0/5',
        heading: 'Checking test file coverage...',
      },
      {
        id: 'build',
        label: 'Build all packages',
        cache: 'diff-safe',
        runner: 'build',
        progressLabel: '1/5',
        heading: 'Building all packages...',
        before: ['start-test-postgres'],
        after: ['wait-for-postgres-and-derive-db-env'],
      },
      {
        id: 'static-analysis',
        label: 'Static analysis',
        cache: 'diff-safe',
        runner: 'static-analysis',
        progressLabel: '2/5',
        heading: 'Static analysis (parallel: typecheck, lint, format)...',
      },
      {
        id: 'security-and-size',
        label: 'Security and size checks',
        cache: 'diff-safe',
        runner: 'security-and-size',
        progressLabel: '3/5',
        heading: 'Security and size checks (parallel)...',
      },
      {
        id: 'tests',
        label: 'Unit and integration tests',
        cache: 'never',
        runner: 'tests',
        progressLabel: '4/5',
        heading: 'Running tests...',
      },
      {
        id: 'coverage-gate',
        label: 'Changed-file coverage gate',
        cache: 'diff-safe',
        runner: 'coverage-gate',
        progressLabel: '4/5',
        heading: 'Checking coverage on changed files (if any)...',
      },
      {
        id: 'playwright-e2e',
        label: 'Playwright E2E',
        cache: 'never',
        runner: 'playwright-e2e',
        progressLabel: '5/5',
        heading: 'E2E Playwright tests...',
        before: ['stop-openpath-api', 'kill-orphaned-dev-ports'],
      },
    ],
  },
  'ops-regression': {
    banner: {
      lines: [
        '⚡ OPTIMIZATION: Operational automation-only diff detected',
        '→ Running deployment/workflow regression instead of full product verification',
      ],
    },
    stages: [
      {
        id: 'format-and-secrets',
        label: 'Format and secret checks',
        cache: 'diff-safe',
        runner: 'format-and-secrets',
        progressLabel: '1/2',
        heading: 'Format and secret checks...',
      },
      {
        id: 'ops-regression',
        label: 'Operational regression',
        cache: 'diff-safe',
        runner: 'ops-regression',
        progressLabel: '2/2',
        heading: 'Operational regression...',
      },
    ],
  },
  'release-automation': {
    banner: {
      lines: [
        '⚡ OPTIMIZATION: Release automation-only diff detected',
        '→ Running targeted workflow/release regression instead of full product verification',
      ],
    },
    stages: [
      {
        id: 'format-and-secrets',
        label: 'Format and secret checks',
        cache: 'diff-safe',
        runner: 'format-and-secrets',
        progressLabel: '1/2',
        heading: 'Format and secret checks...',
      },
      {
        id: 'release-automation-regression',
        label: 'Release automation regression',
        cache: 'diff-safe',
        runner: 'release-automation-regression',
        progressLabel: '2/2',
        heading: 'Release automation regression...',
      },
    ],
  },
};

export const VERIFICATION_STAGE_DEFINITIONS = Object.fromEntries(
  Object.entries(VERIFICATION_PIPELINE_DEFINITIONS).map(([scope, pipeline]) => [
    scope,
    pipeline.stages.map(({ after, before, heading, progressLabel, runner, ...stage }) => stage),
  ])
);

export const REGRESSION_PLAN_DEFINITIONS = {
  ci: {
    files: [
      'tests/production-readiness.test.ts',
      'tests/release-candidate-resolution.test.ts',
      'tests/release-promote-rc-first.test.ts',
      'tests/release-promote-resume.test.ts',
      'tests/release-orchestration.test.ts',
      'tests/release-preflight.test.ts',
      'tests/canonical-operator-tooling.test.ts',
      'tests/windows-runner-lease.test.ts',
      'tests/windows-integrity-refresh.test.ts',
      'tests/candidate-openpath-checkout.test.ts',
      'tests/prepromotion-fleet-soak.test.ts',
      'tests/promote-candidate-wrapper.test.ts',
      'tests/promotion-announcement.test.ts',
      'tests/promotion-result.test.ts',
      'tests/promotion-state-security.test.ts',
      'tests/tag-production-push.test.ts',
      'tests/release-status.test.ts',
      'tests/candidate-tooling-provenance.test.ts',
      'tests/deployment-ledger.test.ts',
      'tests/deploy-runtime-executor.test.ts',
      'tests/deploy-runtime-boundary-guards.test.ts',
      'tests/production-durable-state-workflow.test.ts',
      'tests/production-runtime-projection.test.ts',
      'tests/staging-runtime-projection.test.ts',
      'tests/production-recovery-authority.test.ts',
      'tests/check-scripts-typecheck.test.ts',
      'tests/regression-plan-layout.test.ts',
      'tests/data-tasks-registry.test.ts',
      'tests/docs-verification.test.ts',
      'tests/agent-docs-consistency.test.ts',
      'tests/deployment-foundation.test.ts',
      'tests/deployment-staging-release.test.ts',
      'tests/deployment-runtime-contracts.test.ts',
      'tests/production-executor-fault-injection.test.ts',
      'tests/production-executor-hermetic.test.ts',
      'tests/production-executor-state.test.ts',
      'tests/production-remote-regressions.test.ts',
      'tests/rollback-executor.test.ts',
      'tests/firefox-release-version.test.ts',
      'tests/firefox-release-metadata.test.ts',
      'tests/github-actions-remote.test.ts',
      'tests/smoke-release-state-workflow.test.ts',
      'tests/staging-gates.test.ts',
      'api/tests/openpath-proxy-policy.test.ts',
      'tests/openpath-required-checks.test.ts',
      'tests/release-cli.test.ts',
      'tests/release-candidate-components.test.ts',
      'tests/release-candidate-diff-base.test.ts',
      'tests/release-candidate-timings.test.ts',
      'tests/release-evidence.test.ts',
      'tests/deployed-release-state.test.ts',
      'tests/release-images.test.ts',
      'tests/release-manifest-platforms.test.ts',
      'tests/release-risk.test.ts',
      'tests/release-risk-policy.test.ts',
      'tests/release-state-cli.test.ts',
      'tests/resolve-latest-verifier-image.test.ts',
      'tests/release-gate-policy.test.ts',
      'tests/wait-for-release-candidate.test.ts',
      'tests/windows-offline-installer-legacy-retirement.test.ts',
      'tests/windows-offline-installer-volume-runtime.test.ts',
      'tests/observability-filter.test.ts',
      'tests/observability-compose.test.ts',
      'tests/observability-alerts.test.ts',
      'tests/observability-probes.test.ts',
      'tests/observability-start.test.ts',
      'tests/observability-provision.test.ts',
    ],
  },
  'workflow-config': {
    files: [
      'tests/ci-cache-measurement.test.ts',
      'tests/ci-routing-measurement.test.ts',
      'tests/dependency-routing.test.ts',
      'tests/workflow-core.test.ts',
      'tests/workflow-deploy.test.ts',
      'tests/workflow-production-client-canary.test.ts',
      'tests/cleanup-client-canary.test.ts',
      'tests/workflow-release-candidate.test.ts',
      'tests/production-promotion-workflow.test.ts',
      'tests/production-executor-workflow.test.ts',
    ],
  },
  // Script and ops contract suites that no other plan runs. Every root suite must
  // be in a plan or in REGRESSION_PLAN_EXCLUSIONS (tests/regression-plan-layout.test.ts).
  'ops-contracts': {
    files: [
      'tests/ajax-auto-allow-canary-harness.test.ts',
      'tests/auto-allow-boundary-evidence.test.ts',
      'tests/auto-allow-observation.test.ts',
      'tests/canary-progress.test.ts',
      'tests/check-operator-config.test.ts',
      'tests/ci-signal-policy.test.ts',
      'tests/ci-workflow-hygiene.test.ts',
      'tests/deploy-intent.test.ts',
      'tests/deploy-payload.test.ts',
      'tests/deployment-docker-tools.test.ts',
      'tests/deployment-remote-bootstrap.test.ts',
      'tests/deployment-runtime-config.test.ts',
      'tests/destructive-runner-guard.test.ts',
      'tests/failure-brief.test.ts',
      'tests/firefox-release-assets-cache.test.ts',
      'tests/firefox-remote-automation-locks.test.ts',
      'tests/generate-staging-windows-installer.test.ts',
      'tests/ghcr-preflight.test.ts',
      'tests/git-process.test.ts',
      'tests/github-actions-chronic-failures.test.ts',
      'tests/github-actions-health.test.ts',
      'tests/linux-ajax-auto-allow-canary.test.ts',
      'tests/linux-auto-allow-canary.test.ts',
      'tests/linux-student-evidence-summary.test.ts',
      'tests/network-retry.test.ts',
      'tests/nightly-failure-classification.test.ts',
      'tests/nightly-watchdog.test.ts',
      'tests/npm-audit-critical.test.ts',
      'tests/openpath-linux-agent-version.test.ts',
      'tests/openpath-pointer-publishability.test.ts',
      'tests/openpath-prerelease-recovery.test.ts',
      'tests/openpath-promotion-contract.test.ts',
      'tests/openpath-promotion-verifier.test.ts',
      'tests/ops-contracts.test.ts',
      'tests/prepromotion-runner-rehearsal.test.ts',
      'tests/production-adapter-failures.test.ts',
      'tests/production-enrollment-download-canary.test.ts',
      'tests/production-readonly-key.test.ts',
      'tests/production-recovery-preflight.test.ts',
      'tests/promotion-eligibility-contract.test.ts',
      'tests/promotion-eligibility.test.ts',
      'tests/promotion-tag-identity.test.ts',
      'tests/public-surface-checker.test.ts',
      'tests/release-bundle-production-contract.test.ts',
      'tests/release-bundle-state.test.ts',
      'tests/release-bundle-workflow.test.ts',
      'tests/release-bundle.test.ts',
      'tests/release-candidate-bundle.test.ts',
      'tests/release-evidence-bundle.test.ts',
      'tests/release-execution.test.ts',
      'tests/release-gate-client.test.ts',
      'tests/release-manifest.test.ts',
      'tests/release-plan.test.ts',
      'tests/remote-helper-contracts.test.ts',
      'tests/resolve-ssh-host.test.ts',
      'tests/resolve-windows-offline-installer-template-pin.test.ts',
      'tests/resolved-fetch.test.ts',
      'tests/runner-diagnostic-execution.test.ts',
      'tests/runner-diagnostic.test.ts',
      'tests/runtime-environment-policy.test.ts',
      'tests/smoke-trpc-envelope.test.ts',
      'tests/staging-equivalent-harness.test.ts',
      'tests/staging-ghcr-preflight-retry.test.ts',
      'tests/staging-linux-bootstrap-gate.test.ts',
      'tests/stripe-billing-setup.test.ts',
      'tests/tenant-group-rules.test.ts',
      'tests/verify-production-host-state.test.ts',
      'tests/wait-for-manifest-digest.test.ts',
      'tests/windows-ajax-auto-allow-runtime.test.ts',
      'tests/windows-ajax-browser-checks.test.ts',
      'tests/windows-bootstrap-gate.test.ts',
      'tests/windows-offline-installer-architecture.test.ts',
      'tests/windows-offline-installer-canary.test.ts',
      'tests/windows-runner-recovery.test.ts',
    ],
  },
  'release-automation': {
    include: ['ci', 'workflow-config', 'ops-contracts'],
    files: [
      'tests/github-actions-artifacts.test.ts',
      'tests/verification-pipeline.test.ts',
      'tests/verify-cache.test.ts',
      'tests/verify-plan.test.ts',
      'tests/verify-report.test.ts',
      'tests/verify-runtime.test.ts',
    ],
  },
};

// Root suites deliberately outside every regression plan, each with the reason.
export const REGRESSION_PLAN_EXCLUSIONS = {
  'tests/deployment.test.ts':
    'Aggregator that only imports the sharded deployment suites, which the ci plan runs directly.',
  'tests/workflow-config.test.ts':
    'Aggregator that only imports the sharded workflow suites, which the workflow-config plan runs directly.',
  'tests/smoke.test.ts':
    'Live smoke suite: every test is skipped unless SMOKE_TEST_URL points at a deployed host (npm run test:smoke:staging|production).',
  'tests/release-gate.test.ts':
    'Live mutating gate: skipped unless RELEASE_GATE_URL and RELEASE_GATE_ALLOW_MUTATIONS target a deployed host (npm run test:release-gate).',
};

export function compileCatalogPattern(pattern) {
  return new RegExp(String(pattern));
}

export function flattenVerifyDomainPolicies(definitions = VERIFY_DOMAIN_POLICY_DEFINITIONS) {
  return definitions.flatMap((definition) =>
    definition.patterns.map((pattern) => ({
      capabilities: definition.capabilities,
      name: definition.name,
      owner: definition.owner,
      pattern: compileCatalogPattern(pattern),
      releaseGates: [...(definition.releaseGates ?? [])],
      requiredApprovals: [...(definition.requiredApprovals ?? [])],
      reviewers: [...(definition.reviewers ?? [])],
    }))
  );
}

export function summarizeVerificationDomains(
  filePaths,
  definitions = VERIFY_DOMAIN_POLICY_DEFINITIONS
) {
  const compiledDefinitions = flattenVerifyDomainPolicies(definitions);
  const matchedDomains = [];

  for (const filePath of filePaths) {
    for (const definition of compiledDefinitions) {
      if (definition.pattern.test(filePath)) {
        matchedDomains.push(definition);
      }
    }
  }

  return {
    ciRelevant:
      matchedDomains.length > 0 &&
      matchedDomains.some((domain) => domain.capabilities.ciRelevant !== false),
    matchedDomains: [...new Set(matchedDomains.map((domain) => domain.name))],
    owners: [...new Set(matchedDomains.map((domain) => domain.owner))],
    releaseGates: [...new Set(matchedDomains.flatMap((domain) => domain.releaseGates ?? []))],
    requiredApprovals: [
      ...new Set(matchedDomains.flatMap((domain) => domain.requiredApprovals ?? [])),
    ],
    reviewers: [...new Set(matchedDomains.flatMap((domain) => domain.reviewers ?? []))],
  };
}

export function getVerificationStageDefinition(scope, stageId) {
  return (
    (VERIFICATION_PIPELINE_DEFINITIONS[scope]?.stages ?? []).find(
      (stage) => stage.id === stageId
    ) ?? null
  );
}

export function getVerificationPipelineDefinition(scope) {
  return VERIFICATION_PIPELINE_DEFINITIONS[scope] ?? null;
}

export function resolveRegressionPlan(name, seen = new Set()) {
  const normalizedName = String(name ?? '').trim();
  if (!normalizedName) {
    throw new Error('Regression plan name cannot be empty');
  }

  if (seen.has(normalizedName)) {
    return [];
  }

  const plan = REGRESSION_PLAN_DEFINITIONS[normalizedName];
  if (!plan) {
    throw new Error(`Unknown regression plan: ${normalizedName}`);
  }

  seen.add(normalizedName);

  const files = [];
  for (const includedPlan of plan.include ?? []) {
    files.push(...resolveRegressionPlan(includedPlan, seen));
  }

  files.push(...(plan.files ?? []));
  return [...new Set(files)];
}
