#!/usr/bin/env bash
# staging-rollback.sh - fail-closed rollback for the remote staging runtime
# shellcheck shell=bash

STAGING_ROLLBACK_HELPER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STAGING_ROLLBACK_READINESS_HELPER_PATH="$STAGING_ROLLBACK_HELPER_DIR/rollback-readiness.sh"
if [ ! -f "$STAGING_ROLLBACK_READINESS_HELPER_PATH" ]; then
  log_error "Rollback readiness helper not found: $STAGING_ROLLBACK_READINESS_HELPER_PATH"
  return 1
fi

# shellcheck source=rollback-readiness.sh
source "$STAGING_ROLLBACK_READINESS_HELPER_PATH"

staging_rollback_mark_failed() {
  ROLLBACK_RESULT="failed"
  if ! write_deploy_context; then
    log_error "Unable to persist failed staging rollback state"
  fi
  return 1
}

staging_rollback_wait_for_health_and_readiness() {
  rollback_wait_for_health_and_readiness \
    "${STAGING_ROLLBACK_PUBLIC_URL:-http://localhost:3001}" \
    "${STAGING_ROLLBACK_READINESS_ATTEMPTS:-12}" \
    "${STAGING_ROLLBACK_READINESS_DELAY_SECONDS:-5}" \
    "${STAGING_ROLLBACK_CURL_TIMEOUT_SECONDS:-10}"
}

restore_previous_release_state() {
  local previous_state_file="${PREVIOUS_STATE_FILE:-}"
  local current_state_file="${CURRENT_STATE_FILE:-}"
  local app_dir="${APP_DIR:-}"
  local snapshot_image_source=""
  local v2_previous_release=0
  local -a required_snapshot_fields=(
    APP_SHA
    IMAGE_SOURCE
    CLASSROOMPATH_GATEWAY_IMAGE
    CLASSROOMPATH_MIGRATIONS_IMAGE
    OPENPATH_FIREFOX_ASSETS_IMAGE
    OPENPATH_API_IMAGE
    OPENPATH_VERSION
    CLASSROOMPATH_SPA_IMAGE
    OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION
    OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT
    OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG
    OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256
  )

  # The v2 path delegates to scripts/lib/release-bundle-state.mjs and verifies
  # the immutable previous pointer before any checkout or Docker mutation.
  if declare -f deployment_state_v2_pointer_present >/dev/null 2>&1 &&
    deployment_state_v2_pointer_present previous; then
    v2_previous_release=1
    if ! deployment_state_load_previous_release; then
      log_error "Previous staging Release Bundle v2 state could not be verified"
      ROLLBACK_RESULT="unavailable"
      return 1
    fi
    snapshot_image_source="${IMAGE_SOURCE:-}"
    required_snapshot_fields+=(
      RELEASE_ID
      RC_RUN_ID
      OPENPATH_SHA
      OPENPATH_CONTRACT_SHA256
      CLASSROOMPATH_VERIFIER_IMAGE
      OPENPATH_LINUX_AGENT_VERSION
      OPENPATH_LINUX_AGENT_APT_SUITE
    )
    for field_name in "${required_snapshot_fields[@]}"; do
      if [ -z "${!field_name:-}" ]; then
        log_error "Previous staging Release Bundle state is missing $field_name"
        ROLLBACK_RESULT="unavailable"
        return 1
      fi
    done
  else
    if [ ! -f "$previous_state_file" ]; then
      log_warn "No previous release metadata available; cannot restore previous release"
      ROLLBACK_RESULT="unavailable"
      if ! write_deploy_context; then
        log_error "Unable to persist unavailable staging rollback state"
      fi
      return 1
    fi

    if ! snapshot_image_source="$(release_state_snapshot_value "$previous_state_file" IMAGE_SOURCE)"; then
      log_error "Previous staging release metadata does not declare IMAGE_SOURCE"
      ROLLBACK_RESULT="unavailable"
      return 1
    fi
  fi

  case "$snapshot_image_source" in
    release-candidate)
      if [ "$v2_previous_release" -eq 0 ]; then
        required_snapshot_fields+=(
          OPENPATH_LINUX_AGENT_VERSION
          OPENPATH_LINUX_AGENT_APT_SUITE
        )
      fi
      ;;
    source-build)
      if [ "$v2_previous_release" -eq 1 ]; then
        log_error "Release Bundle v2 staging rollback must use release-candidate images"
        ROLLBACK_RESULT="unavailable"
        return 1
      fi
      ;;
    *)
      log_error "Previous staging release image source is not rollback-compatible: $snapshot_image_source"
      ROLLBACK_RESULT="unavailable"
      return 1
      ;;
  esac

  if [ "$v2_previous_release" -eq 0 ] && ! release_state_require_snapshot_fields \
    "$previous_state_file" \
    current-runtime \
    "${required_snapshot_fields[@]}"; then
    ROLLBACK_RESULT="unavailable"
    return 1
  fi

  log_warn "Attempting to restore previous staging release state..."
  # shellcheck disable=SC2034 # persisted by the caller's release-state helper
  ROLLBACK_ATTEMPTED=1
  if ! write_deploy_context; then
    staging_rollback_mark_failed || return 1
  fi

  if [ "$v2_previous_release" -eq 0 ]; then
    set -a
    # shellcheck disable=SC1090 # the previous release snapshot is operator state
    if ! . "$previous_state_file"; then
      set +a
      log_error "Previous staging release metadata could not be loaded"
      staging_rollback_mark_failed || return 1
    fi
    set +a
  fi

  # Never restore a pre-canonical ClassroomPath release. The complete
  # OpenPath installer pin is the compatibility boundary for both source and
  # release-candidate rollback paths.
  if ! require_windows_offline_installer_runtime_pin; then
    staging_rollback_mark_failed || return 1
  fi

  if [ "${IMAGE_SOURCE:-}" = "release-candidate" ] &&
    ! require_openpath_linux_agent_runtime_pin; then
    staging_rollback_mark_failed || return 1
  fi

  if ! git checkout --detach "$APP_SHA"; then
    staging_rollback_mark_failed || return 1
  fi
  if ! git reset --hard "$APP_SHA"; then
    staging_rollback_mark_failed || return 1
  fi
  if ! git submodule sync --recursive; then
    staging_rollback_mark_failed || return 1
  fi
  if ! git submodule update --init --recursive --force; then
    staging_rollback_mark_failed || return 1
  fi
  local checked_out_openpath_sha=""
  checked_out_openpath_sha="$(git rev-parse --verify -q HEAD:upstream/openpath)" || checked_out_openpath_sha=""
  if [ "$v2_previous_release" -eq 1 ]; then
    if [ "$checked_out_openpath_sha" != "$OPENPATH_SHA" ]; then
      log_error "Checked-out OpenPath gitlink $checked_out_openpath_sha does not match Release Bundle OpenPath SHA $OPENPATH_SHA"
      staging_rollback_mark_failed || return 1
    fi
  fi

  if ! cd "$app_dir/docker"; then
    staging_rollback_mark_failed || return 1
  fi
  export COMPOSE_PROJECT_NAME=classroompath-staging

  # Compose reports these as the service versions. Older snapshots do not record
  # the OpenPath commit, so take it from the restored checkout.
  OPENPATH_SHA="$checked_out_openpath_sha"
  export APP_SHA OPENPATH_SHA
  if ! upsert_env_file_var "$app_dir/config/.env" APP_SHA "$APP_SHA"; then
    staging_rollback_mark_failed || return 1
  fi
  if ! upsert_env_file_var "$app_dir/config/.env" OPENPATH_SHA "$OPENPATH_SHA"; then
    staging_rollback_mark_failed || return 1
  fi

  if ! upsert_env_file_var "$app_dir/config/.env" OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION:-}"; then
    staging_rollback_mark_failed || return 1
  fi
  if ! upsert_env_file_var "$app_dir/config/.env" OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT:-}"; then
    staging_rollback_mark_failed || return 1
  fi
  if ! upsert_env_file_var "$app_dir/config/.env" OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG:-}"; then
    staging_rollback_mark_failed || return 1
  fi
  if ! upsert_env_file_var "$app_dir/config/.env" OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256 "${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256:-}"; then
    staging_rollback_mark_failed || return 1
  fi

  if [ "${IMAGE_SOURCE:-source-build}" = "release-candidate" ]; then
    export CLASSROOMPATH_GATEWAY_IMAGE
    export CLASSROOMPATH_MIGRATIONS_IMAGE
    export OPENPATH_API_IMAGE
    export CLASSROOMPATH_SPA_IMAGE
    if ! upsert_env_file_var "$app_dir/config/.env" OPENPATH_VERSION "${OPENPATH_VERSION:-}"; then
      staging_rollback_mark_failed || return 1
    fi
    if ! upsert_env_file_var "$app_dir/config/.env" OPENPATH_LINUX_AGENT_VERSION "${OPENPATH_LINUX_AGENT_VERSION:-}"; then
      staging_rollback_mark_failed || return 1
    fi
    if ! upsert_env_file_var "$app_dir/config/.env" OPENPATH_LINUX_AGENT_APT_SUITE "${OPENPATH_LINUX_AGENT_APT_SUITE:-}"; then
      staging_rollback_mark_failed || return 1
    fi
    if ! docker compose pull gateway api windows-offline-installer-provision spa; then
      staging_rollback_mark_failed || return 1
    fi
    if ! compose_up_force_recreate_no_build; then
      staging_rollback_mark_failed || return 1
    fi
  else
    unset OPENPATH_LINUX_AGENT_APT_SUITE
    if ! remove_env_file_var "$app_dir/config/.env" OPENPATH_VERSION; then
      staging_rollback_mark_failed || return 1
    fi
    if ! remove_env_file_var "$app_dir/config/.env" OPENPATH_LINUX_AGENT_VERSION; then
      staging_rollback_mark_failed || return 1
    fi
    if ! remove_env_file_var "$app_dir/config/.env" OPENPATH_LINUX_AGENT_APT_SUITE; then
      staging_rollback_mark_failed || return 1
    fi
    unset CLASSROOMPATH_GATEWAY_IMAGE OPENPATH_API_IMAGE CLASSROOMPATH_SPA_IMAGE
    if ! docker compose build; then
      staging_rollback_mark_failed || return 1
    fi
    if ! docker compose up -d --force-recreate; then
      staging_rollback_mark_failed || return 1
    fi
  fi

  if ! staging_rollback_wait_for_health_and_readiness; then
    staging_rollback_mark_failed || return 1
  fi

  if [ "$v2_previous_release" -eq 1 ]; then
    if ! deployment_state_activate_previous_release; then
      staging_rollback_mark_failed || return 1
    fi
  elif ! cp "$previous_state_file" "$current_state_file"; then
    staging_rollback_mark_failed || return 1
  fi
  ROLLBACK_RESULT="success"
  if ! write_deploy_context; then
    # shellcheck disable=SC2034 # persisted by the caller's release-state helper
    ROLLBACK_RESULT="failed"
    return 1
  fi
  return 0
}
