#!/usr/bin/env bash
# shellcheck shell=bash

k_load_config() {
  local config_file="$1"
  local line=""
  local key=""
  local value=""
  local -A seen=()

  [ -f "$config_file" ] || {
    k_error "Harness config does not exist: $config_file"
    return 1
  }
  k_validate_private_file_mode "$config_file" 'Harness config' || return 1
  K_CONFIG_FILE="$config_file"
  K_CONFIG_KEYS=()
  while IFS= read -r line || [ -n "$line" ]; do
    [ -z "$line" ] && continue
    [[ "$line" == \#* ]] && continue
    [[ "$line" == K_*=* ]] || {
      k_error 'Harness config contains an invalid or unsafe line'
      return 1
    }
    key="${line%%=*}"
    value="${line#*=}"
    [[ "$key" =~ ^K_[A-Z0-9_]+$ ]] || {
      k_error "Harness config key is invalid: $key"
      return 1
    }
    case "$key" in
      K_RUNTIME_SECRETS_FILE)
        # This is a path to a private operator-managed file. Its contents are
        # never parsed into evidence or sourced by the harness.
        ;;
      K_HARNESS_*|K_CONFIG_FILE|K_CONFIRM_STAGING_EQUIVALENT|K_*_OPTION|K_EFFECTIVE_HOST_PATH|K_SNAPSHOT_TEMP|K_RUNTIME_PROJECTION_KEYS|K_HOST_NODE_NPM_UNAVAILABLE|K_HOST_NODE_OBSERVED|K_HOST_NPM_OBSERVED|K_DOCKER_DAEMON_ID_OBSERVED|K_GATEWAY_DOWNLOAD_DEVICE_SHA256_OBSERVED|K_TRANSACTION_ID|K_PROVISION_ATTEMPT_*|K_PROVISION_RESOURCES_ABSENT_BEFORE|K_SAFETY_OUTCOME|K_EVIDENCE_OUTCOME|K_EVIDENCE_FAILURE_REASON|K_FORWARD_*|K_FAULT_*|K_RECOVERY_ATTEMPTED|K_RECOVERY_RESULT|K_RECOVERY_REQUIRED_AFTER_FORWARD|K_MANUAL_ROLLBACK*)
        k_error "Harness config attempts to override an internal variable: $key"
        return 1
        ;;
      K_*TOKEN*|K_*PASSWORD*|K_*SECRET*|K_*PRIVATE*|K_*AUTHORIZATION*)
        k_error "Secret-bearing config keys are forbidden: $key"
        return 1
        ;;
    esac
    [ -z "${seen[$key]+present}" ] || {
      k_error "Harness config contains a duplicate key: $key"
      return 1
    }
    seen["$key"]=1
    printf -v "$key" '%s' "$value"
    K_CONFIG_KEYS+=("$key")
  done < "$config_file"
}

k_validate_environment() {
  local deploy_root="${K_DEPLOY_ROOT:-}"
  local deploy_root_real=""
  local identity_real=""
  local host_id_real=""
  local config_real=""
  local actual_hash=""
  local marker_value=""

  [ "${K_ENVIRONMENT:-}" = "$K_HARNESS_ENVIRONMENT" ] || {
    k_error 'K_ENVIRONMENT must be exactly staging-equivalent'
    return 1
  }
  [[ "${K_ENVIRONMENT_ID:-}" =~ ^[A-Za-z0-9._-]+$ ]] || {
    k_error 'K_ENVIRONMENT_ID must be an explicit opaque environment identity'
    return 1
  }
  [ "${K_COMPOSE_PROJECT:-}" = "$K_HARNESS_COMPOSE_PROJECT" ] || {
    k_error 'K_COMPOSE_PROJECT must be classroompath-production on the isolated host'
    return 1
  }
  [ "${K_PRODUCTION_TARGET:-}" = false ] || {
    k_error 'K_PRODUCTION_TARGET must be false'
    return 1
  }
  [ "${K_RUNTIME_ENVIRONMENT:-}" = "$K_HARNESS_ENVIRONMENT" ] || {
    k_error 'K_RUNTIME_ENVIRONMENT must identify staging-equivalent'
    return 1
  }
  [ "${K_NORMAL_STAGING_ALLOWED:-}" = false ] || {
    k_error 'K_NORMAL_STAGING_ALLOWED must be false; the normal staging host is disqualified'
    return 1
  }
  [ "${K_RECOVERY_AUTHORITY_SCOPE:-}" = local-staging-equivalent ] || {
    k_error 'K_RECOVERY_AUTHORITY_SCOPE must be local-staging-equivalent'
    return 1
  }
  [[ "${K_DATABASE_IDENTITY:-}" =~ ^[A-Za-z0-9._:-]+$ ]] || {
    k_error 'K_DATABASE_IDENTITY must be an explicit non-secret isolated database identity'
    return 1
  }
  [ "${K_DATABASE_SCOPE:-}" = staging-equivalent ] || {
    k_error 'K_DATABASE_SCOPE must be staging-equivalent'
    return 1
  }
  [ "${K_CREDENTIALS_SCOPE:-}" = staging-equivalent ] || {
    k_error 'K_CREDENTIALS_SCOPE must be staging-equivalent'
    return 1
  }
  k_require_sha64 K_DATABASE_ENDPOINT_SHA256 "${K_DATABASE_ENDPOINT_SHA256:-}" || return 1
  [ "${K_GATEWAY_DOWNLOAD_HOST_ROOT:-}" = /srv/classroompath/downloads ] || {
    k_error 'K_GATEWAY_DOWNLOAD_HOST_ROOT must preserve the production bind-mount path'
    return 1
  }
  case "${K_CONTAINER_PLATFORM:-}" in
    linux/amd64|linux/arm64) ;;
    *) k_error 'K_CONTAINER_PLATFORM must be explicitly linux/amd64 or linux/arm64'; return 1 ;;
  esac
  [[ "${K_DOCKER_DAEMON_ID:-}" =~ ^[A-Za-z0-9._:-]+$ ]] || {
    k_error 'K_DOCKER_DAEMON_ID must identify the isolated Docker daemon explicitly'
    return 1
  }
  k_require_sha64 K_GATEWAY_DOWNLOAD_DEVICE_SHA256 "${K_GATEWAY_DOWNLOAD_DEVICE_SHA256:-}" || return 1
  [[ "${K_BASE_URL:-}" =~ ^https?://[^[:space:]]+$ ]] || {
    k_error 'K_BASE_URL must be an explicit test URL'
    return 1
  }
  k_require_sha64 K_BASE_URL_SHA256 "${K_BASE_URL_SHA256:-}" || return 1
  [ "$(k_hash_text "$K_BASE_URL")" = "$K_BASE_URL_SHA256" ] || {
    k_error 'K_BASE_URL identity hash does not match the requested environment'
    return 1
  }
  [[ "${K_NETWORK_PREFLIGHT_URL:-}" =~ ^https?://[^[:space:]]+$ ]] || {
    k_error 'K_NETWORK_PREFLIGHT_URL must be an explicit registry/network test URL'
    return 1
  }
  [[ "$deploy_root" = /* ]] || {
    k_error 'K_DEPLOY_ROOT must be an absolute path'
    return 1
  }
  [ -d "$deploy_root" ] || {
    k_error "K_DEPLOY_ROOT does not exist: $deploy_root"
    return 1
  }
  deploy_root_real="$(k_canonical_dir "$deploy_root")" || {
    k_error 'K_DEPLOY_ROOT cannot be canonicalized'
    return 1
  }
  [ "$deploy_root_real" != / ] || {
    k_error 'K_DEPLOY_ROOT must not be filesystem root'
    return 1
  }
  k_require_sha64 K_DEPLOY_ROOT_SHA256 "${K_DEPLOY_ROOT_SHA256:-}" || return 1
  actual_hash="$(k_hash_text "$deploy_root_real")"
  [ "$actual_hash" = "$K_DEPLOY_ROOT_SHA256" ] || {
    k_error 'K_DEPLOY_ROOT identity hash does not match this host'
    return 1
  }

  identity_real="$(k_canonical_file "${K_IDENTITY_FILE:-}")" || {
    k_error 'K_IDENTITY_FILE must be a non-symlink regular file'
    return 1
  }
  host_id_real="$(k_canonical_file "${K_HOST_ID_FILE:-}")" || {
    k_error 'K_HOST_ID_FILE must be a non-symlink regular file'
    return 1
  }
  [ "${K_HOST_ID_KIND:-}" = system-machine-id ] || {
    k_error 'K_HOST_ID_KIND must be system-machine-id'
    return 1
  }
  case "$host_id_real" in
    /etc/machine-id|/var/lib/dbus/machine-id)
      ;;
    *)
      k_error 'K_HOST_ID_FILE must be the host machine-id path'
      return 1
      ;;
  esac
  config_real="$(k_canonical_file "${K_CONFIG_FILE:-}")" || {
    k_error 'Harness config must be a non-symlink regular file'
    return 1
  }
  if k_is_under "$identity_real" "$deploy_root_real" ||
    k_is_under "$host_id_real" "$deploy_root_real" ||
    k_is_under "$config_real" "$deploy_root_real"; then
    k_error 'Identity/config files must be outside the deploy root'
    return 1
  fi
  k_validate_private_file_mode "$identity_real" 'Durable environment identity marker' || return 1
  k_validate_private_file_mode "$config_real" 'Harness config' || return 1

  k_require_sha64 K_IDENTITY_FILE_SHA256 "${K_IDENTITY_FILE_SHA256:-}" || return 1
  actual_hash="$(k_hash_file "$identity_real")"
  [ "$actual_hash" = "$K_IDENTITY_FILE_SHA256" ] || {
    k_error 'Durable environment identity file hash does not match this host'
    return 1
  }
  k_validate_snapshot_no_secrets "$identity_real" || return 1
  k_require_sha64 K_HOST_ID_SHA256 "${K_HOST_ID_SHA256:-}" || return 1
  actual_hash="$(k_hash_file "$host_id_real")"
  [ "$actual_hash" = "$K_HOST_ID_SHA256" ] || {
    k_error 'Host identity hash does not match this host'
    return 1
  }

  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_VERSION)" || return 1
  [ "$marker_value" = 1 ] || { k_error 'Unsupported environment marker version'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_ID)" || return 1
  [ "$marker_value" = "$K_ENVIRONMENT_ID" ] || { k_error 'Environment marker ID mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_PRODUCTION_TARGET)" || return 1
  [ "$marker_value" = false ] || { k_error 'Environment marker identifies production'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_HOST_ID_SHA256)" || return 1
  [ "$marker_value" = "$K_HOST_ID_SHA256" ] || { k_error 'Environment marker host mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_DEPLOY_ROOT_SHA256)" || return 1
  [ "$marker_value" = "$K_DEPLOY_ROOT_SHA256" ] || { k_error 'Environment marker root mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_COMPOSE_PROJECT)" || return 1
  [ "$marker_value" = "$K_COMPOSE_PROJECT" ] || { k_error 'Environment marker Compose project mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_NORMAL_STAGING_ALLOWED)" || return 1
  [ "$marker_value" = false ] || { k_error 'Environment marker permits the normal staging host'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_RECOVERY_AUTHORITY_SCOPE)" || return 1
  [ "$marker_value" = "$K_RECOVERY_AUTHORITY_SCOPE" ] || { k_error 'Environment marker recovery scope mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_DATABASE_IDENTITY)" || return 1
  [ "$marker_value" = "$K_DATABASE_IDENTITY" ] || { k_error 'Environment marker database identity mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_DATABASE_ENDPOINT_SHA256)" || return 1
  [ "$marker_value" = "$K_DATABASE_ENDPOINT_SHA256" ] || { k_error 'Environment marker database endpoint mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_DATABASE_SCOPE)" || return 1
  [ "$marker_value" = "$K_DATABASE_SCOPE" ] || { k_error 'Environment marker database scope mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_CREDENTIALS_SCOPE)" || return 1
  [ "$marker_value" = "$K_CREDENTIALS_SCOPE" ] || { k_error 'Environment marker credentials scope mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_DOCKER_DAEMON_ID)" || return 1
  [ "$marker_value" = "$K_DOCKER_DAEMON_ID" ] || { k_error 'Environment marker Docker daemon mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_GATEWAY_DOWNLOAD_DEVICE_SHA256)" || return 1
  [ "$marker_value" = "$K_GATEWAY_DOWNLOAD_DEVICE_SHA256" ] || { k_error 'Environment marker filesystem identity mismatch'; return 1; }
  marker_value="$(k_read_required_file_value "$identity_real" STAGING_EQUIVALENT_BASE_URL_SHA256)" || return 1
  [ "$marker_value" = "$K_BASE_URL_SHA256" ] || { k_error 'Environment marker URL mismatch'; return 1; }
  k_info 'staging-equivalent fence passed; production authority is not consulted'
}

k_validate_effective_host_path() {
  local effective_path="${1:-${PATH:-}}"
  local command_name=""

  [ -n "$effective_path" ] || { k_error 'Effective host PATH is empty'; return 1; }
  if PATH="$effective_path" command -v node >/dev/null 2>&1; then
    k_error 'node is available in the effective host PATH'
    return 1
  fi
  if PATH="$effective_path" command -v npm >/dev/null 2>&1; then
    k_error 'npm is available in the effective host PATH'
    return 1
  fi
  if declare -p PRODUCTION_HOST_REQUIRED_COMMANDS >/dev/null 2>&1; then
    for command_name in "${PRODUCTION_HOST_REQUIRED_COMMANDS[@]}"; do
      PATH="$effective_path" command -v "$command_name" >/dev/null 2>&1 || {
        k_error "Required host command is unavailable in the effective PATH: $command_name"
        return 1
      }
    done
  fi
  return 0
}

k_build_effective_host_path() {
  local allowlist_dir=""
  local command_name=""
  local command_path=""

  k_source_host_contract || return 1
  allowlist_dir="$(mktemp -d "${TMPDIR:-/tmp}/classroompath-k-host-path.XXXXXX")" || return 1
  for command_name in "${PRODUCTION_HOST_REQUIRED_COMMANDS[@]}"; do
    command_path="$(command -v "$command_name" || true)"
    [ -n "$command_path" ] || {
      rm -rf "$allowlist_dir"
      k_error "Cannot construct host allow-list; command is unavailable: $command_name"
      return 1
    }
    ln -s "$command_path" "$allowlist_dir/$command_name" || {
      rm -rf "$allowlist_dir"
      return 1
    }
  done
  if ! k_validate_effective_host_path "$allowlist_dir"; then
    rm -rf "$allowlist_dir"
    return 1
  fi
  printf '%s\n' "$allowlist_dir"
}

k_validate_host_contract() {
  local report_path="${K_EVIDENCE_DIR:-$K_DEPLOY_ROOT/k-evidence}/host-contract.json"
  local isolation_report="${K_EVIDENCE_DIR:-$K_DEPLOY_ROOT/k-evidence}/host-isolation.env"
  local effective_path=""
  local actual_daemon_id=""
  local actual_device_sha256=""
  local host_node_observed=absent
  local host_npm_observed=absent
  local operator_path="${PATH:-}"

  mkdir -p "$(dirname "$report_path")"
  if PATH="$operator_path" command -v node >/dev/null 2>&1; then host_node_observed=present; fi
  if PATH="$operator_path" command -v npm >/dev/null 2>&1; then host_npm_observed=present; fi
  k_validate_configured_path K_GATEWAY_DOWNLOAD_HOST_ROOT || return 1
  [ -d "$K_GATEWAY_DOWNLOAD_HOST_ROOT" ] || {
    k_error "Production gateway bind-mount root is missing: $K_GATEWAY_DOWNLOAD_HOST_ROOT"
    return 1
  }
  [ ! -L "$K_GATEWAY_DOWNLOAD_HOST_ROOT" ] || {
    k_error 'Production gateway bind-mount root must not be a symlink'
    return 1
  }
  k_source_host_contract || return 1
  effective_path="$(k_build_effective_host_path)" || return 1
  K_EFFECTIVE_HOST_PATH="$effective_path"
  if ! PRODUCTION_HOST_NETWORK_URL="$K_NETWORK_PREFLIGHT_URL" \
    PATH="$effective_path" production_host_contract_validate \
    "$K_DEPLOY_ROOT" "${K_DISK_THRESHOLD_PERCENT:-80}" "$report_path"; then
    rm -rf "$effective_path"
    return 1
  fi
  if PATH="$effective_path" command -v node >/dev/null 2>&1 ||
    PATH="$effective_path" command -v npm >/dev/null 2>&1; then
    rm -rf "$effective_path"
    k_error 'Host Node/npm exclusion was not proven'
    return 1
  fi
  actual_daemon_id="$(PATH="$effective_path" docker info --format '{{.ID}}' 2>/dev/null | tr -d '\r\n')" || {
    rm -rf "$effective_path"
    k_error 'Unable to identify the Docker daemon used by the staging-equivalent host'
    return 1
  }
  [ "$actual_daemon_id" = "$K_DOCKER_DAEMON_ID" ] || {
    rm -rf "$effective_path"
    k_error 'Docker daemon identity does not match the durable staging-equivalent fence'
    return 1
  }
  actual_device_sha256="$(PATH="$effective_path" k_hash_filesystem_device "$K_GATEWAY_DOWNLOAD_HOST_ROOT")" || {
    rm -rf "$effective_path"
    k_error 'Unable to identify the filesystem backing the production bind-mount root'
    return 1
  }
  [ "$actual_device_sha256" = "$K_GATEWAY_DOWNLOAD_DEVICE_SHA256" ] || {
    rm -rf "$effective_path"
    k_error 'Gateway bind-mount filesystem identity does not match the durable fence'
    return 1
  }
  (
    umask 077
    {
      printf 'STAGING_EQUIVALENT_DOCKER_DAEMON_ID=%s\n' "$actual_daemon_id"
      printf 'STAGING_EQUIVALENT_GATEWAY_DOWNLOAD_DEVICE_SHA256=%s\n' "$actual_device_sha256"
      printf 'STAGING_EQUIVALENT_COMPOSE_PROJECT=%s\n' "$K_COMPOSE_PROJECT"
      printf 'HOST_NODE_OBSERVED=%s\n' "$host_node_observed"
      printf 'HOST_NPM_OBSERVED=%s\n' "$host_npm_observed"
      printf 'EFFECTIVE_HOST_NODE=unavailable\n'
      printf 'EFFECTIVE_HOST_NPM=unavailable\n'
      printf 'STAGING_EQUIVALENT_HOST_NODE_NPM_UNAVAILABLE=true\n'
    } > "$isolation_report"
    chmod 600 "$isolation_report"
  ) || {
    rm -rf "$effective_path"
    return 1
  }
  K_HOST_NODE_NPM_UNAVAILABLE=true
  K_HOST_NODE_OBSERVED="$host_node_observed"
  K_HOST_NPM_OBSERVED="$host_npm_observed"
  K_DOCKER_DAEMON_ID_OBSERVED="$actual_daemon_id"
  K_GATEWAY_DOWNLOAD_DEVICE_SHA256_OBSERVED="$actual_device_sha256"
  PATH="$effective_path"
  export K_EFFECTIVE_HOST_PATH K_HOST_NODE_NPM_UNAVAILABLE PATH
  export K_HOST_NODE_OBSERVED K_HOST_NPM_OBSERVED
  export K_DOCKER_DAEMON_ID_OBSERVED K_GATEWAY_DOWNLOAD_DEVICE_SHA256_OBSERVED
}

k_require_clean_worktree() {
  local app_dir="${K_APP_DIR:-}"
  local status=""

  [ -e "$app_dir/.git" ] && [ ! -L "$app_dir/.git" ] || {
    k_error "Application checkout is missing or has a symlinked .git: $app_dir"
    return 1
  }
  if [ -e "$app_dir/config/.env.bak-billingfix-20260623" ]; then
    k_error 'Protected config/.env.bak-billingfix-20260623 is present; refusing to touch this worktree'
    return 1
  fi
  status="$(git -C "$app_dir" status --porcelain=v1 --untracked-files=all)"
  [ -z "$status" ] || {
    k_error 'Application checkout is not clean; refusing to let git clean remove operator files'
    printf '%s\n' "$status" >&2
    return 1
  }
}

k_validate_app_path() {
  local app_dir="$1"
  local deploy_root_real=""
  local app_dir_real=""

  [ -n "$app_dir" ] || { k_error 'Application checkout path is required'; return 1; }
  [[ "$app_dir" = /* ]] || { k_error 'Application checkout path must be absolute'; return 1; }
  deploy_root_real="$(k_canonical_dir "$K_DEPLOY_ROOT")" || return 1
  if [ -e "$app_dir" ]; then
    app_dir_real="$(k_canonical_dir "$app_dir")" || return 1
  else
    app_dir_real="$(k_canonical_dir "$(dirname "$app_dir")")/${app_dir##*/}"
  fi
  k_is_under "$app_dir_real" "$deploy_root_real" || {
    k_error 'Application checkout must remain below the fenced deploy root'
    return 1
  }
  [ "$app_dir_real" != "$deploy_root_real" ] || {
    k_error 'Application checkout must not be the deploy root itself'
    return 1
  }
}

k_checkout_exact_release() {
  local app_dir="$1"
  local release_sha="$2"
  local source_url="${3:-${K_REPOSITORY_URL:-}}"
  local actual_sha=""
  local expected_openpath="${4:-}"

  k_require_sha40 release_sha "$release_sha" || return 1
  k_validate_app_path "$app_dir" || return 1
  if [ -e "$app_dir" ]; then
    [ -e "$app_dir/.git" ] || {
      k_error "Existing application path is not a Git checkout: $app_dir"
      return 1
    }
    K_APP_DIR="$app_dir"
    k_require_clean_worktree || return 1
  else
    [ -n "$source_url" ] || {
      k_error 'K_REPOSITORY_URL is required to create the exact release checkout'
      return 1
    }
    mkdir -p "$(dirname "$app_dir")"
    git clone --no-tags --no-checkout "$source_url" "$app_dir" || return 1
  fi
  git -C "$app_dir" fetch --no-tags origin "$release_sha" || {
    k_error "Exact release object is unavailable from origin: $release_sha"
    return 1
  }
  git -C "$app_dir" cat-file -e "$release_sha^{commit}" || {
    k_error "Exact release commit is not present after fetch: $release_sha"
    return 1
  }
  git -C "$app_dir" checkout --detach "$release_sha" || return 1
  git -C "$app_dir" submodule sync --recursive || return 1
  git -C "$app_dir" submodule update --init --recursive --force || return 1
  actual_sha="$(git -C "$app_dir" rev-parse HEAD)" || return 1
  [ "$actual_sha" = "$release_sha" ] || {
    k_error 'Checkout identity differs from the requested exact SHA'
    return 1
  }
  if [ -n "$expected_openpath" ]; then
    k_require_sha40 expected_openpath "$expected_openpath" || return 1
    actual_sha="$(git -C "$app_dir" rev-parse HEAD:upstream/openpath)" || return 1
    [ "$actual_sha" = "$expected_openpath" ] || {
      k_error 'Checked-out OpenPath gitlink differs from the Release Bundle'
      return 1
    }
  fi
  K_APP_DIR="$app_dir"
  export K_APP_DIR
  k_require_clean_worktree
}

k_require_mutation_confirmation() {
  [ "${K_CONFIRM_STAGING_EQUIVALENT:-0}" = 1 ] || {
    k_error 'Mutating commands require --confirm-staging-equivalent'
    return 1
  }
  k_validate_environment
}

k_validate_runtime_secrets_path() {
  local app_dir="$1"

  k_validate_configured_path K_RUNTIME_SECRETS_FILE || return 1
  case "$K_RUNTIME_SECRETS_FILE" in
    "$app_dir"|"$app_dir"/*)
      k_error 'Runtime secrets must be outside APP_DIR'
      return 1
      ;;
  esac
  [ "${K_RUNTIME_SECRETS_FILE##*/}" != .env.bak-billingfix-20260623 ] || {
    k_error 'The protected billing backup file is not a runtime secrets source'
    return 1
  }
  k_validate_external_file "$K_RUNTIME_SECRETS_FILE" 'Runtime secrets file' || return 1
  k_validate_private_file_mode "$K_RUNTIME_SECRETS_FILE" 'Runtime secrets file'
}

k_runtime_secret_value() {
  local expected_key="$1"
  local required="${2:-required}"
  local line=""
  local key=""
  local value=""
  local count=0

  while IFS= read -r line || [ -n "$line" ]; do
    [ -n "$line" ] || continue
    [[ "$line" == \#* ]] && continue
    [[ "$line" == *=* ]] || {
      k_error 'Runtime secrets file contains an invalid assignment'
      return 1
    }
    key="${line%%=*}"
    value="${line#*=}"
    [ "$key" = "$expected_key" ] || continue
    count=$((count + 1))
    printf '%s\n' "$value"
  done < "$K_RUNTIME_SECRETS_FILE"
  if [ "$count" -eq 0 ] && [ "$required" = optional ]; then
    return 0
  fi
  [ "$count" -eq 1 ] || {
    k_error "Runtime secrets file must contain exactly one $expected_key assignment"
    return 1
  }
}

k_load_runtime_secrets() {
  local app_dir="${K_APP_DIR:-$K_DEPLOY_ROOT/app}"
  local ghcr_username=""
  local ghcr_token=""
  local runtime_name=""
  local runtime_value=""

  K_APP_DIR="$app_dir"
  export K_APP_DIR
  k_validate_database_endpoint "$app_dir" || return 1
  ghcr_username="$(k_runtime_secret_value GHCR_USERNAME)" || return 1
  ghcr_token="$(k_runtime_secret_value GHCR_TOKEN)" || return 1
  [ -n "$ghcr_username" ] || { k_error 'GHCR_USERNAME is empty in the private runtime secrets file'; return 1; }
  [ -n "$ghcr_token" ] || { k_error 'GHCR_TOKEN is empty in the private runtime secrets file'; return 1; }
  GHCR_USERNAME="$ghcr_username"
  GHCR_TOKEN="$ghcr_token"
  export GHCR_USERNAME GHCR_TOKEN

  for runtime_name in "${K_FORWARD_RUNTIME_ENV_NAMES[@]}"; do
    runtime_value="$(k_runtime_secret_value "$runtime_name" optional)" || return 1
    printf -v "$runtime_name" '%s' "$runtime_value"
  done
}

k_validate_database_endpoint() {
  local app_dir="$1"
  local database_url=""

  K_APP_DIR="$app_dir"
  export K_APP_DIR
  k_validate_runtime_secrets_path "$app_dir" || return 1
  database_url="$(k_runtime_secret_value DATABASE_URL)" || return 1
  [ "$(k_hash_text "$database_url")" = "$K_DATABASE_ENDPOINT_SHA256" ] || {
    k_error 'Private runtime DATABASE_URL does not match the fenced staging-equivalent database endpoint'
    return 1
  }
}

k_validate_firefox_release_root() {
  local root="${K_FIREFOX_RELEASE_HOST_ROOT:-}"
  local parent=""
  local root_real=""
  local deploy_root_real=""

  k_validate_configured_path K_FIREFOX_RELEASE_HOST_ROOT || return 1
  parent="$(dirname "$root")"
  deploy_root_real="$(k_canonical_dir "$K_DEPLOY_ROOT")" || return 1
  k_is_under "$parent" "$deploy_root_real" || {
    k_error 'K_FIREFOX_RELEASE_HOST_ROOT parent must be below K_DEPLOY_ROOT'
    return 1
  }
  mkdir -p "$parent"
  root_real="$(k_canonical_dir "$parent")/${root##*/}"
  k_is_under "$root_real" "$deploy_root_real" || {
    k_error 'K_FIREFOX_RELEASE_HOST_ROOT must be below K_DEPLOY_ROOT'
    return 1
  }
  [ "$root_real" != "$deploy_root_real" ] || {
    k_error 'K_FIREFOX_RELEASE_HOST_ROOT must not be K_DEPLOY_ROOT'
    return 1
  }
  mkdir -p "$root"
}
