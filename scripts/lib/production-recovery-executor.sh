#!/usr/bin/env bash

set -euo pipefail

: "${CLASSROOMPATH_DEPLOY_ROOT:?Set CLASSROOMPATH_DEPLOY_ROOT to the private production deploy root.}"
APP_DIR="${APP_DIR:-$CLASSROOMPATH_DEPLOY_ROOT/app}"
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"

if [ -n "$SCRIPT_SOURCE" ]; then
  RECOVERY_SOURCE_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
  if [ -f "$RECOVERY_SOURCE_DIR/remote-bootstrap.sh" ] &&
    [ -f "$RECOVERY_SOURCE_DIR/remote-deploy-scaffold.sh" ]; then
    SCRIPT_DIR="$(cd "$RECOVERY_SOURCE_DIR/.." && pwd)"
  else
    SCRIPT_DIR="$RECOVERY_SOURCE_DIR"
  fi
else
  printf 'Stable recovery executor requires a transmitted or checked-out source path\n' >&2
  exit 1
fi

RECOVERY_LIB_DIR="$SCRIPT_DIR/lib"
PRODUCTION_RECOVERY_AUTHORITY_PREFLIGHT_ONLY="${PRODUCTION_RECOVERY_AUTHORITY_PREFLIGHT_ONLY:-0}"
if [ "${1:-}" = "--authority-preflight-only" ]; then
  PRODUCTION_RECOVERY_AUTHORITY_PREFLIGHT_ONLY=1
fi
RECOVERY_PREFLIGHT_ONLY=0
if [ "${PRODUCTION_RECOVERY_PREFLIGHT_ONLY:-0}" = "1" ] ||
  [ "${1:-}" = "--preflight-only" ]; then
  RECOVERY_PREFLIGHT_ONLY=1
fi
# An inherited value must never authorize a rollback. The explicit recovery
# path enables this only after the exact R artifact and stored P have passed
# preflight and the mutating recovery operation is about to begin.
DEPLOYMENT_EXPLICIT_RECOVERY=0
export DEPLOYMENT_EXPLICIT_RECOVERY

recovery_executor_error() {
  printf '[ERROR] %s\n' "$*" >&2
}

recovery_executor_metadata_value() {
  local metadata_path="$1"
  local field_name="$2"

  [ -f "$metadata_path" ] || return 1
  awk -F= -v expected_field="$field_name" '
    $1 == expected_field {
      value = $2
      sub(/[[:space:]]+#.*$/, "", value)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
      print value
      found = 1
      exit
    }
    END {
      if (!found) exit 1
    }
  ' "$metadata_path"
}

recovery_executor_contract_value() {
  local contract_path="$1"
  local field_name="$2"

  recovery_executor_metadata_value "$contract_path" "$field_name"
}

recovery_executor_require_full_sha() {
  local label="$1"
  local value="${2:-}"

  if [[ ! "$value" =~ ^[0-9a-f]{40}$ ]]; then
    recovery_executor_error "$label must be a full lowercase Git SHA-1 (40 hexadecimal characters)"
    return 1
  fi
}

validate_recovery_authority_metadata() {
  local authority_metadata_path="$RECOVERY_LIB_DIR/recovery-authority.env"
  local contract_path="$RECOVERY_LIB_DIR/production-recovery-contract.sh"
  local recovery_sha="${PRODUCTION_RECOVERY_SHA:-}"
  local source_sha="${PRODUCTION_RECOVERY_SOURCE_SHA:-}"
  local candidate_sha="${CANDIDATE_SHA:-}"
  local metadata_source_sha=""
  local metadata_contract_version=""
  local metadata_source_version=""
  local contract_helper_version=""
  local contract_version=""
  local source_version=""
  local expected_executor_sha256="${PRODUCTION_RECOVERY_EXECUTOR_SHA256:-}"
  local actual_executor_sha256=""

  recovery_executor_require_full_sha PRODUCTION_RECOVERY_SHA "$recovery_sha" || return 1
  recovery_executor_require_full_sha PRODUCTION_RECOVERY_SOURCE_SHA "$source_sha" || return 1
  if [ "$recovery_sha" != "$source_sha" ]; then
    recovery_executor_error 'PRODUCTION_RECOVERY_SOURCE_SHA must match PRODUCTION_RECOVERY_SHA'
    return 1
  fi
  if [ -n "$candidate_sha" ]; then
    recovery_executor_require_full_sha CANDIDATE_SHA "$candidate_sha" || return 1
    if [ "$candidate_sha" = "$recovery_sha" ]; then
      recovery_executor_error 'CANDIDATE_SHA must differ from PRODUCTION_RECOVERY_SHA'
      return 1
    fi
  fi
  if [ ! -f "$authority_metadata_path" ]; then
    recovery_executor_error "Recovery authority metadata not found: $authority_metadata_path"
    return 1
  fi
  if [ ! -f "$contract_path" ]; then
    recovery_executor_error "Recovery contract not found: $contract_path"
    return 1
  fi

  metadata_source_sha="$(recovery_executor_metadata_value \
    "$authority_metadata_path" PRODUCTION_RECOVERY_SOURCE_SHA || true)"
  metadata_contract_version="$(recovery_executor_metadata_value \
    "$authority_metadata_path" PRODUCTION_RECOVERY_CONTRACT_VERSION || true)"
  metadata_source_version="$(recovery_executor_metadata_value \
    "$authority_metadata_path" PRODUCTION_RECOVERY_SOURCE_VERSION || true)"
  contract_helper_version="$(recovery_executor_contract_value \
    "$contract_path" PRODUCTION_RECOVERY_CONTRACT_HELPER_CONTRACT_VERSION || true)"
  contract_version="$(recovery_executor_contract_value \
    "$contract_path" PRODUCTION_RECOVERY_CONTRACT_VERSION || true)"
  source_version="$(recovery_executor_contract_value \
    "$contract_path" PRODUCTION_RECOVERY_SOURCE_VERSION || true)"

  if [ "$metadata_source_sha" != "$recovery_sha" ]; then
    recovery_executor_error 'Recovery authority metadata source SHA does not match PRODUCTION_RECOVERY_SHA'
    return 1
  fi
  if [ "$contract_helper_version" != "1" ] || [ "$contract_version" != "1" ] ||
    [ "$source_version" != "1" ] || [ "$metadata_contract_version" != "$contract_version" ] ||
    [ "$metadata_source_version" != "$source_version" ]; then
    recovery_executor_error 'Recovery contract/version metadata is incompatible or inconsistent'
    return 1
  fi
  if [ -n "${PRODUCTION_RECOVERY_CONTRACT_VERSION:-}" ] &&
    [ "$PRODUCTION_RECOVERY_CONTRACT_VERSION" != "$metadata_contract_version" ]; then
    recovery_executor_error 'PRODUCTION_RECOVERY_CONTRACT_VERSION does not match the exact recovery artifact'
    return 1
  fi
  if [ -n "${PRODUCTION_RECOVERY_SOURCE_VERSION:-}" ] &&
    [ "$PRODUCTION_RECOVERY_SOURCE_VERSION" != "$metadata_source_version" ]; then
    recovery_executor_error 'PRODUCTION_RECOVERY_SOURCE_VERSION does not match the exact recovery artifact'
    return 1
  fi
  if [ -n "$expected_executor_sha256" ]; then
    if [[ ! "$expected_executor_sha256" =~ ^[0-9a-f]{64}$ ]]; then
      recovery_executor_error 'PRODUCTION_RECOVERY_EXECUTOR_SHA256 is invalid'
      return 1
    fi
    actual_executor_sha256="$(sha256sum "$SCRIPT_SOURCE" | awk '{ print $1; exit }')"
    if [ "$actual_executor_sha256" != "$expected_executor_sha256" ]; then
      recovery_executor_error 'Recovery executor bytes do not match PRODUCTION_RECOVERY_EXECUTOR_SHA256'
      return 1
    fi
  fi

  export PRODUCTION_RECOVERY_SOURCE_SHA="$metadata_source_sha"
  export PRODUCTION_RECOVERY_CONTRACT_VERSION="$metadata_contract_version"
  export PRODUCTION_RECOVERY_SOURCE_VERSION="$metadata_source_version"
}

REMOTE_BOOTSTRAP_HELPER_PATH="$RECOVERY_LIB_DIR/remote-bootstrap.sh"

if [ ! -f "$REMOTE_BOOTSTRAP_HELPER_PATH" ]; then
  printf 'Remote bootstrap helper not found: %s\n' "$REMOTE_BOOTSTRAP_HELPER_PATH" >&2
  exit 1
fi

# shellcheck source=lib/remote-bootstrap.sh
source "$REMOTE_BOOTSTRAP_HELPER_PATH"

REMOTE_DEPLOY_SCAFFOLD_HELPER_PATH="$RECOVERY_LIB_DIR/remote-deploy-scaffold.sh"
if [ ! -f "$REMOTE_DEPLOY_SCAFFOLD_HELPER_PATH" ]; then
  printf 'Remote deploy scaffold helper not found: %s\n' "$REMOTE_DEPLOY_SCAFFOLD_HELPER_PATH" >&2
  exit 1
fi

# shellcheck source=lib/remote-deploy-scaffold.sh
source "$REMOTE_DEPLOY_SCAFFOLD_HELPER_PATH"

# Resolve every executable dependency inside this bundle. The APP_DIR is data
# and checkout state only; it is never a helper source or fallback root.
COMMON_SH_PATH="$RECOVERY_LIB_DIR/common.sh"
REMOTE_HELPER_CONTRACTS_PATH="$RECOVERY_LIB_DIR/remote-helper-contracts.sh"
RELEASE_STATE_HELPER_PATH="$RECOVERY_LIB_DIR/release-state.sh"
RELEASE_RUNTIME_HELPER_PATH="$RECOVERY_LIB_DIR/release-runtime.sh"
DEPLOYMENT_STATE_HELPER_PATH="$RECOVERY_LIB_DIR/deployment-state.sh"
PRODUCTION_HOST_CONTRACT_HELPER_PATH="$RECOVERY_LIB_DIR/production-host-contract.sh"
DEPLOYMENT_TRANSACTION_HELPER_PATH="$RECOVERY_LIB_DIR/deployment-transaction.sh"
ROLLBACK_EXECUTOR_HELPER_PATH="$RECOVERY_LIB_DIR/rollback-executor.sh"
ROLLBACK_READINESS_HELPER_PATH="$RECOVERY_LIB_DIR/rollback-readiness.sh"
DEPLOY_CONTAINER_PLATFORM_HELPER_PATH="$RECOVERY_LIB_DIR/deploy-container-platform.sh"

if [ ! -f "$REMOTE_HELPER_CONTRACTS_PATH" ]; then
  printf 'Remote helper contract helper not found: %s\n' "$REMOTE_HELPER_CONTRACTS_PATH" >&2
  exit 1
fi

# shellcheck source=lib/remote-helper-contracts.sh
source "$REMOTE_HELPER_CONTRACTS_PATH"

if [ ! -f "$COMMON_SH_PATH" ]; then
  printf 'Shared common helper not found: %s\n' "$COMMON_SH_PATH" >&2
  exit 1
fi

# shellcheck source=lib/common.sh
source "$COMMON_SH_PATH"

load_rollback_readiness_helper() {
  if [ ! -f "$ROLLBACK_READINESS_HELPER_PATH" ]; then
    log_error "Rollback readiness helper not found: $ROLLBACK_READINESS_HELPER_PATH"
    return 1
  fi

  # shellcheck source=lib/rollback-readiness.sh
  source "$ROLLBACK_READINESS_HELPER_PATH"
}

load_rollback_readiness_helper || exit 1

if [ ! -f "$DEPLOY_CONTAINER_PLATFORM_HELPER_PATH" ]; then
  printf 'Deploy container platform helper not found: %s\n' "$DEPLOY_CONTAINER_PLATFORM_HELPER_PATH" >&2
  exit 1
fi

# shellcheck source=lib/deploy-container-platform.sh
source "$DEPLOY_CONTAINER_PLATFORM_HELPER_PATH"

if release_state_helper_supports_runtime_contract "$RELEASE_STATE_HELPER_PATH"; then
  # shellcheck source=lib/release-state.sh
  source "$RELEASE_STATE_HELPER_PATH"
else
  log_error "Remote release-state helpers do not meet the minimum runtime contract"
  exit 1
fi

if release_runtime_helper_supports_runtime_contract "$RELEASE_RUNTIME_HELPER_PATH"; then
  # shellcheck source=lib/release-runtime.sh
  source "$RELEASE_RUNTIME_HELPER_PATH"
else
  log_error "Remote release-runtime helpers do not meet the minimum runtime contract"
  exit 1
fi

if deployment_state_helper_supports_contract "$DEPLOYMENT_STATE_HELPER_PATH"; then
  # shellcheck source=lib/deployment-state.sh
  source "$DEPLOYMENT_STATE_HELPER_PATH"
else
  log_error "Remote deployment-state helper does not meet the minimum contract"
  exit 1
fi

if production_host_contract_helper_supports_contract "$PRODUCTION_HOST_CONTRACT_HELPER_PATH"; then
  # shellcheck source=lib/production-host-contract.sh
  source "$PRODUCTION_HOST_CONTRACT_HELPER_PATH"
else
  log_error "Remote production-host-contract helper does not meet the minimum contract"
  exit 1
fi

if deployment_transaction_helper_supports_contract "$DEPLOYMENT_TRANSACTION_HELPER_PATH"; then
  # shellcheck source=lib/deployment-transaction.sh
  source "$DEPLOYMENT_TRANSACTION_HELPER_PATH"
else
  log_error "Remote deployment-transaction helper does not meet the minimum contract"
  exit 1
fi

if rollback_executor_helper_supports_contract "$ROLLBACK_EXECUTOR_HELPER_PATH"; then
  # shellcheck source=lib/rollback-executor.sh
  source "$ROLLBACK_EXECUTOR_HELPER_PATH"
else
  log_error "Remote rollback-executor helper does not meet the minimum contract"
  exit 1
fi

validate_recovery_authority_metadata || exit 1

if [ "$PRODUCTION_RECOVERY_AUTHORITY_PREFLIGHT_ONLY" = "1" ]; then
  log_info "Exact production recovery authority preflight passed; no host state was read or mutated"
  exit 0
fi

DEPLOY_DIR="$CLASSROOMPATH_DEPLOY_ROOT"
STATE_DIR="$DEPLOY_DIR/release-state"
if [ "$RECOVERY_PREFLIGHT_ONLY" = "1" ] && [ -n "${DEPLOYMENT_TRANSACTION_FILE:-}" ]; then
  if [ ! -f "$DEPLOYMENT_TRANSACTION_FILE" ] || [ -L "$DEPLOYMENT_TRANSACTION_FILE" ]; then
    recovery_executor_error "Preflight transaction file must be a regular non-symlink file: $DEPLOYMENT_TRANSACTION_FILE"
    exit 1
  fi
else
  DEPLOYMENT_TRANSACTION_FILE="$STATE_DIR/deployment-phase.env"
fi
PRODUCTION_HOST_CONTRACT_REPORT_FILE="$STATE_DIR/rollback-host-contract.json"
DEPLOYMENT_STATE_USE_VERIFIER=1
ROLLBACK_READINESS_USE_VERIFIER=1
export DEPLOYMENT_TRANSACTION_FILE PRODUCTION_HOST_CONTRACT_REPORT_FILE DEPLOYMENT_STATE_USE_VERIFIER
export ROLLBACK_READINESS_USE_VERIFIER
deployment_state_init_paths "$STATE_DIR"

# The v2 path delegates to the stable rollback executor and
# scripts/lib/release-bundle-state.mjs. It is the authoritative rollback
# source; the legacy snapshot remains only as a fail-closed migration fallback.
if deployment_state_v2_pointer_present previous; then
  if ! production_host_contract_validate \
    "$CLASSROOMPATH_DEPLOY_ROOT" \
    "${PRODUCTION_HOST_DISK_THRESHOLD_PERCENT:-80}" \
    "$PRODUCTION_HOST_CONTRACT_REPORT_FILE"; then
    exit 1
  fi
  if [ -f "$DEPLOYMENT_TRANSACTION_FILE" ]; then
    set -a
    # shellcheck disable=SC1090 # bounded transaction marker written atomically
    . "$DEPLOYMENT_TRANSACTION_FILE"
    set +a
  else
    deployment_transaction_init "$DEPLOYMENT_TRANSACTION_FILE" "" "" || exit 1
  fi
  if ! rollback_executor_preflight; then
    log_error "Previous production Release Bundle v2 state could not be verified"
    exit 1
  fi
  ROLLBACK_USES_V2=1
else
  ROLLBACK_USES_V2=0
  if ! release_state_require_snapshot_fields "$DEPLOYMENT_STATE_PREVIOUS_FILE" current-runtime; then
    log_error "Previous production release snapshot is incompatible with the current runtime contract"
    exit 1
  fi

  PREVIOUS_IMAGE_SOURCE="$(release_state_snapshot_value "$DEPLOYMENT_STATE_PREVIOUS_FILE" IMAGE_SOURCE)" || {
    log_error "Previous production release snapshot does not declare IMAGE_SOURCE"
    exit 1
  }
  if [ "$PREVIOUS_IMAGE_SOURCE" != "release-candidate" ]; then
    log_error "Production rollback supports only release-candidate snapshots (IMAGE_SOURCE=$PREVIOUS_IMAGE_SOURCE)"
    exit 1
  fi

  deployment_state_load_previous_release
fi

# The canonical deploy executor opens ROLLING_BACK before invoking this exact
# recovery artifact. A separately rerun rollback workflow may encounter the
# same durable phase, so treat an already completed rollback as idempotent and
# do not attempt to transition ROLLING_BACK -> ROLLING_BACK again.
if [ "$ROLLBACK_USES_V2" = "1" ] &&
  [ "$RECOVERY_PREFLIGHT_ONLY" != "1" ] &&
  [ "${DEPLOYMENT_PHASE:-}" = "${DEPLOYMENT_PHASE_ROLLED_BACK:-ROLLED_BACK}" ]; then
  log_info "Production recovery transaction is already ROLLED_BACK"
  exit 0
fi

if [ -n "${RECOVERY_ARTIFACT_SHA256:-}" ] &&
  [ -n "${PRODUCTION_RECOVERY_ARTIFACT_SHA256:-}" ] &&
  [ "$RECOVERY_ARTIFACT_SHA256" != "$PRODUCTION_RECOVERY_ARTIFACT_SHA256" ]; then
  log_error "Production recovery artifact does not match the deployment transaction"
  exit 1
fi

if [ "$RECOVERY_PREFLIGHT_ONLY" = "1" ]; then
  if [ "${ROLLBACK_USES_V2:-0}" != "1" ]; then
    log_error "Production recovery preflight requires a durable Release Bundle v2 previous pointer"
    exit 1
  fi
  log_info "Production recovery artifact preflight passed; no mutation was performed"
  exit 0
fi

if [ "${ROLLBACK_USES_V2:-0}" = "1" ] && [ "${MUTATION_BOUNDARY_REACHED:-0}" != "1" ]; then
  log_info "Production deploy failed before the mutation boundary; no rollback is required"
  exit 0
fi

if [ -z "${APP_SHA:-}" ] || [ -z "${IMAGE_SOURCE:-}" ] || [ -z "${RELEASE_ID:-}" ] || [ -z "${RC_RUN_ID:-}" ] || [ -z "${OPENPATH_SHA:-}" ] || [ -z "${OPENPATH_CONTRACT_SHA256:-}" ] || [ -z "${CLASSROOMPATH_GATEWAY_IMAGE:-}" ] || [ -z "${CLASSROOMPATH_MIGRATIONS_IMAGE:-}" ] || [ -z "${OPENPATH_FIREFOX_ASSETS_IMAGE:-}" ] || [ -z "${OPENPATH_API_IMAGE:-}" ] || [ -z "${OPENPATH_VERSION:-}" ] || [ -z "${OPENPATH_LINUX_AGENT_VERSION:-}" ] || [ -z "${OPENPATH_LINUX_AGENT_APT_SUITE:-}" ] || [ -z "${CLASSROOMPATH_SPA_IMAGE:-}" ] || [ -z "${CLASSROOMPATH_VERIFIER_IMAGE:-}" ] || [ -z "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION:-}" ] || [ -z "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT:-}" ] || [ -z "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG:-}" ] || [ -z "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256:-}" ]; then
  log_error "Previous release metadata is incomplete for the canonical OpenPath installer lifecycle"
  exit 1
fi

case "$IMAGE_SOURCE" in
  release-candidate)
    if [[ ! "$OPENPATH_API_IMAGE" =~ @sha256:[0-9a-f]{64}$ ]]; then
      log_error "Previous release OpenPath API image is not pinned by digest; refusing rollback"
      exit 1
    fi
    ;;
  *)
    log_error "Production rollback supports only release-candidate snapshots (IMAGE_SOURCE=$IMAGE_SOURCE)"
    exit 1
    ;;
esac

# Evaluate this before checkout or Docker mutation. An old ClassroomPath
# release without the canonical OpenPath installer pins is not eligible for
# automatic rollback, including after legacy DB/storage retirement.
require_openpath_linux_agent_runtime_pin || exit 1
require_windows_offline_installer_runtime_pin || exit 1

ROLLBACK_RELEASE_APP_SHA="$APP_SHA"
ROLLBACK_RELEASE_IMAGE_SOURCE="${IMAGE_SOURCE:-}"
ROLLBACK_RELEASE_ID="${RELEASE_ID:-}"
ROLLBACK_RELEASE_RC_RUN_ID="${RC_RUN_ID:-}"
ROLLBACK_OPENPATH_SHA="${OPENPATH_SHA:-}"
ROLLBACK_OPENPATH_CONTRACT_SHA256="${OPENPATH_CONTRACT_SHA256:-}"
ROLLBACK_RELEASE_VERIFIER_IMAGE="${CLASSROOMPATH_VERIFIER_IMAGE:-}"
deployment_state_load_context
APP_SHA="$ROLLBACK_RELEASE_APP_SHA"
IMAGE_SOURCE="$ROLLBACK_RELEASE_IMAGE_SOURCE"
RELEASE_ID="$ROLLBACK_RELEASE_ID"
RC_RUN_ID="$ROLLBACK_RELEASE_RC_RUN_ID"
OPENPATH_SHA="$ROLLBACK_OPENPATH_SHA"
OPENPATH_CONTRACT_SHA256="$ROLLBACK_OPENPATH_CONTRACT_SHA256"
CLASSROOMPATH_VERIFIER_IMAGE="$ROLLBACK_RELEASE_VERIFIER_IMAGE"

if [ "${ROLLBACK_USES_V2:-0}" = "1" ]; then
  if ! apply_release_runtime_projection_to_env_file \
    "$DEPLOYMENT_STATE_RELEASES_DIR/$ROLLBACK_RELEASE_ID/runtime.env" \
    "$APP_DIR/config/.env"; then
    log_error "Unable to restore the previous Release Bundle runtime projection"
    exit 1
  fi
fi

if [ -n "${MIGRATION_RISK_LEVEL:-}" ] || [ -n "${DB_MIGRATED:-}" ] || [ -n "${PRODUCTION_BACKUP_REFERENCE:-}" ]; then
  log_warn "Rollback context: migration risk=${MIGRATION_RISK_LEVEL:-unknown}, db_migrated=${DB_MIGRATED:-unknown}, backup=${PRODUCTION_BACKUP_REFERENCE:-none}"
fi

cd "$APP_DIR"
if ! git cat-file -e "$APP_SHA^{commit}"; then
  log_error "Previous production release commit is not present locally; refusing remote re-resolution"
  exit 1
fi
if ! git checkout --detach "$APP_SHA"; then
  log_error "Unable to check out the previous production release"
  exit 1
fi
if ! git reset --hard "$APP_SHA"; then
  log_error "Unable to reset the production checkout to the previous release"
  exit 1
fi
if ! git submodule deinit -f --all; then
  log_error "Unable to clear the production OpenPath checkout before rollback"
  exit 1
fi
if ! git submodule update --init --recursive --force; then
  log_error "Unable to restore the production OpenPath checkout"
  exit 1
fi
checked_out_openpath_sha="$(git rev-parse HEAD:upstream/openpath)"
if [ "$checked_out_openpath_sha" != "$OPENPATH_SHA" ]; then
  log_error "Checked-out OpenPath gitlink $checked_out_openpath_sha does not match Release Bundle OpenPath SHA $OPENPATH_SHA"
  exit 1
fi
# Do not refresh helpers from the checked-out candidate/previous tree here.
# The stable rollback executor and the verifier selected from the durable
# previous bundle remain authoritative across the whole recovery operation.
if ! require_windows_offline_installer_runtime_pin; then
  log_error "Previous production release does not meet the canonical installer contract"
  exit 1
fi

if [ "${ROLLBACK_USES_V2:-0}" = "1" ]; then
  DEPLOYMENT_EXPLICIT_RECOVERY=1
  export DEPLOYMENT_EXPLICIT_RECOVERY
  if [ "${DEPLOYMENT_PHASE:-}" != "${DEPLOYMENT_PHASE_ROLLING_BACK:-ROLLING_BACK}" ]; then
    if ! rollback_executor_begin; then
      log_error "Unable to mark the rollback transaction as ROLLING_BACK"
      exit 1
    fi
  fi
fi

if ! echo "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USERNAME" --password-stdin; then
  log_error "Unable to authenticate to the production container registry"
  exit 1
fi
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT

cd "$APP_DIR/docker"
configure_compose_journald_overlay "$APP_DIR/docker"
export COMPOSE_PROJECT_NAME=classroompath-production
if ! configure_deploy_container_platform "${PRODUCTION_CONTAINER_PLATFORM:-linux/arm64}"; then
  log_error "Unable to configure the production rollback container platform"
  exit 1
fi
if ! verify_deploy_container_platform; then
  log_error "Production rollback container platform verification failed"
  exit 1
fi
if ! upsert_env_file_var "$APP_DIR/config/.env" OPENPATH_VERSION "${OPENPATH_VERSION:-}"; then
  log_error "Unable to restore OPENPATH_VERSION for production rollback"
  exit 1
fi
if ! upsert_env_file_var "$APP_DIR/config/.env" OPENPATH_LINUX_AGENT_VERSION "${OPENPATH_LINUX_AGENT_VERSION:-}"; then
  log_error "Unable to restore OPENPATH_LINUX_AGENT_VERSION for production rollback"
  exit 1
fi
if ! upsert_env_file_var "$APP_DIR/config/.env" OPENPATH_LINUX_AGENT_APT_SUITE "${OPENPATH_LINUX_AGENT_APT_SUITE:-}"; then
  log_error "Unable to restore OPENPATH_LINUX_AGENT_APT_SUITE for production rollback"
  exit 1
fi
if ! upsert_env_file_var "$APP_DIR/config/.env" OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION:-}"; then
  log_error "Unable to restore the OpenPath installer template version for production rollback"
  exit 1
fi
if ! upsert_env_file_var "$APP_DIR/config/.env" OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT:-}"; then
  log_error "Unable to restore the OpenPath installer template commit for production rollback"
  exit 1
fi
if ! upsert_env_file_var "$APP_DIR/config/.env" OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG:-}"; then
  log_error "Unable to restore the OpenPath installer template release tag for production rollback"
  exit 1
fi
if ! upsert_env_file_var "$APP_DIR/config/.env" OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256 "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256:-}"; then
  log_error "Unable to restore the OpenPath installer template hash for production rollback"
  exit 1
fi
if ! upsert_env_file_var "$APP_DIR/config/.env" OPENPATH_FIREFOX_RELEASE_ROOT /openpath-firefox-release; then
  log_error "Unable to restore the OpenPath Firefox release root for production rollback"
  exit 1
fi
if ! persist_openpath_firefox_release_dir "$APP_DIR/config/.env"; then
  log_error "Unable to restore the OpenPath Firefox release mount for production rollback"
  exit 1
fi

log_info "Pulling previous immutable images for rollback..."
if ! prepare_openpath_firefox_assets_from_image "$OPENPATH_FIREFOX_ASSETS_IMAGE" "$APP_SHA"; then
  log_error "Unable to restore OpenPath Firefox assets for production rollback"
  exit 1
fi
if ! docker compose pull gateway api windows-offline-installer-provision spa; then
  log_error "Unable to pull previous production rollback images"
  exit 1
fi
log_info "Recreating containers from previous release state..."
if ! docker compose up -d --force-recreate --no-build; then
  log_error "Unable to recreate the previous production release"
  exit 1
fi

if ! rollback_wait_for_health_and_readiness \
  "${PRODUCTION_ROLLBACK_PUBLIC_URL:-http://localhost:3001}" \
  "${PRODUCTION_ROLLBACK_READINESS_ATTEMPTS:-12}" \
  "${PRODUCTION_ROLLBACK_READINESS_DELAY_SECONDS:-5}" \
  "${PRODUCTION_ROLLBACK_CURL_TIMEOUT_SECONDS:-10}"; then
  log_error "Rollback health/readiness contract failed"
  docker logs classroompath-gateway --tail 50 || true
  if [ "${ROLLBACK_USES_V2:-0}" = "1" ]; then
    rollback_executor_mark_failure "READINESS" "rollback-readiness" "rollback-execution" \
      "previous release failed health or readiness" || true
  fi
  exit 1
fi

if ! deployment_state_activate_previous_release; then
  log_error "Rollback passed health/readiness, but the previous release state could not be activated"
  if [ "${ROLLBACK_USES_V2:-0}" = "1" ]; then
    rollback_executor_mark_failure "ACTIVATION" "rollback-activation" "rollback-execution" \
      "previous release state activation failed" || true
  fi
  exit 1
fi

if [ "${ROLLBACK_USES_V2:-0}" = "1" ]; then
  if ! rollback_executor_mark_success; then
    log_error "Rollback activated the previous release but could not persist ROLLED_BACK"
    exit 1
  fi
fi

log_success "Rollback health and readiness checks passed"
exit 0
