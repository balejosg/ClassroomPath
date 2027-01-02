#!/usr/bin/env bash

set -euo pipefail

APP_DIR="/srv/classroompath/app"
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
if [ -n "$SCRIPT_SOURCE" ]; then
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
else
  SCRIPT_DIR="$APP_DIR/scripts"
fi

REMOTE_BOOTSTRAP_HELPER_PATH="$SCRIPT_DIR/lib/remote-bootstrap.sh"
if [ ! -f "$REMOTE_BOOTSTRAP_HELPER_PATH" ]; then
  REMOTE_BOOTSTRAP_HELPER_PATH="$APP_DIR/scripts/lib/remote-bootstrap.sh"
fi

if [ ! -f "$REMOTE_BOOTSTRAP_HELPER_PATH" ]; then
  printf 'Remote bootstrap helper not found: %s\n' "$REMOTE_BOOTSTRAP_HELPER_PATH" >&2
  exit 1
fi

# shellcheck source=lib/remote-bootstrap.sh
source "$REMOTE_BOOTSTRAP_HELPER_PATH"

SCRIPT_DIR="$(resolve_remote_script_dir "$APP_DIR" "$SCRIPT_SOURCE")"
REMOTE_DEPLOY_SCAFFOLD_HELPER_PATH="$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/remote-deploy-scaffold.sh")"
if [ ! -f "$REMOTE_DEPLOY_SCAFFOLD_HELPER_PATH" ]; then
  printf 'Remote deploy scaffold helper not found: %s\n' "$REMOTE_DEPLOY_SCAFFOLD_HELPER_PATH" >&2
  exit 1
fi

# shellcheck source=lib/remote-deploy-scaffold.sh
source "$REMOTE_DEPLOY_SCAFFOLD_HELPER_PATH"
remote_deploy_init_base_helper_paths "$SCRIPT_DIR" "$APP_DIR"

# Streamed deploys must still bootstrap cleanly against hosts that have not yet
# checked out the latest scaffold helper contract.
: "${COMMON_SH_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/common.sh")}"
: "${DEPLOY_HOST_PREFLIGHT_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deploy-host-preflight.sh")}"
: "${RELEASE_MANIFEST_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/release-manifest.sh")}"
: "${DEPLOY_PAYLOAD_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deploy-payload.sh")}"
: "${RELEASE_STATE_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/release-state.sh")}"
: "${RELEASE_RUNTIME_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/release-runtime.sh")}"
: "${RELEASE_EXECUTION_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/release-execution.sh")}"
: "${REMOTE_HELPER_CONTRACTS_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/remote-helper-contracts.sh")}"
: "${DEPLOY_CONTAINER_PLATFORM_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deploy-container-platform.sh")}"
: "${DEPLOYMENT_STATE_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deployment-state.sh")}"
: "${DEPLOYMENT_TRANSACTION_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deployment-transaction.sh")}"
: "${DEPLOY_RUNTIME_EXECUTOR_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deploy-runtime-executor.sh")}"
: "${DEPLOYMENT_LEDGER_HELPER_PATH:=$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deployment-ledger.sh")}"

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

if release_manifest_helper_supports_contract "$RELEASE_MANIFEST_HELPER_PATH"; then
  # shellcheck source=lib/release-manifest.sh
  source "$RELEASE_MANIFEST_HELPER_PATH"
else
  log_error "Remote release-manifest helper does not meet the minimum contract"
  exit 1
fi

if [ ! -f "$DEPLOY_PAYLOAD_HELPER_PATH" ]; then
  decode_deploy_payload_base64() {
    local payload_b64="$1"
    local target_path="${2:-$(mktemp)}"

    if [ -z "$payload_b64" ]; then
      log_error "Deploy payload is empty"
      return 1
    fi

    printf '%s' "$payload_b64" | base64 --decode > "$target_path"
    printf '%s\n' "$target_path"
  }

  deploy_payload_get() {
    local payload_path="$1"
    local key="$2"

    awk -v key="$key" '
      index($0, key "=") == 1 {
        print substr($0, length(key) + 2)
        found = 1
        exit
      }
      END {
        if (!found) {
          exit 1
        }
      }
    ' "$payload_path"
  }
else
  # shellcheck source=lib/deploy-payload.sh
  source "$DEPLOY_PAYLOAD_HELPER_PATH"
fi

if release_state_helper_supports_runtime_contract "$RELEASE_STATE_HELPER_PATH"; then
  # shellcheck source=lib/release-state.sh
  source "$RELEASE_STATE_HELPER_PATH"
else
  log_error "Remote release-state helper does not meet the minimum runtime contract"
  exit 1
fi

if release_runtime_helper_supports_runtime_contract "$RELEASE_RUNTIME_HELPER_PATH"; then
  # shellcheck source=lib/release-runtime.sh
  source "$RELEASE_RUNTIME_HELPER_PATH"
else
  log_error "Remote release-runtime helper does not meet the minimum contract"
  exit 1
fi

if deployment_state_helper_supports_contract "$DEPLOYMENT_STATE_HELPER_PATH"; then
  # shellcheck source=lib/deployment-state.sh
  source "$DEPLOYMENT_STATE_HELPER_PATH"
else
  log_error "Remote deployment-state helper does not meet the minimum contract"
  exit 1
fi

STATE_DIR="/srv/classroompath/release-state"
deployment_state_init_paths "$STATE_DIR"
CURRENT_STATE_FILE="$DEPLOYMENT_STATE_CURRENT_FILE"
PREVIOUS_STATE_FILE="$DEPLOYMENT_STATE_PREVIOUS_FILE"
PENDING_STATE_FILE="${DEPLOYMENT_STATE_PENDING_FILE:-$STATE_DIR/pending-images.env}"
DEPLOY_CONTEXT_FILE="$STATE_DIR/staging-deploy-context.env"
mkdir -p "$STATE_DIR"

IMAGE_SOURCE="source-build"
RESOLVED_GATEWAY_IMAGE="classroompath-gateway:local"
RESOLVED_MIGRATIONS_IMAGE="classroompath-migrations:local"
RESOLVED_OPENPATH_FIREFOX_ASSETS_IMAGE=""
RESOLVED_OPENPATH_API_IMAGE="classroompath-api:local"
RESOLVED_OPENPATH_VERSION=""
RESOLVED_OPENPATH_LINUX_AGENT_VERSION=""
RESOLVED_OPENPATH_LINUX_AGENT_APT_SUITE=""
RESOLVED_SPA_IMAGE="classroompath-spa:local"
PREVIOUS_APP_SHA=""
# These values are consumed by the sourced release-execution/state helpers.
# shellcheck disable=SC2034
MIGRATION_RISK_LEVEL="safe"
# shellcheck disable=SC2034
MIGRATION_CHANGED_FILES=""
# shellcheck disable=SC2034
MIGRATION_DESTRUCTIVE_FILES=""
# shellcheck disable=SC2034
DB_MIGRATED=0
FAILURE_STAGE="preflight"
# shellcheck disable=SC2034
ROLLBACK_ATTEMPTED=0
# shellcheck disable=SC2034
ROLLBACK_RESULT="not_attempted"
STAGING_DEPLOY_PAYLOAD_FILE=""
STAGING_RELEASE_MANIFEST_FILE=""
STAGING_RELEASE_BUNDLE_FILE=""
STAGING_OPENPATH_CONTRACT_FILE=""
STAGING_RELEASE_BUNDLE_RUNTIME_FILE=""
STAGING_CANDIDATE_ENV_FILE=""

cleanup_staging_release_manifest() {
  rm -f \
    "${STAGING_RELEASE_MANIFEST_FILE:-}" \
    "${STAGING_RELEASE_BUNDLE_FILE:-}" \
    "${STAGING_OPENPATH_CONTRACT_FILE:-}" \
    "${STAGING_RELEASE_BUNDLE_RUNTIME_FILE:-}" \
    "${STAGING_CANDIDATE_ENV_FILE:-}" \
    "${STAGING_DEPLOY_PAYLOAD_FILE:-}" \
    "${PENDING_STATE_FILE:-}"
}

trap cleanup_staging_release_manifest EXIT

copy_release_state() {
  if [ -f "$CURRENT_STATE_FILE" ]; then
    cp "$CURRENT_STATE_FILE" "$PREVIOUS_STATE_FILE" || return 1
    PREVIOUS_APP_SHA="$(grep '^APP_SHA=' "$CURRENT_STATE_FILE" | cut -d= -f2- || true)"
  fi

  if [ "${IMAGE_SOURCE:-source-build}" = "release-candidate" ] &&
    deployment_state_v2_pointer_present current; then
    deployment_state_capture_previous_release || return 1
  fi
}

write_release_state() {
  local state_output_file="$CURRENT_STATE_FILE"

  copy_release_state || return 1
  if [ "$IMAGE_SOURCE" = "release-candidate" ]; then
    state_output_file="$PENDING_STATE_FILE"
  fi
  write_release_runtime_state \
    "$state_output_file" \
    "${STAGING_RELEASE_SHA:-origin-main}" \
    "$IMAGE_SOURCE" \
    "$RESOLVED_GATEWAY_IMAGE" \
    "$RESOLVED_MIGRATIONS_IMAGE" \
    "${RESOLVED_OPENPATH_FIREFOX_ASSETS_IMAGE:-}" \
    "$RESOLVED_OPENPATH_API_IMAGE" \
    "$RESOLVED_OPENPATH_VERSION" \
    "$RESOLVED_OPENPATH_LINUX_AGENT_VERSION" \
    "$RESOLVED_OPENPATH_LINUX_AGENT_APT_SUITE" \
    "$RESOLVED_SPA_IMAGE" \
    "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION:-}" \
    "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT:-}" \
    "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG:-}" \
    "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256:-}" \
    "${RELEASE_ID:-}" \
    "${OPENPATH_SHA:-}" \
    "${OPENPATH_CONTRACT_SHA256:-}" \
    "${RESOLVED_VERIFIER_IMAGE:-}" \
    "${STAGING_RELEASE_RUN_ID:-}" || return 1

  if [ "$IMAGE_SOURCE" = "release-candidate" ]; then
    deployment_state_persist_v2_release \
      "$STAGING_RELEASE_BUNDLE_FILE" \
      "$STAGING_OPENPATH_CONTRACT_FILE" \
      "$RELEASE_ID" \
      "${STAGING_RELEASE_RUN_ID:-}" || return 1
  else
    return 0
  fi
}

activate_release_bundle_state() {
  if [ "${IMAGE_SOURCE:-}" != "release-candidate" ]; then
    return 0
  fi

  deployment_state_activate_v2_release "$RELEASE_ID" || return 1
  mv -f "$PENDING_STATE_FILE" "$CURRENT_STATE_FILE"
}

write_deploy_context() {
  APP_SHA="${STAGING_RELEASE_SHA:-origin-main}" \
    release_execution_write_deploy_context "$DEPLOY_CONTEXT_FILE"
}

resolve_pulled_digest() {
  local image_ref="$1"
  local repo_digest=""
  repo_digest="$(docker image inspect "$image_ref" --format '{{index .RepoDigests 0}}' 2>/dev/null || true)"
  if [[ ! "$repo_digest" =~ @sha256:[0-9a-f]{64}$ ]]; then
    log_error "Pulled image did not resolve to an immutable digest: $image_ref" >&2
    return 1
  fi

  printf '%s' "$repo_digest"
}

classify_migration_risk() {
  release_execution_classify_migration_risk "$APP_DIR" "$PREVIOUS_APP_SHA" "${STAGING_RELEASE_SHA:-origin/main}"
}

fail_after_migrations() {
  local message="$1"
  log_error "$message"
  if release_execution_staging_restore_is_eligible && restore_previous_release_state; then
    log_warn "Previous staging release restored after failure"
  elif ! release_execution_staging_restore_is_eligible; then
    log_warn "Previous staging release restore is not eligible at stage ${FAILURE_STAGE:-unknown}"
  else
    log_error "Failed to restore previous staging release"
  fi
  exit 1
}

compose_up_force_recreate_no_build() {
  local compose_output=""
  local compose_exit_code=0

  set +e
  compose_output="$(docker compose up -d --force-recreate --no-build 2>&1)"
  compose_exit_code=$?
  set -e

  if [ "$compose_exit_code" -eq 0 ]; then
    printf '%s\n' "$compose_output"
    return 0
  fi

  printf '%s\n' "$compose_output" >&2

  if printf '%s\n' "$compose_output" | grep -q "No such container"; then
    log_warn "docker compose reported a stale container reference; retrying once after cleanup..."
    docker compose down --remove-orphans || return 1
    docker compose rm -f -s || return 1
    docker compose up -d --force-recreate --no-build
    return $?
  fi

  return $compose_exit_code
}

login_staging_release_candidate_registry() {
  login_staging_registry
}

deploy_with_release_candidates() {
  if [ "${STAGING_USE_RELEASE_CANDIDATE:-0}" != "1" ]; then
    return 1
  fi

  ensure_staging_release_candidate_runtime_env || return 1

  if [ -z "${RELEASE_ID:-}" ] || [ -z "${STAGING_RELEASE_RUN_ID:-}" ] || [ -z "${OPENPATH_SHA:-}" ] || [ -z "${OPENPATH_CONTRACT_SHA256:-}" ] || [ -z "${CLASSROOMPATH_GATEWAY_IMAGE:-}" ] || [ -z "${CLASSROOMPATH_MIGRATIONS_IMAGE:-}" ] || [ -z "${OPENPATH_FIREFOX_ASSETS_IMAGE:-}" ] || [ -z "${OPENPATH_API_IMAGE:-}" ] || [ -z "${OPENPATH_VERSION:-}" ] || [ -z "${OPENPATH_LINUX_AGENT_VERSION:-}" ] || [ -z "${OPENPATH_LINUX_AGENT_APT_SUITE:-}" ] || [ -z "${CLASSROOMPATH_SPA_IMAGE:-}" ] || [ -z "${CLASSROOMPATH_VERIFIER_IMAGE:-}" ]; then
    log_error "Verified Release Bundle v2 runtime projection is incomplete"
    return 1
  fi

  login_staging_registry || return 1

  export COMPOSE_PROJECT_NAME=classroompath-staging

  log_info "Pulling release candidate migrations image for ${STAGING_RELEASE_SHA:-origin-main}..."
  docker pull "$CLASSROOMPATH_MIGRATIONS_IMAGE" || return 1

  if ! declare -f activate_openpath_firefox_assets_generation >/dev/null 2>&1; then
    log_error "Release runtime helper does not support deferred OpenPath Firefox asset activation"
    return 1
  fi
  log_info "Preparing OpenPath Firefox release assets for ${STAGING_RELEASE_SHA:-origin-main}..."
  prepare_openpath_firefox_assets_from_image \
    "$OPENPATH_FIREFOX_ASSETS_IMAGE" \
    "${STAGING_RELEASE_SHA:-origin-main}" \
    prepare-only || return 1

  log_info "Pulling release candidate images for ${STAGING_RELEASE_SHA:-origin-main}..."
  docker compose pull gateway api windows-offline-installer-provision spa || return 1
  # The disk cleanup may have pruned the verifier since its preflight pull.
  docker pull "$CLASSROOMPATH_VERIFIER_IMAGE" || return 1

  IMAGE_SOURCE="release-candidate"
  RESOLVED_GATEWAY_IMAGE="$(resolve_pulled_digest "$CLASSROOMPATH_GATEWAY_IMAGE")" || return 1
  RESOLVED_MIGRATIONS_IMAGE="$(resolve_pulled_digest "$CLASSROOMPATH_MIGRATIONS_IMAGE")" || return 1
  RESOLVED_OPENPATH_FIREFOX_ASSETS_IMAGE="$(resolve_pulled_digest "$OPENPATH_FIREFOX_ASSETS_IMAGE")" || return 1
  RESOLVED_OPENPATH_API_IMAGE="$(resolve_pulled_digest "$OPENPATH_API_IMAGE")" || return 1
  RESOLVED_OPENPATH_VERSION="${OPENPATH_VERSION:-}"
  RESOLVED_OPENPATH_LINUX_AGENT_VERSION="${OPENPATH_LINUX_AGENT_VERSION:-}"
  RESOLVED_OPENPATH_LINUX_AGENT_APT_SUITE="${OPENPATH_LINUX_AGENT_APT_SUITE:-}"
  RESOLVED_SPA_IMAGE="$(resolve_pulled_digest "$CLASSROOMPATH_SPA_IMAGE")" || return 1
  RESOLVED_VERIFIER_IMAGE="$(resolve_pulled_digest "$CLASSROOMPATH_VERIFIER_IMAGE")" || return 1
  write_release_state || return 1
  return 0
}

ensure_staging_release_candidate_runtime_env() {
  if [ "${STAGING_USE_RELEASE_CANDIDATE:-0}" != "1" ]; then
    return 0
  fi

  if [ -z "${OPENPATH_FIREFOX_ASSETS_IMAGE:-}" ] ||
    [ -z "${STAGING_RELEASE_RUN_ID:-}" ] ||
    [ -z "${CLASSROOMPATH_VERIFIER_IMAGE:-}" ] ||
    [ -z "${OPENPATH_VERSION:-}" ] ||
    [ -z "${OPENPATH_LINUX_AGENT_VERSION:-}" ] ||
    [ -z "${OPENPATH_LINUX_AGENT_APT_SUITE:-}" ] ||
    [ -z "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION:-}" ] ||
    [ -z "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT:-}" ] ||
    [ -z "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG:-}" ] ||
    [ -z "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256:-}" ]; then
    log_error "Release candidate manifest did not export OpenPath runtime versions"
    return 1
  fi

  require_openpath_linux_agent_runtime_pin || return 1
  require_windows_offline_installer_runtime_pin || return 1

  return 0
}

deploy_from_source() {
  log_info "Rebuilding containers from source..."
  export COMPOSE_PROJECT_NAME=classroompath-staging
  unset CLASSROOMPATH_GATEWAY_IMAGE OPENPATH_API_IMAGE CLASSROOMPATH_SPA_IMAGE
  remove_env_file_var "$APP_DIR/config/.env" OPENPATH_VERSION
  remove_env_file_var "$APP_DIR/config/.env" OPENPATH_LINUX_AGENT_VERSION
  remove_env_file_var "$APP_DIR/config/.env" OPENPATH_LINUX_AGENT_APT_SUITE
  RESOLVED_OPENPATH_VERSION=""
  RESOLVED_OPENPATH_LINUX_AGENT_VERSION=""
  RESOLVED_OPENPATH_LINUX_AGENT_APT_SUITE=""

  docker compose down --remove-orphans 2>/dev/null || true
  docker rm -f classroompath-staging-api-1 classroompath-staging-gateway-1 classroompath-staging-spa-1 2>/dev/null || true
  docker rm -f classroompath-api classroompath-gateway classroompath-spa 2>/dev/null || true

  if ! docker compose build --quiet; then
    log_warn "Build failed in quiet mode; retrying with verbose output..."
    docker compose build || return 1
  fi

  local built_app_sha=""
  local built_openpath_sha=""
  built_app_sha="$(git -C "$APP_DIR" rev-parse HEAD)" || return 1
  built_openpath_sha="$(git -C "$APP_DIR" rev-parse HEAD:upstream/openpath)" || return 1
  upsert_env_file_var "$APP_DIR/config/.env" APP_SHA "$built_app_sha" || return 1
  upsert_env_file_var "$APP_DIR/config/.env" OPENPATH_SHA "$built_openpath_sha" || return 1

  APP_SHA="$built_app_sha" OPENPATH_SHA="$built_openpath_sha" \
    docker compose up -d --force-recreate || return 1
  IMAGE_SOURCE="source-build"
  RESOLVED_GATEWAY_IMAGE="classroompath-gateway:local"
  RESOLVED_MIGRATIONS_IMAGE="classroompath-migrations:local"
  RESOLVED_OPENPATH_API_IMAGE="classroompath-api:local"
  RESOLVED_SPA_IMAGE="classroompath-spa:local"
  write_release_state
  return 0
}

load_staging_release_manifest() {
  local release_manifest_b64=""
  local release_bundle_b64=""
  local openpath_contract_b64=""
  local expected_release_id=""
  local expected_rc_run_id=""
  local expected_app_sha=""
  local expected_openpath_sha=""
  local expected_contract_sha256=""
  local normalized_manifest_file=""
  local payload_image_source=""
  local payload_deployment_mode=""

  if [ -n "${STAGING_DEPLOY_PAYLOAD_B64:-}" ]; then
    STAGING_DEPLOY_PAYLOAD_FILE="$(mktemp)"
    decode_deploy_payload_base64 "$STAGING_DEPLOY_PAYLOAD_B64" "$STAGING_DEPLOY_PAYLOAD_FILE" >/dev/null
    payload_image_source="$(deploy_payload_get "$STAGING_DEPLOY_PAYLOAD_FILE" image_source)"
    payload_deployment_mode="$(deploy_payload_get "$STAGING_DEPLOY_PAYLOAD_FILE" deployment_mode)"
    STAGING_IMAGE_SOURCE="${payload_image_source:-${STAGING_IMAGE_SOURCE:-source-build}}"
    STAGING_DEPLOYMENT_MODE="${payload_deployment_mode:-${STAGING_DEPLOYMENT_MODE:-debug}}"
    if [ "$STAGING_IMAGE_SOURCE" = "release-candidate" ]; then
      STAGING_USE_RELEASE_CANDIDATE=1
    else
      STAGING_USE_RELEASE_CANDIDATE=0
    fi
    expected_release_id="$(deploy_payload_get "$STAGING_DEPLOY_PAYLOAD_FILE" release_id || true)"
    expected_rc_run_id="$(deploy_payload_get "$STAGING_DEPLOY_PAYLOAD_FILE" rc_run_id || true)"
    release_bundle_b64="$(deploy_payload_get "$STAGING_DEPLOY_PAYLOAD_FILE" release_bundle_base64 || true)"
    openpath_contract_b64="$(deploy_payload_get "$STAGING_DEPLOY_PAYLOAD_FILE" openpath_contract_base64 || true)"
  fi

  if [ "${STAGING_USE_RELEASE_CANDIDATE:-0}" != "1" ]; then
    return 0
  fi

  if [ -n "${STAGING_DEPLOY_PAYLOAD_FILE:-}" ] && [ -f "$STAGING_DEPLOY_PAYLOAD_FILE" ]; then
    release_manifest_b64="$(deploy_payload_get "$STAGING_DEPLOY_PAYLOAD_FILE" manifest_base64)"
  else
    release_manifest_b64="$STAGING_RELEASE_MANIFEST_B64"
  fi

  if [ -z "$release_bundle_b64" ]; then
    release_bundle_b64="${STAGING_RELEASE_BUNDLE_B64:-}"
  fi
  if [ -z "$openpath_contract_b64" ]; then
    openpath_contract_b64="${STAGING_OPENPATH_CONTRACT_B64:-}"
  fi
  if [ -z "$expected_release_id" ]; then
    expected_release_id="${STAGING_RELEASE_ID:-}"
  fi
  if [ -z "${STAGING_RELEASE_RUN_ID:-}" ]; then
    STAGING_RELEASE_RUN_ID="$expected_rc_run_id"
  elif [ -n "$expected_rc_run_id" ] && [ "$STAGING_RELEASE_RUN_ID" != "$expected_rc_run_id" ]; then
    log_error "Release Bundle v2 RC run ID conflicts with deploy intent"
    return 1
  fi

  if [ -z "$release_bundle_b64" ] || [ -z "$openpath_contract_b64" ] || [ -z "$expected_release_id" ]; then
    log_error "Promotion-eligible staging requires an exact Release Bundle v2, contract, and releaseId"
    return 1
  fi

  STAGING_RELEASE_BUNDLE_FILE="$(mktemp)"
  STAGING_OPENPATH_CONTRACT_FILE="$(mktemp)"
  STAGING_RELEASE_BUNDLE_RUNTIME_FILE="$(mktemp)"
  printf '%s' "$release_bundle_b64" | base64 --decode > "$STAGING_RELEASE_BUNDLE_FILE"
  printf '%s' "$openpath_contract_b64" | base64 --decode > "$STAGING_OPENPATH_CONTRACT_FILE"
  node "$APP_DIR/scripts/release-bundle.mjs" verify \
    --bundle-file "$STAGING_RELEASE_BUNDLE_FILE" \
    --contract-file "$STAGING_OPENPATH_CONTRACT_FILE" \
    --release-id "$expected_release_id" \
    --classroompath-sha "${STAGING_RELEASE_SHA:-}" \
    --output-env "$STAGING_RELEASE_BUNDLE_RUNTIME_FILE" >/dev/null

  set -a
  # shellcheck disable=SC1090
  . "$STAGING_RELEASE_BUNDLE_RUNTIME_FILE"
  set +a

  expected_app_sha="${STAGING_RELEASE_SHA:-${APP_SHA:-}}"
  expected_openpath_sha="${STAGING_OPENPATH_SHA:-}"
  expected_contract_sha256="${STAGING_OPENPATH_CONTRACT_SHA256:-}"
  if [ -z "$expected_openpath_sha" ] || [ -z "$expected_contract_sha256" ]; then
    log_error "Verified Release Bundle v2 did not project OpenPath identity"
    return 1
  fi
  if [ -n "${STAGING_RELEASE_ID:-}" ] && [ "$STAGING_RELEASE_ID" != "$RELEASE_ID" ]; then
    log_error "Release Bundle v2 releaseId conflicts with deploy intent"
    return 1
  fi
  if [ -n "${STAGING_OPENPATH_SHA:-}" ] && [ "$STAGING_OPENPATH_SHA" != "$OPENPATH_SHA" ]; then
    log_error "Release Bundle v2 OpenPath SHA conflicts with deploy intent"
    return 1
  fi
  if [ -n "${STAGING_OPENPATH_CONTRACT_SHA256:-}" ] && [ "$STAGING_OPENPATH_CONTRACT_SHA256" != "$OPENPATH_CONTRACT_SHA256" ]; then
    log_error "Release Bundle v2 contract hash conflicts with deploy intent"
    return 1
  fi
  if [ -n "$expected_app_sha" ] && [ "$APP_SHA" != "$expected_app_sha" ]; then
    log_error "Release Bundle v2 ClassroomPath SHA does not match staging target"
    return 1
  fi

  local gitlink_openpath_sha=""
  gitlink_openpath_sha="$(git -C "$APP_DIR/upstream/openpath" rev-parse HEAD)"
  if [ "$gitlink_openpath_sha" != "$OPENPATH_SHA" ]; then
    log_error "Release Bundle v2 OpenPath SHA does not match the checked-out gitlink"
    return 1
  fi

  export RELEASE_ID OPENPATH_SHA OPENPATH_CONTRACT_SHA256
  STAGING_RELEASE_ID="$RELEASE_ID"
  STAGING_OPENPATH_SHA="$OPENPATH_SHA"
  STAGING_OPENPATH_CONTRACT_SHA256="$OPENPATH_CONTRACT_SHA256"
  STAGING_RELEASE_SHA="$APP_SHA"

  # The legacy manifest is retained only for diagnostics and old tooling. The
  # verified bundle projection above is the sole runtime authority.
  if [ -n "$release_manifest_b64" ]; then
    STAGING_RELEASE_MANIFEST_FILE="$(mktemp)"
    decode_release_manifest_base64 "$release_manifest_b64" "$STAGING_RELEASE_MANIFEST_FILE" >/dev/null
  fi
}

login_staging_registry() {
  if [ "${STAGING_USE_RELEASE_CANDIDATE:-0}" != "1" ]; then
    return 0
  fi

  if [ "${STAGING_REGISTRY_LOGIN_DONE:-0}" = "1" ]; then
    return 0
  fi

  if [ -n "${STAGING_GHCR_TOKEN:-}" ]; then
    if [ -z "${STAGING_GHCR_USERNAME:-}" ]; then
      log_error "STAGING_GHCR_TOKEN is set but STAGING_GHCR_USERNAME is missing"
      return 1
    fi

    echo "$STAGING_GHCR_TOKEN" | docker login ghcr.io -u "$STAGING_GHCR_USERNAME" --password-stdin
  fi

  STAGING_REGISTRY_LOGIN_DONE=1
}

preflight_staging_release_candidate_image() {
  local label="$1"
  local image_ref="$2"
  local pull_log=""

  if [ -z "$image_ref" ]; then
    log_error "GHCR preflight missing ${label} image ref"
    return 1
  fi

  # GHCR's token endpoint and blob CDN occasionally drop a connection (seen as
  # `Post "https://ghcr.io/token": EOF`). Retry only those transient network
  # errors, a bounded number of times; denied access or a missing manifest fails
  # on the first attempt because waiting cannot fix it.
  local max_attempts="${STAGING_GHCR_PREFLIGHT_ATTEMPTS:-4}"
  local attempt=1
  local transient_pattern='EOF|i/o timeout|TLS handshake timeout|connection reset|connection refused|request canceled|context deadline exceeded|failed to fetch oauth token|50[0-9] |Bad Gateway|Service Unavailable|Gateway Timeout'
  local permanent_pattern='denied|unauthorized|forbidden|manifest unknown|no such manifest|not found'

  pull_log="$(mktemp)"
  log_info "Preflighting ${label} image from GHCR: ${image_ref}"
  while :; do
    if docker pull "$image_ref" >"$pull_log" 2>&1; then
      rm -f "$pull_log"
      return 0
    fi
    if grep -qiE "$permanent_pattern" "$pull_log" || ! grep -qiE "$transient_pattern" "$pull_log"; then
      break
    fi
    if [ "$attempt" -ge "$max_attempts" ]; then
      break
    fi
    log_warn "GHCR preflight hit a transient registry error for ${label} image (attempt ${attempt}/${max_attempts}): $(tail -n 1 "$pull_log")"
    sleep $((attempt * 5))
    attempt=$((attempt + 1))
  done

  log_error "GHCR preflight failed for ${label} image: ${image_ref}"
  if grep -qiE "$permanent_pattern" "$pull_log"; then
    log_error "Registry access or digest resolution failed for ${label} image: ${image_ref}"
  elif grep -qiE "$transient_pattern" "$pull_log"; then
    log_error "Registry network error persisted after ${attempt} attempts for ${label} image: ${image_ref}"
  fi
  cat "$pull_log" >&2
  rm -f "$pull_log"
  return 1
}

preflight_staging_release_candidate_images() {
  if [ "${STAGING_USE_RELEASE_CANDIDATE:-0}" != "1" ]; then
    return 0
  fi

  ensure_staging_release_candidate_runtime_env || return 1

  preflight_staging_release_candidate_image "verifier" "$CLASSROOMPATH_VERIFIER_IMAGE" || return 1
  preflight_staging_release_candidate_image "migrations" "$CLASSROOMPATH_MIGRATIONS_IMAGE" || return 1
  preflight_staging_release_candidate_image "gateway" "$CLASSROOMPATH_GATEWAY_IMAGE" || return 1
  preflight_staging_release_candidate_image "OpenPath API" "$OPENPATH_API_IMAGE" || return 1
  preflight_staging_release_candidate_image "SPA" "$CLASSROOMPATH_SPA_IMAGE" || return 1
  preflight_staging_release_candidate_image "OpenPath Firefox assets" "$OPENPATH_FIREFOX_ASSETS_IMAGE" || return 1
}

load_deploy_host_preflight_helper() {
  DEPLOY_HOST_PREFLIGHT_HELPER_PATH="$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deploy-host-preflight.sh")"

  if [ ! -f "$DEPLOY_HOST_PREFLIGHT_HELPER_PATH" ]; then
    printf 'Deploy host preflight helper not found after checkout: %s\n' "$DEPLOY_HOST_PREFLIGHT_HELPER_PATH" >&2
    exit 1
  fi

  # shellcheck source=lib/deploy-host-preflight.sh
  source "$DEPLOY_HOST_PREFLIGHT_HELPER_PATH"
}

load_deploy_container_platform_helper() {
  DEPLOY_CONTAINER_PLATFORM_HELPER_PATH="$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deploy-container-platform.sh")"

  if [ ! -f "$DEPLOY_CONTAINER_PLATFORM_HELPER_PATH" ]; then
    printf 'Deploy container platform helper not found after checkout: %s\n' "$DEPLOY_CONTAINER_PLATFORM_HELPER_PATH" >&2
    exit 1
  fi

  # shellcheck source=lib/deploy-container-platform.sh
  source "$DEPLOY_CONTAINER_PLATFORM_HELPER_PATH"
}

load_staging_rollback_helper() {
  STAGING_ROLLBACK_HELPER_PATH="$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/staging-rollback.sh")"

  if [ ! -f "$STAGING_ROLLBACK_HELPER_PATH" ]; then
    log_error "Staging rollback helper not found after checkout: $STAGING_ROLLBACK_HELPER_PATH"
    return 1
  fi

  # shellcheck source=lib/staging-rollback.sh
  source "$STAGING_ROLLBACK_HELPER_PATH"
}

load_staging_runtime_executor_helpers() {
  DEPLOYMENT_TRANSACTION_HELPER_PATH="$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deployment-transaction.sh")"
  DEPLOYMENT_LEDGER_HELPER_PATH="$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deployment-ledger.sh")"
  DEPLOY_RUNTIME_EXECUTOR_HELPER_PATH="$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deploy-runtime-executor.sh")"

  if ! deployment_transaction_helper_supports_contract "$DEPLOYMENT_TRANSACTION_HELPER_PATH"; then
    log_error "Checked-out deployment-transaction helper does not meet the minimum contract"
    return 1
  fi
  # shellcheck source=lib/deployment-transaction.sh
  source "$DEPLOYMENT_TRANSACTION_HELPER_PATH"

  if ! deployment_ledger_helper_supports_contract "$DEPLOYMENT_LEDGER_HELPER_PATH"; then
    log_error "Checked-out deployment-ledger helper does not meet the minimum contract"
    return 1
  fi
  # shellcheck source=lib/deployment-ledger.sh
  source "$DEPLOYMENT_LEDGER_HELPER_PATH"

  if ! deploy_runtime_executor_helper_supports_contract "$DEPLOY_RUNTIME_EXECUTOR_HELPER_PATH"; then
    log_error "Checked-out deploy-runtime-executor helper does not meet the minimum contract"
    return 1
  fi
  # shellcheck source=lib/deploy-runtime-executor.sh
  source "$DEPLOY_RUNTIME_EXECUTOR_HELPER_PATH"

  DEPLOYMENT_TRANSACTION_FILE="$STATE_DIR/deployment-phase.env"
  DEPLOYMENT_TRANSACTION_HISTORY_FILE="$STATE_DIR/deployment-phase-history.env"
  DEPLOYMENT_LEDGER_FILE="$STATE_DIR/deployment-ledger.jsonl"
  DEPLOYMENT_ENVIRONMENT=staging
  DEPLOYMENT_STATE_USE_VERIFIER=1
  ROLLBACK_READINESS_USE_VERIFIER=1
  export DEPLOYMENT_TRANSACTION_FILE DEPLOYMENT_TRANSACTION_HISTORY_FILE
  export DEPLOYMENT_LEDGER_FILE DEPLOYMENT_ENVIRONMENT DEPLOYMENT_STATE_USE_VERIFIER
  export ROLLBACK_READINESS_USE_VERIFIER
}

initialize_staging_runtime_transaction() {
  if [ "${STAGING_USE_RELEASE_CANDIDATE:-0}" != "1" ]; then
    return 0
  fi

  local previous_release_id=""
  if deployment_state_v2_pointer_present current; then
    previous_release_id="$(tr -d '\r\n' < "$DEPLOYMENT_STATE_CURRENT_POINTER_FILE")"
  fi
  CANDIDATE_SHA="$STAGING_RELEASE_SHA"
  RC_RUN_ID="$STAGING_RELEASE_RUN_ID"
  PREVIOUS_RELEASE_ID="$previous_release_id"
  CURRENT_RELEASE_ID="$previous_release_id"
  CANDIDATE_RELEASE_ID="$RELEASE_ID"
  REQUESTED_RELEASE_ID="$RELEASE_ID"
  export CANDIDATE_SHA RC_RUN_ID PREVIOUS_RELEASE_ID CURRENT_RELEASE_ID
  export CANDIDATE_RELEASE_ID REQUESTED_RELEASE_ID
  deployment_transaction_init \
    "$DEPLOYMENT_TRANSACTION_FILE" \
    "$previous_release_id" \
    "$RELEASE_ID"
}

load_staging_deployment_state_helper() {
  DEPLOYMENT_STATE_HELPER_PATH="$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/deployment-state.sh")"
  if [ ! -f "$DEPLOYMENT_STATE_HELPER_PATH" ] ||
    ! deployment_state_helper_supports_contract "$DEPLOYMENT_STATE_HELPER_PATH"; then
    log_error "Staging deployment-state helper not found or incompatible after checkout"
    return 1
  fi

  # shellcheck source=lib/deployment-state.sh
  source "$DEPLOYMENT_STATE_HELPER_PATH"
  deployment_state_init_paths "$STATE_DIR"
  CURRENT_STATE_FILE="$DEPLOYMENT_STATE_CURRENT_FILE"
  PREVIOUS_STATE_FILE="$DEPLOYMENT_STATE_PREVIOUS_FILE"
  PENDING_STATE_FILE="${DEPLOYMENT_STATE_PENDING_FILE:-$STATE_DIR/pending-images.env}"
}

prepare_staging_checkout() {
  cd "$APP_DIR"

  if [ "${STAGING_USE_RELEASE_CANDIDATE:-0}" = "1" ] &&
    [[ "${STAGING_RELEASE_SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then
    log_info "Fetching exact staging Release Candidate ${STAGING_RELEASE_SHA}..."
    git -c fetch.recurseSubmodules=false fetch --no-recurse-submodules origin "$STAGING_RELEASE_SHA"
    log_info "Resetting to the exact Release Candidate..."
    git -c submodule.recurse=false reset --hard "$STAGING_RELEASE_SHA"
  else
    log_info "Fetching latest from origin..."
    git -c fetch.recurseSubmodules=false fetch --no-recurse-submodules origin main
    log_info "Resetting to origin/main..."
    git -c submodule.recurse=false reset --hard origin/main
  fi

  log_info "Updating submodules..."
  git submodule sync --recursive

  # A staging host can keep a submodule HEAD from a previous candidate whose
  # commit was never published (for example after a local release burn). Fetch
  # the exact gitlink recorded by this release candidate and update without a
  # network fetch so git cannot ask origin for that stale, unpublished commit.
  upstream_submodule_path="upstream/openpath"
  if [ -e "$upstream_submodule_path/.git" ]; then
    upstream_submodule_sha="$(git rev-parse "HEAD:$upstream_submodule_path")"
    upstream_submodule_url="$(git config --file .gitmodules --get "submodule.${upstream_submodule_path}.url" || true)"
    if [ -n "$upstream_submodule_sha" ] && [ -n "$upstream_submodule_url" ]; then
      git -C "$upstream_submodule_path" fetch "$upstream_submodule_url" "$upstream_submodule_sha"
      if ! git submodule update --init --recursive --force --no-fetch; then
        git submodule update --init --recursive --force
      fi
    else
      git submodule update --init --recursive --force
    fi
  else
    git submodule update --init --recursive --force
  fi
  remote_deploy_reload_checked_out_helpers "$APP_DIR/scripts/lib/common.sh"
  RELEASE_EXECUTION_HELPER_PATH="$(resolve_remote_helper_path "$SCRIPT_DIR" "$APP_DIR" "lib/release-execution.sh")"
  if release_execution_helper_supports_contract "$RELEASE_EXECUTION_HELPER_PATH"; then
    # shellcheck source=lib/release-execution.sh
    source "$RELEASE_EXECUTION_HELPER_PATH"
  else
    log_error "Checked-out release-execution helper does not meet the minimum contract"
    exit 1
  fi
  load_staging_deployment_state_helper || exit 1
  load_staging_rollback_helper || exit 1
  load_staging_runtime_executor_helpers || exit 1
  release_execution_init_context "$DEPLOY_CONTEXT_FILE"
  load_deploy_host_preflight_helper
  load_deploy_container_platform_helper
  configure_deploy_container_platform "${STAGING_CONTAINER_PLATFORM:-linux/amd64}"
  verify_deploy_container_platform
  log_info "Staging checkout is now at $(git rev-parse HEAD)"

  if [ "${STAGING_USE_RELEASE_CANDIDATE:-0}" = "1" ]; then
    if [ "$(git rev-parse HEAD)" != "$STAGING_RELEASE_SHA" ]; then
      log_error "Staging checkout is not at the exact Release Candidate SHA"
      exit 1
    fi
  fi

  load_staging_release_manifest
  if [ "${STAGING_USE_RELEASE_CANDIDATE:-0}" = "1" ]; then
    deployment_state_capture_previous_release || exit 1
  fi
  initialize_staging_runtime_transaction || exit 1
  login_staging_registry
  preflight_staging_release_candidate_images
  classify_migration_risk
  release_execution_mark_stage preflight || return 1
}

run_staging_runtime_validation() {
  local staging_public_url="${STAGING_PUBLIC_URL:-}"
  local staging_canary_public_url="${STAGING_CANARY_PUBLIC_URL:-}"

  if [ -z "$staging_public_url" ]; then
    staging_public_url="$(node "$APP_DIR/scripts/deploy-targets.mjs" get staging publicUrl)"
  fi
  if [ -z "$staging_canary_public_url" ]; then
    staging_canary_public_url="$(node "$APP_DIR/scripts/deploy-targets.mjs" get staging canaryPublicUrl 2>/dev/null || printf '%s' "$staging_public_url")"
  fi

  staging_public_url="${staging_public_url%/}"
  staging_canary_public_url="${staging_canary_public_url%/}"
  export OPENPATH_FIREFOX_EXTENSION_INSTALL_URL="$staging_canary_public_url/api/extensions/firefox/openpath.xpi"

  log_info "Syncing staging public runtime env..."
  upsert_env_file_var "$APP_DIR/config/.env" PUBLIC_URL "$staging_public_url"
  upsert_env_file_var "$APP_DIR/config/.env" CORS_ORIGINS "$staging_public_url"
  upsert_env_file_var "$APP_DIR/config/.env" OPENPATH_FIREFOX_EXTENSION_INSTALL_URL "$OPENPATH_FIREFOX_EXTENSION_INSTALL_URL"

  log_info "Syncing billing runtime env..."
  bash scripts/sync-billing-env.sh "$APP_DIR/config/.env"

  log_info "Validating runtime config..."
  CLASSROOMPATH_VERIFIER_IMAGE="${CLASSROOMPATH_VERIFIER_IMAGE:-}" bash scripts/validate-runtime-config-docker.sh
}

run_staging_email_delivery_preflight() {
  log_info "Checking transactional email delivery..."
  CP_EMAIL_PREFLIGHT_MODE="${CP_EMAIL_PREFLIGHT_MODE:-required}" \
    CLASSROOMPATH_VERIFIER_IMAGE="${CLASSROOMPATH_VERIFIER_IMAGE:-}" \
    bash scripts/check-email-delivery-docker.sh
}

run_staging_preflight_checks() {
  run_remote_deploy_phase_group staging-preflight run_staging_runtime_validation run_staging_email_delivery_preflight
}

cleanup_staging_disk_if_needed() {
  cleanup_docker_disk_if_needed "Staging host"
}

run_staging_database_migrations() {
  release_execution_mark_stage migrations || return 1

  if [ "$STAGING_IMAGE_MODE" = "source-build" ]; then
    log_info "Running database migrations from workspace sources..."
    bash "$APP_DIR/scripts/run-migrations-docker.sh" --cp --openpath || return 1
  else
    if [ -z "${CLASSROOMPATH_MIGRATIONS_IMAGE:-}" ]; then
      die "Release candidate migrations image ref is missing" 1
    fi

    log_info "Running database migrations from release candidate image..."
    bash "$APP_DIR/scripts/run-migrations-docker.sh" --cp --openpath \
      --env-file "$STAGING_CANDIDATE_ENV_FILE" \
      --runner-image "$CLASSROOMPATH_MIGRATIONS_IMAGE" || return 1
  fi

  # shellcheck disable=SC2034 # consumed by release execution/state helpers
  DB_MIGRATED=1
  release_execution_mark_stage startup || return 1
}

staging_runtime_adapter_prepare() {
  FAILURE_POINT="runtime-prepare"
  FAILURE_CATEGORY="runtime-prepare"
  FAILURE_MESSAGE="staging release candidate preparation failed"
  export FAILURE_POINT FAILURE_CATEGORY FAILURE_MESSAGE
  deploy_with_release_candidates || return 1
  prepare_staging_release_candidate_runtime_projection || return 1
}

staging_runtime_adapter_migrate() {
  run_staging_database_migrations || return 1
}

prepare_staging_release_candidate_runtime_projection() {
  local runtime_projection_file="${DEPLOYMENT_STATE_RELEASES_DIR:-$STATE_DIR/releases}/$RELEASE_ID/runtime.env"

  FAILURE_POINT="runtime-projection"
  FAILURE_CATEGORY="state-write"
  FAILURE_MESSAGE="staging release candidate runtime projection failed"
  export FAILURE_POINT FAILURE_CATEGORY FAILURE_MESSAGE
  STAGING_CANDIDATE_ENV_FILE="$(mktemp "$STATE_DIR/candidate-config.XXXXXX")" || return 1
  export STAGING_CANDIDATE_ENV_FILE
  cp "$APP_DIR/config/.env" "$STAGING_CANDIDATE_ENV_FILE" || return 1
  chmod 600 "$STAGING_CANDIDATE_ENV_FILE" || return 1
  apply_release_runtime_projection_to_env_file \
    "$runtime_projection_file" \
    "$STAGING_CANDIDATE_ENV_FILE" || return 1
  upsert_env_file_var "$STAGING_CANDIDATE_ENV_FILE" OPENPATH_FIREFOX_RELEASE_ROOT /openpath-firefox-release || return 1
  persist_openpath_firefox_release_dir "$STAGING_CANDIDATE_ENV_FILE" || return 1
}

activate_staging_release_candidate_runtime_projection() {
  local installed_env=""
  [ "${MUTATION_BOUNDARY_REACHED:-0}" = 1 ] || return 1
  [ -f "${STAGING_CANDIDATE_ENV_FILE:-}" ] && [ ! -L "$STAGING_CANDIDATE_ENV_FILE" ] || return 1
  installed_env="$(mktemp "$APP_DIR/config/.env.candidate.XXXXXX")" || return 1
  if ! install -m 600 "$STAGING_CANDIDATE_ENV_FILE" "$installed_env" ||
    ! mv -f "$installed_env" "$APP_DIR/config/.env"; then
    rm -f "$installed_env"
    return 1
  fi
}

staging_runtime_adapter_switch() {
  FAILURE_POINT="container-switch"
  FAILURE_CATEGORY="container-switch"
  FAILURE_MESSAGE="staging release candidate container switch failed"
  export FAILURE_POINT FAILURE_CATEGORY FAILURE_MESSAGE
  deploy_runtime_compose_switch \
    activate_staging_release_candidate_runtime \
    compose_up_force_recreate_no_build || return 1
}

activate_staging_release_candidate_runtime() {
  log_info "Starting staging from release candidate images..."
  activate_staging_release_candidate_runtime_projection || return 1
  activate_openpath_firefox_assets_generation || return 1
}

run_staging_data_tasks_check() {
  local env_file="$1"
  local runner_image="${2:-}"
  local log_file=""
  local pending_line=""
  local -a args=(--check-data-tasks --app-dir "$APP_DIR" --env-file "$env_file")

  if [ -n "$runner_image" ]; then
    args+=(--runner-image "$runner_image")
  fi

  log_info "Checking pending data tasks..."
  log_file="$(mktemp)" || return 1

  if bash "$APP_DIR/scripts/run-migrations-docker.sh" "${args[@]}" >"$log_file" 2>&1; then
    cat "$log_file"
    rm -f "$log_file"
    return 0
  fi

  cat "$log_file" >&2
  pending_line="$(grep -E '\[data-tasks\].*pending' "$log_file" | tail -n 1 || true)"
  rm -f "$log_file"
  if [ -n "$pending_line" ]; then
    FAILURE_MESSAGE="$pending_line"
  else
    FAILURE_MESSAGE="data task check failed after staging startup"
  fi
  export FAILURE_MESSAGE
  log_error "$FAILURE_MESSAGE"
  return 1
}

staging_runtime_adapter_validate_live() {
  FAILURE_POINT="runtime-projection-live"
  FAILURE_CATEGORY="runtime-attestation"
  FAILURE_MESSAGE="live staging runtime projection does not match the verified release"
  export FAILURE_POINT FAILURE_CATEGORY FAILURE_MESSAGE
  DEPLOY_RUNTIME_PROJECTION_FILE="${DEPLOYMENT_STATE_RELEASES_DIR:-$STATE_DIR/releases}/$RELEASE_ID/runtime.env"
  DEPLOY_RUNTIME_PROJECTION_SERVICES="classroompath-gateway classroompath-api"
  DEPLOY_RUNTIME_EXPECTED_COMPOSE_PROJECT=classroompath-staging
  export DEPLOY_RUNTIME_PROJECTION_FILE DEPLOY_RUNTIME_PROJECTION_SERVICES
  export DEPLOY_RUNTIME_EXPECTED_COMPOSE_PROJECT
  deploy_runtime_validate_live_projection || return 1
  FAILURE_POINT="data-tasks-check"
  FAILURE_CATEGORY="runtime-attestation"
  FAILURE_MESSAGE="pending data tasks after staging startup"
  export FAILURE_POINT FAILURE_CATEGORY FAILURE_MESSAGE
  if [ -z "${STAGING_CANDIDATE_ENV_FILE:-}" ] || [ -z "${CLASSROOMPATH_MIGRATIONS_IMAGE:-}" ]; then
    log_error "Staging data task check requires the migrations image and candidate env file"
    return 1
  fi
  run_staging_data_tasks_check "$STAGING_CANDIDATE_ENV_FILE" "$CLASSROOMPATH_MIGRATIONS_IMAGE"
}

staging_runtime_adapter_fault_barrier() {
  return 0
}

deploy_runtime_adapter_recover() {
  # Keep the candidate identity in the caller's scope for the terminal ledger.
  # restore_previous_release_state is intentionally allowed to dynamically
  # rebind these locals while it loads and starts the previous release.
  local RELEASE_ID="${RELEASE_ID:-}"
  local RC_RUN_ID="${RC_RUN_ID:-}"
  local APP_SHA="${APP_SHA:-}"
  local OPENPATH_SHA="${OPENPATH_SHA:-}"
  local OPENPATH_CONTRACT_SHA256="${OPENPATH_CONTRACT_SHA256:-}"
  local IMAGE_SOURCE="${IMAGE_SOURCE:-}"
  local OPENPATH_VERSION="${OPENPATH_VERSION:-}"
  local OPENPATH_LINUX_AGENT_VERSION="${OPENPATH_LINUX_AGENT_VERSION:-}"
  local OPENPATH_LINUX_AGENT_APT_SUITE="${OPENPATH_LINUX_AGENT_APT_SUITE:-}"
  local OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION="${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION:-}"
  local OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT="${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT:-}"
  local OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG="${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG:-}"
  local OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256="${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256:-}"
  local CLASSROOMPATH_GATEWAY_IMAGE="${CLASSROOMPATH_GATEWAY_IMAGE:-}"
  local CLASSROOMPATH_MIGRATIONS_IMAGE="${CLASSROOMPATH_MIGRATIONS_IMAGE:-}"
  local OPENPATH_FIREFOX_ASSETS_IMAGE="${OPENPATH_FIREFOX_ASSETS_IMAGE:-}"
  local OPENPATH_API_IMAGE="${OPENPATH_API_IMAGE:-}"
  local CLASSROOMPATH_SPA_IMAGE="${CLASSROOMPATH_SPA_IMAGE:-}"
  local CLASSROOMPATH_VERIFIER_IMAGE="${CLASSROOMPATH_VERIFIER_IMAGE:-}"

  restore_previous_release_state
  return $?
}

start_observability_after_deploy() {
  local observability_script="$APP_DIR/scripts/start-observability.sh"

  if [ ! -f "$observability_script" ]; then
    log_info "Observability start script not found; skipping"
    return 0
  fi

  if ! bash "$observability_script" </dev/null; then
    log_warn "Observability startup failed; the application deployment remains successful"
  fi
  return 0
}

execute_staging_runtime() {
  if [ "${STAGING_USE_RELEASE_CANDIDATE:-0}" = "1" ]; then
    cd "$APP_DIR/docker"
    configure_compose_journald_overlay "$APP_DIR/docker"
    DEPLOY_RUNTIME_HEALTH_URL="${STAGING_GATEWAY_HEALTH_URL:-http://localhost:3001/cp/health}"
    DEPLOY_RUNTIME_READY_URL="${STAGING_READY_URL:-http://localhost:3001/cp/ready}"
    export DEPLOY_RUNTIME_HEALTH_URL DEPLOY_RUNTIME_READY_URL
    deploy_runtime_execute \
      staging_runtime_adapter_prepare \
      staging_runtime_adapter_migrate \
      staging_runtime_adapter_switch \
      staging_runtime_adapter_validate_live \
      staging_runtime_adapter_fault_barrier
    return $?
  fi

  run_staging_database_migrations || return 1
  start_staging_runtime || return 1
  wait_for_staging_runtime_readiness || return 1
  FAILURE_POINT="data-tasks-check"
  FAILURE_CATEGORY="runtime-attestation"
  FAILURE_MESSAGE="pending data tasks after staging startup"
  export FAILURE_POINT FAILURE_CATEGORY FAILURE_MESSAGE
  run_staging_data_tasks_check "$APP_DIR/config/.env"
}

start_staging_runtime() {
  cd "$APP_DIR/docker"
  configure_compose_journald_overlay "$APP_DIR/docker"

  plan_staging_runtime_deploy

  if ! apply_staging_runtime_deploy; then
    fail_after_migrations "$STAGING_DEPLOY_FAILURE_MESSAGE"
  fi
}

plan_staging_runtime_deploy() {
  if [ "$STAGING_IMAGE_MODE" = "source-build" ]; then
    STAGING_DEPLOY_PLAN="source-build"
    STAGING_DEPLOY_FAILURE_MESSAGE="Staging source deployment failed after migrations"
    return 0
  fi

  STAGING_DEPLOY_PLAN="release-candidate"
  STAGING_DEPLOY_FAILURE_MESSAGE="Staging release-candidate deploy failed after migrations"
}

apply_staging_runtime_deploy() {
  case "${STAGING_DEPLOY_PLAN:-}" in
    source-build)
      deploy_from_source
      ;;
    release-candidate)
      deploy_with_release_candidates
      ;;
    *)
      die "Unknown staging deploy plan: ${STAGING_DEPLOY_PLAN:-unset}" 1
      ;;
  esac
}

wait_for_staging_runtime_readiness() {
  log_info "Containers started from ${IMAGE_SOURCE}, waiting for health..."

  if ! timeout 60 bash -c 'until docker compose ps | grep -q "healthy"; do sleep 2; done'; then
    docker compose ps
    fail_after_migrations "Timeout waiting for staging health checks"
  fi

  for i in 1 2 3 4 5; do
    if curl -sf http://localhost:3001/cp/health > /dev/null 2>&1; then
      log_success "Gateway health check passed"
      break
    fi

    if [ "$i" -eq 5 ]; then
      docker logs classroompath-gateway --tail 30
      fail_after_migrations "Gateway health checks failed after deployment"
    fi

    log_warn "Health check attempt $i failed, retrying..."
    sleep 5
  done

  release_execution_mark_stage readiness || return 1

  local ready_check=""
  for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
    ready_check=$(curl -sS http://localhost:3001/cp/ready 2>/dev/null || true)
    if [ -z "$ready_check" ]; then
      ready_check='{"ready":false}'
    fi

    if echo "$ready_check" | grep -q '"ready":true'; then
      log_success "Application readiness OK"
      release_execution_mark_stage completed || return 1
      activate_release_bundle_state
      return 0
    fi

    if [ "$i" -lt 12 ]; then
      log_warn "Application not ready (attempt $i/12), waiting 5s..."
      sleep 5
    else
      log_error "Readiness response: $ready_check"
      docker logs classroompath-gateway --tail 50 || true
      docker logs classroompath-api --tail 50 || true
      fail_after_migrations "Application readiness failed after staging deployment"
    fi
  done
}

run_remote_deploy_phases \
  prepare_staging_checkout \
  run_staging_preflight_checks \
  cleanup_staging_disk_if_needed \
  execute_staging_runtime \
  start_observability_after_deploy
