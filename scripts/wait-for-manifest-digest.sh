#!/usr/bin/env bash
#
# Waits until a just-published registry manifest is readable and prints its digest.
#
# Invoked by: .github/actions/publish-release-candidate-manifest; wait-for-manifest-digest.test.ts.
# Usage: scripts/wait-for-manifest-digest.sh <image-ref>
# Env: MANIFEST_WAIT_DEADLINE_SECONDS (default 600), MANIFEST_WAIT_INTERVAL_SECONDS (default 5),
#      MANIFEST_INSPECT_COMMAND (default "docker buildx imagetools inspect").
#
# GHCR can take minutes before a manifest it just accepted is readable, even by
# immutable digest: release-candidate runs resolved on attempt 27 (~2.5 min) and
# two runs on 2026-12-11 failed when the old 36-attempt budget (~3.4 min) ran
# out. The content is immutable and nothing changes on our side between
# attempts, so the wait is bounded by time, and every distinct registry error
# is printed so the next slow case shows what the registry answered.

set -euo pipefail

ref="${1:-}"
if [ -z "$ref" ]; then
  echo "Usage: $0 <image-ref>" >&2
  exit 2
fi

deadline_seconds="${MANIFEST_WAIT_DEADLINE_SECONDS:-600}"
interval_seconds="${MANIFEST_WAIT_INTERVAL_SECONDS:-5}"
read -r -a inspect_command <<< "${MANIFEST_INSPECT_COMMAND:-docker buildx imagetools inspect}"

requested_digest=''
if [[ "$ref" =~ @(sha256:[0-9a-f]{64})$ ]]; then
  requested_digest="${BASH_REMATCH[1]}"
fi

error_file="$(mktemp)"
trap 'rm -f "$error_file"' EXIT

start_seconds=$SECONDS
attempt=0
last_error=''
while :; do
  attempt=$((attempt + 1))
  error=''
  if output="$("${inspect_command[@]}" "$ref" 2>"$error_file")"; then
    digest="$(awk '/^Digest:/ {print $2; exit}' <<< "$output")"
    if [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
      if [ -n "$requested_digest" ] && [ "$digest" != "$requested_digest" ]; then
        echo "::error::Manifest $ref resolved to $digest, not the requested $requested_digest." >&2
        exit 1
      fi
      echo "Resolved manifest digest for $ref on attempt ${attempt} after $((SECONDS - start_seconds))s." >&2
      printf '%s\n' "$digest"
      exit 0
    fi
    error='inspect succeeded without a Digest line'
  else
    error="$(head -n 1 "$error_file" | cut -c1-300)"
    error="${error:-inspect failed without error output}"
  fi

  if [ "$error" != "$last_error" ]; then
    echo "Manifest not readable yet for $ref (attempt ${attempt}): $error" >&2
    last_error="$error"
  fi

  elapsed=$((SECONDS - start_seconds))
  if [ "$elapsed" -ge "$deadline_seconds" ]; then
    echo "::error::Timed out after ${elapsed}s (${attempt} attempts) waiting for manifest digest for $ref; last error: $last_error" >&2
    exit 1
  fi
  sleep "$interval_seconds"
done
