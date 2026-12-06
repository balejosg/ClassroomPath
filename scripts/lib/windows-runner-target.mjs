/**
 * Library: resolves the Proxmox host and VMID of the Windows runner VM that the direct Windows
 * diagnostics run on, so the canary and its post-run cleanup always target the same VM.
 *
 * Invoked by: `scripts/run-windows-ajax-direct.mjs` (canary target) and
 * `scripts/lib/prepromotion-windows-evidence.mjs` (prepromotion cleanup and fail-fast checks).
 * Env: WINDOWS_RUNNER_PROXMOX_HOST, PROXMOX_SSH_ALIAS (fallback), WINDOWS_RUNNER_VMID.
 */

export const DEFAULT_WINDOWS_RUNNER_PROXMOX_HOST = 'proxmox-host.example.invalid';

function firstNonEmpty(...values) {
  for (const value of values) {
    const trimmed = String(value ?? '').trim();
    if (trimmed) return trimmed;
  }
  return '';
}

/**
 * True for the committed `.invalid` placeholder hosts (RFC 2606 reserved TLD).
 *
 * @param {unknown} host
 * @returns {boolean}
 */
export function isPlaceholderHost(host) {
  return /(^|\.)invalid$/iu.test(String(host ?? '').trim());
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ proxmoxHost: string; vmid: string }}
 */
export function resolveWindowsRunnerTarget(env = process.env) {
  return {
    proxmoxHost:
      firstNonEmpty(env.WINDOWS_RUNNER_PROXMOX_HOST, env.PROXMOX_SSH_ALIAS) ||
      DEFAULT_WINDOWS_RUNNER_PROXMOX_HOST,
    vmid: firstNonEmpty(env.WINDOWS_RUNNER_VMID),
  };
}

/**
 * Throws before any ssh when the runner target is missing or still a placeholder.
 *
 * @param {{ proxmoxHost: string; vmid: string }} target
 * @param {{ purpose?: string }} [options]
 * @returns {{ proxmoxHost: string; vmid: string }}
 */
export function assertWindowsRunnerTargetReady(
  target,
  { purpose = 'Windows runner diagnostics' } = {}
) {
  if (isPlaceholderHost(target.proxmoxHost)) {
    throw new Error(
      `${purpose} require a real Proxmox host: set WINDOWS_RUNNER_PROXMOX_HOST (or PROXMOX_SSH_ALIAS) in .env.local or the environment (resolved placeholder '${target.proxmoxHost}').`
    );
  }
  if (!target.vmid) {
    throw new Error(
      `${purpose} require WINDOWS_RUNNER_VMID in .env.local or the environment so they target the Windows runner VM.`
    );
  }
  return target;
}
