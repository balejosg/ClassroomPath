import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';

import {
  evaluateFleetSoak,
  FLEET_SOAK_CONTEXT,
  runFleetSoakVerify,
  runPromotionFleetSoak,
} from '../scripts/lib/prepromotion-fleet-soak.mjs';

const NOW = new Date('2026-12-07T12:00:00Z');
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function status(state: string, hoursAgo: number, context = FLEET_SOAK_CONTEXT) {
  return {
    context,
    state,
    updated_at: new Date(NOW.getTime() - hoursAgo * 3600_000).toISOString(),
  };
}

function changedFilesFile(lines: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-soak-'));
  tempDirs.push(dir);
  const path = join(dir, 'changed.txt');
  writeFileSync(path, lines.join('\n') + '\n');
  return path;
}

describe('evaluateFleetSoak', () => {
  test('not required when no windows files changed', () => {
    const result = evaluateFleetSoak({
      changedFiles: ['api/src/server.ts', 'linux/lib/dns.sh'],
      statuses: [],
      now: NOW,
    });
    assert.equal(result.result, 'not-required');
  });

  test('required for windows, rust, firefox-extension and the agent release builder', () => {
    for (const file of [
      'windows/lib/Common.psm1',
      'rust/crates/openpath-native-host/src/host.rs',
      'firefox-extension/manifest.json',
      'scripts/build-windows-agent-release.mjs',
    ]) {
      const result = evaluateFleetSoak({ changedFiles: [file], statuses: [], now: NOW });
      assert.equal(result.result, 'blocked', file);
    }
  });

  test('blocked when status pending', () => {
    const result = evaluateFleetSoak({
      changedFiles: ['windows/a.ps1'],
      statuses: [status('pending', 1)],
      now: NOW,
    });
    assert.equal(result.result, 'blocked');
    assert.match(result.reason, /pending/);
  });

  test('blocked when there is no soak status', () => {
    const result = evaluateFleetSoak({
      changedFiles: ['windows/a.ps1'],
      statuses: [status('success', 1, 'ci/other')],
      now: NOW,
    });
    assert.equal(result.result, 'blocked');
    assert.match(result.reason, /no fleet-canary\/soak status/);
  });

  test('passed when latest soak status is success', () => {
    const result = evaluateFleetSoak({
      changedFiles: ['windows/a.ps1'],
      statuses: [status('success', 2)],
      now: NOW,
    });
    assert.equal(result.result, 'passed');
  });

  test('latest status wins over older success', () => {
    const result = evaluateFleetSoak({
      changedFiles: ['windows/a.ps1'],
      statuses: [status('success', 5), status('failure', 1)],
      now: NOW,
    });
    assert.equal(result.result, 'blocked');
    assert.match(result.reason, /failure/);
  });

  test('evaluador parado when the latest status is older than 24 h', () => {
    const result = evaluateFleetSoak({
      changedFiles: ['windows/a.ps1'],
      statuses: [status('success', 25)],
      now: NOW,
    });
    assert.equal(result.result, 'blocked');
    assert.match(result.reason, /evaluador parado/);
  });

  test('evaluador parado when the latest status is in the future', () => {
    const result = evaluateFleetSoak({
      changedFiles: ['windows/a.ps1'],
      statuses: [status('success', -1)],
      now: NOW,
    });
    assert.equal(result.result, 'blocked');
    assert.match(result.reason, /evaluador parado/);
  });

  test('evaluador parado when updated_at is unreadable', () => {
    const result = evaluateFleetSoak({
      changedFiles: ['windows/a.ps1'],
      statuses: [{ context: FLEET_SOAK_CONTEXT, state: 'success', updated_at: 'ayer' }],
      now: NOW,
    });
    assert.equal(result.result, 'blocked');
    assert.match(result.reason, /evaluador parado/);
  });

  test('accepts a recent success just under 24 h', () => {
    const result = evaluateFleetSoak({
      changedFiles: ['windows/a.ps1'],
      statuses: [status('success', 23.9)],
      now: NOW,
    });
    assert.equal(result.result, 'passed');
  });

  test('override requires non-empty reason and is reported', () => {
    const blank = evaluateFleetSoak({
      changedFiles: ['windows/a.ps1'],
      statuses: [],
      now: NOW,
      override: '   ',
    });
    assert.equal(blank.result, 'blocked');
    const overridden = evaluateFleetSoak({
      changedFiles: ['windows/a.ps1'],
      statuses: [],
      now: NOW,
      override: 'vacaciones de Navidad',
    });
    assert.equal(overridden.result, 'overridden');
    assert.match(overridden.reason, /vacaciones de Navidad/);
  });
});

function fakeFetch(statuses: unknown[], calls: string[], httpStatus = 200) {
  return async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push(url);
    assert.match(String(init?.headers?.Authorization ?? ''), /^Bearer /);
    return {
      ok: httpStatus === 200,
      status: httpStatus,
      json: async () => statuses,
    };
  };
}

describe('runFleetSoakVerify', () => {
  test('blocked when success is on a different sha (statuses are requested by sha)', async () => {
    const calls: string[] = [];
    const lines: string[] = [];
    const code = await runFleetSoakVerify({
      argv: [
        'verify',
        '--openpath-sha',
        SHA,
        '--changed-files',
        changedFilesFile(['windows/a.ps1']),
      ],
      env: { GH_TOKEN: 'token' },
      fetchImpl: fakeFetch([], calls),
      now: NOW,
      log: (line: string) => lines.push(line),
    });
    assert.equal(code, 10);
    assert.equal(calls.length, 1);
    assert.match(calls[0], new RegExp(`/commits/${SHA}/statuses`));
    assert.doesNotMatch(calls[0], new RegExp(OTHER_SHA));
  });

  test('exit 0 when passed and never calls GitHub when not required', async () => {
    const calls: string[] = [];
    const notRequired = await runFleetSoakVerify({
      argv: ['verify', '--openpath-sha', SHA, '--changed-files', changedFilesFile(['api/x.ts'])],
      env: {},
      fetchImpl: fakeFetch([], calls),
      now: NOW,
      log: () => {},
    });
    assert.equal(notRequired, 0);
    assert.equal(calls.length, 0);
    const passed = await runFleetSoakVerify({
      argv: [
        'verify',
        '--openpath-sha',
        SHA,
        '--changed-files',
        changedFilesFile(['windows/a.ps1']),
      ],
      env: { GITHUB_TOKEN: 'token' },
      fetchImpl: fakeFetch([status('success', 1)], calls),
      now: NOW,
      log: () => {},
    });
    assert.equal(passed, 0);
  });

  test('override exits 0 and logs the reason', async () => {
    const lines: string[] = [];
    const code = await runFleetSoakVerify({
      argv: [
        'verify',
        '--openpath-sha',
        SHA,
        '--changed-files',
        changedFilesFile(['windows/a.ps1']),
      ],
      env: { GH_TOKEN: 'token', CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON: 'aula cerrada' },
      fetchImpl: fakeFetch([], []),
      now: NOW,
      log: (line: string) => lines.push(line),
    });
    assert.equal(code, 0);
    assert.ok(lines.some((line) => line.includes('aula cerrada')));
  });

  test('exit 1 when GitHub cannot be read, the sha is invalid or the token is missing', async () => {
    const changed = changedFilesFile(['windows/a.ps1']);
    const base = { now: NOW, log: () => {} };
    assert.equal(
      await runFleetSoakVerify({
        ...base,
        argv: ['verify', '--openpath-sha', SHA, '--changed-files', changed],
        env: { GH_TOKEN: 'token' },
        fetchImpl: fakeFetch([], [], 502),
      }),
      1
    );
    assert.equal(
      await runFleetSoakVerify({
        ...base,
        argv: ['verify', '--openpath-sha', 'nope', '--changed-files', changed],
        env: { GH_TOKEN: 'token' },
        fetchImpl: fakeFetch([], []),
      }),
      1
    );
    assert.equal(
      await runFleetSoakVerify({
        ...base,
        argv: ['verify', '--openpath-sha', SHA, '--changed-files', changed],
        env: {},
        fetchImpl: fakeFetch([], []),
      }),
      1
    );
  });

  test('exit 1 when the changed-files list cannot be read', async () => {
    const code = await runFleetSoakVerify({
      argv: ['verify', '--openpath-sha', SHA, '--changed-files', '/nonexistent/changed.txt'],
      env: { GH_TOKEN: 'token' },
      fetchImpl: fakeFetch([], []),
      now: NOW,
      log: () => {},
    });
    assert.equal(code, 1);
  });
});

describe('runPromotionFleetSoak', () => {
  const PRODUCTION = 'f'.repeat(40);

  function run(overrides: Record<string, unknown> = {}) {
    const lines: string[] = [];
    const calls: string[] = [];
    const diffs: string[][] = [];
    const code = runPromotionFleetSoak({
      openpathSha: SHA,
      deployRoot: '/srv/example/',
      readRemoteFile: async (path: string) => {
        assert.equal(path, '/srv/example/release-state/current-images.env');
        return `OPENPATH_SHA=${PRODUCTION}\n`;
      },
      listChangedFiles: async (from: string, to: string) => {
        diffs.push([from, to]);
        return 'windows/a.ps1\n';
      },
      env: { GH_TOKEN: 'token' },
      fetchImpl: fakeFetch([status('success', 1)], calls),
      now: NOW,
      log: (line: string) => lines.push(line),
      ...overrides,
    });
    return { code, lines, diffs, calls };
  }

  test('compares the candidate with the OpenPath production is running', async () => {
    const result = run();
    assert.equal(await result.code, 0);
    assert.deepEqual(result.diffs, [[PRODUCTION, SHA]]);
    assert.equal(result.calls.length, 1);
  });

  test('blocks without an approved soak and accepts a reasoned exception', async () => {
    assert.equal(await run({ fetchImpl: fakeFetch([], []) }).code, 10);
    const excepted = run({
      fetchImpl: fakeFetch([], []),
      env: { GH_TOKEN: 'token', CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON: 'mismo árbol' },
    });
    assert.equal(await excepted.code, 0);
    assert.ok(excepted.lines.some((line) => line.includes('mismo árbol')));
  });

  test('needs no soak when production already runs the same Windows files', async () => {
    const result = run({
      listChangedFiles: async () => 'api/src/a.ts\n',
      fetchImpl: fakeFetch([], []),
    });
    assert.equal(await result.code, 0);
  });

  test('fails closed when production or the diff cannot be read', async () => {
    const failing = async () => {
      throw new Error('unreachable');
    };
    assert.equal(await run({ readRemoteFile: failing }).code, 1);
    assert.equal(await run({ readRemoteFile: async () => 'APP_SHA=x\n' }).code, 1);
    assert.equal(await run({ listChangedFiles: failing }).code, 1);
    assert.equal(await run({ deployRoot: '' }).code, 1);
  });
});
