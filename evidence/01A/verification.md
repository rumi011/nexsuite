# Checkpoint 01A · Platform & Tenant Foundation Verification

Local verification passed on Windows, 16 December 2026.

## Implemented Artifacts

- [001_platform_tenant_foundation.sql](../../infra/postgres/migrations/001_platform_tenant_foundation.sql): `authority.platform_user`, `authority.company` (`USD` default base currency, `Asia/Dhaka` timezone, `DD-MM-YYYY` date format), `authority.session_grant`, `authority.current_tenant()`, and `public.tenant_config` (`FORCE ROW LEVEL SECURITY` + `tenant_runtime` policy).
- [packages/shared/src/index.ts](../../packages/shared/src/index.ts): Centralized `WORKSPACE_DEFAULTS` (`USD`, `Asia/Dhaka`, `DD-MM-YYYY`, `2` decimals, `HALF_UP`, `14` trial days, `7` grace days).
- [apps/api/src/core/config.ts](../../apps/api/src/core/config.ts): `loadAppConfig()` reading environment overrides with approved D01/D02 defaults.
- [apps/api/src/core/db.ts](../../apps/api/src/core/db.ts): `createRolePool()` bounded `pg.Pool` factory.
- [apps/api/src/core/tenant-transaction.ts](../../apps/api/src/core/tenant-transaction.ts): `runTenantTransaction()` with transaction-local `nex.tenant`/`nex.session` and fail-closed `TenantContextError`.
- [tests/01a/verify.mjs](../../tests/01a/verify.mjs): 4-group Checkpoint 01A integration suite (`corepack.cmd pnpm test:01a`).

## Verification Results

- `corepack.cmd pnpm test:01a` → **PASS** (4/4 groups: D01/D02 config defaults, two-tenant `USD`/`BDT` isolation, cross-tenant/missing-context/`platform_service` denial, rollback/pool-reuse/concurrent operations).
- `corepack.cmd pnpm format`, `lint`, `typecheck`, `test`, `build`, `audit` → **PASS**.

## Independent remediation verification · 17 December 2026

Status: **BLOCKED before baseline commit**. The PASS above is the historical 16 December result.

- The tenant transaction helper discards the checked-out client if rollback fails. Its single release path preserves the original transaction error. A fault-injected rollback on a real one-connection PostgreSQL pool verified client removal, a different backend PID, and no tenant context on the replacement.
- The API validates configuration before listening. Positive tests cover all three database date formats, EUR, UTC, a 21-day trial and zero grace. Negative tests cover invalid currency, timezone, date format, trial and grace. D01/D02 defaults passed.
- Restored the public LocalService type and retained the new shared defaults.
- Added test:01a to CI alongside the existing Phase 00 jobs. Hosted CI was not run.

Local environment: Windows PowerShell, Node 22.21.1, pnpm 10.34.10, Docker Desktop, isolated PostgreSQL 17.9 and Redis 7.4.8. Commands used the corepack.cmd pnpm prefix.

| Command | Exit | Elapsed | Observed result |
| --- | --- | --- | --- |
| test:01a | 0 | 135.421 s | 6/6 groups including configuration, restricted-role isolation and rollback failure |
| test:00b | 0 | 49.351 s | 10/10 groups. 80 reads, concurrency 8, two backends, 142.82 ms p95 end-to-end, 58 reads/s, zero benchmark deadlocks |
| test:00c | 0 | 59.923 s | 9/9 functional groups. 60 cold samples, 173.45 ms p95; 60 warm samples, 106.98 ms p95. Warm result exceeds the approved D14 target of 50 ms. The script records timings without enforcing this threshold |
| test:00d | 1 | 53.306 s | First two groups passed. During queue restart Docker returned 125 because the previous container still held the test queue name. Remaining groups did not complete |
| format, lint, typecheck, test, build, audit, process smoke | NOT RUN | — | The post-remediation gate sequence stopped at the first nonzero command per the owner stop condition. Earlier independent results apply only to the pre-remediation tree |

No verified 01A commit created. The last closed commit is bb202e4. The queue restart failure does not establish a loss of persisted queue data. The cause of the timing regression is unverified. Resolve the restart conflict and reproduce the guard benchmark before checkpoint sign-off.

## Foundation blocker re-verification

**01A remains BLOCKED.** HEAD is bb202e4. The repeated final guard checks produced exit codes 1, 1 and 0. No baseline commit was made. The four 01A remediations remain present and all six 01A groups passed.

### 00D recovery

The old harness stopped an auto-removing container and immediately requested the same name. Docker rejected the new run while it still held the old name. The repaired harness uses a full per-run UUID and ownership labels, stops and explicitly removes the owned container by ID before recreating it, and verifies cleanup of its labelled containers and test volumes. A waiting BullMQ job survived replacement on the AOF volume and reached worker authorization without relay republication. Revoked access denied the side effect. Three complete seven-group runs passed. PITR archive lag / restore time in milliseconds were 8763 / 19066, 1104 / 12806 and 1606 / 5743. An earlier development run failed on an intermediate SQL migration syntax error before queue recovery.

### 00C investigation

Windows 10.0.26200, i7-1165G7, 8 logical CPUs, 16.86 GB physical memory. Docker Desktop 29.10.2 under WSL2 exposed 8 CPUs and 8.17 GB. PostgreSQL 17.9 used a 384 MiB container, a four-connection Prisma pool and loopback TCP. Redis 7.4.8 used a 128 MiB container, 32 MiB evictable cache and an authenticated connection. The guard benchmark uses the preceding functional workload and one priming read, then 60 sequential cold and 60 warm reads. Timing excludes explicit cache eviction. Throughput includes it. Every completed cold/warm series verified database/cache source respectively, with zero sample errors.

The guard implementation matched bb202e4 before remediation. Historical warm p95 measurements were 14.13, 23.91 and 106.98 ms. Historical host contention was not recorded. A fresh unchanged-code run reproduced 81.55 ms, with a 100% hit ratio. Diagnostic p95 measurements in ms were 0.10 for a warmed diagnostic pool checkout, 2.40 for SELECT 1, 2.40 for Redis PING, 19.87 for a minimal verified Prisma transaction and 7.84 for PostgreSQL EXPLAIN ANALYZE execution of the facts query. The diagnostic checkout used pg directly and did not isolate checkout time within Prisma.

The optimized read uses a single parameterized PostgreSQL call to bind and restore context and obtain current facts before consulting signed Redis grants. A miss recompiles against fresh facts. The final implementation also uses the ordered tenant/start index, a reusable PL/pgSQL facts query plan and a shared transaction lock for grant compilation. The D14 assertion compares unrounded latency. Sensitive writes retain their live rechecks and lock ordering.

| Version/run | Cold p50/p95/p99 ms | Warm p50/p95/p99 ms | Cold/warm reads/s | Warm host CPU | Warm free MiB |
| --- | --- | --- | --- | ---: | ---: |
| Unchanged guard | 53.39 / 149.13 / 195.15 | 53.72 / 81.55 / 90.85 | 15.1 / 18.5 | 88.2% | 435 |
| Single-call intermediate 1 | 62.86 / 97.51 / 113.10 | 34.05 / 50.0034 / 56.00 | 14.3 / 27.9 | 96.4% | 608 |
| Single-call intermediate 2 | 66.54 / 110.41 / 325.26 | 20.50 / 45.26 / 67.89 | 12.6 / 41.8 | 83.1% | 253 |
| Final 1 | 100.73 / 208.66 / 441.57 | 27.03 / 61.80 / 156.45 | 7.7 / 31.9 | 100% | 654 |
| Final 2 | No samples | No samples | — | — | — |
| Final 3 | 19.16 / 33.61 / 40.28 | 7.37 / 12.32 / 13.93 | 43.4 / 129.3 | 56.9% | 393 |

All nine functional groups completed in final runs 1 and 3. Run 2 failed in the pending-state test with AUTHORITY_UNAVAILABLE (503) before measurement. Its underlying driver error was not exposed. Two earlier development attempts ended before measurement on a connection timeout and SQL function installation privilege error. No permissions or timeouts were relaxed to pass the gate.

Across final runs 1/3, the post-benchmark PG round-trip p95 was 15.27/3.15 ms, Redis ping 16.43/4.17 ms and server facts execution 22.36/19.43 ms. Post-benchmark container snapshots showed PostgreSQL at 73.12/80.98 MiB and Redis at 6.02/4.78 MiB. CPU snapshots for PostgreSQL were 0.08/0.07% and Redis 2.09/0.80%. These are snapshots after the samples. Host CPU saturation and multiple client/database round trips contributed to variability. The earlier machines' utilization and the precise cause of the 503 remain unverified. D14 repeatability on this host is outstanding.

### Final gates

All commands used corepack.cmd pnpm. Format, lint, typecheck, test (1/1), build (three apps), test:00b (10/10), test:00d (7/7), test:01a (6/6), audit (zero known vulnerabilities) and smoke (4/4) exited 0. Test:00c exited 1, 1 and 0 as detailed above. Hosted CI was not run. The existing local Compose services and three application processes were started for interactive testing after the verification sequence. The smoke tests used the running services. No application database reset was performed.

## Final checkpoint verification · 18 December 2026

Three consecutive runs of the final 00C implementation passed all nine functional groups and the unrounded D14 50 ms warm p95 gate. Each run used fresh isolated PostgreSQL 17.9 and Redis 7.4.8 containers on the Windows/WSL2 host documented above, one priming read and 60 sequential samples per cache condition. All warm samples hit Redis. All cold samples rebuilt from PostgreSQL.

| Run | Cold p95 ms | Cold host CPU | Warm p95 ms | Warm host CPU | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 16.06 | 45.1% | 5.96 | 37.5% | 0 |
| 2 | 14.17 | 47.8% | 4.73 | 36.2% | 0 |
| 3 | 21.85 | 83.6% | 25.10 | 96.4% | 0 |

The historical pending-state 503 was not reproduced. Its PostgreSQL authority read failed before Redis lookup. The previous trace discarded the driver exception, so pool saturation, readiness, resource contention, transport errors and SQL errors cannot be distinguished for that incident. The test now logs allowlisted PostgreSQL driver classifications and pool counts before Prisma translation. All three deliberate PostgreSQL shutdown tests captured ECONNRESET on the read, then Prisma P2010 and the expected fail-closed 503. These controlled outages do not establish the historical cause. No timeout, cache TTL, entitlement check or isolation control was relaxed.

A preliminary instrumented series also passed 9/9 each, at warm p95 5.57, 6.05 and 5.60 ms. The previous failed measurements remain in the historical record above.

Final source gates all exited 0. Frozen install and Compose config passed. Format, lint, strict typecheck, unit test (1/1), three application builds, 00B (10/10), 00C (9/9 on each run), 00D (7/7), 01A (6/6), dependency audit and process smoke (4/4) passed. The final PITR run measured 212 ms archive lag and 1575 ms restore. Hosted CI was not executed. The final evidence supersedes the historical blocked status.
