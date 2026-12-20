# NexSuite — Product Owner Policy Decisions (SRS Section 7: D01–D15)

**Approval Date:** 16 December 2026  
**Baseline:** `NexSuite ERP SRS v0.2.docx` (§7) & `NexSuite Architecture Design v1.2.docx`

| ID | Policy Name | Approval Status | Approved Policy & Notes |
| --- | --- | --- | --- |
| **D01** | Currency, Calendar & Dates | **Approved with Change** | Default Base Currency: **USD** (replaces BDT). Multi-currency supported. Default Time Zone: `Asia/Dhaka`. Date Format: `DD-MM-YYYY`. Monetary precision: `2`, rounding: `Half-up`. Company-wise configurable fiscal year/periods. Never hardcode USD. |
| **D02** | Subscription Terms & Pricing | **Approved with Change** | One-time, monthly, yearly supported. Trial period configurable (`14` days initial default, never hardcoded). Grace period: `7` days initial configurable default. Installation, annual maintenance, and hosting fees configurable. Advance invoice `15` days before expiry; reminders `30/7/1` days + grace. No automatic payment charging. |
| **D03** | License Suspension & Expiry | **Approved** | Active/trial follow entitlements; Grace restricted to read, export, and explicitly approved settlement exceptions; Expired restricted to owner historical read/export, billing, and support; Suspended restricted; explicit non-renewal receives no grace; perpetual right separate from hosting/maintenance. |
| **D04** | User & Resource Quotas | **Approved** | Defaults: `5` active users, `1` branch, `1,024 MB` storage; `80%` warning, `100%` restriction. Configurable per plan/entitlement. Atomic quota reservations required. Portal users counted per licensed plan. |
| **D05** | Mandatory External Requirements | **Approved** | Company-configurable Hajj, Umrah, Visa, and Passport requirements/checklists/fees; manual evidence baseline; external government APIs require separate approval. |
| **D06** | Package Capacity & Pax Pricing | **Approved** | Default booking hold `24h`; 1 pax = 1 capacity unit unless overridden; Infant `<2`, Child `2–11`, Adult `>=12` at departure; atomic capacity allocation. |
| **D07** | Accounting & Tax Policy | **Approved in Principle** | Accrual double-entry accounting, deferred revenue, supplier prepayment asset, separate tuition/pass-through liabilities, controlled reversals, balanced vouchers. **Finance validation outstanding** for detailed GL, tax, VAT, and FX rules before Phase 02. |
| **D08** | HRM & Payroll Rules | **Approved** | Default shift `09:00–18:00`, leave carry-forward `0`, calendar-day proration, workday-based absence deduction, company-configurable, permission-controlled salary fields. |
| **D09** | Approval & Emergency Suspension | **Approved** | Centralized Approval Management Engine; maker-checker for refunds, reversals, period reopen, payroll, sensitive access, license changes; no self-approval; emergency suspension requires MFA + reason + independent review within `24h`. |
| **D10** | Portals & External Integrations | **Approved** | Customer/Agent/Staff portals, QR assistance, and consent-based GPS are optional licensed capabilities; OCR/GDS/payment/SMS/WhatsApp require separate vendor/credential/fee approval; manual baseline retained. |
| **D11** | Data Retention & Recovery | **Approved** | No automatic deletion on license expiry; authorized export supported; RPO `<= 15 min` (internal `5 min`), RTO `<= 2 h`; encryption key backup/recovery and periodic drills. Legal retention/deletion periods finalized before production. |
| **D12** | Commercial Brand | **Approved** | Product Name: **NexSuite**. Domain and trademark clearance remain pre-launch requirements. |
| **D13** | Custom Domain & White Label | **Approved** | Shared SaaS URL included; subdomains, custom domains, and white-label branding are optional licensed add-ons; verified DNS, trusted host, and TLS enforced; NexSuite branding restored on entitlement reversion. |
| **D14** | Performance & Capacity | **Approved** | Pilot target: `10` companies / `100` users; warm guard `<= 50 ms`, save `<= 2 s`, dashboard `<= 2 s`. Incremental verification throughout development. |
| **D15** | Access Exception & Grace Confirmation | **Approved** | `7d` configurable grace, new business transactions restricted during grace, narrow approved settlement exceptions only, `24h` emergency review, no grace on explicit non-renewal, owner historical access/export per policy. |
### Current login policy — Product Owner amendment

NexSuite sign-in uses email and password without MFA enrollment or a second factor for now. Password hashing, throttling, security logging, revocation, tenant isolation and maker-checker requirements remain. This supersedes earlier MFA requirements for ordinary sign-in in the 01B and 01E evidence. D09 emergency suspension initiation is disabled until the Product Owner approves a replacement step-up control. Existing emergency review and normal independently approved suspension remain available.


### Product Owner amendment ? single-admin operation

Mandatory maker?checker is suspended for plan publication, trial and paid license changes, ordinary suspension/lifting, initial Company Admin provisioning, and delegated company user management. The authorized administrator records their own actions. Paid activation and renewal still require explicitly confirmed receipt or approved-credit evidence covering the invoice; recording is not confirmation. Live authorization, tenant isolation, quota, audit, and outbox requirements remain in force. Existing approval history remains intact; pending requests are not applied automatically and require an explicit authorized decision. The MFA-dependent emergency initiation remains disabled pending a replacement step-up policy; historical emergency reviews are explicitly resolved without automatically lifting a hold.
