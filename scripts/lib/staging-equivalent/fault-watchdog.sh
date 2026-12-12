#!/usr/bin/env bash
# shellcheck shell=bash

k_watchdog_select_candidate() {
  local phase_file="$1"
  local records_file="$2"
  local previous_gateway_id="$3"
  local expected_image="$4"
  local phase=""
  local id=""
  local project=""
  local service=""
  local image=""
  local name=""
  local status=""
  local candidate=""
  local count=0

  phase="$(k_read_required_file_value "$phase_file" DEPLOYMENT_PHASE)" || return 1
  [ "$phase" = ACTIVATED_UNVERIFIED ] || {
    k_error "Watchdog may act only at ACTIVATED_UNVERIFIED (observed $phase)"
    return 1
  }
  while IFS='|' read -r id project service image name status; do
    [ -n "$id" ] || continue
    [ "$project" = "$K_HARNESS_COMPOSE_PROJECT" ] || continue
    [ "$service" = gateway ] || continue
    [ "$id" != "$previous_gateway_id" ] || continue
    [ "$image" = "$expected_image" ] || continue
    [ "$status" = running ] || continue
    candidate="$id"
    count=$((count + 1))
  done < "$records_file"
  [ "$count" -eq 1 ] || {
    k_error "Watchdog could not identify exactly one distinct candidate gateway (count=$count)"
    return 1
  }
  printf '%s\n' "$candidate"
}

k_watchdog_attempt_is_prepared() {
  local phase_file="$1"
  local expected_transaction_id="$2"
  local expected_release_id="$3"
  local expected_candidate_sha="$4"
  local phase=""
  local boundary=""
  local current=""
  local previous=""

  [ -f "$phase_file" ] && [ ! -L "$phase_file" ] || return 1
  phase="$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE || true)"
  boundary="$(k_read_file_value "$phase_file" MUTATION_BOUNDARY_REACHED || true)"
  current="$(k_read_file_value "$phase_file" CURRENT_RELEASE_ID || true)"
  previous="$(k_read_file_value "$phase_file" PREVIOUS_RELEASE_ID || true)"
  [ "$phase" = PREPARED ] || return 1
  [ "$boundary" = 0 ] || return 1
  [ -n "$current" ] && [ "$current" = "$previous" ] && [ "$current" != "$expected_release_id" ] || return 1
  [ -z "${K_PREVIOUS_RELEASE_ID:-}" ] || [ "$current" = "$K_PREVIOUS_RELEASE_ID" ] || return 1
  [ "$(k_read_file_value "$phase_file" DEPLOYMENT_TRANSACTION_ID || true)" = "$expected_transaction_id" ] || return 1
  [ "$(k_read_file_value "$phase_file" CANDIDATE_RELEASE_ID || true)" = "$expected_release_id" ] || return 1
  [ "$(k_read_file_value "$phase_file" CANDIDATE_SHA || true)" = "$expected_candidate_sha" ] || return 1
}

k_watchdog_attempt_is_activated() {
  local phase_file="$1"
  local expected_transaction_id="$2"
  local expected_release_id="$3"
  local expected_candidate_sha="$4"
  local phase=""
  local current=""
  local previous=""

  [ -f "$phase_file" ] && [ ! -L "$phase_file" ] || return 1
  phase="$(k_read_file_value "$phase_file" DEPLOYMENT_PHASE || true)"
  current="$(k_read_file_value "$phase_file" CURRENT_RELEASE_ID || true)"
  previous="$(k_read_file_value "$phase_file" PREVIOUS_RELEASE_ID || true)"
  [ "$phase" = ACTIVATED_UNVERIFIED ] || return 1
  [ "$(k_read_file_value "$phase_file" MUTATION_BOUNDARY_REACHED || true)" = 1 ] || return 1
  [ -n "$current" ] && [ "$current" = "$previous" ] && [ "$current" != "$expected_release_id" ] || return 1
  [ -z "${K_PREVIOUS_RELEASE_ID:-}" ] || [ "$current" = "$K_PREVIOUS_RELEASE_ID" ] || return 1
  [ "$(k_read_file_value "$phase_file" DEPLOYMENT_TRANSACTION_ID || true)" = "$expected_transaction_id" ] || return 1
  [ "$(k_read_file_value "$phase_file" CANDIDATE_RELEASE_ID || true)" = "$expected_release_id" ] || return 1
  [ "$(k_read_file_value "$phase_file" CANDIDATE_SHA || true)" = "$expected_candidate_sha" ] || return 1
}

k_validate_fault_barrier_fence() {
  local ready_fifo="${K_FAULT_BARRIER_READY_FIFO:-}"
  local ack_fifo="${K_FAULT_BARRIER_ACK_FIFO:-}"
  local deploy_root_real=""
  local expected_authorization=""
  local fifo=""
  local mode=""

  [ "${K_FAULT_MODE:-}" = staging-equivalent-gateway-stop ] || {
    k_error 'K fault barrier mode is not authorized'
    return 1
  }
  [ "${K_ENVIRONMENT:-}" = staging-equivalent ] || return 1
  [ "${K_RUNTIME_ENVIRONMENT:-}" = staging-equivalent ] || return 1
  [ "${K_PRODUCTION_TARGET:-}" = false ] || return 1
  [ "${K_NORMAL_STAGING_ALLOWED:-}" = false ] || return 1
  [ "${K_COMPOSE_PROJECT:-}" = "$K_HARNESS_COMPOSE_PROJECT" ] || return 1
  [[ "${K_ENVIRONMENT_ID:-}" =~ ^[A-Za-z0-9._-]+$ ]] || return 1
  k_require_sha64 K_DEPLOY_ROOT_SHA256 "${K_DEPLOY_ROOT_SHA256:-}" || return 1
  k_require_transaction_id "${K_FAULT_TRANSACTION_ID:-}" || return 1
  [ -n "$ready_fifo" ] && [ "$ready_fifo" != "$ack_fifo" ] || return 1
  for fifo in "$ready_fifo" "$ack_fifo"; do
    [[ "$fifo" = /* ]] || return 1
    [ -p "$fifo" ] && [ ! -L "$fifo" ] || return 1
    mode="$(stat -c '%a' -- "$fifo" 2>/dev/null)" || return 1
    [ "$mode" = 600 ] || return 1
  done
  deploy_root_real="$(k_canonical_dir "$K_DEPLOY_ROOT")" || return 1
  [ "$(k_hash_text "$deploy_root_real")" = "$K_DEPLOY_ROOT_SHA256" ] || return 1
  expected_authorization="$(k_hash_text \
    "classroompath-k-fault-v1|$K_ENVIRONMENT_ID|$K_DEPLOY_ROOT_SHA256|$K_FAULT_TRANSACTION_ID")"
  [ "${K_FAULT_BARRIER_AUTHORIZATION:-}" = "$expected_authorization" ] || return 1
  case "${K_FAULT_BARRIER_TIMEOUT_SECONDS:-}" in
    ''|*[!0-9]*|0) return 1 ;;
  esac
}

k_initialize_fault_barrier() {
  local ready_fifo="$K_EVIDENCE_DIR/fault-injection-ready.fifo"
  local ack_fifo="$K_EVIDENCE_DIR/fault-injection-ack.fifo"
  local fifo=""

  k_validate_configured_path K_EVIDENCE_DIR || return 1
  mkdir -p "$K_EVIDENCE_DIR" || return 1
  for fifo in "$ready_fifo" "$ack_fifo"; do
    k_validate_evidence_path "$fifo" 'K fault barrier FIFO' || return 1
    [ ! -e "$fifo" ] && [ ! -L "$fifo" ] || {
      k_error 'K fault barrier refuses stale FIFO evidence'
      return 1
    }
    PATH="$K_EFFECTIVE_HOST_PATH" mkfifo "$fifo" || return 1
    chmod 600 "$fifo" || return 1
  done
  K_FAULT_MODE=staging-equivalent-gateway-stop
  K_FAULT_BARRIER_READY_FIFO="$ready_fifo"
  K_FAULT_BARRIER_ACK_FIFO="$ack_fifo"
  K_FAULT_BARRIER_TIMEOUT_SECONDS=120
  K_FAULT_BARRIER_AUTHORIZATION="$(k_hash_text \
    "classroompath-k-fault-v1|$K_ENVIRONMENT_ID|$K_DEPLOY_ROOT_SHA256|$K_TRANSACTION_ID")"
  K_FAULT_TRANSACTION_ID="$K_TRANSACTION_ID"
  export K_FAULT_MODE K_FAULT_BARRIER_READY_FIFO K_FAULT_BARRIER_ACK_FIFO
  export K_FAULT_BARRIER_TIMEOUT_SECONDS K_FAULT_BARRIER_AUTHORIZATION K_FAULT_TRANSACTION_ID
  k_validate_fault_barrier_fence
}

k_watchdog_act_once() {
  local phase_file="$1"
  local records_file="$2"
  local previous_gateway_id="$3"
  local expected_image="$4"
  local docker_bin="$5"
  local marker_file="$6"
  local expected_transaction_id="${7:-${K_TRANSACTION_ID:-}}"
  local expected_release_id="${8:-${K_C_RELEASE_ID:-}}"
  local expected_candidate_sha="${9:-${K_CANDIDATE_SHA:-}}"
  local candidate=""
  local name=""

  k_require_transaction_id "$expected_transaction_id" || return 1
  k_require_sha40 watchdog_candidate_sha "$expected_candidate_sha" || return 1
  [ -n "$expected_release_id" ] || { k_error 'Watchdog requires the current candidate release ID'; return 1; }
  [ ! -e "$marker_file" ] && [ ! -L "$marker_file" ] || {
    k_error 'Watchdog is one-shot and already acted'
    return 1
  }
  k_watchdog_attempt_is_activated "$phase_file" "$expected_transaction_id" "$expected_release_id" "$expected_candidate_sha" || {
    k_error 'Watchdog transaction window does not belong to the current attempt'
    return 1
  }
  candidate="$(k_watchdog_select_candidate "$phase_file" "$records_file" "$previous_gateway_id" "$expected_image")" || return 1
  [ "$candidate" != "$previous_gateway_id" ] || return 1
  name="$(awk -F'|' -v expected_id="$candidate" '$1 == expected_id { print $5; exit }' "$records_file")"
  name="${name#/}"
  [ "$name" = "${K_EXPECTED_GATEWAY_NAME:-classroompath-gateway}" ] || {
    k_error 'Watchdog candidate has an unexpected Compose container name'
    return 1
  }
  k_watchdog_attempt_is_activated "$phase_file" "$expected_transaction_id" "$expected_release_id" "$expected_candidate_sha" || {
    k_error 'Watchdog transaction window closed before stopping the candidate gateway'
    return 1
  }
  [ ! -e "$marker_file" ] && [ ! -L "$marker_file" ] || {
    k_error 'Watchdog marker appeared before the candidate stop'
    return 1
  }
  "$docker_bin" stop "$candidate" >/dev/null
  mkdir -p "$(dirname "$marker_file")"
  [ ! -e "$marker_file" ] && [ ! -L "$marker_file" ] || {
    k_error 'Watchdog marker appeared before evidence could be written'
    return 1
  }
  {
    printf 'FAULT_TARGET_CONTAINER_ID=%s\n' "$candidate"
    printf 'FAULT_PHASE=ACTIVATED_UNVERIFIED\n'
    printf 'FAULT_TRANSACTION_ID=%s\n' "$expected_transaction_id"
    printf 'FAULT_CANDIDATE_RELEASE_ID=%s\n' "$expected_release_id"
    printf 'FAULT_CANDIDATE_SHA=%s\n' "$expected_candidate_sha"
  } > "$marker_file"
}

k_watchdog_handshake_loop() {
  local expected_transaction_id="${1:-${K_TRANSACTION_ID:-}}"
  local expected_release_id="${2:-${K_C_RELEASE_ID:-}}"
  local expected_candidate_sha="${3:-${K_CANDIDATE_SHA:-}}"
  local phase_file="$K_DEPLOY_ROOT/release-state/deployment-phase.env"
  local records_file="${K_WATCHDOG_RECORDS_FILE:-$K_EVIDENCE_DIR/watchdog-containers.txt}"
  local marker_file="${K_FAULT_TARGET_FILE:-$K_EVIDENCE_DIR/fault-target.env}"
  local ready_fifo="${K_FAULT_BARRIER_READY_FIFO:-}"
  local ack_fifo="${K_FAULT_BARRIER_ACK_FIFO:-}"
  local timeout_seconds="${K_FAULT_BARRIER_TIMEOUT_SECONDS:-}"
  local request=""
  local id=""
  local metadata=""

  k_validate_fault_barrier_fence || return 1
  [ "$expected_transaction_id" = "$K_FAULT_TRANSACTION_ID" ] || return 1
  k_require_transaction_id "$expected_transaction_id" || return 1
  k_require_sha40 watchdog_candidate_sha "$expected_candidate_sha" || return 1
  [ -n "$expected_release_id" ] || return 1
  request="$(PATH="$K_EFFECTIVE_HOST_PATH" timeout "$timeout_seconds" bash -c \
    'IFS= read -r value < "$1" && printf "%s" "$value"' \
    k-fault-watchdog "$ready_fifo")" || {
    k_error 'K fault watchdog did not receive the forward handshake'
    return 1
  }
  [ "$request" = "$expected_transaction_id" ] || {
    k_error 'K fault watchdog handshake belongs to another transaction'
    return 1
  }
  k_watchdog_attempt_is_activated \
    "$phase_file" "$expected_transaction_id" "$expected_release_id" "$expected_candidate_sha" || {
    k_error 'K fault watchdog handshake did not identify ACTIVATED_UNVERIFIED'
    return 1
  }
  : > "$records_file"
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    metadata="$(PATH="$K_EFFECTIVE_HOST_PATH" docker inspect -f '{{.Id}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{.Config.Image}}|{{.Name}}|{{.State.Status}}' "$id")" || return 1
    printf '%s\n' "$metadata" >> "$records_file"
  done < <(PATH="$K_EFFECTIVE_HOST_PATH" docker ps -aq --filter "label=com.docker.compose.project=$K_COMPOSE_PROJECT" --filter 'label=com.docker.compose.service=gateway')
  k_watchdog_act_once \
    "$phase_file" "$records_file" "$K_BASELINE_GATEWAY_ID" "$K_C_GATEWAY_IMAGE" \
    "$(PATH="$K_EFFECTIVE_HOST_PATH" command -v docker)" "$marker_file" \
    "$expected_transaction_id" "$expected_release_id" "$expected_candidate_sha" || return 1
  PATH="$K_EFFECTIVE_HOST_PATH" timeout "$timeout_seconds" bash -c \
    'printf "%s\\n" "$1" > "$2"' \
    k-fault-watchdog "FAULT_INJECTED:$expected_transaction_id" "$ack_fifo"
}

k_watchdog_loop() {
  local expected_transaction_id="${1:-${K_TRANSACTION_ID:-}}"
  local expected_release_id="${2:-${K_C_RELEASE_ID:-}}"
  local expected_candidate_sha="${3:-${K_CANDIDATE_SHA:-}}"

  k_require_immutable_image K_C_GATEWAY_IMAGE "${K_C_GATEWAY_IMAGE:-}" || return 1
  k_require_transaction_id "$expected_transaction_id" || return 1
  k_require_sha40 watchdog_candidate_sha "$expected_candidate_sha" || return 1
  [ -n "$expected_release_id" ] || { k_error 'Watchdog requires the current candidate release ID'; return 1; }
  [ "${K_FAULT_MODE:-}" = staging-equivalent-gateway-stop ] || {
    k_error 'K fault watchdog requires the deterministic handshake mode'
    return 1
  }
  k_watchdog_handshake_loop "$expected_transaction_id" "$expected_release_id" "$expected_candidate_sha"
}

k_validate_fault_target_evidence() {
  local marker_file="${K_FAULT_TARGET_FILE:-$K_EVIDENCE_DIR/fault-target.env}"
  local records_file="${K_WATCHDOG_RECORDS_FILE:-$K_EVIDENCE_DIR/watchdog-containers.txt}"
  local target_id=""
  local target_phase=""
  local target_transaction_id=""
  local target_release_id=""
  local target_sha=""
  local matching_count=0

  [ -f "$marker_file" ] && [ ! -L "$marker_file" ] || {
    k_error 'Fault watchdog target evidence is missing or symlinked'
    return 1
  }
  target_id="$(k_read_required_file_value "$marker_file" FAULT_TARGET_CONTAINER_ID)" || return 1
  target_phase="$(k_read_required_file_value "$marker_file" FAULT_PHASE)" || return 1
  target_transaction_id="$(k_read_required_file_value "$marker_file" FAULT_TRANSACTION_ID)" || return 1
  target_release_id="$(k_read_required_file_value "$marker_file" FAULT_CANDIDATE_RELEASE_ID)" || return 1
  target_sha="$(k_read_required_file_value "$marker_file" FAULT_CANDIDATE_SHA)" || return 1
  [[ "$target_id" =~ ^[0-9a-f]{12,64}$ ]] || {
    k_error 'Fault target evidence does not contain a valid container ID'
    return 1
  }
  [ "$target_phase" = ACTIVATED_UNVERIFIED ] || {
    k_error 'Fault target evidence does not identify ACTIVATED_UNVERIFIED'
    return 1
  }
  k_require_transaction_id "$target_transaction_id" || return 1
  [ "$target_transaction_id" = "${K_TRANSACTION_ID:-}" ] || {
    k_error 'Fault target evidence belongs to another transaction attempt'
    return 1
  }
  [ "$target_release_id" = "${K_C_RELEASE_ID:-}" ] || {
    k_error 'Fault target evidence belongs to another candidate release'
    return 1
  }
  k_require_sha40 fault_target_candidate_sha "$target_sha" || return 1
  [ "$target_sha" = "${K_CANDIDATE_SHA:-}" ] || {
    k_error 'Fault target evidence belongs to another candidate SHA'
    return 1
  }
  [ "$target_id" != "${K_BASELINE_GATEWAY_ID:-}" ] || {
    k_error 'Fault target evidence points at the baseline gateway'
    return 1
  }
  [ -f "$records_file" ] && [ ! -L "$records_file" ] || {
    k_error 'Watchdog container inventory is missing or symlinked'
    return 1
  }
  k_require_immutable_image K_C_GATEWAY_IMAGE "${K_C_GATEWAY_IMAGE:-}" || return 1
  matching_count="$(awk -F'|' \
    -v expected_id="$target_id" \
    -v expected_project="$K_HARNESS_COMPOSE_PROJECT" \
    -v expected_image="$K_C_GATEWAY_IMAGE" \
    -v expected_name="${K_EXPECTED_GATEWAY_NAME:-classroompath-gateway}" '
      $1 == expected_id && $2 == expected_project && $3 == "gateway" &&
      $4 == expected_image && $6 == "running" {
        name = $5
        sub(/^\//, "", name)
        if (name == expected_name) count++
      }
      END { print count + 0 }
    ' "$records_file")" || return 1
  [ "$matching_count" -eq 1 ] || {
    k_error 'Fault target evidence does not match exactly one candidate gateway record'
    return 1
  }
  printf '%s\n' "$target_id"
}
