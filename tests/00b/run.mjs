import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { verify } from "./verify.mjs";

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
const passwords = Object.fromEntries(roles.map((role) => [role, secret()]));
const name = "nexsuite-poc-" + randomUUID();
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, POSTGRES_PASSWORD: bootstrap },
  }).trim();
const a = {
  tenant: randomUUID(),
  session: secret(),
  seat: randomUUID(),
  last: randomUUID(),
};
const b = {
  tenant: randomUUID(),
  session: secret(),
  seat: randomUUID(),
  last: randomUUID(),
};
const license = process.argv.includes("--license")
  ? await import("../00c/verify.mjs")
  : null;
let fixtures;
let container;
try {
  container = docker(
    "run",
    "-d",
    "--rm",
    "--name",
    name,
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
  const port = Number(docker("port", container, "5432/tcp").split(":").at(-1));
  const base = {
    host: "127.0.0.1",
    port,
    database: "postgres",
    connectionTimeoutMillis: 2000,
  };
  for (let n = 0; ; n++) {
    try {
      docker("exec", container, "pg_isready", "-h", "127.0.0.1");
      break;
    } catch (error) {
      if (n === 60) throw error;
      await delay(250);
    }
  }
  const admin = new Client({ ...base, user: "postgres", password: bootstrap });
  await admin.connect();
  try {
    await admin.query("BEGIN");
    await admin.query(
      "REVOKE ALL ON DATABASE postgres FROM PUBLIC; REVOKE ALL ON SCHEMA public FROM PUBLIC",
    );
    for (const role of roles) {
      await admin.query(
        "CREATE ROLE " +
          role +
          " LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS PASSWORD " +
          "'" +
          passwords[role] +
          "'",
      );
      await admin.query("GRANT CONNECT ON DATABASE postgres TO " + role);
    }
    await admin.query(
      "CREATE ROLE migration_role NOLOGIN NOINHERIT; CREATE ROLE backup_role NOLOGIN NOINHERIT; GRANT CREATE ON DATABASE postgres TO migration_role; ALTER SCHEMA public OWNER TO migration_role; SET LOCAL ROLE migration_role",
    );
    await admin.query(
      await readFile(
        new URL("../../infra/postgres/00b/schema.sql", import.meta.url),
        "utf8",
      ),
    );
    await admin.query("RESET ROLE");
    for (const company of [a, b]) {
      await admin.query("INSERT INTO authority.company VALUES ($1)", [
        company.tenant,
      ]);
      await admin.query(
        "INSERT INTO authority.session_grant VALUES(sha256(convert_to($1,'UTF8')),$2,true,now()+interval '1 hour')",
        [company.session, company.tenant],
      );
      await admin.query("INSERT INTO public.seat VALUES($1,$2,20),($1,$3,1)", [
        company.tenant,
        company.seat,
        company.last,
      ]);
    }
    if (license) fixtures = await license.setup(admin, a, b);
    await admin.query("COMMIT");
  } finally {
    await admin.end();
  }
  if (license)
    await license.verifyLicense(
      (role) => ({ ...base, user: role, password: passwords[role] }),
      a,
      b,
      fixtures,
      () => {
        docker("stop", container);
        container = null;
      },
      container,
    );
  else
    await verify(
      (role) => ({ ...base, user: role, password: passwords[role] }),
      a,
      b,
    );
} finally {
  if (container) docker("stop", container);
}
