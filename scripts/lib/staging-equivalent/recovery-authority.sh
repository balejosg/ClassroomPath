#!/usr/bin/env bash
# shellcheck shell=bash

k_preflight_recovery() {
  local artifact="${K_RECOVERY_ARTIFACT_FILE:-}"
  local actual_sha=""
  local executor_sha=""
  local temp_dir=""
  local metadata=""
  local contract_file=""
  local contract_helper_version=""
  local contract_version=""
  local source_version=""

  k_require_config_value K_RECOVERY_CONTRACT_VERSION || return 1
  k_require_config_value K_RECOVERY_SOURCE_VERSION || return 1
  [[ "$K_RECOVERY_CONTRACT_VERSION" =~ ^[0-9]+$ ]] || return 1
  [[ "$K_RECOVERY_SOURCE_VERSION" =~ ^[0-9]+$ ]] || return 1
  k_require_sha40 K_RECOVERY_SHA "${K_RECOVERY_SHA:-}" || return 1
  k_require_sha40 K_RECOVERY_SOURCE_SHA "${K_RECOVERY_SOURCE_SHA:-}" || return 1
  [ "$K_RECOVERY_SHA" = "$K_RECOVERY_SOURCE_SHA" ] || { k_error 'Recovery source SHA must equal R'; return 1; }
  k_require_sha40 K_CANDIDATE_SHA "${K_CANDIDATE_SHA:-}" || return 1
  [ "$K_RECOVERY_SHA" != "$K_CANDIDATE_SHA" ] || { k_error 'Recovery R must differ from candidate C'; return 1; }
  k_validate_external_file "$artifact" 'Recovery artifact' || return 1
  k_require_sha64 K_RECOVERY_ARTIFACT_SHA256 "${K_RECOVERY_ARTIFACT_SHA256:-}" || return 1
  k_require_sha64 K_RECOVERY_EXECUTOR_SHA256 "${K_RECOVERY_EXECUTOR_SHA256:-}" || return 1
  actual_sha="$(k_hash_file "$artifact")"
  [ "$actual_sha" = "$K_RECOVERY_ARTIFACT_SHA256" ] || { k_error 'Recovery artifact hash mismatch'; return 1; }
  k_source_recovery_artifact_helper || return 1
  production_recovery_artifact_archive_has_safe_paths "$artifact" || return 1
  temp_dir="$(mktemp -d)" || return 1
  tar -xzf "$artifact" -C "$temp_dir" --no-same-owner --no-same-permissions || {
    rm -rf "$temp_dir"
    k_error 'Recovery artifact cannot be extracted'
    return 1
  }
  production_recovery_artifact_bundle_is_complete "$temp_dir" || { rm -rf "$temp_dir"; return 1; }
  executor_sha="$(k_hash_file "$temp_dir/production-recovery-executor.sh")"
  [ "$executor_sha" = "$K_RECOVERY_EXECUTOR_SHA256" ] || {
    rm -rf "$temp_dir"
    k_error 'Recovery executor hash mismatch'
    return 1
  }
  [ -x "$temp_dir/production-recovery-executor.sh" ] || {
    rm -rf "$temp_dir"
    k_error 'Recovery executor is not executable inside the exact artifact'
    return 1
  }
  metadata="$temp_dir/lib/recovery-authority.env"
  [ "$(k_read_required_file_value "$metadata" PRODUCTION_RECOVERY_SOURCE_SHA)" = "$K_RECOVERY_SHA" ] || { rm -rf "$temp_dir"; return 1; }
  [ "$(k_read_required_file_value "$metadata" PRODUCTION_RECOVERY_CONTRACT_VERSION)" = "$K_RECOVERY_CONTRACT_VERSION" ] || { rm -rf "$temp_dir"; return 1; }
  [ "$(k_read_required_file_value "$metadata" PRODUCTION_RECOVERY_SOURCE_VERSION)" = "$K_RECOVERY_SOURCE_VERSION" ] || { rm -rf "$temp_dir"; return 1; }
  contract_file="$temp_dir/lib/production-recovery-contract.sh"
  contract_helper_version="$(k_read_required_file_value "$contract_file" PRODUCTION_RECOVERY_CONTRACT_HELPER_CONTRACT_VERSION)" || { rm -rf "$temp_dir"; return 1; }
  contract_version="$(k_read_required_file_value "$contract_file" PRODUCTION_RECOVERY_CONTRACT_VERSION)" || { rm -rf "$temp_dir"; return 1; }
  source_version="$(k_read_required_file_value "$contract_file" PRODUCTION_RECOVERY_SOURCE_VERSION)" || { rm -rf "$temp_dir"; return 1; }
  [ "$contract_helper_version" = 1 ] &&
    [ "$contract_version" = "$K_RECOVERY_CONTRACT_VERSION" ] &&
    [ "$source_version" = "$K_RECOVERY_SOURCE_VERSION" ] || {
      rm -rf "$temp_dir"
      k_error 'Recovery artifact contract metadata is incompatible'
      return 1
    }
  rm -rf "$temp_dir"
  if [ -n "${K_RECOVERY_AUTHORITY_EVIDENCE_FILE:-}" ]; then
    if [ ! -f "$K_RECOVERY_AUTHORITY_EVIDENCE_FILE" ] || [ -L "$K_RECOVERY_AUTHORITY_EVIDENCE_FILE" ]; then
      k_error 'Recovery authority evidence is unavailable or symlinked'
      return 1
    fi
    k_validate_external_file "$K_RECOVERY_AUTHORITY_EVIDENCE_FILE" 'Recovery authority evidence' || return 1
    [ "$(k_read_consistent_file_value "$K_RECOVERY_AUTHORITY_EVIDENCE_FILE" PRODUCTION_RECOVERY_SHA)" = "$K_RECOVERY_SHA" ] || return 1
    [ "$(k_read_consistent_file_value "$K_RECOVERY_AUTHORITY_EVIDENCE_FILE" PRODUCTION_RECOVERY_SOURCE_SHA)" = "$K_RECOVERY_SOURCE_SHA" ] || return 1
    [ "$(k_read_consistent_file_value "$K_RECOVERY_AUTHORITY_EVIDENCE_FILE" PRODUCTION_RECOVERY_ARTIFACT_SHA256)" = "$K_RECOVERY_ARTIFACT_SHA256" ] || return 1
    [ "$(k_read_consistent_file_value "$K_RECOVERY_AUTHORITY_EVIDENCE_FILE" PRODUCTION_RECOVERY_EXECUTOR_SHA256)" = "$K_RECOVERY_EXECUTOR_SHA256" ] || return 1
    grep -Fqx 'PREFLIGHT=passed' "$K_RECOVERY_AUTHORITY_EVIDENCE_FILE" || return 1
  fi
  k_info 'exact independent recovery artifact preflight passed'
}

k_validate_recovery() {
  local output_file="${1:-}"

  k_preflight_recovery || return 1
  k_validate_recovery_transmitted || return 1
  k_validate_recovery_persisted || return 1
  if [ -n "$output_file" ]; then
    k_write_recovery_identity_record "$output_file" || return 1
  fi
  k_info 'recovery identity passed; transmitted and persisted bytes are identical'
}

k_validate_recovery_transmitted() {
  local transmitted="${K_RECOVERY_TRANSMITTED_FILE:-}"

  k_validate_configured_path K_RECOVERY_TRANSMITTED_FILE || return 1
  [ -f "$transmitted" ] || { k_error 'Transmitted recovery artifact copy is missing'; return 1; }
  [ "$(k_hash_file "$transmitted")" = "$K_RECOVERY_ARTIFACT_SHA256" ] || {
    k_error 'Transmitted recovery artifact hash differs from the validated R bytes'
    return 1
  }
}

k_validate_recovery_persisted() {
  local persisted="${K_RECOVERY_PERSISTED_FILE:-}"
  local expected_persisted="${K_DEPLOY_ROOT:-}/recovery/releases/${K_RECOVERY_ARTIFACT_SHA256:-}/production-recovery-bundle.tgz"

  k_validate_configured_path K_RECOVERY_PERSISTED_FILE || return 1
  [ "$persisted" = "$expected_persisted" ] || {
    k_error 'Persisted recovery artifact must use the canonical hash-addressed deploy-root path'
    return 1
  }
  [ -f "$persisted" ] || { k_error 'Persisted recovery artifact copy is missing'; return 1; }
  [ "$(k_hash_file "$persisted")" = "$K_RECOVERY_ARTIFACT_SHA256" ] || {
    k_error 'Persisted recovery artifact hash differs from the validated R bytes'
    return 1
  }
  cmp -- "$K_RECOVERY_TRANSMITTED_FILE" "$persisted" || {
    k_error 'Transmitted and persisted recovery bytes differ'
    return 1
  }
}

k_write_recovery_identity_record() {
  local output_file="$1"

  mkdir -p "$(dirname "$output_file")"
  {
    printf 'RECOVERY_SOURCE_SHA=%s\n' "$K_RECOVERY_SOURCE_SHA"
    printf 'RECOVERY_CONTRACT_VERSION=%s\n' "$K_RECOVERY_CONTRACT_VERSION"
    printf 'RECOVERY_SOURCE_VERSION=%s\n' "$K_RECOVERY_SOURCE_VERSION"
    printf 'RECOVERY_ARTIFACT_SHA256=%s\n' "$K_RECOVERY_ARTIFACT_SHA256"
    printf 'RECOVERY_EXECUTOR_SHA256=%s\n' "$K_RECOVERY_EXECUTOR_SHA256"
    printf 'RECOVERY_TRANSMITTED_SHA256=%s\n' "$(k_hash_file "$K_RECOVERY_TRANSMITTED_FILE")"
    printf 'RECOVERY_PERSISTED_SHA256=%s\n' "$(k_hash_file "$K_RECOVERY_PERSISTED_FILE")"
    printf 'RECOVERY_BYTES_IDENTICAL=true\n'
  } > "$output_file"
  chmod 600 "$output_file"
}

k_validate_recovery_source_checkout() {
  local source_dir="${K_RECOVERY_SOURCE_DIR:-}"
  local actual_sha=""
  local status=""
  local required_file=""

  k_validate_external_directory "$source_dir" 'Recovery source checkout' || return 1
  [ -e "$source_dir/.git" ] && [ ! -L "$source_dir/.git" ] || {
    k_error 'Recovery source checkout has a missing or symlinked .git'
    return 1
  }
  actual_sha="$(git -C "$source_dir" rev-parse --verify 'HEAD^{commit}' 2>/dev/null || true)"
  [ "$actual_sha" = "$K_RECOVERY_SHA" ] || {
    k_error 'Recovery source checkout does not resolve to the exact R'
    return 1
  }
  status="$(git -C "$source_dir" status --porcelain=v1 --untracked-files=all)" || return 1
  [ -z "$status" ] || {
    k_error 'Recovery source checkout is not clean'
    printf '%s\n' "$status" >&2
    return 1
  }
  [ ! -e "$source_dir/config/.env.bak-billingfix-20260623" ] || {
    k_error 'Protected billing backup is present in the recovery source checkout'
    return 1
  }
  for required_file in \
    scripts/production-recovery-authority.sh \
    scripts/package-production-recovery-bundle.sh \
    scripts/promote-production-recovery-authority.sh \
    scripts/rollback-production-remote.sh \
    scripts/lib/production-recovery-contract.sh \
    scripts/lib/production-recovery-executor.sh \
    scripts/lib/production-recovery-artifact.sh \
    scripts/lib/production-deployment-diagnostic-fallback.sh \
    scripts/lib/remote-bootstrap.sh \
    scripts/lib/remote-deploy-scaffold.sh \
    scripts/lib/remote-helper-contracts.sh \
    scripts/lib/rollback-executor.sh \
    scripts/lib/rollback-readiness.sh; do
    [ -f "$source_dir/$required_file" ] && [ ! -L "$source_dir/$required_file" ] || {
      k_error "Recovery source checkout is missing $required_file"
      return 1
    }
  done
}

k_write_recovery_readiness_transaction() {
  local transaction_file="$1"
  local now=""

  k_require_transaction_id "${K_TRANSACTION_ID:-}" || return 1
  [ -n "${K_C_RELEASE_ID:-}" ] || return 1
  [ -n "${K_CANDIDATE_SHA:-}" ] || return 1
  [ -n "${K_PREVIOUS_RELEASE_ID:-}" ] || return 1
  [ -n "${K_RECOVERY_SOURCE_SHA:-}" ] || return 1
  [ -n "${K_RECOVERY_ARTIFACT_SHA256:-}" ] || return 1
  [ -n "${K_RECOVERY_EXECUTOR_SHA256:-}" ] || return 1
  [ -n "${K_RECOVERY_PERSISTED_FILE:-}" ] || return 1
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)" || return 1
  mkdir -p "$(dirname "$transaction_file")" || return 1
  {
    printf 'DEPLOYMENT_TRANSACTION_VERSION=%q\n' 1
    printf 'DEPLOYMENT_TRANSACTION_ID=%q\n' "$K_TRANSACTION_ID"
    printf 'DEPLOYMENT_TRANSACTION_HISTORY_STATUS=%q\n' not_configured
    printf 'DEPLOYMENT_PHASE=%q\n' PREPARED
    printf 'DEPLOYMENT_STAGE=%q\n' RESOLVE
    printf 'DEPLOYMENT_PHASE_STARTED_AT=%q\n' "$now"
    printf 'DEPLOYMENT_PHASE_UPDATED_AT=%q\n' "$now"
    printf 'MUTATION_BOUNDARY_REACHED=%q\n' 0
    printf 'REQUESTED_RELEASE_ID=%q\n' "$K_C_RELEASE_ID"
    printf 'CANDIDATE_RELEASE_ID=%q\n' "$K_C_RELEASE_ID"
    printf 'CURRENT_RELEASE_ID=%q\n' "$K_PREVIOUS_RELEASE_ID"
    printf 'PREVIOUS_RELEASE_ID=%q\n' "$K_PREVIOUS_RELEASE_ID"
    printf 'CANDIDATE_SHA=%q\n' "$K_CANDIDATE_SHA"
    printf 'RECOVERY_SOURCE_SHA=%q\n' "$K_RECOVERY_SOURCE_SHA"
    printf 'RECOVERY_SOURCE_VERSION=%q\n' "$K_RECOVERY_SOURCE_VERSION"
    printf 'RECOVERY_CONTRACT_VERSION=%q\n' "$K_RECOVERY_CONTRACT_VERSION"
    printf 'RECOVERY_ARTIFACT_VERSION=%q\n' 1
    printf 'RECOVERY_ARTIFACT_SHA256=%q\n' "$K_RECOVERY_ARTIFACT_SHA256"
    printf 'RECOVERY_EXECUTOR_SHA256=%q\n' "$K_RECOVERY_EXECUTOR_SHA256"
    printf 'RECOVERY_ARTIFACT_PATH=%q\n' "$K_RECOVERY_PERSISTED_FILE"
    printf 'RECOVERY_ARTIFACT_SOURCE_SHA=%q\n' "$K_RECOVERY_SOURCE_SHA"
  } > "$transaction_file" || return 1
  chmod 600 "$transaction_file"
}

k_prepare_recovery_artifact() {
  local source_dir="${K_RECOVERY_SOURCE_DIR:-}"
  local artifact="${K_RECOVERY_ARTIFACT_FILE:-}"
  local authority_evidence="${K_RECOVERY_AUTHORITY_EVIDENCE_FILE:-}"
  local identity_file="$K_EVIDENCE_DIR/recovery-source-identity.env"
  local authority=""
  local artifact_sha=""
  local executor_sha=""

  k_require_sha40 K_RECOVERY_SHA "${K_RECOVERY_SHA:-}" || return 1
  k_require_sha40 K_RECOVERY_SOURCE_SHA "${K_RECOVERY_SOURCE_SHA:-}" || return 1
  [ "$K_RECOVERY_SHA" = "$K_RECOVERY_SOURCE_SHA" ] || {
    k_error 'Recovery source SHA must equal R'
    return 1
  }
  k_require_sha40 K_CANDIDATE_SHA "${K_CANDIDATE_SHA:-}" || return 1
  [ "$K_RECOVERY_SHA" != "$K_CANDIDATE_SHA" ] || {
    k_error 'Recovery R must differ from candidate C'
    return 1
  }
  k_validate_recovery_source_checkout || return 1
  authority="$source_dir/scripts/production-recovery-authority.sh"
  [ -f "$authority" ] || { k_error 'Recovery authority helper is missing from R'; return 1; }
  [ -n "$artifact" ] || { k_error 'K_RECOVERY_ARTIFACT_FILE is required'; return 1; }
  [ -n "$authority_evidence" ] || { k_error 'K_RECOVERY_AUTHORITY_EVIDENCE_FILE is required'; return 1; }
  [ ! -e "$artifact" ] || {
    k_error 'Recovery artifact already exists; refusing to regenerate R bytes'
    return 1
  }
  [ ! -e "$identity_file" ] || {
    k_error 'Recovery source identity already exists; refusing to regenerate R bytes'
    return 1
  }
  mkdir -p "$(dirname "$artifact")" "$(dirname "$authority_evidence")" "$(dirname "$identity_file")"
  k_require_external_output_path K_RECOVERY_ARTIFACT_FILE || return 1
  K_RECOVERY_AUTHORITY_EVIDENCE_FILE="$authority_evidence"
  k_require_external_output_path K_RECOVERY_AUTHORITY_EVIDENCE_FILE || return 1
  authority="$source_dir/scripts/production-recovery-authority.sh"
  PRODUCTION_RECOVERY_SHA="$K_RECOVERY_SHA" PATH="$K_EFFECTIVE_HOST_PATH" bash "$authority" package --recovery-sha "$K_RECOVERY_SHA" --candidate-sha "$K_CANDIDATE_SHA" --source-root "$source_dir" --output "$artifact" --evidence "$authority_evidence" || return 1
  PRODUCTION_RECOVERY_SHA="$K_RECOVERY_SHA" PATH="$K_EFFECTIVE_HOST_PATH" bash "$authority" preflight --recovery-sha "$K_RECOVERY_SHA" --artifact "$artifact" --evidence "$authority_evidence" || return 1
  artifact_sha="$(k_hash_file "$artifact")"
  executor_sha="$(tar -xOf "$artifact" production-recovery-executor.sh | sha256sum | awk '{ print $1; exit }')"
  k_require_sha64 generated_recovery_artifact_sha256 "$artifact_sha" || return 1
  k_require_sha64 generated_recovery_executor_sha256 "$executor_sha" || return 1
  K_RECOVERY_ARTIFACT_SHA256="$artifact_sha"
  K_RECOVERY_EXECUTOR_SHA256="$executor_sha"
  export K_RECOVERY_ARTIFACT_SHA256 K_RECOVERY_EXECUTOR_SHA256
  {
    printf 'RECOVERY_SOURCE_SHA=%s\n' "$K_RECOVERY_SOURCE_SHA"
    printf 'RECOVERY_CONTRACT_VERSION=%s\n' "$K_RECOVERY_CONTRACT_VERSION"
    printf 'RECOVERY_SOURCE_VERSION=%s\n' "$K_RECOVERY_SOURCE_VERSION"
    printf 'RECOVERY_ARTIFACT_SHA256=%s\n' "$artifact_sha"
    printf 'RECOVERY_EXECUTOR_SHA256=%s\n' "$executor_sha"
    printf 'RECOVERY_GENERATED_ONCE=true\n'
  } > "$identity_file"
  chmod 600 "$identity_file"
  k_info 'exact R recovery artifact packaged and preflighted once'
}

k_validate_prepared_recovery_artifact() {
  local identity_file="${K_EVIDENCE_DIR:-}/recovery-source-identity.env"

  [ -f "$identity_file" ] && [ ! -L "$identity_file" ] || {
    k_error 'Recovery source identity is missing; run prepare-recovery once before K'
    return 1
  }
  [ "$(k_read_required_file_value "$identity_file" RECOVERY_SOURCE_SHA)" = "$K_RECOVERY_SOURCE_SHA" ] || return 1
  [ "$(k_read_required_file_value "$identity_file" RECOVERY_CONTRACT_VERSION)" = "$K_RECOVERY_CONTRACT_VERSION" ] || return 1
  [ "$(k_read_required_file_value "$identity_file" RECOVERY_SOURCE_VERSION)" = "$K_RECOVERY_SOURCE_VERSION" ] || return 1
  [ "$(k_read_required_file_value "$identity_file" RECOVERY_ARTIFACT_SHA256)" = "$K_RECOVERY_ARTIFACT_SHA256" ] || return 1
  [ "$(k_read_required_file_value "$identity_file" RECOVERY_EXECUTOR_SHA256)" = "$K_RECOVERY_EXECUTOR_SHA256" ] || return 1
  [ "$(k_read_required_file_value "$identity_file" RECOVERY_GENERATED_ONCE)" = true ] || return 1
  k_preflight_recovery
}

k_preflight_recovery_against_previous() {
  local state_dir="$K_DEPLOY_ROOT/release-state"
  local preflight_file="$K_EVIDENCE_DIR/recovery-readiness.env"
  local temp_dir=""
  local readiness_transaction_file=""
  local current=""
  local previous=""

  k_validate_prepared_recovery_artifact || return 1
  current="$(tr -d '\r\n' < "$state_dir/current" 2>/dev/null || true)"
  previous="$(tr -d '\r\n' < "$state_dir/previous" 2>/dev/null || true)"
  [ "$current" = "$K_PREVIOUS_RELEASE_ID" ] || {
    k_error 'Recovery readiness requires current to identify the exact previous release P'
    return 1
  }
  [ "$previous" = "$current" ] || {
    k_error 'Recovery readiness requires capture-previous to persist P before the boundary'
    return 1
  }
  temp_dir="$(mktemp -d)" || return 1
  tar -xzf "$K_RECOVERY_ARTIFACT_FILE" -C "$temp_dir" --no-same-owner --no-same-permissions || {
    rm -rf "$temp_dir"
    k_error 'Unable to extract the exact recovery artifact for readiness preflight'
    return 1
  }
  readiness_transaction_file="$temp_dir/deployment-phase.env"
  k_write_recovery_readiness_transaction "$readiness_transaction_file" || {
    rm -rf "$temp_dir"
    k_error 'Unable to create the current transaction for recovery readiness preflight'
    return 1
  }
  if ! (
    PATH="$K_EFFECTIVE_HOST_PATH" \
    CLASSROOMPATH_DEPLOY_ROOT="$K_DEPLOY_ROOT" \
    APP_DIR="$K_APP_DIR" \
    DEPLOYMENT_TRANSACTION_FILE="$readiness_transaction_file" \
    DEPLOYMENT_STATE_USE_VERIFIER=1 \
    ROLLBACK_READINESS_USE_VERIFIER=1 \
    PRODUCTION_HOST_NETWORK_URL="$K_NETWORK_PREFLIGHT_URL" \
    PRODUCTION_HOST_CONTRACT_REPORT_FILE="$K_EVIDENCE_DIR/recovery-readiness-host-contract.json" \
    CANDIDATE_SHA="$K_CANDIDATE_SHA" \
    PRODUCTION_RECOVERY_SHA="$K_RECOVERY_SHA" \
    PRODUCTION_RECOVERY_SOURCE_SHA="$K_RECOVERY_SOURCE_SHA" \
    PRODUCTION_RECOVERY_SOURCE_VERSION="$K_RECOVERY_SOURCE_VERSION" \
    PRODUCTION_RECOVERY_CONTRACT_VERSION="$K_RECOVERY_CONTRACT_VERSION" \
    PRODUCTION_RECOVERY_ARTIFACT_SHA256="$K_RECOVERY_ARTIFACT_SHA256" \
    PRODUCTION_RECOVERY_EXECUTOR_SHA256="$K_RECOVERY_EXECUTOR_SHA256" \
    PRODUCTION_CONTAINER_PLATFORM="${K_CONTAINER_PLATFORM:-linux/amd64}" \
    PRODUCTION_ROLLBACK_PUBLIC_URL="$K_BASE_URL" \
    DEPLOYMENT_TRANSACTION_HISTORY_FILE='' \
    bash "$temp_dir/production-recovery-executor.sh" --preflight-only
  ); then
    rm -rf "$temp_dir"
    k_error 'Exact R recovery executor could not preflight the stored previous release'
    return 1
  fi
  rm -rf "$temp_dir"
  {
    printf 'RECOVERY_READINESS_PREFLIGHT=true\n'
    printf 'RECOVERY_READINESS_SOURCE_SHA=%s\n' "$K_RECOVERY_SOURCE_SHA"
    printf 'RECOVERY_READINESS_PREVIOUS_RELEASE_ID=%s\n' "$K_PREVIOUS_RELEASE_ID"
    printf 'RECOVERY_READINESS_ARTIFACT_SHA256=%s\n' "$K_RECOVERY_ARTIFACT_SHA256"
    printf 'RECOVERY_READINESS_EXECUTOR_SHA256=%s\n' "$K_RECOVERY_EXECUTOR_SHA256"
  } > "$preflight_file"
  chmod 600 "$preflight_file"
  k_info 'exact R recovery readiness was preflighted against stored P'
}

k_validate_recovery_readiness_record() {
  local readiness_file="${K_EVIDENCE_DIR:-}/recovery-readiness.env"

  [ -f "$readiness_file" ] || {
    k_error 'Recovery readiness proof is missing before the mutation boundary'
    return 1
  }
  [ "$(k_read_required_file_value "$readiness_file" RECOVERY_READINESS_PREFLIGHT)" = true ] || return 1
  [ "$(k_read_required_file_value "$readiness_file" RECOVERY_READINESS_SOURCE_SHA)" = "$K_RECOVERY_SOURCE_SHA" ] || return 1
  [ "$(k_read_required_file_value "$readiness_file" RECOVERY_READINESS_PREVIOUS_RELEASE_ID)" = "$K_PREVIOUS_RELEASE_ID" ] || return 1
  [ "$(k_read_required_file_value "$readiness_file" RECOVERY_READINESS_ARTIFACT_SHA256)" = "$K_RECOVERY_ARTIFACT_SHA256" ] || return 1
  [ "$(k_read_required_file_value "$readiness_file" RECOVERY_READINESS_EXECUTOR_SHA256)" = "$K_RECOVERY_EXECUTOR_SHA256" ] || return 1
}
