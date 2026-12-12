#!/usr/bin/env bash
# shellcheck shell=bash

k_validate_release_inputs() {
  local prefix="$1"
  local bundle_var="K_${prefix}_BUNDLE_FILE"
  local contract_var="K_${prefix}_CONTRACT_FILE"
  local release_var="K_${prefix}_RELEASE_ID"
  local verifier_var="K_${prefix}_VERIFIER_IMAGE"
  local bundle="${!bundle_var:-}"
  local contract="${!contract_var:-}"
  local release_id="${!release_var:-}"
  local verifier="${!verifier_var:-}"

  k_require_config_value "$bundle_var" || return 1
  k_require_config_value "$contract_var" || return 1
  k_require_config_value "$release_var" || return 1
  k_require_config_value "$verifier_var" || return 1
  k_validate_external_file "$bundle" "$bundle_var" || return 1
  k_validate_external_file "$contract" "$contract_var" || return 1
  k_require_sha64 "$release_var" "$release_id" || return 1
  k_require_immutable_image "$verifier_var" "$verifier" || return 1
}

k_validate_release_identity() {
  local prefix="$1"
  local bundle_var="K_${prefix}_BUNDLE_FILE"
  local contract_var="K_${prefix}_CONTRACT_FILE"
  local release_var="K_${prefix}_RELEASE_ID"
  local bundle_sha_var="K_${prefix}_BUNDLE_SHA256"
  local contract_sha_var="K_${prefix}_CONTRACT_SHA256"
  local app_sha_var="K_${prefix}_APP_SHA"
  local openpath_sha_var="K_${prefix}_OPENPATH_SHA"
  local rc_run_id_var="K_${prefix}_RC_RUN_ID"
  local bundle="${!bundle_var:-}"
  local contract="${!contract_var:-}"
  local release_id="${!release_var:-}"
  local bundle_sha="${!bundle_sha_var:-}"
  local contract_sha="${!contract_sha_var:-}"
  local app_sha="${!app_sha_var:-}"
  local openpath_sha="${!openpath_sha_var:-}"
  local rc_run_id="${!rc_run_id_var:-}"
  local actual_sha=""

  k_validate_release_inputs "$prefix" || return 1
  k_require_config_value "$bundle_sha_var" || return 1
  k_require_config_value "$contract_sha_var" || return 1
  k_require_config_value "$app_sha_var" || return 1
  k_require_config_value "$openpath_sha_var" || return 1
  k_require_config_value "$rc_run_id_var" || return 1
  k_require_sha64 "$bundle_sha_var" "$bundle_sha" || return 1
  k_require_sha64 "$contract_sha_var" "$contract_sha" || return 1
  k_require_sha40 "$app_sha_var" "$app_sha" || return 1
  k_require_sha40 "$openpath_sha_var" "$openpath_sha" || return 1
  [[ "$rc_run_id" =~ ^[0-9]+$ ]] || {
    k_error "$rc_run_id_var must be numeric"
    return 1
  }
  actual_sha="$(k_hash_file "$bundle")" || return 1
  [ "$actual_sha" = "$release_id" ] || {
    k_error "$bundle_var bytes do not hash to its exact releaseId"
    return 1
  }
  [ "$actual_sha" = "$bundle_sha" ] || {
    k_error "$bundle_var hash does not match its recorded identity"
    return 1
  }
  actual_sha="$(k_hash_file "$contract")" || return 1
  [ "$actual_sha" = "$contract_sha" ] || {
    k_error "$contract_var hash does not match its recorded identity"
    return 1
  }
}

k_validate_runtime_projection_file() {
  local runtime_file="$1"
  local require_rc_run_id="${2:-1}"
  local line=""
  local key=""
  local value=""
  local expected_key=""
  local known=0
  local -A seen=()

  [ -s "$runtime_file" ] || {
    k_error "Verifier runtime projection is missing: $runtime_file"
    return 1
  }
  while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" == *=* ]] || {
      k_error "Runtime projection contains a non-assignment line: $runtime_file"
      return 1
    }
    key="${line%%=*}"
    value="${line#*=}"
    [[ "$key" =~ ^[A-Z][A-Z0-9_]*$ ]] || {
      k_error "Runtime projection key is invalid: $key"
      return 1
    }
    known=0
    for expected_key in "${K_RUNTIME_PROJECTION_KEYS[@]}"; do
      [ "$key" = "$expected_key" ] && known=1
    done
    [ "$known" -eq 1 ] || {
      k_error "Runtime projection contains an unexpected key: $key"
      return 1
    }
    [ -z "${seen[$key]+present}" ] || {
      k_error "Runtime projection contains a duplicate key: $key"
      return 1
    }
    [[ "$value" =~ $K_RUNTIME_PROJECTION_VALUE_RE ]] || {
      k_error "Runtime projection contains an unsafe value for $key"
      return 1
    }
    seen["$key"]=1
  done < "$runtime_file"
  for expected_key in "${K_RUNTIME_PROJECTION_KEYS[@]}"; do
    if [ "$expected_key" = RC_RUN_ID ] && [ "$require_rc_run_id" = 0 ]; then
      continue
    fi
    [ -n "${seen[$expected_key]+present}" ] || {
      k_error "Runtime projection is missing $expected_key"
      return 1
    }
  done
}

k_hash_runtime_projection_file() {
  local runtime_file="$1"
  local normalized_file="$2"
  local key=""

  k_validate_runtime_projection_file "$runtime_file" || return 1
  : > "$normalized_file"
  for key in "${K_RUNTIME_PROJECTION_KEYS[@]}"; do
    printf '%s=%s\n' "$key" "$(k_read_required_file_value "$runtime_file" "$key")" >> "$normalized_file"
  done
  k_hash_file "$normalized_file"
}

k_validate_runtime_projection() {
  local prefix="$1"
  local runtime_file="$2"
  local field=""
  local expected=""
  local actual=""
  local release_var="K_${prefix}_RELEASE_ID"
  local app_var="K_${prefix}_APP_SHA"
  local openpath_var="K_${prefix}_OPENPATH_SHA"
  local contract_var="K_${prefix}_CONTRACT_SHA256"
  local verifier_var="K_${prefix}_VERIFIER_IMAGE"
  local runtime_hash_var="K_${prefix}_VERIFIER_RUNTIME_SHA256"
  local -a mappings=(
    "RELEASE_ID|$release_var"
    "APP_SHA|$app_var"
    "OPENPATH_SHA|$openpath_var"
    "OPENPATH_CONTRACT_SHA256|$contract_var"
    "RC_RUN_ID|K_${prefix}_RC_RUN_ID"
    "CLASSROOMPATH_GATEWAY_IMAGE|K_${prefix}_GATEWAY_IMAGE"
    "CLASSROOMPATH_MIGRATIONS_IMAGE|K_${prefix}_MIGRATIONS_IMAGE"
    "OPENPATH_FIREFOX_ASSETS_IMAGE|K_${prefix}_FIREFOX_ASSETS_IMAGE"
    "OPENPATH_API_IMAGE|K_${prefix}_OPENPATH_API_IMAGE"
    "CLASSROOMPATH_SPA_IMAGE|K_${prefix}_SPA_IMAGE"
    "CLASSROOMPATH_VERIFIER_IMAGE|$verifier_var"
  )
  local mapping=""
  local expected_name=""

  k_validate_runtime_projection_file "$runtime_file" || return 1
  actual="$(k_read_required_file_value "$runtime_file" IMAGE_SOURCE)" || return 1
  [ "$actual" = release-candidate ] || {
    k_error "$prefix runtime projection is not release-candidate"
    return 1
  }
  for mapping in "${mappings[@]}"; do
    field="${mapping%%|*}"
    expected_name="${mapping#*|}"
    expected="${!expected_name:-}"
    [ -n "$expected" ] || { k_error "$expected_name is required"; return 1; }
    actual="$(k_read_required_file_value "$runtime_file" "$field")" || return 1
    [ "$actual" = "$expected" ] || {
      k_error "$prefix runtime projection differs for $field"
      return 1
    }
  done
  for field in APP_SHA OPENPATH_SHA; do
    k_require_sha40 "$field" "$(k_read_required_file_value "$runtime_file" "$field")" || return 1
  done
  k_require_sha64 OPENPATH_CONTRACT_SHA256 "$(k_read_required_file_value "$runtime_file" OPENPATH_CONTRACT_SHA256)" || return 1
  for field in CLASSROOMPATH_GATEWAY_IMAGE CLASSROOMPATH_MIGRATIONS_IMAGE \
    OPENPATH_FIREFOX_ASSETS_IMAGE OPENPATH_API_IMAGE CLASSROOMPATH_SPA_IMAGE \
    CLASSROOMPATH_VERIFIER_IMAGE; do
    k_require_immutable_image "$field" "$(k_read_required_file_value "$runtime_file" "$field")" || return 1
  done
  if [ -n "${!runtime_hash_var:-}" ]; then
    k_require_sha64 "$runtime_hash_var" "${!runtime_hash_var}" || return 1
    [ "$(k_hash_file "$runtime_file")" = "${!runtime_hash_var}" ] || {
      k_error "$prefix verifier runtime projection hash differs"
      return 1
    }
  fi
}

k_verify_bundle_in_verifier() {
  local prefix="$1"
  local output_dir="$2"
  local bundle_var="K_${prefix}_BUNDLE_FILE"
  local contract_var="K_${prefix}_CONTRACT_FILE"
  local release_var="K_${prefix}_RELEASE_ID"
  local verifier_var="K_${prefix}_VERIFIER_IMAGE"
  local bundle="${!bundle_var:-}"
  local contract="${!contract_var:-}"
  local release_id="${!release_var:-}"
  local verifier="${!verifier_var:-}"
  local effective_path="${K_EFFECTIVE_HOST_PATH:-${PATH:-}}"
  local app_sha_var="K_${prefix}_APP_SHA"
  local rc_run_id_var="K_${prefix}_RC_RUN_ID"

  k_validate_release_identity "$prefix" || return 1
  mkdir -p "$output_dir"
  PATH="$effective_path" docker run --rm --user "$(id -u):$(id -g)" --entrypoint node \
    -v "$bundle:/tmp/classroompath-release-bundle.json:ro" \
    -v "$contract:/tmp/openpath-promotion-contract.json:ro" \
    -v "$output_dir:/tmp/classroompath-k-output:rw" \
    "$verifier" /app/scripts/release-bundle.mjs verify \
    --bundle-file /tmp/classroompath-release-bundle.json \
    --contract-file /tmp/openpath-promotion-contract.json \
    --release-id "$release_id" \
    --classroompath-sha "${!app_sha_var}" \
    --output-env /tmp/classroompath-k-output/runtime.env || {
      k_error "Immutable verifier rejected the exact $prefix Release Bundle"
      return 1
    }
  [ -s "$output_dir/runtime.env" ] || { k_error 'Verifier emitted no runtime projection'; return 1; }
  k_validate_runtime_projection_file "$output_dir/runtime.env" 0 || return 1
  printf 'RC_RUN_ID=%s\n' "${!rc_run_id_var:-}" >> "$output_dir/runtime.env"
  k_validate_runtime_projection "$prefix" "$output_dir/runtime.env" || return 1
  printf -v "K_${prefix}_VERIFIER_RUNTIME_FILE" '%s' "$output_dir/runtime.env"
  export "K_${prefix}_VERIFIER_RUNTIME_FILE"
}

k_load_runtime_projection() {
  local runtime_file="$1"
  local key=""
  local value=""

  k_validate_runtime_projection_file "$runtime_file" || return 1
  for key in "${K_RUNTIME_PROJECTION_KEYS[@]}"; do
    value="$(k_read_required_file_value "$runtime_file" "$key")" || return 1
    printf -v "$key" '%s' "$value"
    # shellcheck disable=SC2163 # key is a validated runtime variable name.
    export "$key"
  done
  export OPENPATH_FIREFOX_RELEASE_DIR="$K_FIREFOX_RELEASE_HOST_ROOT/current"
  export OPENPATH_FIREFOX_RELEASE_ROOT=/openpath-firefox-release
}

k_apply_runtime_projection() {
  local runtime_file="$1"
  local env_file="$2"
  local key=""
  local value=""

  k_validate_runtime_projection_file "$runtime_file" || return 1
  k_source_common_helper || return 1
  for key in "${K_RUNTIME_PROJECTION_KEYS[@]}"; do
    value="$(k_read_required_file_value "$runtime_file" "$key")" || return 1
    upsert_env_file_var "$env_file" "$key" "$value" || return 1
  done
  upsert_env_file_var "$env_file" OPENPATH_FIREFOX_RELEASE_DIR "$K_FIREFOX_RELEASE_HOST_ROOT/current" || return 1
  upsert_env_file_var "$env_file" OPENPATH_FIREFOX_RELEASE_ROOT /openpath-firefox-release || return 1
  k_load_runtime_projection "$runtime_file"
}

k_validate_compose_resolved_images() {
  local prefix="$1"
  local compose_file="$2"
  local env_file="$3"
  local gateway_var="K_${prefix}_GATEWAY_IMAGE"
  local api_var="K_${prefix}_OPENPATH_API_IMAGE"
  local spa_var="K_${prefix}_SPA_IMAGE"
  local expected_gateway="${!gateway_var:-}"
  local expected_api="${!api_var:-}"
  local expected_spa="${!spa_var:-}"
  local images=""
  local image=""
  local gateway_count=0
  local api_count=0
  local spa_count=0
  local count=0

  [ -f "$compose_file" ] || { k_error "Compose file is missing: $compose_file"; return 1; }
  k_require_immutable_image "$gateway_var" "$expected_gateway" || return 1
  k_require_immutable_image "$api_var" "$expected_api" || return 1
  k_require_immutable_image "$spa_var" "$expected_spa" || return 1
  images="$(PATH="$K_EFFECTIVE_HOST_PATH" docker compose --env-file "$env_file" -p "$K_COMPOSE_PROJECT" -f "$compose_file" config --images)" || {
    k_error 'Docker Compose could not resolve the release image pins'
    return 1
  }
  while IFS= read -r image; do
    [ -n "$image" ] || continue
    count=$((count + 1))
    k_require_immutable_image 'resolved Compose image' "$image" || return 1
    case "$image" in
      "$expected_gateway") gateway_count=$((gateway_count + 1)) ;;
      "$expected_api") api_count=$((api_count + 1)) ;;
      "$expected_spa") spa_count=$((spa_count + 1)) ;;
      *) k_error "Compose resolved an image outside the exact $prefix bundle: $image"; return 1 ;;
    esac
  done <<< "$images"
  [ "$count" -eq 4 ] && [ "$gateway_count" -eq 1 ] && [ "$api_count" -eq 2 ] && [ "$spa_count" -eq 1 ] || {
    k_error "Compose image resolution is incomplete or ambiguous: $images"
    return 1
  }
}

k_prepare_openpath_assets() {
  local release_runtime_helper="$K_HARNESS_DIR/lib/release-runtime.sh"
  local app_sha="${APP_SHA:-}"

  [ -f "$release_runtime_helper" ] || return 1
  k_source_common_helper || return 1
  # shellcheck source=lib/release-runtime.sh
  source "$release_runtime_helper"
  OPENPATH_FIREFOX_RELEASE_HOST_ROOT="$K_FIREFOX_RELEASE_HOST_ROOT"
  export OPENPATH_FIREFOX_RELEASE_HOST_ROOT
  PATH="$K_EFFECTIVE_HOST_PATH" prepare_openpath_firefox_assets_from_image "$OPENPATH_FIREFOX_ASSETS_IMAGE" "$app_sha"
}

k_validate_migration() {
  local repo="$1"
  local from_sha="$2"
  local to_sha="$3"
  local output="$4"

  [ -d "$repo" ] || { k_error "Migration repository is missing: $repo"; return 1; }
  k_require_sha40 MIGRATION_FROM_SHA "$from_sha" || return 1
  k_require_sha40 MIGRATION_TO_SHA "$to_sha" || return 1
  git -C "$repo" cat-file -e "$from_sha^{commit}" 2>/dev/null || {
    k_error "Migration source checkout does not contain the exact previous SHA: $from_sha"
    return 1
  }
  git -C "$repo" cat-file -e "$to_sha^{commit}" 2>/dev/null || {
    k_error "Migration source checkout does not contain the exact candidate SHA: $to_sha"
    return 1
  }
  [ -f "$K_HARNESS_DIR/lib/release-risk-policy.sh" ] || return 1
  # shellcheck source=lib/release-risk-policy.sh
  source "$K_HARNESS_DIR/lib/release-risk-policy.sh"
  release_risk_policy_classify_migration_risk_without_node "$repo" "$from_sha" "$to_sha"
  mkdir -p "$(dirname "$output")"
  {
    printf 'MIGRATION_RISK_LEVEL=%s\n' "${MIGRATION_RISK_LEVEL:-unknown}"
    printf 'MIGRATION_CHANGED_FILES=%s\n' "${MIGRATION_CHANGED_FILES:-}"
    printf 'MIGRATION_DESTRUCTIVE_FILES=%s\n' "${MIGRATION_DESTRUCTIVE_FILES:-}"
    printf 'MIGRATION_EXPAND_FILES=%s\n' "${MIGRATION_EXPAND_FILES:-}"
    printf 'MIGRATION_SAFE_FILES=%s\n' "${MIGRATION_SAFE_FILES:-}"
  } > "$output"
  [ "${MIGRATION_RISK_LEVEL:-}" = safe ] || {
    k_error "Migration risk is not safe: ${MIGRATION_RISK_LEVEL:-unknown}"
    return 1
  }
  k_info 'migration classifier returned safe'
}

k_run_state_cli() {
  local command_name="$1"
  local state_dir="$2"
  local verifier="$3"
  shift 3

  PATH="$K_EFFECTIVE_HOST_PATH" docker run --rm --user "$(id -u):$(id -g)" --entrypoint node \
    -v "$state_dir:/tmp/classroompath-release-state:rw" \
    "$verifier" /app/scripts/lib/release-bundle-state.mjs "$command_name" \
    --state-root /tmp/classroompath-release-state "$@"
}

k_persist_release_bundle() {
  local state_dir="$1"
  local bundle="$2"
  local contract="$3"
  local release_id="$4"
  local rc_run_id="$5"
  local verifier="$6"

  PATH="$K_EFFECTIVE_HOST_PATH" docker run --rm --user "$(id -u):$(id -g)" --entrypoint node \
    -v "$state_dir:/tmp/classroompath-release-state:rw" \
    -v "$bundle:/tmp/classroompath-release-bundle.json:ro" \
    -v "$contract:/tmp/openpath-promotion-contract.json:ro" \
    "$verifier" /app/scripts/lib/release-bundle-state.mjs persist \
    --state-root /tmp/classroompath-release-state \
    --bundle-file /tmp/classroompath-release-bundle.json \
    --contract-file /tmp/openpath-promotion-contract.json \
    --release-id "$release_id" --rc-run-id "$rc_run_id"
}

k_activate_release_bundle() {
  local state_dir="$1"
  local release_id="$2"
  local verifier="$3"

  PATH="$K_EFFECTIVE_HOST_PATH" docker run --rm --user "$(id -u):$(id -g)" --entrypoint node \
    -v "$state_dir:/tmp/classroompath-release-state:rw" \
    "$verifier" /app/scripts/lib/release-bundle-state.mjs activate \
    --state-root /tmp/classroompath-release-state --release-id "$release_id"
}

k_capture_previous_release() {
  local state_dir="$1"
  local verifier="$2"
  local current=""
  local previous=""

  k_run_state_cli capture-previous "$state_dir" "$verifier" >/dev/null || {
    k_error 'Unable to capture the exact current P as the durable rollback target'
    return 1
  }
  current="$(tr -d '\r\n' < "$state_dir/current" 2>/dev/null || true)"
  previous="$(tr -d '\r\n' < "$state_dir/previous" 2>/dev/null || true)"
  [ "$current" = "$K_PREVIOUS_RELEASE_ID" ] && [ "$previous" = "$current" ] || {
    k_error 'capture-previous did not persist P in both current and previous pointers'
    return 1
  }
}
