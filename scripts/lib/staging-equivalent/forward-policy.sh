#!/usr/bin/env bash
# shellcheck shell=bash

k_classify_forward_outcome() {
  local forward_status="${1:-1}"
  local phase_file="${2:-}"
  local leg="${3:-success}"
  local failure_kind="${4:-}"
  local phase=""
  local boundary=""
  local transaction_id=""
  local candidate_release_id=""
  local candidate_sha=""
  local current_release_id=""
  local previous_release_id=""
  local state_complete=false
  local expected_transaction_field=""

  K_FORWARD_OUTCOME=STATE_UNKNOWN_AFTER_FORWARD
  K_FORWARD_PHASE=unknown
  K_FORWARD_BOUNDARY=unknown
  K_FORWARD_STATE_READABLE=false

  if [ ! -f "$phase_file" ] || [ -L "$phase_file" ]; then
    export K_FORWARD_OUTCOME K_FORWARD_PHASE K_FORWARD_BOUNDARY K_FORWARD_STATE_READABLE
    return 0
  fi

  phase="$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE || true)"
  boundary="$(k_read_file_value "$phase_file" MUTATION_BOUNDARY_REACHED || true)"
  transaction_id="$(k_read_file_value "$phase_file" DEPLOYMENT_TRANSACTION_ID || true)"
  candidate_release_id="$(k_read_file_value "$phase_file" CANDIDATE_RELEASE_ID || true)"
  candidate_sha="$(k_read_file_value "$phase_file" CANDIDATE_SHA || true)"
  current_release_id="$(k_read_file_value "$phase_file" CURRENT_RELEASE_ID || true)"
  previous_release_id="$(k_read_file_value "$phase_file" PREVIOUS_RELEASE_ID || true)"
  K_FORWARD_PHASE="${phase:-unknown}"
  K_FORWARD_BOUNDARY="${boundary:-unknown}"

  if [ -n "$phase" ] && [[ "$boundary" = 0 || "$boundary" = 1 ]] &&
    [[ "$phase" =~ ^(PREPARED|SWITCHING|ACTIVATED_UNVERIFIED|VERIFIED|COMMITTED|FAILED|ROLLING_BACK|ROLLED_BACK)$ ]]; then
    state_complete=true
  fi
  if [ "$state_complete" = true ] &&
    { [ -z "${K_TRANSACTION_ID:-}" ] || [ "$transaction_id" != "$K_TRANSACTION_ID" ]; }; then
    expected_transaction_field="${K_TRANSACTION_ID:-}"
    state_complete=false
  fi
  if [ "$state_complete" = true ] &&
    { [ -z "${K_C_RELEASE_ID:-}" ] || [ "$candidate_release_id" != "$K_C_RELEASE_ID" ]; }; then
    state_complete=false
  fi
  if [ "$state_complete" = true ] &&
    { [ -z "${K_CANDIDATE_SHA:-}" ] || [ "$candidate_sha" != "$K_CANDIDATE_SHA" ]; }; then
    state_complete=false
  fi
  if [ "$state_complete" = true ] &&
    { [ -z "${K_PREVIOUS_RELEASE_ID:-}" ] || [ "$previous_release_id" != "$K_PREVIOUS_RELEASE_ID" ]; }; then
    state_complete=false
  fi
  if [ "$state_complete" = true ] && [ "$phase" = COMMITTED ] &&
    { [ "$boundary" != 1 ] || [ "$current_release_id" != "$candidate_release_id" ]; }; then
    state_complete=false
  fi
  if [ "$state_complete" = true ] && [ "$phase" = ROLLED_BACK ] &&
    { [ "$boundary" != 1 ] || [ "$current_release_id" != "$previous_release_id" ]; }; then
    state_complete=false
  fi
  if [ "$state_complete" != true ]; then
    if [ -n "$expected_transaction_field" ]; then
      k_error 'Durable forward state belongs to a different transaction attempt' || true
    fi
    export K_FORWARD_OUTCOME K_FORWARD_PHASE K_FORWARD_BOUNDARY K_FORWARD_STATE_READABLE
    return 0
  fi
  K_FORWARD_STATE_READABLE=true

  if [ -n "$failure_kind" ]; then
    if [ "$boundary" = 1 ]; then
      case "$phase" in
        COMMITTED)
          K_FORWARD_OUTCOME=HARNESS_FAILURE_TERMINAL_SAFE
          ;;
        ROLLED_BACK)
          K_FORWARD_OUTCOME=HARNESS_FAILURE_TERMINAL_SAFE
          ;;
        *)
          K_FORWARD_OUTCOME=HARNESS_FAILURE_POST_BOUNDARY
          ;;
      esac
    else
      K_FORWARD_OUTCOME=HARNESS_FAILURE_PRE_BOUNDARY
    fi
  elif [ "$boundary" = 0 ]; then
    case "$phase" in
      PREPARED|FAILED)
        if [ "$forward_status" -ne 0 ]; then
          K_FORWARD_OUTCOME=FORWARD_FAILURE_PRE_BOUNDARY
        else
          K_FORWARD_OUTCOME=FORWARD_INCOMPLETE_PRE_BOUNDARY
        fi
        ;;
      *)
        K_FORWARD_OUTCOME=STATE_UNKNOWN_AFTER_FORWARD
        K_FORWARD_STATE_READABLE=false
        ;;
    esac
  else
    case "$phase" in
      COMMITTED)
        if [ "$leg" = fault ]; then
          K_FORWARD_OUTCOME=FORWARD_COMMITTED_FAULT
        elif [ "$forward_status" -eq 0 ]; then
          K_FORWARD_OUTCOME=FORWARD_SUCCESS_COMMITTED
        else
          # A non-zero forward result is still a failed success leg even if
          # the durable executor state reached COMMITTED. Restore P so a
          # caller cannot mistake a post-commit command error for success.
          K_FORWARD_OUTCOME=FORWARD_FAILURE_POST_BOUNDARY
        fi
        ;;
      ROLLED_BACK)
        K_FORWARD_OUTCOME=FORWARD_ROLLED_BACK_SAFE
        ;;
      *)
        if [ "$failure_kind" != "" ]; then
          K_FORWARD_OUTCOME=HARNESS_FAILURE_POST_BOUNDARY
        elif [ "$forward_status" -ne 0 ]; then
          K_FORWARD_OUTCOME=FORWARD_FAILURE_POST_BOUNDARY
        else
          K_FORWARD_OUTCOME=FORWARD_INCOMPLETE_POST_BOUNDARY
        fi
        ;;
    esac
  fi
  export K_FORWARD_OUTCOME K_FORWARD_PHASE K_FORWARD_BOUNDARY K_FORWARD_STATE_READABLE
}

k_durable_rollback_proven() {
  local phase_file="$1"
  local phase=""
  local boundary=""
  local transaction_id=""
  local candidate_release_id=""
  local candidate_sha=""
  local current_release_id=""
  local previous_release_id=""

  [ -f "$phase_file" ] && [ ! -L "$phase_file" ] || return 1
  phase="$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE || true)"
  boundary="$(k_read_file_value "$phase_file" MUTATION_BOUNDARY_REACHED || true)"
  transaction_id="$(k_read_file_value "$phase_file" DEPLOYMENT_TRANSACTION_ID || true)"
  candidate_release_id="$(k_read_file_value "$phase_file" CANDIDATE_RELEASE_ID || true)"
  candidate_sha="$(k_read_file_value "$phase_file" CANDIDATE_SHA || true)"
  current_release_id="$(k_read_file_value "$phase_file" CURRENT_RELEASE_ID || true)"
  previous_release_id="$(k_read_file_value "$phase_file" PREVIOUS_RELEASE_ID || true)"
  [ "$phase" = ROLLED_BACK ] || return 1
  [ "$boundary" = 1 ] || return 1
  [ "$transaction_id" = "${K_TRANSACTION_ID:-}" ] || return 1
  [ "$candidate_release_id" = "${K_C_RELEASE_ID:-}" ] || return 1
  [ "$candidate_sha" = "${K_CANDIDATE_SHA:-}" ] || return 1
  [ "$previous_release_id" = "${K_PREVIOUS_RELEASE_ID:-}" ] || return 1
  [ "$current_release_id" = "$previous_release_id" ] || return 1
}

k_capture_minimum_forward_evidence() {
  local records_file="$1"
  local phase_file="$2"
  local key=""
  local value=""
  local previous_diagnostic_output="${K_DIAGNOSTIC_OUTPUT_FILE:-}"
  local previous_diagnostic_provenance="${K_DIAGNOSTIC_PROVENANCE:-}"
  local pre_recovery_diagnostic="$K_EVIDENCE_DIR/pre-recovery-diagnostic.json"

  k_record_best_effort "$records_file" forward outcome "${K_FORWARD_OUTCOME:-unknown}"
  k_record_best_effort "$records_file" forward phase "${K_FORWARD_PHASE:-unknown}"
  k_record_best_effort "$records_file" forward boundary "${K_FORWARD_BOUNDARY:-unknown}"
  for key in DEPLOYMENT_TRANSACTION_ID DEPLOYMENT_STAGE CURRENT_RELEASE_ID PREVIOUS_RELEASE_ID CANDIDATE_RELEASE_ID CANDIDATE_SHA; do
    value="$(k_read_file_value "$phase_file" "$key" || true)"
    k_record_best_effort "$records_file" transaction "${key,,}" "$value"
  done
  if [ "${K_FORWARD_BOUNDARY:-unknown}" = 1 ]; then
    # Preserve a diagnostic while C is still observable, but never make the
    # safety path depend on this optional evidence collection. The finalizer
    # uses the configured post-recovery output path independently.
    if [ -e "$pre_recovery_diagnostic" ]; then
      k_mark_evidence_incomplete 'Pre-recovery diagnostic path already exists; refusing stale evidence reuse'
    else
      K_DIAGNOSTIC_OUTPUT_FILE="$pre_recovery_diagnostic"
      if k_collect_diagnostic; then
        k_record_best_effort "$records_file" diagnostic pre_recovery_provenance "${K_DIAGNOSTIC_PROVENANCE:-unknown}"
      else
        k_mark_evidence_incomplete 'Pre-recovery diagnostic collection failed'
      fi
    fi
    K_DIAGNOSTIC_OUTPUT_FILE="$previous_diagnostic_output"
    K_DIAGNOSTIC_PROVENANCE="$previous_diagnostic_provenance"
    export K_DIAGNOSTIC_OUTPUT_FILE K_DIAGNOSTIC_PROVENANCE
  fi
}

k_process_post_forward() {
  local forward_status="$1"
  local leg="$2"
  local records_file="$3"
  local phase_file="$4"
  local failure_kind="${5:-}"

  # This is the only post-forward safety gate.  It deliberately performs
  # durable-state classification and recovery before any strict evidence
  # validation, because a failed observer/evidence writer must not strand C.
  k_classify_forward_outcome "$forward_status" "$phase_file" "$leg" "$failure_kind" || true
  k_capture_minimum_forward_evidence "$records_file" "$phase_file" || true
  k_ensure_post_boundary_recovery "$leg" "$records_file" "$phase_file" || true
}

k_ensure_post_boundary_recovery() {
  local leg="${1:-success}"
  local records_file="$2"
  local phase_file="$3"
  local needs_recovery=false
  local phase="${K_FORWARD_PHASE:-unknown}"
  local rollback_status=1
  local observer_status=1

  case "${K_FORWARD_OUTCOME:-STATE_UNKNOWN_AFTER_FORWARD}" in
    FORWARD_FAILURE_PRE_BOUNDARY|FORWARD_INCOMPLETE_PRE_BOUNDARY|HARNESS_FAILURE_PRE_BOUNDARY)
      K_RECOVERY_ATTEMPTED=false
      K_RECOVERY_RESULT=NOT_REQUIRED
      K_SAFETY_OUTCOME=NO_RECOVERY
      ;;
    FORWARD_SUCCESS_COMMITTED|FORWARD_FAILURE_TERMINAL_SAFE|HARNESS_FAILURE_TERMINAL_SAFE)
      if [ "$leg" = fault ] && [ "$phase" != ROLLED_BACK ]; then
        needs_recovery=true
      else
        K_RECOVERY_ATTEMPTED=false
        K_RECOVERY_RESULT=NOT_REQUIRED
        K_SAFETY_OUTCOME=COMMITTED
      fi
      ;;
    FORWARD_ROLLED_BACK_SAFE)
      K_RECOVERY_ATTEMPTED=false
      K_RECOVERY_RESULT=ROLLED_BACK
      K_SAFETY_OUTCOME=ROLLED_BACK
      ;;
    *)
      needs_recovery=true
      ;;
  esac

  if [ "$needs_recovery" = true ]; then
    K_RECOVERY_ATTEMPTED=true
    K_RECOVERY_RESULT=FAILED
    K_SAFETY_OUTCOME=RECOVERY_FAILED
    export K_RECOVERY_ATTEMPTED K_RECOVERY_RESULT K_SAFETY_OUTCOME
    k_record_best_effort "$records_file" recovery attempted true
    if ! k_require_durable_recovery_artifact 0 1 1; then
      k_mark_evidence_incomplete 'Exact durable recovery R could not be validated'
    fi
    k_record_best_effort "$records_file" recovery state_ambiguous "${K_RECOVERY_STATE_AMBIGUOUS:-false}"
    # A post-boundary validation failure must not suppress the recovery call:
    # the rollback path performs its own exact-R checks and records failure if
    # the persisted material cannot be used.
    K_RECOVERY_REQUIRED_AFTER_FORWARD=1
    export K_RECOVERY_REQUIRED_AFTER_FORWARD
    k_run_rollback_observed || true
    rollback_status="${K_ROLLBACK_STATUS:-1}"
    observer_status="${K_ROLLBACK_OBSERVER_STATUS:-1}"
    if k_durable_rollback_proven "$phase_file"; then
      K_RECOVERY_RESULT=ROLLED_BACK
      K_SAFETY_OUTCOME=ROLLED_BACK
      [ "$rollback_status" -eq 0 ] || k_mark_evidence_incomplete 'Rollback executor returned failure after durable ROLLED_BACK/current=P'
      [ "$observer_status" -eq 0 ] || k_mark_evidence_incomplete 'Rollback completed but phase observation evidence is incomplete'
    else
      K_RECOVERY_RESULT=FAILED
      K_SAFETY_OUTCOME=RECOVERY_FAILED
      if [ "$rollback_status" -eq 0 ]; then
        k_mark_evidence_incomplete 'Rollback executor returned success without durable ROLLED_BACK/current=P'
      fi
    fi
    k_record_best_effort "$records_file" recovery result "$K_RECOVERY_RESULT"
    k_record_best_effort "$records_file" safety outcome "$K_SAFETY_OUTCOME"
  else
    k_record_best_effort "$records_file" recovery attempted false
    k_record_best_effort "$records_file" recovery result "$K_RECOVERY_RESULT"
    k_record_best_effort "$records_file" safety outcome "$K_SAFETY_OUTCOME"
  fi
  k_write_leg_outcomes || true
  export K_RECOVERY_ATTEMPTED K_RECOVERY_RESULT K_SAFETY_OUTCOME
  return 0
}

k_finalize_leg_evidence() {
  local leg="$1"
  local records_file="$2"
  local history_file="$3"
  local history_status=0
  local diagnostic_status=0
  local output_status=0

  if k_collect_diagnostic; then diagnostic_status=0; else diagnostic_status=$?; fi
  if [ "$diagnostic_status" -ne 0 ]; then
    k_mark_evidence_incomplete 'Post-forward diagnostic collection failed'
  else
    k_record_best_effort "$records_file" diagnostic provenance "${K_DIAGNOSTIC_PROVENANCE:-not-required}"
  fi

  if [ "$leg" = fault ]; then
    if k_validate_transaction_history "$history_file" \
      PREPARED SWITCHING ACTIVATED_UNVERIFIED FAILED ROLLING_BACK ROLLED_BACK; then
      history_status=0
    elif k_validate_transaction_history "$history_file" PREPARED SWITCHING FAILED ROLLING_BACK ROLLED_BACK; then
      history_status=0
    fi
  else
    if k_validate_transaction_history "$history_file" PREPARED SWITCHING ACTIVATED_UNVERIFIED VERIFIED COMMITTED; then
      history_status=0
    else
      history_status=$?
    fi
  fi
  if [ "$history_status" -ne 0 ]; then
    k_mark_evidence_incomplete 'Transaction history validation failed'
  fi
  if ! k_record_transaction_history "$records_file" "$history_file"; then
    k_mark_evidence_incomplete 'Transaction history evidence recording failed'
  fi
  k_record_phase_state "$records_file" || k_mark_evidence_incomplete 'Final durable phase evidence is unavailable'
  k_record_best_effort "$records_file" outcome safety "${K_SAFETY_OUTCOME:-UNKNOWN}"
  k_record_best_effort "$records_file" outcome evidence "${K_EVIDENCE_OUTCOME:-UNKNOWN}"
  k_record_best_effort "$records_file" outcome recovery_attempted "${K_RECOVERY_ATTEMPTED:-false}"
  k_record_best_effort "$records_file" outcome recovery_result "${K_RECOVERY_RESULT:-UNKNOWN}"
  k_write_leg_outcomes || k_mark_evidence_incomplete 'Outcome evidence could not be persisted'
  if k_build_evidence "$records_file" "$K_EVIDENCE_DIR"; then
    output_status=0
  else
    output_status=$?
    k_mark_evidence_incomplete 'Evidence bundle construction failed'
  fi
  k_write_leg_outcomes || true
  [ "$diagnostic_status" -eq 0 ] && [ "$history_status" -eq 0 ] && [ "$output_status" -eq 0 ] &&
    [ "${K_EVIDENCE_OUTCOME:-INCOMPLETE}" = COMPLETE ]
}

k_stage_candidate_entrypoint() {
  local source="${K_C_FORWARD_ENTRYPOINT_SOURCE_FILE:-}"
  local destination="${K_C_FORWARD_ENTRYPOINT_FILE:-$K_EVIDENCE_DIR/candidate-forward.sh}"
  local expected_sha="${K_C_FORWARD_ENTRYPOINT_SHA256:-}"
  local canonical_source="${K_C_SOURCE_DIR:-}/scripts/deploy-production-remote.sh"

  [ -n "$source" ] || {
    k_error 'K_C_FORWARD_ENTRYPOINT_SOURCE_FILE must be the externally staged exact C entrypoint'
    return 1
  }
  k_validate_external_file "$source" 'Candidate forward entrypoint source' || return 1
  k_validate_evidence_path "$destination" 'Candidate forward entrypoint destination' || return 1
  [ -f "$canonical_source" ] || {
    k_error 'Candidate source checkout has no production forward entrypoint'
    return 1
  }
  cmp -- "$source" "$canonical_source" || {
    k_error 'Candidate forward entrypoint is not the exact file from C'
    return 1
  }
  k_require_sha64 K_C_FORWARD_ENTRYPOINT_SHA256 "$expected_sha" || return 1
  if [ ! -f "$destination" ]; then
    mkdir -p "$(dirname "$destination")"
    k_stage_immutable_copy "$source" "$destination" || return 1
    chmod 700 "$destination"
  fi
  [ "$(k_hash_file "$destination")" = "$expected_sha" ] || {
    k_error 'Candidate forward entrypoint hash mismatch'
    return 1
  }
  K_C_FORWARD_ENTRYPOINT_FILE="$destination"
  export K_C_FORWARD_ENTRYPOINT_FILE
}

k_validate_candidate_payload() {
  local payload="${K_C_PAYLOAD_FILE:-}"
  local temp_dir=""
  local manifest=""
  local bundle=""
  local contract=""
  local mapping=""
  local key=""
  local expected_name=""
  local expected=""
  local actual=""
  local -a mappings=(
    "gateway_image|K_C_GATEWAY_IMAGE"
    "migrations_image|K_C_MIGRATIONS_IMAGE"
    "openpath_firefox_assets_image|K_C_FIREFOX_ASSETS_IMAGE"
    "openpath_api_image|K_C_OPENPATH_API_IMAGE"
    "spa_image|K_C_SPA_IMAGE"
    "verifier_image|K_C_VERIFIER_IMAGE"
  )
  k_validate_external_file "$payload" 'Candidate deploy payload' || return 1
  [ "$(k_read_required_file_value "$payload" deploy_sha)" = "$K_CANDIDATE_SHA" ] || {
    k_error 'Candidate deploy payload SHA differs from C'
    return 1
  }
  [ "$(k_read_required_file_value "$payload" image_source)" = release-candidate ] || return 1
  [ "$(k_read_required_file_value "$payload" deployment_mode)" = promotion-eligible ] || return 1
  [ "$(k_read_required_file_value "$payload" release_id)" = "$K_C_RELEASE_ID" ] || return 1
  [ "$(k_read_required_file_value "$payload" rc_run_id)" = "$K_C_RC_RUN_ID" ] || return 1
  manifest="$(k_read_required_file_value "$payload" manifest_base64)" || return 1
  bundle="$(k_read_required_file_value "$payload" release_bundle_base64)" || return 1
  contract="$(k_read_required_file_value "$payload" openpath_contract_base64)" || return 1
  [ "${#manifest}" -le 262144 ] && [ "${#bundle}" -le 262144 ] && [ "${#contract}" -le 262144 ] || {
    k_error 'Candidate deploy payload contains an unbounded encoded artifact'
    return 1
  }
  temp_dir="$(mktemp -d)"
  if ! printf '%s' "$manifest" | base64 --decode > "$temp_dir/manifest.env" ||
    ! printf '%s' "$bundle" | base64 --decode > "$temp_dir/bundle.json" ||
    ! printf '%s' "$contract" | base64 --decode > "$temp_dir/contract.json"; then
    rm -rf "$temp_dir"
    k_error 'Candidate deploy payload contains invalid base64'
    return 1
  fi
  cmp -- "$K_C_BUNDLE_FILE" "$temp_dir/bundle.json" || {
    rm -rf "$temp_dir"
    k_error 'Candidate payload bundle bytes differ from the exact C bundle'
    return 1
  }
  cmp -- "$K_C_CONTRACT_FILE" "$temp_dir/contract.json" || {
    rm -rf "$temp_dir"
    k_error 'Candidate payload contract bytes differ from the exact C contract'
    return 1
  }
  k_source_common_helper || { rm -rf "$temp_dir"; return 1; }
  # shellcheck source=lib/release-manifest.sh
  source "$K_HARNESS_DIR/lib/release-manifest.sh"
  release_manifest_validate_contract "$temp_dir/manifest.env" "$K_C_APP_SHA" || {
    rm -rf "$temp_dir"
    return 1
  }
  for mapping in "${mappings[@]}"; do
    key="${mapping%%|*}"
    expected_name="${mapping#*|}"
    expected="${!expected_name:-}"
    actual="$(release_manifest_get "$temp_dir/manifest.env" "$key")" || {
      rm -rf "$temp_dir"
      return 1
    }
    [ "$actual" = "$expected" ] || {
      rm -rf "$temp_dir"
      k_error "Candidate payload manifest differs for $key"
      return 1
    }
  done
  rm -rf "$temp_dir"
  k_info 'exact C deploy payload identity passed'
}

k_validate_candidate_source_checkout() {
  local source_dir="${K_C_SOURCE_DIR:-}"
  local actual_sha=""
  local status=""
  local required_file=""

  k_validate_external_directory "$source_dir" 'Candidate source checkout' || return 1
  [ -e "$source_dir/.git" ] && [ ! -L "$source_dir/.git" ] || {
    k_error 'Candidate source checkout has a missing or symlinked .git'
    return 1
  }
  actual_sha="$(git -C "$source_dir" rev-parse --verify 'HEAD^{commit}' 2>/dev/null || true)"
  [ "$actual_sha" = "$K_CANDIDATE_SHA" ] || {
    k_error 'Candidate source checkout does not resolve to the exact C'
    return 1
  }
  status="$(git -C "$source_dir" status --porcelain=v1 --untracked-files=all)" || return 1
  [ -z "$status" ] || {
    k_error 'Candidate source checkout is not clean'
    printf '%s\n' "$status" >&2
    return 1
  }
  [ ! -e "$source_dir/config/.env.bak-billingfix-20260623" ] || {
    k_error 'Protected billing backup is present in the candidate source checkout'
    return 1
  }
  actual_sha="$(git -C "$source_dir" rev-parse HEAD:upstream/openpath 2>/dev/null || true)"
  [ "$actual_sha" = "$K_C_OPENPATH_SHA" ] || {
    k_error 'Candidate source OpenPath gitlink differs from C Release Bundle'
    return 1
  }
  for required_file in \
    scripts/deploy-production-remote.sh \
    scripts/lib/deployment-transaction.sh \
    scripts/lib/production-recovery-artifact.sh \
    scripts/production-deployment-diagnostic.sh; do
    [ -f "$source_dir/$required_file" ] && [ ! -L "$source_dir/$required_file" ] || {
      k_error "Candidate source checkout is missing $required_file"
      return 1
    }
  done
}

k_validate_candidate_identity() {
  k_require_sha40 K_CANDIDATE_SHA "${K_CANDIDATE_SHA:-}" || return 1
  k_require_sha40 K_C_APP_SHA "${K_C_APP_SHA:-}" || return 1
  [ "$K_CANDIDATE_SHA" = "$K_C_APP_SHA" ] || {
    k_error 'Candidate identity C must equal the Release Bundle ClassroomPath SHA'
    return 1
  }
  k_require_immutable_image K_C_GATEWAY_IMAGE "${K_C_GATEWAY_IMAGE:-}" || return 1
  if [ -n "${K_CANDIDATE_GATEWAY_IMAGE:-}" ] &&
    [ "$K_CANDIDATE_GATEWAY_IMAGE" != "$K_C_GATEWAY_IMAGE" ]; then
    k_error 'Candidate watchdog image must equal the exact C gateway image'
    return 1
  fi
}

k_run_forward_from_stdin() {
  local payload_b64=""
  local recovery_b64=""
  local effective_path="${K_EFFECTIVE_HOST_PATH:-${PATH:-}}"
  local runtime_name=""
  local -a forward_runtime_env=()

  k_validate_candidate_payload || return 1
  k_preflight_recovery || return 1
  k_validate_recovery_transmitted || return 1
  [ "$(k_read_required_file_value "${K_RECOVERY_PREPARED_FILE:-$K_EVIDENCE_DIR/recovery-prepared.env}" RECOVERY_PREPARED_BEFORE_BOUNDARY)" = true ] || {
    k_error 'Forward executor requires recovery bytes staged before the mutation boundary'
    return 1
  }
  payload_b64="$(base64 "$K_C_PAYLOAD_FILE" | tr -d '\r\n')"
  recovery_b64="$(base64 "$K_RECOVERY_TRANSMITTED_FILE" | tr -d '\r\n')"
  for runtime_name in "${K_FORWARD_RUNTIME_ENV_NAMES[@]}"; do
    forward_runtime_env+=("$runtime_name=${!runtime_name-}")
  done
  if [ "${K_FAULT_MODE:-}" = staging-equivalent-gateway-stop ]; then
    for runtime_name in \
      K_ENVIRONMENT K_ENVIRONMENT_ID K_RUNTIME_ENVIRONMENT K_PRODUCTION_TARGET \
      K_NORMAL_STAGING_ALLOWED K_COMPOSE_PROJECT K_DEPLOY_ROOT_SHA256 \
      K_FAULT_MODE K_FAULT_BARRIER_READY_FIFO K_FAULT_BARRIER_ACK_FIFO \
      K_FAULT_BARRIER_TIMEOUT_SECONDS K_FAULT_BARRIER_AUTHORIZATION K_FAULT_TRANSACTION_ID; do
      forward_runtime_env+=("$runtime_name=${!runtime_name-}")
    done
  fi
  (
    cd "$K_APP_DIR"
    PATH="$effective_path" env \
      -u PRODUCTION_RECOVERY_SHA -u PRODUCTION_RECOVERY_SOURCE_SHA \
      -u PRODUCTION_RECOVERY_ARTIFACT_SHA256 -u PRODUCTION_RECOVERY_EXECUTOR_SHA256 \
      -u PRODUCTION_RECOVERY_CONTRACT_VERSION -u PRODUCTION_RECOVERY_SOURCE_VERSION \
      -u PRODUCTION_RECOVERY_BUNDLE_B64 \
      DEPLOYMENT_TRANSACTION_HISTORY_FILE="${K_TRANSACTION_HISTORY_FILE:-}" \
      DEPLOYMENT_TRANSACTION_ID="${K_TRANSACTION_ID:-}" \
      CP_EMAIL_PREFLIGHT_MODE=skip \
      COMPOSE_PROJECT_NAME="$K_COMPOSE_PROJECT" CLASSROOMPATH_DEPLOY_ROOT="$K_DEPLOY_ROOT" \
      APP_DIR="$K_APP_DIR" DEPLOY_SHA="$K_CANDIDATE_SHA" CANDIDATE_SHA="$K_CANDIDATE_SHA" \
      DEPLOY_PAYLOAD_B64="$payload_b64" \
      PRODUCTION_HOST_NETWORK_URL="$K_NETWORK_PREFLIGHT_URL" \
      PRODUCTION_CONTAINER_PLATFORM="${K_CONTAINER_PLATFORM:-linux/amd64}" \
      PRODUCTION_RECOVERY_SHA="$K_RECOVERY_SHA" PRODUCTION_RECOVERY_SOURCE_SHA="$K_RECOVERY_SOURCE_SHA" \
      PRODUCTION_RECOVERY_CONTRACT_VERSION="$K_RECOVERY_CONTRACT_VERSION" PRODUCTION_RECOVERY_SOURCE_VERSION="$K_RECOVERY_SOURCE_VERSION" \
      PRODUCTION_RECOVERY_ARTIFACT_SHA256="$K_RECOVERY_ARTIFACT_SHA256" PRODUCTION_RECOVERY_EXECUTOR_SHA256="$K_RECOVERY_EXECUTOR_SHA256" \
      PRODUCTION_RECOVERY_BUNDLE_B64="$recovery_b64" \
      CLASSROOMPATH_CONTAINER_PLATFORM="${K_CONTAINER_PLATFORM:-linux/amd64}" \
      "${forward_runtime_env[@]}" \
      bash -s < "$K_C_FORWARD_ENTRYPOINT_FILE"
  )
}
