# Routes and Ports Contract

> Status: maintained
> Applies to: ClassroomPath gateway, OpenPath upstream, and public host routing
> Last verified: 2026-12-24
> Source of truth: `docs/contracts/routes-ports.md`

Source files:

- `docker/docker-compose.yml`
- `docker/npm-advanced-config.txt`
- `docker/spa-nginx.conf`
- `api/src/lib/gateway/health-routes.ts`
- `api/src/lib/gateway/proxy-routes.ts`
- `api/src/lib/gateway/spa-routes.ts`
- `api/src/lib/openpath-proxy-policy.ts`
- `config/deploy-targets.json`

## Containers And Ports

From `docker/docker-compose.yml`:

- `classroompath-gateway`
  - container port: `3001`
  - host ports: `3000:3001` and `3001:3001`
- `classroompath-api`
  - internal Docker-network exposure: `3000`
- `classroompath-spa`
  - container port: `8080`
  - host port: `8081:8080`

## Public Host Routing

Nginx Proxy Manager is expected to front the public hostname and route selected paths to the
gateway. The SPA container serves static assets; the gateway serves the public shell and all
policy/API entrypoints.

- `/` -> gateway public page handler
- `/pricing` and `/pricing/` -> gateway public page handler
- `/guias` and `/guias/*` -> gateway public page handler
- `/sitemap.xml` -> gateway public sitemap handler
- `/robots.txt` -> gateway public robots handler
- static assets -> served by the built SPA artifacts
- `/cp/*` -> ClassroomPath gateway
- `/api/*` -> gateway passthrough policy
- `/trpc/*` -> gateway passthrough policy
- `/w/*` -> gateway passthrough policy
- `/health` -> upstream OpenPath health passthrough

## First-Party Gateway Routes

- `GET /cp/health` -> lightweight gateway health JSON
- `GET /cp/ready` -> readiness check that can return `503`
- `POST /cp/stripe/webhook` -> raw-body Stripe webhook entrypoint
- `/cp/trpc/*` -> tenant-scoped ClassroomPath tRPC surface
- `POST /cp/trpc/windowsOfflineInstaller.generate` -> wrapper auth/policy, then OpenPath canonical generate
- `/`, `/pricing`, `/pricing/`, `/guias`, `/guias/*` -> SSR or SPA-shell public routes
- `/sitemap.xml`, `/robots.txt` -> generated public crawl routes

## Allowed Upstream Passthroughs

- `GET /health`
- `GET /api/config`
- `GET /api/extensions/firefox/openpath.xpi`
- `GET /api/windows-offline-installer/download?ref=<opaque-reference>`
- `/api/extensions/chromium/*`
- `/api/enroll/*`
- `/api/requests/submit`
- `/api/agent/windows/*`
- `/api/agent/linux/*`
- `POST /api/machines/register`
- `GET /api/machines/client-config`
- `GET /api/machines/events`
- `POST /api/machines/decommission/ack`
- `POST /api/machines/app-requests`
- `GET /api/machines/app-requests/:id`
- `/w/*`
- `/trpc/healthReports.submit`

## Explicit Rejections

- `/v2` -> `404`
- `/export` -> `404`
- raw `/trpc/*` is blocked except `healthReports.submit`
- unknown raw `/api/*` passthroughs are rejected by gateway policy
- every other `/api/machines` path or method -> `403`, never forwarded. The machine token is
  readable on the endpoint, so this list is closed: it holds only what the Windows and Linux
  agents call. A new agent route must be added here and to the proxy manifest
- `/cp/api/windows-offline-installer/download` -> `404`; the retired ClassroomPath binary route is not a compatibility alias

## SSE

- `GET /api/machines/events` is Server-Sent Events
- reverse proxies must disable buffering, caching, and gzip for this path

## Operational Notes

- canonical public URLs and health endpoints live in `config/deploy-targets.json`
- the SPA container nginx config is intentionally simple because the host-level proxy handles
  API/gateway routing before requests reach the SPA container
- `/cp/health` is intentionally lightweight gateway liveness and may remain `200` while
  `/cp/ready` is `503`; `/cp/ready` is the traffic/readiness gate and includes the gateway DB,
  schema, OpenPath availability, and `windowsOfflineInstaller` capability checks.
- The OpenPath API container's own `/health` Docker healthcheck is process liveness used by its
  container dependency chain; it is not a substitute for the gateway's `/cp/ready` capability
  gate. The gateway container healthcheck uses `/cp/ready`.
