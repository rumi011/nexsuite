# 01E.2 base subscription billing

PASS: format, lint, typecheck, unit, builds, 00B (10), 00C (9), 00D (7), 01A (6), 01B with Edge (22 groups), audit and smoke (4). The affected 01B gate was rerun after fixing pre-hydration submission in the screenshot-free Edge run. 00C warm p95: 20.54 ms, below 50 ms.

Disposable PostgreSQL and Redis verified exact invoicing, denied pending/partial funding, independent receipt and credit verification, replay-safe paid activation, live licensed member access, scheduled renewal, cross-company denial and committed events. Persistent loopback UAT applied migration 013 with its original admin, independent checker and Redis worker. Independent hosting, maintenance and add-on billing are not enabled in this base flow.
