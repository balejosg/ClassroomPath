import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildPromotionPlan as buildPromotionPlanImpl,
  buildWaitForTagDeployCommand,
  formatCommand,
  monitorGitHubRun,
  readReleaseBundleLocatorIdentity,
  runStep,
  summarizeGitHubRunMonitor,
} from '../scripts/lib/release-orchestration.mjs';
import {
  parseReleasePromoteArgs,
  resolveNextPatchTag,
  runReleasePromoteCommand as runReleasePromoteCommandImpl,
} from '../scripts/release-promote.mjs';

const RC_RUN_ID = '34124312483';

function buildPromotionPlan(options = {}) {
  return buildPromotionPlanImpl({ rcRunId: RC_RUN_ID, ...options });
}

function runReleasePromoteCommand(argv, dependencies = {}) {
  const scopedDependencies =
    dependencies.transcriptRoot || dependencies.writeStepState
      ? dependencies
      : {
          ...dependencies,
          transcriptRoot: mkdtempSync(join(tmpdir(), 'release-promote-test-')),
          writeStepState: () => {},
        };
  return runReleasePromoteCommandImpl(['--rc-run-id', RC_RUN_ID, ...argv], scopedDependencies);
}

describe('release promotion orchestration', () => {
  it('plans the required step order for high-risk Windows changes', () => {
    const plan = buildPromotionPlan({ tag: 'v1.2.301', highRiskWindows: true });

    assert.deepEqual(
      plan.steps.map((step) => step.id),
      [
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
        'report-residual-actions-runs',
        'print-summary',
      ]
    );
  });

  it('omits Windows prepromotion evidence when the release is not high risk', () => {
    const plan = buildPromotionPlan({ tag: 'v1.2.301', highRiskWindows: false });

    assert.equal(
      plan.steps.some((step) => step.id === 'ensure-windows-prepromotion-evidence'),
      false
    );
  });

  it('composes the production deploy and health commands', () => {
    const plan = buildPromotionPlan({ tag: 'v1.2.301', highRiskWindows: true });
    const commandsById = Object.fromEntries(
      plan.steps.map((step) => [step.id, formatCommand(step.command)])
    );

    assert.match(commandsById['deploy-staging'], /npm run deploy:staging/);
    assert.match(commandsById['deploy-staging'], /--rc-run-id/);
    assert.match(commandsById['ensure-windows-prepromotion-evidence'], /run-and-persist/);
    assert.match(
      commandsById['ensure-windows-prepromotion-evidence'],
      /--candidate-openpath --target-sha/
    );
    assert.match(
      commandsById['ensure-windows-prepromotion-evidence'],
      /--target-sha "\$STAGING_CLASSROOMPATH_SHA"/
    );
    assert.match(commandsById['verify-staging-exact'], /npm run verify:staging-exact/);
    assert.match(commandsById['production-readiness'], /npm run verify:production-readiness/);
    assert.match(commandsById['release-preflight'], /RELEASE_PREFLIGHT_NEXT_TAG=v1\.2\.301/);
    assert.match(commandsById['release-preflight'], /RELEASE_PREFLIGHT_CANDIDATE_SHA/);
    assert.match(
      commandsById['tag-production'],
      /bash scripts\/tag-production-release\.sh v1\.2\.301 --rc-run-id "\$STAGING_RELEASE_RUN_ID"/
    );
    assert.match(commandsById['wait-production-deploy'], /actions-health\.mjs wait/);
    assert.match(commandsById['wait-production-deploy'], /gh run list/);
    assert.match(commandsById['wait-production-deploy'], /--workflow deploy\.yml/);
    assert.match(commandsById['wait-production-deploy'], /--event push/);
    assert.match(commandsById['wait-production-deploy'], /--branch v1\.2\.301/);
    assert.match(
      commandsById['verify-production-health'],
      /deploy-targets\.mjs get production gatewayHealthUrl/
    );
    assert.match(
      commandsById['verify-production-health'],
      /deploy-targets\.mjs get production readyUrl/
    );
    assert.doesNotMatch(
      commandsById['verify-production-health'],
      /classroompath\.example\.invalid/
    );
    assert.equal(commandsById['run-post-production-windows-canary'], undefined);
    assert.match(commandsById['report-residual-actions-runs'], /actions-health\.mjs report-stale/);
    assert.match(commandsById['report-residual-actions-runs'], /--tag v1\.2\.301/);
  });

  it('persists and reuses the exact Release Bundle identity across the RC wait and staging deploy', () => {
    const plan = buildPromotionPlan({ tag: 'v1.2.301', highRiskWindows: false });
    const commandsById = Object.fromEntries(
      plan.steps.map((step) => [step.id, formatCommand(step.command)])
    );

    assert.match(commandsById['resolve-release-candidate'], /resolve-bundle/u);
    assert.doesNotMatch(commandsById['resolve-release-candidate'], /resolve-manifest/u);
    assert.match(commandsById['resolve-release-candidate'], /--rc-run-id 34124312483/u);
    assert.match(commandsById['resolve-release-candidate'], /STAGING_CLASSROOMPATH_SHA/u);
    assert.match(commandsById['resolve-release-candidate'], /STAGING_OPENPATH_SHA/u);
    assert.match(commandsById['resolve-release-candidate'], /STAGING_OPENPATH_CONTRACT_SHA256/u);
    assert.match(commandsById['resolve-release-candidate'], /STAGING_RELEASE_RUN_ID/u);
    assert.match(commandsById['deploy-staging'], /STAGING_RELEASE_ID/u);
    assert.match(commandsById['deploy-staging'], /STAGING_RELEASE_RUN_ID/u);
  });

  it('runs an identity gate that compares the current remote target with persisted bundle identity', () => {
    const plan = buildPromotionPlan({ tag: 'v1.2.301' });
    const identityStep = plan.steps.find((step) => step.id === 'verify-promotion-identity');
    const command = formatCommand(identityStep?.command);

    assert.ok(identityStep, 'promotion plan must include an identity gate');
    assert.match(command, /scripts\/require-canonical-operator-tooling\.sh/u);
    assert.match(command, /STAGING_RELEASE_RUN_ID/u);
    assert.match(command, /release-bundle\.mjs verify/u);
    assert.match(command, /STAGING_CLASSROOMPATH_SHA/u);
    assert.match(command, /STAGING_OPENPATH_SHA/u);
    assert.match(command, /STAGING_OPENPATH_CONTRACT_SHA256/u);
    assert.match(command, /--openpath-sha "\$STAGING_OPENPATH_SHA"/u);
  });

  it('reads all five persisted Release Bundle identity fields', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-locator-identity-'));
    const locatorPath = join(root, 'staging-release.env');
    const identity = {
      releaseId: 'a'.repeat(64),
      classroomPathSha: 'b'.repeat(40),
      openpathSha: 'c'.repeat(40),
      openpathContractSha256: 'd'.repeat(64),
      rcRunId: '123',
    };

    writeFileSync(
      locatorPath,
      [
        `STAGING_RELEASE_ID=${identity.releaseId}`,
        `STAGING_CLASSROOMPATH_SHA=${identity.classroomPathSha}`,
        `STAGING_OPENPATH_SHA=${identity.openpathSha}`,
        `STAGING_OPENPATH_CONTRACT_SHA256=${identity.openpathContractSha256}`,
        `STAGING_RELEASE_RUN_ID=${identity.rcRunId}`,
        '',
      ].join('\n')
    );

    assert.deepEqual(readReleaseBundleLocatorIdentity(locatorPath), identity);
  });

  it('leaves the live Windows canary to the production deploy workflow by default', () => {
    const plan = buildPromotionPlan({
      tag: 'v1.2.301',
      highRiskWindows: true,
    });

    assert.equal(
      plan.steps.some((step) => step.id === 'run-post-production-windows-canary'),
      false
    );
    assert.equal(plan.steps.at(-2)?.id, 'report-residual-actions-runs');
    assert.equal(plan.steps.at(-1)?.id, 'print-summary');
  });

  it('keeps an explicit local Windows canary diagnostic opt-in and credential-bound', () => {
    const plan = buildPromotionPlan({
      tag: 'v1.2.301',
      highRiskWindows: true,
      postProductionWindowsCanary: true,
    });
    const canaryStep = plan.steps.find((step) => step.id === 'run-post-production-windows-canary');

    assert.ok(canaryStep, 'run-post-production-windows-canary step should be present');
    assert.ok(
      Array.isArray(canaryStep.command) &&
        !canaryStep.command.includes('--skip-when-canary-token-absent'),
      'post-production canary must attempt the configured remote credential reader'
    );
    assert.match(formatCommand(canaryStep.command), /--openpath-root upstream\/openpath/);
  });

  it('omits the post-production Windows canary when explicitly disabled', () => {
    const plan = buildPromotionPlan({
      tag: 'v1.2.301',
      highRiskWindows: true,
      postProductionWindowsCanary: false,
    });

    assert.equal(
      plan.steps.some((step) => step.id === 'run-post-production-windows-canary'),
      false
    );
    assert.equal(plan.steps.at(-2)?.id, 'report-residual-actions-runs');
    assert.equal(plan.steps.at(-1)?.id, 'print-summary');
  });

  it('verify-clean-repos binds the selected RC OpenPath commit to its gitlink without advancing it', () => {
    const plan = buildPromotionPlan({ tag: 'v1.2.3' });
    const verifyStep = plan.steps.find((step) => step.id === 'verify-clean-repos');
    const command = formatCommand(verifyStep?.command);

    assert.match(command, /git cat-file -e "\$STAGING_CLASSROOMPATH_SHA\^\{commit\}"/);
    assert.match(command, /git rev-parse "\$STAGING_CLASSROOMPATH_SHA:upstream\/openpath"/);
    assert.match(command, /git -C upstream\/openpath diff --quiet/);
    assert.doesNotMatch(command, /ensure-openpath-submodule-on-main\.sh/);
    assert.doesNotMatch(command, /upstream\/openpath.*origin\/main/);
  });

  it('requires canonical operator tooling while keeping the selected RC candidate independent', () => {
    const plan = buildPromotionPlan({ tag: 'v1.2.3' });
    const verifyStep = plan.steps.find((step) => step.id === 'verify-clean-repos');
    const command = formatCommand(verifyStep?.command);

    assert.match(command, /scripts\/require-canonical-operator-tooling\.sh/u);
    const canonicalTooling = readFileSync(
      new URL('../scripts/require-canonical-operator-tooling.sh', import.meta.url),
      'utf8'
    );
    assert.match(canonicalTooling, /git fetch --prune origin main/u);
    assert.match(canonicalTooling, /git rev-parse HEAD/u);
    assert.match(canonicalTooling, /git merge-base --is-ancestor/u);
    assert.match(canonicalTooling, /operator tooling is not canonical origin\/main/u);
    assert.match(command, /STAGING_CLASSROOMPATH_SHA/u);
    assert.doesNotMatch(command, /STAGING_CLASSROOMPATH_SHA.*git rev-parse HEAD/u);
  });

  it('runs candidate-owned compatibility validation before production readiness', () => {
    const plan = buildPromotionPlan({ tag: 'v1.2.3' });
    const ids = plan.steps.map((step) => step.id);
    const candidateToolingIndex = ids.indexOf('verify-candidate-tooling');

    assert.ok(candidateToolingIndex > ids.indexOf('verify-staging-exact'));
    assert.ok(candidateToolingIndex < ids.indexOf('production-readiness'));

    const command = formatCommand(plan.steps[candidateToolingIndex]?.command);
    assert.match(command, /scripts\/verify-candidate-tooling\.mjs/u);
    assert.match(command, /--candidate-sha "\$STAGING_CLASSROOMPATH_SHA"/u);
    assert.match(command, /--rc-run-id "\$STAGING_RELEASE_RUN_ID"/u);
    assert.match(command, /--release-id "\$STAGING_RELEASE_ID"/u);
    assert.match(command, /--openpath-sha "\$STAGING_OPENPATH_SHA"/u);
    assert.match(command, /--contract-sha256 "\$STAGING_OPENPATH_CONTRACT_SHA256"/u);
  });

  it('builds a polling command for the tag-triggered deploy run', () => {
    const command = formatCommand(buildWaitForTagDeployCommand('v1.2.301'));

    assert.match(command, /deadline=\$\(\(SECONDS \+ 600\)\)/);
    assert.match(command, /gh run list/);
    assert.match(command, /--workflow deploy\.yml/);
    assert.match(command, /--event push/);
    assert.match(command, /--branch v1\.2\.301/);
    assert.match(command, /headBranch == "v1\.2\.301"/);
    assert.match(command, /event == "push"/);
    assert.match(command, /workflowName == "Deploy"/);
    assert.match(command, /actions-health\.mjs wait --repo balejosg\/ClassroomPath --run-id/);
  });

  it('parses release-promote CLI options', () => {
    assert.deepEqual(
      parseReleasePromoteArgs([
        '--tag',
        'v1.2.301',
        '--dry-run',
        '--high-risk-windows',
        '--post-production-windows-canary',
      ]),
      {
        rcRunId: '',
        tag: 'v1.2.301',
        autoTag: false,
        dryRun: true,
        execute: false,
        localOnly: false,
        highRiskWindows: true,
        postProductionWindowsCanary: true,
        forceStagingDeploy: false,
        help: false,
        fromStep: null,
        only: [],
        resume: false,
        stopBeforeTag: false,
      }
    );

    assert.deepEqual(
      parseReleasePromoteArgs([
        '--tag',
        'v1.2.301',
        '--dry-run',
        '--no-post-production-windows-canary',
      ]),
      {
        rcRunId: '',
        tag: 'v1.2.301',
        autoTag: false,
        dryRun: true,
        execute: false,
        localOnly: false,
        highRiskWindows: true,
        postProductionWindowsCanary: false,
        forceStagingDeploy: false,
        help: false,
        fromStep: null,
        only: [],
        resume: false,
        stopBeforeTag: false,
      }
    );

    assert.deepEqual(parseReleasePromoteArgs(['--tag', 'v1.2.301', '--execute']), {
      rcRunId: '',
      tag: 'v1.2.301',
      autoTag: false,
      dryRun: false,
      execute: true,
      localOnly: false,
      highRiskWindows: true,
      postProductionWindowsCanary: false,
      forceStagingDeploy: false,
      help: false,
      fromStep: null,
      only: [],
      resume: false,
      stopBeforeTag: false,
    });

    assert.deepEqual(parseReleasePromoteArgs(['--auto-tag', '--dry-run']), {
      rcRunId: '',
      tag: '',
      autoTag: true,
      dryRun: true,
      execute: false,
      localOnly: false,
      highRiskWindows: true,
      postProductionWindowsCanary: false,
      forceStagingDeploy: false,
      help: false,
      fromStep: null,
      only: [],
      resume: false,
      stopBeforeTag: false,
    });

    assert.equal(
      parseReleasePromoteArgs(['--tag', 'v1.2.301', '--force-staging-deploy']).forceStagingDeploy,
      true
    );
  });

  it('resolves --auto-tag from remote tags and keeps dry-run non-mutating', async () => {
    let stdout = '';
    let executed = false;

    const result = await runReleasePromoteCommand(['--auto-tag', '--dry-run'], {
      stdout: (value) => {
        stdout += value;
      },
      stderr: () => {},
      execFile: async (file, args) => {
        assert.equal(file, 'git');
        assert.deepEqual(args, ['ls-remote', '--tags', '--refs', 'origin', 'v*']);
        return {
          stdout: [
            'aaa\trefs/tags/v1.2.299',
            'bbb\trefs/tags/v1.2.301',
            'ccc\trefs/tags/not-semver',
            '',
          ].join('\n'),
        };
      },
      runStep: async () => {
        executed = true;
        return { id: 'unexpected', status: 'success', seconds: 0 };
      },
    });

    assert.equal(result.status, 0);
    assert.equal(executed, false);
    assert.match(stdout, /Production promotion plan for v1\.2\.302/);
  });

  it('increments the highest semantic remote patch tag', async () => {
    const tag = await resolveNextPatchTag({
      execFile: async () => ({
        stdout: [
          'aaa\trefs/tags/v1.9.9',
          'bbb\trefs/tags/v2.0.0',
          'ccc\trefs/tags/v1.10.4',
          '',
        ].join('\n'),
      }),
    });

    assert.equal(tag, 'v2.0.1');
  });

  it('defaults to dry-run and does not execute steps', async () => {
    let stdout = '';
    let executed = false;

    const result = await runReleasePromoteCommand(['--tag', 'v0.0.0'], {
      stdout: (value) => {
        stdout += value;
      },
      stderr: () => {},
      runStep: async () => {
        executed = true;
        return { id: 'unexpected', status: 'success', seconds: 0 };
      },
    });

    assert.equal(result.status, 0);
    assert.equal(executed, false);
    assert.match(stdout, /Production promotion plan for v0\.0\.0/);
    assert.match(stdout, /2\. verify-clean-repos/);
    assert.match(stdout, /ensure-windows-prepromotion-evidence/);
    assert.match(stdout, /npm run deploy:staging/);
    assert.match(stdout, /npm run verify:staging-exact/);
    assert.match(stdout, /npm run verify:production-readiness/);
    assert.match(
      stdout,
      /bash scripts\/tag-production-release\.sh v0\.0\.0 --rc-run-id "\$STAGING_RELEASE_RUN_ID"/
    );
    assert.doesNotMatch(stdout, /run-post-production-windows-canary/);
    assert.match(stdout, /actions-health\.mjs report-stale/);
  });

  it('executes the plan only when --execute is explicit', async () => {
    const executedSteps = [];

    const result = await runReleasePromoteCommand(
      ['--tag', 'v0.0.0', '--execute', '--no-post-production-windows-canary'],
      {
        stdout: () => {},
        stderr: () => {},
        runStep: async (step) => {
          executedSteps.push(step.id);
          return { id: step.id, status: 'success', seconds: 0 };
        },
      }
    );

    assert.equal(result.status, 0);
    assert.deepEqual(executedSteps, [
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
      'tag-production',
      'wait-production-deploy',
      'verify-production-host-state',
      'verify-production-health',
      'report-residual-actions-runs',
    ]);
  });

  it('stops before tag creation when candidate-owned tooling compatibility fails', async () => {
    const executedSteps = [];

    const result = await runReleasePromoteCommand(
      ['--tag', 'v0.0.0', '--execute', '--no-high-risk-windows', '--local-only'],
      {
        stdout: () => {},
        stderr: () => {},
        runStep: async (step) => {
          executedSteps.push(step.id);
          return step.id === 'verify-candidate-tooling'
            ? {
                id: step.id,
                status: 'failed',
                seconds: 0,
                stderr: 'candidate tooling is incompatible with the exact promotion identity',
              }
            : { id: step.id, status: 'success', seconds: 0 };
        },
      }
    );

    assert.equal(result.status, 1);
    assert.ok(executedSteps.includes('verify-candidate-tooling'));
    assert.equal(executedSteps.includes('tag-production'), false);
  });

  it('refreshes stale Windows prepromotion evidence once and retries staging verification', async () => {
    const executedSteps = [];
    let verifyAttempts = 0;

    const result = await runReleasePromoteCommand(
      [
        '--tag',
        'v0.0.0',
        '--execute',
        '--no-high-risk-windows',
        '--no-post-production-windows-canary',
      ],
      {
        stdout: () => {},
        stderr: () => {},
        runStep: async (step) => {
          executedSteps.push(step.id);
          if (step.id === 'verify-staging-exact') {
            verifyAttempts += 1;
            return verifyAttempts === 1
              ? {
                  id: step.id,
                  status: 'failed',
                  seconds: 1,
                  stderr: 'windows-prepromotion-evidence-stale for staged SHA',
                }
              : { id: step.id, status: 'success', seconds: 1 };
          }
          return { id: step.id, status: 'success', seconds: 1 };
        },
      }
    );

    assert.equal(result.status, 0);
    assert.equal(verifyAttempts, 2);
    assert.deepEqual(
      executedSteps.filter(
        (id) => id === 'verify-staging-exact' || id === 'ensure-windows-prepromotion-evidence'
      ),
      ['verify-staging-exact', 'ensure-windows-prepromotion-evidence', 'verify-staging-exact']
    );
  });

  it('reruns a retryable failed production deploy once and waits again', async () => {
    const executedSteps = [];
    let waitAttempts = 0;
    const reruns = [];

    const result = await runReleasePromoteCommand(
      [
        '--tag',
        'v0.0.0',
        '--execute',
        '--no-high-risk-windows',
        '--no-post-production-windows-canary',
      ],
      {
        stdout: () => {},
        stderr: () => {},
        rerunGitHubRunFailedJobs: async (options) => {
          reruns.push(options);
          return { id: 'rerun-production-deploy', status: 'success', seconds: 1 };
        },
        runStep: async (step) => {
          executedSteps.push(step.id);
          if (step.id === 'wait-production-deploy') {
            waitAttempts += 1;
            return waitAttempts === 1
              ? {
                  id: step.id,
                  status: 'failed',
                  seconds: 1,
                  githubRun: {
                    repo: 'balejosg/ClassroomPath',
                    runId: '12345',
                    workflow: 'Deploy',
                    status: 'completed',
                    conclusion: 'failure',
                    failedJobs: [{ name: 'Deploy to Production', conclusion: 'failure' }],
                  },
                  deployBrief: {
                    failureBoundary: { safeToRetry: 'after-cleanup' },
                    nextCommand: 'gh run rerun 12345 --failed --repo balejosg/ClassroomPath',
                  },
                }
              : {
                  id: step.id,
                  status: 'success',
                  seconds: 1,
                  githubRun: {
                    repo: 'balejosg/ClassroomPath',
                    runId: '12345',
                    workflow: 'Deploy',
                    status: 'completed',
                    conclusion: 'success',
                    failedJobs: [],
                  },
                };
          }
          return { id: step.id, status: 'success', seconds: 1 };
        },
      }
    );

    assert.equal(result.status, 0);
    assert.equal(waitAttempts, 2);
    assert.deepEqual(reruns, [{ repo: 'balejosg/ClassroomPath', runId: '12345' }]);
    assert.deepEqual(
      executedSteps.filter((id) => id === 'wait-production-deploy'),
      ['wait-production-deploy', 'wait-production-deploy']
    );
  });

  it('never reruns only failed jobs after rollback-production ran and stops with an explicit error', async () => {
    const reruns = [];
    const stderr = [];
    let waitAttempts = 0;

    const result = await runReleasePromoteCommand(
      [
        '--tag',
        'v0.0.0',
        '--execute',
        '--no-high-risk-windows',
        '--no-post-production-windows-canary',
      ],
      {
        stdout: () => {},
        stderr: (text) => stderr.push(text),
        rerunGitHubRunFailedJobs: async (options) => {
          reruns.push(options);
          return { id: 'rerun-production-deploy', status: 'success', seconds: 1 };
        },
        runStep: async (step) => {
          if (step.id === 'wait-production-deploy') {
            waitAttempts += 1;
            return {
              id: step.id,
              status: 'failed',
              seconds: 1,
              githubRun: {
                repo: 'balejosg/ClassroomPath',
                runId: '12345',
                workflow: 'Deploy',
                status: 'completed',
                conclusion: 'failure',
                jobs: [
                  { name: 'Windows Production Bootstrap Canary', conclusion: 'failure' },
                  { name: 'Roll Back Production', conclusion: 'success' },
                ],
                failedJobs: [
                  { name: 'Windows Production Bootstrap Canary', conclusion: 'failure' },
                ],
              },
              deployBrief: {
                failureBoundary: { safeToRetry: 'yes' },
                nextCommand: 'gh run rerun 12345 --failed --repo balejosg/ClassroomPath',
              },
            };
          }
          return { id: step.id, status: 'success', seconds: 1 };
        },
      }
    );

    assert.equal(result.status, 1);
    assert.equal(waitAttempts, 1);
    assert.deepEqual(reruns, []);
    assert.match(stderr.join(''), /Production was rolled back[\s\S]*full workflow rerun/);
  });

  it('still reruns failed jobs when rollback-production was skipped', async () => {
    const reruns = [];
    let waitAttempts = 0;

    const result = await runReleasePromoteCommand(
      [
        '--tag',
        'v0.0.0',
        '--execute',
        '--no-high-risk-windows',
        '--no-post-production-windows-canary',
      ],
      {
        stdout: () => {},
        stderr: () => {},
        rerunGitHubRunFailedJobs: async (options) => {
          reruns.push(options);
          return { id: 'rerun-production-deploy', status: 'success', seconds: 1 };
        },
        runStep: async (step) => {
          if (step.id === 'wait-production-deploy') {
            waitAttempts += 1;
            return {
              id: step.id,
              status: waitAttempts === 1 ? 'failed' : 'success',
              seconds: 1,
              githubRun: {
                repo: 'balejosg/ClassroomPath',
                runId: '12345',
                workflow: 'Deploy',
                status: 'completed',
                conclusion: waitAttempts === 1 ? 'failure' : 'success',
                jobs: [{ name: 'Roll Back Production', conclusion: 'skipped' }],
                failedJobs: [],
              },
              deployBrief: { failureBoundary: { safeToRetry: 'yes' } },
            };
          }
          return { id: step.id, status: 'success', seconds: 1 };
        },
      }
    );

    assert.equal(result.status, 0);
    assert.equal(reruns.length, 1);
  });

  it('parses actions-health stdout, runs deploy brief, and reruns retryable production deploys', async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), 'release-promote-actions-health-'));
    const executedSteps = [];
    const reruns = [];
    let waitAttempts = 0;

    const result = await runReleasePromoteCommand(
      [
        '--tag',
        'v0.0.0',
        '--execute',
        '--no-high-risk-windows',
        '--no-post-production-windows-canary',
      ],
      {
        transcriptRoot: outputRoot,
        stdout: () => {},
        stderr: () => {},
        rerunGitHubRunFailedJobs: async (options) => {
          reruns.push(options);
          return { id: 'rerun-production-deploy', status: 'success', seconds: 1 };
        },
        runStep: async (step) => {
          executedSteps.push({ id: step.id, command: formatCommand(step.command) });
          if (step.id === 'wait-production-deploy') {
            waitAttempts += 1;
            return waitAttempts === 1
              ? {
                  id: step.id,
                  status: 'failed',
                  seconds: 1,
                  stdout: [
                    'Found production deploy run: 24680',
                    JSON.stringify({
                      runId: '24680',
                      status: 'completed',
                      conclusion: 'failure',
                      state: 'corrupt',
                      recommendedAction: 'rerun-workflow',
                      url: 'https://github.com/balejosg/ClassroomPath/actions/runs/24680',
                    }),
                    '',
                  ].join('\n'),
                }
              : {
                  id: step.id,
                  status: 'success',
                  seconds: 1,
                  stdout: [
                    'Found production deploy run: 24680',
                    JSON.stringify({
                      runId: '24680',
                      status: 'completed',
                      conclusion: 'success',
                      state: 'healthy',
                      recommendedAction: 'none',
                      url: 'https://github.com/balejosg/ClassroomPath/actions/runs/24680',
                    }),
                    '',
                  ].join('\n'),
                };
          }
          if (step.id === 'build-production-deploy-brief') {
            return {
              id: step.id,
              status: 'success',
              seconds: 1,
              stdout: JSON.stringify({
                failureBoundary: { safeToRetry: 'after-cleanup' },
                nextCommand: 'gh run rerun 24680 --failed --repo balejosg/ClassroomPath',
              }),
            };
          }
          return { id: step.id, status: 'success', seconds: 1 };
        },
      }
    );

    assert.equal(result.status, 0);
    assert.deepEqual(reruns, [{ repo: 'balejosg/ClassroomPath', runId: '24680' }]);
    assert.match(
      executedSteps.find((step) => step.id === 'build-production-deploy-brief').command,
      /npm run ops:deploy-brief -- --run 24680 --tag v0\.0\.0 --output-dir/
    );

    const transcriptJson = JSON.parse(
      readFileSync(join(outputRoot, `rc-${RC_RUN_ID}`, 'release-promote-transcript.json'), 'utf8')
    );
    const deployWaitSteps = transcriptJson.steps.filter(
      (step) => step.id === 'wait-production-deploy'
    );
    assert.equal(deployWaitSteps[0].runId, '24680');
    assert.equal(deployWaitSteps[1].runId, '24680');
  });

  it('writes execute transcripts under the RC-specific release-promote directory', async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), 'release-promote-transcript-'));

    const result = await runReleasePromoteCommand(
      [
        '--tag',
        'v0.0.0',
        '--execute',
        '--no-high-risk-windows',
        '--no-post-production-windows-canary',
      ],
      {
        transcriptRoot: outputRoot,
        stdout: () => {},
        stderr: () => {},
        runStep: async (step) => ({
          id: step.id,
          status: 'success',
          seconds: 1,
          githubRun:
            step.id === 'wait-production-deploy'
              ? {
                  repo: 'balejosg/ClassroomPath',
                  runId: '777',
                  url: 'https://github.com/balejosg/ClassroomPath/actions/runs/777',
                  workflow: 'Deploy',
                  status: 'completed',
                  conclusion: 'success',
                  failedJobs: [],
                }
              : undefined,
        }),
      }
    );

    assert.equal(result.status, 0);
    const transcriptJson = JSON.parse(
      readFileSync(join(outputRoot, `rc-${RC_RUN_ID}`, 'release-promote-transcript.json'), 'utf8')
    );
    const transcriptMarkdown = readFileSync(
      join(outputRoot, `rc-${RC_RUN_ID}`, 'release-promote-transcript.md'),
      'utf8'
    );

    assert.equal(transcriptJson.tag, 'v0.0.0');
    assert.equal(transcriptJson.rcRunId, RC_RUN_ID);
    assert.equal(transcriptJson.status, 'success');
    assert.equal(
      transcriptJson.steps.find((step) => step.id === 'wait-production-deploy').runId,
      '777'
    );
    assert.match(transcriptMarkdown, /# Release Promote Transcript: v0\.0\.0/);
    assert.match(transcriptMarkdown, /\| wait-production-deploy \| success \|/);
  });

  it('omits the post-production canary command in dry-run mode only with opt-out', async () => {
    let stdout = '';

    const result = await runReleasePromoteCommand(
      ['--tag', 'v0.0.0', '--dry-run', '--no-post-production-windows-canary'],
      {
        stdout: (value) => {
          stdout += value;
        },
        stderr: () => {},
        runStep: async () => {
          throw new Error('dry-run must not execute steps');
        },
      }
    );

    assert.equal(result.status, 0);
    assert.doesNotMatch(
      stdout,
      /npm run diagnostics:windows-ajax:direct -- --environment production --confirm-production --artifact-dir \.opencode\/tmp\/postproduction-windows-ajax\/rc-34124312483/
    );
  });

  it('fails and persists failure when the post-production canary exits 0 with a skip marker', async () => {
    let stdout = '';
    let stderr = '';
    const persisted: Array<{ stepId: string; status: string }> = [];

    const result = await runReleasePromoteCommand(
      [
        '--tag',
        'v0.0.0',
        '--execute',
        '--no-high-risk-windows',
        '--post-production-windows-canary',
      ],
      {
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
        transcriptRoot: mkdtempSync(join(tmpdir(), 'release-canary-skipped-')),
        writeStepState: (value) => {
          persisted.push(value);
        },
        runStep: async (step) => ({
          id: step.id,
          status: 'success',
          seconds: 1,
          stdout:
            step.id === 'run-post-production-windows-canary'
              ? 'POST_PRODUCTION_WINDOWS_CANARY_SKIPPED=token-absent\n'
              : '',
          stderr: '',
        }),
      }
    );

    assert.equal(result.status, 1);
    assert.equal(persisted.at(-1)?.stepId, 'run-post-production-windows-canary');
    assert.equal(persisted.at(-1)?.status, 'failed');
    assert.equal(result.results.at(-1)?.status, 'failed');
    assert.match(stderr, /Post-production Windows canary was skipped/);
    assert.doesNotMatch(stdout, /==> report-residual-actions-runs/);
    assert.doesNotMatch(stdout, /production Windows canaries cover it/);
  });

  it('rejects missing tag before building a plan', async () => {
    let stderr = '';
    const result = await runReleasePromoteCommand(['--dry-run'], {
      stdout: () => {},
      stderr: (value) => {
        stderr += value;
      },
    });

    assert.equal(result.status, 2);
    assert.match(stderr, /--tag is required/);
  });

  it('runs a step and reports status with elapsed seconds', async () => {
    const result = await runStep({
      id: 'sample',
      command: [process.execPath, '-e', 'process.exit(0)'],
    });

    assert.equal(result.id, 'sample');
    assert.equal(result.status, 'success');
    assert.equal(typeof result.seconds, 'number');
  });

  it('summarizes GitHub Actions run status and failed jobs without watch noise', async () => {
    const summary = await monitorGitHubRun({
      repo: 'balejosg/ClassroomPath',
      runId: '123',
      execFile: async (file, args) => {
        assert.equal(file, 'gh');
        assert.deepEqual(args.slice(0, 4), ['run', 'view', '123', '--repo']);
        return {
          stdout: JSON.stringify({
            workflowName: 'Deploy',
            status: 'completed',
            conclusion: 'failure',
            url: 'https://github.com/balejosg/ClassroomPath/actions/runs/123',
            jobs: [
              { name: 'Deploy to Production', status: 'completed', conclusion: 'success' },
              { name: 'Release Evidence', status: 'completed', conclusion: 'failure' },
            ],
          }),
        };
      },
    });

    assert.equal(summary.status, 'completed');
    assert.equal(summary.conclusion, 'failure');
    assert.deepEqual(summary.failedJobs, [
      { name: 'Release Evidence', status: 'completed', conclusion: 'failure' },
    ]);
    assert.equal(
      summarizeGitHubRunMonitor(summary),
      'GitHub Actions run 123: Deploy status=completed conclusion=failure failed_jobs=Release Evidence:failure https://github.com/balejosg/ClassroomPath/actions/runs/123'
    );
  });
});

describe('deploy-staging exact-release skip', () => {
  function runDeployStagingStep({
    probeExitCode,
    forceStagingDeploy = false,
    activeGitHubRun = '',
  }: {
    probeExitCode: number;
    forceStagingDeploy?: boolean;
    activeGitHubRun?: string;
  }) {
    const root = mkdtempSync(join(tmpdir(), 'release-orchestration-deploy-skip-'));
    const plan = buildPromotionPlan({
      rcRunId: '123',
      tag: 'v1.2.301',
      highRiskWindows: true,
      forceStagingDeploy,
      transcriptRoot: root,
    });
    mkdirSync(plan.releaseBundleStateDir, { recursive: true });
    writeFileSync(
      plan.releaseBundleStateFile,
      [
        `STAGING_RELEASE_ID=${'b'.repeat(64)}`,
        `STAGING_CLASSROOMPATH_SHA=${'a'.repeat(40)}`,
        `STAGING_OPENPATH_SHA=${'c'.repeat(40)}`,
        `STAGING_OPENPATH_CONTRACT_SHA256=${'d'.repeat(64)}`,
        'STAGING_RELEASE_RUN_ID=123',
        '',
      ].join('\n')
    );
    const binDir = join(root, 'bin');
    mkdirSync(binDir);
    const npmLog = join(root, 'npm.log');
    writeFileSync(
      join(binDir, 'npm'),
      [
        '#!/usr/bin/env bash',
        `printf '%s\\n' "$*" >> ${JSON.stringify(npmLog)}`,
        'case "$*" in',
        `  *verify:staging-exact*) exit ${String(probeExitCode)} ;;`,
        '  *) exit 0 ;;',
        'esac',
        '',
      ].join('\n')
    );
    chmodSync(join(binDir, 'npm'), 0o755);
    writeFileSync(join(binDir, 'gh'), `#!/usr/bin/env bash\necho '${activeGitHubRun}'\n`);
    chmodSync(join(binDir, 'gh'), 0o755);

    const deployStep = plan.steps.find((step) => step.id === 'deploy-staging');
    assert.ok(deployStep?.command);
    // Run the step script without a login shell so the stub npm on PATH wins.
    const result = spawnSync('bash', ['-c', String(deployStep.command[2])], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        STAGING_GHCR_TOKEN: 'test-token',
        // Behave like the operator workstation also when this suite runs in CI.
        GITHUB_ACTIONS: '',
      },
    });
    let npmCalls: string[] = [];
    try {
      npmCalls = readFileSync(npmLog, 'utf8').trim().split('\n').filter(Boolean);
    } catch {
      npmCalls = [];
    }
    return { result, npmCalls };
  }

  it('refuses to deploy staging while a GitHub workflow is deploying it', () => {
    for (const forceStagingDeploy of [false, true]) {
      const { result, npmCalls } = runDeployStagingStep({
        probeExitCode: 1,
        forceStagingDeploy,
        activeGitHubRun: '987',
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /GitHub is deploying staging .*run 987/u);
      assert.ok(npmCalls.every((call) => !call.includes('deploy:staging')));
    }
  });

  it('skips the redeploy when staging already holds the exact verified Release Bundle', () => {
    const { result, npmCalls } = runDeployStagingStep({ probeExitCode: 0 });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /STAGING_DEPLOY_SKIPPED=exact-release-already-verified/);
    assert.equal(npmCalls.length, 1);
    assert.match(
      npmCalls[0],
      /run --silent verify:staging-exact -- --staging-only --rc-run-id 123/
    );
    assert.match(npmCalls[0], new RegExp(`--candidate-sha ${'a'.repeat(40)}`));
    assert.match(npmCalls[0], new RegExp(`--release-id ${'b'.repeat(64)}`));
    assert.equal(
      npmCalls.some((call) => call.includes('deploy:staging')),
      false
    );
  });

  it('deploys when staging does not hold the exact verified Release Bundle', () => {
    const { result, npmCalls } = runDeployStagingStep({ probeExitCode: 1 });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /does not hold the exact verified Release Bundle; deploying/);
    assert.equal(npmCalls.length, 2);
    assert.match(npmCalls[1], /run deploy:staging -- --rc-run-id 123/);
  });

  it('propagates a failed deploy after the probe misses', () => {
    const plan = buildPromotionPlan({ rcRunId: '123', tag: 'v1.2.301', highRiskWindows: true });
    const script = String(plan.steps.find((step) => step.id === 'deploy-staging')?.command?.[2]);
    const result = spawnSync(
      'bash',
      [
        '-c',
        script
          .replace(/^test -s [^&]+&& set -a && \. [^&]+&& set \+a/u, 'true')
          .replace(/npm run --silent verify:staging-exact[^;]*;/u, 'false;')
          .replace(
            /source scripts\/lib\/staging-ghcr-auth\.sh && resolve_staging_ghcr_auth && npm run deploy:staging[^;]*;/u,
            '(exit 7);'
          ),
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          // Skips the live GitHub query; its refusal has its own test above.
          GITHUB_ACTIONS: 'true',
          STAGING_RELEASE_ID: 'r',
          STAGING_RELEASE_RUN_ID: '123',
          STAGING_CLASSROOMPATH_SHA: 'a',
          STAGING_OPENPATH_SHA: 'c',
          STAGING_OPENPATH_CONTRACT_SHA256: 'd',
        },
      }
    );
    assert.equal(result.status, 7);
  });

  it('always redeploys with forceStagingDeploy', () => {
    const { result, npmCalls } = runDeployStagingStep({
      probeExitCode: 0,
      forceStagingDeploy: true,
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(npmCalls.length, 1);
    assert.match(npmCalls[0], /run deploy:staging -- --rc-run-id 123/);
  });
});
