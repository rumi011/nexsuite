# Checkpoint 00A local verification

Local foundation checks passed on Windows, 16 December 2026. Owner review is pending. Only the original README was tracked at the outset. Approved documents and UI references were present as untracked working files.

## Baselines and inventory

| Source in docs | Internal version | SHA-256 before and after implementation |
| --- | --- | --- |
| NexSuite Architecture Design v1.2.docx | 1.2 | C0D03ECC60B8C635CECEBABD83EA99793B04AF2F94D7BDFAD9907A56B42AE756 |
| NexSuite ERP SRS v0.2.docx | 0.2 | 5C051B24600FBD262299081ADE9E293E6EE4EAE0AAA2C7A9D09C10F26586D9CF |

The CSV preserves source rows, original identifiers and section references. The 53 FRs and 292 ACs come from numbered headings and criteria in §3. The 753 data rows come from the constraint tables for those FRs. The 64 reports, 19 NFRs and 15 journeys come from §§5.1, 6 and 7.1. Every entry is NOT STARTED. Constraint rows retain their parent section and attribute name. The register introduces no new business identifiers.

## Commands and observations

| Command or check | Observed result |
| --- | --- |
| node -v, npm -v, git --version, docker compose version | 22.21.1, 10.9.4, 2.56.1.windows.2, 5.8.1 |
| corepack pnpm install --frozen-lockfile | All seven workspace manifests, lockfile current, exit 0 |
| corepack pnpm format, lint, typecheck | Passed. TypeScript checked all six child workspaces |
| corepack pnpm build | Web production build and both independent server builds passed |
| corepack pnpm test | One credential-generation unit test passed |
| docker compose config --quiet, up -d --wait, ps | Validated. All four services healthy and all published ports bound to loopback |
| redis-cli CONFIG GET on both services | Cache allkeys-lru, AOF off. Queue noeviction, AOF on |
| Signed and anonymous S3 ListBuckets on port 9000 | HTTP 200 and HTTP 403 respectively |
| node scripts/verify-processes.mjs | Four passed, zero failed or skipped. Web on 3000, API on 4000, worker on 4001. API readiness queried PostgreSQL as nex_probe |
| docker compose stop, ps --all | Four containers exited 0. Named volumes retained |
| node scripts/api.mjs with PostgreSQL stopped | Readiness HTTP 503 and liveness HTTP 200 |
| corepack pnpm audit | No known vulnerabilities reported by the package registry |
| git diff --check, git check-ignore .env | Passed. Generated secrets absent from the 57 Git-visible paths scanned before writing this report. No staged changes |

## Decisions and remaining gates

Architecture §§4–4.2, 16.1, 19 and 23.1 govern the process split, import boundaries, distinct Redis services and local quality checks. This run contributes local evidence to NFR-16, NFR-17 and UAT-15. No business FR or end-to-end UAT journey is signed off.

- Used digest-pinned SeaweedFS for local private S3 after the Docker Hub and Quay MinIO pulls were denied. Only the S3 port is published. Production storage selection remains open.
- The worker currently exposes process health. Tenant job execution and durable outbox work belong to subsequent checkpoints.
- GitHub Actions draft is present. Hosted CI, load benchmarks, image vulnerability scanning and subsequent PoCs were NOT RUN. The npm audit covers JavaScript dependencies only.
- Repository visibility needs owner confirmation before any future push. No commit or push was made. Owner and technical review precede 00B.
