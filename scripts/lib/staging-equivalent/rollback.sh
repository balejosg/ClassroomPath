#!/usr/bin/env bash
# shellcheck shell=bash

k_stage_recovery_before_boundary() {
  local generation_file="${K_RECOVERY_GENERATION_FILE:-$K_EVIDENCE_DIR/recovery-generation.env}"
  local prepared_file="${K_RECOVERY_PREPARED_FILE:-$K_EVIDENCE_DIR/recovery-prepared.env}"
  local expected_persisted=""
  local persisted_release_root=""
  local existing_entry=""

  k_validate_prepared_recovery_artifact || return 1
  K_RECOVERY_TRANSMITTED_FILE="${K_RECOVERY_TRANSMITTED_FILE:-$K_EVIDENCE_DIR/recovery-transmitted.tgz}"
  k_validate_evidence_path "$K_RECOVERY_TRANSMITTED_FILE" 'Transmitted recovery artifact' || return 1
  expected_persisted="$K_DEPLOY_ROOT/recovery/releases/$K_RECOVERY_ARTIFACT_SHA256/production-recovery-bundle.tgz"
  if [ -n "${K_RECOVERY_PERSISTED_FILE:-}" ] && [ "$K_RECOVERY_PERSISTED_FILE" != "$expected_persisted" ]; then
    k_error 'K_RECOVERY_PERSISTED_FILE must be the canonical artifact path for the exact R hash'
    return 1
  fi
  K_RECOVERY_PERSISTED_FILE="$expected_persisted"
  export K_RECOVERY_TRANSMITTED_FILE K_RECOVERY_PERSISTED_FILE
  k_validate_evidence_path "$generation_file" 'Recovery generation record' || return 1
  k_validate_evidence_path "$prepared_file" 'Recovery prepared record' || return 1
  k_stage_immutable_copy "$K_RECOVERY_ARTIFACT_FILE" "$K_RECOVERY_TRANSMITTED_FILE" || return 1
  persisted_release_root="$(dirname "$K_RECOVERY_PERSISTED_FILE")"
  if [ -e "$K_RECOVERY_PERSISTED_FILE" ]; then
    k_validate_recovery_persisted || return 1
    k_require_durable_recovery_artifact || return 1
  elif [ -e "$persisted_release_root" ]; then
    [ -d "$persisted_release_root" ] || {
      k_error 'Recovery release path exists but is not a directory'
      return 1
    }
    for existing_entry in "$persisted_release_root"/* "$persisted_release_root"/.[!.]* "$persisted_release_root"/..?*; do
      [ -e "$existing_entry" ] || continue
      k_error 'Recovery release path contains state without the exact durable identity'
      return 1
    done
  fi
  if [ -f "$generation_file" ]; then
    [ "$(k_read_required_file_value "$generation_file" RECOVERY_GENERATION_COUNT)" = 1 ] || return 1
    [ "$(k_read_required_file_value "$generation_file" RECOVERY_ARTIFACT_SHA256)" = "$K_RECOVERY_ARTIFACT_SHA256" ] || return 1
  else
    {
      printf 'RECOVERY_GENERATION_COUNT=1\n'
      printf 'RECOVERY_ARTIFACT_SHA256=%s\n' "$K_RECOVERY_ARTIFACT_SHA256"
    } > "$generation_file"
    chmod 600 "$generation_file"
  fi
  {
    printf 'RECOVERY_PREPARED_BEFORE_BOUNDARY=true\n'
    printf 'RECOVERY_SOURCE_SHA=%s\n' "$K_RECOVERY_SOURCE_SHA"
    printf 'RECOVERY_CONTRACT_VERSION=%s\n' "$K_RECOVERY_CONTRACT_VERSION"
    printf 'RECOVERY_SOURCE_VERSION=%s\n' "$K_RECOVERY_SOURCE_VERSION"
    printf 'RECOVERY_ARTIFACT_SHA256=%s\n' "$K_RECOVERY_ARTIFACT_SHA256"
    printf 'RECOVERY_EXECUTOR_SHA256=%s\n' "$K_RECOVERY_EXECUTOR_SHA256"
    printf 'RECOVERY_TRANSMITTED_FILE=%s\n' "$K_RECOVERY_TRANSMITTED_FILE"
    printf 'RECOVERY_PERSISTED_FILE=%s\n' "$K_RECOVERY_PERSISTED_FILE"
    printf 'RECOVERY_PERSISTED_BEFORE_BOUNDARY=%s\n' "$([ -f "$K_RECOVERY_PERSISTED_FILE" ] && printf true || printf false)"
  } > "$prepared_file"
  chmod 600 "$prepared_file"
  K_RECOVERY_PREPARED_FILE="$prepared_file"
  export K_RECOVERY_PREPARED_FILE
}

k_stage_stable_rollback_wrapper() {
  local source="${K_RECOVERY_WRAPPER_SOURCE_FILE:-}"
  local destination="${K_RECOVERY_WRAPPER_FILE:-$K_EVIDENCE_DIR/rollback-production-remote.sh}"
  local canonical_source="${K_RECOVERY_SOURCE_DIR:-}/scripts/rollback-production-remote.sh"
  [ -n "$source" ] || { k_error 'K_RECOVERY_WRAPPER_SOURCE_FILE is required'; return 1; }
  k_validate_external_file "$source" 'Stable rollback wrapper source' || return 1
  k_validate_evidence_path "$destination" 'Stable rollback wrapper destination' || return 1
  [ -f "$canonical_source" ] || {
    k_error 'Recovery source checkout has no stable rollback wrapper'
    return 1
  }
  cmp -- "$source" "$canonical_source" || {
    k_error 'Stable rollback wrapper is not the exact file from R'
    return 1
  }
  k_require_sha64 K_RECOVERY_WRAPPER_SHA256 "${K_RECOVERY_WRAPPER_SHA256:-}" || return 1
  if [ ! -f "$destination" ]; then
    k_stage_immutable_copy "$source" "$destination" || return 1
    chmod 700 "$destination"
  fi
  [ "$(k_hash_file "$destination")" = "$K_RECOVERY_WRAPPER_SHA256" ] || {
    k_error 'Stable rollback wrapper hash mismatch'
    return 1
  }
  case "$destination" in
    "$K_APP_DIR"|"$K_APP_DIR"/*) k_error 'Rollback wrapper must be outside APP_DIR'; return 1 ;;
  esac
  K_RECOVERY_WRAPPER_FILE="$destination"
  export K_RECOVERY_WRAPPER_FILE
}

k_stage_diagnostic_fallback() {
  local source="${K_DIAGNOSTIC_FALLBACK_FILE:-}"
  local destination="${K_DIAGNOSTIC_STAGED_FALLBACK_FILE:-$K_EVIDENCE_DIR/diagnostic-fallback.sh}"
  local canonical_source="${K_RECOVERY_SOURCE_DIR:-}/scripts/lib/production-deployment-diagnostic-fallback.sh"

  [ -n "$source" ] || { k_error 'K_DIAGNOSTIC_FALLBACK_FILE is required'; return 1; }
  k_validate_external_file "$source" 'Stable diagnostic fallback source' || return 1
  k_validate_evidence_path "$destination" 'Stable diagnostic fallback destination' || return 1
  [ -f "$canonical_source" ] || {
    k_error 'Recovery source checkout has no diagnostic fallback'
    return 1
  }
  cmp -- "$source" "$canonical_source" || {
    k_error 'Diagnostic fallback is not the exact file from R'
    return 1
  }
  case "$source" in
    "$K_APP_DIR"|"$K_APP_DIR"/*) k_error 'Diagnostic fallback must be outside APP_DIR'; return 1 ;;
  esac
  k_require_sha64 K_DIAGNOSTIC_FALLBACK_SHA256 "${K_DIAGNOSTIC_FALLBACK_SHA256:-}" || return 1
  [ "$(k_hash_file "$source")" = "$K_DIAGNOSTIC_FALLBACK_SHA256" ] || return 1
  k_stage_immutable_copy "$source" "$destination" || return 1
  chmod 700 "$destination"
  K_DIAGNOSTIC_STAGED_FALLBACK_FILE="$destination"
  export K_DIAGNOSTIC_STAGED_FALLBACK_FILE
}

k_require_durable_recovery_artifact() {
  local require_transmitted="${1:-1}"
  local allow_missing_transmitted="${2:-0}"
  local allow_ambiguous_state="${3:-0}"
  local identity_file="$K_DEPLOY_ROOT/recovery/current-artifact.env"
  local transaction_file="$K_DEPLOY_ROOT/release-state/deployment-phase.env"
  local artifact_path=""
  local artifact_sha=""
  local identity_recovery_sha=""
  local identity_source_sha=""
  local identity_contract_version=""
  local identity_source_version=""
  local identity_executor_sha=""
  local identity_candidate_sha=""
  local identity_artifact_version=""
  local identity_preflight=""
  local extracted_dir=""
  local expected_artifact_path=""
  local state_transaction_id=""
  local state_candidate_release_id=""
  local state_candidate_sha=""
  local state_recovery_artifact_version=""
  local state_recovery_source_sha=""
  local state_recovery_contract_version=""
  local state_recovery_source_version=""
  local state_recovery_artifact_sha256=""
  local state_recovery_executor_sha256=""
  local state_recovery_artifact_path=""
  local state_identity_complete=1

  K_RECOVERY_STATE_AMBIGUOUS=0
  export K_RECOVERY_STATE_AMBIGUOUS

  [ -f "$identity_file" ] && [ ! -L "$identity_file" ] || { k_error 'Durable recovery identity is missing or symlinked'; return 1; }
  k_source_recovery_artifact_helper || return 1
  identity_artifact_version="$(k_read_required_file_value "$identity_file" PRODUCTION_RECOVERY_ARTIFACT_VERSION)" || return 1
  identity_recovery_sha="$(k_read_required_file_value "$identity_file" PRODUCTION_RECOVERY_SHA)" || return 1
  identity_source_sha="$(k_read_required_file_value "$identity_file" PRODUCTION_RECOVERY_SOURCE_SHA)" || return 1
  identity_contract_version="$(k_read_required_file_value "$identity_file" PRODUCTION_RECOVERY_CONTRACT_VERSION)" || return 1
  identity_source_version="$(k_read_required_file_value "$identity_file" PRODUCTION_RECOVERY_SOURCE_VERSION)" || return 1
  artifact_sha="$(k_read_required_file_value "$identity_file" PRODUCTION_RECOVERY_ARTIFACT_SHA256)" || return 1
  identity_executor_sha="$(k_read_required_file_value "$identity_file" PRODUCTION_RECOVERY_EXECUTOR_SHA256)" || return 1
  identity_candidate_sha="$(k_read_required_file_value "$identity_file" PRODUCTION_RECOVERY_CANDIDATE_SHA)" || return 1
  identity_preflight="$(k_read_required_file_value "$identity_file" PRODUCTION_RECOVERY_PREFLIGHT)" || return 1
  artifact_path="$(k_read_required_file_value "$identity_file" PRODUCTION_RECOVERY_ARTIFACT_PATH)" || return 1
  [ "$identity_artifact_version" = 1 ] || return 1
  [ "${K_RECOVERY_SHA:-$identity_recovery_sha}" = "$identity_recovery_sha" ] || return 1
  [ "${K_RECOVERY_SOURCE_SHA:-$identity_source_sha}" = "$identity_source_sha" ] || return 1
  [ "${K_RECOVERY_CONTRACT_VERSION:-$identity_contract_version}" = "$identity_contract_version" ] || return 1
  [ "${K_RECOVERY_SOURCE_VERSION:-$identity_source_version}" = "$identity_source_version" ] || return 1
  [ "${K_RECOVERY_ARTIFACT_SHA256:-$artifact_sha}" = "$artifact_sha" ] || return 1
  [ "${K_RECOVERY_EXECUTOR_SHA256:-$identity_executor_sha}" = "$identity_executor_sha" ] || return 1
  [ "${K_CANDIDATE_SHA:-$identity_candidate_sha}" = "$identity_candidate_sha" ] || return 1
  [ "$identity_preflight" = passed ] || return 1
  K_RECOVERY_SHA="$identity_recovery_sha"
  K_RECOVERY_SOURCE_SHA="$identity_source_sha"
  K_RECOVERY_CONTRACT_VERSION="$identity_contract_version"
  K_RECOVERY_SOURCE_VERSION="$identity_source_version"
  K_RECOVERY_ARTIFACT_SHA256="$artifact_sha"
  K_RECOVERY_EXECUTOR_SHA256="$identity_executor_sha"
  K_CANDIDATE_SHA="$identity_candidate_sha"
  K_RECOVERY_PERSISTED_FILE="$artifact_path"
  export K_RECOVERY_SHA K_RECOVERY_SOURCE_SHA K_RECOVERY_CONTRACT_VERSION K_RECOVERY_SOURCE_VERSION
  export K_RECOVERY_ARTIFACT_SHA256 K_RECOVERY_EXECUTOR_SHA256 K_CANDIDATE_SHA K_RECOVERY_PERSISTED_FILE
  expected_artifact_path="$K_DEPLOY_ROOT/recovery/releases/$K_RECOVERY_ARTIFACT_SHA256/production-recovery-bundle.tgz"
  [ "$artifact_path" = "$expected_artifact_path" ] || {
    k_error 'Durable recovery artifact must use the canonical hash-addressed path'
    return 1
  }
  if [ "$allow_ambiguous_state" = 1 ]; then
    if [ -f "$transaction_file" ] && [ ! -L "$transaction_file" ]; then
      state_transaction_id="$(k_read_file_value "$transaction_file" DEPLOYMENT_TRANSACTION_ID || true)"
      state_candidate_release_id="$(k_read_file_value "$transaction_file" CANDIDATE_RELEASE_ID || true)"
      state_candidate_sha="$(k_read_file_value "$transaction_file" CANDIDATE_SHA || true)"
      state_recovery_artifact_version="$(k_read_file_value "$transaction_file" RECOVERY_ARTIFACT_VERSION || true)"
      state_recovery_source_sha="$(k_read_file_value "$transaction_file" RECOVERY_SOURCE_SHA || true)"
      state_recovery_contract_version="$(k_read_file_value "$transaction_file" RECOVERY_CONTRACT_VERSION || true)"
      state_recovery_source_version="$(k_read_file_value "$transaction_file" RECOVERY_SOURCE_VERSION || true)"
      state_recovery_artifact_sha256="$(k_read_file_value "$transaction_file" RECOVERY_ARTIFACT_SHA256 || true)"
      state_recovery_executor_sha256="$(k_read_file_value "$transaction_file" RECOVERY_EXECUTOR_SHA256 || true)"
      state_recovery_artifact_path="$(k_read_file_value "$transaction_file" RECOVERY_ARTIFACT_PATH || true)"
      if [ -z "${K_TRANSACTION_ID:-}" ] || [ "$state_transaction_id" != "$K_TRANSACTION_ID" ] ||
        [ -z "${K_C_RELEASE_ID:-}" ] || [ "$state_candidate_release_id" != "$K_C_RELEASE_ID" ] ||
        [ -z "${K_CANDIDATE_SHA:-}" ] || [ "$state_candidate_sha" != "$K_CANDIDATE_SHA" ] ||
        [ "$state_recovery_artifact_version" != 1 ] ||
        [ -z "${K_RECOVERY_SOURCE_SHA:-}" ] || [ "$state_recovery_source_sha" != "$K_RECOVERY_SOURCE_SHA" ] ||
        [ -z "${K_RECOVERY_CONTRACT_VERSION:-}" ] || [ "$state_recovery_contract_version" != "$K_RECOVERY_CONTRACT_VERSION" ] ||
        [ -z "${K_RECOVERY_SOURCE_VERSION:-}" ] || [ "$state_recovery_source_version" != "$K_RECOVERY_SOURCE_VERSION" ] ||
        [ -z "${K_RECOVERY_ARTIFACT_SHA256:-}" ] || [ "$state_recovery_artifact_sha256" != "$K_RECOVERY_ARTIFACT_SHA256" ] ||
        [ -z "${K_RECOVERY_EXECUTOR_SHA256:-}" ] || [ "$state_recovery_executor_sha256" != "$K_RECOVERY_EXECUTOR_SHA256" ] ||
        [ -z "${K_RECOVERY_PERSISTED_FILE:-}" ] || [ "$state_recovery_artifact_path" != "$K_RECOVERY_PERSISTED_FILE" ]; then
        state_identity_complete=0
      fi
    else
      state_identity_complete=0
    fi
    if [ "$state_identity_complete" -ne 1 ]; then
      # R remains the only recovery source after the forward may have crossed
      # the boundary.  The executor must still prove ROLLED_BACK/current=P
      # before this function reports a safe result.
      K_RECOVERY_STATE_AMBIGUOUS=1
      export K_RECOVERY_STATE_AMBIGUOUS
    fi
  else
    [ -f "$transaction_file" ] && [ ! -L "$transaction_file" ] || return 1
    [ "$(k_read_required_file_value "$transaction_file" RECOVERY_ARTIFACT_VERSION)" = 1 ] || return 1
    [ "$(k_read_required_file_value "$transaction_file" RECOVERY_SOURCE_SHA)" = "$K_RECOVERY_SOURCE_SHA" ] || return 1
    [ "$(k_read_required_file_value "$transaction_file" RECOVERY_CONTRACT_VERSION)" = "$K_RECOVERY_CONTRACT_VERSION" ] || return 1
    [ "$(k_read_required_file_value "$transaction_file" RECOVERY_SOURCE_VERSION)" = "$K_RECOVERY_SOURCE_VERSION" ] || return 1
    [ "$(k_read_required_file_value "$transaction_file" RECOVERY_ARTIFACT_SHA256)" = "$K_RECOVERY_ARTIFACT_SHA256" ] || return 1
    [ "$(k_read_required_file_value "$transaction_file" RECOVERY_EXECUTOR_SHA256)" = "$K_RECOVERY_EXECUTOR_SHA256" ] || return 1
    [ "$(k_read_required_file_value "$transaction_file" RECOVERY_ARTIFACT_PATH)" = "$K_RECOVERY_PERSISTED_FILE" ] || return 1
  fi
  [ -f "$artifact_path" ] && [ ! -L "$artifact_path" ] || return 1
  [ "$(k_hash_file "$artifact_path")" = "$K_RECOVERY_ARTIFACT_SHA256" ] || return 1
  production_recovery_artifact_archive_has_safe_paths "$artifact_path" || return 1
  extracted_dir="$(mktemp -d)" || return 1
  if ! tar -xzf "$artifact_path" -C "$extracted_dir" --no-same-owner --no-same-permissions; then
    rm -rf "$extracted_dir"
    k_error 'Durable recovery artifact cannot be extracted'
    return 1
  fi
  if ! production_recovery_artifact_bundle_is_complete "$extracted_dir"; then
    rm -rf "$extracted_dir"
    return 1
  fi
  rm -rf "$extracted_dir"
  if [ "$require_transmitted" = 1 ] || [ -n "${K_RECOVERY_TRANSMITTED_FILE:-}" ]; then
    if [ -f "${K_RECOVERY_TRANSMITTED_FILE:-}" ] && [ ! -L "$K_RECOVERY_TRANSMITTED_FILE" ]; then
      cmp -- "$K_RECOVERY_TRANSMITTED_FILE" "$artifact_path" || {
        k_error 'Transmitted recovery bytes differ from durable bytes'
        return 1
      }
    elif [ "$require_transmitted" = 1 ] || [ "$allow_missing_transmitted" != 1 ] ||
      [ -e "${K_RECOVERY_TRANSMITTED_FILE:-}" ]; then
      k_error 'Transmitted recovery artifact is required for this rollback path'
      return 1
    fi
  fi
}

k_validate_manual_rollback_fence() {
  local phase_file="$K_DEPLOY_ROOT/release-state/deployment-phase.env"
  local phase=""
  local boundary=""
  local current=""
  local previous=""
  local candidate=""
  local candidate_sha=""
  local transaction_id=""
  local expected_artifact=""

  K_MANUAL_ROLLBACK_NOOP=0
  [ -f "$phase_file" ] && [ ! -L "$phase_file" ] || {
    k_error 'Manual rollback requires a readable durable transaction state'
    return 1
  }
  phase="$(k_read_required_file_value "$phase_file" DEPLOYMENT_PHASE)" || return 1
  boundary="$(k_read_required_file_value "$phase_file" MUTATION_BOUNDARY_REACHED)" || return 1
  current="$(k_read_required_file_value "$phase_file" CURRENT_RELEASE_ID)" || return 1
  previous="$(k_read_required_file_value "$phase_file" PREVIOUS_RELEASE_ID)" || return 1
  candidate="$(k_read_required_file_value "$phase_file" CANDIDATE_RELEASE_ID)" || return 1
  candidate_sha="$(k_read_required_file_value "$phase_file" CANDIDATE_SHA)" || return 1
  transaction_id="$(k_read_required_file_value "$phase_file" DEPLOYMENT_TRANSACTION_ID)" || return 1
  k_require_transaction_id "$transaction_id" || return 1
  [ -n "${K_P_RELEASE_ID:-}" ] && [ "$previous" = "$K_P_RELEASE_ID" ] || {
    k_error 'Manual rollback transaction does not identify the configured baseline P'
    return 1
  }
  [ -n "${K_C_RELEASE_ID:-}" ] && [ "$candidate" = "$K_C_RELEASE_ID" ] || {
    k_error 'Manual rollback transaction does not identify the configured candidate C'
    return 1
  }
  [ -n "${K_CANDIDATE_SHA:-}" ] && [ "$candidate_sha" = "$K_CANDIDATE_SHA" ] || {
    k_error 'Manual rollback transaction does not identify the configured candidate SHA'
    return 1
  }
  if [ "$phase" = ROLLED_BACK ] && [ "$boundary" = 1 ] && [ "$current" = "$previous" ]; then
    K_MANUAL_ROLLBACK_NOOP=1
    export K_MANUAL_ROLLBACK_NOOP
    k_info 'Manual rollback fence shows that P is already restored; no mutation required'
    return 0
  fi
  [ "$boundary" = 1 ] || {
    k_error 'Manual rollback refuses a transaction that has not crossed the mutation boundary'
    return 1
  }
  case "$phase" in
    SWITCHING|ACTIVATED_UNVERIFIED|VERIFIED|COMMITTED|FAILED|ROLLING_BACK) ;;
    *) k_error "Manual rollback refuses phase $phase"; return 1 ;;
  esac
  [ -n "${K_PREVIOUS_RELEASE_ID:-}" ] && [ "$previous" = "$K_PREVIOUS_RELEASE_ID" ] || {
    k_error 'Manual rollback transaction does not identify the expected baseline P'
    return 1
  }
  k_require_durable_recovery_artifact 0 1 || return 1
  expected_artifact="$K_DEPLOY_ROOT/recovery/releases/$K_RECOVERY_ARTIFACT_SHA256/production-recovery-bundle.tgz"
  [ "$K_RECOVERY_PERSISTED_FILE" = "$expected_artifact" ] || {
    k_error 'Manual rollback must use the canonical persisted recovery artifact path'
    return 1
  }
  export K_MANUAL_ROLLBACK_NOOP
}

k_run_rollback_from_stdin() {
  local recovery_b64=""
  local effective_path="${K_EFFECTIVE_HOST_PATH:-${PATH:-}}"
  local history_file="${K_TRANSACTION_HISTORY_FILE:-}"

  if [ "${K_MANUAL_ROLLBACK:-0}" = 1 ]; then
    k_validate_manual_rollback_fence || return 1
    [ "${K_MANUAL_ROLLBACK_NOOP:-0}" = 1 ] && return 0
    history_file=""
  fi
  k_stage_stable_rollback_wrapper || return 1
  if [ "${K_MANUAL_ROLLBACK:-0}" = 1 ]; then
    k_require_durable_recovery_artifact 0 1 || return 1
  elif [ "${K_RECOVERY_REQUIRED_AFTER_FORWARD:-0}" = 1 ]; then
    # The persisted R archive is the recovery source of truth once the
    # boundary is crossed.  Compare a transmitted copy when it survives, but
    # do not let a post-boundary evidence failure suppress recovery.
    k_require_durable_recovery_artifact 0 1 1 || return 1
  else
    k_require_durable_recovery_artifact || return 1
  fi
  if [ "${K_MANUAL_ROLLBACK:-0}" = 1 ]; then
    # Re-read the durable fence after all artifact checks and immediately
    # before transmitting R; an intervening successful rollback is a safe
    # no-op, while any other fence drift aborts without host mutation.
    k_validate_manual_rollback_fence || return 1
    [ "${K_MANUAL_ROLLBACK_NOOP:-0}" = 1 ] && return 0
  fi
  recovery_b64="$(base64 "$K_RECOVERY_PERSISTED_FILE" | tr -d '\r\n')"
  (
    cd "$K_APP_DIR"
    PATH="$effective_path" env \
      -u PRODUCTION_RECOVERY_EXECUTOR_PATH -u PRODUCTION_RECOVERY_SHA \
      -u PRODUCTION_RECOVERY_SOURCE_SHA -u PRODUCTION_RECOVERY_ARTIFACT_SHA256 \
      -u PRODUCTION_RECOVERY_EXECUTOR_SHA256 -u PRODUCTION_RECOVERY_CONTRACT_VERSION \
      -u PRODUCTION_RECOVERY_SOURCE_VERSION \
      DEPLOYMENT_TRANSACTION_HISTORY_FILE="$history_file" \
      DEPLOYMENT_TRANSACTION_ID="${K_TRANSACTION_ID:-}" \
      CANDIDATE_RELEASE_ID="${K_C_RELEASE_ID:-}" \
      PREVIOUS_RELEASE_ID="${K_PREVIOUS_RELEASE_ID:-}" \
      RECOVERY_REQUIRED_AFTER_FORWARD="${K_RECOVERY_REQUIRED_AFTER_FORWARD:-0}" \
      PRODUCTION_RECOVERY_SHA="$K_RECOVERY_SHA" PRODUCTION_RECOVERY_SOURCE_SHA="$K_RECOVERY_SOURCE_SHA" \
      PRODUCTION_RECOVERY_CONTRACT_VERSION="$K_RECOVERY_CONTRACT_VERSION" PRODUCTION_RECOVERY_SOURCE_VERSION="$K_RECOVERY_SOURCE_VERSION" \
      PRODUCTION_RECOVERY_ARTIFACT_SHA256="$K_RECOVERY_ARTIFACT_SHA256" PRODUCTION_RECOVERY_EXECUTOR_SHA256="$K_RECOVERY_EXECUTOR_SHA256" \
      PRODUCTION_RECOVERY_BUNDLE_B64="$recovery_b64" CANDIDATE_SHA="$K_CANDIDATE_SHA" \
      CLASSROOMPATH_DEPLOY_ROOT="$K_DEPLOY_ROOT" APP_DIR="$K_APP_DIR" COMPOSE_PROJECT_NAME="$K_COMPOSE_PROJECT" \
      PRODUCTION_HOST_NETWORK_URL="$K_NETWORK_PREFLIGHT_URL" \
      PRODUCTION_CONTAINER_PLATFORM="${K_CONTAINER_PLATFORM:-linux/amd64}" \
      PRODUCTION_ROLLBACK_PUBLIC_URL="$K_BASE_URL" \
      bash -s < "$K_RECOVERY_WRAPPER_FILE"
  )
}

k_run_rollback_observed() {
  local phase_file="$K_DEPLOY_ROOT/release-state/deployment-phase.env"
  local observations_file="${K_ROLLBACK_PHASE_OBSERVATIONS_FILE:-$K_EVIDENCE_DIR/rollback-phase-observations.env}"
  local rollback_pid=0
  local observer_pid=0
  local rollback_status=0
  local observer_status=0
  local observer_enabled=0

  if k_initialize_rollback_phase_observations; then
    observer_enabled=1
  else
    k_error 'Rollback phase observer could not initialize; continuing recovery without observer evidence'
  fi
  k_run_rollback_from_stdin &
  rollback_pid=$!
  if [ "$observer_enabled" -eq 1 ]; then
    k_observe_rollback_phases "$rollback_pid" "$phase_file" "$observations_file" &
    observer_pid=$!
  fi
  if wait "$rollback_pid"; then rollback_status=0; else rollback_status=$?; fi
  if [ "$observer_enabled" -eq 1 ]; then
    if wait "$observer_pid"; then observer_status=0; else observer_status=$?; fi
  else
    observer_status=1
  fi
  K_ROLLBACK_STATUS="$rollback_status"
  K_ROLLBACK_OBSERVER_STATUS="$observer_status"
  export K_ROLLBACK_STATUS K_ROLLBACK_OBSERVER_STATUS
  [ "$observer_status" -eq 0 ] || {
    k_error 'Rollback phase observer failed; rollback evidence is incomplete'
    return 1
  }
  return "$rollback_status"
}
