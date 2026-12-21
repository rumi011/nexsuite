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

## Leads and Travellers

- SRS 3.7: tenant-owned Leads with contact validation, active owner assignment, search, explicit status progression and lost/reopen reason. Lead capture does not implement the gated case-conversion or follow-up workflows.
- SRS 3.8: shared Person reuse, optional DOB/nationality, direct Traveller creation and qualified-lead links. Document collection, booking confirmation, invoices and billed-party selection are not triggered.
- Verification: restricted PostgreSQL/API cases cover qualification, multiple people per lead, matching Person reuse, cross-company denial and no finance or case side effects. Edge UAT created and qualified a Lead and created linked and direct Travellers on a published trial plan.

Traveller intake follow-up: the main Company Admin completed Lead-prefilled conversion, direct creation and Lead search/import in Edge. Migration 022 stores unverified identifiers with AES-GCM and tenant-scoped lookup indexes; the regular API returns only presence and date metadata. Passport verification and ownership of bookings or invoices are unchanged.

## Hajj Packages & Costing

Migration 023 covers a package-management slice of SRS 3.31 and the provisional selection portion of 3.33.4. A scoped Company Admin can draft and activate a seasonal package, price each sharing option and optional upgrade, and estimate per-person buying cost and margin without posting to finance. Internal cost data requires its own live entitlement. A pre-registered case can optionally hold an Active package for 24 hours; one company lock prevents double reservation. New versions preserve original package and room-price hold snapshots. Bookings, quotations, invoices, bills and ledger actions are not implemented here.

Edge UAT passed creation, cost and margin, year/status filtering, cards, detail, capacity hold and revision at desktop and mobile sizes on the main Company Admin. PostgreSQL tests cover cross-tenant denial, denied cost reads, concurrent capacity and unchanged snapshot prices. Cards use NexSuite's neutral fallback; uploaded thumbnails remain dependent on the approved private scanned upload pipeline.
