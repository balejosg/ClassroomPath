import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';

import { runReleasePromoteCommand } from '../scripts/release-promote.mjs';
import {
  findWorkflowJob,
  findWorkflowStepByName,
  readProjectText,
  readProjectWorkflow,
  type WorkflowDefinition,
} from './helpers/ops-contracts.ts';

const temporaryRoots: string[] = [];

function makeTempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'production-promotion-workflow-'));
  temporaryRoots.push(root);
  return root;
}

function writeRequiredArtifact(dir: string): void {
  mkdirSync(join(dir, 'bundle'), { recursive: true });
  writeFileSync(join(dir, 'state.json'), '{}\n', 'utf8');
  writeFileSync(join(dir, 'bundle', 'staging-release.env'), 'STAGING_RELEASE_RUN_ID=123\n');
  writeFileSync(join(dir, 'staging-current-images.env'), 'APP_SHA=abc\n');
  writeFileSync(join(dir, 'staging-verification.env'), 'STAGING_VERIFICATION_STATE=success\n');
}

function jobContainsSecret(job: unknown, secretName: string): boolean {
  return JSON.stringify(job).includes(secretName);
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('production promotion workflow separation', () => {
  const workflow = readProjectWorkflow('.github/workflows/promote-current-staging-candidate.yml');
  const workflowText = readProjectText('.github/workflows/promote-current-staging-candidate.yml');
  const jobs = workflow.jobs ?? {};

  test('only the approval-gated tag job carries the production tag deploy key', () => {
    const keyJobs = Object.entries(jobs)
      .filter(([, job]) => jobContainsSecret(job, 'secrets.PRODUCTION_TAG_DEPLOY_KEY'))
      .map(([name]) => name);
    assert.deepEqual(keyJobs, ['tag-production']);
    assert.equal((workflowText.match(/secrets\.PRODUCTION_TAG_DEPLOY_KEY/g) ?? []).length, 1);

    const tagJob = findWorkflowJob(workflow, 'tag-production');
    assert.equal((tagJob as { environment?: string }).environment, 'production-promotion');
    const pushStep = findWorkflowStepByName(tagJob, 'Create production tag');
    assert.equal(
      pushStep.env?.PRODUCTION_TAG_DEPLOY_KEY,
      '${{ secrets.PRODUCTION_TAG_DEPLOY_KEY }}'
    );
    for (const step of tagJob.steps ?? []) {
      if (step.name === pushStep.name) continue;
      assert.ok(
        !JSON.stringify(step).includes('PRODUCTION_TAG_DEPLOY_KEY'),
        `${String(step.name)} must not receive the tag deploy key`
      );
    }

    const labJobs = Object.entries(jobs)
      .filter(([, job]) => {
        const runsOn = Array.isArray(job['runs-on']) ? job['runs-on'] : [job['runs-on']];
        return runsOn.includes('self-hosted');
      })
      .map(([name]) => name);
    assert.deepEqual(labJobs, ['run-promotion-gates']);
    assert.ok(!jobContainsSecret(labJobs[0] && jobs[labJobs[0]], 'PRODUCTION_TAG_DEPLOY_KEY'));
    assert.ok(!jobContainsSecret(labJobs[0] && jobs[labJobs[0]], 'CLASSROOMPATH_PROMOTION_APP'));
  });

  test('the promotion workflow no longer uses the signing app while other workflows keep it', () => {
    assert.doesNotMatch(workflowText, /CLASSROOMPATH_PROMOTION_APP/u);
    assert.doesNotMatch(workflowText, /actions\/create-github-app-token/u);
    assert.doesNotMatch(workflowText, /PROMOTION_TAG_PUSH_TOKEN/u);
    for (const fileName of ['sync-openpath.yml', 'release-candidate-images.yml']) {
      const text = readProjectText(`.github/workflows/${fileName}`);
      assert.match(text, /CLASSROOMPATH_PROMOTION_APP_CLIENT_ID/u, fileName);
      assert.match(text, /CLASSROOMPATH_PROMOTION_APP_PRIVATE_KEY/u, fileName);
    }
  });

  test('jobs outside the lab download the sanitized state only under RUNNER_TEMP', () => {
    const labJob = findWorkflowJob(workflow, 'run-promotion-gates');
    const labUpload = findWorkflowStepByName(labJob, 'Upload promotion state');
    assert.equal(labUpload.with?.name, 'promotion-state');
    assert.match(String(labUpload.with?.path), /\/state\.json$/u);
    assert.ok(
      !String(labUpload.with?.path).includes('rc-${{ inputs.rc_run_id }}'),
      'the lab upload must be only the sanitized state.json, not the orchestrator directory'
    );

    for (const [jobName, job] of Object.entries(jobs)) {
      const steps = job.steps ?? [];
      const downloads = steps.filter((step) =>
        String(step.uses ?? '').startsWith('actions/download-artifact@')
      );
      for (const step of downloads) {
        const path = String(step.with?.path ?? '');
        assert.ok(
          !path.includes('.opencode/tmp'),
          `${jobName} must not download a lab artifact into .opencode/tmp`
        );
        if (jobName !== 'run-promotion-gates') {
          assert.equal(path, '${{ runner.temp }}/lab-promotion-state', jobName);
          assert.equal(step.with?.name, 'promotion-state', jobName);
        }
      }
      if (['describe-promotion', 'tag-production', 'verify-production'].includes(jobName)) {
        assert.ok(
          steps.some((step) =>
            String(step.run ?? '').includes('scripts/prepare-promotion-state.mjs')
          ),
          `${jobName} must prepare and validate the orchestrator state with the shared script`
        );
      }
    }
    assert.ok(!workflowText.includes('verify-promotion-state.mjs'));
    assert.ok(!workflowText.includes('check-promotion-artifact.mjs'));
  });

  test('tag-production separates staging recheck from the key-gated tag push', () => {
    const tagJob = findWorkflowJob(workflow, 'tag-production');
    const steps = tagJob.steps ?? [];
    const recheck = steps.find((step) =>
      String(step.run ?? '').includes('--only verify-staging-exact')
    );
    const push = steps.find((step) => String(step.run ?? '').includes('--only tag-production'));
    assert.ok(recheck, 'tag-production must repeat verify-staging-exact');
    assert.ok(push, 'tag-production must create the tag');
    assert.ok(!String(recheck.run).includes('--only tag-production'));
    assert.ok(!String(push.run).includes('--only verify-staging-exact'));
    assert.ok(!JSON.stringify(recheck).includes('PRODUCTION_TAG_DEPLOY_KEY'));
    assert.equal(push.env?.PRODUCTION_TAG_DEPLOY_KEY, '${{ secrets.PRODUCTION_TAG_DEPLOY_KEY }}');
    assert.equal((workflowText.match(/secrets\.PRODUCTION_TAG_DEPLOY_KEY/g) ?? []).length, 1);
  });

  test('tag-production disables setup-node cache, ubuntu jobs omit Ensure GitHub CLI, and ports use secrets with 22 fallback', () => {
    const tagJob = findWorkflowJob(workflow, 'tag-production');
    const verifyJob = findWorkflowJob(workflow, 'verify-production');
    const describeJob = findWorkflowJob(workflow, 'describe-promotion');
    assert.equal(
      (tagJob.steps ?? []).find((step) => step.uses === './.github/actions/setup-node')?.with?.[
        'enable-cache'
      ],
      'false'
    );
    for (const job of [tagJob, verifyJob]) {
      assert.equal(
        (job.steps ?? []).some((step) => step.name === 'Ensure GitHub CLI'),
        false
      );
      assert.equal(job.outputs, undefined);
    }
    assert.equal(
      JSON.stringify(tagJob).includes('vars.STAGING_DEPLOY_PORT'),
      false,
      'tag-production must read the staging port from secrets because the vars do not exist'
    );
    assert.equal(JSON.stringify(tagJob).includes('secrets.STAGING_DEPLOY_PORT'), true);
    assert.equal(JSON.stringify(verifyJob).includes('vars.DEPLOY_PORT'), false);
    assert.equal(JSON.stringify(verifyJob).includes('secrets.DEPLOY_PORT'), true);
    assert.match(
      String(
        tagJob.steps?.find((step) => String(step.run ?? '').includes('STAGING_PORT=${'))?.run ?? ''
      ),
      /:-22/u
    );
    assert.match(
      String(
        verifyJob.steps?.find((step) => String(step.run ?? '').includes('DEPLOY_PORT=${'))?.run ??
          ''
      ),
      /:-22/u
    );

    assert.deepEqual((describeJob as { permissions?: Record<string, string> }).permissions, {
      actions: 'read',
      contents: 'read',
      packages: 'read',
    });
    assert.deepEqual((verifyJob as { permissions?: Record<string, string> }).permissions, {
      actions: 'read',
      contents: 'read',
      packages: 'read',
    });
    assert.equal(
      (findWorkflowJob(workflow, 'after-promotion') as { permissions?: Record<string, string> })
        .permissions?.actions,
      'write'
    );
  });

  test('dry_run never reaches describe-promotion or any later job', () => {
    for (const jobName of [
      'describe-promotion',
      'tag-production',
      'verify-production',
      'after-promotion',
    ]) {
      const job = findWorkflowJob(workflow, jobName);
      assert.match(String(job.if ?? ''), /!inputs\.dry_run/u, jobName);
    }
    const gatesJob = findWorkflowJob(workflow, 'run-promotion-gates');
    const upload = findWorkflowStepByName(gatesJob, 'Upload promotion state');
    assert.match(String(upload.if), /!inputs\.dry_run/u);
    assert.match(
      String(findWorkflowStepByName(gatesJob, 'Check the candidate and print the plan').run),
      /--dry-run/u
    );
  });

  test('the approval rehearsal workflow reuses the shared push function with a dry run', () => {
    const rehearsalPath = '.github/workflows/production-approval-rehearsal.yml';
    const rehearsalText = readProjectText(rehearsalPath);
    const rehearsal = readProjectWorkflow(rehearsalPath) as WorkflowDefinition;
    assert.ok(rehearsal.on?.workflow_dispatch);
    assert.deepEqual(
      Object.keys(rehearsal.on ?? {}),
      ['workflow_dispatch'],
      'rehearsal must be manual only'
    );
    assert.deepEqual(rehearsal.permissions, { contents: 'read' });
    const entries = Object.entries(rehearsal.jobs ?? {});
    assert.equal(entries.length, 1);
    const [jobName, job] = entries[0];
    assert.equal((job as { environment?: string }).environment, 'production-promotion');
    assert.deepEqual(job['runs-on'], 'ubuntu-latest');

    const pushStep = (job.steps ?? []).find((step) =>
      String(step.run ?? '').includes('production_tag_push_remote')
    );
    assert.ok(pushStep, `${jobName} must call the shared production tag push function`);
    assert.equal(
      pushStep.env?.PRODUCTION_TAG_DEPLOY_KEY,
      '${{ secrets.PRODUCTION_TAG_DEPLOY_KEY }}'
    );
    const run = String(pushStep.run ?? '');
    assert.match(run, /scripts\/lib\/production-tag-push\.sh/u);
    assert.match(run, /production_tag_push_remote production-approval-rehearsal/u);
    assert.match(run, /--dry-run/u);
    assert.match(run, /\$RUNNER_TEMP\/production-tag-deploy-key/u);
    assert.match(run, /chmod 600 "\$key_file"/u);
    assert.match(run, /trap 'rm -f "\$key_file"' EXIT/u);
    assert.match(run, /unset PRODUCTION_TAG_DEPLOY_KEY/u);
    assert.doesNotMatch(rehearsalText, /git tag/u);
    assert.doesNotMatch(rehearsalText, /PROMOTION_TAG_PUSH_TOKEN/u);
    assert.doesNotMatch(rehearsalText, /CLASSROOMPATH_PROMOTION_APP/u);
    assert.equal((rehearsalText.match(/secrets\.PRODUCTION_TAG_DEPLOY_KEY/g) ?? []).length, 1);
    const cleanup = findWorkflowStepByName(job, 'Remove production tag deploy key');
    assert.equal(cleanup.if, 'always()');
    assert.match(String(cleanup.run), /rm -f "\$RUNNER_TEMP\/production-tag-deploy-key"/u);
  });
});

describe('promotion state and artifact guards', () => {
  test('orchestrator rejects --only tag-production when one gate is missing from state', async () => {
    const root = makeTempRoot();
    const stateDir = join(root, 'rc-123');
    mkdirSync(stateDir, { recursive: true });
    const success = { status: 'success', seconds: 1 };
    writeFileSync(
      join(stateDir, 'state.json'),
      JSON.stringify({
        tag: 'v1.2.301',
        startedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        steps: {
          'verify-clean-repos': success,
          'verify-fleet-soak': success,
          'verify-staging-exact': success,
          'verify-candidate-tooling': success,
          'production-readiness': success,
          'release-preflight': { status: 'failed', seconds: 1 },
        },
      })
    );

    let stderr = '';
    const result = await runReleasePromoteCommand(
      ['--rc-run-id', '123', '--tag', 'v1.2.301', '--execute', '--only', 'tag-production'],
      {
        transcriptRoot: root,
        stdout: () => {},
        stderr: (value: string) => {
          stderr += value;
        },
        writeStepState: () => {},
        runStep: async () => {
          throw new Error('no step may run when the gate guard rejects the selection');
        },
      }
    );

    assert.equal(result.status, 2);
    assert.match(stderr, /Refusing to skip un-passed promotion gate/u);
    assert.match(stderr, /release-preflight/u);
  });
});

test('after-promotion uses the shared result decision script', () => {
  const workflow = readProjectWorkflow('.github/workflows/promote-current-staging-candidate.yml');
  const reportStep = findWorkflowStepByName(
    findWorkflowJob(workflow, 'after-promotion'),
    'Report the result on Telegram'
  );
  assert.match(String(reportStep.run ?? ''), /scripts\/promotion-result\.mjs/u);
});
