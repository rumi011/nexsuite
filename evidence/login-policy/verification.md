# Password-only login policy and persistent local UAT

Product Owner amendment: ordinary login no longer requires MFA. Migration 012 retains stored MFA history without marking newly issued password-only sessions as MFA-verified. Emergency suspension initiation is blocked at both the API and database grant; the separate review path for prior emergencies and normal maker-checker actions remain.

The sign-in form accepts email and password and offers selection only for a verified company identity with multiple active memberships. A company selection is checked after password verification and is not itself authorization. An ambiguous credential match across realms fails closed. Existing password reset tokens retain their single-use and expiry checks. Remember my email persists only the email, and clearing the checkbox removes it. Logout retains the existing confirmation dialog.

The independent local UAT command provisions one Super Admin in its dedicated Docker database. Normal starts never replace the Argon2id credential. The explicit reset option rotates it and revokes existing sessions and recovery tokens. See the README for startup and reset steps. Do not use the local bootstrap against a production database.

Targeted Windows verification: API and web typecheck, workspace build, lint and the real disposable PostgreSQL and Redis 01B API suite passed. The dedicated UAT database applied migrations 001–012 and contained one credential. An initial API integration attempt timed out starting the local API; the rerun with a bounded readiness window passed. The initial persistent browser restart proof did not complete and is not recorded as PASS.

01E.2 subscription billing, collection, verified receipt/credit authority, paid activation and renewal are not implemented in this change. No paid access path was opened.

## Regression results

The local format, lint, typecheck, unit test, build, 00B, 00C, 00D, 01A, 01B, dependency audit and smoke commands all exited 0. The 01B gate reported 21 passing groups, including actual Edge email sign-in and confirmed logout for Super Admin, Company Admin and Company User, multi-company selection with no pre-selection session, rejection of an unowned membership, secure password reset, and disabled emergency suspension. The earlier Edge run identified a missing redirect when an authenticated user returned to sign-in from Account Security; the redirect was restored before the passing rerun.

The 00C guard measured 11.47 ms warm p95 at 65.6% CPU and 51.06 ms cold p95 at 76.7% CPU, with 60 samples per condition. The persistent UAT URL returned HTTP 200 after relaunch without an account reset. Repeating interactive login against that persistent account after a restart was not independently confirmed; the successful Edge flows used disposable accounts.
