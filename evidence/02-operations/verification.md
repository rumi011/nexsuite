# Phase 02 — Draft operations slice

| SRS | Scope verified by the PostgreSQL/API integration fixture |
| --- | --- |
| 3.26.2 | Company Admin branch creation; active same-company manager; concurrent final-slot denial. Branch editing/deactivation is outside this slice. |
| 3.8.1–3.8.3 | Company customer and reusable Person IDs; corporate contact reference; distinct payer/participant references. No passport/NID collection or verification. |
| 3.9.1, 3.9.3, 3.9.5 | Draft case with active branch and owner; fixed vertical; scoped name/reference search; no confirmation or closure. |
| 3.31, 3.33.1–3.33.2 | Hajj season year/dates, draft to pre-registration with generated case reference, one case per person and year. No official registration. |
| 3.35.1 | Umrah registration with contact via customer, participant, owner, planned departure/return and Pending Documents milestone. No package pricing or readiness override. |
| 3.39 | Travel draft with shared customer/participant, active branch and owner. Booking, holds and confirmation are outside this slice. |

Migration 018 uses tenant-keyed records, live license checks and tenant advisory locks. The fixture covers platform denial, explicit deny, suspension and cross-company branch/owner denial. D07 blocks receipts, advances, tax/FX, invoice posting, ledger and financially dependent confirmation.

Gates: format, lint, typecheck, unit, build, 00B/00C/00D, 01A/01B, dependency audit, and fresh-process smoke (4/4) passed. The 01B API used a restricted tenant_runtime connection for operations. Use NEX_TENANT_DATABASE_URL for that pool; the local UAT launcher sets it automatically.
