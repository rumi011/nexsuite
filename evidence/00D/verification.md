# Checkpoint 00D · Jobs, sensitive data and recovery PoC verification

Local foundation checks passed on Windows, 16 December 2026. This checkpoint verifies durable outbox relay, isolated Redis Cache vs Redis Queue (BullMQ), job execution-time authorization recheck, tenant-scoped SSE refresh hints, AES-256-GCM field-level encryption with blind indexing and key rotation, private object store & domain/branding isolation, and an isolated PostgreSQL 17.9 WAL/PITR restore drill.

## Scope and artifacts

| Artifact | Responsibility |
| --- | --- |
| [outbox_identity.sql](../../infra/postgres/00d/outbox_identity.sql) | Extends `public.outbox` (retry/backoff/dead-letter/stale-claim recovery) and `public.worker_receipt` (`FORCE ROW LEVEL SECURITY`); adds `authority.worker_authorized()`, `public.identity_record` (`FORCE ROW LEVEL SECURITY`, unique tenant-scoped blind index), `public.private_object` (`tenants/<uuid>/%` check + `FORCE ROW LEVEL SECURITY`), `authority.tenant_domain`, `authority.tenant_branding`, and `authority.resolve_host()`. |
| [outbox-relay.ts](../../tests/00d/outbox-relay.ts) | `OutboxRelay` (`outbox_dispatcher` role -> BullMQ `Queue` with `jobId` dedupe and minimal metadata) and `createTenantWorker` (`tenant_worker` role, `authority.worker_authorized()` recheck at execution and before delivery, idempotent `worker_receipt`). |
| [sse.ts](../../tests/00d/sse.ts) | `TenantSseServer` (`GET /api/v1/events`, session/tenant verification via `authority.current_tenant()` + `authority.facts()`, minimal `{ eventId, type, version }` hints, `Last-Event-ID` `context.sync` refetch, heartbeat, and automatic disconnect on session revocation). |
| [crypto.ts](../../tests/00d/crypto.ts) | Envelope AES-256-GCM (`KEK` wrapping random `DEK`, 12-byte random nonce, 16-byte auth tag, AAD `tenantId:recordId:fieldName:vN`), separate `searchMasterKey` -> tenant-scoped HMAC-SHA-256 blind index, key rotation (`v1 -> v2`), and fail-closed `CryptoError`. |
| [storage-brand.ts](../../tests/00d/storage-brand.ts) | Tenant-prefixed signed download URL creation/verification (`tenants/<tenantId>/...`, short TTL, HMAC-SHA-256) and `extractTrustedHost()` rejecting spoofed `X-Forwarded-Host` when untrusted. |
| [pitr-drill.ts](../../tests/00d/pitr-drill.ts) | Isolated PostgreSQL 17.9 WAL archiving (`wal_level=replica`, `archive_mode=on`), `pg_basebackup`, pre-target (`T1`, `T2`) and post-target (`T3`) transactions, isolated recovery container (`recovery.signal` + `recovery_target_time`), ledger/outbox/identity/object reconciliation, and RPO/RTO measurement. |
| [verify.mjs](../../tests/00d/verify.mjs) | 7-group end-to-end verification harness against PostgreSQL 17.9, Redis Cache (`allkeys-lru`), and Redis Queue (`noeviction`, AOF). |

## Execution evidence

Run `corepack.cmd pnpm test:00d` from the repository root with Docker Desktop running.

| Integration group | Observed result |
| --- | --- |
| Separate Redis Cache & Queue | Cache confirmed `maxmemory-policy=allkeys-lru`, `appendonly=no`; Queue confirmed `maxmemory-policy=noeviction`, `appendonly=yes`. |
| Outbox relay, BullMQ worker, idempotency, cache eviction | `outbox_dispatcher` denied direct `public.booking` read (`42501`); cache `FLUSHDB` did not affect queue/outbox; duplicate poll/replay executed side effect exactly once (`worker_receipt`). |
| Queue container restart & delayed revocation | Pending outbox event survived queue container stop/restart; suspending Tenant B before worker execution caused `authority.worker_authorized()` to deny (`LICENSE_SUSPENDED`), skip side effect, and mark outbox `dead`. |
| SSE refresh hints & tenant isolation | Unauthenticated (`401`) and cross-tenant (`403`) rejected; Tenant A received minimal hint without PII while Tenant B stayed quiet; `Last-Event-ID` emitted `context.sync`; membership deactivation + `revalidateAll()` emitted `session.revoked` and closed stream. |
| AES-256-GCM encryption, blind index & key rotation | No plaintext PII in `public.identity_record`; normalized blind index matched within Tenant A and differed for Tenant B; 1-bit tamper and cross-tenant AAD replay threw `CryptoError`; `v1 -> v2` rotation succeeded and retired `v1` KEK failed closed on old ciphertext. |
| Private storage URLs & domain/brand isolation | Cross-tenant key prefix, cross-tenant verification, expired TTL, and tampered signature rejected; `authority.resolve_host()` resolved active verified TLS host (`Alpha Travels`), returned `null` for unverified host, and fell back to `NexSuite` when white-label disabled. |
| PostgreSQL WAL & PITR restore drill | Isolated restore recovered `T1` and `T2` (`2` bookings, `2` balanced vouchers, `2` outbox rows), excluded post-target `T3` (`1` booking), verified zero unbalanced vouchers, decrypted `identity_record` with restored key `v1`, and verified `private_object` metadata. |

## Measured recovery metrics (local synthetic drill)

- **Measured RPO (WAL archive lag)**: `180 ms` (target `<= 15 min`; internal objective `<= 5 min`).
- **Measured RTO (isolated restore + promotion + reconciliation)**: `1709 ms` (~`1.71 s`; proposed target `<= 2 h`).

## Quality gates and remaining items

- `corepack.cmd pnpm format`, `corepack.cmd pnpm lint`, `corepack.cmd pnpm typecheck`, `corepack.cmd pnpm test`, `corepack.cmd pnpm build`, `corepack.cmd pnpm test:00b`, `corepack.cmd pnpm test:00c`, `corepack.cmd pnpm test:00d`, and `corepack.cmd pnpm audit` passed after final edits.
- `.github/workflows/checkpoint.yml` updated to include `corepack pnpm test:00d`.
- Architecture §§12–13, 16–18, 21, §23 G4/G6/G7; NFR-16/17/18. Production KMS/secret store integration, real DNS/TLS certificate lifecycle, and Checkpoint 00E gate review remain pending.
