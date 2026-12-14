# ADR 0004: OpenPath Domain-DB Consolidation Boundary

> Status: maintained
> Applies to: ClassroomPath shared-database persistence over OpenPath tables
> Last verified: 2026-12-14
> Source of truth: `docs/adr/0004-openpath-domain-db-consolidation.md`

**Decision status:** Accepted
**Date:** 2026-12-14
**Decision makers:** ClassroomPath maintainers

## Context

ClassroomPath shares a PostgreSQL database with OpenPath and needs the same
persistence semantics for shared tables such as `machine_exemptions`. Keeping a
separate hand-maintained implementation in ClassroomPath has already produced
behavioral drift from OpenPath (operational exemption conflict reuse and active
exemption ordering).

Some OpenPath capabilities, such as runtime artifact and installer handling,
are consumed through an HTTP gateway. Database-backed domain operations are
different: ClassroomPath already owns a consolidated PostgreSQL pool and
repository layer that co-locates writes with `pg_notify` event publishing. Moving
every domain write behind HTTP would change transaction and event ordering,
interleave with the durable cross-system mutation ledger from ADR 0001, and add
network latency without removing the need to reason about shared rows.

OpenPath now exposes its canonical Drizzle schema, executor contract, schedule
clock helpers, and domain persistence primitives as the internal workspace
package `@openpath/domain-db`. That package has no transport, process config, or
connection singleton of its own. It accepts a caller-supplied `DbExecutor`.

## Decision

Use a hybrid boundary:

1. **In-process domain persistence through `@openpath/domain-db`.** ClassroomPath
   consumes `@openpath/domain-db` over its existing consolidated pool
   (`275d6c0`) through the local adapter `api/src/openpath/domain-db.ts`. That
   adapter is the only legal import point for `@openpath/domain-db/*` in
   ClassroomPath API source.
2. **Repository ownership stays in ClassroomPath.** Database writes and reads
   live in `api/src/db/openpath-repos/*`, which pass `openpathDb` as the
   `DbExecutor` and keep `await notifyOpenPathClassroomChanged(...)` co-located
   with each mutation. The first pilot domain is `machine-exemptions`.
3. **Tenant isolation remains application-layer.** The domain package has no
   tenant concept. Services still call the tenant-access helpers before reaching
   repositories, preserving ADR 0003. Static guards are extended so only
   repositories may import the domain-db adapter and services importing it stay
   subject to the tenant-scoping guard; the schema-mirror contract now reads the
   upstream schema from `upstream/openpath/domain-db/src/schema.ts`.
4. **HTTP gateway stays for runtime and artifact capabilities.** The HTTP gateway
   established in `a602f9a` remains reserved for runtime or artifact operations
   such as offline installer distribution. Domain CRUD and persistence are not
   delegated over HTTP. This preserves the durable mutation ledger and retry
   model from ADR 0001.
5. **Migration is incremental.** `api/src/db/openpath.ts` and the remaining
   mirrored-table repositories stay in place for domains not yet migrated. They
   are migrated in later waves once this pattern is proven by the pilot.

## Alternatives Considered

- **Delegate all shared-table CRUD through the HTTP gateway (`a602f9a`).**
  Rejected because it moves durable domain writes across a network boundary,
  complicates transactional ordering and event publication, duplicates tenant
  checks, and does not align with the cross-system mutation ledger in ADR 0001.
- **Import `@openpath/api` into ClassroomPath.** Rejected because it couples the
  wrapper to Express, tRPC, process configuration, logging, hashing, and
  singleton pool lifecycle.
- **Keep copying machine-exemption persistence into repositories.** Rejected
  because the copy already drifted on operational conflict reuse and canonical
  ordering; future shared-table domains would repeat the same defect.

## Consequences

### Positive

- Both processes execute exactly the same persistence code for the pilot domain
  while keeping their own executor, pool, event publisher, and tenant checks.
- No database, pool, or configuration singleton is imported into the package, so
  tests remain configurable and the package stays reusable.
- The wrapper boundary remains explicit and mechanically enforced by source-text
  contract tests.
- Existing ADR 0001 ledger flows and ADR 0003 tenant isolation guarantees remain
  intact.

### Negative

- ClassroomPath must keep the submodule workspace, Docker build stages, and
  build ordering aligned with `@openpath/domain-db`.
- Two layers remain for each migrated domain (package primitives plus repository
  adapter) until repositories become thin pass-throughs.

### Neutral

- `api/src/db/openpath.ts` remains the mirror for domains outside this pilot, and
  the schema-mirror contract continues to compare all mirrored tables against the
  canonical upstream schema until later waves remove the mirror.
- Docker runtime images must include built `@openpath/domain-db` artifacts
  alongside `@openpath/shared` so the gateway and migration images resolve the
  workspace package.
