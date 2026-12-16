# NexSuite — Admin UI/UX Design Guidelines

**Version:** 1.0 | **Date:** 16-12-2026  
**Applies to:** Super Admin (NexSuite platform), Company Admin and authorized company ERP users  
**Baseline:** NexSuite Architecture Design v1.2 and NexSuite Full SRS v0.2

## 1. Purpose and design authority

Build a premium, clear, fast, consistent and responsive ERP interface for NexSuite. The user shared five Travelie admin screenshots: `01. Dashboard.webp`, `04. Packages v2.webp`, `05. Bookings.webp`, `07. Travelers.webp` and `10. Messages.webp`. Use their usability principles as inspiration, not as a template to trace or reproduce. Create a visually distinct NexSuite identity, own component composition, navigation hierarchy, dimensions, icons, copy, charts and data. Do not copy the reference brand, promotional banner, stock images, sample profiles, layouts pixel-for-pixel or proprietary artwork.

The SRS is authoritative for business functions, workflow, validation, attributes, reports and access. Architecture v1.2 is authoritative for implementation, security, boundaries and performance. This guide is a UI presentation baseline only. It does not approve additional functionality, new business statuses, fields, policies, external integrations or scope changes.

Use the approved NexSuite logo and exact brand assets when the owner supplies the final files. The tokens below are proposed practical starting values, not the official brand color specification. Obtain approval of a small design sample before applying them across all modules.

## 2. What to learn from the five reference screens

| Reference | Useful principle | NexSuite application |
|---|---|---|
| Dashboard | Clear KPI priority, quick visual summaries, operational records and upcoming work | Separate platform and company dashboards; scoped, actionable KPIs with date/company filters, task and exception summaries. No unnecessary charts, promotional widgets or fictional numbers. |
| Packages v2 | Searchable master list, meaningful detail and itinerary grouping | Business-oriented package list/detail, package status, dates, capacity, costing, pricing and itinerary; show cohort/related checks only when relevant and permitted. |
| Bookings | Summary plus filters and readable transaction records | Booking/service case register with scoped totals, record actions, status, outstanding amount and operational readiness as authorized by SRS. |
| Travelers | Dense but organized list, identity cell, sorting, filtering and pagination | Customer/traveller/pilgrim/student/employee lists with appropriate business identifiers, limited scope, visible sort state, actions on permission and clear empty state. No default avatar requirement. |
| Messages | Searchable conversations and focused detail/compose area | Communication/campaign/reminder and authorized history; two-pane pattern only when the implemented communication capability supports threads. No unsupported chat feature or provider delivery guarantee. |

Keep the references for review if the owner chooses to place them in `docs/ui-reference/`. They are internal inspiration, not production assets. Do not commit or redistribute third-party design/image assets without permission.

## 3. Visual direction

### 3.1 Brand and visual character

- Professional business software: premium, calm, minimal, utilitarian; speed and operational density before decorative effects.
- Bright light workspace; soft neutral canvas, white cards and surfaces, clear text contrast, refined blue primary and restrained orange accent inspired by the NexSuite brand direction.
- Distinct NexSuite shell with grouped navigation, subtle active rail plus tint, clearly separated contextual toolbar and workspace, readable page headers, carefully sized cards and tables. Avoid the reference's exact composition, sidebar artwork and footer/social links.
- Use functional icons from one consistent library (Lucide is a suitable proposed choice), simple line style; no emoji as navigation icons.
- No unnecessary gradients, glassmorphism, animated backgrounds, heavy shadows, fake statistics, decorative badges or repeated descriptions. Use real approved images only for a relevant package/hotel/destination record or brand asset. Use a neutral fallback until assets exist.
- Charts use direct meaningful labels, clear units, accessible color patterns, time ranges and empty state; no decorative random sparklines.

### 3.2 Proposed design tokens (review with approved brand asset)

| Token | Proposed value | Use |
|---|---|---|
| primary | #1559B6 | Primary actions, selected item and links |
| primary-hover | #10478F | Hover/pressed action |
| primary-soft | #EAF2FD | Active navigation, selected row and focused context |
| accent | #E98227 | Restrained brand accent; not a color-only status or white-on-orange text if contrast fails |
| canvas | #F6F8FB | Workspace background |
| surface | #FFFFFF | Main content, card, dialog and table |
| border | #E2E8F0 | Dividers, table rules, input borders |
| text | #17243A | Primary text |
| text-muted | #52647A | Secondary text, still readable |
| success | #16734A | Confirmed/success, with explicit text |
| warning | #945600 | Pending/attention, with explicit text |
| danger | #B42318 | Failed, suspended, invalid or destructive, with explicit text |
| info | #1858A7 | Informational/read-only, with explicit text |
| focus | #1559B6 | Visible accessible keyboard focus |

Use semantic CSS variables; no hard-coded color per module. Validate actual foreground/background contrast, including a white-label theme. Do not treat branding accent as a replacement for semantic status. Light theme first; dark mode is not a new SRS scope commitment.

### 3.3 Typography, spacing and density

- Inter for English, Noto Sans Bengali for Bangla. Use system fallback and ensure Bengali characters/names do not clip.
- Base body 14px; table 13–14px; labels 13px medium; supporting captions 12–13px; page titles 23–26px semibold; card headlines 17–18px; KPI figures 24–30px. Use tabular numerals for money, counts and numeric tables.
- Use 4px spacing scale (4, 8, 12, 16, 20, 24, 32). Typical page padding 24px desktop, 16px narrower screens. Card padding 16–20px. Border radius 8–12px for panels/cards, 6–8px inputs/buttons. Border and minimal elevation, not excessive rounding.
- Comfortable table row height around 44–48px, compact option around 36–40px only if keyboard/readability checks pass. Inputs and buttons approximately 36–40px desktop; comfortably tappable on small screens.
- Clear heading hierarchy; one page title, optional short purpose/required instruction only when useful. Tables and forms must remain practical for long Bengali/English values, large amounts and date labels.

## 4. Application shell and navigation

Use one shared shell with separate route/realm boundaries and navigation definitions for Platform Admin and Company ERP. Avoid mixing platform subscription billing with company financial records.

### 4.1 Desktop layout

- Left navigation: suggested 232–240px expanded and 64–72px collapsed; group menu items by role/licensed module. NexSuite logo/name at top; collapse control. Secondary labels/tooltips for compact state. Scroll long menu independently, keep essential account/help actions accessible.
- Top bar: suggested 60–64px height; breadcrumb/current workspace, authorized company/branch context, global search only if implemented and scoped, notifications, user/account actions. Show active company and branch clearly in company realm. Distinguish platform context.
- Workspace: page header (title, appropriate primary action, relevant secondary actions), filter/summary bar when needed, content area that uses available width. Do not add a duplicate header just to fill the space.
- Avoid persistent promotional banners, unnecessary footer, repeated logos, or arbitrary right sidebar on every screen. Use contextual side panel only when it meaningfully supports a workflow.
- Responsive: collapse sidebar to rail at laptop widths and accessible navigation drawer on mobile; stack cards, preserve readable forms. Data tables may horizontally scroll with clear sticky context or prioritized columns, never truncate essential IDs/amounts. Keep primary actions and status accessible.

### 4.2 Platform Super Admin navigation (SRS 3.46–3.51, 3.53)

Illustrative group labels, mapped to actual approved feature/action codes and role grants:

- Overview: Platform Dashboard
- Companies: Company Registry, Onboarding, Tenant Lifecycle, Usage
- Product & Commercial: Module/Feature/Action Catalog, Plans & Pricing, Licenses & Entitlements, Subscription Billing, Maintenance
- Access & Operations: Platform Users, Roles/Approvals, Support, Announcements, Audit & Data Exit
- Domains & Branding: Verified Domain Registry, Branding & White Label
- Reports: Subscription, Renewal, License, Usage and other authorized platform reports

Company selection in platform metadata does not authorize access to company business data. Show approved support session separately with scope/expiry, visible session context and exit action. Do not offer a permanent cross-company impersonation switch. Platform roles/MFA apply independently.

### 4.3 Company ERP navigation

- Overview: Dashboard and authorized work queue
- CRM: Leads/Enquiries, Customers, Travellers/Guardians, Agents/Suppliers/Partners, Service Cases/Tasks
- Hajj & Umrah: Season, Package/Costing, Groups, Registration, Transfer/Replacement, Booking and Completion; QR assistance if licensed
- Tours & Travel: Destination, Packages/Itinerary, Bookings/Travellers, Reschedule/Settlement
- Travel Services: Passport/Document/Custody, Visa, Tickets, Hotels, Transport
- Student Consultancy: Student/Counselling, Universities/Courses/Intakes, Applications/Offers, Visa/Enrollment, Fees/Commission
- Finance & Accounting: COA, Receipts, Payments, Journal/Transfers, AR/AP, Reconciliation, Invoices, Refunds, Period Closing and approved financial reports
- HRM: Employees, Department/Designation, Attendance, Leave, Payroll
- Communication, Reports and Administration: only approved functions, roles, branches, policies, audit, import/export and company branding

These groups are presentation examples, not a new feature catalog. Adapt ordering and labels to actual registered feature/action hierarchy and role; no duplication of shared service capability. Use progressive expansion rather than showing all menu items at once. A company entitled for only Hajj or only Student Consultancy sees its licensed business and necessary common modules, not unrelated modules. Hide unavailable menu items and actions by effective context; backend authorization remains mandatory.

## 5. Standard screen patterns

| Pattern | Layout and behavior |
|---|---|
| List/register | Title and primary create action if allowed; searchable filter bar; tabular records; row actions based on record state/permission; server-side pagination, sort and clear active filters. |
| Master-detail | Left filtered list, right focused identity/detail; optional version/itinerary/activity panel only if useful. On narrow screens use separate routes. For packages, prioritize business data, capacity, costing and itinerary, with optional approved thumbnail. |
| Create/edit | Focused form page or side panel for simple permitted changes. Logical field groups, field labels, mandatory indicator, hints only when useful, clear validation, cancel/save/submit as allowed. Preserve valid draft fields on failure. |
| Record details | Clear ID, status, business dates, amounts, branch and responsible party; overview and relevant tabs/sections for participants, documents, tasks, finance, approvals, audit/history. Only authorized sections and fields. |
| Approval workflow | Show current state, maker/checker, evidence, reason, version, requested change and relevant old/new values safely. Submit/Approve/Reject/Return only when supported; confirm consequence, not generic success. |
| Dashboard | Meaningful KPI cards, prioritized work/alerts, scoped charts and relevant recent records; click-through when supported. Show time range, currency and as-of refresh. Use actual API data or explicit dev-only dummy states in prototypes. |
| Report workspace | Report selector, required filters, preview/grid, reconciled totals, authorized export/print and job status; show as-of and financial period; never present unposted data as posted report. |
| Communication | Searchable list and detail/history for permitted messages or campaigns; display provider/delivery status from actual evidence. Composer only for authorized supported send; preserve pending/failure states, do not fabricate success. |

### 5.1 Table standards

- Default backend page size 25–50 records (Architecture §14); max 100 proposed subject to performance. Provide clear count/page controls, sorting and relevant filters, clear all, keyboard navigation, loading/empty/error. Use server-side pagination, filters and sorting, indexed search (debounced and cancellable).
- Show the key business ID/reference first or as part of primary cell; avoid decorative row numbers. Use real identity details only when appropriate and authorized; mask/omit sensitive values before response, not merely CSS. Names are left aligned, numeric amounts right aligned, dates/status consistently aligned. Explicit currency and DD-MM-YYYY dates. Do not hide critical data under unlabeled icons.
- Provide compact row actions (view/edit per permission, overflow for less frequent actions). Destructive actions require clear label/confirmation and any SRS-required approval/reason. Never offer delete for posted financial records. Action availability is driven by SRS transitions and server-side authorization.
- Sticky headers when useful, limited columns by device/layout, stable column widths, readable long names, status chips with text/icon. Use bulk selection only when SRS supports bulk operations, with server revalidation. Export permission distinct from View.

### 5.2 Form and transactional standards

- Use approved attribute list and allowed values from each SRS FR; labels and controls based on data type. Never invent a mandatory field, enum, fee or deadline to fill a design. Amount/rate/FX/calculation display should clearly distinguish input vs computed/read-only; authoritative server calculation/validation. No JavaScript floating point for business money.
- Date display DD-MM-YYYY; validate allowed past/present/future as SRS; backend uses trusted UTC/effective local date logic. Required fields have accessible label and error; associate validation messages with controls and focus first invalid field when submitted.
- Dynamic fields for service/booking context; hide irrelevant fields without silently deleting approved data. Searchable reference selection for larger master data, server filters and scoped results. Avoid entire-record list loading.
- For booking, finance, license and payroll preserve draft vs submitted vs approved vs posted transitions from the actual SRS. Confirmation shows relevant reference/amount and irreversible effect; no direct mutation of immutable posted record. Review reason and maker-checker where required.
- Do not use toast alone for important validation, denial, pending job or financial result; show persistent state or inline message as applicable. Prevent accidental duplicate submit with idempotency and server validation. Display safe error and reference/correlation ID, not stack trace, SQL, secrets or personal data.

## 6. Role-specific dashboard direction

### 6.1 Super Admin dashboard

Goal: operate the NexSuite SaaS platform, not company travel bookings.

Recommended candidate components (only when corresponding report/API and access exist):
- Company totals by current effective status; active/trial/grace/expired/suspended/closed or grouped summary with actual state labels.
- Subscription collection, renewal due, outstanding fees/maintenance and upcoming term transitions with currency and period; do not mix with tenant GL or company business revenue.
- Licensed module/plan adoption, usage/quota warnings and administrative actions requiring approval.
- Domain/TLS verification issues, overdue emergency review, stuck job/restore health if authorized; support requests and tenant lifecycle status.
- Recent authorized platform changes and filtered company register links. Do not disclose passport/NID, customer files, individual company operational ledger or HR data on platform dashboard.

Distinct portal and title (e.g., NexSuite Platform), consistent design system, no wrong-company context. A scoped platform user sees only authorized cards, not every metric simply because they are in platform realm.

### 6.2 Company dashboard

Goal: support day-to-day business, collections, readiness and work prioritization. Use only enabled verticals, branch/team/record/field scope and authorized reports.

- KPI candidates: active/ongoing service cases, current-period collections, outstanding balances and upcoming departures/deadline tasks; counts/definitions directly follow SRS reports, not illustrative reference values.
- Visual summaries: collections/revenue separately labelled, service/case status or pipeline, permitted branch/vertical filter and actionable work queue. Distinguish collected cash from earned revenue.
- Business-specific cards: Hajj registration/readiness and group; Umrah package/seat and departure; Tour booking/itinerary; Student counselling/admission/visa/enrollment. Avoid empty unrelated cards.
- Recent bookings/cases, document/visa readiness, pending approvals, milestones as applicable. No excessive asset-heavy destination cards on general operational dashboard.
- HRM/payroll indicators or cost/profit only for authorized users. Same reusable card, table and filter primitives.

## 7. Authorization, license and white-label UI states

- Menu, action controls, forms and report access consume verified GET /me/context and scoped API responses; route guards are UX in addition to server checks. Deny-by-default for unknown/unlicensed features, hide disallowed actions or display a useful permitted explanation. Never put PII in hidden UI state.
- Trial/Active: show permitted operations. Grace: clear read-only/renewal banner; only exact approved settlement pathways if eligible. Expired: show permitted historical read/export and independently authorized billing/support. Suspended/Closed: deny ordinary workspace; only explicitly approved scope. Pending/Scheduled: limited onboarding. UI continues to reflect server authority on direct URL, refresh and job delivery.
- On server deny/status change, authenticated SSE refresh hint, reconnect, browser focus or next transition timer: refetch context, update menu and status, clear private query cache as required and cancel stale requests. Do not rely on a UI timer for enforcement. Authority unavailable = explicit retryable service-unavailable message, not false license expiry.
- Keep commercial entitlement separate from user permissions. Company Admin license controls cannot grant features beyond company entitlement. Show licensed/disabled/dependency/limit state clearly in platform controls and bounded company administration. Use server-computed effective dates, versions, available quota and confirmation; never grant on a client-only toggle.
- White label applies to verified company theme, logo, favicon, safe login title/templates/sender per approved entitlement. Validate colors and contrast, retain historical document snapshots, default NexSuite theme fallback if unlicensed. Do not inject customer HTML/JS/CSS or expose another tenant's assets. Host mapping is not authorization.

## 8. Component and frontend engineering

- Architecture v1.2 stack: Next.js + TypeScript, Tailwind, shadcn/ui, React Hook Form, Zod, TanStack Query and Table. Build a small reusable component system under `packages/ui` (only if justified) and feature-specific compositions in `apps/web`. Typed API contracts in `packages/contracts`.
- Reusable components: application shell, breadcrumb/page header, form field, validation block, button/action menu, status label, KPI card, table/filter/pagination, accessible dialog/drawer, confirmation, empty/loading/error, scope/branch selector, license banner, job status and report filter; don't create abstractions without actual repeated needs.
- Keep data/business rules in typed backend services; UI state and form validation for usability only. Follow AGENTS.md boundaries; no client import of server-only code. Link each implemented screen/action to SRS FR/AC, actual feature/action code, backend API and test.
- Theme semantic tokens via CSS variables and approved branded asset; consistent design across Super Admin and Company UI while each realm has distinct navigational context.
- Split routes, lazy-load heavy chart/editor, avoid full ERP bundle and expensive images. Skeletons reserve layout space; no fake completion. Use server-side list pagination, tenant/user-scoped query keys, abort stale search and clear cache on tenant switch/revocation. Large PDF/Excel/import runs on worker; show scoped asynchronous status.
- Target SRS §6.1/Architecture §14: warm navigation p95 <=300 ms; dashboard <=2 s p95; indexed search <=500 ms p95; frontend p75 LCP <=2.5s, INP <=200ms, CLS <=0.1; proposed initial route JS <=250 KB gzip. These are acceptance/working targets, not evidence of measured performance.

## 9. Accessibility and responsive verification

- Keyboard reachable navigation/filters/forms/table actions; visible focus, semantic headings and landmarks, accessible names for icons, clear dialog focus and return.
- Validate contrast (target WCAG AA design practice subject to agreed accessibility scope), color-independent status, usable zoom and text, responsive layout at desktop 1440px and 1280px, tablet, narrow mobile. Confirm supported browsers/device matrix before UAT. Avoid tiny reference screenshot text and inaccessible icon-only actions.
- Test English and Bangla; date, currency, numeric grouping and long localized text correctly render without clipping. Chart has meaningful alternative/summary. No unnecessary decorative content.
- Review loading, empty, error, unauthorized, read-only and partial job failure states as well as populated page. No confidential data in screenshots or prototype fixtures.

## 10. Implementation order and acceptance

Phase 00 remains technical foundation only. Existing PHASE_0_MASTER_PROMPT.md and its gate sequence are unchanged; do not start production Admin pages while foundational tenant/access/encryption/transaction gates are blocked. A minimal local health/status screen may follow the basic tokens without expanding scope.

After Phase 00 gates pass, propose a small review sample for Phase 01: original NexSuite platform shell + Platform Dashboard concept + Company Registry list + one license/entitlement form. Validate with the owner (logo/palette, layout, text density, table/actions, responsive, necessary fields) before spreading the design system to all modules. Phase 01 actual functionality follows SRS 3.26–3.29, 3.46–3.51 and 3.53. Company shell and module screens follow phased roadmap. Do not make dashboards functional with fabricated data or bypassed access.

Acceptance checklist per screen:
- [ ] Original NexSuite visual composition and approved brand assets; reference screens used only for general usability inspiration.
- [ ] SRS FR/AC and data constraints verified; no extra unapproved fields/actions/business status.
- [ ] Correct portal context, feature/action, tenant/branch/record/field scope and license-dependent UI; server controls independently tested.
- [ ] Data table/form accessibility, English/Bangla, responsive, all applicable valid/negative/error/empty states.
- [ ] Posted financial/approved lifecycle integrity and audit where applicable; no sensitive data exposed.
- [ ] Real scoped API result and measured performance; status is not hard-coded except explicitly marked synthetic development fixtures.
- [ ] Owner review of representative UI and technical review; update traceability and component docs before reuse.

## 11. Open design confirmations

1. Exact final NexSuite logo file and brand color values (proposed tokens are not final).
2. User preference for compact vs comfortable table density, globally or per user where permitted.
3. Owner approval of representative platform shell and company navigation before module-wide visual rollout.
4. Supported desktop/mobile/browser matrix and final localization labels.

No business policy, branding entitlement, provider integration or production launch is approved by this UI guide. Refer unresolved requirements back to SRS v0.2 §7 and Architecture v1.2.
