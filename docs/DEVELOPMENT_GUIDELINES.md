# NexSuite Development Guidelines

Version 1.0 — companion to Architecture v1.2 and Full SRS v0.2. This document operationalizes the existing baselines; it does not amend them or approve open business policies.

## 1. Repository and local setup

| Path | Responsibility |
|---|---|
| apps/web | Next.js, route layouts, feature UI/hooks/API adapters; shared UI and typed contracts |
| apps/api | NestJS REST, platform controls, core security and tenant domain application |
| apps/worker | Independent scoped job handlers; shared server use cases |
| packages/contracts | OpenAPI/API DTO contracts and generated client types |
| packages/ui | Reusable accessible components; no finance/security authority |
| packages/shared | Pure, cross-environment utilities only |
| packages/server-domain | Optional shared server-only ports/use cases when needed |
| infra | Compose, reviewed SQL migrations and infrastructure configuration |
| tests | Real service integration, security, concurrency, end-to-end, performance fixtures |
| docs | Baseline documents, FR traceability, ADRs, ERD/data dictionary, runbooks, results |

Development workstation: Windows + VS Code, Node.js v22.21.1 and npm v10.9.4 observed, Git and Docker Compose via WSL2 verified. Verify versions in the integrated terminal; select/pin a supported compatible Node/package manager/dependencies after official documentation review. Do not force new versions just because they are newest. Use PowerShell-safe scripts; prefer project-local scripts, named Docker volumes and loopback-only exposed dev services. Docker Compose must create distinct PostgreSQL, redis-cache, redis-queue and local S3-compatible storage services. Keep web/API/worker runnable independently. Native Node hot reload is acceptable as designed; choose dev containers only if justified. No XAMPP, PHP or MySQL. No actual cloud deployment, public DNS or paid services in Phase 00.

Use `.env.example` with variable names and safe placeholders, not real credentials. Generate unique local-only secrets; restrict local file access and never publish them. No raw data, DB backup, uploaded customer documents, production files or passwords in Git. Preserve existing README and any existing ignore rules. Document every verified run command, prerequisite, port, service health check and troubleshooting path; identify unavailable tools instead of simulating results.

## 2. Code design

- Use a modular monolith. Clear dependency direction: presentation -> application -> domain; infrastructure implements ports. Domain cannot import Nest, Prisma, Next, HTTP or UI. Use server-domain only where a genuine worker/API reuse case exists. Packages avoid circular dependencies and client-to-server imports.
- One use case per business action with explicit names, small cohesive functions, immutable types as appropriate, clear return/error types. TypeScript strict; do not use any, unsafe casts, non-null assertions or lint suppressions to bypass correctness. Prefer schema validation at untrusted boundaries and generated API types.
- REST API version `/api/v1`; validate schema, session, tenant, live access, action and object scope; enforce business/state/limit rules; transact, audit, map response. Error contract has stable error code and trace/correlation ID without internal SQL, secrets or plaintext PII. Explicit pagination/filter semantics; request body limits.
- Design data from SRS object ownership/cardinality, not UI labels. Create a physical ERD and data dictionary with type, nullability, enum/value set, PK/FK, uniqueness, checks, indexes, effective interval and audit. Record any unresolved physical choice in an ADR. Parameterized SQL and actual migrations, never auto-reset a populated DB. Schema ownership distinct from runtime.
- Money, tax, discounts, allocation, commission and posting logic are centralized typed domain calculations; preserve source snapshots. Write tests from SRS worked examples. Dates displayed DD-MM-YYYY; operational local date/time converted to UTC exclusive boundaries; handle month-end anchor/calendar and timezones. All proposed flags/defaults configurable and labelled as proposed.

## 3. UI and experience

- Fast and clean premium NexSuite identity; consistent typography, spacing, layout, forms, tables and status colors. Use the approved logo/brand assets only when supplied; do not invent a new logo or claim exact brand colors. Shared responsive accessibility system with English/Bangla support and correct font coverage. Use meaningful labels, no filler badges or duplicated headings, visible focus, keyboard navigation and usable tables.
- UI follows SRS flows and authorization. Include loading, empty, error, read-only, expiry/grace/renewal and scoped denied states. Do not hide validation errors and do not trust frontend-only checks. Avoid showing sensitive fields in API response in the first place. Retain draft data on validation failures where SRS requires; don't mutate posted records.
- Use typed API, React Hook Form/Zod for UX, TanStack Query/Table for bounded data, tenant/user query keys and scoped invalidation. Clear private cache and abort stale requests on company switch/logout/revoke. No whole-ERP bundle or heavy charts/PDF renderer in initial route. Use accessible theme values from approved branding. Do not create production screens during Phase 00.

## 4. Security and test requirements

| Area | Evidence required (architecture references) |
|---|---|
| Tenant security (§§5–7) | Runtime roles non-owner/no BYPASSRLS; actual SQL grants/policies/force; missing or invalid context denies; pooled commit/rollback reuse, relation/raw SQL and cross-tenant FK attempts; malicious IDs, search/download/report/export/host/worker scope; zero leaks or unauthorized writes |
| Authoritative access (§§8–11) | Registered feature/action metadata; hierarchy and explicit deny; exact term/grace boundary with warm cache; future renewal, expired/suspended/closed, perpetual/hosted term; DB unavailable 503, cache unavailable safe reconstruction |
| Concurrency (§§7, 11.1, 15) | Tenant shared/exclusive ordering; live clock recheck; stale approval, self-approval, last quota/seat race, idempotent callbacks; booking + balanced posting + outbox rollback; repeated requests do not duplicate |
| Async and recovery (§§16, 21) | Distinct queue/cache; eviction vs durable outbox; retry/replay, duplicate/out-of-order event, job authorization and delivery recheck; timed PostgreSQL PITR, private files and key versions, reconcile before reopen |
| Identity data (§§17–18) | Encrypted DB field (no plaintext in DB/files/log), authenticated decryption only, tamper/AAD replay fails, tenant-scoped blind-index search, rotate/restore key version; private storage authorization |
| Domain & white label (§§12–13) | Unique host, ownership/TLS validation before route, membership mismatch and spoofed host deny, safe redirects, tenant brand assets and issued template snapshots; licensed reversion and shared URL fallback |
| Clean code (§4.2) | Module boundary lint, strict typecheck, consistent typed errors, meaningful positive/negative tests, reviewed migrations, build, security/dependency scan; no disabled checks |

Security control details are in AGENTS.md and baseline documents. Test with real PostgreSQL non-privileged connections, not only mocks or a superuser. Synthetic fixtures only. Use deterministic test clocks for domain tests; use actual DB clock/transaction scheduling for integration boundary tests. Do not let mock time replace real clock test. Store test evidence with versions, environment, exact commands, expected/actual results and failure output. Avoid leakage of secrets in evidence.

## 5. Performance and reliability

Targets come from SRS §6.1 and Architecture §§14–14.2. These are acceptance/working targets, not measured results.

| Operation | Working target / measurement boundary |
|---|---|
| Login | <=1.5 s p95; excludes external MFA delivery |
| Warm client navigation | <=300 ms p95 |
| Dashboard | <=2 s p95 scoped default period |
| Indexed search | <=500 ms p95, 25–50 rows |
| Normal save/posting | <=2 s p95; original SRS 3 s lookup/save maximum retained |
| Standard report | <=3 s p95 target, original 10 s maximum |
| Large export/import acknowledgement | <=2 s p95; separate completion/progress |
| Access guard warm | <=50 ms p95 server-side; compare cold/cache miss |
| List API | <=400 ms p95 server-side, indexed 25–50 rows |
| Frontend | p75 LCP <=2.5 s, INP <=200 ms, CLS <=0.1; representative device/network |
| Initial JS | Proposed <=250 KB gzip common login/home route; document exception |
| Recovery | RPO <=15 min, internal 5 min objective; proposed RTO <=2 h; timed restore |

Measure p50/p95/p99, error and throughput, DB query count/plans/pool waits, CPU/RAM, cache and queue age, device/network and dataset. SRS test: 50 concurrent users per company, 100,000 cases and 1,000,000 posted voucher lines. Aggregate pilot 10 companies/100 concurrent users, initial 50/500; growth 200/2,000 and 1,000/10,000 only after measurement. Phase 00 uses synthetic harness and smoke/representative benchmarks; full operation-specific load remains a later gate when those operations exist. Record actual capacity, failures and unrun cases honestly. Use a bounded pool, tenant-aware query indexes, slow-query review, cache TTL on next transition, async reports/import and controlled worker concurrency; never sacrifice correctness or isolation for latency.

## 6. Requirement-driven delivery

For each task create/update a row in the traceability register with: FR/AC ID, data constraint(s), business object, feature/action code, API/use case, migration, positive/negative tests, report ID if applicable, implementation status and evidence link. Map each NFR and UAT gate too. Preserve all report and requirement IDs. Distinguish "not started", "in progress", "blocked", "implemented", "verified"; don't equate implementation with acceptance.

Test every applicable rule with Given/When/Then: valid scenario, missing/invalid required attributes, date restrictions, calculation precision/rounding, unauthorized scope, duplicate, concurrency and failed dependency/rollback. Business data constraints and acceptance—not visual prototype alone—are authoritative.

## 7. Git and review

- Repo at D:\NexSuite\app; remote origin already configured and main tracks origin/main. Inspect status, confirm private remote before publication, never force-push. Create focused feature branches once baseline is reviewed, e.g. `chore/phase-00a-foundation`; do not invent an existing branch. Never silently discard user's working tree. Preserve original README and baselines.
- Small coherent commits after quality checks, clear messages e.g. `chore: initialize local workspace`. User reviews changes and approves commit/push to remote. No secrets in staged diff; verify with git status/diff --cached and ignore checks. Do not use git add . blindly; stage reviewed files only.
- CI quality gates: exact install from lockfile, format/lint/typecheck, tests, integration with real service roles, build, dependency/security check, migration review. Treat actual test failure as a blocker. At least one human reviewer for production changes; AI review is assistance, not approval. Record ADR for deviations, tests and known risks.
- At completion: summary; files changes; commands/output or NOT RUN; requirement/gate mapping; blockers and owner decisions; next checkpoint. Do not claim production-ready until measured tests and approvals pass.
