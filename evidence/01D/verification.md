# Checkpoint 01D catalog, plans and pricing

01C Product Owner UAT closed locally at c490d83. Migration 006 adds the platform catalog, dependency graph, plan versions, fee lines and append-only transition audit. Live MFA Super Admin authorization is enforced in PostgreSQL through the separate platform service. Company users and anonymous callers cannot access the catalog. Delegated Billing Administrator grants remain with their approved access checkpoint.

Modules and features have stable codes and reference already registered active prerequisites. Registration is append-only, which prevents cycles and protects published mappings. Mandatory core modules are included in every plan. Feature action registration, selected membership and dependency closure are checked at draft, approval and publication. Independent approval is required. Publishing rejects overlapping dates. Retirement preserves pricing and the immutable snapshot.

Plan setup supports one-time, monthly and yearly billing, explicit modules and action grants, configurable trial and grace days, user, branch, storage and optional portal quotas, and installation, hosting, maintenance and add-on fees. Trial uses the selected plan grants. Amount and tax fields are stored as exact PostgreSQL numeric values and returned as decimal strings. Add-ons carry an optional catalog module, an explicit limit and an effective range within the plan. No defaults assign a company license, grant live entitlements, charge payments or publish a tariff.

SRS 3.47.1–3.47.7 status is in the traceability matrix. The plan and generic optional dependency mechanisms are usable. Actual portal/GPS integration and licensed branding/domain activation retain their later dependencies and partial traceability. Owner-approved prices are entered in draft and independently approved.

For UAT, use the README review command on http://127.0.0.1:3112/login. The fixture provisions separate Super Admin and Plan Checker identities. The automated flow uses disposable accounts and database resources. Existing 01C review fixtures stay independent.

## Local completion gate

**PASS** for 01D. Commands ran via `corepack.cmd pnpm` on Windows with the local PostgreSQL and Redis services. Every command below exited 0.

| Commands | Actual result |
| --- | --- |
| `format`, `lint`, `typecheck`, `build` | Passed; web, API and worker built. |
| `test`, `smoke` | 1/1 unit and 4/4 process smoke tests. |
| `test:00b`, `test:00c`, `test:00d`, `test:01a` | 10/10, 9/9, 7/7 and 6/6 respectively. |
| `test:01b` | 16 PASS groups, including real restricted-role PostgreSQL, NestJS and Microsoft Edge coverage. |
| `audit` | No known vulnerabilities reported. |

The 00C authority regression measured cold p95 21.11 ms and warm p95 9.61 ms (60 requests each; host CPU 68.4% and 85.7%). The warm result met the 50 ms target. The 00D PITR exercise measured 289 ms archive lag and 2,431 ms restore time. These are local regression measurements, not production capacity claims.

Edge verified live MFA authentication and logout in all three test roles. The Super Admin flow registered a module and feature and saved a draft plan. Screenshots are in the ignored `.local/01b-browser/` review directory. Integration tests verified independent approval, dependency and amount validation, overlap denial, exact saved fee terms and retention of version history. Format, lint, typecheck, build, browser/API integration and process smoke were rechecked after the final UI display change. Hosted CI was not run. The browser fixture shuts down at the end of the test; use the review command for an interactive preview.
