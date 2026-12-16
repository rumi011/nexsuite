# Checkpoint 00B · Prisma decision

**Recommendation: retain Prisma 7.10.1 with its PostgreSQL adapter for the next reviewed foundation checkpoint.** The ten local integration groups passed. Owner and technical acceptance of the measured workload remain pending. This decision covers the synthetic transactions tested here.

## Scope and mini-ERD

| Parent | Child | Constraint and responsibility |
| --- | --- | --- |
| authority.company | authority.session_grant | Each synthetic session digest maps to one company, active flag and expiry. Only the identity service can read the session records. |
| authority.company | authority.subscription_reference | Separate platform billing fact. Platform has company lookup; billing has subscription lookup. |
| authority.company | public.seat | Composite primary key (tenant, id), nonnegative integer remaining capacity. |
| public.seat | public.booking | Composite FK (tenant, seat) prevents a booking from referencing another company's inventory. Source UUID identifies one synthetic posting revision. |
| public.booking | public.voucher and public.outbox | Shared composite key (tenant, id). Deferred reverse FKs require both records before commit. Outbox carries a random event ID, fixed kind and delivery state. |
| public.voucher | public.entry | Per-voucher side is unique. Deferred balance check requires matching debit and credit amounts equal to the source NUMERIC(18,2). Ledger grants permit only insertion and reading. |

The physical migration is [schema.sql](../../infra/postgres/00b/schema.sql). [The transaction wrapper](../../tests/00b/tenant-transaction.ts) validates a transaction-local session and company against the database, and passes the same Prisma transaction client to each operation. The adapter uses READ COMMITTED. A replay checks the persisted amount and seat. Only idempotent submissions can retry a reported Prisma transaction conflict, up to three attempts. The worker validates the queued event/tenant pair and its claimed state in PostgreSQL. Runtime, dispatcher and worker have distinct credentials.

## Execution evidence

Run `corepack.cmd pnpm test:00b` from the repository root with Docker Desktop running. The harness starts PostgreSQL 17.9 on a fresh loopback port with temporary storage and a 384 MiB memory limit. It generates credentials and creates two synthetic companies. Bootstrap installs roles and fixtures and disconnects before verification. Each assertion uses an actual restricted connection. The harness stops its own container on completion. Existing Compose volumes and local credentials are independent.

| Integration group | Final local result |
| --- | --- |
| Role catalog and grants | Six service logins checked for restricted attributes, zero inherited memberships and no TRUNCATE. All five business tables owned by migration_role with RLS enabled and forced. Migration and backup roles cannot log in. Each global service can read only its tested facts. |
| Missing or mismatched context | Unbound read returned zero; INSERT denied (42501). Unknown session and valid session paired with the wrong company rejected. |
| Prisma relations and raw queries | Each company saw its own booking, voucher with two 10.37 lines and one matching event. |
| Pool reuse | Same backend PID before and after commit and rollback; unbound Prisma reads returned zero. |
| Write denials | Wrong-company insert denied; cross-company seat FK failed (23503); tenant reassignment, posted line update and voucher deletion denied. Foreign-company update matched zero rows. |
| Deferred journal failure | A 12.34 debit against a 12.33 credit failed at commit. The source, voucher, lines and event were absent and the seat count was restored. |
| Synchronized two-connection races | Exactly one last-seat booking succeeded. Identical concurrent source submissions produced one posting and one replay; conflicting reuse rejected. Counts reconciled per company. |
| Dispatch and worker | Dispatcher could claim the event but could not read the source ID or ledger. Wrong or absent worker context saw zero. Correct worker completed once; repeated completion affected zero rows. |
| Pool saturation | 80 alternating scoped reads, bursts of 8, two physical backends, four bookings across both companies. Zero unexpected results, errors or deadlocks. |
| Deadlock recovery | A separate opposite-order row-lock test produced one PostgreSQL 40P01 victim. Both restricted connections recovered after rollback, unbound reads returned zero and the existing source replayed. |

Final pool profile on Windows, Intel i7-1165G7, Node 22.21.1: **60.89 ms p95 end-to-end, 55.47 ms p95 from submission through context verification, 141 reads/s**. The second measure includes queueing, transaction startup and binding. It does not isolate driver queue wait. No API, cache or network-client budget was measured. This is a four-booking fixture with two saturated connections.

## Quality, findings and approval

- Frozen install, format, ESLint, strict TypeScript, unit test (1/1), application builds and local integration (10/10) passed. CI now includes the 00B command. Hosted CI and production-scale performance tests: NOT RUN.
- Initial audit reported GHSA-7589-6fvf-x4pw in effect 3.20.0 via the Prisma CLI. The workspace pins that dependency path to patched 3.22.1. Frozen install, client generation, audit and the database suite passed afterward. Final registry audit reported zero known vulnerabilities.
- The legacy generator failed module resolution in the isolated workspace. The current TypeScript client generator passed generation, typechecking and execution. The reviewed SQL migration controls grants, policies, triggers and deferred constraints.
- Architecture §§5–7, 15, 23 G3; SRS §§3.2–3.6, 3.28, 3.29 and 3.46, NFR-01/04/17, UAT-01/06/12/15. This is evidence for the isolation and atomicity foundation. Real identities, license guards, financial mappings, production backup credentials and business UAT remain later work.
- The owner and technical reviewer must accept the PoC workload and results. Explicit approval is required before 00C. See the [provisional local storage decision](storage-decision.md).
