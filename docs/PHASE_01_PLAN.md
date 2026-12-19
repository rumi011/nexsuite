# NexSuite — Phase 01 Checkpoint Plan (01A–01I)

**Scope:** Platform, IAM, Company & Access Foundation (`docs/DEVELOPMENT_ROADMAP.md` §01).
**SRS FRs:** `3.26`, `3.27` (foundation), `3.28`, `3.29` (core), `3.46`, `3.47`, `3.48`, `3.49`, `3.50`, `3.51`, `3.53`.

| Checkpoint | Title | SRS Mapping | Dependencies | Verification Gate |
| --- | --- | --- | --- | --- |
| **01A** | Platform & Tenant Model, Database Migrations | `3.46` (tenant model), `3.26` (base config), `D01` (`USD`, `Asia/Dhaka`, `DD-MM-YYYY`) | Phase 00 (`bb202e4`) | Clean migration, RLS/role isolation, `runTenantTransaction` fail-closed, `USD` config |
| **01B** | Identity, Membership & MFA | `3.28`, `3.46` | 01A | Argon2id, MFA, session/refresh rotation, platform vs company realm separation |
| **01C** | Company & Branch Configuration | `3.26`, `3.27` (foundation) | 01A, 01B | Company Registry, Pending Onboarding, pending-company configuration and Branch Database Foundation |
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

### Approved 01C scope and deferrals

The Product Owner accepted the Company Registry, Pending Onboarding, pending-company configuration and the Branch Database Foundation as the complete local 01C scope. The Admin UI baseline is retained. 01C does not issue tenant roles, entitlements or quota exceptions.

| SRS criterion | 01C outcome | Assigned follow-up |
| --- | --- | --- |
| 3.26.1 Company setup | Pending-company base settings are configurable by Super Admin. The company profile self-service criterion remains deferred. | 01E supplies live license and entitlement decisions. 01F delivers delegated company profile editing, including display name and contact changes within authorized scope. Logo and document branding remain 01G under 3.53. |
| 3.26.2 Branch | Tenant-keyed storage, unique code/name, same-company manager reference and forced RLS are installed. Branch operations remain deferred. | 01E delivers live branch entitlement, atomic active-branch quota enforcement, and capacity reservation or release. 01F delivers scoped branch access and authorized create, edit and deactivation, active-manager validation and reassignment safeguards. Creation requires both gates. |
| 3.26.5 Branding and domain delegation | Outside the accepted 01C scope. | 01G retains domain and branding functionality with access dependencies from 01E and 01F. |
| 3.28.1, 3.28.8 and 3.46.3 | Company invitations, seat reservation lifecycle and activation remain outside 01C. | 01E retains the prior Product Owner assignment. |
| 3.46.2 Business selection | Requested business verticals are retained as pending onboarding selections. | 01E enforces licensed enablement and dependencies. |

SRS 3.46.1 registry and pending onboarding passed for the accepted 01C scope. SRS 3.46.4, 3.46.6 and 3.46.7 have evidence for the 01C registry boundary only. The remaining platform duties and support access retain their existing checkpoint assignments.

The local 01C verification gate and Product Owner UAT passed. See [01C verification](../evidence/01C/verification.md).

The local 01D verification gate passed. See [01D verification](../evidence/01D/verification.md). Company license issuance, live entitlements and subscription billing remain in 01E, which requires separate Product Owner approval.

### Approved 01E split

01E.1 covers trial issuance, live license and action checks, entitlement-aware navigation, committed refresh hints, and D09 emergency suspension and independent review. Tenant business workflows continue to require their own scope and delegated permission controls; this checkpoint does not provision company action grants.

The Product Owner deferred paid activation and renewal to 01E.2. SRS 3.48.2–3.48.3 and 3.49.3 require an authoritative verified receipt or approved-credit record before paid issuance, perpetual activation or renewal. A manually entered reference does not satisfy this dependency. Billing, quota reservations and company invitations remain outside 01E.1. See [01E.1 evidence](../evidence/01E.1/verification.md).

### Login policy amendment

The Product Owner has suspended MFA requirements for ordinary login. Email and password resolve the authorized realm and active company memberships. The previous MFA implementation is retained, but D09 emergency initiation is disabled pending an approved replacement step-up control. Existing independent review and regular maker-checker suspension are unchanged.
