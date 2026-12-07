#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"
# shellcheck source=lib/github-token.sh
source "$SCRIPT_DIR/lib/github-token.sh"
# shellcheck source=lib/deploy-container-platform.sh
source "$SCRIPT_DIR/lib/deploy-container-platform.sh"

require_cmd git
require_cmd node
require_cmd ssh
require_cmd docker

# Exit-code contract (consumed by nightly-staging-candidate.yml and pinned by
# tests/workflow-deploy.test.ts):
#   0  -> staging candidate is promotion-ready
#   10 -> a readiness gate evaluated successfully and answered "not
#         promotion-ready" (expected steady state between promotions)
#   1+ -> the gate itself could not evaluate (config/SSH/contract error)
PROMOTION_BLOCKED_EXIT_CODE=10

blocked() {
  log_warn "PROMOTION BLOCKED: $1"
  log_warn "Blocked is the expected steady state when the current staging candidate is not yet promotion-eligible."
  exit "$PROMOTION_BLOCKED_EXIT_CODE"
}

ENV_LOCAL="$PROJECT_ROOT/.env.local"
if [ -f "$ENV_LOCAL" ]; then
  load_env_file "$ENV_LOCAL" || true
fi

resolve_default_deploy_host() {
  local public_url
  public_url="$(node "$SCRIPT_DIR/deploy-targets.mjs" get production publicUrl)"
  public_url="${public_url#http://}"
  public_url="${public_url#https://}"
  printf '%s\n' "${public_url%%/*}"
}

STAGING_HOST="${STAGING_HOST:-}"
STAGING_USER="${STAGING_USER:-}"
STAGING_PORT="${STAGING_PORT:-22}"
STAGING_SSH_CONFIG="${STAGING_SSH_CONFIG:-/dev/null}"
STAGING_SSH_STRICT_HOSTKEY="${STAGING_SSH_STRICT_HOSTKEY:-accept-new}"
DEPLOY_HOST="${DEPLOY_HOST:-$(resolve_default_deploy_host)}"
DEPLOY_USER="${DEPLOY_USER:-}"
DEPLOY_PORT="${DEPLOY_PORT:-22}"
DEPLOY_SSH_CONFIG="${DEPLOY_SSH_CONFIG:-/dev/null}"
DEPLOY_SSH_STRICT_HOSTKEY="${DEPLOY_SSH_STRICT_HOSTKEY:-accept-new}"
: "${CLASSROOMPATH_DEPLOY_ROOT:?Set CLASSROOMPATH_DEPLOY_ROOT to the private production deploy root.}"
PRODUCTION_DEPLOY_ROOT="$CLASSROOMPATH_DEPLOY_ROOT"
PRODUCTION_CURRENT_STATE_PATH="${PRODUCTION_DEPLOY_ROOT%/}/release-state/current-images.env"
DEFAULT_DEPLOY_SSH_KEY="$HOME/.ssh/classroompath_deploy"

if [ -z "${DEPLOY_SSH_KEY:-}" ] && [ -f "$DEFAULT_DEPLOY_SSH_KEY" ]; then
  DEPLOY_SSH_KEY="$DEFAULT_DEPLOY_SSH_KEY"
fi

if [ -z "${STAGING_SSH_KEY:-}" ]; then
  die "STAGING_SSH_KEY not set (set it in .env.local or export it)" 1
fi

if [ -z "$STAGING_HOST" ] || [ -z "$STAGING_USER" ]; then
  die "STAGING_HOST and STAGING_USER must be set in private config before promotion verification" 1
fi

if [ -z "$DEPLOY_USER" ]; then
  die "DEPLOY_USER must be set in private config before promotion verification" 1
fi

STAGING_SSH_KEY="$(expand_tilde "$STAGING_SSH_KEY")"
if [ ! -f "$STAGING_SSH_KEY" ]; then
  die "SSH key not found: $STAGING_SSH_KEY" 1
fi

cd "$PROJECT_ROOT"
git fetch origin main --quiet
TARGET_SHA="${TARGET_SHA:-$(git rev-parse origin/main)}"
openpath_changed_files_file="$(mktemp)"

verify_openpath_required_checks() {
  local openpath_sha=""
  local openpath_base_sha=""
  local previous_tag=""

  ensure_github_token_env

  openpath_sha="$(git rev-parse "$TARGET_SHA:upstream/openpath")"

  if ! git -C upstream/openpath cat-file -e "$openpath_sha^{commit}" >/dev/null 2>&1; then
    git -C upstream/openpath fetch --no-tags origin "$openpath_sha" --quiet
  fi

  previous_tag="$(git tag --sort=-creatordate | grep '^v' | head -n 1 || true)"
  if [ -n "$previous_tag" ] && git rev-parse "$previous_tag:upstream/openpath" >/dev/null 2>&1; then
    openpath_base_sha="$(git rev-parse "$previous_tag:upstream/openpath")"
  fi

  if [ -n "$openpath_base_sha" ] && [ "$openpath_base_sha" != "$openpath_sha" ]; then
    if ! git -C upstream/openpath cat-file -e "$openpath_base_sha^{commit}" >/dev/null 2>&1; then
      git -C upstream/openpath fetch --no-tags origin "$openpath_base_sha" --quiet
    fi
    git -C upstream/openpath diff --name-only "$openpath_base_sha" "$openpath_sha" > "$openpath_changed_files_file"
  else
    : > "$openpath_changed_files_file"
  fi

  log_info "Verifying required OpenPath checks for staged submodule SHA $openpath_sha..."
  OPENPATH_SHA="$openpath_sha" \
  OPENPATH_BASE_SHA="$openpath_base_sha" \
  OPENPATH_REQUIRED_CHECKS_AUTO_DISPATCH="${OPENPATH_REQUIRED_CHECKS_AUTO_DISPATCH:-true}" \
    node "$SCRIPT_DIR/openpath-required-checks.mjs" report || true
  if ! OPENPATH_SHA="$openpath_sha" \
    OPENPATH_BASE_SHA="$openpath_base_sha" \
    OPENPATH_REQUIRED_CHECKS_AUTO_DISPATCH="${OPENPATH_REQUIRED_CHECKS_AUTO_DISPATCH:-true}" \
    node "$SCRIPT_DIR/openpath-required-checks.mjs" wait; then
    blocked "OpenPath required checks are not green for staged submodule SHA $openpath_sha"
  fi
}

verify_openpath_required_checks
ensure_github_token_env

release_bundle_dir="$(mktemp -d)"
release_bundle_runtime_file="$(mktemp)"
release_bundle_outputs_file="$(mktemp)"
release_manifest_file="$(mktemp)"
openpath_manifest_file="$(mktemp)"
openpath_install_probe_file="$(mktemp)"
current_state_file="$(mktemp)"
verification_state_file="$(mktemp)"
production_state_file="$(mktemp)"
risk_output_file="$(mktemp)"
report_json_file="${PROMOTION_REPORT_JSON_PATH:-$(mktemp)}"

cleanup() {
  rm -rf "$release_bundle_dir"
  rm -f "$release_bundle_runtime_file" "$release_bundle_outputs_file" "$release_manifest_file" "$openpath_manifest_file" "$openpath_install_probe_file" "$current_state_file" "$verification_state_file" "$production_state_file" "$risk_output_file" "$openpath_changed_files_file"
  if [ -z "${PROMOTION_REPORT_JSON_PATH:-}" ]; then
    rm -f "$report_json_file"
  fi
}
trap cleanup EXIT

SSH_CMD=(
  ssh
  -F "$STAGING_SSH_CONFIG"
  -o "ConnectTimeout=10"
  -o "BatchMode=yes"
  -o "IdentitiesOnly=yes"
  -o "StrictHostKeyChecking=${STAGING_SSH_STRICT_HOSTKEY}"
  -i "$STAGING_SSH_KEY"
  -p "$STAGING_PORT"
  "${STAGING_USER}@${STAGING_HOST}"
)

verify_production_container_platform_ready() {
  local target_platform="${1:-linux/amd64}"
  local host_arch=""

  configure_deploy_container_platform "$target_platform"
  case "$CLASSROOMPATH_CONTAINER_PLATFORM" in
    linux/amd64|linux/arm64)
      host_arch="$("${PRODUCTION_SSH_CMD[@]}" "uname -m" | tr -d '\r\n')" || {
        die "Unable to detect production host architecture before tagging" 1
      }

      case "$CLASSROOMPATH_CONTAINER_PLATFORM:$host_arch" in
        linux/amd64:x86_64|linux/amd64:amd64|linux/arm64:aarch64|linux/arm64:arm64)
          log_info "Production host supports $CLASSROOMPATH_CONTAINER_PLATFORM containers natively ($host_arch)"
          return 0
          ;;
      esac

      die "Production host architecture $host_arch does not match target container platform $CLASSROOMPATH_CONTAINER_PLATFORM." 1
      ;;
    *)
      normalize_deploy_container_platform "$CLASSROOMPATH_CONTAINER_PLATFORM" >/dev/null
      ;;
  esac
}

PRODUCTION_SSH_CMD=()
if [ -z "${DEPLOY_SSH_KEY:-}" ]; then
  die "DEPLOY_SSH_KEY must be set before production promotion" 1
fi

DEPLOY_SSH_KEY="$(expand_tilde "$DEPLOY_SSH_KEY")"
if [ ! -f "$DEPLOY_SSH_KEY" ]; then
  die "Production SSH key not found: $DEPLOY_SSH_KEY" 1
fi

PRODUCTION_SSH_CMD=(
  ssh
  -F "$DEPLOY_SSH_CONFIG"
  -o "ConnectTimeout=10"
  -o "BatchMode=yes"
  -o "IdentitiesOnly=yes"
  -o "StrictHostKeyChecking=${DEPLOY_SSH_STRICT_HOSTKEY}"
  -i "$DEPLOY_SSH_KEY"
  -p "$DEPLOY_PORT"
  "${DEPLOY_USER}@${DEPLOY_HOST}"
)

verify_production_container_platform_ready "$(node "$SCRIPT_DIR/deploy-targets.mjs" get production containerPlatform)"

"${SSH_CMD[@]}" "cat /srv/classroompath/release-state/current-images.env" > "$current_state_file"
"${SSH_CMD[@]}" "cat /srv/classroompath/release-state/staging-verification.env" > "$verification_state_file"

read_state_value() {
  local state_path="$1"
  local key="$2"
  awk -F= -v expected_key="$key" '$1 == expected_key { print substr($0, index($0, "=") + 1); exit }' "$state_path"
}

staging_release_id="$(read_state_value "$current_state_file" RELEASE_ID)"
staging_rc_run_id="$(read_state_value "$current_state_file" RC_RUN_ID)"
staging_openpath_sha="$(read_state_value "$current_state_file" OPENPATH_SHA)"
staging_contract_sha256="$(read_state_value "$current_state_file" OPENPATH_CONTRACT_SHA256)"
verified_release_id="$(read_state_value "$verification_state_file" STAGING_VERIFIED_RELEASE_ID)"

if [ -z "$staging_release_id" ] || [ -z "$staging_rc_run_id" ] || [ -z "$staging_openpath_sha" ] || [ -z "$staging_contract_sha256" ]; then
  die "Staging current release state is missing Release Bundle v2 identity or RC run ID" 1
fi
if ! [[ "$staging_rc_run_id" =~ ^[0-9]+$ ]]; then
  die "Staging current release state RC run ID is invalid" 1
fi
if [ -n "$verified_release_id" ] && [ "$verified_release_id" != "$staging_release_id" ]; then
  die "Staging verification releaseId does not match current release state" 1
fi

TARGET_OPENPATH_SHA="$(git rev-parse "$TARGET_SHA:upstream/openpath")"
if [ "$staging_openpath_sha" != "$TARGET_OPENPATH_SHA" ]; then
  die "Staging OpenPath SHA $staging_openpath_sha does not match staged gitlink $TARGET_OPENPATH_SHA" 1
fi
git -C upstream/openpath show "$TARGET_OPENPATH_SHA:firefox-extension/manifest.json" > "$openpath_manifest_file"

node "$SCRIPT_DIR/wait-for-release-candidate.mjs" resolve-bundle \
  --sha "$TARGET_SHA" \
  --run-id "$staging_rc_run_id" \
  --release-id "$staging_release_id" \
  --repo "${GITHUB_REPOSITORY:-balejosg/ClassroomPath}" \
  --timeout-seconds "${RELEASE_BUNDLE_RESOLUTION_TIMEOUT_SECONDS:-60}" \
  --interval-seconds "${RELEASE_BUNDLE_RESOLUTION_INTERVAL_SECONDS:-5}" \
  --output-file "$release_bundle_runtime_file" \
  --output-dir "$release_bundle_dir" \
  --legacy-manifest-file "$release_manifest_file" > "$release_bundle_outputs_file"

set -a
# shellcheck disable=SC1090 # generated from the verified immutable bundle
. "$release_bundle_runtime_file"
set +a
RC_RUN_ID="$staging_rc_run_id"
export RC_RUN_ID

release_bundle_run_id="$(awk -F= '$1 == "release_bundle_run_id" {print $2; exit}' "$release_bundle_outputs_file")"
if [ "$release_bundle_run_id" != "$staging_rc_run_id" ]; then
  die "Resolved Release Bundle RC run ID $release_bundle_run_id does not match staging state $staging_rc_run_id" 1
fi

if [ "${RELEASE_ID:-}" != "$staging_release_id" ]; then
  die "Resolved Release Bundle releaseId does not match staging release state" 1
fi
if [ "${APP_SHA:-}" != "$TARGET_SHA" ]; then
  die "Resolved Release Bundle ClassroomPath SHA does not match target SHA" 1
fi
if [ "${OPENPATH_SHA:-}" != "$TARGET_OPENPATH_SHA" ]; then
  die "Resolved Release Bundle OpenPath SHA does not match staged gitlink" 1
fi
if [ "${OPENPATH_CONTRACT_SHA256:-}" != "$staging_contract_sha256" ]; then
  die "Resolved Release Bundle contract hash does not match staging release state" 1
fi

node "$SCRIPT_DIR/verify-openpath-promotion-contract.mjs" \
  --contract-file "$release_bundle_dir/openpath-promotion-contract.json" \
  --openpath-sha "$OPENPATH_SHA" \
  --openpath-manifest-file "$openpath_manifest_file" \
  --install-probe-script > "$openpath_install_probe_file"
# The exact OpenPath package contract is published for the APT amd64 lane. The
# production server platform is arm64, but must not leak into this local probe.
DOCKER_DEFAULT_PLATFORM=linux/amd64 bash "$openpath_install_probe_file"

export EXPECTED_RELEASE_ID="$RELEASE_ID"
export EXPECTED_RC_RUN_ID="$RC_RUN_ID"
export EXPECTED_APP_SHA="$APP_SHA"
export EXPECTED_OPENPATH_SHA="$OPENPATH_SHA"
export EXPECTED_OPENPATH_CONTRACT_SHA256="$OPENPATH_CONTRACT_SHA256"
export EXPECTED_GATEWAY_IMAGE="$CLASSROOMPATH_GATEWAY_IMAGE"
export EXPECTED_MIGRATIONS_IMAGE="$CLASSROOMPATH_MIGRATIONS_IMAGE"
export EXPECTED_OPENPATH_FIREFOX_ASSETS_IMAGE="$OPENPATH_FIREFOX_ASSETS_IMAGE"
export EXPECTED_OPENPATH_API_IMAGE="$OPENPATH_API_IMAGE"
export EXPECTED_OPENPATH_VERSION="$OPENPATH_VERSION"
export EXPECTED_OPENPATH_LINUX_AGENT_VERSION="$OPENPATH_LINUX_AGENT_VERSION"
export EXPECTED_OPENPATH_LINUX_AGENT_APT_SUITE="$OPENPATH_LINUX_AGENT_APT_SUITE"
export EXPECTED_SPA_IMAGE="$CLASSROOMPATH_SPA_IMAGE"
export EXPECTED_VERIFIER_IMAGE="$CLASSROOMPATH_VERIFIER_IMAGE"
export EXPECTED_OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION="$OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION"
export EXPECTED_OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT="$OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT"
export EXPECTED_OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG="$OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG"
export EXPECTED_OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256="$OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256"

if ! node "$SCRIPT_DIR/prepromotion-runner-rehearsal.mjs" verify \
  --staging-verification "$verification_state_file" \
  --changed-files "$openpath_changed_files_file" \
  --target-sha "$TARGET_SHA"; then
  node "$SCRIPT_DIR/prepromotion-windows-evidence.mjs" inspect \
    --staging-verification "$verification_state_file" \
    --target-sha "$TARGET_SHA" || true
  blocked "Windows prepromotion rehearsal evidence is not promotion-ready for $TARGET_SHA (see inspect output above)"
fi

# Windows-relevant OpenPath changes must have soaked on the fleet canary ring: the
# latest fleet-canary/soak status on the exact staged OpenPath SHA must be success and
# fresh (its evaluator re-posts it every 6 h). CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON
# (non-empty) lets an operator promote anyway with a logged reason.
set +e
node "$SCRIPT_DIR/prepromotion-fleet-soak.mjs" verify \
  --openpath-sha "$TARGET_OPENPATH_SHA" \
  --changed-files "$openpath_changed_files_file"
fleet_soak_status="$?"
set -e
if [ "$fleet_soak_status" -eq "$PROMOTION_BLOCKED_EXIT_CODE" ]; then
  blocked "Fleet canary soak is not green for OpenPath $TARGET_OPENPATH_SHA (see fleet canary soak output above)"
elif [ "$fleet_soak_status" -ne 0 ]; then
  die "Fleet canary soak gate could not evaluate (exit $fleet_soak_status)" "$fleet_soak_status"
fi

if "${PRODUCTION_SSH_CMD[@]}" "test -f '$PRODUCTION_CURRENT_STATE_PATH'" >/dev/null 2>&1; then
  "${PRODUCTION_SSH_CMD[@]}" "cat '$PRODUCTION_CURRENT_STATE_PATH'" > "$production_state_file" || true
fi

PRODUCTION_RELEASE_STATE_PATH="$production_state_file" \
TARGET_SHA="$TARGET_SHA" \
GITHUB_OUTPUT="$risk_output_file" \
node "$SCRIPT_DIR/release-risk-cli.mjs" detect-github-output >/dev/null

HIGH_RISK="$(awk -F= '$1=="high_risk"{print $2}' "$risk_output_file" | tail -1)"

set +e
node "$SCRIPT_DIR/release-state-cli.mjs" verify-promotion-ready \
  --current "$current_state_file" \
  --verification "$verification_state_file" \
  --deployment-mode promotion-eligible \
  --high-risk "${HIGH_RISK:-false}" \
  --report-json "$report_json_file"
eligibility_status="$?"
set -e

if [ "$eligibility_status" -eq "$PROMOTION_BLOCKED_EXIT_CODE" ]; then
  blocked "Staging release evidence for $TARGET_SHA is not promotion-eligible"
elif [ "$eligibility_status" -ne 0 ]; then
  die "Promotion-eligibility gate could not evaluate (release-state-cli exit $eligibility_status)" "$eligibility_status"
fi

if [ -n "${PROMOTION_EVIDENCE_DIR:-}" ]; then
  mkdir -p "$PROMOTION_EVIDENCE_DIR"
  install -m 600 "$current_state_file" "$PROMOTION_EVIDENCE_DIR/staging-current-images.env"
  install -m 600 "$verification_state_file" "$PROMOTION_EVIDENCE_DIR/staging-verification.env"
  install -m 600 "$release_bundle_dir/classroompath-release-bundle.json" "$PROMOTION_EVIDENCE_DIR/classroompath-release-bundle.json"
  install -m 600 "$release_bundle_dir/openpath-promotion-contract.json" "$PROMOTION_EVIDENCE_DIR/openpath-promotion-contract.json"
  GITHUB_REPOSITORY="${GITHUB_REPOSITORY:-balejosg/ClassroomPath}" \
  node "$SCRIPT_DIR/promotion-evidence-cli.mjs" write-tag-identity \
    --release-id "$RELEASE_ID" \
    --rc-run-id "$release_bundle_run_id" \
    --classroompath-sha "$TARGET_SHA" \
    --openpath-sha "$TARGET_OPENPATH_SHA" \
    --contract-sha256 "$staging_contract_sha256" \
    --identity-output "$PROMOTION_EVIDENCE_DIR/release-identity.env"
fi

log_success "Staging release for $TARGET_SHA is promotion-ready"
if [ -n "${PROMOTION_REPORT_JSON_PATH:-}" ]; then
  log_info "Structured report written to $PROMOTION_REPORT_JSON_PATH"
fi
