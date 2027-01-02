import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { cleanupClientCanary } from '../scripts/cleanup-client-canary.mjs';
import { classifyReleaseCandidateComponents } from '../scripts/lib/release-candidate-components.mjs';
import {
  resolveRegressionPlan,
  summarizeVerificationDomains,
} from '../scripts/lib/verification-catalog.mjs';
import { readProjectText, readProjectWorkflow } from './helpers/ops-contracts.ts';

const currentFilePath = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFilePath), '..');

interface CapturedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
  body: string;
}

async function startHttpServer(
  handler: (req: CapturedRequest, res: ServerResponse) => void
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const requests: CapturedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const captured: CapturedRequest = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(captured);
      handler(captured, res);
    });
  });
  server.listen(0, '127.0.0.1');
  await new Promise<void>((resolveListen) => server.once('listening', () => resolveListen()));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) =>
        server.close((error) => (error ? rejectClose(error) : resolveClose()))
      ),
  };
}

describe('cleanup-client-canary helper', () => {
  test('skips without a target and makes no request', async () => {
    let called = false;
    const result = await cleanupClientCanary({
      apiUrl: 'http://127.0.0.1:1',
      adminToken: 'token',
      organizationId: '   ',
      email: '',
      fetchImpl: (async () => {
        called = true;
        throw new Error('should not be called');
      }) as unknown as typeof fetch,
    });

    assert.deepEqual(result, { status: 'skipped', reason: 'no_target' });
    assert.equal(called, false);
  });

  test('skips missing tokens in best effort mode and fails closed otherwise', async () => {
    const previous = process.env.CLIENT_CANARY_CLEANUP_BEST_EFFORT;
    delete process.env.CLIENT_CANARY_CLEANUP_BEST_EFFORT;
    try {
      await assert.rejects(
        cleanupClientCanary({
          apiUrl: 'http://127.0.0.1:1',
          adminToken: '',
          email: 'canary@test.local',
        }),
        /admin_token|admin token/i
      );

      const skippedWithFlag = await cleanupClientCanary({
        apiUrl: 'http://127.0.0.1:1',
        adminToken: '',
        email: 'canary@test.local',
        allowNotImplemented: true,
      });
      assert.deepEqual(skippedWithFlag, { status: 'skipped', reason: 'missing_token' });

      process.env.CLIENT_CANARY_CLEANUP_BEST_EFFORT = '1';
      const skippedWithEnv = await cleanupClientCanary({
        apiUrl: 'http://127.0.0.1:1',
        adminToken: '',
        email: 'canary@test.local',
      });
      assert.deepEqual(skippedWithEnv, { status: 'skipped', reason: 'missing_token' });
    } finally {
      if (previous === undefined) delete process.env.CLIENT_CANARY_CLEANUP_BEST_EFFORT;
      else process.env.CLIENT_CANARY_CLEANUP_BEST_EFFORT = previous;
    }
  });

  test('posts the target with auth and returns the parsed cleanup result on 200', async () => {
    let captured: CapturedRequest | undefined;
    const fixture = await startHttpServer((req, res) => {
      captured = req;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'cleaned', found: true, deleted: { users: 1 } }));
    });
    try {
      const result = await cleanupClientCanary({
        apiUrl: fixture.baseUrl,
        requestOrigin: 'https://classroompath.example.invalid',
        adminToken: 'secret-token',
        organizationId: 'org_canary',
        email: 'canary@test.local',
        fetchImpl: fetch,
      });

      assert.deepEqual(result, {
        status: 'cleaned',
        found: true,
        deleted: { users: 1 },
      });
      assert.equal(captured?.method, 'POST');
      assert.equal(captured?.url, '/cp/internal/client-canary/cleanup');
      assert.equal(captured?.headers.authorization, 'Bearer secret-token');
      assert.equal(captured?.headers['content-type'], 'application/json');
      assert.equal(captured?.headers.origin, 'https://classroompath.example.invalid');
      assert.deepEqual(JSON.parse(captured?.body ?? '{}'), {
        organizationId: 'org_canary',
        email: 'canary@test.local',
      });
    } finally {
      await fixture.close();
    }
  });

  test('treats 404 as not_implemented only when allowed', async () => {
    const fixture = await startHttpServer((_req, res) => {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"error":"not_found"}');
    });
    try {
      await assert.rejects(
        cleanupClientCanary({
          apiUrl: fixture.baseUrl,
          adminToken: 'secret-token',
          email: 'canary@test.local',
        }),
        /HTTP 404/
      );

      const result = await cleanupClientCanary({
        apiUrl: fixture.baseUrl,
        adminToken: 'secret-token',
        email: 'canary@test.local',
        allowNotImplemented: true,
      });
      assert.deepEqual(result, { status: 'not_implemented' });
    } finally {
      await fixture.close();
    }
  });

  test('retries transient failures and succeeds on a later attempt', async () => {
    let attempts = 0;
    const fixture = await startHttpServer((_req, res) => {
      attempts += 1;
      if (attempts === 1) {
        res.writeHead(503);
        res.end('unavailable');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"status":"cleaned","found":true,"deleted":{}}');
    });
    try {
      const result = await cleanupClientCanary({
        apiUrl: fixture.baseUrl,
        adminToken: 'secret-token',
        email: 'canary@test.local',
      });
      assert.equal(attempts, 2);
      assert.equal(result.status, 'cleaned');
    } finally {
      await fixture.close();
    }
  });

  test('fails on 403/500 and never leaks the admin token in errors', async () => {
    const token = 'super-secret-admin-token';
    for (const status of [403, 500]) {
      const fixture = await startHttpServer((_req, res) => {
        res.writeHead(status, { 'Content-Type': 'text/plain' });
        res.end(`failed with token ${token}`);
      });
      try {
        await assert.rejects(
          cleanupClientCanary({
            apiUrl: fixture.baseUrl,
            adminToken: token,
            email: 'canary@test.local',
          }),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.match(error.message, new RegExp(`HTTP ${status}`));
            assert.ok(!error.message.includes(token));
            return true;
          }
        );
      } finally {
        await fixture.close();
      }
    }
  });

  test('CLI exits 0 when there is no target', () => {
    const result = spawnSync(process.execPath, ['scripts/cleanup-client-canary.mjs'], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /"status":"skipped"/);
    assert.match(result.stdout, /"reason":"no_target"/);
  });
});

describe('client canary cleanup workflow and script contracts', () => {
  test('production client update canary reads the admin token for stripe and cleans every mutating job', () => {
    const workflow = readProjectWorkflow('.github/workflows/production-client-update-canary.yml');
    const text = readProjectText('.github/workflows/production-client-update-canary.yml');
    const tokenSteps = (workflow.jobs?.['production-enrollment-download-canary']?.steps ?? [])
      .concat(workflow.jobs?.['windows-client-self-update-canary']?.steps ?? [])
      .concat(workflow.jobs?.['linux-client-self-update-canary']?.steps ?? [])
      .filter((step) => step.name === 'Read production client canary admin token');

    assert.equal(tokenSteps.length, 3);
    for (const step of tokenSteps) {
      const condition = String(step.if ?? '');
      assert.match(condition, /manual_only/);
      assert.match(condition, /stripe/);
      assert.match(String(step.run ?? ''), /CP_CLIENT_CANARY_ADMIN_TOKEN/);
    }

    for (const jobName of [
      'production-enrollment-download-canary',
      'windows-client-self-update-canary',
      'linux-client-self-update-canary',
    ]) {
      const steps = workflow.jobs?.[jobName]?.steps ?? [];
      const cleanupStep = steps.find((step) => step.name === 'Cleanup client canary data');
      assert.ok(cleanupStep, `${jobName} must clean its canary data`);
      assert.equal(cleanupStep.if, 'always()');
      assert.equal(cleanupStep['continue-on-error'], true);
      assert.equal(cleanupStep.run, 'node scripts/cleanup-client-canary.mjs');
      assert.equal(cleanupStep.env?.CLIENT_CANARY_CLEANUP_URL, '${{ env.PRODUCTION_BASE_URL }}');
      assert.equal(
        cleanupStep.env?.CLIENT_CANARY_CLEANUP_ORGANIZATION_ID,
        '${{ steps.provision.outputs.organization_id }}'
      );
      assert.equal(
        cleanupStep.env?.CLIENT_CANARY_CLEANUP_EMAIL,
        '${{ steps.provision.outputs.email }}'
      );
      assert.equal(cleanupStep.env?.CLIENT_CANARY_CLEANUP_ALLOW_NOT_IMPLEMENTED, '1');
      assert.equal(cleanupStep.env?.CLIENT_CANARY_CLEANUP_BEST_EFFORT, '1');
      const cleanupIndex = steps.indexOf(cleanupStep);
      const provisionIndex = steps.findIndex((step) => step.id === 'provision');
      assert.ok(provisionIndex >= 0 && cleanupIndex > provisionIndex);
    }

    const windowsSteps = workflow.jobs?.['windows-client-self-update-canary']?.steps ?? [];
    const windowsCleanupIndex = windowsSteps.findIndex(
      (step) => step.name === 'Cleanup client canary data'
    );
    const windowsDnsIndex = windowsSteps.findIndex((step) =>
      String(step.name ?? '').includes('Restore Windows runner DNS before artifact upload')
    );
    const windowsUploadIndex = windowsSteps.findIndex(
      (step) => step.name === 'Upload Windows self-update artifacts'
    );
    assert.ok(windowsDnsIndex < windowsCleanupIndex);
    assert.ok(windowsUploadIndex < windowsCleanupIndex);

    const linuxSteps = workflow.jobs?.['linux-client-self-update-canary']?.steps ?? [];
    const linuxCleanupIndex = linuxSteps.findIndex(
      (step) => step.name === 'Cleanup client canary data'
    );
    const linuxUploadIndex = linuxSteps.findIndex(
      (step) => step.name === 'Upload Linux self-update artifacts'
    );
    assert.ok(linuxUploadIndex < linuxCleanupIndex);
    assert.ok(text.includes('PRODUCTION_WINDOWS_BOOTSTRAP_CANARY_ADMIN_TOKEN'));
  });

  test('windows production bootstrap canary cleans data after restoring DNS and uploading artifacts', () => {
    const workflow = readProjectWorkflow(
      '.github/workflows/windows-production-bootstrap-canary.yml'
    );
    const job = workflow.jobs?.['windows-production-bootstrap-canary'];
    const steps = job?.steps ?? [];
    const cleanupStep = steps.find((step) => step.name === 'Cleanup Windows bootstrap canary data');
    assert.ok(cleanupStep);
    assert.equal(cleanupStep.if, 'always()');
    assert.equal(cleanupStep['continue-on-error'], true);
    assert.equal(cleanupStep.run, 'node scripts/cleanup-client-canary.mjs');
    assert.equal(
      cleanupStep.env?.CLIENT_CANARY_CLEANUP_ORGANIZATION_ID,
      '${{ steps.provision.outputs.organization_id }}'
    );
    assert.equal(
      cleanupStep.env?.CLIENT_CANARY_CLEANUP_EMAIL,
      '${{ steps.provision.outputs.email }}'
    );
    assert.equal(cleanupStep.env?.CLIENT_CANARY_CLEANUP_ALLOW_NOT_IMPLEMENTED, '1');
    assert.equal(cleanupStep.env?.CLIENT_CANARY_CLEANUP_BEST_EFFORT, '1');

    const cleanupIndex = steps.indexOf(cleanupStep);
    const dnsIndex = steps.findIndex((step) =>
      String(step.name ?? '').includes('Restore Windows runner DNS before artifact upload')
    );
    const lockIndex = steps.findIndex((step) => step.name === 'Release shared Windows runner lock');
    const uploadIndex = steps.findIndex(
      (step) => step.name === 'Upload production bootstrap canary artifacts'
    );
    assert.ok(dnsIndex < cleanupIndex && lockIndex < cleanupIndex && uploadIndex < cleanupIndex);
  });

  test('linux production bootstrap canary restores DNS and runs cleanup data step', () => {
    const workflow = readProjectWorkflow('.github/workflows/linux-production-bootstrap-canary.yml');
    const job = workflow.jobs?.['linux-production-bootstrap-canary'];
    const steps = job?.steps ?? [];
    const runtimeStep = steps.find((step) => step.name === 'Cleanup Linux canary runtime');
    assert.match(String(runtimeStep?.run ?? ''), /restore_linux_canary_external_dns/);
    assert.match(String(runtimeStep?.run ?? ''), /systemd-resolved/);
    assert.match(String(runtimeStep?.run ?? ''), /\/etc\/resolv\.conf/);

    const cleanupStep = steps.find((step) => step.name === 'Cleanup Linux bootstrap canary data');
    assert.ok(cleanupStep);
    assert.match(String(cleanupStep.if ?? ''), /always\(\)/);
    assert.equal(cleanupStep['continue-on-error'], true);
    assert.equal(cleanupStep.run, 'node scripts/cleanup-client-canary.mjs');
    assert.equal(
      cleanupStep.env?.CLIENT_CANARY_CLEANUP_URL,
      '${{ steps.inputs.outputs.base_url }}'
    );
    assert.equal(
      cleanupStep.env?.CLIENT_CANARY_CLEANUP_ORGANIZATION_ID,
      '${{ steps.provision.outputs.organization_id }}'
    );
    assert.equal(
      cleanupStep.env?.CLIENT_CANARY_CLEANUP_EMAIL,
      '${{ steps.provision.outputs.email }}'
    );
    assert.equal(cleanupStep.env?.CLIENT_CANARY_CLEANUP_ALLOW_NOT_IMPLEMENTED, '1');
    assert.equal(cleanupStep.env?.CLIENT_CANARY_CLEANUP_BEST_EFFORT, '1');
    assert.ok(steps.indexOf(runtimeStep!) < steps.indexOf(cleanupStep));

    const tokenStep = steps.find((step) => step.name === 'Read target client canary admin token');
    assert.match(String(tokenStep?.if ?? ''), /manual_only/);
    assert.match(String(tokenStep?.if ?? ''), /stripe/);
  });

  test('deploy production smoke cleans the provisioned canary after smoke results upload', () => {
    const workflow = readProjectWorkflow('.github/workflows/deploy.yml');
    const job = workflow.jobs?.['smoke-test-production'];
    const steps = job?.steps ?? [];
    const cleanupStep = steps.find((step) => step.name === 'Cleanup production smoke canary data');
    assert.ok(cleanupStep);
    assert.equal(cleanupStep.if, 'always()');
    assert.equal(cleanupStep['continue-on-error'], true);
    assert.equal(cleanupStep.run, 'node scripts/cleanup-client-canary.mjs');
    assert.equal(
      cleanupStep.env?.CLIENT_CANARY_CLEANUP_URL,
      '${{ env.CLASSROOMPATH_PRODUCTION_PUBLIC_URL }}'
    );
    assert.equal(
      cleanupStep.env?.CLIENT_CANARY_CLEANUP_ORGANIZATION_ID,
      '${{ steps.provision-enrollment.outputs.organization_id }}'
    );
    assert.equal(
      cleanupStep.env?.CLIENT_CANARY_CLEANUP_EMAIL,
      '${{ steps.provision-enrollment.outputs.email }}'
    );
    assert.equal(cleanupStep.env?.CLIENT_CANARY_CLEANUP_ALLOW_NOT_IMPLEMENTED, '1');
    assert.equal(cleanupStep.env?.CLIENT_CANARY_CLEANUP_BEST_EFFORT, '1');

    const uploadIndex = steps.findIndex((step) => step.name === 'Upload smoke test results');
    assert.ok(uploadIndex < steps.indexOf(cleanupStep));
  });

  test('canary provisioning scripts include organization id and cleanup on failure', () => {
    for (const file of [
      'scripts/create-production-windows-bootstrap-canary.mjs',
      'scripts/create-production-linux-bootstrap-canary.mjs',
    ]) {
      const source = readProjectText(file);
      assert.match(source, /cleanupClientCanary/);
      assert.match(source, /organizationId/);
      assert.match(source, /organization_id/);
      assert.match(source, /allowNotImplemented:\s*true/);
      assert.match(source, /resolveTeacherCookieAfterBilling/);
      assert.match(
        source,
        /organization: message \?\.organization\?\.id \?\? null|status\.organization\?\.id \?\? null/
      );
    }
  });

  test('direct AJAX runners clean up provisioned canary data in finally outside dry-run', () => {
    for (const file of [
      'scripts/run-windows-ajax-direct.mjs',
      'scripts/run-linux-ajax-direct.mjs',
    ]) {
      const source = readProjectText(file);
      assert.match(source, /cleanupClientCanary/);
      assert.match(source, /finally\s*\{/);
      assert.match(source, /!DRY_RUN/);
      assert.match(source, /canary data cleanup failed/i);
      assert.match(source, /organizationId|organization_id/);
      assert.match(source, /email/);
    }
  });

  test('live gate tests clean registered emails and organizations in finally', () => {
    const smoke = readProjectText('tests/smoke.test.ts');
    assert.match(smoke, /CP_CLIENT_CANARY_ADMIN_TOKEN/);
    assert.match(smoke, /cleanupLiveCanaryTarget/);
    assert.match(smoke, /finally\s*\{/);

    const releaseGate = readProjectText('tests/release-gate.test.ts');
    assert.match(releaseGate, /CP_CLIENT_CANARY_ADMIN_TOKEN/);
    assert.equal((releaseGate.match(/cleanupLiveCanaryTarget\(/g) ?? []).length, 2);
    assert.match(releaseGate, /finally\s*\{/);

    const bootstrapGate = readProjectText('tests/windows-bootstrap-gate.test.ts');
    assert.match(bootstrapGate, /CP_CLIENT_CANARY_ADMIN_TOKEN/);
    assert.match(bootstrapGate, /\[client-canary\] Bootstrap Gate Org/);
    assert.match(bootstrapGate, /cleanupLiveCanaryTarget/);
    assert.match(bootstrapGate, /organizationId/);
    assert.match(bootstrapGate, /finally\s*\{/);
  });

  test('staging gates forward the canary admin token into live gate processes', () => {
    const helper = readProjectText('scripts/lib/staging-gates.sh');
    const smokeRunner = readProjectText('scripts/run-smoke-in-verifier.sh');

    assert.match(helper, /printenv CP_CLIENT_CANARY_ADMIN_TOKEN/);
    assert.ok(
      (helper.match(/CP_CLIENT_CANARY_ADMIN_TOKEN=\$canary_admin_token/g) ?? []).length >= 3
    );
    assert.match(smokeRunner, /-e CP_CLIENT_CANARY_ADMIN_TOKEN/);
  });

  test('cleanup helper and tests are registered in verification and release-candidate catalogs', () => {
    assert.ok(
      resolveRegressionPlan('release-automation').includes('tests/cleanup-client-canary.test.ts')
    );
    for (const [file, expectedDomain] of [
      ['scripts/cleanup-client-canary.mjs', 'release-cli'],
      ['tests/cleanup-client-canary.test.ts', 'release-contract-test'],
      ['tests/helpers/client-canary-cleanup.ts', 'release-test-helper'],
    ] as const) {
      const domains = summarizeVerificationDomains([file]).matchedDomains;
      assert.ok(domains.includes(expectedDomain), `${file} should map to ${expectedDomain}`);
    }

    const harnessFlags = classifyReleaseCandidateComponents({
      changedFiles: ['scripts/cleanup-client-canary.mjs'],
      openpathChangedFiles: [],
    });
    assert.equal(harnessFlags.gatewayChanged, false);
    assert.equal(harnessFlags.verifierChanged, false);

    const verifierHelperFlags = classifyReleaseCandidateComponents({
      changedFiles: ['tests/helpers/client-canary-cleanup.ts'],
      openpathChangedFiles: [],
    });
    assert.equal(verifierHelperFlags.verifierChanged, true);
    assert.equal(verifierHelperFlags.gatewayChanged, false);
  });

  test('required files exist', () => {
    for (const file of [
      'api/src/services/client-canary-cleanup.service.ts',
      'scripts/cleanup-client-canary.mjs',
      'tests/helpers/client-canary-cleanup.ts',
    ]) {
      assert.ok(existsSync(resolve(projectRoot, file)), file);
    }
  });
});
