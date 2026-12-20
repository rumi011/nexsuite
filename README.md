# nexsuite
## Checkpoint 00A local workspace

Use PowerShell from the repository root with Node 22.21.1, its bundled Corepack, and Docker Desktop running Linux containers. The workspace pins pnpm 10.34.10. First installation requires access to npm and the container registry.

```powershell
node --version
docker compose version
corepack.cmd pnpm install --frozen-lockfile
if (!(Test-Path .env)) { node scripts/env.mjs --create }
docker compose config --quiet
docker compose up -d --wait
docker compose ps
corepack.cmd pnpm format
corepack.cmd pnpm lint
corepack.cmd pnpm typecheck
corepack.cmd pnpm test
corepack.cmd pnpm build
node scripts/verify-processes.mjs
corepack.cmd pnpm audit
```

The verification script starts the three built applications, checks HTTP responses and PostgreSQL readiness, and closes its application processes. For interactive use, run each command in its own terminal from the repository root after building.

```powershell
node scripts/api.mjs
node apps/worker/dist/main.js
corepack.cmd pnpm --filter @nexsuite/web start
```

Open http://127.0.0.1:3000/ for the workspace status page. With the applications running, use a fourth terminal for the following commands.

```powershell
Invoke-RestMethod http://127.0.0.1:4000/api/v1/health
Invoke-RestMethod http://127.0.0.1:4000/api/v1/ready
Invoke-RestMethod http://127.0.0.1:4001/health
corepack.cmd pnpm smoke
```

Defaults use loopback ports 3000 (web), 4000 (API), 4001 (worker), 5432 (PostgreSQL), 6379 (cache), 6380 (queue), and 9000 (S3). For port conflicts, set PORT, API_PORT, WORKER_PORT, PGPORT, CACHE_PORT, QUEUE_PORT or STORE_PORT in PowerShell before running the corresponding processes. Use the same API_PORT for the web process and the same PGPORT for Compose and the API.

The generated .env belongs to the local volumes. Preserve it across restarts. The API launcher loads the database probe password. The database probe role has CONNECT and can execute SELECT 1. The storage console is private to the Compose network. Press Ctrl+C in each application terminal, then stop the infrastructure while retaining its volumes.

```powershell
docker compose stop
```

Source inventory and local verification evidence are under [evidence/00A](evidence/00A/).

## Local authentication review

With Docker Desktop running, open a private interactive PowerShell terminal at the repository root and run:

```powershell
corepack.cmd pnpm review:01b
```

Open http://127.0.0.1:3110/login after the terminal prints the preview URL. The command creates an isolated PostgreSQL fixture, then displays generated credentials for Super Admin, Company Admin, and Company User in that terminal. Create a fresh authenticator entry for each account using the printed label and setup key. Select time-based codes with six digits and a 30-second period. For Super Admin select Platform and enter the printed email. For Company Admin and Company User select Company and enter the printed company code and login. Copy the password value and enter the current code from the matching entry. Use a fresh code for a second sign-in.

The Account security screen accepts the fixture's single-use reset and enrollment codes for 15 minutes. Confirm enrollment with a code from the newly displayed setup key and save the recovery codes privately. Reset and enrollment revoke existing sessions. Credentials are regenerated each run. Keep the terminal private and press Ctrl+C when finished to stop the preview and discard its test database.

Restarting review regenerates the passwords and setup keys. Stop the previous run with Ctrl+C before retrying, and open the exact 127.0.0.1 URL printed by the new terminal. If sign-in fails, note the reason label from the private review terminal. Share only the label. The browser uses generic feedback, and the local diagnostic omits credentials and tokens.

Company invitations and activation remain assigned to 01E. The fixture exercises authentication and session handling. Its provisioned accounts have no enabled business routes.

### Company registry review

The review launcher keeps its web, API and database fixture together for the lifetime of the process. An existing launcher keeps serving the version it started. To leave an older fixture running on port 3110, start a separate preview from a private terminal.

~~~powershell
$env:NEX_REVIEW_PORT = "3111"
corepack.cmd pnpm review:01b
~~~

Open http://127.0.0.1:3111/login. Use the fresh credentials and authenticator setup key for that fixture.

Restart the disposable review command to apply migration 005 to a fresh fixture. After signing in as the fixture Super Admin, use Companies on the protected dashboard. Registration creates only a Pending onboarding company. Configure allows the pending record's base currency, timezone, display date format and fiscal-year start month to be updated. Requested verticals are onboarding selections and grant no entitlements.

Branch storage is installed with forced row-level security. Branch operations require the later licensed capacity, branch scope and delegation controls. Tenant profile edits, activation, invitations, lifecycle transitions, and branding remain closed until their applicable controls are available.

### Catalog and plan review

Open a fresh local review fixture with a private interactive PowerShell terminal.

~~~powershell
$env:NEX_REVIEW_PORT = "3112"
corepack.cmd pnpm review:01b
~~~

Open http://127.0.0.1:3112/login. Use the printed Super Admin fixture credentials and authenticator key, then open **Catalog and plans** from the Platform overview. Register a module and feature, select their available actions when drafting a plan version, and enter the applicable fee lines. The fixture also provisions a separate Plan Checker account in the Platform realm for approval, publication and retirement. Keep both sets of credentials private.

Plan catalog changes are confined to the disposable review database.

### Company license review

Use the same private review command with `NEX_REVIEW_PORT` set to `3113`, then sign in on http://127.0.0.1:3113/login. Register a company, then publish a plan version with a nonzero trial duration and an effective period that includes the desired company-local start date. From the Platform overview, open **Manage company licenses**, select the company, and request a trial. Sign out and use the independent Plan Checker account to approve it in the same company’s change list. Normal suspension and lifting use the same independent approval flow. A future trial is shown as Scheduled.

The trial preview does not activate the onboarding company or enable business workflows. Paid activation, quota reservations, and invitations are unavailable.

Emergency suspension requires a fresh authenticator code from the Super Admin and a reason. The independent Plan Checker can confirm or reject the emergency decision. Review is due within 24 hours and the license screen flags overdue reviews. Review does not restore access; lifting still requires separate approval and an eligible term.

The review command provisions a disposable Redis Queue and starts the scoped license worker. For a separately started worker, provide `NEX_OUTBOX_DATABASE_URL` (`outbox_dispatcher`), `NEX_TENANT_WORKER_DATABASE_URL` (`tenant_worker`) and `NEX_REDIS_QUEUE_URL` (the authenticated Redis Queue, not Redis Cache). The `license-refresh` queue retries failed deliveries and retains terminal failures for operator review and retry; the PostgreSQL event remains pending until acknowledged. Queue delivery only refreshes the browser's navigation context and never grants access.

### Persistent local login UAT

Run `corepack.cmd pnpm review:uat` from a private interactive terminal and open http://127.0.0.1:3120/login. The account is admin@nexsuite.local. The generated password is shown only on first provisioning; save it in your password manager. The dedicated Docker database and Argon2id credential persist when you stop and restart the application. The disposable automated review databases are separate.

To explicitly reset the persistent local account, stop its application, then run `node scripts/local/uat.mjs --reset-admin` from a private terminal after building the API. The command revokes existing sessions and outstanding reset tokens, replaces the password hash, and prints a new password once. It does not delete the database. Do not use this local-only command against production.

### 01E.2 subscription billing UAT

Use the same `corepack.cmd pnpm review:uat` and http://127.0.0.1:3120/login. The private terminal provisions `checker@nexsuite.local` once as the independent Super Admin; its password is separate from `admin@nexsuite.local`. To reset only the checker, stop UAT and use `node scripts/local/uat.mjs --reset-checker`.

1. As admin, register a synthetic company and draft a Monthly plan containing a positive Monthly Subscription fee (an Installation fee is optional). Have checker approve and publish the plan using Catalog and plans. Make the plan effective for the proposed start date.
2. As admin, open **Subscription billing**, select the company, choose the published plan, enter today's company-local date for immediate activation (or the exclusive end of an overlapping trial), and select **Issue invoice**.
3. Record a synthetic **Receipt** or **Approved credit** with payer, date, unique reference and amount. As checker, compare the entered details with the independent evidence and select **Verify funding**. Partial funding leaves the invoice outstanding.
4. As admin, select **Request license approval**. As checker, select **Approve paid term**. The resulting term is Active or Scheduled based on the database clock.
5. Select **Issue renewal invoice** at the existing paid term's exclusive end; repeat recording, independent verification and approval. Renewal retains the contract price and skips installation. The new entitlement begins at the future boundary.

This base billing flow supports monthly and yearly subscriptions and perpetual purchases without separate service terms. Plans with separate hosting, maintenance or add-on fees are rejected rather than granted without the required service authority. Collection is manual verified evidence; UAT never initiates an external charge.

### Initial company administrator UAT

At http://127.0.0.1:3120/login (start with `corepack.cmd pnpm review:uat`), use `admin@nexsuite.local` to register the company with a new initial-admin email and assign a published plan through Company licenses (approved trial) or Subscription billing (verified and approved paid term). The term must be live. Open **Initial company administrator**, select the company, enter the contact phone and **Reserve admin seat**. As `checker@nexsuite.local`, open the same company and **Approve invitation**. Privately deliver the one-time link to the registered email owner; no email provider is connected. Open the link in a separate private browser window, set a password, then sign in at the original login URL with that email and password. Unused reservations expire after 24 hours or can be cancelled by Super Admin.

### Company users UAT

Sign in as the provisioned Company Admin at http://127.0.0.1:3120/login and open **Manage company users**. Invite a fresh email with a contact phone and company login identifier. Send the one-time link privately; the recipient sets a password and signs in at the same login URL. To change a role or delegate listed actions, submit an access request. As the independent Super Admin, open **Company user seats**, select the company and approve the matching request ID. The requester can also disable a user or cancel an unused invitation. Invitations release their seats after 24 hours. Existing email identities require a separate verified linking flow.
