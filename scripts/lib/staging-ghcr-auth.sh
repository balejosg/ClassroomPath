#!/usr/bin/env bash
# Shared staging GHCR credential resolution for local deploys and promotion.
# shellcheck shell=bash

# Resolve optional staging GHCR credentials without ever printing the token.
# Both variables are always left defined (empty when there are no credentials)
# so callers running with `set -u` can reference them directly.
# A manually supplied STAGING_GHCR_TOKEN is always respected; if no username is
# set with it, the same default username used by the previous inline command is
# supplied. Otherwise the token comes from `gh auth token`, except limited
# github_pat_* tokens, which ghcr.io does not accept for anonymous/public image
# pulls: in that case both variables are left defined and empty so the preflight
# and remote deploy use anonymous access.
resolve_staging_ghcr_auth() {
  STAGING_GHCR_USERNAME="${STAGING_GHCR_USERNAME:-}"
  STAGING_GHCR_TOKEN="${STAGING_GHCR_TOKEN:-}"
  export STAGING_GHCR_USERNAME STAGING_GHCR_TOKEN

  if [ -n "$STAGING_GHCR_TOKEN" ]; then
    STAGING_GHCR_USERNAME="${STAGING_GHCR_USERNAME:-balejosg}"
    export STAGING_GHCR_USERNAME
    return 0
  fi

  if ! command -v gh >/dev/null 2>&1; then
    return 0
  fi

  local gh_token=""
  gh_token="$(gh auth token 2>/dev/null || true)"
  if [ -z "$gh_token" ]; then
    return 0
  fi

  case "$gh_token" in
    github_pat_*)
      STAGING_GHCR_USERNAME=""
      STAGING_GHCR_TOKEN=""
      export STAGING_GHCR_USERNAME STAGING_GHCR_TOKEN
      return 0
      ;;
  esac

  STAGING_GHCR_USERNAME="${STAGING_GHCR_USERNAME:-balejosg}"
  STAGING_GHCR_TOKEN="$gh_token"
  export STAGING_GHCR_USERNAME STAGING_GHCR_TOKEN
}
