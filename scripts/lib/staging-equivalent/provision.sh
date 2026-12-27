#!/usr/bin/env bash
# shellcheck shell=bash

k_require_fresh_container_names() {
  local container_name=""
  local existing=""

  for container_name in \
    classroompath-gateway \
    classroompath-api \
    classroompath-spa \
    classroompath-openpath-windows-offline-installer-provision; do
    existing="$(PATH="$K_EFFECTIVE_HOST_PATH" docker ps -aq --filter "name=^/${container_name}$" 2>/dev/null)" || {
      k_error "Unable to prove that the fixed-name container is absent: $container_name"
      return 1
    }
    [ -z "$existing" ] || {
      k_error "Provisioning refuses an existing fixed-name container: $container_name"
      return 1
    }
  done
}

k_require_fresh_runtime_resources() {
  local volume_name=""

  k_require_fresh_container_names || return 1
  for volume_name in \
    "$K_EXPECTED_API_DATA_VOLUME" \
    "$K_EXPECTED_TEMPLATES_VOLUME" \
    "$K_EXPECTED_ARTIFACTS_VOLUME" \
    "${K_COMPOSE_PROJECT}_gateway-logs" \
    "${K_COMPOSE_PROJECT}_api-logs"; do
    if PATH="$K_EFFECTIVE_HOST_PATH" docker volume inspect "$volume_name" >/dev/null 2>&1; then
      k_error "Provisioning refuses an existing persistent volume without a durable P: $volume_name"
      return 1
    else
      local volume_listing=""
      volume_listing="$(PATH="$K_EFFECTIVE_HOST_PATH" docker volume ls -q --filter "name=$volume_name" 2>/dev/null)" || {
        k_error "Unable to prove that the persistent volume is absent: $volume_name"
        return 1
      }
      if printf '%s\n' "$volume_listing" | awk -v expected="$volume_name" '$0 == expected { found = 1 } END { exit(found ? 0 : 1) }'; then
        k_error "Provisioning refuses an existing persistent volume without a durable P: $volume_name"
        return 1
      fi
    fi
  done
  if PATH="$K_EFFECTIVE_HOST_PATH" docker network inspect "$K_EXPECTED_NETWORKS" >/dev/null 2>&1; then
    k_error "Provisioning refuses an existing production Compose network without a durable P: $K_EXPECTED_NETWORKS"
    return 1
  else
    local network_listing=""
    network_listing="$(PATH="$K_EFFECTIVE_HOST_PATH" docker network ls --format '{{.Name}}' --filter "name=$K_EXPECTED_NETWORKS" 2>/dev/null)" || {
      k_error "Unable to prove that the production Compose network is absent: $K_EXPECTED_NETWORKS"
      return 1
    }
    if printf '%s\n' "$network_listing" | awk -v expected="$K_EXPECTED_NETWORKS" '$0 == expected { found = 1 } END { exit(found ? 0 : 1) }'; then
      k_error "Provisioning refuses an existing production Compose network without a durable P: $K_EXPECTED_NETWORKS"
      return 1
    fi
  fi
}

k_provision_attempt_file() {
  printf '%s/release-state/provision-attempt.env\n' "$K_DEPLOY_ROOT"
}

k_provision_update_attempt() {
  local attempt_file=""
  local temp_file=""

  attempt_file="$(k_provision_attempt_file)" || return 1
  mkdir -p "$(dirname "$attempt_file")" || return 1
  temp_file="$(mktemp "$attempt_file.tmp.XXXXXX")" || return 1
  {
    printf 'PROVISION_ATTEMPT_ID=%s\n' "${K_PROVISION_ATTEMPT_ID:-}"
    printf 'PROVISION_STATUS=%s\n' "${K_PROVISION_ATTEMPT_STATUS:-PREPARING}"
    printf 'PROVISION_OWNERSHIP_CONFIRMED=%s\n' "${K_PROVISION_OWNERSHIP_CONFIRMED:-false}"
    printf 'PROVISION_RESOURCES_ABSENT_BEFORE=%s\n' "${K_PROVISION_RESOURCES_ABSENT_BEFORE:-false}"
    printf 'PROVISION_RELEASE_ID=%s\n' "${K_P_RELEASE_ID:-}"
    printf 'PROVISION_COMPOSE_PROJECT=%s\n' "$K_COMPOSE_PROJECT"
    printf 'PROVISION_NETWORK_NAME=%s\n' "${K_EXPECTED_NETWORKS:-}"
    printf 'PROVISION_GATEWAY_NAME=%s\n' "${K_EXPECTED_GATEWAY_NAME:-classroompath-gateway}"
    printf 'PROVISION_API_NAME=%s\n' "${K_EXPECTED_API_NAME:-classroompath-api}"
    printf 'PROVISION_SPA_NAME=%s\n' "${K_EXPECTED_SPA_NAME:-classroompath-spa}"
    printf 'PROVISION_PROVISION_NAME=%s\n' "${K_EXPECTED_PROVISION_NAME:-classroompath-openpath-windows-offline-installer-provision}"
    printf 'PROVISION_API_DATA_VOLUME=%s\n' "${K_EXPECTED_API_DATA_VOLUME:-}"
    printf 'PROVISION_TEMPLATES_VOLUME=%s\n' "${K_EXPECTED_TEMPLATES_VOLUME:-}"
    printf 'PROVISION_ARTIFACTS_VOLUME=%s\n' "${K_EXPECTED_ARTIFACTS_VOLUME:-}"
    printf 'PROVISION_GATEWAY_ID=%s\n' "${K_PROVISION_GATEWAY_ID:-}"
    printf 'PROVISION_API_ID=%s\n' "${K_PROVISION_API_ID:-}"
    printf 'PROVISION_SPA_ID=%s\n' "${K_PROVISION_SPA_ID:-}"
    printf 'PROVISION_PROVISION_ID=%s\n' "${K_PROVISION_PROVISION_ID:-}"
    printf 'PROVISION_NETWORK_ID=%s\n' "${K_PROVISION_NETWORK_ID:-}"
  } > "$temp_file" || {
    rm -f "$temp_file"
    return 1
  }
  install -m 600 "$temp_file" "$attempt_file" || {
    rm -f "$temp_file"
    return 1
  }
  rm -f "$temp_file"
}

k_provision_begin_attempt() {
  K_PROVISION_ATTEMPT_ID="$(k_generate_transaction_id)" || return 1
  k_require_transaction_id "$K_PROVISION_ATTEMPT_ID" || return 1
  K_PROVISION_ATTEMPT_STATUS=PREPARING
  K_PROVISION_OWNERSHIP_CONFIRMED=true
  K_PROVISION_RESOURCES_ABSENT_BEFORE=true
  K_PROVISION_GATEWAY_ID=""
  K_PROVISION_API_ID=""
  K_PROVISION_SPA_ID=""
  K_PROVISION_PROVISION_ID=""
  K_PROVISION_NETWORK_ID=""
  export K_PROVISION_ATTEMPT_ID K_PROVISION_ATTEMPT_STATUS K_PROVISION_OWNERSHIP_CONFIRMED K_PROVISION_RESOURCES_ABSENT_BEFORE
  export K_PROVISION_GATEWAY_ID K_PROVISION_API_ID K_PROVISION_SPA_ID K_PROVISION_PROVISION_ID K_PROVISION_NETWORK_ID
  k_provision_update_attempt
}

k_provision_load_attempt() {
  local attempt_file=""

  attempt_file="$(k_provision_attempt_file)" || return 1
  [ -f "$attempt_file" ] && [ ! -L "$attempt_file" ] || return 1
  K_PROVISION_ATTEMPT_ID="$(k_read_required_file_value "$attempt_file" PROVISION_ATTEMPT_ID)" || return 1
  K_PROVISION_ATTEMPT_STATUS="$(k_read_required_file_value "$attempt_file" PROVISION_STATUS)" || return 1
  K_PROVISION_OWNERSHIP_CONFIRMED="$(k_read_required_file_value "$attempt_file" PROVISION_OWNERSHIP_CONFIRMED)" || return 1
  K_PROVISION_RESOURCES_ABSENT_BEFORE="$(k_read_required_file_value "$attempt_file" PROVISION_RESOURCES_ABSENT_BEFORE)" || return 1
  local provision_release_id=""
  k_require_transaction_id "$K_PROVISION_ATTEMPT_ID" || return 1
  [ "$(k_read_required_file_value "$attempt_file" PROVISION_COMPOSE_PROJECT)" = "$K_COMPOSE_PROJECT" ] || return 1
  [ "$K_PROVISION_RESOURCES_ABSENT_BEFORE" = true ] || return 1
  provision_release_id="$(k_read_required_file_value "$attempt_file" PROVISION_RELEASE_ID)"
  [ -z "${K_P_RELEASE_ID:-}" ] || [ "$provision_release_id" = "$K_P_RELEASE_ID" ] || return 1
  K_EXPECTED_NETWORKS="$(k_read_required_file_value "$attempt_file" PROVISION_NETWORK_NAME)"
  K_EXPECTED_GATEWAY_NAME="$(k_read_required_file_value "$attempt_file" PROVISION_GATEWAY_NAME)"
  K_EXPECTED_API_NAME="$(k_read_required_file_value "$attempt_file" PROVISION_API_NAME)"
  K_EXPECTED_SPA_NAME="$(k_read_required_file_value "$attempt_file" PROVISION_SPA_NAME)"
  K_EXPECTED_PROVISION_NAME="$(k_read_required_file_value "$attempt_file" PROVISION_PROVISION_NAME)"
  K_EXPECTED_API_DATA_VOLUME="$(k_read_required_file_value "$attempt_file" PROVISION_API_DATA_VOLUME)"
  K_EXPECTED_TEMPLATES_VOLUME="$(k_read_required_file_value "$attempt_file" PROVISION_TEMPLATES_VOLUME)"
  K_EXPECTED_ARTIFACTS_VOLUME="$(k_read_required_file_value "$attempt_file" PROVISION_ARTIFACTS_VOLUME)"
  [ "$K_EXPECTED_NETWORKS" = "${K_COMPOSE_PROJECT}_openpath_default" ] || return 1
  [ "$K_EXPECTED_API_DATA_VOLUME" = "${K_COMPOSE_PROJECT}_api-data" ] || return 1
  [ "$K_EXPECTED_TEMPLATES_VOLUME" = "${K_COMPOSE_PROJECT}_windows_offline_installer_templates" ] || return 1
  [ "$K_EXPECTED_ARTIFACTS_VOLUME" = "${K_COMPOSE_PROJECT}_windows_offline_installer_artifacts" ] || return 1
  [ "$K_EXPECTED_GATEWAY_NAME" = classroompath-gateway ] || return 1
  [ "$K_EXPECTED_API_NAME" = classroompath-api ] || return 1
  [ "$K_EXPECTED_SPA_NAME" = classroompath-spa ] || return 1
  [ "$K_EXPECTED_PROVISION_NAME" = classroompath-openpath-windows-offline-installer-provision ] || return 1
  export K_EXPECTED_NETWORKS K_EXPECTED_GATEWAY_NAME K_EXPECTED_API_NAME K_EXPECTED_SPA_NAME K_EXPECTED_PROVISION_NAME
  export K_EXPECTED_API_DATA_VOLUME K_EXPECTED_TEMPLATES_VOLUME K_EXPECTED_ARTIFACTS_VOLUME
  export K_PROVISION_ATTEMPT_ID K_PROVISION_ATTEMPT_STATUS K_PROVISION_OWNERSHIP_CONFIRMED K_PROVISION_RESOURCES_ABSENT_BEFORE
  K_PROVISION_GATEWAY_ID="$(k_read_file_value "$attempt_file" PROVISION_GATEWAY_ID || true)"
  K_PROVISION_API_ID="$(k_read_file_value "$attempt_file" PROVISION_API_ID || true)"
  K_PROVISION_SPA_ID="$(k_read_file_value "$attempt_file" PROVISION_SPA_ID || true)"
  K_PROVISION_PROVISION_ID="$(k_read_file_value "$attempt_file" PROVISION_PROVISION_ID || true)"
  K_PROVISION_NETWORK_ID="$(k_read_file_value "$attempt_file" PROVISION_NETWORK_ID || true)"
  export K_PROVISION_GATEWAY_ID K_PROVISION_API_ID K_PROVISION_SPA_ID K_PROVISION_PROVISION_ID K_PROVISION_NETWORK_ID
}

k_provision_container_metadata() {
  local container_id="$1"

  PATH="$K_EFFECTIVE_HOST_PATH" docker inspect -f '{{.Id}}|{{.Name}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}' "$container_id"
}

k_provision_container_id_for_exact_name() {
  local container_name="$1"
  local ids=""
  local id_count=0
  local id=""
  local metadata=""
  local actual_id=""
  local actual_name=""

  ids="$(PATH="$K_EFFECTIVE_HOST_PATH" docker ps -aq --filter "name=^/${container_name}$")" || return 1
  id_count="$(printf '%s\n' "$ids" | awk 'NF { count += 1 } END { print count + 0 }')"
  [ "$id_count" -le 1 ] || return 1
  [ "$id_count" -eq 1 ] || return 0
  id="$(printf '%s\n' "$ids" | awk 'NF { print; exit }')"
  metadata="$(k_provision_container_metadata "$id")" || return 1
  IFS='|' read -r actual_id actual_name _ _ <<< "$metadata"
  actual_name="${actual_name#/}"
  [ -n "$actual_id" ] || return 1
  [ "$actual_name" = "$container_name" ] || return 1
  printf '%s\n' "$actual_id"
}

k_provision_container_id_for_name() {
  local container_name="$1"
  local service="$2"
  local metadata=""
  local id=""
  local actual_name=""
  local project=""
  local actual_service=""

  id="$(k_provision_container_id_for_exact_name "$container_name")" || return 1
  [ -n "$id" ] || return 1
  metadata="$(k_provision_container_metadata "$id" 2>/dev/null)" || return 1
  IFS='|' read -r id actual_name project actual_service <<< "$metadata"
  actual_name="${actual_name#/}"
  [ "$project" = "$K_COMPOSE_PROJECT" ] || return 1
  [ "$actual_service" = "$service" ] || return 1
  [ "$actual_name" = "$container_name" ] || return 1
  [ -n "$id" ] || return 1
  printf '%s\n' "$id"
}

k_provision_record_runtime_resources() {
  local network_metadata=""
  local network_id=""
  local network_project=""
  local complete=1

  K_PROVISION_GATEWAY_ID="$(k_provision_container_id_for_name "${K_EXPECTED_GATEWAY_NAME:-classroompath-gateway}" gateway 2>/dev/null || true)"
  K_PROVISION_API_ID="$(k_provision_container_id_for_name "${K_EXPECTED_API_NAME:-classroompath-api}" api 2>/dev/null || true)"
  K_PROVISION_SPA_ID="$(k_provision_container_id_for_name "${K_EXPECTED_SPA_NAME:-classroompath-spa}" spa 2>/dev/null || true)"
  K_PROVISION_PROVISION_ID="$(k_provision_container_id_for_name "${K_EXPECTED_PROVISION_NAME:-classroompath-openpath-windows-offline-installer-provision}" windows-offline-installer-provision 2>/dev/null || true)"
  network_metadata="$(PATH="$K_EFFECTIVE_HOST_PATH" docker network inspect -f '{{.Id}}|{{.Name}}|{{index .Labels "com.docker.compose.project"}}' "$K_EXPECTED_NETWORKS" 2>/dev/null || true)"
  IFS='|' read -r network_id _ network_project <<< "$network_metadata"
  [ "$network_project" = "$K_COMPOSE_PROJECT" ] || complete=0
  [ -n "$network_id" ] || complete=0
  K_PROVISION_NETWORK_ID="$network_id"
  K_PROVISION_ATTEMPT_STATUS=RUNTIME_CREATED
  export K_PROVISION_GATEWAY_ID K_PROVISION_API_ID K_PROVISION_SPA_ID K_PROVISION_PROVISION_ID K_PROVISION_NETWORK_ID K_PROVISION_ATTEMPT_STATUS
  k_provision_update_attempt || return 1
  [ -n "$K_PROVISION_GATEWAY_ID" ] || complete=0
  [ -n "$K_PROVISION_API_ID" ] || complete=0
  [ -n "$K_PROVISION_SPA_ID" ] || complete=0
  [ -n "$K_PROVISION_PROVISION_ID" ] || complete=0
  [ "$complete" -eq 1 ]
}

k_provision_verify_container_owner() {
  local container_id="$1"
  local expected_name="$2"
  local expected_service="$3"
  local metadata=""
  local actual_id=""
  local actual_name=""
  local project=""
  local service=""

  metadata="$(k_provision_container_metadata "$container_id")" || return 1
  IFS='|' read -r actual_id actual_name project service <<< "$metadata"
  actual_name="${actual_name#/}"
  [ "$actual_id" = "$container_id" ] || return 1
  [ "$actual_name" = "$expected_name" ] || return 1
  [ "$project" = "$K_COMPOSE_PROJECT" ] || return 1
  [ "$service" = "$expected_service" ]
}

k_provision_verify_volume_owner() {
  local volume_name="$1"
  local expected_key="$2"
  local metadata=""
  local actual_name=""
  local project=""
  local compose_key=""

  metadata="$(PATH="$K_EFFECTIVE_HOST_PATH" docker volume inspect -f '{{.Name}}|{{index .Labels "com.docker.compose.project"}}|{{index .Labels "com.docker.compose.volume"}}' "$volume_name")" || return 1
  IFS='|' read -r actual_name project compose_key <<< "$metadata"
  [ "$actual_name" = "$volume_name" ] || return 1
  [ "$project" = "$K_COMPOSE_PROJECT" ] || return 1
  [ "$compose_key" = "$expected_key" ]
}

k_provision_verify_network_owner() {
  local network_id="$1"
  local metadata=""
  local actual_id=""
  local actual_name=""
  local project=""

  metadata="$(PATH="$K_EFFECTIVE_HOST_PATH" docker network inspect -f '{{.Id}}|{{.Name}}|{{index .Labels "com.docker.compose.project"}}' "$network_id")" || return 1
  IFS='|' read -r actual_id actual_name project <<< "$metadata"
  [ "$actual_id" = "$network_id" ] || return 1
  [ "$actual_name" = "$K_EXPECTED_NETWORKS" ] || return 1
  [ "$project" = "$K_COMPOSE_PROJECT" ]
}

k_provision_cleanup_attempt() {
  local status=""
  local current=""
  local cleanup_failed=0
  local resource=""
  local volume=""
  local id=""
  local expected_name=""
  local expected_service=""
  local current_id=""
  local volume_name=""
  local expected_key=""
  local network_metadata=""
  local volume_listing=""
  local network_listing=""
  local network_id=""

  k_provision_load_attempt || return 1
  current="$(tr -d '\r\n' < "$K_DEPLOY_ROOT/release-state/current" 2>/dev/null || true)"
  [ -z "$current" ] || {
    k_error 'Provisioning cleanup refuses to remove resources after current became authoritative'
    K_PROVISION_ATTEMPT_STATUS=CLEANUP_BLOCKED
    k_provision_update_attempt || true
    return 1
  }
  status="$K_PROVISION_ATTEMPT_STATUS"
  case "$status" in
    CLEANED) return 0 ;;
    ACTIVE)
      k_error 'Provisioning attempt is marked active without an authoritative current pointer'
      return 1
      ;;
    PREPARING|RUNTIME_CREATED|CLEANUP_FAILED) ;;
    *) k_error "Provisioning cleanup refuses unknown attempt status: $status"; return 1 ;;
  esac
  [ "$K_PROVISION_OWNERSHIP_CONFIRMED" = true ] || {
    k_error 'Provisioning cleanup lacks an ownership proof for the attempt resources'
    return 1
  }
  [ "$K_PROVISION_RESOURCES_ABSENT_BEFORE" = true ] || {
    k_error 'Provisioning cleanup lacks proof that resource names were absent before this attempt'
    return 1
  }

  for resource in \
    "${K_PROVISION_GATEWAY_ID:-}|${K_EXPECTED_GATEWAY_NAME:-classroompath-gateway}|gateway" \
    "${K_PROVISION_API_ID:-}|${K_EXPECTED_API_NAME:-classroompath-api}|api" \
    "${K_PROVISION_SPA_ID:-}|${K_EXPECTED_SPA_NAME:-classroompath-spa}|spa" \
    "${K_PROVISION_PROVISION_ID:-}|${K_EXPECTED_PROVISION_NAME:-classroompath-openpath-windows-offline-installer-provision}|windows-offline-installer-provision"; do
    IFS='|' read -r id expected_name expected_service <<< "$resource"
    if [ -n "$id" ] && PATH="$K_EFFECTIVE_HOST_PATH" docker inspect "$id" >/dev/null 2>&1; then
      if ! k_provision_verify_container_owner "$id" "$expected_name" "$expected_service" ||
        ! PATH="$K_EFFECTIVE_HOST_PATH" docker rm -f "$id" >/dev/null; then
        cleanup_failed=1
      fi
      continue
    fi
    current_id="$(k_provision_container_id_for_exact_name "$expected_name" 2>/dev/null)" || {
      cleanup_failed=1
      continue
    }
    if [ -z "$id" ]; then
      [ -z "$current_id" ] || cleanup_failed=1
      continue
    fi
    if [ -n "$id" ] && [ -n "$current_id" ] && [ "$id" != "$current_id" ]; then
      cleanup_failed=1
      continue
    fi
    if [ -n "$current_id" ] &&
      { ! k_provision_verify_container_owner "$current_id" "$expected_name" "$expected_service" ||
        ! PATH="$K_EFFECTIVE_HOST_PATH" docker rm -f "$current_id" >/dev/null; }; then
      cleanup_failed=1
    fi
  done

  for volume in \
    "${K_EXPECTED_API_DATA_VOLUME:-}|api-data" \
    "${K_EXPECTED_TEMPLATES_VOLUME:-}|windows_offline_installer_templates" \
    "${K_EXPECTED_ARTIFACTS_VOLUME:-}|windows_offline_installer_artifacts" \
    "${K_COMPOSE_PROJECT}_gateway-logs|gateway-logs" \
    "${K_COMPOSE_PROJECT}_api-logs|api-logs"; do
    IFS='|' read -r volume_name expected_key <<< "$volume"
    [ -n "$volume_name" ] || { cleanup_failed=1; continue; }
    if PATH="$K_EFFECTIVE_HOST_PATH" docker volume inspect "$volume_name" >/dev/null 2>&1; then
      if ! k_provision_verify_volume_owner "$volume_name" "$expected_key" ||
        ! PATH="$K_EFFECTIVE_HOST_PATH" docker volume rm "$volume_name" >/dev/null; then
        cleanup_failed=1
      fi
    else
      volume_listing="$(PATH="$K_EFFECTIVE_HOST_PATH" docker volume ls -q --filter "name=$volume_name" 2>/dev/null)" || {
        cleanup_failed=1
        continue
      }
      if printf '%s\n' "$volume_listing" | awk -v expected="$volume_name" '$0 == expected { found = 1 } END { exit(found ? 0 : 1) }'; then
        # Inspect failed but the exact name still exists; do not guess ownership.
        cleanup_failed=1
      fi
    fi
  done

  if [ -n "${K_PROVISION_NETWORK_ID:-}" ]; then
    if ! k_provision_verify_network_owner "$K_PROVISION_NETWORK_ID" ||
      ! PATH="$K_EFFECTIVE_HOST_PATH" docker network rm "$K_PROVISION_NETWORK_ID" >/dev/null; then
      cleanup_failed=1
    fi
  else
    if network_metadata="$(PATH="$K_EFFECTIVE_HOST_PATH" docker network inspect -f '{{.Id}}|{{.Name}}|{{index .Labels "com.docker.compose.project"}}' "$K_EXPECTED_NETWORKS" 2>/dev/null)"; then
      if [ -n "$network_metadata" ]; then
        # Without the network ID persisted by this attempt, a matching name is
        # not enough to prove ownership. Leave it in place and make the attempt
        # retryable instead of deleting a resource created by another actor.
        cleanup_failed=1
      fi
    else
      network_listing="$(PATH="$K_EFFECTIVE_HOST_PATH" docker network ls --format '{{.Name}}' --filter "name=$K_EXPECTED_NETWORKS" 2>/dev/null)" || {
        cleanup_failed=1
        network_listing=""
      }
      if printf '%s\n' "$network_listing" | awk -v expected="$K_EXPECTED_NETWORKS" '$0 == expected { found = 1 } END { exit(found ? 0 : 1) }'; then
        cleanup_failed=1
      fi
    fi
  fi

  if [ "$cleanup_failed" -ne 0 ]; then
    K_PROVISION_ATTEMPT_STATUS=CLEANUP_FAILED
    k_provision_update_attempt || true
    k_error 'Provisioning cleanup did not prove removal of every attempt-owned resource'
    return 1
  fi
  K_PROVISION_ATTEMPT_STATUS=CLEANED
  k_provision_update_attempt
}

k_provision_reconcile_attempt() {
  local attempt_file=""
  local status=""
  local current=""

  attempt_file="$(k_provision_attempt_file)" || return 1
  [ -e "$attempt_file" ] || return 0
  k_provision_load_attempt || {
    k_error 'Provisioning attempt marker is unreadable; refusing to guess ownership'
    return 1
  }
  status="$K_PROVISION_ATTEMPT_STATUS"
  current="$(tr -d '\r\n' < "$K_DEPLOY_ROOT/release-state/current" 2>/dev/null || true)"
  case "$status" in
    ACTIVE)
      [ "$current" = "${K_P_RELEASE_ID:-}" ] || {
        k_error 'Active provisioning attempt does not match authoritative P'
        return 1
      }
      ;;
    CLEANED)
      [ -z "$current" ] || { k_error 'Cleaned provisioning attempt contradicts current pointer'; return 1; }
      ;;
    PREPARING|RUNTIME_CREATED|CLEANUP_FAILED)
      if [ "$current" = "${K_P_RELEASE_ID:-}" ] && [ -n "$current" ]; then
        # Activation is the authority.  If writing the attempt marker failed
        # immediately after activation, retain the live P and repair only the
        # secondary marker on the next invocation.
        K_PROVISION_ATTEMPT_STATUS=ACTIVE
        k_provision_update_attempt || return 1
        return 0
      fi
      [ -z "$current" ] || { k_error 'Incomplete provisioning attempt conflicts with an authoritative current pointer'; return 1; }
      k_provision_cleanup_attempt || return 1
      ;;
    CLEANUP_BLOCKED)
      if [ "$current" = "${K_P_RELEASE_ID:-}" ] && [ -n "$current" ]; then
        # A failed activation write may have published current=P before the
        # secondary attempt marker recorded the failure. Authority wins; do
        # not remove the now-live P resources on the next retry.
        K_PROVISION_ATTEMPT_STATUS=ACTIVE
        k_provision_update_attempt || return 1
        return 0
      fi
      [ -z "$current" ] || { k_error 'Blocked provisioning attempt conflicts with an authoritative current pointer'; return 1; }
      k_provision_cleanup_attempt || return 1
      ;;
    *) k_error "Unknown provisioning attempt status: $status"; return 1 ;;
  esac
}

k_provision_p() (
  local state_dir="$K_DEPLOY_ROOT/release-state"
  local app_dir="${K_APP_DIR:-$K_DEPLOY_ROOT/app}"
  local runtime_dir=""
  local current=""
  local compose_file="$app_dir/docker/docker-compose.yml"
  local env_file="$app_dir/config/.env"
  local pre_activation=""
  local post_activation=""
  local previous_requirement="${K_ATTESTATION_DURABLE_STATE_REQUIRED:-1}"
  local provision_status=0

  K_PROVISION_ATTEMPT_CREATED=0
  K_PROVISION_ACTIVATED=0
  trap 'provision_status=$?; if [ "${K_PROVISION_ATTEMPT_CREATED:-0}" = 1 ] && [ "${K_PROVISION_ACTIVATED:-0}" != 1 ]; then k_provision_record_runtime_resources || true; k_provision_cleanup_attempt || true; fi; exit "$provision_status"' EXIT

  k_require_mutation_confirmation || return 1
  K_APP_DIR="$app_dir"
  K_EVIDENCE_DIR="${K_EVIDENCE_DIR:-$K_DEPLOY_ROOT/k-evidence}"
  export K_APP_DIR K_EVIDENCE_DIR
  mkdir -p "$K_EVIDENCE_DIR"
  runtime_dir="$K_EVIDENCE_DIR/p-verifier"
  pre_activation="$K_EVIDENCE_DIR/p-pre-activation.snapshot"
  post_activation="$K_EVIDENCE_DIR/p-post-activation.snapshot"
  k_validate_host_contract || return 1
  k_validate_release_inputs P || return 1
  k_validate_app_path "$app_dir" || return 1
  k_provision_reconcile_attempt || return 1
  current="$(tr -d '\r\n' < "$state_dir/current" 2>/dev/null || true)"
  if [ -n "$current" ]; then
    [ "$current" = "$K_P_RELEASE_ID" ] || { k_error 'Provisioning refuses contradictory current state'; return 1; }
    [ -e "$app_dir/.git" ] || { k_error 'Current P state has no application checkout'; return 1; }
    k_require_clean_worktree || return 1
    [ "$(git -C "$app_dir" rev-parse HEAD)" = "$K_P_APP_SHA" ] || {
      k_error 'Current P state is served by a different application checkout'
      return 1
    }
    [ "$(git -C "$app_dir" rev-parse HEAD:upstream/openpath)" = "$K_P_OPENPATH_SHA" ] || {
      k_error 'Current P state has a different OpenPath gitlink'
      return 1
    }
  else
    [ -z "$(PATH="$K_EFFECTIVE_HOST_PATH" docker ps -aq --filter "label=com.docker.compose.project=$K_COMPOSE_PROJECT" 2>/dev/null)" ] || {
      k_error 'Provisioning refuses existing containers without durable current state'
      return 1
    }
    if [ -e "$state_dir/current" ] || [ -e "$state_dir/previous" ] ||
      [ -e "$state_dir/deployment-phase.env" ]; then
      k_error 'Provisioning refuses partial release state without a durable current P'
      return 1
    fi
    k_checkout_exact_release "$app_dir" "$K_P_APP_SHA" "${K_REPOSITORY_URL:-}" "$K_P_OPENPATH_SHA" || return 1
  fi
  [ "$K_GATEWAY_DOWNLOAD_HOST_ROOT" = /srv/classroompath/downloads ] || {
    k_error 'Provisioning requires the production gateway bind-mount path'
    return 1
  }
  [ -e "$K_GATEWAY_DOWNLOAD_HOST_ROOT" ] || mkdir -p "$K_GATEWAY_DOWNLOAD_HOST_ROOT"
  k_set_topology_expectations || return 1
  k_validate_topology_config || return 1
  if [ -z "$current" ]; then
    k_require_fresh_runtime_resources || return 1
  fi
  if [ -z "$current" ]; then
    k_provision_begin_attempt || return 1
    K_PROVISION_ATTEMPT_CREATED=1
  fi
  k_validate_firefox_release_root || return 1
  k_verify_bundle_in_verifier P "$runtime_dir" || return 1
  k_set_attestation_expectations P || return 1
  [ -f "$compose_file" ] || { k_error "Production Compose file is missing: $compose_file"; return 1; }
  if [ -n "$current" ]; then
    k_collect_snapshot "$K_EVIDENCE_DIR/p-existing.snapshot" || return 1
    k_validate_attestation "$K_EVIDENCE_DIR/p-existing.snapshot" || return 1
    K_PROVISION_ACTIVATED=1
    k_info 'P is already provisioned and K0-valid'
    return 0
  fi
  k_validate_runtime_secrets_path "$app_dir" || return 1
  k_load_runtime_secrets || return 1
  mkdir -p "$(dirname "$env_file")"
  install -m 600 "$K_RUNTIME_SECRETS_FILE" "$env_file"
  k_apply_runtime_projection "$K_P_VERIFIER_RUNTIME_FILE" "$env_file" || return 1
  k_validate_compose_resolved_images P "$compose_file" "$env_file" || return 1
  k_source_common_helper || return 1
  [ -f "$K_HARNESS_DIR/lib/deploy-container-platform.sh" ] || return 1
  # shellcheck source=lib/deploy-container-platform.sh
  source "$K_HARNESS_DIR/lib/deploy-container-platform.sh"
  configure_deploy_container_platform "${K_CONTAINER_PLATFORM:-linux/amd64}" || return 1
  verify_deploy_container_platform || return 1
  K_P_MIGRATIONS_IMAGE="${K_P_MIGRATIONS_IMAGE:-${CLASSROOMPATH_MIGRATIONS_IMAGE:-}}"
  k_require_immutable_image K_P_MIGRATIONS_IMAGE "$K_P_MIGRATIONS_IMAGE" || return 1
  export K_P_MIGRATIONS_IMAGE
  export COMPOSE_PROJECT_NAME="$K_COMPOSE_PROJECT"
  k_prepare_openpath_assets || return 1
  PATH="$K_EFFECTIVE_HOST_PATH" docker compose --env-file "$env_file" -p "$K_COMPOSE_PROJECT" -f "$compose_file" pull gateway api windows-offline-installer-provision spa || return 1
  PATH="$K_EFFECTIVE_HOST_PATH" bash "$app_dir/scripts/run-migrations-docker.sh" --cp --openpath --app-dir "$app_dir" --env-file "$env_file" --runner-image "$K_P_MIGRATIONS_IMAGE" || return 1
  PATH="$K_EFFECTIVE_HOST_PATH" docker compose --env-file "$env_file" -p "$K_COMPOSE_PROJECT" -f "$compose_file" up -d --force-recreate --no-build || return 1
  k_provision_record_runtime_resources || return 1
  K_ATTESTATION_DURABLE_STATE_REQUIRED=0
  export K_ATTESTATION_DURABLE_STATE_REQUIRED
  k_collect_snapshot "$pre_activation" pre-activation "$K_P_RELEASE_ID" "$K_P_BUNDLE_FILE" "$K_P_CONTRACT_FILE" "$K_P_VERIFIER_RUNTIME_FILE" || {
    K_ATTESTATION_DURABLE_STATE_REQUIRED="$previous_requirement"
    export K_ATTESTATION_DURABLE_STATE_REQUIRED
    return 1
  }
  if ! k_validate_attestation "$pre_activation"; then
    K_ATTESTATION_DURABLE_STATE_REQUIRED="$previous_requirement"
    export K_ATTESTATION_DURABLE_STATE_REQUIRED
    return 1
  fi
  K_ATTESTATION_DURABLE_STATE_REQUIRED="$previous_requirement"
  export K_ATTESTATION_DURABLE_STATE_REQUIRED
  k_persist_release_bundle "$state_dir" "$K_P_BUNDLE_FILE" "$K_P_CONTRACT_FILE" "$K_P_RELEASE_ID" "$K_P_RC_RUN_ID" "$K_P_VERIFIER_IMAGE" || return 1
  k_activate_release_bundle "$state_dir" "$K_P_RELEASE_ID" "$K_P_VERIFIER_IMAGE" || return 1
  K_PROVISION_ACTIVATED=1
  K_PROVISION_ATTEMPT_STATUS=ACTIVE
  k_provision_update_attempt || return 1
  k_collect_snapshot "$post_activation" || return 1
  k_validate_attestation "$post_activation" || return 1
  k_info 'P provisioning completed; K remains pending'
)
