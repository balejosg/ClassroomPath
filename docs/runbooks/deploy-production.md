# Public Note: Production Deployment

> Status: public stub
> Applies to: ClassroomPath public repository surface
> Source of truth: `docs/runbooks/deploy-production.md`

ClassroomPath production deployment runbooks are operational material and are maintained privately.
They may include host details, deployment credentials, release promotion internals, recovery paths,
backup procedures, health endpoints, and production verification evidence.

The public repository intentionally does not document production deployment commands or live targets.
Current-file cleanup does not remove historical exposure from git history, workflow logs, artifacts,
releases, packages, or public issues; those surfaces require separate review.

ClassroomPath remains source-available for review and local private evaluation only. Production use,
institutional self-hosting, SaaS resale, redistribution, white-labeling, or hosted replicas require
written permission.

---

## Promotion from GitHub (normal path)

When the classroom canary is approved, the operator gets a Telegram message with the RC run ID.

1. Open **Actions -> Promote Current Staging Candidate -> Run workflow** and enter that RC run ID.
2. Leave `dry_run` ticked for a check that changes nothing: it resolves the RC, requires its soak
   and prints the plan. A dry run stops there and does not request approval.
3. Run it again with `dry_run` unticked. The run first executes the staging and readiness gates on
   the laboratory runner, then a GitHub-hosted job independently re-resolves the RC commit, checks
   that no remote `v*` tag already points at the RC commit, and checks the classroom canary against
   the live production host and GitHub before it writes the promotion summary and sends a Spanish
   Telegram notice: `Promoción lista: falta tu visto bueno`. The notice and summary always show
   one classroom-canary line: `Canario del aula: aprobado`,
   `Canario del aula: no hace falta` (Windows agent and extension unchanged), or
   `Sin canario del aula: <reason>` when a non-empty `soak_exception_reason` was supplied. If the
   canary is not approved and no reason was given, or the RC is already tagged, the job fails and
   asks for no approval. The notice lists the version, commit, previous tag, workflow link, whether
   OpenPath changes, and two changed-file lists: `En la versión` (from the previous tag to the RC)
   and `En las herramientas que la promueven` (from the RC to the workflow commit `github.sha`).
   Both cover `.github/`, `scripts/`, `docker/`, `config/`, `package.json` and
   `package-lock.json`. Telegram shows the count and at most ten files per list; the workflow
   summary lists every file.
4. Approve the `production-promotion` environment from the GitHub web or mobile UI only after you
   received the Telegram notice for **Promote Current Staging Candidate** for that exact RC and
   reviewed both file lists: the first is the code being released; the second is the workflow and
   tooling code that will run the approval, tag, and verification steps and may be newer than the
   RC. Never approve a promotion without having received its notice. Approve a
   **Production Approval Rehearsal** only if you launched that rehearsal yourself; never approve
   an unsolicited or unexpected rehearsal. Only the environment holds
   `PRODUCTION_TAG_DEPLOY_KEY`.

   An agent can launch steps 1-3 for you when you ask it to, because no tag is created without
   your approval in step 4. Approve `production-promotion` from the GitHub mobile app (the
   notification or the Notifications tab) or by tapping **Revisar y aprobar** in the Telegram
   notice, which opens the workflow run; the approval itself is still granted in GitHub.

5. The laboratory uploads only a sanitized `state.json` artifact. The GitHub-hosted jobs download
   it under `RUNNER_TEMP`, never into the orchestrator directory; each job re-resolves the exact
   release bundle from the RC run on GitHub and validates the five-line `staging-release.env`
   before writing anything the orchestrator will load. The laboratory-reported `steps` for
   `verify-candidate-tooling` and `release-preflight` are accepted as passed without being re-run
   by the GitHub-hosted jobs; this is an accepted risk. In GitHub the promotion does re-check the
   classroom canary in `describe-promotion`, re-runs `verify-staging-exact` against staging without
   the tag key, re-runs canonical production readiness, re-verifies the package/bundle identity,
   and creates and pushes the annotated tag only after approval. After approval, the no-key
   local-tag step creates the annotated local tag; a separate minimal push step first verifies
   that the local tag is annotated and points at the expected RC commit, then materializes the key
   into a `0600` file under `RUNNER_TEMP` (removed even on failure) and only pushes the tag.
   Re-running with the same exact remote tag succeeds; a conflicting tag fails. A separate job
   waits for the Deploy workflow (about 45 minutes), checks the real production host release
   state, and uploads its transcript. The final notice checks the real tag existence and approval
   records, distinguishes rejection, cancellation, failure before tagging, failure with an unknown
   tag state, and a tag that exists even if deployment verification failed, and arrives on
   Telegram.
6. Afterwards staging returns to current `main` through the nightly workflow.

An RC that is already live is reported as such and gets no second tag. An RC that is tagged but not
live fails: re-run the complete Deploy workflow of its tag.

**Late approval or rejection.** Approval does not freeze staging forever: the tag job re-runs the
exact staging check before creating and pushing the tag. If staging changed while the approval was
pending, that check fails and no tag is created; launch the promotion again once the intended RC is
verified on staging. Rejecting the approval makes the workflow fail; the final Telegram notice
checks the GitHub approval records and tag refs, and only claims the tag is absent after confirming
that query. If the run is cancelled, the notice reports cancellation and the confirmed tag state.
Approval requests expire after 30 days. The manual `Production Approval Rehearsal` workflow uses
the same `production-promotion` environment and runs `git push --dry-run` with the tag deploy key
against a test tag; it creates no local or remote ref, and must only be approved when you started
it yourself.

**Queue while awaiting approval.** The promotion keeps sharing the `nightly-staging-candidate`
concurrency group with the nightly. A promotion waiting for approval therefore retains the queue so
staging cannot change during the wait; approve, reject, or cancel it to release the queue.

**Classroom soak.** `verify-fleet-soak` compares the RC with the OpenPath that production is running
now. If the Windows agent or extension changed, it requires a `fleet-canary/soak` success from the
last 24 hours; the GitHub-hosted `describe-promotion` job repeats this check before requesting
approval, while the laboratory `release-preflight` gate is accepted from the recorded `steps`
(see the accepted risk above). To promote without it, give a reason: the
`soak_exception_reason` input, or `CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON` locally. The reason is
kept in the promotion transcript. The reason is passed through the environment, with control and
text-direction characters removed; in the workflow summary it is rendered inside a `<code>`
element with HTML escaped rather than active Markdown or HTML.

**Mutual exclusion.** This workflow and the nightly share one concurrency group, because both deploy
staging. GitHub keeps a single waiting run per group: if a waiting promotion shows as cancelled, a
newer nightly displaced it and it must be launched again. A promotion started on the workstation
refuses to deploy staging while either workflow is active. Do not launch the workflow while a
workstation promotion is running; if staging changes midway, the gates fail and no tag is created.

## Local production promotion (operator workstation)

This is the fallback when GitHub cannot run the promotion. It uses the same orchestrator and needs
the operator-private config below. Without `--local-only`, `tag-production-release.sh` refuses to
push unless `PROMOTION_TAG_PUSH_KEY_FILE` points to the deploy key; production tags are otherwise
created only by the promotion workflow. Local-only rehearsals continue to work without that key.

### Prerequisites

Run `npm run verify:operator-config` first to check `.env.local` for missing or placeholder
operator vars in one pass, before starting a promotion attempt.

### Deployment SSH key scopes

`DEPLOY_SSH_KEY` exists twice. The repository secret is a read-only key restricted on the server to
the fixed commands in `config/production-readonly-commands.json`; read-only workflows, status
scripts, preflights, and canaries use it. The `production` environment defines its own
`DEPLOY_SSH_KEY` secret, which overrides the repository secret inside `deploy-production`,
`rollback-production`, and `production-deploy-diagnostics`. Only those three jobs write to the
server or run recovery diagnostics. The environment requires no approval, so rollback remains
immediate.

**Private config files (untracked, never committed):**

- `.env.local` -- operator-private environment variables. Required keys:
  - `CLASSROOMPATH_DEPLOY_ROOT` -- local root for deploy state
  - `STAGING_HOST`, `STAGING_USER`, `STAGING_SSH_KEY` -- staging SSH access for promotion evidence
  - `DEPLOY_HOST`, `DEPLOY_USER` -- production target (optional; auto-derived from
    `config/deploy-targets.local.json` when omitted)
  - `PRODUCTION_RECOVERY_SHA` -- explicit full lowercase recovery-authority SHA; it must differ
    from the selected candidate SHA
  - `PRODUCTION_RECOVERY_SOURCE_ROOT` -- independent local checkout at that exact recovery SHA,
    used by the canonical recovery package and no-mutation preflight
  - `WINDOWS_RUNNER_VMID`, `PROXMOX_SSH_ALIAS` -- required for Windows pre-promotion evidence
- `config/deploy-targets.local.json` -- private deploy targets. Create from
  `config/deploy-targets.example.json` (`.invalid` placeholders) and fill in real values. This file
  must remain untracked.

**Submodule prerequisite:**

`upstream/openpath` must be on branch `main` at the gitlink SHA recorded in the index, or the
orchestrator's `verify-clean-repos` step will fail. When the local HEAD already equals
`origin/main`, `scripts/ensure-openpath-submodule-on-main.sh` (invoked automatically by the
orchestrator) will auto-position the submodule. If the local HEAD diverges, resolve it manually
before starting promotion. See `docs/runbooks/update-openpath-submodule.md` for the submodule
update flow.

### Promotion command sequence

1. **Inspect promotion state (advisory):**

   ```sh
   npm run release:status
   ```

   Read-only; shows current release and submodule state.

2. **Inspect the exact RC-first plan (read-only):**

   ```sh
   npm run release:promote -- --rc-run-id <RC_RUN_ID> --auto-tag --dry-run
   ```

   The explicit RC run is the authority for the pre-tag state. The plan resolves its exact
   ClassroomPath/OpenPath/bundle/contract identity, verifies that same candidate in staging, and
   runs the read-only production readiness checks for recovery, configuration, host, and artifacts.
   Readiness checks repository/environment secret names by presence only, uses the configured
   production container platform, executes the recovery helper from the exact candidate commit,
   and applies the same high-risk staging evidence policy selected by the promotion plan.
   The state directory is keyed by `rc-<RC_RUN_ID>`; resume fails closed if any identity changes.

3. **Approve and execute the exact plan:**

   ```sh
   npm run release:promote -- --rc-run-id <RC_RUN_ID> --auto-tag --execute
   ```

   `--execute` is the approval boundary. It creates/pushes one annotated tag only after the exact
   staging and readiness gates pass, then the existing production workflow consumes that tag.
   `--local-only` keeps tag creation local for a reviewed dry integration.

   The `deploy-staging` step first runs the read-only `verify:staging-exact` probe and skips the
   redeploy when staging already runs and has verified this exact Release Bundle, because every
   promotion-eligible staging deploy invalidates the staging and Windows prepromotion evidence.
   `ensure-windows-prepromotion-evidence` likewise skips the Windows canary when staging already
   records fresh evidence for the exact SHA. Pass `--force-staging-deploy` to always redeploy.

4. **Compatibility wrapper:**

   ```sh
   npm run promote:current-staging
   ```

   This wrapper resolves the current staging RC run ID, or takes one with
   `-- --rc-run-id <RC_RUN_ID>`, and delegates to the canonical `release:promote` command; it owns
   no readiness, tag, or deploy logic. `--dry-run` also checks the classroom soak.

**Evidence ladder reminder:** never claim production resolution from staging-only evidence. The
highest completed rung must be `production evidence` or `target-platform symptom cleared` before
reporting production resolution.

The retired aliases `promote:production`, `promote:production:full`, and `release:production` have
been removed from `package.json`; use `release:promote` or `promote:current-staging` instead.

The release-candidate staging path and production path share the same runtime executor for the
mutation boundary, migration, switch, health, readiness, live identity, state activation, terminal
commit, recovery, and ledger semantics. Their adapters keep separate hosts, credentials,
deploy/state roots, URLs, and Compose projects. Live identity validation also verifies the
environment's Compose project label. The legacy staging `source-build` path is a development
compatibility path only; it is not promotion evidence and cannot satisfy the production-readiness
contract.

### Rollback can be hidden by a partial rerun

A `gh run rerun --failed` of a deploy run in which `rollback-production` ran turns the run green
while the host stays reverted. `release:promote` now refuses to rerun only failed jobs after a
rollback (a full rerun is required) and ends with `verify-production-host-state`, which reads the
host `release-state/current-images.env` and `deployment-phase.env` read-only over SSH and requires
`APP_SHA` and `OPENPATH_SHA` to match the tag, the Windows template commit to match the OpenPath
pin, `DEPLOYMENT_PHASE=COMMITTED` and `ROLLBACK_ATTEMPTED=0`. The host release-state, not the
GitHub run status, is the source of truth for what is live.

### Related runbooks

- `docs/runbooks/deploy-staging.md` -- staging deploy procedure
- `docs/runbooks/windows-runner-recovery.md` -- Windows pre-promotion evidence and runner recovery
