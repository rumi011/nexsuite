# Checkpoint 01C company and branch foundation

## Scope and dependencies

- SRS 3.46.1, 3.46.2 and 3.46.4–7. Super Admin can search the company registry, filter by lifecycle, page results, register a pending company and configure that pending company's currency, timezone, date format and fiscal-year start. Requested verticals are stored for onboarding and confer no access. The registry uses the separate platform database identity and verifies the live MFA session and Super Admin role in PostgreSQL. Onboarding and pending configuration are audited.
- SRS 3.26.1 and 3.26.2. Migration 005 provides tenant-keyed branch storage, forced RLS, unique branch code and name, and a same-company manager reference. Branch creation requires a live licensed limit and atomic capacity enforcement. Company self-service edits and branch operations require delegated grant and branch scope enforcement. These operations remain closed pending 01E and 01F. The current migration grants no branch table access.
- SRS 3.46.3, 3.46.5 and 3.53. Activation, invitations, subscription and lifecycle decisions, and branding remain with their approved checkpoints. Configuration applies to pending companies only. Company ID, code and entitlement are outside the exposed configuration action.
- SRS 3.27 foundation. No fee, tax, pricing, approval or financial posting behavior was introduced.

The compact UI routes a verified session to /dashboard and shows detailed session information on Account Security. No dashboard metrics were fabricated. No approved logo file was available in the repository, so the existing NexSuite brand treatment was retained.

## Local review

Restart the isolated review fixture with corepack.cmd pnpm review:01b. Open http://127.0.0.1:3110/login and sign in using the newly provisioned Super Admin. The protected dashboard links to Companies. Review screenshots are generated under ignored .local/01b-browser. The previous verified Git checkpoint is 6681311 for 01B.

## Results

**PASS under the Product Owner-approved 01C scope.** The registry, pending onboarding, pending-company configuration, protected routes and branch persistence passed the local gates. SRS 3.26.1 and 3.26.2 remain deferred for functional self-service and branch operations. See the [approved 01C deferrals](../../docs/PHASE_01_PLAN.md#approved-01c-scope-and-deferrals) and [SRS traceability matrix](../00A/traceability.csv).

| Local gate | Result |
| --- | --- |
| Format, lint, typecheck, unit, workspace build | Passed. Lint passed after removing an unused import |
| 00B, 00C, 00D | Passed 10/10, 9/9, 7/7. 00C warm p95 14.20 ms. PITR archive lag 174 ms, restore 1612 ms |
| 01A | Passed 6/6 on both the main run and the affected rerun |
| 01B plus 01C registry | Passed on the final affected rerun with Edge. Live browser registration persisted and appeared in the registry. Tests verified other realms were denied the route, unauthorized API access and direct platform role reads of contact data were denied, duplicate code was rejected, and an active company could not be updated through pending configuration |
| Audit and process smoke | Exit 0. Registry audit found zero known vulnerabilities. Smoke passed 4/4 |
| Hosted CI | NOT RUN |

An intermediate migration edit malformed the SQL. The corrected migration was applied from a fresh fixture and passed. The first combined browser run passed the registry workflow and failed the legacy assertion that the database contained exactly two companies. The assertion now checks its own two seeded rows. Format, lint, 01A and the Edge/API suite were rerun and exited 0.

Screenshots: session-super_admin.png, company-registry-saved.png, company-onboarding.png and session-admin.png. Test screenshots contain synthetic names and no credentials.

## Product Owner UAT closure

The Product Owner approved the Company List and Company Registration screens and workflows on 18 December 2026. The approved scope and the 01E/01F deferrals in the phase plan remain binding. The 3110 discrepancy was traced to an older review web/API/fixture process tree. The launcher now supports a separate local port. Targeted lint and the Edge-enabled test:01b run on 3111 exited 0 and verified the protected dashboard, registry and company registration without resetting the older database. The previously verified mandatory regression results remain applicable.
