#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"
# shellcheck source=lib/deploy-container-platform.sh
source "$SCRIPT_DIR/lib/deploy-container-platform.sh"

require_cmd node
require_cmd ssh

usage() {
  cat <<'EOF'
Usage: bash scripts/verify-production-host-readiness.sh [deploy-host]

Read-only preflight for a production host candidate before updating DEPLOY_HOST
or creating a production tag. The host architecture must match the configured
production server container platform.

Environment:
  DEPLOY_HOST                 Production host to check when no argument is passed
  DEPLOY_PORT                 SSH port (default: 22)
  DEPLOY_USER                 SSH user (default: deploy)
  DEPLOY_SSH_KEY              Private key path
  DEPLOY_SSH_CONFIG           SSH client config file (default: /dev/null)
  DEPLOY_SSH_STRICT_HOSTKEY   StrictHostKeyChecking value (default: accept-new)
EOF
}

ENV_LOCAL="$PROJECT_ROOT/.env.local"
if [ -f "$ENV_LOCAL" ]; then
  load_env_file "$ENV_LOCAL" || true
fi

resolve_default_deploy_host() {
  local public_url
  public_url="$(node "$SCRIPT_DIR/deploy-targets.mjs" get production publicUrl)"
  public_url="${public_url#http://}"
  public_url="${public_url#https://}"
  printf '%s\n' "${public_url%%/*}"
}

DEPLOY_HOST="${1:-${DEPLOY_HOST:-$(resolve_default_deploy_host)}}"
DEPLOY_PORT="${DEPLOY_PORT:-22}"
DEPLOY_USER="${DEPLOY_USER:-}"
DEPLOY_SSH_CONFIG="${DEPLOY_SSH_CONFIG:-/dev/null}"
DEPLOY_SSH_STRICT_HOSTKEY="${DEPLOY_SSH_STRICT_HOSTKEY:-accept-new}"

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
  usage
  exit 0
fi

if [ -z "$DEPLOY_HOST" ]; then
  usage
  die "DEPLOY_HOST must be set or passed as the first argument" 1
fi

if [ -z "$DEPLOY_USER" ]; then
  usage
  die "DEPLOY_USER must be set before checking production host readiness" 1
fi

if [ -z "${DEPLOY_SSH_KEY:-}" ]; then
  die "DEPLOY_SSH_KEY must be set before checking production host readiness" 1
fi

DEPLOY_SSH_KEY="$(expand_tilde "$DEPLOY_SSH_KEY")"
if [ ! -f "$DEPLOY_SSH_KEY" ]; then
  die "Production SSH key not found: $DEPLOY_SSH_KEY" 1
fi

configure_deploy_container_platform "$(node "$SCRIPT_DIR/deploy-targets.mjs" get production containerPlatform)"

SSH_CMD=(
  ssh
  -F "$DEPLOY_SSH_CONFIG"
  -o "ConnectTimeout=10"
  -o "BatchMode=yes"
  -o "IdentitiesOnly=yes"
  -o "StrictHostKeyChecking=${DEPLOY_SSH_STRICT_HOSTKEY}"
  -i "$DEPLOY_SSH_KEY"
  -p "$DEPLOY_PORT"
  "${DEPLOY_USER}@${DEPLOY_HOST}"
)

log_info "Checking production host candidate: ${DEPLOY_USER}@${DEPLOY_HOST}:${DEPLOY_PORT}"

set +e
"${SSH_CMD[@]}" "classroompath-read host-readiness ${CLASSROOMPATH_CONTAINER_PLATFORM}"
readiness_status="$?"
set -e

if [ "$readiness_status" -eq 126 ] || [ "$readiness_status" -eq 127 ]; then
  die "Production host readiness failed: the SSH key or server does not allow the classroompath-read host-readiness command (exit $readiness_status)" "$readiness_status"
fi
if [ "$readiness_status" -ne 0 ]; then
  die "Production host readiness failed (exit $readiness_status)" "$readiness_status"
fi

log_success "Production host candidate is ready for $CLASSROOMPATH_CONTAINER_PLATFORM promotion gates"
