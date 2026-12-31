import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';

import { parseStagingReleaseEnv, sanitizePromotionState } from '../scripts/lib/promotion-state.mjs';
import { preparePromotionState } from '../scripts/prepare-promotion-state.mjs';

const temporaryRoots: string[] = [];
const RC_RUN_ID = '123';
const RELEASE_ID = 'a'.repeat(64);
const CANDIDATE_SHA = 'b'.repeat(40);
const OPENPATH_SHA = 'c'.repeat(40);
const CONTRACT_SHA = 'd'.repeat(64);

function makeTempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'promotion-state-security-'));
  temporaryRoots.push(root);
  return root;
}

function validState(overrides: Record<string, unknown> = {}) {
  return {
    tag: 'v1.2.3',
    rcRunId: RC_RUN_ID,
    releaseId: RELEASE_ID,
    classroomPathSha: CANDIDATE_SHA,
    openpathSha: OPENPATH_SHA,
    openpathContractSha256: CONTRACT_SHA,
    startedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:01.000Z',
    steps: {
      'verify-staging-exact': { status: 'success', seconds: 1, note: 'discard me' },
      'unknown-step': { status: 'success', seconds: 1 },
    },
    ...overrides,
  };
}

function validEnvText(overrides: Partial<Record<string, string>> = {}): string {
  return [
    `STAGING_RELEASE_ID=${overrides.releaseId ?? RELEASE_ID}`,
    `STAGING_CLASSROOMPATH_SHA=${overrides.classroomPathSha ?? CANDIDATE_SHA}`,
    `STAGING_OPENPATH_SHA=${overrides.openpathSha ?? OPENPATH_SHA}`,
    `STAGING_OPENPATH_CONTRACT_SHA256=${overrides.openpathContractSha256 ?? CONTRACT_SHA}`,
    `STAGING_RELEASE_RUN_ID=${overrides.rcRunId ?? RC_RUN_ID}`,
    '',
  ].join('\n');
}

function writeLabState(root: string, state: unknown = validState()): string {
  const file = join(root, 'lab-promotion-state', 'state.json');
  mkdirSync(join(root, 'lab-promotion-state'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state)}\n`, 'utf8');
  return file;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('promotion state sanitization', () => {
  test('keeps only known validated fields and known step status/seconds', () => {
    const sanitized = sanitizePromotionState(
      validState({
        unknownField: '$(touch marker)',
        steps: {
          'verify-staging-exact': { status: 'success', seconds: 1.5, extra: 'drop' },
          'evil-step': { status: 'success', seconds: 1 },
        },
      })
    );
    assert.deepEqual(sanitized, {
      tag: 'v1.2.3',
      rcRunId: RC_RUN_ID,
      releaseId: RELEASE_ID,
      classroomPathSha: CANDIDATE_SHA,
      openpathSha: OPENPATH_SHA,
      openpathContractSha256: CONTRACT_SHA,
      steps: {
        'verify-staging-exact': { status: 'success', seconds: 1.5 },
      },
    });
  });

  test('rejects malformed known values without executing them', () => {
    const cases = [
      { tag: 'v1.2.3\n$(touch marker)' },
      { tag: 'v1.2' },
      { rcRunId: '123;touch' },
      { releaseId: 'a'.repeat(63) },
      { classroomPathSha: 'B'.repeat(40) },
      { openpathSha: '$(touch marker)' },
      { openpathContractSha256: 'd'.repeat(63) },
      { steps: { 'verify-staging-exact': { status: 'done', seconds: 1 } } },
      { steps: { 'verify-staging-exact': { status: 'success', seconds: '$(touch marker)' } } },
      { steps: { 'verify-staging-exact': { status: 'success', seconds: -1 } } },
      { steps: [] },
    ];
    for (const override of cases) {
      assert.throws(() => sanitizePromotionState(validState(override)), JSON.stringify(override));
    }
  });

  test('strictly accepts only the five exact staging-release.env lines', () => {
    assert.deepEqual(parseStagingReleaseEnv(validEnvText(), { expectedRcRunId: RC_RUN_ID }), {
      releaseId: RELEASE_ID,
      classroomPathSha: CANDIDATE_SHA,
      openpathSha: OPENPATH_SHA,
      openpathContractSha256: CONTRACT_SHA,
      rcRunId: RC_RUN_ID,
    });

    const badTexts = [
      `${validEnvText()}$(touch marker)\n`,
      `${validEnvText()}\nEXTRA=1\n`,
      validEnvText().replace(
        `STAGING_RELEASE_ID=${RELEASE_ID}`,
        `STAGING_RELEASE_ID="${RELEASE_ID}"`
      ),
      validEnvText().replace(
        `STAGING_RELEASE_ID=${RELEASE_ID}`,
        `STAGING_RELEASE_ID=$(touch marker)`
      ),
      validEnvText().replace(`STAGING_RELEASE_RUN_ID=${RC_RUN_ID}`, 'STAGING_RELEASE_RUN_ID=124'),
      validEnvText().replace(/\n/gu, '\r\n'),
      `${validEnvText()}\n\n`,
      validEnvText().split('\n').slice(0, 4).join('\n'),
    ];
    for (const text of badTexts) {
      assert.throws(() => parseStagingReleaseEnv(text, { expectedRcRunId: RC_RUN_ID }), text);
    }
  });
});

describe('prepare-promotion-state', () => {
  test('rejects a malicious staging-release.env without executing it or touching the orchestrator folder', () => {
    const root = makeTempRoot();
    const labStateFile = writeLabState(root);
    const orchestratorRoot = join(root, '.opencode', 'tmp', 'release-promote', 'rc-123');
    const marker = join(root, 'marker');
    const hostile = [
      `STAGING_RELEASE_ID=${RELEASE_ID}`,
      `STAGING_CLASSROOMPATH_SHA=${CANDIDATE_SHA}`,
      `STAGING_OPENPATH_SHA=${OPENPATH_SHA}`,
      `STAGING_OPENPATH_CONTRACT_SHA256=${CONTRACT_SHA}`,
      `STAGING_RELEASE_RUN_ID=$(touch ${marker})`,
      '',
    ].join('\n');

    assert.throws(
      () =>
        preparePromotionState({
          rcRunId: RC_RUN_ID,
          repo: 'example/ClassroomPath',
          labStateFile,
          orchestratorRoot,
          expectedTag: 'v1.2.3',
          expectedSha: CANDIDATE_SHA,
          runResolve: ({ stateDir }: { stateDir: string }) => {
            mkdirSync(join(stateDir, 'bundle'), { recursive: true });
            writeFileSync(join(stateDir, 'bundle', 'staging-release.env'), hostile, 'utf8');
          },
        }),
      /staging-release\.env|STAGING_RELEASE_RUN_ID/u
    );
    assert.equal(existsSync(marker), false, 'malicious command substitution must not execute');
    assert.equal(existsSync(join(orchestratorRoot, 'state.json')), false);
    assert.equal(existsSync(join(orchestratorRoot, 'bundle', 'staging-release.env')), false);
  });

  test('rejects a state.json containing command substitution or unknown top-level values in known fields', () => {
    const root = makeTempRoot();
    const marker = join(root, 'marker');
    const labStateFile = writeLabState(
      root,
      validState({ tag: `$(touch ${marker})`, unknown: '$(touch marker)' })
    );
    assert.throws(
      () =>
        preparePromotionState({
          rcRunId: RC_RUN_ID,
          repo: 'example/ClassroomPath',
          labStateFile,
          orchestratorRoot: join(root, 'orch'),
          expectedTag: 'v1.2.3',
          expectedSha: CANDIDATE_SHA,
          runResolve: () => {
            throw new Error('resolve must not run when the lab state is invalid');
          },
        }),
      /tag/u
    );
    assert.equal(existsSync(marker), false);
  });

  test('fails when the re-resolved bundle differs from the RC lab state', () => {
    const root = makeTempRoot();
    const labStateFile = writeLabState(root);
    assert.throws(
      () =>
        preparePromotionState({
          rcRunId: RC_RUN_ID,
          repo: 'example/ClassroomPath',
          labStateFile,
          orchestratorRoot: join(root, 'orch'),
          expectedTag: 'v1.2.3',
          expectedSha: CANDIDATE_SHA,
          runResolve: ({ stateDir }: { stateDir: string }) => {
            mkdirSync(join(stateDir, 'bundle'), { recursive: true });
            writeFileSync(
              join(stateDir, 'bundle', 'staging-release.env'),
              validEnvText({ openpathSha: 'e'.repeat(40) }),
              'utf8'
            );
          },
        }),
      /OpenPath|Release Bundle|staging-release/u
    );
  });

  test('writes sanitized state.json and the validated bundle into the orchestrator folder', () => {
    const root = makeTempRoot();
    const contractBytes = '{"fixture":true}\n';
    const contractSha = createHash('sha256').update(contractBytes).digest('hex');
    const labStateFile = writeLabState(
      root,
      validState({
        openpathContractSha256: contractSha,
        unknownField: 'drop',
        steps: { 'verify-staging-exact': { status: 'success', seconds: 1, extra: true } },
      })
    );
    const orchestratorRoot = join(root, '.opencode', 'tmp', 'release-promote', 'rc-123');
    preparePromotionState({
      rcRunId: RC_RUN_ID,
      repo: 'example/ClassroomPath',
      labStateFile,
      orchestratorRoot,
      expectedTag: 'v1.2.3',
      expectedSha: CANDIDATE_SHA,
      runResolve: ({ stateDir }: { stateDir: string }) => {
        const bundleDir = join(stateDir, 'bundle');
        mkdirSync(join(bundleDir, 'release-bundle'), { recursive: true });
        writeFileSync(
          join(bundleDir, 'staging-release.env'),
          validEnvText({ openpathContractSha256: contractSha }),
          'utf8'
        );
        writeFileSync(
          join(bundleDir, 'release-bundle', 'classroompath-release-bundle.json'),
          JSON.stringify({
            classroomPathSha: CANDIDATE_SHA,
            openPath: { sourceSha: OPENPATH_SHA, contractSha256: contractSha },
          }),
          'utf8'
        );
        writeFileSync(
          join(bundleDir, 'release-bundle', 'openpath-promotion-contract.json'),
          contractBytes,
          'utf8'
        );
        writeFileSync(join(bundleDir, 'marker.txt'), 'safe\n', 'utf8');
      },
    });
    const writtenState = JSON.parse(readFileSync(join(orchestratorRoot, 'state.json'), 'utf8'));
    assert.deepEqual(writtenState, {
      tag: 'v1.2.3',
      rcRunId: RC_RUN_ID,
      releaseId: RELEASE_ID,
      classroomPathSha: CANDIDATE_SHA,
      openpathSha: OPENPATH_SHA,
      openpathContractSha256: contractSha,
      steps: {
        'verify-staging-exact': { status: 'success', seconds: 1 },
      },
    });
    assert.match(
      readFileSync(join(orchestratorRoot, 'bundle', 'staging-release.env'), 'utf8'),
      /^STAGING_RELEASE_ID=/u
    );
    assert.equal(readFileSync(join(orchestratorRoot, 'bundle', 'marker.txt'), 'utf8'), 'safe\n');
  });

  test('fails when the bundle JSON or OpenPath contract is missing', () => {
    for (const missing of [
      'classroompath-release-bundle.json',
      'openpath-promotion-contract.json',
    ]) {
      const root = makeTempRoot();
      const labStateFile = writeLabState(root);
      assert.throws(
        () =>
          preparePromotionState({
            rcRunId: RC_RUN_ID,
            repo: 'example/ClassroomPath',
            labStateFile,
            orchestratorRoot: join(root, 'orch'),
            expectedTag: 'v1.2.3',
            expectedSha: CANDIDATE_SHA,
            runResolve: ({ stateDir }: { stateDir: string }) => {
              const bundleDir = join(stateDir, 'bundle');
              mkdirSync(join(bundleDir, 'release-bundle'), { recursive: true });
              writeFileSync(join(bundleDir, 'staging-release.env'), validEnvText(), 'utf8');
              if (missing !== 'classroompath-release-bundle.json') {
                writeFileSync(
                  join(bundleDir, 'release-bundle', 'classroompath-release-bundle.json'),
                  JSON.stringify({
                    classroomPathSha: CANDIDATE_SHA,
                    openPath: {
                      sourceSha: OPENPATH_SHA,
                      contractSha256: CONTRACT_SHA,
                    },
                  }),
                  'utf8'
                );
              }
              if (missing !== 'openpath-promotion-contract.json') {
                writeFileSync(
                  join(bundleDir, 'release-bundle', 'openpath-promotion-contract.json'),
                  '{}',
                  'utf8'
                );
              }
            },
          }),
        new RegExp(missing.replace(/[.]/gu, '\\.'), 'u')
      );
    }
  });

  test('does not trim surrounding whitespace from rc_run_id', () => {
    const root = makeTempRoot();
    const labStateFile = writeLabState(root);
    assert.throws(
      () =>
        preparePromotionState({
          rcRunId: ` ${RC_RUN_ID} `,
          repo: 'example/ClassroomPath',
          labStateFile,
          orchestratorRoot: join(root, 'orch'),
          expectedTag: 'v1.2.3',
          expectedSha: CANDIDATE_SHA,
          runResolve: () => {
            throw new Error('resolve must not run for an invalid rc_run_id');
          },
        }),
      /rc-run-id/u
    );
  });
});
