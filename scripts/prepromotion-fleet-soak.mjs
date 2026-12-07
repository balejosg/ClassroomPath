#!/usr/bin/env node
// @ts-check
/**
 * CLI entry point for the fleet canary soak pre-promotion gate.
 *
 * Invoked by: `scripts/verify-production-promotion-ready.sh`.
 * Usage: node scripts/prepromotion-fleet-soak.mjs verify --openpath-sha <sha> --changed-files <path>
 * Env: GH_TOKEN or GITHUB_TOKEN, CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON.
 * Exit: 0 eligible (or not required / overridden), 10 blocked, 1 the gate could not evaluate.
 */
import process from 'node:process';

import { runFleetSoakVerify } from './lib/prepromotion-fleet-soak.mjs';

const code = await runFleetSoakVerify({
  argv: process.argv.slice(2),
  env: process.env,
  fetchImpl: (url, init) => fetch(url, init),
  now: new Date(),
  log: (line) => console.log(line),
});
process.exit(code);
