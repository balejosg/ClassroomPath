import { resolvedFetch } from './resolved-fetch.js';

export interface CleanupLiveCanaryTargetOptions {
  baseUrl: string;
  requestOrigin?: string;
  adminToken?: string | null;
  organizationId?: string | null;
  email?: string | null;
  resolvedAddress?: string;
  timeoutMs?: number;
}

function normalizeTarget(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function redactToken(text: string, token: string): string {
  return token ? text.split(token).join('[redacted]') : text;
}

/**
 * Cleans up a live canary target through the internal token-protected endpoint.
 * Local runs without an admin token are a no-op; a 404 is tolerated during
 * staged rollouts, while authorization or server failures fail loudly.
 */
export async function cleanupLiveCanaryTarget(
  options: CleanupLiveCanaryTargetOptions
): Promise<Record<string, unknown> | null> {
  const adminToken = normalizeTarget(options.adminToken);
  if (!adminToken) {
    return null;
  }

  const organizationId = normalizeTarget(options.organizationId);
  const email = normalizeTarget(options.email);
  if (!organizationId && !email) {
    return null;
  }

  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? 30_000;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${adminToken}`,
    'Content-Type': 'application/json',
  };
  if (options.requestOrigin) {
    headers.Origin = options.requestOrigin;
  }

  try {
    const response = await resolvedFetch(
      `${baseUrl}/cp/internal/client-canary/cleanup`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...(organizationId ? { organizationId } : {}),
          ...(email ? { email } : {}),
        }),
        signal: controller.signal,
      },
      {
        resolvedAddress: options.resolvedAddress,
        timeoutMs,
      }
    );

    if (response.status === 404) {
      console.warn('Client canary cleanup endpoint is not available yet; skipping cleanup.');
      return null;
    }

    if (response.status === 200) {
      return (await response.json()) as Record<string, unknown>;
    }

    const body = redactToken(await response.text().catch(() => ''), adminToken);
    throw new Error(
      `Client canary cleanup failed with HTTP ${response.status}${body.trim() ? `: ${body.trim().slice(0, 500)}` : ''}`
    );
  } finally {
    clearTimeout(timeout);
  }
}
