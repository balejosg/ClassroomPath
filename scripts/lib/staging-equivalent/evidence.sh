#!/usr/bin/env bash
# shellcheck shell=bash

k_validate_transition() {
  local state_file="$1"
  local phase=""
  local current=""
  local previous=""
  local candidate=""

  phase="$(k_read_required_file_value "$state_file" DEPLOYMENT_PHASE)" || return 1
  current="$(k_read_required_file_value "$state_file" CURRENT_RELEASE_ID)" || return 1
  previous="$(k_read_required_file_value "$state_file" PREVIOUS_RELEASE_ID)" || return 1
  candidate="$(k_read_required_file_value "$state_file" CANDIDATE_RELEASE_ID)" || return 1
  case "$phase" in
    PREPARED|SWITCHING|ACTIVATED_UNVERIFIED|VERIFIED|FAILED|ROLLING_BACK)
      [ "$current" != "$candidate" ] || { k_error "current points to C before commit at $phase"; return 1; }
      ;;
    COMMITTED)
      [ "$current" = "$candidate" ] || { k_error 'COMMITTED must point current at C'; return 1; }
      [ "$previous" != "$candidate" ] || { k_error 'COMMITTED previous must remain P'; return 1; }
      ;;
    ROLLED_BACK)
      [ "$current" = "$previous" ] || { k_error 'ROLLED_BACK must restore P'; return 1; }
      ;;
    *) k_error "Unknown transaction phase: $phase"; return 1 ;;
  esac
  k_info 'transition contract passed'
}

k_initialize_transaction_history() {
  local history_file="${K_TRANSACTION_HISTORY_FILE:-$K_EVIDENCE_DIR/deployment-phase-history.env}"

  k_validate_configured_path K_EVIDENCE_DIR || return 1
  case "$history_file" in
    "$K_EVIDENCE_DIR"|"$K_EVIDENCE_DIR"/*) ;;
    *) k_error 'Transaction history must remain in the bounded evidence directory'; return 1 ;;
  esac
  if [ -e "$history_file" ]; then
    [ -f "$history_file" ] && [ ! -L "$history_file" ] && [ ! -s "$history_file" ] || {
      k_error 'Existing transaction history is not an empty regular file'
      return 1
    }
  else
    : > "$history_file"
    chmod 600 "$history_file"
  fi
  K_TRANSACTION_HISTORY_FILE="$history_file"
  DEPLOYMENT_TRANSACTION_HISTORY_FILE="$history_file"
  export K_TRANSACTION_HISTORY_FILE DEPLOYMENT_TRANSACTION_HISTORY_FILE
}

k_initialize_transaction_attempt() {
  local requested_id=""

  requested_id="$(k_generate_transaction_id)" || return 1
  k_require_transaction_id "$requested_id" || return 1
  K_TRANSACTION_ID="$requested_id"
  export K_TRANSACTION_ID
}

k_initialize_leg_outcomes() {
  K_SAFETY_OUTCOME=UNDETERMINED
  K_EVIDENCE_OUTCOME=COMPLETE
  K_EVIDENCE_FAILURE_REASON=""
  K_FORWARD_OUTCOME=UNCLASSIFIED
  K_FORWARD_PHASE=unknown
  K_FORWARD_BOUNDARY=unknown
  K_FORWARD_STATE_READABLE=false
  K_RECOVERY_ATTEMPTED=false
  K_RECOVERY_RESULT=NOT_REQUIRED
  export K_SAFETY_OUTCOME K_EVIDENCE_OUTCOME K_EVIDENCE_FAILURE_REASON
  export K_FORWARD_OUTCOME K_FORWARD_PHASE K_FORWARD_BOUNDARY K_FORWARD_STATE_READABLE
  export K_RECOVERY_ATTEMPTED K_RECOVERY_RESULT
}

k_mark_evidence_incomplete() {
  local reason="${1:-evidence failure}"

  K_EVIDENCE_OUTCOME=INCOMPLETE
  if [ -z "${K_EVIDENCE_FAILURE_REASON:-}" ]; then
    K_EVIDENCE_FAILURE_REASON="$reason"
  fi
  export K_EVIDENCE_OUTCOME K_EVIDENCE_FAILURE_REASON
  k_error "$reason" || true
}

k_record_best_effort() {
  local records_file="$1"
  shift

  if ! k_record "$records_file" "$@"; then
    k_mark_evidence_incomplete "Unable to record evidence: ${2:-unknown}"
  fi
  return 0
}

k_write_leg_outcomes() {
  local output_file="${K_EVIDENCE_DIR:-}/outcome.env"
  local temp_file=""

  case "$output_file" in
    "$K_EVIDENCE_DIR"|"$K_EVIDENCE_DIR"/*) ;;
    *) return 1 ;;
  esac
  mkdir -p "$K_EVIDENCE_DIR" || return 1
  temp_file="$(mktemp "$output_file.tmp.XXXXXX")" || return 1
  {
    printf 'SAFETY_OUTCOME=%s\n' "${K_SAFETY_OUTCOME:-UNDETERMINED}"
    printf 'EVIDENCE_OUTCOME=%s\n' "${K_EVIDENCE_OUTCOME:-INCOMPLETE}"
    printf 'EVIDENCE_FAILURE_REASON=%s\n' "${K_EVIDENCE_FAILURE_REASON:-}"
    printf 'FORWARD_OUTCOME=%s\n' "${K_FORWARD_OUTCOME:-UNCLASSIFIED}"
    printf 'RECOVERY_ATTEMPTED=%s\n' "${K_RECOVERY_ATTEMPTED:-false}"
    printf 'RECOVERY_RESULT=%s\n' "${K_RECOVERY_RESULT:-NOT_REQUIRED}"
  } > "$temp_file" || { rm -f "$temp_file"; return 1; }
  install -m 600 "$temp_file" "$output_file" || { rm -f "$temp_file"; return 1; }
  rm -f "$temp_file"
}

k_validate_transaction_history() {
  local history_file="$1"
  shift
  local expected_phase=""
  local actual_phase=""
  local line=""
  local index=0
  local count=0
  local -a expected_phases=( "$@" )
  local expected_count="${#expected_phases[@]}"
  local recovery_source_field=""
  local recovery_artifact_field=""
  local recovery_executor_field=""
  local recovery_path_field=""
  local transaction_id_field=""

  [ -f "$history_file" ] && [ ! -L "$history_file" ] || {
    k_error "Transaction history is missing: $history_file"
    return 1
  }
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    [[ "$line" == DEPLOYMENT_PHASE=* ]] || {
      k_error 'Transaction history contains an invalid record'
      return 1
    }
    actual_phase="${line#DEPLOYMENT_PHASE=}"
    actual_phase="${actual_phase%% *}"
    case "$actual_phase" in
      PREPARED|SWITCHING|ACTIVATED_UNVERIFIED|VERIFIED|COMMITTED|FAILED|ROLLING_BACK|ROLLED_BACK) ;;
      *) k_error "Transaction history contains an unknown phase: $actual_phase"; return 1 ;;
    esac
    [ "$count" -lt "$expected_count" ] || {
      k_error 'Transaction history contains more phases than expected'
      return 1
    }
    expected_phase="${expected_phases[$index]}"
    [ "$actual_phase" = "$expected_phase" ] || {
      k_error "Transaction history phase mismatch: expected=$expected_phase actual=$actual_phase"
      return 1
    }
    [[ "$line" == *'DEPLOYMENT_PHASE_UPDATED_AT='* ]] || return 1
    [[ "$line" == *'MUTATION_BOUNDARY_REACHED='* ]] || return 1
    if [ -n "${K_TRANSACTION_ID:-}" ]; then
      printf -v transaction_id_field 'DEPLOYMENT_TRANSACTION_ID=%q' "$K_TRANSACTION_ID"
      [[ "$line" == *"$transaction_id_field"* ]] || {
        k_error 'Transaction history belongs to a different transaction attempt'
        return 1
      }
    fi
    if [ "$actual_phase" = SWITCHING ]; then
      [[ "$line" == *'MUTATION_BOUNDARY_REACHED=1 '* ]] || {
        k_error 'SWITCHING history record does not prove the mutation boundary'
        return 1
      }
      if [ -n "${K_RECOVERY_ARTIFACT_SHA256:-}" ]; then
        printf -v recovery_source_field 'RECOVERY_SOURCE_SHA=%q' "${K_RECOVERY_SOURCE_SHA:-}"
        printf -v recovery_artifact_field 'RECOVERY_ARTIFACT_SHA256=%q' "${K_RECOVERY_ARTIFACT_SHA256:-}"
        printf -v recovery_executor_field 'RECOVERY_EXECUTOR_SHA256=%q' "${K_RECOVERY_EXECUTOR_SHA256:-}"
        printf -v recovery_path_field 'RECOVERY_ARTIFACT_PATH=%q' "${K_RECOVERY_PERSISTED_FILE:-}"
        [[ "$line" == *"$recovery_source_field"* ]] || {
          k_error 'SWITCHING history record does not prove the independent recovery source'
          return 1
        }
        [[ "$line" == *"$recovery_artifact_field"* ]] || {
          k_error 'SWITCHING history record does not prove the persisted recovery artifact'
          return 1
        }
        [[ "$line" == *"$recovery_executor_field"* ]] || {
          k_error 'SWITCHING history record does not prove the recovery executor identity'
          return 1
        }
        [[ "$line" == *"$recovery_path_field"* ]] || {
          k_error 'SWITCHING history record does not prove the recovery artifact path'
          return 1
        }
      fi
    fi
    count=$((count + 1))
    index=$((index + 1))
  done < "$history_file"
  [ "$count" -eq "$expected_count" ] || {
    k_error "Transaction history is incomplete: expected=$expected_count actual=$count"
    return 1
  }
}

k_record_transaction_history() {
  local records_file="$1"
  local history_file="$2"
  local line=""
  local phase=""
  local updated_at=""

  while IFS= read -r line; do
    [ -n "$line" ] || continue
    phase="${line#DEPLOYMENT_PHASE=}"
    phase="${phase%% *}"
    updated_at="${line#*DEPLOYMENT_PHASE_UPDATED_AT=}"
    updated_at="${updated_at%% *}"
    k_record "$records_file" phase_history "$phase" "$updated_at" || return 1
  done < "$history_file"
}

k_diagnostic_is_candidate_valid() {
  local diagnostic_file="$1"
  local candidate_sha="$2"
  local previous_release_id="$3"

  k_validate_diagnostic_artifact "$diagnostic_file" || return 1
  grep -Fq '"mutation_boundary_reached":true' "$diagnostic_file" || return 1
  grep -Fq "\"candidateSha\":\"$candidate_sha\"" "$diagnostic_file" || return 1
  grep -Fq "\"previousReleaseId\":\"$previous_release_id\"" "$diagnostic_file" || return 1
}

k_validate_diagnostic_artifact() {
  local diagnostic_file="$1"
  local line=""
  local total=0
  local max_bytes="${K_MAX_DIAGNOSTIC_BYTES:-65536}"

  [[ "$max_bytes" =~ ^[0-9]+$ ]] || {
    k_error 'K_MAX_DIAGNOSTIC_BYTES must be numeric'
    return 1
  }
  [ -s "$diagnostic_file" ] && [ ! -L "$diagnostic_file" ] || {
    k_error 'Diagnostic artifact is missing or symlinked'
    return 1
  }
  while IFS= read -r line || [ -n "$line" ]; do
    k_contains_secret_shape "$line" && {
      k_error 'Diagnostic artifact contains secret-shaped content'
      return 1
    }
    total=$((total + ${#line} + 1))
    [ "$total" -le "$max_bytes" ] || {
      k_error 'Diagnostic artifact exceeds its bounded size'
      return 1
    }
    [ "${#line}" -le "$K_HARNESS_MAX_RECORD_BYTES" ] || {
      k_error 'Diagnostic artifact contains an oversized line'
      return 1
    }
  done < "$diagnostic_file"
}

k_collect_diagnostic() {
  local diagnostic_file="${K_DIAGNOSTIC_OUTPUT_FILE:-$K_EVIDENCE_DIR/post-switch-diagnostic.json}"
  local state_file="$K_DEPLOY_ROOT/release-state/deployment-phase.env"
  local marker=""
  local candidate_status=1
  local candidate_script="$K_APP_DIR/scripts/production-deployment-diagnostic.sh"
  local fallback="${K_DIAGNOSTIC_STAGED_FALLBACK_FILE:-}"

  marker="$(k_read_file_value "$state_file" MUTATION_BOUNDARY_REACHED || true)"
  if [ "$marker" != 1 ]; then
    K_DIAGNOSTIC_PROVENANCE=not-required
    export K_DIAGNOSTIC_PROVENANCE
    k_info 'No mutation boundary reached; no post-switch diagnostic required'
    return 0
  fi
  case "$diagnostic_file" in
    "$K_EVIDENCE_DIR"|"$K_EVIDENCE_DIR"/*) ;;
    *) k_error 'Diagnostic output must remain inside the bounded evidence directory'; return 1 ;;
  esac
  [ ! -e "$diagnostic_file" ] || {
    k_error 'Diagnostic output already exists; refusing stale evidence reuse'
    return 1
  }
  if [ -f "$candidate_script" ] && [ ! -L "$candidate_script" ] && [ -x "$candidate_script" ] &&
    env -u GHCR_USERNAME -u GHCR_TOKEN -u PRODUCTION_RECOVERY_BUNDLE_B64 \
      PRODUCTION_DIAGNOSTIC_BASE_URL="$K_BASE_URL" PRODUCTION_DIAGNOSTIC_OUTPUT="$diagnostic_file" \
      CLASSROOMPATH_DEPLOY_ROOT="$K_DEPLOY_ROOT" bash "$candidate_script" >/dev/null 2>&1 &&
    k_diagnostic_is_candidate_valid "$diagnostic_file" "$K_CANDIDATE_SHA" "$K_PREVIOUS_RELEASE_ID"; then
    candidate_status=0
  fi
  if [ "$candidate_status" -ne 0 ]; then
    [ -x "$fallback" ] || { k_error 'Independent diagnostic fallback is unavailable'; return 1; }
    rm -f "$diagnostic_file"
    env -u GHCR_USERNAME -u GHCR_TOKEN -u PRODUCTION_RECOVERY_BUNDLE_B64 \
      bash "$fallback" "$state_file" "$diagnostic_file" >/dev/null 2>&1 || true
    k_validate_diagnostic_artifact "$diagnostic_file" || {
      k_error 'Diagnostic fallback produced invalid evidence'
      return 1
    }
    K_DIAGNOSTIC_PROVENANCE=fallback
  else
    K_DIAGNOSTIC_PROVENANCE=candidate
  fi
  K_DIAGNOSTIC_OUTPUT_FILE="$diagnostic_file"
  export K_DIAGNOSTIC_OUTPUT_FILE K_DIAGNOSTIC_PROVENANCE
  k_info "post-switch diagnostic provenance=$K_DIAGNOSTIC_PROVENANCE"
}

k_record() {
  local records_file="$1"
  local kind="$2"
  local name="$3"
  local value="$4"
  local line=""

  if k_contains_secret_shape "$value"; then
    k_error "Refusing secret-shaped evidence value for $name"
    return 1
  fi
  line="{\"schemaVersion\":$K_HARNESS_SCHEMA_VERSION,\"timestampUtc\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"kind\":\"$(k_json_escape "$kind")\",\"name\":\"$(k_json_escape "$name")\",\"value\":\"$(k_json_escape "${value:0:$K_HARNESS_MAX_RECORD_BYTES}")\"}"
  [ "${#line}" -le "$K_HARNESS_MAX_RECORD_BYTES" ] || { k_error "Evidence record is too large: $name"; return 1; }
  printf '%s\n' "$line" >> "$records_file"
}

k_build_evidence() {
  local records_file="$1"
  local output_dir="$2"
  local line=""
  local first=1
  local count=0
  local total=0
  local evidence_file="$output_dir/evidence.json"
  local summary_file="$output_dir/evidence-summary.md"
  local temp=""
  local archive_list=""
  local evidence_path=""
  local evidence_basename=""
  local extra_line_total=0

  K_EVIDENCE_DIR="${K_EVIDENCE_DIR:-$output_dir}"
  k_validate_configured_path K_EVIDENCE_DIR || return 1
  mkdir -p "$K_EVIDENCE_DIR"
  export K_EVIDENCE_DIR
  k_validate_evidence_path "$output_dir" 'Evidence output directory' || return 1

  [ -f "$records_file" ] || { k_error "Evidence records are missing: $records_file"; return 1; }
  mkdir -p "$output_dir"
  temp="$(mktemp "$evidence_file.tmp.XXXXXX")" || return 1
  {
    printf '{"schemaVersion":%s,"harnessContractVersion":%s,"records":[' \
      "$K_HARNESS_SCHEMA_VERSION" "$K_HARNESS_CONTRACT_VERSION"
    while IFS= read -r line || [ -n "$line" ]; do
      [ -n "$line" ] || continue
      k_contains_secret_shape "$line" && {
        rm -f "$temp"
        k_error 'Evidence contains secret-shaped content'
        return 1
      }
      [ "${#line}" -le "$K_HARNESS_MAX_RECORD_BYTES" ] || { rm -f "$temp"; return 1; }
      total=$((total + ${#line} + 1))
      [ "$total" -le "$K_HARNESS_MAX_EVIDENCE_BYTES" ] || { rm -f "$temp"; k_error 'Evidence exceeds bounded size'; return 1; }
      [ "$first" -eq 0 ] && printf ','
      printf '%s' "$line"
      first=0
      count=$((count + 1))
    done < "$records_file"
    printf ']}\n'
  } > "$temp" || return 1
  install -m 600 "$temp" "$evidence_file"
  rm -f "$temp"
  {
    printf '# Staging-equivalent K evidence\n\n'
    printf '%s\n' '- Generated from evidence.json records.'
    printf '%s\n\n' "- Record count: $count"
    printf '## Recorded values\n\n'
    sed -n 's/.*"name":"\([^"\\]*\)".*"value":"\([^"\\]*\)".*/- \1: \2/p' "$evidence_file"
  } > "$summary_file"
  archive_list="$(mktemp)" || return 1
  printf '%s\n' evidence.json evidence-summary.md > "$archive_list"
  for evidence_path in "$output_dir"/*.snapshot "$output_dir"/*.env "$output_dir"/*.json "$output_dir"/*.txt; do
    [ -f "$evidence_path" ] || continue
    evidence_basename="${evidence_path##*/}"
    case "$evidence_basename" in
      evidence.json|evidence-summary.md) continue ;;
      *secret*|*token*|*password*|*.key) rm -f "$archive_list"; k_error 'Evidence filename is secret-shaped'; return 1 ;;
    esac
    [ "${#evidence_basename}" -le 200 ] || { rm -f "$archive_list"; return 1; }
    extra_line_total=0
    while IFS= read -r line || [ -n "$line" ]; do
      k_contains_secret_shape "$line" && {
        rm -f "$archive_list"
        k_error "Evidence file contains secret-shaped content: $evidence_basename"
        return 1
      }
      [ "${#line}" -le "$K_HARNESS_MAX_RECORD_BYTES" ] || { rm -f "$archive_list"; return 1; }
      extra_line_total=$((extra_line_total + ${#line} + 1))
      [ "$extra_line_total" -le "$K_HARNESS_MAX_EVIDENCE_BYTES" ] || { rm -f "$archive_list"; k_error 'Evidence file exceeds bounded size'; return 1; }
    done < "$evidence_path"
    printf '%s\n' "$evidence_basename" >> "$archive_list"
  done
  tar -czf "$output_dir/evidence.tgz" -C "$output_dir" -T "$archive_list"
  rm -f "$archive_list"
  k_info "bounded evidence written to $output_dir"
}

k_record_phase_state() {
  local records_file="$1"
  local state_file="$K_DEPLOY_ROOT/release-state/deployment-phase.env"
  local phase=""
  local updated_at=""
  local boundary=""

  [ -f "$state_file" ] || return 1
  phase="$(k_read_required_file_value "$state_file" DEPLOYMENT_PHASE)" || return 1
  updated_at="$(k_read_required_file_value "$state_file" DEPLOYMENT_PHASE_UPDATED_AT)" || return 1
  boundary="$(k_read_required_file_value "$state_file" MUTATION_BOUNDARY_REACHED)" || return 1
  k_record "$records_file" phase "$phase" "$updated_at" || return 1
  k_record "$records_file" phase mutation_boundary_reached "$boundary" || return 1
  k_record "$records_file" pointer current "$(k_read_file_value "$state_file" CURRENT_RELEASE_ID || true)" || return 1
  k_record "$records_file" pointer previous "$(k_read_file_value "$state_file" PREVIOUS_RELEASE_ID || true)" || return 1
  k_record "$records_file" pointer candidate "$(k_read_file_value "$state_file" CANDIDATE_RELEASE_ID || true)" || return 1
}

k_initialize_rollback_phase_observations() {
  local observations_file="${K_ROLLBACK_PHASE_OBSERVATIONS_FILE:-$K_EVIDENCE_DIR/rollback-phase-observations.env}"

  k_validate_configured_path K_EVIDENCE_DIR || return 1
  case "$observations_file" in
    "$K_EVIDENCE_DIR"|"$K_EVIDENCE_DIR"/*) ;;
    *) k_error 'Rollback phase observations must remain in the bounded evidence directory'; return 1 ;;
  esac
  if [ -e "$observations_file" ]; then
    [ -f "$observations_file" ] && [ ! -L "$observations_file" ] && [ ! -s "$observations_file" ] || {
      k_error 'Existing rollback phase observations are not an empty regular file'
      return 1
    }
  else
    : > "$observations_file"
    chmod 600 "$observations_file"
  fi
  K_ROLLBACK_PHASE_OBSERVATIONS_FILE="$observations_file"
  export K_ROLLBACK_PHASE_OBSERVATIONS_FILE
}

k_observe_rollback_phases() {
  local rollback_pid="$1"
  local phase_file="$2"
  local observations_file="$3"
  local last_phase=""
  local phase=""
  local timestamp=""
  local poll_seconds="${K_ROLLBACK_PHASE_POLL_SECONDS:-0.1}"
  local rollback_started=0

  case "$poll_seconds" in
    ''|*[!0-9.]*|.*|*.*.*|0) return 1 ;;
  esac
  while kill -0 "$rollback_pid" 2>/dev/null; do
    phase="$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE || true)"
    case "$phase" in
      ROLLING_BACK|ROLLED_BACK)
        rollback_started=1
        ;;&
      FAILED)
        [ "$rollback_started" -eq 1 ] || continue
        ;;&
    esac
    case "$phase" in
      ROLLING_BACK|ROLLED_BACK|FAILED)
        if [ "$phase" != "$last_phase" ]; then
          timestamp="$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE_UPDATED_AT || true)"
          [ -n "$timestamp" ] || return 1
          printf 'OBSERVED_PHASE=%s OBSERVED_AT=%s\n' "$phase" "$timestamp" >> "$observations_file" || return 1
          last_phase="$phase"
        fi
        ;;
    esac
    sleep "$poll_seconds" || return 1
  done
  phase="$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE || true)"
  case "$phase" in
    ROLLING_BACK|ROLLED_BACK)
      rollback_started=1
      ;;&
    FAILED)
      [ "$rollback_started" -eq 1 ] || return 0
      ;;&
  esac
  case "$phase" in
    ROLLING_BACK|ROLLED_BACK|FAILED)
      if [ "$phase" != "$last_phase" ]; then
        timestamp="$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE_UPDATED_AT || true)"
        [ -n "$timestamp" ] || return 1
        printf 'OBSERVED_PHASE=%s OBSERVED_AT=%s\n' "$phase" "$timestamp" >> "$observations_file" || return 1
      fi
      ;;
  esac
}

k_validate_rollback_phase_observations() {
  local observations_file="$1"
  local require_success="${2:-0}"
  local line=""
  local phase=""
  local timestamp=""
  local previous_phase=""
  local count=0
  local rolling_back_count=0
  local rolled_back_count=0

  [ -f "$observations_file" ] && [ ! -L "$observations_file" ] || {
    k_error 'Rollback phase observations are missing'
    return 1
  }
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    [[ "$line" =~ ^OBSERVED_PHASE=([A-Z_]+)[[:space:]]OBSERVED_AT=([^[:space:]]+)$ ]] || {
      k_error 'Rollback phase observations contain an invalid record'
      return 1
    }
    phase="${line#OBSERVED_PHASE=}"
    phase="${phase%% *}"
    timestamp="${line##*OBSERVED_AT=}"
    [ -n "$timestamp" ] || return 1
    case "$phase" in
      ROLLING_BACK|ROLLED_BACK|FAILED) ;;
      *) k_error "Rollback phase observations contain an unexpected phase: $phase"; return 1 ;;
    esac
    [ "$phase" != "$previous_phase" ] || {
      k_error 'Rollback phase observations contain a duplicate consecutive phase'
      return 1
    }
    case "$phase" in
      ROLLING_BACK) rolling_back_count=$((rolling_back_count + 1)) ;;
      ROLLED_BACK) rolled_back_count=$((rolled_back_count + 1)) ;;
    esac
    previous_phase="$phase"
    count=$((count + 1))
  done < "$observations_file"
  [ "$rolling_back_count" -eq 1 ] || {
    k_error 'Rollback phase observation did not prove ROLLING_BACK'
    return 1
  }
  if [ "$require_success" = 1 ]; then
    [ "$rolled_back_count" -eq 1 ] && [ "$previous_phase" = ROLLED_BACK ] || {
      k_error 'Rollback phase observation did not prove the final ROLLED_BACK transition'
      return 1
    }
  else
    [ "$count" -ge 1 ] || return 1
  fi
}

k_record_rollback_phase_observations() {
  local records_file="$1"
  local observations_file="${K_ROLLBACK_PHASE_OBSERVATIONS_FILE:-$K_EVIDENCE_DIR/rollback-phase-observations.env}"
  local line=""
  local phase=""
  local timestamp=""

  while IFS= read -r line; do
    [ -n "$line" ] || continue
    phase="${line#OBSERVED_PHASE=}"
    phase="${phase%% *}"
    timestamp="${line##*OBSERVED_AT=}"
    k_record "$records_file" rollback_phase "$phase" "$timestamp" || return 1
  done < "$observations_file"
}
