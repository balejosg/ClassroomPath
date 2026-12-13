#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"
# shellcheck source=lib/github-token.sh
source "$SCRIPT_DIR/lib/github-token.sh"

require_cmd ssh
require_cmd npm

usage() {
  cat <<'EOF'
Usage: bash scripts/promote-current-staging-candidate.sh [--rc-run-id <id>] [--dry-run|--stop-before-tag] [--local-only]

Delegate the complete promotion of one exact RC to the canonical RC-first
release:promote orchestrator. Without --rc-run-id, promote the exact RC that is
currently active on staging.

  --rc-run-id <id>    Promote this RC. An RC that already has a production tag
                      never gets a second one.
  --dry-run           Change nothing: resolve the RC, check its classroom soak
                      and print the plan.
  --stop-before-tag   Deploy staging and run every gate, but create no tag.
  --local-only        Keep the canonical tag step local for rehearsal.
EOF
}

local_only=0
dry_run=0
stop_before_tag=0
rc_run_id=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --local-only) local_only=1 ;;
    --dry-run) dry_run=1 ;;
    --stop-before-tag) stop_before_tag=1 ;;
    --rc-run-id)
      rc_run_id="${2:-}"
      [[ "$rc_run_id" =~ ^[0-9]+$ ]] || die "--rc-run-id needs a numeric run ID" 2
      shift
      ;;
    --help|-h) usage; exit 0 ;;
    *) usage; die "Unsupported option: $1" 2 ;;
  esac
  shift
done

ENV_LOCAL="$PROJECT_ROOT/.env.local"
if [ -f "$ENV_LOCAL" ]; then
  load_env_file "$ENV_LOCAL" || true
fi

cd "$PROJECT_ROOT"
work_dir="$(mktemp -d)"
cleanup() {
  rm -rf "$work_dir"
}
trap cleanup EXIT

if [ -z "$rc_run_id" ]; then
  STAGING_HOST="${STAGING_HOST:-staging-host.example.invalid}"
  STAGING_USER="${STAGING_USER:-deploy}"
  STAGING_PORT="${STAGING_PORT:-22}"
  STAGING_SSH_CONFIG="${STAGING_SSH_CONFIG:-/dev/null}"
  STAGING_SSH_STRICT_HOSTKEY="${STAGING_SSH_STRICT_HOSTKEY:-accept-new}"

  if [ -z "${STAGING_SSH_KEY:-}" ]; then
    die "STAGING_SSH_KEY not set (set it in .env.local or export it)" 1
  fi

  STAGING_SSH_KEY="$(expand_tilde "$STAGING_SSH_KEY")"
  if [ ! -f "$STAGING_SSH_KEY" ]; then
    die "SSH key not found: $STAGING_SSH_KEY" 1
  fi

  current_state_file="$work_dir/current-images.env"
  verification_state_file="$work_dir/staging-verification.env"

  SSH_CMD=(
    ssh
    -F "$STAGING_SSH_CONFIG"
    -o ConnectTimeout=10
    -o BatchMode=yes
    -o IdentitiesOnly=yes
    -o "StrictHostKeyChecking=$STAGING_SSH_STRICT_HOSTKEY"
    -i "$STAGING_SSH_KEY"
    -p "$STAGING_PORT"
    "${STAGING_USER}@${STAGING_HOST}"
  )

  "${SSH_CMD[@]}" "cat /srv/classroompath/release-state/current-images.env" > "$current_state_file"
  "${SSH_CMD[@]}" "cat /srv/classroompath/release-state/staging-verification.env" > "$verification_state_file"

  read_env_value() {
    local file="$1"
    local key="$2"
    awk -F= -v key="$key" '$1 == key { print substr($0, index($0, "=") + 1); exit }' "$file"
  }

  rc_run_id="$(read_env_value "$current_state_file" RC_RUN_ID)"
  rc_run_id="${rc_run_id:-$(read_env_value "$current_state_file" STAGING_RELEASE_RUN_ID)}"
  [[ "$rc_run_id" =~ ^[0-9]+$ ]] || die "Staging current-images.env has no exact RC run ID" 1
else
  ensure_github_token_env
  node scripts/wait-for-release-candidate.mjs resolve-bundle \
    --repo balejosg/ClassroomPath --rc-run-id "$rc_run_id" \
    --output-file "$work_dir/images.env" --output-dir "$work_dir/bundle" \
    --legacy-manifest-file "$work_dir/manifest.env" > "$work_dir/outputs.env"
  read_output() {
    awk -F= -v key="$1" '$1 == key { print $2; exit }' "$work_dir/outputs.env"
  }
  candidate_sha="$(read_output APP_SHA)"
  candidate_openpath="$(read_output openpath_sha)"
  [[ "$candidate_sha" =~ ^[0-9a-f]{40}$ && "$candidate_openpath" =~ ^[0-9a-f]{40}$ ]] \
    || die "RC $rc_run_id has no exact release identity" 1

  # Annotated tags list their commit as `refs/tags/<tag>^{}`.
  remote_tags="$(git ls-remote --tags origin 'v*')"
  existing_tag="$(
    printf '%s\n' "$remote_tags" |
      awk -v sha="$candidate_sha" '$1 == sha { sub("refs/tags/", "", $2); sub(/\^\{\}$/, "", $2); print $2 }' |
      sort -V | tail -n1
  )"
  if [ -n "$existing_tag" ]; then
    if node scripts/verify-production-host-state.mjs --tag "$existing_tag" \
      --app-sha "$candidate_sha" --openpath-sha "$candidate_openpath"; then
      echo "RC $rc_run_id is already in production as $existing_tag; nothing to promote."
      exit 0
    fi
    die "RC $rc_run_id already has tag $existing_tag but production does not run it: re-run the complete Deploy workflow of that tag instead of creating another one" 1
  fi

  if [ "$dry_run" -eq 1 ]; then
    node scripts/prepromotion-fleet-soak.mjs promotion --openpath-sha "$candidate_openpath"
  fi
fi

# The staging verification state is produced by the promotion plan itself:
# release:promote runs deploy-staging (npm run deploy:staging, which deploys
# the exact RC and persists the verification), then verify-staging-exact,
# production-readiness, release-preflight, and only then approval (--execute)
# and tag-production. Requiring a pre-existing success state here is a
# chicken-and-egg that no workflow satisfies (the deploy path that seeds the
# state also seeds it as pending), so resolve time only enforces the exact-RC
# identity and the verification gates run right after the plan freshly
# deploys and verifies staging.

promotion_args=(--rc-run-id "$rc_run_id" --auto-tag --execute)
if [ "$dry_run" -eq 1 ]; then
  promotion_args=(--rc-run-id "$rc_run_id" --auto-tag --dry-run)
elif [ "$stop_before_tag" -eq 1 ]; then
  promotion_args+=(--stop-before-tag)
fi
if [ "$local_only" -eq 1 ]; then
  promotion_args+=(--local-only)
fi

# exec does not run the EXIT trap.
cleanup

exec npm run release:promote -- "${promotion_args[@]}"
