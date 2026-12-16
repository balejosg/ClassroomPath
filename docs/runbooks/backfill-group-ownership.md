# Runbook: Backfill Group Ownership and Admin Push Scope

> Status: maintained
> Applies to: ClassroomPath deployments and operators diagnosing group ownership or push scope
> Last verified: 2026-12-16
> Source of truth: `docs/runbooks/backfill-group-ownership.md`

## Purpose

This idempotent data task backfills legacy data in the shared OpenPath tables:

1. It fills `whitelist_groups.owner_user_id` for legacy groups only when the
   `groups.create_group` ledger row in `cp_mutation_operations` matches the same
   organization and group as `cp_organization_groups`, the ledger user still exists in
   `users`, and the group currently has no author. If several ledger rows match, the most
   recent one wins. Groups with no ledger trace remain `owner_user_id = NULL`.
2. It converts existing `push_subscriptions` rows for organization admins from
   `scope = 'groups'` to `scope = 'own'` with an empty `group_ids` array. Teacher rows are
   untouched.

## Automatic Execution

The script is registered as the `backfill-group-ownership` data task in
`api/scripts/data-tasks.ts`. Deployments no longer depend on a manual operator step:

- Both the prebuilt migrations image entrypoint (`scripts/run-migrations-image.sh`) and
  the workspace fallback (`scripts/run-migrations-docker.sh`) apply every registered data
  task after both schema lanes (`--cp` and `--openpath`) succeed, before new application
  containers start. If only one schema lane is requested, data tasks are skipped because
  they may depend on both schemas.
- After startup, staging and production deployment validation runs the read-only
  `api/scripts/run-data-tasks.ts --check` with the same migrations image and environment
  file used for migrations. If any task still has pending work, the deployment check fails
  and names the task.

The task is idempotent: a second `--apply` reports zero changes.

## Manual Diagnostics

Manual commands are only for local diagnosis or an explicit incident response; normal
deployments execute the task automatically. The script defaults to a read-only dry-run that
reports how many rows it would change. Pass `--apply` explicitly to write inside a single
transaction.

```bash
cd api
# Check all registered data tasks without writing
npx tsx scripts/run-data-tasks.ts --check

# Dry-run only the group ownership backfill
npx tsx scripts/backfill-group-ownership.ts

# Manual repair after an explicit operational decision
npx tsx scripts/backfill-group-ownership.ts --apply
```

Connection settings come from `DATABASE_URL` or the standard `DB_HOST`, `DB_PORT`,
`DB_NAME`, `DB_USER` and `DB_PASSWORD` environment variables via `resolveDatabaseUrl`.

## Safety And Idempotency

- Running dry-run or `--check` performs no writes.
- Running `--apply` more than once produces the same final state: groups with an author are
  skipped and admin rows already at `scope = 'own'` are skipped.
- Groups without a matching organization ledger trace keep `owner_user_id = NULL`.
- Subscriptions for teachers are never modified.
- After applying, confirm admins can choose either `My groups only` or `Whole center` in
  the push notification control.
