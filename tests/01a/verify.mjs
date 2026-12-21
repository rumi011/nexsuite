import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { loadAppConfig } from "../../apps/api/src/core/config.ts";
import { createRolePool } from "../../apps/api/src/core/db.ts";
import {
  runTenantTransaction,
  TenantContextError,
} from "../../apps/api/src/core/tenant-transaction.ts";

const secret = () => randomBytes(32).toString("hex");
const bootstrap = secret();
const roles = [
  "identity_service",
  "platform_service",
  "billing_service",
  "tenant_runtime",
  "tenant_worker",
  "outbox_dispatcher",
];
const passwords = Object.fromEntries(roles.map((r) => [r, secret()]));
const pgName = `nexsuite-01a-${randomUUID().slice(0, 8)}`;

const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, POSTGRES_PASSWORD: bootstrap },
  }).trim();

const check = async (label, fn) => {
  await fn();
  console.log("PASS", label);
};

let pgUp = false;
try {
  docker(
    "run",
    "-d",
    "--rm",
    "--name",
    pgName,
    "--memory",
    "384m",
    "--tmpfs",
    "/var/lib/postgresql/data",
    "-e",
    "POSTGRES_PASSWORD",
    "-p",
    "127.0.0.1::5432",
    "postgres:17.9-alpine",
  );
  pgUp = true;

  const port = Number(docker("port", pgName, "5432/tcp").split(":").at(-1));
  for (let i = 0; ; i++) {
    try {
      docker("exec", pgName, "pg_isready", "-h", "127.0.0.1");
      break;
    } catch (e) {
      if (i === 60) throw e;
      await delay(250);
    }
  }

  const base = {
    host: "127.0.0.1",
    port,
    database: "postgres",
    connectionTimeoutMillis: 3000,
  };
  const migrationSql = await readFile(
    new URL(
      "../../infra/postgres/migrations/001_platform_tenant_foundation.sql",
      import.meta.url,
    ),
    "utf8",
  );

  const admin = createRolePool({
    ...base,
    user: "postgres",
    password: bootstrap,
    max: 1,
  });
  const a = { tenantId: randomUUID(), sessionToken: secret() };
  const b = { tenantId: randomUUID(), sessionToken: secret() };

  try {
    await admin.query("BEGIN");
    await admin.query(
      "REVOKE ALL ON DATABASE postgres FROM PUBLIC; REVOKE ALL ON SCHEMA public FROM PUBLIC",
    );
    for (const role of roles) {
      await admin.query(
        `CREATE ROLE ${role} LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '${passwords[role]}'`,
      );
      await admin.query(`GRANT CONNECT ON DATABASE postgres TO ${role}`);
    }
    await admin.query(
      "CREATE ROLE migration_role NOLOGIN NOINHERIT; CREATE ROLE backup_role NOLOGIN NOINHERIT; GRANT CREATE ON DATABASE postgres TO migration_role; ALTER SCHEMA public OWNER TO migration_role; SET LOCAL ROLE migration_role",
    );
    await admin.query(migrationSql);
    // Verify repeatability of migration
    await admin.query(migrationSql);
    await admin.query("RESET ROLE");

    await admin.query(
      "INSERT INTO authority.company (id, slug, name, status) VALUES ($1, 'alpha-travels', 'Alpha Travels', 'ACTIVE'), ($2, 'beta-tours', 'Beta Tours', 'TRIAL')",
      [a.tenantId, b.tenantId],
    );
    await admin.query(
      "INSERT INTO authority.session_grant VALUES (sha256(convert_to($1,'UTF8')), $2, true, now() + interval '1 hour'), (sha256(convert_to($3,'UTF8')), $4, true, now() + interval '1 hour')",
      [a.sessionToken, a.tenantId, b.sessionToken, b.tenantId],
    );
    await admin.query("COMMIT");
  } finally {
    await admin.end();
  }

  const authApi = process.argv.includes("--identity-api");
  if (authApi || process.argv.includes("--identity-schema")) {
    const migrator = createRolePool({
      ...base,
      user: "postgres",
      password: bootstrap,
      max: 1,
    });
    try {
      const migration = await readFile(
        new URL(
          "../../infra/postgres/migrations/002_identity_foundation.sql",
          import.meta.url,
        ),
        "utf8",
      );
      await migrator.query("SET ROLE migration_role");
      await migrator.query(migration);
      if (authApi) {
        const runtimeMigration = await readFile(
          new URL(
            "../../infra/postgres/migrations/003_identity_authentication.sql",
            import.meta.url,
          ),
          "utf8",
        );
        await migrator.query(runtimeMigration);
        await migrator.query(
          await readFile(
            new URL(
              "../../infra/postgres/migrations/004_identity_recovery.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
        await migrator.query(
          await readFile(
            new URL(
              "../../infra/postgres/migrations/005_company_branch.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
        await migrator.query(
          await readFile(
            new URL(
              "../../infra/postgres/migrations/006_catalog_and_plans.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
        for (const file of [
          "007_license_state",
          "008_company_license",
          "009_emergency_license_review",
          "010_action_authority",
          "011_license_outbox_delivery",
          "012_password_login_policy",
          "013_subscription_billing",
          "014_initial_admin",
          "015_company_users",
          "016_single_admin",
          "017_catalog_validation",
          "018_draft_operations",
          "019_leads_travellers",
          "020_trial_entitlement_expansion",
          "021_crm_list_management",
          "022_traveller_intake",
          "023_hajj_packages",
        ]) {
          await migrator.query(
            await readFile(
              new URL(
                `../../infra/postgres/migrations/${file}.sql`,
                import.meta.url,
              ),
              "utf8",
            ),
          );
        }
        await migrator.query("RESET ROLE");
        const { verifyAuth } = await import("../01b/verify.mjs");
        await verifyAuth(
          migrator,
          base,
          passwords.identity_service,
          a.tenantId,
          passwords.tenant_runtime,
          b.tenantId,
          passwords.platform_service,
          {
            dispatcher: passwords.outbox_dispatcher,
            worker: passwords.tenant_worker,
            billing: passwords.billing_service,
          },
        );
      }
    } finally {
      await migrator.end();
    }
    const identityPool = createRolePool({
      ...base,
      user: "identity_service",
      password: passwords.identity_service,
    });
    const tenantPool = createRolePool({
      ...base,
      user: "tenant_runtime",
      password: passwords.tenant_runtime,
    });
    try {
      await check(
        "002 applies over populated 001 and restricts credential access",
        async () => {
          assert.equal(
            (
              await identityPool.query(
                "SELECT count(*)::int AS count FROM authority.session_grant",
              )
            ).rows[0].count,
            2,
          );
          await identityPool.query("SELECT id FROM identity.credential");
          await assert.rejects(
            tenantPool.query("SELECT id FROM identity.credential"),
            { code: "42501" },
          );
          await assert.rejects(
            identityPool.query("UPDATE identity.auth_event SET succeeded=true"),
            { code: "42501" },
          );
        },
      );
    } finally {
      await Promise.all([identityPool.end(), tenantPool.end()]);
    }
  }

  const runtimePool = createRolePool({
    ...base,
    user: "tenant_runtime",
    password: passwords.tenant_runtime,
    max: 4,
  });
  const platformPool = createRolePool({
    ...base,
    user: "platform_service",
    password: passwords.platform_service,
    max: 2,
  });

  try {
    await check(
      "AppConfig defaults match D01 (USD, Asia/Dhaka, DD-MM-YYYY) and D02 (14d trial, 7d grace)",
      async () => {
        const cfg = loadAppConfig({});
        assert.equal(cfg.baseCurrency, "USD");
        assert.equal(cfg.timezone, "Asia/Dhaka");
        assert.equal(cfg.dateFormat, "DD-MM-YYYY");
        assert.equal(cfg.defaultTrialDays, 14);
        assert.equal(cfg.defaultGraceDays, 7);
      },
    );

    await check("Configuration overrides and invalid settings", async () => {
      for (const dateFormat of ["YYYY-MM-DD", "MM-DD-YYYY", "DD-MM-YYYY"]) {
        const config = loadAppConfig({
          NEX_DATE_FORMAT: dateFormat,
          NEX_BASE_CURRENCY: "EUR",
          NEX_TIMEZONE: "UTC",
          NEX_DEFAULT_TRIAL_DAYS: "21",
          NEX_DEFAULT_GRACE_DAYS: "0",
        });
        assert.deepEqual(
          [
            config.dateFormat,
            config.baseCurrency,
            config.timezone,
            config.defaultTrialDays,
            config.defaultGraceDays,
          ],
          [dateFormat, "EUR", "UTC", 21, 0],
        );
      }
      for (const [key, value] of Object.entries({
        NEX_DATE_FORMAT: "unknown",
        NEX_BASE_CURRENCY: "usd",
        NEX_TIMEZONE: "invalid/zone",
        NEX_DEFAULT_TRIAL_DAYS: "0",
        NEX_DEFAULT_GRACE_DAYS: "-1",
      }))
        assert.throws(() => loadAppConfig({ [key]: value }), new RegExp(key));
    });
    await check(
      "Unconfirmed rollback discards the checkout and preserves the original error",
      async () => {
        const isolated = createRolePool({
          ...base,
          user: "tenant_runtime",
          password: passwords.tenant_runtime,
          max: 1,
        });
        const original = new Error("synthetic transaction failure");
        let failedPid;
        let removed = 0;
        isolated.on("remove", () => removed++);
        try {
          await assert.rejects(
            runTenantTransaction(isolated, a, async (client) => {
              failedPid = (await client.query("SELECT pg_backend_pid() AS pid"))
                .rows[0].pid;
              const query = client.query.bind(client);
              client.query = (sql, ...args) =>
                sql === "ROLLBACK"
                  ? Promise.reject(new Error("injected rollback failure"))
                  : query(sql, ...args);
              throw original;
            }),
            (error) => error === original,
          );
          const {
            rows: [replacement],
          } = await isolated.query(
            "SELECT pg_backend_pid() AS pid, authority.current_tenant() AS tenant",
          );
          assert.notEqual(replacement.pid, failedPid);
          assert.equal(replacement.tenant, null);
          assert.equal(removed, 1);
        } finally {
          await isolated.end();
        }
      },
    );
    await check(
      "Two independent tenant contexts, USD default, and multi-currency override",
      async () => {
        await runTenantTransaction(runtimePool, a, async (tx) => {
          await tx.query(
            "INSERT INTO public.tenant_config (tenant_id) VALUES ($1)",
            [a.tenantId],
          );
          const { rows } = await tx.query(
            "SELECT base_currency, timezone, date_format FROM public.tenant_config",
          );
          assert.equal(rows.length, 1);
          assert.equal(rows[0].base_currency, "USD");
          assert.equal(rows[0].timezone, "Asia/Dhaka");
          assert.equal(rows[0].date_format, "DD-MM-YYYY");
        });

        await runTenantTransaction(runtimePool, b, async (tx) => {
          await tx.query(
            "INSERT INTO public.tenant_config (tenant_id, base_currency) VALUES ($1, 'BDT')",
            [b.tenantId],
          );
          const { rows } = await tx.query(
            "SELECT base_currency FROM public.tenant_config",
          );
          assert.equal(rows.length, 1);
          assert.equal(rows[0].base_currency, "BDT");
        });
      },
    );

    await check(
      "Cross-tenant read/write, missing/invalid context, and platform role isolation denied",
      async () => {
        await assert.rejects(
          runTenantTransaction(
            runtimePool,
            { tenantId: "", sessionToken: "" },
            async () => {},
          ),
          TenantContextError,
        );
        await assert.rejects(
          runTenantTransaction(
            runtimePool,
            { tenantId: a.tenantId, sessionToken: b.sessionToken },
            async () => {},
          ),
          TenantContextError,
        );
        await assert.rejects(
          runTenantTransaction(runtimePool, a, async (tx) => {
            await tx.query(
              "INSERT INTO public.tenant_config (tenant_id) VALUES ($1)",
              [b.tenantId],
            );
          }),
          { code: "42501" },
        );
        await assert.rejects(
          platformPool.query("SELECT * FROM public.tenant_config"),
          { code: "42501" },
        );
        const companies = await platformPool.query(
          "SELECT slug, base_currency FROM authority.company WHERE id IN ($1, $2) ORDER BY slug",
          [a.tenantId, b.tenantId],
        );
        assert.equal(companies.rows.length, 2);
        assert.equal(companies.rows[0].base_currency, "USD");
      },
    );

    await check(
      "Transaction rollback, pool reuse isolation, and concurrent tenant operations",
      async () => {
        await assert.rejects(
          runTenantTransaction(runtimePool, a, async (tx) => {
            await tx.query(
              "UPDATE public.tenant_config SET base_currency = 'EUR'",
            );
            throw new Error("FORCE_ROLLBACK");
          }),
          /FORCE_ROLLBACK/,
        );

        const [resA, resB] = await Promise.all([
          runTenantTransaction(runtimePool, a, async (tx) => {
            const r = await tx.query(
              "SELECT base_currency FROM public.tenant_config",
            );
            return r.rows[0].base_currency;
          }),
          runTenantTransaction(runtimePool, b, async (tx) => {
            const r = await tx.query(
              "SELECT base_currency FROM public.tenant_config",
            );
            return r.rows[0].base_currency;
          }),
        ]);
        assert.equal(resA, "USD");
        assert.equal(resB, "BDT");

        // Unbound pooled read returns zero rows
        const unbound = await runtimePool.query(
          "SELECT * FROM public.tenant_config",
        );
        assert.equal(unbound.rows.length, 0);
      },
    );
  } finally {
    await Promise.all([runtimePool.end(), platformPool.end()]);
  }
} finally {
  if (pgUp) {
    try {
      docker("stop", pgName);
    } catch {}
  }
}
