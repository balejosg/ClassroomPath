import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  evaluateProductionHostState,
  main,
  verifyProductionHostState,
} from '../scripts/verify-production-host-state.mjs';

const APP_SHA = 'a'.repeat(40);
const OPENPATH_SHA = 'b'.repeat(40);
const projectRoot = resolve(import.meta.dirname, '..');
const verifierScript = resolve(projectRoot, 'scripts/verify-production-host-state.mjs');

function currentImages(overrides: Record<string, string> = {}) {
  const values = {
    APP_SHA,
    OPENPATH_SHA,
    OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT: OPENPATH_SHA,
    ...overrides,
  };
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

function phase(overrides: Record<string, string> = {}) {
  const values = { DEPLOYMENT_PHASE: 'COMMITTED', ROLLBACK_ATTEMPTED: '0', ...overrides };
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

const expected = { appSha: APP_SHA, openpathSha: OPENPATH_SHA };

type FileModeState = {
  currentImagesText?: string;
  deploymentPhaseText?: string;
  omit?: 'current-images' | 'deployment-phase';
};

function writeFileModeState(state: FileModeState = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'classroompath-production-host-state-'));
  if (state.omit !== 'current-images') {
    writeFileSync(
      join(dir, 'current-images.env'),
      state.currentImagesText ?? currentImages(),
      'utf8'
    );
  }
  if (state.omit !== 'deployment-phase') {
    writeFileSync(join(dir, 'deployment-phase.env'), state.deploymentPhaseText ?? phase(), 'utf8');
  }
  return dir;
}

function runFileMode(stateDir: string, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(
    process.execPath,
    [
      verifierScript,
      '--current-images-file',
      join(stateDir, 'current-images.env'),
      '--deployment-phase-file',
      join(stateDir, 'deployment-phase.env'),
      '--app-sha',
      APP_SHA,
      '--openpath-sha',
      OPENPATH_SHA,
    ],
    { cwd: projectRoot, encoding: 'utf8', env }
  );
}

describe('verify-production-host-state', () => {
  it('accepts a committed host that matches the tag identity', () => {
    const result = evaluateProductionHostState({
      currentImagesText: currentImages(),
      deploymentPhaseText: phase(),
      expected,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.failures, []);
  });

  it('fails when APP_SHA differs (host was rolled back to an older release)', () => {
    const result = evaluateProductionHostState({
      currentImagesText: currentImages({ APP_SHA: 'c'.repeat(40) }),
      deploymentPhaseText: phase(),
      expected,
    });
    assert.equal(result.ok, false);
    assert.match(result.failures.join('\n'), /APP_SHA=c{40}/);
  });

  it('fails on OPENPATH_SHA, template commit, phase and rollback flag mismatches', () => {
    const result = evaluateProductionHostState({
      currentImagesText: currentImages({
        OPENPATH_SHA: 'd'.repeat(40),
        OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT: 'e'.repeat(40),
      }),
      deploymentPhaseText: phase({ DEPLOYMENT_PHASE: 'ROLLED_BACK', ROLLBACK_ATTEMPTED: '1' }),
      expected,
    });
    assert.equal(result.ok, false);
    assert.equal(result.failures.length, 5 - 1);
    assert.match(result.failures.join('\n'), /DEPLOYMENT_PHASE=ROLLED_BACK/);
    assert.match(result.failures.join('\n'), /ROLLBACK_ATTEMPTED=1/);
  });

  it('reads both state files from the host release-state directory via the injected reader', async () => {
    const reads: string[] = [];
    const result = await verifyProductionHostState({
      deployRoot: '/srv/example/',
      expected,
      readRemoteFile: async (path: string) => {
        reads.push(path);
        return path.endsWith('current-images.env') ? currentImages() : phase();
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(reads, [
      '/srv/example/release-state/current-images.env',
      '/srv/example/release-state/deployment-phase.env',
    ]);
  });

  it('main rejects with a rollback hint when the host does not match', async () => {
    await assert.rejects(
      main(
        ['--tag', 'v9.9.9', '--app-sha', APP_SHA, '--openpath-sha', OPENPATH_SHA],
        { CLASSROOMPATH_DEPLOY_ROOT: '/srv/example' },
        {
          readRemoteFile: async (path: string) =>
            path.endsWith('current-images.env')
              ? currentImages({ APP_SHA: 'c'.repeat(40) })
              : phase({ ROLLBACK_ATTEMPTED: '1' }),
        }
      ),
      /may have been rolled back/
    );
  });
});

describe('verify-production-host-state file mode', () => {
  it('file mode passes when host state matches the release', () => {
    const stateDir = writeFileModeState();
    try {
      const result = runFileMode(stateDir);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Production host state verified/u);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('file mode fails on a rolled-back app sha', () => {
    const stateDir = writeFileModeState({
      currentImagesText: currentImages({ APP_SHA: 'c'.repeat(40) }),
    });
    try {
      const result = runFileMode(stateDir);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /APP_SHA=c{40}/u);
      assert.match(result.stderr, /expected a{40}/u);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('file mode fails when a rollback was attempted', () => {
    const stateDir = writeFileModeState({
      deploymentPhaseText: phase({ ROLLBACK_ATTEMPTED: '1' }),
    });
    try {
      const result = runFileMode(stateDir);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /ROLLBACK_ATTEMPTED=1 \(expected 0\)/u);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('file mode fails when a state file is missing', () => {
    const stateDir = writeFileModeState({ omit: 'deployment-phase' });
    try {
      const result = runFileMode(stateDir);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /deployment-phase\.env/u);
      assert.ok(
        !result.stderr.includes(stateDir),
        'file mode must not print the server-side state directory'
      );
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('file mode does not require the deploy root', () => {
    const stateDir = writeFileModeState();
    const env = { ...process.env };
    delete env.CLASSROOMPATH_DEPLOY_ROOT;
    try {
      const result = runFileMode(stateDir, env);
      assert.equal(result.status, 0, result.stderr);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
