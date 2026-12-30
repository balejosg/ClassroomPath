/**
 * Deployment Docker Tool Tests
 *
 * Contracts for deploy-time helper containers used by staging and production.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentFilePath = fileURLToPath(import.meta.url);
const testDir = dirname(currentFilePath);
const projectRoot = resolve(testDir, '..');

void describe('Deploy Docker Tool Helpers', () => {
  const deployImagesHelperPath = resolve(projectRoot, 'scripts/lib/deploy-images.sh');
  const migrationsScriptPath = resolve(projectRoot, 'scripts/run-migrations-docker.sh');
  const validationScriptPath = resolve(projectRoot, 'scripts/validate-runtime-config-docker.sh');
  const emailCheckScriptPath = resolve(projectRoot, 'scripts/check-email-delivery-docker.sh');
  const smokeScriptPath = resolve(projectRoot, 'scripts/run-smoke-in-verifier.sh');
  const smokeTestPath = resolve(projectRoot, 'tests/smoke.test.ts');
  const deploymentTestPath = resolve(projectRoot, 'tests/deployment.test.ts');

  void test('dockerized runtime validation executes the TypeScript runtime contract check', () => {
    const content = readFileSync(validationScriptPath, 'utf-8');
    const helperContent = readFileSync(deployImagesHelperPath, 'utf-8');

    assert.ok(
      content.includes('docker_run_node_tool_with_verifier_fallback') &&
        content.includes('"api/scripts/validate-runtime-config.ts"'),
      'validate-runtime-config-docker.sh should execute the runtime config validation entrypoint through the shared helper'
    );
    assert.ok(
      helperContent.includes(
        'npm ci --silent -w @classroompath/api && npm run build --workspace=@openpath/shared'
      ),
      'shared Docker tool helper should install the ClassroomPath API workspace and build the shared package before validating'
    );
  });

  function pullWithFakeDocker(pullErrors: string[]): { status: number | null; pulls: number } {
    const root = mkdtempSync(join(tmpdir(), 'cp-docker-pull-'));
    try {
      const callsFile = join(root, 'pulls');
      writeFileSync(callsFile, '');
      pullErrors.forEach((message, index) => {
        writeFileSync(join(root, `error-${String(index + 1)}`), `${message}\n`);
      });
      const docker = join(root, 'docker');
      writeFileSync(
        docker,
        `#!/usr/bin/env bash
[ "$1" = pull ] || exit 1
echo pull >> "${callsFile}"
error_file="${root}/error-$(wc -l < "${callsFile}" | tr -d ' ')"
[ -f "$error_file" ] || exit 0
cat "$error_file" >&2
exit 1
`
      );
      chmodSync(docker, 0o755);
      const result = spawnSync(
        'bash',
        [
          '-c',
          'set -euo pipefail; source scripts/lib/common.sh; source scripts/lib/deploy-images.sh; docker_require_image registry.test/image:1 "test image"',
        ],
        {
          cwd: projectRoot,
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${root}:${process.env.PATH ?? ''}`,
            CLASSROOMPATH_IMAGE_PULL_RETRY_SECONDS: '0',
          },
        }
      );
      const pulls = readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).length;
      return { status: result.status, pulls };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  void test('an image download that the registry cuts off is tried again', () => {
    const cutOff = 'failed to copy: httpReadSeeker: failed open: connection reset by peer';
    assert.deepEqual(pullWithFakeDocker([cutOff, cutOff]), { status: 0, pulls: 3 });
    assert.deepEqual(pullWithFakeDocker([cutOff, cutOff, cutOff]), { status: 1, pulls: 3 });
  });

  void test('an image download that cannot work is tried once', () => {
    for (const message of [
      'write /var/lib/docker/tmp/layer: no space left on device',
      'Error response from daemon: manifest unknown',
      'Error response from daemon: Head "https://registry.test/v2/image": denied',
    ]) {
      assert.deepEqual(pullWithFakeDocker([message]), { status: 1, pulls: 1 }, message);
    }
  });

  void test('staging source-build deploys forward the Windows offline template pins', () => {
    const localRuntimeHelperPath = resolve(
      projectRoot,
      'scripts/lib/staging-deploy-local-runtime.sh'
    );
    const localRuntimeHelper = readFileSync(localRuntimeHelperPath, 'utf-8');
    for (const name of [
      'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION',
      'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT',
      'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG',
      'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256',
    ]) {
      assert.ok(
        localRuntimeHelper.includes(`remote_assignment ${name}`),
        `staging local runtime helper must forward ${name} to the remote deploy`
      );
    }
  });

  void test('staging deploy reuses the release verifier image for remote runtime validation', () => {
    const localDeployScriptPath = resolve(projectRoot, 'scripts/deploy-staging-local.sh');
    const localRuntimeHelperPath = resolve(
      projectRoot,
      'scripts/lib/staging-deploy-local-runtime.sh'
    );
    const localReleaseHelperPath = resolve(
      projectRoot,
      'scripts/lib/staging-deploy-local-release.sh'
    );
    const remoteDeployScriptPath = resolve(projectRoot, 'scripts/deploy-staging-remote.sh');

    const localDeploy = readFileSync(localDeployScriptPath, 'utf-8');
    const localRuntimeHelper = readFileSync(localRuntimeHelperPath, 'utf-8');
    const localReleaseHelper = readFileSync(localReleaseHelperPath, 'utf-8');
    const remoteDeploy = readFileSync(remoteDeployScriptPath, 'utf-8');
    const validationScript = readFileSync(validationScriptPath, 'utf-8');

    assert.ok(
      localDeploy.includes('source "$SCRIPT_DIR/lib/staging-deploy-local-runtime.sh"') &&
        localDeploy.includes('source "$SCRIPT_DIR/lib/staging-deploy-local-release.sh"') &&
        localReleaseHelper.includes(
          'export_release_manifest_runtime_env "$STAGING_RELEASE_MANIFEST_FILE"'
        ) &&
        localRuntimeHelper.includes(
          'remote_assignment STAGING_RELEASE_MANIFEST_B64 "$STAGING_RELEASE_MANIFEST_B64"'
        ) &&
        localRuntimeHelper.includes(
          'remote_assignment STAGING_DEPLOY_PAYLOAD_B64 "$STAGING_DEPLOY_PAYLOAD_B64"'
        ),
      'staging local runtime helper should expose the release manifest locally and forward the shared release manifest and deploy payload to the remote staging deploy'
    );
    assert.ok(
      remoteDeploy.includes('CLASSROOMPATH_VERIFIER_IMAGE="${CLASSROOMPATH_VERIFIER_IMAGE:-}"') &&
        remoteDeploy.includes('bash scripts/validate-runtime-config-docker.sh'),
      'deploy-staging-remote.sh should reuse the staged verifier image during runtime validation'
    );
    assert.ok(
      validationScript.includes('docker_run_node_tool_with_verifier_fallback') &&
        !validationScript.includes('if [ -n "${CLASSROOMPATH_VERIFIER_IMAGE:-}" ]; then'),
      'validate-runtime-config-docker.sh should delegate verifier image fallback to the shared helper'
    );
  });

  void test('workspace migration containers resolve host.docker.internal like the prebuilt runner', () => {
    const migrationsContent = readFileSync(migrationsScriptPath, 'utf-8');
    const addHostCount =
      migrationsContent.match(/--add-host host\.docker\.internal:host-gateway/g)?.length ?? 0;
    assert.equal(
      addHostCount,
      4,
      'every docker run in run-migrations-docker.sh (prebuilt runner, ClassroomPath workspace, OpenPath workspace, data tasks) must map host.docker.internal'
    );
  });

  void test('deploy shell helpers centralize tool-image resolution for migrations, validation, email, and smoke', () => {
    const helperContent = readFileSync(deployImagesHelperPath, 'utf-8');
    const migrationsContent = readFileSync(migrationsScriptPath, 'utf-8');
    const validationContent = readFileSync(validationScriptPath, 'utf-8');
    const emailContent = readFileSync(emailCheckScriptPath, 'utf-8');
    const smokeContent = readFileSync(smokeScriptPath, 'utf-8');
    const stagingGatesContent = readFileSync(
      resolve(projectRoot, 'scripts/lib/staging-gates.sh'),
      'utf-8'
    );

    assert.ok(existsSync(deployImagesHelperPath), 'scripts/lib/deploy-images.sh should exist');
    assert.ok(
      helperContent.includes('docker_require_image()') &&
        helperContent.includes('docker_select_image_with_fallback()') &&
        helperContent.includes('docker_run_node_tool_with_verifier_fallback()') &&
        helperContent.includes('no space left on device'),
      'deploy image helper should centralize required-image logic, fallback selection, verifier execution, and actionable disk-space diagnostics'
    );
    assert.ok(
      migrationsContent.includes('source "$SCRIPT_DIR/lib/deploy-images.sh"'),
      'run-migrations-docker.sh should source the shared deploy-images helper'
    );
    assert.ok(
      validationContent.includes('source "$SCRIPT_DIR/lib/deploy-images.sh"') &&
        validationContent.includes('docker_run_node_tool_with_verifier_fallback'),
      'validate-runtime-config-docker.sh should source and use the shared deploy-images helper'
    );
    assert.ok(
      emailContent.includes('source "$SCRIPT_DIR/lib/deploy-images.sh"') &&
        emailContent.includes('docker_run_node_tool_with_verifier_fallback') &&
        emailContent.includes('CP_EMAIL_PREFLIGHT_ALLOW_DAILY_QUOTA=%s') &&
        emailContent.includes('CP_EMAIL_PREFLIGHT_MODE=%s') &&
        emailContent.includes('"code":"skipped-low-risk"') &&
        emailContent.includes('"$EMAIL_CHECK_ENV_FILE"'),
      'check-email-delivery-docker.sh should source and use the shared deploy-images helper while preserving deploy policy env only for email checks'
    );
    assert.ok(
      smokeContent.includes('source "$SCRIPT_DIR/lib/deploy-images.sh"'),
      'run-smoke-in-verifier.sh should source the shared deploy-images helper'
    );
    assert.ok(
      stagingGatesContent.includes('bash scripts/run-smoke-in-verifier.sh'),
      'staging smoke gates should use the release verifier image when it is available instead of requiring Playwright browsers on the runner'
    );
    assert.ok(
      smokeContent.includes('-e SMOKE_SKIP_CORS') &&
        smokeContent.includes('-e SMOKE_ALLOW_MUTATIONS') &&
        smokeContent.includes('-e SMOKE_TEST_RESOLVED_ADDRESS'),
      'dockerized smoke should preserve staging smoke environment knobs'
    );
  });

  void test('browser smoke predicates avoid tsx helper injection in the verifier image', () => {
    const content = readFileSync(smokeTestPath, 'utf-8');

    assert.ok(
      content.includes('waitForLoginGoogleControlState') &&
        content.includes('const stateHandle = await page.waitForFunction(') &&
        content.includes('return state.googleVisible || state.retryVisible ? state : false') &&
        !content.includes('const isVisible = (element: Element | null): boolean =>') &&
        !content.includes('LOGIN_GOOGLE_CONTROL_VISIBLE_PREDICATE') &&
        !content.includes('LOGIN_GOOGLE_CONTROL_STATE_EXPRESSION'),
      'browser smoke predicates should avoid string eval and nested TypeScript closures that can serialize tsx helper calls like __name into Playwright'
    );
  });

  void test('deployment.test.ts does not own Docker tool helper contracts', () => {
    const content = readFileSync(deploymentTestPath, 'utf-8');

    assert.ok(
      !content.includes(
        'dockerized runtime validation executes the TypeScript runtime contract check'
      ) && !content.includes('deploy shell helpers centralize tool-image resolution'),
      'Docker tool helper contracts should live in deployment-docker-tools.test.ts'
    );
  });
});
