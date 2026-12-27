#!/usr/bin/env bash
# shellcheck shell=bash

k_set_topology_expectations() {
  local app_dir="${K_APP_DIR:-}"
  local firefox_root="${K_FIREFOX_RELEASE_HOST_ROOT:-}"
  local gateway_download_root="${K_GATEWAY_DOWNLOAD_HOST_ROOT:-}"

  k_validate_configured_path K_GATEWAY_DOWNLOAD_HOST_ROOT || return 1
  [ "$gateway_download_root" = /srv/classroompath/downloads ] || {
    k_error 'K_GATEWAY_DOWNLOAD_HOST_ROOT must preserve the production bind-mount path'
    return 1
  }
  [ -d "$gateway_download_root" ] || {
    k_error "Production gateway bind-mount root is missing: $gateway_download_root"
    return 1
  }
  [ ! -L "$gateway_download_root" ] || {
    k_error 'Production gateway bind-mount root must not be a symlink'
    return 1
  }
  k_validate_configured_path K_FIREFOX_RELEASE_HOST_ROOT || return 1
  k_validate_configured_path K_DEPLOY_ROOT || return 1
  [ -n "$app_dir" ] || { k_error 'K_APP_DIR is required for topology expectations'; return 1; }
  [ -n "$firefox_root" ] || return 1

  K_EXPECTED_NETWORKS="${K_COMPOSE_PROJECT}_openpath_default"
  K_EXPECTED_API_DATA_VOLUME="${K_COMPOSE_PROJECT}_api-data"
  K_EXPECTED_TEMPLATES_VOLUME="${K_COMPOSE_PROJECT}_windows_offline_installer_templates"
  K_EXPECTED_ARTIFACTS_VOLUME="${K_COMPOSE_PROJECT}_windows_offline_installer_artifacts"
  K_EXPECTED_GATEWAY_NAME=classroompath-gateway
  K_EXPECTED_API_NAME=classroompath-api
  K_EXPECTED_SPA_NAME=classroompath-spa
  K_EXPECTED_PROVISION_NAME=classroompath-openpath-windows-offline-installer-provision
  K_EXPECTED_GATEWAY_DOWNLOAD_MOUNT="$gateway_download_root|/app/react-spa/dist/downloads|ro"
  K_EXPECTED_API_MOUNT="$K_EXPECTED_API_DATA_VOLUME|/app/data|rw"
  K_EXPECTED_PROVISION_TEMPLATES_MOUNT="$K_EXPECTED_TEMPLATES_VOLUME|/app/var/windows-offline-installer/templates|rw"
  K_EXPECTED_API_TEMPLATES_MOUNT="$K_EXPECTED_TEMPLATES_VOLUME|/app/var/windows-offline-installer/templates|ro"
  K_EXPECTED_API_ARTIFACTS_MOUNT="$K_EXPECTED_ARTIFACTS_VOLUME|/app/var/windows-offline-installer/artifacts|rw"
  K_EXPECTED_API_FIREFOX_MOUNT="$firefox_root/current|/openpath-firefox-release|ro"
  K_EXPECTED_SPA_MOUNT="$app_dir/docker/spa-nginx.conf|/etc/nginx/conf.d/default.conf|ro"
  export K_EXPECTED_NETWORKS K_EXPECTED_API_DATA_VOLUME K_EXPECTED_TEMPLATES_VOLUME
  export K_EXPECTED_ARTIFACTS_VOLUME K_EXPECTED_GATEWAY_NAME K_EXPECTED_API_NAME
  export K_EXPECTED_SPA_NAME K_EXPECTED_PROVISION_NAME
  export K_EXPECTED_GATEWAY_DOWNLOAD_MOUNT K_EXPECTED_API_MOUNT
  export K_EXPECTED_PROVISION_TEMPLATES_MOUNT K_EXPECTED_API_TEMPLATES_MOUNT
  export K_EXPECTED_API_ARTIFACTS_MOUNT K_EXPECTED_API_FIREFOX_MOUNT K_EXPECTED_SPA_MOUNT
}

k_compare_snapshot_value() {
  local config_name="$1"
  local snapshot_file="$2"
  local snapshot_name="$3"
  local expected="${!config_name:-}"
  local actual=""

  [ -n "$expected" ] || { k_error "$config_name is required for K0"; return 1; }
  actual="$(k_read_required_file_value "$snapshot_file" "$snapshot_name")" || return 1
  [ "$actual" = "$expected" ] || {
    k_error "K0 mismatch for $snapshot_name: expected=$expected actual=$actual"
    return 1
  }
}

k_require_snapshot_field() {
  k_read_required_file_value "$1" "$2" >/dev/null
}

k_validate_attestation() {
  local snapshot_file="$1"
  local baseline_file="${2:-}"
  local service=""
  local image=""
  local expected_image=""
  local image_field=""
  local prefix=""
  local field=""
  local expected_service=""
  local expected_name_var=""
  local volume_prefix=""
  local gateway_mounts=""
  local durable_state_required="${K_ATTESTATION_DURABLE_STATE_REQUIRED:-1}"

  [ -f "$snapshot_file" ] || { k_error "K0 snapshot is missing: $snapshot_file"; return 1; }
  k_validate_snapshot_no_secrets "$snapshot_file" || return 1
  k_validate_topology_config || return 1
  if [ "$durable_state_required" = 1 ]; then
    k_compare_snapshot_value K_EXPECTED_RELEASE_ID "$snapshot_file" STATE_CURRENT_RELEASE_ID || return 1
    k_compare_snapshot_value K_EXPECTED_BUNDLE_SHA256 "$snapshot_file" DURABLE_BUNDLE_SHA256 || return 1
    k_compare_snapshot_value K_EXPECTED_CONTRACT_SHA256 "$snapshot_file" DURABLE_CONTRACT_SHA256 || return 1
    k_compare_snapshot_value K_EXPECTED_RUNTIME_SHA256 "$snapshot_file" DURABLE_RUNTIME_SHA256 || return 1
    k_compare_snapshot_value K_EXPECTED_RC_RUN_ID "$snapshot_file" DURABLE_RC_RUN_ID || return 1
  else
    k_compare_snapshot_value K_EXPECTED_RELEASE_ID "$snapshot_file" LIVE_EXPECTED_RELEASE_ID || return 1
    k_compare_snapshot_value K_EXPECTED_BUNDLE_SHA256 "$snapshot_file" LIVE_EXPECTED_BUNDLE_SHA256 || return 1
    k_compare_snapshot_value K_EXPECTED_CONTRACT_SHA256 "$snapshot_file" LIVE_EXPECTED_CONTRACT_SHA256 || return 1
    k_compare_snapshot_value K_EXPECTED_RC_RUN_ID "$snapshot_file" LIVE_EXPECTED_RC_RUN_ID || return 1
  fi
  k_compare_snapshot_value K_EXPECTED_APP_SHA "$snapshot_file" LIVE_CHECKOUT_SHA || return 1
  k_compare_snapshot_value K_EXPECTED_OPENPATH_SHA "$snapshot_file" LIVE_OPENPATH_GITLINK_SHA || return 1
  k_compare_snapshot_value K_EXPECTED_RUNTIME_PROJECTION_SHA256 "$snapshot_file" LIVE_RUNTIME_PROJECTION_SHA256 || return 1
  k_compare_snapshot_value K_EXPECTED_NETWORKS "$snapshot_file" LIVE_GATEWAY_NETWORKS || return 1
  k_compare_snapshot_value K_EXPECTED_NETWORKS "$snapshot_file" LIVE_API_NETWORKS || return 1
  k_compare_snapshot_value K_EXPECTED_NETWORKS "$snapshot_file" LIVE_SPA_NETWORKS || return 1
  k_compare_snapshot_value K_EXPECTED_NETWORKS "$snapshot_file" LIVE_PROVISION_NETWORKS || return 1
  k_compare_snapshot_value K_EXPECTED_API_DATA_VOLUME "$snapshot_file" LIVE_VOLUME_API_DATA_ID || return 1
  k_compare_snapshot_value K_EXPECTED_TEMPLATES_VOLUME "$snapshot_file" LIVE_VOLUME_TEMPLATES_ID || return 1
  k_compare_snapshot_value K_EXPECTED_ARTIFACTS_VOLUME "$snapshot_file" LIVE_VOLUME_ARTIFACTS_ID || return 1
  k_compare_snapshot_value K_EXPECTED_API_DATA_VOLUME "$snapshot_file" LIVE_VOLUME_API_DATA_NAME || return 1
  k_compare_snapshot_value K_EXPECTED_TEMPLATES_VOLUME "$snapshot_file" LIVE_VOLUME_TEMPLATES_NAME || return 1
  k_compare_snapshot_value K_EXPECTED_ARTIFACTS_VOLUME "$snapshot_file" LIVE_VOLUME_ARTIFACTS_NAME || return 1
  for volume_prefix in API_DATA TEMPLATES ARTIFACTS; do
    k_compare_snapshot_value K_COMPOSE_PROJECT "$snapshot_file" "LIVE_VOLUME_${volume_prefix}_PROJECT" || return 1
  done
  [ "$(k_read_required_file_value "$snapshot_file" LIVE_VOLUME_API_DATA_COMPOSE_KEY)" = api-data ] || return 1
  [ "$(k_read_required_file_value "$snapshot_file" LIVE_VOLUME_TEMPLATES_COMPOSE_KEY)" = windows_offline_installer_templates ] || return 1
  [ "$(k_read_required_file_value "$snapshot_file" LIVE_VOLUME_ARTIFACTS_COMPOSE_KEY)" = windows_offline_installer_artifacts ] || return 1
  for field in LIVE_VOLUME_API_DATA_NAME LIVE_VOLUME_API_DATA_MOUNTPOINT \
    LIVE_VOLUME_TEMPLATES_NAME LIVE_VOLUME_TEMPLATES_MOUNTPOINT \
    LIVE_VOLUME_ARTIFACTS_NAME LIVE_VOLUME_ARTIFACTS_MOUNTPOINT; do
    k_require_snapshot_field "$snapshot_file" "$field" || return 1
  done
  # The gateway's log volume is optional: releases that predate it must still attest.
  gateway_mounts=",$(k_read_required_file_value "$snapshot_file" LIVE_GATEWAY_MOUNTS),"
  gateway_mounts="${gateway_mounts/",${K_COMPOSE_PROJECT}_gateway-logs|/app/api/logs|rw,"/,}"
  [ "$gateway_mounts" = ",$K_EXPECTED_GATEWAY_DOWNLOAD_MOUNT," ] || {
    k_error 'K0 gateway mounts differ from the expected topology'
    return 1
  }
  k_compare_snapshot_value K_EXPECTED_API_MOUNT "$snapshot_file" LIVE_API_DATA_MOUNT || return 1
  k_compare_snapshot_value K_EXPECTED_PROVISION_TEMPLATES_MOUNT "$snapshot_file" LIVE_PROVISION_TEMPLATES_MOUNT || return 1
  k_compare_snapshot_value K_EXPECTED_API_TEMPLATES_MOUNT "$snapshot_file" LIVE_API_TEMPLATES_MOUNT || return 1
  k_compare_snapshot_value K_EXPECTED_API_ARTIFACTS_MOUNT "$snapshot_file" LIVE_API_ARTIFACTS_MOUNT || return 1
  k_compare_snapshot_value K_EXPECTED_API_FIREFOX_MOUNT "$snapshot_file" LIVE_API_FIREFOX_MOUNT || return 1
  k_compare_snapshot_value K_EXPECTED_SPA_MOUNT "$snapshot_file" LIVE_SPA_MOUNTS || return 1
  [ "$(k_read_required_file_value "$snapshot_file" LIVE_PROJECT)" = "$K_COMPOSE_PROJECT" ] || {
    k_error 'K0 live Docker project is not classroompath-production'
    return 1
  }
  [ "$(k_read_required_file_value "$snapshot_file" HEALTH_HTTP_STATUS)" = 200 ] || {
    k_error 'K0 health endpoint did not return HTTP 200'
    return 1
  }
  [ "$(k_read_required_file_value "$snapshot_file" READY_HTTP_STATUS)" = 200 ] || {
    k_error 'K0 readiness endpoint did not return HTTP 200'
    return 1
  }
  [ "$(k_read_required_file_value "$snapshot_file" READY_JSON_VALID)" = true ] || {
    k_error 'K0 readiness response was not valid JSON'
    return 1
  }
  [ "$(k_read_required_file_value "$snapshot_file" READY)" = true ] || {
    k_error 'K0 readiness JSON did not contain ready=true'
    return 1
  }
  [ "$(k_read_required_file_value "$snapshot_file" WORKTREE_CLEAN)" = true ] || {
    k_error 'K0 checkout is not clean'
    return 1
  }

  # These statuses are part of the production Compose topology, not operator
  # supplied evidence expectations. Keep them fixed so a config file cannot
  # make a stopped runtime look like a valid baseline.
  K_EXPECTED_SERVICE_STATUS_GATEWAY=running
  K_EXPECTED_SERVICE_STATUS_API=running
  K_EXPECTED_SERVICE_STATUS_SPA=running
  K_EXPECTED_SERVICE_STATUS_PROVISION=exited
  export K_EXPECTED_SERVICE_STATUS_GATEWAY K_EXPECTED_SERVICE_STATUS_API
  export K_EXPECTED_SERVICE_STATUS_SPA K_EXPECTED_SERVICE_STATUS_PROVISION

  for service in gateway api spa provision; do
    case "$service" in
      gateway) prefix=GATEWAY; expected_service=gateway; expected_name_var=K_EXPECTED_GATEWAY_NAME; expected_image="$K_EXPECTED_GATEWAY_IMAGE"; image_field=LIVE_GATEWAY_IMAGE ;;
      api) prefix=API; expected_service=api; expected_name_var=K_EXPECTED_API_NAME; expected_image="$K_EXPECTED_API_IMAGE"; image_field=LIVE_API_IMAGE ;;
      spa) prefix=SPA; expected_service=spa; expected_name_var=K_EXPECTED_SPA_NAME; expected_image="$K_EXPECTED_SPA_IMAGE"; image_field=LIVE_SPA_IMAGE ;;
      provision) prefix=PROVISION; expected_service=windows-offline-installer-provision; expected_name_var=K_EXPECTED_PROVISION_NAME; expected_image="$K_EXPECTED_API_IMAGE"; image_field=LIVE_PROVISION_IMAGE ;;
    esac
    k_require_immutable_image "expected $service image" "$expected_image" || return 1
    image="$(k_read_required_file_value "$snapshot_file" "$image_field")" || return 1
    [ "$image" = "$expected_image" ] || { k_error "K0 $service image differs"; return 1; }
    image="$(k_read_required_file_value "$snapshot_file" "LIVE_${prefix}_IMAGE_DIGEST")" || return 1
    [ "$image" = "$expected_image" ] || { k_error "K0 $service RepoDigest differs"; return 1; }
    k_require_snapshot_field "$snapshot_file" "LIVE_${prefix}_ID" || return 1
    k_compare_snapshot_value "$expected_name_var" "$snapshot_file" "LIVE_${prefix}_NAME" || return 1
    [ "$(k_read_required_file_value "$snapshot_file" "LIVE_${prefix}_PROJECT")" = "$K_COMPOSE_PROJECT" ] || {
      k_error "K0 $service container project label differs"
      return 1
    }
    [ "$(k_read_required_file_value "$snapshot_file" "LIVE_${prefix}_SERVICE")" = "$expected_service" ] || {
      k_error "K0 $service container service label differs"
      return 1
    }
    k_compare_snapshot_value "K_EXPECTED_SERVICE_STATUS_$prefix" "$snapshot_file" "LIVE_${prefix}_STATUS" || return 1
  done

  if [ -n "$baseline_file" ]; then
    for field in LIVE_VOLUME_API_DATA_ID LIVE_VOLUME_API_DATA_NAME LIVE_VOLUME_API_DATA_MOUNTPOINT \
      LIVE_VOLUME_API_DATA_PROJECT LIVE_VOLUME_API_DATA_COMPOSE_KEY \
      LIVE_VOLUME_TEMPLATES_ID LIVE_VOLUME_TEMPLATES_NAME LIVE_VOLUME_TEMPLATES_MOUNTPOINT \
      LIVE_VOLUME_TEMPLATES_PROJECT LIVE_VOLUME_TEMPLATES_COMPOSE_KEY \
      LIVE_VOLUME_ARTIFACTS_ID LIVE_VOLUME_ARTIFACTS_NAME LIVE_VOLUME_ARTIFACTS_MOUNTPOINT \
      LIVE_VOLUME_ARTIFACTS_PROJECT LIVE_VOLUME_ARTIFACTS_COMPOSE_KEY \
      LIVE_GATEWAY_MOUNTS LIVE_API_DATA_MOUNT LIVE_PROVISION_TEMPLATES_MOUNT \
      LIVE_API_TEMPLATES_MOUNT LIVE_API_ARTIFACTS_MOUNT LIVE_API_FIREFOX_MOUNT; do
      [ "$(k_read_required_file_value "$snapshot_file" "$field")" = \
        "$(k_read_required_file_value "$baseline_file" "$field")" ] || {
        k_error "K0 persistent topology differs from baseline: $field"
        return 1
      }
    done
  fi
  k_info "K0 attestation passed for release $(k_read_file_value "$snapshot_file" STATE_CURRENT_RELEASE_ID)"
}

k_validate_live_attestation() {
  local previous_requirement="${K_ATTESTATION_DURABLE_STATE_REQUIRED:-1}"
  K_ATTESTATION_DURABLE_STATE_REQUIRED=0
  if k_validate_attestation "$1" "${2:-}"; then
    K_ATTESTATION_DURABLE_STATE_REQUIRED="$previous_requirement"
    export K_ATTESTATION_DURABLE_STATE_REQUIRED
    return 0
  fi
  local status="$?"
  K_ATTESTATION_DURABLE_STATE_REQUIRED="$previous_requirement"
  export K_ATTESTATION_DURABLE_STATE_REQUIRED
  return "$status"
}

k_set_expected_value() {
  local target="$1"
  local source="$2"
  local value="${!source:-}"

  [ -n "$value" ] || { k_error "$source is required for K0"; return 1; }
  printf -v "$target" '%s' "$value"
  # shellcheck disable=SC2163 # target is a validated harness variable name.
  export "$target"
}

k_set_attestation_expectations() {
  local prefix="$1"
  local release_var="K_${prefix}_RELEASE_ID"
  local bundle_sha_var="K_${prefix}_BUNDLE_SHA256"
  local contract_sha_var="K_${prefix}_CONTRACT_SHA256"
  local app_var="K_${prefix}_APP_SHA"
  local openpath_var="K_${prefix}_OPENPATH_SHA"
  local rc_var="K_${prefix}_RC_RUN_ID"
  local gateway_var="K_${prefix}_GATEWAY_IMAGE"
  local api_var="K_${prefix}_OPENPATH_API_IMAGE"
  local spa_var="K_${prefix}_SPA_IMAGE"
  local verifier_var="K_${prefix}_VERIFIER_IMAGE"
  local verifier_file_var="K_${prefix}_VERIFIER_RUNTIME_FILE"
  local verifier_file="${!verifier_file_var:-}"
  local normalized_file=""
  local runtime_hash=""

  k_set_expected_value K_EXPECTED_RELEASE_ID "$release_var" || return 1
  k_set_expected_value K_EXPECTED_BUNDLE_SHA256 "$bundle_sha_var" || return 1
  k_set_expected_value K_EXPECTED_CONTRACT_SHA256 "$contract_sha_var" || return 1
  k_set_expected_value K_EXPECTED_APP_SHA "$app_var" || return 1
  k_set_expected_value K_EXPECTED_OPENPATH_SHA "$openpath_var" || return 1
  k_set_expected_value K_EXPECTED_RC_RUN_ID "$rc_var" || return 1
  k_set_expected_value K_EXPECTED_GATEWAY_IMAGE "$gateway_var" || return 1
  k_set_expected_value K_EXPECTED_API_IMAGE "$api_var" || return 1
  k_set_expected_value K_EXPECTED_SPA_IMAGE "$spa_var" || return 1
  k_set_expected_value K_EXPECTED_VERIFIER_IMAGE "$verifier_var" || return 1
  if [ -n "$verifier_file" ]; then
    normalized_file="$K_EVIDENCE_DIR/${prefix}-runtime-projection.normalized"
    runtime_hash="$(k_hash_runtime_projection_file "$verifier_file" "$normalized_file")" || return 1
    K_EXPECTED_RUNTIME_PROJECTION_SHA256="$runtime_hash"
    K_EXPECTED_RUNTIME_SHA256="$(k_hash_file "$verifier_file")"
    K_EXPECTED_RUNTIME_PROJECTION_FILE="$verifier_file"
    export K_EXPECTED_RUNTIME_PROJECTION_FILE K_EXPECTED_RUNTIME_PROJECTION_SHA256 K_EXPECTED_RUNTIME_SHA256
  else
    k_error "$verifier_file_var is required; K0 must use the exact verifier projection"
    return 1
  fi
}

k_validate_topology_config() {
  local expected_network="${K_COMPOSE_PROJECT}_openpath_default"

  [ "${K_EXPECTED_NETWORKS:-}" = "$expected_network" ] || {
    k_error 'K_EXPECTED_NETWORKS must be the real Compose production network'
    return 1
  }
  [ "${K_EXPECTED_API_DATA_VOLUME:-}" = "${K_COMPOSE_PROJECT}_api-data" ] || {
    k_error 'K_EXPECTED_API_DATA_VOLUME does not match the production Compose namespace'
    return 1
  }
  [ "${K_EXPECTED_TEMPLATES_VOLUME:-}" = "${K_COMPOSE_PROJECT}_windows_offline_installer_templates" ] || {
    k_error 'K_EXPECTED_TEMPLATES_VOLUME does not match the production Compose namespace'
    return 1
  }
  [ "${K_EXPECTED_ARTIFACTS_VOLUME:-}" = "${K_COMPOSE_PROJECT}_windows_offline_installer_artifacts" ] || {
    k_error 'K_EXPECTED_ARTIFACTS_VOLUME does not match the production Compose namespace'
    return 1
  }
  [ "${K_EXPECTED_GATEWAY_NAME:-}" = classroompath-gateway ] || return 1
  [ "${K_EXPECTED_API_NAME:-}" = classroompath-api ] || return 1
  [ "${K_EXPECTED_SPA_NAME:-}" = classroompath-spa ] || return 1
  [ "${K_EXPECTED_PROVISION_NAME:-}" = classroompath-openpath-windows-offline-installer-provision ] || return 1
  [ "${K_EXPECTED_GATEWAY_DOWNLOAD_MOUNT:-}" = '/srv/classroompath/downloads|/app/react-spa/dist/downloads|ro' ] || {
    k_error 'Gateway bind mount must preserve the production host path'
    return 1
  }
  [ "${K_EXPECTED_API_MOUNT:-}" = "${K_EXPECTED_API_DATA_VOLUME}|/app/data|rw" ] || return 1
  [ "${K_EXPECTED_PROVISION_TEMPLATES_MOUNT:-}" = "${K_EXPECTED_TEMPLATES_VOLUME}|/app/var/windows-offline-installer/templates|rw" ] || return 1
  [ "${K_EXPECTED_API_TEMPLATES_MOUNT:-}" = "${K_EXPECTED_TEMPLATES_VOLUME}|/app/var/windows-offline-installer/templates|ro" ] || return 1
  [ "${K_EXPECTED_API_ARTIFACTS_MOUNT:-}" = "${K_EXPECTED_ARTIFACTS_VOLUME}|/app/var/windows-offline-installer/artifacts|rw" ] || return 1
  [[ "${K_EXPECTED_API_FIREFOX_MOUNT:-}" =~ ^/.+/current\|/openpath-firefox-release\|ro$ ]] || return 1
  [[ "${K_EXPECTED_SPA_MOUNT:-}" =~ ^/.+/spa-nginx\.conf\|/etc/nginx/conf\.d/default\.conf\|ro$ ]] || return 1
}

k_snapshot_container_ids() {
  local service="$1"
  local ids=""
  local id=""
  local count=0

  ids="$(docker ps -aq --filter "label=com.docker.compose.project=$K_COMPOSE_PROJECT" --filter "label=com.docker.compose.service=$service")" || return 1
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    count=$((count + 1))
    printf '%s\n' "$id"
  done <<< "$ids"
  [ "$count" -eq 1 ] || { k_error "Expected exactly one $service container, found $count"; return 1; }
}

k_validate_project_container_inventory() {
  local ids=""
  local id=""
  local service=""
  local count=0
  local -A seen=()

  ids="$(docker ps -aq --filter "label=com.docker.compose.project=$K_COMPOSE_PROJECT")" || return 1
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    service="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$id")" || return 1
    case "$service" in
      gateway|api|spa|windows-offline-installer-provision)
        seen["$service"]=$(( ${seen[$service]:-0} + 1 ))
        count=$((count + 1))
        ;;
      *)
        k_error "Unexpected Compose service in the fenced project: $service"
        return 1
        ;;
    esac
  done <<< "$ids"
  [ "$count" -eq 4 ] || {
    k_error "Expected exactly four runtime containers in $K_COMPOSE_PROJECT, found $count"
    return 1
  }
  for service in gateway api spa windows-offline-installer-provision; do
    [ "${seen[$service]:-0}" -eq 1 ] || {
      k_error "Expected exactly one Compose service container: $service"
      return 1
    }
  done
}

k_snapshot_mounts() {
  local container_id="$1"
  local raw=""
  local name=""
  local source=""
  local destination=""
  local writable=""
  local identity=""
  local mode=""
  local result=""

  raw="$(docker inspect -f '{{range .Mounts}}{{printf "%s|%s|%s|%t\n" .Name .Source .Destination .RW}}{{end}}' "$container_id")" || return 1
  # Docker does not promise a mount order, and whole lists are compared as text.
  raw="$(printf '%s\n' "$raw" | LC_ALL=C sort)" || return 1
  while IFS='|' read -r name source destination writable; do
    [ -n "$destination" ] || continue
    identity="${name:-$source}"
    mode=ro
    [ "$writable" = true ] && mode=rw
    [ -n "$result" ] && result+=','
    result+="$identity|$destination|$mode"
  done <<< "$raw"
  printf '%s\n' "$result"
}

k_snapshot_service() {
  local service="$1"
  local prefix="$2"
  local id=""
  local metadata=""
  local name=""
  local project=""
  local actual_service=""
  local image=""
  local image_id=""
  local status=""
  local digest=""
  local networks=""
  local mounts=""

  id="$(k_snapshot_container_ids "$service")" || return 1
  metadata="$(docker inspect -f '{{.Id}}|{{.Name}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{.Config.Image}}|{{.State.Status}}' "$id")" || return 1
  IFS='|' read -r id name project actual_service image status <<< "$metadata"
  name="${name#/}"
  image_id="$(docker inspect -f '{{.Image}}' "$id")" || return 1
  [ -n "$image_id" ] || { k_error "Container $id has no immutable image ID"; return 1; }
  digest="$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id" | awk 'NF { if (count++) printf ","; printf "%s", $0 }')" || return 1
  networks="$(docker inspect -f '{{range $name, $network := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$id" | awk 'NF { if (count++) printf ","; printf "%s", $0 }')" || return 1
  mounts="$(k_snapshot_mounts "$id")" || return 1
  printf 'LIVE_%s_ID=%s\n' "$prefix" "$id"
  printf 'LIVE_%s_NAME=%s\n' "$prefix" "$name"
  printf 'LIVE_%s_PROJECT=%s\n' "$prefix" "$project"
  printf 'LIVE_%s_SERVICE=%s\n' "$prefix" "$actual_service"
  printf 'LIVE_%s_IMAGE=%s\n' "$prefix" "$image"
  printf 'LIVE_%s_IMAGE_DIGEST=%s\n' "$prefix" "$digest"
  printf 'LIVE_%s_STATUS=%s\n' "$prefix" "$status"
  printf 'LIVE_%s_NETWORKS=%s\n' "$prefix" "$networks"
  printf 'LIVE_%s_MOUNTS=%s\n' "$prefix" "$mounts"
}

k_snapshot_volume() {
  local prefix="$1"
  local volume_name="$2"
  local metadata=""
  local name=""
  local mountpoint=""
  local project=""
  local compose_key=""

  metadata="$(docker volume inspect -f '{{.Name}}|{{.Mountpoint}}|{{index .Labels "com.docker.compose.project"}}|{{index .Labels "com.docker.compose.volume"}}' "$volume_name")" || return 1
  IFS='|' read -r name mountpoint project compose_key <<< "$metadata"
  printf 'LIVE_VOLUME_%s_ID=%s\n' "$prefix" "$name"
  printf 'LIVE_VOLUME_%s_NAME=%s\n' "$prefix" "$name"
  printf 'LIVE_VOLUME_%s_MOUNTPOINT=%s\n' "$prefix" "$mountpoint"
  printf 'LIVE_VOLUME_%s_PROJECT=%s\n' "$prefix" "$project"
  printf 'LIVE_VOLUME_%s_COMPOSE_KEY=%s\n' "$prefix" "$compose_key"
}

k_mount_value() {
  local mounts="$1"
  local destination="$2"
  printf '%s\n' "$mounts" | tr ',' '\n' | awk -F'|' -v expected="$destination" '$2 == expected { print; exit }'
}

k_container_env_value() {
  local container_id="$1"
  local expected_key="$2"
  local env_lines=""
  local line=""
  local key=""
  local value=""
  local count=0

  env_lines="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container_id")" || return 1
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    key="${line%%=*}"
    value="${line#*=}"
    if [ "$key" = "$expected_key" ]; then
      count=$((count + 1))
      printf '%s\n' "$value"
    fi
  done <<< "$env_lines"
  [ "$count" -eq 1 ]
}

k_hash_live_runtime_projection() {
  local output_file="$1"
  local expected_file="${K_EXPECTED_RUNTIME_PROJECTION_FILE:-}"
  local service=""
  local id=""
  local key=""
  local expected=""
  local actual=""

  [ -f "$expected_file" ] || {
    k_error 'Live runtime attestation requires the exact verifier runtime projection'
    return 1
  }
  k_validate_runtime_projection_file "$expected_file" || return 1
  : > "$output_file"
  for service in gateway api provision; do
    case "$service" in
      gateway) id="$(k_read_required_file_value "$K_SNAPSHOT_TEMP" LIVE_GATEWAY_ID)" ;;
      api) id="$(k_read_required_file_value "$K_SNAPSHOT_TEMP" LIVE_API_ID)" ;;
      provision) id="$(k_read_required_file_value "$K_SNAPSHOT_TEMP" LIVE_PROVISION_ID)" ;;
    esac
    for key in "${K_RUNTIME_PROJECTION_KEYS[@]}"; do
      expected="$(k_read_required_file_value "$expected_file" "$key")" || return 1
      actual="$(k_container_env_value "$id" "$key")" || {
        k_error "$service container is missing exactly one runtime projection value: $key"
        return 1
      }
      [ "$actual" = "$expected" ] || {
        k_error "$service container runtime projection differs for $key"
        return 1
      }
    done
  done
  for key in "${K_RUNTIME_PROJECTION_KEYS[@]}"; do
    printf '%s=%s\n' "$key" "$(k_read_required_file_value "$expected_file" "$key")" >> "$output_file"
  done
  k_hash_file "$output_file"
}

k_ready_response_is_semantically_ready() {
  local response_file="$1"
  local verifier_image="$2"
  local response=""

  k_require_immutable_image K_EXPECTED_VERIFIER_IMAGE "$verifier_image" || return 1
  response="$(cat "$response_file")"
  printf '%s' "$response" |
    docker run --rm -i --entrypoint node "$verifier_image" -e '
      let input = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => { input += chunk; });
      process.stdin.on("end", () => {
        try {
          const parsed = JSON.parse(input);
          const valid = parsed !== null && typeof parsed === "object" &&
            !Array.isArray(parsed) && parsed.ready === true;
          process.exit(valid ? 0 : 1);
        } catch { process.exit(1); }
      });
    '
}

k_http_probe() {
  local url="$1"
  local body_file="$2"
  local attempts="${K_HTTP_PROBE_ATTEMPTS:-30}"
  local delay="${K_HTTP_PROBE_DELAY_SECONDS:-1}"
  local attempt=1
  local status=""

  case "$attempts" in
    ''|*[!0-9]*|0)
      k_error 'K_HTTP_PROBE_ATTEMPTS must be a positive integer'
      return 1
      ;;
  esac
  : > "$body_file" || return 1
  while [ "$attempt" -le "$attempts" ]; do
    status="$(curl -sS --max-time "${K_CURL_TIMEOUT_SECONDS:-10}" -o "$body_file" -w '%{http_code}' "$url" 2>/dev/null || true)"
    [[ "$status" =~ ^[0-9]{3}$ ]] || status=000
    [ "$status" = 200 ] && break
    [ "$attempt" -lt "$attempts" ] && sleep "$delay"
    attempt=$((attempt + 1))
  done
  printf '%s\n' "$status"
}

k_collect_snapshot() {
  local snapshot_file="$1"
  local mode="${2:-durable}"
  local expected_release_id="${3:-}"
  local expected_bundle_file="${4:-}"
  local expected_contract_file="${5:-}"
  local expected_runtime_file="${6:-}"
  local state_dir="$K_DEPLOY_ROOT/release-state"
  local current=""
  local previous=""
  local release_dir=""
  local temp=""
  local body_dir=""
  local projection_file=""
  local ready_body=""
  local health_body=""
  local ready_status=""
  local health_status=""

  case "$mode" in
    durable|pre-activation)
      ;;
    *)
      k_error "Unknown snapshot mode: $mode"
      return 1
      ;;
  esac
  mkdir -p "$(dirname "$snapshot_file")"
  temp="$(mktemp "$snapshot_file.tmp.XXXXXX")" || return 1
  body_dir="$(mktemp -d)" || { rm -f "$temp"; return 1; }
  if [ "$mode" = durable ]; then
    current="$(tr -d '\r\n' < "$state_dir/current" 2>/dev/null || true)"
    previous="$(tr -d '\r\n' < "$state_dir/previous" 2>/dev/null || true)"
    [ -n "$current" ] || { rm -rf "$body_dir"; rm -f "$temp"; k_error 'current pointer is missing'; return 1; }
    release_dir="$state_dir/releases/$current"
    for file in classroompath-release-bundle.json openpath-promotion-contract.json runtime.env; do
      [ -f "$release_dir/$file" ] || { rm -rf "$body_dir"; rm -f "$temp"; return 1; }
    done
    {
      printf 'STATE_CURRENT_RELEASE_ID=%s\n' "$current"
      printf 'STATE_PREVIOUS_RELEASE_ID=%s\n' "$previous"
      printf 'DURABLE_BUNDLE_SHA256=%s\n' "$(k_hash_file "$release_dir/classroompath-release-bundle.json")"
      printf 'DURABLE_CONTRACT_SHA256=%s\n' "$(k_hash_file "$release_dir/openpath-promotion-contract.json")"
      printf 'DURABLE_RUNTIME_SHA256=%s\n' "$(k_hash_file "$release_dir/runtime.env")"
      printf 'DURABLE_RC_RUN_ID=%s\n' "$(k_read_file_value "$release_dir/runtime.env" RC_RUN_ID || true)"
      printf 'LIVE_CHECKOUT_SHA=%s\n' "$(git -C "$K_APP_DIR" rev-parse HEAD)"
      printf 'LIVE_OPENPATH_GITLINK_SHA=%s\n' "$(git -C "$K_APP_DIR" rev-parse HEAD:upstream/openpath)"
      printf 'WORKTREE_CLEAN=%s\n' "${K0_WORKTREE_CLEAN:-true}"
    } > "$temp"
  else
    [ -n "$expected_release_id" ] && [ -f "$expected_bundle_file" ] &&
      [ -f "$expected_contract_file" ] && [ -f "$expected_runtime_file" ] || {
        rm -rf "$body_dir"
        rm -f "$temp"
        k_error 'Pre-activation snapshot requires the exact expected release artifacts'
        return 1
      }
    {
      printf 'STATE_CURRENT_RELEASE_ID=UNPERSISTED\n'
      printf 'STATE_PREVIOUS_RELEASE_ID=UNPERSISTED\n'
      printf 'LIVE_EXPECTED_RELEASE_ID=%s\n' "$expected_release_id"
      printf 'LIVE_EXPECTED_BUNDLE_SHA256=%s\n' "$(k_hash_file "$expected_bundle_file")"
      printf 'LIVE_EXPECTED_CONTRACT_SHA256=%s\n' "$(k_hash_file "$expected_contract_file")"
      printf 'LIVE_EXPECTED_RC_RUN_ID=%s\n' "${K_EXPECTED_RC_RUN_ID:-}"
      printf 'LIVE_CHECKOUT_SHA=%s\n' "$(git -C "$K_APP_DIR" rev-parse HEAD)"
      printf 'LIVE_OPENPATH_GITLINK_SHA=%s\n' "$(git -C "$K_APP_DIR" rev-parse HEAD:upstream/openpath)"
      printf 'WORKTREE_CLEAN=%s\n' "${K0_WORKTREE_CLEAN:-true}"
    } > "$temp"
  fi
  k_validate_project_container_inventory || return 1
  k_snapshot_service gateway GATEWAY >> "$temp" || return 1
  k_snapshot_service api API >> "$temp" || return 1
  k_snapshot_service spa SPA >> "$temp" || return 1
  k_snapshot_service windows-offline-installer-provision PROVISION >> "$temp" || return 1
  printf 'LIVE_PROJECT=%s\n' "$K_COMPOSE_PROJECT" >> "$temp"
  k_snapshot_volume API_DATA "$K_EXPECTED_API_DATA_VOLUME" >> "$temp" || return 1
  k_snapshot_volume TEMPLATES "$K_EXPECTED_TEMPLATES_VOLUME" >> "$temp" || return 1
  k_snapshot_volume ARTIFACTS "$K_EXPECTED_ARTIFACTS_VOLUME" >> "$temp" || return 1
  printf 'LIVE_API_DATA_MOUNT=%s\n' "$(k_mount_value "$(k_read_required_file_value "$temp" LIVE_API_MOUNTS)" /app/data)" >> "$temp"
  printf 'LIVE_PROVISION_TEMPLATES_MOUNT=%s\n' "$(k_mount_value "$(k_read_required_file_value "$temp" LIVE_PROVISION_MOUNTS)" /app/var/windows-offline-installer/templates)" >> "$temp"
  printf 'LIVE_API_TEMPLATES_MOUNT=%s\n' "$(k_mount_value "$(k_read_required_file_value "$temp" LIVE_API_MOUNTS)" /app/var/windows-offline-installer/templates)" >> "$temp"
  printf 'LIVE_API_ARTIFACTS_MOUNT=%s\n' "$(k_mount_value "$(k_read_required_file_value "$temp" LIVE_API_MOUNTS)" /app/var/windows-offline-installer/artifacts)" >> "$temp"
  printf 'LIVE_API_FIREFOX_MOUNT=%s\n' "$(k_mount_value "$(k_read_required_file_value "$temp" LIVE_API_MOUNTS)" /openpath-firefox-release)" >> "$temp"
  projection_file="$body_dir/runtime-live-projection.env"
  K_SNAPSHOT_TEMP="$temp"
  export K_SNAPSHOT_TEMP
  printf 'LIVE_RUNTIME_PROJECTION_SHA256=%s\n' "$(k_hash_live_runtime_projection "$projection_file")" >> "$temp"
  health_body="$body_dir/health.body"
  ready_body="$body_dir/ready.body"
  health_status="$(k_http_probe "$K_BASE_URL/cp/health" "$health_body")"
  ready_status="$(k_http_probe "$K_BASE_URL/cp/ready" "$ready_body")"
  printf 'HEALTH_HTTP_STATUS=%s\n' "$health_status" >> "$temp"
  printf 'READY_HTTP_STATUS=%s\n' "$ready_status" >> "$temp"
  printf 'READY_BODY_SHA256=%s\n' "$(k_hash_file "$ready_body")" >> "$temp"
  if [ "$ready_status" = 200 ] && k_ready_response_is_semantically_ready "$ready_body" "${K_EXPECTED_VERIFIER_IMAGE:-$K_P_VERIFIER_IMAGE}"; then
    printf 'READY_JSON_VALID=true\nREADY=true\n' >> "$temp"
  else
    printf 'READY_JSON_VALID=false\nREADY=false\n' >> "$temp"
  fi
  mv "$temp" "$snapshot_file"
  rm -rf "$body_dir"
  printf '%s\n' "$snapshot_file"
}

k_prepare_p_baseline() {
  local snapshot_file="$1"
  local runtime_dir="$K_EVIDENCE_DIR/p-verifier"

  K_APP_DIR="${K_APP_DIR:-$K_DEPLOY_ROOT/app}"
  export K_APP_DIR
  k_validate_app_path "$K_APP_DIR" || return 1
  k_validate_release_inputs P || return 1
  k_verify_bundle_in_verifier P "$runtime_dir" || return 1
  k_set_attestation_expectations P || return 1
  k_set_topology_expectations || return 1
  k_validate_topology_config || return 1
  k_require_clean_worktree || return 1
  k_collect_snapshot "$snapshot_file" || return 1
  k_validate_attestation "$snapshot_file"
}

k_attest_p() {
  K_EVIDENCE_DIR="${K_EVIDENCE_DIR:-$K_DEPLOY_ROOT/k-evidence}"
  K_APP_DIR="${K_APP_DIR:-$K_DEPLOY_ROOT/app}"
  export K_EVIDENCE_DIR K_APP_DIR
  mkdir -p "$K_EVIDENCE_DIR"
  k_validate_host_contract || return 1
  k_validate_database_endpoint "$K_APP_DIR" || return 1
  k_prepare_p_baseline "$K_EVIDENCE_DIR/p-attestation.snapshot"
}
