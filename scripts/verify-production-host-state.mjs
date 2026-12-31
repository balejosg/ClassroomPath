// @ts-check
/**
 * Read-only verification of the REAL production host release state.
 *
 * A green GitHub run is not proof that a release is live: a partial rerun can turn
 * green after rollback-production already reverted the host. The only authority is
 * the host's release-state directory.
 *
 * Invoked by: release-promote.mjs step `verify-production-host-state`, and by the
 * `verify-production-host-state` job in deploy.yml after reading the state files over SSH.
 * Usage: node scripts/verify-production-host-state.mjs --tag vX.Y.Z [--app-sha SHA] [--openpath-sha SHA]
 *        node scripts/verify-production-host-state.mjs --current-images-file <path> --deployment-phase-file <path> --app-sha <sha> --openpath-sha <sha>
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { assertDeployTargetReady, getDeployTarget } from './deploy-targets.mjs';
import { parseRuntimeEnvironmentText } from './lib/deployed-release-state.mjs';
import { readEnvFileIfPresent } from './lib/env-local.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Pure comparison of host state files against the expected release identity.
 *
 * @param {{ currentImagesText: string, deploymentPhaseText: string, expected: { appSha: string, openpathSha: string } }} input
 * @returns {{ ok: boolean, failures: string[], observed: Record<string, string> }}
 */
export function evaluateProductionHostState({ currentImagesText, deploymentPhaseText, expected }) {
  const failures = [];
  const current = parseRuntimeEnvironmentText(currentImagesText);
  const phase = parseRuntimeEnvironmentText(deploymentPhaseText);
  const observed = {
    APP_SHA: String(current.APP_SHA ?? ''),
    OPENPATH_SHA: String(current.OPENPATH_SHA ?? ''),
    OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT: String(
      current.OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT ?? ''
    ),
    DEPLOYMENT_PHASE: String(phase.DEPLOYMENT_PHASE ?? ''),
    ROLLBACK_ATTEMPTED: String(phase.ROLLBACK_ATTEMPTED ?? ''),
  };
  const expectEqual = (key, want) => {
    if (observed[key] !== want) {
      failures.push(`${key}=${observed[key] || '<missing>'} (expected ${want})`);
    }
  };
  expectEqual('APP_SHA', expected.appSha);
  expectEqual('OPENPATH_SHA', expected.openpathSha);
  expectEqual('OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT', expected.openpathSha);
  expectEqual('DEPLOYMENT_PHASE', 'COMMITTED');
  expectEqual('ROLLBACK_ATTEMPTED', '0');
  return { ok: failures.length === 0, failures, observed };
}

/**
 * @param {{ deployRoot: string, readRemoteFile: (path: string) => Promise<string>, expected: { appSha: string, openpathSha: string } }} input
 */
export async function verifyProductionHostState({ deployRoot, readRemoteFile, expected }) {
  const stateDir = `${String(deployRoot).replace(/\/+$/, '')}/release-state`;
  const currentImagesText = await readRemoteFile(`${stateDir}/current-images.env`);
  const deploymentPhaseText = await readRemoteFile(`${stateDir}/deployment-phase.env`);
  return evaluateProductionHostState({ currentImagesText, deploymentPhaseText, expected });
}

/** Build a read-only SSH reader from the existing deploy config conventions. */
export function createSshRemoteFileReader({ env, run = execFileAsync }) {
  const target = getDeployTarget('production');
  assertDeployTargetReady('production', target, ['publicUrl']);
  const host =
    env.DEPLOY_HOST ||
    String(target.publicUrl ?? '')
      .replace(/^https?:\/\//, '')
      .split('/')[0];
  const user = env.DEPLOY_USER;
  const keyPath = String(env.DEPLOY_SSH_KEY ?? '').replace(/^~(?=\/)/, homedir());
  if (!host || !user) {
    throw new Error('DEPLOY_HOST (or production publicUrl) and DEPLOY_USER must be configured');
  }
  if (!keyPath) {
    throw new Error('DEPLOY_SSH_KEY must be set for production host state verification');
  }
  if (!existsSync(keyPath)) {
    throw new Error('Production SSH key not found (set DEPLOY_SSH_KEY)');
  }
  return async (remotePath) => {
    const { stdout } = await run('ssh', [
      '-F',
      env.DEPLOY_SSH_CONFIG || '/dev/null',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      `StrictHostKeyChecking=${env.DEPLOY_SSH_STRICT_HOSTKEY || 'accept-new'}`,
      '-i',
      keyPath,
      '-p',
      String(env.DEPLOY_PORT || '22'),
      `${user}@${host}`,
      `cat ${JSON.stringify(remotePath)}`,
    ]);
    return String(stdout);
  };
}

function parseArgs(argv) {
  /** @type {Record<string, string | undefined>} */
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    args[argv[i].replace(/^--/, '')] = argv[i + 1];
  }
  return args;
}

function isFileMode(args) {
  return args['current-images-file'] !== undefined || args['deployment-phase-file'] !== undefined;
}

function readLocalStateFile(filePath) {
  const fileName = basename(filePath);
  try {
    return readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new Error(`Production host state file is missing: ${fileName}`);
    }
    throw new Error(`Production host state file could not be read: ${fileName}`);
  }
}

/**
 * CLI mode used by the deploy workflow after it reads the state files over SSH.
 * It deliberately prints only file base names, never the server-side path.
 *
 * @param {Record<string, string | undefined>} args
 */
function verifyLocalStateFiles(args) {
  const currentImagesFile = args['current-images-file'];
  const deploymentPhaseFile = args['deployment-phase-file'];
  const appSha = args['app-sha'];
  const openpathSha = args['openpath-sha'];
  const missing = [
    ['--current-images-file', currentImagesFile],
    ['--deployment-phase-file', deploymentPhaseFile],
    ['--app-sha', appSha],
    ['--openpath-sha', openpathSha],
  ]
    .filter(([, value]) => !value)
    .map(([flag]) => flag);
  if (missing.length > 0) {
    throw new Error(
      `Usage: verify-production-host-state.mjs --current-images-file <path> --deployment-phase-file <path> --app-sha <sha> --openpath-sha <sha> (missing ${missing.join(', ')})`
    );
  }
  const currentImagesText = readLocalStateFile(String(currentImagesFile));
  const deploymentPhaseText = readLocalStateFile(String(deploymentPhaseFile));
  const result = evaluateProductionHostState({
    currentImagesText,
    deploymentPhaseText,
    expected: { appSha: String(appSha), openpathSha: String(openpathSha) },
  });
  if (!result.ok) {
    throw new Error(
      `Production host state does not match the release (production may have been rolled back):\n${result.failures.join(
        '\n'
      )}`
    );
  }
  return result;
}

async function git(...args) {
  const { stdout } = await execFileAsync('git', args, { cwd: projectRoot });
  return String(stdout).trim();
}

export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const args = parseArgs(argv);
  if (isFileMode(args)) {
    return verifyLocalStateFiles(args);
  }
  if (!args.tag) {
    throw new Error('Usage: verify-production-host-state.mjs --tag <vX.Y.Z>');
  }
  const mergedEnv = readEnvFileIfPresent({ ...env }, join(projectRoot, '.env.local'));
  const appSha = args['app-sha'] || (await git('rev-list', '-n', '1', args.tag));
  const openpathSha =
    args['openpath-sha'] || (await git('rev-parse', `${appSha}:upstream/openpath`));
  const deployRoot = mergedEnv.CLASSROOMPATH_DEPLOY_ROOT;
  if (!deployRoot) {
    throw new Error('CLASSROOMPATH_DEPLOY_ROOT must be set to the private production deploy root');
  }
  const readRemoteFile = deps.readRemoteFile ?? createSshRemoteFileReader({ env: mergedEnv });
  const result = await verifyProductionHostState({
    deployRoot,
    readRemoteFile,
    expected: { appSha, openpathSha },
  });
  if (!result.ok) {
    throw new Error(
      `Production host state does not match ${args.tag} (production may have been rolled back): ${result.failures.join(
        '; '
      )}`
    );
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (result) => {
      process.stdout.write(`Production host state verified: ${JSON.stringify(result.observed)}\n`);
    },
    (error) => {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
  );
}
