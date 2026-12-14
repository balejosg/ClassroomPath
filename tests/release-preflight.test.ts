import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { test } from 'node:test';

import {
  defaultRunCommand,
  resolveNextPatchTag,
  runReleasePreflight,
} from '../scripts/lib/release-preflight.mjs';

const CLASSROOM_SHA = '1111111111111111111111111111111111111111';
const OPENPATH_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

// A project root that never exists on disk, so tests that don't exercise the
// `.env.local` merge stay hermetic even when the real repo checkout has an
// operator `.env.local` (readEnvFileIfPresent no-ops when the file is absent).
const NO_ENV_LOCAL_PROJECT_ROOT = resolve(tmpdir(), 'release-preflight-test-no-env-local');

const healthyStatus = {
  classroompath: {
    headSha: CLASSROOM_SHA,
    originMainSha: CLASSROOM_SHA,
  },
  openpath: {
    submoduleSha: OPENPATH_SHA,
    requiredChecks: [
      { name: 'CI Success', status: 'success' },
      {
        name: 'Publish Prerelease to APT Repository / Publish to APT Repository (unstable)',
        status: 'success',
      },
    ],
  },
  releaseCandidate: {
    latestRun: { databaseId: 123456, conclusion: 'success' },
    manifestStatus: 'read',
    manifest: {
      app_sha: CLASSROOM_SHA,
      openpath_api_image: 'ghcr.io/balejosg/classroompath-openpath-api@sha256:4',
    },
  },
  staging: {
    currentImages: {
      APP_SHA: CLASSROOM_SHA,
      IMAGE_SOURCE: 'release-candidate',
    },
    verification: {
      STAGING_VERIFIED_APP_SHA: CLASSROOM_SHA,
      STAGING_VERIFIED_OPENPATH_SHA: OPENPATH_SHA,
      STAGING_VERIFIED_IMAGE_SOURCE: 'release-candidate',
      STAGING_SMOKE_RESULT: 'success',
      STAGING_RELEASE_GATE_RESULT: 'success',
      STAGING_PREPROMOTION_REHEARSAL_RESULT: 'success',
      STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: 'success',
      STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: CLASSROOM_SHA,
      STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID: 'none',
    },
  },
  production: {
    lastDeploy: { databaseId: 987654, conclusion: 'success' },
    currentImages: { APP_SHA: 'old-sha' },
  },
  promotionBlockers: [],
  productionBlockers: [],
};

function createHarness(overrides: Partial<Record<string, string>> = {}) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const runCommand = (command: string, args: string[]) => {
    calls.push({ command, args });
    const line = [command, ...args].join(' ');

    if (line === 'git status --porcelain') return overrides.gitStatus ?? '';
    if (line === 'git rev-parse HEAD') return overrides.head ?? CLASSROOM_SHA;
    if (command === 'git' && args[0] === 'rev-parse' && args[1]?.endsWith(':upstream/openpath')) {
      return overrides.candidateOpenpath ?? OPENPATH_SHA;
    }
    if (line === 'git rev-parse origin/main') return overrides.originMain ?? CLASSROOM_SHA;
    if (command === 'git' && args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      const isAncestor = args[2] === args[3] || args[2] === overrides.originMainAncestor;
      if (!isAncestor) throw Object.assign(new Error('exit 1'), { status: 1 });
      return '';
    }
    if (command === 'node' && args[0] === 'scripts/prepromotion-fleet-soak.mjs') {
      if (overrides.fleetSoakBlocked) {
        throw Object.assign(new Error('exit 10'), { stdout: overrides.fleetSoakBlocked });
      }
      return 'fleet canary soak for OpenPath: passed';
    }
    if (line === 'git tag --list v1.2.3') return overrides.existingTag ?? '';
    if (line === 'git tag --list v1.2.302') return overrides.existingTag ?? '';
    if (line === 'git ls-remote --tags --refs origin v*') {
      return (
        overrides.remoteTags ??
        [
          'aaa\trefs/tags/v1.2.299',
          'bbb\trefs/tags/v1.2.301',
          'ccc\trefs/tags/not-semver',
          '',
        ].join('\n')
      );
    }

    throw new Error(`Unexpected command: ${line}`);
  };

  return { calls, runCommand };
}

test('release preflight passes with read-only checks when promotion evidence is complete', async () => {
  const harness = createHarness();

  const result = await runReleasePreflight({
    status: healthyStatus,
    nextTag: 'v1.2.3',
    env: {
      STAGING_HOST: 'staging.internal',
      DEPLOY_HOST: 'prod.internal',
      PROXMOX_HOST: 'proxmox.internal',
    },
    runCommand: harness.runCommand,
    projectRootOverride: NO_ENV_LOCAL_PROJECT_ROOT,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.checks.cleanCheckout.ok, true);
  assert.equal(result.checks.releaseCandidate.ok, true);
  assert.equal(
    harness.calls.some((call) =>
      /(git push|git tag v|gh workflow run|npm run deploy)/.test(
        [call.command, ...call.args].join(' ')
      )
    ),
    false
  );
});

test('release preflight fails early on operational placeholder targets', async () => {
  const harness = createHarness();

  const result = await runReleasePreflight({
    status: healthyStatus,
    nextTag: 'v1.2.3',
    env: {
      STAGING_HOST: 'staging-host.example.invalid',
      DEPLOY_HOST: 'classroompath.example.invalid',
      PROXMOX_HOST: 'proxmox-host.example.invalid',
    },
    runCommand: harness.runCommand,
    projectRootOverride: NO_ENV_LOCAL_PROJECT_ROOT,
  });

  assert.equal(result.ok, false);
  assert.ok(result.blockers.includes('operational-target-placeholder'));
  assert.match(result.checks.operationalTargets.message, /STAGING_HOST/);
  assert.match(result.checks.operationalTargets.message, /DEPLOY_HOST/);
  assert.match(result.checks.operationalTargets.message, /PROXMOX_HOST/);
});

test('release preflight accepts a real Proxmox alias without PROXMOX_HOST', async () => {
  const harness = createHarness();

  const result = await runReleasePreflight({
    status: healthyStatus,
    nextTag: 'v1.2.3',
    env: {
      STAGING_HOST: 'staging.internal',
      DEPLOY_HOST: 'prod.internal',
      PROXMOX_SSH_ALIAS: 'proxmox-ci-alias',
    },
    runCommand: harness.runCommand,
    projectRootOverride: NO_ENV_LOCAL_PROJECT_ROOT,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.checks.operationalTargets, {
    ok: true,
    message: 'operational targets are real values',
  });
});

test('release preflight merges .env.local so real deploy hosts clear operationalTargets', async () => {
  const harness = createHarness();
  const tempProjectRoot = mkdtempSync(resolve(tmpdir(), 'release-preflight-'));
  try {
    writeFileSync(
      resolve(tempProjectRoot, '.env.local'),
      [
        'STAGING_HOST=staging.real-operator.example',
        'DEPLOY_HOST=deploy.real-operator.example',
        'PROXMOX_HOST=proxmox.real-operator.example',
        '',
      ].join('\n')
    );

    const result = await runReleasePreflight({
      status: healthyStatus,
      nextTag: 'v1.2.3',
      // No STAGING_HOST/DEPLOY_HOST/PROXMOX_HOST here: this mirrors the real
      // release:promote shell, which does not export these directly and would
      // otherwise fall back to the built-in `*.example.invalid` placeholders
      // (config/deploy-targets.json also only ships `.example.invalid` URLs).
      // Only `.env.local` on disk carries the real operator values.
      env: {},
      runCommand: harness.runCommand,
      projectRootOverride: tempProjectRoot,
    });

    assert.equal(result.checks.operationalTargets.ok, true);
    assert.ok(!result.blockers.includes('operational-target-placeholder'));
  } finally {
    rmSync(tempProjectRoot, { recursive: true, force: true });
  }
});

test('release preflight still blocks placeholder targets when no .env.local is present', async () => {
  const harness = createHarness();
  const tempProjectRoot = mkdtempSync(resolve(tmpdir(), 'release-preflight-'));
  try {
    const result = await runReleasePreflight({
      status: healthyStatus,
      nextTag: 'v1.2.3',
      env: {
        STAGING_HOST: 'staging-host.example.invalid',
        DEPLOY_HOST: 'classroompath.example.invalid',
        PROXMOX_HOST: 'proxmox-host.example.invalid',
      },
      runCommand: harness.runCommand,
      projectRootOverride: tempProjectRoot,
    });

    assert.equal(result.checks.operationalTargets.ok, false);
    assert.ok(result.blockers.includes('operational-target-placeholder'));
  } finally {
    rmSync(tempProjectRoot, { recursive: true, force: true });
  }
});

test('release preflight infers next tag from remote tags when no tag is provided', async () => {
  const harness = createHarness();

  const result = await runReleasePreflight({
    status: healthyStatus,
    env: {
      STAGING_HOST: 'staging.internal',
      DEPLOY_HOST: 'prod.internal',
      PROXMOX_HOST: 'proxmox.internal',
    },
    runCommand: harness.runCommand,
    projectRootOverride: NO_ENV_LOCAL_PROJECT_ROOT,
  });

  assert.equal(result.ok, true);
  assert.equal(result.nextTag, 'v1.2.302');
  assert.deepEqual(resolveNextPatchTag('aaa\trefs/tags/v1.9.4\nbbb\trefs/tags/v2.0.0\n'), 'v2.0.1');
});

test('release preflight default runner preserves binary command output when requested', () => {
  const output = defaultRunCommand(
    process.execPath,
    ['-e', 'process.stdout.write(Buffer.from([0, 255, 1, 254]))'],
    { encoding: 'buffer' }
  );

  assert.ok(Buffer.isBuffer(output));
  assert.deepEqual([...output], [0, 255, 1, 254]);
});

test('release preflight blocks dirty checkout, stale HEAD, missing evidence, and existing tag', async () => {
  const harness = createHarness({
    gitStatus: ' M scripts/release-status.mjs\n',
    originMain: '2222222222222222222222222222222222222222',
    existingTag: 'v1.2.3\n',
  });

  const result = await runReleasePreflight({
    status: {
      ...healthyStatus,
      promotionBlockers: ['windows-prepromotion-evidence-missing'],
      staging: {
        ...healthyStatus.staging,
        verification: {
          ...healthyStatus.staging.verification,
          STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: '',
        },
      },
    },
    nextTag: 'v1.2.3',
    env: {
      STAGING_HOST: 'staging.internal',
      DEPLOY_HOST: 'prod.internal',
      PROXMOX_HOST: 'proxmox.internal',
    },
    runCommand: harness.runCommand,
    projectRootOverride: NO_ENV_LOCAL_PROJECT_ROOT,
  });

  assert.equal(result.ok, false);
  assert.ok(result.blockers.includes('checkout-not-clean'));
  assert.ok(result.blockers.includes('classroompath-head-not-origin-main'));
  assert.ok(result.blockers.includes('windows-prepromotion-evidence-missing'));
  assert.equal(result.checks.windowsPrepromotionEvidence.ok, false);
  assert.ok(result.blockers.includes('next-tag-already-exists'));
});

test('explicit RC preflight accepts a newer clean operator HEAD and keeps the RC identity exact', async () => {
  const candidateA = 'a'.repeat(40);
  const operatorHeadB = 'b'.repeat(40);
  const releaseId = 'c'.repeat(64);
  const harness = createHarness({
    head: operatorHeadB,
    originMain: operatorHeadB,
    candidateOpenpath: OPENPATH_SHA,
  });
  const status = {
    ...healthyStatus,
    classroompath: {
      ...healthyStatus.classroompath,
      headSha: operatorHeadB,
      originMainSha: operatorHeadB,
    },
    releaseCandidate: {
      ...healthyStatus.releaseCandidate,
      latestRun: {
        ...healthyStatus.releaseCandidate.latestRun,
        databaseId: 123456,
        headSha: candidateA,
        event: 'push',
      },
      manifest: {
        ...healthyStatus.releaseCandidate.manifest,
        app_sha: candidateA,
      },
    },
    staging: {
      ...healthyStatus.staging,
      currentImages: {
        ...healthyStatus.staging.currentImages,
        APP_SHA: candidateA,
        RELEASE_ID: releaseId,
        RC_RUN_ID: '123456',
        OPENPATH_SHA,
        OPENPATH_CONTRACT_SHA256: 'd'.repeat(64),
      },
      verification: {
        ...healthyStatus.staging.verification,
        STAGING_VERIFIED_APP_SHA: candidateA,
        STAGING_VERIFIED_RELEASE_ID: releaseId,
        STAGING_VERIFIED_RC_RUN_ID: '123456',
        STAGING_VERIFIED_OPENPATH_SHA: OPENPATH_SHA,
        STAGING_VERIFIED_OPENPATH_CONTRACT_SHA256: 'd'.repeat(64),
        STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: candidateA,
      },
    },
  };

  const result = await runReleasePreflight({
    status,
    nextTag: 'v1.2.3',
    env: {
      STAGING_HOST: 'staging.internal',
      DEPLOY_HOST: 'prod.internal',
      PROXMOX_HOST: 'proxmox.internal',
      RELEASE_PREFLIGHT_CANDIDATE_SHA: candidateA,
      RELEASE_PREFLIGHT_RC_RUN_ID: '123456',
      RELEASE_PREFLIGHT_RELEASE_ID: releaseId,
      RELEASE_PREFLIGHT_OPENPATH_SHA: OPENPATH_SHA,
      RELEASE_PREFLIGHT_CONTRACT_SHA256: 'd'.repeat(64),
    },
    runCommand: harness.runCommand,
    projectRootOverride: NO_ENV_LOCAL_PROJECT_ROOT,
  });

  assert.equal(result.ok, true);
  assert.equal(result.checks.cleanCheckout.ok, true);
  assert.equal(result.checks.headAtCandidate.ok, true);
  assert.equal(result.checks.exactPromotionIdentity.ok, true);
  assert.equal(result.checks.releaseCandidate.ok, true);
  assert.equal(
    harness.calls.some((call) => call.args.includes('HEAD:upstream/openpath')),
    false,
    'exact RC preflight must not read the newer checkout gitlink as candidate identity'
  );
  assert.ok(
    harness.calls.some((call) => call.args.includes(`${candidateA}:upstream/openpath`)),
    'exact RC preflight must verify the OpenPath gitlink from candidate A'
  );
});

test('explicit RC preflight blocks non-canonical operator tooling without changing the RC candidate', async () => {
  const candidateA = 'a'.repeat(40);
  const operatorHeadX = 'b'.repeat(40);
  const canonicalOriginMainB = 'c'.repeat(40);
  const releaseId = 'd'.repeat(64);
  const harness = createHarness({
    head: operatorHeadX,
    originMain: canonicalOriginMainB,
    candidateOpenpath: OPENPATH_SHA,
  });
  const status = {
    ...healthyStatus,
    classroompath: {
      ...healthyStatus.classroompath,
      headSha: operatorHeadX,
      originMainSha: canonicalOriginMainB,
    },
    releaseCandidate: {
      ...healthyStatus.releaseCandidate,
      latestRun: {
        ...healthyStatus.releaseCandidate.latestRun,
        databaseId: 123456,
        headSha: candidateA,
        event: 'push',
      },
      manifest: {
        ...healthyStatus.releaseCandidate.manifest,
        app_sha: candidateA,
      },
    },
    staging: {
      ...healthyStatus.staging,
      currentImages: {
        ...healthyStatus.staging.currentImages,
        APP_SHA: candidateA,
        RELEASE_ID: releaseId,
        RC_RUN_ID: '123456',
        OPENPATH_SHA,
        OPENPATH_CONTRACT_SHA256: 'd'.repeat(64),
      },
      verification: {
        ...healthyStatus.staging.verification,
        STAGING_VERIFIED_APP_SHA: candidateA,
        STAGING_VERIFIED_RELEASE_ID: releaseId,
        STAGING_VERIFIED_RC_RUN_ID: '123456',
        STAGING_VERIFIED_OPENPATH_SHA: OPENPATH_SHA,
        STAGING_VERIFIED_OPENPATH_CONTRACT_SHA256: 'd'.repeat(64),
        STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: candidateA,
      },
    },
  };

  const result = await runReleasePreflight({
    status,
    nextTag: 'v1.2.3',
    env: {
      STAGING_HOST: 'staging.internal',
      DEPLOY_HOST: 'prod.internal',
      PROXMOX_HOST: 'proxmox.internal',
      RELEASE_PREFLIGHT_CANDIDATE_SHA: candidateA,
      RELEASE_PREFLIGHT_RC_RUN_ID: '123456',
      RELEASE_PREFLIGHT_RELEASE_ID: releaseId,
      RELEASE_PREFLIGHT_OPENPATH_SHA: OPENPATH_SHA,
      RELEASE_PREFLIGHT_CONTRACT_SHA256: 'd'.repeat(64),
    },
    runCommand: harness.runCommand,
    projectRootOverride: NO_ENV_LOCAL_PROJECT_ROOT,
  });

  assert.equal(result.ok, false);
  assert.ok(result.blockers.includes('classroompath-head-not-origin-main'));
  assert.equal(result.checks.headAtCandidate.ok, false);
  assert.match(result.checks.headAtCandidate.message, /origin\/main/);
  assert.equal(result.checks.exactPromotionIdentity.ok, true);
  assert.equal(result.checks.releaseCandidate.ok, true);
  assert.equal(status.releaseCandidate.latestRun.headSha, candidateA);
  assert.equal(status.staging.currentImages.APP_SHA, candidateA);
  assert.equal(
    harness.calls.some((call) => call.args.includes('HEAD:upstream/openpath')),
    false,
    'non-canonical operator tooling must not replace the explicit RC candidate identity'
  );
});

test('release preflight accepts operator tooling that origin/main already contains', async () => {
  const harness = createHarness({
    originMain: '2222222222222222222222222222222222222222',
    originMainAncestor: CLASSROOM_SHA,
  });

  const result = await runReleasePreflight({
    status: healthyStatus,
    nextTag: 'v1.2.3',
    env: {
      STAGING_HOST: 'staging.internal',
      DEPLOY_HOST: 'prod.internal',
      PROXMOX_HOST: 'proxmox.internal',
    },
    runCommand: harness.runCommand,
    projectRootOverride: NO_ENV_LOCAL_PROJECT_ROOT,
  });

  assert.equal(result.checks.headAtCandidate.ok, true);
  assert.equal(result.ok, true);
});

function preflightStatusWithWindowsVerification(verification: Record<string, unknown>) {
  return {
    ...healthyStatus,
    staging: {
      ...healthyStatus.staging,
      verification: {
        ...healthyStatus.staging.verification,
        ...verification,
      },
    },
  };
}

async function runPreflightForStatus(
  status: Record<string, unknown>,
  env: Record<string, string> = {}
) {
  const harness = createHarness();
  return runReleasePreflight({
    status: status as typeof healthyStatus,
    nextTag: 'v1.2.3',
    env: {
      STAGING_HOST: 'staging.internal',
      DEPLOY_HOST: 'prod.internal',
      PROXMOX_HOST: 'proxmox.internal',
      ...env,
    },
    runCommand: harness.runCommand,
    projectRootOverride: NO_ENV_LOCAL_PROJECT_ROOT,
  });
}

test('release preflight rejects stale Windows canary APP_SHA even when rehearsal succeeded', async () => {
  const result = await runPreflightForStatus(
    preflightStatusWithWindowsVerification({
      STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: 'old-sha',
      STAGING_PREPROMOTION_REHEARSAL_RESULT: 'success',
    })
  );

  assert.equal(result.ok, false);
  assert.equal(result.checks.windowsPrepromotionEvidence.ok, false);
  assert.ok(result.blockers.includes('windows-prepromotion-evidence-missing'));
  assert.match(
    result.checks.windowsPrepromotionEvidence.message,
    /STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA/
  );
});

test('release preflight rejects missing or non-none Windows canary failure boundaries', async () => {
  for (const value of ['', 'firefox-extension-ready']) {
    const result = await runPreflightForStatus(
      preflightStatusWithWindowsVerification({
        STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID: value,
      })
    );
    assert.equal(result.ok, false);
    assert.equal(result.checks.windowsPrepromotionEvidence.ok, false);
    assert.match(
      result.checks.windowsPrepromotionEvidence.message,
      /STAGING_WINDOWS_BOOTSTRAP_CANARY_FAILURE_BOUNDARY_ID/
    );
  }
});

test('release preflight rejects rehearsal or AJAX canary results without bootstrap canary evidence', async () => {
  const result = await runPreflightForStatus(
    preflightStatusWithWindowsVerification({
      STAGING_WINDOWS_BOOTSTRAP_CANARY_RESULT: '',
      STAGING_PREPROMOTION_REHEARSAL_RESULT: 'success',
      STAGING_WINDOWS_AJAX_CANARY_RESULT: 'success',
    })
  );
  assert.equal(result.ok, false);
  assert.equal(result.checks.windowsPrepromotionEvidence.ok, false);
});

test('release preflight fails closed when no expected app SHA is available', async () => {
  const status = preflightStatusWithWindowsVerification({
    STAGING_VERIFIED_APP_SHA: '',
    STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: '',
  });
  status.classroompath = { ...status.classroompath, headSha: '' };
  status.staging.currentImages = { ...status.staging.currentImages, APP_SHA: '' };
  const result = await runPreflightForStatus(status);
  assert.equal(result.ok, false);
  assert.equal(result.checks.windowsPrepromotionEvidence.ok, false);
});

test('explicit RC preflight checks Windows canary freshness against the candidate SHA', async () => {
  const candidateA = 'a'.repeat(40);
  const operatorHeadB = 'b'.repeat(40);
  const releaseId = 'c'.repeat(64);
  const status = {
    ...healthyStatus,
    classroompath: {
      ...healthyStatus.classroompath,
      headSha: operatorHeadB,
      originMainSha: operatorHeadB,
    },
    releaseCandidate: {
      ...healthyStatus.releaseCandidate,
      latestRun: {
        ...healthyStatus.releaseCandidate.latestRun,
        headSha: candidateA,
      },
      manifest: {
        ...healthyStatus.releaseCandidate.manifest,
        app_sha: candidateA,
      },
    },
    staging: {
      ...healthyStatus.staging,
      currentImages: {
        ...healthyStatus.staging.currentImages,
        APP_SHA: candidateA,
        RELEASE_ID: releaseId,
        RC_RUN_ID: '123456',
        OPENPATH_SHA,
        OPENPATH_CONTRACT_SHA256: 'd'.repeat(64),
      },
      verification: {
        ...healthyStatus.staging.verification,
        STAGING_VERIFIED_APP_SHA: candidateA,
        STAGING_VERIFIED_RELEASE_ID: releaseId,
        STAGING_VERIFIED_RC_RUN_ID: '123456',
        STAGING_VERIFIED_OPENPATH_SHA: OPENPATH_SHA,
        STAGING_VERIFIED_OPENPATH_CONTRACT_SHA256: 'd'.repeat(64),
        STAGING_WINDOWS_BOOTSTRAP_CANARY_APP_SHA: operatorHeadB,
      },
    },
  };

  const harness = createHarness({
    head: operatorHeadB,
    originMain: operatorHeadB,
    candidateOpenpath: OPENPATH_SHA,
  });
  const result = await runReleasePreflight({
    status,
    nextTag: 'v1.2.3',
    env: {
      STAGING_HOST: 'staging.internal',
      DEPLOY_HOST: 'prod.internal',
      PROXMOX_HOST: 'proxmox.internal',
      RELEASE_PREFLIGHT_CANDIDATE_SHA: candidateA,
      RELEASE_PREFLIGHT_RC_RUN_ID: '123456',
      RELEASE_PREFLIGHT_RELEASE_ID: releaseId,
      RELEASE_PREFLIGHT_OPENPATH_SHA: OPENPATH_SHA,
      RELEASE_PREFLIGHT_CONTRACT_SHA256: 'd'.repeat(64),
    },
    runCommand: harness.runCommand,
    projectRootOverride: NO_ENV_LOCAL_PROJECT_ROOT,
  });

  assert.equal(result.ok, false);
  assert.equal(result.checks.windowsPrepromotionEvidence.ok, false);
  assert.match(
    result.checks.windowsPrepromotionEvidence.message,
    new RegExp(`expected=${candidateA}, actual=${operatorHeadB}`)
  );
});

test('package.json exposes release:preflight script', () => {
  const packageJson = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
  assert.equal(packageJson.scripts['release:preflight'], 'node scripts/release-preflight.mjs');
});
