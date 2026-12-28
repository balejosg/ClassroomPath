import assert from 'node:assert/strict';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import process from 'node:process';
import { describe, test, type TestContext } from 'node:test';

import { withRelaxedFirefoxRemoteAutomationLocks } from '../scripts/lib/firefox-remote-automation-locks.mjs';
import { readProjectText } from './helpers/ops-contracts.ts';

const POSIX_ONLY = { skip: process.platform === 'win32' };

const LOCKED_LINES = [
  '// OpenPath autoconfig',
  'lockPref("remote.policy.disabled", true);',
  'lockPref("remote.active-protocols", 0);',
  'lockPref("devtools.debugger.remote-enabled", false);',
  'lockPref("devtools.chrome.enabled", false);',
  '',
];
const LOCKED = LOCKED_LINES.join('\n');
const RELAXED = [LOCKED_LINES[0], ...LOCKED_LINES.slice(3)].join('\n');

async function createFirefoxInstall(t: TestContext, config?: string | Buffer) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'firefox-locks-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const firefoxPath = join(directory, 'firefox');
  const configPath = join(directory, 'mozilla.cfg');
  await writeFile(firefoxPath, '');
  if (config !== undefined) await writeFile(configPath, config);
  return { directory, firefoxPath, configPath };
}

function errnoError(code: string) {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

describe('Firefox remote automation locks', () => {
  test('removes only the two remote locks while the action runs and restores them', async (t) => {
    const { firefoxPath, configPath } = await createFirefoxInstall(t, LOCKED);
    let during = '';

    const result = await withRelaxedFirefoxRemoteAutomationLocks(firefoxPath, async () => {
      during = await readFile(configPath, 'utf8');
      return 'session';
    });

    assert.equal(result, 'session');
    assert.equal(during, RELAXED);
    assert.equal(await readFile(configPath, 'utf8'), LOCKED);
  });

  test('keeps the locks relaxed until a thenable session settles', async (t) => {
    const { firefoxPath, configPath } = await createFirefoxInstall(t, LOCKED);

    const during = await withRelaxedFirefoxRemoteAutomationLocks(firefoxPath, () => ({
      then(resolve: (value: string) => void) {
        setTimeout(() => void readFile(configPath, 'utf8').then(resolve), 20);
      },
    }));

    assert.equal(during, RELAXED);
    assert.equal(await readFile(configPath, 'utf8'), LOCKED);
  });

  test('restores the original bytes and propagates the action error', async (t) => {
    const { firefoxPath, configPath } = await createFirefoxInstall(t, LOCKED);
    const failure = new Error('session not created');

    await assert.rejects(
      withRelaxedFirefoxRemoteAutomationLocks(firefoxPath, async () => {
        throw failure;
      }),
      (error) => error === failure
    );

    assert.equal(await readFile(configPath, 'utf8'), LOCKED);
  });

  test('preserves CRLF, non-UTF-8 bytes and a missing trailing newline', async (t) => {
    const original = Buffer.from(
      '// caf\xe9\r\n  lockPref("remote.policy.disabled", true);\r\n' +
        'lockPref("devtools.chrome.enabled", false);\r\nlockPref("remote.active-protocols", 0);',
      'latin1'
    );
    const { firefoxPath, configPath } = await createFirefoxInstall(t, original);
    let during = Buffer.alloc(0);

    await withRelaxedFirefoxRemoteAutomationLocks(firefoxPath, async () => {
      during = await readFile(configPath);
    });

    assert.deepEqual(
      during,
      Buffer.from('// caf\xe9\r\nlockPref("devtools.chrome.enabled", false);\r\n', 'latin1')
    );
    assert.deepEqual(await readFile(configPath), original);
  });

  test('does not write when there is nothing to relax', async (t) => {
    const unlocked = await createFirefoxInstall(t, 'lockPref("devtools.chrome.enabled", false);\n');
    const withoutConfig = await createFirefoxInstall(t);
    const writes: string[] = [];
    const firefoxPaths = [
      unlocked.firefoxPath,
      withoutConfig.firefoxPath,
      join(withoutConfig.directory, 'no-such-firefox'),
      null,
      '',
    ];

    for (const firefoxPath of firefoxPaths) {
      const result = await withRelaxedFirefoxRemoteAutomationLocks(firefoxPath, () => 'ran', {
        writeFile: async (path) => {
          writes.push(path);
        },
      });
      assert.equal(result, 'ran');
    }

    assert.deepEqual(writes, []);
  });

  test('relaxes the config next to the real binary behind a symlink', POSIX_ONLY, async (t) => {
    const { directory, firefoxPath, configPath } = await createFirefoxInstall(t, LOCKED);
    const linkDirectory = join(directory, 'bin');
    await mkdir(linkDirectory);
    const linkPath = join(linkDirectory, 'firefox-esr');
    await symlink(firefoxPath, linkPath);
    let during = '';

    await withRelaxedFirefoxRemoteAutomationLocks(linkPath, async () => {
      during = await readFile(configPath, 'utf8');
    });

    assert.equal(during, RELAXED);
    assert.equal(await readFile(configPath, 'utf8'), LOCKED);
  });

  for (const code of ['EACCES', 'EPERM']) {
    test(`writes through sudo tee on Linux after ${code}`, async (t) => {
      const { firefoxPath, configPath } = await createFirefoxInstall(t, LOCKED);
      const commands: { command: string; args: string[]; input: string }[] = [];

      await withRelaxedFirefoxRemoteAutomationLocks(firefoxPath, () => undefined, {
        platform: 'linux',
        writeFile: async () => {
          throw errnoError(code);
        },
        runCommand: async (command, args, input) => {
          commands.push({ command, args, input: input.toString('utf8') });
        },
      });

      assert.deepEqual(commands, [
        { command: 'sudo', args: ['-n', 'tee', configPath], input: RELAXED },
        { command: 'sudo', args: ['-n', 'tee', configPath], input: LOCKED },
      ]);
    });
  }

  test('never falls back to sudo on Windows', async (t) => {
    const { firefoxPath } = await createFirefoxInstall(t, LOCKED);
    t.mock.method(console, 'error', () => {});
    let ran = false;
    let sudoCalls = 0;

    await assert.rejects(
      withRelaxedFirefoxRemoteAutomationLocks(
        firefoxPath,
        () => {
          ran = true;
        },
        {
          platform: 'win32',
          writeFile: async () => {
            throw errnoError('EPERM');
          },
          runCommand: async () => {
            sudoCalls += 1;
          },
        }
      ),
      /EPERM/
    );

    assert.equal(ran, false);
    assert.equal(sudoCalls, 0);
  });

  test('pipes the bytes to the real sudo tee command', POSIX_ONLY, async (t) => {
    const { directory, firefoxPath, configPath } = await createFirefoxInstall(t, LOCKED);
    // Stand-in for passwordless sudo: accepts only `-n` and runs the rest unprivileged.
    const sudoPath = join(directory, 'sudo');
    await writeFile(sudoPath, '#!/bin/sh\n[ "$1" = "-n" ] || exit 64\nshift\nexec "$@"\n');
    await chmod(sudoPath, 0o755);
    const originalPath = process.env.PATH;
    process.env.PATH = `${directory}${delimiter}${originalPath}`;
    t.after(() => {
      process.env.PATH = originalPath;
    });
    const adapters = {
      platform: 'linux' as const,
      writeFile: async () => {
        throw errnoError('EACCES');
      },
    };
    let during = '';

    await withRelaxedFirefoxRemoteAutomationLocks(
      firefoxPath,
      async () => {
        during = await readFile(configPath, 'utf8');
      },
      adapters
    );

    assert.equal(during, RELAXED);
    assert.equal(await readFile(configPath, 'utf8'), LOCKED);

    await writeFile(sudoPath, '#!/bin/sh\necho "a password is required" >&2\nexit 1\n');
    t.mock.method(console, 'error', () => {});
    await assert.rejects(
      withRelaxedFirefoxRemoteAutomationLocks(firefoxPath, () => undefined, adapters),
      /sudo -n tee .*a password is required/
    );
  });

  test('surfaces a failed restore after a successful action', async (t) => {
    const { firefoxPath } = await createFirefoxInstall(t, LOCKED);
    const restoreFailure = errnoError('EIO');
    let writes = 0;

    await assert.rejects(
      withRelaxedFirefoxRemoteAutomationLocks(firefoxPath, () => 'session', {
        writeFile: async () => {
          writes += 1;
          if (writes === 2) throw restoreFailure;
        },
      }),
      (error: Error) =>
        /Failed to restore .*mozilla\.cfg/.test(error.message) && error.cause === restoreFailure
    );
  });

  test('quits the created session when the restore fails so no driver is orphaned', async (t) => {
    const { firefoxPath } = await createFirefoxInstall(t, LOCKED);
    let writes = 0;
    let quits = 0;
    const session = {
      quit: async () => {
        quits += 1;
        throw new Error('quit failed');
      },
    };

    await assert.rejects(
      withRelaxedFirefoxRemoteAutomationLocks(firefoxPath, () => session, {
        writeFile: async () => {
          writes += 1;
          if (writes === 2) throw errnoError('EIO');
        },
      }),
      /Failed to restore .*mozilla\.cfg/
    );
    assert.equal(quits, 1);
  });

  test('keeps the action error primary when the restore also fails', async (t) => {
    const { firefoxPath } = await createFirefoxInstall(t, LOCKED);
    const logged = t.mock.method(console, 'error', () => {});
    const actionFailure = new Error('session not created');
    const restoreFailure = errnoError('EIO');
    let writes = 0;

    await assert.rejects(
      withRelaxedFirefoxRemoteAutomationLocks(
        firefoxPath,
        async () => {
          throw actionFailure;
        },
        {
          writeFile: async () => {
            writes += 1;
            if (writes === 2) throw restoreFailure;
          },
        }
      ),
      (error) => error === actionFailure
    );

    assert.equal((actionFailure as Error & { restoreError?: Error }).restoreError, restoreFailure);
    assert.match(String(logged.mock.calls[0]?.arguments[0]), /Failed to restore .*mozilla\.cfg/);
  });

  test('wraps only the WebDriver session creation in each canary', () => {
    const sessions = [
      ['scripts/lib/windows-ajax-auto-allow-runtime.mjs', 'firefoxPath', 'builder'],
      ['scripts/linux-ajax-auto-allow-canary.mjs', 'openpathFirefoxBinary', 'new Builder\\(\\)'],
      ['scripts/linux-firefox-block-page-canary.mjs', 'firefoxBinary', 'new Builder\\(\\)'],
    ];

    for (const [script, binary, builder] of sessions) {
      assert.match(
        readProjectText(script),
        new RegExp(
          `await withRelaxedFirefoxRemoteAutomationLocks\\(\\s*${binary},\\s*\\(\\) =>\\s*` +
            `${builder}[^;]*?\\.build\\(\\)\\s*\\);`
        ),
        `${script} should create its session with the locks relaxed`
      );
    }
  });
});
