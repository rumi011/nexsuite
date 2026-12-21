import { startReview, verifyBrowser, freePort } from "./browser.mjs";
import runtimePool from "../../apps/api/dist/core/db.js";
import runtime from "../../apps/api/dist/core/identity.js";
import transactions from "../../apps/api/dist/core/tenant-transaction.js";
const { IdentityService } = runtime;
const { runTenantTransaction } = transactions;
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { verifyBilling } from "./billing.mjs";
import primitives from "../../apps/api/dist/core/auth-crypto.js";

export async function verifyAuth(
  pool,
  base,
  password,
  tenant,
  runtimePassword,
  otherTenant,
  platformPassword,
  outboxPasswords,
) {
  await pool.query("UPDATE authority.company SET status='ACTIVE' WHERE id=$1", [
    tenant,
  ]);
  const user = (
    await pool.query(
      "INSERT INTO identity.company_user(email,mobile,status) VALUES('local@example.invalid','0000000000','ACTIVE') RETURNING id",
    )
  ).rows[0].id;
  await pool.query(
    "INSERT INTO identity.membership(tenant_id,user_id,login,status) VALUES($1,$2,'local-user','ACTIVE')",
    [tenant, user],
  );
  const secret = randomBytes(20),
    key = randomBytes(32),
    pass = primitives.opaqueToken();
  const encoded = await primitives.hashPassword(pass);
  assert.match(encoded, /^\$argon2id\$/);
  const credential = (
    await pool.query(
      "INSERT INTO identity.credential(company_user_id,password_hash) VALUES($1,$2) RETURNING id",
      [user, encoded],
    )
  ).rows[0].id;
  await pool.query(
    "INSERT INTO identity.mfa(credential_id,encrypted_secret) VALUES($1,$2)",
    [credential, primitives.sealMfa(secret, key, credential)],
  );

  async function provision(label, realm, role) {
    const password = primitives.opaqueToken(),
      secret = randomBytes(20);
    const encoded = await primitives.hashPassword(password);
    let id;
    if (realm === "platform") {
      const user = (
        await pool.query(
          "INSERT INTO authority.platform_user(email,role) VALUES($1,$2) RETURNING id",
          [label, role],
        )
      ).rows[0];
      id = (
        await pool.query(
          "INSERT INTO identity.credential(platform_user_id,password_hash) VALUES($1,$2) RETURNING id",
          [user.id, encoded],
        )
      ).rows[0].id;
    } else {
      const user = (
        await pool.query(
          "INSERT INTO identity.company_user(email,mobile,status) VALUES($1,'0000000000','ACTIVE') RETURNING id",
          [label + "@local.invalid"],
        )
      ).rows[0];
      await pool.query(
        "INSERT INTO identity.membership(tenant_id,user_id,login,status,role) VALUES($1,$2,$3,'ACTIVE',$4)",
        [tenant, user.id, label, role],
      );
      id = (
        await pool.query(
          "INSERT INTO identity.credential(company_user_id,password_hash) VALUES($1,$2) RETURNING id",
          [user.id, encoded],
        )
      ).rows[0].id;
    }
    await pool.query(
      "INSERT INTO identity.mfa(credential_id,encrypted_secret) VALUES($1,$2)",
      [id, primitives.sealMfa(secret, key, id)],
    );
    const enrollmentCode = primitives.opaqueToken(),
      resetCode = primitives.opaqueToken();
    if (process.argv.includes("--review")) {
      await pool.query(
        "INSERT INTO identity.mfa_enrollment(digest,credential_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '15 minutes')",
        [primitives.digest(enrollmentCode), id],
      );
      await pool.query(
        "INSERT INTO identity.password_reset(digest,credential_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '15 minutes')",
        [primitives.digest(resetCode), id],
      );
    }
    return {
      enrollmentCode,
      resetCode,
      account: {
        realm,
        company: realm === "company" ? "alpha-travels" : "",
        login: label,
        email: realm === "company" ? label + "@local.invalid" : label,
        password,
      },
      secret,
    };
  }

  const portServer = createServer();
  await new Promise((resolve) => portServer.listen(0, "127.0.0.1", resolve));
  const port = portServer.address().port;
  await new Promise((resolve) => portServer.close(resolve));
  const url = new URL(
    "postgres://127.0.0.1:" + base.port + "/" + base.database,
  );
  url.username = "identity_service";
  url.password = password;
  const platformUrl = new URL(url);
  platformUrl.username = "platform_service";
  platformUrl.password = platformPassword;
  const billingUrl = new URL(url);
  billingUrl.username = "billing_service";
  billingUrl.password = outboxPasswords.billing;
  const tenantUrl = new URL(url);
  tenantUrl.username = "tenant_runtime";
  tenantUrl.password = runtimePassword;
  const review = process.argv.includes("--review");
  if (review && !process.stdout.isTTY)
    throw new Error("Run review from a private interactive terminal");
  const configuredPort = process.env.NEX_REVIEW_PORT;
  const reviewPort =
    configuredPort === undefined
      ? review
        ? 3110
        : await freePort()
      : Number(configuredPort);
  if (!Number.isInteger(reviewPort) || reviewPort < 1024 || reviewPort > 65535)
    throw new Error(
      "NEX_REVIEW_PORT must be a loopback port from 1024 to 65535",
    );
  const origin =
    review || process.env.NEX_UAT_EDGE
      ? "http://127.0.0.1:" + reviewPort
      : "http://localhost:3000";
  const child = spawn(process.execPath, ["dist/main.js"], {
    stdio: review ? ["ignore", "pipe", "ignore"] : "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      API_PORT: String(port),
      NEX_IDENTITY_DATABASE_URL: url.href,
      NEX_TENANT_DATABASE_URL: tenantUrl.href,
      NEX_PLATFORM_DATABASE_URL: platformUrl.href,
      NEX_BILLING_DATABASE_URL: billingUrl.href,
      NEX_MFA_KEY: key.toString("hex"),
      NEX_TRAVELLER_DOCUMENT_KEY: randomBytes(32).toString("hex"),
      NEX_TRAVELLER_LOOKUP_KEY: randomBytes(32).toString("hex"),
      NEX_WEB_ORIGIN: origin,
      NEX_LOCAL_REVIEW_DIAGNOSTICS: review ? "1" : "0",
    },
  });
  if (review && child.stdout) {
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (
        /^01B sign-in rejected: (credentials|inactive|factor|changed)$/.test(
          line,
        )
      )
        console.info(line);
    });
  }
  const request = (
    path,
    { method = "GET", body, cookie = "", requestOrigin = origin, signal } = {},
  ) =>
    fetch("http://127.0.0.1:" + port + "/api/v1/auth/" + path, {
      method,
      signal,
      headers: {
        origin: requestOrigin,
        cookie,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const cookie = (res) =>
    res.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
  let worker;
  const redisName = "nexsuite-license-queue-" + randomUUID().slice(0, 8);
  const redisPassword = randomBytes(32).toString("hex");
  const dockerQueue = (...args) =>
    execFileSync("docker", args, {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, REDISCLI_AUTH: redisPassword },
    }).trim();
  let redisStarted = false;
  try {
    dockerQueue(
      "run",
      "-d",
      "--rm",
      "--name",
      redisName,
      "--memory",
      "128m",
      "-p",
      "127.0.0.1::6379",
      "-e",
      "REDISCLI_AUTH",
      "redis:7.4.8-alpine",
      "sh",
      "-c",
      'umask 077; printf "requirepass %s\n" "$REDISCLI_AUTH" >/tmp/redis.conf; chown redis:redis /tmp/redis.conf; exec docker-entrypoint.sh redis-server /tmp/redis.conf --maxmemory 64mb --maxmemory-policy noeviction --appendonly yes --save ""',
    );
    redisStarted = true;
    const redisPort = dockerQueue("port", redisName, "6379/tcp")
      .split(":")
      .at(-1);
    const scopedDatabase = (role, password) => {
      const scoped = new URL(url);
      scoped.username = role;
      scoped.password = password;
      return scoped.href;
    };
    worker = spawn(
      process.execPath,
      [
        fileURLToPath(
          new URL("../../apps/worker/dist/main.js", import.meta.url),
        ),
      ],
      {
        stdio: "ignore",
        windowsHide: true,
        env: {
          ...process.env,
          WORKER_PORT: String(await freePort()),
          NEX_OUTBOX_DATABASE_URL: scopedDatabase(
            "outbox_dispatcher",
            outboxPasswords.dispatcher,
          ),
          NEX_TENANT_WORKER_DATABASE_URL: scopedDatabase(
            "tenant_worker",
            outboxPasswords.worker,
          ),
          NEX_REDIS_QUEUE_URL:
            "redis://:" + redisPassword + "@127.0.0.1:" + redisPort,
        },
      },
    );
    let ready = false;
    for (let i = 0; i < 120; i++) {
      try {
        ready = (await fetch("http://127.0.0.1:" + port + "/api/v1/health")).ok;
      } catch {}
      if (ready) break;
      await delay(100);
    }
    assert.ok(ready, "API startup");

    if (review || process.env.NEX_UAT_EDGE) {
      const preview = await startReview(port, reviewPort);
      try {
        const profiles = [
          [
            "SUPER_ADMIN",
            await provision(
              "super-admin@local.invalid",
              "platform",
              "SUPER_ADMIN",
            ),
          ],
          ["ADMIN", await provision("company-admin", "company", "ADMIN")],
          ["USER", await provision("company-user", "company", "USER")],
          [
            "PLAN_CHECKER",
            await provision(
              review
                ? "plan-reviewer@local.invalid"
                : "workspace-checker@local.invalid",
              "platform",
              "SUPER_ADMIN",
            ),
          ],
        ];
        if (review) {
          console.log("Open " + preview.origin + "/login");
          console.log(
            "Create new TOTP entries for this run. Keep this terminal private.",
          );
          const fixtureLabel = randomBytes(3).toString("hex");
          for (const [
            role,
            { account, secret, enrollmentCode, resetCode },
          ] of profiles) {
            process.stdout.write(
              [
                role,
                "Account type: " +
                  (account.realm === "platform" ? "Platform" : "Company"),
                ...(account.company
                  ? ["Company code: " + account.company]
                  : []),
                "Login: " + account.login,
                "Password: " + account.password,
                "Authenticator label: NexSuite " + fixtureLabel + " " + role,
                "TOTP setup key: " + primitives.base32(secret),
                "Enrollment code: " + enrollmentCode,
                "Reset code: " + resetCode,
              ].join("\n") + "\n",
            );
          }
          await new Promise((resolve) => {
            process.once("SIGINT", resolve);
            process.once("SIGTERM", resolve);
          });
          return;
        }
        const before = Date.now();
        const {
          rows: [clock],
        } = await pool.query(
          "SELECT extract(epoch FROM clock_timestamp())*1000 AS ms",
        );
        const skew = Math.abs(Number(clock.ms) - (before + Date.now()) / 2);
        assert.ok(
          skew < 3000,
          "PostgreSQL and review host clocks differ by at least three seconds",
        );
        console.log("PASS fixture PostgreSQL and review host clock agreement");
        for (const [role, { account, secret }] of profiles) {
          const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
          const keyBits = Array.from(primitives.base32(secret), (char) =>
            alphabet.indexOf(char).toString(2).padStart(5, "0"),
          ).join("");
          const imported = Buffer.from(
            keyBits.match(/.{8}/g).map((byte) => parseInt(byte, 2)),
          );
          assert.deepEqual(
            imported,
            secret,
            "Displayed authenticator key round trip",
          );
          await verifyBrowser(
            process.env.NEX_UAT_EDGE,
            preview.origin,
            account,
            () => primitives.totp(imported, Math.floor(Date.now() / 30000)),
            role,
          );
        }
      } finally {
        preview.close();
      }
    }

    const data = {
      realm: "company",
      company: "alpha-travels",
      login: "local@example.invalid",
      password: pass,
      code: primitives.totp(secret, Math.floor(Date.now() / 30000)),
    };
    const login = (body = data, requestOrigin = origin) =>
      request("login", {
        method: "POST",
        body: {
          email: body.login.includes("@")
            ? body.login
            : body.login + "@local.invalid",
          password: body.password,
          membership: body.membership,
        },
        requestOrigin,
      });
    assert.equal((await login(data, "http://untrusted.invalid")).status, 401);
    assert.equal((await login({ ...data, password: "invalid" })).status, 401);
    assert.equal(
      (await login({ ...data, membership: randomUUID() })).status,
      401,
    );
    const response = await login();
    assert.equal(response.status, 200);
    assert.ok(
      response.headers
        .getSetCookie()
        .every((value) => /HttpOnly; SameSite=Strict/i.test(value)),
    );
    const first = cookie(response);

    const context = await request("context", { cookie: first });
    assert.deepEqual(await context.json(), {
      realm: "company",
      company: "alpha-travels",
      role: "USER",
      license: {
        state: "PENDING",
        version: 0,
        term: null,
        endsAt: null,
        nextStart: null,
      },
    });

    const runtime = runtimePool.createRolePool({
      ...base,
      user: "tenant_runtime",
      password: runtimePassword,
      max: 1,
    });
    process.env.NEX_IDENTITY_DATABASE_URL = url.href;
    process.env.NEX_MFA_KEY = key.toString("hex");
    const identity = new IdentityService();
    const access = first.match(/nex_access=([A-Za-z0-9_-]+)/)[1];
    try {
      assert.equal(
        await identity.inTenant(
          access,
          runtime,
          async (tx) =>
            (await tx.query("SELECT authority.current_tenant() AS tenant"))
              .rows[0].tenant,
        ),
        tenant,
      );
      await assert.rejects(
        runTenantTransaction(
          runtime,
          { tenantId: otherTenant, sessionToken: access },
          () => Promise.resolve(),
        ),
        /Invalid tenant membership/,
      );
      await pool.query(
        "UPDATE identity.membership SET status='REVOKED' WHERE user_id=$1",
        [user],
      );
      assert.equal((await request("context", { cookie: first })).status, 401);
      await assert.rejects(
        identity.inTenant(access, runtime, () => Promise.resolve()),
      );
      await pool.query(
        "UPDATE identity.membership SET status='ACTIVE' WHERE user_id=$1",
        [user],
      );
      assert.equal(
        (await runtime.query("SELECT authority.current_tenant() AS tenant"))
          .rows[0].tenant,
        null,
      );
    } finally {
      await runtime.end();
      await identity.onModuleDestroy();
    }

    const rotated = await request("refresh", { method: "POST", cookie: first });
    assert.equal(rotated.status, 200);
    assert.equal((await request("context", { cookie: first })).status, 401);
    const second = cookie(rotated);
    assert.equal((await request("context", { cookie: second })).status, 200);
    assert.equal(
      (await request("refresh", { method: "POST", cookie: first })).status,
      401,
    );
    assert.equal((await request("context", { cookie: second })).status, 401);
    console.log(
      "PASS real NestJS password-only login, unauthorized membership denial, CSRF, scoped cookies and refresh-family revocation",
    );

    const platform = (
      await pool.query(
        "INSERT INTO authority.platform_user(email,role) VALUES('review-platform@example.invalid','SUPER_ADMIN') RETURNING id",
      )
    ).rows[0].id;
    const platformCredential = (
      await pool.query(
        "INSERT INTO identity.credential(platform_user_id,password_hash) VALUES($1,$2) RETURNING id",
        [platform, encoded],
      )
    ).rows[0].id;
    const enrollment = primitives.opaqueToken();
    await pool.query(
      "INSERT INTO identity.mfa_enrollment(digest,credential_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '5 minutes')",
      [primitives.digest(enrollment), platformCredential],
    );
    const post = (path, body, cookie = "") =>
      request(path, { method: "POST", body, cookie });
    assert.equal(
      (await post("mfa/enroll", { token: primitives.opaqueToken() })).status,
      401,
    );
    const start = await post("mfa/enroll", { token: enrollment });
    assert.equal(start.status, 200);
    assert.match((await start.json()).secret, /^[A-Z2-7]{32}$/);
    const factor = (
      await pool.query(
        "SELECT pending_secret FROM identity.mfa_enrollment WHERE digest=$1",
        [primitives.digest(enrollment)],
      )
    ).rows[0];
    const factorSecret = primitives.openMfa(
      factor.pending_secret,
      key,
      platformCredential,
    );
    assert.equal(
      (await post("mfa/enroll", { token: enrollment, code: "invalid" })).status,
      401,
    );
    const confirm = await post("mfa/enroll", {
      token: enrollment,
      code: primitives.totp(factorSecret, Math.floor(Date.now() / 30000)),
    });
    assert.equal(confirm.status, 200);
    const { recoveryCodes } = await confirm.json();
    assert.equal(recoveryCodes.length, 8);
    assert.equal((await post("mfa/enroll", { token: enrollment })).status, 401);
    const platformLogin = {
      realm: "platform",
      company: "",
      login: "review-platform@example.invalid",
      password: pass,
      code: recoveryCodes[0],
    };
    const platformSession = await login(platformLogin);
    assert.equal(platformSession.status, 200);

    const platformCookie = cookie(platformSession);

    const catalog = async (operation, data, as = platformCookie) =>
      post("catalog", { operation, data }, as);
    const readCatalog = async () =>
      request("catalog", { cookie: platformCookie });
    assert.equal((await request("catalog")).status, 403);
    assert.equal(
      (
        await catalog("module", {
          code: "travel",
          name: "Tours and travel",
          category: "VERTICAL",
          dependencies: ["unknown"],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await catalog("module", {
          code: "travel",
          name: "Tours and travel",
          category: "VERTICAL",
          dependencies: ["core-security"],
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await catalog("module", {
          code: "travel",
          name: "Duplicate",
          category: "VERTICAL",
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await catalog("feature", {
          code: "travel.packages",
          module: "travel",
          name: "Packages",
          actions: ["View", "Create"],
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await catalog("module", {
          code: "branded-domain",
          name: "Branded domain",
          category: "OPTIONAL",
          dependencies: ["travel"],
        })
      ).status,
      201,
    );
    const plans = await (await readCatalog()).json();
    const requiredModules = plans.modules
      .filter((x) => x.mandatory)
      .map((x) => x.code);
    const requiredGrants = Object.fromEntries(
      plans.features.filter((x) => x.mandatory).map((x) => [x.code, x.actions]),
    );
    assert.equal(
      (
        await catalog("feature", {
          code: "core-administration.license-summary",
          module: "core-administration",
          name: "Company license summary",
          actions: ["View"],
        })
      ).status,
      201,
    );
    const plan = {
      name: "Local review plan",
      term: "MONTHLY",
      currency: "USD",
      effectiveFrom: "2031-01-01",
      effectiveTo: "2031-12-31",
      trialDays: 14,
      graceDays: 7,
      userLimit: 5,
      branchLimit: 1,
      storageMb: 1024,
      maintenanceIncluded: true,
      modules: [...requiredModules, "travel"],
      grants: {
        ...requiredGrants,
        "travel.packages": ["View"],
        "core-administration.license-summary": ["View"],
      },
      fees: [
        {
          kind: "SUBSCRIPTION",
          frequency: "MONTHLY",
          amount: "10.25",
          taxRate: "0",
          taxTreatment: "EXCLUSIVE",
        },
        {
          kind: "INSTALLATION",
          frequency: "ONE_TIME",
          amount: "0",
          taxRate: "0",
          taxTreatment: "INCLUSIVE",
        },
        {
          kind: "HOSTING",
          frequency: "MONTHLY",
          amount: "2.00",
          taxRate: "0",
          taxTreatment: "EXCLUSIVE",
        },
        {
          kind: "MAINTENANCE",
          frequency: "YEARLY",
          amount: "12.00",
          taxRate: "0",
          taxTreatment: "EXCLUSIVE",
        },
        {
          kind: "ADD_ON",
          frequency: "MONTHLY",
          amount: "3.50",
          taxRate: "0",
          taxTreatment: "EXCLUSIVE",
          addOnCode: "branded-domain",
          addOnLimit: 1,
          addOnFrom: "2031-01-01",
          addOnTo: "2031-12-31",
        },
      ],
    };
    assert.equal(
      (await catalog("draft", { ...plan, modules: ["travel"] })).status,
      400,
    );
    assert.equal(
      (
        await catalog("draft", {
          ...plan,
          grants: { ...plan.grants, "travel.packages": ["Delete Draft"] },
        })
      ).status,
      400,
    );
    assert.equal(
      (await catalog("draft", { ...plan, trialDays: 91 })).status,
      400,
    );
    assert.equal(
      (
        await catalog("draft", {
          ...plan,
          fees: [{ ...plan.fees[0], frequency: "YEARLY" }],
        })
      ).status,
      400,
    );
    const freePlan = {
      ...plan,
      name: "Free Plan",
      currency: "BDT",
      term: "ONE_TIME",
      userLimit: 5,
      branchLimit: 2,
      storageMb: 1024,
      trialDays: 14,
      graceDays: 7,
      effectiveFrom: "2026-12-20",
      effectiveTo: "2027-01-09",
      maintenanceIncluded: true,
      fees: [
        {
          kind: "SUBSCRIPTION",
          frequency: "ONE_TIME",
          amount: "5000",
          taxRate: "0",
          taxTreatment: "EXCLUSIVE",
        },
      ],
    };
    const coreOnly = await catalog("draft", {
      ...freePlan,
      modules: plan.modules.filter((module) => module.startsWith("core-")),
      grants: {},
    });
    assert.equal(coreOnly.status, 400);
    assert.match(
      (await coreOnly.json()).message,
      /^Modules: select at least one Vertical or Common module/,
    );
    const noActions = await catalog("draft", { ...freePlan, grants: {} });
    assert.equal(noActions.status, 400);
    assert.match(
      (await noActions.json()).message,
      /^Feature actions: select at least one action/,
    );
    const wrongFee = await catalog("draft", freePlan);
    assert.equal(wrongFee.status, 400);
    assert.match(
      (await wrongFee.json()).message,
      /^Fees: a One-time plan requires a License fee/,
    );
    const freeDraft = await catalog("draft", {
      ...freePlan,
      fees: [{ ...freePlan.fees[0], kind: "LICENSE", amount: "0" }],
    });
    assert.equal(
      freeDraft.status,
      201,
      freeDraft.ok ? undefined : await freeDraft.text(),
    );
    assert.equal(
      (await catalog("publish", { id: (await freeDraft.json()).id })).status,
      201,
    );
    const draft = await catalog("draft", plan);
    assert.equal(draft.status, 201);
    const draftId = (await draft.json()).id;
    assert.equal((await catalog("publish", { id: draftId })).status, 201);
    const published = (await (await readCatalog()).json()).plans.find(
      (p) => p.id === draftId,
    );
    assert.equal(published.status, "PUBLISHED");
    await verifyBilling({
      pool,
      catalog,
      plan,
      request,
      post,
      platformCookie,
      otherTenant,
      companyCookie: first,
    });
    const trial = {
      id: randomUUID(),
      company: tenant,
      plan: draftId,
      version: 0,
      operation: "TRIAL",
      startsOn: "2031-03-15",
      reason: "Synthetic scheduled trial",
    };
    const license = (data, as = platformCookie) => post("licenses", data, as);
    const facts = async (company = tenant) =>
      (
        await request("licenses?company=" + company, { cookie: platformCookie })
      ).json();
    assert.equal((await request("licenses?company=" + tenant)).status, 403);
    assert.equal(
      (await license({ ...trial, startsOn: "2031-02-29" })).status,
      400,
    );
    const applied = await Promise.all([license(trial), license(trial)]);
    assert.deepEqual(
      await Promise.all(
        applied.map(async (response) => {
          assert.equal(response.status, 201);
          return response.json();
        }),
      ),
      [{ version: 1 }, { version: 1 }],
    );
    assert.equal((await facts()).facts.state, "SCHEDULED");
    assert.equal((await facts(otherTenant)).facts.state, "PENDING");
    const overlapping = { ...trial, id: randomUUID(), version: 1 };
    assert.equal((await license(overlapping)).status, 409);
    const legacyRequest = randomUUID();
    await pool.query(
      "INSERT INTO authority.license_change(id,company_id,kind,expected_version,reason,maker) SELECT $1,$2,'SUSPEND',1,'Historical request',maker FROM authority.license_change WHERE id=$3",
      [legacyRequest, tenant, trial.id],
    );
    assert.equal(
      (
        await license({
          id: legacyRequest,
          company: otherTenant,
          operation: "DISMISS",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await license({
          id: legacyRequest,
          company: tenant,
          operation: "DISMISS",
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await license({
          id: legacyRequest,
          company: tenant,
          operation: "APPROVE",
        })
      ).status,
      403,
    );
    const suspend = {
      id: randomUUID(),
      company: tenant,
      version: 1,
      operation: "SUSPEND",
      reason: "Synthetic suspension",
    };
    assert.equal((await license(suspend)).status, 201);
    assert.equal((await facts()).facts.state, "SUSPENDED");
    const lift = {
      ...suspend,
      version: 2,
      operation: "LIFT",
      id: randomUUID(),
    };
    assert.equal((await license(lift)).status, 201);
    assert.equal((await facts()).facts.state, "SCHEDULED");
    const issued = await pool.query(
      "SELECT (SELECT count(*)::int FROM authority.license_outbox WHERE company_id=$1) AS events, (SELECT count(*)::int FROM authority.license_term WHERE company_id=$1) AS terms",
      [tenant],
    );
    assert.deepEqual(issued.rows, [{ events: 3, terms: 1 }]);
    const emergency = {
      ...suspend,
      operation: "EMERGENCY",
      version: 3,
      id: randomUUID(),
    };
    assert.equal((await license(emergency)).status, 403);
    console.log("PASS emergency suspension is disabled by policy");
    console.log(
      "PASS company license trial scheduling, direct issuance, duplicate request race, overlap and suspension",
    );
    const next = await catalog("draft", {
      ...plan,
      planId: published.plan_id,
      term: "YEARLY",
      fees: [{ ...plan.fees[0], frequency: "YEARLY", amount: "100.00" }],
    });
    assert.equal(next.status, 201);
    const nextId = (await next.json()).id;
    assert.equal((await catalog("publish", { id: nextId })).status, 409);
    assert.equal(
      (
        await catalog("draft", {
          ...plan,
          planId: published.plan_id,
          term: "ONE_TIME",
          fees: [
            {
              kind: "LICENSE",
              frequency: "ONE_TIME",
              amount: "99.00",
              taxRate: "0",
              taxTreatment: "EXCLUSIVE",
            },
          ],
        })
      ).status,
      201,
    );
    assert.equal((await catalog("retire", { id: draftId })).status, 201);
    const retained = (await (await readCatalog()).json()).plans.find(
      (p) => p.id === draftId,
    );
    assert.equal(retained.status, "RETIRED");
    assert.deepEqual(retained.fees, published.fees);
    const legacyDraft = await catalog("draft", {
      ...plan,
      planId: published.plan_id,
      effectiveFrom: "2033-01-01",
      effectiveTo: "2033-12-31",
      fees: [
        {
          kind: "SUBSCRIPTION",
          frequency: "MONTHLY",
          amount: "0",
          taxRate: "0",
          taxTreatment: "EXCLUSIVE",
        },
      ],
    });
    assert.equal(legacyDraft.status, 201);
    const legacyId = (await legacyDraft.json()).id;
    await pool.query(
      "UPDATE authority.plan_version SET status = 'APPROVED', checker = maker WHERE id = $1",
      [legacyId],
    );
    assert.equal(
      (
        await catalog("module", {
          code: "new-core",
          name: "New mandatory core",
          category: "CORE",
          mandatory: true,
        })
      ).status,
      201,
    );
    assert.equal((await catalog("publish", { id: legacyId })).status, 400);

    console.log(
      "PASS SRS 3.47 catalog, required dependencies, grants, fee terms, direct publication, overlap and immutable version history",
    );

    const restrictedPlatform = runtimePool.createRolePool({
      ...base,
      user: "platform_service",
      password: platformPassword,
    });
    try {
      await assert.rejects(
        restrictedPlatform.query("SELECT owner_email FROM authority.company"),
        { code: "42501" },
      );
      await assert.rejects(
        restrictedPlatform.query("SELECT * FROM public.branch"),
        { code: "42501" },
      );
      await assert.rejects(
        restrictedPlatform.query(
          "UPDATE authority.company SET status='ACTIVE'",
        ),
        { code: "42501" },
      );
    } finally {
      await restrictedPlatform.end();
    }

    const pending = {
      code: "uat-company",
      legal: "Synthetic Agency Ltd",
      name: "Synthetic Agency",
      owner: "Review Owner",
      phone: "+8801700000000",
      email: "owner@example.invalid",
      address: "Test address",
      country: "BD",
      adminEmail: "admin@example.invalid",
      verticals: ["TOUR"],
      currency: "USD",
      timezone: "Asia/Dhaka",
      dateFormat: "DD-MM-YYYY",
      fiscalMonth: 7,
    };
    assert.equal((await request("companies", { cookie: first })).status, 403);
    assert.equal((await request("companies")).status, 403);
    assert.equal(
      (await post("companies", { ...pending, verticals: [] }, platformCookie))
        .status,
      400,
    );
    const registered = await post("companies", pending, platformCookie);
    assert.equal(registered.status, 201);
    const { id } = await registered.json();
    assert.equal(
      (await post("companies", pending, platformCookie)).status,
      409,
    );
    assert.equal(
      (
        await post(
          "companies",
          {
            id,
            currency: "EUR",
            timezone: "UTC",
            dateFormat: "YYYY-MM-DD",
            fiscalMonth: 2,
          },
          platformCookie,
        )
      ).status,
      201,
    );
    assert.equal(
      (await post("companies", { id: tenant, currency: "EUR" }, platformCookie))
        .status,
      403,
    );
    const listing = await (
      await request("companies?q=synthetic&status=PENDING", {
        cookie: platformCookie,
      })
    ).json();
    assert.equal(listing.items.length, 1);
    assert.equal(listing.items[0].currency, "EUR");
    assert.equal(listing.items[0].state, "PENDING");
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::integer AS total FROM authority.company_registry_audit WHERE company_id=$1",
          [id],
        )
      ).rows[0].total,
      2,
    );
    console.log(
      "PASS company registry authorization, registration, duplicate denial, pending configuration and audit",
    );
    assert.deepEqual(
      await (await request("context", { cookie: platformCookie })).json(),
      { realm: "platform", company: null, role: "SUPER_ADMIN" },
    );
    await pool.query(
      "UPDATE authority.platform_user SET status='DISABLED' WHERE id=$1",
      [platform],
    );
    assert.equal(
      (await request("context", { cookie: platformCookie })).status,
      401,
    );
    assert.equal(
      (await login({ ...platformLogin, code: recoveryCodes[7] })).status,
      401,
    );
    await pool.query(
      "UPDATE authority.platform_user SET status='ACTIVE' WHERE id=$1",
      [platform],
    );
    const replacement = primitives.opaqueToken();
    assert.equal(
      (
        await post(
          "password/change",
          { current: pass, password: replacement },
          platformCookie,
        )
      ).status,
      204,
    );
    assert.equal(
      (await request("context", { cookie: platformCookie })).status,
      401,
    );
    const reset = primitives.opaqueToken(),
      expired = primitives.opaqueToken();
    await pool.query(
      "INSERT INTO identity.password_reset(digest,credential_id,expires_at) VALUES ($1,$3,clock_timestamp()+interval '5 minutes'),($2,$3,clock_timestamp()-interval '1 second')",
      [
        primitives.digest(reset),
        primitives.digest(expired),
        platformCredential,
      ],
    );
    assert.equal(
      (await post("password/reset", { token: expired, password: pass })).status,
      401,
    );
    const races = await Promise.all(
      Array.from({ length: 2 }, () =>
        post("password/reset", { token: reset, password: pass }),
      ),
    );
    assert.deepEqual(races.map((r) => r.status).sort(), [204, 401]);
    const resumed = await login({ ...platformLogin, code: recoveryCodes[1] });
    assert.equal(resumed.status, 200);
    assert.equal((await post("logout", {}, cookie(resumed))).status, 204);
    assert.equal(
      (await request("context", { cookie: cookie(resumed) })).status,
      401,
    );
    console.log(
      "PASS retained MFA enrollment support, password change, single-use reset race, and logout",
    );

    const adminFixture = await provision(
      "admin-verification",
      "company",
      "ADMIN",
    );
    const adminData = {
      ...adminFixture.account,
      code: primitives.totp(
        adminFixture.secret,
        Math.floor(Date.now() / 30000),
      ),
    };
    const adminSession = await login(adminData);
    assert.equal(adminSession.status, 200);
    const adminCookie = cookie(adminSession);
    const { license: adminLicense, ...adminContext } = await (
      await request("context", { cookie: adminCookie })
    ).json();
    assert.deepEqual(adminContext, {
      realm: "company",
      company: "alpha-travels",
      role: "ADMIN",
    });
    assert.equal(adminLicense.state, "SCHEDULED");
    assert.equal(adminLicense.version, 3);
    assert.equal(
      (await request("license-events", { cookie: platformCookie })).status,
      401,
    );
    const stream = await request("license-events", {
      cookie: adminCookie,
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get("content-type"), /text\/event-stream/);
    const reader = stream.body.getReader();
    try {
      let messages = "";
      do {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        messages += Buffer.from(chunk.value).toString();
      } while (!messages.includes('"version":3'));
    } finally {
      await reader.cancel();
    }
    const delivered = await pool.query(
      "SELECT count(*)::int AS count FROM authority.license_outbox WHERE company_id=$1 AND delivered_at IS NOT NULL",
      [tenant],
    );
    assert.equal(delivered.rows[0].count, 3);
    const scopedToken = primitives.opaqueToken();
    await pool.query(
      `WITH original AS (
        SELECT credential_id,company_user_id FROM identity.session WHERE digest=$1
      ), membership AS (
        INSERT INTO identity.membership(tenant_id,user_id,login,status)
        SELECT $2,company_user_id,'other-tenant-refresh','ACTIVE' FROM original
        RETURNING id,user_id
      )
      INSERT INTO identity.session(credential_id,company_user_id,membership_id,digest,idle_expires_at,absolute_expires_at,mfa_verified_at)
      SELECT credential_id,user_id,membership.id,$3,clock_timestamp()+interval '5 minutes',
        clock_timestamp()+interval '10 minutes',clock_timestamp() FROM original CROSS JOIN membership`,
      [
        primitives.digest(adminCookie.match(/nex_access=([A-Za-z0-9_-]+)/)[1]),
        otherTenant,
        primitives.digest(scopedToken),
      ],
    );
    const scopedStream = await request("license-events", {
      cookie: "nex_access=" + scopedToken,
      signal: AbortSignal.timeout(10_000),
    });
    const scopedReader = scopedStream.body.getReader();
    try {
      let scopedMessages = "";
      do {
        const chunk = await scopedReader.read();
        assert.equal(chunk.done, false);
        scopedMessages += Buffer.from(chunk.value).toString();
      } while (!scopedMessages.includes('"version":0'));
      assert.doesNotMatch(scopedMessages, /"version":3/);
      await pool.query(
        "UPDATE identity.session SET revoked_at=clock_timestamp() WHERE digest=$1",
        [primitives.digest(scopedToken)],
      );
      assert.equal((await scopedReader.read()).done, true);
    } finally {
      await scopedReader.cancel();
    }
    const dispatcher = runtimePool.createRolePool({
      ...base,
      user: "outbox_dispatcher",
      password: outboxPasswords.dispatcher,
    });
    try {
      await assert.rejects(
        dispatcher.query("SELECT * FROM authority.license_outbox"),
        { code: "42501" },
      );
      await assert.rejects(
        dispatcher.query("SELECT authority.deliver_license_event($1,5)", [
          tenant,
        ]),
        { code: "42501" },
      );
    } finally {
      await dispatcher.end();
    }
    console.log(
      "PASS PostgreSQL outbox, scoped BullMQ delivery and authenticated company refresh event",
    );
    const summary = () => request("license-summary", { cookie: adminCookie });
    assert.equal((await summary()).status, 403);
    // Shift only the isolated fixture term so that live PostgreSQL time is
    // inside the trial, without sleeping until the scheduled UAT date.
    await pool.query(
      "UPDATE authority.license_term SET starts_at=clock_timestamp()-interval '1 day',ends_at=clock_timestamp()+interval '1 day',grace_ends_at=clock_timestamp()+interval '2 days' WHERE company_id=$1",
      [tenant],
    );
    const deniedSummary = await summary();
    assert.equal(deniedSummary.status, 403);
    assert.equal((await deniedSummary.json()).code, "FORBIDDEN_ACTION");
    await pool.query(
      `INSERT INTO authority.member_action_grant(membership_id,feature,action,allowed)
       SELECT membership_id,'core-administration.license-summary','View',true
       FROM identity.session WHERE digest=$1`,
      [primitives.digest(adminCookie.match(/nex_access=([A-Za-z0-9_-]+)/)[1])],
    );
    assert.equal((await summary()).status, 200);
    assert.equal(
      (await (await request("context", { cookie: adminCookie })).json())
        .licenseSummary,
      true,
    );
    await pool.query("UPDATE authority.member_action_grant SET allowed=false");
    assert.equal((await summary()).status, 403);
    assert.equal(
      (await (await request("context", { cookie: adminCookie })).json())
        .licenseSummary,
      undefined,
    );
    console.log(
      "PASS company action and navigation use the live term, entitlement and explicit permission",
    );
    assert.equal(
      (await request("companies", { cookie: adminCookie })).status,
      403,
    );
    const adminAccess = adminCookie.match(/nex_access=([A-Za-z0-9_-]+)/)[1];
    await pool.query(
      "UPDATE identity.session SET idle_expires_at=clock_timestamp()-interval '1 second' WHERE digest=$1",
      [primitives.digest(adminAccess)],
    );
    assert.equal(
      (await request("context", { cookie: adminCookie })).status,
      401,
    );
    assert.equal((await post("refresh", {}, adminCookie)).status, 401);

    const multi = await provision("multiple-memberships", "company", "USER");
    await pool.query(
      `INSERT INTO identity.membership(tenant_id,user_id,login,status)
       SELECT $1,id,'multiple-memberships','ACTIVE' FROM identity.company_user WHERE email=$2`,
      [otherTenant, multi.account.email],
    );
    const choices = await login(multi.account);
    assert.equal(choices.status, 200);
    assert.equal(cookie(choices), "");
    const { companies } = await choices.json();
    assert.equal(companies.length, 2);
    assert.equal(
      (await login({ ...multi.account, membership: randomUUID() })).status,
      401,
    );
    const selected = await login({
      ...multi.account,
      membership: companies[1].id,
    });
    assert.equal(selected.status, 200);
    assert.equal(
      (await request("context", { cookie: cookie(selected) })).status,
      200,
    );
    console.log(
      "PASS multi-company selection requires password and a verified membership",
    );

    const limited = await provision("limited-verification", "company", "USER");
    const limitedData = {
      ...limited.account,
      code: primitives.totp(limited.secret, Math.floor(Date.now() / 30000)),
    };
    const badKnown = await login({
      ...limitedData,
      password: "incorrect-password",
    });
    const badUnknown = await login({
      ...limitedData,
      login: "unknown-verification",
      password: "incorrect-password",
    });
    assert.equal(badKnown.status, 401);
    assert.deepEqual(await badKnown.json(), await badUnknown.json());
    for (let i = 0; i < 4; i++)
      assert.equal(
        (await login({ ...limitedData, password: "incorrect-password" }))
          .status,
        401,
      );
    assert.equal((await login(limitedData)).status, 401);
    console.log(
      "PASS company administrator, session expiry, generic failures, and login throttling",
    );
  } finally {
    child.kill();
    worker?.kill();
    if (redisStarted) dockerQueue("stop", redisName);
  }
}
