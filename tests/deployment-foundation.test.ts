import { describe, test } from 'node:test';
import assert from 'node:assert';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { assertTextSequence, readProjectText } from './helpers/ops-contracts.ts';

const currentFilePath = fileURLToPath(import.meta.url);
const testDir = dirname(currentFilePath);
const projectRoot = resolve(testDir, '..');
const verifyFullOrchestratorPath = resolve(projectRoot, 'scripts/verify-full.ts');
const verifyPlanPath = resolve(projectRoot, 'scripts/lib/verify-plan.ts');
const verifyReportPath = resolve(projectRoot, 'scripts/lib/verify-report.ts');
const verifyReportConsumerPath = resolve(projectRoot, 'scripts/lib/verify-report-consumer.mjs');
const verifyReportContractPath = resolve(
  projectRoot,
  'scripts/lib/verification-report-contract.mjs'
);
const verificationCatalogPath = resolve(projectRoot, 'scripts/lib/verification-catalog.mjs');
const verifyCachePath = resolve(projectRoot, 'scripts/lib/verify-cache.ts');
const verifyDomainPolicyPath = resolve(projectRoot, 'scripts/lib/verify-domain-policy.ts');
const verifyDockerPath = resolve(projectRoot, 'scripts/lib/verify-docker.ts');
const verifyPlaywrightPath = resolve(projectRoot, 'scripts/lib/verify-playwright.ts');
const verificationStageRunnersPath = resolve(
  projectRoot,
  'scripts/lib/verification-stage-runners.ts'
);
const verifyTestRunnersPath = resolve(projectRoot, 'scripts/lib/verify-test-runners.ts');
const verifyStagesPath = resolve(projectRoot, 'scripts/lib/verify-stages.ts');
const verifySummaryCliPath = resolve(projectRoot, 'scripts/print-verify-report-summary.mjs');
const detectCiRelevantChangesPath = resolve(projectRoot, 'scripts/detect-ci-relevant-changes.mjs');
const releaseCliPath = resolve(projectRoot, 'scripts/lib/release-cli.mjs');
const deployProductionContextHelperPath = resolve(
  projectRoot,
  'scripts/lib/deploy-production-context.sh'
);
const deployProductionRuntimeHelperPath = resolve(
  projectRoot,
  'scripts/lib/deploy-production-runtime.sh'
);
const dockerComposePath = resolve(projectRoot, 'docker/docker-compose.yml');
const deployProductionRunbookPath = resolve(projectRoot, 'docs/runbooks/deploy-production.md');
const productionTagScriptPath = resolve(projectRoot, 'scripts/tag-production-release.sh');
const syncBillingEnvScriptPath = resolve(projectRoot, 'scripts/sync-billing-env.sh');
const resolveLatestVerifierImageLibPath = resolve(
  projectRoot,
  'scripts/lib/resolve-latest-verifier-image.mjs'
);
const releaseCandidateLibPath = resolve(projectRoot, 'scripts/lib/release-candidate.mjs');
const regressionPlanPath = resolve(projectRoot, 'scripts/lib/regression-plan.mjs');
const stagingLocalReleaseHelperPath = resolve(
  projectRoot,
  'scripts/lib/staging-deploy-local-release.sh'
);
const stagingLocalRuntimeHelperPath = resolve(
  projectRoot,
  'scripts/lib/staging-deploy-local-runtime.sh'
);
const turboConfigPath = resolve(projectRoot, 'turbo.json');
const turboRunnerScriptPath = resolve(projectRoot, 'scripts/run-turbo.sh');

describe('Deployment foundation contracts', () => {
  const migrationsScriptPath = resolve(projectRoot, 'scripts/run-migrations-docker.sh');
  const hostMigrationsScriptPath = resolve(projectRoot, 'scripts/run-migrations.sh');
  const stagingDeployScriptPath = resolve(projectRoot, 'scripts/deploy-staging-local.sh');
  const stagingDeployRemoteScriptPath = resolve(projectRoot, 'scripts/deploy-staging-remote.sh');
  const verifyFullScriptPath = resolve(projectRoot, 'scripts/verify-full.sh');
  const classroomPathPackagePath = resolve(projectRoot, 'package.json');
  const preCommitHookPath = resolve(projectRoot, '.husky/pre-commit');

  test('migration runners clean the ClassroomPath schema before db:migrate', () => {
    const dockerContent = readFileSync(migrationsScriptPath, 'utf-8');
    const hostContent = readFileSync(hostMigrationsScriptPath, 'utf-8');
    const repairStep = 'node --import tsx api/scripts/cleanup-cp-schema.ts';
    const migrateStep = 'npm run db:migrate -w @classroompath/api';

    for (const [scriptName, content] of [
      ['run-migrations-docker.sh', dockerContent],
      ['run-migrations.sh', hostContent],
    ] as const) {
      assert.ok(content.includes(repairStep), `${scriptName} should clean the schema`);
      if (scriptName === 'run-migrations-docker.sh') {
        assert.ok(
          content.includes(
            `${repairStep} && node --import tsx api/scripts/baseline-cp-migrations.ts && $migration_command`
          ),
          `${scriptName} should clean the schema before db:migrate`
        );
      } else {
        assert.ok(
          content.indexOf(repairStep) < content.indexOf(migrateStep),
          `${scriptName} should clean the schema before db:migrate`
        );
      }
    }
    assert.ok(
      dockerContent.includes('--confirm-windows-offline-installer-legacy-retirement'),
      'the destructive legacy retirement must require an explicit migration confirmation'
    );
  });

  test('migration runners neutralize persisted DB retirement confirmation unless the CLI flag is present', () => {
    const dockerContent = readFileSync(migrationsScriptPath, 'utf-8');
    const hostContent = readFileSync(migrationsScriptPath.replace('-docker', ''), 'utf-8');
    const imageContent = readFileSync(
      resolve(projectRoot, 'scripts/run-migrations-image.sh'),
      'utf-8'
    );
    const confirmationEnv = 'CLASSROOMPATH_WINDOWS_OFFLINE_LEGACY_RETIREMENT_CONFIRMED';
    const confirmationFlag = '--confirm-windows-offline-installer-legacy-retirement';

    assert.ok(
      hostContent.includes(`unset ${confirmationEnv}`) &&
        hostContent.includes(confirmationFlag) &&
        hostContent.includes('MIGRATION_CLI_ARGS') &&
        !hostContent.includes(`export ${confirmationEnv}=1`),
      'host migrations must discard persisted confirmation and pass only the explicit CLI flag'
    );
    assert.ok(
      dockerContent.includes('migration_confirmation_env_args=') &&
        dockerContent.includes(`"${confirmationEnv}=0"`) &&
        !dockerContent.includes(`"${confirmationEnv}=1"`) &&
        dockerContent.includes('migration_command+=') &&
        dockerContent.includes('"${migration_confirmation_env_args[@]}"'),
      'Docker migrations must neutralize persisted confirmation and pass only the explicit CLI flag'
    );
    assert.ok(
      imageContent.includes(`unset ${confirmationEnv}`) &&
        imageContent.includes(confirmationFlag) &&
        !imageContent.includes(`export ${confirmationEnv}=1`),
      'the prebuilt migration image must not authorize 0011 from inherited environment state'
    );
  });

  test('Docker migration wrapper reaches the real entrypoint with invocation-scoped confirmation', () => {
    const tempDir = mkdtempSync(resolve(tmpdir(), 'classroompath-migration-wrapper-'));
    const fakeDockerPath = resolve(tempDir, 'docker');
    const envFilePath = resolve(tempDir, '.env');
    const callsPath = resolve(tempDir, 'docker-calls.log');
    const baseEnv = {
      ...process.env,
      PATH: `${tempDir}:${process.env.PATH ?? ''}`,
      FAKE_DOCKER_CALLS: callsPath,
      CLASSROOMPATH_WINDOWS_OFFLINE_LEGACY_RETIREMENT_CONFIRMED: '1',
    };

    writeFileSync(envFilePath, 'CLASSROOMPATH_WINDOWS_OFFLINE_LEGACY_RETIREMENT_CONFIRMED=1\n');
    writeFileSync(
      fakeDockerPath,
      '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$FAKE_DOCKER_CALLS"\nexit 0\n'
    );
    chmodSync(fakeDockerPath, 0o755);

    try {
      for (const usePrebuiltRunner of [false, true]) {
        for (const confirmationArgs of [
          [],
          ['--confirm-windows-offline-installer-legacy-retirement'],
        ]) {
          writeFileSync(callsPath, '');
          const runnerArgs = usePrebuiltRunner
            ? ['--runner-image', 'classroompath-migrations:test']
            : [];
          const result = spawnSync(
            'bash',
            [
              migrationsScriptPath,
              '--cp',
              '--app-dir',
              tempDir,
              '--env-file',
              envFilePath,
              ...runnerArgs,
              ...confirmationArgs,
            ],
            { cwd: projectRoot, encoding: 'utf-8', env: baseEnv }
          );

          assert.equal(result.status, 0, result.stderr);
          const dockerCalls = readFileSync(callsPath, 'utf-8');
          assert.match(dockerCalls, /CLASSROOMPATH_WINDOWS_OFFLINE_LEGACY_RETIREMENT_CONFIRMED=0/u);
          if (confirmationArgs.length > 0) {
            assert.match(
              dockerCalls,
              /--confirm-windows-offline-installer-legacy-retirement/u,
              'the explicit CLI flag must reach the migration entrypoint'
            );
          } else {
            assert.doesNotMatch(
              dockerCalls,
              /--confirm-windows-offline-installer-legacy-retirement/u,
              'a normal migration run must not reach the entrypoint with destructive authorization'
            );
          }
        }
      }
    } finally {
      rmSync(tempDir, { force: true, recursive: true });
    }
  });

  test('non-image migration wrapper runs data tasks after both lanes and skips or checks explicitly', () => {
    const tempDir = mkdtempSync(resolve(tmpdir(), 'classroompath-migration-data-tasks-'));
    const fakeDockerPath = resolve(tempDir, 'docker');
    const envFilePath = resolve(tempDir, '.env');
    const callsPath = resolve(tempDir, 'docker-calls.log');
    const baseEnv = {
      ...process.env,
      PATH: `${tempDir}:${process.env.PATH ?? ''}`,
      FAKE_DOCKER_CALLS: callsPath,
    };

    writeFileSync(envFilePath, 'DATABASE_URL=postgresql://user:pass@db.invalid:5432/cp\n');
    writeFileSync(
      fakeDockerPath,
      '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$FAKE_DOCKER_CALLS"\nexit 0\n'
    );
    chmodSync(fakeDockerPath, 0o755);

    const runWrapper = (extraArgs: string[]) => {
      writeFileSync(callsPath, '');
      return spawnSync(
        'bash',
        [migrationsScriptPath, '--app-dir', tempDir, '--env-file', envFilePath, ...extraArgs],
        { cwd: projectRoot, encoding: 'utf-8', env: baseEnv }
      );
    };

    try {
      const both = runWrapper(['--cp', '--openpath']);
      assert.equal(both.status, 0, `${both.stdout}\n${both.stderr}`);
      const bothCalls = readFileSync(callsPath, 'utf-8').trim().split('\n');
      const cpIndex = bothCalls.findIndex((line) => line.includes('cleanup-cp-schema.ts'));
      const openpathIndex = bothCalls.findIndex((line) => line.includes('@openpath/api'));
      const applyIndex = bothCalls.findIndex((line) => line.includes('run-data-tasks.ts --apply'));
      assert.ok(cpIndex >= 0 && openpathIndex > cpIndex, 'both migration lanes must run in order');
      assert.ok(applyIndex > openpathIndex, 'data tasks must run after both migration lanes');

      const cpOnly = runWrapper(['--cp']);
      assert.equal(cpOnly.status, 0, `${cpOnly.stdout}\n${cpOnly.stderr}`);
      assert.doesNotMatch(readFileSync(callsPath, 'utf-8'), /run-data-tasks\.ts/u);
      assert.match(
        cpOnly.stdout,
        /Skipping data tasks because they require both --cp and --openpath/u
      );

      const check = runWrapper(['--check-data-tasks']);
      assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
      const checkCalls = readFileSync(callsPath, 'utf-8').trim().split('\n');
      assert.ok(
        checkCalls.some((line) => line.includes('run-data-tasks.ts --check')),
        'check mode must run only the read-only data task check'
      );
      assert.ok(
        !checkCalls.some(
          (line) => line.includes('cleanup-cp-schema.ts') || line.includes('@openpath/api')
        ),
        'check mode must not run schema migrations'
      );
    } finally {
      rmSync(tempDir, { force: true, recursive: true });
    }
  });

  test('staging deploy validates the gateway runtime contract before migrations', () => {
    const localContent = readFileSync(stagingDeployScriptPath, 'utf-8');
    const remoteContent = readFileSync(stagingDeployRemoteScriptPath, 'utf-8');
    const billingSyncStep = 'bash scripts/sync-billing-env.sh "$APP_DIR/config/.env"';
    const validateStep = 'bash scripts/validate-runtime-config-docker.sh';
    const emailPreflightStep = 'bash scripts/check-email-delivery-docker.sh';
    const pushStep = 'bash "$APP_DIR/scripts/run-migrations-docker.sh" --cp --openpath \\';

    assert.ok(existsSync(stagingDeployRemoteScriptPath));
    assert.ok(
      localContent.includes('STAGING_REMOTE_SCRIPT_PATH="$SCRIPT_DIR/deploy-staging-remote.sh"')
    );
    assert.ok(remoteContent.includes(billingSyncStep));
    assert.ok(remoteContent.includes(validateStep));
    assert.ok(
      remoteContent.indexOf(billingSyncStep) < remoteContent.indexOf(validateStep) &&
        remoteContent.indexOf(validateStep) < remoteContent.indexOf(pushStep)
    );
    assert.ok(
      remoteContent.includes(emailPreflightStep) &&
        remoteContent.includes('CP_EMAIL_PREFLIGHT_MODE="${CP_EMAIL_PREFLIGHT_MODE:-required}"') &&
        remoteContent.indexOf(validateStep) < remoteContent.indexOf(emailPreflightStep) &&
        remoteContent.indexOf(emailPreflightStep) < remoteContent.indexOf(pushStep)
    );
  });

  test('staging deploy keeps billing fallback and SSH payload assembly out of the entrypoint', () => {
    const localContent = readProjectText('scripts/deploy-staging-local.sh');

    assert.ok(localContent.includes('source "$SCRIPT_DIR/lib/staging-deploy-local-runtime.sh"'));
    assert.ok(
      localContent.includes('source "$SCRIPT_DIR/lib/staging-deploy-local-release.sh"') &&
        localContent.includes('source "$SCRIPT_DIR/lib/staging-deploy-local-verify.sh"')
    );
    assert.ok(
      !localContent.includes('has_complete_billing_env() {') &&
        !localContent.includes('list_missing_billing_env() {') &&
        !localContent.includes('hydrate_billing_env_from_remote_if_needed() {') &&
        !localContent.includes('remote_assignment() {')
    );
    assert.ok(
      !localContent.includes('VERIFY_STATE_ENV_CMD="$(') &&
        !localContent.includes('REMOTE_ENV_CMD="$(')
    );
    assertTextSequence(
      localContent,
      [
        'prepare_staging_local_release_context',
        'run_staging_local_remote_deploy',
        'run_staging_local_health_checks',
        'run_staging_local_verification',
      ],
      'deploy-staging-local.sh should orchestrate staging phases in order'
    );
  });

  test('billing env sync stays mode-aware in staging and production runtime flows', () => {
    const productionRuntime = readFileSync(deployProductionRuntimeHelperPath, 'utf-8');
    const syncScript = readFileSync(syncBillingEnvScriptPath, 'utf-8');
    const stagingLocalRuntime = readFileSync(stagingLocalRuntimeHelperPath, 'utf-8');

    assert.ok(existsSync(syncBillingEnvScriptPath));
    assert.ok(
      productionRuntime.includes(
        'bash "$APP_DIR/scripts/sync-billing-env.sh" "$PRODUCTION_CANDIDATE_ENV_FILE"'
      )
    );
    assert.ok(
      productionRuntime.indexOf('sync-billing-env.sh') <
        productionRuntime.indexOf('validate-runtime-config-docker.sh')
    );
    assert.ok(
      syncScript.includes('CP_BILLING_MODE') &&
        syncScript.includes('remove_env_var') &&
        syncScript.includes('manual_only') &&
        syncScript.includes('when CP_BILLING_MODE=stripe')
    );
    assert.ok(syncScript.includes('runtime-environment-policy.mjs'));
    assert.ok(syncScript.includes('billing-required-env-names'));
    assert.ok(stagingLocalRuntime.includes('runtime-environment-policy.mjs'));
    assert.ok(stagingLocalRuntime.includes('staging-email-preflight'));
  });

  test('billing env sync can run on production hosts without node', () => {
    const tempDir = mkdtempSync(resolve(tmpdir(), 'cp-billing-env-'));
    const envPath = resolve(tempDir, '.env');

    execFileSync('bash', [syncBillingEnvScriptPath, envPath], {
      cwd: projectRoot,
      env: {
        ...process.env,
        NODE_BIN: '/no/such/node',
        CP_BILLING_MODE: 'manual_only',
        CP_PLATFORM_ADMIN_EMAILS: 'ops@example.invalid',
        CP_CLIENT_CANARY_ADMIN_TOKEN: 'canary-token',
        VAPID_PUBLIC_KEY: 'public-key',
        VAPID_PRIVATE_KEY: 'private-key',
        VAPID_CONTACT: 'mailto:ops@example.invalid',
        CP_REQUIRE_PUSH_NOTIFICATIONS: '1',
      },
      stdio: 'pipe',
    });

    const syncedEnv = readFileSync(envPath, 'utf-8');
    assert.match(syncedEnv, /^CP_BILLING_MODE=manual_only$/m);
    assert.match(syncedEnv, /^CP_PLATFORM_ADMIN_EMAILS=ops@example.invalid$/m);
    assert.match(syncedEnv, /^VAPID_SUBJECT=mailto:ops@example.invalid$/m);
    assert.doesNotMatch(syncedEnv, /^STRIPE_SECRET_KEY=/m);
  });

  test('production compose defaults and runtime commands pin the canonical compose project name', () => {
    const compose = readFileSync(dockerComposePath, 'utf-8');
    const productionRuntime = readFileSync(deployProductionRuntimeHelperPath, 'utf-8');

    assert.ok(compose.includes('name: ${COMPOSE_PROJECT_NAME:-classroompath-production}'));
    assert.ok(productionRuntime.includes('export COMPOSE_PROJECT_NAME=classroompath-production'));
  });

  test('verify-full keeps the release lane on full Playwright and routes policy through the typed orchestrator', () => {
    const packageJson = JSON.parse(readFileSync(classroomPathPackagePath, 'utf-8')) as {
      scripts?: Record<string, string>;
      'lint-staged'?: Record<string, string[]>;
    };
    const hook = readFileSync(preCommitHookPath, 'utf-8');
    const verifyScript = readFileSync(verifyFullOrchestratorPath, 'utf-8');
    const verifyPlan = readFileSync(verifyPlanPath, 'utf-8');
    const verifyReport = readFileSync(verifyReportPath, 'utf-8');
    const verifyPlaywright = readFileSync(verifyPlaywrightPath, 'utf-8');
    const stageRunners = readFileSync(verificationStageRunnersPath, 'utf-8');
    const verificationCatalog = readFileSync(verificationCatalogPath, 'utf-8');
    const verifyShell = readFileSync(verifyFullScriptPath, 'utf-8');

    assert.equal(
      packageJson.scripts?.['verify:commit'],
      'npm run verify:public-surface && VERIFY_MODE=commit bash scripts/verify-full.sh'
    );
    assert.equal(packageJson.scripts?.['verify:precommit'], 'lint-staged');
    assert.equal(packageJson.scripts?.['verify:incremental'], 'npm run verify:fast');
    assert.deepEqual(packageJson['lint-staged']?.['*.{js,ts,tsx,mjs,cjs}'], [
      'prettier --write',
      'secretlint',
    ]);
    assert.ok(!JSON.stringify(packageJson['lint-staged']).includes('eslint --fix'));
    assert.equal(
      packageJson.scripts?.['verify:release'],
      'VERIFY_MODE=release bash scripts/verify-full.sh'
    );
    assert.equal(
      packageJson.scripts?.['verify:promotion-ready'],
      'bash scripts/verify-production-promotion-ready.sh'
    );
    assert.equal(
      packageJson.scripts?.['verify:production-promotion-dry'],
      'node scripts/production-promotion-dry-validate.mjs'
    );
    assert.strictEqual(packageJson.scripts?.['release:production'], undefined);
    assert.strictEqual(packageJson.scripts?.['promote:production'], undefined);
    assert.strictEqual(packageJson.scripts?.['promote:production:full'], undefined);
    assert.equal(
      packageJson.scripts?.['promote:current-staging'],
      'bash scripts/promote-current-staging-candidate.sh'
    );
    assert.equal(packageJson.scripts?.['release:promote'], 'node scripts/release-promote.mjs');
    assert.ok(hook.includes('npm run verify:precommit'));
    assert.ok(!hook.includes('npm run verify:commit'));
    assert.ok(!hook.includes('VERIFY_REPORT_FILE='));
    assert.equal(
      packageJson.scripts?.['test:release-automation'],
      `node --input-type=module -e "import { runReleaseAutomationRegression } from './scripts/run-ci-regression.mjs'; runReleaseAutomationRegression();"`
    );
    assert.ok(
      packageJson.scripts?.['test:e2e:verify-fast'] ===
        'E2E_SKIP_DB_PUSH=1 npx playwright test --grep @commit-smoke'
    );
    assert.ok(
      packageJson.scripts?.['test:e2e:commit-smoke'] ===
        'E2E_SKIP_DB_PUSH=1 npx playwright test --grep @commit-smoke'
    );
    assert.ok(
      verifyPlan.includes('verificationScope: detectVerificationScope(stagedFiles, mode)') &&
        verifyPlan.includes('releaseAutomationSafe')
    );
    assert.ok(
      verifyScript.includes("if (plan.verificationScope === 'release-automation')") &&
        verifyScript.includes("else if (plan.verificationScope === 'ops-regression')") &&
        verificationCatalog.includes(
          'Running targeted workflow/release regression instead of full product verification'
        ) &&
        verificationCatalog.includes(
          'Running deployment/workflow regression instead of full product verification'
        )
    );
    assert.ok(
      stageRunners.includes('Running commit-smoke Playwright suite...') &&
        stageRunners.includes('Running full E2E Playwright suite...')
    );
    assert.ok(
      verifyPlaywright.includes(
        'Playwright verification cannot skip tests; skipped: ${String(skipped)}'
      ) && verifyPlaywright.includes('PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath')
    );
    assert.ok(
      verifyScript.includes('createVerifyReporter(plan)') &&
        verifyReport.includes('export function createVerifyReporter(')
    );
    assert.ok(
      readFileSync(verifyReportConsumerPath, 'utf-8').includes('validateVerificationReport') &&
        readFileSync(verifyReportContractPath, 'utf-8').includes(
          'export const VERIFICATION_REPORT_VERSION = 3'
        )
    );
    assert.ok(
      verifyShell.includes('exec node --import tsx "$ROOT_DIR/scripts/verify-full.ts" "$@"')
    );
    assert.equal(packageJson.scripts?.['verify:docs'], 'node scripts/verify-docs.mjs');
    assert.ok(existsSync(verifyPlanPath));
    assert.ok(existsSync(verifyCachePath));
    assert.ok(existsSync(verifyDomainPolicyPath));
    assert.ok(existsSync(verifyStagesPath));
    assert.ok(existsSync(verifySummaryCliPath));
    assert.ok(existsSync(detectCiRelevantChangesPath));
    assert.ok(existsSync(releaseCliPath));
    assert.ok(existsSync(deployProductionContextHelperPath));
    assert.ok(existsSync(regressionPlanPath));
  });

  test('production tagging revalidates canonical readiness before creating and pushing the tag', () => {
    const runbook = readFileSync(deployProductionRunbookPath, 'utf-8');
    const tagScript = readFileSync(productionTagScriptPath, 'utf-8');

    assert.ok(existsSync(productionTagScriptPath));
    assert.ok(tagScript.includes('node scripts/production-readiness.mjs'));
    assert.ok(tagScript.includes('--candidate-sha'));
    assert.ok(tagScript.includes('--openpath-sha'));
    assert.ok(
      tagScript.includes('git tag -a "$TAG_NAME" "$EXPECTED_CANDIDATE_SHA" -F "$tag_message_file"')
    );
    assert.ok(tagScript.includes('PROMOTION_TAG_PUSH_KEY_FILE'));
    assert.match(tagScript, /production_tag_push_remote "\$TAG_NAME"/u);
    assert.ok(!tagScript.includes('git push origin "$TAG_NAME"'));
    assert.ok(!tagScript.includes('PROMOTION_TAG_PUSH_TOKEN'));
    assert.ok(!tagScript.includes('verify-production-promotion-ready.sh'));
    assert.ok(!tagScript.includes('origin/main'));
    assert.ok(
      runbook.includes(
        'The public repository intentionally does not document production deployment commands'
      )
    );
    assert.ok(!runbook.includes('npm run promote:production -- v1.2.4'));
    assert.ok(!runbook.includes('git tag v1.2.4'));
  });

  test('npm forwards script exit codes unchanged', () => {
    // Pins the npm exit-code passthrough that the nightly workflow's
    // `$status -eq 10` branch (nightly-staging-candidate.yml) relies on.
    const tempDir = mkdtempSync(resolve(tmpdir(), 'classroompath-npm-exit-'));
    try {
      writeFileSync(
        resolve(tempDir, 'package.json'),
        JSON.stringify({
          name: 'npm-exit-passthrough-test',
          private: true,
          scripts: {
            'exit-ten': 'node -e "process.exit(10)"',
          },
        })
      );
      const result = spawnSync('npm', ['run', 'exit-ten'], {
        cwd: tempDir,
        encoding: 'utf-8',
      });

      assert.equal(result.status, 10, 'npm run must forward the script exit code unchanged');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('verification runners keep coverage and Docker cleanup policy centralized', () => {
    const verifyPlan = readFileSync(verifyPlanPath, 'utf-8');
    const stageRunners = readFileSync(verificationStageRunnersPath, 'utf-8');
    const verifyDocker = readFileSync(verifyDockerPath, 'utf-8');

    assert.ok(verifyPlan.includes('needsCoverageGate: needsApiCoverage || needsSpaCoverage'));
    assert.ok(stageRunners.includes('if (plan.needsCoverageGate) {'));
    assert.ok(stageRunners.includes('Skipping coverage gate (no changed API/SPA source files).'));
    assert.ok(stageRunners.includes('npm run verify:docs'));
    assert.ok(
      stageRunners.includes(
        'bash scripts/run-turbo.sh verify:static && npm run format:check && npm run verify:docs'
      )
    );
    assert.ok(
      verifyDocker.includes('export function discoverStaleVerifyComposeProjects(') &&
        verifyDocker.includes("['ps', '-a']") &&
        verifyDocker.includes("['network', 'ls']")
    );
    assert.ok(
      stageRunners.includes("case 'cleanup-stale-verification-projects':") &&
        stageRunners.includes("case 'cleanup-verification':")
    );
    assert.ok(verifyDocker.includes("['down', '--volumes', '--remove-orphans']"));
  });

  test('build/static verification and OpenPath bootstrap route through shared workspace helpers', () => {
    const rootPackage = JSON.parse(readFileSync(resolve(projectRoot, 'package.json'), 'utf-8')) as {
      scripts?: Record<string, string>;
    };
    const buildScript = readFileSync(
      resolve(projectRoot, 'scripts/build-classroompath.sh'),
      'utf-8'
    );
    const stageRunners = readFileSync(verificationStageRunnersPath, 'utf-8');
    const verifyTestRunners = readFileSync(verifyTestRunnersPath, 'utf-8');
    const turboConfig = readFileSync(turboConfigPath, 'utf-8');

    assert.ok(existsSync(turboConfigPath));
    assert.ok(existsSync(turboRunnerScriptPath));
    assert.ok(
      rootPackage.scripts?.['verify:static']?.includes('scripts/run-turbo.sh verify:static')
    );
    assert.ok(buildScript.includes('scripts/run-turbo.sh build'));
    assert.ok(
      stageRunners.includes("await runtime.run('bash', ['scripts/run-turbo.sh', 'verify:static']")
    );
    assert.ok(
      turboConfig.includes('"build"') &&
        turboConfig.includes('"typecheck"') &&
        turboConfig.includes('"lint"')
    );
    assert.ok(
      verifyTestRunners.includes("join(openPathRootDir, 'node_modules/.package-lock.json')") &&
        verifyTestRunners.includes(
          "await runtime.run('npm', ['ci'], { cwd: openPathRootDir, env });"
        )
    );
    assert.ok(
      stageRunners.includes('await ensureOpenPathWorkspaceInstall(plan.rootDir, env, runtime);') &&
        stageRunners.includes("await runtime.run('npm', ['run', 'build']")
    );
    assert.ok(
      stageRunners.includes('derive-openpath-db-env.mjs') &&
        !stageRunners.includes("DB_HOST: 'localhost'") &&
        !stageRunners.includes("DB_PORT: '5432'")
    );
  });

  test('workspace packages and tsconfig keep the upstream OpenPath workspace contract intact', () => {
    const apiPackage = JSON.parse(
      readFileSync(resolve(projectRoot, 'api/package.json'), 'utf-8')
    ) as {
      dependencies?: Record<string, string>;
    };
    const spaPackage = JSON.parse(
      readFileSync(resolve(projectRoot, 'react-spa/package.json'), 'utf-8')
    ) as {
      dependencies?: Record<string, string>;
    };
    const upstreamSharedPackage = JSON.parse(
      readFileSync(resolve(projectRoot, 'upstream/openpath/shared/package.json'), 'utf-8')
    ) as { version?: string };
    const upstreamDomainDbPackage = JSON.parse(
      readFileSync(resolve(projectRoot, 'upstream/openpath/domain-db/package.json'), 'utf-8')
    ) as { version?: string };
    const upstreamApiPackage = JSON.parse(
      readFileSync(resolve(projectRoot, 'upstream/openpath/api/package.json'), 'utf-8')
    ) as { version?: string };
    const rootPackage = JSON.parse(readFileSync(resolve(projectRoot, 'package.json'), 'utf-8')) as {
      workspaces?: string[];
    };
    const spaTsconfig = JSON.parse(
      readFileSync(resolve(projectRoot, 'react-spa/tsconfig.json'), 'utf-8')
    ) as {
      compilerOptions?: { paths?: Record<string, string[]> };
    };
    const verifierHelper = readFileSync(resolveLatestVerifierImageLibPath, 'utf-8');
    const releaseCandidateHelper = readFileSync(releaseCandidateLibPath, 'utf-8');

    assert.equal(apiPackage.dependencies?.['@openpath/shared'], upstreamSharedPackage.version);
    assert.equal(apiPackage.dependencies?.['@openpath/domain-db'], upstreamDomainDbPackage.version);
    assert.ok(
      rootPackage.workspaces?.includes('upstream/openpath/domain-db'),
      'Root package.json should declare the upstream domain-db workspace'
    );
    assert.equal(spaPackage.dependencies?.['@openpath/shared'], upstreamSharedPackage.version);
    assert.equal(spaPackage.dependencies?.['@openpath/api'], upstreamApiPackage.version);
    assert.deepEqual(spaTsconfig.compilerOptions?.paths?.['@openpath/shared'], [
      '../upstream/openpath/shared/src',
    ]);
    assert.deepEqual(spaTsconfig.compilerOptions?.paths?.['@openpath/shared/*'], [
      '../upstream/openpath/shared/src/*',
    ]);
    assert.deepEqual(spaTsconfig.compilerOptions?.paths?.['@openpath/api'], [
      '../upstream/openpath/api/src/index.ts',
    ]);
    assert.ok(
      releaseCandidateHelper.includes(
        'export function readLatestSuccessfulReleaseCandidateManifest'
      )
    );
    assert.ok(
      verifierHelper.includes("from './release-candidate.mjs'") &&
        verifierHelper.includes('readLatestSuccessfulReleaseCandidateManifest') &&
        !verifierHelper.includes("execFileSync('gh'")
    );
  });
});
