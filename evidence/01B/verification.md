# Checkpoint 01B verification

01A closed locally at 1e1310b. Checkpoint 01B remains incomplete.

Migration 002 adds private identity tables for company users, memberships, credential digests, realm-bound sessions, refresh and reset records, and insert-only authentication audit. The provisional migration is isolated from application startup. The existing 01A session authority remains in use.

The targeted command `corepack.cmd pnpm --filter @nexsuite/api exec node ../../tests/01a/verify.mjs --identity-schema` exited 0. It applied 002 over a populated 001 in disposable PostgreSQL, preserved the existing session grants, denied tenant-runtime credential reads and denied identity-service audit updates. The six existing 01A groups also passed. An intermediate migration run failed with SQLSTATE 42703 because the session realm column was missing. The corrected run passed.

SRS 3.28.1 and 3.28.8 require live entitlement and atomic licensed-seat reservations for company invitations and activation. The checkpoint plan assigns that authority to 01E. Company invitations and activation remain blocked on the sequencing decision.

Runtime authentication, MFA, session rotation, UI, browser verification, screenshots, test:01b and the full completion regression suite are outstanding.

The Product Owner resolved the sequencing decision. Company invitations and activation, including live entitlement and atomic licensed-seat reservations, are assigned to 01E.

## Runtime and UI verification

The current implementation adds Argon2id password checks, opaque hashed access and refresh credentials, replay-triggered family revocation, PostgreSQL-clock session expiry, AES-GCM encrypted TOTP keys, TOTP counter replay protection, bounded login attempts, origin checks, scoped HTTP-only cookies, and authentication audit events. Migrations 002 and 003 were exercised together against disposable PostgreSQL. NestJS exposes login, context, refresh and logout. The Next.js login page proxies the authentication API through the same origin.

The local comparison screen is http://localhost:3100/login. Its page returned HTTP 200. This preview is connected to the existing local API, which has no provisioned identity database. Interactive sign-in on this preview is pending. To run a securely provisioned local test, execute corepack.cmd pnpm test:01b. The harness generates an ephemeral account, password, MFA key and TOTP secret, exercises the actual API, and removes its disposable database. The harness does not publish reusable credentials.

All executed mandatory commands exited 0: format, lint, typecheck, unit (1/1), build (three apps), 00B (10/10), 00C (9/9, warm p95 5.58 ms), 00D (7/7), 01A (6/6), 01B (one HTTP workflow plus seven migration/regression groups), dependency audit and smoke (4/4). Hosted CI is pending. The 01B gate is wired into the workflow.

01B remains PARTIAL. Browser end-to-end authentication, an interactive local account setup, MFA enrollment and recovery, password change and reset, platform-realm workflow coverage and tenant transaction integration remain outstanding. Business endpoints stay outside this implementation. Approval to start 01C is pending completion.

Edge rendered the login page at 1280 × 900. The screenshot is in the ignored local evidence path .local/01b-browser/login.png. It shows the initial session-check state. No interactive browser sign-in was verified.

## Completion candidate

The approved 01E deferral remains in the phase plan. Migration 004 adds enrollment and recovery records and connects the live identity session to the existing PostgreSQL tenant resolver. The resolver checks the session, company, account and membership. Tenant transactions derive the company from the authenticated session and retain transaction-local bindings. Platform sessions cannot derive a tenant. Business routes and the 01E entitlement guard remain outside this checkpoint.

The account security screen accepts a previously issued one-time enrollment or reset code. Enrollment confirms a TOTP code, replaces the encrypted factor, invalidates existing sessions and issues individually single-use recovery codes. A recovery code is an alternative second factor after password verification. Password change rechecks the current password and session. Password reset claims the expiring token atomically. Both workflows revoke sessions. No mail or SMS delivery provider is configured. The disposable owner-review fixture is the tested code issuer and leaves persistent application databases alone.

| Source | Evidence |
| --- | --- |
| SRS 3.28.2, 3.46.6 | Password hash, mandatory MFA, realm separation, owner/platform and company role sessions, single-use recovery, reset expiry, reset replay and concurrent reset |
| SRS 3.28.3, 3.28.5, 3.28.7 | Verified membership selection, wrong-company denial, live revocation, identity disable, transaction-local RLS and context reset on pooled reuse. Business permission, entitlement and delegated role checks follow their approved checkpoint sequence |
| SRS 3.46.7 | Platform session has no tenant binding and application does not provide support impersonation |
| SRS 3.28.1 and 3.28.8 | Company invitations and activation deferred to 01E by Product Owner decision |

For local UAT, run corepack.cmd pnpm review:01b from a private interactive PowerShell terminal and open http://127.0.0.1:3110/login. This generates the three local identities, passwords, TOTP keys and one-time codes in a new disposable database. The terminal is the only output for these credentials. Browser verification uses a separate disposable fixture and produces login, authenticated session, account security and logout screenshots in ignored .local/01b-browser/.

## Final local gate

**PASS for the approved 01B local checkpoint.** Product Owner UAT and approval to begin 01C are pending.

All commands below used corepack.cmd pnpm on Windows with the pinned workspace Node and pnpm, disposable PostgreSQL 17.9, Redis 7.4.8, and installed Edge. The final UI and screenshot adjustment was followed by a repeat of format, lint, typecheck, build, test:01b and smoke.

| Gate | Exit | Result |
| --- | ---: | --- |
| format, lint, typecheck | 0 | Workspace checks passed |
| test | 0 | 1/1 |
| build | 0 | Three application builds passed |
| test:00b | 0 | 10/10 |
| test:00c | 0 | 9/9. Cold p95 13.63 ms, warm p95 4.99 ms |
| test:00d | 0 | 7/7. PITR archive lag 377 ms, restore 4203 ms |
| test:01a | 0 | 6/6 |
| test:01b with NEX_UAT_EDGE | 0 | 11/11 groups, including real Edge login, TOTP, authenticated landing and logout |
| audit | 0 | No known vulnerabilities reported |
| smoke | 0 | 4/4 against running local services |

The migration, restricted-role checks, company admin and user, Super Admin realm, disabled identity, revoked membership, invalid origin, TOTP replay, expired reset, concurrent reset and refresh-family replay checks passed. An intermediate test import failed because the fixture was outside pg's package resolution boundary. It now uses the API pool factory. Hosted CI was not run. The baseline dev environment remained online. The browser automation shut down its own fixture. The Product Owner can start a separate interactive fixture using the README command.

Checkpoint runtime files include apps/api/src/core/auth-crypto.ts and identity.ts, the login and security pages, Next.js proxy configuration, migrations 002–004, and tests/01b. The workflow adds test:01b. The 01A baseline is 1e1310b.

## Manual Super Admin sign-in investigation

The affected disposable instance returned HTTP 200 for the login page. PostgreSQL showed an active Super Admin, an Argon2id password hash, a 48-byte encrypted TOTP factor, and one matched login rejection. The TOTP counter was -1 and the rate-limit buckets each had one attempt. The database clock agreed with the Windows host at inspection. The matched audit row places the historical failure inside authentication after proxy, origin and account lookup. The historical audit stored a generic rejection, so it cannot distinguish password verification from factor verification. No underlying credential or factor mismatch was established.

The review command now prints individual fields and a new per-run authenticator label in an interactive terminal. It enables allowlisted rejection labels without emitting submitted values, stored credentials, or backend error bodies. The browser test exercises the same provisioning helper for Super Admin, Company Admin and Company User through the real same-origin proxy and form. All three verified their expected authenticated role and signed out. The original instance was preserved for the owner to stop. The fresh browser fixtures use generated credentials and leave no reusable credential output.

### Later Product Owner login amendment

This evidence describes the policy at the time of the checkpoint. Ordinary MFA is now suspended. See the [password-only login verification and policy change](../login-policy/verification.md). D09 emergency suspension initiation is disabled pending approved replacement step-up; existing independent review remains available.
