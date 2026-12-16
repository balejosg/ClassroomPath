# Runbook: Add a Data Task

> Status: maintained
> Applies to: ClassroomPath data changes that must run automatically during deployment
> Last verified: 2026-12-16
> Source of truth: `docs/runbooks/add-data-task.md`

Data tasks perform idempotent backfills or data repairs in the shared database. The
deployment runs them automatically after both schema migration lanes succeed, before new
application containers start. A read-only check runs after startup and fails deployment
validation when any task still has pending work.

## Contract

Tasks are registered in `api/scripts/data-tasks.ts` (`DATA_TASKS`) and executed by
`api/scripts/run-data-tasks.ts`. Each task has:

- a stable `name` used in logs and failure messages;
- the `script` filename that implements it;
- `run(client, { apply })`, which returns an object of row counts it changes (or would
  change). The executor runs every task in its own transaction when called with `--apply`;
  tasks must not issue `BEGIN`, `COMMIT`, or `ROLLBACK` themselves. When adapting an
  existing script that still owns its transaction statements, wrap its client so the
  executor keeps transaction ownership, as the group ownership task does;
- connection handling through `resolveDatabaseUrl` (the executor creates the client).

No Drizzle migration or state table is used to track data tasks. Their contract is
idempotency.

## Requirements To Enter The Registry

A data task may enter the registry only if it meets all of these requirements:

1. It is idempotent: a second `--apply` changes zero rows, and `--check` reports no
   pending work afterwards.
2. It has a test that demonstrates idempotency, no writes in `--check`, and the expected
   pending-versus-clean exit results.
3. It is compatible with the previous application version, which keeps serving until the
   new containers start. The task runs after schema migrations but before the container
   switch, so it must not require behavior that only new application code provides.
4. If a task cannot satisfy these requirements, it does not enter the registry and needs
   an explicit decision from the user instead (for example, a documented manual runbook).

## Steps

1. Add the script as `api/scripts/backfill-<name>.ts`. The guard test treats every
   `api/scripts/backfill-*.ts` file as a data task script.
2. Register it in `DATA_TASKS` in `api/scripts/data-tasks.ts` with its stable name and
   script filename.
3. Add tests under `api/tests/` that cover the task and its idempotent second pass.
4. Run `npm run test:deployment` and the API tests. The guard test
   `tests/data-tasks-registry.test.ts` fails if a `backfill-*.ts` script is not registered.
5. No deployment script change is needed: the migration runners apply all registered tasks,
   and the post-start validation checks all of them.

## Verifying

```bash
# Read-only check across all registered tasks (from api/)
npx tsx scripts/run-data-tasks.ts --check

# Apply all registered tasks (from api/); normally run by deployments
npx tsx scripts/run-data-tasks.ts --apply
```

The check exits non-zero and names the pending task when work remains. The deployment
migration step fails if `--apply` fails, and the post-start validation fails the deployment
if `--check` finds pending work.
