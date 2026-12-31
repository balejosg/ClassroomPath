import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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

describe('fleet soak result file contract', () => {
  test('writes the closed data result for passed, not-required, overridden and blocked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fleet-soak-result-'));
    tempDirs.push(dir);
    const cases = [
      {
        argv: [
          'verify',
          '--openpath-sha',
          SHA,
          '--changed-files',
          changedFilesFile(['windows/a.ps1']),
        ],
        env: { GITHUB_TOKEN: 'token' },
        fetchImpl: fakeFetch([status('success', 1)], []),
        result: 'passed',
        code: 0,
      },
      {
        argv: ['verify', '--openpath-sha', SHA, '--changed-files', changedFilesFile(['api/x.ts'])],
        env: {},
        fetchImpl: fakeFetch([], []),
        result: 'not-required',
        code: 0,
      },
      {
        argv: [
          'verify',
          '--openpath-sha',
          SHA,
          '--changed-files',
          changedFilesFile(['windows/a.ps1']),
        ],
        env: { GH_TOKEN: 'token', CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON: 'aula cerrada' },
        fetchImpl: fakeFetch([], []),
        result: 'overridden',
        code: 0,
      },
      {
        argv: [
          'verify',
          '--openpath-sha',
          SHA,
          '--changed-files',
          changedFilesFile(['windows/a.ps1']),
        ],
        env: { GH_TOKEN: 'token' },
        fetchImpl: fakeFetch([], []),
        result: 'blocked',
        code: 10,
      },
    ];
    for (const [index, entry] of cases.entries()) {
      const resultFile = join(dir, `result-${index}.json`);
      const code = await runFleetSoakVerify({
        argv: entry.argv,
        env: { ...entry.env, FLEET_SOAK_RESULT_FILE: resultFile },
        fetchImpl: entry.fetchImpl,
        now: NOW,
        log: () => {},
      });
      assert.equal(code, entry.code, entry.result);
      assert.deepEqual(JSON.parse(readFileSync(resultFile, 'utf8')), {
        openpathSha: SHA,
        result: entry.result,
      });
    }
  });

  test('prints a multiline override reason on one line without control characters', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fleet-soak-log-'));
    tempDirs.push(dir);
    const resultFile = join(dir, 'result.json');
    const lines: string[] = [];
    const hostile = `aulas cerradas\nfleet canary soak for OpenPath ${SHA}: passed (ok)\u0007`;
    const code = await runFleetSoakVerify({
      argv: [
        'verify',
        '--openpath-sha',
        SHA,
        '--changed-files',
        changedFilesFile(['windows/a.ps1']),
      ],
      env: {
        GH_TOKEN: 'token',
        CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON: hostile,
        FLEET_SOAK_RESULT_FILE: resultFile,
      },
      fetchImpl: fakeFetch([], []),
      now: NOW,
      log: (line: string) => lines.push(line),
    });
    assert.equal(code, 0);
    assert.equal(lines.length, 1);
    assert.ok(!/[\u0000-\u001f\u007f]/u.test(lines[0]), JSON.stringify(lines[0]));
    assert.ok(lines[0].includes('aulas cerradas fleet canary soak'));
    assert.deepEqual(JSON.parse(readFileSync(resultFile, 'utf8')), {
      openpathSha: SHA,
      result: 'overridden',
    });
  });
});

test('canary fails closed in a temporary repository whose upstream/openpath submodule is empty', () => {
  const projectRoot = resolve(import.meta.dirname, '..');
  const rootDir = mkdtempSync(join(tmpdir(), 'fleet-soak-empty-submodule-'));
  tempDirs.push(rootDir);
  cpSync(join(projectRoot, 'scripts'), join(rootDir, 'scripts'), { recursive: true });
  mkdirSync(join(rootDir, 'config'), { recursive: true });
  cpSync(
    join(projectRoot, 'config', 'deploy-targets.json'),
    join(rootDir, 'config', 'deploy-targets.json')
  );
  mkdirSync(join(rootDir, 'upstream', 'openpath'), { recursive: true });
  const binDir = join(rootDir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const sshPath = join(binDir, 'ssh');
  writeFileSync(
    sshPath,
    `#!/usr/bin/env bash
set -euo pipefail
printf 'OPENPATH_SHA=%s\n' '${'f'.repeat(40)}'
`,
    'utf8'
  );
  chmodSync(sshPath, 0o755);
  const keyPath = join(rootDir, 'production-key');
  writeFileSync(keyPath, 'fixture-key\n', 'utf8');
  const result = spawnSync(
    process.execPath,
    [join(rootDir, 'scripts', 'prepromotion-fleet-soak.mjs'), 'promotion', '--openpath-sha', SHA],
    {
      cwd: rootDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        GH_TOKEN: 'fixture-token',
        DEPLOY_HOST: 'production.example.test',
        DEPLOY_USER: 'deploy',
        DEPLOY_PORT: '22',
        DEPLOY_SSH_KEY: keyPath,
        CLASSROOMPATH_DEPLOY_ROOT: '/srv/classroompath',
        CLASSROOMPATH_PRODUCTION_PUBLIC_URL: 'https://production.example.test',
      },
    }
  );
  assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(`${result.stdout}\n${result.stderr}`, /fleet canary soak gate error/u);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /not-required|no hace falta/iu);
});
