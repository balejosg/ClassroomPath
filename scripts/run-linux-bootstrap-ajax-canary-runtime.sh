#!/usr/bin/env bash
set -euo pipefail

write_github_output() {
  local key="$1"
  local value="$2"

  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf '%s=%s\n' "$key" "$value" >> "$GITHUB_OUTPUT"
  fi
}

write_install_failure_artifact() {
  local message="$1"
  local attempts="${2:-1}"

  FAILURE_MESSAGE="$message" INSTALL_ATTEMPTS="$attempts" node -e 'const fs = require("node:fs"); const message = process.env.FAILURE_MESSAGE; const attempts = Number(process.env.INSTALL_ATTEMPTS); fs.writeFileSync("production-linux-ajax-auto-allow-canary.json", JSON.stringify({ success: false, boundarySource: "infrastructure", error: message, failureBoundary: { id: "linux-install-openpath", message }, installAttempts: attempts, retriedInstall: attempts > 1, diagnosticPhases: [{ id: "linux-install-openpath", status: "failed", message, evidence: { artifactWritten: true, installAttempts: attempts } }], artifactWritten: true }, null, 2));'
}

capture_linux_install_failure_diagnostics() {
  local attempt="$1"
  local target="${2:-linux-install-openpath.log}"

  # Keep this inside the artifact bundle: the previous canary only preserved
  # "E: Sub-process /usr/bin/dpkg returned an error code (1)" and could not
  # classify the failure. Every command is best-effort so diagnostics never
  # replace the real installer status.
  {
    echo
    echo "===== Linux install failure diagnostics (attempt ${attempt}) ====="
    echo "--- dpkg --audit ---"
    sudo dpkg --audit 2>&1 || true
    echo "--- /var/log/dpkg.log (tail) ---"
    sudo tail -n 120 /var/log/dpkg.log 2>&1 || true
    echo "--- /var/log/apt/term.log (tail) ---"
    sudo tail -n 160 /var/log/apt/term.log 2>&1 || true
    echo "--- /var/log/apt/history.log (tail) ---"
    sudo tail -n 40 /var/log/apt/history.log 2>&1 || true
    echo "--- /var/log/openpath.log (tail) ---"
    sudo tail -n 80 /var/log/openpath.log 2>&1 || true
    echo "--- systemctl status ---"
    sudo systemctl status dnsmasq openpath-dnsmasq.service openpath-dnsmasq.timer openpath-sse-listener.service openpath-runtime-dependency-apply.service --no-pager 2>&1 || true
    echo "--- journalctl ---"
    sudo journalctl -u dnsmasq -u openpath-dnsmasq.service -u openpath-runtime-dependency-apply.service --no-pager -n 120 2>&1 || true
    echo "--- openpath-dnsmasq package state ---"
    sudo dpkg-query -W -f='${Package} ${Version} ${Status}\n' openpath-dnsmasq 2>&1 || true
  } | tee -a "$target"
}

linux_install_retry_enabled() {
  [ "${LINUX_BOOTSTRAP_CANARY_RETRY_INSTALL:-0}" = "1" ]
}

run_linux_bootstrap_install() {
  local installer_path="$1"
  local max_attempts=1
  local attempt=1
  local status=0

  if linux_install_retry_enabled; then
    max_attempts=2
  fi

  while [ "$attempt" -le "$max_attempts" ]; do
    echo "===== Linux enrollment attempt ${attempt}/${max_attempts} =====" | tee -a linux-install-openpath.log
    set +e
    # A healthy install takes about a minute. Bound it so that two hung attempts plus the
    # 10m AJAX canary still fit in the 35m job and leave their evidence artifact.
    sudo env OPENPATH_ALLOW_DEFERRED_FIREFOX_REGISTRATION=1 \
      timeout --kill-after=30s 8m bash "$installer_path" 2>&1 | tee -a linux-install-openpath.log
    status="${PIPESTATUS[0]}"
    set -e

    if [ "$status" -eq 0 ]; then
      LINUX_INSTALL_ATTEMPTS_USED="$attempt"
      return 0
    fi

    capture_linux_install_failure_diagnostics "$attempt"

    if [ "$attempt" -lt "$max_attempts" ]; then
      echo "Linux enrollment attempt ${attempt}/${max_attempts} failed with status ${status}; retrying once after diagnostics" | tee -a linux-install-openpath.log
      timeout --kill-after=10s 120s sudo dpkg --configure -a 2>&1 | tee -a linux-install-openpath.log || true
      sleep "${LINUX_BOOTSTRAP_CANARY_INSTALL_RETRY_DELAY_SECONDS:-10}"
    fi

    attempt=$((attempt + 1))
  done

  LINUX_INSTALL_ATTEMPTS_USED="$max_attempts"
  return "$status"
}

write_runtime_failure_artifact() {
  local boundary_id="$1"
  local message="$2"

  FAILURE_BOUNDARY_ID="$boundary_id" FAILURE_MESSAGE="$message" node -e 'const fs = require("node:fs"); const id = process.env.FAILURE_BOUNDARY_ID; const message = process.env.FAILURE_MESSAGE; fs.writeFileSync("production-linux-ajax-auto-allow-canary.json", JSON.stringify({ success: false, boundarySource: "infrastructure", error: message, failureBoundary: { id, message }, diagnosticPhases: [{ id, status: "failed", message, evidence: { artifactWritten: true } }], artifactWritten: true }, null, 2));'
}

preserve_signed_firefox_extension() {
  local artifact_dir="$1"
  local extension_url="${LINUX_AJAX_AUTO_ALLOW_FIREFOX_EXTENSION_URL:-}"
  local explicit_extension_path="${LINUX_AJAX_AUTO_ALLOW_FIREFOX_EXTENSION_PATH:-}"

  if [ -n "$explicit_extension_path" ]; then
    if [ ! -s "$explicit_extension_path" ]; then
      echo "Explicit Firefox extension path is empty or missing: $explicit_extension_path" >&2
      return 1
    fi
    printf '%s\n' "$explicit_extension_path"
    return 0
  fi

  if [ -z "$extension_url" ]; then
    echo 'Linux bootstrap canary has no served Firefox extension URL to preserve.' >&2
    return 1
  fi

  local extension_path="$artifact_dir/openpath-firefox-extension.xpi"
  rm -f "$extension_path"
  if ! curl -fsSL --connect-timeout 10 --max-time 30 "$extension_url" -o "$extension_path"; then
    return 1
  fi
  if [ ! -s "$extension_path" ]; then
    echo "Downloaded Firefox extension is empty: $extension_url" >&2
    return 1
  fi
  printf '%s\n' "$extension_path"
}

pin_linux_bootstrap_canary_api_host() {
  local api_url="${LINUX_AJAX_AUTO_ALLOW_CANARY_API_URL:-}"
  if [ -z "$api_url" ]; then
    return 0
  fi

  local api_host
  api_host="$(API_URL="$api_url" node -e 'const value = process.env.API_URL; try { process.stdout.write(new URL(value).hostname); } catch { process.exit(0); }')"
  if [ -z "$api_host" ]; then
    return 0
  fi

  local api_ip
  api_ip="$(getent ahostsv4 "$api_host" | awk '{print $1; exit}')"
  if [ -z "$api_ip" ]; then
    echo "Could not pre-resolve $api_host before Linux bootstrap; continuing without /etc/hosts pin"
    return 0
  fi

  echo "Pinning $api_host to $api_ip for Linux bootstrap registration"
  printf '%s %s\n' "$api_ip" "$api_host" | sudo tee -a /etc/hosts >/dev/null
}

unpin_linux_bootstrap_canary_api_host() {
  # The /etc/hosts pin is only needed for initial registration, before the agent
  # configures dnsmasq. Once the agent is installed it protects the control-plane
  # domain through dnsmasq, but /etc/hosts (nsswitch "files" before "dns") shadows
  # that path and forces a direct-IP connection that the agent's bypass-resistance
  # firewall drops (UND_ERR_CONNECT_TIMEOUT on the remote canary-group fetch). Drop
  # the pin so post-install canary traffic resolves via the protected dnsmasq path,
  # exactly like a real enrolled Linux agent.
  local api_url="${LINUX_AJAX_AUTO_ALLOW_CANARY_API_URL:-}"
  if [ -z "$api_url" ]; then
    return 0
  fi

  local api_host
  api_host="$(API_URL="$api_url" node -e 'const value = process.env.API_URL; try { process.stdout.write(new URL(value).hostname); } catch { process.exit(0); }')"
  if [ -z "$api_host" ]; then
    return 0
  fi

  echo "Unpinning $api_host from /etc/hosts so post-install canary traffic resolves via the OpenPath dnsmasq protected-domain path"
  sudo sed -i "/[[:space:]]${api_host//./\\.}\$/d" /etc/hosts || true
  # dnsmasq read /etc/hosts when the agent started it, so it keeps answering with
  # the pinned IP from memory. Hosts-file answers never feed the agent's ipset=
  # allow set, so every NEW connection to the API host is dropped (connect
  # timeout) until something restarts dnsmasq -- and an update cycle that starts
  # first holds the cycle lock while it times out, stalling runtime-dependency
  # apply past the probe timeout. SIGHUP re-reads /etc/hosts and clears the cache,
  # so the next lookup goes upstream and populates the allow set.
  sudo pkill -HUP -x dnsmasq || true
}

restore_linux_bootstrap_canary_external_dns() {
  set +e
  echo "Restoring Linux runner DNS/connectivity after OpenPath canary runtime"

  if [ -n "${original_unprivileged_port_start:-}" ]; then
    sudo sysctl -w "net.ipv4.ip_unprivileged_port_start=$original_unprivileged_port_start" || true
  fi

  timeout --kill-after=5s 20s sudo systemctl stop openpath-sse-listener.service openpath-dnsmasq.timer openpath-dnsmasq.service dnsmasq || true
  timeout --kill-after=5s 20s sudo systemctl reset-failed dnsmasq || true

  if [ -x /usr/local/lib/openpath/uninstall.sh ]; then
    timeout --kill-after=5s 30s sudo /usr/local/lib/openpath/uninstall.sh --auto-yes || true
  elif command -v openpath >/dev/null 2>&1; then
    timeout --kill-after=5s 30s sudo openpath disable || true
  fi

  export DEBIAN_FRONTEND=noninteractive
  timeout --kill-after=5s 30s sudo apt-get purge -y openpath-dnsmasq || true

  sudo rm -f \
    /etc/systemd/system/dnsmasq.service.d/openpath-override.conf \
    /etc/systemd/system/dnsmasq.service.d/whitelist-override.conf \
    /etc/dnsmasq.d/openpath.conf \
    /etc/tmpfiles.d/openpath-dnsmasq.conf || true
  sudo rmdir /etc/systemd/system/dnsmasq.service.d 2>/dev/null || true
  sudo systemctl daemon-reload || true
  sudo systemctl reset-failed dnsmasq || true

  if command -v resolvectl >/dev/null 2>&1 && systemctl is-active --quiet systemd-resolved; then
    default_interface="$(ip route show default 2>/dev/null | awk '{print $5; exit}')"
    if [ -n "$default_interface" ]; then
      sudo resolvectl dns "$default_interface" 1.1.1.1 8.8.8.8 || true
    fi
    sudo resolvectl flush-caches || true
  else
    printf '%s\n' 'nameserver 1.1.1.1' 'nameserver 8.8.8.8' | sudo tee /etc/resolv.conf >/dev/null || true
  fi

  getent hosts raw.githubusercontent.com || getent hosts github.com || true
}

main() {
  trap restore_linux_bootstrap_canary_external_dns EXIT

  local artifact_dir="${LINUX_BOOTSTRAP_CANARY_ARTIFACT_DIR:-$PWD}"
  mkdir -p "$artifact_dir"
  cd "$artifact_dir"

  original_unprivileged_port_start="$(sysctl -n net.ipv4.ip_unprivileged_port_start 2>/dev/null || true)"
  sudo sysctl -w net.ipv4.ip_unprivileged_port_start=0
  pin_linux_bootstrap_canary_api_host

  local installer_path="${LINUX_BOOTSTRAP_CANARY_INSTALLER_PATH:-${RUNNER_TEMP:-}/linux-production-bootstrap-canary/install-openpath.sh}"
  : > linux-install-openpath.log
  : > linux-ajax-auto-allow-canary.log

  if [ ! -x "$installer_path" ]; then
    local message='Linux enrollment script was not downloaded before the AJAX canary.'
    write_github_output canary_result failure
    write_github_output failure_boundary_id linux-install-openpath
    write_github_output failure_boundary_message "$message"
    write_install_failure_artifact "$message" 0
    exit 1
  fi

  local firefox_extension_path=""
  if ! firefox_extension_path="$(preserve_signed_firefox_extension "$artifact_dir")"; then
    local message='Could not download the served signed Firefox extension before OpenPath changed networking.'
    write_github_output canary_result failure
    write_github_output failure_boundary_id firefox-extension-download
    write_github_output failure_boundary_message "$message"
    write_runtime_failure_artifact firefox-extension-download "$message"
    exit 1
  fi

  local install_status=0
  LINUX_INSTALL_ATTEMPTS_USED=0
  run_linux_bootstrap_install "$installer_path" || install_status=$?

  if [ "$install_status" -ne 0 ]; then
    local message='Linux enrollment script failed before the AJAX auto-allow canary could run.'
    write_github_output canary_result failure
    write_github_output failure_boundary_id linux-install-openpath
    write_github_output failure_boundary_message "$message"
    write_install_failure_artifact "$message" "$LINUX_INSTALL_ATTEMPTS_USED"
    exit "$install_status"
  fi

  unpin_linux_bootstrap_canary_api_host

  set +e
  LINUX_AJAX_AUTO_ALLOW_CANARY_PORT=80 \
    LINUX_AJAX_AUTO_ALLOW_FIREFOX_EXTENSION_PATH="$firefox_extension_path" \
    timeout --kill-after=30s 10m node scripts/linux-ajax-auto-allow-canary.mjs 2>&1 | tee linux-ajax-auto-allow-canary.log
  local ajax_status="${PIPESTATUS[0]}"
  set -e

  if [ "$ajax_status" -eq 0 ]; then
    write_github_output canary_result success
  fi

  exit "$ajax_status"
}

main "$@"
