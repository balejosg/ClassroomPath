#!/usr/bin/env bash
# staging-equivalent-harness.sh - repository-owned, fail-closed K harness
#
# The host-side path is Bash/POSIX/Docker only. Release-bundle and state
# JavaScript are invoked through an immutable verifier image. This file is
# also safe to source from shell contract tests.

K_HARNESS_SCRIPT_PATH="${BASH_SOURCE[0]:-}"
if [ -n "$K_HARNESS_SCRIPT_PATH" ]; then
  K_HARNESS_DIR="$(cd "$(dirname "$K_HARNESS_SCRIPT_PATH")" && pwd)"
else
  K_HARNESS_DIR="$(pwd)"
fi

# shellcheck source=lib/staging-equivalent/core.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/core.sh"; then
  return 1 2>/dev/null || exit 1
fi

# shellcheck source=lib/staging-equivalent/environment.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/environment.sh"; then
  return 1 2>/dev/null || exit 1
fi

# shellcheck source=lib/staging-equivalent/release-bundle.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/release-bundle.sh"; then
  return 1 2>/dev/null || exit 1
fi

# shellcheck source=lib/staging-equivalent/attestation.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/attestation.sh"; then
  return 1 2>/dev/null || exit 1
fi

# shellcheck source=lib/staging-equivalent/evidence.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/evidence.sh"; then
  return 1 2>/dev/null || exit 1
fi

# shellcheck source=lib/staging-equivalent/recovery-authority.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/recovery-authority.sh"; then
  return 1 2>/dev/null || exit 1
fi

# shellcheck source=lib/staging-equivalent/rollback.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/rollback.sh"; then
  return 1 2>/dev/null || exit 1
fi

# shellcheck source=lib/staging-equivalent/forward-policy.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/forward-policy.sh"; then
  return 1 2>/dev/null || exit 1
fi

# shellcheck source=lib/staging-equivalent/fault-watchdog.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/fault-watchdog.sh"; then
  return 1 2>/dev/null || exit 1
fi

# shellcheck source=lib/staging-equivalent/provision.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/provision.sh"; then
  return 1 2>/dev/null || exit 1
fi

# shellcheck source=lib/staging-equivalent/legs.sh
if ! source "$K_HARNESS_DIR/lib/staging-equivalent/legs.sh"; then
  return 1 2>/dev/null || exit 1
fi

k_usage() {
  cat <<'EOF'
Usage:
  scripts/staging-equivalent-harness.sh validate-environment --config FILE
  scripts/staging-equivalent-harness.sh validate-host-path [--path PATH]
  scripts/staging-equivalent-harness.sh validate-attestation --config FILE --snapshot FILE [--baseline FILE]
  scripts/staging-equivalent-harness.sh attest-p --config FILE
  scripts/staging-equivalent-harness.sh prepare-recovery --config FILE
  scripts/staging-equivalent-harness.sh validate-recovery --config FILE [--output FILE]
  scripts/staging-equivalent-harness.sh validate-migration --config FILE --repo DIR --from SHA --to SHA --output FILE
  scripts/staging-equivalent-harness.sh validate-transition --state FILE
  scripts/staging-equivalent-harness.sh evidence --config FILE --records FILE --output-dir DIR
  scripts/staging-equivalent-harness.sh provision --config FILE --confirm-staging-equivalent
  scripts/staging-equivalent-harness.sh fault-leg --config FILE --confirm-staging-equivalent
  scripts/staging-equivalent-harness.sh success-leg --config FILE --confirm-staging-equivalent
  scripts/staging-equivalent-harness.sh rollback --config FILE --confirm-staging-equivalent

Mutating commands require a durable staging-equivalent identity marker and the
explicit confirmation flag. They never read GitHub PRODUCTION_RECOVERY_SHA.
The exact recovery identity is supplied as K_RECOVERY_* config values.
The recovery bundle contract is the same production-recovery-authority contract,
but its authority is supplied locally for staging-equivalent only.
EOF
}

k_parse_options() {
  K_CONFIG_OPTION=""
  K_SNAPSHOT_OPTION=""
  K_BASELINE_OPTION=""
  K_OUTPUT_OPTION=""
  K_OUTPUT_DIR_OPTION=""
  K_REPO_OPTION=""
  K_FROM_OPTION=""
  K_TO_OPTION=""
  K_STATE_OPTION=""
  K_RECORDS_OPTION=""
  K_PATH_OPTION="${PATH:-}"
  K_CONFIRM_STAGING_EQUIVALENT=0
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --config) K_CONFIG_OPTION="${2:-}"; shift 2 ;;
      --snapshot) K_SNAPSHOT_OPTION="${2:-}"; shift 2 ;;
      --baseline) K_BASELINE_OPTION="${2:-}"; shift 2 ;;
      --output) K_OUTPUT_OPTION="${2:-}"; shift 2 ;;
      --output-dir) K_OUTPUT_DIR_OPTION="${2:-}"; shift 2 ;;
      --repo) K_REPO_OPTION="${2:-}"; shift 2 ;;
      --from) K_FROM_OPTION="${2:-}"; shift 2 ;;
      --to) K_TO_OPTION="${2:-}"; shift 2 ;;
      --state) K_STATE_OPTION="${2:-}"; shift 2 ;;
      --records) K_RECORDS_OPTION="${2:-}"; shift 2 ;;
      --path) K_PATH_OPTION="${2:-}"; shift 2 ;;
      --confirm-staging-equivalent) K_CONFIRM_STAGING_EQUIVALENT=1; shift ;;
      -h|--help) k_usage; return 2 ;;
      *) k_error "Unknown option: $1"; return 2 ;;
    esac
  done
}

k_main() {
  local command="${1:-}"
  shift || true

  [ -n "$command" ] || { k_usage >&2; return 2; }
  k_parse_options "$@" || return $?
  case "$command" in
    validate-host-path)
      k_source_host_contract || return 1
      k_validate_effective_host_path "$K_PATH_OPTION"
      ;;
    validate-transition)
      [ -n "$K_STATE_OPTION" ] || { k_error 'validate-transition requires --state FILE'; return 2; }
      k_validate_transition "$K_STATE_OPTION"
      ;;
  validate-environment|validate-attestation|attest-p|prepare-recovery|validate-recovery|validate-migration|evidence|provision|fault-leg|success-leg|rollback)
      [ -n "$K_CONFIG_OPTION" ] || { k_error '--config is required'; return 2; }
      k_load_config "$K_CONFIG_OPTION" || return 1
      k_validate_environment || return 1
      case "$command" in
        validate-environment) ;;
        prepare-recovery)
          K_EVIDENCE_DIR="${K_EVIDENCE_DIR:-$K_DEPLOY_ROOT/k-evidence}"
          mkdir -p "$K_EVIDENCE_DIR"
          k_source_host_contract || return 1
          K_EFFECTIVE_HOST_PATH="$(k_build_effective_host_path)" || return 1
          PATH="$K_EFFECTIVE_HOST_PATH"
          export K_EVIDENCE_DIR K_EFFECTIVE_HOST_PATH PATH
          k_prepare_recovery_artifact
          ;;
        validate-attestation)
          [ -n "$K_SNAPSHOT_OPTION" ] || { k_error '--snapshot is required'; return 2; }
          k_validate_attestation "$K_SNAPSHOT_OPTION" "$K_BASELINE_OPTION"
          ;;
        attest-p)
          k_attest_p
          ;;
        validate-recovery) k_validate_recovery "$K_OUTPUT_OPTION" ;;
        validate-migration)
          [ -n "$K_REPO_OPTION" ] && [ -n "$K_FROM_OPTION" ] && [ -n "$K_TO_OPTION" ] && [ -n "$K_OUTPUT_OPTION" ] || {
            k_error 'migration validation requires --repo, --from, --to, and --output'
            return 2
          }
          k_validate_migration "$K_REPO_OPTION" "$K_FROM_OPTION" "$K_TO_OPTION" "$K_OUTPUT_OPTION"
          ;;
        evidence)
          [ -n "$K_OUTPUT_DIR_OPTION" ] || { k_error '--output-dir is required'; return 2; }
          [ -n "$K_RECORDS_OPTION" ] || { k_error '--records is required'; return 2; }
          k_build_evidence "$K_RECORDS_OPTION" "$K_OUTPUT_DIR_OPTION"
          ;;
        provision)
          K_EVIDENCE_DIR="${K_EVIDENCE_DIR:-$K_DEPLOY_ROOT/k-evidence}"
          k_provision_p
          ;;
        fault-leg)
          K_EVIDENCE_DIR="${K_EVIDENCE_DIR:-$K_DEPLOY_ROOT/k-evidence}"
          mkdir -p "$K_EVIDENCE_DIR"
          k_execute_fault_leg
          ;;
        success-leg)
          K_EVIDENCE_DIR="${K_EVIDENCE_DIR:-$K_DEPLOY_ROOT/k-evidence}"
          mkdir -p "$K_EVIDENCE_DIR"
          k_execute_success_leg
          ;;
        rollback)
          K_EVIDENCE_DIR="${K_EVIDENCE_DIR:-$K_DEPLOY_ROOT/k-evidence}"
          K_APP_DIR="${K_APP_DIR:-$K_DEPLOY_ROOT/app}"
          export K_APP_DIR
          mkdir -p "$K_EVIDENCE_DIR"
          k_require_mutation_confirmation || return 1
          k_validate_host_contract || return 1
          k_load_runtime_secrets || return 1
          K_PREVIOUS_RELEASE_ID="$(k_read_file_value "$K_DEPLOY_ROOT/release-state/deployment-phase.env" PREVIOUS_RELEASE_ID || true)"
          [ -n "$K_PREVIOUS_RELEASE_ID" ] || {
            k_error 'Manual rollback cannot determine the durable baseline P'
            return 1
          }
          export K_PREVIOUS_RELEASE_ID
          K_MANUAL_ROLLBACK=1
          export K_MANUAL_ROLLBACK
          k_run_rollback_from_stdin
          ;;
      esac
      ;;
    *) k_error "Unknown command: $command"; k_usage >&2; return 2 ;;
  esac
}

if [ "${BASH_SOURCE[0]:-}" = "$0" ]; then
  set -euo pipefail
  k_main "$@"
fi
