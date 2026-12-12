#!/usr/bin/env bash
# shellcheck shell=bash

K_HARNESS_CONTRACT_VERSION=1
K_HARNESS_SCHEMA_VERSION=1
K_HARNESS_COMPOSE_PROJECT=classroompath-production
K_HARNESS_ENVIRONMENT=staging-equivalent
# Contract defaults are intentionally literal and auditable:
# K_ENVIRONMENT=staging-equivalent
# K_COMPOSE_PROJECT=classroompath-production
K_HARNESS_MAX_RECORD_BYTES=16384
K_HARNESS_MAX_EVIDENCE_BYTES=1048576
K_RUNTIME_PROJECTION_KEYS=(
  RELEASE_ID
  IMAGE_SOURCE
  APP_SHA
  OPENPATH_SHA
  OPENPATH_CONTRACT_SHA256
  CLASSROOMPATH_GATEWAY_IMAGE
  CLASSROOMPATH_MIGRATIONS_IMAGE
  OPENPATH_FIREFOX_ASSETS_IMAGE
  OPENPATH_API_IMAGE
  OPENPATH_VERSION
  OPENPATH_LINUX_AGENT_VERSION
  OPENPATH_LINUX_AGENT_APT_SUITE
  CLASSROOMPATH_SPA_IMAGE
  CLASSROOMPATH_VERIFIER_IMAGE
  OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION
  OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT
  OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG
  OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256
  RC_RUN_ID
)
K_RUNTIME_PROJECTION_VALUE_RE='^[A-Za-z0-9_@%+=:,./-]+$'
# This is the application-runtime configuration contract forwarded by the
# production workflow.  Transport and deployment identity variables remain
# explicit arguments to the streamed executor and are intentionally excluded.
K_FORWARD_RUNTIME_ENV_NAMES=(
  CP_BILLING_MODE
  CP_PLATFORM_ADMIN_EMAILS
  CP_CLIENT_CANARY_ADMIN_TOKEN
  VAPID_PUBLIC_KEY
  VAPID_PRIVATE_KEY
  VAPID_CONTACT
  STRIPE_SECRET_KEY
  STRIPE_WEBHOOK_SECRET
  STRIPE_ANNUAL_PRICE_1_10
  STRIPE_ANNUAL_PRICE_11_25
  STRIPE_ANNUAL_PRICE_26_50
  STRIPE_ANNUAL_PRICE_51_100
  STRIPE_ONBOARDING_PRICE_1_25
  STRIPE_ONBOARDING_PRICE_26_100
  STRIPE_PILOT_PRICE
  CP_EMAIL_PREFLIGHT_ALLOW_DAILY_QUOTA
)

k_error() {
  printf '[staging-equivalent] ERROR: %s\n' "$*"
  return 1
}

k_info() {
  printf '[staging-equivalent] %s\n' "$*"
}

k_require_external_output_path() {
  local name="$1"
  local path="${!name:-}"
  local parent=""
  local parent_real=""
  local deploy_root_real=""
  local candidate_real=""

  k_validate_configured_path "$name" || return 1
  parent="$(dirname "$path")"
  [ -d "$parent" ] || {
    k_error "$name parent directory does not exist: $parent"
    return 1
  }
  parent_real="$(k_canonical_dir "$parent")" || return 1
  deploy_root_real="$(k_canonical_dir "$K_DEPLOY_ROOT")" || return 1
  candidate_real="$parent_real/$(basename "$path")"
  if k_is_under "$candidate_real" "$deploy_root_real"; then
    k_error "$name must be outside the fenced deploy root"
    return 1
  fi
  if [ -e "$path" ] && [ ! -f "$path" ]; then
    k_error "$name exists but is not a regular file"
    return 1
  fi
  return 0
}

k_json_escape() {
  local value="${1:-}"

  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//$'\t'/\\t}"
  value="${value//$'\r'/\\r}"
  value="${value//$'\n'/\\n}"
  printf '%s' "$value"
}

k_hash_file() {
  sha256sum "$1" | awk '{ print $1; exit }'
}

k_hash_text() {
  printf '%s' "$1" | sha256sum | awk '{ print $1; exit }'
}

k_generate_transaction_id() {
  printf '%s' "$(date -u +%s%N)-$$-${RANDOM:-0}" | sha256sum | awk '{ print $1; exit }'
}

k_require_transaction_id() {
  local transaction_id="${1:-}"

  [[ "$transaction_id" =~ ^[0-9a-f]{64}$ ]] || {
    k_error 'Deployment transaction ID must be a full lowercase 64-character SHA-256 value'
    return 1
  }
}

k_hash_filesystem_device() {
  local path="$1"
  local device=""

  device="$(df -P "$path" | awk 'NR == 2 { print $1; exit }')" || return 1
  [ -n "$device" ] || return 1
  k_hash_text "$device"
}

k_require_sha40() {
  local label="$1"
  local value="${2:-}"

  if [[ ! "$value" =~ ^[0-9a-f]{40}$ ]]; then
    k_error "$label must be a full lowercase 40-character Git SHA"
    return 1
  fi
}

k_require_sha64() {
  local label="$1"
  local value="${2:-}"

  if [[ ! "$value" =~ ^[0-9a-f]{64}$ ]]; then
    k_error "$label must be a lowercase 64-character SHA-256"
    return 1
  fi
}

k_contains_secret_shape() {
  local value="${1:-}"

  value="${value^^}"
  [[ "$value" =~ (PASSWORD|TOKEN|SECRET|PRIVATE[[:space:]]+KEY|AUTHORIZATION|BEGIN[[:space:]]+PRIVATE|DATABASE_URL|API_KEY) ]]
}

k_require_immutable_image() {
  local label="$1"
  local value="${2:-}"

  if [[ ! "$value" =~ @sha256:[0-9a-f]{64}$ ]]; then
    k_error "$label must be pinned by an immutable digest"
    return 1
  fi
}

k_read_file_value() {
  local file="$1"
  local key="$2"
  local value=""

  [ -f "$file" ] || return 1
  value="$(awk -F= -v expected_key="$key" '
    $1 == expected_key {
      print substr($0, index($0, "=") + 1)
      count++
    }
    END {
      if (count != 1) exit 1
    }
  ' "$file")" || return 1
  printf '%s\n' "$value"
}

k_read_required_file_value() {
  local file="$1"
  local key="$2"
  local value=""

  value="$(k_read_file_value "$file" "$key")" || {
    k_error "Missing or duplicated $key in $file"
    return 1
  }
  [ -n "$value" ] || {
    k_error "$key in $file must not be empty"
    return 1
  }
  printf '%s\n' "$value"
}

k_read_consistent_file_value() {
  local file="$1"
  local key="$2"

  awk -F= -v expected_key="$key" '
    $1 == expected_key {
      value = substr($0, index($0, "=") + 1)
      if (!found) {
        expected = value
        found = 1
      } else if (value != expected) {
        inconsistent = 1
      }
    }
    END {
      if (!found || inconsistent) exit 1
      print expected
    }
  ' "$file"
}

k_is_under() {
  local child="$1"
  local parent="$2"

  case "$child" in
    "$parent"|"$parent"/*) return 0 ;;
    *) return 1 ;;
  esac
}

k_canonical_dir() {
  (cd "$1" 2>/dev/null && pwd -P)
}

k_canonical_file() {
  local path="$1"
  local parent=""

  [ -f "$path" ] || return 1
  [ ! -L "$path" ] || return 1
  parent="$(k_canonical_dir "$(dirname "$path")")" || return 1
  printf '%s/%s\n' "$parent" "${path##*/}"
}

k_validate_private_file_mode() {
  local file="$1"
  local label="$2"
  local mode=""

  mode="$(stat -c '%a' -- "$file" 2>/dev/null)" || {
    k_error "$label mode cannot be inspected"
    return 1
  }
  [ "$mode" = 600 ] || {
    k_error "$label must have mode 0600 (observed 0$mode)"
    return 1
  }
}

k_validate_external_file() {
  local file="$1"
  local label="$2"
  local file_real=""
  local deploy_root_real=""

  [ -f "$file" ] && [ ! -L "$file" ] || {
    k_error "$label must be a non-symlink regular file"
    return 1
  }
  file_real="$(k_canonical_file "$file")" || return 1
  deploy_root_real="$(k_canonical_dir "$K_DEPLOY_ROOT")" || return 1
  if k_is_under "$file_real" "$deploy_root_real"; then
    k_error "$label must be outside the fenced deploy root"
    return 1
  fi
  return 0
}

k_validate_external_directory() {
  local directory="$1"
  local label="$2"
  local directory_real=""
  local deploy_root_real=""

  [ -d "$directory" ] && [ ! -L "$directory" ] || {
    k_error "$label must be a non-symlink directory"
    return 1
  }
  directory_real="$(k_canonical_dir "$directory")" || return 1
  deploy_root_real="$(k_canonical_dir "$K_DEPLOY_ROOT")" || return 1
  if k_is_under "$directory_real" "$deploy_root_real"; then
    k_error "$label must be outside the fenced deploy root"
    return 1
  fi
  return 0
}

k_source_host_contract() {
  local helper="$K_HARNESS_DIR/lib/production-host-contract.sh"

  [ -f "$helper" ] || { k_error "Host contract helper is missing: $helper"; return 1; }
  # shellcheck source=lib/production-host-contract.sh
  source "$helper"
}

k_require_config_value() {
  local name="$1"
  [ -n "${!name:-}" ] || { k_error "$name is required in the harness config"; return 1; }
}

k_validate_snapshot_no_secrets() {
  local snapshot_file="$1"
  local line=""

  while IFS= read -r line || [ -n "$line" ]; do
    if k_contains_secret_shape "$line"; then
      k_error "Snapshot contains secret-shaped content: $snapshot_file"
      return 1
    fi
    [ "${#line}" -le "$K_HARNESS_MAX_RECORD_BYTES" ] || {
      k_error 'Snapshot field exceeds bounded evidence size'
      return 1
    }
  done < "$snapshot_file"
}

k_source_common_helper() {
  local helper="$K_HARNESS_DIR/lib/common.sh"

  [ -f "$helper" ] || { k_error "Shared common helper is missing: $helper"; return 1; }
  # shellcheck source=lib/common.sh
  source "$helper"
}

k_validate_configured_path() {
  local name="$1"
  local path="${!name:-}"

  [ -n "$path" ] || { k_error "$name is required"; return 1; }
  [[ "$path" = /* ]] || { k_error "$name must be absolute"; return 1; }
  [ "$path" != / ] || { k_error "$name must not be filesystem root"; return 1; }
  [ ! -L "$path" ] || { k_error "$name must not be a symlink"; return 1; }
}

k_validate_evidence_path() {
  local path="$1"
  local label="$2"
  local evidence_real=""
  local candidate_real=""

  k_validate_configured_path K_EVIDENCE_DIR || return 1
  [[ "$path" = /* ]] || { k_error "$label must be absolute"; return 1; }
  [ -d "$K_EVIDENCE_DIR" ] || { k_error 'Bounded evidence directory does not exist'; return 1; }
  [ ! -L "$path" ] || { k_error "$label must not be a symlink"; return 1; }
  evidence_real="$(k_canonical_dir "$K_EVIDENCE_DIR")" || return 1
  if [ -d "$path" ]; then
    candidate_real="$(k_canonical_dir "$path")" || return 1
  else
    candidate_real="$(k_canonical_dir "$(dirname "$path")")/${path##*/}" || return 1
  fi
  k_is_under "$candidate_real" "$evidence_real" || {
    k_error "$label must remain inside the bounded evidence directory"
    return 1
  }
}

k_source_recovery_artifact_helper() {
  [ -f "$K_HARNESS_DIR/lib/production-recovery-artifact.sh" ] || {
    k_error 'Recovery artifact helper is missing'
    return 1
  }
  # shellcheck source=lib/production-recovery-artifact.sh
  source "$K_HARNESS_DIR/lib/production-recovery-artifact.sh"
}

k_stage_immutable_copy() {
  local source="$1"
  local destination="$2"
  local source_hash=""

  [ -f "$source" ] && [ ! -L "$source" ] || return 1
  [ ! -L "$destination" ] || {
    k_error "Immutable staged destination must not be a symlink: $destination"
    return 1
  }
  source_hash="$(k_hash_file "$source")"
  if [ -e "$destination" ]; then
    [ -f "$destination" ] || {
      k_error "Immutable staged destination is not a regular file: $destination"
      return 1
    }
    cmp -- "$source" "$destination" || { k_error "Immutable staged copy differs: $destination"; return 1; }
    return 0
  fi
  mkdir -p "$(dirname "$destination")"
  install -m 600 "$source" "$destination"
  [ "$(k_hash_file "$destination")" = "$source_hash" ]
}
