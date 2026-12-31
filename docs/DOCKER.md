# Docker Deployment With Nginx Proxy Manager

> Status: maintained
> Applies to: local and server Docker Compose deployment shape
> Last verified: 2026-12-27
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

## Quick Start

```bash
cp config/.env.example config/.env
docker compose -f docker/docker-compose.yml up -d --build
docker compose -f docker/docker-compose.yml ps
```

## Logs

- Each API writes `combined.log` and `error.log` under `/app/api/logs`, kept in the
  named volumes `gateway-logs` and `api-logs`, so they survive a redeploy. Read them with
  `docker exec classroompath-gateway tail -n 100 logs/combined.log` (same for
  `classroompath-api`).
- Docker's own container logs (`docker logs <container>`) are limited to three files of
  10 MB per service and are lost when the container is recreated.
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
or the API log volumes. The leak smoke test is `npm run test:observability-leak`; before bumping the Collector image version,
repeat that test and its small-queue restart phase because the feature gate and filter behavior must
still hold.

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
