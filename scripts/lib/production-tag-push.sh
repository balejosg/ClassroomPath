#!/usr/bin/env bash
# Shared SSH push helper for production tags.
# shellcheck shell=bash
#
# Inputs:
#   PROMOTION_TAG_PUSH_KEY_FILE  Path to the private deploy key. The file content
#                                is never read, copied, or printed by this helper.

PRODUCTION_TAG_PUSH_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PRODUCTION_TAG_PUSH_PROJECT_ROOT="$(cd "$PRODUCTION_TAG_PUSH_LIB_DIR/../.." && pwd)"
PRODUCTION_TAG_PUSH_KNOWN_HOSTS_FILE="$PRODUCTION_TAG_PUSH_PROJECT_ROOT/config/github-known-hosts"

production_tag_push_require_key() {
  local key_file="${PROMOTION_TAG_PUSH_KEY_FILE:-}"

  if [ -z "$key_file" ]; then
    die "PROMOTION_TAG_PUSH_KEY_FILE is required to push production tags; production tags are created only by the production promotion workflow" 1
  fi

  if command -v expand_tilde >/dev/null 2>&1; then
    key_file="$(expand_tilde "$key_file")"
  else
    key_file="${key_file/#\~/$HOME}"
  fi

  if [ ! -f "$key_file" ]; then
    die "PROMOTION_TAG_PUSH_KEY_FILE does not point to a readable file" 1
  fi
  if [ ! -r "$key_file" ]; then
    die "PROMOTION_TAG_PUSH_KEY_FILE is not readable" 1
  fi
  if [ ! -f "$PRODUCTION_TAG_PUSH_KNOWN_HOSTS_FILE" ]; then
    die "GitHub known-hosts file is missing from the repository" 1
  fi

  PRODUCTION_TAG_PUSH_KEY_PATH="$key_file"
  export PRODUCTION_TAG_PUSH_KEY_PATH
}

production_tag_verify_local_annotated_tag() {
  local tag_name="${1:-}"
  local expected_sha="${2:-}"
  local ref=""
  local object_type=""
  local tagged_commit=""

  if [ -z "$tag_name" ] || [[ ! "$tag_name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
    die "production tag name contains unsupported characters" 1
  fi
  if [[ ! "$expected_sha" =~ ^[0-9a-f]{40}$ ]]; then
    die "expected production tag commit must be a full lowercase 40-character SHA" 1
  fi

  ref="refs/tags/$tag_name"
  object_type="$(git cat-file -t "$ref" 2>/dev/null || true)"
  if [ "$object_type" != "tag" ]; then
    die "Local production tag $tag_name is not an annotated tag" 1
  fi
  tagged_commit="$(git rev-parse "$ref^{commit}" 2>/dev/null || true)"
  if [ "$tagged_commit" != "$expected_sha" ]; then
    die "Local production tag $tag_name points at ${tagged_commit:-missing}, expected $expected_sha" 1
  fi
}

production_tag_push_remote() {
  local tag_name="${1:-}"
  shift || true
  local source_ref=""
  local dry_run=""

  if [ -z "$tag_name" ]; then
    die "production_tag_push_remote requires a tag name" 1
  fi
  if [[ ! "$tag_name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
    die "production tag name contains unsupported characters" 1
  fi

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --source)
        [ "$#" -ge 2 ] || die "--source requires a value" 1
        source_ref="$2"
        shift 2
        ;;
      --dry-run)
        dry_run="--dry-run"
        shift
        ;;
      *)
        die "Unsupported production tag push option: $1" 1
        ;;
    esac
  done

  production_tag_push_require_key

  local key_path="$PRODUCTION_TAG_PUSH_KEY_PATH"
  if [ -z "$source_ref" ]; then
    source_ref="refs/tags/$tag_name"
  fi

  local remote_url
  remote_url="$(git config --get remote.origin.url)"
  local remote_path
  remote_path="$(printf '%s' "$remote_url" | sed -E 's#^git@github.com:##; s#^ssh://git@github.com/##; s#^https://github.com/##; s#\.git$##')"
  if [ -z "$remote_path" ] || [[ "$remote_path" == *"://"* ]] || [[ "$remote_path" == /* ]]; then
    die "Unable to determine the GitHub repository from remote.origin.url" 1
  fi

  local quoted_key_path
  local quoted_known_hosts
  printf -v quoted_key_path '%q' "$key_path"
  printf -v quoted_known_hosts '%q' "$PRODUCTION_TAG_PUSH_KNOWN_HOSTS_FILE"
  local ssh_command
  ssh_command="ssh -F /dev/null -i $quoted_key_path -o GlobalKnownHostsFile=/dev/null -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$quoted_known_hosts -o BatchMode=yes"

  local push_args=(push)
  if [ -n "$dry_run" ]; then
    push_args+=("$dry_run")
  fi

  GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="$ssh_command" \
    git -c core.hooksPath=/dev/null \
      -c "core.sshCommand=$ssh_command" \
      "${push_args[@]}" \
      --no-recurse-submodules \
      -- \
      "git@github.com:${remote_path}.git" \
      "${source_ref}:refs/tags/${tag_name}"
}
