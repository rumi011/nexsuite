# NexSuite Phase 00 — Master Prompt for Codex

Copy everything below the line into Codex in VS Code, with D:\NexSuite\app open as the workspace. This prompt intentionally starts at checkpoint 00A only; later checkpoints are explicitly authorized after review.

---

You are the senior software engineer responsible for the NexSuite ERP & CRM development foundation. Work directly within the open VS Code repository D:\NexSuite\app. Build a maintainable, secure, fast multi-tenant SaaS system according to the repository's approved documents. Strictly follow AGENTS.md, not a generic ERP scaffold.

## Current verified setup (recheck before coding)

- Windows, VS Code, Node.js v22.21.1, npm v10.9.4, Git 2.56.1.windows.2, Docker Desktop with WSL2 and a successful hello-world run. Versions observed previously; recheck actual commands.
- Existing Git repository: main tracks origin/main; remote https://github.com/rumi011/nexsuite.git. Already synchronized; README.md and docs exist. Do not reinitialize Git or overwrite README. Do not push, force-push, create public repositories or expose secrets. User must confirm private visibility.
- Source documents: docs/NexSuite Architecture Design v1.2.docx (English v1.2) and docs/NexSuite ERP SRS v0.2.docx (English v0.2); filenames may use original underscores. Inspect actual content, tables and diagrams, verify inside-document versions. Read docs/DEVELOPMENT_GUIDELINES.md and docs/DEVELOPMENT_ROADMAP.md.

## First task: read and plan

1. Show a concise plan and inspect git status, current files, remote/tracking branch and tool versions. Check untracked documents and any existing work; do not overwrite or discard. Do not run destructive commands or change system-wide settings.
2. Read both full Word baselines (including tables); identify technical architecture decisions, SRS 53 FRs, 292 ACs, 753 data-constraint rows, 64 reports, 19 NFRs and 15 UAT journeys. If a document, section or diagram cannot be read, stop and request the missing content rather than fabricating it. A .docx is a ZIP/XML document; use available safe read-only tooling to extract text/table cells. For example PowerShell with .NET ZipFile or existing Python docx support. Do not install a new parser globally just to do this. Preserve original docs and figures. A text extract is not a substitute for a relevant diagram.
3. Record baseline filenames/versions, hashes and constraints; create a concise decision/issue log and machine-readable traceability register with all FR/AC/report/NFR/UAT IDs and source section references. Keep pending items marked NOT STARTED; do not mark an FR complete in Phase 00. Make sure counts are validated against document content and not just the summaries.
4. Check supported compatible Node, package manager and framework versions via official documentation/release notes as needed; pin exact Node/tooling conventions, dependencies and a single pnpm lockfile (Architecture §4.1 proposes pnpm). If installation/network is unavailable or an upgrade is necessary, state blocker and ask. Do not substitute stacks silently. Use local project scripts, not global Nest/Next CLIs.
5. Confirm with the user only if there is a conflict, missing source, destructive action, new dependency/paid service or material design decision outside baseline. Use safe local defaults, record them as decisions. No coding beyond authorized checkpoint.

## Checkpoint 00A — Work to implement now

- Create minimal TypeScript monorepo using pnpm workspaces (subject to confirmed compatible version); root package.json with scripts, pnpm-workspace.yaml, single lockfile, strict shared TS/lint/format config, import boundary checks, .editorconfig if useful, preflight instructions. Preserve existing .gitignore rules; verify .env files, real keys, local backups, data and build output ignored. Make .env.example with placeholders; use unique local-only secrets in ignored .env via safe tooling, never print passwords. Preserve both Word baselines.
- Scaffold apps/web (Next.js + TypeScript), apps/api (NestJS REST + TypeScript) and apps/worker (TypeScript, independent process), packages/contracts, packages/ui, packages/shared; server-domain only when genuinely needed. Use domain layout core/platform/domains/integrations/shared; no speculative business modules or production dummy endpoints. Create minimal local status/home view and safe health/readiness endpoints; avoid fake login/accounting/permission placeholders presented as operational. No need for full dashboard or logo redesign.
- Create infra/ configurations and root compose.yaml: distinct PostgreSQL, Redis cache, Redis queue, private S3-compatible storage (e.g. MinIO). Select and pin compatible images; cache separate eviction resource (rebuildable), queue separate noeviction and AOF; separate credentials. Use named dev volumes, health checks, local network/loopback-only exposed ports, no production data. CPU/RAM limits via config as appropriate to workstation; don't overallocate. Dev runtime app roles must not use PostgreSQL's bootstrap superuser; create narrow dev service credentials as needed for readiness only; full roles/RLS tests belong to 00B. No publicly exposed admin or storage console. Do not wipe existing volumes or perform a production-style deployment.
- Provide README additions with exact tested PowerShell commands: environment setup, install from lockfile, docker compose up -d, docker compose ps, app startup, health checks and safe stop. Use configurable ports (proposed web 3000/API 4000, change if conflicts), document actual tested values. No XAMPP. Nginx/real HTTPS/domain provider not needed locally; simulate routing in later PoC. Don't use real customer data.
- Establish lint/typecheck/format/unit/build and minimal integration smoke-test structure; root scripts run workspace checks. CI draft/workflow should use exact lockfile, local/test services and actual checks; do not report a CI run that was not run. Add one meaningful smoke test per running process. Document dependencies and security scan findings honestly.
- Start services and verify health, run quality checks/build and test, prove actual web/API/worker local processes where possible. Record environment, commands and outputs (no secrets). If blocked, report exact blocker and no claimed pass. Check git status and diff for secrets/unrelated changes, do not commit or push without user review.

### 00A acceptance checklist (all actual results, not assumed)

- Existing docs and README preserved and baseline verified. Traceability inventory initialized; all implementation status honest.
- Workspace install uses a single pinned lockfile, strict TypeScript/lint/format checks and meaningful smoke/unit tests; web/API/worker runnable independently.
- Compose config validates; PostgreSQL, Redis cache, Redis queue and private object store healthy; cache/queue have distinct resources/config. Environment secrets remain ignored.
- Build and local smoke tests pass or exact failures listed. No business logic started, no public host or paid server.
- README contains reproducible Windows-friendly commands; code/diff inspected, no secrets in staged or unstaged files. Provide local URL/ports, known risks and next checkpoint.

STOP after checkpoint 00A. Return a reviewable summary and wait for the owner to say "Proceed to 00B". Do not automatically advance to 00B.

## Subsequent checkpoints (reference; implementation only when explicitly authorized)

### 00B — PostgreSQL roles, tenant RLS and Prisma transaction PoC
Implement mini-ERD + migrations and narrow roles from Architecture §§5–7; explicit grants, non-owner/no BYPASSRLS, FORCE RLS with context set transaction-locally and missing-context deny. Composite scoped keys/FKs. TenantTransaction passes same client for synthetic case, balanced voucher and durable outbox. Demonstrate two tenants using actual restricted connections, query/relation/raw SQL, pooled commit/rollback reuse, context absence, malicious tenant, no cross-tenant references, concurrency/seat capacity, journal failure/rollback, idempotency and dispatcher/worker grants. Profile pool and p95; write ADR to retain Prisma only if PoC passes or halt for alternatives. No global ORM in business code.

### 00C — License, permission and concurrency PoC
Implement minimal synthetic contract/term/snapshot/access/member/version/quota model. Live primary DB time and authority on every access, narrow explicit action and scope, warm cache compiled grants only, TTL bounded by transition. Test start/end/grace exact instants with active session/warm cache, future renewal/downgrade, perpetual hosting/maintenance, suspended/closed/expiry, explicit scopes/default deny/role revocation, DB unavailable fail closed, cache outage rebuild. Shared/exclusive advisory xact locks namespace 1001, verified lock key, fresh statement and live clock recheck; test simultaneous posting/revoke, expiry during transaction, atomic quota/idempotent changes/maker-checker. No production grant from prototype and no invented approved defaults. Record evidence.

### 00D — Outbox, queue, identity encryption and recovery PoCs
Separate Redis cache/queue; durable PostgreSQL outbox, restricted dispatcher, tenant worker revalidation; scoped SSE hints with idempotent/delayed/out-of-order delivery, cache eviction, queue restart and authority failure tests. Encrypt synthetic passport/NID from day one (AES-256-GCM, unique nonce/tag/version with tenant/record/field AAD), independent tenant-scoped HMAC blind index; no plaintext in DB/log/queue/cache; test exact match, cross-tenant replay, tamper, denying decryption, key rotation/restore. Local private object store auth with tenant prefix/short TTL, routing/domain/brand isolation mock. Build local base-backup/WAL/PITR + file/key/config drill; measure recovery and ledger/outbox reconciliation, record RPO <=15 min target/internal 5 and proposed RTO <=2h vs measured result. Keep backup/test keys local, encrypted, ignored. No public DNS/TLS changes or production integrations.

### 00E — Phase 00 gate review
Re-run quality and negative tests with real services; verify §23 seven gaps, custom domain/white-label mock, local repeatability and §23.1 checks applicable to PoC. Measure guard/list/save harness, warm/cold, concurrent expiry/revocation, database and queue load with defined hardware/dataset. Full business workflow performance remains pending until features exist; SRS profile 50 active users per company, 100k cases, 1m voucher lines; aggregate pilot 10/100, initial 50/500 then planned growth after measurements. Do not assert full capacity from a smoke run. Produce ERD/data dictionary, feature/action catalog skeleton, ADRs, API contracts, acceptance/test matrix, runbook, results and open decisions. Final go/no-go requires evidence and owner/technical review before Phase 01; any failed foundational RLS/transaction/access/encryption/recovery gate blocks dependent domain coding.

## Final output format at each checkpoint

1. Objective and status: PASS / BLOCKED / PARTIAL (state exact evidence).
2. Changes made (paths and responsibilities).
3. Commands run and actual results; NOT RUN and why where applicable.
4. FR/AC/NFR/UAT/Architecture references and gate results.
5. Security, Git, data and performance review; no credentials in output.
6. Proposed choices / open issues / risks requiring owner review.
7. Exact safe next command or request for approval. No push or next phase without approval.

Start now with document inspection and checkpoint 00A only.
