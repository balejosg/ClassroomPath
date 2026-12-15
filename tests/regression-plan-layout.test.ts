import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { describe, test } from 'node:test';

import { resolveRegressionPlan } from '../scripts/lib/regression-plan.mjs';
import { REGRESSION_PLAN_EXCLUSIONS } from '../scripts/lib/verification-catalog.mjs';

describe('regression plan layout', () => {
  test('canonical CI commands execute exact release reader and SSH wrapper suites once', () => {
    const required = [
      'tests/github-actions-remote.test.ts',
      'tests/smoke-release-state-workflow.test.ts',
    ];

    for (const planName of ['ci', 'release-automation']) {
      const plan = resolveRegressionPlan(planName);
      for (const file of required) {
        assert.equal(
          plan.filter((entry) => entry === file).length,
          1,
          `${planName} should execute ${file} exactly once`
        );
      }
    }
  });

  test('CI and release automation retain the release operations acceptance suites', () => {
    const required = [
      'tests/production-readiness.test.ts',
      'tests/release-candidate-resolution.test.ts',
      'tests/release-promote-rc-first.test.ts',
      'tests/release-promote-resume.test.ts',
      'tests/release-orchestration.test.ts',
      'tests/release-preflight.test.ts',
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
    ];
    for (const plan of ['ci', 'release-automation']) {
      const files = resolveRegressionPlan(plan);
      for (const file of required) assert.ok(files.includes(file), `${plan} omits ${file}`);
    }
  });

  test('ci and workflow regression plans target sharded ops suites instead of monoliths', () => {
    const ciPlan = resolveRegressionPlan('ci');
    const workflowPlan = resolveRegressionPlan('workflow-config');
    const releaseAutomationPlan = resolveRegressionPlan('release-automation');

    assert.ok(
      ciPlan.includes('tests/docs-verification.test.ts') &&
        ciPlan.includes('tests/deployment-foundation.test.ts') &&
        ciPlan.includes('tests/deployment-staging-release.test.ts') &&
        ciPlan.includes('tests/deployment-runtime-contracts.test.ts'),
      'CI regression should target the sharded deployment suites'
    );
    assert.ok(
      workflowPlan.includes('tests/workflow-core.test.ts') &&
        workflowPlan.includes('tests/workflow-deploy.test.ts') &&
        workflowPlan.includes('tests/workflow-production-client-canary.test.ts') &&
        workflowPlan.includes('tests/workflow-release-candidate.test.ts'),
      'workflow-config regression should target the sharded workflow suites'
    );
    assert.ok(
      !ciPlan.includes('tests/deployment.test.ts') &&
        !workflowPlan.includes('tests/workflow-config.test.ts'),
      'regression plans should stop targeting the old monolithic wrapper suites directly'
    );
    assert.ok(
      releaseAutomationPlan.includes('tests/workflow-core.test.ts') &&
        releaseAutomationPlan.includes('tests/workflow-deploy.test.ts') &&
        releaseAutomationPlan.includes('tests/workflow-production-client-canary.test.ts') &&
        releaseAutomationPlan.includes('tests/workflow-release-candidate.test.ts') &&
        releaseAutomationPlan.includes('tests/verification-pipeline.test.ts'),
      'release automation regression should compose the sharded workflow suites with the release verification suites'
    );
  });

  test('every root test suite runs in CI unless it is excluded with a reason', () => {
    // check-test-files.sh only proves a test file exists. Without this, 64 suites
    // (including a broken one) sat outside every plan and never ran anywhere.
    const rootSuites = readdirSync(new URL('.', import.meta.url))
      .filter((name) => name.endsWith('.test.ts'))
      .map((name) => `tests/${name}`);
    const ciSuites = new Set(resolveRegressionPlan('release-automation'));
    const excluded = new Map(Object.entries(REGRESSION_PLAN_EXCLUSIONS));

    const unplanned = rootSuites.filter((file) => !ciSuites.has(file) && !excluded.has(file));
    assert.deepEqual(unplanned, [], 'add these suites to a regression plan');

    for (const [file, reason] of excluded) {
      assert.ok(rootSuites.includes(file), `stale exclusion: ${file} does not exist`);
      assert.ok(!ciSuites.has(file), `${file} is both excluded and planned`);
      assert.ok(String(reason).trim().length > 20, `${file} needs a real exclusion reason`);
    }
  });
});
