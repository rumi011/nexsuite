# Checkpoint 00C · License, permission and concurrency PoC verification

Local foundation checks passed on Windows, 16 December 2026. This checkpoint verifies the synthetic contract, term, snapshot, compact authority, versioned compiled cache, advisory lock (namespace 1001), quota reservation, maker-checker approval, and failure-handling PoC.

## Scope and physical PoC model

| Artifact | Responsibility |
| --- | --- |
| [license.sql](../../infra/postgres/00c/license.sql) | `authority.access_control` (version, lock_key, suspended, closed), `contract`, `snapshot`, non-overlapping `term` (`btree_gist` exclusion + `validate_term` perpetual trigger), `member_policy`, `permission`, `action_catalog`, `record_scope`, `exception_grant`, `platform_actor`, `change_request`, `change_audit`, `change_outbox`, `license_state()`, `facts()`, `compiled()`, and `lock_write()`. |
| [changes.sql](../../infra/postgres/00c/changes.sql) | `payment_once` unique index, `propose()` and `approve()` (maker-checker `maker <> checker`, `pg_advisory_xact_lock(1001, lock_key)`, `expected = version` check, dependency validation, audit + outbox), and `public.quota_usage` / `public.reservation` with `FORCE ROW LEVEL SECURITY` and `tenant_runtime` scoped grants. |
| [access.ts](../../tests/00c/access.ts) | `accessGuard` enforcing compact live `facts()` + `eligibility()`, HMAC-SHA-256 signed Redis compiled-grant cache (`perm:v1:<tenant>:<actor>:<version>:<snapshot>:<roleVersion>:<memberVersion>:<scope_hash>`) with `PXAT` bounded by `deadline`, `lock_write()` + pre-commit live `clock_timestamp()` recheck on writes, and fail-closed `503 AUTHORITY_UNAVAILABLE` on DB outage. |
| [quota.ts](../../tests/00c/quota.ts) | Atomic `reserve`, `consume`, and `release` against `quota_usage` (`used + reserved + quantity <= limit`), idempotent reservation state, conflict detection (`409`), and TTL expiry reclamation. |
| [verify.mjs](../../tests/00c/verify.mjs) | 9-group real-service integration harness against PostgreSQL 17.9 (`tenant_runtime` and `platform_service`) and Redis 7.4.8 (`allkeys-lru`, ephemeral auth). |

## Execution evidence

Run `corepack.cmd pnpm test:00c` from the repository root with Docker Desktop running.

| Integration group | Observed result |
| --- | --- |
| Exact PostgreSQL microsecond vectors | `license_state()` verified at exact microsecond boundaries (`SCHEDULED` -> `ACTIVE` -> `GRACE` -> `EXPIRED`, and perpetual `host_end` `ACTIVE` -> `EXPIRED`). |
| Pending, maker-checker, payment dedupe, intervals, dependencies, audit/outbox | Unlicensed `read` denied (`FEATURE_NOT_LICENSED`); self-approval rejected (`P0002`); idempotent `approve` replay returned version 2; duplicate `payment` rejected (`23505`); overlapping term rejected (`23P01`); missing dependency rejected; non-perpetual null `ends` rejected; stale `expected` version rejected; `change_audit` and `change_outbox` recorded 1 row each. |
| Granular entitlements, user deny, role/member revoke, live scope | Warm cache hit verified (`database` -> `cache`); cross-tenant, unknown action, wrong branch, foreign record, and unpermitted field (`salary`) denied (`ACTION_FORBIDDEN`); user deny, role revoke, membership deactivation, and live record branch change all enforced immediately. |
| Concurrent quota reservations, conversion, release, expiry | Concurrent last-seat `reserve` allowed 1 and rejected 1 (`QUOTA_EXCEEDED`, 409); idempotent `reserve` / `release` / `consume` replays preserved state; expired reservation reclaimed (`expired`). |
| Shared/exclusive advisory lock ordering (namespace 1001) | In-flight shared write completed before exclusive `suspend` committed; subsequent write denied (`LICENSE_SUSPENDED`); uncommitted exclusive `suspend` blocked write until `COMMIT`, then denied. |
| Access guard cold/warm timings (60 samples each) | Cold DB rebuild: `p50 20.35 ms`, `p95 44.67 ms`, `p99 87.44 ms`. Warm Redis hit: `p50 8.66 ms`, `p95 13.32 ms`, `p99 14.45 ms` (within `<=50 ms` p95 working target). |
| Future trial, renewal, downgrade, live expiry during posting, grace, owner history | Scheduled -> `TRIAL` -> `ACTIVE` (downgrade revoked `travel.booking.export` and lowered `limit` to 0); `pg_sleep` past `expiry` rolled back in-flight write (`LICENSE_GRACE_READ_ONLY`, 0 bookings); `GRACE` allowed read and record-scoped `finance.payment.settle` exception only; `EXPIRED` allowed owner historical read and denied staff/non-historical reads. |
| Lapse, cancellation at paid end, perpetual hosting, closed priority | Cancelled term transitioned `ACTIVE` -> `EXPIRED` at `ends` without grace; perpetual contract with active `hosting_end` transitioned to `ACTIVE`; `SUSPENDED` and `CLOSED` took precedence. |
| Redis outage & primary DB outage | Paused Redis reconstructed permissions from PostgreSQL and enforced live role revocation; unpaused Redis resumed cache hits; stopped PostgreSQL failed closed (`503 AUTHORITY_UNAVAILABLE`) for both `read` and `write` even with a warm Redis entry. |

## Quality gates and remaining items

- `corepack.cmd pnpm format`, `corepack.cmd pnpm lint`, `corepack.cmd pnpm typecheck`, `corepack.cmd pnpm test`, `corepack.cmd pnpm build`, `corepack.cmd pnpm test:00b`, and `corepack.cmd pnpm test:00c` passed after final edits.
- `.github/workflows/checkpoint.yml` updated to include `corepack pnpm test:00c`.
- Architecture §§8–11.2, §23 G1, §23.1; SRS §§3.28–3.29, 3.46–3.51, 3.53; NFR-01/04/17; UAT-01/11–14. This is synthetic PoC evidence only; production endpoints, real SSE/outbox relay (Checkpoint 00D), and owner sign-off on SRS §7 defaults (trial/grace/cancellation/emergency review) remain pending.
