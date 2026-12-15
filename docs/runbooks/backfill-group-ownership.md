# Runbook: Backfill Group Ownership and Admin Push Scope

> Status: maintained
> Applies to: ClassroomPath operators after deploying group ownership and push scope changes
> Last verified: 2026-12-15
> Source of truth: `docs/runbooks/backfill-group-ownership.md`

## Purpose

This one-shot, idempotent script backfills legacy data in the shared OpenPath tables after
both phases are deployed:

1. It fills `whitelist_groups.owner_user_id` for legacy groups only when the
   `groups.create_group` ledger row in `cp_mutation_operations` matches the same
   organization and group as `cp_organization_groups`, the ledger user still exists in
   `users`, and the group currently has no author. If several ledger rows match, the most
   recent one wins. Groups with no ledger trace remain `owner_user_id = NULL`.
2. It converts existing `push_subscriptions` rows for organization admins from
   `scope = 'groups'` to `scope = 'own'` with an empty `group_ids` array. Teacher rows are
   untouched.

## When To Run

- Run it only after the OpenPath migration that adds `push_subscriptions.scope` and the
  ClassroomPath code from both phases are deployed.
- Run it in staging first, then in production.
- Running the script is an operator task; it is not executed by deployments or tests
  against live data.

## Usage

The script defaults to a read-only dry-run that reports how many rows it would change.
Pass `--apply` explicitly to write inside a single transaction.

```bash
cd api
# Dry-run first
npx tsx scripts/backfill-group-ownership.ts

# Apply after reviewing the reported counts
npx tsx scripts/backfill-group-ownership.ts --apply
```

Connection settings come from `DATABASE_URL` or the standard `DB_HOST`, `DB_PORT`,
`DB_NAME`, `DB_USER` and `DB_PASSWORD` environment variables.

## Safety And Idempotency

- Running dry-run performs no writes.
- Running the script with `--apply` more than once produces the same final state: groups
  with an author are skipped and admin rows already at `scope = 'own'` are skipped.
- Groups without a matching organization ledger trace keep `owner_user_id = NULL`.
- Subscriptions for teachers are never modified.
- After applying, verify the reported counts and confirm admins can choose either
  `My groups only` or `Whole center` in the push notification control.
