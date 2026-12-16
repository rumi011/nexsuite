# NexSuite — Implementation Roadmap and Acceptance Checklist

Version 1.0. Based on Architecture v1.2 §§22–23.1 and SRS v0.2 §§3–7. No feature is removed; work is sequenced by dependency. Phase numbers follow the architecture, not a previous informal roadmap. Dates/effort are not estimated; review each checkpoint before advancing.

## 00 — Local development and mandatory technical PoCs

| Checkpoint | Deliverables | Exit evidence |
|---|---|---|
| 00A Repository and infrastructure | Confirm current docs, repo, versions; pin workspace tooling; Next/Nest/worker scaffolds; strict TS and boundaries, health routes; Docker Compose PostgreSQL, redis-cache, redis-queue, private local S3 store; secret-safe env; scripts and README | Reproducible setup and service health, lint/format/typecheck/test/build; no real data, no unsupported version, no secret staged |
| 00B Isolation and atomicity PoC | Physical mini-ERD, roles/grants, migrations, tenant transaction and Prisma candidate; two tenants, synthetic cases/vouchers/outbox; capacity booking/GL atomic PoC | All architecture §7 tests, no leaks/mutations and no cross-tenant FK; rollback, retry, connection-pool, deadlock/load results; ORM go/no-go ADR |
| 00C License/advisory lock PoC | Effective time/snapshot selection, compact authority and versioned compiled cache, lock/time recheck, basic quota/approval/idempotent change harness | Exact clock boundaries, renewal/downgrade/suspend/expiry and future term, cache/DB/relay outage, shared/exclusive lock/race rollback; no stale grants |
| 00D Jobs, sensitive data and restore PoCs | Durable outbox, isolated queue/worker, idempotent replay/SSE refresh harness; encrypted field/blind index/rotation; scoped private files; local base backup + WAL/PITR and key/file recovery drill; routing/branding isolation mock | Cache eviction vs queue persistence, delayed revocation and delivery recheck; no plaintext/tamper/replay, scoped access; measured restore and reconciliation; no public domains |
| 00E Gate review | Re-run quality gates; smoke and representative load with actual services; update traceability, ERD/dictionary, feature catalog, security tests, ADRs, recovery runbook and evidence | Verify all seven gap-closure design gates (Architecture §23), known limitations and remaining release tests. No dependent domain coding until foundational gates pass and any material decision is approved. |

Phase 00 is a feasibility and secure foundation checkpoint, not a production ERP, complete SRS implementation or production SLA. Synthetic PoCs must not be published as business endpoints. If Prisma fails, stop and present evidence/alternatives; consider Kysely/Drizzle/pg only after reviewed decision, retain PostgreSQL/RLS. Full production-sized workload and real provider/domain/TLS checks remain release gates, not claims based on a test harness.

## Phases 01–05 — Feature coverage

### 01 — Platform, IAM, company and access foundation
Delivery order: platform/tenant model -> identity and memberships/MFA -> company/branch -> catalog, plan/pricing and dependency control -> license/term/entitlement, approvals, billing and limits -> delegated roles, audit -> domain/branding -> support/export policy and operational visibility. Never conflate platform with tenant trade data. Minimal common approval/audit/operation foundation precedes sensitive flows.

| FR ID | Feature |
|---|---|
| 3.26 | Company, Branch & Service Configuration |
| 3.27 | Policy, Rate & Tax Configuration (foundation; business policies extended in dependent phases) |
| 3.28 | Users, Roles & Company Access |
| 3.29 | Approval, Audit & Import Control (core controls first, import-specific work in 02) |
| 3.46 | Platform Users, Company Onboarding & Tenant Lifecycle |
| 3.47 | Module Catalog, Subscription Plan & Pricing |
| 3.48 | Company-wise License Issuance & Entitlements |
| 3.49 | License Validation, Renewal, Upgrade & Suspension |
| 3.50 | Subscription Billing, Collection & Maintenance Renewal |
| 3.51 | Usage Monitoring, Support, Announcements & Data Exit |
| 3.53 | Custom Domain, Company Branding & White Label |

Exit: UAT-01, 11–14 and applicable 10, 15; two tenants with distinct feature/action sets; company-admin delegation bounded by own licensed scope; revoked/expired/disabled API and job denial; term, one-time/trial/maintenance, early renewal, quota, emergency/normal approval, branding isolation. DNS/TLS/provider-dependent behavior remains subject to verified live integration before production. No real customer or paid hosting needed locally.

### 02 — Common operations and centralized accounting
Delivery order: Party/CRM -> Finance/COA/posting and approvals -> case/participants and holds -> quote/invoice -> receipt/advance, supplier and commission settlement -> document lifecycle -> dashboards, reports, import/export. Implement accounting infrastructure before business event-producing features go live.

| FR ID | Feature |
|---|---|
| 3.1 | Dashboard & Business Overview |
| 3.2 | Financial Setup & Chart of Accounts |
| 3.3 | Receipts, Advances & Allocation |
| 3.4 | Supplier Bills, Expense & Payment |
| 3.5 | Journal, Transfers, Cheque & Reconciliation |
| 3.6 | Revenue Recognition, Refund & Financial Closing |
| 3.7 | Lead & Enquiry Management |
| 3.8 | Customer, Traveller & Guardian Profile |
| 3.9 | Service Case & Participant Management |
| 3.10 | Service Task, Reservation Hold & Readiness Management |
| 3.11 | Agent, Sub-Agent & Partner Master |
| 3.12 | Commission, Agent Collection & Settlement |
| 3.13 | Passport, Document Checklist & Verification |
| 3.14 | Physical Passport Custody & Delivery |
| 3.20 | Quotation, Proposal & Price Acceptance |
| 3.21 | Invoice, Installment & Credit Note Management |
| 3.30 | Report Access, Filters & Export |

Extend 3.27 and 3.29 for actual tax/policy and validated bulk import. Exit: UAT-06, 08–10, 12 and 15 as applicable. SRS §4 worked examples and GL mapping reconcile; balanced immutable posted vouchers, controlled reversals/periods, atomic finance with source/outbox, private encrypted identity and docs, scope-protected reports and imports, no duplicate effect. Publish report definitions/filters/calculations and approved GL mappings before live. Portals in 05.

### 03 — Hajj, Umrah, Tours and Travel services
Delivery order: shared visa, ticketing, hotel/transport and supplier integration -> pilgrimage package/season/costing/group -> Hajj and Umrah registration/booking/transfers -> completion/archive -> tour itinerary, traveller booking/rescheduling/settlement. Manual evidence is baseline until official/vendor integrations are authorized and verified.

| FR ID | Feature |
|---|---|
| 3.15 | Visa Application & Processing |
| 3.16 | Flight Reservation & Ticket Issuance |
| 3.17 | Ticket Reissue, Cancellation & Refund |
| 3.18 | Hotel, Room & Supplier Rate Management |
| 3.19 | Transport, Transfers & Vehicle Allocation |
| 3.31 | Pilgrimage Season, Package & Costing |
| 3.32 | Group, Family Billing & Central Services |
| 3.33 | Hajj Pre-registration & Registration |
| 3.34 | Hajj Transfer, Replacement & Cancellation |
| 3.35 | Umrah Registration, Booking & File Processing |
| 3.36 | Departure, Pilgrimage Completion & Archive |
| 3.38 | Destination, Tour Package & Itinerary |
| 3.39 | Tour Booking, Traveller & Group Operations |
| 3.40 | Tour Reschedule, Cancellation & Final Settlement |

Exit: UAT-02–04 and 06, 08, 10. All approved registrations, transfer/replacement, hold/capacity, family pricing, tickets/refunds, hotel/transport, payment and completion are linked to correct company, case, party and ledger; verify finance and participant scopes. 3.37 QR help scheduled in 05, not dropped.

### 04 — Student consultancy
| FR ID | Feature |
|---|---|
| 3.41 | Student Profile, Counselling & Eligibility |
| 3.42 | University, Course, Intake & Agreement Master |
| 3.43 | Admission Application, Offer & Scholarship |
| 3.44 | Student Visa, Pre-departure & Enrollment |
| 3.45 | Consultancy Fee, Tuition Funds & University Commission |

Exit: UAT-05 plus relevant 06/08/10/12. Multiple applications, selected offer, fee/tuition flows, scholarship, conditional/unconditional offer, visa/enrollment and single commission trigger; separately reconcile pass-through tuition and university commission.

### 05 — HRM, communications, licensed portals and optional extensions
| FR ID | Feature |
|---|---|
| 3.22 | Communication, Campaign & Reminder |
| 3.23 | Employee, Department, Designation & Salary Structure |
| 3.24 | Attendance & Leave Management |
| 3.25 | Monthly Payroll, Payslip & Salary Payment |
| 3.37 | Pilgrim QR Identification & Emergency Assistance |
| 3.52 | Customer, Agent & Staff Self-Service |

Exit: UAT-07, 08, 09, 10 and 15; salary confidentiality and payroll posting/payment exactly once, effective salary/leave/attendance calculation, licensed and scoped portals, communication provider failure safe, QR assistance without location and optional consent-based GPS. Optional integrations remain controlled by SRS/licensing/provider approval, not substitutes for manual workflow. Consolidate dashboard and report coverage R01–R64 across phases; run each report and reconcile to source/posted figures with authorized filters, exports and branding.

## Coverage and cross-cutting requirements

All 53 FR IDs are assigned once above (cross-cutting components enhanced across phases). Each of the 292 AC IDs, 753 data-constraint rows, 64 report IDs, 19 NFRs and 15 UAT journeys must be present in the detailed traceability register; original IDs and business meaning retained. Extract and verify from the actual SRS, not just this roadmap. No implicit extra feature scope. NFR-01–19 apply continuously. RPO/restore, performance, isolation, encryption, durable jobs and clean code are never deferred from foundation; later full-scale verification repeats.

Required evolving artifacts: physical ERD/data dictionary; feature/action/role catalog with dependency codes and SRS references; OpenAPI/DTO contract and API test matrix; accounting event-to-GL map; ADRs; migration/fixture/runbook; version/decision register; test and load evidence; backup/restore checklist. Mark planned, in-progress, implemented, verified or blocked with explicit evidence; a phase is not "done" simply because generated code exists.

## Pre-production acceptance — separate approval

- Obtain owner sign-off on SRS §7 defaults: trial/grace, emergency review, non-renewal, scoped exception, commercial terms/prices/limits, export/access, retention, business policies; confirm finance mappings, recognition/tax/FX, HR rules and external integration evidence. Domain ownership/trademark/provider not assumed.
- Run full UAT-01–15, 53-FR/292-AC/64-report traceability reconciliation, all NFRs and architecture acceptance §23.1. Test real supported browsers, accessibility, English/Bangla, direct URLs, worker/export scope, two-tenant brand and domain behavior. Use synthetic or properly approved QA data only.
- Verify production-like full load and p95 budgets on recorded infrastructure, backup/archive lag and timed key/file/PITR restore (RPO <=15 min; RTO <=2 h proposed), security tests, queue/cache separation, observability, runbooks and rollback. Determine capacity from results; no hosting purchase yet.
- Verify exact environment isolation/secrets, verified TLS and domain routing, authorized payment/provider integrations, Git review/CI and migration/rollback. Product owner + technical reviewer approve release. Production deployment only after explicit authorization.
