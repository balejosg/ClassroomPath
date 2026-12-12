#!/usr/bin/env bash
# shellcheck shell=bash

k_execute_fault_leg() {
  local baseline="$K_EVIDENCE_DIR/baseline.snapshot"
  local records="$K_EVIDENCE_DIR/records.jsonl"
  local forward_status=0
  local watchdog_pid=0
  local watchdog_status=1
  local phase_file="$K_DEPLOY_ROOT/release-state/deployment-phase.env"
  local post_rollback="$K_EVIDENCE_DIR/post-rollback.snapshot"
  local finalize_status=1
  local boundary=""
  local target_id=""
  local baseline_hash=""
  local post_rollback_hash=""
  local post_rollback_contract_status=0

  k_require_mutation_confirmation || return 1
  k_validate_host_contract || return 1
  k_prepare_p_baseline "$baseline" || return 1
  k_load_runtime_secrets || return 1
  K_BASELINE_GATEWAY_ID="$(k_read_required_file_value "$baseline" LIVE_GATEWAY_ID)"
  K_PREVIOUS_RELEASE_ID="$(k_read_required_file_value "$baseline" STATE_CURRENT_RELEASE_ID)"
  K_PREVIOUS_APP_SHA="$K_P_APP_SHA"
  export K_BASELINE_GATEWAY_ID K_PREVIOUS_RELEASE_ID K_PREVIOUS_APP_SHA
  k_capture_previous_release "$K_DEPLOY_ROOT/release-state" "$K_P_VERIFIER_IMAGE" || return 1
  k_initialize_leg_outcomes
  k_initialize_transaction_history || return 1
  k_initialize_transaction_attempt || return 1
  mkdir -p "$K_EVIDENCE_DIR" || return 1
  k_initialize_fault_barrier || return 1
  k_record "$records" identity transaction_id "$K_TRANSACTION_ID" || return 1
  k_record "$records" identity candidate_sha "$K_CANDIDATE_SHA" || return 1
  k_record "$records" identity recovery_sha "$K_RECOVERY_SHA" || return 1
  k_record "$records" identity previous_release_id "$K_PREVIOUS_RELEASE_ID" || return 1
  k_record "$records" identity environment_id "$K_ENVIRONMENT_ID" || return 1
  k_record "$records" identity previous_release_app_sha "$K_PREVIOUS_APP_SHA" || return 1
  k_record "$records" identity candidate_release_id "$K_C_RELEASE_ID" || return 1
  k_record "$records" identity previous_rc_run_id "$K_P_RC_RUN_ID" || return 1
  k_record "$records" identity candidate_rc_run_id "$K_C_RC_RUN_ID" || return 1
  k_record "$records" identity previous_openpath_sha "$K_P_OPENPATH_SHA" || return 1
  k_record "$records" identity candidate_openpath_sha "$K_C_OPENPATH_SHA" || return 1
  k_record "$records" artifact previous_bundle_sha256 "$K_P_BUNDLE_SHA256" || return 1
  k_record "$records" artifact candidate_bundle_sha256 "$K_C_BUNDLE_SHA256" || return 1
  k_record "$records" artifact previous_contract_sha256 "$K_P_CONTRACT_SHA256" || return 1
  k_record "$records" artifact candidate_contract_sha256 "$K_C_CONTRACT_SHA256" || return 1
  k_record "$records" topology compose_project "$K_COMPOSE_PROJECT" || return 1
  k_record "$records" topology normal_staging_allowed "$K_NORMAL_STAGING_ALLOWED" || return 1
  k_record "$records" isolation database_identity "$K_DATABASE_IDENTITY" || return 1
  k_record "$records" isolation database_endpoint_sha256 "$K_DATABASE_ENDPOINT_SHA256" || return 1
  k_record "$records" isolation database_scope "$K_DATABASE_SCOPE" || return 1
  k_record "$records" isolation credentials_scope "$K_CREDENTIALS_SCOPE" || return 1
  k_record "$records" isolation base_url_sha256 "$K_BASE_URL_SHA256" || return 1
  k_record "$records" host node_npm_unavailable "${K_HOST_NODE_NPM_UNAVAILABLE:-false}" || return 1
  k_record "$records" host contract_passed true || return 1
  k_record "$records" host node_observed "${K_HOST_NODE_OBSERVED:-unknown}" || return 1
  k_record "$records" host npm_observed "${K_HOST_NPM_OBSERVED:-unknown}" || return 1
  k_record "$records" host docker_daemon_id "${K_DOCKER_DAEMON_ID_OBSERVED:-unknown}" || return 1
  k_record "$records" host gateway_download_device_sha256 "${K_GATEWAY_DOWNLOAD_DEVICE_SHA256_OBSERVED:-unknown}" || return 1
  k_record "$records" fault synchronization deterministic-fifo || return 1
  k_validate_release_inputs C || return 1
  k_validate_candidate_identity || return 1
  k_validate_candidate_source_checkout || return 1
  k_verify_bundle_in_verifier C "$K_EVIDENCE_DIR/c-verifier" || return 1
  k_set_attestation_expectations C || return 1
  k_validate_migration "$K_C_SOURCE_DIR" "$K_PREVIOUS_APP_SHA" "$K_C_APP_SHA" "$K_EVIDENCE_DIR/migration.env" || return 1
  k_validate_recovery_source_checkout || return 1
  k_preflight_recovery_against_previous || return 1
  k_validate_recovery_readiness_record || return 1
  k_stage_recovery_before_boundary || return 1
  k_stage_candidate_entrypoint || return 1
  k_stage_stable_rollback_wrapper || return 1
  k_stage_diagnostic_fallback || return 1
  k_record "$records" recovery source_sha "$K_RECOVERY_SOURCE_SHA" || return 1
  k_record "$records" recovery contract_version "$K_RECOVERY_CONTRACT_VERSION" || return 1
  k_record "$records" recovery source_version "$K_RECOVERY_SOURCE_VERSION" || return 1
  k_record "$records" recovery artifact_sha256 "$K_RECOVERY_ARTIFACT_SHA256" || return 1
  k_record "$records" recovery executor_sha256 "$K_RECOVERY_EXECUTOR_SHA256" || return 1
  k_record "$records" recovery preflight_before_boundary true || return 1
  k_record "$records" migration risk "$(k_read_required_file_value "$K_EVIDENCE_DIR/migration.env" MIGRATION_RISK_LEVEL)" || return 1
  k_record "$records" migration changed_files "$(k_read_file_value "$K_EVIDENCE_DIR/migration.env" MIGRATION_CHANGED_FILES || true)" || return 1
  k_record "$records" migration destructive_files "$(k_read_file_value "$K_EVIDENCE_DIR/migration.env" MIGRATION_DESTRUCTIVE_FILES || true)" || return 1
  k_record "$records" pointer baseline_current "$(k_read_required_file_value "$baseline" STATE_CURRENT_RELEASE_ID)" || return 1
  k_record "$records" pointer baseline_previous "$(k_read_file_value "$baseline" STATE_PREVIOUS_RELEASE_ID || true)" || return 1

  # The watchdog may start before the executor, but it cannot act until it
  # observes this exact transaction in PREPARED and later ACTIVATED_UNVERIFIED.
  k_watchdog_loop "$K_TRANSACTION_ID" "$K_C_RELEASE_ID" "$K_CANDIDATE_SHA" &
  watchdog_pid="$!"
  if k_run_forward_from_stdin; then forward_status=0; else forward_status="$?"; fi
  # Do not wait out the watchdog timeout once the forward has returned.  If it
  # never observed PREPARED, this is a pre-boundary failure; if it did observe
  # the boundary, the shared policy below must classify and recover it.
  if kill -0 "$watchdog_pid" 2>/dev/null; then
    kill "$watchdog_pid" 2>/dev/null || true
  fi
  if wait "$watchdog_pid"; then watchdog_status=0; else watchdog_status="$?"; fi

  # Recovery is intentionally before every strict evidence check below.
  k_process_post_forward "$forward_status" fault "$records" "$phase_file"
  k_record_best_effort "$records" fault watchdog_status "$watchdog_status"
  if [ "$forward_status" -eq 0 ]; then
    k_mark_evidence_incomplete 'Fault leg forward unexpectedly succeeded'
  fi
  if [ "$watchdog_status" -ne 0 ]; then
    k_mark_evidence_incomplete 'Fault watchdog did not complete its expected action'
  fi
  boundary="$(k_read_file_value "$phase_file" MUTATION_BOUNDARY_REACHED || true)"
  if [ "$boundary" != 1 ]; then
    k_mark_evidence_incomplete 'Fault leg did not prove that the mutation boundary was reached'
  fi
  if target_id="$(k_validate_fault_target_evidence)"; then
    k_record_best_effort "$records" fault target_container_id "$target_id"
  else
    k_mark_evidence_incomplete 'Fault target evidence is missing or belongs to another transaction'
  fi

  if [ "${K_RECOVERY_ATTEMPTED:-false}" = true ]; then
    if [ "${K_RECOVERY_RESULT:-FAILED}" = ROLLED_BACK ]; then
      k_record_best_effort "$records" rollback result ROLLED_BACK
    else
      k_record_best_effort "$records" rollback result FAILED
    fi
    if [ -f "${K_ROLLBACK_PHASE_OBSERVATIONS_FILE:-$K_EVIDENCE_DIR/rollback-phase-observations.env}" ]; then
      k_record_rollback_phase_observations "$records" ||
        k_mark_evidence_incomplete 'Rollback phase observations could not be recorded'
    else
      k_mark_evidence_incomplete 'Rollback phase observations are missing'
    fi
  fi

  if [ "${K_RECOVERY_RESULT:-NOT_REQUIRED}" = ROLLED_BACK ]; then
    if ! k_set_attestation_expectations P; then
      k_mark_evidence_incomplete 'P attestation expectations could not be restored'
      post_rollback_contract_status=1
    fi
    if ! k_collect_snapshot "$post_rollback"; then
      k_mark_evidence_incomplete 'Post-recovery P snapshot could not be collected'
      post_rollback_contract_status=1
    elif ! k_validate_attestation "$post_rollback" "$baseline"; then
      k_mark_evidence_incomplete 'Post-recovery P attestation did not match the baseline'
      post_rollback_contract_status=1
    fi
    if ! k_validate_transition "$phase_file"; then
      k_mark_evidence_incomplete 'Post-recovery durable transition is invalid'
      post_rollback_contract_status=1
    fi
    if [ "$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE || true)" != ROLLED_BACK ]; then
      k_mark_evidence_incomplete 'Recovery did not leave the durable phase at ROLLED_BACK'
      post_rollback_contract_status=1
    fi
    if [ "$(k_read_file_value "$phase_file" CURRENT_RELEASE_ID || true)" != "$K_PREVIOUS_RELEASE_ID" ]; then
      k_mark_evidence_incomplete 'Recovery did not restore current to P'
      post_rollback_contract_status=1
    fi
    if [ "$post_rollback_contract_status" -eq 0 ]; then
      k_record_best_effort "$records" rollback health 200
      k_record_best_effort "$records" rollback ready true
      k_record_best_effort "$records" rollback same_persistent_topology true
    else
      k_record_best_effort "$records" rollback health unproven
      k_record_best_effort "$records" rollback ready unproven
      k_record_best_effort "$records" rollback same_persistent_topology unproven
    fi
    k_record_best_effort "$records" rollback current "$K_PREVIOUS_RELEASE_ID"
  elif [ "${K_RECOVERY_ATTEMPTED:-false}" = true ]; then
    k_mark_evidence_incomplete 'Automated recovery did not prove that P was restored'
  fi

  baseline_hash="$(k_hash_file "$baseline" 2>/dev/null || true)"
  k_record_best_effort "$records" evidence baseline_snapshot_sha256 "$baseline_hash"
  if [ -f "$post_rollback" ]; then
    post_rollback_hash="$(k_hash_file "$post_rollback" 2>/dev/null || true)"
    k_record_best_effort "$records" evidence post_rollback_snapshot_sha256 "$post_rollback_hash"
  fi
  if k_validate_recovery "$K_EVIDENCE_DIR/recovery-identity.env"; then
    k_record_best_effort "$records" recovery exact_identity_valid true
  else
    k_mark_evidence_incomplete 'Recovery identity evidence is incomplete'
  fi

  if k_finalize_leg_evidence fault "$records" "$K_TRANSACTION_HISTORY_FILE"; then
    finalize_status=0
  else
    finalize_status="$?"
  fi

  # A fault rehearsal is successful only when the expected fault happened,
  # recovery restored P, and the evidence is complete.  Recovery success
  # never turns the forward leg into success.
  if [ "$forward_status" -eq 0 ] ||
    [ "${K_FORWARD_OUTCOME:-STATE_UNKNOWN_AFTER_FORWARD}" = FORWARD_COMMITTED_FAULT ] ||
    [ "${K_FORWARD_OUTCOME:-STATE_UNKNOWN_AFTER_FORWARD}" = FORWARD_SUCCESS_COMMITTED ] ||
    [ "$boundary" != 1 ] ||
    [ "${K_RECOVERY_RESULT:-FAILED}" != ROLLED_BACK ] ||
    [ "${K_SAFETY_OUTCOME:-RECOVERY_FAILED}" != ROLLED_BACK ] ||
    [ "${K_EVIDENCE_OUTCOME:-INCOMPLETE}" != COMPLETE ] ||
    [ "$finalize_status" -ne 0 ]; then
    k_error 'fault-leg failed; inspect evidence and recovery outcome'
    return 1
  fi
  k_info 'fault-leg completed with the expected fault and P restored; K evidence is still pending'
}

k_execute_success_leg() {
  local baseline="$K_EVIDENCE_DIR/baseline.snapshot"
  local records="$K_EVIDENCE_DIR/records.jsonl"
  local forward_status=0
  local phase_file="$K_DEPLOY_ROOT/release-state/deployment-phase.env"
  local post_commit="$K_EVIDENCE_DIR/post-commit.snapshot"
  local post_recovery="$K_EVIDENCE_DIR/post-recovery.snapshot"
  local finalize_status=1
  local phase=""
  local current=""
  local baseline_hash=""
  local post_commit_hash=""
  local post_recovery_hash=""
  local post_recovery_contract_status=0

  k_require_mutation_confirmation || return 1
  unset K_FAULT_MODE K_FAULT_BARRIER_READY_FIFO K_FAULT_BARRIER_ACK_FIFO
  unset K_FAULT_BARRIER_TIMEOUT_SECONDS K_FAULT_BARRIER_AUTHORIZATION K_FAULT_TRANSACTION_ID
  k_validate_host_contract || return 1
  k_prepare_p_baseline "$baseline" || return 1
  k_load_runtime_secrets || return 1
  K_PREVIOUS_RELEASE_ID="$(k_read_required_file_value "$baseline" STATE_CURRENT_RELEASE_ID)"
  K_PREVIOUS_APP_SHA="$K_P_APP_SHA"
  export K_PREVIOUS_RELEASE_ID K_PREVIOUS_APP_SHA
  k_capture_previous_release "$K_DEPLOY_ROOT/release-state" "$K_P_VERIFIER_IMAGE" || return 1
  k_initialize_leg_outcomes
  k_initialize_transaction_history || return 1
  k_initialize_transaction_attempt || return 1
  mkdir -p "$K_EVIDENCE_DIR" || return 1
  k_record "$records" identity transaction_id "$K_TRANSACTION_ID" || return 1
  k_record "$records" identity candidate_sha "$K_CANDIDATE_SHA" || return 1
  k_record "$records" identity previous_release_id "$K_PREVIOUS_RELEASE_ID" || return 1
  k_record "$records" identity environment_id "$K_ENVIRONMENT_ID" || return 1
  k_record "$records" identity previous_release_app_sha "$K_PREVIOUS_APP_SHA" || return 1
  k_record "$records" identity candidate_release_id "$K_C_RELEASE_ID" || return 1
  k_record "$records" identity previous_rc_run_id "$K_P_RC_RUN_ID" || return 1
  k_record "$records" identity candidate_rc_run_id "$K_C_RC_RUN_ID" || return 1
  k_record "$records" identity previous_openpath_sha "$K_P_OPENPATH_SHA" || return 1
  k_record "$records" identity candidate_openpath_sha "$K_C_OPENPATH_SHA" || return 1
  k_record "$records" artifact previous_bundle_sha256 "$K_P_BUNDLE_SHA256" || return 1
  k_record "$records" artifact candidate_bundle_sha256 "$K_C_BUNDLE_SHA256" || return 1
  k_record "$records" artifact previous_contract_sha256 "$K_P_CONTRACT_SHA256" || return 1
  k_record "$records" artifact candidate_contract_sha256 "$K_C_CONTRACT_SHA256" || return 1
  k_record "$records" topology compose_project "$K_COMPOSE_PROJECT" || return 1
  k_record "$records" topology normal_staging_allowed "$K_NORMAL_STAGING_ALLOWED" || return 1
  k_record "$records" isolation database_identity "$K_DATABASE_IDENTITY" || return 1
  k_record "$records" isolation database_endpoint_sha256 "$K_DATABASE_ENDPOINT_SHA256" || return 1
  k_record "$records" isolation database_scope "$K_DATABASE_SCOPE" || return 1
  k_record "$records" isolation credentials_scope "$K_CREDENTIALS_SCOPE" || return 1
  k_record "$records" isolation base_url_sha256 "$K_BASE_URL_SHA256" || return 1
  k_record "$records" host node_npm_unavailable "${K_HOST_NODE_NPM_UNAVAILABLE:-false}" || return 1
  k_record "$records" host contract_passed true || return 1
  k_record "$records" host node_observed "${K_HOST_NODE_OBSERVED:-unknown}" || return 1
  k_record "$records" host npm_observed "${K_HOST_NPM_OBSERVED:-unknown}" || return 1
  k_record "$records" host docker_daemon_id "${K_DOCKER_DAEMON_ID_OBSERVED:-unknown}" || return 1
  k_record "$records" host gateway_download_device_sha256 "${K_GATEWAY_DOWNLOAD_DEVICE_SHA256_OBSERVED:-unknown}" || return 1
  k_validate_release_inputs C || return 1
  k_validate_candidate_identity || return 1
  k_validate_candidate_source_checkout || return 1
  k_verify_bundle_in_verifier C "$K_EVIDENCE_DIR/c-verifier" || return 1
  k_set_attestation_expectations C || return 1
  k_validate_migration "$K_C_SOURCE_DIR" "$K_PREVIOUS_APP_SHA" "$K_C_APP_SHA" "$K_EVIDENCE_DIR/migration.env" || return 1
  k_validate_recovery_source_checkout || return 1
  k_preflight_recovery_against_previous || return 1
  k_validate_recovery_readiness_record || return 1
  k_stage_recovery_before_boundary || return 1
  k_stage_candidate_entrypoint || return 1
  k_stage_stable_rollback_wrapper || return 1
  k_stage_diagnostic_fallback || return 1
  k_record "$records" recovery source_sha "$K_RECOVERY_SOURCE_SHA" || return 1
  k_record "$records" recovery contract_version "$K_RECOVERY_CONTRACT_VERSION" || return 1
  k_record "$records" recovery source_version "$K_RECOVERY_SOURCE_VERSION" || return 1
  k_record "$records" recovery artifact_sha256 "$K_RECOVERY_ARTIFACT_SHA256" || return 1
  k_record "$records" recovery executor_sha256 "$K_RECOVERY_EXECUTOR_SHA256" || return 1
  k_record "$records" recovery preflight_before_boundary true || return 1
  k_record "$records" migration risk "$(k_read_required_file_value "$K_EVIDENCE_DIR/migration.env" MIGRATION_RISK_LEVEL)" || return 1
  k_record "$records" migration changed_files "$(k_read_file_value "$K_EVIDENCE_DIR/migration.env" MIGRATION_CHANGED_FILES || true)" || return 1
  k_record "$records" migration destructive_files "$(k_read_file_value "$K_EVIDENCE_DIR/migration.env" MIGRATION_DESTRUCTIVE_FILES || true)" || return 1

  if k_run_forward_from_stdin; then forward_status=0; else forward_status="$?"; fi

  # Classify and recover immediately.  In particular, success-leg failures in
  # SWITCHING or ACTIVATED_UNVERIFIED are failures of the leg, not excuses to
  # leave C active.
  k_process_post_forward "$forward_status" success "$records" "$phase_file"
  if [ "$forward_status" -ne 0 ]; then
    k_mark_evidence_incomplete 'success-leg forward executor failed'
  fi

  if [ "${K_FORWARD_OUTCOME:-STATE_UNKNOWN_AFTER_FORWARD}" = FORWARD_SUCCESS_COMMITTED ]; then
    if ! k_require_durable_recovery_artifact; then
      k_mark_evidence_incomplete 'Committed success did not retain exact recovery identity'
    fi
    if ! k_validate_recovery "$K_EVIDENCE_DIR/recovery-identity.env"; then
      k_mark_evidence_incomplete 'Committed success recovery identity evidence is incomplete'
    fi
    if ! k_validate_transition "$phase_file"; then
      k_mark_evidence_incomplete 'Committed success durable transition is invalid'
    fi
    phase="$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE || true)"
    current="$(k_read_file_value "$phase_file" CURRENT_RELEASE_ID || true)"
    [ "$phase" = COMMITTED ] || k_mark_evidence_incomplete 'success-leg did not end in COMMITTED'
    [ "$current" = "$K_C_RELEASE_ID" ] || k_mark_evidence_incomplete 'success-leg current does not point to C'
    if ! k_collect_snapshot "$post_commit"; then
      k_mark_evidence_incomplete 'Post-commit attestation snapshot could not be collected'
    elif ! k_validate_attestation "$post_commit" "$baseline"; then
      k_mark_evidence_incomplete 'Post-commit attestation does not match the baseline contract'
    fi
    post_commit_hash="$(k_hash_file "$post_commit" 2>/dev/null || true)"
    k_record_best_effort "$records" pointer current "$K_C_RELEASE_ID"
    k_record_best_effort "$records" pointer previous "$K_PREVIOUS_RELEASE_ID"
    k_record_best_effort "$records" evidence post_commit_snapshot_sha256 "$post_commit_hash"
  elif [ "${K_RECOVERY_RESULT:-NOT_REQUIRED}" = ROLLED_BACK ]; then
    if ! k_set_attestation_expectations P; then
      k_mark_evidence_incomplete 'P attestation expectations could not be restored after success-leg failure'
      post_recovery_contract_status=1
    fi
    if ! k_collect_snapshot "$post_recovery"; then
      k_mark_evidence_incomplete 'Post-recovery P snapshot could not be collected'
      post_recovery_contract_status=1
    elif ! k_validate_attestation "$post_recovery" "$baseline"; then
      k_mark_evidence_incomplete 'Post-recovery P attestation did not match the baseline'
      post_recovery_contract_status=1
    fi
    if ! k_validate_transition "$phase_file"; then
      k_mark_evidence_incomplete 'Post-recovery durable transition is invalid'
      post_recovery_contract_status=1
    fi
    if [ "$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE || true)" != ROLLED_BACK ]; then
      k_mark_evidence_incomplete 'success-leg recovery did not end in ROLLED_BACK'
      post_recovery_contract_status=1
    fi
    if [ "$(k_read_file_value "$phase_file" CURRENT_RELEASE_ID || true)" != "$K_PREVIOUS_RELEASE_ID" ]; then
      k_mark_evidence_incomplete 'success-leg recovery did not restore P'
      post_recovery_contract_status=1
    fi
    if [ "$post_recovery_contract_status" -eq 0 ]; then
      k_record_best_effort "$records" rollback health 200
      k_record_best_effort "$records" rollback ready true
      k_record_best_effort "$records" rollback same_persistent_topology true
    else
      k_record_best_effort "$records" rollback health unproven
      k_record_best_effort "$records" rollback ready unproven
      k_record_best_effort "$records" rollback same_persistent_topology unproven
    fi
    post_recovery_hash="$(k_hash_file "$post_recovery" 2>/dev/null || true)"
    k_record_best_effort "$records" rollback current "$K_PREVIOUS_RELEASE_ID"
    k_record_best_effort "$records" evidence post_recovery_snapshot_sha256 "$post_recovery_hash"
  else
    k_mark_evidence_incomplete "success-leg forward outcome was ${K_FORWARD_OUTCOME:-unknown}"
  fi

  baseline_hash="$(k_hash_file "$baseline" 2>/dev/null || true)"
  k_record_best_effort "$records" evidence baseline_snapshot_sha256 "$baseline_hash"
  if k_finalize_leg_evidence success "$records" "$K_TRANSACTION_HISTORY_FILE"; then
    finalize_status=0
  else
    finalize_status="$?"
  fi

  if [ "$forward_status" -ne 0 ] ||
    [ "${K_FORWARD_OUTCOME:-STATE_UNKNOWN_AFTER_FORWARD}" != FORWARD_SUCCESS_COMMITTED ] ||
    [ "${K_SAFETY_OUTCOME:-UNDETERMINED}" != COMMITTED ] ||
    [ "${K_EVIDENCE_OUTCOME:-INCOMPLETE}" != COMPLETE ] ||
    [ "$finalize_status" -ne 0 ]; then
    k_error 'success-leg failed; inspect evidence and recovery outcome'
    return 1
  fi
  k_info 'success-leg orchestration completed; K evidence is still pending'
}
