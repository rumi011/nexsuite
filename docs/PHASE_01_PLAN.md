# NexSuite — Phase 01 Checkpoint Plan (01A–01I)

**Scope:** Platform, IAM, Company & Access Foundation (`docs/DEVELOPMENT_ROADMAP.md` §01).
**SRS FRs:** `3.26`, `3.27` (foundation), `3.28`, `3.29` (core), `3.46`, `3.47`, `3.48`, `3.49`, `3.50`, `3.51`, `3.53`.

| Checkpoint | Title | SRS Mapping | Dependencies | Verification Gate |
| --- | --- | --- | --- | --- |
| **01A** | Platform & Tenant Model, Database Migrations | `3.46` (tenant model), `3.26` (base config), `D01` (`USD`, `Asia/Dhaka`, `DD-MM-YYYY`) | Phase 00 (`bb202e4`) | Clean migration, RLS/role isolation, `runTenantTransaction` fail-closed, `USD` config |
| **01B** | Identity, Membership & MFA | `3.28`, `3.46` | 01A | Argon2id, MFA, session/refresh rotation, platform vs company realm separation |
| **01C** | Company & Branch Configuration | `3.26`, `3.27` (foundation) | 01A, 01B | Company/branch CRUD, fiscal year, currency/timezone config, branch scope |
| **01D** | Module Catalog, Subscription Plans & Pricing | `3.47`, `D02`, `D04` | 01A | Module/feature/action catalog, dependency graph, immutable plan versions |
| **01E** | License, Entitlements, Billing, Approvals & Quotas | `3.29`, `3.48`, `3.49`, `3.50`, `D02–D04`, `D09`, `D15` | 01C, 01D | Live `authority.facts()`, `namespace 1001` locks, maker-checker, atomic quotas |
| **01F** | Delegated Roles & Audit Logging | `3.28`, `3.29` | 01B, 01E | Bounded delegation, explicit deny, last-admin protection, append-only audit |
| **01G** | Custom Domain & White Label | `3.53`, `D12`, `D13` | 01C, 01E | Host registry, DNS/TLS verification, branding isolation, reversion fallback |
| **01H** | Support, Data Export & Operational Monitoring | `3.51`, `D11` | 01E, 01F | Scoped time-limited support session, authorized data export, usage alerts |
| **01I** | Final Phase 01 Verification | All Phase 01 FRs, `UAT-01`, `UAT-11–14` | 01A–01H | Full two-tenant E2E, security/isolation, performance & traceability sign-off |

### Approved company invitation sequencing

The Product Owner approved deferring company invitation and activation to 01E. SRS 3.28.1 and 3.28.8 retain live entitlement validation and atomic licensed-seat reservations. 01B authenticates securely provisioned identities. This decision is final.

### 01B verification status

The 01B local gate passed. The Product Owner UAT procedure is in the README and results are in [01B verification](../evidence/01B/verification.md). 01C requires explicit approval.
