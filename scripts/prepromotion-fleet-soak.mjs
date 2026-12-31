#!/usr/bin/env node
// @ts-check
/**
 * CLI entry point for the fleet canary soak pre-promotion gate.
 *
 * Invoked by: `scripts/verify-production-promotion-ready.sh` (verify), and `release:promote`
 * and `release:preflight` (promotion).
 * Usage: node scripts/prepromotion-fleet-soak.mjs verify --openpath-sha <sha> --changed-files <path>
 *        node scripts/prepromotion-fleet-soak.mjs promotion --openpath-sha <sha>
 *        (compares with the OpenPath that production is running, read over SSH)
 * Env: GH_TOKEN or GITHUB_TOKEN, DEPLOY_*, CLASSROOMPATH_DEPLOY_ROOT, CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON,
 *      optional FLEET_SOAK_RESULT_FILE to write the {openpathSha, result} JSON result.
 * Exit: 0 eligible (or not required / overridden), 10 blocked, 1 the gate could not evaluate.
 */
import { execFile } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { readEnvFileIfPresent } from './lib/env-local.mjs';
import { runFleetSoakVerify, runPromotionFleetSoak } from './lib/prepromotion-fleet-soak.mjs';
import { createSshRemoteFileReader } from './verify-production-host-state.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const common = {
  fetchImpl: (url, init) => fetch(url, init),
  now: new Date(),
  log: (line) => console.log(line),
};

/** @param {string[]} args */
async function runPromotion(args) {
  if (args.length !== 2 || args[0] !== '--openpath-sha') {
    console.log('usage: prepromotion-fleet-soak.mjs promotion --openpath-sha <sha>');
    return 1;
  }
  const env = readEnvFileIfPresent({ ...process.env }, join(projectRoot, '.env.local'));
  return runPromotionFleetSoak({
    ...common,
    env,
    openpathSha: args[1],
    deployRoot: String(env.CLASSROOMPATH_DEPLOY_ROOT ?? ''),
    // Built on first use so a missing SSH setting is reported as a gate error.
    readRemoteFile: (path) => createSshRemoteFileReader({ env })(path),
    listChangedFiles: async (fromSha, toSha) => {
      const { stdout } = await promisify(execFile)(
        'git',
        ['-C', 'upstream/openpath', 'diff', '--name-only', '--no-renames', fromSha, toSha],
        { cwd: projectRoot, maxBuffer: 64 * 1024 * 1024 }
      );
      return stdout;
    },
  });
}

const code =
  argv[0] === 'promotion'
    ? await runPromotion(argv.slice(1))
    : await runFleetSoakVerify({ ...common, argv, env: process.env });
process.exit(code);
