import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';

import {
  findWorkflowJob,
  findWorkflowStepByName,
  readProjectText,
  readProjectWorkflow,
  type WorkflowDefinition,
} from './helpers/ops-contracts.ts';
import { evaluateWindowsCanaryReuse } from '../scripts/lib/windows-canary-reuse.mjs';

type WorkflowJob = {
  needs?: string | string[];
  uses?: string;
  environment?: string | { name?: string };
  outputs?: Record<string, string>;
  steps?: Array<{
    name?: string;
    if?: string;
    env?: Record<string, unknown>;
    run?: string;
    with?: Record<string, unknown>;
    shell?: string;
  }>;
};

function readWorkflow(relativePath: string): WorkflowDefinition {
  return readProjectWorkflow(relativePath);
}

function readText(relativePath: string): string {
  return readProjectText(relativePath);
}

function normalizeNeeds(needs: WorkflowJob['needs']): string[] {
  if (!needs) {
    return [];
  }

  return Array.isArray(needs) ? needs : [needs];
}

function assertOpenPathSubmoduleResetBeforeRecursiveCheckout(
  workflowRelativePath: string,
  jobName: string
): void {
  const workflow = readWorkflow(workflowRelativePath);
  const job = findWorkflowJob(workflow, jobName);
  const steps = job.steps ?? [];
  const resetStepIndex = steps.findIndex(
    (step) => step.name === 'Reset OpenPath submodule checkout'
  );
  const checkoutStepIndex = steps.findIndex(
    (step) => step.uses === 'actions/checkout@v7' && step.with?.submodules === 'recursive'
  );

  assert.ok(resetStepIndex >= 0, `${workflowRelativePath} must reset stale submodule state`);
  assert.ok(checkoutStepIndex >= 0, `${workflowRelativePath} must checkout the pinned commit`);
  assert.ok(
    resetStepIndex < checkoutStepIndex,
    `${workflowRelativePath} must reset stale submodule state before checkout`
  );

  const resetStep = steps[resetStepIndex];
  const checkoutStep = steps[checkoutStepIndex];
  const resetScript = String(resetStep?.run ?? '');

  assert.equal(resetStep?.shell, 'bash');
  assert.equal(resetStep?.['working-directory'], '${{ runner.temp }}');
  assert.match(resetScript, /GITHUB_WORKSPACE:-/);
  assert.match(resetScript, /""\|"\/"/);
  assert.match(resetScript, /\$GITHUB_WORKSPACE\/upstream\/openpath/);
  assert.match(resetScript, /\$GITHUB_WORKSPACE\/\.git\/modules\/upstream\/openpath/);
  assert.equal(checkoutStep?.uses, 'actions/checkout@v7');
  assert.equal(checkoutStep?.with?.submodules, 'recursive');
}

function assertGitHubCliAvailableBeforeInstallAndResolve(
  workflowRelativePath: string,
  jobName: string,
  resolveStepName: string
): void {
  const workflow = readWorkflow(workflowRelativePath);
  const job = findWorkflowJob(workflow, jobName);
  const steps = job.steps ?? [];
  const setupNodeStepIndex = steps.findIndex((step) => step.name === 'Setup Node.js');
  const ghStepIndex = steps.findIndex((step) => step.name === 'Ensure GitHub CLI');
  const installStepIndex = steps.findIndex((step) => step.name === 'Install dependencies');
  const resolveStepIndex = steps.findIndex((step) => step.name === resolveStepName);

  assert.ok(setupNodeStepIndex >= 0, `${workflowRelativePath} must set up Node.js`);
  assert.ok(ghStepIndex >= 0, `${workflowRelativePath} must ensure GitHub CLI exists`);
  assert.ok(installStepIndex >= 0, `${workflowRelativePath} must install dependencies`);
  assert.ok(resolveStepIndex >= 0, `${workflowRelativePath} must define ${resolveStepName}`);
  assert.ok(
    setupNodeStepIndex < ghStepIndex && ghStepIndex < installStepIndex,
    `${workflowRelativePath} must provision GitHub CLI before dependency install`
  );
  assert.ok(
    ghStepIndex < resolveStepIndex,
    `${workflowRelativePath} must provision GitHub CLI before ${resolveStepName}`
  );

  const ghStep = steps[ghStepIndex];
  const ghScript = String(ghStep?.run ?? '');

  assert.equal(ghStep?.shell, 'bash');
  assert.equal(ghStep?.env?.GH_CLI_VERSION, '2.83.0');
  assert.match(ghScript, /command -v gh/);
  assert.match(ghScript, /gh_\$\{GH_CLI_VERSION\}_linux_\$\{gh_arch\}\.tar\.gz/);
  assert.match(ghScript, /GITHUB_PATH/);
  assert.match(ghScript, /gh --version/);
}

function assertNightlyStagingCandidateGate(
  workflow: WorkflowDefinition,
  workflowText: string
): void {
  const jobs = workflow.jobs ?? {};
  const job = findWorkflowJob(workflow, 'deploy-current-main-to-staging');
  const verifyJob = findWorkflowJob(workflow, 'verify-production-promotion-readiness');
  const workflowDispatchInputs = workflow.on?.workflow_dispatch?.inputs ?? {};
  const prepareSshStep = findWorkflowStepByName(job, 'Prepare SSH keys');
  const deployStep = findWorkflowStepByName(job, 'Deploy staging');
  const promotionReadyStep = findWorkflowStepByName(
    verifyJob,
    'Verify production promotion readiness'
  );
  const verifyGhStep = findWorkflowStepByName(verifyJob, 'Ensure GitHub CLI');
  const persistStep = findWorkflowStepByName(
    findWorkflowJob(workflow, 'persist-windows-staging-bootstrap-canary'),
    'Persist canary evidence to staging release state'
  );

  assert.ok(!('dry_run' in workflowDispatchInputs));
  assert.equal(prepareSshStep.if, undefined);
  assert.equal(deployStep.if, undefined);
  assert.deepEqual(Object.keys(workflowDispatchInputs), ['nightly']);
  // The classroom train owns canary publication; the nightly only reports its staging deploy,
  // from a step that runs after that deploy succeeded.
  assert.equal(
    jobs['deploy-current-main-to-staging']?.outputs?.staging_deployed,
    '${{ steps.nightly-staging.outputs.staging_deployed }}'
  );
  assert.doesNotMatch(
    readText('.github/workflows/nightly-staging-candidate.yml'),
    /canary-slot|publish-windows-canary/u
  );
  assert.equal(prepareSshStep.shell, 'bash');
  assert.match(String(prepareSshStep.run ?? ''), /STAGING_SSH_KEY=/);
  assert.equal(
    jobs['deploy-current-main-to-staging']?.steps?.find(
      (step) => step.name === 'Install dependencies'
    )?.id,
    'install-deps'
  );
  const deployJobText = JSON.stringify(job);
  assert.match(deployJobText, /resolve-release-candidate\.err/);
  assert.match(deployJobText, /deploy-staging\.log/);
  assert.match(deployJobText, /Classify and report nightly deploy failure/);
  assert.equal(
    jobs['deploy-current-main-to-staging']?.outputs?.failure_class,
    '${{ steps.classify-failure.outputs.failure_class }}'
  );
  assert.match(String(prepareSshStep.run ?? ''), /DEPLOY_SSH_KEY=/);
  assert.equal(prepareSshStep.env?.STAGING_SSH_KEY_SECRET, '${{ secrets.STAGING_DEPLOY_SSH_KEY }}');
  assert.equal(prepareSshStep.env?.DEPLOY_SSH_KEY_SECRET, '${{ secrets.DEPLOY_SSH_KEY }}');
  assert.equal(
    deployStep.env?.STAGING_HOST,
    '${{ secrets.STAGING_DEPLOY_LAN_HOST || secrets.STAGING_DEPLOY_HOST }}'
  );
  assert.equal(
    deployStep.env?.STAGING_PORT,
    '${{ secrets.STAGING_DEPLOY_LAN_PORT || secrets.STAGING_DEPLOY_PORT }}'
  );
  assert.equal(deployStep.env?.STAGING_USER, '${{ secrets.STAGING_DEPLOY_USER }}');
  assert.ok(workflowText.includes('scripts/wait-for-release-candidate.mjs resolve-bundle'));
  assert.match(String(deployStep.run ?? ''), /npm run deploy:staging:assume-yes/);
  assert.equal(
    jobs['windows-staging-bootstrap-canary']?.uses,
    './.github/workflows/windows-production-bootstrap-canary.yml'
  );
  assert.equal(jobs['windows-staging-bootstrap-canary']?.with?.target_environment, 'staging');
  assert.match(
    String(jobs['windows-staging-bootstrap-canary']?.with?.base_url ?? ''),
    /needs\.deploy-current-main-to-staging\.outputs\.staging_url/
  );
  assert.equal(jobs['windows-staging-bootstrap-canary']?.with?.diagnostic_mode, "${{ 'false' }}");
  const nightlyCanaryRetryJob = jobs['windows-staging-bootstrap-canary-retry'];
  assert.ok(nightlyCanaryRetryJob, 'nightly Windows canary infra retry job must exist');
  assert.equal(
    nightlyCanaryRetryJob.uses,
    './.github/workflows/windows-production-bootstrap-canary.yml'
  );
  assert.deepEqual(normalizeNeeds(nightlyCanaryRetryJob.needs), [
    'deploy-current-main-to-staging',
    'windows-staging-bootstrap-canary',
  ]);
  assert.equal(nightlyCanaryRetryJob.with?.target_environment, 'staging');
  assert.match(
    String(nightlyCanaryRetryJob.with?.base_url ?? ''),
    /needs\.deploy-current-main-to-staging\.outputs\.staging_url/
  );
  assert.equal(nightlyCanaryRetryJob.with?.diagnostic_mode, "${{ 'false' }}");
  assert.equal(nightlyCanaryRetryJob.secrets, 'inherit');
  const nightlyCanaryRetryIf = String(nightlyCanaryRetryJob.if ?? '');
  assert.match(nightlyCanaryRetryIf, /^always\(\) && /);
  assert.match(
    nightlyCanaryRetryIf,
    /needs\.deploy-current-main-to-staging\.outputs\.staging_deployed == 'true'/
  );
  assert.match(
    nightlyCanaryRetryIf,
    /needs\.deploy-current-main-to-staging\.outputs\.windows_firefox_high_risk == 'true'/
  );
  assert.match(
    nightlyCanaryRetryIf,
    /needs\.windows-staging-bootstrap-canary\.result == 'failure'/
  );
  assert.match(
    nightlyCanaryRetryIf,
    /needs\.windows-staging-bootstrap-canary\.outputs\.failure_class == 'infra'/
  );
  const persistJob = findWorkflowJob(workflow, 'persist-windows-staging-bootstrap-canary');
  assert.deepEqual(normalizeNeeds(persistJob.needs), [
    'resolve-target-sha',
    'deploy-current-main-to-staging',
    'windows-staging-bootstrap-canary',
    'windows-staging-bootstrap-canary-retry',
  ]);
  const persistIf = String(persistJob.if ?? '');
  assert.match(persistIf, /^always\(\) && /);
  assert.match(persistIf, /needs\.deploy-current-main-to-staging\.result == 'success'/);
  assert.match(
    persistIf,
    /needs\.deploy-current-main-to-staging\.outputs\.windows_firefox_high_risk == 'true'/
  );
  assert.match(
    persistIf,
    /needs\.windows-staging-bootstrap-canary\.result == 'success' \|\| needs\.windows-staging-bootstrap-canary-retry\.result == 'success'/
  );
  assert.equal(
    persistStep.env?.STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT,
    '${{ needs.windows-staging-bootstrap-canary-retry.outputs.canary_result || needs.windows-staging-bootstrap-canary.outputs.canary_result }}'
  );
  assert.equal(
    persistStep.env?.STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID,
    "${{ needs.windows-staging-bootstrap-canary-retry.outputs.failure_boundary_id || needs.windows-staging-bootstrap-canary.outputs.failure_boundary_id || 'none' }}"
  );
  assert.equal(
    persistStep.env?.STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_MESSAGE,
    "${{ needs.windows-staging-bootstrap-canary-retry.outputs.failure_boundary_message || needs.windows-staging-bootstrap-canary.outputs.failure_boundary_message || 'Windows staging bootstrap canary completed successfully.' }}"
  );
  const readinessNeeds = normalizeNeeds(verifyJob.needs);
  assert.ok(readinessNeeds.includes('windows-staging-bootstrap-canary-retry'));
  const readinessIf = String(verifyJob.if ?? '');
  assert.match(
    readinessIf,
    /needs\.deploy-current-main-to-staging\.outputs\.windows_firefox_high_risk != 'true' \|\| needs\.persist-windows-staging-bootstrap-canary\.result == 'success'/
  );
  assert.doesNotMatch(
    readinessIf,
    /needs\.persist-windows-staging-bootstrap-canary\.result == 'skipped'/
  );
  assert.match(
    String(findWorkflowStepByName(verifyJob, 'Verify production promotion readiness')?.run ?? ''),
    /needs\.windows-staging-bootstrap-canary-retry\.result != 'skipped'/
  );
  assert.match(
    String(findWorkflowStepByName(job, 'Resolve nightly staging outputs')?.run ?? ''),
    /deploy-targets\.mjs get staging publicUrl/
  );
  assert.match(String(persistStep.run ?? ''), /persist-staging-windows-bootstrap-canary\.sh/);
  // main can move while the nightly runs: every later job must use the deployed commit.
  // GitHub drops a job output that contains a secret value the job can read (the SSH port
  // secret "22" is in ~1 SHA in 7), so the SHA comes from a job that reads no secrets.
  const deployedSha = '${{ needs.resolve-target-sha.outputs.sha }}';
  const resolveJob = findWorkflowJob(workflow, 'resolve-target-sha');
  assert.equal(resolveJob.outputs?.sha, '${{ steps.target.outputs.sha }}');
  assert.doesNotMatch(JSON.stringify(resolveJob), /secrets\./);
  assert.equal(job.needs, 'resolve-target-sha');
  assert.equal(job.outputs?.sha, undefined);
  assert.equal(findWorkflowStepByName(job, 'Checkout main').with?.ref, deployedSha);
  for (const laterJobName of [
    'persist-windows-staging-bootstrap-canary',
    'verify-production-promotion-readiness',
  ]) {
    assert.ok(
      normalizeNeeds(findWorkflowJob(workflow, laterJobName).needs).includes('resolve-target-sha')
    );
  }
  assert.equal(persistStep.env?.STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA, deployedSha);
  assert.equal(promotionReadyStep.env?.TARGET_SHA, deployedSha);
  for (const laterJob of [
    findWorkflowJob(workflow, 'persist-windows-staging-bootstrap-canary'),
    verifyJob,
  ]) {
    assert.equal(
      findWorkflowStepByName(laterJob, 'Checkout deployed commit').with?.ref,
      deployedSha
    );
  }
  assert.equal(
    persistStep.env?.STAGING_HOST,
    '${{ secrets.STAGING_DEPLOY_LAN_HOST || secrets.STAGING_DEPLOY_HOST }}'
  );
  assert.equal(
    persistStep.env?.STAGING_PORT,
    '${{ secrets.STAGING_DEPLOY_LAN_PORT || secrets.STAGING_DEPLOY_PORT }}'
  );
  assert.equal(persistStep.env?.STAGING_USER, '${{ secrets.STAGING_DEPLOY_USER }}');
  assert.match(String(promotionReadyStep.run ?? ''), /npm run verify:promotion-ready/);
  assert.equal(verifyGhStep.shell, 'bash');
  assert.match(String(verifyGhStep.run ?? ''), /command -v gh/);
  assert.ok(
    String(verifyJob.steps?.map((step) => step.name).join('\n') ?? '').indexOf(
      'Ensure GitHub CLI'
    ) <
      String(verifyJob.steps?.map((step) => step.name).join('\n') ?? '').indexOf(
        'Install dependencies'
      )
  );
  assert.equal(promotionReadyStep.env?.GH_TOKEN, '${{ secrets.GITHUB_TOKEN }}');
  assert.equal(promotionReadyStep.env?.GITHUB_TOKEN, '${{ secrets.GITHUB_TOKEN }}');
  assert.equal(
    promotionReadyStep.env?.STAGING_HOST,
    '${{ secrets.STAGING_DEPLOY_LAN_HOST || secrets.STAGING_DEPLOY_HOST }}'
  );
  assert.equal(
    promotionReadyStep.env?.STAGING_PORT,
    '${{ secrets.STAGING_DEPLOY_LAN_PORT || secrets.STAGING_DEPLOY_PORT }}'
  );
  assert.equal(promotionReadyStep.env?.STAGING_USER, '${{ secrets.STAGING_DEPLOY_USER }}');
  assert.equal(promotionReadyStep.env?.DEPLOY_HOST, '${{ secrets.DEPLOY_HOST }}');
  assert.equal(promotionReadyStep.env?.DEPLOY_PORT, '${{ secrets.DEPLOY_PORT }}');
  assert.equal(promotionReadyStep.env?.DEPLOY_USER, '${{ secrets.DEPLOY_USER }}');
  assert.equal(promotionReadyStep.env?.OPENPATH_REQUIRED_CHECKS_TIMEOUT_SECONDS, 2400);
  assert.equal(promotionReadyStep.env?.OPENPATH_REQUIRED_CHECKS_INTERVAL_SECONDS, 10);
  assert.match(String(promotionReadyStep.env?.PROMOTION_REPORT_JSON_PATH ?? ''), /runner\.temp/);
  assert.match(String(promotionReadyStep.env?.PROMOTION_EVIDENCE_DIR ?? ''), /runner\.temp/);
  assert.ok(
    workflowText.indexOf('npm run deploy:staging:assume-yes') <
      workflowText.indexOf('windows-production-bootstrap-canary.yml') &&
      workflowText.indexOf('windows-production-bootstrap-canary.yml') <
        workflowText.indexOf('persist-staging-windows-bootstrap-canary.sh') &&
      workflowText.indexOf('persist-staging-windows-bootstrap-canary.sh') <
        workflowText.indexOf('npm run verify:promotion-ready')
  );
  assert.ok(!workflowText.includes('Nightly Staging Candidate Dry Run'));
  assert.ok(!workflowText.includes('State | dry-run'));
  assert.ok(!workflowText.includes('inputs.dry_run'));
}

describe('Deploy workflow contracts', () => {
  test('nightly staging candidate workflow deploys current main without production side effects', () => {
    const workflow = readWorkflow('.github/workflows/nightly-staging-candidate.yml');
    const workflowText = readText('.github/workflows/nightly-staging-candidate.yml');
    const job = findWorkflowJob(workflow, 'deploy-current-main-to-staging');

    // GitHub delays/drops scheduled runs; the nightly is dispatched by an
    // operator-host timer with nightly=true instead.
    assert.equal(workflow.on?.schedule, undefined);
    assert.equal(workflow.on?.workflow_dispatch?.inputs?.nightly?.type, 'boolean');
    assert.equal(workflow.on?.workflow_dispatch?.inputs?.nightly?.default, false);
    assert.ok(!workflowText.includes('GITHUB_EVENT_NAME:-}" = "schedule"'));
    assert.equal(workflowText.match(/\$\{\{ inputs\.nightly \}\}" = "true"/g)?.length, 2);
    assert.deepEqual(job['runs-on'], ['self-hosted', 'Linux', 'X64', 'proxmox', 'classroompath']);
    assert.equal(
      workflow.permissions?.actions,
      'write',
      'nightly staging deploy dispatches child canary workflows with GITHUB_TOKEN'
    );
    assert.equal(workflow.permissions?.contents, 'read');
    assert.ok(workflowText.includes('repos/${GITHUB_REPOSITORY}/commits/main'));
    assert.ok(workflowText.includes('scripts/wait-for-release-candidate.mjs resolve-bundle'));
    assert.ok(workflowText.includes('--legacy-manifest-file release-manifest.env'));
    assert.ok(workflowText.includes('STAGING_RELEASE_ID='));
    assert.ok(workflowText.includes('npm run deploy:staging:assume-yes'));
    assert.ok(workflowText.includes('npm run verify:promotion-ready'));
    assert.ok(workflowText.includes('release-candidate-images.env'));
    assert.equal(
      workflow.env?.CLASSROOMPATH_STAGING_PUBLIC_URL,
      '${{ vars.CLASSROOMPATH_STAGING_PUBLIC_URL || vars.STAGING_PUBLIC_URL }}',
      'nightly staging deploy must inject public staging URL variables for deploy-targets.mjs'
    );
    assert.equal(
      workflow.env?.CLASSROOMPATH_PRODUCTION_PUBLIC_URL,
      '${{ vars.CLASSROOMPATH_PRODUCTION_PUBLIC_URL || vars.PRODUCTION_PUBLIC_URL }}',
      'nightly promotion readiness must inject public production URL variables for deploy-targets.mjs'
    );
    assert.ok(workflowText.includes('GITHUB_STEP_SUMMARY'));
    assert.ok(!workflowText.includes('git tag'));
    assert.ok(!workflowText.includes('promote:production'));
    assert.ok(!workflowText.includes('deploy:production'));
    assert.ok(!workflowText.includes('deploy-production-remote.sh'));

    const persistJob = findWorkflowJob(workflow, 'persist-windows-staging-bootstrap-canary');
    const persistStep = findWorkflowStepByName(
      persistJob,
      'Persist canary evidence to staging release state'
    );
    assert.equal(
      persistStep.env?.STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA,
      '${{ needs.resolve-target-sha.outputs.sha }}'
    );
    assertOpenPathSubmoduleResetBeforeRecursiveCheckout(
      '.github/workflows/nightly-staging-candidate.yml',
      'deploy-current-main-to-staging'
    );
    assertGitHubCliAvailableBeforeInstallAndResolve(
      '.github/workflows/nightly-staging-candidate.yml',
      'deploy-current-main-to-staging',
      'Resolve release-candidate bundle'
    );
    assertNightlyStagingCandidateGate(workflow, workflowText);
  });

  test('nightly promotion readiness verifies existing OpenPath evidence without dispatch credentials', () => {
    const workflow = readWorkflow('.github/workflows/nightly-staging-candidate.yml');
    const job = findWorkflowJob(workflow, 'verify-production-promotion-readiness');
    const verifyStep = findWorkflowStepByName(job, 'Verify production promotion readiness');

    assert.equal(job['timeout-minutes'], 90);
    assert.equal(
      job.steps?.some((step) => step.name === 'Create OpenPath dispatch token'),
      false
    );
    assert.equal(verifyStep.env?.OPENPATH_REQUIRED_CHECKS_DISPATCH_TOKEN, undefined);
    assert.equal(verifyStep.env?.OPENPATH_REQUIRED_CHECKS_AUTO_DISPATCH, false);
    assert.equal(verifyStep.env?.OPENPATH_REQUIRED_CHECKS_TIMEOUT_SECONDS, 2400);
    assert.equal(
      verifyStep.env?.CLASSROOMPATH_DEPLOY_ROOT,
      '${{ secrets.CLASSROOMPATH_DEPLOY_ROOT }}',
      'promotion-readiness gate must receive CLASSROOMPATH_DEPLOY_ROOT secret so it can actually evaluate'
    );
    assert.ok(
      verifyStep['continue-on-error'] !== true,
      'promotion-readiness gate must NOT have continue-on-error: true'
    );
  });

  test('promote-current-staging-candidate.sh delegates current staging identity to release:promote', () => {
    const promoteScript = readText('scripts/promote-current-staging-candidate.sh');

    assert.ok(promoteScript.includes('current-images.env'));
    assert.ok(promoteScript.includes('staging-verification.env'));
    assert.ok(promoteScript.includes('RC_RUN_ID'));
    assert.ok(promoteScript.includes('exec npm run release:promote'));
    assert.ok(promoteScript.includes('--rc-run-id "$rc_run_id"'));
    assert.ok(promoteScript.includes('--auto-tag --execute'));
    assert.ok(promoteScript.includes('--local-only'));
    assert.doesNotMatch(promoteScript, /git tag -a/u);
    assert.doesNotMatch(promoteScript, /verify-production-promotion-ready/u);
    assert.doesNotMatch(promoteScript, /preflight-production-promotion-target/u);
  });

  test('current staging wrapper preserves RC A when its workflow checkout is newer main B', () => {
    const promoteScript = readText('scripts/promote-current-staging-candidate.sh');
    const workflowText = readText('.github/workflows/promote-current-staging-candidate.yml');

    assert.doesNotMatch(workflowText, /ref:\s*main/u);
    assert.match(workflowText, /ref:\s*\$\{\{ github\.sha \}\}/u);
    assert.match(promoteScript, /cat \/srv\/classroompath\/release-state\/current-images\.env/u);
    assert.match(
      promoteScript,
      /cat \/srv\/classroompath\/release-state\/staging-verification\.env/u
    );
    assert.match(promoteScript, /--rc-run-id "\$rc_run_id"/u);
    assert.doesNotMatch(promoteScript, /git rev-parse HEAD|origin\/main|latest/u);
    assert.doesNotMatch(workflowText, /--rc-run-id.*github\.sha/u);
  });

  test('verify-production-promotion-ready.sh separates blocked (exit 10) from genuine errors', () => {
    const verifyScript = readText('scripts/verify-production-promotion-ready.sh');

    assert.match(verifyScript, /require_cmd docker/u);
    assert.match(
      verifyScript,
      /git -C upstream\/openpath show "\$TARGET_OPENPATH_SHA:firefox-extension\/manifest\.json"/u
    );
    assert.match(verifyScript, /--install-probe-script > "\$openpath_install_probe_file"/u);
    assert.match(
      verifyScript,
      /DOCKER_DEFAULT_PLATFORM=linux\/amd64 bash "\$openpath_install_probe_file"/u,
      'the amd64 OpenPath package probe must not inherit production arm64 image settings'
    );

    // The three-way exit contract is declared once and used for every "gate answered no" path.
    assert.match(verifyScript, /PROMOTION_BLOCKED_EXIT_CODE=10/);
    assert.match(verifyScript, /blocked\(\) \{/);
    assert.match(verifyScript, /exit "\$PROMOTION_BLOCKED_EXIT_CODE"/);

    // Gate 1: OpenPath required checks evaluated but not green for the staged submodule SHA.
    assert.match(
      verifyScript,
      /blocked "OpenPath required checks are not green for staged submodule SHA/
    );
    // Gate 2: Windows prepromotion rehearsal evidence missing/stale/failed for the target SHA.
    assert.match(
      verifyScript,
      /blocked "Windows prepromotion rehearsal evidence is not promotion-ready for/
    );
    // Gate 3: release-state eligibility said no (exit 10 from release-state-cli.mjs).
    assert.match(verifyScript, /eligibility_status="\$\?"/);
    assert.match(
      verifyScript,
      /blocked "Staging release evidence for \$TARGET_SHA is not promotion-eligible"/
    );
    // Crashes of the eligibility CLI must stay genuine errors, not blocked.
    assert.match(
      verifyScript,
      /die "Promotion-eligibility gate could not evaluate \(release-state-cli exit \$eligibility_status\)"/
    );
    // The old conflated exit is gone from the rehearsal branch.
    assert.ok(
      !/prepromotion-windows-evidence\.mjs[\s\S]{0,200}\n {2}exit 1$/m.test(verifyScript),
      'rehearsal branch must use blocked(), not a bare exit 1'
    );
    // The readiness evidence writer must bind the staged OpenPath identity:
    // without these flags an eligible candidate fails inside
    // promotion-evidence-cli with "openpathSha and contractSha256 are
    // required together".
    assert.match(
      verifyScript,
      /write-tag-identity[\s\S]{0,400}--openpath-sha "\$TARGET_OPENPATH_SHA"[\s\S]{0,200}--contract-sha256 "\$staging_contract_sha256"/u
    );
  });

  test('manual current staging promotion workflow splits gates, approval, tagging, and verification', () => {
    const workflow = readWorkflow('.github/workflows/promote-current-staging-candidate.yml');
    const workflowText = readText('.github/workflows/promote-current-staging-candidate.yml');
    const jobs = workflow.jobs ?? {};
    const gatesJob = findWorkflowJob(workflow, 'run-promotion-gates');
    const describeJob = findWorkflowJob(workflow, 'describe-promotion');
    const tagJob = findWorkflowJob(workflow, 'tag-production');
    const verifyJob = findWorkflowJob(workflow, 'verify-production');
    const afterJob = findWorkflowJob(workflow, 'after-promotion');

    const inputs = workflow.on?.workflow_dispatch?.inputs ?? {};
    assert.equal(inputs.rc_run_id?.required, true);
    assert.equal(inputs.dry_run?.default, true);
    assert.equal(inputs.soak_exception_reason?.default, '');
    assert.deepEqual(
      workflow.concurrency,
      readWorkflow('.github/workflows/nightly-staging-candidate.yml').concurrency
    );
    assert.deepEqual(
      Object.keys(jobs).sort(),
      [
        'after-promotion',
        'describe-promotion',
        'run-promotion-gates',
        'tag-production',
        'verify-production',
      ].sort()
    );
    assert.match(workflowText, /promotion that has not been approved yet[\s\S]*holds this queue/u);
    assert.doesNotMatch(workflowText, /--rc-run-id "?\$\{\{/u);
    assert.doesNotMatch(workflowText, /ref:\s*main/u);
    assert.doesNotMatch(workflowText, /CLASSROOMPATH_PROMOTION_APP/u);
    assert.doesNotMatch(workflowText, /actions\/create-github-app-token/u);
    assert.doesNotMatch(workflowText, /PROMOTION_TAG_PUSH_TOKEN/u);
    assert.doesNotMatch(workflowText, /secrets\.STAGING_GHCR_TOKEN/u);
    assert.match(workflowText, /STAGING_GHCR_USERNAME: \$\{\{ github\.actor \}\}/u);
    assert.match(workflowText, /STAGING_GHCR_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/u);

    // Every job works from the workflow dispatch commit, never from a moving main.
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        if (String(step.uses ?? '').startsWith('actions/checkout@')) {
          assert.equal(
            step.with?.ref,
            '${{ github.sha }}',
            `${jobName} must checkout the pinned github.sha`
          );
        }
      }
    }

    // Job 1: laboratory gates only; no tag key and no signing application.
    assert.deepEqual(gatesJob['runs-on'], [
      'self-hosted',
      'Linux',
      'X64',
      'proxmox',
      'classroompath',
    ]);
    assert.equal(gatesJob.environment, undefined);
    assert.ok(!JSON.stringify(gatesJob).includes('PRODUCTION_TAG_DEPLOY_KEY'));
    assert.ok(!JSON.stringify(gatesJob).includes('CLASSROOMPATH_PROMOTION_APP'));
    const gateSteps = gatesJob.steps ?? [];
    const gateStepIndex = (name: string) => gateSteps.findIndex((step) => step.name === name);
    const config = gateStepIndex('Check the production configuration');
    const gates = gateStepIndex('Deploy staging and run every gate');
    const sanitizeState = gateStepIndex('Sanitize promotion state artifact');
    const uploadState = gateStepIndex('Upload promotion state');
    assert.ok(config >= 0 && config < gates, 'a missing setting must surface before staging');
    assert.equal(gateSteps[config]?.if, undefined, 'the dry run must check the configuration too');
    assert.match(String(gateSteps[config]?.run), /production-readiness\.mjs --config-only/u);
    assert.match(workflowText, /CLASSROOMPATH_WINDOWS_RUNNER_NAME=\$\{\{ vars\./u);
    assert.match(String(gateSteps[gates]?.run), /--stop-before-tag/u);
    assert.equal(gateSteps[gates]?.if, '${{ !inputs.dry_run }}');
    assert.match(
      String(gateSteps[gateStepIndex('Check the candidate and print the plan')]?.run),
      /--dry-run/u
    );
    assert.ok(sanitizeState > gates && sanitizeState < uploadState);
    assert.equal(gateSteps[sanitizeState]?.if, '${{ !inputs.dry_run }}');
    assert.match(String(gateSteps[sanitizeState]?.run), /prepare-promotion-state\.mjs sanitize/u);
    assert.match(String(gateSteps[sanitizeState]?.run), /--state-file/u);
    assert.match(
      String(gateSteps[sanitizeState]?.run),
      /--output-file "\$RUNNER_TEMP\/lab-promotion-state\/state\.json"/u
    );
    assert.equal(gateSteps[uploadState]?.uses, 'actions/upload-artifact@v7');
    assert.equal(gateSteps[uploadState]?.with?.name, 'promotion-state');
    assert.equal(
      gateSteps[uploadState]?.with?.path,
      '${{ runner.temp }}/lab-promotion-state/state.json'
    );
    assert.equal(gateSteps[uploadState]?.if, '${{ !inputs.dry_run }}');

    // Job 2: independently describes the promotion and requests approval.
    assert.deepEqual(describeJob['runs-on'], 'ubuntu-latest');
    assert.ok(String(describeJob.needs ?? '').includes('run-promotion-gates'));
    assert.match(String(describeJob.if), /!inputs\.dry_run/u);
    assert.ok(!JSON.stringify(describeJob).includes('PRODUCTION_TAG_DEPLOY_KEY'));
    assert.equal(describeJob.outputs?.tag, '${{ steps.describe.outputs.tag }}');
    assert.equal(describeJob.outputs?.sha, '${{ steps.describe.outputs.sha }}');
    const describeSteps = describeJob.steps ?? [];
    const describeStep = findWorkflowStepByName(describeJob, 'Describe promotion');
    assert.match(String(describeStep.run), /scripts\/describe-promotion\.mjs/u);
    assert.match(String(describeStep.run), /--message-file/u);
    assert.equal(describeStep.env?.GH_TOKEN, '${{ github.token }}');
    assert.equal(describeStep.env?.GITHUB_TOKEN, '${{ github.token }}');
    assert.ok(!JSON.stringify(describeStep.env ?? {}).includes('secrets.'));
    const notifyStep = findWorkflowStepByName(describeJob, 'Notify promotion ready on Telegram');
    assert.equal(notifyStep['continue-on-error'], true);
    assert.match(String(notifyStep.run), /--send-message-file/u);
    assert.equal(
      notifyStep.env?.RUN_URL,
      '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}'
    );
    assert.doesNotMatch(String(notifyStep.run), /\$\{\{/u);
    assert.equal(notifyStep.env?.TELEGRAM_BOT_TOKEN, '${{ secrets.TELEGRAM_BOT_TOKEN }}');
    assert.equal(notifyStep.env?.TELEGRAM_CHAT_ID, '${{ secrets.TELEGRAM_CHAT_ID }}');
    assert.ok(
      describeSteps.some(
        (step) =>
          step.uses === 'actions/download-artifact@v7' &&
          step.with?.name === 'promotion-state' &&
          step.with?.path === '${{ runner.temp }}/lab-promotion-state'
      )
    );
    const describePrepareStep = findWorkflowStepByName(describeJob, 'Prepare promotion state');
    assert.match(
      String(describePrepareStep.run),
      /prepare-promotion-state\.mjs prepare[\s\S]*--expected-tag "\$EXPECTED_TAG"[\s\S]*--expected-sha "\$EXPECTED_SHA"/u
    );
    assert.equal(describePrepareStep.env?.EXPECTED_TAG, '${{ steps.describe.outputs.tag }}');
    assert.equal(describePrepareStep.env?.EXPECTED_SHA, '${{ steps.describe.outputs.sha }}');

    // Job 3: approval-gated tag job on a GitHub-hosted runner.
    assert.deepEqual(tagJob['runs-on'], 'ubuntu-latest');
    assert.equal(tagJob.environment, 'production-promotion');
    for (const needed of ['run-promotion-gates', 'describe-promotion']) {
      assert.ok(String(tagJob.needs ?? '').includes(needed));
    }
    assert.match(String(tagJob.if), /!inputs\.dry_run/u);
    const tagSteps = tagJob.steps ?? [];
    const installStepIndex = tagSteps.findIndex((step) => step.name === 'Install dependencies');
    const setupNodeIndex = tagSteps.findIndex(
      (step) => step.uses === './.github/actions/setup-node'
    );
    assert.ok(setupNodeIndex >= 0 && setupNodeIndex < installStepIndex);
    assert.equal(tagSteps[installStepIndex]?.run, 'npm ci --ignore-scripts');
    const tagPrepareStep = findWorkflowStepByName(tagJob, 'Prepare promotion state');
    assert.equal(tagPrepareStep.env?.EXPECTED_TAG, '${{ needs.describe-promotion.outputs.tag }}');
    assert.equal(tagPrepareStep.env?.EXPECTED_SHA, '${{ needs.describe-promotion.outputs.sha }}');
    assert.match(String(tagPrepareStep.run), /prepare-promotion-state\.mjs prepare/u);
    const verifyStagingStep = findWorkflowStepByName(tagJob, 'Verify staging exact');
    assert.ok(!JSON.stringify(verifyStagingStep).includes('PRODUCTION_TAG_DEPLOY_KEY'));
    assert.match(String(verifyStagingStep.run), /--only verify-staging-exact/u);
    assert.doesNotMatch(String(verifyStagingStep.run), /--only tag-production/u);
    const localCreateStep = findWorkflowStepByName(tagJob, 'Create local production tag');
    assert.ok(!JSON.stringify(localCreateStep).includes('PRODUCTION_TAG_DEPLOY_KEY'));
    assert.match(String(localCreateStep.run), /node scripts\/release-promote\.mjs/u);
    assert.match(String(localCreateStep.run), /--only tag-production/u);
    assert.match(String(localCreateStep.run), /--local-only/u);
    assert.doesNotMatch(String(localCreateStep.run), /--only verify-staging-exact/u);
    const pushStep = findWorkflowStepByName(tagJob, 'Push production tag');
    assert.equal(
      pushStep.env?.PRODUCTION_TAG_DEPLOY_KEY,
      '${{ secrets.PRODUCTION_TAG_DEPLOY_KEY }}'
    );
    assert.match(String(pushStep.run), /production_tag_verify_local_annotated_tag/u);
    assert.match(String(pushStep.run), /production_tag_push_remote "\$EXPECTED_TAG"/u);
    assert.match(String(pushStep.run), /\$RUNNER_TEMP\/production-tag-deploy-key/u);
    assert.match(String(pushStep.run), /chmod 600 "\$key_file"/u);
    assert.match(String(pushStep.run), /trap 'rm -f "\$key_file"' EXIT/u);
    assert.match(String(pushStep.run), /unset PRODUCTION_TAG_DEPLOY_KEY/u);
    assert.match(String(pushStep.run), /export PROMOTION_TAG_PUSH_KEY_FILE="\$key_file"/u);
    assert.doesNotMatch(String(pushStep.run), /release-promote\.mjs/u);
    assert.doesNotMatch(String(pushStep.run), /--only verify-staging-exact/u);
    assert.equal(
      (workflowText.match(/secrets\.PRODUCTION_TAG_DEPLOY_KEY/g) ?? []).length,
      1,
      'only the single push step in tag-production may reference the tag deploy key'
    );
    const cleanupStep = findWorkflowStepByName(tagJob, 'Remove production tag deploy key');
    assert.equal(cleanupStep.if, 'always()');
    assert.match(String(cleanupStep.run), /rm -f "\$RUNNER_TEMP\/production-tag-deploy-key"/u);

    // Job 4: GitHub-hosted verification after the tag, without environment approval.
    assert.deepEqual(verifyJob['runs-on'], 'ubuntu-latest');
    assert.equal(verifyJob.environment, undefined);
    assert.ok(String(verifyJob.needs ?? '').includes('tag-production'));
    assert.match(String(verifyJob.if), /!inputs\.dry_run/u);
    const verifyRunStep = findWorkflowStepByName(
      verifyJob,
      'Wait for production deploy and verify production'
    );
    assert.match(String(verifyRunStep.run), /--only wait-production-deploy/u);
    assert.match(String(verifyRunStep.run), /--only verify-production-host-state/u);
    assert.match(String(verifyRunStep.run), /--only verify-production-health/u);
    const verifyUpload = findWorkflowStepByName(verifyJob, 'Keep verification transcript');
    assert.equal(verifyUpload.uses, 'actions/upload-artifact@v7');
    assert.equal(verifyUpload.with?.name, 'release-promotion-transcript');
    assert.match(String(verifyUpload.with?.path), /release-promote-transcript\.\*/u);

    // Job 5: returns staging to main and reports all outcomes distinctly.
    assert.ok(String(afterJob.needs ?? '').length > 0);
    for (const needed of [
      'run-promotion-gates',
      'describe-promotion',
      'tag-production',
      'verify-production',
    ]) {
      assert.ok(String(afterJob.needs ?? '').includes(needed));
    }
    assert.equal(afterJob.if, '${{ always() && !inputs.dry_run }}');
    const reportStep = findWorkflowStepByName(afterJob, 'Report the result on Telegram');
    assert.match(String(reportStep.run), /node scripts\/promotion-result\.mjs/u);
    assert.match(String(reportStep.run), /--send-telegram/u);
    assert.equal(reportStep.env?.RC_RUN_ID, '${{ inputs.rc_run_id }}');
    assert.ok(!String(reportStep.run).includes('--rc-run-id'));
    assert.equal(reportStep.env?.RESULT_TAG, '${{ needs.tag-production.result }}');
    assert.equal(reportStep.env?.RESULT_VERIFY, '${{ needs.verify-production.result }}');
    assert.equal(reportStep.env?.TAG, '${{ needs.describe-promotion.outputs.tag }}');

    assert.ok(workflowText.includes('scripts/promote-current-staging-candidate.sh'));
    assert.ok(workflowText.includes('STAGING_SSH_KEY'));
    assert.ok(workflowText.includes('DEPLOY_SSH_KEY'));
    assert.ok(!workflowText.includes('scripts/preflight-current-staging-promotion.sh'));
    assert.ok(!workflowText.includes('docker build'));
    assert.ok(!workflowText.includes('npm run deploy'));
    assert.ok(!workflowText.includes('deploy-production-remote.sh'));
    assertOpenPathSubmoduleResetBeforeRecursiveCheckout(
      '.github/workflows/promote-current-staging-candidate.yml',
      'run-promotion-gates'
    );
    assertGitHubCliAvailableBeforeInstallAndResolve(
      '.github/workflows/promote-current-staging-candidate.yml',
      'run-promotion-gates',
      'Deploy staging and run every gate'
    );
  });

  test('deploy and smoke workflows reuse shared transport, verifier, and concurrency helpers', () => {
    const deployWorkflow = readWorkflow('.github/workflows/deploy.yml');
    const deployWorkflowText = readText('.github/workflows/deploy.yml');
    const rollbackProductionScript = readText('scripts/lib/production-recovery-executor.sh');
    const verifyStagingJob = findWorkflowJob(deployWorkflow, 'verify-staging-release-state');
    const deployProductionJob = findWorkflowJob(deployWorkflow, 'deploy-production');
    const resolveReleaseImagesJob = findWorkflowJob(deployWorkflow, 'resolve-release-images');
    const smokeWorkflowText = readText('.github/workflows/smoke-tests.yml');
    const smokeReleaseStateReader = readText('scripts/lib/smoke-release-state-reader.sh');
    const smokeWorkflow = readWorkflow('.github/workflows/smoke-tests.yml');
    const reusableSmokeWorkflowText = readText('.github/workflows/reusable-smoke-test.yml');
    const reusableSmokeWorkflow = readWorkflow('.github/workflows/reusable-smoke-test.yml');
    const reusableSmokeJob = findWorkflowJob(reusableSmokeWorkflow, 'smoke');
    const runSmokeInVerifierScript = readText('scripts/run-smoke-in-verifier.sh');
    const cleanupWorkflow = readText('.github/workflows/cleanup-staging.yml');
    const canaryWorkflow = readText('.github/workflows/windows-firefox-canary.yml');
    const canaryReusableWorkflow = readWorkflow('.github/workflows/windows-firefox-canary.yml');
    const canaryReusableJob = findWorkflowJob(canaryReusableWorkflow, 'windows-firefox-canary');
    const productionClientUpdateCanaryWorkflowText = readText(
      '.github/workflows/production-client-update-canary.yml'
    );
    const productionClientUpdateCanaryWorkflow = readWorkflow(
      '.github/workflows/production-client-update-canary.yml'
    );
    const windowsProductionBootstrapCanaryWorkflowText = readText(
      '.github/workflows/windows-production-bootstrap-canary.yml'
    );
    const windowsProductionBootstrapCanaryWorkflow = readWorkflow(
      '.github/workflows/windows-production-bootstrap-canary.yml'
    );
    const linuxProductionBootstrapCanaryWorkflow = readWorkflow(
      '.github/workflows/linux-production-bootstrap-canary.yml'
    );
    const concurrency = deployWorkflow.concurrency;
    const jobs = deployWorkflow.jobs ?? {};
    const readProductionReleaseStateStep = findWorkflowStepByName(
      verifyStagingJob,
      'Read production release state'
    );
    const readProductionReleaseStateScript = String(readProductionReleaseStateStep?.run ?? '');

    assert.ok(smokeWorkflowText.includes('./.github/workflows/reusable-smoke-test.yml'));
    assert.ok(smokeWorkflowText.includes('resolve-deployed-release-state.mjs'));
    assert.doesNotMatch(smokeWorkflowText, /resolve-latest-verifier-image\.mjs/);
    assert.match(smokeWorkflowText, /release_id:/);
    assert.match(smokeWorkflowText, /openpath_contract_sha256:/);
    assert.match(smokeWorkflowText, /smoke-release-state-reader\.sh/);
    assert.match(smokeReleaseStateReader, /releases\/\$pointer\/runtime\.env/);
    assert.match(
      deployWorkflowText,
      /Annotated production tag identity ClassroomPath SHA .*does not match tag target/,
      'deploy must bind the annotated tag identity to the actual tag target SHA'
    );
    assert.ok(smokeWorkflowText.includes('needs.smoke-test-staging.outputs.failure_boundary_id'));
    assert.ok(
      smokeWorkflowText.includes('needs.smoke-test-production.outputs.failure_boundary_id')
    );
    assert.match(smokeWorkflowText, /Staging failureBoundary/);
    assert.match(smokeWorkflowText, /Production failureBoundary/);
    assert.equal(
      smokeWorkflow.on?.workflow_call,
      undefined,
      'top-level smoke workflow should remain manually/schedule triggered'
    );
    assert.ok(reusableSmokeWorkflowText.includes('run-smoke-in-verifier.sh'));
    assert.ok(reusableSmokeWorkflowText.includes('verifier_image:'));
    assert.ok(reusableSmokeWorkflowText.includes('release_id:'));
    assert.ok(reusableSmokeWorkflowText.includes('openpath_contract_sha256:'));
    assert.ok(reusableSmokeWorkflowText.includes('wait-for-ready.sh'));
    assert.ok(!reusableSmokeWorkflowText.includes('npm ci'));
    assert.equal(
      reusableSmokeJob['timeout-minutes'],
      15,
      'reusable smoke job must be bounded so smoke cannot run for roughly an hour without new evidence'
    );
    assert.equal(
      reusableSmokeWorkflow.on?.workflow_call?.outputs?.['failure_boundary_id']?.value,
      '${{ jobs.smoke.outputs.failure_boundary_id }}'
    );
    assert.equal(
      reusableSmokeWorkflow.on?.workflow_call?.outputs?.['failure_boundary_message']?.value,
      '${{ jobs.smoke.outputs.failure_boundary_message }}'
    );
    assert.equal(
      reusableSmokeJob.outputs?.failure_boundary_id,
      '${{ steps.failure-boundary.outputs.failure_boundary_id }}'
    );
    assert.equal(
      reusableSmokeJob.outputs?.failure_boundary_message,
      '${{ steps.failure-boundary.outputs.failure_boundary_message }}'
    );
    assert.match(reusableSmokeWorkflowText, /readiness-timeout/);
    assert.match(reusableSmokeWorkflowText, /smoke-failure-boundary\.json/);
    assert.match(reusableSmokeWorkflowText, /failureBoundary: \\`\$failure_boundary_id\\`/);
    assert.match(reusableSmokeWorkflowText, /steps\.readiness\.outcome != 'success'/);
    assert.match(reusableSmokeWorkflowText, /SMOKE_FAILURE_BOUNDARY_ID/);
    assert.match(reusableSmokeWorkflowText, /SMOKE_FAILURE_BOUNDARY_MESSAGE/);
    assert.match(reusableSmokeWorkflowText, /smoke-results\.txt\n\s+smoke-failure-boundary\.json/);
    assert.match(runSmokeInVerifierScript, /verifier-image-pull/);
    assert.match(runSmokeInVerifierScript, /smoke-test-failed/);
    assert.match(runSmokeInVerifierScript, /PIPESTATUS\[0\]/);
    assert.ok(deployWorkflowText.includes('source scripts/lib/github-actions-remote.sh'));
    assert.ok(
      String(findWorkflowStepByName(verifyStagingJob, 'Resolve staging host').run ?? '').includes(
        'github_actions_remote_write_resolved_host_outputs'
      )
    );
    assert.ok(
      String(findWorkflowStepByName(deployProductionJob, 'Resolve deploy host').run ?? '').includes(
        'github_actions_remote_write_resolved_host_outputs'
      )
    );
    assert.ok(canaryWorkflow.includes('bash scripts/resolve-ssh-host.sh'));
    const canarySteps = canaryReusableJob?.steps ?? [];
    const canaryPreCheckoutDnsStepIndex = canarySteps.findIndex(
      (step) => step.name === 'Restore Windows runner DNS before checkout'
    );
    const canaryCheckoutStepIndex = canarySteps.findIndex((step) => step.name === 'Checkout');
    const canaryPreCheckoutDnsStep =
      canaryPreCheckoutDnsStepIndex >= 0 ? canarySteps[canaryPreCheckoutDnsStepIndex] : undefined;
    assert.ok(
      canaryPreCheckoutDnsStepIndex >= 0 &&
        canaryCheckoutStepIndex >= 0 &&
        canaryPreCheckoutDnsStepIndex < canaryCheckoutStepIndex,
      'Windows Firefox canary must restore DNS before checkout on the persistent Windows runner'
    );
    assert.equal(canaryPreCheckoutDnsStep?.shell, 'pwsh');
    assert.match(String(canaryPreCheckoutDnsStep?.run ?? ''), /Set-DnsClientServerAddress/);
    assert.match(String(canaryPreCheckoutDnsStep?.run ?? ''), /Clear-DnsClientCache/);
    assert.match(
      String(canaryPreCheckoutDnsStep?.run ?? ''),
      /Test-NetConnection github\.com -Port 443/
    );
    assert.ok(cleanupWorkflow.includes('bash scripts/resolve-ssh-host.sh'));
    assert.ok(
      productionClientUpdateCanaryWorkflowText.includes(
        'source scripts/lib/github-actions-remote.sh'
      )
    );
    assert.ok(
      windowsProductionBootstrapCanaryWorkflowText.includes(
        'source scripts/lib/github-actions-remote.sh'
      )
    );
    assert.ok(!deployWorkflowText.includes('DEPLOY_HOST not configured. Skipping deployment.'));
    assert.ok(deployWorkflowText.includes('verify-staging-release-state.sh'));
    assert.ok(deployWorkflowText.includes('Extract staging evidence from production tag'));
    assert.ok(deployWorkflowText.includes('promotion-evidence-cli.mjs extract-tag-message'));
    assert.equal(
      deployWorkflow.env?.CLASSROOMPATH_DEPLOY_ROOT,
      '${{ vars.CLASSROOMPATH_DEPLOY_ROOT }}',
      'production deploy root must be configured explicitly through GitHub vars'
    );
    assert.equal(
      deployWorkflow.env?.CLASSROOMPATH_PRODUCTION_PUBLIC_URL,
      '${{ vars.CLASSROOMPATH_PRODUCTION_PUBLIC_URL || vars.PRODUCTION_PUBLIC_URL }}',
      'production public URL workflow env must come from public GitHub variables, not SSH host secrets'
    );
    assert.equal(
      deployWorkflow.env?.CLASSROOMPATH_STAGING_PUBLIC_URL,
      '${{ vars.CLASSROOMPATH_STAGING_PUBLIC_URL || vars.STAGING_PUBLIC_URL }}',
      'staging public URL workflow env must come from public GitHub variables, not SSH host secrets'
    );
    assert.doesNotMatch(
      deployWorkflowText,
      /format\('https:\/\/\{0\}[^']*', secrets\.(?:DEPLOY_HOST|STAGING_DEPLOY_HOST)\)/,
      'deploy workflow must not synthesize public HTTPS URLs from SSH host secrets'
    );
    assert.doesNotMatch(
      deployWorkflowText,
      /secrets\.(?:PRODUCTION|STAGING)_(?:PUBLIC|CANARY_PUBLIC|GATEWAY_HEALTH|READY|API_HEALTH|API_CONFIG)_URL/,
      'public deploy target URLs should be GitHub variables or deploy-targets.mjs values, not secrets'
    );
    assert.match(
      readProductionReleaseStateScript,
      /production_release_state_path="\$\{CLASSROOMPATH_DEPLOY_ROOT%\/\}\/release-state\/current-images\.env"/
    );
    assert.match(readProductionReleaseStateScript, /"\$production_release_state_path"/);
    assert.doesNotMatch(
      readProductionReleaseStateScript,
      /\/srv\/classroompath\/release-state\/current-images\.env/,
      'production release-state reads must use CLASSROOMPATH_DEPLOY_ROOT, not the staging root'
    );
    assert.ok(deployWorkflowText.includes('Resolve OpenPath required-check base'));
    assert.ok(deployWorkflowText.includes('OPENPATH_BASE_SHA'));
    assert.ok(!deployWorkflowText.includes('OPENPATH_REQUIRED_CHECKS: CI Success'));
    assert.ok(
      String(
        findWorkflowStepByName(verifyStagingJob, 'Read staging release state')?.if ?? ''
      ).includes("steps.tag-evidence.outputs.source != 'tag'")
    );
    assert.ok(
      String(
        findWorkflowStepByName(verifyStagingJob, 'Read staging verification evidence')?.if ?? ''
      ).includes("steps.tag-evidence.outputs.source != 'tag'")
    );
    assert.ok(deployWorkflowText.includes('detect-windows-firefox-risk.sh'));
    assert.ok(deployWorkflowText.includes('detect-email-delivery-risk.sh'));
    assert.equal(
      verifyStagingJob.outputs?.staging_email_delivery_high_risk,
      '${{ steps.email-risk.outputs.high_risk }}'
    );
    assert.equal(
      verifyStagingJob.outputs?.staging_enrollment_download_result,
      '${{ steps.compare.outputs.staging_enrollment_download_result }}'
    );
    assert.equal(
      verifyStagingJob.outputs?.staging_linux_enrollment_script_result,
      '${{ steps.compare.outputs.staging_linux_enrollment_script_result }}'
    );
    assert.equal(
      verifyStagingJob.outputs?.staging_windows_enrollment_script_result,
      '${{ steps.compare.outputs.staging_windows_enrollment_script_result }}'
    );
    assert.equal(
      String(
        findWorkflowStepByName(verifyStagingJob, 'Compare staging release state')?.env?.[
          'EXPECTED_OPENPATH_FIREFOX_ASSETS_IMAGE'
        ]
      ),
      '${{ needs.resolve-release-images.outputs.openpath_firefox_assets_image }}',
      'production promotion must compare the staged OpenPath Firefox assets image'
    );
    assert.ok(deployWorkflowText.includes('staging-promotion-eligibility.json'));
    assert.ok(deployWorkflowText.includes('PROMOTION_ELIGIBLE'));
    assert.ok(deployWorkflowText.includes('Verify production release image platforms'));
    assert.ok(deployWorkflowText.includes('verify-release-manifest-platforms.mjs verify'));
    const resolveReleaseImagesCheckout = findWorkflowStepByName(
      resolveReleaseImagesJob,
      'Checkout'
    );
    assert.equal(
      resolveReleaseImagesCheckout?.with?.submodules,
      'recursive',
      'release image resolution must checkout the exact OpenPath submodule for Firefox-ID verification'
    );
    const resolveReleaseOpenPathVerifier = findWorkflowStepByName(
      resolveReleaseImagesJob,
      'Verify OpenPath Linux agent exact .deb installability'
    );
    assert.match(
      String(resolveReleaseOpenPathVerifier?.run ?? ''),
      /--openpath-manifest-file upstream\/openpath\/firefox-extension\/manifest\.json/u,
      'release image resolution must verify the Firefox ID from the exact OpenPath checkout'
    );
    assert.match(
      String(resolveReleaseOpenPathVerifier?.run ?? ''),
      /--install-probe-script > "\$probe_file"/u,
      'release image resolution must install the exact OpenPath .deb bytes'
    );
    assert.match(
      String(resolveReleaseOpenPathVerifier?.run ?? ''),
      /bash "\$probe_file"/u,
      'release image resolution must execute the systemd installability probe'
    );
    assert.ok(
      String(
        findWorkflowStepByName(resolveReleaseImagesJob, 'Verify production release image platforms')
          ?.run ?? ''
      ).includes('--target-platform "$PRODUCTION_CONTAINER_PLATFORM"')
    );
    assert.equal(typeof concurrency, 'object');
    assert.equal((concurrency as { group?: string }).group, 'production-deploy-v4');
    assert.equal((concurrency as { 'cancel-in-progress'?: boolean })['cancel-in-progress'], false);
    assert.ok(jobs['resolve-release-images']);
    assert.ok((jobs['resolve-release-images']?.outputs ?? {})['payload_base64']);
    assert.deepEqual(
      Object.keys(jobs['resolve-release-images']?.outputs ?? {}).filter((outputName) =>
        /(?:public_url|health_url|ready_url|api_config_url)$/.test(outputName)
      ),
      [],
      'resolve-release-images must not publish cross-job public URL outputs'
    );
    assert.ok(jobs['verify-staging-release-state']);
    assert.ok(jobs['deploy-production']);
    assert.ok(jobs['smoke-test-production']);
    const productionSmokeJob = jobs['smoke-test-production'];
    const waitForProductionReadinessStep = findWorkflowStepByName(
      productionSmokeJob,
      'Wait for production readiness'
    );
    assert.equal(
      productionSmokeJob?.['timeout-minutes'],
      25,
      'production smoke job must not be able to hang the deploy workflow indefinitely'
    );
    assert.match(
      String(waitForProductionReadinessStep?.run ?? ''),
      /\$CLASSROOMPATH_PRODUCTION_READY_URL/,
      'production smoke readiness must use job env directly because GitHub drops secret-looking URL job outputs'
    );
    assert.ok(
      !String(waitForProductionReadinessStep?.env?.PRODUCTION_READY_URL ?? '').includes(
        'needs.resolve-release-images.outputs.production_ready_url'
      ),
      'production smoke readiness must not depend on resolve-release-images URL outputs'
    );
    assert.ok(
      String(
        findWorkflowStepByName(productionSmokeJob, 'Read production billing mode')?.run ?? ''
      ).includes('github_actions_remote_read_env_key'),
      'production smoke should read the live billing mode from production before provisioning canaries'
    );
    assert.ok(
      String(
        findWorkflowStepByName(productionSmokeJob, 'Read production client canary admin token')
          ?.run ?? ''
      ).includes('CP_CLIENT_CANARY_ADMIN_TOKEN'),
      'manual-only production smoke should read the canary admin token from production'
    );
    assert.ok(
      String(
        findWorkflowStepByName(productionSmokeJob, 'Read production Stripe webhook secret')?.run ??
          ''
      ).includes('STRIPE_WEBHOOK_SECRET'),
      'stripe production smoke should read the webhook secret from production'
    );
    const linuxEnrollmentStep = productionSmokeJob?.steps?.find((step) =>
      String(step.name ?? '').includes('Download and run live Linux enrollment script')
    );
    const linuxFirefoxCanaryStep = productionSmokeJob?.steps?.find(
      (step) => step.name === 'Verify production Linux Firefox blocked page canary'
    );
    const installLinuxFirefoxDependenciesStep = productionSmokeJob?.steps?.find(
      (step) => step.name === 'Install Linux Firefox canary dependencies'
    );
    const restoreLinuxRunnerStep = productionSmokeJob?.steps?.find((step) =>
      String(step.name ?? '').includes('Restore Linux runner')
    );

    assert.equal(
      linuxEnrollmentStep,
      undefined,
      'deploy workflow must not mutate the GitHub-hosted runner by installing the Linux client'
    );
    assert.equal(
      linuxFirefoxCanaryStep,
      undefined,
      'deploy workflow must not run the Linux Firefox canary after mutating runner DNS/firewall'
    );
    assert.equal(
      installLinuxFirefoxDependenciesStep,
      undefined,
      'deploy workflow should leave Linux Firefox runtime checks to the post-release canary workflow'
    );
    assert.equal(
      restoreLinuxRunnerStep,
      undefined,
      'deploy workflow should not need runner DNS cleanup when it avoids Linux client installation'
    );

    const productionClientCanaryJobs = productionClientUpdateCanaryWorkflow.jobs ?? {};
    const postReleaseLinuxCanaryJob = productionClientCanaryJobs['linux-client-self-update-canary'];
    assert.equal(
      productionClientUpdateCanaryWorkflow.on?.workflow_run,
      undefined,
      'production self-update canaries must not rerun automatically after deploy'
    );
    assert.ok(
      String(postReleaseLinuxCanaryJob?.if ?? '').includes(
        "github.event_name == 'workflow_dispatch'"
      ),
      'Linux self-update canary should remain available as an explicit manual diagnostic'
    );
    assert.ok(
      postReleaseLinuxCanaryJob?.steps?.some((step) =>
        String(step.name ?? '').includes('Download and run live Linux enrollment script')
      ),
      'post-release canary must retain the live Linux enrollment coverage'
    );
    assert.ok(
      postReleaseLinuxCanaryJob?.steps?.some(
        (step) => step.name === 'Verify Linux Firefox blocked page canary'
      ),
      'post-release canary must retain Linux Firefox blocked-page coverage'
    );

    const windowsEnrollmentStep = productionSmokeJob?.steps?.find((step) =>
      String(step.name ?? '').includes('Download live enrollment scripts')
    );
    const windowsEnrollmentStepIndex =
      productionSmokeJob?.steps?.findIndex((step) =>
        String(step.name ?? '').includes('Download live enrollment scripts')
      ) ?? -1;
    assert.ok(
      windowsEnrollmentStep,
      'production smoke must download live Linux and Windows enrollment scripts'
    );
    assert.match(
      String(windowsEnrollmentStep?.run ?? ''),
      /node scripts\/enrollment-download-canary\.mjs/
    );
    assert.equal(
      windowsEnrollmentStep?.env?.ENROLLMENT_CANARY_BASE_URL,
      '${{ env.CLASSROOMPATH_PRODUCTION_PUBLIC_URL }}'
    );
    assert.equal(
      windowsEnrollmentStep?.env?.ENROLLMENT_CANARY_CLASSROOM_ID,
      '${{ steps.provision-enrollment.outputs.classroom_id }}'
    );
    assert.equal(
      windowsEnrollmentStep?.env?.ENROLLMENT_CANARY_TOKEN,
      '${{ steps.provision-enrollment.outputs.enrollment_token }}'
    );
    assert.equal(windowsEnrollmentStep?.env?.ENROLLMENT_CANARY_ENVIRONMENT, 'production');
    assert.equal(
      windowsEnrollmentStep?.env?.ENROLLMENT_CANARY_EXPECTED_LINUX_AGENT_VERSION,
      '${{ needs.resolve-release-images.outputs.openpath_linux_agent_version }}'
    );
    assert.equal(
      windowsEnrollmentStep?.env?.ENROLLMENT_CANARY_EXPECTED_CAPTIVE_PORTAL_DOMAINS,
      'login.microsoftonline.com'
    );
    assert.match(
      String(windowsEnrollmentStep?.run ?? ''),
      /production-enrollment-download-canary\.json/
    );
    assert.match(
      String(windowsEnrollmentStep?.run ?? ''),
      /node scripts\/enrollment-download-canary\.mjs/
    );
    assert.doesNotMatch(String(windowsEnrollmentStep?.run ?? ''), /grep/);
    assert.doesNotMatch(
      String(windowsEnrollmentStep?.run ?? ''),
      /OpenPath Enrollment \(Windows\)/,
      'production smoke must not depend on non-functional Windows enrollment banner text'
    );
    assert.ok(!deployWorkflowText.includes('OpenPath Enrollment (Windows)'));
    const runProductionSmokeStepIndex =
      productionSmokeJob?.steps?.findIndex((step) =>
        String(step.name ?? '').includes('Run smoke tests against production')
      ) ?? -1;
    const provisionEnrollmentStep = findWorkflowStepByName(
      productionSmokeJob,
      'Provision production enrollment smoke canary'
    );
    const runProductionSmokeStep = findWorkflowStepByName(
      productionSmokeJob,
      'Run smoke tests against production'
    );
    assert.equal(
      provisionEnrollmentStep?.env?.PRODUCTION_WINDOWS_BOOTSTRAP_CANARY_URL,
      '${{ env.CLASSROOMPATH_PRODUCTION_PUBLIC_URL }}'
    );
    assert.equal(
      provisionEnrollmentStep?.env?.PRODUCTION_WINDOWS_BOOTSTRAP_CANARY_CAPTIVE_PORTAL_DOMAINS,
      'login.microsoftonline.com'
    );
    assert.equal(
      runProductionSmokeStep?.env?.SMOKE_TEST_URL,
      '${{ env.CLASSROOMPATH_PRODUCTION_PUBLIC_URL }}'
    );
    assert.ok(
      windowsEnrollmentStepIndex >= 0 && windowsEnrollmentStepIndex < runProductionSmokeStepIndex,
      'production smoke should verify the live Windows script before the general app smoke'
    );
    const uploadSmokeResultsStep = productionSmokeJob?.steps?.find(
      (step) => step.name === 'Upload smoke test results'
    );
    assert.equal(
      uploadSmokeResultsStep?.['continue-on-error'],
      true,
      'production smoke artifact upload must not keep a failed canary job stuck'
    );
    assert.ok(String(uploadSmokeResultsStep?.with?.path ?? '').includes('smoke-results.txt'));
    assert.ok(
      !String(uploadSmokeResultsStep?.with?.path ?? '').includes('production-linux'),
      'deploy smoke artifacts should not reference post-release Linux canary artifacts'
    );
    assert.ok(jobs['rollback-production']);
    assert.ok(
      normalizeNeeds(jobs['rollback-production']?.needs).includes('resolve-release-images'),
      'rollback must receive the resolved production container platform'
    );
    assert.ok(
      String(
        jobs['rollback-production']?.steps?.find((step) => step.name === 'Roll back via SSH')?.with
          ?.envs ?? ''
      ).includes('PRODUCTION_CONTAINER_PLATFORM'),
      'rollback SSH step must forward PRODUCTION_CONTAINER_PLATFORM'
    );
    assert.ok(
      String(
        jobs['rollback-production']?.steps?.find((step) => step.name === 'Roll back via SSH')?.with
          ?.envs ?? ''
      ).includes('CLASSROOMPATH_DEPLOY_ROOT'),
      'rollback SSH step must forward CLASSROOMPATH_DEPLOY_ROOT'
    );
    assert.ok(
      rollbackProductionScript.includes('deploy-container-platform.sh') &&
        rollbackProductionScript.includes(
          'configure_deploy_container_platform "${PRODUCTION_CONTAINER_PLATFORM:-linux/arm64}"'
        ) &&
        rollbackProductionScript.includes('verify_deploy_container_platform'),
      'rollback must force the production container platform before docker compose pull/up'
    );
    assert.ok(jobs['release-evidence']);
    assert.ok(jobs['windows-firefox-canary']);
    assert.ok(jobs['windows-staging-bootstrap-canary']);
    assert.ok(jobs['windows-production-bootstrap-canary']);
    assert.equal(
      jobs['windows-firefox-canary']?.uses,
      './.github/workflows/windows-firefox-canary.yml'
    );
    assert.match(
      String(jobs['windows-firefox-canary']?.with?.staging_canary_public_url ?? ''),
      /vars\.CLASSROOMPATH_STAGING_CANARY_PUBLIC_URL/,
      'Windows Firefox canary must receive the real staging canary URL instead of falling back to public placeholders'
    );
    assert.equal(
      jobs['windows-staging-bootstrap-canary']?.uses,
      './.github/workflows/windows-production-bootstrap-canary.yml'
    );
    assert.equal(jobs['windows-staging-bootstrap-canary']?.with?.target_environment, 'staging');
    assert.match(
      String(jobs['windows-staging-bootstrap-canary']?.with?.base_url ?? ''),
      /vars\.CLASSROOMPATH_STAGING_CANARY_PUBLIC_URL/
    );
    assert.doesNotMatch(
      String(jobs['windows-staging-bootstrap-canary']?.with?.base_url ?? ''),
      /env\./,
      'reusable workflow inputs cannot use env context'
    );
    assert.equal(jobs['windows-staging-bootstrap-canary']?.with?.diagnostic_mode, "${{ 'false' }}");
    assert.equal(
      jobs['windows-production-bootstrap-canary']?.uses,
      './.github/workflows/windows-production-bootstrap-canary.yml'
    );
    assert.equal(
      jobs['windows-production-bootstrap-canary']?.with?.target_environment,
      'production'
    );
    assert.match(
      String(jobs['windows-production-bootstrap-canary']?.with?.base_url ?? ''),
      /vars\.CLASSROOMPATH_PRODUCTION_CANARY_PUBLIC_URL/
    );
    assert.equal(
      jobs['windows-production-bootstrap-canary']?.with?.diagnostic_mode,
      "${{ 'false' }}"
    );
    assert.match(
      String(jobs['windows-production-bootstrap-canary']?.if ?? ''),
      /needs\.deploy-production\.result == 'success'/
    );
    assert.match(
      String(jobs['windows-production-bootstrap-canary']?.if ?? ''),
      /needs\.smoke-test-production\.result == 'success'/
    );
    assert.match(
      String(jobs['windows-production-bootstrap-canary']?.if ?? ''),
      /staging_windows_firefox_high_risk == 'true'/
    );
    const productionBootstrapNeeds = normalizeNeeds(
      jobs['windows-production-bootstrap-canary']?.needs
    );
    assert.ok(productionBootstrapNeeds.includes('deploy-production'));
    assert.ok(productionBootstrapNeeds.includes('smoke-test-production'));
    assert.ok(productionBootstrapNeeds.includes('verify-staging-release-state'));
    assert.ok(
      !('continue-on-error' in jobs['windows-firefox-canary']),
      'reusable workflow jobs cannot use continue-on-error in the caller'
    );
    assert.equal(
      canaryReusableJob.outputs?.canary_result,
      '${{ steps.result.outputs.canary_result }}'
    );
    const windowsProductionBootstrapCanaryJob = findWorkflowJob(
      windowsProductionBootstrapCanaryWorkflow,
      'windows-production-bootstrap-canary'
    );
    assert.equal(
      findWorkflowStepByName(
        windowsProductionBootstrapCanaryJob,
        'Upload production bootstrap canary artifacts'
      )?.with?.name,
      'windows-production-bootstrap-canary'
    );
    assert.match(
      String(
        findWorkflowStepByName(
          windowsProductionBootstrapCanaryJob,
          'Upload production bootstrap canary artifacts'
        )?.if ?? ''
      ),
      /TARGET_ENVIRONMENT == 'production'/
    );
    assert.equal(
      findWorkflowStepByName(
        windowsProductionBootstrapCanaryJob,
        'Upload preproduction bootstrap canary artifacts'
      )?.with?.name,
      'preproduction-windows-bootstrap-canary'
    );
    assert.match(
      String(
        findWorkflowStepByName(
          windowsProductionBootstrapCanaryJob,
          'Upload preproduction bootstrap canary artifacts'
        )?.if ?? ''
      ),
      /TARGET_ENVIRONMENT != 'production'/
    );
    assert.match(
      String(
        findWorkflowStepByName(windowsProductionBootstrapCanaryJob, 'Record canary result')?.env
          ?.PREPRODUCTION_ARTIFACT_UPLOAD_OUTCOME ?? ''
      ),
      /TARGET_ENVIRONMENT == 'production'.*'success'/
    );
    assert.equal(
      findWorkflowStepByName(
        canaryReusableJob,
        'Download staging Firefox release evidence and assets'
      )?.['continue-on-error'],
      true
    );
    assert.equal(
      findWorkflowStepByName(canaryReusableJob, 'Run Firefox policy canary')?.['continue-on-error'],
      true
    );
    assert.match(
      String(
        findWorkflowStepByName(canaryReusableJob, 'Run Firefox policy canary')?.env
          ?.CLASSROOMPATH_STAGING_CANARY_PUBLIC_URL ?? ''
      ),
      /inputs\.staging_canary_public_url/,
      'Windows Firefox canary must export the caller-provided canary URL for deploy-targets.mjs'
    );
    const releaseEvidenceStepForEnv = findWorkflowStepByName(
      jobs['release-evidence'],
      'Generate release evidence'
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.WINDOWS_FIREFOX_CANARY_RESULT,
      "${{ needs.verify-staging-release-state.outputs.reuse_windows_canaries == 'true' && needs.windows-firefox-canary.result == 'skipped' && needs.verify-staging-release-state.outputs.windows_firefox_canary_result || needs.windows-firefox-canary.outputs.canary_result || needs.windows-firefox-canary.result }}"
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.WINDOWS_STAGING_BOOTSTRAP_CANARY_RESULT,
      "${{ needs.verify-staging-release-state.outputs.reuse_windows_canaries == 'true' && needs.windows-staging-bootstrap-canary.result == 'skipped' && needs.verify-staging-release-state.outputs.windows_staging_bootstrap_canary_result || needs.windows-staging-bootstrap-canary.outputs.canary_result || needs.windows-staging-bootstrap-canary.result }}"
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.STAGING_ENROLLMENT_DOWNLOAD_RESULT,
      '${{ needs.verify-staging-release-state.outputs.staging_enrollment_download_result }}'
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.STAGING_LINUX_ENROLLMENT_SCRIPT_RESULT,
      '${{ needs.verify-staging-release-state.outputs.staging_linux_enrollment_script_result }}'
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.STAGING_WINDOWS_ENROLLMENT_SCRIPT_RESULT,
      '${{ needs.verify-staging-release-state.outputs.staging_windows_enrollment_script_result }}'
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.PREPRODUCTION_WINDOWS_BOOTSTRAP_CANARY_RESULT,
      "${{ needs.verify-staging-release-state.outputs.reuse_windows_canaries == 'true' && needs.windows-staging-bootstrap-canary.result == 'skipped' && needs.verify-staging-release-state.outputs.windows_staging_bootstrap_canary_result || needs.windows-staging-bootstrap-canary.outputs.canary_result || needs.windows-staging-bootstrap-canary.result }}"
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.PREPRODUCTION_WINDOWS_BOOTSTRAP_CANARY_JOB_RESULT,
      '${{ needs.windows-staging-bootstrap-canary.result }}'
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.PREPRODUCTION_WINDOWS_BOOTSTRAP_FAILURE_BOUNDARY_ID,
      "${{ needs.windows-staging-bootstrap-canary.outputs.failure_boundary_id || 'preproduction-windows-bootstrap-canary' }}"
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.LIVE_WINDOWS_PRODUCTION_BOOTSTRAP_CANARY_RESULT,
      '${{ needs.windows-production-bootstrap-canary-retry.outputs.canary_result || needs.windows-production-bootstrap-canary.outputs.canary_result || needs.windows-production-bootstrap-canary.result }}'
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.LIVE_WINDOWS_PRODUCTION_BOOTSTRAP_CANARY_JOB_RESULT,
      "${{ needs.windows-production-bootstrap-canary-retry.result != 'skipped' && needs.windows-production-bootstrap-canary-retry.result || needs.windows-production-bootstrap-canary.result }}"
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.LIVE_WINDOWS_PRODUCTION_BOOTSTRAP_CANARY_FAILURE_CLASS,
      '${{ needs.windows-production-bootstrap-canary-retry.outputs.failure_class || needs.windows-production-bootstrap-canary.outputs.failure_class }}'
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.LIVE_WINDOWS_PRODUCTION_BOOTSTRAP_FAILURE_BOUNDARY_ID,
      "${{ needs.windows-production-bootstrap-canary.outputs.failure_boundary_id || 'windows-production-bootstrap-canary' }}"
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.STAGING_LINUX_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE,
      '${{ needs.verify-staging-release-state.outputs.staging_linux_bootstrap_failure_boundary_message }}'
    );
    assert.match(
      deployWorkflowText,
      /Windows staging bootstrap canary did not produce a failure boundary/
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.LINUX_PRODUCTION_BOOTSTRAP_CANARY_RESULT,
      'not_run_preproduction_authoritative'
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.LINUX_PRODUCTION_BOOTSTRAP_CANARY_JOB_RESULT,
      'skipped'
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.LINUX_PRODUCTION_BOOTSTRAP_FAILURE_BOUNDARY_ID,
      'preproduction-installed-client-evidence'
    );
    assert.equal(
      releaseEvidenceStepForEnv?.env?.LINUX_PRODUCTION_BOOTSTRAP_FAILURE_BOUNDARY_MESSAGE,
      'Functional installed-client evidence is gated before production promotion.'
    );
    assert.match(
      String(
        findWorkflowStepByName(jobs['release-evidence'], 'Generate release evidence')?.run ?? ''
      ),
      /cat release-evidence\.md >> "\$GITHUB_STEP_SUMMARY"/,
      'release evidence markdown, including the compact canary boundary summary, must be appended to the job summary'
    );
    assert.ok(deployWorkflowText.includes('Generate release evidence bundle'));
    assert.ok(deployWorkflowText.includes('Record release evidence bundle follow-up command'));
    assert.ok(deployWorkflowText.includes('Generate deploy brief'));
    assert.match(
      deployWorkflowText,
      /npm run ops:deploy-brief -- \\\n+\s+--release-evidence "\$release_evidence_path" \\\n+\s+--output-dir deploy-brief/
    );
    assert.match(
      deployWorkflowText,
      /cat deploy-brief\/deploy-brief\.md >> "\$GITHUB_STEP_SUMMARY"/
    );
    assert.ok(deployWorkflowText.includes('Generate release timing summary'));
    assert.ok(deployWorkflowText.includes('scripts/run-github-run-timing-summary.mjs'));
    assert.equal(
      releaseEvidenceStepForEnv?.env?.RUN_TIMING_SUMMARY_PATH,
      'release-timing-summary/run-timing-summary.json'
    );
    const bundleStep = findWorkflowStepByName(
      jobs['release-evidence'],
      'Generate release evidence bundle'
    );
    assert.equal(bundleStep?.env?.EVIDENCE_DEPLOY_RUN, '${{ github.run_id }}');
    assert.equal(bundleStep?.env?.EVIDENCE_TAG, '${{ github.ref_name }}');
    assert.equal(
      bundleStep?.env?.EVIDENCE_RELEASE_BUNDLE_RUN,
      '${{ needs.resolve-release-images.outputs.rc_run_id }}'
    );
    assert.equal(
      bundleStep?.env?.EVIDENCE_PRODUCTION_URL,
      '${{ steps.production-target.outputs.public_url }}'
    );
    assert.match(
      String(bundleStep?.run ?? ''),
      /node scripts\/release-evidence-bundle\.mjs \\\n+\s+--deploy-run "\$EVIDENCE_DEPLOY_RUN" \\\n+\s+--tag "\$EVIDENCE_TAG" \\\n+\s+--release-bundle-run "\$EVIDENCE_RELEASE_BUNDLE_RUN" \\\n+\s+--production-url "\$EVIDENCE_PRODUCTION_URL" \\\n+\s+--output-dir release-evidence-bundle/
    );
    const uploadReleaseEvidenceStep = findWorkflowStepByName(
      jobs['release-evidence'],
      'Upload release evidence'
    );
    assert.equal(uploadReleaseEvidenceStep?.with?.['if-no-files-found'], 'ignore');
    assert.match(
      String(uploadReleaseEvidenceStep?.with?.path ?? ''),
      /release-evidence-bundle\/\*\*/,
      'release evidence upload should preserve the full best-effort bundle when present'
    );
    assert.match(
      String(uploadReleaseEvidenceStep?.with?.path ?? ''),
      /release-timing-summary\/\*\*/,
      'release evidence upload should preserve the automatic run timing summary'
    );
    assert.match(
      String(uploadReleaseEvidenceStep?.with?.path ?? ''),
      /deploy-brief\/\*\*/,
      'release evidence upload should preserve the compact deploy brief'
    );
    const failDeployBriefStep = findWorkflowStepByName(
      jobs['release-evidence'],
      'Fail release evidence on deploy brief failure'
    );
    assert.match(
      String(failDeployBriefStep?.run ?? ''),
      /deploy-brief\/deploy-brief\.json/,
      'release evidence must inspect the generated deploy brief status'
    );
    assert.match(
      String(failDeployBriefStep?.run ?? ''),
      /Deploy brief status is not releasable/,
      'release evidence must fail the workflow when the deploy brief status is fail'
    );
    assert.ok(!jobs['production-client-update-canary']);
    assert.equal(
      jobs['windows-production-bootstrap-canary']?.with?.target_environment,
      'production',
      'production deploy must exercise the live Windows installed-client bootstrap canary'
    );
    assert.equal(
      jobs['linux-production-bootstrap-canary'],
      undefined,
      'production deploy must not repeat full Linux installed-client bootstrap canaries after deploy'
    );
    const deployNeeds = normalizeNeeds(jobs['deploy-production']?.needs);
    const releaseEvidenceNeeds = normalizeNeeds(jobs['release-evidence']?.needs);
    assert.ok(deployNeeds.includes('resolve-release-images'));
    assert.ok(deployNeeds.includes('verify-staging-release-state'));
    assert.ok(!deployNeeds.includes('windows-firefox-canary'));
    assert.ok(deployNeeds.includes('windows-staging-bootstrap-canary'));
    assert.ok(releaseEvidenceNeeds.includes('windows-firefox-canary'));
    assert.ok(releaseEvidenceNeeds.includes('windows-staging-bootstrap-canary'));
    assert.ok(releaseEvidenceNeeds.includes('windows-production-bootstrap-canary'));
    assert.ok(!releaseEvidenceNeeds.includes('linux-production-bootstrap-canary'));
    assert.match(String(jobs['deploy-production']?.if ?? ''), /^always\(\) && /);
    assert.doesNotMatch(String(jobs['deploy-production']?.if ?? ''), /windows-firefox-canary/);
    assert.match(
      String(jobs['deploy-production']?.if ?? ''),
      /needs\.verify-staging-release-state\.outputs\.staging_windows_firefox_high_risk != 'true' \|\| \(needs\.verify-staging-release-state\.outputs\.reuse_windows_canaries == 'true' && needs\.windows-staging-bootstrap-canary\.result == 'skipped'\) \|\| needs\.windows-staging-bootstrap-canary\.result == 'success'/
    );
    assert.ok(
      normalizeNeeds(jobs['rollback-production']?.needs).includes(
        'windows-production-bootstrap-canary'
      ),
      'rollback must observe a failed live Windows production canary'
    );
    assert.ok(
      !normalizeNeeds(jobs['rollback-production']?.needs).includes(
        'linux-production-bootstrap-canary'
      ),
      'rollback should not wait on full Linux installed-client canaries after production deploy'
    );
    const rollbackIf = String(jobs['rollback-production']?.if ?? '');
    assert.match(rollbackIf, /needs\.windows-production-bootstrap-canary\.result == 'failure'/);
    // Infra-classified canary failures retry before rollback; product failures and an
    // exhausted retry still roll back.
    assert.match(
      rollbackIf,
      /needs\.windows-production-bootstrap-canary\.outputs\.failure_class != 'infra' \|\| needs\.windows-production-bootstrap-canary-retry\.result == 'failure'/
    );
    assert.ok(
      normalizeNeeds(jobs['rollback-production']?.needs).includes(
        'windows-production-bootstrap-canary-retry'
      ),
      'rollback must wait for the infra canary retry'
    );
    const retryJob = jobs['windows-production-bootstrap-canary-retry'];
    assert.ok(retryJob, 'infra retry job must exist');
    assert.equal(retryJob.uses, './.github/workflows/windows-production-bootstrap-canary.yml');
    assert.match(
      String(retryJob.if ?? ''),
      /needs\.windows-production-bootstrap-canary\.outputs\.failure_class == 'infra'/
    );
    assert.match(
      String(retryJob.if ?? ''),
      /needs\.windows-production-bootstrap-canary\.result == 'failure'/
    );
    assert.equal(
      windowsProductionBootstrapCanaryWorkflow.on?.workflow_call?.outputs?.failure_class?.value,
      '${{ jobs.windows-production-bootstrap-canary.outputs.failure_class }}'
    );
    assert.ok(windowsProductionBootstrapCanaryWorkflow.on?.workflow_call?.inputs);
    assert.equal(
      windowsProductionBootstrapCanaryWorkflow.on?.workflow_call?.outputs?.failure_boundary_id
        ?.value,
      '${{ jobs.windows-production-bootstrap-canary.outputs.failure_boundary_id }}'
    );
    assert.equal(
      windowsProductionBootstrapCanaryWorkflow.on?.workflow_call?.outputs?.failure_boundary_message
        ?.value,
      '${{ jobs.windows-production-bootstrap-canary.outputs.failure_boundary_message }}'
    );
    assert.equal(
      linuxProductionBootstrapCanaryWorkflow.on?.workflow_call?.outputs?.failure_boundary_id?.value,
      '${{ jobs.linux-production-bootstrap-canary.outputs.failure_boundary_id }}'
    );
    assert.equal(
      windowsProductionBootstrapCanaryWorkflow.on?.workflow_call?.inputs?.target_environment
        ?.required,
      true
    );
    assert.equal(
      windowsProductionBootstrapCanaryWorkflow.on?.workflow_call?.inputs?.base_url?.required,
      true
    );
    assert.match(
      String(
        findWorkflowStepByName(windowsProductionBootstrapCanaryJob, 'Resolve target host')?.run ??
          ''
      ),
      /STAGING_DEPLOY_/,
      'manual bootstrap diagnostics should be able to resolve staging SSH/secrets without changing the production deploy caller'
    );
    const linuxProductionBootstrapCanaryJob = findWorkflowJob(
      linuxProductionBootstrapCanaryWorkflow,
      'linux-production-bootstrap-canary'
    );
    assert.match(
      String(
        findWorkflowStepByName(linuxProductionBootstrapCanaryJob, 'Resolve canary inputs')?.run ??
          ''
      ),
      /node scripts\/deploy-targets\.mjs get "\$target_environment" publicUrl/,
      'Linux bootstrap canary must derive the public URL from the target environment when the caller passes an empty base_url'
    );
    assert.match(
      String(
        findWorkflowStepByName(
          linuxProductionBootstrapCanaryJob,
          'Verify Linux AJAX auto-allow canary'
        )?.env?.LINUX_AJAX_AUTO_ALLOW_CANARY_API_URL ?? ''
      ),
      /steps\.inputs\.outputs\.base_url/,
      'Linux AJAX verification must use the resolved canary base_url, not the raw workflow input'
    );
    assert.match(
      String(
        findWorkflowStepByName(
          linuxProductionBootstrapCanaryJob,
          'Download live linux/install-openpath.sh enrollment script'
        )?.run ?? ''
      ),
      /\$PRODUCTION_BASE_URL\/api\/enroll\/\$CLASSROOM_ID"/,
      'Linux bootstrap canary must download the canonical Linux enrollment script URL'
    );
    assert.doesNotMatch(
      String(
        findWorkflowStepByName(
          linuxProductionBootstrapCanaryJob,
          'Download live linux/install-openpath.sh enrollment script'
        )?.run ?? ''
      ),
      /\/linux\/install-openpath\.sh/,
      'Linux bootstrap canary must not use a non-existent nested linux/install-openpath.sh route'
    );
    assert.match(
      String(
        findWorkflowStepByName(linuxProductionBootstrapCanaryJob, 'Resolve target host')?.run ?? ''
      ),
      /github_actions_remote_install_ssh_key/,
      'Linux bootstrap canary must resolve the remote target before reading production runtime env'
    );
    assert.match(
      String(
        findWorkflowStepByName(
          linuxProductionBootstrapCanaryJob,
          'Read target client canary admin token'
        )?.run ?? ''
      ),
      /github_actions_remote_read_env_key/,
      'Linux bootstrap canary must read CP_CLIENT_CANARY_ADMIN_TOKEN from the target runtime env'
    );
    assert.match(
      deployWorkflowText,
      /CP_EMAIL_PREFLIGHT_ALLOW_DAILY_QUOTA:\s+\$\{\{ needs\.verify-staging-release-state\.outputs\.staging_email_delivery_high_risk == 'true' && '0' \|\| '1' \}\}/
    );
    assert.match(
      deployWorkflowText,
      /CP_EMAIL_PREFLIGHT_MODE:\s+\$\{\{ needs\.verify-staging-release-state\.outputs\.staging_email_delivery_high_risk == 'true' && 'required' \|\| 'skip' \}\}/
    );
    assert.match(deployWorkflowText, /envs: .*CLASSROOMPATH_DEPLOY_ROOT/);
    assert.match(deployWorkflowText, /envs: .*CP_EMAIL_PREFLIGHT_ALLOW_DAILY_QUOTA/);
    assert.match(deployWorkflowText, /envs: .*CP_EMAIL_PREFLIGHT_MODE/);
    const downloadDeployDebugStep = findWorkflowStepByName(
      jobs['deploy-production'],
      'Download deploy debug artifact'
    );
    const uploadDeployDebugStep = findWorkflowStepByName(
      jobs['deploy-production'],
      'Upload deploy debug artifact'
    );
    assert.equal(downloadDeployDebugStep?.if, 'failure()');
    assert.equal(uploadDeployDebugStep?.if, 'failure()');
    assert.equal(downloadDeployDebugStep?.['continue-on-error'], true);
    assert.equal(uploadDeployDebugStep?.['continue-on-error'], true);
    assert.match(
      String(downloadDeployDebugStep?.run ?? ''),
      /\$\{CLASSROOMPATH_DEPLOY_ROOT%\/\}\/release-state\/deploy-debug\.json/,
      'production deploy failure should fetch the sanitized deploy-debug.json from the configured deploy root'
    );
    assert.equal(
      uploadDeployDebugStep?.with?.name,
      'production-deploy-debug-${{ github.ref_name }}'
    );
    assert.equal(uploadDeployDebugStep?.with?.['if-no-files-found'], 'ignore');
    assert.equal(uploadDeployDebugStep?.with?.path, 'deploy-debug.json');
    assert.ok(!deployNeeds.includes('release-gate-staging'));
  });

  test('deploy workflow verifies the real production host state last', () => {
    const workflow = readWorkflow('.github/workflows/deploy.yml');
    const workflowText = readText('.github/workflows/deploy.yml');
    const job = findWorkflowJob(workflow, 'verify-production-host-state');
    const needs = normalizeNeeds(job.needs);
    const condition = String(job.if ?? '');
    const verifyStep = findWorkflowStepByName(job, 'Verify production host state');
    const verifyScript = String(verifyStep.run ?? '');

    assert.match(condition, /always\(\)/u);
    assert.match(condition, /startsWith\(github\.ref, 'refs\/tags\/v'\)/u);
    assert.match(condition, /needs\.deploy-production\.result != 'skipped'/u);
    for (const required of [
      'deploy-production',
      'smoke-test-production',
      'windows-production-bootstrap-canary',
      'windows-production-bootstrap-canary-retry',
      'rollback-production',
    ]) {
      assert.ok(needs.includes(required), `verify-production-host-state must need ${required}`);
    }
    assert.match(verifyScript, /scripts\/verify-production-host-state\.mjs/u);
    assert.match(verifyScript, /--current-images-file/u);
    assert.match(verifyScript, /--deployment-phase-file/u);
    assert.equal(
      job.steps?.some((step) => step['continue-on-error'] === true),
      false,
      'the production host state gate must fail closed'
    );
    assert.ok(
      workflowText.indexOf('  verify-production-host-state:') >
        workflowText.indexOf('  rollback-production:'),
      'the production host state gate must run after rollback-production'
    );
  });
});

const WINDOWS_REUSE_APP_SHA = '1'.repeat(40);
const WINDOWS_REUSE_OPENPATH_SHA = 'a'.repeat(40);
const WINDOWS_REUSE_RELEASE_ID = 'r'.repeat(64);
const WINDOWS_REUSE_IMAGES = {
  gateway: 'ghcr.io/balejosg/gateway@sha256:1',
  migrations: 'ghcr.io/balejosg/migrations@sha256:2',
  openpathFirefoxAssets: 'ghcr.io/balejosg/openpath-firefox-assets@sha256:3',
  openpathApi: 'ghcr.io/balejosg/openpath-api@sha256:4',
  spa: 'ghcr.io/balejosg/spa@sha256:5',
  verifier: 'ghcr.io/balejosg/verifier@sha256:6',
};

function freshWindowsCanaryVerification(
  overrides: Record<string, string> = {}
): Record<string, string> {
  return {
    STAGING_VERIFIED_APP_SHA: WINDOWS_REUSE_APP_SHA,
    STAGING_VERIFIED_RELEASE_ID: WINDOWS_REUSE_RELEASE_ID,
    STAGING_VERIFIED_OPENPATH_SHA: WINDOWS_REUSE_OPENPATH_SHA,
    STAGING_VERIFIED_GATEWAY_IMAGE: WINDOWS_REUSE_IMAGES.gateway,
    STAGING_VERIFIED_MIGRATIONS_IMAGE: WINDOWS_REUSE_IMAGES.migrations,
    STAGING_VERIFIED_OPENPATH_FIREFOX_ASSETS_IMAGE: WINDOWS_REUSE_IMAGES.openpathFirefoxAssets,
    STAGING_VERIFIED_OPENPATH_API_IMAGE: WINDOWS_REUSE_IMAGES.openpathApi,
    STAGING_VERIFIED_SPA_IMAGE: WINDOWS_REUSE_IMAGES.spa,
    STAGING_VERIFIED_VERIFIER_IMAGE: WINDOWS_REUSE_IMAGES.verifier,
    STAGING_VERIFIED_AT: '2026-12-14T09:00:00Z',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: 'success',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: WINDOWS_REUSE_APP_SHA,
    STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID: 'none',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID: '123456789',
    STAGING_WINDOWS_BOOTSTRAP_RESULT: 'success',
    STAGING_FIREFOX_POLICY_RESULT: 'success',
    STAGING_FIREFOX_RELEASE_ARTIFACTS: 'present',
    STAGING_FIREFOX_SIGNATURE_SOURCE: 'amo',
    STAGING_FIREFOX_SIGNATURE_STATE: 'signed',
    STAGING_FIREFOX_EXTENSION_ID: 'openpath@example.invalid',
    STAGING_FIREFOX_RELEASE_VERSION: '1.0.0',
    STAGING_FIREFOX_METADATA_SHA256: 'm'.repeat(64),
    STAGING_FIREFOX_XPI_SHA256: 'x'.repeat(64),
    ...overrides,
  };
}

function evaluateFreshWindowsCanaryReuse(
  overrides: Partial<Parameters<typeof evaluateWindowsCanaryReuse>[0]> = {}
) {
  return evaluateWindowsCanaryReuse({
    verification: freshWindowsCanaryVerification(),
    expectedAppSha: WINDOWS_REUSE_APP_SHA,
    expectedReleaseId: WINDOWS_REUSE_RELEASE_ID,
    expectedOpenpathSha: WINDOWS_REUSE_OPENPATH_SHA,
    expectedImages: WINDOWS_REUSE_IMAGES,
    now: new Date('2026-12-14T10:00:00Z'),
    ...overrides,
  });
}

test('deploy workflow can force Windows canaries and reuses only fresh verified staging evidence', () => {
  const workflow = readWorkflow('.github/workflows/deploy.yml');
  const workflowText = readText('.github/workflows/deploy.yml');
  const jobs = workflow.jobs ?? {};
  const verifyJob = findWorkflowJob(workflow, 'verify-staging-release-state');
  const decideStep = findWorkflowStepByName(verifyJob, 'Decide Windows canary reuse');
  const releaseEvidenceJob = findWorkflowJob(workflow, 'release-evidence');
  const releaseEvidenceStep = findWorkflowStepByName(
    releaseEvidenceJob,
    'Generate release evidence'
  );

  assert.equal(
    workflow.on?.workflow_dispatch?.inputs?.force_windows_canaries?.default,
    false,
    'deploy must accept an opt-in force flag for Windows canaries'
  );
  assert.equal(workflow.on?.workflow_dispatch?.inputs?.force_windows_canaries?.type, 'boolean');
  assert.match(String(decideStep?.run ?? ''), /node scripts\/decide-windows-canary-reuse\.mjs/u);
  assert.equal(decideStep?.env?.FORCE_WINDOWS_CANARIES, '${{ inputs.force_windows_canaries }}');
  assert.equal(decideStep?.env?.EXPECTED_APP_SHA, '${{ github.sha }}');
  assert.equal(
    decideStep?.env?.EXPECTED_RELEASE_ID,
    '${{ needs.resolve-release-images.outputs.release_id }}'
  );
  assert.equal(
    decideStep?.env?.EXPECTED_OPENPATH_SHA,
    '${{ needs.resolve-release-images.outputs.openpath_sha }}'
  );
  assert.equal(
    verifyJob.outputs?.reuse_windows_canaries,
    '${{ steps.windows-canary-reuse.outputs.reuse_windows_canaries }}'
  );
  assert.match(
    String(jobs['windows-firefox-canary']?.if ?? ''),
    /needs\.verify-staging-release-state\.outputs\.reuse_windows_canaries != 'true'/
  );
  assert.match(
    String(jobs['windows-staging-bootstrap-canary']?.if ?? ''),
    /needs\.verify-staging-release-state\.outputs\.reuse_windows_canaries != 'true'/
  );
  assert.equal(
    releaseEvidenceStep?.env?.REUSED_FROM_RUN_ID,
    '${{ needs.verify-staging-release-state.outputs.windows_canary_reused_from_run_id }}'
  );
  assert.equal(
    releaseEvidenceStep?.env?.REUSED_VERIFIED_AT,
    '${{ needs.verify-staging-release-state.outputs.windows_canary_reused_verified_at }}'
  );
  assert.equal(
    releaseEvidenceStep?.env?.WINDOWS_CANARIES_REUSED,
    '${{ needs.verify-staging-release-state.outputs.reuse_windows_canaries }}'
  );
});

test('Windows canary reuse accepts fresh exact-candidate staging evidence', () => {
  const result = evaluateFreshWindowsCanaryReuse();

  assert.equal(result.reuse, true);
  assert.deepEqual(result.failures, []);
  assert.equal(result.reuseFromRunId, '123456789');
  assert.equal(result.reusedVerifiedAt, '2026-12-14T09:00:00Z');
  assert.equal(result.windowsStagingBootstrapCanaryResult, 'success');
  assert.equal(result.windowsFirefoxCanaryResult, 'success');
});

test('Windows canary reuse fails closed for forced runs, stale evidence, and candidate mismatches', () => {
  const forced = evaluateFreshWindowsCanaryReuse({ forceWindowsCanaries: true });
  assert.equal(forced.reuse, false);
  assert.ok(forced.failures.includes('forced-by-operator'));

  const expired = evaluateFreshWindowsCanaryReuse({
    now: new Date('2026-12-15T10:00:00Z'),
  });
  assert.equal(expired.reuse, false);
  assert.ok(expired.failures.includes('verified-at-expired'));

  const future = evaluateFreshWindowsCanaryReuse({
    now: new Date('2026-12-14T08:00:00Z'),
  });
  assert.equal(future.reuse, false);
  assert.ok(future.failures.includes('verified-at-in-future'));

  for (const overrides of [
    { STAGING_VERIFIED_APP_SHA: '2'.repeat(40) },
    { STAGING_VERIFIED_RELEASE_ID: 'other-release' },
    { STAGING_VERIFIED_OPENPATH_SHA: 'b'.repeat(40) },
    { STAGING_VERIFIED_GATEWAY_IMAGE: 'ghcr.io/balejosg/gateway@sha256:9' },
  ] as Array<Record<string, string>>) {
    const result = evaluateFreshWindowsCanaryReuse({
      verification: freshWindowsCanaryVerification(overrides),
    });
    assert.equal(result.reuse, false);
    assert.ok(result.failures.some((failure) => failure.startsWith('candidate-')));
  }

  const missing = evaluateFreshWindowsCanaryReuse({
    verification: freshWindowsCanaryVerification({
      STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: '',
      STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: 'old-sha',
      STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID: 'x',
      STAGING_WINDOWS_BOOTSTRAP_CANARY_RUN_ID: '',
      STAGING_FIREFOX_POLICY_RESULT: 'failed',
    }),
  });
  assert.equal(missing.reuse, false);
  assert.ok(missing.failures.includes('bootstrap-canary:result-not-success'));
  assert.ok(missing.failures.includes('bootstrap-canary:app-sha-mismatch'));
  assert.ok(missing.failures.includes('bootstrap-canary:failure-boundary-not-none'));
  assert.ok(missing.failures.includes('bootstrap-canary:run-id-missing'));
  assert.ok(missing.failures.includes('windows-firefox-canary:result-not-success'));

  const failedExplicitFirefox = evaluateFreshWindowsCanaryReuse({
    verification: freshWindowsCanaryVerification({
      STAGING_WINDOWS_FIREFOX_CANARY_RESULT: 'failed',
    }),
  });
  assert.equal(failedExplicitFirefox.reuse, false);
  assert.ok(failedExplicitFirefox.failures.includes('windows-firefox-canary:result-not-success'));

  const nullish = evaluateWindowsCanaryReuse({
    verification: null,
    expectedAppSha: WINDOWS_REUSE_APP_SHA,
    expectedReleaseId: WINDOWS_REUSE_RELEASE_ID,
    expectedOpenpathSha: WINDOWS_REUSE_OPENPATH_SHA,
    expectedImages: WINDOWS_REUSE_IMAGES,
    now: new Date('2026-12-14T10:00:00Z'),
  });
  assert.equal(nullish.reuse, false);
  assert.equal(nullish.windowsStagingBootstrapCanaryResult, '');
  assert.equal(nullish.windowsFirefoxCanaryResult, '');
});

describe('deploy workflow shell interpolation safety', () => {
  test('no deploy run step interpolates needs outputs or github.ref_name', () => {
    const workflow = readWorkflow('.github/workflows/deploy.yml');
    for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        const run = String(step.run ?? '');
        if (!run) continue;
        assert.doesNotMatch(
          run,
          /\$\{\{\s*needs\.[^}]*\.outputs\./u,
          `${jobName} / ${String(step.name)} interpolates a needs output inside run`
        );
        assert.doesNotMatch(
          run,
          /\$\{\{\s*github\.ref_name\s*\}\}/u,
          `${jobName} / ${String(step.name)} interpolates github.ref_name inside run`
        );
      }
    }
  });

  test('release-evidence runs no expressions and keeps checkout credentials out of git config', () => {
    const workflow = readWorkflow('.github/workflows/deploy.yml');
    const job = findWorkflowJob(workflow, 'release-evidence');
    assert.deepEqual((job as { permissions?: Record<string, string> }).permissions, {
      actions: 'read',
      contents: 'read',
    });
    const checkout = (job.steps ?? []).find((step) =>
      String(step.uses ?? '').startsWith('actions/checkout@')
    );
    assert.equal(checkout?.with?.['persist-credentials'], false);
    for (const step of job.steps ?? []) {
      assert.ok(
        !String(step.run ?? '').includes('${{'),
        `release-evidence / ${String(step.name)} must not interpolate expressions in run`
      );
    }
    const releaseStep = findWorkflowStepByName(job, 'Generate release evidence');
    assert.match(String(releaseStep.run ?? ''), /write-release-evidence-input\.mjs/u);
    assert.equal(releaseStep.env?.STAGING_URL, '${{ steps.staging-target.outputs.public_url }}');
  });

  test('all deploy setup-node steps disable the npm cache', () => {
    const workflow = readWorkflow('.github/workflows/deploy.yml');
    const setupSteps = Object.entries(workflow.jobs ?? {}).flatMap(([jobName, job]) =>
      (job.steps ?? [])
        .filter((step) => step.uses === './.github/actions/setup-node')
        .map((step) => ({ jobName, step }))
    );
    assert.ok(setupSteps.length >= 4);
    for (const { jobName, step } of setupSteps) {
      assert.equal(
        step.with?.['enable-cache'],
        'false',
        `${jobName} setup-node must disable the cache`
      );
    }
  });
});

describe('canary workflow checkout requirements', () => {
  test('every workflow job that runs the classroom canary checks out submodules with full history', () => {
    const workflowsDir = resolve(import.meta.dirname, '..', '.github', 'workflows');
    const workflowFiles = readdirSync(workflowsDir)
      .filter((entry) => /\.ya?ml$/u.test(entry))
      .sort();
    const canaryEntrypoint =
      /(?:^|[\s/])(?:prepromotion-fleet-soak\.mjs|promote-current-staging-candidate\.sh|describe-promotion\.mjs)\b|npm run verify:promotion-ready\b|verify-production-promotion-ready\.sh\b/u;
    const checked: string[] = [];

    for (const fileName of workflowFiles) {
      const workflow = readWorkflow(`.github/workflows/${fileName}`);
      for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
        const steps = job.steps ?? [];
        if (!steps.some((step) => canaryEntrypoint.test(String(step.run ?? '')))) continue;
        checked.push(`${fileName}:${jobName}`);
        const checkouts = steps.filter((step) =>
          String(step.uses ?? '').startsWith('actions/checkout@')
        );
        assert.ok(checkouts.length > 0, `${fileName}:${jobName} must checkout the repository`);
        for (const checkout of checkouts) {
          assert.equal(
            checkout.with?.['fetch-depth'],
            0,
            `${fileName}:${jobName} must fetch full history for the OpenPath submodule diff`
          );
          assert.equal(
            checkout.with?.submodules,
            'recursive',
            `${fileName}:${jobName} must download upstream/openpath for the canary`
          );
          if (
            fileName === 'promote-current-staging-candidate.yml' &&
            jobName === 'describe-promotion'
          ) {
            assert.equal(
              checkout.with?.['persist-credentials'],
              false,
              'describe-promotion checkout must not persist credentials'
            );
          }
        }
      }
    }

    assert.ok(checked.includes('promote-current-staging-candidate.yml:run-promotion-gates'));
    assert.ok(checked.includes('promote-current-staging-candidate.yml:describe-promotion'));
    assert.ok(
      checked.includes('nightly-staging-candidate.yml:verify-production-promotion-readiness')
    );
  });
});
