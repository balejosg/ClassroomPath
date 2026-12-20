import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertTextExcludesAll,
  assertTextIncludesAll,
  findWorkflowJob,
  findWorkflowStepByName,
  readProjectJson,
  readProjectText,
  readProjectWorkflow,
  type WorkflowDefinition,
} from './helpers/ops-contracts.ts';

type PackageDefinition = {
  scripts?: Record<string, string>;
};

const currentFilePath = fileURLToPath(import.meta.url);
const testDir = dirname(currentFilePath);
const projectRoot = resolve(testDir, '..');

function readWorkflow(relativePath: string): WorkflowDefinition {
  return readProjectWorkflow(relativePath);
}

function readText(relativePath: string): string {
  return readProjectText(relativePath);
}

function readPackageJson(): PackageDefinition {
  return readProjectJson<PackageDefinition>('package.json');
}

function assertNpmCiJobsUseSharedNodeSetup(relativePath: string) {
  const workflow = readWorkflow(relativePath);

  for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
    const steps = job.steps ?? [];
    const npmCiIndexes = steps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => String(step.run ?? '').includes('npm ci'));

    for (const { step, index } of npmCiIndexes) {
      const setupStep = steps
        .slice(0, index)
        .find((candidate) => candidate.uses === './.github/actions/setup-node');

      assert.ok(
        setupStep,
        `${relativePath} job ${jobName} must run shared setup-node before ${step.name ?? 'npm ci'}`
      );
    }

    const installsRoot = npmCiIndexes.some(
      ({ step }) => !step['working-directory'] && step.run === 'npm ci'
    );
    const installsOpenPath = npmCiIndexes.some(
      ({ step }) => step['working-directory'] === 'upstream/openpath' && step.run === 'npm ci'
    );

    if (installsRoot && installsOpenPath) {
      const setupStep = steps.find((step) => step.uses === './.github/actions/setup-node');
      assert.match(
        String(setupStep?.with?.['cache-dependency-path'] ?? ''),
        /package-lock\.json[\s\S]*upstream\/openpath\/package-lock\.json/,
        `${relativePath} job ${jobName} must cache both root and OpenPath npm lockfiles`
      );
    }
  }
}

function workflowPaths(): string[] {
  return readdirSync(resolve(projectRoot, '.github/workflows'))
    .filter((entry) => /\.ya?ml$/.test(entry))
    .sort()
    .map((entry) => `.github/workflows/${entry}`);
}

describe('Workflow core contracts', () => {
  test('Sync OpenPath fails the run when a requested sync is blocked', () => {
    const workflow = readWorkflow('.github/workflows/sync-openpath.yml');
    const syncJob = findWorkflowJob(workflow, 'sync');
    const normalize = (value: unknown) =>
      String(value ?? '')
        .replace(/\s+/gu, ' ')
        .trim();
    const requested =
      "(steps.check.outputs.has_updates == 'true' || github.event_name == 'workflow_dispatch')";

    // verify must not stop the job by itself: its outcome drives the blocked/sync branches.
    const verify = findWorkflowStepByName(syncJob, 'Verify OpenPath upstream checks');
    assert.equal(verify.id, 'verify');
    assert.equal(verify['continue-on-error'], true);
    assert.equal(normalize(verify.if), `steps.lock.outputs.locked != 'true' && ${requested}`);

    // Exact conjunction: unlocked AND verify not green AND (updates OR manual dispatch).
    const blockedNote = findWorkflowStepByName(syncJob, 'Blocked note');
    assert.equal(
      normalize(blockedNote.if),
      `steps.lock.outputs.locked != 'true' && steps.verify.outcome != 'success' && ${requested}`
    );
    const blockedLines = String(blockedNote.run ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    assert.match(blockedLines[0], /^echo "::error::OpenPath sync blocked: /u);
    assert.equal(blockedLines.at(-1), 'exit 1', 'the blocked note must end the run red');

    // The lock path stays green and is disjoint from the blocked path.
    const lockedNote = findWorkflowStepByName(syncJob, 'Locked note');
    assert.equal(normalize(lockedNote.if), "steps.lock.outputs.locked == 'true'");
    assert.doesNotMatch(String(lockedNote.run ?? ''), /exit [1-9]|::error::/u);
  });

  test('Sync OpenPath commits a lockfile that matches the new OpenPath workspaces', () => {
    // The root lockfile pins the upstream/openpath/* workspaces, so a submodule
    // bump that changes their dependencies (cba737a: Stryker 10) breaks every
    // `npm ci` on main unless the bot reconciles the lockfile in the same commit.
    const workflow = readWorkflow('.github/workflows/sync-openpath.yml');
    const syncJob = findWorkflowJob(workflow, 'sync');
    const steps = syncJob.steps ?? [];
    const indexOf = (name: string) => steps.findIndex((step) => step.name === name);

    const updateSubmodule = findWorkflowStepByName(syncJob, 'Update submodule');
    const lockSync = findWorkflowStepByName(
      syncJob,
      'Sync ClassroomPath lockfile with OpenPath workspaces'
    );
    assert.equal(lockSync.if, updateSubmodule.if, 'lockfile sync must run whenever the bump does');
    assert.notEqual(
      lockSync['continue-on-error'],
      true,
      'an unsyncable lockfile must stop the handoff'
    );
    assert.ok(indexOf('Update submodule') < indexOf(String(lockSync.name)));
    for (const publisher of ['Commit and push direct sync', 'Open Pull Request']) {
      assert.ok(
        indexOf(String(lockSync.name)) < indexOf(publisher),
        `lockfile sync must run before ${publisher}`
      );
    }

    const lines = String(lockSync.run ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const lineIndex = (pattern: RegExp) => lines.findIndex((line) => pattern.test(line));
    const regenerate = lineIndex(/^npm install --package-lock-only --ignore-scripts\b/u);
    const install = lineIndex(/^npm ci --ignore-scripts\b/u);
    const stage = lineIndex(/^git add package-lock\.json$/u);
    assert.equal(lines[0], 'set -euo pipefail');
    assert.ok(regenerate > 0, 'the lockfile must be regenerated against the new workspaces');
    assert.ok(install > regenerate, 'npm ci must prove the regenerated lockfile installs');
    assert.ok(stage > install, 'only a lockfile that installs may be staged');
  });

  test('GitHub Actions workflows pin current action majors and shared setup actions', () => {
    const cases = [
      {
        relativePath: '.github/workflows/ci.yml',
        required: ['actions/checkout@v7', './.github/actions/setup-node'],
        forbidden: ['actions/checkout@v4', 'actions/setup-node@v4'],
      },
      {
        relativePath: '.github/workflows/sync-openpath.yml',
        required: [
          'actions/checkout@v7',
          './.github/actions/setup-node',
          'persist-credentials: false',
        ],
        forbidden: ['actions/checkout@v4', 'actions/setup-node@v4'],
      },
      {
        relativePath: '.github/actions/setup-node/action.yml',
        required: ['actions/setup-node@v6'],
        forbidden: ['actions/setup-node@v4'],
      },
      {
        relativePath: '.github/workflows/verify-trailers.yml',
        required: ['actions/checkout@v7'],
        forbidden: ['actions/checkout@v4'],
      },
      {
        relativePath: '.github/workflows/deploy.yml',
        required: ['docker/login-action@v4', './.github/actions/setup-node'],
        forbidden: ['docker/login-action@v3'],
      },
    ];

    for (const { relativePath, required, forbidden } of cases) {
      const content = readProjectText(relativePath);
      assertTextIncludesAll(content, required, `${relativePath} should include required versions`);
      assertTextExcludesAll(
        content,
        forbidden,
        `${relativePath} should exclude forbidden versions`
      );
    }
  });

  test('verify trailers workflow exempts dependency and release bots while enforcing human pushes', () => {
    const workflowText = readText('.github/workflows/verify-trailers.yml');
    const workflow = readWorkflow('.github/workflows/verify-trailers.yml');

    assert.ok(workflow.on?.pull_request, 'verify trailers must run on pull requests');
    assert.ok(workflow.on?.push, 'verify trailers must run on main pushes');

    for (const required of [
      'EVENT_NAME: ${{ github.event_name }}',
      'ACTOR: ${{ github.actor }}',
      'BEFORE_SHA: ${{ github.event.before }}',
      'AFTER_SHA: ${{ github.sha }}',
      'dependabot[bot]',
      'github-actions[bot]',
      'classroompath-openpath-sync',
      'is_exempt_actor',
      'is_exempt_commit_author',
      'no-commits',
      'bot-exempt',
      'human-required',
      'Verified-by: pre-commit',
      'Commit $c missing verification marker',
    ]) {
      assert.ok(workflowText.includes(required), `verify-trailers.yml should include ${required}`);
    }

    assert.ok(
      workflowText.includes('git rev-list --no-merges "$BEFORE_SHA..$AFTER_SHA"'),
      'verify-trailers.yml should validate push ranges on main'
    );
    assert.ok(
      workflowText.includes('git rev-list --no-merges "$base_ref"..HEAD'),
      'verify-trailers.yml should validate pull request ranges against the base branch'
    );
  });

  test('self-hosted Windows jobs restore runner DNS before checkout', () => {
    const coveredJobs: string[] = [];

    for (const relativePath of workflowPaths()) {
      const workflow = readWorkflow(relativePath);

      for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
        const runsOn = Array.isArray(job['runs-on']) ? job['runs-on'] : [job['runs-on']];
        const isSelfHostedWindowsJob = runsOn.includes('self-hosted') && runsOn.includes('Windows');

        if (!isSelfHostedWindowsJob) {
          continue;
        }

        const steps = job.steps ?? [];
        const checkoutStepIndex = steps.findIndex((step) =>
          String(step.uses ?? '').startsWith('actions/checkout@')
        );

        if (checkoutStepIndex < 0) {
          continue;
        }

        const preCheckoutDnsStepIndex = steps.findIndex(
          (step) => step.name === 'Restore Windows runner DNS before checkout'
        );
        const preCheckoutDnsStep =
          preCheckoutDnsStepIndex >= 0 ? steps[preCheckoutDnsStepIndex] : undefined;
        const location = `${relativePath} job ${jobName}`;

        assert.ok(
          preCheckoutDnsStepIndex >= 0 && preCheckoutDnsStepIndex < checkoutStepIndex,
          `${location} must restore DNS before actions/checkout because local actions are unavailable before checkout`
        );
        assert.equal(preCheckoutDnsStep?.shell, 'pwsh', `${location} must use PowerShell`);
        assert.match(
          String(preCheckoutDnsStep?.run ?? ''),
          /Set-DnsClientServerAddress/,
          `${location} must set explicit DNS servers`
        );
        assert.match(
          String(preCheckoutDnsStep?.run ?? ''),
          /Clear-DnsClientCache/,
          `${location} must clear the DNS cache`
        );
        assert.match(
          String(preCheckoutDnsStep?.run ?? ''),
          /Test-NetConnection github\.com -Port 443/,
          `${location} must prove GitHub connectivity before checkout`
        );
        const preCheckoutRun = String(preCheckoutDnsStep?.run ?? '');
        assert.ok(
          preCheckoutRun.indexOf('Test-NetConnection github.com -Port 443') <
            preCheckoutRun.indexOf('Set-DnsClientServerAddress'),
          `${location} must try the current resolver before forcing public DNS, because a leftover OpenPath firewall blocks public resolvers`
        );

        coveredJobs.push(location);
      }
    }

    assert.deepEqual(coveredJobs, [
      '.github/workflows/production-client-update-canary.yml job windows-client-self-update-canary',
      '.github/workflows/self-hosted-windows-runner-smoke.yml job smoke',
      '.github/workflows/windows-firefox-canary.yml job windows-firefox-canary',
      '.github/workflows/windows-production-bootstrap-canary.yml job windows-production-bootstrap-canary',
    ]);
  });

  test('self-hosted Linux runner smoke workflow is manual and pinned to the ClassroomPath runner', () => {
    const workflowText = readText('.github/workflows/self-hosted-linux-runner-smoke.yml');
    const workflow = readWorkflow('.github/workflows/self-hosted-linux-runner-smoke.yml');
    const smokeJob = workflow.jobs?.smoke;

    assert.ok(
      workflow.on?.workflow_dispatch,
      'self-hosted runner smoke must expose only manual dispatch'
    );
    assert.ok(
      !workflow.on?.push && !workflow.on?.workflow_run,
      'self-hosted runner smoke must not run on automatic repository events'
    );
    assert.deepEqual(smokeJob?.['runs-on'], [
      'self-hosted',
      'Linux',
      'X64',
      'proxmox',
      'classroompath',
    ]);
    assert.ok(
      workflowText.includes('vars.CLASSROOMPATH_LINUX_RUNNER_NAME') &&
        !/classroompath-linux-\d+/.test(workflowText),
      'self-hosted runner smoke should require the expected runner name from GitHub vars'
    );
    assert.ok(
      workflowText.includes('actions/checkout@v7') &&
        workflowText.includes('persist-credentials: false'),
      'self-hosted runner smoke should use checkout without persisted credentials'
    );
  });

  test('self-hosted Windows runner smoke workflow is manual and pinned to the ClassroomPath runner', () => {
    const workflowText = readText('.github/workflows/self-hosted-windows-runner-smoke.yml');
    const workflow = readWorkflow('.github/workflows/self-hosted-windows-runner-smoke.yml');
    const inspectJob = workflow.jobs?.['inspect-runner-registration'];
    const smokeJob = workflow.jobs?.smoke;

    assert.ok(
      workflow.on?.workflow_dispatch,
      'self-hosted Windows runner smoke must expose manual dispatch'
    );
    assert.equal(
      workflow.on?.schedule?.[0]?.cron,
      '*/30 * * * *',
      'self-hosted Windows runner smoke must run as a watchdog every 30 minutes'
    );
    assert.ok(
      !workflow.on?.push && !workflow.on?.workflow_run,
      'self-hosted Windows runner smoke must not run on push or deploy events'
    );
    assert.equal(inspectJob?.['runs-on'], 'ubuntu-latest');
    assert.ok(
      workflowText.includes('gh api repos/${{ github.repository }}/actions/runners') &&
        workflowText.includes('CLASSROOMPATH_WINDOWS_RUNNER_NAME') &&
        workflowText.includes('Resource not accessible by integration') &&
        workflowText.includes('runner_online=unknown') &&
        workflowText.includes('runner-health-unavailable'),
      'watchdog must inspect runner registration when permitted and degrade when GITHUB_TOKEN lacks runner-admin access'
    );
    assert.deepEqual(smokeJob?.needs, ['inspect-runner-registration']);
    assert.deepEqual(smokeJob?.['runs-on'], [
      'self-hosted',
      'Windows',
      'X64',
      'proxmox',
      'classroompath',
    ]);
    assert.ok(
      workflowText.includes('${{ vars.CLASSROOMPATH_WINDOWS_RUNNER_NAME }}') &&
        !/classroompath-windows-\d+/.test(workflowText),
      'self-hosted Windows runner smoke should require the expected runner name from GitHub vars'
    );
    assert.ok(
      !workflowText.includes('classroompath-windows-runner'),
      'self-hosted Windows runner smoke must not assert the old runner name'
    );
    assert.ok(
      workflowText.includes('actions/checkout@v7') &&
        workflowText.includes('persist-credentials: false'),
      'self-hosted Windows runner smoke should use checkout without persisted credentials'
    );
    const smokeSteps = smokeJob?.steps ?? [];
    const preCheckoutDnsStepIndex = smokeSteps.findIndex(
      (step) => step.name === 'Restore Windows runner DNS before checkout'
    );
    const checkoutStepIndex = smokeSteps.findIndex((step) => step.name === 'Checkout');
    const preCheckoutDnsStep =
      preCheckoutDnsStepIndex >= 0 ? smokeSteps[preCheckoutDnsStepIndex] : undefined;
    assert.ok(
      preCheckoutDnsStepIndex >= 0 &&
        checkoutStepIndex >= 0 &&
        preCheckoutDnsStepIndex < checkoutStepIndex,
      'self-hosted Windows runner smoke must restore DNS before checkout'
    );
    assert.equal(preCheckoutDnsStep?.shell, 'pwsh');
    assert.match(String(preCheckoutDnsStep?.run ?? ''), /Set-DnsClientServerAddress/);
    assert.match(String(preCheckoutDnsStep?.run ?? ''), /Clear-DnsClientCache/);
    assert.match(String(preCheckoutDnsStep?.run ?? ''), /Test-NetConnection github\.com -Port 443/);
    assert.ok(
      workflowText.includes('./.github/actions/restore-windows-runner-dns') &&
        workflowText.includes('Test-NetConnection github.com -Port 443'),
      'watchdog smoke must restore DNS and prove GitHub connectivity from the Windows runner'
    );
    assert.ok(
      workflowText.includes('git config --global --add safe.directory $workspace') &&
        workflowText.includes('git status --short'),
      'watchdog smoke must tolerate persistent runner workspace ownership drift'
    );
    assert.ok(
      workflowText.includes('runner-state.json') &&
        workflowText.includes('actions/upload-artifact@v7'),
      'watchdog smoke must write and upload runner state evidence'
    );
    assert.doesNotMatch(
      workflowText,
      /ajax|bootstrap|auto-allow/i,
      'runner smoke must stay health-only and not claim product functional evidence'
    );
  });

  test('OpenPath sync workflow automates checked handoff without depending on OpenPath callbacks', () => {
    const workflowText = readText('.github/workflows/sync-openpath.yml');
    const workflow = readWorkflow('.github/workflows/sync-openpath.yml');
    const syncJob = findWorkflowJob(workflow, 'sync');
    const resolveModeStep = findWorkflowStepByName(syncJob, 'Resolve sync mode');
    const verifyStep = findWorkflowStepByName(syncJob, 'Verify OpenPath upstream checks');
    const tokenStep = findWorkflowStepByName(syncJob, 'Create OpenPath dispatch token');
    const directPushStep = findWorkflowStepByName(syncJob, 'Commit and push direct sync');
    const pullRequestStep = findWorkflowStepByName(syncJob, 'Open Pull Request');
    const hygieneStep = findWorkflowStepByName(syncJob, 'Report stale scheduled workflow runs');
    const uploadHygieneEvidenceStep = findWorkflowStepByName(
      syncJob,
      'Upload CI workflow hygiene report'
    );

    assert.equal(workflow.on?.schedule?.[0]?.cron, '*/15 * * * *');
    assert.equal(workflow.permissions?.actions, 'read');
    assert.equal(tokenStep.uses, 'actions/create-github-app-token@v3');
    assert.equal(tokenStep.with?.['permission-actions'], 'write');
    assert.equal(tokenStep.with?.['permission-contents'], 'write');
    assert.equal(tokenStep.with?.owner, '${{ github.repository_owner }}');
    assert.equal(tokenStep.with?.repositories, 'openpath');
    // Minting the dispatch token must be non-fatal: when the GitHub App is not
    // installed on the openpath repo the call 404s, but a green SHA must still
    // sync via GITHUB_TOKEN-based check reading rather than failing the job.
    assert.equal(tokenStep['continue-on-error'], true);
    assert.equal(
      verifyStep.env?.OPENPATH_REQUIRED_CHECKS_DISPATCH_TOKEN,
      '${{ steps.openpath-dispatch-token.outputs.token }}'
    );
    // Auto-dispatch only when a token was actually minted; otherwise just wait
    // on the existing checks (no dependency on the OpenPath dispatch App).
    assert.equal(
      verifyStep.env?.OPENPATH_REQUIRED_CHECKS_AUTO_DISPATCH,
      "${{ steps.openpath-dispatch-token.outputs.token != '' }}"
    );
    assert.match(String(hygieneStep.run ?? ''), /ci-workflow-hygiene\.mjs report-stale-runs/);
    assert.equal(hygieneStep.env?.CI_WORKFLOW_HYGIENE_MODE, 'dry-run');
    assert.equal(hygieneStep.env?.CI_WORKFLOW_HYGIENE_STALE_AFTER, '90m');
    assert.equal(
      hygieneStep.env?.CI_WORKFLOW_HYGIENE_WORKFLOWS,
      'Production Client Update Canary,Sync OpenPath'
    );
    assert.equal(
      hygieneStep.env?.CI_WORKFLOW_HYGIENE_EVIDENCE_PATH,
      'ci-workflow-hygiene-report.json'
    );
    assert.doesNotMatch(String(hygieneStep.run ?? ''), /--cancel/);
    assert.equal(uploadHygieneEvidenceStep.uses, 'actions/upload-artifact@v7');
    assert.equal(uploadHygieneEvidenceStep.with?.name, 'ci-workflow-hygiene-report');
    assert.equal(uploadHygieneEvidenceStep.with?.path, 'ci-workflow-hygiene-report.json');
    assert.equal(uploadHygieneEvidenceStep.with?.['if-no-files-found'], 'error');
    assert.match(
      String(resolveModeStep.run ?? ''),
      /github\.event_name[\s\S]*mode="direct-main"/,
      'scheduled sync should default to direct-main mode'
    );
    assert.match(
      String(verifyStep.run ?? ''),
      /OPENPATH_REQUIRED_CHECKS_TIMEOUT_SECONDS=2400[\s\S]*node scripts\/openpath-required-checks\.mjs wait/,
      'sync must wait for the same upstream quality gate before updating the submodule'
    );
    assert.doesNotMatch(
      String(verifyStep.run ?? ''),
      /OPENPATH_PRERELEASE_RECOVERY_MODE=rerun-failed-once/,
      'scheduled sync should not rerun upstream prerelease jobs; RC owns that recovery path'
    );
    assert.match(
      String(directPushStep.if ?? ''),
      /steps\.mode\.outputs\.mode == 'direct-main'/,
      'direct handoff should be gated to direct-main mode'
    );
    assert.match(
      String(directPushStep.run ?? ''),
      /CLASSROOMPATH_SYNC_TOKEN[\s\S]*x-access-token:\$\{CLASSROOMPATH_SYNC_TOKEN\}[\s\S]*HEAD:main/,
      'direct handoff should push with a ClassroomPath-owned token so downstream CI runs'
    );
    assert.match(
      String(pullRequestStep.if ?? ''),
      /steps\.mode\.outputs\.mode == 'pull-request'/,
      'manual fallback should retain the pull request path'
    );
    assert.ok(
      !workflowText.includes('repository_dispatch') && !workflowText.includes('workflow_run'),
      'ClassroomPath sync should not require an OpenPath-side callback'
    );
  });

  test('CI workflow keeps structured change detection, regression routing, and verification reporting', () => {
    const workflow = readWorkflow('.github/workflows/ci.yml');
    const productJob = workflow.jobs?.['product-validation'];
    const opsJob = workflow.jobs?.['ops-regression'];
    const releaseAutomationJob = workflow.jobs?.['release-automation'];
    const detectJob = workflow.jobs?.['detect-relevant-changes'];
    const typecheckRatchetJob = workflow.jobs?.['typecheck-ratchet'];
    const opsSteps = opsJob?.steps ?? [];
    const releaseAutomationSteps = releaseAutomationJob?.steps ?? [];
    const typecheckRatchetSteps = typecheckRatchetJob?.steps ?? [];
    const detectStep = (detectJob?.steps ?? []).find((step) => step.id === 'filter');
    const regressionStep = opsSteps.find((step) => step.name === 'Run ops regression tests');
    const releaseRegressionStep = releaseAutomationSteps.find(
      (step) => step.name === 'Run release automation regression tests'
    );
    const typecheckRatchetStep = typecheckRatchetSteps.find(
      (step) => step.name === 'Run typecheck ratchet'
    );
    const summaryStep = opsSteps.find((step) => step.name === 'Summarize verification report');
    const uploadStep = opsSteps.find((step) => step.name === 'Upload verification report artifact');
    const packageJson = readPackageJson();
    const verifyFast = packageJson.scripts?.['verify:fast'] ?? '';
    const commitSmoke = packageJson.scripts?.['test:e2e:commit-smoke'] ?? '';
    const ciRegression = packageJson.scripts?.['test:ci-regression'] ?? '';
    const releaseAutomationRegression = packageJson.scripts?.['test:release-automation'] ?? '';
    const ciRegressionHelper = readText('scripts/run-ci-regression.mjs');
    const regressionPlan = readText('scripts/lib/regression-plan.mjs');
    const verificationCatalog = readText('scripts/lib/verification-catalog.mjs');
    const summaryScript = readText('scripts/print-verify-report-summary.mjs');
    const detectorScript = readText('scripts/detect-ci-relevant-changes.mjs');
    const reportContract = readText('scripts/lib/verification-report-contract.mjs');

    assert.ok(workflow.jobs?.['detect-relevant-changes']);
    assert.equal(workflow.jobs?.['ci-success']?.name, 'CI Success');
    assert.equal(productJob?.name, 'Product Validation');
    assert.equal(opsJob?.name, 'Ops Regression');
    assert.equal(releaseAutomationJob?.name, 'Release Automation Regression');
    assert.equal(
      workflow.jobs?.['detect-relevant-changes']?.outputs?.['domain_owners'],
      '${{ steps.filter.outputs.domain_owners }}'
    );
    assert.equal(
      workflow.jobs?.['detect-relevant-changes']?.outputs?.['reviewers'],
      '${{ steps.filter.outputs.reviewers }}'
    );
    assert.equal(
      workflow.jobs?.['detect-relevant-changes']?.outputs?.['product_validation'],
      '${{ steps.filter.outputs.product_validation }}'
    );
    assert.equal(
      workflow.jobs?.['detect-relevant-changes']?.outputs?.['ops_regression'],
      '${{ steps.filter.outputs.ops_regression }}'
    );
    assert.equal(
      workflow.jobs?.['detect-relevant-changes']?.outputs?.['release_automation'],
      '${{ steps.filter.outputs.release_automation }}'
    );
    assert.equal(
      workflow.jobs?.['detect-relevant-changes']?.outputs?.['windows_runner_diagnostic_required'],
      '${{ steps.filter.outputs.windows_runner_diagnostic_required }}'
    );
    assert.equal(
      workflow.jobs?.['detect-relevant-changes']?.outputs?.['windows_runner_diagnostic_suites'],
      '${{ steps.filter.outputs.windows_runner_diagnostic_suites }}'
    );
    const windowsDiagnosticSummaryStep = releaseAutomationSteps.find(
      (step) => step.name === 'Report required Windows runner diagnostic'
    );
    assert.equal(
      windowsDiagnosticSummaryStep?.if,
      "needs.detect-relevant-changes.outputs.windows_runner_diagnostic_required == 'true'"
    );
    assert.match(
      String(windowsDiagnosticSummaryStep?.run ?? ''),
      /npm run diagnostics:runner -- --suite \$\{suite\} --environment staging --check-runner-state --wait --download-artifacts/
    );
    assert.match(
      String(windowsDiagnosticSummaryStep?.run ?? ''),
      /not dispatched automatically from CI/
    );
    assert.ok(workflow.jobs?.['product-validation']);
    assert.ok(workflow.jobs?.['ops-regression']);
    assert.ok(workflow.jobs?.['release-automation']);
    assert.equal(typecheckRatchetJob?.name, 'Typecheck Ratchet');
    assert.equal(String(typecheckRatchetStep?.run ?? ''), 'npm run verify:scripts-types');
    assert.ok(workflow.jobs?.['ci-success']?.needs?.includes('typecheck-ratchet'));
    assert.equal(
      workflow.jobs?.['detect-relevant-changes']?.outputs?.['release_gates'],
      '${{ steps.filter.outputs.release_gates }}'
    );
    assert.equal(String(regressionStep?.run ?? '').includes('npm run test:ci-regression'), true);
    assert.equal(
      String(releaseRegressionStep?.run ?? '').includes('npm run test:release-automation'),
      true
    );
    assert.match(String(regressionStep?.run ?? ''), /VERIFY_REPORT_FILE=/);
    assert.ok(String(summaryStep?.run ?? '').includes('scripts/print-verify-report-summary.mjs'));
    assert.equal(uploadStep?.uses, 'actions/upload-artifact@v7');
    assert.equal(String(uploadStep?.with?.name ?? ''), 'classroompath-ops-regression-report');
    assert.ok(String(detectStep?.run ?? '').includes('scripts/detect-ci-relevant-changes.mjs'));
    assert.ok(
      !String(detectStep?.run ?? '').includes("grep -Eq '^(api/|react-spa/|docker/|scripts/")
    );
    assert.equal(verifyFast, 'VERIFY_MODE=fast bash scripts/verify-full.sh');
    assert.match(commitSmoke, /playwright test --grep @commit-smoke/);
    assert.doesNotMatch(commitSmoke, /test:e2e:full/);
    assert.match(
      ciRegression,
      /^node --input-type=module -e "import \{ runCiRegression \} from '\.\/scripts\/run-ci-regression\.mjs'; runCiRegression\(\);" && node --input-type=module -e "import \{ runWorkflowConfigRegression \} from '\.\/scripts\/run-ci-regression\.mjs'; runWorkflowConfigRegression\(\);"$/
    );
    assert.match(
      releaseAutomationRegression,
      /^node --input-type=module -e "import \{ runReleaseAutomationRegression \} from '\.\/scripts\/run-ci-regression\.mjs'; runReleaseAutomationRegression\(\);"$/
    );
    assert.match(summaryScript, /readAndFormatVerificationReportSummary/);
    assert.match(detectorScript, /summarizeVerificationDomains/);
    assert.match(
      reportContract,
      /VERIFICATION_REPORT_ARTIFACT_NAME = 'classroompath-ci-verification-report'/
    );
    assert.match(detectorScript, /reviewers: summary\.reviewers\.join\(','\)/);
    assert.match(detectorScript, /release_gates: summary\.releaseGates\.join\(','\)/);
    assert.match(regressionPlan, /verification-catalog\.mjs/);
    assert.match(ciRegressionHelper, /resolveRegressionPlan\('ci'\)/);
    assert.match(ciRegressionHelper, /resolveRegressionPlan\('workflow-config'\)/);
    assert.match(ciRegressionHelper, /resolveRegressionPlan\('release-automation'\)/);
    assert.match(
      ciRegressionHelper,
      /spawnSync\(process\.execPath, \['--import', 'tsx', '--test', testFile\]/
    );
    assert.match(ciRegressionHelper, /!key\.startsWith\('npm_'\)/);
    assert.match(verificationCatalog, /tests\/workflow-core\.test\.ts/);
    assert.match(verificationCatalog, /tests\/ci-cache-measurement\.test\.ts/);
    assert.match(verificationCatalog, /tests\/ci-routing-measurement\.test\.ts/);
    assert.match(verificationCatalog, /measure-release-candidate-timings/);
    assert.match(verificationCatalog, /release-candidate-components/);
    assert.match(verificationCatalog, /tests\/release-candidate-timings\.test\.ts/);
    assert.match(verificationCatalog, /tests\/release-candidate-components\.test\.ts/);
    assert.match(verificationCatalog, /tests\/workflow-deploy\.test\.ts/);
    assert.match(verificationCatalog, /tests\/workflow-production-client-canary\.test\.ts/);
    assert.match(verificationCatalog, /tests\/workflow-release-candidate\.test\.ts/);
  });

  test('CI change detector exposes independent validation scopes', async () => {
    const { detectCiRelevantChanges } = await import('../scripts/detect-ci-relevant-changes.mjs');
    const { resolveRegressionPlan } = await import('../scripts/lib/regression-plan.mjs');

    assert.deepEqual(detectCiRelevantChanges(['react-spa/src/ClassroomPathShell.tsx']), {
      ci_relevant: 'true',
      product_validation: 'true',
      ops_regression: 'false',
      release_automation: 'false',
      windows_runner_diagnostic_required: 'false',
      windows_runner_diagnostic_suites: '',
      domain_owners: 'application',
      release_gates: 'staging-release-gate',
      required_approvals: 'application',
      reviewers: 'application',
    });

    assert.equal(
      detectCiRelevantChanges(['scripts/deploy-production-remote.sh']).ops_regression,
      'true'
    );
    assert.equal(detectCiRelevantChanges(['.github/workflows/ci.yml']).release_automation, 'true');

    const windowsBootstrap = detectCiRelevantChanges([
      '.github/workflows/windows-production-bootstrap-canary.yml',
    ]);
    assert.equal(windowsBootstrap.windows_runner_diagnostic_required, 'true');
    assert.equal(windowsBootstrap.windows_runner_diagnostic_suites, 'windows-bootstrap-ajax');
    assert.equal(windowsBootstrap.release_automation, 'true');

    const bothWindowsCanaries = detectCiRelevantChanges([
      '.github/workflows/production-client-update-canary.yml',
      '.github/workflows/windows-production-bootstrap-canary.yml',
      '.github/actions/restore-windows-runner-dns/action.yml',
    ]);
    assert.equal(bothWindowsCanaries.windows_runner_diagnostic_required, 'true');
    assert.equal(
      bothWindowsCanaries.windows_runner_diagnostic_suites,
      'windows-bootstrap-ajax,production-client-update'
    );
    assert.equal(
      detectCiRelevantChanges(['.github/workflows/self-hosted-windows-runner-smoke.yml'])
        .windows_runner_diagnostic_suites,
      'runner-smoke'
    );

    const releaseAutomationPlan = resolveRegressionPlan('release-automation');
    for (const file of [
      'scripts/lib/github-actions-remote.sh',
      'scripts/lib/smoke-release-state-reader.sh',
      'tests/github-actions-remote.test.ts',
      'tests/smoke-release-state-workflow.test.ts',
    ]) {
      const routing = detectCiRelevantChanges([file]);
      assert.equal(routing.ci_relevant, 'true', file);
      assert.equal(routing.release_automation, 'true', file);
      assert.equal(
        releaseAutomationPlan.filter(
          (entry) =>
            entry === 'tests/github-actions-remote.test.ts' ||
            entry === 'tests/smoke-release-state-workflow.test.ts'
        ).length,
        2,
        `${file} should route to a plan that executes both suites once`
      );
    }

    const productMix = detectCiRelevantChanges([
      'scripts/lib/smoke-release-state-reader.sh',
      'react-spa/src/App.tsx',
    ]);
    assert.equal(productMix.release_automation, 'true');
    assert.equal(productMix.product_validation, 'true');

    const deployMix = detectCiRelevantChanges([
      'scripts/lib/github-actions-remote.sh',
      'scripts/deploy-production-remote.sh',
    ]);
    assert.equal(deployMix.release_automation, 'true');
    assert.equal(deployMix.ops_regression, 'true');
  });

  test('Product Validation runs React SPA and API unit tests against ephemeral PostgreSQL 16', () => {
    const workflow = readWorkflow('.github/workflows/ci.yml');
    const workflowText = readText('.github/workflows/ci.yml');
    const productJob = workflow.jobs?.['product-validation'];
    const productJobExtended = productJob as
      | (NonNullable<WorkflowDefinition['jobs']>[string] & {
          'timeout-minutes'?: number;
          services?: Record<
            string,
            {
              image?: string;
              env?: Record<string, string>;
              ports?: string[];
              options?: string;
              healthcheck?: Record<string, unknown>;
            }
          >;
        })
      | undefined;
    const steps = productJob?.steps ?? [];

    assert.equal(productJobExtended?.['timeout-minutes'], 20);
    assert.deepEqual(workflow.jobs?.['ci-success']?.needs, [
      'detect-relevant-changes',
      'product-validation',
      'ops-regression',
      'release-automation',
      'typecheck-ratchet',
    ]);

    const postgres = productJobExtended?.services?.postgres;
    assert.equal(postgres?.image, 'postgres:16');
    assert.equal(postgres?.env?.POSTGRES_USER, 'openpath');
    assert.equal(postgres?.env?.POSTGRES_PASSWORD, 'openpath_dev');
    assert.equal(postgres?.env?.POSTGRES_DB, 'openpath');
    assert.deepEqual(postgres?.ports, ['5435:5432']);
    assert.match(String(postgres?.options ?? ''), /pg_isready -U openpath -d openpath/);
    assert.match(String(postgres?.options ?? ''), /--health-interval 5s/);
    assert.match(String(postgres?.options ?? ''), /--health-retries 10/);

    const orderedStepNames = [
      'Build ClassroomPath',
      'Run React SPA unit tests',
      'Push test database schemas',
      'Run API tests',
    ];
    const stepIndexes = orderedStepNames.map((name) =>
      steps.findIndex((step) => step.name === name)
    );
    stepIndexes.forEach((index, position) => {
      assert.notEqual(index, -1, `missing Product Validation step ${orderedStepNames[position]}`);
    });
    assert.deepEqual(
      [...stepIndexes].sort((left, right) => left - right),
      stepIndexes,
      'Product Validation steps must run Build -> React SPA tests -> db:push -> API tests'
    );

    assert.ok(productJob, 'Product Validation job must exist');
    const spaTestStep = findWorkflowStepByName(productJob, 'Run React SPA unit tests');
    assert.equal(spaTestStep.run, 'npm run test --workspace=@classroompath/react-spa');

    const sharedEnv = {
      CI: 'true',
      NODE_ENV: 'test',
      DB_HOST: '127.0.0.1',
      DB_PORT: '5435',
      DB_NAME: 'openpath',
      DB_USER: 'openpath',
      DB_PASSWORD: 'openpath_dev',
      TEST_DB_PORT: '5435',
      DATABASE_URL: ['postgres://openpath', 'openpath_dev@127.0.0.1:5435/openpath'].join(':'),
    };
    const dbPushStep = findWorkflowStepByName(productJob, 'Push test database schemas');
    assert.equal(
      dbPushStep.run,
      'npm run db:push --workspace=@classroompath/api --workspace=@openpath/api'
    );
    assert.deepEqual(dbPushStep.env, sharedEnv);

    const apiTestStep = findWorkflowStepByName(productJob, 'Run API tests');
    assert.equal(apiTestStep.run, 'npm run test --workspace=@classroompath/api');
    assert.deepEqual(apiTestStep.env, { ...sharedEnv, JWT_SECRET: 'test-jwt-secret' });
    assert.equal(
      steps.some((step) => step.name === 'Run API integration tests'),
      false,
      'API integration tests stay outside Product Validation until they fit the time budget'
    );

    assert.doesNotMatch(workflowText, /actions\/cache/);
    assert.doesNotMatch(workflowText, /playwright-cache/i);
    assert.doesNotMatch(workflowText, /turbo-cache/i);
  });

  test('shared ClassroomPath workspace sources route to Product Validation', async () => {
    const { detectCiRelevantChanges } = await import('../scripts/detect-ci-relevant-changes.mjs');

    for (const file of [
      'contracts/src/index.ts',
      'presenters/src/index.ts',
      'trpc-contract/src/index.ts',
      'testkit/src/index.ts',
      'upstream/openpath',
    ]) {
      const routing = detectCiRelevantChanges([file]);
      assert.equal(routing.ci_relevant, 'true', file);
      assert.equal(routing.product_validation, 'true', file);
    }

    for (const file of ['docs/INDEX.md', '.github/workflows/ci.yml']) {
      const routing = detectCiRelevantChanges([file]);
      assert.equal(routing.product_validation, 'false', file);
    }
  });

  test('CI and security workflows keep shared dependency and cache policy', () => {
    const workflow = readWorkflow('.github/workflows/ci.yml');
    const buildJob = workflow.jobs?.['product-validation'];
    const steps = buildJob?.steps ?? [];
    const classroomPathInstall = steps.find(
      (step) => step.name === 'Install ClassroomPath dependencies'
    );
    const openPathInstall = steps.find(
      (step) => step.name === 'Install OpenPath submodule dependencies'
    );
    const setupNodeStep = steps.find((step) => step.name === 'Setup Node.js');
    const securityWorkflowDefinition = readWorkflow('.github/workflows/security.yml');
    const codeqlJob = findWorkflowJob(securityWorkflowDefinition, 'codeql');
    const codeqlInitStep = findWorkflowStepByName(codeqlJob, 'Initialize CodeQL');
    const codeqlAnalyzeStep = findWorkflowStepByName(codeqlJob, 'Perform CodeQL Analysis');
    const npmAuditJob = findWorkflowJob(securityWorkflowDefinition, 'npm-audit');
    const npmAuditStep = findWorkflowStepByName(npmAuditJob, 'Run npm audit');
    const secretScanJob = findWorkflowJob(securityWorkflowDefinition, 'secret-scan');
    const secretScanCheckoutStep = findWorkflowStepByName(secretScanJob, 'Checkout code');
    const gitleaksInstallStep = findWorkflowStepByName(secretScanJob, 'Install Gitleaks');
    const gitleaksStep = findWorkflowStepByName(secretScanJob, 'Run Gitleaks');
    const gitleaksSarifStep = findWorkflowStepByName(secretScanJob, 'Upload Gitleaks SARIF');
    const securityWorkflow = readText('.github/workflows/security.yml');
    const setupNodeAction = readText('.github/actions/setup-node/action.yml');

    assert.equal(codeqlInitStep?.uses, 'github/codeql-action/init@v4');
    assert.equal(codeqlInitStep?.with?.languages, 'javascript');
    assert.equal(codeqlInitStep?.with?.queries, 'security-extended,security-and-quality');
    assert.equal(codeqlAnalyzeStep?.uses, 'github/codeql-action/analyze@v4');
    assert.match(String(npmAuditStep?.run ?? ''), /npm audit --audit-level=high --json/);
    assert.match(String(npmAuditStep?.run ?? ''), /check-npm-audit-critical\.mjs/);
    assert.deepEqual(securityWorkflowDefinition.jobs?.['security-summary']?.needs, [
      'codeql',
      'trivy-config-scan',
      'npm-audit',
      'secret-scan',
    ]);
    assert.equal(classroomPathInstall?.run, 'npm ci');
    assert.equal(openPathInstall?.run, 'npm ci');
    assert.equal(openPathInstall?.['working-directory'], 'upstream/openpath');
    assert.equal(setupNodeStep?.uses, './.github/actions/setup-node');
    assert.match(
      String(setupNodeStep?.with?.['cache-dependency-path'] ?? ''),
      /package-lock\.json[\s\S]*upstream\/openpath\/package-lock\.json/
    );
    assert.ok(securityWorkflow.includes('aquasecurity/trivy-action@v0.35.0'));
    assert.ok(!securityWorkflow.includes('aquasecurity/trivy-action@master'));
    assert.ok(securityWorkflow.includes('./.github/actions/setup-node'));
    assert.ok(securityWorkflow.includes('github/codeql-action/upload-sarif@v4'));
    assert.ok(securityWorkflow.includes('github/codeql-action/init@v4'));
    assert.ok(securityWorkflow.includes('github/codeql-action/analyze@v4'));
    assert.ok(!securityWorkflow.includes('github/codeql-action/upload-sarif@v3'));
    assert.equal(secretScanCheckoutStep?.with?.['fetch-depth'], 0);
    assert.match(String(gitleaksInstallStep?.run ?? ''), /version="8\.30\.1"/);
    assert.match(String(gitleaksInstallStep?.run ?? ''), /gitleaks_\$\{version\}_checksums\.txt/);
    assert.match(String(gitleaksInstallStep?.run ?? ''), /sha256sum -c/);
    assert.equal(
      (gitleaksStep as { env?: Record<string, unknown> })?.env?.GITHUB_BEFORE_SHA,
      '${{ github.event.before }}'
    );
    assert.match(String(gitleaksStep?.run ?? ''), /\/tmp\/gitleaks detect/);
    assert.equal(gitleaksSarifStep?.uses, 'github/codeql-action/upload-sarif@v4');
    assert.equal(gitleaksSarifStep?.with?.sarif_file, 'results.sarif');
    assert.doesNotMatch(securityWorkflow, /gitleaks\/gitleaks-action/);
    assert.doesNotMatch(securityWorkflow, /gacts\/gitleaks/);
    assert.doesNotMatch(securityWorkflow, /FORCE_JAVASCRIPT_ACTIONS_TO_NODE24/);
    assert.ok(setupNodeAction.includes("cache: 'npm'") || setupNodeAction.includes('cache: npm'));
    assert.match(
      setupNodeAction,
      /package-manager-cache:\s*\$\{\{\s*inputs\.enable-cache == 'true'\s*\}\}/u
    );
    assert.equal(
      (setupNodeAction.match(/package-manager-cache:/gu) ?? []).length,
      2,
      'both setup-node@v6 branches must explicitly disable implicit package-manager caching when enable-cache is false'
    );
  });

  test('ClassroomPath npm install jobs use the shared cache-enabled setup-node action', () => {
    for (const workflowPath of [
      '.github/workflows/ci.yml',
      '.github/workflows/firefox-release-assets.yml',
      '.github/workflows/release-candidate-images.yml',
      '.github/workflows/security.yml',
    ]) {
      assertNpmCiJobsUseSharedNodeSetup(workflowPath);
    }
  });

  test('staging cleanup workflow runs recurring non-disruptive disk maintenance', () => {
    const cleanupWorkflowPath = '.github/workflows/cleanup-staging.yml';
    const cleanupWorkflow = readWorkflow(cleanupWorkflowPath);
    const cleanupWorkflowText = readText(cleanupWorkflowPath);
    const cleanupJob = findWorkflowJob(cleanupWorkflow, 'cleanup-staging');
    const steps = cleanupJob.steps ?? [];
    const checkoutStep = steps.find((step) => step.uses === 'actions/checkout@v7');
    const cleanupStep = findWorkflowStepByName(cleanupJob, 'Check and clean staging disk via SSH');
    const cleanupScript = String(cleanupStep.run ?? cleanupStep.with?.script ?? '');

    assert.ok(cleanupWorkflowText.includes('schedule:'));
    assert.ok(cleanupWorkflowText.includes('cron:'));
    assert.ok(checkoutStep, 'cleanup workflow should check out scripts before resolving SSH host');
    assert.ok(cleanupScript.includes('docker system prune -af'));
    assert.ok(cleanupScript.includes('docker builder prune -af'));
    assert.ok(cleanupScript.includes('ConnectTimeout='));
    assert.ok(cleanupScript.includes('ssh_reachable='));
    assert.ok(cleanupScript.includes('failure_boundary='));
    assert.ok(cleanupScript.includes('staging-ssh-unreachable'));
    assert.ok(cleanupScript.includes('disk-critical'));
    assert.ok(cleanupScript.includes('GITHUB_STEP_SUMMARY'));
    assert.match(cleanupScript, /\| sshReachable \|/);
    assert.match(cleanupScript, /\| diskBefore \|/);
    assert.match(cleanupScript, /\| diskAfter \|/);
    assert.match(cleanupScript, /\| cleanupRan \|/);
    assert.match(cleanupScript, /\| failureBoundary \|/);
    assert.match(
      cleanupScript,
      /if \[ "\$ssh_reachable" = "true" \]; then[\s\S]*docker system prune -af/,
      'Docker cleanup must only run after SSH reachability is established'
    );
    assert.ok(cleanupScript.includes('::warning::'));
    assert.ok(cleanupScript.includes('::error::'));
    assert.ok(cleanupScript.includes('exit 1'));
    assert.doesNotMatch(cleanupScript, /docker stop\b/);
    assert.doesNotMatch(cleanupScript, /docker rm -f\b/);
    assert.doesNotMatch(cleanupScript, /docker compose down\b/);
    assert.doesNotMatch(cleanupScript, /--volumes\b/);
  });

  test('nightly staging candidate keeps failed deploys blocking and actionable', () => {
    const workflowPath = '.github/workflows/nightly-staging-candidate.yml';
    const workflow = readWorkflow(workflowPath);
    const workflowText = readText(workflowPath);
    const classificationLib = readText('scripts/lib/nightly-failure-classification.mjs');
    const deployJob = findWorkflowJob(workflow, 'deploy-current-main-to-staging');
    const deployStep = findWorkflowStepByName(deployJob, 'Deploy staging');
    const deployScript = String(deployStep.run ?? '');
    const classifyStep = findWorkflowStepByName(
      deployJob,
      'Classify and report nightly deploy failure'
    );
    const classifyScript = String(classifyStep?.run ?? '');

    assert.equal(workflow.permissions?.issues, 'write');
    assert.equal(workflow.permissions?.actions, 'write');
    assert.match(String(deployStep.env?.GH_TOKEN ?? ''), /secrets\.GITHUB_TOKEN/);
    assert.match(deployScript, /npm run deploy:staging:assume-yes/);
    assert.match(deployScript, /exit "\$status"/);
    assert.equal(classifyStep?.if, 'failure()');
    assert.match(classifyScript, /scripts\/classify-nightly-run\.mjs deploy-failure/);
    assert.match(classifyScript, /nightly-failure-classification\.json/);
    assert.match(classifyScript, /GITHUB_STEP_SUMMARY/);
    assert.match(classifyScript, /gh issue list/);
    assert.match(classifyScript, /gh issue create/);
    assert.match(classifyScript, /gh issue comment/);
    assert.match(classifyScript, /--output-json/);
    assert.match(classificationLib, /Release promotion state \| blocked/);
    assert.match(classificationLib, /operational blocker/);
    assert.match(classificationLib, /Failed step \| \$\{classification\.failedStep\}/);
    assert.equal(
      deployJob?.outputs?.failure_origin,
      '${{ steps.classify-failure.outputs.failure_origin }}'
    );
    assert.equal(
      deployJob?.outputs?.failure_class,
      '${{ steps.classify-failure.outputs.failure_class }}'
    );
    assert.equal(deployJob?.outputs?.retryable, '${{ steps.classify-failure.outputs.retryable }}');
    const uploadStep = findWorkflowStepByName(deployJob, 'Upload nightly failure classification');
    assert.equal(uploadStep?.if, 'failure()');
    assert.equal(uploadStep?.uses, 'actions/upload-artifact@v7');
    assert.equal(uploadStep?.with?.name, 'nightly-failure-classification');
    assert.equal(uploadStep?.with?.['retention-days'], 7);
    assert.equal(uploadStep?.with?.['if-no-files-found'], 'warn');
    assert.ok(
      workflowText.includes('Workflow run') && workflowText.includes('${GITHUB_RUN_ID}'),
      'failed nightly staging deploys should point operators at the actionable run evidence'
    );
  });

  test('nightly promotion readiness treats blocked as green and gate errors as red', () => {
    const workflowPath = '.github/workflows/nightly-staging-candidate.yml';
    const workflow = readWorkflow(workflowPath);
    const workflowText = readText(workflowPath);
    const readinessJob = findWorkflowJob(workflow, 'verify-production-promotion-readiness');
    const readinessStep = findWorkflowStepByName(
      readinessJob,
      'Verify production promotion readiness'
    );
    const readinessScript = String(readinessStep.run ?? '');

    // promotion_ready is exposed as a job output for future consumers.
    assert.ok(
      workflowText.includes(
        'promotion_ready: ${{ steps.promotion-ready.outputs.promotion_ready }}'
      ),
      'readiness job must expose promotion_ready as a job output'
    );
    assert.match(readinessScript, /echo "promotion_ready=\$promotion_ready" >> "\$GITHUB_OUTPUT"/);

    // Three-way contract from scripts/verify-production-promotion-ready.sh.
    assert.match(readinessScript, /preflight_state="success"/);
    assert.match(readinessScript, /elif \[ "\$status" -eq 10 \]; then/);
    assert.match(readinessScript, /preflight_state="blocked"/);
    assert.match(readinessScript, /preflight_state="error \(exit \$status\)"/);
    assert.match(readinessScript, /expected steady state/);

    // Blocked exits 0 (green run) BEFORE any auto-issue logic; genuine errors stay red.
    const blockedExit = readinessScript.indexOf('exit 0');
    const issueLogic = readinessScript.indexOf('gh issue');
    assert.ok(blockedExit !== -1, 'blocked branch must exit 0 so steady-state runs stay green');
    assert.ok(issueLogic !== -1, 'genuine gate errors must file an auto-issue');
    assert.ok(blockedExit < issueLogic, 'blocked must exit 0 before the auto-issue logic runs');
    assert.match(readinessScript, /Nightly promotion-readiness gate failed/);
    assert.match(readinessScript, /gh issue list/);
    assert.match(readinessScript, /gh issue comment/);
    assert.match(readinessScript, /gh issue create/);
    assert.match(readinessScript, /"\$\{\{ inputs\.nightly \}\}" = "true"/);
    assert.ok(
      readinessScript.trimEnd().endsWith('exit "$status"'),
      'genuine gate errors must propagate their exit code and fail the run'
    );
  });

  test('nightly watchdog runs on GitHub hosted runners with read-only actions access', () => {
    const workflowPath = '.github/workflows/nightly-watchdog.yml';
    const workflowText = readText(workflowPath);
    const workflow = readWorkflow(workflowPath);
    const jobs = Object.entries(workflow.jobs ?? {});

    assert.equal(jobs.length, 1, 'nightly watchdog must define exactly one job');
    const [, job] = jobs[0];
    assert.ok(job, 'nightly watchdog job must be defined');
    assert.equal(job['runs-on'], 'ubuntu-latest');
    assert.doesNotMatch(workflowText, /self-hosted/u);

    assert.deepEqual(
      (workflow.on?.schedule ?? []).map((entry) => entry.cron),
      ['30 6 * * *', '30 9 * * *', '30 12 * * *'],
      'nightly watchdog must carry the three UTC schedule slots'
    );
    assert.equal(workflow.on?.workflow_dispatch?.inputs?.force_alert?.type, 'boolean');
    assert.deepEqual(workflow.permissions, { actions: 'read' });

    assert.match(workflowText, /secrets\.TELEGRAM_BOT_TOKEN/u);
    assert.match(workflowText, /secrets\.TELEGRAM_CHAT_ID/u);
    assert.match(workflowText, /scripts\/nightly-watchdog\.mjs/u);
  });

  test('Windows canary workflows keep live staging and production bootstrap coverage', () => {
    const windowsFirefoxWorkflowText = readText('.github/workflows/windows-firefox-canary.yml');
    const windowsFirefoxWorkflow = readWorkflow('.github/workflows/windows-firefox-canary.yml');
    const windowsFirefoxJob = windowsFirefoxWorkflow.jobs?.['windows-firefox-canary'];
    const windowsFirefoxSteps = Array.isArray(windowsFirefoxJob?.steps)
      ? windowsFirefoxJob.steps
      : [];

    assert.ok(windowsFirefoxJob);
    assert.deepEqual(windowsFirefoxJob?.['runs-on'], [
      'self-hosted',
      'Windows',
      'X64',
      'proxmox',
      'classroompath',
    ]);
    assert.ok(windowsFirefoxWorkflowText.includes('workflow_call'));
    assert.ok(windowsFirefoxWorkflowText.includes('staging-verification.env'));
    assert.ok(windowsFirefoxWorkflowText.includes('RUNNER_ENVIRONMENT_CONTEXT'));
    assert.ok(
      windowsFirefoxWorkflowText.includes(
        'STAGING_DEPLOY_LAN_HOST: ${{ secrets.STAGING_DEPLOY_LAN_HOST }}'
      )
    );
    assert.ok(
      windowsFirefoxWorkflowText.includes(
        'target_host="${STAGING_DEPLOY_LAN_HOST:-$STAGING_DEPLOY_HOST}"'
      )
    );
    assert.ok(
      windowsFirefoxWorkflowText.includes(
        'target_port="${STAGING_DEPLOY_LAN_PORT:-${STAGING_DEPLOY_PORT:-22}}"'
      )
    );
    assert.ok(
      windowsFirefoxSteps.some(
        (step) => typeof step === 'object' && step !== null && step.uses === 'actions/checkout@v7'
      )
    );
    assert.ok(windowsFirefoxWorkflowText.includes('policies.json'));
    assert.ok(
      windowsFirefoxWorkflowText.includes('firefox.exe') ||
        windowsFirefoxWorkflowText.includes('Mozilla Firefox')
    );
    assert.ok(windowsFirefoxWorkflowText.includes('openpath-firefox-extension.xpi'));
    assert.ok(
      windowsFirefoxWorkflowText.includes('deploy-targets.mjs get staging canaryPublicUrl') &&
        windowsFirefoxWorkflowText.includes('/api/extensions/firefox/openpath.xpi')
    );
    assert.ok(!windowsFirefoxWorkflowText.includes('file:///'));
    assert.ok(windowsFirefoxWorkflowText.includes('extensions.json'));
    assert.ok(
      windowsFirefoxWorkflowText.includes('Firefox runtime registration was not observed'),
      'Windows Firefox canary should report missing headless runtime registration as diagnostic evidence'
    );
    assert.ok(
      !windowsFirefoxWorkflowText.includes(
        'Firefox canary neither registered the extension in the profile nor emitted an enterprise policies log'
      ),
      'Windows Firefox canary should not fail only because headless Firefox skipped runtime registration'
    );

    const productionBootstrapWorkflowPath =
      '.github/workflows/windows-production-bootstrap-canary.yml';
    const productionBootstrapWorkflowText = readText(productionBootstrapWorkflowPath);
    const productionBootstrapWorkflow = readWorkflow(productionBootstrapWorkflowPath);
    const deployWorkflowText = readText('.github/workflows/deploy.yml');
    const productionBootstrapJob =
      productionBootstrapWorkflow.jobs?.['windows-production-bootstrap-canary'];
    const productionBootstrapSteps = Array.isArray(productionBootstrapJob?.steps)
      ? productionBootstrapJob.steps
      : [];
    const bootstrapCanaryScriptText = readText(
      'scripts/create-production-windows-bootstrap-canary.mjs'
    );
    const stagingInstallerScriptPath = 'scripts/generate-staging-windows-installer.mjs';
    const stagingInstallerScriptText = readText(stagingInstallerScriptPath);

    assert.ok(
      existsSync(resolve(projectRoot, 'scripts/create-production-windows-bootstrap-canary.mjs'))
    );
    assert.ok(existsSync(resolve(projectRoot, stagingInstallerScriptPath)));
    assert.ok(productionBootstrapWorkflow.on?.workflow_dispatch);
    assert.ok(productionBootstrapJob);
    assert.deepEqual(productionBootstrapJob?.['runs-on'], [
      'self-hosted',
      'Windows',
      'X64',
      'proxmox',
      'classroompath',
    ]);
    assert.ok(
      productionBootstrapWorkflowText.includes(
        'STAGING_DEPLOY_LAN_HOST: ${{ secrets.STAGING_DEPLOY_LAN_HOST }}'
      )
    );
    assert.ok(
      productionBootstrapWorkflowText.includes(
        'target_host="${STAGING_DEPLOY_LAN_HOST:-$STAGING_DEPLOY_HOST}"'
      )
    );
    assert.ok(
      productionBootstrapWorkflowText.includes(
        'target_port="${STAGING_DEPLOY_LAN_PORT:-${STAGING_DEPLOY_PORT:-22}}"'
      )
    );
    assert.ok(
      productionBootstrapSteps.some(
        (step) =>
          typeof step === 'object' && step !== null && step.uses === './.github/actions/setup-node'
      )
    );
    const setupNodeStep = productionBootstrapSteps.find(
      (step) => typeof step === 'object' && step !== null && step.name === 'Setup Node.js'
    );
    assert.equal(String(setupNodeStep?.with?.['enable-cache'] ?? ''), 'false');
    assert.ok(
      productionBootstrapWorkflowText.includes('create-production-windows-bootstrap-canary.mjs')
    );
    assert.ok(
      productionBootstrapWorkflowText.includes('Generate personalized staging Windows installer') &&
        productionBootstrapWorkflowText.includes(
          'node scripts/generate-staging-windows-installer.mjs'
        ) &&
        productionBootstrapWorkflowText.includes('STAGING_WINDOWS_CANARY_EMAIL') &&
        productionBootstrapWorkflowText.includes('STAGING_WINDOWS_CANARY_PASSWORD') &&
        productionBootstrapWorkflowText.includes('STAGING_WINDOWS_CANARY_CLASSROOM_ID') &&
        productionBootstrapWorkflowText.includes('Upload personalized staging Windows installer'),
      'staging Windows canary must generate and archive a real enrollment-bearing installer'
    );
    assert.ok(
      stagingInstallerScriptText.includes('windowsOfflineInstaller.generate') &&
        stagingInstallerScriptText.includes('sha256 mismatch') &&
        stagingInstallerScriptText.includes('writeFileSync'),
      'staging installer helper must generate, hash-verify, and write the executable'
    );
    assert.ok(
      productionBootstrapWorkflowText.includes('id: blocked-page-domain') &&
        productionBootstrapWorkflowText.includes(
          'buildWindowsBlockedPageUnblockRequestDomain({ classroomId: process.env.CLASSROOM_ID })'
        ) &&
        productionBootstrapWorkflowText.includes(
          'WINDOWS_BLOCKED_PAGE_UNBLOCK_REQUEST_DOMAIN: ${{ steps.blocked-page-domain.outputs.domain }}'
        ),
      'Windows bootstrap canary must derive an isolated blocked-page request domain from its provisioned classroom'
    );
    assert.ok(
      bootstrapCanaryScriptText.includes("'billing.createCheckout'") &&
        bootstrapCanaryScriptText.includes('/cp/stripe/webhook')
    );
    assert.ok(!bootstrapCanaryScriptText.includes("'onboarding.createOrganization'"));
    assert.ok(
      productionBootstrapWorkflowText.includes('github_actions_remote_read_env_key') &&
        productionBootstrapWorkflowText.includes('CP_CLIENT_CANARY_ADMIN_TOKEN') &&
        productionBootstrapWorkflowText.includes(
          'PRODUCTION_WINDOWS_BOOTSTRAP_CANARY_ADMIN_TOKEN'
        ) &&
        productionBootstrapWorkflowText.includes(
          'PRODUCTION_WINDOWS_BOOTSTRAP_CANARY_STRIPE_WEBHOOK_SECRET'
        ) &&
        productionBootstrapWorkflowText.includes('TARGET_SSH_KEY_PATH')
    );
    assert.ok(
      !productionBootstrapWorkflowText.includes(
        'Skip bootstrap canary when production is manual-only'
      )
    );
    assert.ok(
      productionBootstrapWorkflowText.includes('/api/enroll/') &&
        productionBootstrapWorkflowText.includes('windows.ps1')
    );
    assert.ok(
      productionBootstrapWorkflowText.includes('firefox_install_base_url="$base_url"') &&
        !productionBootstrapWorkflowText.includes(
          'firefox_install_base_url="$(node scripts/deploy-targets.mjs get staging canaryPublicUrl)"'
        ),
      'Windows bootstrap canary must install Firefox from the same runner-reachable base URL used for windows.ps1'
    );
    assert.ok(
      deployWorkflowText.includes(
        'base_url: ${{ vars.CLASSROOMPATH_STAGING_CANARY_PUBLIC_URL || vars.STAGING_CANARY_PUBLIC_URL || vars.CLASSROOMPATH_STAGING_PUBLIC_URL || vars.STAGING_PUBLIC_URL }}'
      ) && !deployWorkflowText.includes('base_url: ${{ env.'),
      'Deploy reusable workflow inputs must resolve the staging public canary URL from repo vars, not env context'
    );
    assert.ok(
      productionBootstrapWorkflowText.includes(
        'CLASSROOMPATH_STAGING_PUBLIC_URL: ${{ vars.STAGING_PUBLIC_URL || secrets.STAGING_PUBLIC_URL }}'
      ) && !/classroompath-staging\.duckdns\.org/.test(productionBootstrapWorkflowText)
    );
    assert.ok(
      !productionBootstrapWorkflowText.includes(
        "format('https://{0}', secrets.STAGING_DEPLOY_HOST)"
      )
    );
    assert.ok(productionBootstrapWorkflowText.includes('Reset persistent Windows canary state'));
    assert.ok(productionBootstrapWorkflowText.includes('Acquire shared Windows runner lock'));
    assert.ok(productionBootstrapWorkflowText.includes('Release shared Windows runner lock'));
    {
      const bootstrapSteps =
        readWorkflow('.github/workflows/windows-production-bootstrap-canary.yml').jobs?.[
          'windows-production-bootstrap-canary'
        ]?.steps ?? [];
      const indexOf = (name: string) => bootstrapSteps.findIndex((step) => step.name === name);
      const postReset = bootstrapSteps[indexOf('Remove OpenPath client after canary')] as
        | Record<string, unknown>
        | undefined;
      assert.ok(
        postReset,
        'the canary must uninstall OpenPath from the shared runner after it runs'
      );
      assert.equal(postReset?.if, "always() && steps.preflight-reset-runner.outcome != 'skipped'");
      assert.equal(postReset?.['continue-on-error'], true);
      assert.match(String(postReset?.run), /\.\/scripts\/windows-runner-reset\.ps1/u);
      assert.ok(
        indexOf('Verify Windows AJAX auto-allow canary') <
          indexOf('Remove OpenPath client after canary')
      );
      assert.ok(
        indexOf('Remove OpenPath client after canary') <
          indexOf('Restore Windows runner DNS before artifact upload')
      );
      assert.ok(
        indexOf('Remove OpenPath client after canary') <
          indexOf('Release shared Windows runner lock'),
        'cleanup must run while the job still holds the shared runner lock'
      );
    }
    assert.ok(
      productionBootstrapWorkflowText.includes(
        'upstream/openpath/tests/e2e/ci/acquire-shared-windows-runner-lock.ps1'
      )
    );
    assert.ok(
      productionBootstrapWorkflowText.includes(
        'upstream/openpath/tests/e2e/ci/release-shared-windows-runner-lock.ps1'
      )
    );
    assert.ok(
      readText('upstream/openpath/tests/e2e/ci/acquire-shared-windows-runner-lock.ps1').includes(
        'C:\\ProgramData\\OpenPathRunnerLocks\\destructive-openpath-windows'
      )
    );
    assert.ok(
      !existsSync(resolve(projectRoot, 'scripts/acquire-shared-windows-runner-lock.ps1')),
      'local acquire lock script must be removed in favor of the OpenPath submodule copy'
    );
    assert.ok(
      !existsSync(resolve(projectRoot, 'scripts/release-shared-windows-runner-lock.ps1')),
      'local release lock script must be removed in favor of the OpenPath submodule copy'
    );
    assert.ok(productionBootstrapWorkflowText.includes("Get-ScheduledTask -TaskName 'OpenPath-*'"));
    assert.ok(productionBootstrapWorkflowText.includes('scripts/windows-runner-reset.ps1'));
    const runnerResetScriptText = readText('scripts/windows-runner-reset.ps1');
    assert.ok(runnerResetScriptText.includes("'C:\\OpenPath'"));
    assert.ok(runnerResetScriptText.includes('Remove-Item -LiteralPath $OpenPathRoot'));
    assert.ok(runnerResetScriptText.includes('Acrylic DNS Proxy'));
    assert.ok(productionBootstrapWorkflowText.includes('browser-policy-spec.json'));
    assert.ok(productionBootstrapWorkflowText.includes('Update-OpenPath.ps1'));
    assert.ok(productionBootstrapWorkflowText.includes('Browser policy spec not found'));
    assert.ok(
      productionBootstrapWorkflowText.includes('disabled=True') &&
        productionBootstrapWorkflowText.includes('DEACTIVATION FLAG detected')
    );
    assert.ok(
      productionBootstrapWorkflowText.includes('policies.json') &&
        productionBootstrapWorkflowText.includes('force_installed')
    );
    assert.ok(
      productionBootstrapWorkflowText.includes('Verify Windows AJAX auto-allow canary') &&
        productionBootstrapWorkflowText.includes('WINDOWS_AJAX_AUTO_ALLOW_FIREFOX_MODE')
    );
    assert.ok(
      !productionBootstrapWorkflowText.includes(
        'Firefox neither registered the force-installed extension nor emitted enterprise policy logs'
      )
    );
    assert.ok(
      productionBootstrapWorkflowText.includes(
        'node scripts/deploy-targets.mjs get "$TARGET_ENVIRONMENT" publicUrl'
      )
    );
  });

  test('every deploy-targets.mjs consumer workflow carries the CLASSROOMPATH_<env>_* override block', () => {
    // 2026-05-18 "sanitize public surface" regression: deploy.yml gained the
    // CLASSROOMPATH_<env>_* env-override block (real vars.* values), but the
    // scheduled smoke workflows only ever unconditionally resolve deploy
    // targets (dumping the whole config via `outputs <env>`, or reading the
    // base `publicUrl` field for a hardcoded `staging` argument) — so they
    // fell back to the committed `.invalid` placeholders for ~170 runs
    // unnoticed. Any workflow matching that same unconditional-resolution
    // shape must also carry the override wiring. Reusable canary workflows
    // that resolve a distinct, already-wired field (e.g. `canaryPublicUrl`)
    // via a workflow_call input, or that only fall back to
    // deploy-targets.mjs when a caller-supplied value is absent, are a
    // different, already-covered pattern and are intentionally not matched
    // here.
    const deployTargetsConsumerMarkers = [
      'deploy-targets.mjs outputs',
      'deploy-targets.mjs get staging publicUrl',
    ];
    const canonicalOverrideKey = 'CLASSROOMPATH_STAGING_PUBLIC_URL';
    const consumers: string[] = [];
    const missingOverride: string[] = [];

    for (const relativePath of workflowPaths()) {
      const workflowText = readText(relativePath);
      const isDeployTargetsConsumer = deployTargetsConsumerMarkers.some((marker) =>
        workflowText.includes(marker)
      );

      if (!isDeployTargetsConsumer) {
        continue;
      }

      consumers.push(relativePath);

      if (!workflowText.includes(canonicalOverrideKey)) {
        missingOverride.push(relativePath);
      }
    }

    assert.ok(
      consumers.length > 0,
      'expected at least one workflow to resolve deploy targets via deploy-targets.mjs'
    );
    assert.deepEqual(
      missingOverride,
      [],
      `workflows resolving deploy targets must also carry the ${canonicalOverrideKey} operator override, missing in: ${missingOverride.join(', ')}`
    );
  });
});
