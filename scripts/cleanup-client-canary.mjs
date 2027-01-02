#!/usr/bin/env node

/**
 * Deletes synthetic client-canary rows through the internal ClassroomPath cleanup endpoint.
 *
 * Invoked by: GitHub Actions canary workflows, scripts/create-production-*-bootstrap-canary.mjs,
 * direct AJAX diagnostics and operators.
 * Usage: node scripts/cleanup-client-canary.mjs
 * Env: CLIENT_CANARY_CLEANUP_URL, CLIENT_CANARY_CLEANUP_REQUEST_ORIGIN,
 *      CLIENT_CANARY_CLEANUP_ADMIN_TOKEN, CP_CLIENT_CANARY_ADMIN_TOKEN,
 *      CLIENT_CANARY_CLEANUP_ORGANIZATION_ID, CLIENT_CANARY_CLEANUP_EMAIL,
 *      CLIENT_CANARY_CLEANUP_ALLOW_NOT_IMPLEMENTED, CLIENT_CANARY_CLEANUP_BEST_EFFORT.
 */

import process from 'node:process';
import { pathToFileURL } from 'node:url';

const CLEANUP_PATH = '/cp/internal/client-canary/cleanup';
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const MAX_ATTEMPTS = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {string} text
 * @param {string} secret
 * @returns {string}
 */
function redactSecret(text, secret) {
  return secret ? text.split(secret).join('[redacted]') : text;
}

/**
 * @param {AbortSignal} signal
 * @param {RequestInit} init
 * @returns {RequestInit}
 */
function withSignal(signal, init) {
  return { ...init, signal };
}

/**
 * @typedef {Object} CleanupClientCanaryOptions
 * @property {string} apiUrl
 * @property {string | undefined} [requestOrigin]
 * @property {string | undefined} [adminToken]
 * @property {string | undefined} [organizationId]
 * @property {string | undefined} [email]
 * @property {number} [timeoutMs]
 * @property {boolean} [allowNotImplemented]
 * @property {typeof fetch} [fetchImpl]
 */

/**
 * @param {CleanupClientCanaryOptions} options
 * @returns {Promise<Record<string, unknown>>}
 */
export async function cleanupClientCanary(options) {
  const organizationId = options.organizationId?.trim() || undefined;
  const email = options.email?.trim() || undefined;

  if (!organizationId && !email) {
    return { status: 'skipped', reason: 'no_target' };
  }

  const adminToken = options.adminToken?.trim() || '';
  const bestEffort =
    options.allowNotImplemented === true || process.env.CLIENT_CANARY_CLEANUP_BEST_EFFORT === '1';
  if (!adminToken) {
    if (bestEffort) {
      process.stderr.write(
        'client canary cleanup skipped: CLIENT_CANARY_CLEANUP_ADMIN_TOKEN is not configured\n'
      );
      return { status: 'skipped', reason: 'missing_token' };
    }
    throw new Error('CLIENT_CANARY_CLEANUP_ADMIN_TOKEN is required to clean client canary data');
  }

  const baseUrl = options.apiUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('CLIENT_CANARY_CLEANUP_URL is required to clean client canary data');
  }

  const timeoutMs = options.timeoutMs ?? 30_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers = {
    Authorization: `Bearer ${adminToken}`,
    'Content-Type': 'application/json',
    ...(options.requestOrigin ? { Origin: options.requestOrigin } : {}),
  };
  const payload = {
    ...(organizationId ? { organizationId } : {}),
    ...(email ? { email } : {}),
  };

  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(
        `${baseUrl}${CLEANUP_PATH}`,
        withSignal(controller.signal, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
      );

      if (RETRYABLE_STATUSES.has(response.status) && attempt < MAX_ATTEMPTS) {
        await response.text().catch(() => '');
        await sleep(250 * attempt);
        continue;
      }

      if (response.status === 404 && options.allowNotImplemented) {
        await response.text().catch(() => '');
        process.stderr.write(
          'client canary cleanup skipped: server does not implement the cleanup endpoint yet\n'
        );
        return { status: 'not_implemented' };
      }

      if (response.status === 200) {
        return /** @type {Record<string, unknown>} */ (await response.json());
      }

      const bodyText = await response.text().catch(() => '');
      const snippet = redactSecret(bodyText.trim().slice(0, 500), adminToken);
      throw new Error(
        `client canary cleanup failed with HTTP ${response.status}${snippet ? `: ${snippet}` : ''}`
      );
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('client canary cleanup failed')) {
        throw error;
      }
      lastError = error;
      if (attempt < MAX_ATTEMPTS) {
        await sleep(250 * attempt);
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  const message = redactSecret(
    errorMessage(lastError ?? new Error('client canary cleanup failed')),
    adminToken
  );
  throw new Error(message);
}

async function main() {
  const result = await cleanupClientCanary({
    apiUrl: process.env.CLIENT_CANARY_CLEANUP_URL ?? '',
    requestOrigin: process.env.CLIENT_CANARY_CLEANUP_REQUEST_ORIGIN,
    adminToken:
      process.env.CLIENT_CANARY_CLEANUP_ADMIN_TOKEN || process.env.CP_CLIENT_CANARY_ADMIN_TOKEN,
    organizationId: process.env.CLIENT_CANARY_CLEANUP_ORGANIZATION_ID,
    email: process.env.CLIENT_CANARY_CLEANUP_EMAIL,
    allowNotImplemented: process.env.CLIENT_CANARY_CLEANUP_ALLOW_NOT_IMPLEMENTED === '1',
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

const isMain =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main().catch((error) => {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exit(1);
  });
}
