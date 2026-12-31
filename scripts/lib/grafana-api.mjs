/**
 * Library: shared Grafana HTTP client and env-file parsing for the observability apply scripts.
 *
 * Invoked by: Imported by `scripts/apply-grafana-alerts.mjs` and `scripts/apply-grafana-probes.mjs`.
 * Usage: (library module, not invoked directly)
 * Env: GRAFANA_SERVER and GRAFANA_TOKEN come from a KEY=VALUE file passed with --env-file.
 */
import { readFileSync } from 'node:fs';

export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** @param {string} filePath */
export function parseEnvFile(filePath) {
  /** @type {Record<string, string>} */
  const values = {};
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.replace(/^export\s+/u, '');
    const separator = withoutExport.indexOf('=');
    if (separator <= 0) continue;
    const key = withoutExport.slice(0, separator).trim();
    let value = withoutExport.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  const server = String(values.GRAFANA_SERVER ?? '')
    .trim()
    .replace(/\/+$/u, '');
  const token = String(values.GRAFANA_TOKEN ?? '').trim();
  if (!server) throw new Error('GRAFANA_SERVER is missing from the env file');
  if (!token) throw new Error('GRAFANA_TOKEN is missing from the env file');
  let parsed;
  try {
    parsed = new URL(server);
  } catch {
    throw new Error('GRAFANA_SERVER is not a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('GRAFANA_SERVER must be an http or https URL');
  }
  if (parsed.protocol === 'http:' && !LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error('GRAFANA_SERVER must use https unless it is a local server');
  }
  return { server, token, hostname: parsed.hostname };
}

/**
 * @param {{ server: string, token: string }} options
 */
export function createClient({ server, token }) {
  /**
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   */
  async function request(method, path, body) {
    let response;
    try {
      response = await fetch(`${server}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${method} ${path} failed: ${message.replaceAll(token, '[REDACTED]')}`);
    }
    const text = await response.text();
    /** @type {any} */
    let data = null;
    if (text.trim()) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!response.ok) {
      const detail =
        data && typeof data === 'object' && 'message' in data ? String(data.message) : text.trim();
      const safeDetail = detail.replaceAll(token, '[REDACTED]').slice(0, 1000);
      /** @type {any} */
      const error = new Error(
        `${method} ${path} returned HTTP ${String(response.status)}: ${safeDetail}`
      );
      error.status = response.status;
      throw error;
    }
    return { status: response.status, data };
  }
  return { request };
}
