# 01E.1 license foundation

## Initial delivery at c0bb4c8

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

## Completion scope

- Migrations 009–011 add emergency suspension and independent review, live action decisions, and the separately scoped outbox delivery roles and functions.
- A Super Admin must supply a fresh, single-use TOTP and reason. Applying suspension updates the live state and writes an outbox event in the same transaction. The 24-hour deadline comes from the database clock; the review screen flags missed deadlines. Review cannot be self-approved, and neither confirmation nor rejection lifts suspension. Separate normal approval and an eligible term are required for lifting an emergency suspension.
- The company license-details action checks live session and membership, company and term state, registered module, feature and action, prerequisites and an explicit member grant. Missing or denied grants hide the navigation and deny direct requests. No runtime writer or UI grants these permissions in 01E.1. Isolated test grants verify the positive path without introducing delegated grant or tenant business functionality.
- The relay claims durable PostgreSQL events under the outbox role, uses deterministic BullMQ job IDs, and acknowledges delivery under the worker role. Company SSE clients receive only their own version hint and revalidate on delivery, reconnect, focus and term boundaries. Redis and browser navigation state never authorize a request. This application action reads authority directly; it does not introduce a server-side permission cache.
- Paid activation and renewal are deferred to 01E.2 as approved. 01E.2 must supply the verified-receipt or approved-credit authority. Full delegated access, quota reservations, billing and invitations remain outside this delivery.

### Completion verification

The final regression suite used `corepack.cmd pnpm` on Windows with Node.js 22.21.1, disposable PostgreSQL 17.9 and authenticated Redis Queue 7.4.8, plus local Microsoft Edge.

| Gate | Result |
| --- | --- |
| `format`, `lint`, `typecheck`, `build` | Exit 0. The changed review proxy was also rechecked after its disconnect fix. |
| `test`, `smoke` | Exit 0; 1/1 unit and 4/4 process checks. |
| `test:00b`, `test:00c`, `test:00d`, `test:01a` | Exit 0; 10/10, 9/9, 7/7 and 6/6 respectively. |
| `test:01b` with Edge | Exit 0 on the final rerun; 20 PASS groups. |
| `audit` | Exit 0; no known vulnerabilities reported. |

The Phase 00 guard measured 17.86 ms cold p95 at 46.0% host CPU and 3.81 ms warm p95 at 45.6% host CPU, 60 requests each. The warm result is below the 50 ms target. The 00D recovery drill measured 343 ms WAL archive lag and 2,369 ms isolated restore.

The first full `test:01b` run detected an SSE disconnect bug in the local review proxy: it attempted to send a 502 after streaming headers were already sent. The proxy now closes cancelled upstream streams and does not write a second header block. This did not change the runtime authority logic.

The final browser run verified login and logout for all three roles, the Super Admin license form, and the emergency MFA field. API and database tests verified TOTP replay rejection, the exact 24-hour review interval, self-review rejection, no implicit lift, refusal to lift with no current term, explicit grant denial and removal of the related navigation capability. The worker test used committed events, an actual BullMQ worker under restricted database roles, two company sessions and a revoked SSE session. It verified that another company's version was not delivered and the dispatcher could not read raw outbox rows or acknowledge delivery.

Browser capture: `.local/01b-browser/emergency-license-review.png`. Hosted CI and production-scale SSE capacity were not verified.

### Later Product Owner login amendment

This evidence describes the policy at the time of the checkpoint. Ordinary MFA is now suspended. See the [password-only login verification and policy change](../login-policy/verification.md). D09 emergency suspension initiation is disabled pending approved replacement step-up; existing independent review remains available.
