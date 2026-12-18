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

Open http://127.0.0.1:3110/login after the terminal prints the preview URL. The command creates an isolated PostgreSQL fixture, then displays generated credentials for Super Admin, Company Admin, and Company User in that terminal. For each account, add the displayed setup key to a TOTP authenticator and enter its current six-digit code when signing in. Use the company code shown for company accounts.

The Account security screen accepts the fixture's single-use reset and enrollment codes for 15 minutes. Confirm enrollment with a code from the newly displayed setup key and save the recovery codes privately. Reset and enrollment revoke existing sessions. Credentials are regenerated each run. Keep the terminal private and press Ctrl+C when finished to stop the preview and discard its test database.

Company invitations and activation remain assigned to 01E. The fixture exercises authentication and session handling. Its provisioned accounts have no enabled business routes.
