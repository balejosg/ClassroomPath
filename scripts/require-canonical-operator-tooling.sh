#!/usr/bin/env bash

set -Eeuo pipefail

# The promotion tooling must be code that main already contains: no unpushed and no
# diverged commits. It does not have to be the newest commit, because a promotion takes
# long enough for unrelated pushes to land meanwhile. The release itself is pinned by the
# exact RC identity, which is verified separately.
bash scripts/require-main-branch.sh git ClassroomPath
git fetch --prune origin main

operator_head="$(git rev-parse HEAD)"
operator_origin_main="$(git rev-parse origin/main)"
if ! git merge-base --is-ancestor "$operator_head" "$operator_origin_main"; then
  echo "operator tooling is not canonical origin/main: HEAD=$operator_head is not contained in origin/main=$operator_origin_main" >&2
  exit 1
fi
if [ "$operator_head" != "$operator_origin_main" ]; then
  echo "operator tooling HEAD=$operator_head; origin/main has moved on to $operator_origin_main"
fi
