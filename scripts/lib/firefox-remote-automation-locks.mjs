// @ts-check

/**
 * Temporarily removes the OpenPath `mozilla.cfg` locks that block Firefox remote automation while a
 * canary creates its WebDriver session, then restores the original bytes. Firefox reads the file
 * only at process start, so the relaxed window does not need to outlive the session creation.
 *
 * Invoked by: Imported by `scripts/linux-ajax-auto-allow-canary.mjs`,
 * `scripts/linux-firefox-block-page-canary.mjs` and `scripts/lib/windows-ajax-auto-allow-runtime.mjs`;
 * copied to the remote Windows workspace by `scripts/lib/runner-diagnostic-execution.mjs`;
 * tested by `firefox-remote-automation-locks.test.ts`.
 * Usage: (library module, not invoked directly)
 */

import { spawn } from 'node:child_process';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import process from 'node:process';

const REMOTE_AUTOMATION_LOCK_LINE = /^\s*lockPref\("remote\.(policy\.disabled|active-protocols)"/;

/**
 * @typedef {object} LockAdapters
 * @property {NodeJS.Platform} [platform]
 * @property {(path: string) => Promise<string>} [realpath]
 * @property {(path: string) => Promise<Buffer>} [readFile]
 * @property {(path: string, bytes: Buffer) => Promise<void>} [writeFile]
 * @property {(command: string, args: string[], input: Buffer) => Promise<void>} [runCommand]
 */

/**
 * @param {string} command
 * @param {string[]} args
 * @param {Buffer} input
 * @returns {Promise<void>}
 */
function runCommandWithInput(command, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${command} ${args.join(' ')} exited with ${code}: ${stderr.trim()}`));
    });
    // A command that exits without reading stdin raises EPIPE; 'close' reports that failure.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** @type {Required<LockAdapters>} */
const DEFAULT_ADAPTERS = {
  platform: process.platform,
  realpath: (path) => realpath(path),
  readFile: (path) => readFile(path),
  writeFile: (path, bytes) => writeFile(path, bytes),
  runCommand: runCommandWithInput,
};

/**
 * Reads the `mozilla.cfg` next to the real Firefox binary, or null when either one is missing.
 *
 * @param {string} firefoxPath
 * @param {Required<LockAdapters>} io
 */
async function readAutoConfig(firefoxPath, io) {
  try {
    const path = join(dirname(await io.realpath(firefoxPath)), 'mozilla.cfg');
    return { path, original: await io.readFile(path) };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** @param {Buffer} bytes */
function withoutRemoteAutomationLocks(bytes) {
  // latin1 maps every byte to one character, so the kept lines survive byte for byte.
  const lines = bytes.toString('latin1').split(/(?<=\n)/);
  const kept = lines.filter((line) => !REMOTE_AUTOMATION_LOCK_LINE.test(line));
  return Buffer.from(kept.join(''), 'latin1');
}

/**
 * Writes in place so the file keeps its owner and mode.
 *
 * @param {string} path
 * @param {Buffer} bytes
 * @param {Required<LockAdapters>} io
 */
async function writeInPlace(path, bytes, io) {
  try {
    await io.writeFile(path, bytes);
  } catch (error) {
    // The Linux canaries run as an unprivileged user with passwordless sudo.
    if (io.platform !== 'linux' || !['EACCES', 'EPERM'].includes(error.code)) throw error;
    await io.runCommand('sudo', ['-n', 'tee', path], bytes);
  }
}

/** @param {any} session */
async function quitSession(session) {
  await session?.quit?.();
}

/**
 * Runs `action` (the WebDriver session creation) with the remote automation locks removed from the
 * `mozilla.cfg` of `firefoxPath`. Without a binary path, config file or matching lock, it only runs
 * the action.
 *
 * @template T
 * @param {string | null | undefined} firefoxPath
 * @param {() => T} action
 * @param {LockAdapters} [adapters]
 * @returns {Promise<Awaited<T>>}
 */
export async function withRelaxedFirefoxRemoteAutomationLocks(firefoxPath, action, adapters = {}) {
  const io = { ...DEFAULT_ADAPTERS, ...adapters };
  const config = firefoxPath ? await readAutoConfig(firefoxPath, io) : null;
  const relaxed = config ? withoutRemoteAutomationLocks(config.original) : null;
  if (!config || !relaxed || relaxed.equals(config.original)) return await action();

  const restore = () => writeInPlace(config.path, config.original, io);
  const restoreMessage = `Failed to restore ${config.path} after relaxing the Firefox remote automation locks`;

  let session;
  try {
    await writeInPlace(config.path, relaxed, io);
    session = await action();
  } catch (error) {
    // The action error stays the primary one.
    await restore().catch((restoreError) => {
      error.restoreError = restoreError;
      console.error(`${restoreMessage}: ${restoreError.message}`);
    });
    throw error;
  }

  try {
    await restore();
  } catch (restoreError) {
    // The caller never receives the session, so nobody else could close its driver.
    await quitSession(session).catch(() => {});
    throw new Error(`${restoreMessage}: ${restoreError.message}`, { cause: restoreError });
  }
  return session;
}
