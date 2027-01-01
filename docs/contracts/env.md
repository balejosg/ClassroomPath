# Environment Variables Contract

> Status: maintained
> Applies to: ClassroomPath runtime config, Docker deploys, and local staging deploys
> Last verified: 2026-08-29
> Source of truth: `docs/contracts/env.md`

Source files:

- `config/.env.example`
- `.env.local.example`
- `api/src/config.ts`
- `api/src/lib/gateway-config.ts`
- `config/deploy-targets.json`

Notes:

- `config/.env.example` is the tracked variable inventory, not the canonical source for live hostnames.
- Canonical deployed public URLs live in `config/deploy-targets.json`.
- `config/.env` and `.env.local` are local/server files and must never be committed.

## Shared Runtime File (`config/.env`)

This file is consumed by the ClassroomPath gateway and the upstream OpenPath API when running the
Dockerized stack.

### Core Required Variables For Deployed Environments

- `DATABASE_URL`: PostgreSQL connection string
- `PUBLIC_URL`: bare external `http(s)` origin only (no path, credentials, query, or fragment);
  production rejects localhost values. The installer gateway reconstructs browser download URLs
  from this origin, so an internal OpenPath origin is never exposed.
- `JWT_SECRET`: JWT signing secret
- `JWT_ACCESS_EXPIRY`: access token lifetime; ClassroomPath defaults to `24h`
- `JWT_REFRESH_EXPIRY`: refresh token lifetime; ClassroomPath defaults to `30d` for installed app sessions
- `CORS_ORIGINS`: comma-separated bare `http(s)` browser origins (no path, credentials, query,
  fragment, or backslash); deployed environments must include the `PUBLIC_URL` origin

Staging uses the HTTPS public origin from `config/deploy-targets.json`
(`https://staging.classroompath.example.invalid`). Production remains HTTPS-only. Hosted verifiers reach
staging through that public HTTPS origin, with a direct-IP fallback (resolving the public host to its
address) when public DNS or TLS is not yet warm.

### Gateway And Routing

- `CP_PORT`: gateway listen port, defaults to `3001`
- `OPENPATH_API_URL`: upstream OpenPath API target, defaults to `http://api:3000`
- `OPENPATH_ACCESS_TOKEN_COOKIE_NAME`: optional cookie-auth bridge for selected upstream REST routes
- `CP_JSON_LIMIT`: optional JSON body size limit for gateway requests
- `CP_DB_POOL_MAX`: optional positive integer overriding the ClassroomPath gateway PostgreSQL pool max size, defaults to `20`

### Org Access And Billing Policy

- `CP_ALLOW_SELF_SERVICE_ORGS`: defaults to `false`
- `CP_ALLOW_ORG_DIRECTORY`: defaults to `false`
- `CP_PLATFORM_ADMIN_EMAILS`: required when self-service org creation is disabled
- `CP_CLIENT_CANARY_ADMIN_TOKEN`: optional runtime secret used only by the post-release client canary to approve canary-scoped manual billing requests
- `CP_BILLING_MODE`: `manual_only` or `stripe`, defaults to `manual_only`

If `CP_BILLING_MODE=stripe` and self-service org creation is disabled, all Stripe credentials and
price IDs become mandatory. If `CP_BILLING_MODE=manual_only`, deploy-time sync removes stale
`STRIPE_*` values before runtime validation.

### Email Delivery

- `RESEND_API_KEY`
- `RESEND_FROM_EMAIL`: a bare address is sent as `ClassroomPath <address>`; a value that already includes a display name is kept as-is
- `CP_FAKE_EMAIL_DELIVERY`
- `CP_EMAIL_PREFLIGHT_MODE`

Runtime mode summary:

- `CP_FAKE_EMAIL_DELIVERY=true` forces mock delivery
- otherwise, real delivery requires both `RESEND_API_KEY` and `RESEND_FROM_EMAIL`
- deploy scripts set `CP_EMAIL_PREFLIGHT_MODE=required` only for email/auth/onboarding/billing risk or forced checks; `skip` records low-risk evidence without consuming Resend quota

### Stripe Billing

- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`
- `STRIPE_ANNUAL_PRICE_1_10`
- `STRIPE_ANNUAL_PRICE_11_25`
- `STRIPE_ANNUAL_PRICE_26_50`
- `STRIPE_ANNUAL_PRICE_51_100`
- `STRIPE_ONBOARDING_PRICE_1_25`
- `STRIPE_ONBOARDING_PRICE_26_100`
- `STRIPE_PILOT_PRICE`

### Shared OpenPath Variables Still Carried In The Same File

- `PORT`
- `GOOGLE_CLIENT_ID`
- `OPENPATH_LINUX_AGENT_VERSION`
- `OPENPATH_LINUX_AGENT_APT_SUITE`
- `VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY`
- `VAPID_CONTACT`
- `LOG_LEVEL`
- `SCHEDULE_TIMEZONE`
- `BRAND_NAME`: name shown in the web panel and on the browser blocked page; ClassroomPath defaults to `ClassroomPath`
- `BRAND_LOGO_URL`: logo next to that name; ClassroomPath defaults to `/brand/classroompath-logo-mark.svg`
- `RATE_LIMIT_MAX`
- `RATE_LIMIT_WINDOW_MINUTES`

These remain documented in `config/.env.example` because the same runtime file is shared with the
upstream OpenPath service.

### Gateway Rate-Limit And Serving Controls

- `CP_AUTH_RATE_LIMIT_MAX`
- `CP_AUTH_RATE_LIMIT_WINDOW_MS`
- `CP_AGENT_DELIVERY_RATE_LIMIT_MAX`
- `CP_AGENT_DELIVERY_RATE_LIMIT_WINDOW_MS`
- `CP_ONBOARDING_RATE_LIMIT_MAX`
- `CP_ONBOARDING_RATE_LIMIT_WINDOW_MS`
- `CP_GLOBAL_RATE_LIMIT_MAX`
- `CP_GLOBAL_RATE_LIMIT_WINDOW_MS`
- `CP_ENABLE_RATE_LIMIT_IN_TEST`
- `CP_SERVE_SPA`

### Windows Offline Installer

ClassroomPath is a consumer of the canonical OpenPath capability. It does not
read OpenPath files or databases, hash templates, personalize artifacts, mint
download references, or stream installer bytes. The gateway calls OpenPath over
the documented HTTP/tRPC boundary and proxies the canonical download route.

The OpenPath API/provisioner owns these runtime variables:

- `OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION`: pinned OpenPath template version
- `OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT`: full 40-character OpenPath commit
- `OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG`: exact OpenPath release tag
- `OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256`: expected template SHA-256
- `OPENPATH_WINDOWS_OFFLINE_TEMPLATE_DIR`: `/app/var/windows-offline-installer/templates`
- `OPENPATH_WINDOWS_OFFLINE_ARTIFACTS_DIR`: `/app/var/windows-offline-installer/artifacts`
- `OPENPATH_WINDOWS_OFFLINE_TOKEN_TTL_HOURS`: enrollment credential TTL
- `OPENPATH_WINDOWS_OFFLINE_DOWNLOAD_TTL_MINUTES`: single-use download-reference TTL
- `OPENPATH_WINDOWS_OFFLINE_DOWNLOAD_MAX_ATTEMPTS`: maximum download attempts
- `OPENPATH_WINDOWS_OFFLINE_ARTIFACT_RETENTION_HOURS`: OpenPath artifact retention
- `OPENPATH_GITHUB_REPO`: OpenPath release source used by its provisioner

The release manifest carries the four neutral
`windows_offline_installer_template_*` pin fields. Deployment maps them to the
OpenPath runtime variables and stores the same values in release state, so a
rollback restores a coherent ClassroomPath/OpenPath pair. The OpenPath Linux
agent version and APT suite are persisted in the same runtime snapshot and
must be restored together. The one-shot
`windows-offline-installer-provision` Compose service and OpenPath API own the
template/artifact volumes; the ClassroomPath gateway has neither mount.

`/cp/ready` is ready for this feature only when the ClassroomPath gateway
dependencies and the OpenPath `healthcheck.ready` capability signal both pass.
The wrapper canary calls the ClassroomPath session/policy boundary, then the
canonical OpenPath generate/download flow. Its safe evidence may contain
status, attachment, length, filename, and SHA-256 results, but never a raw
reference, download URL containing a reference, token, JWT, cookie, or
authorization header.

The forward migration that retires the historical ClassroomPath download-ref
table is intentionally deferred by normal migration runs. Apply it only after
the deployed canonical path and legacy drain are evidenced, using the explicit
invocation-scoped command
`npm run db:migrate -w @classroompath/api -- --confirm-windows-offline-installer-legacy-retirement`;
this confirmation is not a runtime feature switch. A persisted
`CLASSROOMPATH_WINDOWS_OFFLINE_LEGACY_RETIREMENT_CONFIRMED=1` never authorizes
the migration. The old personalized-artifact volume is retired separately through the manual one-shot
`ops:retire-windows-offline-installer-legacy-storage` command documented in
[`docs/runbooks/windows-offline-installer-legacy-retirement.md`](../runbooks/windows-offline-installer-legacy-retirement.md).
That helper requires the same-looking confirmation as a CLI flag in its own
invocation; `CLASSROOMPATH_WINDOWS_OFFLINE_LEGACY_RETIREMENT_CONFIRMED=1` is
never sufficient for physical storage deletion. It resolves the effective
Compose volume through both Compose identity labels and an exact name/driver
check; it never selects the canonical OpenPath
`windows_offline_installer_artifacts` volume and is never invoked by a normal
deploy.

The static deployment contract is always covered by
`npm run test:deployment`. The real fresh-named-volume permission smoke runs in
the Docker-backed `Ops Regression` CI job through
`npm run test:windows-offline-installer:volumes`; machines without Docker may
run the static contract but must not claim physical volume evidence.

## Observability Collector File (`observability.env`)

The optional log Collector uses its own file, not `config/.env`, so the APIs never receive its
credential. Place it at `<deploy root>/observability.env` (staging:
`/srv/classroompath/observability.env`) with mode `0600`, outside `app/` so deploy resets and image
builds do not include or remove it.

Variables (no values are committed):

- `OBSERVABILITY_OTLP_ENDPOINT`: OTLP/HTTP endpoint
- `OBSERVABILITY_OTLP_USER`: OTLP basic-auth user
- `OBSERVABILITY_OTLP_TOKEN`: OTLP basic-auth token
- `OBSERVABILITY_ENVIRONMENT`: `staging` or `production` (also selects the
  `classroompath-<environment>_gateway-logs` and `_api-logs` volumes)

Optional metrics variables, written by `scripts/provision-observability-db-user.sh`:

- `OBSERVABILITY_PG_USER`: read-only PostgreSQL monitoring role name
- `OBSERVABILITY_PG_PASSWORD`: role password (64 hex characters on provisioning)
- `OBSERVABILITY_PG_DATABASE`: database that hosts the application tables
- `OBSERVABILITY_PG_ENDPOINT`: optional `host:port`; the metrics Compose overlay defaults it to
  `host.docker.internal:5432`
- `OBSERVABILITY_METRICS_INTERVAL` and `OBSERVABILITY_SESSIONS_INTERVAL`: optional Collector
  collection intervals (defaults `60s` and `15s`)

If the file is missing or any variable is empty, `scripts/start-observability.sh` exits 0 without
starting anything. If only some of the three PostgreSQL credentials are present, it warns with the
missing variable names and starts logs only; with all three it loads
`docker/observability/docker-compose.metrics.yml` and `docker/observability/metrics.yaml` as well.
See `docs/DOCKER.md` for start, provisioning, inspection and stop commands.

## Local Staging Deploy File (`.env.local`)

Source of truth: `.env.local.example`.

Required:

- `STAGING_HOST`
- `STAGING_USER`
- `STAGING_SSH_KEY`

Optional:

- `STAGING_PORT`
- `STAGING_SMOKE_URL`
- `STAGING_IMAGE_MODE`: `release-candidate` or `source-build`
- `STAGING_GHCR_USERNAME`
- `STAGING_GHCR_TOKEN`: public images need no token; limited `github_pat_...` tokens obtained from `gh` are ignored and a manually supplied token is respected
- `CP_BILLING_MODE`
- `CP_PLATFORM_ADMIN_EMAILS`

Rules:

- `.env.local` is for the local staging deploy workflow only.
- normal staging deploys should stay on `STAGING_IMAGE_MODE=release-candidate`
- use `source-build` only as an explicit recovery/debug exception
- production automatic rollback accepts only `release-candidate` snapshots;
  `source-build` is a staging-only recovery path and is rejected before
  checkout or Docker mutation
