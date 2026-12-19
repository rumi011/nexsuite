# 01E.1 license foundation — partial

Started from Product Owner approved 01D baseline `b0fe2cf`. Migrations 007 and 008 reuse the Phase 00 state calculation. Trial assignment freezes the published plan's grants and limits, calculates company-local boundaries and preserves term history. Normal suspension and lifting use independent MFA-authenticated Super Admin approval. Expected versions, a company advisory lock and an idempotent request ID protect concurrent changes. The change record, snapshot, access version and durable outbox evidence commit together. Company context reads license state live using its validated session.

| SRS | Current evidence |
| --- | --- |
| 3.48.1, 3.48.4, 3.48.7, 3.48.9 | Trial path only. Restricted-role tests verified scheduled issue, separate approvers, overlap denial, one term and one event despite concurrent approval retries. |
| 3.49.1, 3.49.6, 3.49.10, 3.49.12, 3.49.13 | Partial. Live trial/suspension state, transactional version increment and change idempotency. No tenant business action evaluates live grants yet. |
| 3.48.2–3.48.3, 3.49.3–3.49.5, 3.49.9 | Paid/perpetual activation, renewal and amendments remain unimplemented. Verified receipt or approved-credit authority does not exist in the baseline. |
| 3.49.7–3.49.8, 3.49.11 | Settlement exceptions, D09 emergency suspension and review, reminders and reconciliation are not implemented in the application. |
| 3.48.5–3.48.6, 3.48.8 | Grants and limits are stored. Runtime role/scope intersection, licensed navigation and the application entitlement cache relay are not implemented. |

The outbox event is durable but has no application relay. No company activation, billing, quota reservation, invitations or business endpoints were enabled.

## Local verification

- Windows, Node.js 22.21.1, disposable PostgreSQL 17.9, real Redis and local Microsoft Edge.
- `format`, `lint`, `typecheck`, `test` (1/1), and `build` exited 0. The changed API rebuilt for the final integration.
- `test:00b` (10/10), `test:00c` (9/9), and `test:01a` (6/6) exited 0. Phase 00 guard: cold p95 25.25 ms at 80% CPU, warm p95 7.21 ms at 66.8% CPU; 60 requests each.
- `test:01b` exited 0 with 17 PASS groups. Edge exercised MFA login and logout for all three roles, the Super Admin license screen and company-realm route denial. Earlier browser runs failed at setup due to a port conflict and incorrect Edge executable value. Capture: `.local/01b-browser/company-licenses.png`.
- `audit` exited 0 with no known vulnerabilities. `smoke` exited 0 (4/4).
- `test:00d` exited 0 (7/7) after adding the shared function to both recovery fixtures. Earlier runs failed due to missing fixture initialization. Final WAL archive lag was 263 ms and isolated restore took 3,990 ms.
- The private disposable review fixture returned HTTP 200 on http://127.0.0.1:3113/login. No credentials are included here.
