import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  acquireWindowsRunner,
  buildAcquireWindowsRunnerScript,
  resolveWindowsRunnerWaitMinutes,
} from '../scripts/lib/windows-runner-lease.mjs';

const ACQUIRED = 'WINDOWS_RUNNER_LEASE=acquired paused=actions.runner.a, actions.runner.b\n';
const BUSY = 'WINDOWS_RUNNER_LEASE=busy blockers=runner-worker:Runner.Worker.exe:7300\n';

function createRunner(outputs: string[]) {
  let nowMs = 0;
  let calls = 0;
  const log: string[] = [];
  return {
    log,
    get calls() {
      return calls;
    },
    options: {
      waitMinutes: 10,
      now: () => nowMs,
      log: (line: string) => log.push(line),
      runGuest: () => {
        const output = outputs[Math.min(calls, outputs.length - 1)];
        calls += 1;
        nowMs += 240_000;
        return output;
      },
    },
  };
}

test('acquires the Windows runner at once when it is idle', () => {
  const runner = createRunner([ACQUIRED]);
  acquireWindowsRunner(runner.options);
  assert.equal(runner.calls, 1);
});

test('waits for the running job instead of failing', () => {
  const runner = createRunner([BUSY, BUSY, ACQUIRED]);
  acquireWindowsRunner(runner.options);
  assert.equal(runner.calls, 3);
  assert.match(runner.log.join('\n'), /Runner\.Worker\.exe:7300/u);
});

test('gives up with the blocking process when the wait runs out', () => {
  const runner = createRunner([BUSY]);
  assert.throws(
    () => acquireWindowsRunner(runner.options),
    /Windows runner is still busy after 10 minutes: runner-worker:Runner\.Worker\.exe:7300/u
  );
  assert.equal(runner.calls, 3);
});

test('rejects guest output that does not say whether the runner was acquired', () => {
  const runner = createRunner(['something else']);
  assert.throws(() => acquireWindowsRunner(runner.options), /unexpected result/u);
});

test('the guest script stops the runner services right after it sees them idle', () => {
  const script = buildAcquireWindowsRunnerScript({
    statePath: "C:\\it's\\state.json",
    windowSeconds: 240,
  });
  const idle = script.indexOf('$blockers = @(Get-RunnerBlockers)');
  const stop = script.indexOf('Stop-Service -Name $name -Force -NoWait');
  assert.ok(idle !== -1 && stop > idle);
  assert.doesNotMatch(script.slice(idle, stop), /Start-Sleep -Seconds/u);
  assert.match(script, /C:\\it''s\\state\.json/u);
  assert.match(script, /Start-Service/u, 'a failed acquisition must restart the services');
});

test('the wait defaults to 90 minutes and rejects invalid overrides', () => {
  assert.equal(resolveWindowsRunnerWaitMinutes({}), 90);
  assert.equal(resolveWindowsRunnerWaitMinutes({ WINDOWS_RUNNER_WAIT_MINUTES: '5' }), 5);
  assert.throws(
    () => resolveWindowsRunnerWaitMinutes({ WINDOWS_RUNNER_WAIT_MINUTES: 'soon' }),
    /WINDOWS_RUNNER_WAIT_MINUTES/u
  );
});

test('the direct canary reports an exit code of its own when it never got the runner', () => {
  const script = readFileSync(
    new URL('../scripts/run-windows-ajax-direct.mjs', import.meta.url),
    'utf8'
  );
  assert.match(
    script,
    /process\.exit\(runnerAcquired \? 1 : WINDOWS_RUNNER_NOT_ACQUIRED_EXIT_CODE\)/u
  );
});
