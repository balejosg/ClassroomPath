// @ts-check

/**
 * Shared `.env.local` parser, merge helper, and placeholder-host validation for local
 * operator scripts.
 *
 * Invoked by: `release-status-collector.mjs` (release:status), `release-preflight.mjs`
 * (release:preflight), `check-operator-config.mjs`, `prepromotion-windows-evidence.mjs`,
 * `ghcr-preflight.mjs`, `runner-diagnostic-execution.mjs`, `windows-runner-target.mjs`,
 * `windows-runner-recovery.mjs`, and `run-windows-ajax-direct.mjs`.
 * Usage: (library module, not invoked directly)
 * Tested by `tests/check-operator-config.test.ts`, `tests/release-status.test.ts`,
 * `tests/release-preflight.test.ts`, and `tests/runner-diagnostic.test.ts`.
 */

import { existsSync, readFileSync } from 'node:fs';

export const PLACEHOLDER_HOSTS = Object.freeze({
  STAGING: 'staging-host.example.invalid',
  DEPLOY: 'classroompath.example.invalid',
  PROXMOX: 'proxmox-host.example.invalid',
});

/**
 * Parse `.env`-style text: ignores blank lines and `#` comments, splits on the first `=`,
 * trims keys/values, and strips paired surrounding single or double quotes.
 *
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseEnvText(text) {
  /** @type {Record<string, string>} */
  const entries = {};

  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const separatorIndex = line.indexOf('=');
    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    if (!key) {
      continue;
    }

    let value = line.slice(separatorIndex + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    entries[key] = value;
  }

  return entries;
}

/**
 * Read a `.env`-style file into an object, returning `{}` when it does not exist.
 *
 * @param {string} filePath
 * @returns {Record<string, string>}
 */
export function readEnvLocalEntries(filePath) {
  if (!existsSync(filePath)) {
    return {};
  }

  return parseEnvText(readFileSync(filePath, 'utf8'));
}

/**
 * Shared `.env.local` merge helper: fills in env vars that are present on disk but not
 * already set on the provided `env` object, without overwriting any key that's already set
 * (including keys present with an empty string).
 *
 * @param {Record<string, string | undefined>} env
 * @param {string} filePath
 * @returns {Record<string, string | undefined>}
 */
export function readEnvFileIfPresent(env, filePath) {
  if (!existsSync(filePath)) {
    return env;
  }

  const merged = { ...env };
  for (const [key, value] of Object.entries(readEnvLocalEntries(filePath))) {
    if (!(key in merged)) {
      merged[key] = value;
    }
  }

  return merged;
}

/**
 * True for values whose trimmed text ends in the RFC 2606 reserved `.invalid` TLD.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlaceholderHost(value) {
  return /(^|\.)invalid$/iu.test(String(value ?? '').trim());
}

/**
 * True for placeholder config values ending in `.example`, `.example.invalid`, or `.invalid`.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlaceholderConfigValue(value) {
  return /(\.example(\.invalid)?$)|(\.invalid$)/i.test(String(value ?? '').trim());
}

/**
 * @param {unknown} host
 * @param {{
 *   source?: string;
 *   missingMessage?: string;
 *   placeholderMessage?: (value: string) => string;
 * }} [options]
 * @returns {string}
 */
export function assertRealOperatorHost(host, options = {}) {
  const source = options.source ?? 'STAGING_HOST';
  const value = String(host ?? '').trim();
  if (!value) {
    throw new Error(
      options.missingMessage ??
        `${source} is required before touching a real host. Set it in .env.local or the environment.`
    );
  }
  if (isPlaceholderHost(value)) {
    throw new Error(
      options.placeholderMessage
        ? options.placeholderMessage(value)
        : `${source} resolved to placeholder host '${value}'. Set a real host in .env.local or the environment before touching a real host.`
    );
  }
  return value;
}
