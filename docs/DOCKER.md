# Docker Deployment With Nginx Proxy Manager

> Status: maintained
> Applies to: local and server Docker Compose deployment shape
> Last verified: 2027-01-02
> Source of truth: `docs/DOCKER.md`

Source files:

- `docker/docker-compose.yml`
- `docker/spa-nginx.conf`
- `docker/npm-advanced-config.txt`

ClassroomPath deploys as Docker Compose with three services:

- `gateway`: public entrypoint, tenancy-aware API surface, SSR public pages
- `api`: upstream OpenPath API, internal-only on the Docker network
- `spa`: static SPA assets

## Runtime Topology

```text
public hostname
  -> Nginx Proxy Manager
     -> default forward host: classroompath-spa:8080
     -> advanced routes for /, /pricing, /cp/*, /api/*, /trpc/*, /w/*, /health
        point to classroompath-gateway:3001
     -> gateway proxies selected upstream traffic to classroompath-api:3000
```

## Compose Facts

- compose file: `docker/docker-compose.yml`
- default compose project name: `classroompath-production`
- gateway host ports: `3000` and `3001`
- API is not published publicly; it exposes `3000` on the internal Docker network
- SPA host port: `8081`
- the gateway handles `SIGTERM` and `SIGINT` itself: it stops accepting connections, lets in-flight requests finish, ends event streams, closes the database pool, flushes its logs and exits within 8 seconds, before Docker's 10-second stop timeout

## Quick Start

```bash
cp config/.env.example config/.env
docker compose -f docker/docker-compose.yml up -d --build
docker compose -f docker/docker-compose.yml ps
```

## Logs

- Each API writes one pair of daily files with the UTC date, `combined-YYYY-MM-DD.log` and
  `error-YYYY-MM-DD.log`, under `/app/api/logs`, kept in the named volumes `gateway-logs`
  and `api-logs`, so they survive a redeploy. Inside a day they keep the size rotation
  (10 MB and 10 files for `combined`, 5 MB and 5 files for `error`). Today and the 29
  previous days are kept; files dated 30 or more days ago are deleted. Legacy undated
  `combined*.log` and `error*.log` files are deleted when their last modification is 30
  days or more old. The remaining files are trimmed to 100 MB (`combined`) and 25 MB
  (`error`). Read today's with
  `docker exec classroompath-gateway tail -n 100 logs/combined-$(date -u +%F).log` (same
  for `classroompath-api`, replacing `combined` with `error` for errors).
- Docker's own container logs (`docker logs <container>`) are limited to three files of
  10 MB per service and are lost when the container is recreated.
- On Linux servers with `systemd-journald`, deploys (`scripts/deploy-staging-remote.sh`,
  `scripts/deploy-production-remote.sh`, and production rollback) and
  `scripts/start-observability.sh` automatically activate the overlay
  `docker/docker-compose.journald.yml` (and `docker/observability/docker-compose.journald.yml`
  for the Collector) when `/run/systemd/journal/socket` exists. Deploys export
  `COMPOSE_FILE=docker-compose.yml:docker-compose.journald.yml` unless `COMPOSE_FILE` is
  already set. The containers then use `driver: journald`, so retention by time is controlled
  by systemd in `/etc/systemd/journald.conf.d/` (for example `MaxRetentionSec=30day` and
  `SystemMaxUse=256M`) and old logs expire even with low traffic. `docker logs` keeps working.
- Without systemd, the `json-file` fallback in `docker/docker-compose.yml` stays active
  (`3 x 10 MB` per service).
- `SERVICE_VERSION` in the API containers comes from `APP_SHA` (gateway) and
  `OPENPATH_SHA` (API). Compose does not take these from the `env_file` of the services:
  on a manual recreate pass `--env-file config/.env`, which holds the values last persisted
  by a deploy or rollback. Without them in the shell or that file, both show `unknown`.

## Observability Collector

The log volumes can be read by a separate OpenTelemetry Collector that filters each JSON line to a
small allow-list and sends it over OTLP/HTTP. It lives in its own Compose project
(`docker/observability/docker-compose.yml`) so it never affects the application stack, deploys or
rollbacks. The generated allow-lists are in `docker/observability/log-filter.generated.yaml`
(`npm run observability:filter` rewrites them, `npm run observability:filter:check` checks them).
The same generated file also carries the PostgreSQL session transform and filter, whose table
allow-list comes from the `pgTable(...)` declarations in both database schemas.

Optional server and PostgreSQL metrics live in `docker/observability/metrics.yaml` and are added by
the overlay `docker/observability/docker-compose.metrics.yml`. The overlay only changes the
Collector service, uses an in-memory queue for metrics so a rejected metrics token cannot block
logs, and keeps the image and container hardening in the base Compose file.

Configuration is a file owned by the deploying user outside the checkout,
`<deploy root>/observability.env` (for staging `/srv/classroompath/observability.env`), with mode
`0600` and these four variables (no values committed):

- `OBSERVABILITY_OTLP_ENDPOINT`
- `OBSERVABILITY_OTLP_USER`
- `OBSERVABILITY_OTLP_TOKEN`
- `OBSERVABILITY_ENVIRONMENT` (`staging` or `production`)

Without that file, or if any variable is empty, `scripts/start-observability.sh` prints that
observability is not configured and exits 0 without starting anything. With it configured, the
script checks the log volumes and disk, validates the Collector configuration, starts the project
and checks that the container stays running. Deploys call it as a best-effort last phase.

Metrics stay off unless all three PostgreSQL variables are present in `observability.env`:
`OBSERVABILITY_PG_USER`, `OBSERVABILITY_PG_PASSWORD` and `OBSERVABILITY_PG_DATABASE`
(`OBSERVABILITY_PG_ENDPOINT` is optional and defaults to `host.docker.internal:5432` in the
overlay). With all three the start script uses both Compose files and validates the three Collector
files. With only one or two it names the missing variables and starts logs only. It never prints
the database user or password. Create or rotate the read-only database role manually once with:

```bash
bash scripts/provision-observability-db-user.sh
```

The script is idempotent, writes the three database variables atomically to `observability.env`
with mode `0600`, and verifies that the role can read `pg_stat_database` but no application table.
It does not restart the Collector; run `scripts/start-observability.sh` afterwards.

Start, inspect and stop it manually:

```bash
bash scripts/start-observability.sh
docker compose --env-file /srv/classroompath/observability.env \
  -f docker/observability/docker-compose.yml ps
docker compose --env-file /srv/classroompath/observability.env \
  -f docker/observability/docker-compose.yml logs --tail 100
docker compose --env-file /srv/classroompath/observability.env \
  -f docker/observability/docker-compose.yml down
```

The last command stops the Collector without removing its state volume (`classroompath-observability-state`)
or the API log volumes. When metrics are enabled, pass both Compose files to the manual commands:
`-f docker/observability/docker-compose.yml -f docker/observability/docker-compose.metrics.yml`.
The leak smoke test is `npm run test:observability-leak`; it includes the log, queue, metrics and
PostgreSQL session phases. Before bumping the Collector image version, repeat that test because the
feature gate, filter and session receiver behavior must still hold.

## Grafana Alerts And Telegram Notices

Grafana Cloud evaluates the rules in `docker/observability/alerts/rules.yaml` and sends Telegram
messages from `docker/observability/alerts/telegram.tmpl` (template `classroompath.telegram`). They
live in the Grafana folder `classroompath-avisos` and all use the contact point `telegram-avisos`.
The `environments` list at the top of `rules.yaml` controls which deployments receive alerts; it
currently contains only `staging`, so adding `production` there later is enough when its Collector
starts sending data.

The eleven rules are:

- `Sin datos`: no `system_uptime_seconds` in an 8-minute window, kept for 2 minutes before
  notifying (10 minutes in total).
- Database down (`classroompath-base-datos-caida`): `postgresql_connection_max` missing for 3
  minutes while the server still reports metrics; when the server is silent too, only `Sin datos`
  fires.
- `Disco lleno`: filesystem used space above 85 % for 10 minutes.
- `Errores nuestros`: five or more gateway 5xx responses in 10 minutes, kept for 2 minutes before
  notifying (so errors that appear before `Service started` during a deployment are covered),
  suppressed when a `Service started` log appears in the same window and environment; the message
  includes the service version when present.
- `Reinicios repetidos`: three or more `Service started` logs for the same service in 15 minutes.
- `Rechazos a equipos`: five or more gateway 429 responses in 10 minutes from the `global` or
  `agent_delivery` rate-limit buckets when `openpath.rate_limit.target` is `machine` or `panel`
  (the gateway records that fixed target instead of the requested path, so Internet scanners
  classified as `other` do not count), or on whitelist download, event stream, domain unblock
  request or application unblock request routes; `auth` and `onboarding` rejections are excluded.
- Free tier limit (`classroompath-limite-gratuito`): 80 % of included logs, metrics series or
  Synthetic Monitoring check executions (`Afecta a: registros`, `series` or `sondas`),
  evaluated every minute and kept for 1 hour before notifying, repeated every 24 hours when still
  firing. Notifications are active only during the `classroompath-diurno` time interval
  (09:00-21:00 Europe/Madrid), so it does not send a false recovery at night.
- Web down (`classroompath-web-caida`): no city has a successful `/cp/ready` visit in the last
  11 minutes in staging or 5 minutes in production, so a single failed visit during a deployment
  does not notify. If `Sin datos` arrives at the same time the whole server is down; otherwise
  check the connection, the certificate and the proxy.
- Extension unavailable (`classroompath-extension-caida`): no successful visit to the extension
  download in 21 minutes; new computers cannot install it. Waits 0 seconds and notifies after
  the 21-minute window.
- Certificate expiring (`classroompath-certificado`): the earliest certificate expiry is under
  14 days away, evaluated every minute and kept for 1 hour before notifying. The value is in
  days; notifications are active only during `classroompath-diurno` and repeat every 24 hours.
- Probes stopped (`classroompath-sondas-paradas`): no `probe_success` for `classroompath-web`
  in 30 minutes for an environment, kept for 2 minutes before notifying. The website can still
  be working; the alert means Grafana has stopped receiving probe results, so check that the
  Synthetic Monitoring checks are active and the external probe service is responding.

Rules are evaluated every minute. Log queries use instant mode. Count-style query results treat
no data as OK, query errors keep the last state (`KeepLast`) and `Sin datos` alerts on missing data
or query errors. Notifications are grouped by environment, alert, `service_name`,
`service_version` and `usage_source`, repeated every 4 hours (24 hours for the free tier limit).
Firing messages include what to check and the query; recovery messages only show the title,
environment, service or usage source when present and the start/end time in Europe/Madrid.

Apply them from the repository with a local, untracked env file containing `GRAFANA_SERVER` and
`GRAFANA_TOKEN` (mode `0600`):

```bash
node scripts/apply-grafana-alerts.mjs --env-file /path/to/grafana-alerts.env
node scripts/apply-grafana-alerts.mjs --env-file /path/to/grafana-alerts.env --apply
```

`GRAFANA_SERVER` must use HTTPS except for a local test server. Without `--apply` the script only
prints what would change. It writes the group as a whole, so a rule removed from `rules.yaml`
disappears, and repeating it with no file changes reports `No changes.` It only updates the
`classroompath-avisos` folder, its rule group, the `classroompath.telegram` template and the
`classroompath-diurno` time interval; it refuses to run when the contact point `telegram-avisos`
is missing and never writes contact points, notification policies or datasources. The minimum
Grafana role it needs is Editor (a Viewer token cannot apply changes).

Once, in Grafana, open the `telegram-avisos` contact point and paste this in its Message field
(with Parse mode HTML):

```text
{{ template "classroompath.telegram" . }}
```

The Telegram API token stays in Grafana and must not be copied to this repository. The template
escapes HTML for Telegram and formats alert start times in Europe/Madrid.

To silence one alert during maintenance, use Grafana's Alerting > Silences screen and match the
`alertname` label (for example `Errores nuestros`) plus `deployment_environment_name` if only one
environment should be silenced. Remove the silence when maintenance ends. Do not edit the rule to
disable it permanently unless that is intended: the next apply would restore it.

The static checks for the rules, template and apply script run in CI. The full Docker smoke test is
`npm run test:observability-alerts`; it starts a pinned Grafana 13.4.0 with Prometheus and Loki, a
fake Telegram server and short-lived test-only durations, and takes about a minute. It downloads
an image of about 1 GB and is not part of CI.

## External Synthetic Probes

Synthetic Monitoring checks the public endpoints from outside the servers, using the definitions
in `docker/observability/probes.yaml` and Grafana Cloud's `synthetic-monitoring-datasource`. The
checks only read public routes:

- `classroompath-web`: `GET /cp/ready` from Spain and Paris; every 5 minutes in staging
  (2 minutes in production), expecting HTTP 200 over HTTPS with `"ready":true` in the body.
- `classroompath-extension`: `GET /api/extensions/firefox/openpath.xpi` from Spain; every
  10 minutes in staging and production, expecting HTTP 200 over HTTPS with
  `Content-Type: application/x-xpinstall`.

Checks have a 10-second timeout, do not follow redirects, collect basic metrics only, turn off
Synthetic Monitoring's own alerts (`alertSensitivity: none`) and carry the label
`deployment_environment_name=<environment>`. The alert rules `classroompath-web-caida`,
`classroompath-extension-caida`, `classroompath-certificado` and
`classroompath-sondas-paradas` watch those probe metrics.

Staging spends about 21,600 executions per month (17,280 for web plus 4,320 for the extension).
Adding production adds about 47,520 more (43,200 plus 4,320), for 69,120 total. The script
counts a 30-day month and refuses any configuration above 80,000 executions per month before
contacting Grafana.

Change `docker/observability/probes.yaml` and apply it with the same untracked Editor env file
used for alerts, plus one HTTPS origin (no path or credentials) for each environment in the list:

```bash
node scripts/apply-grafana-probes.mjs \
  --env-file /path/to/grafana-alerts.env \
  --target staging=https://classroompath.example.invalid
node scripts/apply-grafana-probes.mjs \
  --env-file /path/to/grafana-alerts.env \
  --target staging=https://classroompath.example.invalid \
  --apply
```

Without `--apply` it only prints the plan, the monthly execution total and any check it would
create, update or delete. It only manages checks whose `job` starts with `classroompath-`;
foreign checks are never touched. Repeating an apply with no file change reports `No changes.`
It resolves the datasource and city ids through Grafana at apply time, so city names are written
by name and no separate Synthetic Monitoring token is stored. Like the alerts script, it accepts
HTTPS origins and refuses non-local HTTP.

To add production, add `production` to `environments` in both
`docker/observability/probes.yaml` and `docker/observability/alerts/rules.yaml`, pass
`--target production=https://<production-origin>` with the owner's permission to create the
checks, and apply both files. Production stays out of both lists until the owner authorizes that
target and the execution budget above.

## Nginx Proxy Manager Setup

Proxy Host details:

| Field                 | Value                                                   |
| --------------------- | ------------------------------------------------------- |
| Domain Names          | `classroompath.example.invalid` or the staging hostname |
| Scheme                | `http`                                                  |
| Forward Hostname/IP   | `classroompath-spa`                                     |
| Forward Port          | `8080`                                                  |
| Block Common Exploits | enabled                                                 |

SSL:

- request a real certificate
- force SSL
- enable HTTP/2

Advanced tab:

- paste `docker/npm-advanced-config.txt`

The gateway takes the client IP from the end of `X-Forwarded-For`: Nginx Proxy Manager appends the real
address there, and the gateway trusts only `loopback`, `linklocal`, and `uniquelocal` hops before taking
the first non-internal address. The gateway port must not be reachable from any other private network
that is not trusted, or a direct client could forge that header.

## Important Notes

- `docker/spa-nginx.conf` only serves static assets and SPA fallback inside the SPA container
- host-level routing for `/`, `/pricing`, `/cp/*`, `/api/*`, `/trpc/*`, `/w/*`, `/health`, and `/api/machines/events`
  is handled by Nginx Proxy Manager, not by the SPA container
- if Nginx Proxy Manager runs in a different Docker network, it must still be able to resolve
  `classroompath-spa` and `classroompath-gateway`
