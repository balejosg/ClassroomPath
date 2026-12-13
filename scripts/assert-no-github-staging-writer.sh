#!/usr/bin/env bash
# Refuse a workstation staging deploy while a GitHub workflow that deploys staging is active.
# Inside GitHub Actions the shared `nightly-staging-candidate` concurrency group already
# guarantees this, so the check is skipped there.
# Invoked by: `release:promote` before its staging deploy.
set -euo pipefail

if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
  exit 0
fi

for workflow in promote-current-staging-candidate.yml nightly-staging-candidate.yml; do
  active="$(
    gh run list --repo balejosg/ClassroomPath --workflow "$workflow" --limit 20 \
      --json databaseId,status \
      --jq '[.[] | select(.status != "completed") | .databaseId] | join(" ")'
  )"
  if [ -n "$active" ]; then
    echo "GitHub is deploying staging ($workflow, run $active). Wait for it and try again." >&2
    exit 1
  fi
done
