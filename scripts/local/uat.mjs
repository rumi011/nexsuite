import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import pg from "../../apps/api/node_modules/pg/lib/index.js";
import crypto from "../../apps/api/dist/core/auth-crypto.js";
import {
  freePort,
  startReview,
  verifyBrowser,
} from "../../tests/01b/browser.mjs";

const container = "nexsuite-local-uat-postgres";
const origin = "http://127.0.0.1:3120";
const email = "admin@nexsuite.local";
const resetEmail = process.argv.includes("--reset-admin") ? email : null;
const docker = (args, env = {}) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, ...env },
  }).trim();
assert.ok(process.stdout.isTTY, "Run UAT from a private interactive terminal.");
const existing = docker([
  "ps",
  "-a",
  "--filter",
  "name=^/" + container + "$",
  "--format",
  "{{.Names}}",
]);
if (!existing) {
  docker(
    [
      "run",
      "-d",
      "--name",
      container,
      "--label",
      "nexsuite.mode=persistent-uat",
      "-v",
      "nexsuite-local-uat-data:/var/lib/postgresql/data",
      "-e",
      "POSTGRES_PASSWORD",
      "-p",
      "127.0.0.1::5432",
      "postgres:17.9-alpine",
    ],
    {
      POSTGRES_PASSWORD: randomBytes(32).toString("hex"),
    },
  );
} else {
  assert.equal(
    docker([
      "inspect",
      "--format",
      '{{ index .Config.Labels "nexsuite.mode" }}',
      container,
    ]),
    "persistent-uat",
  );
  docker(["start", container]);
}
const secret = JSON.parse(
  docker(["inspect", "--format", "{{json .Config.Env}}", container]),
)
  .find((entry) => entry.startsWith("POSTGRES_PASSWORD="))
  ?.slice("POSTGRES_PASSWORD=".length);
if (!/^[a-f0-9]{64}$/.test(secret ?? ""))
  throw new Error("UAT database credentials unavailable.");
const roleSecret = (role) =>
  createHash("sha256")
    .update(role + ":" + secret)
    .digest("hex");
const database = new URL(
  "postgres://127.0.0.1:" +
    docker(["port", container, "5432/tcp"]).split(":").at(-1) +
    "/postgres",
);
const roleUrl = (role, password = roleSecret(role)) => {
  const url = new URL(database);
  url.username = role;
  url.password = password;
  return url.href;
};
const pool = new pg.Pool({
  connectionString: roleUrl("postgres", secret),
  max: 1,
  connectionTimeoutMillis: 2500,
});
for (let attempt = 0; ; attempt++) {
  try {
    await pool.query("SELECT 1");
    break;
  } catch (error) {
    if (attempt >= 60) throw error;
    await delay(250);
  }
}
const db = await pool.connect();
let newPassword;
let operationsPreviewCompany;
try {
  await db.query("SELECT pg_advisory_lock(90231)");
  await db.query(
    "CREATE SCHEMA IF NOT EXISTS uat_bootstrap; REVOKE ALL ON SCHEMA uat_bootstrap FROM PUBLIC; CREATE TABLE IF NOT EXISTS uat_bootstrap.migration (file text PRIMARY KEY)",
  );
  const applied = new Set(
    (await db.query("SELECT file FROM uat_bootstrap.migration")).rows.map(
      (row) => row.file,
    ),
  );
  if (!applied.size) {
    await db.query(
      "REVOKE ALL ON DATABASE postgres FROM PUBLIC; REVOKE ALL ON SCHEMA public FROM PUBLIC",
    );
    for (const role of [
      "identity_service",
      "platform_service",
      "billing_service",
      "tenant_runtime",
      "tenant_worker",
      "outbox_dispatcher",
    ]) {
      const found = await db.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [
        role,
      ]);
      if (!found.rowCount)
        await db.query(
          "CREATE ROLE " +
            role +
            " LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '" +
            roleSecret(role) +
            "'",
        );
      await db.query("GRANT CONNECT ON DATABASE postgres TO " + role);
    }
    await db.query(
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='migration_role') THEN CREATE ROLE migration_role NOLOGIN NOINHERIT; END IF; END $$; GRANT CREATE ON DATABASE postgres TO migration_role; ALTER SCHEMA public OWNER TO migration_role; GRANT USAGE ON SCHEMA uat_bootstrap TO migration_role; GRANT INSERT ON uat_bootstrap.migration TO migration_role",
    );
  }
  const directory = new URL(
    "../../infra/postgres/migrations/",
    import.meta.url,
  );
  const files = (await readdir(directory))
    .filter((file) => /^\d{3}_[a-z0-9_]+\.sql$/.test(file))
    .sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = (await readFile(new URL(file, directory), "utf8"))
      .replace(/^BEGIN;\s*/i, "")
      .replace(/\s*COMMIT;\s*$/i, "");
    await db.query("BEGIN");
    await db.query("SET LOCAL ROLE migration_role");
    await db.query(sql);
    await db.query("INSERT INTO uat_bootstrap.migration(file) VALUES($1)", [
      file,
    ]);
    await db.query("COMMIT");
  }
  for (const accountEmail of resetEmail ? [resetEmail] : [email]) {
    const existingAdmin = (
      await db.query(
        "SELECT c.id FROM identity.credential c JOIN authority.platform_user p ON p.id=c.platform_user_id WHERE p.email=$1",
        [accountEmail],
      )
    ).rows[0];
    if (!existingAdmin || resetEmail) {
      const password = crypto.opaqueToken();
      if (accountEmail === email) newPassword = password;
      const hash = await crypto.hashPassword(password);
      await db.query("BEGIN");
      if (existingAdmin) {
        await db.query(
          "UPDATE identity.credential SET password_hash=$2 WHERE id=$1",
          [existingAdmin.id, hash],
        );
        await db.query(
          "UPDATE identity.session SET revoked_at=clock_timestamp() WHERE credential_id=$1 AND revoked_at IS NULL",
          [existingAdmin.id],
        );
        await db.query(
          "UPDATE identity.password_reset SET used_at=clock_timestamp() WHERE credential_id=$1 AND used_at IS NULL",
          [existingAdmin.id],
        );
        await db.query("DELETE FROM identity.login_attempt WHERE digest=$1", [
          crypto.digest(JSON.stringify(["email", accountEmail])),
        ]);
      } else {
        await db.query(
          "WITH account AS (INSERT INTO authority.platform_user(email,role,mfa_enabled) VALUES($1,'SUPER_ADMIN',false) RETURNING id) INSERT INTO identity.credential(platform_user_id,password_hash) SELECT id,$2 FROM account",
          [accountEmail, hash],
        );
      }
      await db.query("COMMIT");
      console.log("Local Super Admin email:", accountEmail);
      console.log("Local password (save privately; shown only now):", password);
    }
  }
  const previews = await db.query(
    "SELECT c.slug FROM authority.company c JOIN identity.membership m ON m.tenant_id=c.id JOIN identity.company_user u ON u.id=m.user_id WHERE u.email=$1 AND u.status='ACTIVE' AND m.status='ACTIVE' AND m.role='ADMIN' AND c.slug LIKE 'ops-uat-%'",
    ["operations-uat@nexsuite.local"],
  );
  if (previews.rowCount === 1) operationsPreviewCompany = previews.rows[0].slug;
} finally {
  db.release(true);
  await pool.end();
}
if (resetEmail) process.exit(0);
const queueName = "nexsuite-local-uat-queue";
const queuePassword = roleSecret("queue");
const existingQueue = docker([
  "ps",
  "-a",
  "--filter",
  "name=^/" + queueName + "$",
  "--format",
  "{{.Names}}",
]);
if (!existingQueue) {
  docker(
    [
      "run",
      "-d",
      "--name",
      queueName,
      "--label",
      "nexsuite.mode=persistent-uat",
      "-v",
      "nexsuite-local-uat-queue-data:/data",
      "-p",
      "127.0.0.1::6379",
      "-e",
      "REDISCLI_AUTH",
      "redis:7.4.8-alpine",
      "sh",
      "-c",
      'umask 077; printf "requirepass %s\n" "$REDISCLI_AUTH" >/tmp/redis.conf; chown redis:redis /tmp/redis.conf; exec docker-entrypoint.sh redis-server /tmp/redis.conf --maxmemory 64mb --maxmemory-policy noeviction --appendonly yes --save ""',
    ],
    { REDISCLI_AUTH: queuePassword },
  );
} else {
  assert.equal(
    docker([
      "inspect",
      "--format",
      '{{ index .Config.Labels "nexsuite.mode" }}',
      queueName,
    ]),
    "persistent-uat",
  );
  docker(["start", queueName]);
}
const queuePort = docker(["port", queueName, "6379/tcp"]).split(":").at(-1);
async function startup() {
  const port = await freePort();
  const api = spawn(
    process.execPath,
    [fileURLToPath(new URL("../../apps/api/dist/main.js", import.meta.url))],
    {
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...process.env,
        API_PORT: String(port),
        NEX_WEB_ORIGIN: origin,
        NEX_IDENTITY_DATABASE_URL: roleUrl("identity_service"),
        NEX_TENANT_DATABASE_URL: roleUrl("tenant_runtime"),
        NEX_COMPANY_MENU_PREVIEW: operationsPreviewCompany ?? "",
        NEX_PLATFORM_DATABASE_URL: roleUrl("platform_service"),
        NEX_BILLING_DATABASE_URL: roleUrl("billing_service"),
        NEX_MFA_KEY: roleSecret("local-mfa-storage"),
        NEX_TRAVELLER_DOCUMENT_KEY: roleSecret(
          "local-traveller-intake-encryption",
        ),
        NEX_TRAVELLER_LOOKUP_KEY: roleSecret("local-traveller-intake-lookup"),
      },
    },
  );
  const worker = spawn(
    process.execPath,
    [fileURLToPath(new URL("../../apps/worker/dist/main.js", import.meta.url))],
    {
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...process.env,
        WORKER_PORT: String(await freePort()),
        NEX_OUTBOX_DATABASE_URL: roleUrl("outbox_dispatcher"),
        NEX_TENANT_WORKER_DATABASE_URL: roleUrl("tenant_worker"),
        NEX_REDIS_QUEUE_URL:
          "redis://:" + queuePassword + "@127.0.0.1:" + queuePort,
      },
    },
  );
  try {
    for (let attempt = 0; ; attempt++) {
      const ready = await fetch("http://127.0.0.1:" + port + "/api/v1/health", {
        signal: AbortSignal.timeout(1500),
      }).then(
        (response) => response.ok,
        () => false,
      );
      if (ready) break;
      if (attempt >= 60 || api.exitCode !== null)
        throw new Error("The local API did not become ready.");
      await delay(500);
    }
    const preview = await startReview(port, 3120);
    return {
      preview,
      api,
      close() {
        preview.close();
        api.kill();
        worker.kill();
      },
    };
  } catch (error) {
    api.kill();
    worker.kill();
    throw error;
  }
}
let runtime = await startup();
try {
  if (process.env.NEX_UAT_VERIFY_EDGE && newPassword) {
    const account = { email, password: newPassword, realm: "platform" };
    await verifyBrowser(
      process.env.NEX_UAT_VERIFY_EDGE,
      origin,
      account,
      undefined,
      "SUPER_ADMIN",
      true,
    );
    runtime.close();
    runtime = await startup();
    await verifyBrowser(
      process.env.NEX_UAT_VERIFY_EDGE,
      origin,
      account,
      undefined,
      "SUPER_ADMIN",
      true,
    );
    await mkdir(".local", { recursive: true });
    await writeFile(
      ".local/uat-restart-result.txt",
      "PASS browser login, logout, restart and repeat login using the same account and URL",
    );
    console.log(
      "PASS browser sign-in and logout before and after application restart with the same account",
    );
  }
  console.log("Open " + origin + "/login");
  console.log(
    "Super Admin: " +
      email +
      ". Press Ctrl+C to stop the application; its database is retained.",
  );
  await new Promise((resolve, reject) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
    runtime.api.once("exit", () => reject(new Error("The local API exited.")));
  });
} finally {
  runtime.close();
}
